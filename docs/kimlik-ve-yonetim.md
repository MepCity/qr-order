# Kimlik ve yönetim (D aşaması)

Bu belge D aşamasının tasarımıdır: personel hesapları, oturum, roller, denetim kaydı, yönetim API'si ve işletme paneli. Güvenlik açısından kritik olduğu için her alt adım bağımsız incelemeden geçer. Alt adımlar, dış denetim bulgularıyla (D1–D8) karışmasın diye K ile adlandırılır.

## Alt adımlar

| Adım | Kapsam                                                                                             | Uygulayan       |
| ---- | -------------------------------------------------------------------------------------------------- | --------------- |
| K1   | Kimlik çekirdeği: hesap, üyelik, oturum, parola, veritabanı rolü ve satır güvenliği, denetim kaydı | Opus            |
| K2   | Yönetim API'si: yapı (marka, şube, alan, nokta), QR bağlantıları, ayarlar                          | Neon, denetimli |
| K3   | Yönetim API'si: menü (ürün, bölüm, fiyat, satış durumu, seçenekler, çeviriler)                     | Neon, denetimli |
| K4   | Personel yönetimi: davet, rol değişimi, devre dışı bırakma, parola sıfırlama                       | Opus            |
| K5   | İşletme paneli (`apps/panel`): işlevsel arayüz, görsel yön F aşamasında                            | Neon, denetimli |
| K6   | Kapanış: Q2, T10, R6 kalemleri, bağımsız inceleme                                                  | Opus            |

## Kimlik modeli

