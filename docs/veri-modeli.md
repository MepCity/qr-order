# Veri modeli tasarımı (B aşaması)

Durum: B1 uygulandı (şema, roller, geçişler, ayarlar, menü, QR anahtarları, örnek veri). Ziyaret yaşam döngüsü (`AUTO`/`STAFF`/`STAY` davranışı), oturum hız sınırı ve temizlik işi B2’ye kaldı; o zamana kadar ziyaretleri örnek veri açar. Uygulamadaki sapmalar en altta.

## Hedefler

1. Bir işletme birden çok marka ve şube taşıyabilir; şubelerin menüsü ve fiyatı farklı olabilir.
2. Ayarlar işletme → şube → alan → servis noktası sırasıyla devralınır.
3. QR, tahmin edilemeyen ve yenilenebilen bir anahtardır; görünen etiketten bağımsızdır.
4. Şema sürümlüdür; çalışma rolleri tablo sahibi değildir.
5. Yeni kanal veya servis noktası türü eklemek şema değişikliği gerektirmez.

## Hiyerarşi

| Tablo            | Luwi örneği                   | Not                                                                        |
| ---------------- | ----------------------------- | -------------------------------------------------------------------------- |
| `tenants`        | Aramis Group (müşteri hesabı) | Veri ayrımının sınırı. Tüm tablolarda `tenant_id` bulunur.                 |
| `brands`         | Luwi House Coffee, Livinton   | Görsel kimlik ve görünen ad. Tema verisi burada tutulur.                   |
| `branches`       | Ataşehir, Kadıköy             | Saat dilimi, para birimi, sunulan diller.                                  |
| `areas`          | Salon, Bahçe, Otel, Workinton | Şubenin altında. Tür alanı serbest metin değil, alan kuralları listesidir. |
| `service_points` | Masa 12, Oda 204              | `kind`: `TABLE`, `ROOM`, `PICKUP`, `DESK`. Etiket yalnız gösterim içindir. |
| `qr_links`       | Masa 12'nin basılı QR'ı       | Anahtarın yalnız SHA-256 özeti saklanır. İptal ve yenileme desteklenir.    |

Kafe ile otelin aynı tüzel kişi olup olmadığı bilinmiyor. Ayrıysa iki ayrı `tenant` olarak kurulur ve oda hesabı, işletmeler arası bir bağlantı olarak H aşamasında ele alınır. Model iki durumu da karşılar.

`CAFE` / `ROOM` kanal ayrımı kalkar. Ödeme ve onay davranışını servis noktasının türü değil, o noktaya çözülen ayarlar belirler.

## QR anahtarı ve erişim

- Anahtar 128 bit rastgeledir ve adreste taşınır: `/q/{anahtar}`. API yolları `/v1/q/{anahtar}/…` olur.
- Sunucu anahtarın özetini `SECURITY DEFINER` bir işlevle arar ve işletme bağlamını buradan kurar. Bilinmeyen ve iptal edilmiş anahtar aynı 404 yanıtını alır.
- Sipariş kapalıyken menü görüntülenebilir; yanıt siparişin kapalı olduğunu ve nedenini bildirir. Böylece kapalı nokta ile bilinmeyen nokta ayrımı yalnız geçerli anahtar sahibine görünür.
- Bir servis noktasının birden çok etkin anahtarı olabilir (yeniden basım sırasında geçiş süresi).
- Oturum açma, IP ve servis noktası başına hız sınırına tabidir. Sınır bellek içi tutulur ve bir arayüzün arkasındadır; birden çok sunucuya geçildiğinde paylaşımlı depoyla değiştirilir.

## Ziyaret yaşam döngüsü

`visits` bir servis noktasındaki misafir grubunu temsil eder. Açılış biçimi ayardır:

- `AUTO`: ilk okutmada açılır, son hareketten sonra ayarlanan süre dolunca kapanır (kafe masası varsayılanı).
- `STAFF`: personel açar ve kapatır.
- `STAY`: aktif konaklamaya bağlıdır (oda; H aşamasında bağlanır, o zamana kadar `STAFF` gibi davranır).

Süresi dolan ziyaret ve misafir oturumlarını zamanlanmış bir iş kapatır ve temizler.

