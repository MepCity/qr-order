# Veri modeli tasarımı (B aşaması)

Durum: B1 (şema, roller, geçişler, ayarlar, menü, QR anahtarları, örnek veri) ve B2 (R1–R8 düzeltmeleri, ziyaret yaşam döngüsü, oturum hız sınırı, temizlik işi) uygulandı. C1 ürün seçeneklerini ve set menüleri ekledi ([menu-secenekleri.md](menu-secenekleri.md)). Uygulamadaki sapmalar en altta.

## Hedefler

1. Bir işletme birden çok marka ve şube taşıyabilir; şubelerin menüsü ve fiyatı farklı olabilir.
2. Ayarlar işletme → şube → alan → servis noktası sırasıyla devralınır.
3. QR, tahmin edilemeyen ve yenilenebilen bir anahtardır; görünen etiketten bağımsızdır.
4. Şema sürümlüdür; çalışma rolleri tablo sahibi değildir.
5. Yeni kanal veya servis noktası türü eklemek şema değişikliği gerektirmez.

## Hiyerarşi

| Tablo            | Luwi örneği                   | Not                                                                            |
| ---------------- | ----------------------------- | ------------------------------------------------------------------------------ |
| `tenants`        | Aramis Group (müşteri hesabı) | Veri ayrımının sınırı. Tüm tablolarda `tenant_id` bulunur.                     |
| `brands`         | Luwi House Coffee, Livinton   | Görsel kimlik ve görünen ad. Tema verisi burada tutulur.                       |
| `branches`       | Ataşehir, Kadıköy             | Saat dilimi, para birimi, sunulan diller.                                      |
| `areas`          | Salon, Bahçe, Otel, Workinton | Şubenin altında. Tür alanı serbest metin değil, alan kuralları listesidir.     |
| `service_points` | Masa 12, Oda 204              | `kind`: `TABLE`, `ROOM`, `PICKUP`, `DESK`. Etiket çok dilli, gösterim içindir. |
| `qr_links`       | Masa 12'nin basılı QR'ı       | Anahtarın yalnız SHA-256 özeti saklanır. İptal ve yenileme desteklenir.        |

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

- `AUTO`: açık ziyaret yokken ilk oturum isteği açar; son hareketten (`last_activity_at`: oturum açılması veya tur) `idle_minutes` sonra kapanır. Süre ziyaret açılırken ayardan kopyalanır. Eşzamanlı ilk okutmalar `visits_one_open` tekil dizini sayesinde tek ziyarette buluşur (`INSERT … ON CONFLICT DO NOTHING`).
- `STAFF`: personel açar ve kapatır. Personel API’si gelene kadar örnek veri ve testler `openVisit`/`closeVisit` (`packages/database/src/visit-writer.ts`) kullanır. Misafir API’si bu ziyaretleri açamaz (satır politikası).
- `STAY`: aktif konaklamaya bağlıdır (oda; H aşamasında bağlanır). **Şimdilik `STAFF` ile birebir aynı davranır.**

Hareket zamanı yalnız ileri gider ve veritabanı saatini geçemez: `activity_forward` tetikleyicisi yazılan değeri `clock_timestamp()` ile sınırlar ve eski değerden geri gitmesine izin vermez (geride kalmış saatli bir yazar zamanı geri almaz). `opened_at` ile birlikte değişen güncellemeler (test ve örnek veri yaşlandırma) bu kuraldan muaftır; çalışma zamanı rolü `opened_at` yazamaz.

Kapanış süresi dolan `AUTO` ziyaret, kapatılmasını beklemeden kullanılamaz sayılır: misafir anahtarları çalışmaz, sonraki okutma onu kapanma anına (`idle_deadline`) kapatıp yeni bir ziyaret açar. Kapanan ziyaretin turları yeni ziyarette görünmez. Zamanlanmış temizlik işi (aşağıda) kapanışı kalıcılaştırır ve kullanılmayan oturumları siler.

**Açılış biçimi değişirse** açık ziyaret açıldığı biçimle sürer, yeni biçime yalnız sonraki ziyaret uyar. `AUTO`’dan `STAFF`’a geçişte açık `AUTO` ziyaret yeni okutmaları kabul etmeye ve sipariş almaya devam eder; boşta kalma süresi dolunca kullanılamaz olur ve yerine ziyaret açılmaz (`POINT_CLOSED`, personel açar). `STAFF`’tan `AUTO`’ya geçişte açık personel ziyareti boşta kalma süresiyle kapanmaz; personel kapattıktan sonraki ilk okutma `AUTO` ziyaret açar. Gerekçe: ziyaretin kapanış kuralı (`mode`, `idle_minutes`) açılışta satıra yazılır; ayar değişikliği oturmakta olan masayı kesmez.

**Para birimi açık ziyaret varken değişmez.** `branches.currency` güncellemesi, şubenin bir noktasında `closed_at IS NULL` ziyaret varsa `branches_currency_open_visit` ile reddedilir (`currency_guard`). Ziyaret açılışı noktayı, alanını, şubesini ve markasını paylaşımlı kilitler (`hold_hierarchy`, `SECURITY DEFINER`, aşağıda), böylece değişiklik ile açılış birbirini bekler; aynı anda açılan ziyaret değişikliği kaçıramaz. Bu, misafirin onayladığı para birimi denetimini (`rounds_confirmed_currency`, api.md) tamamlar: ikisi birlikte bir ziyaretteki turların tek para biriminde olmasını sağlar.

Bu güvence üç koşula dayanır ve üçü de veritabanında zorlanır:

- **Yalnız READ COMMITTED.** Para birimi değişikliği yalnız `READ COMMITTED` yalıtımında yapılabilir; `REPEATABLE READ` veya `SERIALIZABLE` işlemde `branches_currency_read_committed` ile reddedilir. Açık ziyaret denetimi şube kilidini bekledikten sonra yeni bir anlık görüntüyle çalışmalıdır; işlemin başındaki görüntüyü kullanan yalıtımda, kilidi bekleyen değişiklik arada açılıp onaylanan ziyareti göremezdi. Para birimi değişmeyen güncellemeler her yalıtımda serbesttir.
- **Alan ve noktanın şubesi, şubenin markası değişmez.** `areas.branch_id` ve `service_points.branch_id` güncellemesi `areas_branch_fixed` / `service_points_branch_fixed` ile (`keep_branch`), `branches.brand_id` güncellemesi `branches_brand_fixed` ile (`keep_brand`) reddedilir, sahip (`qr_owner`) dahil; nokta yalnız aynı şubedeki bir alana taşınabilir (bileşik yabancı anahtar). Aksi halde açık ziyareti olan bir nokta, kilitlenmemiş başka bir şubeye geçip o şubenin para birimi denetimini, bir şube başka markaya geçip marka arşiv denetimini atlatabilirdi. Başka şubeye taşımak yeni nokta açmak ve eskisini arşivlemektir.
- **Kilit sırası: önce ziyaret, sonra hiyerarşi.** Ziyaret satırını kilitleyen bir yazar (tur kaydı, oturum açma, ziyaret kapatma) hiyerarşi satırına ancak bundan sonra dokunabilir (ziyaret açılışındaki `hold_hierarchy` gibi); hiyerarşi satırını tutan bir işlem (para birimi değişikliği, arşivleme, geri alma) hiçbir ziyaret satırını kilitlemez, yalnız okur. Hiyerarşi içinde: bir işlem en çok bir hiyerarşi satırını özel kilitle (`FOR NO KEY UPDATE`/`UPDATE`) tutar, değiştirdiği satırı; öteki hiyerarşi satırlarını yalnız `FOR SHARE` alır ve bunlar o satırın üstleridir. Ziyaret açılışı nokta → alan → şube → marka sırasıyla (aşağıdan yukarı) yalnız `FOR SHARE` alır; ekleme, geri alma ve alan değiştirme önce kendi satırını, sonra aynı sırayla üstlerini; `lockNode` (ayar ve menü bağı) üstleri yukarıdan aşağı `FOR SHARE`, en son düğümü özel kilitler. Paylaşımlı kilitler birbirini beklemez; özel kilit tutan bir işlem yalnız kendi satırının üstlerini bekleyebilir, hiçbir zaman altını. Bekleme zinciri hep yukarı gider ve kendine dönemez, bu yüzden karşılıklı bekleme (deadlock) oluşmaz. Yeni bir yazar bu kurala uymalıdır (`0002_hierarchy.sql` `hold_ancestors`, `0004_ordering.sql` `hold_hierarchy`, `apps/api/src/visits.repository.ts` açıklamaları).

**Açık ziyaret varken arşivlenmez.** Nokta, alan, şube veya marka, altında `closed_at IS NULL` ziyaret varken arşivlenemez: `service_points_open_visit`, `areas_open_visit`, `branches_open_visit`, `brands_open_visit` (`hierarchy_archive_guard`, `SECURITY DEFINER`, böylece yazanın `orders.read` izni olmasa da her ziyareti görür). Kapanış süresi dolmuş ama temizlik işinin henüz kapatmadığı `AUTO` ziyaret de açık sayılır. Arşivleme ziyaret kapatmaz; personel önce kapatır. Denetim para birimindeki gibi yalnız `READ COMMITTED` altında çalışır (`<tablo>_archive_read_committed`). Ters yön de kapalıdır: ziyaret yalnız arşivlenmemiş bir noktada, arşivlenmemiş alan, şube ve marka altında açılır (`visits_live_point`). Misafir API’si zaten arşivlenmiş noktayı bilinmeyen sayar (`loadPoint`); veritabanı denetimi, okuma ile ziyaret ekleme arasında arşivlenen noktayı da yakalar ve API bunu 404 `UNKNOWN_POINT` olarak yanıtlar. Açılış ile arşivleme aynı anda gelirse ikincisi birincinin kilidini bekler ve onaylanmış sonucu görür; ikisi birlikte başarılı olamaz (her düzey ve iki sıra iki bağlantıyla sınanır: `packages/database/test/integration/hierarchy.test.ts`).

