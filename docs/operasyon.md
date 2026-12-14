# Operasyon (E aşaması) tasarımı

Kapsam: misafirin gönderdiği turun kabulü, istasyonlara (mutfak, bar) dağıtımı, hazırlık ve servis durumu, açık adisyon görünümü, garson çağırma ve ekranlara canlı akış. Tahsilat (G), otel ve yazarkasa bağlantısı (H) bu aşamada yoktur; yerleri ayrılır.

## Kavramlar

- **Tur (`rounds`)**: misafirin tek gönderimi. Bugün yalnız bekleme durumlarıyla doğar.
- **Fiş (`tickets`)**: bir turun tek bir istasyona düşen parçası. Tur başına istasyon başına en çok bir fiş.
- **Fiş kalemi (`ticket_items`)**: fişteki hazırlanacak şey. Bir sipariş satırı ya da set menünün başka istasyona giden bileşeni.
- **İstasyon (`stations`)**: şube kaydı (ad, sıra). Ürün ve sipariş satırı bir **yönlendirme anahtarı** taşır (`BAR`, `KITCHEN`); `station_routes (şube, alan ya da boş, anahtar → istasyon)` anahtarı o şubenin istasyonuna çevirir. Her şubenin zorunlu bir varsayılan istasyonu vardır, böylece hiçbir fiş ekransız kalmaz (barı olmayan şube, oda servisi mutfağı ayrı olan otel).
- **Çağrı (`service_calls`)**: misafirin garson ya da hesap isteği.
- **Akış (`branch_feed`)**: şube başına kesintisiz artan sıra numarasıyla değişiklik kaydı; canlı ekranların ve yeniden bağlanmanın dayanağı.

## Durum makineleri

Kurallar veritabanındadır (D aşamasındaki gibi); API yalnız çağırır ve hatayı çevirir.

**Tur**

| Durum                    | Anlamı                                            | Çıkış                                           |
| ------------------------ | ------------------------------------------------- | ----------------------------------------------- |
| `AWAITING_STAFF`         | Personel onayı bekliyor (sonra öde, teslimde öde) | `ACCEPTED`, `REJECTED`                          |
| `AWAITING_ROOM_APPROVAL` | Oda hesabı onayı bekliyor                         | `ACCEPTED`, `REJECTED`                          |
| `AWAITING_PAYMENT`       | Ön ödeme bekliyor                                 | `ACCEPTED` (yalnız ödeme kanıtıyla), `REJECTED` |
| `ACCEPTED`               | İstasyonlara dağıtıldı                            | `COMPLETED`, `CANCELLED`                        |
| `COMPLETED`              | Bütün fişleri bitti (servis edildi ya da iptal)   | son                                             |
| `REJECTED`               | Kabul edilmeden reddedildi (neden zorunlu)        | son                                             |
| `CANCELLED`              | Kabulden sonra tümüyle iptal (neden zorunlu)      | son                                             |

- `AWAITING_STAFF` turları, mevcut `ordering.staffApproval` ayarı kapalıysa (varsayılan) kayıt işleminin sonunda `ACCEPTED` olur: ertelenmiş, yetkili bir tetikleyici fişleri satırlardan ve seçimlerden üretir (tur satırlarından önce eklendiği için kayıt anında üretilemez). Odalarda onay istenecekse ayar belgesiyle açılır.
- Başlangıç durumu kuralı (`rounds_state_follows_method`) yalnız kayıt anında geçerli bir tetikleyiciye taşınır; misafir rolü `state` sütununa sonradan yazamaz. Sonraki geçişleri yalnız yetkili geçiş işlevleri yapar. Tura `version` ve geçiş damgaları (`accepted_at`, kim) eklenir.
- Misafir, `AWAITING_*` durumundaki kendi turunu geri çekebilir (`WITHDRAWN`). Onaylanmayan tur panoda yaşıyla uyarı verir; süre aşımıyla otomatik ret bu aşamada yok.
- `AWAITING_ROOM_APPROVAL` bu aşamada yalnız yetkili personelin elle onayıyla ilerler; onaylayan, zaman ve isteğe bağlı harici referans kaydedilir. Otel sistemi bağlantısı H'de aynı geçişi kullanır.
- `AWAITING_PAYMENT` bu aşamada yalnız "kasada tahsil edildi" elle kaydıyla ilerler (`orders.settle` izni). Bu bir bayrak değil, yalnız eklenen bir kayıttır: yöntem, tutar (turun toplamına eşit), kişi, zaman. Tahsilden sonra yapılan iptal ve aynı kişinin hem tahsil hem iptal yapması raporda işaretlenir. Çevrimiçi tahsilat G'de aynı geçişi ödeme kanıtıyla çağırır. Elle kayıt tahsilat entegrasyonu değildir ve öyle raporlanmaz.
- `ACCEPTED` geçişi aynı işlemde fişleri ve kalemlerini üretir (tetikleyici). Yinelenen kabul isteği ikinci fiş üretmez: `UNIQUE (tenant, round, station)`.
- `COMPLETED` türetilir: son fiş de bitince veritabanı kendisi yazar. Her fiş geçişi önce tur satırını kilitler; iki istasyon son iki fişi aynı anda bitirse de tur tamamlanır.

