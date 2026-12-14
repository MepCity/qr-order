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
- Ön ödemeli turun `ACCEPTED` geçişi tek kapıdan geçer: E'de elle kayıttır (`record_manual_settlement`), G'de sağlayıcı sonucu kendi kaynağıyla yazılır.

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

## E1 sözleşmesi

Bu bölüm E2'nin (uçlar) ve E3'ün (ekranlar) dayanağıdır. Veritabanı tarafı `0009_operations.sql` (tablolar, kurallar, tetikleyiciler) ve `0010_operations_api.sql` (çağrılan işlevler) dosyalarındadır. Aşağıda adı geçmeyen hiçbir şeye dayanılmaz. Gerekçeler [kararlar.md](kararlar.md) 27–47'de.

### Genel kurallar

- Bütün işlevler `public` şemasında, `SECURITY DEFINER`, `search_path = pg_catalog`. İşletme hiçbir zaman parametre değildir: personel için oturumun seçili işletmesi, misafir için `qr.tenant` (bugünkü misafir yolu nasıl kuruyorsa) kullanılır.
- Çağrı biçimi: `SELECT <işlev>(...) AS r` tek satır, tek `jsonb` sütunu döner. Personel çağrısı, öteki yönetim uçları gibi `identity.enter_staff` açılmış bir işlemde (`withStaff`) yapılır; yalıtım düzeyi `READ COMMITTED` olmalıdır (değilse `operations_read_committed`).
- **`NULL` dönüş = 404.** Başka işletmenin, görülemeyen ya da olmayan kaydı hata değil `NULL` döndürür. E2 bunu `404 NOT_FOUND` yapar.
- **Sürüm (`If-Match`)**: yazma işlevlerinin çoğu `expected_version integer` alır; uç bunu `If-Match` başlığından okur. Sürüm farklıysa `<tablo>_version` (412). Sürüm almayan işlevler: `open_visit` (noktada tek açık ziyaret, `visits_one_open`), satış durdurma ve yönlendirme (yeniden çağrı aynı sonucu verir) idempotenttir. `create_station` idempotent değildir (her çağrı yeni istasyon); E2 onu öteki yönetim oluşturma uçları gibi `admin_requests` (`Idempotency-Key`) mekanizmasıyla sarar.
- **Neden metni**: kırpılır, en çok 200 karakter (`OPERATION_LIMITS.reasonMaxLength`). Boş metin `NULL` sayılır.
- **Referans** (`ref`): 1–64 karakter ya da `NULL`.
- **Denetim**: her geçiş `identity.audit_log` satırı bırakır (eylemi yapan personel, önce/sonra). Uç ayrıca yazmaz.
- **Kilit sırası**: ziyaret → hiyerarşi → tur → fişler (kimlik sırasıyla) → kalemler; çağrı ziyaretten sonra; fiş üretimi kullandığı yönlendirmeyi, yönlendirme yazımı hedef istasyonu `FOR SHARE` tutar; en son, işlem tamamlanırken akış sayacı (şube sırasıyla) ve onun altında tur numarası. Ayrı tur numarası sayacı yoktur. İşlevler buna uyar; E2 bir işlemde birden çok işlev çağırmaz.
- **Kapalı ziyaret**: kapanmış ziyaretin turuna, fişine ya da çağrısına dokunan her personel yazısı `visits_closed` (409 `VISIT_CLOSED`) alır; bu denetim durum ve sürüm denetiminden önce gelir. Tek istisna `record_manual_settlement`: kapanıştan sonra yazılan kayıt `afterClose: true` taşır (geç ödeme). Kapalı ziyarette bekleyen tur ve canlı fiş olamaz (karar 40, 42).
- **Bitmiş tur** (`COMPLETED`, `REJECTED`, `CANCELLED`, `WITHDRAWN`): geçiş istekleri `rounds_transition` alır. `COMPLETED` tur yalnız elle tahsil kaydı alabilir; iptal ve kalem iptali `ACCEPTED` tur ve canlı fişlerle sınırlıdır.
- **`NULL` parametre**: zorunlu bir değer `NULL` gönderilirse ya işlevin kendi kısıtı (`operations_*`, `*_kind`, `*_method`) ya da tablo `NOT NULL` hatası (23502) döner; `staffError` 23502'yi 400 `INVALID_REQUEST` yapar (yapıldı).
- Personel tabloları doğrudan okuyamaz ve yazamaz (`tickets`, `stations`, `service_calls` ...): her şey bu işlevlerden geçer.

