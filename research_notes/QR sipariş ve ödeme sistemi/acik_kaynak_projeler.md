# Açık kaynak projeler: QR masa/oda siparişi + ödeme sistemi için fork adayları (Aralık 2026)

Yöntem notu: Yıldız, lisans, son push, release ve katkıcı sayıları 2026-12-13 tarihinde GitHub API'den okundu. Özellik bilgileri aksi belirtilmedikçe projelerin kendi README/kaynak kodundan alındı, yani projenin kendi beyanıdır; hiçbir demo elle test edilmedi, hiçbir proje kurulup çalıştırılmadı. "90 günde commit" değeri API'de 100 ile sınırlıdır (100 = "100 veya daha fazla").

## 1. Hangi adaylar var? (lisans, stack, bakım durumu, özellik kapsamı)

### Takeaway
İstenen özelliklerin tamamını (QR -> menü -> sepet -> sipariş, ayarlanabilir ödeme zamanı, oda folyosuna yazma, iyzico/PayTR, KDS, TR+EN, multi-tenant) tek başına karşılayan bir açık kaynak proje bulunamadı. Özellik olarak en yakın olanlar (satisfecho/pos, orderrestro, URY, TavoloFlow) AGPL-3.0; serbest lisanslı (MIT/Apache) olanlar ya QR sipariş akışında eksik (TastyIgniter, FloCafe, Kamra PMS) ya da çok küçük/tek kişilik projeler (sofra, openfront-restaurant, AtlasQR).

### Cited Findings

#### A. QR masa siparişini doğrudan hedefleyen projeler

