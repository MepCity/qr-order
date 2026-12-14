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
- **Değişmezler (veritabanında):** bir işletmenin son etkin `OWNER` üyeliği kaldırılamaz ve düşürülemez; "etkin" hem üyeliğin hem kişinin devre dışı olmaması demektir, bu yüzden kişiyi devre dışı bırakmak da aynı denetimden geçer. Her üyelik değişikliği önce işletmenin kilit satırını alır (`identity.tenant_locks`; K1 notu), denetimleri ondan sonra yapar; böylece iki sahibin birbirini eşzamanlı düşürmesi ikisini birden geçiremez, düşürülmekte olan bir sahip de bu arada kimseyi değiştiremez. Kimse kendi rolünü değiştiremez. Üyelikleri yalnız o anda `OWNER` olan değiştirir.
- Kendi kendine kayıt yoktur. İlk `OWNER` komut satırıyla oluşturulur (`pnpm staff:create`); sonrakiler davetle gelir (K4).
- **Platform operatörü** (işletme açma, askıya alma) bu aşamanın kapsamında değildir; I aşamasında ayrı bir rol ve ayrı bir giriş yoluyla gelir. O zamana kadar işletme açılışı komut satırıyla yapılır.

## Parola ve oturum

- **Parola:** Node'un yerleşik `scrypt` işlevi (N=2^17, r=8, p=1, 16 bayt tuz, `maxmem` 256 MiB; bu parametreler 128 MiB bellek ister, varsayılan sınır yetmez). Aynı anda en çok iki türetme çalışır; hız sınırı türetmeden önce uygulanır. Geçerli maliyet veritabanındaki tek satırlık politikadır (`identity.kdf_policy`); her hesap kendi parametreleriyle saklanır ve politika yükseltilince ilk başarılı girişte yeniden türetilir. Yeni bağımlılık eklenmez. En az 12 karakter; yaygın parolalar reddedilir.
- **Parola özeti veritabanından çıkmaz.** Giriş iki adımdır: birinci işlev e-posta için yalnız tuzu ve parametreleri döndürür (bilinmeyen e-postada e-postadan türetilmiş kararlı, sahte bir tuz); API anahtarı türetir; ikinci işlev türetilmiş anahtarın SHA-256 özetini saklanan doğrulayıcıyla sabit zamanlı karşılaştırır ve eşleşirse oturumu açar. Ele geçirilmiş bir API bağlantısı doğrulayıcı toplayamaz; sızan bir yedekteki doğrulayıcı ise giriş için kullanılamaz (türetilmiş anahtar değil, onun özetidir).
- **Oturum:** 256 bitlik rastgele anahtar; veritabanında yalnız SHA-256 özeti durur (`staff_sessions`). Çerez `__Host-qr-staff`: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. Boşta kalma süresi 12 saat, mutlak süre 30 gün. Son görülme zamanı en çok beş dakikada bir, ayrı bir yazmayla güncellenir; yalnız gerçek personel istekleri günceller. Canlı akış oturumu `identity.enter_staff_passive` ile, görülme yazmadan ve salt okunur işlemde denetler: açık kalan bir pano oturumu canlı tutmaz (karar 48). Oturum bitince veya üyelik değişince `qr_staff_session` bildirimi akışları hemen yeniden doğrulatır. Girişte her zaman yeni oturum açılır (oturum sabitleme yok). Parola değişimi ve devre dışı bırakma kişinin tüm oturumlarını kapatır. Kişi kendi oturumlarını listeleyebilir, tekini veya tümünü kapatabilir.
- **Seçili işletme oturum satırında tutulur** (`staff_sessions.tenant_id`); işletme değiştirmek üyeliği doğrulayan bir işlevle yapılır. API işletmeyi istekten değil oturumdan alır.
- **İstek sahteciliği:** durum değiştiren isteklerde `Origin` başlığı izinli kaynakla eşleşmeli ve `X-QR-Panel: 1` başlığı bulunmalıdır. Yönetim uçları başka kaynaktan çağrıya (CORS) kapalıdır.
- **Giriş sınırı:** API’de adres başına, hesap ve adres başına kova ve hesabın toplamı için yalnız bekleten geniş bir kova; veritabanında `login_verify` içinde hesap başına yavaşlatma (doğrudan `qr_staff` bağlantısına karşı da). Hesap kilitlenmez (kilitleme saldırganın elinde hizmet engelleme aracıdır); yalnız yavaşlatılır. Yanıt, hata nedenini ayırt ettirmez. Katmanların ayrı ayrı neyi güvence altına aldığı: [kararlar.md](kararlar.md) 15.
- **Davet (K4):** veritabanının ürettiği 256 bitlik, yalnız özeti saklanan, tek kullanımlık anahtar; e-postaya, role, işletmeye ve davet edene bağlıdır, 72 saat geçerlidir. Ham anahtar yalnız posta kuyruğunda durur, teslimi worker `qr_mailer` rolüyle yapar; yerelde bağlantı günlüğe yazılır. Hesabı olan adres daveti yalnız oturum açarak kabul eder.
- **Parola sıfırlama (K4):** veritabanının ürettiği 256 bitlik, yalnız özeti saklanan, tek kullanımlık anahtar, 1 saat; her adrese aynı yanıt; tamamlanınca hesabın bütün oturumları kapanır; parola başka yoldan değişirse açık sıfırlama geçersizleşir.
- İki adımlı doğrulama (TOTP) bu aşamada yoktur; I aşamasında `OWNER` için zorunlu hale getirilecek şekilde teknik borca yazılır.

