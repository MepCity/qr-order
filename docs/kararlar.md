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

## 13 · İstek anahtarı ziyarete bağlıdır, taslağa aittir

Denetim (D1): aynı taslak iki sekmede açıkken (tarayıcı yeni sekmeye sekme deposunu kopyalar) her sekme kendi oturumunu açıyor ve kendi anahtarını üretiyordu; anahtar oturuma bağlı olduğu için iki tur kaydediliyordu.

Karar: anahtar **taslağın** kimliğidir ve sunucuda **ziyarete** bağlıdır.

- İstemci anahtarı taslak ilk satırını aldığında üretir ve sepetle birlikte nokta deposunda saklar; kopyalanan sekme aynı anahtarı taşır. Anahtar yanıtı alınamayan deneme boyunca korunur, kesin retten sonra da değişmez (retli istek hiçbir şey kaydetmez; aynı düzeltmeyi yapan iki kopya böylece yine tek tur olur). Yeni anahtar yalnız tur kaydedildikten, anahtar başka sekmede başka içerikle kullanıldıktan (`REQUEST_KEY_REUSED`) veya misafir belirsiz siparişi bilerek yeni sipariş olarak gönderdiğinde üretilir.
- Gönderim, nokta başına sekmeler arası kilit altında yapılır (Web Locks; yoksa `localStorage` kirası): kilidi alan sekme önce bekleyen denemeyi ve bu tarayıcıda kaydedilmiş taslakları (`qr:sent:v2:`) yeniden okur. Anahtarı kaydedilmiş ve içerik aynıysa saklı fişi gösterir, istek göndermez; içerik değişmişse misafire taslağın başka sekmede gönderildiğini söyler, sepeti korur. Kilit beklemesi sınırlıdır (20 sn): arka planda donmuş veya hiç bitmeyen bir sekme gönderimi kilitli bırakamaz; süre dolunca sekme kilitsiz gönderir, güvence yine sunucudaki anahtardır.
- Kaydedilmiş taslak kaydı siparişin kendisini değil, anahtarla birlikte SHA-256 özetini (satırlar, notlar, ödeme, para birimi) ve fişi tutar; en çok 4 saat ve kaydedildiği misafir oturumunun süresi kadar yaşar. Süresi dolan kayıtlar, bütün noktalarda, vitrin açılışında ve her yeni kayıtta silinir.
- Başka bir sekmenin yanıtı alınamamış denemesini bir sekme yalnız iki durumda devralır: kendi taslağının kopyasıysa (aynı anahtar) veya sekmenin sepeti boşsa (QR’ı yeniden okutan yeni sekme). Başka bir taslağı olan sekme taslağını korur; misafire bu cihazdan verilen başka bir siparişin onay beklediği söylenir ve o sonuçlanınca (veya bu tarayıcıda kaydedildiği görülünce) kendi sepetini gönderebilir. Gerekçe: devralmak misafirin hazırladığı sepeti sessizce başka bir siparişle değiştiriyordu.
- Tarayıcı deposunun biçimi değişince ilgili önekin sürümü artar (`STORAGE_PREFIX`, `storageSlot.ts`); eski önek açılışta silinir. Bu adımda sepet `v5`, bekleyen deneme `v5`, kaydedilmiş taslak `v2` oldu.
- Sunucu: `UNIQUE (tenant_id, visit_id, request_key)`, danışma kilidi ziyaret + anahtar üzerinde, anahtar küçük harfe çevrilir. Aynı ziyaretin başka oturumu aynı anahtar ve aynı içerikle saklı fişi alır, başka içerikle `REQUEST_KEY_REUSED` alır. Sunucu içerikten birleştirme yapmaz: farklı anahtar her zaman ayrı turdur (iki misafirin aynı kahveyi istemesi meşrudur).

Güvenlik gerekçesi: anahtar 122 bit rastgeledir ve yalnız o taslağın tarayıcı deposunda bulunur; tahmin edilemez, ağda yalnız TLS içinde gider. Başka ziyarette veya işletmede aynı anahtar ayrı bir kapsamdır, bilgi sızdırmaz. Aynı ziyaretin başka bir oturumu yalnız anahtarı **ve** içeriğin tamamını bildiğinde fişi alabilir; bu, zaten kendi elinde olan taslağın sonucudur. İçerik farklıysa yalnız "anahtar kullanılmış" bilgisini alır, turu göremez. `GET /orders/{id}` yalnız turu açan oturuma yanıt verir; aynı masadaki başka misafir başkasının fişini kimlikle okuyamaz.

Bedel: bir anahtar ziyaret boyunca tektir; ziyaret kapanınca aynı taslak yeni ziyarette yeniden gönderilirse yeni tur olur. İstemci bunu bekleyen deneme kaydı (oturum anahtarıyla, 4 saat) ve kaydedilmiş taslak listesiyle karşılar.

## 14 · Para birimi misafirin onayıdır

Denetim (D2): şubenin para birimi sipariş sırasında değişirse misafirin TRY olarak onayladığı tutar EUR olarak kaydediliyordu; ayar sürümü para birimini kapsamıyordu.

Karar: sipariş gövdesi misafirin gördüğü para birimini (`currency`) zorunlu taşır ve parmak izine girer (`v4`). API ve veritabanı (`rounds_confirmed_currency`) şubenin para birimiyle karşılaştırır; farklıysa tur kaydedilmez, 409 `CURRENCY_CHANGED` döner, vitrin menüyü yenileyip sepeti koruyarak yeniden onay ister. Ayrıca şubede açık ziyaret varken para birimi değiştirilemez (veri-modeli.md): bir ziyaretin turları ve harcama limiti tek para birimindedir. Para birimini ayar sürümüne katmak yerine ayrı alan seçildi: sürüm ayar belgelerinin özetidir, para birimi ise şubenin niteliğidir ve hata kodu misafire ayrı bir şey söyler.

Sonraki denetim: misafir API’sinin yazdığı turda para birimi boş bırakılamaz (`rounds_currency_confirmed`); boş değer şubeninkiyle doldurulursa onay denetimi sessizce atlanırdı. Para birimi değişikliği yalnız `READ COMMITTED` altında yapılır ve alan ile noktanın şubesi değişmez; kilit sırası önce ziyaret, sonra şubedir (veri-modeli.md).

## 15 · Veritabanı yalnız canlı oturuma güvenir; parola doğrulayıcısı veritabanından çıkmaz

Misafir API’sinde işletme bağlamı uygulamanın kurduğu `qr.tenant` ayarıdır (R6): bağlantıyı ele geçiren her işletmeyi görebilir. Yönetim tarafında bu tekrarlanmaz.

Karar: `qr_staff` oturumunda `qr.tenant` ve `qr.actor` hiç okunmaz. API her işlemin başında `identity.enter_staff(ham anahtar)` çağırır; işlev anahtarı işlem süresince geçerli `qr.staff` ayarına, o işleme özgü bir işaretle (`pg_backend_pid` ve işlemin başlangıç zamanı) ve oturumun o anki seçili işletmesiyle birlikte yazar. İşletme böylece işlem boyunca sabittir: aynı oturumun başka bir isteği bu arada işletme değiştirse de süren işlem ilk işletmede kalır (iki bağlantılı test). Bağlam işlevleri (`identity.staff_context()` ve ondan türeyenler) bu değeri her çağrıda yeniden doğrular: anahtarın özetini veritabanında alır, iptal edilmemiş, 12 saattir boşta olmayan, 30 günden eski olmayan, kişisi devre dışı olmayan oturumu ve sabitlenen işletmedeki etkin üyeliği arar. Bağlamı yalnız canlı bir oturumun ham anahtarı açar; bu, `enter_staff`’ın kendi ön koşuluyla aynıdır, dolayısıyla ayarı elle yazmak hiçbir yetki kazandırmaz. `qr.staff` yalnız oturum kullanıcısı `qr_staff` olan bağlantıda okunur; `qr_runtime` ve `qr_worker` aynı değeri yazsa da hiçbir şey kazanmaz (test). Veritabanında saklanan bir gizli anahtarla imzalı bağlam seçeneği reddedildi: yedekle birlikte sızar ve `qr_staff` bağlantısı imzalayan işlevi çağırabildiği sürece sahteciliği önlemez.

