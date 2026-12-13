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

- **`staff_users`** platform düzeyindedir (kiracıya bağlı değildir): `id`, `email` (küçük harfe indirilmiş, benzersiz), `password_hash`, `display_name`, `disabled_at`, `password_changed_at`. Bir kişi birden çok işletmede çalışabilir.
- **`memberships`** kişiyi işletmeye bağlar: `tenant_id`, `user_id`, `role`, isteğe bağlı `branch_id` (doluysa yetki o şubeyle sınırlıdır), `revoked_at`. `(tenant_id, user_id)` etkin üyelikte tektir.
- **Roller:** `OWNER` (her şey, personel ve rol yönetimi dahil), `MANAGER` (menü, yapı, ayar, QR; personel yönetemez), `STAFF` (E aşamasında sipariş ve adisyon işlemleri; D'de yalnız okuma). İzin tablosu `@qr/domain` içinde tek kaynaktır: `can(role, action)`. API ve panel aynı tabloyu kullanır; veritabanı ayrıca zorlar.
- **Değişmezler (veritabanında):** bir işletmenin son etkin `OWNER` üyeliği kaldırılamaz ve düşürülemez. Kimse kendi rolünü değiştiremez. `MANAGER`, `OWNER` atayamaz.
- Kendi kendine kayıt yoktur. İlk `OWNER` komut satırıyla oluşturulur (`pnpm staff:create`); sonrakiler davetle gelir (K4).

## Parola ve oturum

- **Parola:** Node'un yerleşik `scrypt` işleviyle (N=2^17, r=8, p=1, 16 bayt tuz), sürümlü biçimde saklanır (`scrypt$v1$…`), böylece parametreler sonradan yükseltilebilir. Yeni bağımlılık eklenmez. En az 12 karakter; en yaygın parolalar listesiyle karşılaştırma. Doğrulama sabit zamanlı karşılaştırma kullanır; bilinmeyen e-postada da aynı maliyetli hesap yapılır (hesap varlığı sızmaz).
- **Oturum:** 256 bitlik rastgele anahtar; veritabanında yalnız SHA-256 özeti durur (`staff_sessions`). Çerez `__Host-qr-staff`: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. Boşta kalma süresi 12 saat, mutlak süre 30 gün. Girişte her zaman yeni oturum açılır (oturum sabitleme yok). Parola değişimi ve devre dışı bırakma kişinin tüm oturumlarını kapatır.
- **İstek sahteciliği:** durum değiştiren isteklerde `Origin` başlığı izinli kaynakla eşleşmeli ve `X-QR-Panel: 1` başlığı bulunmalıdır. Yönetim uçları başka kaynaktan çağrıya (CORS) kapalıdır.
- **Giriş sınırı:** adres başına ve hesap başına ayrı kova. Hesap kilitlenmez (kilitleme saldırganın elinde hizmet engelleme aracıdır); yalnız yavaşlatılır. Yanıt, hata nedenini ayırt ettirmez.
- İki adımlı doğrulama (TOTP) bu aşamada yoktur; I aşamasında `OWNER` için zorunlu hale getirilecek şekilde teknik borca yazılır.

## Veritabanında zorlama

Misafir API'sindeki zayıflık (R6) burada tekrarlanmaz: veritabanı, uygulamanın bildirdiği kimliğe değil yalnız canlı bir oturuma güvenir.

- Yeni giriş rolü **`qr_staff`**: yönetim API'sinin ayrı bağlantı havuzu. Misafir rolü `qr_runtime` yönetim tablolarına yazamaz; `qr_staff` misafir yazma yollarını kullanamaz.
- Yeni girişsiz rol **`qr_identity`**: kimlik tablolarının (`staff_users`, `staff_sessions`, `memberships`) okunmasını sağlayan `SECURITY DEFINER` işlevlerin sahibi. `qr_staff` bu tabloları doğrudan okuyamaz; parola özeti hiçbir sorguyla dışarı çıkmaz (doğrulama için özet yalnız giriş işlevinden döner).
- Her işlem başında API `qr.session` ayarına oturum özetini, `qr.tenant` ayarına seçili işletmeyi yazar. **`current_staff()`** işlevi (`SECURITY DEFINER`, `STABLE`) bu özetle süresi dolmamış oturumu bulur ve kişi kimliğini döndürür; oturum yoksa `NULL`. **`staff_role()`** bu kişi ile `current_tenant()` için etkin üyeliğin rolünü döndürür.
- `qr_staff` için bütün satır güvenliği kuralları `tenant_id = current_tenant() AND staff_role() IS NOT NULL` koşulunu taşır; yazma kuralları ayrıca rol ister (`staff_role() IN ('OWNER','MANAGER')`). Böylece ayar değerini uyduran bir sorgu, geçerli bir oturum özetini bilmeden hiçbir satıra ulaşamaz; geçerli oturumla da yalnız üyesi olduğu işletmeye ulaşır.
- `current_actor()` yönetim bağlamında `current_staff()` değerini kullanır; `settings_history` ve denetim kaydı kişiyi buradan alır, uygulamadan almaz.
- Q2 kapanır: sahip rolünün `qr_directory` ve `qr_identity` rollerine geçişi, işlevler devredildikten sonra geri alınır.

## Denetim kaydı (V6)

- **`audit_log`** yalnız eklenir (`reject_change`): `tenant_id`, `actor_id`, `session_id`, `action`, `entity`, `entity_id`, `before`, `after` (yalnız değişen alanlar), `occurred_at`, `correlation_id`.
- Yönetim tablolarındaki değişiklikleri **tetikleyici** yazar; API unutamaz. Parola özeti, oturum özeti ve QR anahtar özeti gibi alanlar kayda girmez.
- Kimlik olayları (başarılı ve başarısız giriş, çıkış, parola değişimi, rol değişimi, davet) kimlik işlevlerinin içinde yazılır. Başarısız girişte e-posta düz metin tutulmaz (özet).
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
- **Yetki:** rol × eylem matrisi baştan sona sınanır. `MANAGER` personel yönetemez, `STAFF` yazamaz, kimse kendi rolünü yükseltemez, son `OWNER` kaldırılamaz (eşzamanlı iki kaldırma dahil).
- **Oturum:** süresi dolan, kapatılan ve devre dışı kişiye ait oturum reddedilir; girişte anahtar yenilenir; çerez bayrakları doğrulanır; `Origin` eşleşmeyen yazma isteği reddedilir.
- **Giriş:** bilinen ve bilinmeyen e-posta aynı yanıtı ve benzer süreyi verir; sınır aşımında `429`; parola özeti hiçbir yanıtta ve günlükte yer almaz.
- **Denetim kaydı:** her yazma ucunun tam bir kayıt bıraktığı rota tablosundan üretilen testle doğrulanır; kayıt değiştirilemez ve silinemez.
- **Eşzamanlılık:** aynı kaynağa eşzamanlı iki güncellemeden biri `412` alır.
- **Uçtan uca:** panelden fiyat değiştirilir, açık sepetli misafir yeniden onay ister (T10 gerçek yazma yoluyla kapanır).