**Arşivlenmiş üstün altında canlı düğüm doğmaz.** Şube, alan veya nokta arşivlenmemiş olarak eklenirken, arşivden çıkarılırken ve nokta başka alana geçerken alanı (varsa), şubesi ve markası arşivlenmemiş olmalıdır: `branches_live_parent`, `areas_live_parent`, `service_points_live_parent` (`hierarchy_live_parent`). Üstler bu sırada `FOR SHARE` tutulur, böylece eşzamanlı üst arşivlemesi ile yarışmaz. Üstü arşivlemek ise canlı altlara dokunmaz: misafir onlara ulaşamaz, ziyaret açılamaz; üst geri alınınca alt kendiliğinden yeniden ulaşılır olur. Geri alma yukarıdan aşağı yapılır.

## Temizlik işi

`apps/worker`, `qr_worker` rolüyle çalışan tek seferlik bir komuttur (`node apps/worker/dist/cli/cleanup.js`, bağlantı `QR_WORKER_DATABASE`). Zamanlamayı çağıran üstlenir (cron, zamanlayıcı); yerel demo her 60 saniyede, bir koşu bitmeden diğerini başlatmadan çalıştırır. HTTP ile tetiklenemez.

1. Kapanış süresi geçmiş açık `AUTO` ziyaretleri, boşta kaldıkları ana (`closed_at = idle_deadline(...)`) kapatır.
2. Süresi en az 60 dakika önce (`QR_CLEANUP_SESSION_GRACE_MINUTES`) dolmuş ve hiç tur vermemiş misafir oturumlarını siler.

Bağlantı `QR_CLEANUP_CONNECT_TIMEOUT_MS` (varsayılan 10 sn) içinde kurulamazsa komut durur. Sonuç ve hata tek satırlık JSON olarak yazılır (`cleanup`, `cleanup_failed` + `stage`, `cleanup_config_invalid` + değişken adları); bağlantı adresi ve parola hiçbir satırda yer almaz. Çıkış kodları: 0 tamam, 1 koşu hatası, 2 geçersiz ortam değişkeni, 3 veritabanına ulaşılamadı veya giriş reddedildi. İşin bir oturumun turu olup olmadığını öğrenmesi `guest_has_rounds(tenant, guest)` işleviyle olur; `qr_worker` `rounds` tablosunu okuyamaz.

Her adım 500 satırlık (`QR_CLEANUP_BATCH_SIZE`) ayrı işlemler halinde, koşu başına en çok 200 parti çalışır. Satırlar `FOR UPDATE SKIP LOCKED` ile alınır: sipariş işleyen bir isteğin kilitlediği ziyaret atlanır ve sonraki koşuda ele alınır; aynı anda çalışan iki koşu aynı satırı işlemez. İş tekrar çalıştırılabilir; ikinci koşu bir şey değiştirmez.

**Tur vermiş oturumlar silinmez.** Turlar misafir payını `guest_id` ile gösterir ve sipariş geçmişi bu bağa dayanır; süresi dolmuş oturumun anahtar özeti işe yaramaz. Kapanan ziyaretler de silinmez. Kişisel veri içermeyen bu kayıtların saklama süresi mali kayıt saklama kuralıyla birlikte (E aşaması) belirlenir. Gerekçe: [kararlar.md](kararlar.md) 10.

## Ayarlar

Her hiyerarşi düğümünün en çok bir ayar belgesi vardır: `settings(tenant_id, scope_type, scope_id, document jsonb, version)`. Belgenin şeması `@qr/domain` içinde tanımlıdır ve hem yazarken hem okurken doğrulanır.

Çözümleme kökten yaprağa birleştirir:

- Kısıtlar yalnız daralır: `ordering.enabled` tüm düzeylerde VE ile birleşir (bir düzeyde kapalıysa altı açamaz), `spendLimitMinor` tanımlayan düzeylerin en küçüğüdür (`null` sınır kaldırmaz), ödeme yöntemleri kesişir. Kesişim boşsa sipariş kapanır.
- Tercihlerde en alttaki tanım geçerlidir: not, personel onayı, garson çağırma, ziyaret açılış biçimi ve boşta kalma süresi, servis saatleri.
- **Servis saatleri bilinçli olarak en alttaki tanımla belirlenir**: bir alan şubesinden uzun açık kalabilir (ör. kafe içindeki otel lobisi). `null` devralınan saatleri kaldırır.
- İşletmenin gerçekten işleyebildiği yöntemler (bağlı sağlayıcılar) ayrıca kesişime girer. Karşılığı olmayan ayar yazılırken reddedilir.

Yazarken alt düzeyin üst düzeyi genişletmesi reddedilir: listede olmayan ödeme yöntemi (`WIDENS_PARENT`), kapatılmış üst düzeyin altında `enabled: true` (`REOPENS_PARENT`), üstteki en küçük limitten yüksek limit (`RAISES_PARENT_LIMIT`). Üst düzeyin sonradan daralması alttaki gevşek belgeleri engellemez; çözümleme yine üstün kısıtını uygular.

`settings` üzerindeki her `INSERT`, `UPDATE` ve `DELETE`, aynı işlemde `settings_history` tablosuna veritabanı tetikleyicisiyle (`record_history`) eklenir; yazan kod geçmiş yazmaz, atlayamaz. Satır: düzey, düğüm, yeni sürüm, eski belge (yoksa `NULL`), yeni belge (silmede `NULL`), değiştiren ve zaman. Sürümü de tetikleyici verir (`next_version`: güncellemede bir artar, silinip yeniden yazılan düğümde geçmişten devam eder); yazanın gönderdiği sürüm yok sayılır. Değiştiren, işlem yerel `qr.actor` ayarından okunur (`current_actor()`); bunu yalnız `withTenant(client, tenant, fn, { actorId })` kurar, personel hesapları gelene kadar `NULL` kalır. Tablo yalnız eklemeye açıktır; tetikleyici sahibi dahil herkesin `UPDATE`, `DELETE` ve `TRUNCATE` isteğini reddeder. **Sınır:** tabloların sahibi olan `qr_owner` tetikleyicileri kapatabilir (`ALTER TABLE … DISABLE TRIGGER`) ve geçmişi atlayabilir. Bu, sahip ile yazan rolün ayrılmasıyla (personel API’si için ayrı `qr_staff`, D aşaması) kapanacak; o zamana kadar `qr_owner` yalnız geçişler ve yerel araçlar içindir.

Her sipariş turu, uygulanan çözülmüş ayarların kopyasını ve sürümünü, para birimini, şube, alan, nokta ve o anki nokta etiketini ve fiyatlandıran menüyü saklar. Misafir fişi bunlardan yalnız para birimini gösterir.

Turun değişmezlerini veritabanı zorlar, yazan kod değil (`0004_ordering.sql`):

- `admission` (`BEFORE INSERT`): ziyaret açık, kapanış süresi dolmamış ve turun noktasında olmalı (satırı işlem sonuna kadar kilitler); oturum o ziyarete ait ve süresi dolmamış olmalı; nokta ve üst düğümleri arşivlenmemiş olmalı. Şube, alan ve nokta etiketi noktadan doldurulur; farklı değer gönderilirse reddedilir (`qr_runtime`’ın bu sütunlara yazma yetkisi de yoktur). Para birimi ise misafirin onayıdır: `qr_runtime` yazmak zorundadır (boş bırakırsa `rounds_currency_confirmed`), şubenin para birimine eşit değilse `rounds_confirmed_currency` ile reddedilir. Başka yazarlar (örnek veri, ileride personel araçları) boş bırakabilir; o zaman şubeninki doldurulur.
- `rounds_request_key_per_visit` (`UNIQUE (tenant_id, visit_id, request_key)`): istek anahtarı ziyarete bağlıdır, oturuma değil (kararlar.md 13). API aynı ziyaret ve anahtar için danışma kilidi alır; anahtar küçük harfle saklanır. Menü, noktaya şu an bağlı menü olmalıdır (nokta > alan > şube, arşivlenmiş menü atlanır): fiyatı gösterilen menünün bağı sipariş sırasında değişirse API 409 `POLICY_CHANGED` döner.
- `rounds_state_follows_method` (`CHECK`): başlangıç durumu ödeme yönteminden çıkar. Doğruluk kaynağı `@qr/domain` içindeki `initialRoundState`’tir; şema testi ikisini karşılaştırır.
- `total_matches_lines` (`DEFERRABLE INITIALLY DEFERRED` kısıt tetikleyicisi, `rounds` ve `lines` üzerinde): işlem sonunda her turun en az bir satırı olmalı ve toplamı satırların toplamına eşit olmalı.
- `submitted` (`AFTER INSERT`, `SECURITY DEFINER`): `ROUND_SUBMITTED` olayını tur satırından üretir. `qr_runtime`’ın `outbox` üzerinde hiçbir yazma yetkisi yoktur.
- `qr_runtime` `rounds` ve `lines` üzerinde `UPDATE` ve `DELETE` yetkisi taşımaz; kaydedilmiş tur değişmez. `lines_immutable` tetikleyicisi satır güncellemesini sahip dahil herkes için reddeder (silme tur toplamını ve seçimlerin yabancı anahtarını bozar).