## Veritabanında zorlama

Misafir API'sindeki zayıflık (R6) burada tekrarlanmaz: veritabanı, uygulamanın bildirdiği kimliğe değil yalnız canlı bir oturuma güvenir.

- Yeni giriş rolü **`qr_staff`**: yönetim API'sinin ayrı bağlantı havuzu. Misafir rolü `qr_runtime` yönetim tablolarına yazamaz; `qr_staff` misafir yazma yollarını kullanamaz.
- Yeni girişsiz rol **`qr_identity`**: `identity` şemasının ve içindeki her şeyin (kimlik tabloları, `SECURITY DEFINER` işlevler, tetikleyici işlevleri) sahibi. `qr_staff` bu tablolara doğrudan erişemez; göç penceresi kapandıktan sonra `qr_owner` da erişemez ve hiçbirini değiştiremez.
- Her işlem başında API **`identity.enter_staff(anahtar)`** işlevini çağırır ve **ham** oturum anahtarını verir; işlev özetini kendi içinde alır, süresi dolmamış oturumu bulur ve işlem süresince geçerli bağlamı kurar. Veritabanında duran özet (yedek veya günlük sızıntısı) tek başına kimliğe bürünmeye yetmez. Bu çağrı, parametreleri sunucu günlüğüne düşmeyecek biçimde yapılır ve bu bir testle korunur.
- **`identity.current_staff()`**, **`identity.staff_tenant()`** ve **`identity.staff_role()`** (`SECURITY DEFINER`, `STABLE`) bağlamdaki oturumdan kişiyi, işlemin başında sabitlenen işletmeyi ve oradaki etkin rolü döndürür. `current_tenant()` yönetim bağlamında bu işletmedir; `qr_staff` için `qr.tenant` ve `qr.actor` ayarları dikkate alınmaz, uydurulamaz.
- `qr_staff` için bütün kısıtlayıcı satır güvenliği kuralları `tenant_id = (SELECT identity.staff_tenant()) AND (SELECT identity.staff_allows('<eylem>'))` biçimindedir; okuma ve yazma ayrı eylem ister. Alt sorgu biçimi işlevin satır başına değil sorgu başına bir kez çalışmasını sağlar; liste sorgularının planı testle denetlenir.
- `settings_history` ve denetim kaydı kişiyi `current_staff()` üzerinden alır, uygulamadan almaz.
- Kaynaklar `version` sütunu taşır ve her güncellemede veritabanı artırır (C kapanışında tabana eklendi).
- Q2 kapandı (K1): sahip rolünün `qr_directory` ve `qr_identity` rollerine üyeliği yalnız göç penceresinde vardır, göçlerden sonra geri alınır; kimlik nesneleri `qr_identity`’nin şemasında olduğu için pencere kapalıyken `qr_owner`’ın değiştirebileceği bir kimlik nesnesi kalmaz. Kalan riskler K1 notlarındadır.
- **Kilit sırası:** yönetim işlemleri misafir akışıyla aynı sırayı izler (ziyaret, sonra şube); para birimi değişimi yalnız `READ COMMITTED` altında kabul edilir.