Kimlikle ilgili her nesne (tablolar, işlevler, tetikleyici işlevleri ve çağırdıkları yardımcıların kendi kopyaları) `identity` şemasındadır ve giriş yapamayan `qr_identity` rolüne aittir. Her işlevin arama yolu `pg_catalog, pg_temp`’e sabittir ve her başvuru şema adıyla yazılır; kimlik kodu `public` şemasından hiçbir nesne çağırmaz ve hiçbir tablosunu okumaz (`public`’in sahibi `qr_owner`’dır; orada nesne yaratıp değiştirebilir). Göç penceresi kapandıktan sonra `qr_owner` bu nesneleri değiştiremez, silemez, tetikleyicilerini kapatamaz, tablolarını okuyamaz ve `qr_identity`/`qr_directory`/`qr_platform` rolüne geçemez (her nesne için test). Sonraki bir göç kimlik nesnesini değiştirecekse pencereyi platform operatörü (süper kullanıcı) parola döndürmeden yeniden açar (`provision --open-migration-window`), göç çalışır, pencere kapanır; kapanış, şemada `qr_identity`’ye ait olmayan bir nesne kalırsa reddeder (test).

Parola: API anahtarı türetir (scrypt, maliyeti veritabanındaki `identity.kdf_policy` belirler); veritabanı doğrulayıcı olarak anahtarın SHA-256 özetini saklar ve karşılaştırmayı sabit zamanlı yapar. Katman katman güvence:

- **Doğrulayıcı hiçbir işlevden, yanıttan veya kayıttan dönmez;** `qr_staff`, `qr_owner` (pencere kapalıyken), `qr_runtime` ve `qr_worker` kimlik tablolarını okuyamaz. Ele geçirilmiş bir API bağlantısı doğrulayıcı toplayamaz, yalnız çevrimiçi deneme yapabilir.
- **Sızan yedek giriş anahtarı değildir:** `login_verify` türetilmiş anahtarı ister, tabloda ise yalnız onun özeti vardır. Yedeği ele geçiren her hesap için scrypt’i (varsayılan maliyetle 128 MiB) çevrimdışı çalıştırarak parola tahmin etmek zorundadır; zayıf parola yine kırılabilir, bu yüzden parola kuralı geçerlidir.
- **Veritabanı yavaşlatır, kilitlemez:** `login_verify` her adres için 15 dakikalık pencerede başarısız denemeleri sayar (`identity.login_throttle`, adresin anahtarlı özetiyle; bilinmeyen adresler de). 20 başarısızlıktan sonra 3 saniyede bir deneme karşılaştırılır, ötekiler karşılaştırılmadan başarısız olur. Bu, API’yi atlayıp doğrudan `qr_staff` bağlantısı kuran birini de bir hesap için saatte yaklaşık 1 300 denemeyle sınırlar; doğru parola duraklamadan sonra her zaman kabul edilir. Başarısızlık kaydı (`auth_events`) adres ve pencere başına en çok iki satırdır (ilk başarısızlık ve sınıra ulaşma); sayaç tablosu süresi geçen pencereleri her çağrıda birkaç satır silerek boşaltır.
- **API sınırları** (süreç belleğinde, tek süreç için): adres başına kova, hesap ve adres başına kova (reddeder), hesabın bütün adreslerden toplamı için geniş kova (yalnız en çok 5 saniye bekletir). Başka adreslerden gelen sel sahibini dışarıda bırakamaz. Bu sınırlar yalnız API’den gelenleri kapsar; doğrudan veritabanı bağlantısına karşı güvence yukarıdaki veritabanı sınırıdır.
- **Tek tip yanıt:** sahte tuz ve maliyeti veritabanı belirler (`login_challenge(email)` başka parametre almaz); bilinmeyen ve kapalı adres, yeni bir hesapla aynı politika maliyetini görür. Politika yükseltildiğinde henüz yeniden türetilmemiş eski hesaplar eski maliyeti döndürür: o hesabın var olduğu bu yanıttan anlaşılabilir. Hesap ilk başarılı girişte yeni maliyete geçer; yükseltmeden sonra bu açıklık o hesaplar giriş yapana kadar sürer.

Bedel: her yönetim sorgusu bağlamı bir kez (alt sorgu, `InitPlan`) yeniden doğrular; bu, oturum ve üyelik dizinlerinde birkaç arama demektir ve plan testle denetlenir.

Çalınmış bir `qr_staff` bağlantısının davet ve sıfırlama karşısındaki gücü (karar 22, 24): oturumsuz olarak herhangi bir adres için sıfırlama postası istetebilir; posta gerçek sahibine gider ve hesap başına saatte 3 ile sınırlıdır. Canlı bir sahip oturumunun anahtarı da elindeyse o işletmeye davet oluşturabilir; davet postası davet edilen adrese gider ve işletme başına saatte 50, açık 100 davetle sınırlıdır. Hiçbir durumda anahtar seçemez, anahtar göremez, posta kutusunu (`identity.mail_outbox`) okuyamaz ve yazamaz; dolayısıyla kendi adına parola sıfırlayamaz, kalıcı sahip hesabı açamaz. Anahtar isteyen işlevler (`invitation_challenge`, `accept_invitation`, `join_invitation`, `password_reset_challenge`, `confirm_password_reset`) anahtarı yalnız özetiyle arar; elinde postadaki anahtar olmayan biri tahmin etmek zorundadır (256 bit). Var olan bir hesaba davet, anahtarla tek başına değil, yalnız o hesabın oturumuyla kabul edilir.

## 16 · Bağlı menü arşivlenemez

Arşivli menüye bağlı düğüm misafire boş menü gösterirdi. Karar: bir düğüme bağlı menü arşivlenmez (409 `MENU_BOUND`); önce bağ kaldırılır veya başka menüye taşınır. Arşivli menüye ve arşivli düğüme bağ kurulamaz.

## 17 · Arşivlenen üst kayıt altındakileri arşivlemez

Arşivleme geri alınabilir olmalı ve alt kayıtların kendi durumunu bozmamalı. Karar: menü, bölüm, ürün ve seçenek grubu arşivlenince altındakiler olduğu gibi kalır; misafir menüsü zaten arşivli üstün altını göstermez. Buna karşılık bir kayıt arşivli üst altında oluşturulamaz, geri alınamaz ve oraya taşınamaz (409 `PARENT_ARCHIVED`). Denetim veritabanı tetikleyicisindedir; üst satır paylaşımlı kilitlenir, böylece eşzamanlı arşivleme ile ekleme ikisi birden geçemez.

## 18 · Seçenek sınırları ve set menü kendini içeremez

`OPTION_LIMITS` (ürün başına 10 grup, grup başına 30 etkin seçenek, ürün başına toplam en çok 20 seçim) yalnız API’de olsaydı eşzamanlı iki yazma aşabilirdi. Karar: sınırlar `0003_menu.sql` tetikleyicilerindedir ve bir şema testi `@qr/domain` değerleriyle karşılaştırır. Kilit sırası menü → bölüm → ürün ve grup → üründür; API de bu sırayı izler. Bir grubun seçeneği, grubun bağlı olduğu ürünü bileşen olarak gösteremez (409 `OPTION_SELF_REFERENCE`). Denetim yalnız doğrudan ilişkiye bakar (derinlik 1): A’nın seçeneği B, B’nin seçeneği A olabilir; bileşen ürünün kendi grupları misafire sorulmadığı için (seçenek yalnız ürün kartına işaret eder) bu döngü iç içe sipariş üretmez.

## 19 · Hazır olma bilgisi işletme düzeyindedir

Ürünün `orderable` ve `unsatisfiedGroupIds`, grubun `satisfiable` alanları ürün kartı ve seçenek tanımlarından hesaplanır (`@qr/domain` `unsatisfiedGroups`); menüye özgü ezmeler ve menü kalemleri katılmaz. Bir menüde ezmeyle kapanan seçenek bu alanlarda görünmez; menüye özgü hazır olma ayrı bir uç ister.