### Yetki

| İşlev                                                                                                                                                                                                        | Gereken eylem                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `list_stations`, `station_board`, `pass_board`, `inbox`, `open_visits`, `visit_detail`, `feed_read`                                                                                                          | `orders.read`                                                                                                                             |
| `accept_round`, `reject_round`, `advance_ticket`, `revert_ticket` (`READY` → `IN_PROGRESS`), `acknowledge_call`, `finish_call`, `open_visit`, `close_visit` (zorlamasız), `set_stock_out`, `clear_stock_out` | `orders.manage`                                                                                                                           |
| `cancel_ticket`, `void_ticket_item`                                                                                                                                                                          | `orders.manage`; etkilenen kalemlerden biri hiç başlamamış olmayan bir fişteyse (`NEW` değil ya da `first_started_at` dolu) `orders.void` |
| `cancel_round`, `close_visit(..., force => true)`, `revert_ticket` (`IN_PROGRESS` → `NEW`)                                                                                                                   | `orders.void`                                                                                                                             |
| `record_manual_settlement`, `approve_room_round`                                                                                                                                                             | `orders.settle`                                                                                                                           |
| `create_station`, `update_station`, `archive_station`, `set_station_route`, `delete_station_route`                                                                                                           | `stations.write`                                                                                                                          |

Rol tablosu `@qr/domain` `permissionsOf` ve `identity.permits` ile aynıdır: `orders.manage` herkes; `orders.void`, `orders.settle`, `stations.write` OWNER ve MANAGER. Uç önce `requirePermission` ile sorar; veritabanı yine sorar ve yetkisizse `42501` (403 `PERMISSION_DENIED`) verir. Kalem iptalinde uç `orders.manage` sorar, ötesini veritabanı ayırır.

Misafir işlevleri yalnız `qr_runtime` rolüne açıktır; oturum, token karmasıyla (`guests.token_hash`, hex SHA-256) belirlenir. Süresi geçmiş ya da bilinmeyen oturum `NULL` alır (`guest_rounds_token` dahil); E2 bunu bugünkü misafir yolu gibi 401 `SESSION_INVALID` yapar.

### Personel işlevleri

Dönüş biçimleri aşağıdaki "JSON biçimleri" başlığındadır.