- **satisfecho/pos** — AGPL-3.0; 73 yıldız, 39 fork, 7 katkıcı; oluşturulma 2026-01-10; son release v2.3.56 (2026-12-12); son 90 günde 100+ commit — [GitHub](https://github.com/satisfecho/pos)
  - Stack: FastAPI + SQLModel, Angular 22+ SPA, PostgreSQL, Redis (rate limit) — [README](https://github.com/satisfecho/pos#readme)
  - Kendini "multi-tenant from day one" olarak tanımlıyor: her restoran (tenant) izole veri, ayar ve kendi ödeme kurulumuna sahip — [README](https://github.com/satisfecho/pos#readme)
  - Misafir masa QR kodunu okutur, `/menu/{table_token}` adresinde menü açılır, uygulama kurmaz; opsiyonel 4 haneli masa PIN'i ile yalnızca masadakiler sipariş verebilir — [README](https://github.com/satisfecho/pos#readme)
  - Sipariş durumu (pending -> preparing -> ready -> delivered -> paid) WebSocket ile personele ve misafire gider; `/kitchen` adresinde tam ekran mutfak ekranı var — [README](https://github.com/satisfecho/pos#readme)
  - Ödeme: Stripe ve Revolut (tenant başına ayar), nakit ve kart terminali (personel "ödendi" işaretler); opsiyonel "immediate payment required" ayarı (sipariş sonrası hemen checkout) — [README](https://github.com/satisfecho/pos#readme)
  - Diller: English, Spanish, Catalan, German, French, Bulgarian, Chinese (Simplified), Hindi, Urdu; Türkçe listede yok — [README](https://github.com/satisfecho/pos#readme)
  - Arkasındaki şirket Amvara Consulting S.L.; ücretli hosted sürüm de satıyor (self-host AGPLv3 lisans ücreti yok) — [README](https://github.com/satisfecho/pos#readme)

- **Raktim94/orderrestro** — AGPL-3.0; 330 yıldız, 217 fork, 9 katkıcı; oluşturulma 2026-08-03; son release v1.51.0 (2026-12-12); son 90 günde 100+ commit — [GitHub](https://github.com/Raktim94/orderrestro)
  - Stack: NestJS (API) + PostgreSQL/Prisma + Next.js (web) + Socket.IO (realtime) — [README](https://github.com/Raktim94/orderrestro#readme)
  - Kapsam: POS, masalar, KDS, rezervasyon, stok, personel/bordro, muhasebe, CRM/sadakat, çok şubeli kontrol; self-hosted ve offline-first — [README](https://github.com/Raktim94/orderrestro#readme)
  - QR akışı: basılı QR (veya NFC) yalnızca menüyü gösterir; personel masayı açıp misafire kısa bir kod verir, sipariş için bu kod gerekir ve hesap ödenince kod geçersiz olur — [README](https://github.com/Raktim94/orderrestro#readme)
  - Ödeme gateway'leri: v1.50.0 notunda Razorpay, Cashfree, Stripe, Mercado Pago, OpenPix, Mollie, Moyasar ve **iyzico**; v1.51.0'da Midtrans, Xendit, Square, KOMOJU, YooKassa — [README](https://github.com/Raktim94/orderrestro#readme). Kodda `apps/backend/src/payment-gateways/adapters/iyzico.adapter.ts` dosyası mevcut — [GitHub code search](https://github.com/Raktim94/orderrestro/search?q=iyzico)
  - Çelişki: aynı README'nin "What is not built yet?" bölümü hâlâ "Razorpay, Stripe ve Cashfree dışındaki gateway'ler" yapılmadı diyor; README kendi içinde tutarsız — [README](https://github.com/Raktim94/orderrestro#readme)
  - Diller: English, Spanish, French, Italian, Brazilian Portuguese (personel paneli ve misafir QR sayfası); Türkçe yok — [README](https://github.com/Raktim94/orderrestro#readme)
  - README'deki kurulum komutu farklı bir repo adını klonluyor (`Raktim94/nodedr-restaurant-pos`) — [README](https://github.com/Raktim94/orderrestro#readme)

- **ury-erp/ury (URY, ERPNext üzerine)** — AGPL-3.0; 439 yıldız, 273 fork, 21 katkıcı; oluşturulma 2023-10-09; son release v3.0.0-beta.2 (2026-10-19); son 90 günde 18 commit — [GitHub](https://github.com/ury-erp/ury)
  - README: POS (dine-in, takeaway, delivery, offline), Kitchen Display (URY Mosaic, KOT yazdırma), P&L raporları; "aktif geliştirmede, stabil sürüme kadar geriye uyumluluk garanti değil" uyarısı var — [README](https://github.com/ury-erp/ury#readme)
  - README'de öne çıkarılmasa da kodda müşteri self-ordering API'si var: `ury/ury/api/self_ordering.py` ("Customer-safe ordering API (QR web / kiosk / table tablet)"), imzalı stateless QR token — [kaynak](https://github.com/ury-erp/ury/blob/master/ury/ury/api/self_ordering.py)
  - "URY Self Ordering Profile" alanları: Enable QR Table Ordering, Enable QR Pickup Ordering, Enable Kiosk Ordering, Allow Add to Running Table, Enable Item Notes, Enable Request Bill, Enable Customer Payment, Enable Payment Link, Enable Pay at Counter — [kaynak](https://github.com/ury-erp/ury/blob/master/ury/ury/doctype/ury_self_ordering_profile/ury_self_ordering_profile.json)
  - Bağımlı olduğu ERPNext GPL-3.0 lisanslı (42.115 yıldız, aktif) — [GitHub](https://github.com/frappe/erpnext)

- **lorenzoyang/TavoloFlow** — AGPL-3.0; 39 yıldız, 6 fork, 2 katkıcı; oluşturulma 2026-10-16; son release v2.0.0 (2026-11-24); son 90 günde 100+ commit — [GitHub](https://github.com/lorenzoyang/TavoloFlow)
  - Stack: React SPA + ASP.NET Core API + PostgreSQL, Caddy arkasında — [README](https://github.com/lorenzoyang/TavoloFlow#readme)
  - Misafir masanın sabit QR'ını okutur, 4 karakterlik kodla masanın "ziyaretine" katılır, yemek boyunca tekrar tekrar sipariş verir; mutfak ve pass ekranları var; masa hesabını sahibi kasada ödeme aldıktan sonra kapatır; online (paket/teslimat) siparişlerde Stripe ile kart ödemesi — [README](https://github.com/lorenzoyang/TavoloFlow#readme)
  - Platform yöneticisi restoranları oluşturur, restoran başına QR dine-in ve online siparişi açar, Stripe hesabını bağlar; arayüzler English, Italian, Chinese — [README](https://github.com/lorenzoyang/TavoloFlow#readme)

- **NecmiKural/sofra** — Apache-2.0; 1 yıldız, 0 fork, 1 katkıcı; oluşturulma 2026-08-25; release yok; son 90 günde 3 commit — [GitHub](https://github.com/NecmiKural/sofra)
  - Stack: Next.js + Prisma + SQLite, tek Docker container; Türkçe README'si var — [README](https://github.com/NecmiKural/sofra#readme)
  - Özellikler: masaya bağlı QR, çok dilli menü verisi, option group'lar, garson çağır / hesap iste (SSE ile canlı), masa başına ortak sepet, hesabı bölerek ödeme, mekân başına feature toggle (waiter / bill / ordering / payments) — [README](https://github.com/NecmiKural/sofra#readme)
  - Ödeme katmanı pluggable ama yalnızca demo provider ile geliyor; Stripe ve iyzico adaptörleri v0.2 yol haritasında; KDS, personel rolleri ve çok şube v0.3'te; PostgreSQL desteği v1.0'da — [ROADMAP](https://github.com/NecmiKural/sofra/blob/main/ROADMAP.md)

- **openshiporg/openfront-restaurant** — MIT; 33 yıldız, 11 fork, 1 katkıcı; oluşturulma 2025-11-19; son release v1.0.0 (2026-12-08); son 90 günde 100+ commit — [GitHub](https://github.com/openshiporg/openfront-restaurant)
  - Stack: Next.js 15 (App Router) + KeystoneJS 6 (GraphQL); POS, KDS, masa/oturma planı, modifier'lı menü yönetimi — [README](https://github.com/openshiporg/openfront-restaurant#readme)
  - Aynı organizasyon tek şablondan yaklaşık 25 dikey ürün yayınlıyor (hotel, gym, salon, pharmacy, airline vb.); kardeş repo **openfront-hotel** "Reservations, front desk, housekeeping, folios" vaat ediyor, MIT, 1 yıldız — [README](https://github.com/openshiporg/openfront-restaurant#readme), [openfront-hotel](https://github.com/openshiporg/openfront-hotel)

- **FreeOpenSourcePOS/FloCafe** — MIT; 232 yıldız, 117 fork, 14 katkıcı; oluşturulma 2026-05-07; son release 3.17.5 (2026-12-11); son 90 günde 100+ commit — [GitHub](https://github.com/FreeOpenSourcePOS/FloCafe)
  - Electron masaüstü uygulaması, yerel SQLite, offline-first; KDS, kat planı, variant/modifier grupları, mutfak notları; uygulama arayüzü 32 dil, Türkçe README mevcut — [README](https://github.com/FreeOpenSourcePOS/FloCafe#readme)
  - Masa QR ve online siparişler ayrı, MIT lisanslı bir "ordering gateway" üzerinden POS'taki bir "inbox"a düşer; personel inceleyip kabul eder; opsiyonel online ödeme veya manuel onaylı ödeme linki/QR (UPI, PIX, PromptPay) — [README](https://github.com/FreeOpenSourcePOS/FloCafe#readme), [gateway README](https://github.com/FreeOpenSourcePOS/FloCafe/blob/main/gateway/README.md)
  - Repoda "iyzico" araması 0 sonuç verdi — [GitHub code search](https://github.com/FreeOpenSourcePOS/FloCafe/search?q=iyzico)

- **ahmedali5530/restaurant-pos (POSR)** — "POSR Source Available License (PSAL) v1.0", açık kaynak değil; 92 yıldız — [GitHub](https://github.com/ahmedali5530/restaurant-pos)
  - Lisans özeti README'de: yazılımı ürün olarak satmak/yeniden satmak, hosted multi-tenant SaaS ve white-label rakip POS yasak; ticari/OEM lisans için yazara başvuru — [README](https://github.com/ahmedali5530/restaurant-pos#readme)
  - Masa başına QR ile sipariş ve çok sayıda gateway (Stripe, PayPal, Razorpay, M-Pesa vb.) içeriyor — [README](https://github.com/ahmedali5530/restaurant-pos#readme)

- Küçük/yalnızca referans değerinde olanlar:
  - **ildrm/atlas-qr-menu-service (AtlasQR)** — MIT; 10 yıldız, 1 katkıcı; son push 2026-08-29. Multi-tenant QR menü/katalog SaaS temeli (Next.js 16, NestJS 11, PostgreSQL 17 + Drizzle, RLS, Redis/BullMQ); "branch/room/table context" ve dinamik QR token var; README'de sipariş/sepet/ödeme akışı listelenmiyor — [GitHub](https://github.com/ildrm/atlas-qr-menu-service)
  - **Emiroloji/qr-menu** — lisans dosyası yok (API `license: null`); Türkçe, çok işletmeli QR menü (Next.js 16, Prisma, PostgreSQL), 5 dil; README açıkça "sipariş, sepet veya ödeme yoktur" diyor — [GitHub](https://github.com/Emiroloji/qr-menu)
  - **rezadrian01/Kasirku** — MIT; 66 yıldız; Laravel 12 + Inertia.js + SQLite; dijital menü, sepet, Midtrans ödeme, masa numarası; son push 2026-07-31, release yok — [GitHub](https://github.com/rezadrian01/Kasirku)
  - **roshanx0/restaurant-ordering-saas** — MIT; 34 yıldız; React 18 + Supabase; multi-tenant QR sipariş; son push 2025-12-07 (yaklaşık 12 aydır güncellenmiyor) — [GitHub](https://github.com/roshanx0/restaurant-ordering-saas)
  - **proffalken/ByteOrder** — AGPL v3; self-hosted mutfak sipariş sistemi, kiosk ekranında müşteri sipariş sayfasına giden QR, Redis pub/sub — [GitHub](https://github.com/proffalken/ByteOrder)
  - GitHub `topic:qr-menu`, `topic:table-ordering`, `topic:restaurant-ordering`, `topic:self-ordering` aramalarındaki diğer sonuçların neredeyse tamamı 0-5 yıldızlı kişisel/öğrenci projeleri — [topic:qr-menu](https://github.com/topics/qr-menu), [topic:table-ordering](https://github.com/topics/table-ordering)

#### B. Görevde adı geçen "klasik" adaylar

- **TastyIgniter** — MIT; 3.905 yıldız, 1.213 fork, 31 katkıcı; 2014'ten beri; son release v4.6.2 (2026-12-12). Ana repoda son 90 günde 5 commit var ama geliştirme organizasyondaki paketlerde sürüyor (`core`, `ti-ext-cart`, `ti-ext-payregister` vb. 2026-12-12'de push almış) — [GitHub](https://github.com/tastyigniter/TastyIgniter), [org repoları](https://github.com/orgs/tastyigniter/repositories)
  - Kendini "online food ordering and table reservation" platformu olarak tanımlıyor; Laravel + Bootstrap 5 — [README](https://github.com/tastyigniter/TastyIgniter#readme)
  - Resmi ödeme eklentisindeki gateway sınıfları: Cod, Stripe, Mollie, PaypalExpress, Square, AuthorizeNetAim (iyzico/PayTR yok); `BasePaymentGateway` sınıfından türetilerek yeni gateway yazılıyor — [ti-ext-payregister](https://github.com/tastyigniter/ti-ext-payregister/tree/master/src/Payments)
  - Çok dillilik `ti-ext-translate`, gerçek zamanlı bildirim `ti-ext-broadcast` eklentileriyle; Inertia tabanlı yeni bir `storefront` reposu da var — [org repoları](https://github.com/orgs/tastyigniter/repositories)
  - Masa QR siparişi çekirdekte yok: v4 için üçüncü taraf "Avisaas Table Ordering" eklentisi ücretli lisans anahtarı istiyor ve Reservation eklentisine bağımlı — [marketplace](https://tastyigniter.com/marketplace/item/avisaas-tableorder); eski "ThoughtCo Dine-in" eklentisi v3.0.4 hedefli ve yıllık abonelikli — [marketplace](https://tastyigniter.com/marketplace/item/thoughtco-dinein)

- **Odoo POS (pos_self_order)** — Odoo Community LGPLv3; 56.459 yıldız; varsayılan dal 20.0; aktif — [GitHub](https://github.com/odoo/odoo), [LICENSE](https://github.com/odoo/odoo/blob/19.0/LICENSE)
  - Community reposunda (19.0) şu modüller var: `pos_self_order`, `pos_restaurant`, `pos_online_payment`, `pos_online_payment_self_order`, `pos_self_order_stripe`, `pos_self_order_adyen`, `pos_self_order_razorpay` ve ayrıca **`payment_iyzico`** — [addons dizini](https://github.com/odoo/odoo/tree/19.0/addons)
  - Self-order modları: "QR menu" (yalnızca görüntüleme), "QR menu + Ordering", "Kiosk"; servis modu "Pickup zone" / "Table" — [pos_config.py](https://github.com/odoo/odoo/blob/19.0/addons/pos_self_order/models/pos_config.py)
  - Ödeme zamanı ayarı `self_ordering_pay_after`: "Meal" veya "Each Order"; Community sürümünde "Each Order" etiketi "(require Odoo Enterprise)" ekiyle gösteriliyor (kod: `_compute_selection_pay_after`) — [pos_config.py](https://github.com/odoo/odoo/blob/19.0/addons/pos_self_order/models/pos_config.py). Cybrosys'in Odoo 20 Community kitabı da "Each Order" seçeneğinin Enterprise gerektirdiğini söylüyor — [Cybrosys](https://www.cybrosys.com/odoo/odoo-books/v20-community-edition/point-of-sale-and-restaurant/self-order-and-kiosk/); resmi dokümantasyon sayfasında edisyon ayrımı belirtilmiyor — [Odoo docs 19.0](https://www.odoo.com/documentation/19.0/applications/sales/point_of_sale/extra/self_order.html)
  - Otel tarafı çekirdekte yok; Odoo Apps'te üçüncü taraf ücretli modüller listeleniyor (`pms_pos`, `hotel_room_charge`, `scs_pos_folio`, `wk_hotel_pos_extension`) — [hotel_room_charge](https://apps.odoo.com/apps/modules/19.0/hotel_room_charge), [scs_pos_folio](https://apps.odoo.com/apps/modules/19.0/scs_pos_folio), [wk_hotel_pos_extension](https://apps.odoo.com/apps/modules/18.0/wk_hotel_pos_extension)

- **Enatega (food-delivery-multivendor)** — repo MIT etiketli; 1.444 yıldız; son push 2026-11-11; son 90 günde 8 commit. README açıkça "backend and API are proprietary and can be licensed as part of a paid package" diyor; ürün çok satıcılı teslimat platformu (müşteri/satıcı/kurye uygulamaları), masa QR siparişi değil — [GitHub](https://github.com/enatega/food-delivery-multivendor)

- **OpenSourcePOS** — LICENSE dosyası MIT; 4.551 yıldız; PHP; aktif (son push 2026-12-12, 90 günde 100+ commit) — [GitHub](https://github.com/opensourcepos/opensourcepos), [LICENSE](https://github.com/opensourcepos/opensourcepos/blob/master/LICENSE)

- **NexoPOS** — GPL-3.0; 1.314 yıldız; Laravel + Vue.js + Tailwind; son push 2026-12-10, 90 günde 53 commit — [GitHub](https://github.com/Blair2004/NexoPOS). Restoran işlevi ayrı satılan "Gastro" eklentisinde; bulunan tek fiyat listesi güvenilmez bir üçüncü taraf sitesinde, QR sipariş içerdiği doğrulanamadı — [üçüncü taraf liste](https://digital.mv.unitheme.net/code/php-scripts/add-ons/gastro-restaurant-extension-for-nexopos)

- **Floreant POS** — lisans "MRPL 1.2" (Mozilla Public License 1.1 + atıf şartı); Java masaüstü; GitHub aynası 20 yıldız, son push 2026-12-02; ücretli sürümü ORO POS — [GitHub](https://github.com/floreantpos/floreantpos), [SourceForge](https://sourceforge.net/projects/floreantpos/)

- **uniCenta oPOS** — resmi bir GitHub reposu bulunamadı; GitHub'daki kopyalar 2013-2015'ten kalma (ör. herbiehp/unicenta, GPL-3.0, son push 2015-01-05) — [GitHub](https://github.com/herbiehp/unicenta). Kaynaklar "open source" ile "freemium, topluluğa katılmak için ödeme gerekir" arasında çelişiyor — [LinuxLinks](https://www.linuxlinks.com/unicenta-open-source-point-sale/), [AlternativeTo](https://alternativeto.net/software/floreant-pos)

- **Headless commerce (backend olarak)**
  - **Medusa** — MIT, ancak "Enterprise Edition materials" MIT dışında ve ayrı ticari sözleşmeye tabi; 37.698 yıldız; aktif — [GitHub](https://github.com/medusajs/medusa), [LICENSE](https://github.com/medusajs/medusa/blob/develop/LICENSE)
  - **medusajs/medusa-eats** (restoran/teslimat örnek uygulaması) — MIT; 269 yıldız; son push 2025-09-23 (yaklaşık 15 aydır güncellenmiyor) — [GitHub](https://github.com/medusajs/medusa-eats)
  - **Saleor** — BSD-3-Clause; 23.659 yıldız; Python/GraphQL; aktif — [GitHub](https://github.com/saleor/saleor)
  - **Vendure** — çift lisans: GPLv3 (Community Edition) veya Vendure Commercial License; 8.645 yıldız; repo artık `vendurehq/vendure` — [GitHub](https://github.com/vendurehq/vendure), [LICENSE](https://github.com/vendurehq/vendure/blob/master/LICENSE.md)

#### C. Lisans özeti (ticari satış açısından)

- MIT / Apache-2.0 / BSD (kapalı değişiklik ve yeniden satış serbest): TastyIgniter, FloCafe, openfront-restaurant, sofra (Apache-2.0), AtlasQR, Kasirku, OpenSourcePOS, Medusa çekirdeği, Saleor, Kamra PMS (Apache-2.0) — kaynaklar yukarıdaki repo bağlantıları
- LGPLv3: Odoo Community — [LICENSE](https://github.com/odoo/odoo/blob/19.0/LICENSE)
- AGPL-3.0: satisfecho/pos, orderrestro, URY, TavoloFlow, ByteOrder, OCA modülleri — kaynaklar yukarıdaki repo bağlantıları
- GPL-3.0: NexoPOS, ERPNext, Vendure Community — kaynaklar yukarıdaki repo bağlantıları
- Açık kaynak olmayan / kısıtlı: POSR (PSAL: yeniden satış, SaaS, white-label yasak) — [README](https://github.com/ahmedali5530/restaurant-pos#readme); Enatega (backend kapalı) — [README](https://github.com/enatega/food-delivery-multivendor#readme); Emiroloji/qr-menu (lisans yok) — [GitHub](https://github.com/Emiroloji/qr-menu)

### Inferences
- AGPL-3.0'lı bir projeyi fork edip SaaS olarak satmak, değiştirilmiş kaynak kodun ağ üzerinden kullanan herkese sunulmasını gerektirir; kapalı kaynak "premium" ürün hedefiyle bağdaşmaz. Bu nedenle özellik olarak en yakın dört aday (satisfecho, orderrestro, URY, TavoloFlow) fork tabanı olarak değil, ancak mimari/akış referansı olarak kullanılabilir (kod kopyalamadan).
- satisfecho/pos gereksinim listesine en yakın açık proje gibi görünüyor: multi-tenant, masa token'lı QR menü, WebSocket, KDS, tenant başına gateway ve "immediate payment required" anahtarı zaten var. Eksikleri: Türkçe, iyzico/PayTR, oda/folyo kavramı.
- 2026'da açılan birkaç reponun (orderrestro 4 ayda 217 fork/330 yıldız, FloCafe 7 ayda 117 fork/232 yıldız, Kamra PMS 5 ayda 98 fork/135 yıldız) fork/yıldız oranı alışılmadık derecede yüksek ve sürüm numaraları çok hızlı artıyor (ör. 4 ayda v1.51). Bu, yoğun yapay zekâ destekli geliştirmeye veya yapay etkileşime işaret edebilir; yıldız sayıları olgunluk göstergesi sayılmamalı, kod kalitesi fork öncesi elle denetlenmeli.
- openshiporg'un tek katkıcıyla yaklaşık 25 dikey ürün yayınlaması, her dikeyin derinliğinin sınırlı olabileceğini düşündürür; MIT lisansı caziptir ama "üretimde kanıtlanmış" sayılması için kanıt yok.
- Medusa/Saleor/Vendure'da masa, oturum (açık adisyon), KDS, kurs/ateşleme gibi restoran kavramları yoktur; backend olarak kullanmak sipariş/ödeme/katalog altyapısı kazandırır ama restorana özgü alan modelinin tamamı yine sıfırdan yazılır. "Sonradan öde" (açık hesap) modeli e-ticaretin "checkout'ta öde" varsayımına ters düşer.
- Enatega, Floreant, uniCenta ve OpenSourcePOS bu ürün için pratikte elenir: sırasıyla kapalı backend, Java masaüstü + atıf şartlı lisans, belirsiz/terk edilmiş açık kaynak durumu, perakende odaklı POS.

### Gaps
- Müşteriye dönük mobil arayüz kalitesi hiçbir aday için birinci elden değerlendirilemedi; demolar (satisfecho.de, orderrestro demo, restaurant.openship.org, sofra-demo.onrender.com, app.qiaotavoloflow.it/r/demohotpot) açılıp telefonda test edilmedi. "Premium" algısı için bu test şart.
- OpenSourcePOS'ta QR/self-order özelliği olup olmadığı ve geçmişte bilinen "footer atıf" şartının güncel lisansta sürüp sürmediği kontrol edilmedi.
- "Foodomaa-like" ve "Menufy-like" kategorilerinde açık kaynak bir proje bulunamadı (bildiğim kadarıyla Foodomaa CodeCanyon'da satılan ticari bir script; bu araştırmada doğrulanmadı).
- Reddit / Hacker News üzerinde bu projeleri karşılaştıran güvenilir bir topluluk tartışması aramada çıkmadı.
- NexoPOS Gastro'nun resmi fiyatı, lisansı ve QR sipariş içerip içermediği birincil kaynaktan doğrulanamadı.
- satisfecho/pos ve orderrestro'da modifier/option ve ürün bazlı not desteğinin derinliği README'den net çıkarılamadı (TavoloFlow, sofra, FloCafe, URY için README/kod bunu açıkça belirtiyor).

## 2. Adaylar 2026'da aktif mi? Oda hesabına yazma ve ayarlanabilir ödeme zamanı eklemek ne kadar zor?

### Takeaway
Ciddi adayların çoğu Aralık 2026'da aktif; bayat olanlar medusa-eats, roshanx0/restaurant-ordering-saas, frappe/hospitality ve uniCenta kopyaları. Hiçbir restoran projesinde QR ile sipariş + "oda folyosuna yaz" akışı hazır değil; ödeme zamanı ayarı kısmen satisfecho/pos, URY ve Odoo'da var, ancak "lokasyon tipine göre politika" (masa: hemen/sonda, oda: folyoya) hepsinde yeni geliştirme gerektirir.

### Cited Findings
- Aktif (son push Aralık 2026): TastyIgniter (v4.6.2, 2026-12-12), satisfecho/pos (v2.3.56, 2026-12-12), orderrestro (v1.51.0, 2026-12-12), FloCafe (3.17.5, 2026-12-11), openfront-restaurant (v1.0.0, 2026-12-08), URY (push 2026-12-11), NexoPOS (push 2026-12-10), QloApps (push 2026-12-10), Kamra PMS (push 2026-12-12), Odoo, ERPNext, Medusa, Saleor, Vendure — [TastyIgniter](https://github.com/tastyigniter/TastyIgniter), [satisfecho](https://github.com/satisfecho/pos), [orderrestro](https://github.com/Raktim94/orderrestro), [FloCafe](https://github.com/FreeOpenSourcePOS/FloCafe), [openfront-restaurant](https://github.com/openshiporg/openfront-restaurant), [URY](https://github.com/ury-erp/ury), [NexoPOS](https://github.com/Blair2004/NexoPOS), [QloApps](https://github.com/Qloapps/QloApps), [Kamra](https://github.com/Kamra-PMS/kamra-pms)
- Düşük tempolu: sofra (90 günde 3 commit, release yok), Enatega (90 günde 8 commit), URY (90 günde 18 commit, hâlâ beta) — [sofra](https://github.com/NecmiKural/sofra), [Enatega](https://github.com/enatega/food-delivery-multivendor), [URY](https://github.com/ury-erp/ury)
- Bayat: medusa-eats (son push 2025-09-23), roshanx0/restaurant-ordering-saas (2025-12-07), frappe/hospitality (arşivlenmiş, son push 2023-02-16), GitHub'daki uniCenta kopyaları (2015) — [medusa-eats](https://github.com/medusajs/medusa-eats), [restaurant-ordering-saas](https://github.com/roshanx0/restaurant-ordering-saas), [frappe/hospitality](https://github.com/frappe/hospitality), [herbiehp/unicenta](https://github.com/herbiehp/unicenta)
- Ödeme zamanı için mevcut ayarlar:
  - satisfecho/pos: opsiyonel "immediate payment required"; aksi hâlde personel siparişi nakit/kart ile "ödendi" işaretler — [README](https://github.com/satisfecho/pos#readme)
  - URY: profil bazında "Enable Customer Payment", "Enable Payment Link", "Enable Pay at Counter", "Enable Request Bill", "Allow Add to Running Table" — [kaynak](https://github.com/ury-erp/ury/blob/master/ury/ury/doctype/ury_self_ordering_profile/ury_self_ordering_profile.json)
  - Odoo: POS config başına "pay after: Meal / Each Order"; Community'de "Each Order" Enterprise gerektiriyor olarak etiketli — [pos_config.py](https://github.com/odoo/odoo/blob/19.0/addons/pos_self_order/models/pos_config.py)
  - sofra: mekân başına waiter / bill / ordering / payments toggle'ları; masada bölerek ödeme — [README](https://github.com/NecmiKural/sofra#readme)
  - TavoloFlow: masa siparişinde ödeme kasada; online siparişte kart tutarı bloke edilip personel kabul edince çekiliyor — [README](https://github.com/lorenzoyang/TavoloFlow#readme)
- Oda hesabına yazma:
  - satisfecho/pos reposunda "room" araması yalnızca ilgisiz dosyalar (depo, rezervasyon ajanı) döndürdü; otel odası kavramı görünmüyor — [GitHub code search](https://github.com/satisfecho/pos/search?q=room)
  - orderrestro README'sinde otel/oda/room charge geçmiyor — [README](https://github.com/Raktim94/orderrestro#readme)
  - sofra tanıtım cümlesinde "hotels" geçiyor ama özellik listesinde ve yol haritasında oda/folyo yok — [README](https://github.com/NecmiKural/sofra#readme), [ROADMAP](https://github.com/NecmiKural/sofra/blob/main/ROADMAP.md)
  - Restoran POS'undan oda folyosuna yazmayı hazır sunan tek açık proje Kamra PMS (personel POS'u üzerinden) — [README](https://github.com/Kamra-PMS/kamra-pms#readme)
- iyzico: Odoo Community'de `payment_iyzico` modülü ve orderrestro'da iyzico adaptörü mevcut; PayTR hiçbir adayda bulunmadı — [Odoo addons](https://github.com/odoo/odoo/tree/19.0/addons), [orderrestro code search](https://github.com/Raktim94/orderrestro/search?q=iyzico)

### Inferences
- Ödeme politikası (hemen / masadan kalkarken / oda folyosuna) aslında "lokasyon tipi -> izin verilen ödeme yöntemleri + ödeme zamanı" eşlemesidir. Açık adisyon (tab/session) kavramı olan projelerde (satisfecho, URY, Odoo, TavoloFlow, sofra) "sonda öde" zaten doğal durumdur; "hemen öde" bir anahtarla eklenmiş. Üçüncü seçenek (folyoya yaz) ise her projede yeni bir ödeme yöntemi + oda/konaklama doğrulaması (oda no + soyad/PIN, aktif konaklama kontrolü) + PMS entegrasyonu veya dahili folyo defteri demektir; tahmini orta büyüklükte bir geliştirme, hiçbir adayda hazır değil.
- En az çabayla eklenebileceği yerler: (a) Odoo Community — `pos_self_order` + ayrı bir POS config (oda servisi için) + "room charge" ödeme yöntemi + OCA veya özel otel modülü; LGPL olduğu için eklenti modülleri kapalı tutulabilir, ama Odoo'nun self-order arayüzü ve "Each Order = Enterprise" kısıtı ürünleşmeyi zorlaştırır. (b) Frappe/Kamra — folyo tarafı hazır, misafir QR menüsü yazılmalı. (c) Sıfırdan yazılan özel sistem — politika modeli baştan doğru tasarlanır.
- TastyIgniter'a eklemek en zoru: çekirdek model "online sipariş + checkout'ta ödeme" üzerine kurulu; açık masa hesabı, KDS ve masa QR akışı çekirdekte yok, mevcut eklenti ücretli ve üçüncü taraf.
- Odoo'da iyzico yalnızca online `payment` sağlayıcısı olarak var; self-order akışında `pos_online_payment_self_order` üzerinden kullanılabilir olması muhtemel, ancak "Each Order" (sipariş başına online ödeme) Community'de kısıtlı etiketlendiği için pratikte Enterprise gerekebilir.

### Gaps
- Odoo Community'de "Each Order" seçeneğinin gerçekten teknik olarak engelli mi yoksa yalnızca etiket mi olduğu test edilmedi; resmi doküman edisyon farkını yazmıyor, kod ve Cybrosys kitabı kısıt olduğunu gösteriyor.
- orderrestro kodunda "room charge" araması 8 dosya döndürdü (ör. `orders.service.ts`, `schema.prisma`) ancak şemada oda/folyo modeli görülemedi; eşleşmelerin anlamı doğrulanmadı.
- orderrestro'daki iyzico adaptörünün üretimde çalışıp çalışmadığı (3D Secure, taksit, iade) test edilmedi.
- Geliştirme efor tahminleri (adam/gün) için kaynak yok; yukarıdaki zorluk değerlendirmeleri çıkarımdır.

## 3. Oda folyosu tarafını karşılayabilecek açık kaynak otel PMS sistemleri var mı?

### Takeaway
Evet, ama hiçbiri misafirin QR ile sipariş verip folyoya yazdırdığı akışı hazır sunmuyor. Lisans ve özellik olarak en uygun görünen Kamra PMS (Apache-2.0, Frappe tabanlı, restoran POS'undan folyoya oda ücreti yazma var) çok yeni bir proje; QloApps olgun ama rezervasyon/booking odaklı ve OSL-3.0 lisanslı; Odoo tarafındaki otel modülleri AGPL (OCA) veya ücretli üçüncü taraf.

### Cited Findings
- **Kamra PMS** — Apache-2.0; 135 yıldız, 98 fork, 22 katkıcı; oluşturulma 2026-07-04; "nightly" release 2026-12-11; son 90 günde 100+ commit; Frappe tabanlı (Frappe Cloud / bench kurulumu) — [GitHub](https://github.com/Kamra-PMS/kamra-pms)
  - README: "Restaurant POS with a table map, room charges to the folio, kitchen display and network kitchen printers"; satır bazında vergi oranlı folyolar, bölünmüş/yönlendirilmiş faturalama, ödeme linkleri, depozito — [README](https://github.com/Kamra-PMS/kamra-pms#readme)
  - "560+ REST endpoints, all included"; kanal yöneticileri Channex.io, STAAH, AioSell; ülke paketleri Hindistan, Körfez, Güneydoğu Asya, Almanya, Brezilya vb. (Türkiye listede görünmüyor), diğer ülkeler için düz vergi fallback'i — [README](https://github.com/Kamra-PMS/kamra-pms#readme)
  - Tüm özelliklerin ücretsiz uygulamada olduğunu, ücretli edisyon olmadığını beyan ediyor; gelir modeli kurulum/destek/hosting — [README](https://github.com/Kamra-PMS/kamra-pms#readme)
  - Kodda `guest_portal` araması 0 sonuç; dokümanda servis taleplerinde "QR" kaynağı ("An integration logged a request from a QR code") ve "Room Service" departmanı geçiyor; misafire dönük QR menü/sipariş arayüzü bulunamadı — [operations.md](https://github.com/Kamra-PMS/kamra-pms/blob/main/docs-site/operations.md)
- **QloApps** — çekirdek OSL-3.0, Webkul modülleri kendi lisanslarıyla, diğer modüller AFL-3.0; 14.625 yıldız; PHP (PrestaShop türevi); son release v1.8.0 (2026-11-06), önceki v1.7.0 (2025-07-04); son 90 günde 100+ commit — [GitHub](https://github.com/Qloapps/QloApps), [README](https://github.com/Qloapps/QloApps#readme)
  - Kendini "hotel management and reservation system to take a hotel business online" olarak tanımlıyor — [GitHub](https://github.com/Qloapps/QloApps)
  - Webkul mağazasında ayrı bir "QloApps Point of Sale System (POS)" eklentisi listeleniyor (v1.0.0, yorum yok); restoran siparişini oda folyosuna yazdığına dair doküman bulunamadı — [Webkul Store](https://store.webkul.com/amp/product/view/id/3825/)
  - OSL-3.0 metni — [opensource.org](https://opensource.org/licenses/OSL-3.0)
- **HotelDruid** — AGPL (PureOS paket listesinde AGPL-3.0+, sürüm 3.0.1-1); SourceForge'da barınıyor; ücretli hosted sürümü de var — [SourceForge](https://sourceforge.net/projects/hoteldruid/), [PureOS](https://software.pureos.net/sw/net.digitaldruids.hoteldruid_launcher.desktop), [hoteldruid.com](https://hoteldruid.com/)
- **Odoo otel modülleri**
  - OCA/vertical-hotel — AGPL-3.0; 161 yıldız; son push 2026-11-18 — [GitHub](https://github.com/OCA/vertical-hotel)
  - OCA/pms — AGPL-3.0; 96 yıldız; varsayılan dal 19.0; modüller `pms_base`, `pms_sale`, `pms_account`, `pms_contract`, `pms_website` vb.; modül listesinde POS/folyo köprüsü yok — [GitHub](https://github.com/OCA/pms)
  - POS -> oda folyosu köprüleri Odoo Apps'te üçüncü taraf modüller olarak satılıyor (`hotel_room_charge`, `scs_pos_folio`, `pms_pos`, `wk_hotel_pos_extension`, `infinity_hotel_pos`) — [hotel_room_charge](https://apps.odoo.com/apps/modules/19.0/hotel_room_charge), [pms_pos](https://apps.odoo.com/apps/modules/19.0/pms_pos), [infinity_hotel_pos](https://apps.odoo.com/apps/modules/20.0/infinity_hotel_pos)
- **Frappe hospitality** — frappe/hospitality GPL-3.0, 73 yıldız, arşivlenmiş, son push 2023-02-16 — [GitHub](https://github.com/frappe/hospitality). GitHub'da "hotel pms frappe" aramasındaki diğer sonuçlar 0-3 yıldızlı — [GitHub arama](https://github.com/search?q=hotel+pms+frappe&type=repositories)
- **openfront-hotel** — MIT; 1 yıldız; "Reservations, front desk, housekeeping, folios"; son push 2026-12-12 — [GitHub](https://github.com/openshiporg/openfront-hotel)

### Inferences
- Tek bir kafe + üst kattaki otel için tam bir PMS'i forklamak gereksiz olabilir: ihtiyaç duyulan şey "oda -> aktif konaklama -> folyo satırı" şeklinde ince bir defter ve check-out'ta toplamı gösteren bir ekrandır. Ürünü başka işletmelere satarken ise her otelin kendi PMS'i (Türkiye'de çoğunlukla ticari ürünler) olacağından, kalıcı çözüm dahili mini-folyo + dışa PMS entegrasyon arayüzü (adapter) tasarımıdır; açık kaynak bir PMS'e bağımlı kalmak satışta avantaj sağlamaz.
- Kamra PMS, folyo veri modeli ve "POS'tan odaya yazma" akışı için en iyi referans/entegrasyon hedefi görünüyor (Apache-2.0 olduğundan kod incelemek ve uyarlamak lisans açısından güvenli). Ancak 5 aylık bir proje; Türkiye vergi/e-fatura paketi yok.
- OSL-3.0 (QloApps) ağ üzerinden sunumu da "dağıtım" sayan copyleft bir lisanstır; QloApps'i değiştirip SaaS olarak satmak değişikliklerin kaynak kodunu açmayı gerektirir. API üzerinden ayrı bir sistem olarak entegre olmak bu yükümlülüğü doğurmaz.
- Odoo yolunda otel tarafı ya AGPL (OCA; kapalı ürünle bağdaşmaz) ya da ücretli/kapalı üçüncü taraf modüllere dayanır; ikisi de yeniden satılabilir bir ürün için bağımlılık riski taşır.

### Gaps
- Kamra PMS'in ERPNext'e (GPL-3.0) bağımlı olup olmadığı kontrol edilmedi; bağımlıysa Apache-2.0 beyanına rağmen birleşik dağıtımda GPL etkisi doğabilir.
- Kamra POS'unun misafir tarafından (QR ile) kullanılabilir bir sipariş uç noktası sunup sunmadığı ve oda ücreti yazma API'sinin tam imzası incelenmedi.
- QloApps v1.8.0'ın "service products" / oda servisi kapsamı ve REST API'sinin folyoya harici kalem eklemeye izin verip vermediği doğrulanmadı.
- HotelDruid'in 2026'daki güncel sürümü ve bakım durumu birincil kaynaktan doğrulanamadı.
- Türkiye'deki otellerde yaygın PMS'lerin (ticari) entegrasyon API'leri bu araştırmanın kapsamı dışında kaldı.

## 4. Dürüst değerlendirme: herhangi bir aday premium bir ürünün tabanı olabilir mi, yoksa yalnızca referans mı?

### Takeaway
Bulgulara göre hiçbir aday, kapalı kaynak olarak satılacak premium bir ürünün tabanı olmaya uygun değil: özelliği yeterli olanlar AGPL, lisansı uygun olanlar ya yanlış mimaride (TastyIgniter, FloCafe) ya da olgunlaşmamış tek kişilik projeler. En savunulabilir yol sıfırdan geliştirmek ve birkaç projeyi referans olarak kullanmak; tek ciddi "fork" alternatifi, ERP bağımlılığı kabul edilirse Odoo Community (LGPL) üzerine özel modül yazmaktır.

### Cited Findings
- Özellik kapsamı en geniş QR sipariş projelerinin tamamı AGPL-3.0: satisfecho/pos, orderrestro, URY, TavoloFlow — [satisfecho](https://github.com/satisfecho/pos), [orderrestro](https://github.com/Raktim94/orderrestro), [URY](https://github.com/ury-erp/ury), [TavoloFlow](https://github.com/lorenzoyang/TavoloFlow)
- satisfecho/pos'un sahibi aynı kodu ücretli hosted SaaS olarak satıyor ve self-host alternatifini AGPLv3 olarak konumluyor — [README](https://github.com/satisfecho/pos#readme)
- Serbest lisanslı ve olgun tek restoran projesi TastyIgniter (MIT, 2014'ten beri, 3.905 yıldız), ancak masa QR siparişi yalnızca ücretli üçüncü taraf eklentiyle ve gateway listesinde Türkiye sağlayıcıları yok — [GitHub](https://github.com/tastyigniter/TastyIgniter), [marketplace](https://tastyigniter.com/marketplace/item/avisaas-tableorder), [ti-ext-payregister](https://github.com/tastyigniter/ti-ext-payregister/tree/master/src/Payments)
- FloCafe (MIT) yerel SQLite kullanan Electron masaüstü uygulaması; QR siparişler ayrı bir gateway üzerinden POS "inbox"ına düşüyor — [README](https://github.com/FreeOpenSourcePOS/FloCafe#readme)
- sofra (Apache-2.0) gereksinimlere kavramsal olarak çok yakın (masa QR, ortak sepet, bölerek ödeme, pluggable ödeme katmanı, iyzico yol haritasında, Türkçe README) fakat 1 katkıcı, 1 yıldız, release yok, SQLite, KDS ve roller henüz yok — [README](https://github.com/NecmiKural/sofra#readme), [ROADMAP](https://github.com/NecmiKural/sofra/blob/main/ROADMAP.md)
- openfront-restaurant (MIT) 1 katkıcılı, v1.0.0'ı 2026-12-08'de çıkmış — [GitHub](https://github.com/openshiporg/openfront-restaurant)
- Odoo Community LGPLv3; QR menü + sipariş, restoran POS'u, çok dilli self-order alanları (`self_ordering_default_language_id`, `self_ordering_available_language_ids`) ve `payment_iyzico` aynı repoda — [pos_config.py](https://github.com/odoo/odoo/blob/19.0/addons/pos_self_order/models/pos_config.py), [addons](https://github.com/odoo/odoo/tree/19.0/addons)

### Inferences
- Gereksinim bazında kaba kapsama (README/kod beyanlarına göre; "var" = belgelenmiş, "kısmi" = sınırlı/dolaylı, "yok" = bulunamadı):

| Aday | Lisans | QR -> menü -> sipariş | Modifier / not | Ödeme zamanı ayarı | Oda folyosu | TR gateway | KDS / realtime | TR dil | Multi-tenant |
|---|---|---|---|---|---|---|---|---|---|
| satisfecho/pos | AGPL-3.0 | var | belirsiz | kısmi (immediate anahtarı) | yok | yok | var | yok | var |
| orderrestro | AGPL-3.0 | var (personel kodu ile) | belirsiz | belirsiz | yok | iyzico var | var | yok | çok şube |
| URY | AGPL-3.0 (+ERPNext GPL) | var (kodda) | not var | kısmi (profil toggle'ları) | yok | yok | var | Frappe çevirisi | ERPNext site bazlı |
| TavoloFlow | AGPL-3.0 | var | var | yok (masa: kasada) | yok | yok | var | yok | var (platform admin) |
| sofra | Apache-2.0 | var | var | kısmi (toggle) | yok | yol haritasında | SSE var, KDS yok | var | yok (tek mekân) |
| openfront-restaurant | MIT | belirsiz (storefront var) | var | belirsiz | kardeş repo | yok | var | belirsiz | belirsiz |
| FloCafe | MIT | kısmi (gateway + inbox) | var | kısmi | yok | yok | var (LAN) | var | yok (masaüstü) |
| TastyIgniter | MIT | ücretli eklenti | var | yok | yok | yok | yok (bildirim var) | eklenti ile | çok lokasyon |
| Odoo Community | LGPLv3 | var | var | kısmi (Enterprise kısıtı) | 3. taraf modül | iyzico var | var (Odoo KDS durumu doğrulanmadı) | var | çok şirket / DB bazlı |
| Kamra PMS | Apache-2.0 | yok (personel POS'u) | belirsiz | yok | var | yok | var | belirsiz | çok tesis |

- Öneri sıralaması (çıkarım):
  1. **Sıfırdan geliştir, referans kullan.** Hedef "premium, satılabilir, kapalı kaynak, TR pazarı, oda folyosu + ayarlanabilir ödeme politikası" olduğundan çekirdek farklılaştırıcı özelliklerin hiçbiri hazır değil. Referans olarak: akış/alan modeli için satisfecho/pos ve TavoloFlow (AGPL oldukları için kod kopyalanmamalı, yalnızca davranış incelenmeli), ödeme soyutlaması ve ortak sepet fikri için sofra (Apache-2.0, kod alınabilir), multi-tenant şema/RLS için AtlasQR (MIT), folyo modeli için Kamra PMS (Apache-2.0), self-order ayar tasarımı için Odoo `pos_self_order` (LGPL).
  2. **Odoo Community üzerine modül.** Yalnızca işletmeler zaten ERP/muhasebe de istiyorsa mantıklı; her müşteriye Odoo kurulumu satmak "hafif QR sipariş SaaS'ı" konumlandırmasıyla çelişir ve müşteri arayüzü Odoo'nun self-order arayüzüne bağlı kalır.
  3. **sofra'yı forklamak.** Lisans ve kavram uygun, ama üretim olgunluğu yok; fork edilen kodun büyük kısmı yeniden yazılacağından kazanım sınırlı. Yazarın Türk olması (README.tr.md, iyzico planı) iş birliği ihtimali açısından not edilebilir.
- AGPL adaylarını "önce fork et, sonra yeniden yaz" stratejisi risklidir: türev çalışma AGPL kalır; lisansı değiştirmek için tüm katkıcılardan izin veya ticari lisans gerekir.
- iyzico/PayTR entegrasyonu her senaryoda özel geliştirme olacak; gateway arayüzünü (ön provizyon, 3D Secure, iade, webhook doğrulama) baştan adaptör desenine oturtmak, incelenen projelerin ortak iyi pratiği (TastyIgniter `BasePaymentGateway`, orderrestro adapter registry, sofra `src/lib/payments`).

### Gaps
- "Premium kalite" değerlendirmesi kod kalitesi ve arayüz incelemesi gerektirir; bu araştırmada kod denetimi ve demo testi yapılmadı, değerlendirme README, lisans ve repo metriklerine dayanıyor.
- satisfecho/pos veya orderrestro sahiplerinin ticari (AGPL dışı) lisans verip vermediği bilinmiyor; sorulursa fork seçeneği yeniden değerlendirilebilir.
- Tablodaki "belirsiz" hücreler kaynak kodu okunarak netleştirilmedi.
- Türkiye'ye özgü yasal gereksinimler (ÖKC/yeni nesil yazarkasa entegrasyonu, e-Adisyon, e-Fatura/e-Arşiv) hiçbir adayda bulunmadı ve bu araştırmanın kapsamında ayrıca incelenmedi; sıfırdan geliştirme kararını güçlendiren bir etken olabilir ama doğrulanmalı.