İlk ayar anahtarları: sipariş açık/kapalı, ödeme yöntemleri, ziyaret açılış biçimi ve boşta kalma süresi, personel onayı, garson çağırma, sipariş notu, servis saatleri, harcama limiti.

## Menü

| Tablo           | İçerik                                                                                  |
| --------------- | --------------------------------------------------------------------------------------- |
| `products`      | İşletme düzeyinde ürün kartı: çok dilli ad ve açıklama, vergi oranı, hazırlık istasyonu |
| `menus`         | Adlandırılmış menü (ör. "Ataşehir", "Kadıköy", "Oda servisi")                           |
| `menu_sections` | Menü içindeki kategori ve sırası                                                        |
| `menu_items`    | Ürünün bir menüdeki yeri: kategori, sıra, fiyat (kuruş), satış durumu                   |
| `menu_bindings` | Hangi şube, alan veya servis noktasının hangi menüyü kullandığı (en alttaki geçerli)    |

Seçenekler ve set menüler (C1):

| Tablo                   | İçerik                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `option_groups`         | İşletme düzeyinde seçenek grubu: çok dilli ad, `min_select` (0–20), `max_select` (`greatest(min_select, 1)`–20), zaman ve arşiv alanları |
| `option_choices`        | Grubun seçeneği: çok dilli ad, sıra, `price_delta_minor >= 0`, isteğe bağlı bileşen ürün (`product_id`), satış durumu, zaman ve arşiv    |
| `product_option_groups` | Ürünün hangi grupları hangi sırayla sunduğu                                                                                              |
| `menu_choice_overrides` | Bir menüde seçeneğin farkı ve/veya satış durumu; `NULL` alan ezilmez, hiçbir şeyi ezmeyen satır reddedilir                               |
| `line_selections`       | Satırla satılan seçimlerin kopyası: grup ve seçenek kimliği ve adı (şube dili), fark, bileşen ürün ve istasyonu                          |

`lines` ayrıca `base_minor` (seçeneksiz menü fiyatı) ve `station` (ürünün istasyonu) taşır; `unit_minor >= base_minor` denetlenir. `unit_minor = base_minor + seçilen farklar` kuralını sipariş kaydı tek işlemde yazar ve testleri sınar; veritabanı bu toplamı denetlemez. Satırın tamamı ana ürünün vergi oranıyla kaydedilir; farklı oranlı bileşenlerin paylaştırılması H aşamasına bırakıldı.

Sayısal sınırlar `@qr/domain` içindeki `OPTION_LIMITS`’tedir: ürün başına en çok 10 grup, grup başına en çok 30 seçenek, satır başına en çok 20 seçim. Grup ve seçenek sayısını yazma katmanı (`checkTenantDefinition`) denetler; ayrıca bir ürünün gruplarının `max` toplamı 20’yi geçemez, zorunlu grubun seçenek sayısı `min`’den az olamaz, her zorunlu grupta satışta ve farksız (`price_delta_minor = 0`) en az bir seçenek bulunmalıdır. Böylece menüdeki taban fiyat tanımda sipariş edilebilir bir fiyattır; menüye özel ezme, kapatma veya arşivleme bunu sonradan bozabilir ve yazıcı bunu engellemez. Fark ve `available` alanları tür ve aralık (int4) bakımından da yazarken denetlenir. Veritabanı seçim sayısının üst sınırını (`max_select <= 20`, `line_selections.position < 20`) yansıtır. Satıra eklenen seçimi API ayrıca 400 ile sınırlar.

Tüm yabancı anahtarlar işletmeyi içerir (`(tenant_id, …)`), bu yüzden başka işletmenin grubu, seçeneği, menüsü veya ürünü hiçbir tabloda kullanılamaz. Her yabancı anahtarın dizini vardır.

Çok dilli metinler `{ "tr": "…", "en": "…" }` biçiminde `jsonb` tutulur; şubenin varsayılan dili zorunludur. `name` / `name_en` sütun çifti kalkar, üçüncü dil şema değişikliği gerektirmez. Servis noktası etiketi (`service_points.label`) de böyledir (`{ "tr": "Salon • Masa 12", "en": "Indoor • Table 12" }`); misafir menüsü onu ürün adları gibi yerelleştirir, sipariş turu (`rounds.point_label`) şubenin varsayılan dilindeki metni, yoksa ilk girdiyi kopyalar. Alan adı (`areas.name`) misafire gösterilmediği için düz metin kalır.

Vergi oranı baz puan olarak tamsayıdır (ör. `1000` = %10).

## Roller ve geçişler

| Rol           | Kullanım                                     | Yetki                                                      |
| ------------- | -------------------------------------------- | ---------------------------------------------------------- |
| `qr_owner`    | Geçişleri çalıştırır, tabloların sahibidir   | Süper kullanıcı değildir. Uygulama bu rolle bağlanmaz.     |
| `qr_runtime`  | Misafir API'si                               | Bugünkü dar yetkiler. `BYPASSRLS` yoktur.                  |
| `qr_staff`    | Personel ve yönetim API'si (D aşaması)       | Yazma yetkileri; yine satır düzeyinde güvenlik altındadır. |
| `qr_worker`   | Temizlik işi (`apps/worker`), ileride outbox | Yalnız işin dokunduğu sütunlar ve satırlar; bkz. aşağıda.  |
| `qr_mailer`   | Personel postası (`apps/worker` `mail`)      | Tablo yok; yalnız üç posta işlevi (kararlar.md 24).        |
| `qr_identity` | `identity` şemasının sahibi (giriş yok)      | Yalnız kendi işlevleri içinden; bkz. K1 notları.           |
| `qr_platform` | `qr_owner`’ın kalıcı üyesi (giriş yok)       | Yalnız platform araçlarının işlev yetkileri, tablo yok.    |

`qr_runtime` seçenek tanım tablolarını (`option_groups`, `option_choices`, `product_option_groups`, `menu_choice_overrides`) yalnız okur; `line_selections` üzerinde okuma ve sütun düzeyinde ekleme yetkisi vardır, güncelleme ve silme yoktur.

`qr_runtime`’ın her `INSERT` yetkisi sütun düzeyindedir: sunucunun belirlediği sütunlar (`created_at`, `opened_at`, `last_activity_at`, `expires_at`, `attempts`, `processed_at`) varsayılanla dolar ve seçilemez. `UPDATE` yalnız `visits(last_activity_at, closed_at)` üzerindedir: hareket zamanı veritabanı saatine sınırlanır ve geri gitmez, `AUTO` ziyaret ancak kapanış süresi dolduktan sonra ve o ana kapatılabilir, `STAFF`/`STAY` ziyaret açılamaz. `rounds` için şube, alan ve etiket sütunlarına, `outbox`’a ise hiç yazamaz; para birimini yazar, veritabanı şubeninkiyle karşılaştırır. Hiyerarşide (`tenants` dahil) `UPDATE` yetkisi ve satır kilidi yoktur.

`qr_worker` giriş yapabilen, `BYPASSRLS` taşımayan, `qr_owner` olmayan bir roldür. İşletme bağlamı kurmaz; her tabloda yalnız gerekli sütunları okur ve iki politika çiftiyle sınırlıdır: `visits` üzerinde yalnız `AUTO` satırları görür ve yalnız süresi dolmuş olanı kapanma anına kapatabilir; `guests` üzerinde yalnız süresi dolmuş satırları görür ve siler (uzatamaz). `rounds` tablosunu okuyamaz; bir oturumun turu olup olmadığını yalnız `guest_has_rounds(tenant, guest)` ile öğrenir. Bu `SECURITY DEFINER` işlevin sahibi giriş yapamayan `qr_directory`’dir ve `rounds` üzerinde yalnız `(tenant_id, guest_id)` okuyabilir. Her politikanın kısıtlayıcı (`RESTRICTIVE`) eşi, rol bir işletme bağlamı kursa bile sınırı korur.

**İşlev yetkileri.** Hiçbir işlev `PUBLIC` tarafından çalıştırılamaz: `0001` `qr_owner`’ın sonradan oluşturacağı işlevler için varsayılan yetkiden `PUBLIC`’i kaldırır, `0005` mevcut işlevlerde `REVOKE … FROM PUBLIC` yapar ve yalnız gerekeni verir (`current_tenant()` çalışma zamanı, temizlik ve dizin rollerine; `idle_deadline` çalışma zamanı ve temizlik rollerine; `guest_has_rounds` temizlik rolüne; anahtar araması çalışma zamanına). Tetikleyici işlevleri çalıştırma yetkisi gerektirmez. Şema testi `PUBLIC`’e açık işlev olmadığını denetler.

Tüm tablolarda `FORCE ROW LEVEL SECURITY` açılır; sahip rolü dahil hiçbir rol ayrımı kendiliğinden aşamaz.

Geçişler `packages/database/migrations` altında sıra numaralı düz SQL dosyalarıdır ve yalnız ileri yönlüdür. Küçük bir çalıştırıcı, uygulanan dosyaları sağlama toplamıyla `schema_migrations` tablosuna yazar, eşzamanlı çalışmayı danışma kilidiyle engeller ve değişmiş bir eski dosyayı reddeder. Hazır bir araç yerine bunu seçmemizin nedeni, gereksinimin küçük olması ve geçişlerin düz SQL olarak denetlenebilir kalmasıdır.