## 20 · Ürün adı araması dizinsizdir

`products` satır güvenliği altındadır; PostgreSQL sızdırmaz (`LEAKPROOF`) olmayan işleçleri (`@@`, `LIKE`, `@>`) güvenlik koşulundan önce dizin koşulu olarak kullanmaz. Tam metin veya trigram dizini bu yüzden hiç seçilmez. Karar: arama dizinsiz alt dize eşleşmesidir (`strpos(lower(…))`), işletmenin birincil anahtar aralığıyla sınırlı taranır; test planda `products_pkey` görür. Ek bileşen (eklenti) kurulmaz. Büyük kataloglarda ayrı bir arama sütunu ve sızdırmaz işleç gerekebilir.

## 21 · Personel kuralları kimlik işlevlerindedir

Üye listesi, rol değişimi, üyelik geri alma, davet ve sıfırlama `identity` işlevleridir (`SECURITY DEFINER`, `qr_identity`’ye ait); her biri `staff.manage` iznini kendisi yeniden sorar ve işletme kilidini alır. API ince kalır. Üyelikler `version` taşır; rol değişimi ve geri alma `If-Match` ister, eski sürüm 412 alır.

## 22 · Davet ve sıfırlama anahtarları

Anahtarı veritabanı üretir (`identity.new_token`: üç `gen_random_uuid` değerinin SHA-256’sı, base64url, 43 karakter; `gen_random_uuid` sunucunun güçlü rastgele kaynağını kullanır, eklenti gerekmez). Daveti veya sıfırlamayı açan işlev yalnız özeti saklar, ham anahtarı aynı işlemde `identity.mail_outbox` satırına yazar ve çağırana hiçbir şey döndürmez; `create_invitation(adres, rol)` ve `request_password_reset(adres)` anahtar almaz. Kullanım satır kilidi altında işaretlenir; eşzamanlı iki kullanımdan biri geçer. Davet 72 saat, sıfırlama 1 saat geçerlidir; yenisi açık olanı geri alır. Parola değişince (sıfırlama dahil) açık sıfırlamalar kapanır; davet edenin sahipliği bitince (rol düşürme, üyelik geri alma, hesabın kapatılması) açtığı davetler geri alınır ve sahiplik geri gelse de dirilmez. Bağlantı anahtarı URL parçasında taşır (sunucuya, `Referer`’a, erişim günlüğüne gitmez). Sıfırlama isteği her adrese aynı yanıtı verir. Sıfırlama onayı, istek ve parola değişimiyle aynı sırada kilitler: önce hesap, sonra sıfırlama satırı (kilitlenme olmaz, test).

Var olan hesaba gelen davet yalnız o hesabın oturumuyla kabul edilir (`POST /v1/admin/invitations/join`; oturumun adresi davetinkiyle aynı olmalı). Oturumsuz kabul yalnız yeni hesap açar; adresin hesabı varsa 409 `SIGN_IN_REQUIRED` döner ve bunu yalnız anahtarın sahibi öğrenir. İnceleme yalnız rolü, bitiş zamanını ve oturum gerekip gerekmediğini gösterir; sayfa açılınca kabul edilmez. İşletme başına saatte 50 davet ve en çok 100 açık davet veritabanında sınırlanır (409 `INVITATION_LIMIT`).

## 23 · Hesabı kapatmak platformun işidir

Hesap birden çok işletmede kullanılabilir. Bir işletmenin sahibi hesabı kapatabilseydi başka işletmelerdeki işi de durdururdu. Karar: işletme sahibi yalnız kendi işletmesindeki üyeliği geri alır; hesabı kapatmak platform aracıdır (`identity.disable_staff_user`).

## 24 · Personel postasını ayrı bir rol teslim eder

Anahtarın API sürecine hiç girmemesi için postayı veritabanı kuyruğa koyar, teslimi ayrı bir giriş rolü yapar: `qr_mailer`. Bu rol yalnız üç işlev çalıştırabilir: `claim_mail` (vadesi gelen satırları `SKIP LOCKED` ile alır, deneme sayısını artırır, sonraki denemeyi 2^n dakika ileri atar, en çok 8 deneme; geri alınmış, kullanılmış veya süresi geçmiş davetin/sıfırlamanın postası verilmez), `mail_sent` (anahtarı satırdan siler) ve `purge_mail` (işe yaramayan anahtarları siler, bir gün sonra satırları kaldırır). Hiçbir tabloyu okuyamaz; parametreleri sunucu günlüğüne yazılmaz. Teslim worker’ın `mail` komutudur (`apps/worker/src/mail.ts`, tek seferlik, zamanlayıcı çağırır). API yerine worker seçildi: API süreci ele geçirilse de elinde yalnız `qr_staff` vardır ve hiçbir anahtar göremez; worker’ın temizlik rolü (`qr_worker`) ile posta rolü ayrı bağlantılardır. Bedel: posta en geç bir zamanlama aralığı gecikir. `QR_MAIL_MODE=log` bağlantıyı günlüğe yazar ve yalnız yerel kipte ve geri dönüş adresindeki bir panelle çalışır; `disabled` (varsayılan) iken worker çalışmayı reddeder, API de davet ve sıfırlama açmaz (503 `MAIL_DISABLED`). Gerçek posta bağdaştırıcısı `Mailer` arayüzüne takılır.

## 25 · Yönetimde istek anahtarı kayıtla çalışır

Önceki biçimde kayıt kimliği anahtardan türetiliyordu; çağıranın seçtiği bir kısa adla yeni bir anahtar, var olan bir satırı 201 ile geri döndürebiliyordu. Karar: bütün yönetim oluşturma uçları tek mekanizmayı kullanır (`admin_requests`, işletme kapsamlı, satır güvenlikli). Anahtarlı istek işletme ve anahtar üzerinde beklemeyen bir işlem kilidi alır (meşgulse 409 `IN_PROGRESS`), kaydı arar: aynı kaynak ve aynı özet (yol parametreleri ve ayrıştırılmış gövdenin kanonik JSON’unun SHA-256’sı) kaydedilen satırı güncel haliyle döndürür; başka her şey 409 `REQUEST_KEY_REUSED`. Yeni satırın kimliği rastgeledir veya çağıranın kısa adıdır; kısa ad doluysa anahtardan bağımsız olarak 409 `CONFLICT`. `qr_staff` kaydı yalnız okur ve ekler (oluşturma yetkisi olan rollerle), değiştiremez ve silemez. Kayıtlar 24 saat sonra worker’ın temizlik işinde silinir.

## 26 · Yönetim yazmaları misafir siparişini bekletmez

Misafir siparişi başvurduğu satırları (seçenek, ürün, menü, ziyaret) yabancı anahtar denetimiyle `FOR KEY SHARE` tutar. Karar: anahtar olmayan sütunları değiştiren yönetim kilitleri `FOR NO KEY UPDATE`’tir; yeniden sıralama da öyle (konum anahtar değildir). `FOR UPDATE` yalnız silinebilecek satırlarda kalır (`product_option_groups`; ona hiçbir yabancı anahtar başvurmaz). Test: bir bağlantı seçenek ve bölümleri `FOR KEY SHARE` tutarken API yeniden sıralaması beklemeden 200 döner. Kilit uyumu simetrik olduğundan açık bir yeniden sıralama da siparişi bekletmez.

## 27 · Tur yalnız geçiş işlevleriyle değişir

Tur, misafirin onayladığı siparişin kaydıdır. Karar: başlangıç durumu ödeme yöntemine göre kayıt anında bir tetikleyiciyle denetlenir (`rounds_state_follows_method` adı korunur); kayıttan sonra yalnız durum, o geçişin damgaları (`accepted_at/by`, `approval_ref`, `completed_at`, `ended_at/by`, `end_reason`) ve sürüm değişebilir (`rounds_immutable`), geçiş de yalnız izin verilen yönde (`rounds_transition`, `@qr/domain` `ROUND_TRANSITIONS`). Bu sahip rolü için de geçerlidir. Misafir rolü turu güncelleyemez; geri çekme `guest_withdraw_round` işlevindedir. Yeni durum `WITHDRAWN`.