| İmza                                                                                                                | Ne yapar                                                                                                                                                                                                                                                                                                                                                   | Döner                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `accept_round(round uuid, expected_version int)`                                                                    | `AWAITING_STAFF` → `ACCEPTED`; fişler aynı işlemde üretilir                                                                                                                                                                                                                                                                                                | Round                                                                                                                                       |
| `reject_round(round uuid, expected_version int, reason text)`                                                       | `AWAITING_*` → `REJECTED`; neden zorunlu                                                                                                                                                                                                                                                                                                                   | Round                                                                                                                                       |
| `cancel_round(round uuid, expected_version int, reason text)`                                                       | `ACCEPTED` → `CANCELLED`; iptal edilmemiş her satır iptal, canlı fişler iptal; neden zorunlu                                                                                                                                                                                                                                                               | Round                                                                                                                                       |
| `record_manual_settlement(round uuid, expected_version int, pay_method text, amount bigint, ref text DEFAULT NULL)` | Elle tahsil kaydı (kaynak `MANUAL`; G kendi kaynağını kullanır). `AWAITING_PAYMENT` ise tutar tur toplamı olmalı ve tur `ACCEPTED` olur; `ACCEPTED`/`COMPLETED` ise tutar `round_due` olmalı, durum değişmez. Tur başına bir kayıt. `pay_method`: `CASH`, `CARD_TERMINAL`, `OTHER`. Oda hesabı turu reddedilir. Kapalı ziyarette de yazılır (`afterClose`) | Round                                                                                                                                       |
| `approve_room_round(round uuid, expected_version int, ref text DEFAULT NULL)`                                       | `AWAITING_ROOM_APPROVAL` → `ACCEPTED`, `approvalRef` kaydedilir                                                                                                                                                                                                                                                                                            | Round                                                                                                                                       |
| `advance_ticket(ticket uuid, expected_version int)`                                                                 | `NEW` → `IN_PROGRESS` → `READY` → `SERVED` (bir adım). Son canlı fiş bitince tur `COMPLETED` olur                                                                                                                                                                                                                                                          | Ticket                                                                                                                                      |
| `revert_ticket(ticket uuid, expected_version int)`                                                                  | `READY` → `IN_PROGRESS`, `IN_PROGRESS` → `NEW` (`orders.void`; `firstStartedAt` korunur)                                                                                                                                                                                                                                                                   | Ticket                                                                                                                                      |
| `cancel_ticket(ticket uuid, expected_version int, reason text)`                                                     | Fişin bütün etkin kalemlerini iptal eder; satır kalemi satırın tamamını (öbür istasyonlardaki bileşenleri dahil) iptal eder                                                                                                                                                                                                                                | Ticket                                                                                                                                      |
| `void_ticket_item(ticket uuid, item_no int, expected_version int, reason text)`                                     | Tek kalem. Satır kalemi: satır iptal (para), satırın bütün kalemleri düşer. Bileşen kalemi: yalnız hazırlık durur. Etkin kalemi kalmayan fiş `CANCELLED`, sürüm fişin. Fişte olmayan `item_no`: `NULL` (404)                                                                                                                                               | TicketCard                                                                                                                                  |
| `acknowledge_call(call uuid, expected_version int)`                                                                 | `OPEN` → `ACKNOWLEDGED`                                                                                                                                                                                                                                                                                                                                    | Call                                                                                                                                        |
| `finish_call(call uuid, expected_version int)`                                                                      | `OPEN`/`ACKNOWLEDGED` → `DONE`                                                                                                                                                                                                                                                                                                                             | Call                                                                                                                                        |
| `open_visit(point uuid, visit_mode text)`                                                                           | Noktada `STAFF` ya da `STAY` ziyaret açar                                                                                                                                                                                                                                                                                                                  | Visit                                                                                                                                       |
| `close_visit(visit uuid, expected_version int, reason text DEFAULT NULL, force boolean DEFAULT false)`              | Ziyareti kapatır. Meşgulse (bekleyen tur ya da canlı fiş) `visits_busy`; `force` ile bekleyen turlar `REJECTED`, canlı fişlerin kalemleri iptal (neden zorunlu). Kasada borç kalmışsa neden zorunlu (oda hesabı borç değil). Açık çağrılar `DONE`, `VISIT_CLOSED` olayı yazılır                                                                            | Visit + `dueMinor`, `roomChargeMinor`                                                                                                       |
| `set_stock_out(branch uuid, product text, stop_until timestamptz DEFAULT NULL)`                                     | Ürünü şubede durdurur (`NULL`: kaldırılana kadar). Yeniden çağrı bitişi günceller                                                                                                                                                                                                                                                                          | StockOut                                                                                                                                    |
| `clear_stock_out(branch uuid, product text)`                                                                        | Durdurmayı kaldırır                                                                                                                                                                                                                                                                                                                                        | `{branchId, productId, removed}`                                                                                                            |
| `create_station(branch uuid, station_name text, station_position int DEFAULT 0)`                                    | İstasyon oluşturur (şube başına en çok 20 canlı)                                                                                                                                                                                                                                                                                                           | Station                                                                                                                                     |
| `update_station(station uuid, expected_version int, station_name text, station_position int)`                       | Ad ve sıra (`NULL`: değişmez)                                                                                                                                                                                                                                                                                                                              | Station                                                                                                                                     |
| `archive_station(station uuid, expected_version int)`                                                               | Yönlendirmesi ve canlı fişi olmayan istasyonu arşivler                                                                                                                                                                                                                                                                                                     | Station                                                                                                                                     |
| `set_station_route(branch uuid, area uuid, key_name text, station uuid)`                                            | `(alan ya da NULL, anahtar ya da NULL)` → istasyon; varsa günceller                                                                                                                                                                                                                                                                                        | Route                                                                                                                                       |
| `delete_station_route(branch uuid, area uuid, key_name text)`                                                       | Yönlendirmeyi siler; varsayılan `(NULL, NULL)` silinemez                                                                                                                                                                                                                                                                                                   | `{branchId, areaId, routingKey, removed}`                                                                                                   |
| `list_stations(branch uuid)`                                                                                        | İstasyonlar (arşivliler dahil), yönlendirmeler, süren durdurmalar                                                                                                                                                                                                                                                                                          | `{seq, stations: Station[], routes: Route[], stockOuts: StockOut[]}`                                                                        |
| `station_board(branch uuid, station uuid DEFAULT NULL)`                                                             | Canlı fişler (`NEW`, `IN_PROGRESS`, `READY`), eskiden yeniye; istasyon verilirse yalnız onun                                                                                                                                                                                                                                                               | `{seq, tickets: TicketCard[]}`                                                                                                              |
| `pass_board(branch uuid)`                                                                                           | `READY` fişler (hazır olma sırasıyla) ve açık çağrılar                                                                                                                                                                                                                                                                                                     | `{seq, tickets: TicketCard[], calls: (Call + pointLabel)[]}`                                                                                |
| `inbox(branch uuid)`                                                                                                | Karar bekleyen turlar (satırlarıyla) ve açık çağrılar                                                                                                                                                                                                                                                                                                      | `{seq, rounds: (Round + lines: Line[])[], calls: (Call + pointLabel)[]}`                                                                    |
| `open_visits(branch uuid)`                                                                                          | Açık ziyaretler                                                                                                                                                                                                                                                                                                                                            | `{seq, visits: (Visit + {pointLabel, rounds, awaitingRounds, liveTickets, openCalls, spendMinor, dueMinor, roomChargeMinor})[]}`            |
| `visit_detail(visit uuid)`                                                                                          | Bir adisyon                                                                                                                                                                                                                                                                                                                                                | `{seq, visit: Visit, spendMinor, dueMinor, roomChargeMinor, rounds: RoundDetail[], guests: [{guestId, rounds, spendMinor}], calls: Call[]}` |
| `feed_read(branch uuid, after bigint, page_size int DEFAULT 200)`                                                   | `after`'dan sonraki akış satırları, en çok `page_size` (1–500)                                                                                                                                                                                                                                                                                             | `{seq, reset, more, events: FeedEvent[]}`                                                                                                   |