- **Taban dondurma kuralı.** `0001`–`0005` henüz hiçbir ortama kurulmadığı için B2’de yerinde değiştirildi. Taban, ilk kalıcı kurulumda (pilot veya üretim) donar; o andan sonra uygulanmış bir dosya hiçbir koşulda değiştirilmez, her değişiklik yeni bir ileri geçiştir. Gerekçe: [kararlar.md](kararlar.md) 11.
- Her dosya kendi işleminde, kendi `lock_timeout` (varsayılan 10 sn) ve `statement_timeout` (varsayılan 10 dk) değeriyle çalışır (`QR_MIGRATE_LOCK_TIMEOUT_MS`, `QR_MIGRATE_STATEMENT_TIMEOUT_MS`). Dosyanın `SET` ile değiştirdiği oturum ayarları sonraki dosyadan önce sıfırlanır; çalıştırıcının kendi tablosu şema adıyla yazılır, `search_path` değişikliğinden etkilenmez.
- İşlem denetimi (`BEGIN`, `COMMIT`, `END`, `COMMIT AND CHAIN`, `ROLLBACK`, `PREPARE TRANSACTION` …), işlem içinde çalışamayan komutlar (`CREATE INDEX CONCURRENTLY`, `VACUUM` …) ve rol değişikliği içeren dosya çalıştırılmadan reddedilir. Yorum, metin ve işlev gövdeleri işlem denetimi için atlanır; PL/pgSQL `END;` engel değildir. Rol değişikliği (`SET ROLE`, `set_config('role' | 'session_authorization', …)`) ve göç kilidini bırakan çağrılar (`pg_advisory_unlock*`) işlev ve `DO` gövdeleri içinde de reddedilir. `E'…'` ancak `E` ayrı bir belirteçse kaçışlı metin sayılır (`some_e'abc\'` standart metindir). Dinamik SQL ile yapılan değişikliği tarayıcı göremez; çalıştırıcı her dosyadan sonra, işlemi onaylamadan önce oturum rolünün ve kilidin yerinde olduğunu denetler, değilse dosyayı geri alır.
- Klasördeki her görünür girdi `NNNN_ad.sql` biçiminde olmalıdır; `0006_x.SQL`, `6_x.sql` gibi adlar sessizce atlanmaz, çalıştırma durur.
- Sağlama toplamı BOM’suz ve LF satır sonlu metinden hesaplanır; CRLF ile çekilmiş bir dosya değişmiş sayılmaz, LF dosyaların toplamı aynı kalır. Tek başına CR içeren dosya reddedilir (satır numarasıyla): metin içindeki CR veridir, LF’ye çevirmek dosyada yazandan farklı SQL çalıştırırdı. `.gitattributes` her çekimde LF’yi zorlar.
- **Doğrudan bağlantı gerekir.** Çalıştırıcı oturum düzeyinde danışma kilidi tutar ve dosyalar arasında oturumu sıfırlar; bu yüzden doğrudan veya oturum havuzlu bağlantıyla çalışır, işlem havuzlu PgBouncer (`pool_mode=transaction`) ile çalışmaz. Her dosyadan önce kilidin aynı sunucu bağlantısında tutulduğunu denetler, değilse durur.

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

- **Ek rol `qr_directory`.** `FORCE ROW LEVEL SECURITY` altında sahibi dahil kimse bağlamsız `qr_links` okuyamaz. Anahtar araması yapan `resolve_qr_link` işlevinin sahibi bu yüzden `qr_directory`’dir: giriş yapamaz, yalnız `qr_links` üzerinde sütun düzeyinde okuma ve kendine özel bir politika taşır. `qr_owner` işlevi devretmek için bu role geçebilir ama yetkilerini devralmaz (`INHERIT FALSE`). `qr_staff` şimdilik yetkisiz, giriş yapamayan bir yer tutucudur. `qr_worker` ise B2’den beri giriş yapabilen, yetkileri sütun ve politika düzeyinde daraltılmış temizlik rolüdür (bkz. Temizlik işi).
- **Roller geçişte değil, hazırlık adımında kurulur** (`packages/database/src/provision.ts`). Rol ve parola ortama özeldir ve süper kullanıcı ister; geçişler yalnız `qr_owner` ile çalışır ve süper kullanıcıyla çalıştırılmayı reddeder.
- **Sahip araçlarının işletme bağlamı.** Örnek veri, test verisi ve ayar yazıcısı `withTenant` (`packages/database/src/tenant-context.ts`) ile tek işlem içinde açıkça bir işletme bağlamı kurar. `set_config` yalnız bu yardımcıda ve API’deki `scopeToTenantOf`’ta geçer (ESLint ve birim testleriyle denetlenir). Bütün işletmelere dokunması gereken bir veri geçişi bunu kendi SQL dosyasında görünür biçimde yapar.
- **Ayar sürümü** bir sayaç değil, noktaya katkı veren kayıtlı belgelerin (düzey, düğüm, içerik) ve işletme yeteneklerinin SHA-256 özetinin ilk 32 karakteridir. Herhangi bir katkı değişince değişir, aynı içeriğe dönünce eski değeri alır. `settings.version` sütunu düğüm başına yazma sayacı olarak kalır.
- **Doğrulanamayan kayıtlı belge** atlanmaz; sipariş `SETTINGS_INVALID` nedeniyle kapanır, çünkü atlamak alt düzeyin daralttığını sessizce genişletebilir.
- **Kilit protokolü (B2’de değişti).** Yazıcılar (`putSettings`, `bindMenu`, D aşamasındaki yönetim yazıcıları) `lockNode` ile değiştirdiği düğümü `FOR NO KEY UPDATE`, üst düğümleri `FOR SHARE` ile kilitler; böylece alt düzeyin yazma anı doğrulaması yürürlükteki üst belgeyi görür. `bindMenu` ayrıca bağlanan menüyü `FOR SHARE` ile tutar. Sipariş hiyerarşiyi kilitlemez: nokta, zincir, işletme yetenekleri ve bütün ayar belgeleri tek sorguda okunur (`loadPoint`); tek sorgu tek anlık görüntü görür, bu yüzden çözülen ayarlar ve sürümü iki durumu karıştıramaz. Arada kaydedilen ayar değişikliği ya o sorgudan önce gelir (sürüm farklı: `POLICY_CHANGED`) ya sonra (tur tutarlı biçimde eski anlık görüntüyle kaydedilir). Siparişin yazdığı tek mevcut satır ziyarettir; bu satır kilidi aynı ziyaretin turlarını sıraya koyar (harcama limiti yarışı).
- **Servis saatleri** şubenin saat diliminde değerlendirilir; gece yarısını aşan pencere (`22:00–02:00`) ve `24:00` kapanışı desteklenir.
- **Varsayılan dil zorunluluğu** veritabanında değil, yazma katmanında (`checkTenantDefinition`) denetlenir; veritabanı çok dilli metnin biçimini ve varsayılan dilin şube dilleri arasında olmasını zorlar.
- **Örnek veri** `@qr/catalog` yerine `@qr/sample-data` paketindedir ve `@qr/database`’in yazıcısını kullanır; `@qr/catalog` kaldırıldı.

## Uygulama notları ve sapmalar (B2)

- **Arşiv alanları.** `brands`, `branches`, `areas`, `service_points`, `products`, `menus`, `menu_sections`, `menu_items` satırları `created_at`, tetikleyiciyle güncellenen `updated_at` ve `archived_at` taşır. Satış görmüş satırlar silinmez, arşivlenir. Misafir sorguları arşivlenmiş satırları görmez; arşivlenmiş noktaya, alana, şubeye veya markaya ait anahtar bilinmeyen anahtar gibi yanıtlanır. `menu_bindings` ve `settings` üzerindeki her yabancı anahtarın dizini vardır.
- **Saat dilimi** yazarken `Intl` ile gerçekten tanınan bir IANA adı olarak denetlenir; veritabanı yalnız biçimi ve uzunluğu denetler. Kayıtlı ama çalışma ortamının tanımadığı bölge 500 üretmez: sipariş `TIME_ZONE_INVALID` nedeniyle kapanır ve hata kaydı yazılır.
- **Hareket zamanı** `clock_timestamp()` ile yazılır: aynı ziyarete eşzamanlı gelen istekler satır kilidinde sıraya girer ve bekleyen istek değeri kilit sonrası yeniden hesaplar.
- **Tarayıcı depolaması.** Sepet ve bekleyen sipariş anahtarları ham QR anahtarını değil, `SHA-256("qr-storage:" + anahtar)` değerinin ilk 128 bitini içerir. Eski biçimli kayıtlar ilk açılışta silinir. Web Crypto olmayan (güvensiz kökenli, ör. LAN adresinden `http`) sayfada aynı özet saf JavaScript SHA-256 ile hesaplanır (`apps/storefront/src/components/sha256.ts`); anahtar her bağlamda aynıdır.
- **İşletme bağlamı denetimi** depo genelindedir: `packages/database/test/unit/tenant-context.test.ts` her `apps/*` ve `packages/*` uygulama dosyasında `set_config` (satırlara bölünmüş dahil), `SET qr.tenant`, `PGOPTIONS`, bağlantı adresinde `options=` ve `pg` `Pool`/`Client` yapılandırmasında `options` alanını arar; ESLint aynı kalıpları düzenleme sırasında işaretler. Bağlamın veritabanında zorlanması personel API’siyle (D) ele alınacak.
- **Hız sınırı** API sürecinin belleğindedir (`apps/api/src/rate-limit`). Birden çok API sürecine geçildiğinde `RateLimiter` arayüzünün paylaşımlı bir uygulaması gerekir; o zamana kadar sınırlar süreç başınadır.