## 28 · Personel onayı istenmeyen tur işlem sonunda kabul edilir

Tur satırlarından önce yazıldığı için fişler kayıt anında üretilemez. Karar: `release_round` ertelenmiş bir tetikleyicidir; ayar görüntüsünde `ordering.staffApproval` `true` değilse `AWAITING_STAFF` turu işlem sonunda `ACCEPTED` yapar (eylemci boş). Misafir yolu seçimlerden sonra `SET CONSTRAINTS release_round IMMEDIATE` çalıştırır; ilk yanıt ve tekrarları aynı durumu gösterir. Ayarın varsayılanı `false` kaldı; örnek işletme Luwi `true` kullanır, böylece örnek veri ve tarayıcı testleri onay bekleyen turu görmeye devam eder.

## 29 · Fiş, istasyon ve yönlendirme

Fiş tur başına istasyon başına birdir (`tickets_one_per_station`); yinelenen kabul ikinci fiş üretmez. Satırın istasyonu yönlendirmeden bulunur: önce alan ve anahtar, sonra yalnız anahtar, sonra yalnız alan, en son şubenin varsayılan yönlendirmesi (`route_station`). Set menü bileşeni ancak satırınkinden başka bir istasyona düşüyorsa ayrı kalem olur; aynı istasyondaysa satır kaleminin seçenekleri arasında görünür. Her şube "Mutfak" adlı varsayılan istasyon ve silinemeyen varsayılan yönlendirmeyle doğar (`branches` tetikleyicisi); şube başına en çok 20 canlı istasyon. İstasyonun sürümü vardır; yönlendirme ve satış durdurma yazmaları sürümsüzdür, aynı çağrıyı yinelemek aynı sonucu verir.

## 30 · İptal satır düzeyindedir; turun sonu satırlardan çıkar

Para etkisi olan iptal satırdır: `line_voids` yalnız eklenen bir defterdir (satır başına bir kayıt), satırın bütün istasyonlardaki kalemleri düşer; bileşen kalemi iptali yalnız hazırlığı durdurur. Borç saklanmaz: `round_due` = (kabul edilmiş, tamamlanmış ya da iptal edilmiş turda) toplam − iptaller − tahsil kayıtları. Son canlı fiş bitince tur, bütün satırları iptal edilmişse `CANCELLED` (eylemci ve neden son iptalden), değilse `COMPLETED` olur. Tamamlanmış turda sonradan yapılan iptal durumu değiştirmez, borcu değiştirir. `ticket_items` ve `line_voids` tablolarından `lines` tablosuna yabancı anahtar yoktur: satırlar zaten değişmez ve silinemez (toplam denetimi), anahtar yalnız sahip araçlarının silme denemesinin hata kodunu değiştirirdi. Personel (`orders.manage`) yalnız etkilenen bütün kalemleri `NEW` fişte olan iptali yapabilir; ötesi `orders.void`.

## 31 · Elle tahsil kaydı ödenmemiş her tura yazılır

Tasarım elle kaydı ön ödemeli turun kabul kapısı olarak tanımlıyordu. Karar: aynı işlev (`record_manual_settlement`) kabul edilmiş ya da tamamlanmış sonra-öde turunun hesabının kasada ödendiğini de kaydeder; tutar her zaman borcun tamamıdır (`round_settlements_amount`), tur başına tek kayıt (`round_settlements_once`), kaynak `MANUAL`. Yöntemler çevrimiçi tahsille karışmayacak adlardadır: `CASH`, `CARD_TERMINAL` (işletmenin kendi kart cihazı), `OTHER`. G aşaması sağlayıcı sonuçlarını kendi kaynağıyla yazar, bu işlevi kullanmaz. Oda hesabına yazılan tur bu kayda giremez (karar 41). Kapanmış ziyaretin turuna geç ödeme kaydı yazılabilir ve `after_close` ile işaretlenir (karar 42). Kısmi ödeme ve iade G'nin ödeme defterine kalır. Tahsilden sonra iptal ve aynı kişinin hem tahsil hem iptal yapması adisyon ayrıntısında işaretlenir.

## 32 · Akış numarası satır başına, işlem sonunda verilir

`branch_feed` satırı değişiklikle aynı işlemde numarasız yazılır; ertelenmiş `assign_seq` tetikleyicisi işlem sonunda şube sayacını (`branch_feed_heads`) kilitleyip işlemin satırlarını ardışık numaralar. Sayaç kilidi işlem bitene kadar sürdüğü için bir şubenin işlemleri numara sırasıyla görünür hale gelir: düşük numara yüksek numaradan sonra görünmez, geri alınan işlem numara tüketmez. Sıradan bir dizi (sequence) her iki özelliği de bozar; akış testi bunu doğrular (20 yazarla, geri alma olmadan tek şubede dizi ile denendi: okuyucu henüz görünmeyen numarayı atlayıp `reset` aldı). Akış testinin ikinci çeşidi gerçek siparişlerle (ertelenmiş kabul, fişler, tur numarası) aynı özelliği sınar. Tasarımdaki "işlem başına bir numara" yerine satır başına numara seçildi: okuyucu her satırı ayrı olay olarak alır. Bildirim yükü yalnız şube kimliğidir.

## 33 · Ziyaret sürümü yalnız açılış ve kapanışta değişir

Misafir etkinliği (`last_activity_at`) her siparişte değişir; sürüm de değişseydi adisyon ekranındaki `If-Match` sürekli eskirdi. Karar: `visits.version` yalnız `closed_at` değişince artar. Personelin bir ziyarete dokunan her eylemi etkinlik sayılır (`operations_hold_visit`). Meşguliyet kuralı (bekleyen tur ya da canlı fiş; açık çağrı sayılmaz) tek işlevdedir: `qr_directory`'nin `visit_busy` işlevi. Temizlik işi onu süzgeç olarak çağırır; kapanışı ise `visits` üzerindeki `close_guard` tetikleyicisi (sahibi yine `qr_directory`) her kapatan için denetler (karar 40). `close_visit` kuralın kopyasını taşımaz; eski `operations_visit_busy` kaldırıldı.

## 34 · Personel operasyon tablolarına doğrudan dokunmaz

Fiş, istasyon, çağrı, iptal, tahsil, satış durdurma ve akış tablolarında `qr_staff` için yetki ve politika yoktur. Her şey `0010_operations_api.sql` işlevlerinden geçer: işlev canlı oturumu ve rolü yeniden sorar (`operations_actor`), işletmeyi oturumdan alır, satır güvenliği başka işletmenin kaydını görünmez kılar ve işlev `NULL` döndürür (404). Tur, ziyaret ve satırların okuma politikaları D'den kalır. Matris testi `qr_staff` ve `qr_runtime`'ın çalıştırabildiği bütün işlevleri katalogdan çıkarır; listede olmayan yeni işlev testi bozar.

## 35 · İş günü ve kısa tur numarası

Mutfak ekranında uuid okunmaz. Karar: tur, şube ve iş günü başına 1'den başlayan bir numara alır (`rounds_number_per_day`); iş günü şubenin yerel saatiyle 05:00'te döner (`business_day`, `OPERATION_LIMITS.businessDayStartHour`), gece yarısını geçen servis aynı günde kalır. Numara işlem sonunda, şubenin akış sayacı kilidi altında verilir (karar 43).

## 36 · Olay kaydında tekillik anahtarı

Bir turda birden çok satır iptali olabildiği için `UNIQUE (tenant, round, event_type)` kaldırıldı. Karar: her olay bir `dedupe_key` taşır (`<TÜR>:<tur>` ya da `LINE_VOIDED:<tur>:<satır>`, `VISIT_CLOSED:<ziyaret>`), işletme içinde tekildir (`outbox_dedupe`). Anahtar verilmezse tetikleyici `<tür>:<tur ya da kayıt kimliği>` yazar.

## 37 · Satış durdurma şubededir ve iki kez denetlenir