Okuma işlevlerinin `seq` alanı, görünümün alındığı andaki akış başıdır (aynı anlık görüntü). Ekran görünümü yükler, sonra akışı bu `seq`'ten izler.

### Misafir işlevleri (`qr_runtime`)

| İmza                                                   | Ne yapar                                                                                                                                                                                                                      | Döner                           |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `guest_rounds(session_hash text)`                      | Oturumun kendi turları, eskiden yeniye                                                                                                                                                                                        | `{token, rounds: GuestRound[]}` |
| `guest_rounds_token(session_hash text)`                | Yalnız `token`: tur ve fiş sürümlerinin özeti. E2 bunu `ETag` yapar; `If-None-Match` aynıysa 304. Bilinmeyen ya da süresi geçmiş oturumda `NULL`                                                                              | `text`                          |
| `guest_withdraw_round(session_hash text, round uuid)`  | Kendi `AWAITING_*` turunu geri çeker (`WITHDRAWN`)                                                                                                                                                                            | GuestRound                      |
| `guest_create_call(session_hash text, call_kind text)` | `WAITER` ya da `BILL` çağrısı; ziyaret açık ve boşta değil olmalı. Aynı türden açık çağrı varsa yeni kayıt açmaz, onu döndürür (uç iki durumda da 200 döner). Ziyaret 10 dakikada en çok 10 çağrı açar (`service_calls_rate`) | Call                            |
| `guest_withdraw_call(session_hash text, call uuid)`    | Ziyaretin `OPEN` çağrısını geri çeker                                                                                                                                                                                         | Call                            |
| `visit_spend(visit uuid)` (çağıran yetkisiyle)         | Harcama sınırına sayılan tutar: reddedilen, geri çekilen, iptal edilen turlar ve iptal satırlar düşülmüş. Görülemeyen ziyarette `NULL`                                                                                        | `bigint`                        |

