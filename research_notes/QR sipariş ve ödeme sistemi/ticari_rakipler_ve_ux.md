# Ticari QR sipariş ve ödeme ürünleri (global + Türkiye) ve misafir UX en iyi pratikleri

> Yöntem notu (Aralık 2026): Bulguların çoğu web arama özetlerinden geliyor; yalnızca 3 sayfa tam metin okunabildi (FineDine yardım merkezi, Hospitality Net / IRIS "8 özellik" yazısı, karekod.org fiyat sayfası). Toast anket sayfası 403 döndü, rakamları arama özetinden alındı. Neredeyse tüm performans rakamları satıcı (vendor) beyanıdır, bağımsız doğrulama bulunamadı. Arama aracı ABD kaynaklı sonuç verdiği için Türkiye kapsamı zayıf kaldı; bu açıkça "Gaps" altında belirtildi. Kaynak verilemeyen hiçbir iddia "Cited Findings" altına konmadı.

## 1. Global liderler: akışlar, fiyatlama, dikkat çeken UX detayları

### Takeaway
Pazar iki ürün tipine ayrışmış durumda: (a) yalnızca "masada öde" katmanı (Sunday, Qlub; POS'taki mevcut adisyonu QR ile gösterir, böl-öde-bahşiş) ve (b) tam "sipariş + ödeme" (me&u/Mr Yum, FineDine, Toast, Square, GoTab; açık hesap/tab veya sipariş başına ödeme). Fiyatlar büyük oranda teklif bazlı ve kapalı; satıcıların ortak vaadi %10 civarı bahşiş artışı, masa başına 10-16 dk zaman kazancı ve %30 civarı kişi başı harcama artışı, ancak bunların hepsi satıcı beyanı.

### Cited Findings
**Sunday (yalnızca masada ödeme)**
- Akış: misafir QR okutur, adisyonu görür, hesabı kalem bazında, kişi/koltuk bazında, kişi sayısına bölerek veya özel tutarla bölebilir, bahşiş ekler — [Sunday pay-at-table](https://sundayapp.com/en-gb/pay-at-table/)
- Fiyat modeli: Sunday son kullanıcıdan (misafirden) küçük bir ücret aldığını, bunun restorana daha düşük kart işlem ücreti sunmayı sağladığını söylüyor; işlem maliyeti "kullanıma göre" deniyor, net oran yayımlanmamış — [Sunday Digital Bill](https://sundayapp.com/digital-bill/)
- Şikâyet: Trustpilot yorumlarında "gizli ücret" (misafire yansıyan servis ücreti) ve saklanan kart bilgisine dair gizlilik kaygısı şikâyetleri var — [Trustpilot / sundayapp.com](https://ca.trustpilot.com/review/sundayapp.com?page=2)
- Satıcı beyanı metrikler: ön tanımlı bahşiş tutarları sayesinde garsonlar %10 daha yüksek bahşiş; masa başına 15 dakikaya kadar kazanç — [Toast partner sayfası / sunday](https://pos.toasttab.com/partners/directory/sunday). Olo: ortalama bahşişte +%10, masa başına 12 dk — [Olo / sunday](https://www.olo.com/partners/sunday). Sunday kendi sitesinde "masa başına 10 dakikaya kadar", en iyi restoranlarda ortalama %22 bahşiş oranı ve yılda 42M+ kullanıcı diyor (kıyas tabanı verilmemiş) — [Sunday](https://sundayapp.com/digital-bill/)
- Ekosistem: Toast ve Olo entegrasyon dizinlerinde yer alıyor; NCR Voyix, Sunday teknolojisi üzerine kendi pay-at-table ürününü kurdu ve aynı "%10 daha yüksek bahşiş" rakamını kullanıyor — [PYMNTS](https://www.pymnts.com/?p=1946350)

**Qlub (yalnızca masada ödeme; Türkiye'de de var)**
- Fiyat: kayıt/kurulum ücreti yok; restoran yalnızca işlem (transaction) ücreti ödüyor, üstüne ek ücret yok. Oran yayımlanmamış — [Qlub FAQ](https://qlub.io/hi/faqs-in/)
- Satıcı beyanı: masa başına 16 dakikaya kadar kazanç — [Stripe müşteri hikâyesi / Qlub](https://stripe.com/gb/customers/qlub); dijital bahşiş istemleri personel kazancını "3 kata kadar" artırır, ödeme sonrası anlık geri bildirim "7 kata kadar daha fazla Google yorumu" getirir — [SoftwareOne listing](https://platform.softwareone.com/product/payattable/PCP-2767-3618)
- Ödeme sonrası sadakat/ödül katmanı ("qlub+ Rewards") sunuyor — [Qlub pay-at-table](https://qlub.io/ae/en/pay-at-table)

**me&u / Mr Yum (tam sipariş + ödeme)**
- Mr Yum ve me&u 2023'te tamamı hisse takasıyla birleşti (Kasım 2023'te tamamlandı); birleşik şirket Avustralya, Yeni Zelanda, İngiltere ve ABD'de 6.000+ mekân kapsıyordu — [SmartCompany](https://www.smartcompany.com.au/hospitality/mr-yum-meu-merger-restaurant-tech/), [HSF](https://www.hsfkramer.com/news/2023-12/hsf-advises-mr-yum-on-its-merger-with-me-and-u)
- me&u, kurucu ortağın 450 milyon dolar değerinde dediği bir anlaşmayla OpenTable'a satıldı; CEO "aynı ekip, aynı ürünler, aynı fiyatlama" dedi (tarih arama sonucunda yoktu) — [Forbes Australia](https://www.forbes.com.au/?p=216529)
- Giriş noktası: masadaki QR kod veya NFC "beacon" — [overnightsuccess.vc deep dive](https://www.overnightsuccess.vc/p/friendly-rivalry-a-deep-dive-on-mr-yum-and-me-u)
- Satıcı beyanı: Mr Yum mekânlarında kişi başı harcama ortalama +%33; me&u ile sipariş veren müşteri ortalama %30 daha fazla harcar — [overnightsuccess.vc](https://www.overnightsuccess.vc/p/friendly-rivalry-a-deep-dive-on-mr-yum-and-me-u)
- Fiyat: kamuya açık fiyat listesi yok; demo + kurumsal özel teklif — [overnightsuccess.vc](https://www.overnightsuccess.vc/p/friendly-rivalry-a-deep-dive-on-mr-yum-and-me-u)
- Otel dikeyi için ayrı sayfası var — [me&u hotel ordering system](https://www.meandu.com/serve/hotel-ordering-system)

**FineDine (Türkiye kökenli, global satan; tam sipariş + ödeme)** — bizim "operatör ayarlı ödeme zamanı" gereksinimine en yakın belgelenmiş örnek
- İki sipariş modu: "Quick Service" (her sipariş ayrı fiş; online ödeme açıksa misafir sipariş gönderilmeden ÖNCE öder) ve "Full Service" (fiş panelden kapatılana kadar açık kalır, yeni siparişler aynı fişe eklenir, misafir ayrılırken online öder) — [FineDine Help: QR Dine-in Ordering Settings](https://support.finedinemenu.com/en/articles/6062415-qr-dine-in-ordering-settings)
- Ödeme yöntemleri tek tek açılıp kapatılabiliyor; "Online Payment" yalnızca ödeme geçidi entegrasyonu aktifse görünüyor — [aynı kaynak](https://support.finedinemenu.com/en/articles/6062415-qr-dine-in-ordering-settings)
- Sipariş öncesi müşteri formu: Ad, E-posta, Telefon; telefon ZORUNLU ve benzersiz müşteri kimliği olarak kullanılıyor (ad/e-posta opsiyonel yapılabilir) — [aynı kaynak](https://support.finedinemenu.com/en/articles/6062415-qr-dine-in-ordering-settings)
- "Accept Tip" ayarı, çalışma saatleri (sipariş kabul edilen gün/saat) ve masa başına benzersiz QR var — [aynı kaynak](https://support.finedinemenu.com/en/articles/6062415-qr-dine-in-ordering-settings)
- Tablet menü + QR menü birlikte sunuluyor — [FineDine dine-in ordering](https://www.finedinemenu.com/dine-in-ordering)
- Fiyat (kaynaklar çelişiyor): yıllık faturalamada ayda 29-135 USD arası üç plan — [doXmenu karşılaştırması (rakip kaynak)](https://www.doxmenu.com/compare/doxmenu-vs-finedine/); aylık 36 USD'lik bir kademe, giriş planında 100 ürün / 20 masa / 1 dil sınırı — [Listicler](https://listicler.com/tools/finedine); başlangıç 26 USD — [Capterra UK](https://www.capterra.co.uk/software/154023/finedine-tablet-menu)

**Toast Mobile Order & Pay / Square**
- Toast'un QR ürününün adı "Toast Mobile Order & Pay"; fiyatı yayımlanmıyor, online sipariş tüm planlarda eklenti (add-on) ve teklif bazlı — [Toast vs Square](https://pos.toasttab.com/compare/toast-vs-square), [NerdWallet](https://www.nerdwallet.com/article/small-business/toast-online-ordering)
- Toast POS yazılımı ayda 0-69+ USD; Square for Restaurants lokasyon başına 0 / 49 / 149 USD/ay; QR code ordering Square özellik listesinde yer alıyor (hangi kademede olduğu doğrulanamadı) — [NerdWallet Toast vs Square](https://nerdwallet.com/article/small-business/toast-vs-square), [Square Restaurants pricing](https://squareup.com/us/en/point-of-sale/restaurants/pricing)

**Diğer**
- SumUp "Table Pay": hesabı kişiler arasında bölme veya ödenecek kalemleri seçme; "Magic Tips" ile %40'a kadar daha yüksek bahşiş iddiası — [SumUp MagicPay](https://magicpay.sumup.com)
- MENU TIGER: Free/Regular/Advanced/Premium; ücretsiz planda ayda 75 sipariş, giriş planı 17 USD/ay, orta kademe 46 USD/ay, sipariş başına komisyon yok (satıcı beyanı), online ödeme entegrasyonu bazı planlarda ek özellik — [MENU TIGER fiyat](https://www.menutiger.com/tr/pricing)
- GoTab: misafir tab'ini kendi kapatabilir veya PMS entegrasyonu ile odaya yazdırabilir — [GoTab hotels](https://gotab.com/hotels-resorts)
- Shiji "Open Tab & Pay Only": otel F&B için açık hesap + yalnızca-ödeme akışı — [Hospitality Net](https://www.hospitalitynet.org/news/4133013/shijis-open-tab-pay-only-enables-the-industrys-most-connected-hotel-f-b-journey)

### Inferences
- Üç ödeme zamanlaması (şimdi öde / çıkarken öde / odaya yaz) piyasada ayrı ayrı mevcut ama tek üründe, operatörün masa/oda/saat bazında seçebildiği şekilde belgelenmiş örnek az: FineDine bunu mekân genelinde "Quick vs Full Service" ikilisiyle, GoTab/IRIS ise "tab veya odaya yaz" ile çözüyor. Bölge bazlı (kafe masası vs oda) ayrı kural tanımlamak farklılaştırıcı olabilir.
- "Ücreti misafire yansıtma" (Sunday modeli) Trustpilot'ta doğrudan şikâyet üretiyor; premium konumlanan bir üründe misafire ek ücret göstermemek daha güvenli.
- FineDine'ın zorunlu telefon numarası formu, "zorla kayıt yok" ilkesine aykırı bir sürtünme; aynı zamanda tek kötüye kullanım önlemi gibi duruyor. Daha iyi denge: kimlik sormadan oturum token'ı + gerekirse personel onayı.
- Bahşiş için ön tanımlı tutar/yüzde düğmeleri, sektörde en tutarlı tekrar eden "kazanç" iddiası (Sunday, Olo, NCR, SumUp hepsi aynı mekanizmayı öne çıkarıyor).

### Gaps
- Bbot (DoorDash), Flipdish, Yumpingo, Up'n'go için bu araştırmada hiçbir doğrulanmış kaynak bulunamadı; güncel durumları (ürün hâlâ satılıyor mu, fiyat) bilinmiyor.
- Sunday ve Qlub'ın gerçek komisyon oranları, me&u ve Toast Mobile Order & Pay'in fiyatları yayımlanmıyor.
- Apple Pay / Google Pay desteği bu ürünler için tek tek doğrulanamadı (yalnızca otel tarafında Stayntouch/Fetch için kaynak var, bkz. Bölüm 2).
- Tüm uplift/zaman kazancı rakamları satıcı beyanı; bağımsız çalışma bulunamadı.
- me&u–OpenTable anlaşmasının tarihi kaynakta yoktu.

## 2. Otel odaklı ürünler: oda doğrulama, odaya yazdırma (charge-to-room), teslimat durumu

### Takeaway
Sektör standardı, "soyadı + oda numarası"nın PMS'teki aktif rezervasyonla gerçek zamanlı eşleştirilmesi ve tutarın doğrudan folio'ya post edilmesi; daha sıkı ürünler buna "kartı dosyada mı" kontrolü ve "tab'i yalnızca açan kişi büyütebilir" kuralını ekliyor. Teslimat durumu takibi satıcı materyallerinde neredeyse hiç anlatılmıyor.

### Cited Findings
**IRIS (otel mobil siparişinde en çok referans verilen ürün)**
- "Charge to room (automated verification)": misafir yalnızca soyadı ve oda numarası girer, tutar folio'ya post edilir; hesap bölünebilir veya başka bir misafir adına ödenebilir; oda servisi ve havuz başı sipariş için öneriliyor — [Hospitality Net: Top 8 New IRIS Features](https://www.hospitalitynet.org/news/4128255.html)
- HITEC 2025'te "Verified Charge to Room" olarak duyuruldu: soyadı + oda numarası doğrulaması ve folio'ya doğrudan post — [Hospitality Net / HITEC 2025](https://www.hospitalitynet.org/news/4127397/iris-to-showcase-latest-mobile-ordering-innovations-at-hitec-indianapolis-2025)
- PMS entegrasyonu ad + oda numarasının sistemdekiyle eşleştiğini anında doğrular; tab'e yalnızca onu açan misafir ekleme yapabilir; PMS ayrıca misafirin otelde dosyada kartı olup olmadığını teyit eder (ödemeden ayrılmayı önlemek için) — [Hospitality Net: IRIS new features](https://www.hospitalitynet.org/news/4124258/iris-unveils-new-features-to-drive-mobile-order-volumes-and-guest-engagement)
- Tab'ler: personel herhangi bir mobil cihazdan sipariş alıp tab yönetebilir; misafir kendi cihazında başlayıp personele geçebilir (ve tersi); farklı outlet'lerin (spa, havuz, kafe) siparişleri tek hesapta toplanabilir — [Hospitality Net: Top 8](https://www.hospitalitynet.org/news/4128255.html)
- Akıllı upsell: sepet gerçek zamanlı analiz edilip tamamlayıcı ürün önerilir (burger + patates, kahve + hamur işi) — [aynı kaynak](https://www.hospitalitynet.org/news/4128255.html)
- Ön sipariş (varış öncesi/konaklama sırasında; kutlama pastası, çiçek vb.), amenity siparişi (ilgili departmana yönlendirme), POS'tan çekilen otomatik indirimler (happy hour) ve sonradan ödenen siparişlere manuel indirim, gömülü Google Analytics panosu — [aynı kaynak](https://www.hospitalitynet.org/news/4128255.html)
- Entegrasyon örnekleri: Toast POS, Infrasys POS, Micros POS + Stripe; Marc & Rose'da Toast POS + PMS (Jazzware üzerinden) ile gerçek zamanlı misafir doğrulama — [Hospitality Net: Marc & Rose](https://www.hospitalitynet.org/news/4131900/marc-rose-hospitality-partners-with-iris-to-grow-f-b-revenue-and-reduce-labour-demand-with-mobile-ordering), [Aloft LaGuardia](https://www.hospitalitynet.org/news/4131154/aloft-new-york-laguardia-airport-strengthens-f-b-revenue-and-reduces-operational-strain-with-iris-mobile-dining)
- Vaka başlıkları (satıcı beyanı): Westin Kierland'da oda servisi siparişlerinin %60'ı dijitale geçti — [Hospitality Net](https://www.hospitalitynet.org/news/4134636.html); Mandarin Oriental Savoy Zürih'te %27 daha yüksek misafir harcaması — [Hospitality Net](https://www.hospitalitynet.org/news/4131752/mandarin-oriental-savoy-zurich-elevates-in-room-dining-with-iris-driving-27-higher-guest-spend); Mandarin Oriental ortaklığında mobil siparişte %54 büyüme — [Hospitality Net](https://www.hospitalitynet.org/news/4130830/iris-partnership-with-mandarin-oriental-delivers-54-growth-in-mobile-ordering-enhancing-the-guest-experience); Courtyard Irvine Spectrum'da F&B gelirinde +%54 — [Hospitality Net](https://www.hospitalitynet.org/news/4127152/courtyard-irvine-spectrum-boosts-f-b-revenue-by-54-with-iris-mobile-dining)

**Diğer otel çözümleri**
- Stayntouch + Fetch "Order & Pay": rezervasyon, ücret post edilmeden önce soyadı ve oda numarasıyla aranır; misafir kart, Apple Pay/Google Pay veya odaya yazdırma ile ödeyebilir — [Stayntouch destek makalesi](https://stayntouch.freshdesk.com/support/solutions/articles/24000095868-order-pay-by-fetch)
- Mews POS dijital sipariş: misafir ad veya oda numarası kullanarak dijital imza ile doğrudan odaya yazdırabilir; ücretler gerçek zamanlı folio'ya post edilir — [Mews online ordering](https://mews.com/en/products/pos/online-ordering)
- Pxier in-room dining: odaya yazdırma seçeneği PMS folio'suna karşı kontrol edilir, check-in bilgileri doğrulanır; Cloudbeds, Mews, Oracle OPERA entegrasyonları — [Pxier](https://www.pxier.com/en/in-room-dining-software)
- GloriaFood: OPERA Cloud entegrasyonunda "guest validation" özelliği — [GloriaFood hotel ordering](https://www.gloriafood.com/hotel-ordering-system)
- Tabit Hotels: ad + oda numarası ile misafir ücretlendirme, Oracle OPERA ile çift yönlü entegrasyon — [SoftwareOne / Tabit Hotels](https://platform.softwareone.com/product/tabit-hotels/PCP-7020-1222)
- Tipik akış: misafir odadaki QR'ı kendi cihazıyla okutur, sipariş otomatik olarak mutfağa düşer — [GoTab hotels](https://gotab.com/hotels-resorts), [HungryHungry](https://www.hungryhungry.com/en/blogs/hotels-let-guests-order-room-service-from-phone)

### Inferences
- "Soyadı + oda no" tek başına zayıf bir sır (oda numarası kapıda yazıyor, soyadı tahmin/gözlem edilebilir); asıl koruma PMS'teki aktif konaklama eşleşmesi + kart-dosyada kontrolü + oda QR'ının zaten o odaya bağlı olması. Bizim senaryoda oda QR'ı oda numarasını önceden taşıyabilir, misafirden yalnızca soyadı (veya check-in'de verilen kısa PIN) istenir; kafe masasından "odaya yaz" seçilirse oda no + soyadı + tercihen resepsiyon/garson onayı veya imza gerekir.
- PMS'i olmayan/entegre edilemeyen küçük otelde aynı desen, operatörün panelde tuttuğu "aktif konaklamalar" tablosu (oda, soyadı, giriş-çıkış tarihi, kredi limiti) ile uygulanabilir; checkout sonrası oda QR'ından odaya yazdırma otomatik kapanmalı.
- IRIS'in "outlet'ler arası tek hesap" ve "misafir-personel arasında geçiş yapılabilen tab" yaklaşımı, kafe + üst kat otel kurgusu için doğrudan uygun: otel misafiri kafede de odasına yazdırabilmeli.
- Oda bazlı harcama limiti ve odaya yazılan her siparişte resepsiyona bildirim, yanlış odaya yazma riskini sınırlayan düşük maliyetli ek kontroller olur (kaynaklarda açıkça geçmiyor; tasarım önerisi).

### Gaps
- Duve, Canary, Alliants, GuestJoy, RoomOrders için hiçbir doğrulanmış kaynak bulunamadı.
- Oda servisi teslimat durumu takibinin (hazırlanıyor / yolda / teslim edildi) nasıl yapıldığı hiçbir satıcı kaynağında anlatılmıyordu; IRIS "8 özellik" yazısında da yok.
- Yanlış odaya yazdırma/itiraz (dispute) oranlarına dair veri bulunamadı.
- Otel ürünlerinin fiyatları yayımlanmıyor.
- Bbot'un otel sayfası bulunamadı.

## 3. Türkiye: yerel ürünler, TL fiyatlar, zayıflıklar, şikâyetler

### Takeaway
Türkiye'de pazar çok parçalı ve ucuz: salt QR menü tek seferlik birkaç bin TL veya ayda birkaç yüz TL, sipariş ve ödeme modülleri ayrı aylık paketler olarak satılıyor; masada ödeme tarafında global oyuncu Qlub yerel şirketle faaliyette. Bu araştırmada Türkiye kaynaklarına erişim zayıf kaldı; aşağıdaki resim eksiktir.

### Cited Findings
- Menulux: QR menü sayfasında başlangıç fiyatı 250 TL/ay; ürün ailesinde "Menulux Garson" (el terminali: masa siparişi, adisyon takibi, yazarkasa entegrasyonu ile fiş/fatura) ve masa QR'ını okutup menüyü gösteren "Menulux Pocket/Cep" müşteri uygulaması var — [Menulux Digital QR Menu](https://www.menulux.com/en/restaurant-pos/digital-menu/digital-qr-menu), [App Store: Menulux Cep](https://apps.apple.com/tr/app/menulux-pocket/id1041441823)
- Rakip karşılaştırmasına göre Menulux'te QR menü 250 TL/ay ve garson çağırma ek ücretli (rakip kaynak, teyit gerekir) — [doXmenu vs Menulux](https://www.doxmenu.com/compare/doxmenu-vs-menulux/)
- QAR Akıllı Menü (karekod.org): QR Menü Paketi 3.500 TL tek seferlik ("ömür boyu", aylık/yıllık ücret yok; ürün girişi, özel tasarım, hazır QR); Sipariş Paketi 350 TL/ay (masadan sipariş, uyumlu sistemlerde mutfak + POS entegrasyonu); Ödeme Paketi 450 TL/ay (QR menüden kredi kartıyla online ödeme). Fiyat sayfasında konum doğrulama/masa kodu gibi güvenlik özelliği geçmiyor — [karekod.org fiyat](https://www.karekod.org/qr-menu-fiyat.html)
- Qlub Türkiye, "Kare Hızlı Teknoloji Hizmetleri AŞ" unvanıyla faaliyet gösteriyor ve İTÜ kuluçka/girişim sayfasında listeleniyor — [İTÜ](https://ikm.itu.edu.tr/?p=12397)
- FineDine (Türkiye kökenli) USD fiyatlıyor: kaynaklara göre 26-135 USD/ay aralığı (detay Bölüm 1) — [doXmenu vs FineDine](https://www.doxmenu.com/compare/doxmenu-vs-finedine/)
- MENU TIGER Türkçe siteyle satıyor: 17 USD/ay giriş, 46 USD/ay orta kademe, ücretsiz planda 75 sipariş/ay, ücretsiz deneme yok — [MENU TIGER TR fiyat](https://www.menutiger.com/tr/pricing)
- Simpra Suite: restoran otomasyonu içinde "masadan mutfağa" QR menü modülü — [Simpra QR Menu](https://simprasuite.com/restoran-otomasyonu/qr-menu/)
- Adisyo: Capterra'da listeli (fiyat özeti alınamadı) — [Capterra / Adisyo](https://www.capterra.com/p/10049581/Adisyo/)
- Kaynağı belirsiz bir fiyat noktası: netse.net.tr'de yıllık 10.000 TL + KDV plan (hangi ürünü kapsadığı doğrulanamadı) — [netse.net.tr](https://netse.net.tr/)
- App Store'da çok sayıda küçük yerel "QR sipariş + ödeme" uygulaması var (GaRSoN PRO, Aloyemek Masa Sipariş, QRmenue POS, RestoQR vb.), fiyat ve ödeme altyapısı belirtilmemiş — [App Store: Aloyemek](https://apps.apple.com/us/app/masa-sipari%C5%9F-app-aloyemek/id6747689420), [App Store: GaRSoN PRO](https://apps.apple.com/us/app/garson-pro/id6759305255)

### Inferences
- Yerel fiyat çıpası çok düşük (250-450 TL/ay modül başına; salt menü için 3.500 TL tek sefer). Premium ürün fiyatla değil; ödeme zamanı esnekliği, oda entegrasyonu, güvenlik ve arayüz kalitesiyle ayrışmak zorunda.
- Yerel ürünlerde modüller (menü / sipariş / ödeme / garson çağırma) ayrı ücretlendiriliyor; "hepsi dahil" paket bir konumlandırma fırsatı.
- Yerel fiyat sayfalarında güvenlik (oturum token'ı, konum, personel onayı) ve otel/oda senaryosu hiç öne çıkmıyor; bu, kafe + otel kurgusu için boşluk işareti (yokluğun kanıtı değil, yalnızca pazarlama materyalinde geçmediği gözlemi).

### Gaps
- Adisyo, SambaPOS (QR modülü), Kolay Sipariş, Pos365, Bizim Hesap, Pilot, Paynet, Tapu ve Getir/Yemeksepeti bağlantılı masa-içi ürünler için özellik veya TL fiyat doğrulanamadı; aramalar sonuç vermedi.
- Şikayetvar'da QR menü/QR sipariş ürünlerine dair somut şikâyet bulunamadı (tek sonuç QR ile ilgisiz bir restoran şikâyetiydi). Türk kullanıcı şikâyetleri konusunda güvenilir kaynak yok.
- Webrazzi veya başka Türk sektör basınından haber bulunamadı.
- Türkiye'de masada ödeme komisyon oranları (Qlub TR, iyzico/PayTR tabanlı çözümler) bulunamadı.
- TL fiyatlar enflasyon nedeniyle hızla eskiyor; yukarıdaki rakamlar sayfaların Aralık 2026'daki hâlinden, ne zaman güncellendikleri bilinmiyor. Hepsinin doğrudan satıcıdan teyidi önerilir.

## 4. UX en iyi pratikleri, veriler ve yaygın misafir şikâyetleri

### Takeaway
Bağımsız anketler misafirlerin çoğunun QR'ı tek seçenek olarak sevmediğini tutarlı biçimde gösteriyor (kâğıt menü tercihi %81-88; yaşlı misafirlerde rahatsızlık %65); buna karşın satıcılar iyi tasarlanmış sipariş akışlarında %27-33 harcama artışı bildiriyor. Sonuç: QR sipariş zorunlu değil opsiyonel olmalı, akış sürtünmesiz olmalı ve insan servisine her an dönüş yolu bulunmalı.

### Cited Findings
**Misafir tutumu (bağımsız/yarı bağımsız anketler)**
- Technomic (Mayıs 2022, 1.000 kişi): %88 kâğıt menüyü dijitale tercih ediyor; hoşnutsuzluk Z kuşağı dahil tüm kuşaklarda — [Restaurant Business](https://www.restaurantbusinessonline.com/technology/customers-really-dont-qr-code-menus)
- Toast anketi (850 yetişkin): %81 fiziksel menüyü tercih ediyor; yalnızca %1 QR'ı diğer formatlara tercih ediyor; %20 "QR menüde sevdiğim hiçbir şey yok" diyor (POS satıcısının kendi anketi; sayfa okunamadı, rakamlar arama özetinden) — [Toast: How Guests Really Feel About QR Code Menus](https://pos.toasttab.com/blog/on-the-line/qr-code-menu-insights)
- William Blair (2023 haberi): tüketicilerin %45'ten fazlası menü görmek, sipariş vermek ve ödemek için QR kullanmaktan rahatsız; 60 yaş üstünde %65 — [Restaurant Dive](https://www.restaurantdive.com/news/47-percent-consumers-uncomfortable-using-QR-codes-in-restaurants/648035/)
- PYMNTS Intelligence + Paytronix (yaklaşık 2.400 ABD'li tüketici, 2023): yalnızca %31 restoranda QR ile menü görmeye olumlu bakıyor — [PYMNTS](https://www.pymnts.com/restaurant-technology/2023/consumers-avoid-qr-code-menus-independent-restaurants/)
- 2024: restoranlar müşteri şikâyetleri üzerine kâğıt menüye dönüyor; bir restoran grubu QR menüyle ortalama adisyonda %10 DÜŞÜŞ bildirdi, çünkü misafirler tüm menüyü kaydırıp görmüyordu — [PYMNTS 2024](https://www.pymnts.com/restaurant-technology/2024/restaurants-reintroduce-paper-menus-amid-customer-complaints-about-qr-codes/) (rakamın tam olarak bu makaleden geldiği arama özetinden çıkarıldı; teyit önerilir)
- Yaygın şikâyetler: telefonda menü okumanın/gezinmenin zorluğu, gizlilik kaygısı, ambiyansın bozulması, yemek için telefon mecburiyeti, bağlantı sorunları — [Food Network](https://www.foodnetwork.com/fn-dish/news/paper-menu-qr-code), [Irish Times 2023](https://www.irishtimes.com/food/2023/05/27/is-it-goodbye-to-qr-code-menus-in-restaurants-a-relic-of-covid-times)

**Dönüşüm / harcama artışı (satıcı beyanı)**
- Mr Yum +%33 kişi başı harcama; me&u +%30 — [overnightsuccess.vc](https://www.overnightsuccess.vc/p/friendly-rivalry-a-deep-dive-on-mr-yum-and-me-u)
- IRIS: Mandarin Oriental Savoy Zürih oda servisi +%27 misafir harcaması; Westin Kierland oda servisi siparişlerinin %60'ı dijital — [Hospitality Net](https://www.hospitalitynet.org/news/4131752/mandarin-oriental-savoy-zurich-elevates-in-room-dining-with-iris-driving-27-higher-guest-spend), [Hospitality Net](https://www.hospitalitynet.org/news/4134636.html)
- Ön tanımlı bahşiş düğmeleri: +%10 bahşiş (Sunday/Toast/Olo/NCR) — [Toast partner sayfası](https://pos.toasttab.com/partners/directory/sunday)
- Ödeme sonrası anlık geri bildirim istemi: "7 kata kadar daha fazla Google yorumu" (Qlub) — [SoftwareOne listing](https://platform.softwareone.com/product/payattable/PCP-2767-3618)

**Ürünlerde gözlenen UX desenleri**
- Sepete göre gerçek zamanlı tamamlayıcı ürün önerisi (IRIS smart upsell) — [Hospitality Net](https://www.hospitalitynet.org/news/4128255.html)
- Hesabı kalem / kişi / eşit / özel tutar ile bölme (Sunday), ödenecek kalemleri seçme (SumUp) — [Sunday](https://sundayapp.com/en-gb/pay-at-table/), [SumUp](https://magicpay.sumup.com)
- Misafir ile personel arasında geçiş yapılabilen ortak tab (hibrit servis) — [Hospitality Net](https://www.hospitalitynet.org/news/4128255.html)
- Sipariş öncesi zorunlu telefon numarası formu (FineDine) — bir sürtünme örneği — [FineDine Help](https://support.finedinemenu.com/en/articles/6062415-qr-dine-in-ordering-settings)
- Çalışma saatine göre sipariş kabulü (FineDine); happy hour gibi otomatik indirimlerin ödeme ekranında görünmesi (IRIS) — [FineDine Help](https://support.finedinemenu.com/en/articles/6062415-qr-dine-in-ordering-settings), [Hospitality Net](https://www.hospitalitynet.org/news/4128255.html)
- Giriş: QR'a ek olarak NFC dokunma noktası (me&u) — [overnightsuccess.vc](https://www.overnightsuccess.vc/p/friendly-rivalry-a-deep-dive-on-mr-yum-and-me-u)
- Dil kısıtı bir fiyat kademesi aracı olarak kullanılıyor (FineDine giriş planı 1 dil) — [Listicler](https://listicler.com/tools/finedine)

### Inferences
- En büyük şikâyet kaynağı QR'ın kendisi değil, zorunlu ve kötü uygulanmış olması: PDF/kaydırması uzun menü, yavaş yükleme, garsona ulaşamamak. Tasarım ilkeleri: (1) QR sipariş opsiyonel, kâğıt menü ve garson her zaman mevcut; (2) her ekranda görünür "garson çağır"; (3) kategori sekmeleri + arama + öne çıkanlar ile "menünün tamamını görmeme" sorununu çöz (adisyonda %10 düşüş vakasının kök nedeni); (4) uygulama indirme ve hesap açma yok, ad/telefon sorma yok.
- 60+ yaş grubundaki %65 rahatsızlık, otel misafiri kitlesi için kritik: büyük yazı tipi, yüksek kontrast, az adım ve odadan "telefonla sipariş" alternatifinin QR kartında yazması gerekir.
- Gizlilik kaygısı ve "saklanan kart" şikâyeti (Sunday/Trustpilot): kart saklamayı varsayılan yapmamak, Apple Pay/Google Pay'i öne almak ve minimum veri toplamak hem KVKK hem güven açısından doğru yön.
- Otel Wi-Fi'ı/zayıf mobil veri için hafif sayfa, görsellerin tembel yüklenmesi, sepetin yerelde saklanması ve gönderim sırasında bağlantı koparsa çift sipariş oluşmaması (idempotent gönderim) gerekir; kaynaklarda bağlantı sorunu şikâyet olarak geçiyor ama çözüm verisi yok.
- Upsell + ön tanımlı bahşiş + ödeme sonrası yorum istemi, satıcıların en tutarlı gelir argümanları; üçü de düşük maliyetle eklenebilir. Türkiye'de bahşiş kültürü farklı olduğu için bahşiş istemi operatör ayarlı ve kapatılabilir olmalı.

### Gaps
- Baymard / NN/g'den QR siparişe özgü UX çalışması bulunamadı.
- Time-to-first-order, menü fotoğrafı kalitesinin dönüşüme etkisi, modifier (seçenek) UX'i, alerjen gösterimi, çok dillilik, yeniden sipariş (reorder), erişilebilirlik ve zayıf ağ performansı için yayımlanmış ölçüm/kıyas verisi bulunamadı.
- Sipariş durumu takibi (hazırlanıyor/yolda) için hiçbir üründe belgelenmiş desen bulunamadı.
- Anketlerin tamamı ABD kaynaklı ve çoğu 2022-2023 tarihli; Türkiye'ye özgü misafir tutum verisi yok. Türkiye'de QR menü pandemiden beri çok yaygın olduğu için tutum farklı olabilir (doğrulanamadı).
- Anketler ağırlıklı olarak "QR menü" (salt görüntüleme) hakkında; "QR sipariş + ödeme"ye özel memnuniyet verisi sınırlı.

## 5. Güvenlik ve kötüye kullanım desenleri

### Takeaway
Belgelenmiş savunmalar dört başlıkta toplanıyor: süreli/dönen (dinamik) QR, masa + oturuma bağlı token, personel onayı ile oturum açma, ve fiziksel QR hijyeni. Ticari ürünlerin çoğu bu konuda kamuya açık bilgi vermiyor; bağımsız karşılaştırmalı değerlendirme yok.

### Cited Findings
- Sorun tanımı: statik QR fotoğraflanıp uzaktan sipariş verilebiliyor; QR sipariş çoğu zaman online siparişle aynı platformda çalıştığı için sahte sipariş dolandırıcılığı restoranlarda sık görülüyor — [SpotOn: prevent online ordering fraud](https://www.spoton.com/blog/prevent-online-ordering-fraud/)
- Akademik öneri (IJRASET, 2025 civarı): kimlik doğrulamasız (login'siz) sipariş + sık yenilenen dinamik QR; kriptografik token, süre bazlı geçerlilik ve "session locking". Yazarlar görünür gecikme eklemediğini bildiriyor (kendi değerlendirmeleri, bağımsız doğrulama yok) — [IJRASET](https://www.ijraset.com/research-paper/enhancing-user-experience-in-qr-based-restaurant-ordering-systems)
- Donanımla dönen QR: SOLUM'un e-kâğıt etiket tabanlı "QR Order" ürünü kodu otomatik döndürüyor; sahte siparişi ve phishing'i engellediğini söylüyor (satıcı beyanı) — [SOLUM QR Order](https://www.solum-group.com/esl-n-iot/fnb-solution/qr-order)
- Tek kullanımlık masa tanımlayıcı: bir ABD patentinde masa QR'ı tek seferlik bir kimlik taşır; telefon, kimliğin müsait bir masaya ön-yüklenmiş kimlikle eşleştiğini sunucuda doğrular — [USPTO 10445629](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/10445629)
- Çok kişili, yeniden girilebilir geçici sipariş oturumu yönetimi üzerine ayrı bir patent var — [USPTO 12561730](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/12561730)
- Personel onayı + kapsamlı token: açık kaynak "restai" projesinde yeni masa oturumu "pending" başlar, personel onaylamadan sipariş verilemez; müşteri token'ı müşteri + masa + oturuma bağlıdır — [restai docs: QR ordering](https://www.mintlify.com/EijunnN/restai/features/qr-ordering)
- Fiziksel önlemler (QR üzerine sahte çıkartma yapıştırma/"quishing"e karşı): sergilenen her kodu düzenli test et, dış mekân kodlarını gece içeri al, plakalara restoran logosu bas — [SpotOn: QR code fraud tips](https://www.spoton.com/blog/tips-for-restaurants-avoid-qr-code-fraud/)
- Otel tarafı: soyadı + oda no'nun PMS ile doğrulanması, tab'e yalnızca açan kişinin ekleme yapabilmesi, kart-dosyada kontrolü (IRIS) — [Hospitality Net](https://www.hospitalitynet.org/news/4124258/iris-unveils-new-features-to-drive-mobile-order-volumes-and-guest-engagement)
- Ticari örnekte tek görünen caydırıcı: FineDine'da zorunlu telefon numarası (anti-fraud olarak tanımlanmıyor; personel onayı, konum kısıtı belgelenmemiş) — [FineDine Help](https://support.finedinemenu.com/en/articles/6062415-qr-dine-in-ordering-settings)

### Inferences
- Ödeme zamanlaması riskle doğrudan bağlı: "şimdi öde" kendiliğinden sahte siparişi caydırır (ödenmiş sipariş şaka olmaz); "çıkarken öde" ve "odaya yaz" ise ek doğrulama ister. Önerilen katmanlı model: (1) basılı statik QR + sunucu tarafında kısa ömürlü masa oturumu token'ı; (2) ödemesiz ilk sipariş için personel onayı veya garsonun masayı "açması" (restai deseni); onaydan sonra aynı oturumda serbest sipariş; (3) masa kapatılınca token geçersiz, eski tarama/fotoğraf işe yaramaz; (4) oran sınırlama ve anormal sepet uyarısı.
- Dönen QR (e-kâğıt/ekran) en güçlü ama donanım maliyetli çözüm; basılı QR + personel onayı + oturum kilidi, kafe ölçeğinde maliyet/fayda açısından daha makul görünüyor.
- Coğrafi konum kontrolü: tarayıcı konum izni istemek sürtünme ve gizlilik şikâyeti yaratır, iç mekânda/üst katta hassasiyeti düşüktür; mekân Wi-Fi/IP kontrolü mobil veriyle bağlanan misafiri dışlar. Bu yüzden zorunlu kapı değil, yalnızca risk sinyali (ör. şüpheli ise personel onayı iste) olarak kullanılmalı. (Kaynaklarda bu yöntemlerin etkinliğine dair veri yok; değerlendirme çıkarımdır.)
- Oda QR'ı fiziksel olarak odanın içinde olduğu için fotoğraflanma riski düşük ama önceki misafir fotoğraflamış olabilir: odaya yazdırma her konaklamada yeniden doğrulanmalı (soyadı/PIN) ve checkout'ta token sıfırlanmalı.

### Gaps
- Sunday, me&u, Toast, Square, Qlub gibi büyük ürünlerin statik mi dinamik mi QR kullandığı ve oturum/token tasarımları hakkında kamuya açık teknik bilgi bulunamadı.
- Geo-fencing veya Wi-Fi/IP kontrolünü QR siparişte kullanan ticari ürün örneği ve etkinlik verisi bulunamadı.
- Şaka/sahte siparişlerin gerçek sıklığına dair istatistik yok.
- Türkçe kaynaklarda bu konuya dair teknik içerik bulunamadı.
