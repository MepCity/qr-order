# TastyIgniter doğrulama: Rapor A ve Rapor B arasındaki olgusal anlaşmazlıklar (13 Aralık 2026 itibarıyla)

Yöntem notu: Aşağıdaki her bulgu, 13 Aralık 2026'da bizzat açılan sayfaya/API yanıtına dayanır. Marketplace ve docs sayfaları bir özetleyici araçla okundu; bu yüzden "sayfada yazmıyor" ifadeleri "özet çıktısında yoktu" anlamına gelir ve kritik olanlar satın almadan önce gözle teyit edilmelidir. GitHub verileri doğrudan GitHub REST API ve raw dosyalardan alındı (en güvenilir kısım).

Kısa hüküm (ayrıntılar aşağıda): İki rapor da kısmen haklı, ikisi de eksik. Rapor A'nın atıf yaptığı `avisaas-tableorder` gerçek ama üçüncü taraf ve dar kapsamlı bir üründür; Rapor A, 24 Kasım 2026'da duyurulan ve TastyIgniter'ın baş geliştiricisinin yayınladığı ayrı "Dine In" (`igniterlabs-dinein`) uzantısını ve ücretsiz "Kitchen Display" uzantısını görmemiştir. Rapor B'nin Dine-In hakkındaki iddiaları (ortak adisyon, masa taşıma, servis çağrısı, USD 49/yıl, MIT etiketi, masa API'sinde customer token zorunluluğu) birincil kaynaklarla doğrulandı. Ancak Dine-In üç haftalık bir ilk sürümdür, kaynak deposu herkese açık değildir, hesap bölme/kısmi ödeme ve oda hesabına yazma yoktur, iyzico/PayTR yoktur, çekirdek multi-tenant değildir.

## 1. TastyIgniter v4 için hangi "Dine-In" / masa siparişi uzantıları var, kim yayınlıyor, fiyat/lisans/sürüm?

### Takeaway
İki AYRI ürün var: (a) "Dine In" — Igniter Labs (TastyIgniter baş geliştiricisi sampoyigi'nin yayıncı hesabı), USD 49/yıl, v4.1.0, ilk duyuru 24 Kasım 2026; (b) "Table Ordering" — AVi SaaS (NOVA AI CLOUD LTD, üçüncü taraf), USD 49/yıl, v1.3.3, alan adı başına ticari lisans. `avisaas-tableorder` ile "Dine-In" aynı ürün DEĞİLDİR. Eski v3 dönemi `thoughtco-dinein` sayfası artık 404 veriyor.

### Cited Findings
- Marketplace ana sayfasında 27 öğe listeleniyor; masa/dine-in ile ilgili ikisi: "Dine In — $49.00/yr — igniterlabs" ve "Table Ordering (V4) — $49.00/yr — avisaas". Ayrıca: "Kitchen Display — Free — igniterlabs", "DocketPrint — $75.00/yr — igniterlabs", "Star CloudPRNT — $50.00/yr — cupnoodles", "Multi Vendor — $149.00/yr — igniterlabs", "Stripe Terminal — $30.00/yr", "SumUp — $50.00/yr — dineabyte", "APIs for TastyIgniter — Free — igniter". — [TastyIgniter Marketplace](https://tastyigniter.com/marketplace)
- Dine In: yayıncı "Igniter Labs"; fiyat "$49.00/yr"; lisans etiketi MIT (readme: "open-source software licensed under the MIT license"); son sürüm v4.1.0, desteklenen v4.x; gereksinim TastyIgniter v4 + ti-ext-cart v4 + ti-ext-reservation v4; Composer paketi `igniterlabs/ti-ext-dinein`; sayfada 0 yıldız / 0 indirme / 0 inceleme; alan adı veya yeniden dağıtım şartı sayfada yok; "son güncelleme" tarihi sayfada yok. — [Dine In marketplace sayfası](https://tastyigniter.com/marketplace/item/igniterlabs-dinein)
- Dine-In'in forum duyurusu 2026-11-24T18:49Z tarihli ve yazan kullanıcı `sampoyigi` ("Excited to announce Dine-In, a new extension that brings table service to TastyIgniter v4"); kendisi "This is the first release" diyor. Konuda 3 yorum var, son gönderi 2026-11-30. — [Forum konusu 3838 (Flarum API)](https://forum.tastyigniter.com/api/discussions/3838), insan-okur sürümü: [forum.tastyigniter.com/d/3838](https://forum.tastyigniter.com/d/3838-dine-in-table-ordering-running-tabs-and-qr-codes-for-tastyigniter)
- `sampoyigi`, `tastyigniter/core` deposunda 1069 katkıyla açık ara birinci katkıcıdır (ikinci: obinnaelviso 19). Yani Dine-In'i duyuran kişi çekirdeğin baş geliştiricisidir. — [GitHub API: core contributors](https://api.github.com/repos/tastyigniter/core/contributors?per_page=10)
- `igniter-labs/ti-ext-dinein` GitHub deposu herkese açık değil: API "Not Found" döndürüyor (aynı kuruluşun ücretsiz `ti-ext-kitchendisplay` deposu ise açık ve MIT). Packagist'te `igniterlabs/ti-ext-dinein` paketi de yok ("404 not found, no packages here"). — [GitHub API](https://api.github.com/repos/igniter-labs/ti-ext-dinein), [Packagist p2](https://repo.packagist.org/p2/igniterlabs/ti-ext-dinein.json)
- Dine-In kurulumu: Marketplace'ten satın alınır, Composer ile kurulur; ücretli uzantılar için Manage > Updates altında "Carté Key" eklenmesi gerekir; Composer deposu `composer.tastyigniter.com`. — [Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)
- Table Ordering (AVi SaaS): yayıncı "AVi SaaS"; "$49.00/yr"; lisans "Commercial, one licence per website domain"; sürüm v1.3.3; desteklenen TastyIgniter v4.x; gereksinim TastyIgniter 4 + Reservation uzantısı + AviSaaS lisans anahtarı; "son güncelleme" tarihi sayfada yok; uzantı için açık kaynak deposu listelenmiyor (yalnızca ekran görüntüsü deposu). — [Table Ordering marketplace sayfası](https://tastyigniter.com/marketplace/item/avisaas-tableorder)
- Table Ordering forum duyurusu 2026-07-14 tarihli, yazan "Ayman", tek gönderi, yanıt yok. — [Forum konusu 3825 (Flarum API)](https://forum.tastyigniter.com/api/discussions/3825)
- AVi SaaS lisans şartları: "One licence lets you use the product on one website, on one domain. To use it on another website, you need another licence."; ilk ödemeden sonra 14 gün içinde iade; "If a renewal payment fails, the licence does not renew, and updates and support stop." Yeniden dağıtım / SaaS kullanımı bu sayfada ele alınmıyor. Şirket: NOVA AI CLOUD LTD (England & Wales) ticari adı. — [avisaas.com/terms-conditions](https://avisaas.com/terms-conditions), [avisaas.com](https://avisaas.com/)
- Eski v3 "Dine-in / Waiter-service" uzantısının sayfası (`thoughtco-dinein`) hem tastyigniter.com hem api.tastyigniter.com üzerinde HTTP 404 döndürdü. Arama motoru önbelleği bu sayfanın TastyIgniter 3.0.4 gerektirdiğini gösteriyordu (yalnızca arama snippet'i; sayfa açılamadı). — [tastyigniter.com/marketplace/item/thoughtco-dinein](https://tastyigniter.com/marketplace/item/thoughtco-dinein)

### Inferences
- "Igniter Labs", resmi `tastyigniter` GitHub kuruluşundan ayrı bir yayıncı hesabıdır ama aynı baş geliştirici tarafından işletiliyor görünüyor; pratikte "birinci taraf ücretli uzantı" sayılabilir. Bu, forum duyurusunun yazarı + katkıcı listesinden çıkarımdır; "Igniter Labs = TastyIgniter ekibi" diyen bir sayfa açılmadı.
- Rapor A muhtemelen Dine-In yayınlanmadan (24 Kasım 2026) önce yazıldı veya yalnızca AVi SaaS ürününü buldu; "masa QR siparişi yalnızca ücretli üçüncü taraf uzantıyla var" cümlesi bugün itibarıyla yanlış (ücretli olduğu doğru, "yalnızca üçüncü taraf" yanlış).
- Rapor B'nin "USD 49/yıl + MIT etiketi" gözlemi doğru. Ancak MIT etiketli ama kaynak deposu kapalı, yıllık abonelikle ve Carté Key ile dağıtılan bir paket söz konusu. Metin gerçekten MIT ise, lisans yasal olarak kopyalama/değiştirme/yeniden dağıtıma ve birden çok sitede kullanıma izin verir; fakat güncellemelere erişim abonelik ve anahtarla sınırlıdır.

### Gaps
- Dine-In paketindeki LICENSE.md metni görülemedi (depo kapalı). MIT olduğu yalnızca marketplace readme beyanına dayanıyor; paketin içindeki dosya satın alınmadan doğrulanamaz.
- TastyIgniter'ın ücretli marketplace öğeleri için genel lisans/kullanım şartları (site başına mı, çoklu müşteri sitesi/SaaS serbest mi, abonelik bitince ne olur) bulunamadı: `tastyigniter.com/licence/`, `/policies/marketplace-licence`, `/support/articles/licensing-faqs` adreslerinin üçü de 404 verdi. Docs altbilgisinde "Licensing FAQs" bağlantısı var ama doğru URL'si açılamadı. SaaS/çoklu müşteri kullanımı için satıcıdan yazılı teyit alınmalı.
- Her iki uzantı için de "son güncelleme tarihi" marketplace sayfalarında yok. Dine-In v4.1.0'ın tarihi bilinmiyor (24 Kasım ilk sürüm ile 13 Aralık arasında olmalı).
- AVi SaaS'ın tam "Terms of Service" belgesi (yeniden dağıtım/SaaS maddeleri) açılmadı; `avisaas.com/licence-terms` 404.

## 2. Dine-In / Table Ordering uzantıları belgelerine göre tam olarak ne yapıyor?

### Takeaway
Igniter Labs Dine-In, ürün bağlamındaki masa tarafı gereksinimlerin çoğunu belgelerinde açıkça karşılıyor: masa başına QR, tek açık adisyon, birden çok telefonun aynı adisyona eklemesi, turlar (rounds), "Pay later" ayarı, garson/hesap çağrısı, adisyon taşıma/birleştirme. Belgelerde hesap bölme/kısmi ödeme ve oda hesabı YOK. AVi SaaS Table Ordering ise yalnızca QR ile masa seçimi + garson/hesap çağrısı + sahte sipariş önleme sunuyor; açık adisyon içermiyor.

### Cited Findings
Igniter Labs Dine-In (kaynak, aksi belirtilmedikçe: [Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)):
- Masa başına QR: QR kodları Restaurant > Dining Areas altında alan bazında üretilir/yenilenir/indirilir; yenilemek "invalidates the previous QR"; tarama `GET /dine-in/{token}` ile menüyü o masa seçili olarak açar. Alan başına menü kategorisi kısıtı konabilir.
- Açık adisyon ve turlar: bir tab "one bill for a seating"; ilk dine-in siparişi adisyonu açar, o masadan sonraki turlar aynı siparişe eklenir.
- Ortak adisyon (birden çok telefon): aynı masanın QR'ını tarayan veya aynı rezervasyon bağlantısını açan misafirler adisyonu paylaşır; turlar farklı hesaplarla giriş yapılmış olsa da tek hesaba eklenir ("even when they are signed in to different accounts"); hesap, adisyonu açan misafirde kalır. Kısıt: "A guest who picks a table at checkout without scanning cannot join another party's tab."
- Şimdi öde / sonra öde: lokasyon ayarı "Pay later" açıkken `send-order` bileşeni onay düğmesinin yerine geçer ve "Send to kitchen" ile "Pay now" sunar. Ayar lokasyon başınadır (Manage > Locations > Settings > General > Dine-In settings). Diğer ayarlar: Enable Dine-In, Minimum Order Amount, Cancellation Timeout, QR scan lock, Service charge (%), Service charge guest threshold, Turn time (minutes).
- Garson çağırma / hesap isteme: `table-requests` bileşeni; forum duyurusuna göre misafir "call a waiter, ask for water or request the bill" yapabilir. — [Forum 3838](https://forum.tastyigniter.com/api/discussions/3838)
- Masa taşıma / birleştirme: admin'de adisyon için mark paid, close, move, merge, held course'u serbest bırakma eylemleri; taşımada misafirler adisyonu izler; birleştirmede diğer adisyonun satırları ve misafirleri bu adisyona geçer; "A paid bill cannot be merged."
- Kurslar (courses): her tur "now" / "with mains" / "hold" olarak gönderilebilir.
- Rezervasyondan sipariş: masası olan onaylı rezervasyon, saatinden 30 dakika öncesinden itibaren sipariş başlatabilir.
- Tema entegrasyonu Livewire bileşenleriyle elle yapılır (table-selector, order-type-lock, send-order, table-requests, tab-status, reserve-and-order; Blade: order-table). "without it [table-selector], customers have no way to select a table and dine-in orders cannot be placed."
- Webhook olayları: `dinein_tab` (opened, moved, merged, bill_requested, closed), `dinein_request` (created, acknowledged), `dinein_round` (sent), `dinein_course` (released).
- Hesap bölme (split bill) ve kısmi ödeme: belgelerde hiç geçmiyor; tersine "A table shares one bill" deniyor.
- Mutfak ekranı: Dine-In'in kendi mutfak bölümü yok; yalnızca "Send to kitchen" eylemi var. Mutfak ekranı ayrı, ücretsiz "Kitchen Display" uzantısıdır (Igniter Labs, MIT, v4.0.3, v4.x): gerçek zamanlı sipariş gösterimi (event broadcasting), özelleştirilebilir Kanban sütunları (New, Preparing, Ready, Completed, On Hold), tek tıkla durum güncelleme, lokasyon/durum/sipariş türü/menü kategorisine göre filtre. — [Kitchen Display marketplace sayfası](https://tastyigniter.com/marketplace/item/igniterlabs-kitchendisplay); depo açık, son push 2026-11-22: [GitHub API](https://api.github.com/repos/igniter-labs/ti-ext-kitchendisplay)
- Yazdırma: ayrı ücretli uzantılar (DocketPrint $75/yıl, Star CloudPRNT $50/yıl). — [Marketplace](https://tastyigniter.com/marketplace)

AVi SaaS Table Ordering (kaynaklar: [marketplace sayfası](https://tastyigniter.com/marketplace/item/avisaas-tableorder), [forum 3825](https://forum.tastyigniter.com/api/discussions/3825)):
- QR taraması masayı oturuma kaydeder, sipariş türünü table-order'a çevirir ve menüye yönlendirir; isteğe bağlı onay sayfası; masa kilidi.
- "Call a Waiter" ve "Request the Check" düğmeleri; istekler lokasyon, masa, alan, IP, tür ve durumla saklanır; personel bildirimleri işlem yapılana kadar kalır.
- Sahte sipariş önleme: GPS mesafe kontrolü (satıcının kendi notu: tarayıcı konumu nedeniyle %100 doğru değil), garson onayı, 4 haneli masa kodu (dakikada dönen veya elle).
- Lokasyon başına ayarlar. Açık adisyon, turlar, sonra öde, hesap bölme, masa taşıma, mutfak ekranı: ne marketplace sayfasında ne forum gönderisinde geçiyor.

### Inferences
- Rapor B'nin "ortak adisyon, masa transferi, servis çağrısı" iddiası Dine-In docs ile birebir doğrulanıyor.
- Rapor A'nın "çekirdekte açık adisyon ve mutfak ekranı yok" iddiası dar anlamda doğru (ikisi de çekirdekte değil), ama ikisi de aynı geliştiricinin uzantılarıyla mevcut; mutfak ekranı ücretsiz. "Elendi" hükmünün dayanağı bu yüzden zayıflıyor.
- Mutfak/bar ayrımı: Kitchen Display menü kategorisine göre filtrelenebildiği için bar ve mutfak için iki ayrı ekran kurulabilir gibi görünüyor; ancak satır bazında (aynı siparişteki içecek bara, yemek mutfağa) yönlendirme yaptığı belgede yazmıyor; test edilmeli.
- "Pay later" ile açılan adisyonun sonunda misafirin telefondan online ödemesi "Pay now" düğmesiyle mümkün görünüyor (forum: "Pay now settles it whenever the table is ready"), ama adisyonu açmayan ikinci bir misafirin ödeyip ödeyemeyeceği belgede net değil.

### Gaps
- Dine-In'de bahşiş, hesap bölme, kişi başı ödeme, kısmi ödeme davranışı belgelenmemiş; yok kabul edilmeli.
- "Pay later"ın lokasyon başına tek ayar olduğu açık; "önce öde / sonra öde / odaya yaz" üçlüsünün üçüncüsü (odaya yazma) hiçbir yerde yok.
- Dine-In'in gerçek davranışı (iki anonim telefonla ortak adisyon) canlı denenmedi; yalnızca belgeler okundu. Rapor B'nin önerdiği iki telefon testi hâlâ gerekli.

## 3. Misafir (hesapsız) sipariş: çekirdek izin veriyor mu? Masa/dine-in API'si kimlik doğrulama istiyor mu?

### Takeaway
Standart web (Livewire) akışında hesapsız sipariş çekirdek ayarıyla destekleniyor. Buna karşılık hem genel sipariş API'si hem de Dine-In'in misafir tarafı masa API'si kimliği doğrulanmış customer token istiyor; yani headless bir istemci, mevcut API ile anonim misafire sipariş verdiremez. Rapor B'nin bu noktadaki ayrımı doğru.

### Cited Findings
- Web akışı: lokasyon düzeyinde "Enable guest order" (Manage > Locations > lokasyon ayarları > General > Checkout settings) ve genel düzeyde "Allow guest orders" (Manage > Settings > Order; "Can be overridden by location settings"). Sipariş alanlarında e-posta "is only required if the customer is a guest". — [Cart extension docs](https://tastyigniter.com/docs/extensions/cart)
- Sipariş notu ve ürün notu: sipariş için `comment` özniteliği; sepet satırı için `comment` anahtarı (örnek: 'Extra ketchup'), otomasyon olaylarında `menu_comment`. — [Cart extension docs](https://tastyigniter.com/docs/extensions/cart)
- API kimlik doğrulama: Laravel Sanctum; token `POST /api/token` ile e-posta + parola + device_name verilerek alınır; `is_admin` 1 = personel, 0 = müşteri; "Customer tokens can only be issued with customer-scoped abilities." — [API extension docs](https://tastyigniter.com/docs/extensions/api)
- Kod düzeyinde varsayılan yetkilendirme (ti-ext-api 4.x, `src/Extension.php`): `menus` => 'index:all', 'show:all' (herkese açık okuma); `categories` => 'show:all'; `locations` => 'index:all'; `orders` => 'index:users:users', 'show:users:users', 'store:users:users', 'update:admin:admin', 'destroy:admin:admin'. Yani sipariş oluşturma (`store`) oturum açmış kullanıcı (personel veya müşteri) gerektirir; anonim değil. — [ti-ext-api Extension.php (raw)](https://raw.githubusercontent.com/tastyigniter/ti-ext-api/4.x/src/Extension.php)
- `Orders` API denetleyicisi `requiredAbilities = ['orders:*']` ister; müşteri token'ıyla oluşturulan siparişte fiyatlar sunucuda menüden yeniden hesaplanır; sipariş durumu ve ödeme durumu (`processed`) yalnızca personel tarafından ayarlanabilir ("Order status and payment state are staff actions"). API'de sepet/checkout/ödeme başlatma uç noktası yok; `totals` hesaplama eylemi var. — [ti-ext-api Orders.php (raw)](https://raw.githubusercontent.com/tastyigniter/ti-ext-api/4.x/src/ApiResources/Orders.php)
- Dine-In API: `/api/dinein_tables/{code}` (misafir uygulamaları için: retrieve, rounds, requests) — "Requires a customer token"; "Staff tokens are refused"; masa QR token'ıyla tanımlanır ve "anyone who presents the code can read the bill open at that table". `/api/dinein_tabs` ve `/api/dinein_requests` personel token'ı + Admin.Orders ister; "Customer tokens are refused." — [Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)
- Çelişki notu: 30 Kasım 2026'da geliştirici forumda "There aren't any API endpoints exposed in this initial release yet" yazmış; bugünkü docs ise üç API kaynağını belgeliyor. — [Forum 3838](https://forum.tastyigniter.com/api/discussions/3838); karşılaştır [Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)

### Inferences
- API uç noktaları büyük olasılıkla 30 Kasım'dan sonra (v4.1.0 ile) eklendi; yani Dine-In API'si en fazla iki haftalık.
- Hesapsız misafir + özel (headless) arayüz kombinasyonu bugün kutudan çıkmıyor. Seçenekler: (i) arayüzü TastyIgniter teması olarak (Blade + Livewire) yazıp web misafir akışını kullanmak; (ii) her QR oturumu için arka planda anonim/geçici customer hesabı ve token üreten özel bir uç nokta yazmak; (iii) kendi API uzantısını yazmak. Üçü de ek geliştirme demek.
- Web (Livewire) dine-in akışının misafir ayarıyla çalışıp çalışmadığı Dine-In docs'ta açıkça yazmıyor; "farklı hesaplarla giriş yapmış olsalar bile" ifadesi hesabın zorunlu olmadığını ima ediyor ama kanıtlamıyor.

### Gaps
- Dine-In web akışının "Enable guest order" açıkken tamamen anonim çalıştığını söyleyen açık bir cümle bulunamadı; canlı test gerekir.
- Customer token'ın misafir için nasıl elde edileceği Dine-In docs'ta açıklanmıyor.

## 4. Ödeme: yeni gateway (iyzico/PayTR) eklemek ne kadar zor? Mevcut uzantı var mı? Açık/ödenmemiş sipariş ve kısmi ödeme?

### Takeaway
Yeni gateway eklemek belgelenmiş, standart bir uzantı işidir (BasePaymentGateway alt sınıfı + webhook/dönüş uç noktaları). iyzico veya PayTR için hazır TastyIgniter uzantısı bulunamadı; Rapor A'nın bu iddiası doğru. Sipariş modeli tek bir `processed` boolean'ı ve ödeme logları taşır; kısmi ödeme/bölünmüş tahsilat için yerleşik bir yapı görülmedi.

### Cited Findings
- Resmi payregister deposunun listelediği gateway'ler: "Cash On Delivery, Authorize Net AIM, PayPal Express, Stripe, Mollie, and Square"; iyzico ve PayTR geçmiyor; lisans MIT. — [github.com/tastyigniter/ti-ext-payregister](https://github.com/tastyigniter/ti-ext-payregister)
- Yeni gateway ekleme: sınıf "should extend the `Igniter\PayRegister\Classes\BasePaymentGateway` class", `defineFieldsConfig` ve `processPaymentForm` uygulanır; uzantı sınıfında `registerPaymentGateways` ile kaydedilir; site dışı yönlendirme için `processPaymentForm`'dan redirect döndürülür; `registerEntryPoints` dönüş URL'si ve webhook işleyicilerini eşler; `logPaymentAttempt` ile denemeler loglanır; iade için `WithPaymentRefund` trait'i (tam veya kısmi iade tutarı); ayrıca `WithPaymentProfile`, `WithAuthorizedPayment` (ön provizyon), `completesPaymentOnClient`. — [PayRegister docs](https://tastyigniter.com/docs/extensions/payregister)
- Marketplace'te iyzico/PayTR yok; üçüncü taraf ödeme uzantısı örnekleri: SumUp (dineabyte, $50/yıl), Stripe Terminal (igniterlabs, $30/yıl). — [Marketplace](https://tastyigniter.com/marketplace)
- GitHub depo aramasında "tastyigniter iyzico" ve "tastyigniter paytr" için 0 sonuç; Packagist aramasında "iyzico tastyigniter" için 0 sonuç, "ti-ext paytr" yalnızca resmi payregister paketini döndürdü. — [GitHub arama: iyzico](https://api.github.com/search/repositories?q=tastyigniter+iyzico), [GitHub arama: paytr](https://api.github.com/search/repositories?q=tastyigniter+paytr), [Packagist arama](https://packagist.org/search.json?q=iyzico+tastyigniter)
- Sipariş modeli (ti-ext-cart 4.x `Order.php`): `processed` boolean alanı, `payment` (ödeme yöntemi kodu), `payment_logs` ilişkisi; `markAsPaymentProcessed()` satırı kilitleyerek bayrağı bir kez true yapar; `isPaymentProcessed()` = `processed && !empty(status_id)`. Ödenen tutar / kalan bakiye gibi bir alan bu listede görünmüyor. — [ti-ext-cart Order.php (raw)](https://raw.githubusercontent.com/tastyigniter/ti-ext-cart/4.x/src/Models/Order.php)
- Dine-In, "Pay later" ile ödenmemiş açık adisyonu ve personelin "mark the tab paid" eylemini ekliyor; API'de `paid` "marks the bill's payment as processed". — [Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)

### Inferences
- iyzico (checkout form / 3DS yönlendirme + callback) ve PayTR (iFrame + bildirim URL'si) entegrasyonları `processPaymentForm` + `registerEntryPoints` kalıbına doğal olarak oturur. Deneyimli bir Laravel geliştiricisi için gateway başına kabaca birkaç günlük iş tahmini makul; bu benim tahminimdir, kaynakta süre verilmiyor.
- Ödenmemiş açık sipariş = `processed = false` olan sipariş; Dine-In bunu adisyon olarak kullanıyor. Ancak tek boolean olduğu için "adisyonun bir kısmı ödendi" durumu modelde temsil edilemiyor; hesap bölme veya kişi başı ödeme için veri modeli genişletmesi gerekir.
- "Ödeme zamanlaması lokasyon başına ayarlanabilir" gereksiniminin iki seçeneği (hemen öde / çıkarken öde) Dine-In'in lokasyon başına "Pay later" ayarıyla karşılanıyor; üçüncüsü (odaya yaz) özel bir "ödeme yöntemi" uzantısı olarak yazılabilir (Cash On Delivery benzeri, çevrimdışı tahsilat), ama oda doğrulama ve folyo mantığı tamamen özel iş olur.

### Gaps
- GitHub kod araması (kimlik doğrulama gerektirdiği için) yapılamadı; yalnızca depo adı/açıklaması arandı. Adında "tastyigniter" geçmeyen, özel veya yayınlanmamış bir iyzico/PayTR entegrasyonu var olabilir; herkese açık bir tane bulunamadı.
- Discord içerikleri incelenemedi.
- Order tablosunun tam şeması (migration) okunmadı; kısmi ödeme alanının olmadığı sonucu model dosyasındaki grep çıktısına dayanıyor.

## 5. Mimari uyum: multi-tenant mı? Tema yığını? Headless frontend? Bakım sağlığı?

### Takeaway
Çekirdek multi-tenant değil, tek işletme altında çok lokasyonludur; "çok işletme" yalnızca ücretli Multi Vendor uzantısıyla (USD 149/yıl) ve tek sitede pazar yeri modeliyle geliyor: işletme başına ayrı alan adı/tema belgelenmemiş. Tema yığını Blade + Livewire 3 + Bootstrap 5'tir (Tailwind değil). Resmi API var ama anonim sipariş/sepet/ödeme uç noktaları yok. Proje çok aktif, fakat fiilen tek geliştiriciye bağlı.

### Cited Findings
- Çekirdek deposu konu etiketleri "multiple-restaurant", "multiplelocations"; README'de multi-tenant geçmiyor; yığın Laravel + Bootstrap 5; PHP 8.3–8.5; lisans MIT; 3.9k yıldız, 1.2k fork. — [github.com/tastyigniter/TastyIgniter](https://github.com/tastyigniter/TastyIgniter)
- `tastyigniter/core` composer gereksinimleri: `php ^8.3`, `laravel/framework ^12.0 | ^13.0`, `laravel/sanctum ^4.0`, `livewire/livewire ^v3.0.0`. — [core composer.json (raw)](https://raw.githubusercontent.com/tastyigniter/core/4.x/composer.json)
- Orange tema: "Free Modern, Responsive and Clean TastyIgniter Theme based on Livewire and Bootstrap"; bağımlılıklar `livewire/livewire ^v3.7`, `bootstrap ^5.1.3`, Laravel Mix + Sass; Tailwind yok. — [ti-theme-orange composer.json](https://raw.githubusercontent.com/tastyigniter/ti-theme-orange/4.x/composer.json), [package.json](https://raw.githubusercontent.com/tastyigniter/ti-theme-orange/4.x/package.json)
- Multi Vendor: "allows you to create a marketplace where multiple vendors can sell their menu items"; her vendor kendi menü, lokasyon, personel, sipariş ve rezervasyonlarını yönetir; vendor personeli aynı admin panele "Multi Vendor Owners/Admins" rolleriyle girer; API token'ı "only reaches that vendor's data"; "Allow vendors to configure their own payment preferences" ayarı var; kayıt tek sitede `/vendor/register`; tema site genelinde, vendor başına yalnızca marka renkleri; ayrı veritabanı veya vendor başına alan adı/alt alan adı belgelenmemiş. Sürüm v4.2.1, $149.00/yr, MIT etiketi. — [Multi Vendor docs](https://tastyigniter.com/docs/extensions/multivendor), [Multi Vendor marketplace sayfası](https://tastyigniter.com/marketplace/item/igniterlabs-multivendor)
- Resmi API (ti-ext-api, ücretsiz) kaynakları (4.x kaynak ağacı): Addresses, AppSettings, Categories, Currencies, Customers, DiningTables, LocationSettings, Locations, MenuItemOptions, MenuOptions, Menus, Notifications, Orders, Reservations, Reviews, Status, Stocks, Users. Sepet/checkout/ödeme kaynağı yok. — [ti-ext-api ağaç (GitHub API)](https://api.github.com/repos/tastyigniter/ti-ext-api/git/trees/4.x?recursive=1)
- Sürümler: TastyIgniter v4.6.2 (2026-12-12), v4.6.1 (2026-11-30), v4.6.0 (2026-11-25); ti-ext-api v4.6.3 (2026-12-12). — [GitHub API: releases](https://api.github.com/repos/tastyigniter/TastyIgniter/releases?per_page=3), [ti-ext-api releases](https://api.github.com/repos/tastyigniter/ti-ext-api/releases?per_page=3)
- Son push tarihleri (hepsi 2026-12-12): TastyIgniter, core, ti-ext-api, ti-ext-payregister, ti-ext-cart (son etiket v4.9.0), ti-ext-local (v4.4.3), ti-ext-reservation (v4.3.0), ti-theme-orange (v4.6.0). — [GitHub API: tastyigniter/core](https://api.github.com/repos/tastyigniter/core) (diğer depolar aynı uç nokta kalıbıyla sorgulandı)
- Commit etkinliği: `core` deposunda 2026-01-01 sonrası sorgunun döndürdüğü en yeni 100 commit'in tamamı Temmuz–Aralık 2026 aralığında (Ağu 25, Eyl 14, Eki 7, Kas 44, Ara 8, Tem 2); yazar dağılımı: sampoyigi/Sam Poyigi 95, iamnothardcoded 3, diverds1992 1, Obinna Elvis Okechukwu 1. — [GitHub API: core commits](https://api.github.com/repos/tastyigniter/core/commits?since=2026-01-01T00:00:00Z&per_page=100)
- Tüm zamanlar katkıcıları (core): sampoyigi 1069, obinnaelviso 19, iamnothardcoded 4, diğerleri 1'er. — [GitHub API: contributors](https://api.github.com/repos/tastyigniter/core/contributors?per_page=10)
- Issue eğilimi (ana depo): 2026'da açılan issue 39; 2026'da kapatılan 51; şu an açık 1 (12 Aralık 2026'da açılmış). — [GitHub arama API](https://api.github.com/search/issues?q=repo:tastyigniter/TastyIgniter+type:issue+state:open)

### Inferences
- Bakım sağlığı sürüm ve issue ölçütleriyle çok iyi; ama son 100 commit'in ~%95'i tek kişiden. "Aktif bakımcı sayısı" fiilen 1'dir (bus factor 1). Bu, hem çekirdek hem ücretli Dine-In/Multi Vendor için aynı kişiye bağımlılık demek.
- Sayfalama nedeniyle yalnızca en yeni 100 commit sayıldı; Ocak–Haziran 2026 etkinliği bu örnekte görünmüyor (100'den fazla commit olduğu için), yani 2026 toplamı 100'ün üzerinde.
- "Başka işletmelere SaaS olarak satış" hedefi için iki yol var ve ikisi de tam oturmuyor: (i) müşteri başına ayrı kurulum (gerçek veri yalıtımı, ama operasyon yükü ve AVi SaaS gibi alan adı başına lisanslarda maliyet); (ii) Multi Vendor (tek site, uygulama düzeyinde kapsamlama, işletme başına ayrı alan adı/tema belgelenmemiş). Beyaz etiketli, işletme başına markalı QR deneyimi için (i) daha gerçekçi.
- "Çok yüksek kaliteli özel mobil arayüz" Bootstrap/Livewire temasının üzerine yazılabilir (özel tema, Blade + Livewire), ama Next.js gibi tam headless bir istemci, anonim misafir akışı ve ödeme başlatma için eksik API uç noktalarını kendiniz yazmanızı gerektirir.

### Gaps
- Aylık commit dökümü yalnızca `core` deposu ve en yeni 100 commit için alındı; uzantı depoları ayrı ayrı sayılmadı.
- Multi Vendor'un veri yalıtımının tek veritabanı + kapsam olduğu belgelerde açıkça yazmıyor; ayrı veritabanı da yazmıyor. Kaynak kodu kapalı olduğundan doğrulanamadı.
- Rapor B'nin "yeni sipariş türleri uzantıyla tanımlanabilir" iddiası için çekirdek docs sayfası ayrıca açılmadı; dolaylı kanıt, Dine-In ve AVi SaaS uzantılarının her ikisinin de yeni sipariş türü eklemesidir.

## 6. Otel / odaya yazma uzantısı veya PMS entegrasyonu var mı?

### Takeaway
Bulunamadı. Marketplace'te, GitHub'da ve Dine-In belgelerinde otel, oda, folyo veya PMS ile ilgili hiçbir şey yok.

### Cited Findings
- Marketplace'in 27 öğelik listesinde otel, oda, PMS ile ilgili uzantı yok. — [Marketplace](https://tastyigniter.com/marketplace)
- GitHub depo aramasında "tastyigniter hotel" sonuç döndürmedi. — [GitHub arama](https://api.github.com/search/repositories?q=tastyigniter+hotel)
- Dine-In belgelerinde oda/otel/room-charge geçmiyor; masalar Reservation uzantısının "Dining Areas / tables" yapısından geliyor. — [Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)
- Entegrasyon için genel araçlar mevcut: ücretsiz Webhooks uzantısı (igniterlabs) ve Dine-In webhook olayları. — [Marketplace](https://tastyigniter.com/marketplace), [Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)

### Inferences
- Otel odaları teknik olarak ayrı bir "Dining Area" (ör. "Odalar") ve her oda bir "masa" olarak modellenip oda başına QR üretilebilir; alan başına menü kısıtı da oda servisi menüsü için kullanılabilir. Ancak "odaya yaz" ödeme yöntemi, misafirin o odada kaldığının doğrulanması, check-out'ta toplu tahsilat ve PMS'e aktarım tamamen özel geliştirmedir.
- "GitHub hotel araması" yanıtında toplam sayı alanı boş döndü (muhtemelen hız sınırı); sonuç "0 kesin" değil "sonuç görülmedi" olarak okunmalı.

### Gaps
- Forum içinde "hotel / room service" araması yapılmadı (forum arayüzü araçla yüklenemedi, yalnızca belirli konular API ile okundu).
- Discord taranamadı.

## 7. Dürüst değerlendirme: TastyIgniter + Dine-In gerekli işin ne kadarını karşılar, riskler neler? (BU BÖLÜM TAMAMEN ÇIKARIMDIR)

### Takeaway
ÇIKARIM: TastyIgniter + Dine-In + Kitchen Display, kafe tarafındaki arka uç işlevlerinin büyük kısmını (kabaca yarısından fazlasını) hazır veriyor; ama ürünü farklılaştıran parçalar (özel mobil arayüz, anonim headless akış, iyzico/PayTR, odaya yazma, hesap bölme, gerçek SaaS çok kiracılılık) hazır değil. Toplam ürün işinin kabaca %35–50'sini karşılar; "elendi" de "ilk aday" da fazla kesin hükümler.

### Cited Findings
- Bu bölümde yeni olgu yok; dayanaklar 1–6. bölümlerde kaynaklarıyla verilmiştir. Özet dayanaklar: Dine-In ilk sürümü 24 Kasım 2026 ([forum 3838](https://forum.tastyigniter.com/api/discussions/3838)); hesap bölme belgelenmemiş ve masa API'si customer token istiyor ([Dine-In docs](https://tastyigniter.com/docs/extensions/dinein)); sipariş oluşturma API'si 'store:users:users' ([ti-ext-api Extension.php](https://raw.githubusercontent.com/tastyigniter/ti-ext-api/4.x/src/Extension.php)); iyzico/PayTR yok ([payregister](https://github.com/tastyigniter/ti-ext-payregister)); commit'lerin ~%95'i tek yazardan ([core commits](https://api.github.com/repos/tastyigniter/core/commits?since=2026-01-01T00:00:00Z&per_page=100)).

### Inferences
Gereksinim bazında kapsama tahmini (benim yargım, ölçüm değil):

| Gereksinim | Durum | Not |
|---|---|---|
| Masa başına QR, menü, sepet, seçenekler | Hazır | Dine-In + çekirdek |
| Hesapsız/uygulamasız sipariş (web) | Büyük olasılıkla hazır | Çekirdek misafir ayarı var; Dine-In ile birlikte test edilmeli |
| Ürün notu + sipariş notu | Hazır | Çekirdek cart |
| Açık adisyon, turlar, ortak adisyon | Hazır | Dine-In; 3 haftalık ilk sürüm |
| Hemen öde / çıkarken öde (lokasyon başına) | Hazır | "Pay later" ayarı |
| Odaya yaz | Yok | Özel ödeme yöntemi + oda doğrulama + folyo |
| Garson/hesap çağrısı, masa taşıma/birleştirme | Hazır | Dine-In |
| Mutfak/bar ekranı | Kısmen | Ücretsiz Kitchen Display; istasyon bazlı satır yönlendirme belirsiz |
| iyzico / PayTR | Yok | Belgelenmiş gateway API'siyle yazılır |
| Hesap bölme / kısmi ödeme | Yok | Veri modeli tek `processed` bayrağı |
| Otel odaları için QR | Dolaylı | Odaları "masa" olarak modelleme hilesi |
| Çok kiracılı SaaS | Yok (çekirdek) | Müşteri başına kurulum veya Multi Vendor |
| Çok yüksek kaliteli özel mobil arayüz | Yok | Özel Livewire tema veya headless + özel API |

- Kapsama payı: arka uç iş mantığı (menü, sipariş, adisyon, admin, mutfak ekranı, roller, lokasyonlar) açısından belki %60–70; ama bu ürünün asıl emeği ve değeri özel arayüz, Türk ödeme sağlayıcıları, otel akışı ve SaaS katmanında olduğu için toplam işin %35–50'si daha gerçekçi. Aralık geniş çünkü Dine-In canlı denenmedi.
- Başlıca riskler (TastyIgniter üzerine kurmak):
  1. Olgunluk: Dine-In üç haftalık, 0 inceleme/0 indirme gösteriyor, API'si daha da yeni. Üretimde kanıtlanmamış.
  2. Tek kişiye bağımlılık: çekirdek ve ücretli uzantılar fiilen tek geliştiricinin.
  3. Kapalı kaynak deposu + abonelik: Dine-In "MIT" etiketli ama depo kapalı; lisans metni ve SaaS/çoklu müşteri kullanım koşulları doğrulanamadı. SaaS olarak yeniden satış planı için yazılı teyit şart.
  4. Arayüz kısıtı: En az sürtünmeli yol Livewire + Blade temasıdır; "çok yüksek kaliteli" uygulama benzeri mobil deneyim Livewire ile mümkün ama gidiş-dönüşlü yapısı nedeniyle Next.js/React kadar akıcı olmayabilir. Headless seçilirse anonim oturum, sepet, tur gönderme ve ödeme başlatma uç noktalarını kendiniz yazarsınız; hazır gelen değerin önemli kısmı (Livewire bileşenleri) boşa gider.
  5. Veri modeli sınırları: hesap bölme, kişi başı ödeme, odaya yazma, folyo gibi kavramlar tek `processed` bayrağına sığmıyor; uzantının kapalı kodunu genişletmek veya fork'lamak gerekebilir, bu da güncellemelerle çatışır.
  6. SaaS mimarisi: çekirdek tek işletme varsayıyor; kiracı başına kurulum operasyon maliyeti getirir.
  7. Mevcut POS: Rapor B'nin koşulu ("mevcut POS değiştirilecekse") önemli. TastyIgniter kendi sipariş/adisyon kaydını tutar; mevcut POS kalacaksa çift kayıt veya özel entegrasyon gerekir (yalnızca Square POS senkronizasyonu marketplace'te var).
- Özel sistem yazmanın karşı riskleri: menü/seçenek/stok, admin paneli, roller, mutfak ekranı, sipariş durum akışı, bildirimler gibi "sıkıcı ama büyük" parçaları sıfırdan yazmak; aylar süren ek iş. Karşılığında veri modeli (adisyon, kısmi ödeme, oda folyosu, kiracı) ve arayüz baştan ürüne göre tasarlanır.
- Raporlar hakkında hüküm: Rapor A'nın olgusal dayanakları eskimiş/eksik (Dine-In ve Kitchen Display'i kaçırmış), "elendi" hükmü bu haliyle desteklenmiyor; ancak iyzico/PayTR ve çekirdek hakkındaki tespitleri doğru. Rapor B'nin olguları doğrulanıyor ve önerdiği "iki anonim telefonla test" doğru sonraki adım; ancak "ilk aday" hükmü uzantının yeniliğini, tek geliştirici riskini, lisans belirsizliğini ve otel/SaaS/arayüz boşluklarını yeterince tartmıyor.
- Önerilen karar testi (1–2 günlük spike): TastyIgniter 4.6.2 + Dine-In + Kitchen Display kurup (a) misafir ayarı açıkken iki anonim telefonla aynı QR'dan ortak adisyon, (b) "Pay later" sonrası adisyonu açmayan telefonun ödeme yapabilmesi, (c) odaları dining area olarak modelleme, (d) sahte bir "odaya yaz" ödeme yöntemi yazma, (e) Kitchen Display'de bar/mutfak ayrımı denenmeli. (a) veya (b) başarısızsa TastyIgniter'ın avantajı hızla erir.

### Gaps
- Canlı kurulum testi yapılmadı; yukarıdaki yüzdeler belge okumasına dayalı tahmindir.
- Dine-In'in kapalı kaynak kodunun kalitesi ve genişletilebilirliği (event/hook noktaları dışında) değerlendirilemedi.
- Ücretli uzantıların SaaS/yeniden satış koşulları doğrulanamadı (lisans sayfaları 404).
