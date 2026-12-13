# Mimari kararlar

Bu kayıt tasarım kararlarını ve sonraki aşamaların sınırlarını tanımlar. Uygulama için doğrulama koşulları [yol haritasında](yol-haritasi.md) yer alır.

## 01 · Aynı kurallar, farklı arayüzler

İlk aşamada pnpm ile yönetilen tek bir TypeScript deposu kullanıyoruz. `@qr/domain` saf iş kurallarını (fiyat, ödeme, ayar çözümleme, dil), `@qr/database` şemayı, geçişleri ve sahip araçlarını, `@qr/sample-data` örnek veriyi kapsar. Örnek fiyatlar, ürünler ve konumlar işletme onayı gerektirir.

NestJS API, PostgreSQL'e `pg` üzerinden parametreli SQL ile erişir. İşlem bütünlüğü gerektiren yazmalar aynı bağlantıda yürütülür. İleride Next.js menüsü ve personel ekranları aynı API'yi kullanacak. Ürün fiyatını, satışa uygunluğu, seçenek farklarını ve toplamı sunucu yeniden hesaplayacak. Para tutarları en küçük para biriminde tamsayı olarak işlenecek.

## 02 · QR, konum ve işletme sınırı

QR, hizmet noktasını bulmaya yarar. Oda hesabına harcama yetkisi veya önceki müşterilerin geçmişine erişim vermez. Sunucu işletmeyi, şubeyi ve servis noktasını kayıtlı QR bağından çözer. Personelin erişimi kendi işletme ve şube yetkileriyle sınırlanır.

PostgreSQL şeması satır düzeyinde güvenlik (RLS) kullanır. API bağlantısı tablo sahibi olmayan `qr_runtime` rolüyle kurulmalı. İşletme bağlamı yalnızca işlem boyunca geçerli olmalı. Aynı bağlantıyı sonraki istekte başka bir işletme kullanabilir.

Sipariş aşamasında sorgular, benzersizlik kuralları, önbellek ve canlı bildirimler işletme kapsamını korumalıdır. Bir işletmenin ürününü diğerinin siparişine eklemek veri katmanında da engellenmelidir. Aynı bina, kafe ve otelin aynı tüzel kişi olduğunu kanıtlamaz. Tahsilat hesabı ve mali belge sorumlusu pilot öncesinde doğrulanmalıdır.

## 03 · Kişi, tur ve adisyon

Bir masa ziyareti birden çok misafir oturumu ve sipariş turu içerebilir. Her ürün satırı, siparişi veren oturumla ilişkilendirilmeli. Aynı ürünü aynı seçeneklerle isteyen iki kişinin payları ayrı kalmalı. Mutfak ekranı bunları toplu gösterebilir. Ürün notu yalnızca ait olduğu satıra, sipariş notu ilgili tura bağlanır. Masa kapandığında eski ziyaretin erişimi sonlanır.

Kanalın izin verdiği yöntemler, etkin ödeme imkanları ve varsa yerel kısıtlar birlikte uygulanır. Kesişim boşsa sipariş durur. Her tur, işlem anındaki kural sürümünü ve seçilen yöntemi saklar. Örneğin kafe adisyonu çıkışta kapatılabilir. Otelde kartla peşin ödeme veya doğrulanmış konaklama hesabına aktarım sunulabilir. Sunucu seçimi işlem anında kanal politikasına göre doğrular. Peşin ödeme gereken sipariş doğrulanmadan hazırlık başlamaz.

## 04 · Dış sistemler ve tekrarlar

- **Kart.** Tarayıcının dönüş adresi başarı kanıtı sayılmaz. Sunucu sağlayıcı imzasını, işlem kimliğini, üye işyerini, tutarı ve para birimini kontrol eder. Gerekirse durumu sağlayıcıdan sorgular. Kart numarası ve güvenlik kodu uygulama kayıtlarına girmez.
- **Otel.** Oda numarası yerine doğrulanmış aktif konaklama esas alınır. Harcama izni ve limit kontrol edilir. PMS kaydı onaylanınca hareket “oda hesabına aktarıldı” olarak işaretlenir. Tahsilat ayrıca izlenir.
- **Tekrarlanan istekler.** Bir sipariş turunu tanımlayan tekrar anahtarı (idempotency key) işletme ve misafir oturumu kapsamında benzersizdir. Aynı anahtar ve içerik önceki sonucu döndürür. Farklı içerik çakışma üretir. Sağlayıcı olayları ve mali hareketler için ayrı benzersiz kayıtlar gerekir.
- **Belirsiz sonuç.** Zaman aşımında işlem beklemede kalır. Yeni tahsilat veya aktarım başlatılmadan önce ilk işlem referansıyla mutabakat yapılır. Eşzamanlı tahsilat taleplerinde kalan bakiye ve bekleyen paylar tek veritabanı işlemi içinde kontrol edilir.