## K1 uygulama notları ve sapmalar

Ayrıntı: [veri-modeli.md](veri-modeli.md) K1 notları, [kararlar.md](kararlar.md) 15, [api.md](api.md).

- **Bağlam:** `identity.enter_staff` ham anahtarı, o işleme özgü bir işareti ve oturumun seçili işletmesini işlem süresince geçerli `qr.staff` ayarına yazar; bağlam işlevleri her çağrıda anahtarın özetini alıp canlı oturumu ve sabitlenen işletmedeki üyeliği yeniden arar. Ayrı bir bağlam tablosu veya imzalı değer yerine bu seçildi: ayarı elle yazmak, zaten ham anahtarı bilmeyi gerektirir. Kabul ölçütündeki `qr.session` diye bir ayar yoktur; uydurma denemeleri `qr.tenant`, `qr.actor`, `qr.staff` (özet, başka işlemin işareti, işaretsiz, üyesi olunmayan işletme) ve ilgisiz adlarla yapılır.
- **Şema:** kimlik nesnelerinin hepsi `identity` şemasındadır, sahibi `qr_identity`’dir; ortak yardımcıların (`touch_updated_at`, `reject_change`, bayt karşılaştırma, oturum süresi, izin tablosu) kimliğe özel kopyaları vardır. Kimlik kodu `public` tablolarını okumaz: işletme adları `qr_staff`’ın `tenants` üzerindeki kuralıyla (üyesi olduğu işletmeler) okunur.
- **Kilit:** son sahip ve rol değişimi denetimleri işletme satırı yerine `identity.tenant_locks` satırını kilitler (`public.tenants` okunmaz). Rol değiştiren işlevler kilidi üyelik satırına dokunmadan önce alır; tetikleyici kilitten sonra işlemi yapanın hâlâ `OWNER` olduğunu yeniden okur. Yalnız `READ COMMITTED` altında kabul edilir (her denetim taze görüntü ister). Eşzamanlı karşılıklı düşürme ve düşürülürken sahip atama iki bağlantıyla sınanır.
- **Maliyet ve sahte giriş:** maliyeti çağıran değil veritabanı belirler (`identity.kdf_policy`; `login_challenge` yalnız adres alır). Bilinmeyen ve kapalı adres politika maliyetini görür, yeni hesaplar da onunla oluşturulur. Politika yükseltilince eski hesaplar ilk başarılı girişlerine kadar eski maliyeti döndürür, bu da o adreste bir hesap bulunduğunu gösterir; hesap giriş yapınca yeni maliyete geçer (`rehash_staff_password`, parolayı yeniden doğrular). Parola değişimini beklemek gerekmez.
- **Platform rolü:** `create_first_owner` ve `disable_staff_user` `qr_identity`’ye aittir, `qr_owner` bunları `qr_platform` üyeliğiyle çalıştırır (bkz. veri-modeli.md). Hesabı olan bir adresle `create_first_owner` reddedilir (`staff_users_email_exists`); var olan hesabın parolası değişmez, başka işletmeye katılım davetle olur (K4). K4 öncesinde rol değişimi için en küçük iki işlev de vardır: `set_member_role`, `revoke_member` (yalnız `OWNER`, kendisi hariç); uçları K4’te gelir.
- **Yerel http:** yerel denemede (`QR_MODE=local`) API panelin `http://127.0.0.1:3182` kaynağını kabul eder ve çerez `qr-staff` adıyla `Secure` olmadan verilir (`QR_STAFF_COOKIE_INSECURE=1`). Tarayıcılar `__Host-` önekini `Secure` olmadan kabul etmez. Bu ayar yerel kip dışında açılışta reddedilir.
- **Uç ekleri:** `DELETE /sessions` (öteki oturumların hepsi) ve `DELETE /sessions/{id}` (tek oturum) ayrı uçtur; parola değişimi `POST /password`. Oturum listesi bitiş zamanını da verir.
- **Denetim kaydında kimlik olayları:** giriş, çıkış, oturum kapatma, işletme değişimi, parola değişimi, yeniden türetme ve devre dışı bırakma `identity.auth_events`’e yazılır; rol değişimi ve üyelik geri alma işletmeye ait olduğu için `identity.audit_log`’a (üyelik tetikleyicisi) yazılır.
- **Kalan riskler (pencere kapalıyken `qr_owner`):** kendi tablolarının (`public`) sahibi olarak verileri doğrudan yazabilir (her satır denetim kaydına geçer, kişi olarak yalnız kendi bildirdiği `qr.actor` görünür), `TRUNCATE` ile kayıt bırakmadan silebilir (satır tetikleyicisi çalışmaz), `public` işlevlerini (`current_tenant`, `touch_updated_at`, ayar geçmişi) değiştirebilir. Bu işlevler personel işlemlerinde `qr_staff` yetkisiyle çalıştığı için, değiştirilmiş bir `public` işlevi canlı bir personel işleminin içinden o personelin yapabildiğini yapabilir; kimlik tablolarına ve doğrulayıcılara yine erişemez. `audit` tetikleyicisini kaldırma, kapatma, başka işleve bağlama veya tabloyu yeniden adlandırma, süper kullanıcıya ait olay tetikleyicisi (`qr_guard.keep_audit`) tarafından geri alınır (test).