Menü kaleminin uygunluğu menüye aittir ve menü şubeler arasında paylaşılabilir. Karar: `branch_stock_outs (şube, ürün, bitiş)` yalnız o şubeyi durdurur, ürün olarak da set menü bileşeni olarak da. Menü okuması durdurulmuş ürünü `available: false` gösterir; sipariş yolu katalogdan `ITEM_UNAVAILABLE` alır, katalog okunduktan sonra gelen durdurmayı satır tetikleyicisi yakalar (`lines_stocked_out`, ayrıntıda satır sırası) ve API aynı yanıtı verir. Durdurma işlenirken yazılan sipariş geçer; durdurma kaydedildikten sonra yazılan satır reddedilir.

## 38 · Kapanışta borç E'de engel değil, neden ister

Ödenmemiş adisyon kapatılabilir ama neden zorunludur (`visits_close_reason`) ve kapanış olayı ile denetim kaydında görünür. Meşgul ziyaret yalnız `orders.void` ile ve nedenle zorla kapanır: bekleyen turlar reddedilir, canlı fişlerin kalemleri iptal edilir. Kapanışta açık çağrılar `DONE` olur ve `VISIT_CLOSED` olayı yazılır; kapatan personel, misafir yolu ya da temizlik işi olabilir. Onaylanmış oda hesabı turu kasada borç sayılmaz, nedensiz kapanışı engellemez (karar 41).

## 39 · Hazırlanmış yemeği STAFF iptal edemez

Fiş bir adım geri alınabildiği için `IN_PROGRESS` → `NEW` hazırlık izini siliyordu; `orders.void` yetkisi olmayan garson önce geri alıp sonra iptal ederek hazırlanmış yemeği hesaptan düşürebilirdi. Karar: `tickets.first_started_at` ilk başlamada yazılır, hiçbir yazıcı (sahibi dahil) silemez ya da değiştiremez (tetikleyici eski değeri korur). STAFF yalnız hiç başlamamış fişin kalemini iptal edebilir (`NEW` ve `first_started_at` boş). `IN_PROGRESS` → `NEW` geri alma ayrıca `orders.void` ister; `READY` → `IN_PROGRESS` `orders.manage` ile kalır.

## 40 · Meşgul ziyaret kimse tarafından kapatılmaz; yeni misafire devredilmez

Misafir yolu boşta kalan `AUTO` ziyareti, bekleyen turu ya da servis edilmemiş fişi olsa bile kapatıyordu; ardından kapalı ziyaretin turu kabul edilebiliyor, adisyon açık listeden düşüyordu. Karar: `visits` üzerindeki `close_guard` tetikleyicisi meşgul ziyaretin kapanışını her yazıcı için reddeder (`visits_busy`): misafir yolu, temizlik işi (süzgecinin ardında ikinci savunma) ve personel (`close_visit` zorlamasızsa reddeder, zorlamada önce işi bitirir). Tetikleyici kapatanın ziyaret satırını tuttuğu anda çalışır; kayıt sırasında turu yazan işlem de aynı satırı tuttuğu için (`round_admission`) kaydedilen tur görülür. Yeni okutmada anlamı: ziyaretin boşta kalma süresi dolmamışsa (meşgul olsun olmasın) yeni misafir ona katılır; süre dolmuş ve meşgulse ziyaret kapatılmaz, yeni misafir eski adisyona katılmaz, yeni ziyaret de açılmaz: `POST /sessions` 409 `TABLE_BUSY` döner, vitrin "personele başvurun" der (metin E3). Personel servis edince ya da masayı kapatınca sonraki okutma yeni ziyaret açar. Personelin ziyarete dokunan her eylemi etkinlik sayıldığı için çalışılan masa zaten boşta kalmaz.

## 41 · Oda hesabı kasada borç değildir

Onaylanmış oda hesabı turu otelin folyosuna aittir (H aşaması), kasada tahsil edilmez. Karar: `round_due` oda hesabı turu için 0'dır; `record_manual_settlement` onu reddeder (`round_settlements_room_charge`); yalnız oda hesabı olan ziyaretin borcu 0'dır ve nedensiz kapanır. Odaya yazılan tutar ayrı işlevlerdedir (`round_room_charge`, `visit_room_charge`) ve okuma modellerinde `roomChargeMinor` olarak görünür. Tutarın ortak kısmı (`round_value`: kabulden sonra toplam − iptaller) iki hesapta da aynıdır.

## 42 · Kapanmış ziyarete yazı yapılmaz, geç ödeme dışında

Kapanış sonrası kabul, ret, iptal, fiş geçişi ve çağrı eylemleri tutarsız durum doğurur. Karar: `operations_hold_visit` sonucunu her işlev kullanır; kapalı ziyaretin turuna, fişine ya da çağrısına dokunan her personel yazısı `visits_closed` (409 `VISIT_CLOSED`) alır, durum ya da sürüm denetiminden önce. Tek istisna elle tahsil kaydıdır: kapanmış ziyaretin borcu sonradan kasada ödenebilir, kayıt `after_close = true` taşır ve adisyon ayrıntısında `afterClose` olarak görünür. Kapalı ziyarette bekleyen tur ya da canlı fiş kalmaz: tur kaydı açık ziyaret ister (`round_admission`), kapanış meşgul ziyareti reddeder (karar 40), zorla kapanış önce işi bitirir.

## 43 · Tur numarası işlem sonunda, akış kilidi altında verilir

`round_numbers` sayaç satırı tur yazılınca kilitlenip işlem sonuna kadar tutuluyordu; bu, bir şubenin bütün misafir siparişlerini sipariş işleminin tamamı boyunca sıraya sokuyordu. Karar: sayaç tablosu kaldırıldı. Tur numarasız (`NULL`) yazılır; ertelenmiş `assign_seq` tetikleyicisi şubenin akış sayacını kilitledikten sonra o işlemin turlarını numaralar: kilit şubenin önceki bütün işlemlerinin tamamlandığını garanti ettiği için iş günündeki en büyük numara + 1 boştur, numaralar boşluksuzdur (geri alınan işlem numara tüketmez). Kilit zaten işlem sonunda alınan akış kilididir; ek bir sıralama noktası yoktur. Numaralama turun kaydının parçasıdır: sürüm artmaz, denetim ve akış satırı yazılmaz; satırı numarasız gören başka işlem yoktur. Misafirin ilk yanıtında numara yoktur (misafir yanıtı zaten numara taşımıyordu); personel ekranları kayıttan sonra okur. Test: açık bir sipariş işlemi başka bir siparişi bekletmez ve numaralar tamamlanma sırasını izler.

## 44 · Bildirim işlem başına şube başına birdir; tamamlanma kilidinin maliyeti ölçülecek

`pg_notify` aynı işlemde aynı kanal ve yükle birden çok çağrılırsa PostgreSQL bildirimi bir kez teslim eder; `feed_assign` şube başına bir çağrı yapar, ertelenmiş bir kabulün sonradan eklediği satırlar ikinci bir bildirim üretmez (test). Bilinen maliyet: `NOTIFY` yapan her işlem tamamlanırken küme genelinde bir bildirim kuyruğu kilidi alır, yani bildirimli işlemlerin tamamlanması sıralanır. E'de sipariş hızında sorun beklenmiyor; yük testinde (E4 ya da yayın öncesi) ölçülecek, gerekirse bildirim ayrı bir dağıtıcıya taşınır.

## 45 · Akış temizliği şube başına önektir

Temizlik `at` sırasıyla siliyordu; `at` işlemin başlangıç anıdır ve numara sırasıyla aynı değildir, bu yüzden numaralar arasında delik kalabiliyordu ve delikten sonra okuyan ekran olayı sessizce atlayabilirdi. Karar: işin akışa doğrudan yetkisi yoktur; `qr_directory`'nin `feed_purge(batch)` işlevini çağırır. İşlev her şubede, 48 saatten genç ilk satırın öncesine kadar olan satırları siler: yalnız numara önekleri gider, delik kalmaz; gençten sonra gelen eski satır bir sonraki temizliği bekler. `feed_read` önekin gerisinde kalan okuyucuya `reset` verir.