- **`staff_users`** platform düzeyindedir (kiracıya bağlı değildir): `id`, `email` (küçük harfe indirilmiş, benzersiz), parola alanları, `display_name`, `disabled_at`, `password_changed_at`. Bir kişi birden çok işletmede çalışabilir.
- **`memberships`** kişiyi işletmeye bağlar: `tenant_id`, `user_id`, `role`, `revoked_at`. `(tenant_id, user_id)` etkin üyelikte tektir. Şubeyle sınırlı üyelik bu aşamada yoktur: menü ve ayarlar işletme düzeyinde olduğu için yarım bir sınır yanıltıcı olurdu; ihtiyaç E aşamasında (vardiya ve istasyon) yeniden ele alınır.
- **Roller:** `OWNER` (her şey, personel ve rol yönetimi dahil), `MANAGER` (menü, yapı, ayar, QR; personel yönetemez), `STAFF` (E aşamasında sipariş ve adisyon işlemleri; D'de yalnız okuma). İzin tablosu `@qr/domain` içinde tek kaynaktır: `can(role, action)`. API ve panel aynı tabloyu kullanır; veritabanı ayrıca zorlar.
- **Değişmezler (veritabanında):** bir işletmenin son etkin `OWNER` üyeliği kaldırılamaz ve düşürülemez; "etkin" hem üyeliğin hem kişinin devre dışı olmaması demektir, bu yüzden kişiyi devre dışı bırakmak da aynı denetimden geçer. Denetim, işletme satırını kilitleyerek yapılır (`FOR UPDATE`), böylece iki sahibin birbirini eşzamanlı düşürmesi ikisini birden geçiremez. Kimse kendi rolünü değiştiremez. `MANAGER`, `OWNER` atayamaz.
- Kendi kendine kayıt yoktur. İlk `OWNER` komut satırıyla oluşturulur (`pnpm staff:create`); sonrakiler davetle gelir (K4).
- **Platform operatörü** (işletme açma, askıya alma) bu aşamanın kapsamında değildir; I aşamasında ayrı bir rol ve ayrı bir giriş yoluyla gelir. O zamana kadar işletme açılışı komut satırıyla yapılır.

## Parola ve oturum

- **Parola:** Node'un yerleşik `scrypt` işlevi (N=2^17, r=8, p=1, 16 bayt tuz, `maxmem` 256 MiB; bu parametreler 128 MiB bellek ister, varsayılan sınır yetmez). Aynı anda en çok iki türetme çalışır; hız sınırı türetmeden önce uygulanır. Parametreler kayıtla birlikte sürümlü saklanır, sonradan yükseltilebilir. Yeni bağımlılık eklenmez. En az 12 karakter; yaygın parolalar reddedilir.
- **Parola özeti veritabanından çıkmaz.** Giriş iki adımdır: birinci işlev e-posta için yalnız tuzu ve parametreleri döndürür (bilinmeyen e-postada e-postadan türetilmiş kararlı, sahte bir tuz); API anahtarı türetir; ikinci işlev türetilmiş anahtarı veritabanında sabit zamanlı karşılaştırır ve eşleşirse oturumu açar. Ele geçirilmiş bir API bağlantısı özetleri toplayıp çevrimdışı kıramaz.
- **Oturum:** 256 bitlik rastgele anahtar; veritabanında yalnız SHA-256 özeti durur (`staff_sessions`). Çerez `__Host-qr-staff`: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. Boşta kalma süresi 12 saat, mutlak süre 30 gün. Son görülme zamanı en çok beş dakikada bir, ayrı bir yazmayla güncellenir. Girişte her zaman yeni oturum açılır (oturum sabitleme yok). Parola değişimi ve devre dışı bırakma kişinin tüm oturumlarını kapatır. Kişi kendi oturumlarını listeleyebilir, tekini veya tümünü kapatabilir.
- **Seçili işletme oturum satırında tutulur** (`staff_sessions.tenant_id`); işletme değiştirmek üyeliği doğrulayan bir işlevle yapılır. API işletmeyi istekten değil oturumdan alır.
- **İstek sahteciliği:** durum değiştiren isteklerde `Origin` başlığı izinli kaynakla eşleşmeli ve `X-QR-Panel: 1` başlığı bulunmalıdır. Yönetim uçları başka kaynaktan çağrıya (CORS) kapalıdır.
- **Giriş sınırı:** adres başına ve hesap başına ayrı kova. Hesap kilitlenmez (kilitleme saldırganın elinde hizmet engelleme aracıdır); yalnız yavaşlatılır. Yanıt, hata nedenini ayırt ettirmez.
- **Davet (K4):** 256 bitlik, yalnız özeti saklanan, tek kullanımlık anahtar; e-postaya, role ve işletmeye bağlıdır, 72 saat geçerlidir. Gönderim bir bağdaştırıcıdır; yerelde bağlantı günlüğe yazılır.
- İki adımlı doğrulama (TOTP) bu aşamada yoktur; I aşamasında `OWNER` için zorunlu hale getirilecek şekilde teknik borca yazılır.

## Veritabanında zorlama

Misafir API'sindeki zayıflık (R6) burada tekrarlanmaz: veritabanı, uygulamanın bildirdiği kimliğe değil yalnız canlı bir oturuma güvenir.

- Yeni giriş rolü **`qr_staff`**: yönetim API'sinin ayrı bağlantı havuzu. Misafir rolü `qr_runtime` yönetim tablolarına yazamaz; `qr_staff` misafir yazma yollarını kullanamaz.
- Yeni girişsiz rol **`qr_identity`**: kimlik tablolarını (`staff_users`, `staff_sessions`, `memberships`) okuyan ve yazan `SECURITY DEFINER` işlevlerin sahibi. `qr_staff` bu tablolara doğrudan erişemez.
- Her işlem başında API **`enter_staff(anahtar)`** işlevini çağırır ve **ham** oturum anahtarını verir; işlev özetini kendi içinde alır, süresi dolmamış oturumu bulur ve işlem süresince geçerli bağlamı kurar. Veritabanında duran özet (yedek veya günlük sızıntısı) tek başına kimliğe bürünmeye yetmez. Bu çağrı, parametreleri sunucu günlüğüne düşmeyecek biçimde yapılır ve bu bir testle korunur.
- **`current_staff()`** ve **`staff_role()`** (`SECURITY DEFINER`, `STABLE`) bağlamdaki oturumdan kişiyi ve oturumun seçili işletmesindeki etkin rolü döndürür. `current_tenant()` yönetim bağlamında oturumun işletmesidir; `qr_staff` için `qr.tenant` ve `qr.actor` ayarları dikkate alınmaz, uydurulamaz.
- `qr_staff` için bütün satır güvenliği kuralları `tenant_id = (SELECT current_tenant()) AND (SELECT staff_role()) IS NOT NULL` biçimindedir; yazma kuralları ayrıca rol ister. Alt sorgu biçimi işlevin satır başına değil sorgu başına bir kez çalışmasını sağlar; liste sorgularının planı testle denetlenir.
- `settings_history` ve denetim kaydı kişiyi `current_staff()` üzerinden alır, uygulamadan almaz.
- Kaynaklar `version` sütunu taşır ve her güncellemede veritabanı artırır (C kapanışında tabana eklendi).
- Q2 kapanır: sahip rolünün `qr_directory` ve `qr_identity` rollerine geçişi, işlevler devredildikten sonra geri alınır.
- **Kilit sırası:** yönetim işlemleri misafir akışıyla aynı sırayı izler (ziyaret, sonra şube); para birimi değişimi yalnız `READ COMMITTED` altında kabul edilir.

## Denetim kaydı (V6)

- **`audit_log`** yalnız eklenir (`reject_change`): `tenant_id`, `actor_id`, `session_id`, `action`, `entity`, `entity_id`, `before`, `after` (yalnız değişen alanlar), `occurred_at`, `correlation_id`.
- Yönetim tablolarındaki değişiklikleri **tetikleyici** yazar; API unutamaz. Parola özeti, oturum özeti ve QR anahtar özeti gibi alanlar kayda girmez.
- Kimlik olayları (başarılı ve başarısız giriş, çıkış, parola değişimi, rol değişimi, davet) kimlik işlevlerinin içinde yazılır. İşletmeye bağlı olmayan olaylar (giriş, parola) ayrı bir platform tablosunda (`auth_events`) durur; başarısız girişte e-posta düz metin tutulmaz (özet).
- `OWNER` kendi işletmesinin kaydını okuyabilir; kimse değiştiremez. Saklama süresi I aşamasında belirlenir.

## Yönetim API'si

- Önek `/v1/admin`. Misafir uçlarıyla aynı uygulamada ayrı modül ve ayrı havuz; izinli rota listesi ve günlük maskeleme kuralları aynen geçerli.
- Uçlar: `auth` (giriş, çıkış, ben, işletme seçimi), `brands`, `branches`, `areas`, `points`, `qr-links` (oluştur, yenile, iptal; ham anahtar yalnız oluşturma yanıtında bir kez döner), `settings/{scope}/{id}`, `products`, `menus`, `sections`, `items`, `option-groups`, `choices`, `translations`, `staff`, `audit`.
- **Eşzamanlılık:** her kaynak `version` taşır; güncelleme `If-Match` ister, uyuşmazlıkta `412 VERSION_MISMATCH` döner (son yazan kazanır yok).
- **Yineleme:** oluşturma uçları `Idempotency-Key` kabul eder.
- **Silme:** kayıt silinmez, arşivlenir. Açık ziyareti olan nokta arşivlenemez; siparişte kullanılmış ürün arşivlenir ama kopyaları turda kalır.
- **Doğrulama:** `zod` şemaları `@qr/domain` sınırlarını kullanır. Hata biçimi misafir API'siyle aynıdır.
- Fiyat ve satış durumu değişimi açık sepetleri bozmaz: misafir mevcut `PRICE_CHANGED` ve `ITEM_UNAVAILABLE` akışıyla yeniden onaylar. Para birimi değişimi açık ziyaret varken reddedilir (dış denetim D2).

## Panel

`apps/panel` ayrı bir Next.js uygulamasıdır: ayrı kaynak, ayrı içerik güvenlik kuralı, misafir mağazasıyla çerez paylaşmaz. Bu aşamada işlevsel ve erişilebilir olması yeterlidir; görsel yön F aşamasında gelir. Ekranlar: giriş, işletme seçimi, yapı ağacı, nokta ve QR yönetimi (yazdırılabilir QR çıktısı), menü düzenleme, ayarlar, personel, denetim kaydı.

## Kabul ölçütleri

- **Kiracı ayrımı:** rota tablosundan üretilen test, her yönetim ucunu başka işletmenin kimliğiyle dener; hepsi `404` döner ve hiçbir satır değişmez. Aynı deneme doğrudan `qr_staff` bağlantısıyla, uydurulmuş `qr.tenant` ve `qr.session` değerleriyle yapılır; veritabanı reddeder.
- **Yetki:** rol × eylem matrisi baştan sona sınanır. `MANAGER` personel yönetemez, `STAFF` yazamaz, kimse kendi rolünü yükseltemez, son `OWNER` kaldırılamaz (iki sahibin birbirini eşzamanlı düşürmesi ve kişinin devre dışı bırakılması dahil).
- **Oturum:** süresi dolan, kapatılan ve devre dışı kişiye ait oturum reddedilir; girişte anahtar yenilenir; çerez bayrakları doğrulanır; `Origin` eşleşmeyen yazma isteği reddedilir.
- **Giriş:** bilinen ve bilinmeyen e-posta aynı yanıtı ve benzer süreyi verir; sınır aşımında `429`; parola özeti hiçbir işlevin dönüş değerinde, yanıtta ve günlükte yer almaz; `qr_staff` kimlik tablolarını doğrudan okuyamaz.
- **Denetim kaydı:** her yazma ucunun tam bir kayıt bıraktığı rota tablosundan üretilen testle doğrulanır; kayıt değiştirilemez ve silinemez.
- **Eşzamanlılık:** aynı kaynağa eşzamanlı iki güncellemeden biri `412` alır.
- **Uçtan uca:** panelden fiyat değiştirilir, açık sepetli misafir yeniden onay ister (T10 gerçek yazma yoluyla kapanır).
