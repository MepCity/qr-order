# Yerli rakipler: POS/adisyon'a bağlı QR menü, QR sipariş ve masada QR ödeme (Türkiye, Aralık 2026)

Yöntem notu: Tüm fiyatlar ve sayfa içerikleri 13 Aralık 2026'da vendor sitelerinden doğrudan çekilerek okundu ("erişim: 13.12.2026"). Vendor'ın kendi sitesindeki her ifade **vendor iddiasıdır**; bağımsız doğrulama yoktur. Web araması ABD-ağırlıklı sonuç verdiği için bulguların çoğu doğrudan alan adı fetch'ine dayanıyor. Sayfalar bir özetleyici model üzerinden okundu; "alıntı" olarak verilen ifadeler sayfadan aktarılmıştır ama kelimesi kelimesine teyit için sayfayı açmak gerekir. Erişilemeyen siteler: sefim.com.tr (zaman aşımı), pos365.com.tr (SSL sertifika hatası), qrpaytr.com (TLS hatası), logo.com.tr/urun/logo-diva (HTTP 500), arcelik TokenX sayfası (403), adisyo.com/qr-menu ve iyzico pos-cozumleri (404).

## 1. QR modülü kapsamı: sadece menü mü, masadan sipariş mi, online ödeme mi? Hangi ödeme sağlayıcı, para kimin hesabına?

### Takeaway
POS'a bağlı yerli vendor'ların çoğu artık "QR menü + masadan sipariş" sunuyor; Adisyo, Menulux, Simpra, GoPOS, HesapKimde ve Masada Öde ayrıca "masadan kendi cihazıyla ödeme" iddia ediyor, ancak **neredeyse hiçbiri ödeme sağlayıcısını, komisyonu veya paranın kimin hesabına gittiğini kamuya açık sayfasında yazmıyor**. SambaPOS (Jetrik), robotPOS, Akınsoft ve Protel'de kamuya açık bir masada-ödeme ürünü doğrulanamadı.

### Cited Findings