**Fiş**: `NEW` → `IN_PROGRESS` → `READY` → `SERVED`; her canlı durumdan `CANCELLED`. Geri adım yalnız bir basamak ve yalnız `READY` → `IN_PROGRESS`, `IN_PROGRESS` → `NEW` için (yanlış dokunuşu düzeltmek). Her geçiş satır sürümüyle (`If-Match`) yapılır; iki tablet aynı fişi ilerletirse biri 412 alır.

**Fiş kalemi**: `ACTIVE` ya da `VOIDED`. Kalem iptali (`orders.void`, neden zorunlu) satırı silmez; `line_voids` kaydı yazar. Bir fişin bütün kalemleri iptal olursa fiş `CANCELLED`, bütün fişleri iptal olursa tur `CANCELLED` olur. `line_voids` yalnız eklenen bir defterdir; borç saklanmaz, işlevle hesaplanır (satır toplamı − iptaller; G ödeme defterini ekler). `rounds.total_minor` değişmez. Para etkisi olan iptal satır düzeyindedir ve satırın bütün istasyonlardaki kalemlerini düşürür; set menü bileşeninin iptali yalnız hazırlığı durdurur. Personel yalnız `NEW` fişteki kalemi iptal edebilir, ötesi yönetici işidir. Kısmi adet iptali bu aşamada yok (borç kaydına). Ziyaretin harcama sınırı reddedilen, geri çekilen ve iptal edilen tutarları saymaz (bugün sayıyor, E1'de düzelir).

**Çağrı**: `OPEN` → `ACKNOWLEDGED` → `DONE`; misafir `OPEN` iken geri çekebilir (`WITHDRAWN`). Ziyaret başına tür başına tek açık çağrı. Ziyaret kapanınca açık çağrılar kapanır.

**Ziyaret**: personel `STAFF` ve `STAY` kipindeki noktada ziyaret açar ve kapatır; `AUTO` ziyareti de kapatabilir. Kapanış, bitmemiş fiş ya da bekleyen tur varken reddedilir (`VISIT_BUSY`); yönetici bekleyenleri reddedip/iptal edip kapatabilir. Ödenmemiş borç E'de kapanışı engellemez ama neden ister ve raporda görünür; G'de kural sıkılaşır. Aynı meşguliyet kuralı temizlik işine de uygulanır: boşta kalan `AUTO` ziyaret, bitmemiş fişi ya da bekleyen turu varken kapanmaz; personel eylemi ziyaret etkinliği sayılır.

## Yetkiler

`@qr/domain` içine eklenir; veritabanı işlevleri canlı oturumdan yeniden sorar.

| Eylem                                                                                 | OWNER | MANAGER | STAFF |
| ------------------------------------------------------------------------------------- | ----- | ------- | ----- |
| `orders.read` (var)                                                                   | ✓     | ✓       | ✓     |
| `orders.manage`: tur kabul/ret, fiş ilerletme, çağrı, ziyaret aç/kapat, satışı durdur | ✓     | ✓       | ✓     |
| `orders.void`: kalem ve tur iptali, zorla kapatma                                     | ✓     | ✓       |       |
| `orders.settle`: elle tahsil kaydı, oda hesabı onayı                                  | ✓     | ✓       |       |
| `stations.write`: istasyon yönetimi                                                   | ✓     | ✓       |       |

Her geçiş denetim kaydı bırakır (kim, ne zaman, önce/sonra, neden).

## Canlı akış

- Operasyonu ilgilendiren her değişiklik (tur, fiş, kalem, çağrı, ziyaret) aynı işlemde `branch_feed` tablosuna bir satır yazar: `(tenant, branch, seq, kind, entity_id, visit_id, station, at)`. İçerik taşımaz, yalnız neyin değiştiğini söyler.
- `seq` şube başına ayrı bir sayaç tablosundaki (`branch_feed_heads`) satır kilitlenerek, işlem başına bir kez verilir. Böylece düşük numaralı satır yüksek numaralıdan sonra görünür olamaz; "şu numaradan sonrası" sorgusu hiçbir değişikliği atlamaz. Kilit işlemin sonunda alınır (ertelenmiş tetikleyici), bekleme süresi kısadır. Kilit sırası: ziyaret → hiyerarşi → tur → fiş → akış sayacı. Bu, şubenin yazmalarını işlem sonunda sıraya dizer; yoğun bir kafenin saniyede birkaç yazması için yeterlidir. Akış 48 saat saklanır; daha eski bir numaradan devam etmek isteyen ekran `reset` alır ve baştan yükler.
- İşlem tamamlanınca `pg_notify('qr_feed', şube kimliği)` gider (başka bilgi taşımaz). API tek bir dinleme bağlantısı tutar ve aboneleri uyandırır; bildirim kaybolursa (bağlantı kopması) aboneler 15 saniyede bir sıra numarasını yoklar.
- **Personel ucu**: `GET /v1/admin/branches/{id}/feed?after={seq}` (uzun bekleme yok, düz sorgu) ve `GET /v1/admin/branches/{id}/stream` (Server-Sent Events, `Last-Event-ID` ile kaldığı yerden). Akış yalnız "değişti" olayını taşır; ekran değişen kayıtları olağan uçlardan, kendi oturumu ve satır güvenliğiyle okur. Akış bağlantısı oturumu 60 saniyede bir, yazma yapmadan yeniden doğrular; oturum iptali ayrıca bildirim yayınlar ve bağlantı hemen kesilir. Akış başına veritabanı bağlantısı tutulmaz; 20 saniyede bir kalp atışı gider. Oturum başına en çok 4, işletme başına en çok 200 eşzamanlı akış.
- **Eksik kayıt**: ekran açılışta tam görünümü ve o andaki `seq` değerini aynı anlık görüntüden alır, sonra akışı oradan başlatır. Yeniden bağlanınca aradaki değişiklikleri birer kez alır; aynı olay iki kez gelse de ekran kaydı kimliğiyle ve sürümüyle birleştirir.
- **Misafir**: akış açılmaz. Misafir sayfası kendi turlarını `ETag` ile, sekme görünürken 10 saniyede bir sorar (`304` gövdesiz); bekleyen tur yoksa aralık 30 ve 60 saniyeye açılır, hepsi bitince durur. Misafire gösterilen durumu en geride kalan fiş belirler. Bağlantı sayısı ve kötüye kullanım yüzeyi küçük kalır; canlı akış gerekirse F'de değerlendirilir.
- Panelin vekil ucu akış için ayrı, gövde sınırı olmayan ama süre ve başlık kuralları aynı bir yol açar; yanıt arabelleğe alınmaz.

## Uçlar (özet)

Hepsi `/v1/admin/` yapısal korumasının içinde; yazmalar `If-Match` ve gerektiğinde `Idempotency-Key` ister.

- İstasyonlar: liste, oluştur, güncelle, arşivle, sırala.
- Panolar: `GET /branches/{id}/board?station=` (canlı fişler, kalemleriyle), `GET /branches/{id}/pass` (hazır olanlar, noktaya göre), `GET /branches/{id}/inbox` (onay bekleyen turlar ve açık çağrılar).
- Tur: `POST /rounds/{id}/accept | reject | cancel | settle`.
- Fiş: `POST /tickets/{id}/advance | revert | cancel`; kalem: `POST /tickets/{id}/items/{n}/void`.
- Ziyaret: `GET /branches/{id}/visits` (açık adisyonlar), `GET /visits/{id}` (turlar, misafir payları, borç), `POST /points/{id}/visits` (aç), `POST /visits/{id}/close`.
- Çağrı: `POST /calls/{id}/acknowledge | done`.
- Satışı durdur: `branch_stock_outs (şube, ürün, ne zamana kadar)`; sipariş yolunda denetlenir, personel yazabilir. Menü kaleminin uygunluğu menü düzeyinde kaldığı için paylaşılan menüde bir mutfak öteki şubeyi durdurmaz.
- Misafir: `GET /v1/q/{token}/rounds` yanıtına tur ve fiş durumu eklenir; `POST /v1/q/{token}/calls`, `DELETE /v1/q/{token}/calls/{id}` (oturum, hız sınırı, ayar `service.callsEnabled`).

## Ekranlar (panel içinde, sade; görsel yön F'de)

- **İstasyon panosu** (`/operasyon/istasyon/{anahtar}`): sütunlar Yeni, Hazırlanıyor, Hazır; kart = fiş (nokta, süre, kalemler, seçenekler, notlar). Büyük dokunma hedefleri, tek dokunuşla ilerletme, geri alma. Yeni fişte ses (kullanıcı açarsa) ve görsel uyarı; hareket azaltma tercihine uyar. Bağlantı durumu her zaman görünür: "canlı", "yeniden bağlanıyor", "çevrimdışı, son güncelleme 12:04".
- **Servis panosu** (`/operasyon/servis`): hazır fişler noktaya göre, "servis edildi"; açık çağrılar.
- **Gelen kutusu** (`/operasyon/gelen`): onay bekleyen turlar (kabul, ret + neden), oda hesabı onayı, elle tahsil kaydı.
- **Adisyonlar** (`/operasyon/adisyonlar`): açık ziyaretler, ayrıntı (turlar, misafir payları, iptaller, borç), aç/kapat.
- **Misafir**: gönderim sonrası ekranda tur durumu ("alındı", "hazırlanıyor", "hazır", "servis edildi", "reddedildi: neden"); garson ve hesap çağırma düğmeleri.

## Yazarkasa ve tahsilatın yeri

- `ROUND_ACCEPTED`, `ROUND_CANCELLED`, `LINE_VOIDED`, `VISIT_CLOSED` olayları `outbox` tablosuna veritabanı tarafından yazılır; tekillik olay başına bir `dedupe_key` ile sağlanır (bir turda birden çok `LINE_VOIDED` olabilir). Mali belge ve kasa aktarımı (H) bu olayları tüketir; hangi olayın belge keseceği işletmenin kasa sağlayıcısıyla doğrulanınca belirlenir. E'de tüketici yoktur.
- Ön ödemeli turun `ACCEPTED` geçişi tek kapıdan geçer: `settle_round(round, proof)`. E'de kanıt elle kayıttır, G'de sağlayıcı sonucudur.

## Alt adımlar

1. **E1 veritabanı ve kurallar (Opus)**: `0009_operations.sql`, `@qr/domain` durumları ve izinleri, geçiş işlevleri, pano ve adisyon görünümleri (JSON döndüren işlevler; E2 ince kalır), temizlik işi ve harcama sınırı düzeltmesi, satış durdurma, yarış testleri. E2 için sözleşme: işlev imzaları, kısıt adı → HTTP kodu, akış olay türleri, misafire gösterilen durum eşlemesi.
2. **E2 uçlar ve akış (Neon)**: yönetim ve misafir uçları, SSE, vekil yolu, güvenlik ve denetim matrisi girdileri.
3. **E3 ekranlar (Neon)**: panel panoları, misafir durum ve çağrı, tarayıcı testleri (iki bağlam: misafir sipariş verir, mutfak ekranına düşer, ilerler, misafir görür; kopup yeniden bağlanma).
4. **E4 kapanış**: bağımsız inceleme (akış ve vekil yolu, D kapanış düzeltmeleri dahil, borç P6), düzeltmeler.

## Kabul ölçütleri

- Yol haritası 3'teki üç madde testle kanıtlanır.
- Aynı tur eşzamanlı iki kez kabul edilirse tek fiş kümesi oluşur; iki tablet aynı fişi ilerletirse biri 412 alır.
- Akış: 50 bağlantıdan 1000 işlem (onda biri geri alınır) sonunda numaralar 1..N kesintisizdir ve her kaydın son sürümü görülmüştür; bağlantı kesilip dönünce eksikler birer kez gelir; saklama süresinin ötesinde `reset` gelir. Panel vekili üzerinden ilk bayt 1 saniyede, kalp atışı 20 saniyede gelir.
- İki istasyon son fişleri aynı anda bitirince tur tamamlanır. Temizlik işi meşgul ziyareti kapatmaz. Harcama sınırı reddedilen ve iptal edilen tutarı saymaz. Bir turda birden çok satır iptali olay kaydına düşer.
- Başka işletmenin personeli tur, fiş, çağrı ve akışı ne okuyabilir ne değiştirebilir (rota tablosundan üretilen matris).
- Kapanmış oturumun akış bağlantısı en geç 60 saniyede kesilir.
- Misafir, başka ziyaretin turunu ve çağrısını göremez; ziyaret kapanıp yeniden açılınca önceki turlar görünmez.
- Her geçiş denetim kaydı bırakır (üretilen denetim matrisi).

## Bilinçli olarak dışarıda

Personelin misafir adına sipariş girmesi (telefonsuz misafir, telefonla oda servisi), misafirin masadaki diğer kişilerin turlarını görmesi, onaylanmayan turun süre aşımıyla reddi, kısmi adet iptali, masa taşıma ve birleştirme, kurye/paket, yazıcıya fiş basma, istasyon cihazı için ayrı uzun ömürlü kimlik (şimdilik personel hesabı kullanılır), hazırlık süresi tahmini, misafire anlık bildirim. Borç kaydına yazılır.