## 46 · Fiş üretimi yönlendirmeyi tutar; satırsız tur serbest bırakılamaz

Fiş, yönlendirmenin gösterdiği istasyona yazılırken eşzamanlı bir yönlendirme silme ve istasyon arşivleme fişi arşivli istasyona düşürebilirdi. Karar: `route_station` kullandığı yönlendirme satırını işlem sonuna kadar `FOR SHARE` tutar. Silme ya da taşıma bu sürümü bekler; önce tamamlanmışsa yönlendirme atlanır ve sıradaki eşleşme (en son şube varsayılanı) kullanılır. Arşiv yönlendirmesi olan (`stations_routed`; varsayılan istasyon hep yönlendirilmiştir) ya da canlı fişi olan (`stations_busy`) istasyonu reddeder. Ayrıca serbest bırakma hiç fiş üretmezse (satırlar yazılmadan kabul) reddedilir (`rounds_released_without_lines`); böyle tur hiç tamamlanamazdı.

## 47 · Çağrı sayısı ziyaret başına sınırlıdır; dinleme kanalı kısıtlanamaz

Çağır ve geri çek döngüsü personel ekranlarını ve akışı doldurabilirdi. Karar: bir ziyaret 10 dakikada en çok 10 çağrı açar (`service_calls_rate`, `OPERATION_LIMITS.callsPerWindow`, `callWindowMinutes`); sayım ziyaret satırı kilidi altındadır. Açık çağrıyı döndüren ikinci basış sayılmaz. `LISTEN qr_feed`: PostgreSQL'de `LISTEN` için yetki yoktur, veritabanına bağlanabilen her rol her kanalı dinleyebilir ve kaldırılacak bir hak yoktur. Bu veritabanına bağlanabilen roller yalnız uygulamanın kendi rolleridir (`qr_owner`, `qr_runtime`, `qr_staff`, `qr_worker`, `qr_mailer`); yük yalnız şube kimliğidir (işletme, içerik ya da kişi bilgisi yok). Dışarıya açılacak bir okuma rolü eklenirse bildirim ayrı veritabanına ya da dağıtıcıya taşınır.

## 48 · Açık akış oturumu canlı tutmaz