- **Yapı sınırları** `@qr/domain` içindeki `STRUCTURE_LIMITS`, `THEME_PATTERN` ve `TIME_ZONE_PATTERN`’dedir (K2 sonrası): ad 200, kırpılmadan önce 250, saat dilimi 64 karakter, şube ve etiket başına en çok 20 dil. Yönetim API’si bunlarla doğrular; veritabanı ad (`char_length(name) <= 200`), saat dilimi, tema ve dil listesi sınırlarını yansıtır, şema testi ikisini karşılaştırır. API UTF-16 birimi, veritabanı kod noktası sayar; API’nin kabul ettiği her değer veritabanına sığar. Etiketin dil başına uzunluğu ve dil sayısı yalnız API’dedir (`is_localized_text` menü adlarıyla ortaktır).

## Satır sürümü (yönetim tabloları)

Yönetimin düzenleyeceği tablolar `version integer NOT NULL DEFAULT 1` taşır: `brands`, `branches`, `areas`, `service_points`, `qr_links`, `products`, `menus`, `menu_sections`, `menu_items`, `option_groups`, `option_choices`, `product_option_groups`, `menu_choice_overrides`, `menu_bindings`. Değeri yalnız ortak `next_row_version()` tetikleyicisi verir: eklemede 1, her güncellemede bir fazlası; yazanın gönderdiği değer yok sayılır. Hiçbir çalışma rolünün (`qr_runtime`, `qr_worker`, `qr_directory`, `qr_staff`) bu sütuna yazma yetkisi yoktur. Yönetim API’si (D aşaması) okuduğu sürümü `If-Match` ile geri gönderir; sürüm değişmişse 412 `VERSION_MISMATCH` döner, böylece iki yöneticinin eşzamanlı düzenlemesi birbirini sessizce ezmez. `tenants` platform tarafından yönetilir ve sürüm taşımaz (I aşaması). `settings.version` ayrı bir sayaçtır (yukarıda).

## Uygulama notları ve sapmalar (C1)

- **Tablolar taban geçişlerine eklendi** (karar 11): tanım tabloları `0003_menu.sql`, `line_selections` ile `lines.base_minor`/`lines.station` `0004_ordering.sql`, yetkiler `0005_access.sql` içinde.
- **Seçimler satırla birlikte yazılır.** `line_selections` üzerindeki `admission` tetikleyicisi (`line_selection_admission`) iki koşul ister: seçimin satırı bu işlemde eklenmiş olmalı (`lines.xmin = pg_current_xact_id()::xid`; satırlar güncellenemediği için satırı son yazan, onu ekleyendir) ve satırın turunun `created_at` değeri bu işlemin zamanı olmalı (`transaction_timestamp()`; 32 bitlik `xmin` dört milyar işlem sonra tekrarlanabildiği için ikinci koşul). Böylece kayıtlı bir satıra, turu sonradan güncellense bile, seçim eklenemez (`line_selections_with_round`). `qr_runtime` `rounds.created_at` yazamaz (varsayılan `now()`). Satırlar için ayrı kural gerekmez, çünkü sonradan eklenen satır tur toplamını bozar. Satır bir kayıt noktası (savepoint) içinde eklenirse alt işlem kimliği taşır ve seçim reddedilir; hiçbir yazar kayıt noktası kullanmaz.
- **Tek anlık görüntü.** Sipariş ve menü, ürünleri, fiyatları ve seçenek gruplarını tek SQL ifadesinde okur (`loadCatalog`, `apps/api/src/menu.repository.ts`); READ COMMITTED altında iki ayrı ifade, arada onaylanan bir değişikliğin yarısını görebilirdi.
- **Menüde görünürlük.** Arşivlenmiş grup ve seçenek, hiç seçeneği kalmayan isteğe bağlı grup misafire gösterilmez. Bileşen ürünü arşivlenmiş seçenek satışta değil sayılır. Ürünün `menu_items` satış durumu bileşenlerin durumuna bakmaz.
- **Örnek veri** (`packages/sample-data/src/luwi-options.ts`) varsayımdır ve kodda böyle işaretlidir. Süt seçimi isteğe bağlıdır (seçim yoksa standart süt), böylece seçeneksiz kahve siparişi geçerli kalır. Set menülerde içecek seçimi zorunludur; ana ürün seçimi yalnız ana ürünü gerçekten seçilen "Burger Çeşitleri + İçecek" setinde vardır, tek ana ürünlü setlerde ürünün kendisi ana üründür. Ataşehir’de badem sütü kapalı, Kadıköy’de bitki sütleri ve shot Kadıköy’ün ayrı ürün olarak yayımladığı fiyatlarla ezilir. İkinci işletmenin (`ornek`) kendi grubu (`surup-secimi`) vardır.

## Uygulama notları ve sapmalar (K1)

Tasarım: [kimlik-ve-yonetim.md](kimlik-ve-yonetim.md). Geçiş `0006_identity.sql`; `0002`–`0004` yerinde değişti (tüm `tenant_scope` kuralları `(SELECT current_tenant())` biçimine geçti, böylece işlev satır başına değil sorgu başına bir kez çalışır).

