# Türkiye'de bağımsız (POS üreticisi olmayan) QR menü / sipariş / ödeme ürünleri ve otel misafir-sipariş ürünleri (Aralık 2026)

Yöntem notu: Tüm sayfalar 13 Aralık 2026'da açıldı; aksi yazmadıkça fiyatların tarihi budur. Sayfalar bir özetleme aracıyla okundu, canlı demo menüler tarayıcıda elle gezilemedi (JS ile çalışan demolar içerik döndürmedi). Aşağıdaki özellik ve rakamların neredeyse tamamı **satıcının kendi sitesindeki iddiadır**; bağımsız doğrulama yoktur. "Sayfada yok" ifadesi "özellik yok" anlamına gelmez, yalnızca kamuya açık sayfada geçmediğini gösterir.

## 1. Kapsam: kim yalnızca menü, kim sipariş, kim ödeme? Otel tarafında oda servisi, odaya yazma, misafir doğrulama, PMS

### Takeaway
Pazar üç kümeye ayrılıyor: (a) ucuz "QR menü + opsiyonel sipariş" araçları (MONU, karekod.org/QAR, Qrmen, QR Servisim, QrMenum), (b) sipariş + masada ödeme + hesap bölüşme sunan küçük yeni ürünler (QRPay, Masada Öde, QRBasket, Hızlıyo, FineDine), (c) otel misafir portalları (INROOM, LobiSuite, Misago, Otelora, HotelShifter, Elektraweb Misafir Mobil). Odaya yazmayı PMS'e folyo kaydı olarak açıkça iddia eden bağımsız ürün yalnızca INROOM; diğerleri ya "oda hesabına işlenir, tahsilatı işletme yapar" diyor ya da hiç sipariş almıyor.

### Cited Findings