## 05 · Veritabanı erişimi ve altyapı sadeliği

Veritabanına `pg` ile parametreli SQL yazarak erişmeye devam ediyoruz; ORM eklemiyoruz. Satır düzeyinde güvenlik, işlem kapsamlı işletme bağlamı ve satır kilitleri düz SQL ile açık ve denetlenebilir kalıyor. Şema değişiklikleri sürümlü SQL geçiş dosyalarıyla yönetilir.

Redis, iş kuyruğu ve ayrı gerçek zamanlı sunucu şimdilik eklenmez. Kalıcı gönderim için PostgreSQL outbox tablosu, canlı güncelleme için sunucudan gönderilen olaylar ve yedek sorgulama kullanılır. Ölçüm bunların yetmediğini gösterirse karar yeniden açılır.

Modüller ihtiyaç doğdukça eklenir. Stok, kampanya motoru, abonelik ve platform yönetim paneli ilk müşteri için gerekli değildir ve sonraki aşamalara bırakılmıştır.

## 06 · Müşteriden bağımsız geliştirme

Müşteriye özgü her şey (ödeme sağlayıcı, kasa ve otel yazılımı, yazarkasa, yazıcı, marka) çekirdeğin dışında, ayar veya bağlantı arayüzü arkasında durur. Her bağlantının bir simülatörü vardır ve otomatik testler simülatöre karşı çalışır. Simülatörde geçen bağlantı "doğrulanmamış" sayılır; gerçek hesapla sınanmadan canlıya hazır denmez.

Ayarlar işletme, şube, alan ve servis noktası düzeyinde verilir; alt düzey üst düzeyi daraltır. Sunucu, karşılığı olmayan ayarı reddeder (ör. bağlı sağlayıcı yokken zorunlu online ödeme).

## 07 · Hazırlığa gönderim ayrı bir adımdır

Sipariş kaydı, ödeme doğrulaması, mali kayıt ve hazırlığa gönderim ayrı durumlardır. Yazarkasa yükümlülüğü siparişin hazırlığa gönderildiği ana bağlı olduğundan, gönderim adımı önüne mali kayıt adımı takılabilecek şekilde tasarlanır. Mali kayıt bağlantısı kapalıyken adım atlanır, açıkken sonucu beklenir.

## 08 · Sahip rolü de satır güvenliğine tabidir

Tüm tablolarda `FORCE ROW LEVEL SECURITY` açıktır; `qr_owner` bile işletme bağlamı olmadan satır görmez. Örnek veri, test verisi ve yönetim yazıcıları bağlamı `withTenant` ile tek işlem içinde açıkça kurar; misafir API’si bağlamı QR anahtarının özetinden kurar. Anahtar araması, giriş yapamayan ve yalnız `qr_links` okuyabilen `qr_directory` rolüne ait bir `SECURITY DEFINER` işlevle yapılır. Böylece işletmeler arası okuma tek, dar ve denetlenebilir bir noktada kalır.

Ayar sürümü, noktaya katkı veren ayar belgelerinin ve ödeme yeteneklerinin içerik özetidir. İstemci bu değeri siparişte geri gönderir; arada herhangi bir düzeyde değişiklik olduysa sipariş `POLICY_CHANGED` ile durur.

## 09 · Hız sınırında istemci adresine kim güvenir

Misafir uçları kimliksizdir; oturum açma istemci adresi ve servis noktası başına, diğer misafir istekleri daha gevşek bir adres sınırıyla korunur. Sınır bellek içi jeton kovasıdır, `RateLimiter` arayüzünün arkasındadır ve anahtar sayısı sınırlıdır (en uzun süre kullanılmayan düşer; düşmek sınırı yalnız gevşetir). Nokta kovası yalnız gerçek bir noktaya çözülen anahtar için açılır; uydurma anahtarlar belleği dolduramaz ve bir masadaki yoğunluk başka masayı etkilemez.