- **Şema:** kimlik nesnelerinin hepsi `identity` şemasındadır; şema ve içindeki her tablo, işlev ve tetikleyici işlevi `qr_identity`’ye aittir. İşlevlerin arama yolu `pg_catalog, pg_temp`’e sabittir, her başvuru şema adıyla yazılır ve hiçbiri `public`’ten nesne çağırmaz veya tablo okumaz (şema testi: sahiplik, arama yolu, gövdede `public.` yok, kimlik tablosundaki her tetikleyici kimlik işlevi). `qr_staff`, `qr_owner` ve `qr_platform` şemayı yalnız kullanabilir (`USAGE`), `qr_runtime` ve `qr_worker` hiç göremez.
- **Tablolar:** `identity.staff_users` (e-posta küçük harfli ve benzersiz, tuz 16 bayt, doğrulayıcı 32 bayt = türetilmiş anahtarın SHA-256 özeti, `kdf_log_n`/`kdf_r`/`kdf_p` hesapla birlikte saklanır, 128 MiB üstü maliyet reddedilir), `kdf_policy` (tek satır: yeni parolaların ve sahte girişin maliyeti, varsayılan 2^17/8/1), `memberships` (etkin üyelik `(tenant_id, user_id)` başına tek; geri alınan üyelik geri açılmaz), `tenant_locks` (işletme başına kilit satırı), `staff_sessions` (anahtarın yalnız SHA-256 özeti, seçili işletme oturum satırında), `login_throttle` (adres ve 15 dakikalık pencere başına başarısız deneme sayısı), `auth_events` (platform düzeyi, yalnız eklenir; başarısız girişte e-posta yerine anahtarlı özet, adres ve pencere başına en çok iki satır), `audit_log` (işletme düzeyi, yalnız eklenir), `audited_tables` (denetlenen tablolar ve sütun izin listesi), `identity_keys` (anahtarlı özetler ve sahte tuz için tek satırlık gizli değer). Hepsi `FORCE ROW LEVEL SECURITY` altındadır; `qr_owner` (pencere kapalıyken), `qr_staff`, `qr_runtime` ve `qr_worker` bunları doğrudan okuyamaz (`qr_staff` yalnız kendi işletmesinin denetim kaydını, `OWNER` ise).
- **Bağlam:** `current_tenant()` ve `current_actor()` PL/pgSQL’e geçti ve `qr_owner`’da kaldı: oturum kullanıcısı `qr_staff` ise bağlamı `identity.staff_tenant()`/`identity.current_staff()` verir ve `qr.tenant`/`qr.actor` hiç okunmaz; öteki roller `qr.staff`’ı hiç okumaz. `qr_staff`’ın kısıtlayıcı kuralları `public.current_tenant()`’a değil doğrudan `identity.staff_tenant()`’a dayanır. Mekanizma ve gerekçe: [kararlar.md](kararlar.md) 15. Bağlam işlevleri `PARALLEL RESTRICTED`’tır (paralel işçinin süreç numarası farklıdır).
- **`qr_staff` yetkileri:** yönetim tablolarını, ayar geçmişini, `visits`/`rounds`/`lines`/`line_selections` tablolarını okur (`qr_links.token_hash` hariç); `tenants`’ta üyesi olduğu işletmelerin adlarını görür. Yazma sütun düzeyindedir; `version`, `created_at`, `updated_at` yazılamaz, silme yalnız bağ tablolarında (`settings`, `menu_bindings`, `product_option_groups`, `menu_choice_overrides`). Her tabloda `tenant_scope` korunur, ayrıca her işlem için kısıtlayıcı bir kural `tenant_id = (SELECT identity.staff_tenant()) AND (SELECT identity.staff_allows('<eylem>'))` ister; eylem `@qr/domain` izin tablosunun veritabanı eşidir (`identity.permits`, şema testi ikisini karşılaştırır). `tenants` satırı yalnız kilitlenebilir (`lockNode`), değiştirilemez. Misafir yazma yolları ve kimlik tabloları kapalıdır.
- **Değişmezler (tetikleyici):** son etkin `OWNER` düşürülemez, geri alınamaz, silinemez, kişisi devre dışı bırakılamaz. Her üyelik değişikliği önce `identity.tenant_locks` satırını kilitler, sonra denetler; yalnız `READ COMMITTED` altında kabul edilir. Personel bağlamında kimse kendi üyeliğini değiştiremez ve üyelikleri yalnız kilitten sonra hâlâ `OWNER` olan değiştirir (eşzamanlı karşılıklı düşürme ve düşürülürken sahip atama iki bağlantıyla sınanır). Kişi devre dışı kalınca bütün oturumları kapanır.
- **Denetim kaydı:** `identity.audit_change()` tetikleyicisi on beş yönetim tablosuna bağlıdır, `identity.audit_identity()` üyeliklere ve davetlere (`identity.<tablo>` adlı girişlerle). Kayda yalnız `identity.audited_tables` listesinde `audited` olan sütunlar girer (eklemede hepsi, güncellemede değişenler, silmede eskiler); `unaudited` bilerek dışarıda bırakılanlardır (`tenant_id`, `updated_at`, `qr_links.token_hash`). Bir tablodaki her sütun iki listeden birinde olmalıdır, yoksa şema testi düşer; yeni bir sütun böylece kendiliğinden kayda girmez. Kişi ve oturum bağlamdan, ilişki kimliği `enter_staff`’a verilen istek kimliğinden gelir. `settings_history.actor_id` da personel bağlamında `identity.current_staff()`’tır.
- **Denetim tetikleyicisinin korunması:** `qr_owner` denetlenen tabloların sahibidir, tetikleyiciyi kaldırma yetkisi tablo sahipliğinden gelir. Hazırlık bu yüzden her veritabanına süper kullanıcıya ait bir olay tetikleyicisi kurar (`qr_guard.keep_audit`, `ddl_command_end`): pencere kapalıyken bir DDL, denetlenen bir tabloyu etkin `audit` tetikleyicisi (`qr_identity`’ye ait bir `identity` işlevi) olmadan bırakırsa geri alınır. Kapatma, `REPLICA` kipine alma, kaldırma, yeniden adlandırma, başka işleve bağlama ve tabloyu yeniden adlandırma sınanır. Kapsamadığı: `TRUNCATE` (satır tetikleyicisi çalışmaz, kayıt bırakmaz) ve `qr_owner`’ın tablolara doğrudan yazması (kayda geçer, kişi olarak kendi bildirdiği `qr.actor` görünür).
- **Q2 kapandı (göç penceresi):** hazırlık `qr_owner`’a `qr_identity` üyeliğini `WITH INHERIT TRUE, SET TRUE` (göç `identity` şemasında nesne yaratıp değiştirebilsin), `qr_directory` üyeliğini `WITH INHERIT FALSE, SET TRUE` ile verir; göçlerden sonra `provision --close-migration-window` ikisini kaldırır ve `identity` şemasında `qr_identity`’ye ait olmayan bir nesne kalmışsa hata verir. Pencere kapalıyken `qr_owner` her kimlik işlevini yeniden yazma, silme, ayarını değiştirme; her kimlik tablosunu silme, okuma, boşaltma, satır güvenliğini kapatma, kural ekleme; tetikleyicileri kapatma; şemada nesne yaratma ve `qr_identity`/`qr_directory`/`qr_platform` rolüne geçme denemelerinde reddedilir (test, katalogdaki her nesne için). Sonraki bir sürüm kimlik nesnesini değiştirecekse süper kullanıcı pencereyi parola döndürmeden yeniden açar (`provision --open-migration-window`), göç çalışır, pencere kapanır (test: kapalı pencerede göç reddedilir, açıkta uygulanır, sahipsiz bırakılan nesne kapanışı durdurur). Platform araçlarının (`create_first_owner`, `disable_staff_user`, `kdf_policy`) yetkisi `qr_platform` üzerinden gelir.
- **Günlük:** `qr_staff` rolünde `log_parameter_max_length` ve `log_parameter_max_length_on_error` sıfırdır; rol ayarı veritabanı ve sunucu ayarını geçer, kullanıcı değiştiremez. Bir test veritabanında bütün sorguları ve parametreleri günlüğe yazdırır (`log_statement = all`, iki parametre ayarı `-1`) ve kapsayıcının gerçek günlüğünü okur: `qr_staff` sorguları orada, oturum anahtarı, türetilmiş anahtar ve e-posta yok; aynı anda `qr_runtime` parametreleri (başarıda ve hatada) günlükte görünür. Sınanmayanlar: `auto_explain` (yüklü değil; kendi `log_parameter_max_length` ayarı vardır), `pgaudit` gibi eklentiler ve süper kullanıcının oturum ayarlarını değiştirmesi.
- `settings_history.actor_id` için yabancı anahtar eklenmedi: sahip araçları ve platform operatörü personel hesabı değildir.

## Uygulama notları ve sapmalar (K3 değişmezleri)

Kurallar ve gerekçe: [kararlar.md](kararlar.md) 16–20.

- **Sınırlar:** `products.name`, bölüm, grup ve seçenek adları en çok 200, `products.description` en çok 1000 karakter ve 20 dil (`public.is_localized_text_within`); `menus.name` boş olmayan en çok 200 karakter. Değerler `@qr/domain` `MENU_LIMITS`, `STRUCTURE_LIMITS` ve `OPTION_LIMITS` ile aynıdır; şema testi karşılaştırır.
- **Tetikleyiciler (`0003_menu.sql`):** canlı üst kayıt (`*_live_parent`, `option_choices_live_product`, `menu_bindings_live_menu`/`_live_node`), seçenek sınırları (`*_limit`, `*_selections`), set menünün kendini içermemesi (`*_self_reference`), bağlı menünün arşivlenmemesi (`menus_bound`). Sınır ve arşiv denetimleri yalnız `READ COMMITTED` altında kabul edilir (`<tablo>_read_committed`).
- **Kilit sırası:** menü → bölüm → ürün; seçenek grubu → ürün. Üst kayıtlar paylaşımlı (`FOR SHARE`), sayılan üst (grup, ürün) `FOR NO KEY UPDATE` kilitlenir. Grubun `max_select` artışı bağlı ürünleri kimlik sırasıyla kilitler.

## Uygulama notları ve sapmalar (K4)

Tasarım: [kimlik-ve-yonetim.md](kimlik-ve-yonetim.md). Geçiş `0007_staff_admin.sql`.

- **`identity.memberships.version`:** her güncellemede `identity.next_version` artırır; denetim kaydına girmez (`unaudited`).
- **`identity.invitations`:** `tenant_id`, `email`, `role`, `invited_by`, `token_hash` (32 bayt, benzersiz), `created_at`, `expires_at` (en çok 72 saat), `accepted_at`/`accepted_by`, `revoked_at`. İşletme ve adres başına tek açık davet (`invitations_open`). Denetim kaydına `token_hash` ve `tenant_id` dışında her sütun girer.
- **`identity.password_resets`:** `user_id`, `token_hash`, `created_at`, `expires_at` (en çok 1 saat), `used_at`, `revoked_at`; hesap başına tek açık sıfırlama (`password_resets_open`).
- **`identity.mail_outbox`:** `kind` (`INVITATION`/`PASSWORD_RESET`), `recipient`, `token` (ham anahtar; gönderilince, kullanılmaz olunca veya süresi geçince silinir), `invitation_id` veya `reset_id`, `created_at`, `expires_at`, `next_attempt_at`, `attempts` (en çok 8), `sent_at`. Yalnız `qr_identity` politikası vardır; `qr_staff` okuyamaz, yazamaz. `qr_mailer` yalnız `claim_mail(batch, only_recipient)`, `mail_sent(id)`, `purge_mail()` işlevlerini çalıştırır ([kararlar.md](kararlar.md) 24).
- **Anahtar üretimi:** `identity.new_token()` (üç `gen_random_uuid` → SHA-256 → base64url, 43 karakter). `create_invitation(invitee, invited_role)` ve `request_password_reset(email)` anahtar almaz, döndürmez.
- **Tetikleyiciler:** `owner_left` (üyelikte sahiplik biterse veya hesap kapanırsa davet edenin açık davetleri geri alınır), `password_moved_on` (`password_changed_at` değişince açık sıfırlamalar geri alınır). `membership_guard` kendi üyeliğine dokunmayı yine reddeder; tek istisna kendi adresine gelmiş, kullanılabilir bir davetle aynı rolde katılmaktır (`join_invitation`).
- **Sınırlar:** işletme başına saatte 50 davet ve en çok 100 açık davet (`invitations_limit`, SQLSTATE 54000). Aynı rolün yeniden atanması hiçbir satırı değiştirmez.
- **Kilit sırası:** işletme kilidi (`identity.tenant_locks`) → davet satırı → hesap; sıfırlamada (istek, onay ve parola değişimi) hesap satırı → sıfırlama satırları. Kabul hesap satırını kilitlemez, böylece hesap kapatmayla (hesap → işletme kilitleri, sonra davet satırları) karşılıklı bekleme oluşmaz.
- **`admin_requests` (`0008_admin_requests.sql`):** yönetim oluşturma isteklerinin anahtar kaydı: `tenant_id`, `key`, `resource`, `digest` (32 bayt), `resource_id`, `created_at`; birincil anahtar `(tenant_id, key)`. `qr_staff` kendi işletmesinde, `structure.write` veya `menu.write` izniyle okur ve ekler; güncelleme ve silme politikası `false`. `qr_worker` yalnız 24 saatten eski kayıtları görür ve siler (temizlik işi, `expiredRequestKeys`). Denetim kaydına girmez (yönetim verisi değil, istek defteridir).
- **Kilitler ve misafir yolu:** yönetimde yeniden sıralama `FOR NO KEY UPDATE` alır; misafir siparişinin yabancı anahtar denetimi (`FOR KEY SHARE`) ile çakışmaz ([kararlar.md](kararlar.md) 26). Menü kalemi eklerken sıra menü (`FOR SHARE`) → bölüm → üründür.
- **Yeni `auth_events` türleri:** `INVITATION_ACCEPTED`, `PASSWORD_RESET_REQUESTED`, `PASSWORD_RESET`; yeni hesapta `USER_CREATED`. Davet oluşturma ve geri alma işletmenin denetim kaydına yazılır.