Canlı akış her okumasında `identity.enter_staff` çağırıyordu; bu, oturumu beş dakikada bir "görüldü" sayıyordu. Bir sekmede açık kalan pano, kimse dokunmasa da 12 saatlik boşta kalma süresini sonsuza kadar uzatıyordu. Karar: akışın her veritabanı erişimi `identity.enter_staff_passive` ile yapılır (API'de `withStaffPassive`, yalnız akış kullanır). İşlev `enter_staff` ile aynı denetimi ve bağlamı kurar (ortak gövde `identity.open_staff_context`, `qr_staff` çağıramaz), ama `last_seen_at` güncellemez ve işlemi salt okunur yapar; bu yolla hiçbir şey değiştirilemez, kendi oturumu bile. Yeni bir yetki açmaz: anahtarı tutan zaten `enter_staff` çağırabilir. Oturum bitince (çıkış, iptal, parola değişimi, işletme değişimi, kullanıcının kapatılması) `identity.staff_sessions`, üyelik kaldırılınca ya da rolü değişince `identity.memberships` üzerindeki tetikleyici işlem sonunda `qr_staff_session` kanalına yalnız kimlik içeren bir bildirim yollar (`session:<id>`, `user:<id>`). API bu bildirimle o oturumun ya da kullanıcının akışlarını hemen yeniden doğrular; bildirim karar vermez, doğrulama verir. Bildirim gelmeyen durumda (boşta süresinin dolması) akış son başarılı okumadan 60 saniye sonra doğrular ve 70 saniyede doğrulanamamışsa kapanır. Yapamadığı: boşta süresi dolan oturumu anında görmek (en geç 70 saniye) ve kopan bir `LISTEN` bağlantısı sırasında kaçan bildirimi geri getirmek (yeniden bağlanınca her akış yeniden okur, yine 70 saniye sınırı geçerlidir).

## 49 · Akış okumaları süreç başına sınırlı bir kapıdan geçer

Bir bildirim şubenin bütün akışlarını aynı anda uyandırıyordu; her biri personel havuzundan (10 bağlantı) bağlantı alıyordu. Yoğun bir anda 50 pano havuzu doldurup gerçek personel isteklerini bekletebilirdi. Karar: bütün akış okumaları API süreci başına 3 eşzamanlı okumalık bir kapıdan (`StreamGate`, ilk gelen ilk) geçer, böylece havuzun en az 7 bağlantısı yönetim isteklerine kalır. Bir şubenin bildirimleri 150 ms pencerede birleşir; abone başına bekleyen uyandırmalar tek okumaya iner; `LISTEN` yeniden bağlanınca bütün akışlar 1 saniyelik rastgele bir aralığa yayılarak okur. Okuma sonuçları aboneler arasında paylaşılmaz: her okuma kendi oturumunun denetimiyle yapılır (akış satırı yalnız kimlik taşır, paylaşmanın kazancı küçük, oturum başına denetimden vazgeçmenin bedeli büyük). Sınırlar süreç başınadır: oturum 4, işletme 50, toplam 500 akış; N süreçte N katı. Kapıda bekleyen okuma 48'deki 70 saniyelik sınıra sayılır.

## 50 · Misafir masanın hesabını toplam olarak görür, kalem olarak yalnız kendininkini

Kalkarken ödemede misafirin masanın tamamını ödeyebilmesi için borcu bilmesi gerekir; E'deki karar ise misafire başkasının turunu göstermiyordu ve `AUTO` ziyarete katılan bir yabancı her şeyi görmemeli. Karar: ödeme ekranı misafirin kendi turlarını kalem kalem, masadaki diğer siparişleri tek satırda toplam tutar olarak gösterir. Kapsam seçenekleri: yalnız kendi siparişleri, masanın tamamı, tutar girme.

## 51 · Sağlayıcının gizli anahtarı internete açık süreçte durmaz

Ödeme oturumu açmak ve bildirimi doğrulamak işyerinin gizli anahtarını ister. Anahtar API sürecinde dursaydı, o süreci ele geçiren "ödendi" üretebilirdi. Karar: sağlayıcıyla yalnız ayrı ödeme hizmeti (`qr_payments`) konuşur ve özel anahtarı yalnız o tutar. API ödeme isteğini yazar ve bildirimi ham olarak kaydeder (`qr_hooks`, imza doğrulamaz); yönetim paneli kimlik bilgisini açık anahtarla mühürleyip yazar ve geri okuyamaz. Ödeme başlatma bu yüzden eşzamansızdır. Ödeme tabloları giriş yapamayan `qr_ledger` rolüne aittir.

## 52 · Ödenebilir borç tek işlevden okunur; tahsil o anki borçla sınırlıdır

`round_due` bekleyen ön ödemeli turda sıfır döner ve eksi olabilir; ayırma ve tahsil bunu doğrudan kullanırsa ön ödeme hiç başlamaz, eksi borçlu tur başkasının borcunu düşürür. Karar: `round_payable` tek kaynaktır. Tahsil satırı `min(ayırma, o anki round_payable)` kadardır; artan her kuruş dağıtılmamış kalır ve otomatik iade kaydına dönüşür. Geç gelen tahsil yalnız ödemenin özgün kapsamındaki turlara yazılır. İade yalnız iade borcu (`−round_due`) kadar yapılabilir; önce kalem iptal edilir.

## 53 · Belirsiz iade yeniden gönderilmez

Zaman aşımına uğrayan iade isteği başarısız sayılıp yeniden gönderilirse para iki kez iade edilebilir; sağlayıcıların yineleme anahtarını desteklediği varsayılamaz. Karar: belirsiz sonuç `UNKNOWN` durumudur, önce sağlayıcıya sorulur; yeni iade yalnız kesin retten sonra açılır. Bekleyen ve belirsiz iadeler borç hesabında gönderilmiş sayılır.

## 54 · Gerçek sağlayıcı uyarlamaları test ortamı kimlik bilgisini bekler; bahşiş ertelendi

Belgeden yazılıp kendi örnek yanıtlarımızla sınanan bir iyzico ya da PayTR uyarlaması çalıştığını kanıtlamaz ve zorunlu alıcı alanları (kişisel veri) sözleşmeyle netleşir. Karar: G aşaması simülatörle tamamlanır; G4 (gerçek uyarlamalar) işletme sahibinin test hesabı açmasını bekler. Bahşiş, sağlayıcıdaki sepet kalemi ve iade sırası soruları netleşene kadar kapsam dışıdır.

## 55 · Sağlayıcının doğruladığı tutar tahsil edilmiş tutardır

İlk tasarımda istenenden farklı tutar ya da para birimiyle gelen tahsil yalnız bulgu yazıyor, ödeme `PENDING` kalıyordu: sağlayıcının elindeki para hiçbir defterde görünmüyor, iadesi de açılamıyordu. Karar: doğrulanmış tahsil her zaman `CAPTURED` yazılır; `captured_minor` sağlayıcının tutarıdır, istenen tutar ayrıca saklanır. Fazla gelirse kapsam en çok istenen kadar ödenir; eksik gelirse ön ödemede hiçbir şey tura yazılmaz ve tur sistemce reddedilir (`PAYMENT_FAILED`), diğer kapsamlarda gelen tutar özgün kapsama eskiden yeniye yazılır; para birimi farklıysa hiçbir şey yazılmaz. Yazılmayan her kuruş otomatik iade edilir ve her farka `AMOUNT_MISMATCH` ya da `CURRENCY_MISMATCH` bulgusu düşer. Değişmez artık `tahsil edilen = tahsil satırları + dağıtılmamış`.

## 56 · Ödemenin yol açtığı her bekleme bitiş + 5 dakikayla sınırlıdır

Sağlayıcı hiç yanıt vermezse ödeme `PENDING` kalıyor, ayırmaları süresiz sayılıyordu: ön ödemeli tur bekliyor, ziyaret kapanmıyor, yeni misafir `TABLE_BUSY` alıyor, elle tahsil zorlama istiyordu. Karar: bitiş zamanı + 5 dakikadan sonra ödeme `PENDING` kalsa da ayırmaları hiçbir hesapta sayılmaz (`round_held`, `visit_paying`, `PAYMENT_IN_PROGRESS` retleri). Sınır içinde ödemesi kalmayan ya da `timeoutMinutes + 5` dakikada hiç ödeme başlatılmamış ön ödemeli tur, ödeme hizmetinin `expire_prepaid_rounds` adımıyla `PAYMENT_TIMEOUT` nedeniyle reddedilir (`SKIP LOCKED`, tekrar çağrılması zararsız). Sonra gelen tahsil tamamen iade edilir. Bunun sonucu olarak ön ödemeli turun kasada ödenmesi de bu süreyle sınırlıdır.

## 57 · Ödemeden yalnız onu başlatan misafir vazgeçer; sağlayıcıdaki ödeme yalnız sorularak biter

Masadaki her misafir başkasının ödemesini iptal edebiliyordu; sağlayıcı sayfasında ödenmiş bir ödeme de "vazgeçildi" yazılabiliyordu. Karar: vazgeçme yalnız ödemeyi başlatan oturuma açıktır, başkası 404 alır. `CREATED` ödeme hemen `CANCELLED` olur (ön ödemeli tur `PAYMENT_CANCELLED` ile reddedilir). `PENDING` ödemede yalnız istek yazılır ve misafire "vazgeçme istendi" gösterilir; ödeme hizmeti sağlayıcıya sorar, ödenmemişse oturumu kapatıp `CANCELLED` yazar, ödenmişse normal tahsil işlenir.

## 58 · Simülatör ve canlı hesaplar platform anahtarıyla açılır

Simülatör her ortamda seçilebiliyordu; üretimde bir işletmenin simülatörle "tahsil" etmesi önlenmeliydi. Karar: iki platform anahtarı vardır, `payments.liveEnabled` ve `payments.simulatorEnabled`; ikisi de varsayılan kapalıdır ve yalnız `qr_platform` değiştirir. Anahtar hesabın yazılmasında, misafirin ödeme başlatmasında (kapalıysa `ONLINE_DISABLED`) ve ödeme hizmetinin iş almasında denetlenir; hizmet kapalı hesabın işini almaz, raporlar (`BLOCKED`). Böyle bir hesabın ödemesi kasadan iade edilir. Yerel laboratuvar, testler ve demo simülatörü açıkça açar.

## 59 · Uyarlaması olmayan sağlayıcı yoktur

Hizmette uyarlaması olmayan (iyzico, PayTR) ya da kimlik bilgisi açılamayan bir hesap sonsuz iş üretiyordu: olayları her kirada yeniden alınıyor, ödemeleri `CREATED` kalıyor, günlük her döngüde yazılıyordu. Karar: uyarlaması yazılıp doğrulanmamış sağlayıcı sistemde yok sayılır. Her sağlayıcının kendi platform anahtarı vardır (`payments.iyzicoEnabled`, `payments.paytrEnabled`, `payments.simulatorEnabled`; canlı kip ayrıca `payments.liveEnabled`), hepsi varsayılan kapalıdır; veritabanı kapalı sağlayıcının hesabını yazmaz (`payment_accounts_provider_disabled`), bildirim ucu iyzico ve PayTR için profil taşımaz (404). Hizmetin bağlayamadığı hesapta iş kesin biter: olay `INVALID` (`NO_ADAPTER` ya da `CREDENTIAL`) olur ve gövdesi silinir; hiç gönderilmemiş ödeme `FAILED` olur (ön ödemeli tur reddedilir); `SENDING` alınmış iade gönderilmeden `REQUESTED`'e geri bırakılır; sağlayıcıda oturumu olabilecek ödeme ve sorulacak iade geri çekilir ve beklemeye alınır. Hesap, neden ve gün başına tek `ACCOUNT_UNUSABLE` bulgusu ve tek günlük satırı yazılır.

## 60 · İade sorgusu olmayan uyarlamada belirsiz iadeyi personel çözer

Belirsiz iade yeniden gönderilmez (karar 53); ama iadeyi soramayan bir uyarlamada `UNKNOWN` iade sonsuza dek bekliyordu. Karar: uyarlama `refundLookup` yeteneğini bildirir. Varsa iade kendi kimliğimizle sorulur; "bulunamadı" yanıtı gönderimden 24 saat sonra `FAILED` olur. Yoksa ya da sorgu 24 saat boyunca yanıt vermezse iade `UNKNOWN` kalır ve iade başına tek `REFUND_UNRESOLVED` bulgusu yazılır. Personel sağlayıcının panelinden bakıp `resolve_refund(refund, sürüm, 'SUCCEEDED'|'FAILED', gerekçe)` ile sonucu yazar (`payments.refund`, gerekçe zorunlu, denetim kaydında personel olarak). `UNKNOWN` iken otomatik yeniden gönderim yoktur; `FAILED` yazılan otomatik iade karar 53'teki gibi yeniden denenir. Simülatör uyarlaması bu kipi sınamak için sorgusuz da kurulabilir.

## 61 · Kira yalnız boş şeride verilir ve her yazma kirasını gösterir

Hizmet bir turda 20 satır alıp dört şeritte işliyordu: sırada bekleyen satırın kirası çağrı yapılmadan bitebiliyor, ikinci örnek aynı ödemeyi açıyor, eski sahibin yazması yine kabul ediliyordu. Başarısız tek bir kalem de bütün döngüyü yavaşlatıyordu. Karar: her talep yalnız boş şerit sayısı kadar satır alır, adil sıralıdır (her hesabın ilki, sonra ikincisi) ve satıra yeni bir `claim_token` verir. Hizmetin her yazma işlevi bu jetonu alır; jeton tutmazsa hiçbir şey değişmez ve sonuç `STALE` olur. Sağlayıcı çağrısından önce kalan kira o çağrının en kötü süresiyle (zaman aşımı ve yeniden denemeler) karşılaştırılır; yetmiyorsa çağrı yapılmaz. Bitirilemeyen kalem `defer_claim` ile kendi bekleme süresini alır (10 sn, katlanarak, en çok 10 dk); toplu bekleme yalnız talep ve bağlantı hatalarında uygulanır. Gönderilmediği kesin iade (`not_sent`: açık devre kesici, reddedilen bağlantı, bağlanamayan hesap, yetmeyen kira) `release_refund` ile `REQUESTED`'e döner; `UNKNOWN` yalnız isteğin sağlayıcıya ulaşmış olabileceği durumdur. Mutabakat kendi şeridinde ve takviminde, hesap başına son mutabık gün saklanarak (`reconciliation_state`) çalışır ve döngüyü hiç bekletmez.

## 62 · Para hareketleri tarihsel para birimini korur; açık bakiye varken şube para birimi değişmez

Bu kararın "açık bakiye engeller" kuralı karar 66 ile daraltıldı: yalnız süren iş (açık ziyaret, bitmemiş ödeme ya da iade, serbest bırakılmamış ayırma) engeller.

Şubenin güncel para birimi değiştirildiğinde, geçmiş bir tura yapılan elle iade (`ledger.record_manual_refund`), geçmiş ziyaret okuması ve gün sonu raporu güncel şube birimini okuyabiliyordu (ör. TRY siparişe EUR iade yazılması). Karar: mevcut bir tura, ödemeye veya iadeye bağlı her tutar kendi kayıtlı tarihsel para birimini (`rounds.currency`, `payments.captured_currency`, `refunds.currency`) taşır; hiçbir okuma, iade, rapor, CSV veya panel ekranı şubenin güncel para birimini geçmiş kayıtlara uygulamaz. Ayrıca şubede kapatılmamış parasal yükümlülük varken — açık ziyaretlerin yanı sıra kapanmış ziyaretlerde ödenmemiş borç (`round_payable > 0`), iade borcu (`round_due < 0`), süren ödeme (`CREATED`/`PENDING`), süren iade (`REQUESTED`/`SENDING`/`UNKNOWN`) veya iade edilmemiş dağıtılmamış tutar — şubenin para birimi değişikliği veritabanı tetikleyicisiyle (`branches_currency_unsettled`, API `409 CURRENCY_UNSETTLED`) reddedilir. Yalnız kapalı ve kapanmış geçmiş kaldığında para birimi değişikliğine izin verilir ve geçmiş kayıtlar özgün para birimini korur.

## 63 · Günlük mutabakat gerçekleşen tahsilatla çift yönlü karşılaştırır; geçici durum ertelenir, çoklu referans ayrı bulgudur

Günlük mutabakat yalnız sağlayıcının başarılı dediği kayıtları yerel durumla karşılaştırıyor, yerelde başarılı olup sağlayıcıda başarısız olanları, tutar ve para birimi farklarını ve aynı yerel kimliğe gelen birden fazla farklı sağlayıcı referansını sessizce atlıyordu; ayrıca `reconcile_window` istenen tutarı döndürüyordu. Karar: `reconcile_window` tahsil edilmiş ödemelerde gerçekleşen `captured_minor` ve `captured_currency` değerlerini döndürür. Mutabakat hem ödemede hem iadede her iki yöndeki kesin durum farkını (`STATE_MISMATCH`), tutar farkını (`AMOUNT_MISMATCH`), para birimi farkını (`CURRENCY_MISMATCH`), tek taraflı kayıtları (`MISSING_PROVIDER`, `MISSING_LOCAL`) ve aynı yerel kimliğe eşlenen iki farklı başarılı sağlayıcı referansını (`DUPLICATE_PROVIDER_REF`) kaydeder; aynı referansın yinelenmiş bildirimi `DUPLICATE_PROVIDER_REF` sayılmaz. Sağlayıcıdaki geçici (`PENDING`) durumlarda kesin sonuca varılmaz ve gün işaretlenmeden sonraki koşuya bırakılır. Tekrar koşuları özne ve bulgu türü başına tekildir (`dedupe_key`); otomatik bakiye düzeltmesi yapılmaz.

## 64 · Gün sonu raporu ve CSV her para tutarını kendi para biriminde gruplar

Gün sonu raporunda `pendingRefunds` ve `pendingPayments` para birimi taşımıyor, panel ve CSV bunları ve bazı diğer toplamları şubenin tek para birimiyle biçimlendiriyordu (ör. TRY şubedeki 50 EUR iadenin 50 TRY görünmesi). Karar: `ledger_day_orders`, `ledger.day_report`, API yanıtı, CSV dışa aktarımı ve gün sonu ekranındaki her parasal alan (`settlements`, `payable`, `refundDebt`, `captures`, `refunds`, `failedRefunds`, `pendingPayments`, `pendingRefunds` durum+birim bazında, `stuckRefunds`, `unallocated`) kendi kayıtlı para birimine göre gruplanır; raporun üst düzeyinde tek bir şube para birimi damgası bulunmaz ve 100 TRY ile 50 EUR her zaman iki ayrı satır olarak kalır.

## 65 · Kayıp başlatma yanıtı geri alınır; misafir ödeme kapsamı kendiliğinden genişlemez

Misafir `POST /payments` yanıtını sunucu kaydından sonra kaybederse sekmede yalnız `Idempotency-Key` kalıyor, yenilemede ödeme izlenmediği ve kalan bakiye ayrıldığı için ödeme/devam düğmesi görünmüyordu. Ayrıca "yalnızca benimkiler" başka işlemle kapandığında seçim sessizce "tüm masa" kapsamına geçebiliyordu. Karar: vitrin yüklemede `bill.payments` içindeki kendi açık (`CREATED`/`PENDING`) ödemesini yerel depodan bağımsız olarak devralır; devralınan ödeme kendiliğinden yönlendirmez, devam veya vazgeçme seçeneği sunar. Kimliği eksik saklı girişim sayfa yüklemesinde kendiliğinden yeniden gönderilmez (sunucuya hiç ulaşmamış eski bir girişimin saatler sonra yeni ödeme açması önlenir); hesapta açık ödeme yoksa saklı girişim silinir ve misafir normal ödeme ekranını görür. Seçili kapsam artık ödenebilir değilse vitrin kapsamı kendiliğinden genişletmez: seçimi temizler, açıkça bildirir ve misafirin yeni kapsamı bilinçli olarak seçmesini ister.

## 66 · Şube para birimi değişikliği yalnız süren işte engellenir

Karar 62'de şube para birimi değişikliği bütün geçmiş boyunca `round_payable > 0` veya `round_due < 0` olan turlar ile bitmiş ödemelerdeki dağıtılmamış tutarlar için de engelleniyordu; bu yüzden ödenmeden zorla kapatılmış tek bir ziyaret şubenin para birimini kalıcı olarak kilitleyebiliyordu. Her para kaydı (`rounds.currency`, `payments.captured_currency`, `refunds.currency`) artık kendi tarihsel para birimini taşıdığı ve geçmiş bir tura sonradan yapılan elle tahsilat veya iade o turun özgün para biriminde kaldığı için bu geniş engel gereksizdir. Karar: şube para birimi değişikliği yalnızca **süren iş** varken reddedilir: (a) şubede açık ziyaret (`branches_currency_open_visit`, API `409 CURRENCY_LOCKED`), (b) sonlanmamış ödeme (`CREATED`/`PENDING`), (c) sonlanmamış iade (`REQUESTED`/`SENDING`/`UNKNOWN`), (d) serbest bırakılmamış ayırma (`payment_holds.released_at IS NULL`) (`branches_currency_unsettled`, API `409 CURRENCY_UNSETTLED`). Kapalı ziyaretlerdeki ödenmemiş borç, iade borcu ve bitmiş ödemelerin dağıtılmamış tutarı artık değişikliği engellemez; bu kayıtlara sonradan yapılan elle tahsilat ve iadeler özgün tarihsel para biriminde yazılır. Koruma tetikleyicisi (`branches_currency_unsettled_guard`) savunma katmanı olarak şube satırında `SELECT … FOR UPDATE` kilidi alır.