Adres varsayılan olarak soketten alınır. `X-Forwarded-For` ve benzerleri hiçbir koşulda okunmaz: zinciri kimin yazdığını sunucu bilemez ve sahte başlıkla her istek başka bir istemci gibi görünebilir. Önündeki vekil (Next sunucusu, yük dengeleyici) adres bildirmek istiyorsa ayrı bir başlık (`X-QR-Client-Address`) kullanır ve kendini paylaşılan bir sırla (`X-QR-Proxy-Secret`, `QR_TRUST_PROXY_SECRET`) kanıtlar; istenirse kaynak adresleri de sınırlanır (`QR_TRUST_PROXY_ADDRESSES`). Web sunucusu tarayıcıdan gelen `x-qr-*` başlıklarını her zaman siler ve adresi ancak önündeki kenarın yazıp üzerine yazdığı bir başlıktan (`QR_CLIENT_ADDRESS_HEADER`) aktarır. Sır ve kaynak başlık birlikte verilir: yalnız biri ayarlıysa web sunucusu başlamaz; API’de sırsız `QR_TRUST_PROXY_ADDRESSES` de başlatmayı durdurur. Yerel demo ve e2e bu zinciri gerçekten kurar: önde küçük bir kenar (`scripts/lab-edge.mjs`) bağlantı adresini `x-lab-client-address` başlığına yazar.

Vekil tam olarak bir adres yazar. Liste (`a, b`) veya tekrarlanan başlık yolda değiştirildiğini gösterir ve hangi girdinin gerçek olduğu bilinemez; bu yüzden ilk veya son girdi seçilmez, adres bilinmiyor sayılır. Adresi bilinmeyen istek hiçbir zaman sınırsız geçmez: anahtar gövde okunmadan çözülür ve istek, oturum açma dahil, noktanın ortak kovasından düşer; noktaya çözülmeyen anahtarlar tek, küçük, paylaşılan bir kovaya girer. Sınır gövde ayrıştırmadan önce uygulanır, böylece sınırı aşan istemci büyük veya bozuk gövdeyle sunucuya iş yaptıramaz. Yanlış bir adrese güvenmek yerine nokta başına sınırlamak daha güvenlidir; istek kaydındaki `client` alanı (`socket`, `proxy`, `unknown`) adres göndermeyi bırakan bir vekili görünür kılar.

## 10 · Misafir oturumlarının saklanması

Süresi dolan ve hiç tur vermemiş oturum, süre dolduktan bir bekleme payı (60 dk) sonra temizlik işiyle silinir; bekleme payı, süre dolmadan doğrulanmış bir siparişin işlemini bitirmesine yer bırakır. Tur vermiş oturum silinmez: turlar misafir payını oturumla ilişkilendirir (03) ve oturum satırı yalnız rastgele kimlik, ziyaret ve anahtar özetinden oluşur, kişisel veri taşımaz. Bu kayıtların ve kapanan ziyaretlerin ne kadar tutulacağı, mali kayıt saklama yükümlülüğüyle birlikte E aşamasında belirlenir.

Temizlik ayrı, dar yetkili `qr_worker` rolüyle çalışır, `BYPASSRLS` veya sahip rolü kullanmaz. İşletmeler arası çalışması gereken her iş kendi rolü ve satır politikalarıyla yazılır; böylece işletme ayrımını aşan yetki tek tek görünür ve test edilebilir kalır.

## 11 · Taban geçişlerinin yerinde değiştirilmesi

B2’de `0001`–`0005` yeni dosya eklemek yerine yerinde değiştirildi. Bu dosyalar hiçbir ortama kurulmadı; ileri geçişlerle yamalamak ilk kurulumda gereksiz ara durumlar (önce yanlış yetki, sonra düzeltme) bırakırdı. Kural: taban ilk kalıcı kurulumda donar, sonrasında yalnız ileri geçiş yazılır. Çalıştırıcı değişmiş bir uygulanmış dosyayı zaten reddeder.

## 12 · Tur ve ayar geçmişinin değişmezlerini veritabanı zorlar

Bir turun açık ziyarete ve canlı oturuma ait olması, yeri ve para biriminin noktadan gelmesi, menünün noktaya bağlı menü olması, başlangıç durumunun ödeme yönteminden çıkması, toplamın satırların toplamı olması ve `ROUND_SUBMITTED` olayı tetikleyici ve kısıtlarla veritabanında zorlanır; ayar geçmişi de `settings` üzerindeki tetikleyiciyle yazılır. Gerekçe: misafir API’si ile ileride personel API’si ve toplu araçlar aynı tablolara yazacak; kural tek yerde, her yazar için geçerli olmalı. API kontrolleri kullanıcıya anlamlı hata vermek için kalır, güvence veritabanındadır. Durum kuralının doğruluk kaynağı `@qr/domain` (`initialRoundState`), veritabanındaki `CHECK` onun yansımasıdır ve bir test ikisini karşılaştırır. Sınır: tetikleyicileri tablo sahibi kapatabilir; sahip ile yazan rolün ayrılması D aşamasındadır (08).
