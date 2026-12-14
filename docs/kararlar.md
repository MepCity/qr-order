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