**Restoran/kafe tarafı**
- FineDine (Türk kökenli, 2016 kuruluş): QR ve tablet menü, sipariş paneli, "hızlı ödeme", bahşiş, servis talepleri, rezervasyon, web sitesi, CRM tek pakette; en düşük planda bile sipariş ve ödeme listeleniyor — [FineDine fiyatlandırma](https://www.finedinemenu.com/tr/fiyatlandirma/)
- FineDine otel sayfası: misafir QR menüden havlu/yastık gibi oda içi talep ve havuz/plajda temassız sipariş verebiliyor; sayfada odaya yazma, misafir doğrulama, PMS, ödeme sağlayıcı geçmiyor — [FineDine oteller](https://www.finedinemenu.com/tr/oteller/)
- FineDine sipariş+ödeme sayfasındaki DCO Hotels referansı: her misafire oda numarasına bağlı QR veriliyor ve siparişler doğrudan odaya işleniyor (müşteri alıntısı, mekanizma anlatılmıyor) — [FineDine QR sipariş ve ödeme](https://www.finedinemenu.com/tr/qr-kod-siparis-ve-odeme/)
- Hotel Tech Report'ta FineDine için listelenmiş entegrasyon yok (PMS/POS/ödeme), 0 yorum — [Hotel Tech Report](https://hoteltechreport.com/food-and-beverage/mobile-ordering-room-service/finedine)
- QRPay (qrpaytr.com): kendini QR masa siparişi, bölüşmeli ödeme, mutfak ekranı ve adisyonu tek platformda birleştiren restoran yönetim sistemi olarak tanıtıyor (yalnızca arama sonucu özetinden; site SSL hatası verdi, açılamadı) — [QRPay](https://qrpaytr.com/)
- Masada Öde (İzmir, Halıcıoğlu Yazılım Danışmanlık ve Ticaret Ltd. Şti.): yalnızca masada ödeme katmanı; mevcut POS'un üstüne oturuyor, entegrasyon olarak Adisyo adı geçiyor; otel desteği yok — [Masada Öde](https://masadaode.com/)
- QRBasket: QR menü, masadan sipariş, canlı adisyon, ödeme, mutfak/garson panosu, Telegram bildirimi; hedef "Restoran · Kafe · Bar · Otel"; oda yönetimi ve kat/oda bazlı ayrı menü destekliyor ama odaya yazma gibi otel özelliği listelenmiyor — [QRBasket](https://qrbasket.com/)
- Hızlıyo (Hızlıyo Teknoloji A.Ş.): QR menü, masadan sipariş, parçalı ödeme, garson çağırma, mutfak entegrasyonu; otel desteği yok — [Hızlıyo QR masa siparişi](https://hizliyo.com/qr-masa-siparis)
- karekod.org (QAR Akıllı Menü): ücretsiz reklamlı QR menü + ücretli "Yeni Nesil Ayrıntılı QR Menü"; sipariş ve online ödeme ayrı aylık paketler — [karekod.org](https://karekod.org/), [karekod.org fiyat yazısı](https://www.karekod.org/blog/qr-menu-fiyati/)
- MONU: QR menü platformu; masadan sipariş yalnızca "+" paketlerde, "menüden ödeme alınmaz, hesap kasada ödenir" — [MONU fiyatlandırma](https://www.monu.com.tr/fiyatlandirma)
- Qrmen.tr: QR menü + opsiyonel modüller (masadan sipariş, KDS, kiosk, sadakat, POS entegrasyonu, online kart ödeme, Alman usulü, bahşiş, garson çağır); otel sayfasında çoklu outlet, oda içi sipariş, 32 dil — [Qrmen](https://www.qrmen.tr/)
- QR Servisim: QR menü, masadan sipariş, garson çağırma, hesap isteme, sipariş takibi; ödeme akışı tarif edilmiyor — [QR Servisim](https://qrservisim.com/)
- Narmenu: sipariş, garson çağırma, hesap isteme var; ödeme online değil, garson POS ile masaya geliyor (arama özeti) — [Narmenu](https://www.narmenu.com/en)
- QrMenum (qrmenum.app): otelde yalnızca menü gösterimi; "Oda servisi siparişi odadaki telefondan alınır ve otelin mevcut işleyişiyle hesaba yazılır" — [QrMenum otel yazısı, 10 Ağustos 2026](https://qrmenum.app/blog/otel-restorani-qr-menu-5-yildiz-standardi-2026)
- Macellan SuperApp: işletmeye özel ön yüklemeli dijital cüzdan, QR menü, "Dijital Menü ve Sipariş", hediye kartı, sadakat; SuperPOS/SuperKiosk ve yazarkasa/ÖKC entegrasyonu listeleniyor — [Macellan dijital cüzdan](https://macellan.app/en/isletmen-icin/ozellikler/dijital-cuzdan)
- Macellan SuperApp'te cüzdan bazlı sipariş özelliği 29 Ağustos 2024 tarihli 2.6.0 sürümüyle eklendi; kasaya gitmeden uygulamadan sipariş ve ödeme (arama özeti, App Store sürüm notları) — [App Store](https://apps.apple.com/us/app/macellan-superapp/id1553747714)
- Qlub: Pay-at-Table, Order-and-Pay, dijital menü, ödeme linki, SoftPOS, bahşiş; **kendi sitesindeki 14 ülkelik listede Türkiye yok**, Türkiye'ye özel sayfa yok, qlub.io/tr 404 veriyor — [qlub.io](https://qlub.io/)
- Menumiz: POS platformu; bölge seçicide yalnızca Avustralya, Kanada, Malezya, ABD var, Türkiye yok — [menumiz.com](https://www.menumiz.com/)
- Resta.Run: bağımsız QR ürünü değil, "Restoranlar için bulut tabanlı adisyon ve POS platformu"; 33 modül arasında QR menü ve markalı bir "Otel Sistemi" (indirmeden açılan misafir uygulaması, talepler ilgili departmana düşüyor) var — [resta.run](https://resta.run/)

**Otel tarafı**
- INROOM (inroom.com.tr; footer'da "INROOM Teknoloji A.Ş."): odadaki QR ile menü ve sipariş, departmana anlık bildirim, misafire canlı durum; ödemenin "oda hesabına" otomatik yazıldığı ve "PMS'e otomatik folyo yazılır" iddiası; ElektraWeb, Opera, Fidelio adları geçiyor; "Hesap yok, uygulama yok, sürtünme yok"; açık bir misafir doğrulama adımı tarif edilmiyor — [INROOM](https://inroom.com.tr/)
- INROOM'un geliştiricisi Marmaris merkezli olarak tanıtılıyor (UZVİ Software) — [uzvi.net](https://www.uzvi.net/hizmet/inroom-qr-kodlu-oda-ici-dijital-hizmet-sistemi)
- LobiSuite: otel/apart/pansiyon için oda servisi siparişi + misafir talepleri; restoran/kafe/plaj barı için yalnızca "Sepetsiz, sipariş almadan görüntülenen dijital menü"; oda servisi siparişi oda hesabına işleniyor, tahsilatı işletme yapıyor; "Misafir, tanımlı bir oda numarası girmeden ne içeri girebilir ne de istek gönderebilir"; PMS/POS entegrasyonu sayfada yok — [LobiSuite](https://lobisuite.com/)
- MONU otel portalı: oda QR'ı ile menü, WiFi/TV, tesisler, housekeeping talebi, geri bildirim; "Sepet ve online ödeme yoktur", misafir menüdeki telefon linkiyle arıyor; "MONU PMS, POS veya oda otomasyonu değildir" — [MONU otel](https://www.monu.com.tr/otel-icin-qr-menu)
- Misago (AppLabco): white-label misafir uygulaması; "Odadan sepet oluşturun, siparişi gönderin; mutfağa anında düşer"; odaya yazma sayfada yok; "Şu an Misafir Uygulaması bağımsız çalışıyor; PMS entegrasyonu yol haritamızda"; online check-in rezervasyon kodu + soyadı ile — [Misago](https://misago.com.tr/pages/urunler/misafir-uygulamasi/)
- Otelora: misafir portalı + talep/görev yönetimi; oda servisi ve minibar kataloğu "pilotta kullanılabilir"; canlı tahsilat, POS ve oda hesabı bağlantıları "ayrıca kabul edilir"; kişisel işlemler "konaklama doğrulandıktan sonra" açılıyor (yöntem belirtilmemiş) — [Otelora](https://otelora.com/)
- HotelShifter: QR misafir uygulaması ("QR okutarak şifresiz giriş"), oda servisi, tesis rezervasyonu, kendi panelinde rezervasyon/folyo; ayrıca "QR Menü ile Sipariş" ve "NFC ile Sipariş" özellikleri — [HotelShifter](https://hotelshifter.com/solutions/motel)
- Elektraweb Misafir Mobil: restoran, bar ve mağaza ürünleri tek menüde; "Oda servisi ve mağaza siparişi: odaya, şezlonga ya da plaja teslimat"; telefon/e-posta doğrulama ve önceki konaklamalarla otomatik eşleşme; online check-in, dijital anahtar; folyoya yazma bu sayfada açıkça geçmiyor — [Elektraweb Misafir Mobil](https://www.elektraweb.com/misafir-uygulamasi/)
- Elektraweb SmartMenü: masadan QR sipariş, garson çağırma, hesap isteme, telefondan online ödeme, parçalı ödeme, bahşiş; yeni nesil yazarkasa POS, mutfak ve rezervasyon entegrasyonu; oda servisi/folyo bu sayfada geçmiyor — [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/)
- HotelRunner POS: QR menü (çoklu menü tek QR, alerjen, çok dil, stok bitince gerçek zamanlı güncelleme), "HotelRunner PMS ile tam entegre"; misafirin kendi cihazından sipariş vermesi, oda servisi ve odaya yazma sayfada tarif edilmiyor — [HotelRunner POS](https://hotelrunner.com/tr/urunler/hotelrunner-pos/)
- Sedna360 (KOD Yazılım): Sedna otel yönetimine bağlı bulut misafir ilişkileri modülü; misafire dönük QR menü/oda servisi kanıtı bulunamadı (arama özeti) — [KOD Yazılım Sedna360](https://www.kod.com.tr/Product/Sedna360)
- Hotel Linkage: ürün listesinde "HOTEL APP", RecepAI (concierge/receptionist) ve "linkagepay" adları var, açıklama yok; odaya yazma/oda servisi geçmiyor — [Hotel Linkage](https://www.hotellinkage.com/)
- Portoege (İzmir, butik otel/beach club; kapsam dışı sayılabilecek küçük ajans ürünü): "Misafir QR'dan sipariş verir, mutfak ekranında takip eder; oda servisi ve restoran ekstraları folio'ya otomatik yazılır" — [Portoege](https://portoege.com/)

### Inferences
- "Odaya yaz"ı gerçek PMS folyo kaydıyla yapan bağımsız Türk ürünü çok az; çoğu "oda numarası gir, resepsiyon elle işlesin" seviyesinde. Bu, hedef ürün için hem fırsat hem entegrasyon riski.
- PMS üreticilerinin (Elektraweb, HotelRunner) kendi QR/misafir modülleri, o PMS'i kullanan otelde en güçlü rakip; bağımsız ürünün avantajı kafe tarafındaki ödeme deneyimi olur.
- INROOM sayfasındaki referans otel adları (Grand Otel, Sunrise Resort, Aqua Palace, Blue Lagoon, Crystal Deluxe vb.) jenerik görünüyor; gerçek müşteri olup olmadıkları şüpheli ve PMS entegrasyon iddiası teyide muhtaç.

### Gaps
- Qlub'ın Türkiye'de hâlen faal olup olmadığı doğrulanamadı: kendi sitesi Türkiye'yi listelemiyor; bir 2025 kaynağı Türkiye'yi pazarlar arasında sayıyor (aşağıda 7. bölüm). Türkiye'de Qlub kullanan mekân bulunamadı.
- QRPay sitesi açılamadı (TLS hatası); yalnızca arama özetine dayanıyor.
- Otello (otel PMS), B4Checkin, Duve ve Canary'nin Türkiye varlığı araştırılamadı; otello.com.tr bir otel tekstili sitesi çıktı, sedna.com.tr bir barkod donanım distribütörü çıktı (yanlış alan adları). Bu ürünler için bulgu yok.
- "Menü Dijital", "QR Menüm", "Garson.app", "Tapu" ve Pisano'nun QR'a bağlı geri bildirim eklentisi için doğrulanmış sayfa açılamadı; bu adlarla eşleşen net bir ürün teyit edilemedi.
- Elektraweb ve HotelRunner'da QR siparişin folyoya nasıl yazıldığı kamuya açık sayfalarda anlatılmıyor.

## 2. Ödeme zamanlaması, hesap bölüşme, bahşiş, ödeme sağlayıcı, paranın kime gittiği, yazarkasa/ÖKC ve e-Arşiv

### Takeaway
Hiçbir ürün "ödeme zamanlamasını konum bazında işletme belirler" (şimdi öde / çıkarken öde / odaya yaz) şeklinde bir kural motoru anlatmıyor; en yakını Qrmen'in "sipariş anında kartla öde" ile "Açık Hesap" seçeneklerini ayrı modül olarak sunması. ÖKC/yazarkasa ve e-Arşiv konusu, masada ödeme satan ürünlerin neredeyse hepsinde sayfada hiç ele alınmıyor; bu pazarın en belirgin boşluğu.

### Cited Findings
- Qrmen: online kart ödeme opsiyonel modül, "Açılırsa PayTR ayarları görünür ve müşteri sipariş anında kartla ödeyebilir"; ayrıca "Açık Hesap" siparişi ve beach club sayfasında gün sonu ödeme; Alman usulü ve bahşiş ayrı ücretli modüller; ÖKC/e-Arşiv geçmiyor — [Qrmen](https://www.qrmen.tr/)
- Masada Öde: müşteri masa QR'ını okutunca ödeme başlıyor; tamamını öde, eşit böl veya "yediklerimi seç"; eşzamanlı ödemeler için "çakışma önleme kilit sistemi"; kart ödemesi için İyzico 3D Secure, ayrıca PayTR logosu; kasa paneline WebSocket ile canlı güncelleme; "Dijital Fiş" var ama mali uyum iddiası yok; paranın kime yattığı ve komisyon yazmıyor — [Masada Öde](https://masadaode.com/)
- QRBasket: tamamını, pay veya özel tutar ödeme; kalan bakiye sunucuda hesaplanıyor, "fazla ödeme kabul edilmez"; "adisyon ancak tamamı ödendiğinde kapanır"; bahşiş %5/%10/%20 + özel tutar, "Bahşiş ürün tutarından ayrı takip edilir ve raporlanır"; nakit, kart, online ve yemek kartları (Sodexo/Pluxee, Multinet, Setcard, Metropol) adisyona kaydediliyor; ödeme sağlayıcı ve ÖKC belirtilmemiş, "Mevcut kasanızla birlikte kullanmak için iletişim formundan bize yazın" — [QRBasket](https://qrbasket.com/)
- QRPay: eşit, ürün bazlı veya özel tutarla bölüşme, bahşiş dahil veya kısmi ödeme; yalnızca QR akışından geçen işlemlerde %1,49 komisyon, %0,79'a kadar düşüyor (arama özeti; site açılamadı) — [QRPay](https://qrpaytr.com/)
- Hızlıyo: hesap masada kapatılıyor, ön ödeme belirtilmemiş; parçalı ödemede "Tutarlar opsiyoneldir - boş bırakılırsa garson elden bölüştürür"; yemek kartları geniş (Multinet, Sodexo, Setcard, Ticket Restaurant, Metropol, TokenFlex, Winwin, Paye, Pluxee); ÖKC yazarkasa POS ve e-Arşiv (İşNet) ayrı ürün olarak listeleniyor — [Hızlıyo](https://hizliyo.com/qr-masa-siparis)
- FineDine: "Anında Mobil QR Ödeme" ve bahşiş (hazır tutarlar veya elle); Büyüme planında "ön ödeme tahsilatı"; ödeme sağlayıcı, para akışı, komisyon, hesap bölüşme ve fiş sayfalarda yok — [FineDine hızlı ödeme](https://www.finedinemenu.com/tr/hizli-mobil-qr-odeme/), [FineDine fiyatlandırma](https://www.finedinemenu.com/tr/fiyatlandirma/)
- FineDine 2023'te SaaS'a ek olarak komisyon bazlı gelir modeli eklemeyi planladığını açıkladı — [Webrazzi, 27 Mart 2023](https://webrazzi.com/2023/03/27/finedine-kopru-yatirim-turunda-500-bin-dolar-yatirim-aldi/)
- Elektraweb SmartMenü: sanal POS, kart ve havale/EFT ile online ödeme; parçalı ve tam ödeme; bahşiş %5/%10/%15 veya özel; sağlayıcı ve ödeme anı belirtilmemiş; e-fatura/ÖKC açıklaması yok — [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/)
- HotelRunner POS: kısmi ve bölünmüş ödeme, çoklu para birimi, "e-fatura ve EFTPOS sistemlerini entegre edin" — [HotelRunner POS](https://hotelrunner.com/tr/urunler/hotelrunner-pos/)
- karekod.org: QR Ödeme Sistemi ile müşteri menü üzerinden kredi kartıyla online ödüyor; sağlayıcı belirtilmemiş — [karekod.org fiyat yazısı, 17 Kasım 2026](https://www.karekod.org/blog/qr-menu-fiyati/)
- MONU: "menüden ödeme alınmaz, hesap kasada ödenir" — [MONU fiyatlandırma](https://www.monu.com.tr/fiyatlandirma)
- LobiSuite: "Online ödeme ve komisyon yok."; oda servisi oda hesabına işleniyor — [LobiSuite](https://lobisuite.com/)
- Macellan SuperApp: ön yüklemeli model; "Every amount loaded by customers is instantly transferred to your account"; iadeler cüzdana yapılabiliyor; Sanal POS, kart saklama ve yazarkasa/ÖKC entegrasyonu listeleniyor; komisyon oranı ve e-para lisansı sayfada yok — [Macellan](https://macellan.app/en/isletmen-icin/ozellikler/dijital-cuzdan)
- Resta.Run (POS, karşılaştırma için): PayTR, iyzico, Sipay, Moka United, Param ve 8 banka sanal POS'u, 3D Secure; "Kendi kanalından gelen siparişten Resta.Run pay almaz"; para doğrudan işletmenin kendi sağlayıcısına gidiyor; e-Fatura/e-Arşiv Pro planda — [resta.run](https://resta.run/)
- MenuBu (POS, karşılaştırma için): misafir restoran/lobi bar/havuz adisyonunu "Oda Numarasına Yaz" ile konaklama hesabına aktarıyor, tahsilat "resepsiyondaki çıkış anında" tek kalem — [MenuBu, 7 Ekim 2026](https://menubu.com.tr/blog/otel-restoran-oda-servisi-pms-adisyon-entegrasyonu)
- YepPOS (POS, karşılaştırma için): QR'da sipariş onayından sonra ödeme, onay gelince sipariş mutfağa düşüyor (ön ödemeli akış); sayfada "Yazarkasa POS entegrasyonu zorunlu" başlıklı videoya link var ama QR ödemenin fişe nasıl bağlandığı anlatılmıyor — [YepPOS, 11 Ekim 2025](https://www.yeppos.com/qr-kod-ile-odeme-alan-restoran-yazilimi-yeppos/)
- Qlub (2022): uygulama/kayıt gerektirmeyen QR ödeme, Apple Pay, kart, BNPL, hesap bölüşme ve bahşiş — [Webrazzi, 8 Şubat 2022](https://webrazzi.com/2022/02/08/qlub-17-milyon-dolar-yatirim/)

### Inferences
- Türk ürünlerinde yaygın kalıp "kendi iyzico/PayTR üye işyeri hesabını bağla" (para doğrudan işletmeye); Resta.Run bunu açıkça söylüyor, Qrmen PayTR ayarını işletmeye açıyor. QRPay'in yüzde komisyonu, ödemeyi kendi üzerinden geçiren (pazaryeri/alt üye işyeri) bir model olabileceğini düşündürüyor ama doğrulanmadı.
- Hesap bölüşmede "eşit / ürün seç / özel tutar" üçlüsü ve eşzamanlı ödeme kilidi artık küçük ürünlerde bile standart; farklılaşma buradan değil, ödeme zamanlaması kuralları ve mali belge akışından gelir.
- Sanal POS ile masada alınan ödemenin ÖKC fişi/e-Arşiv ile nasıl eşleştiği hiçbir bağımsız üründe açıklanmıyor; premium ürün bunu açıkça çözer ve anlatırsa ayrışır.

### Gaps
- Hangi ürünün ödemeyi kendi hesabında toplayıp işletmeye sonradan aktardığı (ve BDDK/ödeme kuruluşu statüsü) hiçbir sayfada yazmıyor.
- FineDine'ın Türkiye'de hangi sanal POS/ödeme kuruluşlarını desteklediği bulunamadı.
- Ödeme zamanlamasını masa/oda/bölge bazında kurala bağlayan bir ürün bulunamadı; bu "yok" sonucu yalnızca kamuya açık sayfalara dayanıyor.

## 3. Fiyatlar (TRY/USD, tarihiyle)

### Takeaway
Menü-yalnız paketler aylık ~200–700 TL, sipariş içeren paketler ~700–2.500 TL, FineDine 900–3.525 TL/ay (yıllık faturalı), otel portalları 1.250–5.000 TL/ay (MONU) ile 9.900–29.900 TL/ay + KDV (Otelora) arasında. Masada ödeme odaklı ürünler (Masada Öde, QRBasket, Hızlıyo) fiyat yayımlamıyor; QRPay yüzde komisyonla çalışıyor.

### Cited Findings
Tüm fiyatlar 13 Aralık 2026'da sayfada görülen fiyattır (ayrıca tarih verilenler hariç).
- FineDine: Başlangıç ₺900/ay, Büyüme ₺2.025/ay, Premium ₺3.525/ay; yıllık faturalı fiyat (yıllıkta %20 indirim); Başlangıç 100 ürün, 20 masa, 1.000 sipariş/ay, 1 dil; Büyüme 50 masa, 1.500 sipariş/ay, çok dil, ön ödeme tahsilatı; Premium sınırsız — [FineDine fiyatlandırma](https://www.finedinemenu.com/tr/fiyatlandirma/)
- MONU restoran (KDV dahil, aylık): Free ₺0, Starter ₺249, Pro Single ₺699, Pro Multi ₺1.299, Pro Single+ ₺999 (masadan sipariş), Pro Multi+ ₺1.799, Enterprise ₺2.499; yıllıkta ~%17 avantaj — [MONU fiyatlandırma](https://www.monu.com.tr/fiyatlandirma)
- MONU otel (aylık): Otel Basic ₺1.250, Starter ₺2.250, Pro ₺3.250, Enterprise ₺5.000; yıllıkta 12 yerine 10 ay; "Fiyatlar oda sayısına göre değişmez." — [MONU otel](https://www.monu.com.tr/otel-icin-qr-menu)
- karekod.org (17 Kasım 2026 tarihli yazı): QR Menü Paketi 3.500 TL tek seferlik "ömür boyu kullanım"; QR Sipariş Sistemi 350 TL/ay; QR Ödeme Sistemi 450 TL/ay; ücretsiz reklamlı menü kampanyası 31 Aralık 2026'ya kadar — [karekod.org fiyat yazısı](https://www.karekod.org/blog/qr-menu-fiyati/)
- Qrmen (yıllık): Standart ₺1.990, Plus ₺3.990, Ultimate ₺6.990, Premium ₺9.990; ekler ayrı: Alman usulü +500 ₺/yıl, bahşiş +300 ₺/yıl, garson çağır +500 ₺/yıl, çok dil +1.000 ₺/yıl, kiosk ₺3.000 — [Qrmen](https://www.qrmen.tr/)
- QR Servisim: 699 TL/ay; 6.999 TL/yıl; 10.999 TL tek seferlik ömür boyu; tüm planlarda aynı özellikler — [QR Servisim](https://qrservisim.com/)
- Narmenu: sipariş + garson çağır + hesap iste planı yıllık 9.990 TL + KDV (arama özeti) — [Narmenu](https://www.narmenu.com/en)
- EnoMenu (4 Temmuz 2026): Lokanta 199 TL/ay (yalnızca menü), Restoran 699 TL/ay (sipariş, 30 masa), Marka 1.299 TL/ay, Zincir 2.499 TL/ay; yıllık = 10 aylık — [EnoMenu](https://www.enomenu.com/blog/qr-menu-fiyatlari-2026)
- Aynı yazıdaki rakip fiyatları (4 Temmuz 2026, ikincil kaynak): Menü Hazırla Pro 300 TL/ay (yıllık 2.500 TL); menukolay.net, Menüm.co ve ProMenü ücretsiz başlangıç planı — [EnoMenu](https://www.enomenu.com/blog/qr-menu-fiyatlari-2026)
- Menümebak: ücretli planlar yıllık 7.500 TL'den başlıyor (arama özeti) — [Menümebak](https://menumebak.com/)
- QRPay: aylık ücret görülmedi; QR akışından geçen ödemede %1,49, hacimle %0,79'a kadar (arama özeti) — [QRPay](https://qrpaytr.com/)
- Elektraweb SmartMenü: masa başına aylık €1; sınırsız masa ve QR; 24 saatte kurulum iddiası — [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/)
- Otelora (KDV hariç, aylık, 50 odaya kadar): Dijital 9.900 TL (+100 TL/oda), Operasyon 19.900 TL (+200 TL/oda), Plus 29.900 TL (+300 TL/oda); ilk 30 gün seçili modüller ücretsiz — [Otelora](https://otelora.com/)
- Resta.Run POS (KDV dahil; karşılaştırma için): 1.190 / 2.190 / 3.290 / 4.990 ₺ aylık; yıllık 11.900–49.900 ₺; 30 gün ücretsiz — [resta.run](https://resta.run/)
- Fiyat yayımlamayanlar: Masada Öde ("Fiyat almak" için iletişim), QRBasket ("Aylık taahhüt yok", "Kurulum ve eğitim dahil"), Hızlıyo ("Kurulum ve aylık sabit ücret yok. Sadece kullandığın kadar öde."), INROOM (15 gün ücretsiz), LobiSuite, Misago ("oda sayınıza göre hesaplanır"), HotelShifter, Elektraweb Misafir Mobil, HotelRunner POS — [Masada Öde](https://masadaode.com/), [QRBasket](https://qrbasket.com/), [Hızlıyo](https://hizliyo.com/qr-masa-siparis), [INROOM](https://inroom.com.tr/), [Misago](https://misago.com.tr/pages/urunler/misafir-uygulamasi/)
- İkincil bir 2026 rehberi: yalnızca menü paketleri 199–599 TL/ay, sipariş + POS entegrasyonlu sistemler 699–2.500 TL/ay bandında (arama özeti) — [EnoMenu](https://www.enomenu.com/blog/qr-menu-fiyatlari-2026)

### Inferences
- Tek şubeli kafe için "sipariş + ödeme" tavan fiyatı bugün FineDine Premium (~3.525 TL/ay); premium konumlanan yeni ürünün bu seviyenin üstünü haklı çıkarması için otel + ödeme kuralları + mali belge akışı gibi başka kimsenin sunmadığı bileşenleri öne koyması gerekir.
- Otel portallarında fiyat aralığı çok geniş (1.250 TL ile 29.900 TL/ay); otel alıcısının ödeme istekliliği kafe alıcısından belirgin biçimde yüksek.
- Komisyon modeli (QRPay) ve "kullandığın kadar öde" (Hızlıyo) sabit aboneliğe alternatif olarak pazarda mevcut.

### Gaps
- FineDine'ın aylık (yıllık taahhütsüz) fiyatı ve sipariş limiti aşım ücreti sayfada görünmüyor; USD fiyatı kontrol edilmedi.
- Fiyatların KDV dahil olup olmadığı FineDine, Qrmen, QR Servisim, karekod.org için belirtilmemiş.
- Masada ödeme ürünlerinin (Masada Öde, QRBasket) fiyatı öğrenilemedi.

## 4. Misafir deneyimi: kayıt/telefon, diller, opsiyon ve not, garson çağırma, sipariş takibi, demo kalitesi

### Takeaway
Hemen hepsi "uygulama yok, üyelik yok" vaat ediyor; garson çağırma ve hesap isteme yaygın, misafire dönük canlı sipariş durumu ise az üründe açıkça var. Demo menüler bu araştırmada içerik olarak gezilemedi; yalnızca MONU'nun otel demosunun giriş ekranı görülebildi ve sipariş içermeyen sade bir bilgi portalı çıktı.

### Cited Findings
- Kayıt gerektirmediğini açıkça söyleyenler: Masada Öde ("Uygulama indirmeye gerek yok, kayıt yok"), QRBasket ("Uygulama indirme, üyelik ya da şifre gerekmez"), Hızlıyo ("uygulama indirmesi gerekmez, menü tarayıcıda açılır"), INROOM ("Hesap yok, uygulama yok, sürtünme yok") — [Masada Öde](https://masadaode.com/), [QRBasket](https://qrbasket.com/), [Hızlıyo](https://hizliyo.com/qr-masa-siparis), [INROOM](https://inroom.com.tr/)
- Elektraweb Misafir Mobil telefon/e-posta doğrulaması istiyor; Macellan SuperApp ayrı bir tüketici uygulaması ve cüzdan gerektiriyor — [Elektraweb Misafir Mobil](https://www.elektraweb.com/misafir-uygulamasi/), [Macellan](https://macellan.app/en/isletmen-icin/ozellikler/dijital-cuzdan)
- Diller: FineDine 40+ dil (2023 haberi) ve AI çeviri; QrMenum 62 dil otomatik AI çeviri iddiası; Qrmen otelde 32 dil; Elektraweb SmartMenü "12+ dilde"; MONU ve Otelora portalı 10 dil (MONU'da otomatik çeviri ve tarayıcı diline göre açılış yok, çeviriyi otel giriyor); Resta.Run 4 dil (TR/EN/DE/RU, AI çeviri); QRBasket yalnızca TR + EN; Misago arayüzü şimdilik yalnızca Türkçe — [Webrazzi](https://webrazzi.com/2023/03/27/finedine-kopru-yatirim-turunda-500-bin-dolar-yatirim-aldi/), [QrMenum](https://qrmenum.app/blog/otel-restorani-qr-menu-5-yildiz-standardi-2026), [Qrmen](https://www.qrmen.tr/), [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/), [MONU otel](https://www.monu.com.tr/otel-icin-qr-menu), [Otelora](https://otelora.com/), [resta.run](https://resta.run/), [QRBasket](https://qrbasket.com/), [Misago](https://misago.com.tr/pages/urunler/misafir-uygulamasi/)
- Garson çağırma: QRBasket (çağrı garson paneline ve Telegram'a düşüyor), Hızlıyo ("çağrı, o bölüme bakan garsonun telefonuna gider"), Elektraweb SmartMenü (garson çağır, hesap iste, mesaj gönder), QR Servisim (garson çağır + hesap iste), Qrmen (ücretli modül), FineDine ("servis talepleri") — [QRBasket](https://qrbasket.com/), [Hızlıyo](https://hizliyo.com/qr-masa-siparis), [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/), [QR Servisim](https://qrservisim.com/), [Qrmen](https://www.qrmen.tr/), [FineDine fiyatlandırma](https://www.finedinemenu.com/tr/fiyatlandirma/)
- Misafire canlı sipariş durumu: LobiSuite (alındı, hazırlanıyor, yolda, teslim), INROOM (durum misafire canlı yansıyor), Portoege (misafir mutfak ekranı durumunu izliyor); QRBasket'te misafir canlı adisyonu görüyor ama misafire dönük sipariş durumu tarif edilmiyor — [LobiSuite](https://lobisuite.com/), [INROOM](https://inroom.com.tr/), [Portoege](https://portoege.com/), [QRBasket](https://qrbasket.com/)
- Elektraweb SmartMenü: AI ile alerjen filtreleme, kişisel öneri, şarap/tatlı eşleştirme, sadakat puanı, ziyaret sonrası anket — [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/)
- FineDine: AI menü oluşturucu, AI fotoğraf/içerik araçları, AR menü, alerjen etiketleri, akıllı öneriler, ürün puanlama ve yorum, geri bildirim toplama — [FineDine fiyatlandırma](https://www.finedinemenu.com/tr/fiyatlandirma/)
- MONU otel demosu (Pera Harbour Hotel): "HOŞ GELDİNİZ" başlıklı tek sütun, dokuz karo (Otelimiz, Menülerimiz, TV Kanal Listesi, WiFi Bilgileri, Tesislerimiz, Keşfet, Ekstra Hizmetler, Talep Gönder, Geri Bildirim), altta telefon ve WhatsApp düğmesi; giriş ekranında yalnızca başlık görseli var, sepet/ödeme yok — [MONU demo](https://peraharbour.monu.com.tr)
- Açık demo adresleri (içerik gezilemedi): LobiSuite /h/grand-azur; Qrmen demo-kafe, demo-restoran, demo-otel, demo-plaj; Resta.Run /demo ("Demoya kayıt gerekmez"); Otelora /demo; INROOM sayfa içi canlı QR demosu — [LobiSuite](https://lobisuite.com/), [Qrmen](https://www.qrmen.tr/), [resta.run](https://resta.run/), [Otelora](https://otelora.com/), [INROOM](https://inroom.com.tr/)
- Masada Öde ve QRBasket açık demo vermiyor; QRBasket form sonrası işletmenin kendi menüsüyle canlı demo linki gönderiyor — [Masada Öde](https://masadaode.com/), [QRBasket](https://qrbasket.com/)

### Inferences
- Demo sayfalarının çoğu tamamen istemci tarafında (JS) çalışıyor; bu, yavaş bağlantıda ilk yükleme hissinin zayıf olabileceğine işaret eder ama ölçülmedi.
- Çok dil sayısında yarış var (62, 40+, 32) ancak çoğu otomatik çeviri; turistik otel-kafe için asıl fark, çevirinin kalitesi ve opsiyon/not alanlarının da çevrilmesi olur.

### Gaps
- Ürün opsiyonları (modifier) ve sipariş notu desteği hiçbir satıcı sayfasında açıkça tarif edilmiyordu; demo gezilmeden doğrulanamadı.
- Demo menülerin yükleme hızı, fotoğraf kalitesi ve siparişe kadar adım sayısı ölçülemedi; elle (gerçek tarayıcı/telefon) test gerekir.
- YouTube demo videoları incelenmedi.

## 5. Güvenlik: statik/dinamik QR, oturum/token, personel onayı, konum kontrolü

### Takeaway
Güvenlik modeli pazarda neredeyse hiç anlatılmıyor. Kalıcı (statik) masa QR'ı norm; yalnızca QRBasket masa oturumu, çalışma saati kapısı ve opsiyonel sipariş onayından, LobiSuite tanımlı oda numarası zorunluluğundan söz ediyor. Konum (geofence) kontrolü yapan ürün bulunamadı.

### Cited Findings
- QRBasket: fiyatlar sunucuda doğrulanıyor, telefondan değiştirilemiyor; siparişler çalışma saati, masa oturumu ve opsiyonel sipariş onayıyla sınırlanıyor; onaylanmayan kalemler mutfağa ve ciroya düşmüyor; her masanın kalıcı QR'ı var — [QRBasket](https://qrbasket.com/)
- Masada Öde: 3D Secure, PCI-DSS uyumu, kart verisi "sizin sunucunuza gelmez"; eşzamanlı ödemede kilit; QR'ın statik/dinamik olduğu yazmıyor — [Masada Öde](https://masadaode.com/)
- LobiSuite: "Misafir, tanımlı bir oda numarası girmeden ne içeri girebilir ne de istek gönderebilir"; panelde yeni oda servisi isteği için sesli alarm/onay — [LobiSuite](https://lobisuite.com/)
- INROOM: her oda için "benzersiz" QR; demo bölümünde "Doğrulama Kodu: 036512" ibaresi görünüyor ama güvenlik özelliği olarak tanımlanmıyor — [INROOM](https://inroom.com.tr/)
- HotelShifter: "QR okutarak şifresiz giriş" — [HotelShifter](https://hotelshifter.com/solutions/motel)
- Otelora: kişisel işlemler "konaklama doğrulandıktan sonra" açılıyor — [Otelora](https://otelora.com/)
- Misago: online check-in'de rezervasyon kodu + soyadı; KVKK uyumlu altyapı, Türkiye'de sunucu iddiası — [Misago](https://misago.com.tr/pages/urunler/misafir-uygulamasi/)
- Elektraweb Misafir Mobil: telefon/e-posta doğrulama, önceki konaklamalarla otomatik eşleşme — [Elektraweb Misafir Mobil](https://www.elektraweb.com/misafir-uygulamasi/)
- MONU ve Qrmen: QR menü güncellenince değişmiyor (statik), yeniden baskı gerekmiyor — [MONU otel](https://www.monu.com.tr/otel-icin-qr-menu), [Qrmen](https://www.qrmen.tr/)
- QR Servisim'in tek güvenlik beyanı: "Sistem güvenli HTTPS bağlantısı ile çalışır." — [QR Servisim](https://qrservisim.com/)

### Inferences
- Statik QR'ın fotoğrafını çekip uzaktan sahte sipariş verme riski, incelenen ürünlerin hiçbirinde açıkça ele alınmıyor; dinamik/süreli token, konum kontrolü ve ilk siparişte personel onayı premium ürün için somut bir ayrışma noktası.
- Otelde "yalnızca oda numarası" ile doğrulama (LobiSuite) zayıf; oda numarası + soyad veya PMS'ten doğrulanan konaklama, odaya yazma için asgari beklenti olmalı.

### Gaps
- FineDine, QRPay, Hızlıyo, Elektraweb SmartMenü ve HotelRunner'ın masa oturumu/token modeli kamuya açık sayfalarda yok.
- Konum kontrolü yapan Türkiye'deki bir ürün bulunamadı; bu, taranan sayfalarla sınırlı bir sonuç.

## 6. Şikâyet ve övgüler (Şikayetvar, mağaza yorumları, Ekşi, Trustpilot, Capterra/G2)

### Takeaway
Bu soru büyük ölçüde yanıtsız kaldı: bağımsız kullanıcı yorumu neredeyse hiç bulunamadı. Bulunan "övgülerin" tamamı satıcı sitelerindeki referans alıntıları.

### Cited Findings
- FineDine'ın Hotel Tech Report sayfasında 0 yorum, 0/100 HT Score, listelenmiş entegrasyon yok; şirket 2015 kuruluş, Türkiye merkezli, 22 çalışan olarak görünüyor — [Hotel Tech Report](https://hoteltechreport.com/food-and-beverage/mobile-ordering-room-service/finedine)
- FineDine App Store (TR) sayfasında yalnızca birkaç eski yorum var; görünen son yorum 2013 tarihli (arama özeti) — [App Store](https://apps.apple.com/tr/app/finedine-dijital-menü/id528926491?l=tr)
- FineDine'ın kendi sitesindeki referanslar: Cafe Sanuki satış ve bahşişte %20–30 artış, Spiro (NYC) satışta ~%15–20 artış (satıcı sitesindeki müşteri alıntıları) — [FineDine QR sipariş ve ödeme](https://www.finedinemenu.com/tr/qr-kod-siparis-ve-odeme/)
- Elektraweb SmartMenü'nün isimsiz sonuç iddiaları: +%38 sipariş, +%22 ek satış, −%42 bekleme süresi, 4,9 misafir puanı (doğrulanmamış) — [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/)
- INROOM'un iddiaları: %42 daha hızlı servis, %28 ek gelir, 4,8★ memnuniyet (doğrulanmamış) — [INROOM](https://inroom.com.tr/)
- Düzenleyici bağlam: Ticaret Bakanlığı açıklamasına göre işletmeler fiyat listesini yalnızca QR ile sunamıyor, fiziki fiyat listesi zorunlu (arama özeti, haber) — [TGRT Haber](https://www.tgrthaber.com/ekonomi/restoran-ve-kafelerde-gizli-hesap-donemi-kapandi-bakanlik-tek-tek-acikladi-3350094)

### Inferences
- Küçük yeni ürünlerin (QRPay, Masada Öde, QRBasket, LobiSuite, INROOM, Otelora) yorum izi olmaması, çok erken aşamada veya çok küçük müşteri tabanlı olduklarına işaret eder.

### Gaps
- Şikayetvar: sikayetvar.com/finedine sayfası HTTP 410 döndü; arama FineDine'a ait şikâyet getirmedi. Diğer ürünler için Şikayetvar araması yapılamadı.
- Ekşi Sözlük, Trustpilot, Capterra, G2 ve Google Play yorumları hiçbir ürün için elde edilemedi.
- Qlub'ın Türkiye'deki kullanıcı/işletme yorumları bulunamadı.

## 7. Ölçek göstergeleri: müşteri sayısı, yatırım, bilinen mekânlar

### Takeaway
Yatırım almış ve ölçeği belgelenebilen yalnızca iki oyuncu var: FineDine (açıklanan ~1,1 milyon USD, 70+ ülke) ve Qlub (17 milyon + 30 milyon USD, 3.000+ restoran; Türkiye faaliyeti doğrulanamadı). Otel tarafında ölçek PMS üreticilerinde (Elektraweb 6.700+ tesis iddiası). Yeni yerli masada-ödeme ve otel-QR ürünlerinin hiçbiri müşteri sayısı açıklamıyor.

### Cited Findings
- FineDine: 27 Mart 2023'te 500 bin USD köprü tur (TechOne, TwoZero, hiVC, melek yatırımcı Lovrenc Kessler); kurucular Adil Burak Kılıç ve Duygu Kutluoğlu Kılıç; 70+ ülke, 40+ dil — [Webrazzi](https://webrazzi.com/2023/03/27/finedine-kopru-yatirim-turunda-500-bin-dolar-yatirim-aldi/)
- FineDine Temmuz 2020'de 600 bin USD yatırım aldı — [Webrazzi, 28 Temmuz 2020](https://webrazzi.com/2020/07/28/restoran-yonetim-platformu-finedine-600-bin-dolar-yatirim-aldi/)
- FineDine sitesinde "Powered by FineDine" logoları: Grand Hyatt, Hilton, InterContinental, Raffles, Godiva, Nusr-Et, Pizza Hut (ilişkinin niteliği açıklanmıyor) — [FineDine oteller](https://www.finedinemenu.com/tr/oteller/)
- Qlub: Şubat 2022'de 17 milyon USD (Cherry Ventures, Point Nine liderliğinde); o tarihte BAE, Suudi Arabistan, Hindistan'da faal; Türkiye'de uzaktan yazılım kadroları için işe alım yapıyordu; haber Türk kurucu ortaktan söz ediyor — [Webrazzi](https://webrazzi.com/2022/02/08/qlub-17-milyon-dolar-yatirim/)
- Qlub: Eylül 2025'te Mastercard azınlık yatırımı ve iş birliği; 3.000+ restoran, 10 ülke, 3 milyon kullanıcı, ~300 çalışan; 30 milyon USD tur (Shorooq, Cherry Ventures); haberde Türkiye geçmiyor — [Turizm Politika, 8 Eylül 2025](https://turizmpolitika.com/mastercard-qlub-ile-dijital-odemeleri-donusturuyor/)
- Qlub sitesi: "Trusted by 3,000+ Restaurants, Hotels, and Hospitality Businesses"; ülke listesinde Türkiye yok — [qlub.io](https://qlub.io/); buna karşın Ağustos 2025 tarihli bir yazı Türkiye'yi Qlub pazarları arasında sayıyor (arama özeti) — [A Foodie World](https://www.afoodieworld.com/blog/2025/08/12/qlub-qr-payment-solutions-hk/)
- Elektraweb: "6700+ tesis Elektraweb kullanıyor", 44 ülke, Türkiye'de 41+ bayi (aynı sayfada 2026 için 6.750 rakamı da var); Misafir Mobil örnekleri Kaya Palazzo Group ve Liberty Hotels — [Elektraweb](https://www.elektraweb.com/), [Elektraweb Misafir Mobil](https://www.elektraweb.com/misafir-uygulamasi/)
- Hotel Linkage: "OVER +17500" başarı hikâyesi, 700+ entegrasyon (dağıtım kanalları) iddiası — [Hotel Linkage](https://www.hotellinkage.com/)
- Macellan grubu geneli: "2M+ Bireysel Kullanıcı", "300+ Kurumsal Müşteri"; SuperApp 2021'de başlatılmış fintech girişimi olarak listeleniyor — [macellan.net](https://macellan.net/)
- Macellan SuperApp: İstinye Üniversitesi yemekhane harcamaları 26 Şubat 2024'ten itibaren QR ile (şirketin LinkedIn paylaşımı, arama özeti) — [LinkedIn](https://tr.linkedin.com/company/macellanapp)
- Resta.Run: "23,9K+" adisyon, "1,5K+" masa (kendi beyanı; küçük ölçek) — [resta.run](https://resta.run/)
- karekod.org sayfasındaki müşteri/tarama sayaçları sıfır gösteriyor; referans olarak Leman Kültür, BESS Bakery, Tortuga Bar gibi adlar geçiyor — [karekod.org](https://karekod.org/)
- QrMenum: "621.625 restoran sahibi" panel demosunu görüntülemiş (ödeme yapan müşteri sayısı değil) — [QrMenum](https://qrmenum.app/blog/otel-restorani-qr-menu-5-yildiz-standardi-2026)
- Müşteri sayısı açıklamayanlar: Masada Öde, QRBasket, LobiSuite, Misago, Otelora (ekranların temsili olduğunu kendisi belirtiyor: "gerçek müşteri verisi veya performans sonucu değildir"), HotelShifter — [Otelora](https://otelora.com/)
- Komşu kategori: POS üreticisi Menulux Eylül 2025'te ATP Capital'dan yatırım aldı (sermayenin POS tarafına aktığına işaret) — [Webrazzi, 26 Eylül 2025](https://webrazzi.com/2025/09/26/restoranlar-icin-pos-sistemleri-gelistiren-menulux-atp-capital-dan-yatirim-aliyor/)

### Inferences
- 2025–2026'da Türkiye'de masada QR ödeme odaklı bir girişimin yatırım haberi bulunamadı; alan, tek kişilik/küçük ekipli ürünlerle dolu ve sermayeli bir yerli lider yok.
- FineDine'ın otel markası logoları küresel zincirlere ait; Türkiye'deki otel penetrasyonuna dair kanıt değil.

### Gaps
- FineDine'ın güncel müşteri sayısı ve Türkiye payı bulunamadı.
- Qlub'ın Türkiye'deki restoran sayısı ve faaliyet durumu doğrulanamadı (kaynaklar çelişiyor).
- HotelRunner'ın tesis sayısı okunamadı ("binlerce tesis"); misafir uygulaması kullanım oranı bilinmiyor.
- egirisim.com ve turizm basını (turizmgunlugu, turizmguncel) taranamadı.

## 8. Türkiye'de kafe-masa siparişi ile otel-oda siparişini konum bazlı ödeme kurallarıyla birleştiren bir ürün var mı?

### Takeaway
Kamuya açık bilgilere göre hayır: masada "şimdi öde / çıkarken öde" ile odada "odaya yaz" seçeneklerini tek bağımsız üründe, işletmenin konum bazında yapılandırabildiği kurallarla sunan bir ürün bulunamadı. En yakın adaylar parçalı: Elektraweb (SmartMenü + Misafir Mobil, iki ayrı modül), Qrmen (kafe + otel şablonu, ön ödeme ve açık hesap modülleri), QRBasket (masa + oda yönetimi, ödeme var ama odaya yazma yok), INROOM (odaya yazma var, kafe yok), Portoege ve MenuBu (folyoya yazma var ama biri butik ajans ürünü, diğeri POS).

### Cited Findings
- Elektraweb iki parçayı ayrı modüllerle karşılıyor: SmartMenü'de masadan sipariş, garson çağırma, telefondan online/parçalı ödeme ve bahşiş; Misafir Mobil'de odaya, şezlonga veya plaja teslimatlı sipariş. İki sayfada da konum bazlı ödeme kuralı ya da folyoya yazma açıkça anlatılmıyor — [Elektraweb SmartMenü](https://elektraweb.com/akilli-dijital-menu/), [Elektraweb Misafir Mobil](https://www.elektraweb.com/misafir-uygulamasi/)
- Qrmen: kafe, restoran, otel, beach club şablonları; otelde çoklu outlet ve oda içi sipariş; ödeme tarafında PayTR ile "sipariş anında kartla" ve ayrı "Açık Hesap" modu, beach club'da gün sonu ödeme; odaya yazma/PMS geçmiyor — [Qrmen](https://www.qrmen.tr/)
- QRBasket: "Restoran · Kafe · Bar · Otel"; oda yönetimi ve kat/oda bazlı ayrı menü; hesap bölüşme ve bahşişli ödeme; otele özel odaya yazma listelenmiyor — [QRBasket](https://qrbasket.com/)
- INROOM: oda QR siparişi + "PMS'e otomatik folyo yazılır" (ElektraWeb, Opera, Fidelio); kafe/restoran masa ödemesi anlatılmıyor — [INROOM](https://inroom.com.tr/)
- LobiSuite: aynı panelde oda, masa, lobi, restoran QR'ı üretiliyor; ancak restoran tarafı sipariş almayan menü, ödeme hiç yok ("Online ödeme ve komisyon yok.") — [LobiSuite](https://lobisuite.com/)
- Portoege: masa QR'ından sipariş, "ödemeyi masadan yapar"; "oda servisi ve restoran ekstraları folio'ya otomatik yazılır"; Hotel Ops'ta tap-to-pay ve ön yüklemeli cüzdan; ödeme sağlayıcı ve kural yapılandırması belirtilmemiş, fiyat yok, İzmir merkezli web ajansı — [Portoege](https://portoege.com/)
- MenuBu (POS): restoran, lobi bar, havuz adisyonunu "Oda Numarasına Yaz" ile konaklama hesabına aktarma, şezlong QR siparişi; tahsilat çıkışta resepsiyonda; PMS adı verilmiyor — [MenuBu](https://menubu.com.tr/blog/otel-restoran-oda-servisi-pms-adisyon-entegrasyonu)
- FineDine: aynı QR menüyle restoran, havuz/plaj ve oda içi talep; bir otel referansında oda numarasına bağlı QR ile siparişin odaya işlendiği anlatılıyor; ödeme zamanlaması kuralı ve PMS anlatılmıyor — [FineDine oteller](https://www.finedinemenu.com/tr/oteller/), [FineDine QR sipariş ve ödeme](https://www.finedinemenu.com/tr/qr-kod-siparis-ve-odeme/)
- HotelShifter: misafir uygulamasında oda servisi + ayrı "QR Menü ile Sipariş"; kendi folyo yönetimi var; ödeme sağlayıcı ve masada ödeme belirtilmemiş — [HotelShifter](https://hotelshifter.com/solutions/motel)

### Inferences
- "Altında kafe, üstünde otel" senaryosu için hazır bir paket yok; mevcut seçenekler ya PMS'e bağımlı (Elektraweb), ya ödemesiz (LobiSuite, MONU), ya otelsiz (Masada Öde, QRPay), ya da kanıtı zayıf (INROOM, Portoege).
- Ayrıştırıcı özellik seti: tek menü/sipariş çekirdeği + QR'ın bağlı olduğu konuma göre ödeme politikası (masa: ön ödeme veya açık hesap; oda: odaya yaz veya kartla öde) + doğrulanmış konaklama + mali belge akışı. Bu kombinasyonu kamuya açık biçimde anlatan rakip görülmedi.
- En olası hızlı takipçiler: Elektraweb (parçaların hepsi elinde) ve Qrmen/QRBasket (kafe ve otel şablonları zaten var, odaya yazma eksik).

### Gaps
- Elektraweb'de SmartMenü siparişinin oda folyosuna yazılıp yazılamadığı ve ödeme zamanlamasının outlet bazında ayarlanıp ayarlanamadığı satıcıdan teyit edilmeli; sayfalarda yok.
- INROOM ve Portoege'nin folyo entegrasyonlarının gerçekte çalıştığına dair bağımsız kanıt (referans otel, vaka) bulunamadı.
- Uluslararası otel misafir ürünlerinin (Duve, Canary, B4Checkin) Türkiye'deki kurulumları araştırılamadı.