Misafir sipariş yolu (`POST /v1/q/{token}/rounds`) değişti: katalog şubedeki durdurmayı okur (`available: false`), satır yazılırken tetikleyici yine denetler (`lines_stocked_out`, `line_selections_stocked_out`, `DETAIL` = satır sırası) ve API bunu `409 ITEM_UNAVAILABLE` yapar. Seçimlerden sonra `SET CONSTRAINTS release_round IMMEDIATE` çalışır; personel onayı istenmeyen tur ilk yanıtta `ACCEPTED` görünür (satırlardan önce serbest bırakma `rounds_released_without_lines` ile reddedilir; misafir yolunda olamaz, olursa 500). Aynı istek anahtarıyla tekrar, ilk makbuzu değil turun **şimdiki** durumunu döndürür (ör. servis edildiyse `COMPLETED`); tutar, satırlar ve para birimi değişmez. Boşta kalma süresi dolmuş ama meşgul ziyarette yeni oturum 409 `TABLE_BUSY` alır ([api.md](api.md), karar 40).

### JSON biçimleri

Zamanlar ISO 8601 metin, tutarlar kuruş (`*Minor`), kimlikler uuid metnidir.

- **Round**: `id, version, state, number, businessDay, branchId, visitId, guestId, pointId, pointLabel, paymentMethod, currency, totalMinor, note, createdAt, acceptedAt, acceptedBy, approvalRef, completedAt, endedAt, endedBy, endReason`. `number` şube ve iş günü başına 1'den başlar (iş günü yerel saatle 05:00'te döner); işlem tamamlanırken verilir, kayıttan sonra okunan her yanıtta doludur.
- **Line**: `position, productId, name, quantity, unitMinor, totalMinor, note, selections: [{position, groupName, choiceName, priceDeltaMinor, productId}], void: {amountMinor, reason, voidedBy, voidedAt} | null`.
- **RoundDetail**: Round + `dueMinor, roomChargeMinor, lines: Line[], tickets: Ticket[], settlement: {method, amountMinor, reference, source, afterClose, recordedBy, recordedAt, voidedAfter, sameActorVoided} | null`. `dueMinor` kasadaki borçtur (oda hesabı turunda 0; tahsilden sonra iptalde eksi: iade borcu); `roomChargeMinor` odaya yazılan tutardır (onaylanmış oda hesabı turunda toplam − iptaller). `afterClose`: kayıt ziyaret kapandıktan sonra yazıldı; `voidedAfter`: tahsilden sonra iptal var; `sameActorVoided`: tahsil eden kişi iptal de yapmış (raporda işaretlenir).
- **Ticket**: `id, version, state, roundId, stationId, visitId, pointId, createdAt, startedAt, firstStartedAt, readyAt, servedAt, cancelledAt, cancelledBy, cancelReason`. `firstStartedAt` geri almada silinmez.
- **TicketCard**: Ticket + `round: {id, number, state, pointLabel, note, createdAt}, items: [{itemNo, status, quantity, linePosition, selectionPosition, name, lineName, note, voidReason, selections: [{groupName, choiceName, elsewhere}]}]`. Satır kalemi (`selectionPosition: null`) seçeneklerini listeler; başka istasyonda hazırlanan seçenek `elsewhere: true`. Bileşen kalemi (`selectionPosition` dolu) kendi adını (`name`) ve satırın adını (`lineName`) taşır.
- **Call**: `id, version, kind, state, visitId, pointId, createdAt, acknowledgedAt, acknowledgedBy, doneAt, doneBy, withdrawnAt`.
- **Visit**: `id, version, pointId, branchId, mode, idleMinutes, openedAt, openedBy, lastActivityAt, closedAt, closedBy, closeReason`. Sürüm yalnız açılış ve kapanışta artar; misafir etkinliği `If-Match`'i bozmaz.
- **Station**: `id, version, branchId, name, position, createdAt, archivedAt`.
- **Route**: `id, branchId, areaId, routingKey, stationId` (`list_stations` içinde `branchId` yok).
- **StockOut**: `branchId, productId, until, createdBy, createdAt` (`list_stations` içinde `branchId` yok).
- **FeedEvent**: `seq, kind, entityId, visitId, stationId, at`.
- **GuestRound**: `id, number, state, status, paymentMethod, currency, totalMinor, voidedMinor, createdAt, reason, lines: [{position, name, quantity, unitMinor, voided}]`. `reason` yalnız `REJECTED` ve `CANCELLED` turda doludur.