## Uygulama notları ve sapmalar (E1)

Tasarım: [operasyon.md](operasyon.md) (işlev sözleşmesi "E1 sözleşmesi" bölümünde). Gerekçeler: [kararlar.md](kararlar.md) 27–47. Geçişler `0009_operations.sql` (tablolar, kurallar) ve `0010_operations_api.sql` (işlevler); `0004_ordering.sql` yerinde değiştirildi (henüz yayımlanmış veri yok).

- **`visits` (değişti):** `branch_id` (noktadan, tetikleyiciyle), `version` (yalnız açılış ve kapanışta artar), `opened_by`, `closed_by`, `close_reason` (en çok 200; açıkken boş). Personelin açıp kapattığı ziyaret denetim kaydına girer; misafir ve temizlik işinin yazmaları girmez. Dizin `visits_branch_open (tenant, branch, opened_at) WHERE closed_at IS NULL`.
- **`rounds` (değişti):** durumlara `WITHDRAWN` eklendi (`rounds_state`); `business_day`, `number` (şube ve iş günü başına, `rounds_number_per_day`; işlem sonunda akış kilidi altında verilir, o ana kadar boş, dizin `rounds_unnumbered`), `version`, `accepted_at/by`, `approval_ref` (≤64), `completed_at`, `ended_at/by`, `end_reason` (≤200; ret ve iptalde zorunlu), damgaların durumla uyumu `rounds_stamps`. Başlangıç durumu denetimi tetikleyicide (`initial_state`, kısıt adı `rounds_state_follows_method`); kayıttan sonra yalnız durum, damgalar ve sürüm değişir (bir kez de numara; sürüm, denetim ve akış satırı yazılmadan). Dizin `rounds_awaiting`. Ayrı sayaç tablosu yok. `total_matches_lines` turda yalnız kayıtta ve `total_minor` değişiminde çalışır.
- **`outbox` (değişti):** `dedupe_key` (1–200), `UNIQUE (tenant, dedupe_key)` (`outbox_dedupe`); veritabanının yazdığı yeni olaylar `ROUND_ACCEPTED`, `ROUND_CANCELLED`, `LINE_VOIDED`, `VISIT_CLOSED`.
- **`stations`:** `branch_id`, `name` (1–60, kırpılmış; şubede canlılar arasında büyük-küçük harf duyarsız tekil `stations_name`), `position` (0–999, `stations_position`), `version`, `archived_at`. Ad kısıtı `stations_name_text`. Şube değiştiremez; yönlendirmesi ya da canlı fişi varken arşivlenemez.
- **`station_routes`:** `(branch, area ya da boş, routing_key ya da boş) → station`, `UNIQUE NULLS NOT DISTINCT` (`station_routes_once`); anahtar biçimi `station_routes_routing_key`; `(boş, boş)` şubenin varsayılanıdır ve silinemez. Satır değiştirilmez, yalnız hedef istasyon güncellenir. Fiş üretimi kullandığı yönlendirmeyi işlem sonuna kadar `FOR SHARE` tutar.
- **`tickets`:** tur, istasyon, şube, ziyaret, nokta; `state` (`NEW`, `IN_PROGRESS`, `READY`, `SERVED`, `CANCELLED`), `version`, damgalar (`started_at`, `first_started_at`, `ready_at`, `served_at`, `cancelled_at/by`, `cancel_reason`) ve `tickets_stamps`. `first_started_at` ilk başlamada yazılır, geri almada silinmez, hiçbir yazıcı değiştiremez. Dizinler `tickets_live (tenant, branch, station, created_at) WHERE canlı`, `tickets_visit`, `tickets_station`.
- **`ticket_items`:** `(ticket, item_no)`; `line_position`, `selection_position` (bileşen kalemi; boş: satır kalemi), `quantity`, `status` (`ACTIVE`/`VOIDED`), `voided_at/by`, `void_reason`. Bir satır ya da bileşen en çok bir kaleme düşer (`ticket_items_once`). Yalnız iptal sütunları değişir.
- **`line_voids`:** `(round, line_position)` başına bir kayıt; `amount_minor` (satır toplamı), `reason`, `voided_by`, `voided_at`. Yalnız eklenir.
- **`round_settlements`:** tur başına bir kayıt; `visit_id`, `method` (`CASH`/`CARD_TERMINAL`/`OTHER`, `round_settlements_method`), `amount_minor`, `reference` (≤64), `source` (`MANUAL`), `after_close` (ziyaret kapandıktan sonra yazıldı), `recorded_by`, `recorded_at`. Yalnız eklenir. Oda hesabı turuna yazılmaz.
- **`service_calls`:** ziyaret, misafir oturumu (oturum silinince boşalır), şube, nokta, `kind` (`WAITER`/`BILL`), `state` (`OPEN`, `ACKNOWLEDGED`, `DONE`, `WITHDRAWN`), `version`, damgalar. Ziyaret ve tür başına tek açık çağrı (`service_calls_one_open`); ziyaret 10 dakikada en çok 10 çağrı açar (`service_calls_rate`).
- **`branch_stock_outs`:** `(branch, product)`, `until` (boş: kaldırılana kadar), `created_by`.
- **`branch_feed`, `branch_feed_heads`:** şube başına kesintisiz `seq` (işlem sonunda verilir, `branch_feed_seq`), `kind` (`ROUND`, `TICKET`, `CALL`, `VISIT`, `STATION`, `STOCK`), `entity_id`, `visit_id`, `station_id`, `at`. Numaralı satır değişmez. Temizlik işi `feed_purge` ile şube başına 48 saatten genç ilk satırın öncesini siler (önek; delik kalmaz). `at` dizini kaldırıldı.
- **İşlevler (para):** `round_value(round)` (kabulden sonra toplam − iptaller), `round_due(round)` (kasadaki borç; oda hesabı turunda 0), `round_room_charge(round)`, `visit_due(visit)`, `visit_room_charge(visit)`, `visit_spend(visit)` (harcama sınırı; misafir yolu bunu kullanır; görülemeyen ziyarette boş). Meşguliyet tek işlevdedir: `visit_busy(tenant, visit)` (dizin rolü); temizlik işi çağırır, `visits` üzerindeki `close_guard` tetikleyicisi her kapanışta uygular (`visits_busy`).
- **Roller:** `qr_staff` yeni tablolara doğrudan erişemez, yalnız işlevleri çalıştırır; `qr_runtime` beş misafir işlevini ve `visit_spend`'i çalıştırır, `line_voids` ve `branch_stock_outs` okur, tur durumu, fiş, iptal ve çağrı yazamaz. `qr_worker` akışa doğrudan erişemez; `feed_purge` ve `visit_busy`'yi çağırır. `qr_directory` akış numaralama ve temizliği, tur numaralama (`rounds.number`), akış satırı yazma, meşguliyet ve ziyaret kapanışı etkileri (çağrıları kapatma, `VISIT_CLOSED`) için gereken sütunları alır.
- **Denetim:** `audited_tables` 10 tablo eklendi (`rounds`, `tickets`, `ticket_items`, `line_voids`, `round_settlements`, `service_calls`, `visits`, `stations`, `station_routes`, `branch_stock_outs`); toplam 27.
- **Kilit sırası:** ziyaret → hiyerarşi → tur → fiş (kimlik sırasıyla) → kalemler; çağrı ziyaretten sonra; fiş üretiminde yönlendirme (`FOR SHARE`), yönlendirme yazımında istasyon (`FOR SHARE`); en son akış sayacı (şube sırasıyla, işlem sonunda), tur numarası onun altında.
- **Örnek veri:** `TenantDefinition` şubelerine isteğe bağlı `stations: [{ name, routingKeys }]` eklendi; Luwi şubelerinde `BAR` anahtarı "Bar" istasyonuna gider ve işletme ayarı `ordering.staffApproval: true`'dur.

## Uygulama notları ve sapmalar (G1)

Tasarım: [tahsilat.md](tahsilat.md) (işlev sözleşmesi "G1 sözleşmesi" bölümünde). Geçişler `0011_payments.sql` (tablolar, kurallar, borç tanımları, köprüler) ve `0012_payments_api.sql` (işlevler, izinler). `0004`, `0006`, `0009` ve `0010` yerinde değiştirildi; henüz yayımlanmış veri yok.