## K4 uygulama notları ve sapmalar

Ayrıntı: [api.md](api.md) K4, [veri-modeli.md](veri-modeli.md) K4 notları, [kararlar.md](kararlar.md) 21–26. Geçişler `0007_staff_admin.sql` ve `0008_admin_requests.sql`; `0006` yerinde değişti (üyelik `version`, kimlik denetim işlevi `audit_identity`, yeni `auth_events` türleri, aynı rolde no-op, davetle kendi üyeliğini açma istisnası). Yeni giriş rolü `qr_mailer` (provizyon, `QR_MAILER_PASSWORD`).

- **Devre dışı bırakma işletme sahibinde değildir.** Hesap platform düzeyindedir; bir işletmenin sahibi kişiyi yalnız kendi işletmesinden çıkarabilir (üyeliği geri alır). Hesabı kapatmak platform aracıdır (`identity.disable_staff_user`).
- **Davet anahtarı tutanında hesap bilgisi:** `inspect` yalnız rolü, bitişi ve oturum gerekip gerekmediğini (`signInRequired`) söyler; bunu yalnız o adrese gönderilmiş anahtarı tutan öğrenir. Davet eden hesap varlığını öğrenmez; etkin üye olan adres için 409 alır, bu zaten görebildiği üye listesidir. İşletme adı gösterilmez: kimlik kodu `public` şemasını okumaz.
- **Davet edenin sahipliği biterse** (rolü düşürülür, üyeliği geri alınır, hesabı kapanır) açtığı davetler o işlemde geri alınır; kabul ayrıca davet edeni yeniden arar. Eşzamanlı rol düşürme ile kabulde kabul işletme kilidini bekler ve geri alınmış daveti bulur (iki bağlantılı test).
- **Hesabı olan adres:** davet yalnız o hesabın oturumuyla kabul edilir (`POST /v1/admin/invitations/join`); oturumsuz kabul 409 `SIGN_IN_REQUIRED`, başka hesabın oturumu 404. Parolaya dokunulmaz.
- **`lastSeenAt`:** kişinin bu işletme seçiliyken açık olan oturumlarının son etkinliğidir; başka işletmelerdeki etkinliği gösterilmez.
- **Sıfırlamada zaman farkı:** yanıt gövdesi, durumu ve başlıkları aynıdır, posta beklenmez; bilinen adreste veritabanı bir satır kilitleyip iki satır yazar. Bu küçük süre farkı ölçülmedi ve kapatılmadı.
- **Posta:** `QR_MAIL_MODE=log|disabled` (varsayılan `disabled`). API `disabled` iken davet ve sıfırlama açmaz (503). Worker `mail` komutu `log` kipini yalnız `QR_MODE=local` ve geri dönüş adresindeki panelle çalıştırır; `pnpm demo` 10 saniyede bir çalıştırır.
- **Yapılmayanlar:** gerçek posta bağdaştırıcısı, davette işletme adı, davet ve sıfırlama satırlarının temizliği (posta satırları temizlenir).