### Misafire gösterilen durum (`status`)

`@qr/domain` `guestRoundStatus` ve SQL `guest_round_status` aynıdır (şema testi karşılaştırır).

| Tur durumu                                                     | Fişler                             | `status`    |
| -------------------------------------------------------------- | ---------------------------------- | ----------- |
| `AWAITING_STAFF`, `AWAITING_ROOM_APPROVAL`, `AWAITING_PAYMENT` | —                                  | `PENDING`   |
| `REJECTED`, `CANCELLED`, `WITHDRAWN`                           | —                                  | tur durumu  |
| `ACCEPTED`, `COMPLETED`                                        | iptal edilmemiş en yavaş fiş `NEW` | `RECEIVED`  |
|                                                                | en yavaş `IN_PROGRESS`             | `PREPARING` |
|                                                                | en yavaş `READY`                   | `READY`     |
|                                                                | hepsi `SERVED`                     | `SERVED`    |
| `ACCEPTED`                                                     | canlı fiş yok                      | `RECEIVED`  |
| `COMPLETED`                                                    | canlı fiş yok                      | `SERVED`    |

Storefront çevirileri E3'te eklenir: "onay bekliyor", "alındı", "hazırlanıyor", "hazır", "servis edildi", "reddedildi: neden", "iptal edildi", "geri çekildi".

### Akış (`branch_feed`)

- `kind` değerleri: `ROUND` (tur eklendi ya da değişti: geçiş, iptal, tahsil), `TICKET` (fiş eklendi, geçti, kalemi iptal edildi), `CALL` (çağrı açıldı ya da durumu değişti), `VISIT` (ziyaret açıldı ya da kapandı; etkinlik değil), `STATION` (istasyon ya da ona giden yönlendirme eklendi, değişti, silindi; `entityId` istasyon kimliği), `STOCK` (satış durdurma eklendi, değişti, kaldırıldı; `entityId` ürün kimliği). Öteki türlerde `entityId` kaydın kimliğidir; `visitId` ve `stationId` biliniyorsa doludur.
- `seq` şube başına 1'den başlar ve boşluksuzdur; satırlar işlem tamamlanırken numaralanır. Bir işlem birden çok satır yazabilir (ardışık numaralar).
- Okuma: `feed_read(branch, after, page_size)`. `more: true` ise sayfa doldu, `seq` son dönen olaydır ve oradan devam edilir. `reset: true`: `after` artık yok (48 saatten eski, temizlendi) ya da başın ötesinde; ekran tam görünümü yeniden yükler ve onun `seq` değerinden devam eder.
- Bildirim: işlem tamamlanınca `pg_notify('qr_feed', '<branch uuid>')`, işlem başına şube başına bir kez (PostgreSQL aynı yükü tekilleştirir). Yükü yalnız şube kimliğidir; işletme kimliği yoktur, dinleyen API abonelerine göre süzer. PostgreSQL'de `LISTEN` için yetki yoktur: bağlanabilen her rol dinleyebilir; bağlanabilen roller yalnız uygulamanınkilerdir (karar 47).
- Temizlik: worker'ın `cleanup` komutu `feed_purge` ile her şubede 48 saatten genç ilk satırın öncesini siler (`purgedFeedRows`); numaralar arasında delik kalmaz, önekin gerisindeki okuyucu `reset` alır.