- **Şema `ledger` (yeni, sahibi `qr_ledger`):**
  - `platform_settings`: platform anahtarları `live_enabled` ve `simulator_enabled` (varsayılan kapalı; `ledger.mode_enabled`, karar 58).
  - `payment_accounts`:
    - mühürlü `credential`, `key_version`, `fingerprint`, `version`, `disabled_at`, `credential_purged_at`;
    - işletme başına tek etkin hesap (`payment_accounts_one_active`);
    - `SIMULATOR` hesabı yalnız `TEST` kipinde olabilir.
  - `payments`:
    - kapsam (`OWN`, `TABLE`, `ROUND`; `scope_round_id`), `prepaid`;
    - `request_key` (ziyaret başına tekil), harf ve rakamdan oluşan `order_code`, tahmin edilemez `return_code`;
    - `buyer_sealed` (oturum açılınca silinir);
    - `expires_at`, `claimed_until`, `attempts`;
    - `captured_at` ve `captured_day` (tahsil anının iş günü; `captured_at` ödemenin oluşma anından önce ve şimdiden sonra olamaz);
    - `captured_minor` ve `captured_currency`: sağlayıcının tahsil ettiği (karar 55); `amount_minor` istenen tutar olarak kalır; `unallocated_minor ≤ captured_minor`;
    - `cancel_requested_at` (misafir `PENDING` ödemeden vazgeçmek istedi, karar 57), `outcome_event_id` (sonucun geldiği olay);
    - `late`, `after_close`, `unallocated_minor`, `version`.
  - `payment_holds`:
    - sıra numaralı ayırmalar; `released_at` dolduğunda ayırma biter; bitiş + 5 dk sonra bırakılmamış ayırma da sayılmaz (karar 56);
    - `visit_id` taşır; ödeme ve tur bileşik yabancı anahtarla aynı ziyarete bağlıdır;
    - son durumdaki ödemede açık ayırma kalmaz (tetikleyici).
  - `refunds`:
    - `PROVIDER` iadesi ödemeye bağlıdır, `MANUAL` iadesi tura;
    - `REQUESTED → SENDING → SUCCEEDED | FAILED | UNKNOWN`; `UNKNOWN` iade `SENDING`'e dönmez;
    - ödeme başına tek açık iade;
    - `reason_code`: `STAFF` ya da `UNALLOCATED`;
    - başarısız otomatik iade yeniden istenir: `attempt_no` (1–5), `not_before`, `retry_of`; beşinciden sonra `REFUND_STUCK` bulgusu;
    - para birimi tahsilinkidir (`^[A-Z]{3}$`).
  - `refund_allocations`: tur başına pay; toplamı ve `unallocated_minor` iadenin tutarına eşittir; `visit_id` ile iade ve tur aynı ziyarete bağlıdır.
  - `payment_events`:
    - gövde özetiyle hesap başına tekil;
    - mühürlü gövde 30 gün sonra silinir;
    - yalnız izinli alanlar ayrıştırılıp saklanır;
    - bir kez işlenir.
  - `reconciliation_findings`: `dedupe_key` ile tekil; `details` yalnız izinli anahtarları taşır. Türler: `MISSING_PROVIDER`, `MISSING_LOCAL`, `AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`, `STATE_MISMATCH`, `INVALID_EVENTS`, `REFERENCE_CONFLICT`, `REFUND_STUCK`.
  - Hiçbir giriş rolünün bu tablolarda hakkı yoktur.
- **Borç tanımları:**
  - `round_due` = değer − tahsil satırları + başarılı ve sürmekte olan iadeler.
  - `round_payable` ve `visit_payable` yenidir. `record_manual_settlement` ve ayırma yalnız `round_payable`'ı kullanır.
  - `ledger.round_held`, `ledger.round_refunded` ve `ledger.visit_paying` `qr_ledger`'ın definer işlevleridir. Kiracı bağlamı olmayan oturumda 0 ya da false döner. `round_held` ve `visit_paying` yalnız bekleme sınırı içindeki ödemeleri sayar (`ledger.within_bound`).
- **`round_settlements` (değişti):**
  - Birincil anahtar `(tenant, id)`; tura birden çok kayıt yazılabilir.
  - `method`'a `ONLINE` eklendi.
  - `source` `MANUAL` ya da `PROVIDER` olur, `payment_id` ile birlikte (`round_settlements_source`). Ödeme başına tur başına tek kayıt.
  - `business_day`: elle kayıtta kaydın günü, sağlayıcı payında tahsil anının günü.
  - Tur ve ödeme bileşik yabancı anahtarla satırın ziyaretine bağlıdır (`round_settlements_in_visit`, `round_settlements_payment`; hedef `rounds_in_visit` ve `payments_in_visit` tekilleri).
  - Denetim anahtarı `round_id` olarak kaldı (sapma: kayıt kimliği değil). Tur başına birden çok satır aynı `entity_id` altında görünür.
  - `PROVIDER` satırını yalnız `qr_payments` oturumu yazabilir. Köprü bunu `session_user` ile denetler; `qr_owner` bile yazamaz.
- **`rounds`:** `end_reason_code` eklendi (`PAYMENT_TIMEOUT`, `PAYMENT_FAILED`, `PAYMENT_CANCELLED`; `ROUND_END_REASON_CODES`). Sistem reddi kişisizdir. `rounds_in_visit` tekili `(tenant_id, visit_id, id)` ve bekleyen ön ödemeli turlar için kısmi dizin eklendi.
- **`identity.audit_log`:** `actor_kind` eklendi (`STAFF`, `GUEST`, `SYSTEM`, `TOOL`; `identity.actor_kind()`). `SYSTEM` kaydı hiçbir kişiyi göstermez. Denetlenen tablo sayısı 27'den 30'a çıktı (`payments`, `refunds`, `payment_accounts`). Kimlik bilgisi, `buyer_sealed`, `redirect` ve `return_code` denetime yazılmaz.
- **Akış:** `PAYMENT` türü eklendi. `pg_notify('qr_payments')` yalnız yeni satırda gönderilir.
- **Roller:**
  - `qr_ledger` (NOLOGIN) eklendi. Göç penceresinde `qr_owner` bu role `INHERIT TRUE, SET TRUE` ile üye olur.
  - `qr_payments` ve `qr_hooks` giriş rolleri eklendi; parolaları `QR_PAYMENTS_PASSWORD` ve `QR_HOOKS_PASSWORD`.
  - `qr_ledger` `identity` şemasında `staff_context`, `staff_tenant` ve `permits` işlevlerini çalıştırır.
  - `qr_directory` yalnız `visit_paying` işlevini alır ve `public.ledger_waiting_rounds` köprüsünün sahibidir (kiracılar arası bekleyen ön ödemeli turlar; yalnız `qr_ledger` çalıştırır).
- **Sapmalar:**
  1. `CREATED` durumundan doğrudan `CAPTURED`, `FAILED` ya da `EXPIRED`'a geçilebilir. Oturum açıldığı yazılmadan önce sağlayıcı yanıt verebilir; süre dolmuş ve hiç açılmamış ödeme sorulmadan `EXPIRED` olur.
  2. Vazgeçilen ön ödemenin turu `PAYMENT_CANCELLED` koduyla reddedilir. Tasarımda bu durum için yalnız `PAYMENT_TIMEOUT` ve `PAYMENT_FAILED` vardı.
  3. Ödeme başına aynı anda tek açık iade olabilir (`refunds_one_open`). Böylece iade üst sınırı yarışsız hesaplanır.
  4. `payment.online` çözümü, en az bir düzey açtığında ve hiçbir düzey kapatmadığında açıktır. Alt düzeyde yeniden açma E'deki `REOPENS_PARENT` koduyla reddedilir.
  5. `minAmountMinor` varsayılanı 100 kuruş; sınırı 1 ile 10.000.000.
  6. `payments.guest_id` için yabancı anahtar yok: misafir oturumu silinse de ödeme kalır.
  7. Ön ödeme yalnız `ROUND` kapsamıyla yapılır; `OWN` ve `TABLE` kapsamına bekleyen tur girmez.
  8. `force` ile ziyaret kapatma açık ödemesi olan ziyareti de kapatmaz. `visit_busy` her kapanışta uygulanır; sınırı ödemenin bitiş zamanı + 5 dakika.
  9. Personel işlevinin adı `list_payment_accounts` oldu. `payment_accounts` tablo adıyla çakışıyordu.
  10. `ledger.enter_tenant` işlev sonunda `qr.tenant` değerini geri yüklemez; değer işlem boyunca kalır.
  11. Bağımsız inceleme sonrası (kararlar 55–58): eksik ya da başka para biriminde tahsil bekletilmez, `CAPTURED` yazılır ve farkı iade edilir; ödeme `PENDING` kalsa da bekleme bitiş + 5 dakikada biter ve bekleyen ön ödemeli tur `expire_prepaid_rounds` ile reddedilir (ön ödemeli turun kasada ödenmesi de bu süreyle sınırlıdır); `PENDING` ödemeden vazgeçme yalnız istektir; simülatör de platform anahtarı ister. `payments_provider_ref_mismatch` hatası kaldırıldı: referans çelişkisi artık işlemi geri almıyor, adlı sonuç (`REFERENCE_CONFLICT`, `REFERENCE_MISMATCH`) ve bulgu yazıyor.
- **Kilit sırası:** ziyaret → hiyerarşi → ödemeler (kimlik sırasıyla) → turlar (kimlik sırasıyla) → fişler ve kalemler. Ayırmalar ziyaret kilidi altında değişir. Hizmetin `claim_*` çağrıları yalnız kendi satırlarını `SKIP LOCKED` ile alır.
- **Dizinler:** büyük komşu kiracı varken sıcak sorgular sıralı tarama yapmaz (`payments-plans.test.ts`). Bunun için şu dizinler eklendi:
  - `payments_to_open` (`CREATED`);
  - `payments_to_ask` (`PENDING`, `expires_at`);
  - `payments_to_cancel` (vazgeçme istenmiş `PENDING`), `payments_account_open` (kapalı hesapların açık işi), `rounds_awaiting_payment` (bekleyen ön ödemeli turlar);
  - mutabakat için `payments_account_created`, `payments_account_captured`, `refunds_created`, `refunds_completed`.