## Ayarlar

Her hiyerarşi düğümünün en çok bir ayar belgesi vardır: `settings(tenant_id, scope_type, scope_id, document jsonb, version)`. Belgenin şeması `@qr/domain` içinde tanımlıdır ve hem yazarken hem okurken doğrulanır.

Çözümleme kökten yaprağa birleştirir:

- Tekil değerlerde en alttaki tanım geçerlidir (ör. ziyaret açılış biçimi, harcama limiti).
- İzin listelerinde alt düzey yalnız daraltabilir (ör. ödeme yöntemleri). Kesişim boşsa sipariş kapanır.
- İşletmenin gerçekten işleyebildiği yöntemler (bağlı sağlayıcılar) ayrıca kesişime girer. Karşılığı olmayan ayar yazılırken reddedilir.

Her sipariş turu, çözülmüş ayarların o anki kopyasını ve sürümünü saklar (bugünkü davranış korunur).

İlk ayar anahtarları: sipariş açık/kapalı, ödeme yöntemleri, ziyaret açılış biçimi ve boşta kalma süresi, personel onayı, garson çağırma, sipariş notu, servis saatleri, harcama limiti.

## Menü

| Tablo           | İçerik                                                                                  |
| --------------- | --------------------------------------------------------------------------------------- |
| `products`      | İşletme düzeyinde ürün kartı: çok dilli ad ve açıklama, vergi oranı, hazırlık istasyonu |
| `menus`         | Adlandırılmış menü (ör. "Ataşehir", "Kadıköy", "Oda servisi")                           |
| `menu_sections` | Menü içindeki kategori ve sırası                                                        |
| `menu_items`    | Ürünün bir menüdeki yeri: kategori, sıra, fiyat (kuruş), satış durumu                   |
| `menu_bindings` | Hangi şube, alan veya servis noktasının hangi menüyü kullandığı (en alttaki geçerli)    |

Çok dilli metinler `{ "tr": "…", "en": "…" }` biçiminde `jsonb` tutulur; şubenin varsayılan dili zorunludur. `name` / `name_en` sütun çifti kalkar, üçüncü dil şema değişikliği gerektirmez.

Vergi oranı baz puan olarak tamsayıdır (ör. `1000` = %10). Seçenekler ve set menüler C aşamasında bu modele eklenir.

## Roller ve geçişler

| Rol          | Kullanım                                   | Yetki                                                          |
| ------------ | ------------------------------------------ | -------------------------------------------------------------- |
| `qr_owner`   | Geçişleri çalıştırır, tabloların sahibidir | Süper kullanıcı değildir. Uygulama bu rolle bağlanmaz.         |
| `qr_runtime` | Misafir API'si                             | Bugünkü dar yetkiler. `BYPASSRLS` yoktur.                      |
| `qr_staff`   | Personel ve yönetim API'si (D aşaması)     | Yazma yetkileri; yine satır düzeyinde güvenlik altındadır.     |
| `qr_worker`  | Zamanlanmış işler ve outbox (E aşaması)    | İşletmeler arası okuma gerektiren işler için ayrı politikalar. |

Tüm tablolarda `FORCE ROW LEVEL SECURITY` açılır; sahip rolü dahil hiçbir rol ayrımı kendiliğinden aşamaz.

Geçişler `packages/database/migrations` altında sıra numaralı düz SQL dosyalarıdır ve yalnız ileri yönlüdür. Küçük bir çalıştırıcı, uygulanan dosyaları sağlama toplamıyla `schema_migrations` tablosuna yazar, eşzamanlı çalışmayı danışma kilidiyle engeller ve değişmiş bir eski dosyayı reddeder. Hazır bir araç yerine bunu seçmemizin nedeni, gereksinimin küçük olması ve geçişlerin düz SQL olarak denetlenebilir kalmasıdır.

Luwi örnek verisi `@qr/catalog` içinden ayrı bir örnek veri paketine taşınır; katalog modeli işletmeden bağımsız kalır.

## Kabul ölçütleri