### Hata eşlemesi

`staff-errors.ts` içindeki `KNOWN_CONSTRAINTS` tablosuna eklenecekler. Eşleşmeyenler mevcut genel kurala düşer (23xxx → 409 `CONFLICT`, 22xxx → 400 `INVALID_REQUEST`, 42501 → 403 `PERMISSION_DENIED`).

| Kısıt adı (`error.constraint`)                                                                     | SQLSTATE | HTTP | Kod                         | Ne zaman                                                               |
| -------------------------------------------------------------------------------------------------- | -------- | ---- | --------------------------- | ---------------------------------------------------------------------- |
| `rounds_version`, `tickets_version`, `service_calls_version`, `visits_version`, `stations_version` | 23514    | 412  | `VERSION_MISMATCH`          | `If-Match` eskidi                                                      |
| `rounds_transition`, `tickets_transition`, `service_calls_transition`                              | 23514    | 409  | `INVALID_TRANSITION`        | Bu durumdan bu geçiş yok (ör. kabul edilmiş tura yeniden kabul)        |
| `operations_read_committed`                                                                        | 23514    | 409  | `TRY_AGAIN` (Retry-After 1) | Yalıtım düzeyi yanlış                                                  |
| `operations_version_required`                                                                      | 22023    | 428  | `VERSION_REQUIRED`          | Sürüm verilmedi (uç `If-Match` yoksa zaten 428 döner)                  |
| `operations_reason_required`                                                                       | 22023    | 422  | `REASON_REQUIRED`           | Neden zorunlu ama boş                                                  |
| `operations_reason_length`                                                                         | 22023    | 422  | `REASON_TOO_LONG`           | Neden 200 karakterden uzun                                             |
| `operations_reference`                                                                             | 22023    | 422  | `INVALID_REFERENCE`         | Referans boş ya da 64'ten uzun                                         |
| `round_settlements_method`                                                                         | 22023    | 422  | `INVALID_METHOD`            | `CASH`/`CARD_TERMINAL`/`OTHER` değil                                   |
| `round_settlements_room_charge`                                                                    | 23514    | 409  | `ROOM_CHARGE`               | Oda hesabı turu kasada tahsil edilmez                                  |
| `round_settlements_amount`                                                                         | 23514    | 409  | `AMOUNT_MISMATCH`           | Tutar borca eşit değil ya da borç yok                                  |
| `round_settlements_once`                                                                           | 23505    | 409  | `ALREADY_SETTLED`           | Tur zaten tahsil edilmiş                                               |
| `ticket_items_voided`                                                                              | 23514    | 409  | `ALREADY_VOIDED`            | Kalem zaten iptal                                                      |
| `visits_busy`                                                                                      | 23514    | 409  | `VISIT_BUSY`                | Bekleyen tur ya da canlı fiş var                                       |
| `visits_closed`                                                                                    | 23514    | 409  | `VISIT_CLOSED`              | Ziyaret kapalı: kapanış, tur, fiş ve çağrı yazıları (geç tahsil hariç) |
| `visits_close_reason`                                                                              | 23514    | 422  | `REASON_REQUIRED`           | Borç varken nedensiz kapanış                                           |
| `visits_staff_mode`                                                                                | 22023    | 400  | `INVALID_REQUEST`           | `STAFF`/`STAY` dışında kip                                             |
| `visits_one_open`                                                                                  | 23505    | 409  | `VISIT_OPEN`                | Noktada zaten açık ziyaret var                                         |
| `visits_live_point`                                                                                | 23514    | 409  | `PARENT_ARCHIVED`           | Nokta ya da üstü arşivli                                               |
| `branch_stock_outs_until`                                                                          | 22023    | 400  | `INVALID_REQUEST`           | Bitiş geçmişte                                                         |
| `stations_name`                                                                                    | 23505    | 409  | `NAME_TAKEN`                | Şubede aynı adlı canlı istasyon var (büyük-küçük harf duyarsız)        |
| `stations_limit`                                                                                   | 23514    | 409  | `STATION_LIMIT`             | Şubede 20 canlı istasyon var                                           |
| `stations_name_text`                                                                               | 23514    | 400  | `INVALID_REQUEST`           | Ad kırpılınca boş ya da 60 karakterden uzun                            |
| `stations_position`                                                                                | 23514    | 400  | `INVALID_REQUEST`           | Sıra 0–999 dışında                                                     |
| `station_routes_routing_key`                                                                       | 23514    | 400  | `INVALID_REQUEST`           | Anahtar `^[A-Z][A-Z0-9_]{0,31}$` değil                                 |
| (kısıtsız) `NOT NULL`                                                                              | 23502    | 400  | `INVALID_REQUEST`           | Zorunlu değer `NULL` (ör. istasyon adı); genel kural, yapıldı          |
| `rounds_released_without_lines`                                                                    | 23514    | 500  | `INTERNAL`                  | Tur satırlarından önce serbest bırakıldı (kod hatası)                  |
| `stations_live_branch`                                                                             | 23514    | 409  | `PARENT_ARCHIVED`           | Şube arşivli                                                           |
| `stations_routed`                                                                                  | 23514    | 409  | `STATION_ROUTED`            | Arşivlenecek istasyona yönlendirme var                                 |
| `stations_busy`                                                                                    | 23514    | 409  | `STATION_BUSY`              | Arşivlenecek istasyonda canlı fiş var                                  |
| `stations_branch_fixed`                                                                            | 23514    | 409  | `BRANCH_FIXED`              | (işlevler değiştirmez; doğrudan yazmaya karşı)                         |
| `station_routes_default`                                                                           | 23514    | 409  | `DEFAULT_ROUTE`             | Varsayılan yönlendirme silinemez                                       |
| `station_routes_live_station`                                                                      | 23514    | 409  | `PARENT_ARCHIVED`           | Hedef istasyon arşivli                                                 |
| `feed_read_range`                                                                                  | 22023    | 400  | `INVALID_REQUEST`           | `after` negatif ya da `page_size` 1–500 dışında                        |