**Adisyo**
- QR menüde masadan sipariş var (vendor iddiası): "Müşterileriniz QR kodu okutarak siparişlerini oluşturur." — [Adisyo QR menü sayfası](https://adisyo.com/qr-kod-karekod-dijital-menu-tablet-menu-programi)
- Online/masadan ödeme var (vendor iddiası): "Sistemi 5 dakikada aktif ederek ... kredi kartıyla ödeme alabilirsiniz" ve "Müşterileriniz ödemelerini masadan kendi cihazlarıyla tamamlar." Ödeme sağlayıcısı sayfada belirtilmiyor. — [Adisyo QR menü sayfası](https://adisyo.com/qr-kod-karekod-dijital-menu-tablet-menu-programi)
- Fiyat sayfasında yalnızca "QR Menü Entegrasyonu" kalemi var; QR sipariş / online ödeme / masada ödeme için ayrı fiyat kalemi yok. — [Adisyo fiyatlar](https://adisyo.com/fiyatlar)
- Üçüncü taraf "Masada Öde" ürünü entegrasyon bölümünde Adisyo logosunu gösteriyor (Adisyo adisyonunu QR ile ödetme katmanı olarak konumlanıyor). — [Masada Öde](https://masadaode.com/)

**Menulux**
- QR menüde masadan sipariş ve sepet kontrolü var; SSS'ye göre müşteri siparişi QR menüden verip ödemeyi "online olarak tamamlayabilir" (vendor iddiası). Ödeme sağlayıcısı QR bağlamında adlandırılmıyor; site altbilgisinde iyzico/Mastercard/Visa logoları var. — [Menulux QR menü](https://www.menulux.com/restoran-otomasyonu/dijital-menu/karekod-qr-menu)
- Garson çağırma, online sipariş ve ödeme entegrasyonu **ek ücretli**; baz QR menü lisansına dahil değil. — [Menulux QR menü](https://www.menulux.com/restoran-otomasyonu/dijital-menu/karekod-qr-menu)
- Entegrasyon galerisinde Ingenico, Pavo, Beko, Hugin, Verifone, Odeal, Paycell logoları var (hangi işlev için olduğu yazmıyor). — [Menulux adisyon programı](https://www.menulux.com/restoran-otomasyonu/pos-sistemi/restoran-adisyon-programi)

**Simpra (SimpraSuite; Protel grubu ile ilişkili)**
- QR menüden sipariş ve ödeme (vendor iddiası): "Customers can scan the QR code on the table with their smartphones"; "They can then securely complete their payments directly from their own devices, whether for dine-in or takeaway"; "The order is sent simultaneously to the kitchen and the POS system." Ödeme sağlayıcısı ve paranın kime gittiği yazmıyor. — [Simpra QR menü](https://simprasuite.com/restoran-otomasyonu/qr-menu/)
- Simpra Pay, masada QR ödeme ürünü değil; telefonu POS cihazına çeviren (SoftPOS benzeri) ödeme kaydetme ürünü olarak anlatılıyor; ayrıca "Pay by Link" ürünü var. — [Simpra Pay](https://simprasuite.com/simprapay/), [Simpra ana sayfa](https://www.simprasuite.com/)
- Ana sayfada entegrasyon logoları: Multinet, Param, Zubizu, Eventpay; donanım: Ingenico Move5000f, Verifone T650P. — [Simpra ana sayfa](https://www.simprasuite.com/)
- Macellan SuperApp'in entegre markalar listesinde Simpra da var (cüzdan/QR ödeme). — [Macellan ÖKC entegrasyonları](https://macellan.app/en/isletmen-icin/entegrasyonlar/yazarkasa-okc)

**SambaPOS (Jetrik QR Menu)**
- Jetrik QR Menu: menü görüntüleme ve dijital menüden sipariş ("customers visiting your restaurant can easily place an order using the digital menu"); online ödeme, garson çağırma, dil, üyelik bilgisi sayfada yok. — [Jetrik QR Menu](https://sambapos.com/jetrik-qr-menu/)
- SambaPOS ana sayfasında "online ödeme" modülü yok; ödeme entegrasyonları İngiltere/İsviçre ağırlıklı (PaymentSense, Dojo, Global Payments, Worldline TIM) ve Türkiye için "OKC for Ingenico GMP3 / TSM". — [SambaPOS](https://sambapos.com/)

**robotPOS**
- İki modlu QR: yalnız menü veya sipariş modu ("QR okut → Seç & gönder → Mutfakta hazırlan"); sipariş "doğrudan adisyona ve mutfağa düşer". — [robotPOS QR menü sipariş](https://www.robotpos.com/robotpos-cozum-uretir/qr-menu-siparis), [robotPOS QR menü sistemi](https://www.robotpos.com/qr-menu-sistemi)
- Ödeme: yalnızca "Ödeme seçeneği desteklenen sağlayıcılarla eklenir" deniyor; sağlayıcı adı ve masada ödeme ayrıntısı yok. — [robotPOS QR menü sistemi](https://www.robotpos.com/qr-menu-sistemi)
- Ayrı bir "Payment Gateway / ödeme orkestrasyon" ürünü: yemek kartı, dijital cüzdan, QR ve kartlı ödemeleri kasa/kiosk/web/mobilde tek altyapıda topluyor; yemek kartları Multinet, Pluxee, Ticket Restaurant, Setcard, Metropol. — [robotPOS ana sayfa](https://www.robotpos.com/)

**Kerzz / Orwi**
- Kerzz kurumsal sitesinde QR menü/QR sipariş/masada ödeme anlatan sayfa bulunamadı; "Orwi" yalnızca logo olarak görünüyor. — [Kerzz](https://www.kerzz.com/), [Kerzz POS yönetimi](https://www.kerzz.com/ozellik-detay/pos-management)
- Orwi (geliştirici: CloudLabs) tüketici uygulaması: kullanıcı kendi siparişini verir, **Masterpass** ile tek tıkla öder, OrwiPuan/hediye kazanır; slogan "Sipariş ver & Kazan!". — [Orwi App Store](https://apps.apple.com/tr/app/orwi/id1505302046?l=tr)
- orwi.app referanslar bölümünde Big Chefs, Coffeemania, Reyhan, Tuzu-Biberi adları görünüyor; ürün açıklaması sayfada boş. — [orwi.app](https://orwi.app/)

**GoPOS**
- Masa QR'ı ile sipariş, garson çağırma, hesap isteme; "Masadan sipariş & ödeme" özelliği listeleniyor ama ödeme sağlayıcısı ve paranın hesabı belirtilmiyor. Genel menü QR'ında sipariş verilemiyor (masa QR'ı ve genel QR ayrımı). — [GoPOS QR menü](https://www.gopos.com.tr/karekod-qr-menu/)

**RestApp (Türkiye çıkışlı, global satış)**
- QR ile self-sipariş, dijital menü, otel oda sipariş sistemi sayfaları var. Online ödemede işletme **kendi ödeme geçidini** bağlıyor: "Integrate & use your own payment gateway"; "Define different gateways to different locations"; komisyon yok iddiası. Logolar Stripe, PayPal vb.; iyzico/PayTR adı geçmiyor. — [RestApp online payments](https://www.restapp.com/online-ordering/online-payments/)

**Akınsoft**
- Akınsoft QR Menü: mobil görüntüleme, "WhatsApp üzerinden sipariş oluşturma", "Masadan sipariş alma", "Wolvox Restoran Yönetimi entegrasyonu"; ödeme, garson çağırma, dil bilgisi yok. — [Akınsoft QR Menü](https://www.akinsoft.com.tr/programlar/detay/qr-menu--iqr1)

**Protel (Oracle MICROS Simphony / OPERA distribütörü)**
- Restoran sayfası SSS: "siparişler müşteriden kiosk, QR menü veya garsonun sisteme eklemesi yoluyla alınır"; masada ödeme veya ödeme sağlayıcı adı yok. — [Protel restoran çözümleri](https://www.protel.com.tr/restoran-yonetim-cozumleri/)

**Şefim (Vega)**
- Bayi sayfasına göre dijital menüden "Müşteriler dilerse masadan doğrudan sipariş oluşturabilir; siparişler Şefim otomasyonuna aktarılarak mutfağa iletilir." Ödeme/garson çağırma bilgisi yok. (Üçüncü taraf bayi sayfası; resmi site açılmadı.) — [AGT Sistem dijital menü](https://agtsistem.com/dijital-menu)

**RitaPOS**
- QR menü POS ile entegre ve ücretsiz sunuluyor (vendor iddiası); entegrasyon logolarında PayTR ve Worldline var, rolü açıklanmıyor. — [RitaPOS](https://ritapos.com/)

**HesapKimde**
- "Masadan sipariş, garson çağırma ve kartla online ödeme"; "Hesap Bölme ve Online Ödeme" özelliği; "Komisyon yok" iddiası; sağlayıcı ve paranın hesabı belirtilmiyor. Referans logoları yer tutucu ("Logonuz burada"). — [HesapKimde](https://hesapkimde.net/)

**Masada Öde (yalnız ödeme katmanı; Halıcıoğlu Yazılım, İzmir)**
- Müşteri masadaki QR ile adisyonu görür ve öder; "İyzico 3D Secure altyapısıyla PCI-DSS uyumlu ödeme"; sayfada PayTR logosu da var; paranın kimin hesabına gittiği ve komisyon yazmıyor. — [Masada Öde](https://masadaode.com/)

**Banka/fintech ve cüzdanlar**
- Macellan SuperApp: restoran/kafede sipariş verme, markaya özel cüzdan, "QR Kod ile Hızlı ve Güvenli Ödeme"; yazarkasa/POS entegre markalar (logolardan): Pavo, Kerzz, Simpra, Ingenico, Paycell, Nebim, Ritapos, Modpos, Tarpos vb. — [Macellan](https://macellan.app/), [Macellan ÖKC entegrasyonları](https://macellan.app/en/isletmen-icin/entegrasyonlar/yazarkasa-okc)
- Paycell/HopiPAY akışı (RestoPOS anlatımıyla) kasa-merkezli: müşteri uygulamadaki QR'ı kasadaki okuyucuya gösterir, kasiyer tutarı gönderir; yani müşterinin adisyonu görüp kendi ödediği bir masa akışı değil. — [RestoPOS QR menü](https://restopos.com.tr/qr-menu/)
- Token/Beko: 400 TR, 300 TR, 330 TR, 1000 TR cihazları temassız ve QR kod ile ödeme alıyor; TokenFlex POS mobil uygulaması işletmenin telefonundan QR kodla ödeme alıyor. Token'a ait resmi bir masa/adisyon QR ödeme uygulaması arama sonuçlarında doğrulanamadı. — [Token çözümler](https://www.tokeninc.com/en-us/our-solutions/), [TokenFlex POS App Store](https://apps.apple.com/dk/app/tokenflex-pos/id1589049059)
- iyzico Fiziki POS sayfasında masada ödeme senaryosu yok; "kafe, restoran gibi işletmelerin kural olarak Yazar Kasa POS kullanması zorunludur" deniyor; cihazlar PAX, Ingenico, Hugin. — [iyzico fiziki POS](https://www.iyzico.com/isim-icin/fiziki-pos)

**Yemek platformları (Yemeksepeti, Getir Yemek, Tıkla Gelsin, Trendyol Go)**
- Tıkla Gelsin uygulamasında "Gel Al" ile sıra beklemeden restoranda yeme/paket alma ve Tıkla Pay cüzdan var; bu masa QR'ı ile sipariş-ödeme değil. — [Tıkla Gelsin App Store](https://apps.apple.com/us/app/t%C4%B1kla-gelsin-yemek-sipari%C5%9Fi/id1534477610)
- Yemeksepeti'nin doğrulanabilen restoran-içi adımı yalnızca "Gel Al" hizmeti. — [Webtekno](https://www.webtekno.com/yemeksepeti-yeni-hizmeti-gel-al-kullanima-sunmaya-basladi-h128400.html)

### Inferences
- Pazarın "özellik var" düzeyi dolu, "ödeme mimarisi şeffaf" düzeyi boş: hiçbir POS vendor'ı kamuya açık biçimde "para doğrudan işletmenin kendi sanal POS/ödeme kuruluşu hesabına gider, komisyon şudur" demiyor (RestApp hariç; o da Türk sağlayıcı adı vermiyor). Yeni ürün için açık ödeme mimarisi ve komisyon şeffaflığı net bir farklılaşma alanı.
- Masada Öde ve HesapKimde gibi küçük oyuncuların varlığı, POS vendor'larının kendi masada-ödeme deneyimlerinin zayıf/eksik kaldığına ve "POS üstü ödeme katmanı" boşluğuna işaret ediyor.
- Cüzdan temelli çözümler (Orwi/Masterpass, Macellan, Paycell) misafirden uygulama/üyelik istiyor; tarayıcıda uygulamasız kart ödemesi daha az sürtünmeli alternatif.

### Gaps
- Adisyo, Menulux, Simpra, GoPOS QR ödemesinde hangi ödeme kuruluşunun kullanıldığı, komisyon, valör ve paranın alt üye işyeri mi yoksa işletmenin kendi sanal POS'u mu üzerinden aktığı kamuya açık sayfalarda yok; satıştan teyit gerekir.
- Şefim (resmi site açılmadı), Pos365 (SSL hatası), Logo Diva (500), Mikro restoran modülü, Hugin, Ingenico/PAX yazarkasa uygulama mağazaları, Paynet, Tosla, Garanti/İşbank/Akbank restoran QR ödeme ürünleri için birincil kaynak okunamadı; **bulunamadı, yok anlamına gelmez**.
- Bizim Hesap ana sayfasında restoran/adisyon/QR menü modülü geçmiyor (ön muhasebe ürünü; "Bizim Sipariş" uygulaması var) — [Bizim Hesap](https://www.bizimhesap.com/); restoran QR modülü olmadığı kesin olarak doğrulanmadı.
- Yemeksepeti/Getir/Trendyol Go'nun masada sipariş veya "masada öde" girişimi için hiçbir birincil kaynak bulunamadı.

## 2. Ödeme zamanlaması: ön ödeme / açık hesap; hesap bölme; bahşiş; odaya yazdırma (otel)

### Takeaway
Operatörün "şimdi öde / çıkarken öde / odaya yaz" arasında seçim yapabildiğini anlatan **hiçbir yerli vendor sayfası bulunamadı**. Odaya yazdırma Adisyo'da (HotelRunner/HMS vb. entegrasyonuyla) POS tarafında var ama QR'dan misafirin kendisinin odaya yazdırması hiçbir vendor'da doğrulanamadı.

### Cited Findings
- Adisyo otel: "charge ve adisyonlarınızı anında odaya aktarın"; entegrasyon listesi sayfanın iki yerinde farklı: gövdede "HotelRunner, Hotelier, Butiksoft ve HMS", SSS'de "Hotel Runner, Hotel 101 ve HMS" (tutarsız). Oda servisi siparişleri aynı sistemden takip ediliyor; **QR ile odadan sipariş sayfada yok**. — [Adisyo otel](https://adisyo.com/otel-restoran-yazilimi-otel-yazilim-programi)
- Adisyo'da "Hotel Management" modülü yalnızca Pro pakette; ayrıca "Hotel Entegrasyonları" +₺445/ay ek modül. — [Adisyo fiyatlar](https://adisyo.com/fiyatlar)
- Adisyo müşteri referansları (vendor sitesinde): Zest "otel misafirlerimizin ekstreleri direkt hesaplarına gidiyor"; Lavantalı Konak "otel misafirlerimizin hesapları otomatik olarak otel yazılımına düşüyor". — [Adisyo](https://adisyo.com/)
- RestApp otel: misafir odadan, lobiden, restoran masasından, şezlongdan sipariş verebiliyor ("Guests can place orders from rooms", "...to sunbeds"); havlu/şampuan gibi ürünler de eklenebiliyor; **room charge ve PMS entegrasyonu sayfada yok**, yalnız genel "API Integration". — [RestApp otel](https://www.restapp.com/business-types/online-food-ordering-for-hotels/)
- RestApp bahşiş: "Let your customer add tips with payments". — [RestApp online payments](https://www.restapp.com/online-ordering/online-payments/)
- Masada Öde hesap bölme: tamamını öde, eşit böl veya "yediklerimi seç"; birden çok kişi aynı anda ödeyebiliyor, "çakışma önleme kilit sistemi"; bahşiş yalnızca günlük raporda "bahşiş toplamı" olarak geçiyor. Akış açık-hesap/sonda ödeme (mevcut adisyonu ödetme). — [Masada Öde](https://masadaode.com/)
- HesapKimde: "Hesap Bölme ve Online Ödeme" özelliği listeli, işleyiş anlatılmıyor. — [HesapKimde](https://hesapkimde.net/)
- GoPOS: misafir "Hesap İste" butonuna basar, talep masaüstü ekranında görünür (ödeme garson/kasa üzerinden kapanan açık hesap modeli). — [GoPOS QR menü](https://www.gopos.com.tr/karekod-qr-menu/)
- Simpra rezervasyon ürününde ön ödeme ve provizyon (authorization hold) seçenekleri var (rezervasyon için; masa QR'ı için değil). — [Simpra ana sayfa](https://www.simprasuite.com/)
- Kerzz'in otel çözümleri (rezervasyon, oda ve faturalandırma, kat hizmetleri, otel entegrasyon yönetimi) var; POS'tan odaya yazdırma veya QR ile odadan sipariş sayfada açıklanmıyor. — [Kerzz otel çözümleri](https://www.kerzz.com/cozum-detay/hotel-solutions)
- Protel ana sayfada OPERA Cloud ve Simphony Cloud birlikte sunuluyor; odaya yazdırma açıkça geçmiyor. — [Protel](https://www.protel.com.tr/)
- Akınsoft QR Menü "Kafe, restoran ve oteller için" deniyor ama Wolvox Otel entegrasyonu belirtilmiyor. — [Akınsoft QR Menü](https://www.akinsoft.com.tr/programlar/detay/qr-menu--iqr1)
- Menulux, Simpra QR, robotPOS, Jetrik sayfalarında hesap bölme ve bahşiş bilgisi yok. — [Menulux QR](https://www.menulux.com/restoran-otomasyonu/dijital-menu/karekod-qr-menu), [Simpra QR](https://simprasuite.com/restoran-otomasyonu/qr-menu/), [robotPOS QR](https://www.robotpos.com/qr-menu-sistemi), [Jetrik](https://sambapos.com/jetrik-qr-menu/)
- Mevzuat notu (ikincil, vendor blogu kaynaklı, doğrulanmalı): 30 Ocak 2026'dan itibaren servis/masa/kuver adı altında ek ücret talep edilmesinin yasaklandığı yazılıyor; bu, bahşişin gönüllü ve ayrı bir kalem olarak tasarlanması gerektiğine işaret eder. — [Tabbled blog](https://tabbled.com/blog/qr-menu-zorunlulugu-2026)

### Inferences
- "Kafe + üstünde otel" senaryosu için en yakın yerli rakip Adisyo Pro + Hotel Entegrasyonları'dır; ancak bu, garson/kasanın adisyonu odaya aktarması demek. Misafirin oda QR'ından sipariş verip "odama yaz" seçmesi ve operatörün ödeme zamanlamasını alan bazında (masa/oda) yapılandırması kamuya açık hiçbir yerli üründe görünmüyor; bu, en güçlü konumlandırma boşluğu.
- Hesap bölmede "kalem seçerek öde + eşzamanlı kilit" çıtasını küçük bir oyuncu (Masada Öde) koymuş; premium ürün en azından bunu ve müşteri tarafında bahşiş akışını sunmalı.

### Gaps
- Hiçbir vendor'da QR siparişinde ön ödeme zorunluluğu / sonda ödeme seçimi yapılandırması belgelenmiş değil; demo veya yardım merkezi (ör. akademi.adisyo.com) incelenmeli.
- Adisyo'nun otel PMS entegrasyon listesinin kesin hali (Hotelier/Butiksoft/Hotel 101) teyit edilemedi.
- Orwi App Store sayfası için özetleyici "hesap bölme, bahşiş" listeledi, ancak bu açıklama metninden mi geldiği doğrulanamadı; güvenilir olan yalnızca sipariş + Masterpass ödeme + puan.

## 3. QR ödemenin yazarkasa/ÖKC ve mali belge ile ilişkisi

### Takeaway
Hiçbir vendor, QR/online ödemeden sonra mali belgenin (ÖKC fişi, e-Arşiv, e-Adisyon) nasıl üretildiğini kamuya açık biçimde anlatmıyor; vendor'lar yalnızca genel "tüm yazarkasalarla entegre" ve "yönetmeliğe uyumlu" ifadeleri kullanıyor. En somut uyum iddiası Simpra Pay'de.

### Cited Findings
- Simpra Pay (vendor iddiası): "Simpra Pay is compatible with devices subject to Article 507 of the Tax Procedure Law and Revenue Administration standards"; "Simpra Pay simultaneously transmits sales information to the Revenue Administration during product sales"; ödeme sonrası dijital belge gönderimi. — [Simpra Pay](https://simprasuite.com/simprapay/)
- Menulux (vendor iddiası): "Mali mühürlü yazarkasa yönetmeliğine tam uyumlu", "Türkiye'deki tüm yazarkasa markaları" ile uyumlu, e-fatura/e-arşiv entegrasyonu; logolar Ingenico, Pavo, Beko, Hugin, Verifone. — [Menulux adisyon programı](https://www.menulux.com/restoran-otomasyonu/pos-sistemi/restoran-adisyon-programi)
- Adisyo'da yazarkasa entegrasyonu ayrı ücretli modül (+₺565/ay); QR ödemeyle ilişkisi anlatılmıyor. — [Adisyo fiyatlar](https://adisyo.com/fiyatlar)
- GoPOS ÖKC entegrasyonları: Ingenico, Beko, Hugin, PAX, Pavo, inPOS, Propay, Ödeal; QR menü sayfasında fiş/ÖKC ilişkisi yok. — [GoPOS](https://www.gopos.com.tr/), [GoPOS QR menü](https://www.gopos.com.tr/karekod-qr-menu/)
- RitaPOS ÖKC: "Inpos, PAX, Ingenico, Pavo, Paycell". — [RitaPOS](https://ritapos.com/)
- Masada Öde: "Her ödeme sonrası dijital fiş oluşur" (indirilebilir/yazdırılabilir); ÖKC entegrasyonu hakkında bilgi yok — bu "dijital fiş"in mali belge olup olmadığı belirsiz. — [Masada Öde](https://masadaode.com/)
- robotPOS QR sayfalarında yalnızca genel "Yazarkasa Entegrasyonu" bağlantısı var. — [robotPOS QR menü sipariş](https://www.robotpos.com/robotpos-cozum-uretir/qr-menu-siparis)
- Mevzuat çerçevesi (ikincil kaynak, vendor blogu): ÖKC–yazılım entegrasyonu zorunluluğu "01.10.2018 tarihinde yürürlüğe giren 483 Sıra nolu Tebliğ" ile; "Manuel giriş veya entegrasyonsuz kullanım yasal değildir"; ceza dayanağı VUK 353/8; 2026 için 125.000 TL ceza iddiası (resmi kaynakla doğrulanmadı). — [Oxymenu blog](https://oxymenu.com/blog/okc-nedir)
- İkincil kaynaklara göre adisyon ödeme belgesi yerine geçmez; ödeme karşılığında e-Fatura, e-Arşiv Fatura veya ÖKC fişi düzenlenmelidir; e-Adisyon zorunluluğu GİB'in yazılı bildirimi/duyurusuyla ve en az 3 ay süreyle başlar. — [Faturaport](https://faturaport.com/blog/e-donusum/e-adisyon-nedir-2026-guncel-rehber-kimler-kullanmak-zorunda), [RitaPOS e-adisyon](https://ritapos.com/e-adisyon/)
- Şikayetvar'da Adisyo–Beko yazarkasa entegrasyonu arızaları: "fişler yazar kasaya düşmemiş", "Beko X30TR Pos Cihazı Ödemeleri Kayıt Etmiyor". — [Şikayetvar Adisyo](https://www.sikayetvar.com/adisyo)

### Inferences
- Online (kartsız-ortam) QR ödemesi fiziksel ÖKC'den geçmediği için mali belge büyük olasılıkla e-Arşiv fatura veya ÖKC'ye "bilgi fişi/harici ödeme" olarak işlenerek çözülüyor; vendor'ların bunu yazmaması, konunun sahada işletme/mali müşavire bırakıldığını düşündürüyor. Yeni ürün "QR ödeme → otomatik e-Arşiv/ÖKC kaydı" akışını açıkça belgeleyerek güven farkı yaratabilir.
- Yazarkasa entegrasyonu, yerli POS'larda en çok şikayet üreten kırılgan nokta (Adisyo-Beko, SambaPOS-Beko, Simpra-Verifone, Menulux-Pavo); QR ödeme ürününün ÖKC'ye bağımlılığını azaltan (e-Arşiv tabanlı) bir tasarım operasyonel risk azaltır.

### Gaps
- GİB'in online/QR ödemede restoranlar için belge düzeni (e-Arşiv mi, ÖKC bilgi fişi mi) ve güncel tebliğ metni birincil kaynaktan okunamadı; mali müşavir/GİB teyidi şart.
- 125.000 TL ceza ve "brüt 5 milyon TL üzeri e-Adisyon zorunluluğu" iddiaları yalnızca vendor bloglarında; doğrulanmadı.

## 4. Fiyatlandırma (TRY) ve sözleşme koşulları

### Takeaway
Şeffaf TL fiyat veren yalnızca Adisyo ve GoPOS; diğerleri USD/EUR liste fiyatı (robotPOS, Simpra, Menulux "5 USD'den", SambaPOS, RestApp) veya "teklif al". QR modülü bedeli aylık ~₺187 (GoPOS) ile ~₺546 (Adisyo) arasında; hiçbir vendor QR ödeme için işlem komisyonu yayımlamıyor.

### Cited Findings (tüm fiyatlar 13.12.2026 erişim tarihli vendor sayfalarından)
- **Adisyo**: Lite (1-3 personel) ₺1.250/ay veya ₺12.500/yıl +KDV; Standart (4-7) ₺1.850/ay veya ₺18.500/yıl +KDV; Pro ₺2.580/ay veya ₺25.800/yıl +KDV (yıllık peşin). Ek modüller: QR Menü Entegrasyonu +₺546/ay; Yazar Kasa Entegrasyonu +₺565/ay; Hotel Entegrasyonları +₺445/ay; Veri Aktarımı & API +₺565/ay; Müşteri Sadakat Entegrasyonu +₺565/ay; Kiosk +₺2.500/ay; paket sipariş platformları +₺225–325/ay. 15 gün ücretsiz deneme, kart gerekmiyor. — [Adisyo fiyatlar](https://adisyo.com/fiyatlar)
- **GoPOS**: lisans ₺582,50/ay +KDV (3 kullanıcı dahil), yıllık %25 indirimle ₺5.242,50 +KDV; QR Menü ₺187/ay veya ₺1.683/yıl +KDV; "Online Satış + QR" ₺312,50/ay veya ₺2.812,50/yıl +KDV; ek kullanıcı ₺135–200/ay. "Kurulum ücreti ve sözleşme yoktur", 15 gün deneme, "İstediğiniz zaman iptal". — [GoPOS fiyatlandırma](https://www.gopos.com.tr/fiyatlandirma/), [GoPOS QR menü](https://www.gopos.com.tr/karekod-qr-menu/)
- **robotPOS** (USD liste, KDV hariç): QR Menü lisans ücretsiz, $25/şube/ay, kurulum ücretsiz; Web Order $25/şube/ay; air-POS ana kullanıcı lisansı $1.950 tek seferlik, ek terminal $750, mobil terminal $450; Kiosk Menü $2.950 + $15/şube/ay; 7x16 destek. — [robotPOS fiyatlandırma](https://www.robotpos.com/fiyatlandirma)
- **Simpra**: POS paketi €50/ay veya €500/yıl (KDV dahil); QR Menu paket özelliği olarak dahil listeleniyor; Simpra Pay ve Pay by Link fiyatı yok. — [Simpra fiyat](https://simprasuite.com/restaurant-software/pos-system/price/)
- **Menulux**: adisyon yazılımı "cihaz başına aylık 5 USD'den"; QR menü "aylık 5 USD'den başlayan lisans ücretleri" (çoklu dil, fotoğraf, geri bildirim dahil; garson çağırma, online sipariş, ödeme entegrasyonu ek ücretli); TL fiyat ve paket tablosu yok, "Teklif Al". — [Menulux QR fiyatları](https://www.menulux.com/restoran-otomasyonu/dijital-menu/karekod-qr-menu-fiyatlari), [Menulux adisyon](https://www.menulux.com/restoran-otomasyonu/pos-sistemi/restoran-adisyon-programi)
- **SambaPOS**: Jetrik QR Menu $99/yıl (sınırsız masa/ürün); V5 Pro $339 tek seferlik lisans (ikincil kaynak). — [Jetrik QR Menu](https://sambapos.com/jetrik-qr-menu/), [Menumigo karşılaştırma](https://menumigo.com/blog/restoran-yazilimi)
- **RestApp** (USD): Starter $29/ay (yıllık $359), Basic $49/ay, Advanced $99/ay veya yıllıkta $59/ay ($709/yıl); masadan sipariş (dine-in) tüm paketlerde ek ücretli add-on; sipariş komisyonu yok; 15 gün deneme; sayfa içi rakamlar yer yer tutarsız. — [RestApp pricing](https://www.restapp.com/pricing/)
- **RitaPOS**: kampanya fiyatları "yıllık 9.999 TL + KDV" (Paycell kampanyası), Uber Eats kampanyasında ilk yıl "4.999 TL + KDV"; ücretsiz planda günlük 20 sipariş sınırı. — [RitaPOS](https://ritapos.com/)
- **Akınsoft**: fiyat sayfada yok; restoran yönetimi kampanyası bitiş tarihi 31.12.2026. — [Akınsoft](https://www.akinsoft.com.tr/)
- **iyzico Fiziki POS**: kampanyalı %1,49 tek çekim (ilk 3 ay veya 200.000 TL), sonrası "%3,49 kampanyasız fiyat"; kampanya 01.10.2025–31.12.2026; ertesi gün hak ediş imkanı. — [iyzico fiziki POS](https://www.iyzico.com/isim-icin/fiziki-pos)
- Sektör aralığı (vendor blogu, kaynaksız): QR menü SaaS ₺200–2.500/ay (temel ₺200–500, orta ₺500–1.200, çok şubeli ₺1.500–2.500). — [Emixhas blog, Mayıs 2026](https://emixhas.com/blog/restoran-qr-menu-sistemi-maliyetler-2026/)
- Sözleşme/iptal sorun işaretleri: Adisyo'da kapanan işletmeden abonelik çekimine devam ("Kapanan Kafeden İzinsiz Kart Çekimi Ve 3585 TL İade Talebi"); Menulux'ta yıllık lisans indirimi tartışması; Simpra'da "2024 Faturamı Ödedim, 2026 Fark Faturası" ve ödeme uyarısı yapılmadan sistemin kapatılması. — [Şikayetvar Adisyo](https://www.sikayetvar.com/adisyo), [Şikayetvar Menulux](https://www.sikayetvar.com/menulux), [Şikayetvar Simpra](https://www.sikayetvar.com/simpra)

### Inferences
- Otel bağlantılı, yazarkasa entegre, QR'lı tam Adisyo kurulumu (Pro + QR + Yazar Kasa + Hotel Entegrasyonları) liste fiyatla yaklaşık ₺2.580 + 546 + 565 + 445 = ₺4.136/ay +KDV eder (hesaplama; Pro'ya dahil olan modüller nedeniyle gerçek teklif farklı olabilir). Premium bir ürün için referans tavan budur.
- Dövizle fiyatlama (robotPOS USD, Simpra EUR, Menulux USD) yaygın; TL sabit fiyat ve "fark faturası yok" taahhüdü KOBİ kafe için satış argümanı olabilir.

### Gaps
- QR online ödeme komisyonları (vendor payı + ödeme kuruluşu payı) hiçbir vendor'da yayımlanmamış.
- Kerzz, Protel/Simphony, Şefim, Pos365, Akınsoft, Logo/Mikro, Masada Öde, HesapKimde fiyatları kamuya açık değil veya okunamadı.
- Adisyo aylık fiyatlarının KDV dahil olup olmadığı sayfada net değil (yıllıkta "+KDV" yazıyor; ikincil kaynak aylık için de "+KDV" diyor — [Menumigo](https://menumigo.com/blog/restoran-yazilimi)).

## 5. Misafir deneyimi: üyelik/telefon zorunluluğu, diller, not/opsiyon, garson çağırma, sipariş durumu

### Takeaway
Tarayıcı tabanlı, uygulamasız deneyim standart; dil desteğinde Menulux (80+ dil, otomatik çeviri) öne çıkıyor; garson çağırma yaygın, hesap isteme ve sipariş durumu takibi yalnızca birkaç vendor'da (GoPOS) belgeli. Orwi ve Macellan uygulama+üyelik gerektiren istisnalar.

### Cited Findings
- Menulux: "Herhangi bir mobil uygulama yüklemenize gerek yoktur"; 80'den fazla dil ve otomatik çeviri; ürün görsel/video; garson çağırma "masa numarasını girerek" (yani masa otomatik tanınmıyor olabilir); sepet kontrolü. — [Menulux QR menü](https://www.menulux.com/restoran-otomasyonu/dijital-menu/karekod-qr-menu)
- robotPOS: misafirin "uygulama indirmesine ya da üye olmasına gerek yok; telefon kamerası yeterli"; çıkarılabilir/eklenebilir malzemeler, ücretli ekstralar, zorunlu seçim grupları ("1 adet seçim yapmalısınız"); ek ürün önerisi (upsell); "restoranda / paket" tercihi; "ürün adları ve açıklamalar her dilde gösterilir". — [robotPOS QR menü sipariş](https://www.robotpos.com/robotpos-cozum-uretir/qr-menu-siparis), [robotPOS QR menü sistemi](https://www.robotpos.com/qr-menu-sistemi)
- GoPOS: Türkçe, İngilizce, Arapça, Almanca, Rusça menü; garson çağırma ("Çağrı garsonun el terminaline ve kasaya anında düşer"); "Hesap İste"; düşük puanlı değerlendirmede yöneticiye bildirim; kiosk tarafında "fişteki QR ile" sipariş durumu takibi ("Alındı → Hazırlanıyor → Hazır"). — [GoPOS QR menü](https://www.gopos.com.tr/karekod-qr-menu/), [GoPOS](https://www.gopos.com.tr/)
- Adisyo: garson çağırma ("Müşterileriniz QR menü üzerinden garson çağırabilir"); çoklu dil ve para birimi (diller listelenmiyor); üyelik/telefon zorunluluğu bilgisi yok. — [Adisyo QR menü](https://adisyo.com/qr-kod-karekod-dijital-menu-tablet-menu-programi)
- Simpra: ek uygulama gerekmiyor; "Easy Waiter Calling"; sadakat müşterileri için "QR ID"; dil bilgisi QR sayfasında yok (POS paketinde çok dil desteği listeli). — [Simpra QR menü](https://simprasuite.com/restoran-otomasyonu/qr-menu/), [Simpra fiyat](https://simprasuite.com/restaurant-software/pos-system/price/)
- Jetrik: ürün etiketleri (acı, vegan, vejetaryen, deniz ürünü), malzeme listesi, stok durumuna göre menü, hazır temalar. — [Jetrik QR Menu](https://sambapos.com/jetrik-qr-menu/)
- Orwi: uygulama indirme zorunlu (iOS/Android); geliştirici beyanına göre konum, iletişim bilgisi ve kullanıcı kimliği toplanıyor (reklam, analiz, kişiselleştirme dahil); 7 dil (Türkçe, Almanca, Arapça, Estonca, Felemenkçe, Rusça, İngilizce). — [Orwi App Store](https://apps.apple.com/tr/app/orwi/id1505302046?l=tr)
- Macellan: markaya özel cüzdan oluşturma ve bakiye yükleme gerekiyor. — [Macellan](https://macellan.app/)
- Masada Öde: "Uygulama indirme yok, kayıt yok." — [Masada Öde](https://masadaode.com/)
- RestApp: misafire hazırlanıyor/yola çıktı durum bildirimi. — [RestApp otel](https://www.restapp.com/business-types/online-food-ordering-for-hotels/)
- Akınsoft: WhatsApp üzerinden sipariş oluşturma seçeneği. — [Akınsoft QR Menü](https://www.akinsoft.com.tr/programlar/detay/qr-menu--iqr1)

### Inferences
- Otel misafiri (yabancı turist) senaryosunda çıta: uygulamasız + üyeliksiz + en az 5 dil; Menulux'un 80+ dil/otomatik çeviri iddiası dil konusunda kıyas noktası.
- Canlı sipariş durumu takibi masa QR akışında neredeyse hiç belgelenmemiş; oda servisi için ("hazırlanıyor / yolda") net bir farklılaşma fırsatı.

### Gaps
- Hiçbir vendor'ın QR sipariş akışında telefon numarası/SMS doğrulaması isteyip istemediği belgelenemedi (demo gerekli).
- Ürün notu (serbest metin) desteği çoğu vendor'da belgelenmemiş.

## 6. Güvenlik: statik/dinamik QR, masa oturumu, personel onayı

### Takeaway
Belgelenen tek yaygın koruma Menulux'un konum doğrulaması; dinamik/dönen QR veya masa oturumu anlatan hiçbir POS vendor sayfası bulunamadı, robotPOS açıkça statik basılı QR kullanıyor. Personel onayı Adisyo'da ima ediliyor.

### Cited Findings
- Menulux konum doğrulama: siparişleri "belirlediğiniz mesafe içindeki müşterilerle" sınırlandırarak sahte/uzaktan siparişi önleme. — [Menulux QR menü](https://www.menulux.com/restoran-otomasyonu/dijital-menu/karekod-qr-menu)
- robotPOS: QR kod bir kez basılır; menü ve fiyat değişse de kod aynı kalır (statik QR); siparişli mod için masa/alan bilgisi gerekir. — [robotPOS QR menü sipariş](https://www.robotpos.com/robotpos-cozum-uretir/qr-menu-siparis)
- Adisyo SSS: siparişler işletmeye ulaşır ve "onaylanan siparişler ise doğrudan mutfağa aktarılır" (onayı personelin mi sistemin mi yaptığı açık değil). — [Adisyo QR menü](https://adisyo.com/qr-kod-karekod-dijital-menu-tablet-menu-programi)
- GoPOS: masa QR'ı ile genel menü QR'ı ayrı; genel QR'dan sipariş verilemez; "Kodlar işletmenize özeldir"; dinamik QR/konum bilgisi yok. — [GoPOS QR menü](https://www.gopos.com.tr/karekod-qr-menu/)
- Simpra: sipariş mutfağa ve POS'a aynı anda gider (onay adımı anlatılmıyor). — [Simpra QR menü](https://simprasuite.com/restoran-otomasyonu/qr-menu/)
- Masada Öde: eşzamanlı ödemede "çakışma önleme kilit sistemi"; 3D Secure. — [Masada Öde](https://masadaode.com/)
- Simpra şikayeti: uygulamada PIN adımı atlanarak hesap oluşturulabildiği iddiası; izinsiz açılan hesap şikayeti. — [Şikayetvar Simpra](https://www.sikayetvar.com/simpra)

### Inferences
- Statik QR + onaysız doğrudan mutfağa düşen sipariş, açık-hesap (sonda öde) modelinde sahte sipariş/"dine and dash" riskine açık; oda QR'ında odaya yazdırma için bu risk daha da kritik (başkasının odasına yazdırma). Oturum belirteci, konum/ağ doğrulama, oda için kimlik doğrulama (soyad + oda no veya PMS kontrolü) ve yapılandırılabilir personel onayı premium güvenlik farkı olur.

### Gaps
- Adisyo, Simpra, GoPOS, Kerzz/Orwi'nin QR güvenlik modeli (oturum süresi, QR yenileme) kamuya açık değil.

## 7. Kullanıcı şikayetleri ve övgüler

### Takeaway
Şikayetler QR modülünden çok çekirdek POS kararlılığı, yazarkasa/paket servis entegrasyon arızaları ve ulaşılamayan destek üzerinde yoğunlaşıyor; Simpra ve Menulux'ta görünen çözüm oranı çok düşük. QR'a özel şikayet az ama var (Simpra QR menü gece çökmesi, Menulux QR destek gecikmesi).

### Cited Findings
- **Adisyo** (Şikayetvar: 42 şikayet, 24 çözülen, yanıt oranı %24 [7/29]): 3–5 saatlik sistem kesintileri ve desteğe ulaşılamama (4–5 Ocak kayıtları); "Açılan Masalar Ve Kapanmayan Siparişler"; Beko POS entegrasyon hataları; destek hattında 32 dk bekleme; kapanan işletmeden abonelik çekimi; "Yanıltıcı Kampanya Koşulları". Sayfada QR menüye özel şikayet görünmüyor. — [Şikayetvar Adisyo](https://www.sikayetvar.com/adisyo)
- **Simpra** (Şikayetvar: görünen 18 şikayet, 2'si "Çözüldü"): 15 Kasım 2025 "Kafede POS ve QR menü sistemi gece sık çöküyor"; "Sürekli Çöküş Ve Yetersiz Destek" (8 Şubat); fiyatların görünmemesi/kendiliğinden sıfırlanması; Trendyol Yemek entegrasyonunda ~1 yıl süren sorun (7 şube); ~119.000 TL'lik cihaz+yazılım için tam iade talebi; Verifone cihaz fiş/ödeme sorunları; Protel Bilgisayar üzerinden alınan POS için 2 aydır iade yapılmaması. — [Şikayetvar Simpra](https://www.sikayetvar.com/simpra)
- **Menulux** (Şikayetvar: görünen 15 şikayet, 1'i "Çözüldü"): 22 Ekim 2025 QR menü yardım talebine bir gün dönüş yapılmaması; ~25.000 TL'lik mobil uygulamanın sözleşmedeki gibi teslim edilmemesi (12 Kasım); "Satış aşamasında ilgili, ödeme sonrası ilgisiz"; ~2 ay fiş yazdıramama; hisse devrinden sonra hizmet kalitesinin düştüğü iddiası; satışta baskı ve beklenmedik ek ücret iddiası. — [Şikayetvar Menulux](https://www.sikayetvar.com/menulux)
- **SambaPOS** (Şikayetvar: 1 şikayet): Beko X30 TR için 21.05.2026'da 5.199 TL'ye alınan entegrasyon aboneliği kullanılamıyor, iade/iptal cevapsız. — [Şikayetvar SambaPOS](https://www.sikayetvar.com/sambapos)
- **Orwi** App Store: 4,5/5 (124 değerlendirme); görünen yorumlar çoğunlukla 2020; övgü garson beklememek; bir yorum hangi mekanlarda geçtiğini soruyor; son sürüm 1.4.12 (21 Ekim). — [Orwi App Store](https://apps.apple.com/tr/app/orwi/id1505302046?l=tr)
- Övgü (vendor sitelerindeki referans yorumları, bağımsız değil): RitaPOS "Müşteriler masadan kendi siparişlerini veriyor, servis hızımız arttı"; Adisyo "makul ücretlendirmesi". — [RitaPOS](https://ritapos.com/), [Adisyo otel](https://adisyo.com/otel-restoran-yazilimi-otel-yazilim-programi)
- Beko/Token entegrasyon hizmeti için ödeme sonrası iletişim/fatura şikayeti. — [Şikayetvar Beko](https://www.sikayetvar.com/beko/odenen-entegrasyon-hizmetine-ait-fatura-tarafima-ulasmadi)

### Inferences
- Rakiplerin ortak zayıflığı destek erişilebilirliği ve yoğun saat kesintileri; premium konumlandırma için ölçülebilir SLA (yanıt süresi, çalışma süresi), çevrimdışı/geri düşme modu ve "satış sonrası ilgi" somut vaatlere dönüştürülebilir.
- QR'a özel şikayetin azlığı, QR sipariş/ödemenin sahada düşük kullanımına da işaret ediyor olabilir (kesin değil).

### Gaps
- Google Play yorumları, Ekşi Sözlük, Capterra/G2 yorum metinleri ve Reddit başlıkları okunamadı (arama ABD-ağırlıklı sonuç verdi; Capterra'da Adisyo profili var ama yorum metnine ulaşılamadı — [Capterra Adisyo](https://www.capterra.com/p/10049581/Adisyo/)).
- Kerzz için Şikayetvar sayfası ilgisiz (Vodafone) bir kayıt döndürdü; robotPOS, GoPOS, Şefim, Protel için şikayet verisi toplanmadı.
- Şikayetvar tarihlerinin bir kısmında yıl yok; 2026 içi olduğu varsayılabilir ama kesin değil.

## 8. Ölçek göstergeleri: müşteri sayısı iddiaları, yatırım, bilinen zincirler

### Takeaway
Vendor iddialarına göre en geniş KOBİ tabanı Adisyo'da (8.000+), zincir segmentinde robotPOS (80+ zincir marka) ve Kerzz (Big Chefs, Hilton vb.), otel-restoran üst segmentinde Protel/Simpra. Hiçbir sayı bağımsız doğrulanmadı; yatırım/fonlama verisi bulunamadı.

### Cited Findings (tümü vendor iddiası)
- Adisyo: "8.000+ işletmenin tercihi"; bir referans "30'dan fazla markamızın" Adisyo kullandığını söylüyor; API dokümantasyonu developers.adisyo.com. — [Adisyo fiyatlar](https://adisyo.com/fiyatlar), [Adisyo](https://adisyo.com/)
- Menulux: "3000+ İşletmenin Tercihi"; 2013'ten beri. — [Menulux adisyon](https://www.menulux.com/restoran-otomasyonu/pos-sistemi/restoran-adisyon-programi)
- Simpra Pay: 22 ülke, 4.500+ terminal, 115 milyon+ işlem, 3.000+ işletme; 2020 Altın PSM Ödülü; referans logoları 360 İstanbul, Emirgan Sütiş, Espresso Lab, Zorlu PSM, Beyaz Fırın, Fiko Ocakbaşı. — [Simpra Pay](https://simprasuite.com/simprapay/), [Simpra ana sayfa](https://www.simprasuite.com/)
- Protel: "4300+ müşteri" ve "7500+ müşteri" (hangi ürün grubuna ait olduğu belirsiz); Oracle Simphony Cloud ve OPERA Cloud. — [Protel](https://www.protel.com.tr/)
- robotPOS: 2003'ten beri "4000+" aktif işletme, "80+ zincir marka", "65+ canlı entegrasyon"; referans şube sayıları: Tavuk Dünyası 340+, Kahve Dünyası 340+, HD Holding 325+, Coffy 200+, Köfteci Ramiz 100+, Faruk Güllüoğlu 95+, Özsüt 90+, Green Salads 85+. — [robotPOS](https://www.robotpos.com/)
- Kerzz: 5000+ işletme, 20000+ kullanıcı, 15+ yıl, 10+ ülke; logolar Big Chefs, Cookshop, Beltur, Quick China, Hilton, Le Pain Quotidien. — [Kerzz](https://www.kerzz.com/)
- SambaPOS: "Over a hundred thousand restaurants around the world"; aynı sayfadaki sayaçlar (230 dil, 1230 ülke, 1.312.090 restoran) tutarsız/güvenilmez. — [SambaPOS](https://sambapos.com/)
- GoPOS: "10+ yıldır binlerce işletmenin güvendiği yerli yazılım" (sayı yok). — [GoPOS](https://www.gopos.com.tr/)
- Token: 1 milyondan fazla cihaza ulaştığı haberi. — [Capital](https://www.capital.com.tr/sektorler/teknoloji/token-1-milyondan-fazla-cihaza-ulasti)
- Pazar iddiası (vendor blogu, kaynaksız): Türkiye'de restoranların %72'si bir tür QR menü kullanıyor, yalnız %14'ü profesyonel sistem. — [Emixhas blog](https://emixhas.com/blog/restoran-qr-menu-sistemi-maliyetler-2026/)
- Araştırmada rastlanan ek oyuncular (derinlemesine incelenmedi): RestoPOS (Paycell/HopiPAY), NarPOS, MAPOS, JaviPos, 360Sipariş, Masadan, QRMenue, RestOS POS (Pavo entegre), Optimus POS, YemekPOS, QRPay, Karekod/QAR. — [RestoPOS](https://restopos.com.tr/qr-menu/), [NarPOS Paycell](https://narpos.com.tr/entegrasyon-detay/paycell), [MAPOS](https://mapos.com.tr/), [JaviPos](https://javipos.com/), [360Sipariş](https://360siparis.com/), [Masadan](https://www.masadan.com/), [QRMenue](https://qrmenue.com/tr), [RestOS POS](https://apps.apple.com/tr/app/restos-pos/id1666061370?l=tr)

### Inferences
- Tek şubeli "kafe + butik otel" hedefi için doğrudan rakip Adisyo (otel entegrasyonu + QR + TL fiyat) ve kısmen GoPOS/Menulux; robotPOS, Kerzz, Protel/Simpra zincir ve üst segment odaklı, bu müşteriye ağır ve pahalı kalır.
- Pazar çok parçalı (onlarca küçük QR/POS oyuncusu); farklılaşma özellik listesiyle değil, otel akışı + ödeme zamanlaması esnekliği + güvenilirlik/destek ile kurulmalı.

### Gaps
- Hiçbir vendor için güncel yatırım/fonlama, ciro veya bağımsız müşteri sayısı bulunamadı (Webrazzi/Egirişim aramaları sonuç vermedi).
- Pos365, Şefim, Logo Diva, Mikro restoran modülleri için ölçek verisi yok.