- Boş veritabanına geçişler uygulanır; ikinci çalıştırma hiçbir şey yapmaz; değiştirilmiş eski dosya reddedilir.
- Luwi iki şubeyle kurulur; aynı ürün iki şubede farklı fiyatla listelenir ve sipariş doğru fiyatla kaydedilir.
- Ödeme yöntemleri işletmede geniş, bahçede dar tanımlandığında bahçe masası yalnız dar listeyi görür. Alt düzeyin üst düzeyi genişletme denemesi reddedilir.
- Tahmin edilen veya iptal edilmiş anahtarla menü ve oturum açılamaz. Yenilenen anahtar çalışır, eskisi çalışmaz.
- Sahip rolüyle işletme bağlamı olmadan yapılan sorgu satır döndürmez.
- `AUTO` ziyaret boşta kalma süresi dolunca kapanır; kapanan ziyaretin oturumu sipariş veremez.
- Oturum açma hız sınırı aşıldığında 429 döner ve diğer servis noktaları etkilenmez.
- A aşamasındaki tüm testler yeni modelde geçer.

## Uygulama notları ve sapmalar (B1)

- **Ek rol `qr_directory`.** `FORCE ROW LEVEL SECURITY` altında sahibi dahil kimse bağlamsız `qr_links` okuyamaz. Anahtar araması yapan `resolve_qr_link` işlevinin sahibi bu yüzden `qr_directory`’dir: giriş yapamaz, yalnız `qr_links` üzerinde sütun düzeyinde okuma ve kendine özel bir politika taşır. `qr_owner` işlevi devretmek için bu role geçebilir ama yetkilerini devralmaz (`INHERIT FALSE`). `qr_staff` ve `qr_worker` şimdilik yetkisiz, giriş yapamayan yer tutuculardır.
- **Roller geçişte değil, hazırlık adımında kurulur** (`packages/database/src/provision.ts`). Rol ve parola ortama özeldir ve süper kullanıcı ister; geçişler yalnız `qr_owner` ile çalışır ve süper kullanıcıyla çalıştırılmayı reddeder.
- **Sahip araçlarının işletme bağlamı.** Örnek veri, test verisi ve ayar yazıcısı `withTenant` (`packages/database/src/tenant-context.ts`) ile tek işlem içinde açıkça bir işletme bağlamı kurar. `set_config` yalnız bu yardımcıda ve API’deki `scopeToTenantOf`’ta geçer (ESLint ve birim testleriyle denetlenir). Bütün işletmelere dokunması gereken bir veri geçişi bunu kendi SQL dosyasında görünür biçimde yapar.
- **Ayar sürümü** bir sayaç değil, noktaya katkı veren kayıtlı belgelerin (düzey, düğüm, içerik) ve işletme yeteneklerinin SHA-256 özetinin ilk 32 karakteridir. Herhangi bir katkı değişince değişir, aynı içeriğe dönünce eski değeri alır. `settings.version` sütunu düğüm başına yazma sayacı olarak kalır.
- **Doğrulanamayan kayıtlı belge** atlanmaz; sipariş `SETTINGS_INVALID` nedeniyle kapanır, çünkü atlamak alt düzeyin daralttığını sessizce genişletebilir.
- **Kilit protokolü.** Sipariş işletme, şube, alan ve nokta satırlarını, ziyareti ve sipariş edilen menü kalemlerini `FOR SHARE` ile kilitler; harcama limiti varsa ziyaret kilidi dışlayıcıdır. Ayar yazıcısı değiştirdiği düğümü kilitler. D aşamasındaki yönetim yazıcıları (menü bağlama dahil) aynı kuralı izlemelidir.
- **Servis saatleri** şubenin saat diliminde değerlendirilir; gece yarısını aşan pencere (`22:00–02:00`) ve `24:00` kapanışı desteklenir.
- **Varsayılan dil zorunluluğu** veritabanında değil, yazma katmanında (`checkTenantDefinition`) denetlenir; veritabanı çok dilli metnin biçimini ve varsayılan dilin şube dilleri arasında olmasını zorlar.
- **Örnek veri** `@qr/catalog` yerine `@qr/sample-data` paketindedir ve `@qr/database`’in yazıcısını kullanır; `@qr/catalog` kaldırıldı.