Misafir uçları (`apps/api/src/errors.ts`): `visits_busy` (oturum açarken, boşta kalmış meşgul ziyaret) → 409 `TABLE_BUSY` (yapıldı); `service_calls_rate` (23514) → 429 `RATE_LIMITED`; `service_calls_kind` (22023) → 400 `INVALID_REQUEST`; `service_calls_open_visit` (23514) → 401 `SESSION_INVALID` (bugünkü sipariş yolunun kapalı ziyaret yanıtıyla aynı); `rounds_transition` (geri çekmede) → 409 `INVALID_TRANSITION`; `service_calls_transition` → 409 `INVALID_TRANSITION`; `lines_stocked_out` / `line_selections_stocked_out` → 409 `ITEM_UNAVAILABLE` (yapıldı).

### Olay kaydı (`outbox`)

Veritabanı yazar, `dedupe_key` işletme içinde tekildir.

| `event_type`      | Ne zaman                      | `dedupe_key`                  | `payload`                                                     |
| ----------------- | ----------------------------- | ----------------------------- | ------------------------------------------------------------- |
| `ROUND_SUBMITTED` | Tur yazıldı (değişmedi)       | `ROUND_SUBMITTED:<round>`     | `roundId, visitId, pointId, totalMinor, state`                |
| `ROUND_ACCEPTED`  | Tur `ACCEPTED`                | `ROUND_ACCEPTED:<round>`      | `roundId, visitId, pointId, totalMinor, state, actor, reason` |
| `ROUND_CANCELLED` | Tur `CANCELLED`               | `ROUND_CANCELLED:<round>`     | aynı                                                          |
| `LINE_VOIDED`     | Satır iptali (tur başına çok) | `LINE_VOIDED:<round>:<satır>` | `roundId, linePosition, amountMinor, reason, actor`           |
| `VISIT_CLOSED`    | Ziyaret kapandı (kim olursa)  | `VISIT_CLOSED:<visit>`        | `visitId, pointId, branchId, closedAt, actor, reason`         |

Otomatik kabulde `actor` boştur (`null`).