## Denetim kaydı (V6)

- **`identity.audit_log`** yalnız eklenir (`identity.reject_change`): `tenant_id`, `actor_id`, `session_id`, `action`, `entity`, `entity_id`, `before`, `after` (yalnız değişen alanlar), `occurred_at`, `correlation_id`.
- Yönetim tablolarındaki değişiklikleri **tetikleyici** yazar; API unutamaz. Kayda yalnız `identity.audited_tables` listesinde izinli sütunlar girer; listede ne izinli ne de bilerek dışarıda bırakılmış olarak geçen bir sütun şema testini düşürür. QR anahtar özeti gibi alanlar böylece kayda girmez.
- Kimlik olayları (başarılı ve başarısız giriş, çıkış, parola değişimi, rol değişimi, davet) kimlik işlevlerinin içinde yazılır. İşletmeye bağlı olmayan olaylar (giriş, parola) ayrı bir platform tablosunda (`auth_events`) durur; başarısız girişte e-posta düz metin tutulmaz (özet).
- `OWNER` kendi işletmesinin kaydını okuyabilir; kimse değiştiremez. Saklama süresi I aşamasında belirlenir.

## Yönetim API'si

- Önek `/v1/admin`. Misafir uçlarıyla aynı uygulamada ayrı modül ve ayrı havuz; izinli rota listesi ve günlük maskeleme kuralları aynen geçerli.
- Uçlar: `auth` (giriş, çıkış, ben, işletme seçimi, oturumlar, parola, davet kabulü, parola sıfırlama), `brands`, `branches`, `areas`, `points`, `qr-links` (oluştur, listele, iptal; ham anahtar yalnız oluşturma yanıtında bir kez döner), `settings/{scope}/{id}` (kapsam: işletme, şube, alan, nokta; marka kapsamı yoktur), `products`, `menus` (altında `sections`, `items`, `choice-overrides`), `menu-bindings`, `option-groups`, `choices`, `staff`, `invitations`, `audit`. Tam liste `apps/api/src/http.ts` içindeki `ROUTES`'tur; yetki ve denetim kaydı testleri bu listeden üretilir (`admin-route-matrix.ts`), listede karşılığı olmayan yeni uç testi düşürür.
- **Yapılmadı:** ayrı çeviri ucu (`translations`; çok dilli metinler kaynağın kendi gövdesinde `{ dil: metin }` olarak yazılır) ve QR bağlantısını yerinde "yenileme" (yenisi oluşturulur, eskisi iptal edilir).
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
