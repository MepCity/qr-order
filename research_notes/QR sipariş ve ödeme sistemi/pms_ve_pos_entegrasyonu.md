# PMS ve POS Entegrasyonu ("oda hesabına yaz" + sipariş yönlendirme)

> Not (yöntem): Araştırma Aralık 2026'da kamuya açık kaynaklarla yapıldı. "Cited Findings" altındaki her madde kaynağa dayanır; "Inferences" altındakiler araştırmacının mühendislik çıkarımıdır ve kaynakla doğrulanmamıştır. Türk yerel ürünlerinin çoğunda (Sedna/Sentez, Amonra, Akınsoft, Odeon, Menulux, Şefim, Mikro/Logo tabanlı çözümler) kamuya açık API dokümanı BULUNAMADI; bunlar "Gaps" altında açıkça belirtilmiştir.

## 1. Türkiye'de küçük/butik oteller için PMS manzarası ve API durumu

### Takeaway
Kamuya açık, POS→folio posting akışı belgelenmiş sistemler: HotelRunner PMS (Türk, açık doküman), Oracle OPERA Cloud (OHIP), Mews, Cloudbeds, Apaleo. Elektraweb bir API'si olduğunu söylüyor ama folio posting uç noktaları kamuya açık değil ve erişim başvuru/onaya bağlı; Sedna, Amonra, Akınsoft, Odeon, Logo/Netsis tabanlı çözümler için kamuya açık API dokümanı bulunamadı.

### Cited Findings
- HotelRunner PMS, POS işlemlerini PMS'e göndermek için dört API'den oluşan bir "POS Integrations" seti yayımlıyor: In-House API, Fetch Extras API, Posting API, Order Cancel API. Erişim için token ve POS ID veriliyor. — [HotelRunner Developers](https://developers.hotelrunner.com/custom-apps/pos-integrations/posting)
- HotelRunner akışı: In-House API ile odalar ve rezervasyon ID'leri POS arayüzünde listelenir; oda seçilince o POS için rezervasyon altında folio var mı bakılır, yoksa yeni folio açılır; ardından Posting API ile kalemler işlenir. — [HotelRunner POS Integrations](https://am.hotelrunner.com/custom-apps/pos-integrations) (sayfa doğrudan fetch'te 404 döndü; içerik arama motoru özetinden alınmıştır, yeniden doğrulanmalı)
- HotelRunner posting uç noktası: `POST https://app.hotelrunner.com/api/v1/apps/pos/postings`, token ve `hr_id` query parametresi; her kalemde departman ve gelir hesabı ID'si gerekir (POS'un kendi eşleştirilmiş ID'leri veya "HR:" önekli HotelRunner ID'leri); "-1" girilirse posting doğrudan satış foliosuna gider. — [HotelRunner Developers – Posting](https://developers.hotelrunner.com/custom-apps/pos-integrations/posting)
- Elektraweb, sunumunda diğer sistemlerle iletişim için API'si olduğunu belirtiyor; kendi POS ürününün web servisleriyle diğer yazılımlarla entegre olabildiğini söylüyor. Folio posting metodu/parametreleri kamuya açık değil. — [Elektraweb Presentation](https://www.elektraweb.com/wp-content/uploads/2020/01/Elektraweb_Presentation.pdf); [Elektraweb POS](https://elektraweb.com/en/pos-restaurant-management-program)
- Bir entegratöre göre Elektraweb entegrasyonu, Elektraweb'in erişim bilgisi vermesinden sonra kurulur; erişim için başvuru gerekiyorsa süre bu onaya bağlıdır. — [Zunapro – Elektraweb entegrasyonu](https://www.zunapro.com/turkey/tr/entegrasyon/elektraweb)
- Elektraweb bulut tabanlı (Microsoft Azure), tarayıcıdan erişilen PMS olarak konumlanıyor; ön büro ürünü web servisleriyle kapı kilidi, santral, IP TV entegrasyonlarını listeliyor. — [Elektraweb PMS](https://elektraweb.com/en/elektraweb-pms-en)
- Protel (Türkiye), Oracle Hospitality'nin Türkiye'deki yetkili iş ortağı olarak OPERA Cloud'u sunuyor. — [Webtekno – Protel 2025](https://www.webtekno.com/protel-2025-gundemi-bulut-yapay-zeka-kapsamli-dijital-donusum-h203932.html)
- Amonra, HotelRunner entegrasyon mağazasında PMS olarak listeleniyor. — [HotelRunner Store](https://hotelrunner.com/en/store)
- Sedna PMS için bir karşılaştırma sitesi entegrasyon eksikliğine dikkat çekiyor (Türkiye'ye özgü, bağımsız doğrulanmış bir değerlendirme değil). — [Hotel Tech Report – protel vs Sedna](https://hoteltechreport.com/compare/protel-pms-vs-sedna-pms)
- Simpra Suite'in otel tarafında da ürünü var ("otel restoran yönetimi", rezervasyon yönetimi sayfaları); yani Simpra POS + Simpra PMS birlikte kullanılan bir Türk seçenek. — [Simpra – Otel Restoran Yönetimi](https://simprasuite.com/hotel-software/otel-restoran-yonetimi/)

### Inferences
- Küçük/butik Türk otellerinde en gerçekçi ilk adapter hedefleri: HotelRunner PMS (doküman açık, akış bizim ihtiyacımızla birebir: in-house listesi → folio → posting → iptal) ve Elektraweb (yaygın ama erişim ticari görüşme gerektirir).
- OPERA/Mews/Cloudbeds/Apaleo küçük Türk otellerinde daha seyrek; ancak API'leri iyi belgelendiği için adapter arayüzünü tasarlarken referans model olarak kullanılmalı.
- Yerel masaüstü PMS'lerde (Sedna, Amonra, Akınsoft, Odeon vb.) entegrasyon büyük olasılıkla üretici ile birebir anlaşma, veritabanı/servis düzeyinde özel bağlantı veya üreticinin kendi POS modülü üzerinden yürür; bu yüzden "API yok" varsayımıyla fallback (dahili oda defteri) zorunlu ürün özelliğidir.

### Gaps
- Türkiye'de PMS pazar payı: bağımsız, güvenilir bir kaynak bulunamadı (yalnızca üretici sayfaları ve derleme siteleri).
- Elektraweb: misafir doğrulama, folio posting, check-in/out durum okuma uç noktaları, partner programı koşulları ve ücreti kamuya açık kaynaklardan doğrulanamadı. Doğrudan Elektraweb'den doküman istenmeli.
- Sedna/Sentez, Amonra, Odeon, Akınsoft Otel, Logo/Netsis tabanlı otel çözümleri, Sistem Otel: kamuya açık API dokümanı bulunamadı; API varlığı doğrulanamadı.
- HotelRunner POS API'sinin ücret/partnerlik koşulu, sandbox ve rate limit bilgisi bulunamadı.
- "Fidelio" (eski Fidelio Suite 8 / FIAS) için Türkiye'deki güncel kurulu taban bilgisi bulunamadı.
- Protel PMS (Almanya menşeli, Planet) ile Protel Türkiye'nin (Oracle iş ortağı) ayrı şirketler olduğu yönündeki genel bilgi bu araştırmada kaynakla teyit edilmedi; rapor yazarı isim karışıklığına dikkat etmeli.

## 2. Standart arayüzler ve tipik POS→PMS oda posting akışı

### Takeaway
Tüm modern PMS'lerde akış aynı iskelete sahip: (1) in-house misafiri oda/soyad ile ara, (2) "no post"/charge'a kapalı bayrağını kontrol et, (3) rezervasyon/folio ID'sine POS fiş numarası ve gelir kodu ile posting yap, (4) düzeltmeyi void veya negatif kalemle yap. Önemli fark: posting oda numarasına değil rezervasyon/müşteri/folio ID'sine yapılır.

### Cited Findings
**Oracle OPERA Cloud (OHIP)**
- POS, golf, SPA, HSIA ücretlerini misafir hesabına yazan operasyon `postBillingCharges`: `POST {Host}/csh/v1/hotels/{HotelId}/reservations/{ReservationId}/charges`. Başarıda `201 Created`, `postings[]` içinde `transactionNo` döner. — [Oracle – Post POS Charges to the Guest Account](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/t_post_pos_to_the_guest_account.htm)
- Misafir arama: `GET {Host}/rsv/v1/hotels/{HotelId}/reservations?searchType=InHouse&roomId=203`; dönen `reservationIdList[].id` (type=Reservation) kullanılır, misafir adı/soyadı onay için gösterilir. Alternatif: CHECK IN business event'i (streaming push veya polling) ile reservationId öğrenmek. — [aynı kaynak](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/t_post_pos_to_the_guest_account.htm)
- İstek gövdesinde kalem başına `transactionCode`, `price`, `postingQuantity`, `postingReference`, `postingRemark`, `checkNumber`, `folioWindowNo`, `cashierId`; gelir ve vergi satırları tek çağrıda ayrı transactionCode ile gönderilir. Yanıt örneğinde PMS'in vergiyi otomatik eklediği görülüyor (çifte vergi riski). — [aynı kaynak](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/t_post_pos_to_the_guest_account.htm)
- Sadece oda numarasıyla posting yapılamaz; reservationId zorunludur. REST operasyonunda eski FIAS/XML_POS'taki gibi "toplam tutar" alanı yoktur. Entegre sistem için Cashier ID tanımlanmalıdır. — [Oracle OHIP Posting Charges – FAQ](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/c_faq.htm); [Limitations](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/c_limitations_and_constraints.htm); [Prerequisites](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/c_prerequisites.htm)
- Oracle, eski FIAS/IFC8 PostRequest/PostAnswer akışlarını aynı `postBillingCharges` operasyonuna eşliyor; yanlış odaya kapatılan POS fişi için void/refund posting yapılıp doğru rezervasyona tekrar gönderilebilir. — [Oracle OHIP FAQ](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/c_faq.htm)
- NO POST bayrağı genelde kredi limiti tanınmayan (peşin ödeyen / ödeme yöntemi krediye izin vermeyen) rezervasyonlara konur; OPERA Cloud arayüzünde No Post rezervasyona posting uyarı verir, yetkili kullanıcı override edebilir. Rezervasyon yanıtında `reservationIndicators` içinde `NOPOST` görülebilir. — [Oracle OHIP FAQ](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/c_faq.htm); [OPERA Cloud – Post It](https://docs.oracle.com/en/industries/hospitality/opera-cloud/24.1/ocsuh/t_manage_billing_charging_purchases_using_post_it.htm)
- Eski arayüz spesifikasyonu (IFC8 XML POS) hâlâ Oracle tarafından yayımlanıyor. — [HGBU IFC8 XML POS Interface Specs](https://docs.oracle.com/cd/E94145_01/docs/HGBU-IFC8-XML_POS%20Interface%20Specs.pdf)

**Mews (Connector API)**
- Kalemler odaya/rezervasyona değil müşteri profiline yazılır; hedef, check-in yapmış bir rezervasyondaki profil veya `PaymasterAccount` sınıflı profil olmalı. — [Mews – Point of sale](https://docs.mews.com/connector-api/use-cases/point-of-sale)
- Akış: "Search customers" (`FirstName`/`LastName` veya oda için `ResourceId`) → profil kontrolü → "Add order" (`POST /api/connector/v1/orders/add`) ile kalemler; `AccountingCategoryId`, `Notes` içinde POS fiş no, `LinkedReservationId` önerilir. — [Mews – Point of sale](https://docs.mews.com/connector-api/use-cases/point-of-sale); [Mews – Orders](https://docs.mews.com/connector-api/operations/orders)
- `Cashlist` sınıflandırması "No Post" anlamına gelir; bunu uygulamak POS'un sorumluluğundadır. — [Mews – Point of sale](https://docs.mews.com/connector-api/use-cases/point-of-sale)
- Yazılan kalem iptal/düzenlenemez; düzeltme negatif tutarlı yeni kalemle yapılır. Oda numaraları harf içerebilir, sayısal varsayılmamalı. Oda dışı (PMS dışında tahsil edilen) satışlar için "Add outlet bills" kullanılır. — [Mews – Point of sale](https://docs.mews.com/connector-api/use-cases/point-of-sale)

**Cloudbeds**
- Akış: `getReservations` ile yalnızca check-in yapmış rezervasyonlar; isteğe bağlı `status_changed` webhook'u; kalemler `postCustomItem` ile (ödeme eklenmezse "odaya yaz", ön büroda kapatılır); `itemNote` içine POS fiş no; `referenceID` her işlemde ayarlanmalı (tekrarları önler). — [Cloudbeds – Point of Sale](https://developers.cloudbeds.com/docs/point-of-sale)
- `pos-room-charge` özel alanı "No" ise oda posting'i engellenir. — [Cloudbeds – Point of Sale](https://developers.cloudbeds.com/docs/point-of-sale); [Cloudbeds yardım – Block room charges](https://myfrontdesk.cloudbeds.com/hc/en-us/articles/31137411665691-Lightspeed-K-POS-Block-room-charges-for-individual-reservations)
- Kısıtlar: tüm charge'lar birincil misafirin foliosuna gider (API'de çoklu folio yok); kalem düzenlenemez (void + yeniden post); `postVoidItem` toplu gönderimden tek kalemi void edemez; API ile refund yok; vergi dahil/hariç ayarı `getTaxesAndFees` ile okunmalı. POS kategorisi sertifikasyonunda rezervasyon çekme, `itemCategoryName`, vergi ve void zorunlu. — [Cloudbeds – Point of Sale](https://developers.cloudbeds.com/docs/point-of-sale)
- Daha yeni `/checks` uç noktası, POS fişini (check kimliği, revenue center, öğün) birinci sınıf folio işlemi olarak yazıyor ve `postCustomItem`'ın yerine geçiyor. — [Cloudbeds – checks reference](https://developers.cloudbeds.com/reference/checks)

**Apaleo**
- Akış: `GET /booking/v1/reservations` ile `isOpenForCharges` kontrolü → `GET /finance/v1/folios` → `POST /finance/v1/folio-actions/{folioId}/charges`. Düzeltme aynı uç noktaya negatif charge veya `.../allowances`. POS kalemleri sub-account/service type'lara eşlenir. — [Apaleo – Post charges to a guest reservation](https://apaleo.dev/guides/business-cases/pos-integration/guest-reservation-postings); [Apaleo – POS setup](https://apaleo.dev/guides/business-cases/pos-integration/setup)
- Rezervasyona bağlı olmayan satışlar harici folioya günlük, KDV tipi ve ürün grubu bazında toplu yazılır. — [Apaleo – Non-reservation postings](https://apaleo.dev/guides/business-cases/pos-integration/non-reservation-postings)

**Dosya/middleware tabanlı eski yöntem**
- Bir Protel PMS entegrasyonu örneğinde POS, FTP'ye dosya bırakıyor; HIT "HolOutService" ara katmanı dosyayı kendi döngüsünde alıp Protel'e işliyor (API yerine dosya tabanlı posting). — [Golfmanager – Protel integration](https://intercom.help/golfmanager/en/articles/16474756-v3-protel-integration)

### Inferences
- Ortak soyutlama: `lookupGuest(room, surname)` → `{stayId, guestName, canPost, limit?}`; `postCharge(stayId, check{no, lines[], taxMode}, idempotencyKey)` → `{pmsTxnId}`; `voidCharge(pmsTxnId | negatif kalem)`. PMS'ler arası farklar (reservationId / customerId / folioId; void vs. negatif kalem; vergi dahil/hariç; gelir kodu eşleme) adapter içinde gizlenmeli.
- Posting tek kalem mi (konsolide "F&B – fiş #123") yoksa kalem kalem mi yapılacağı otel bazında ayar olmalı; Cloudbeds her ikisini de tanımlıyor, Mews ise tam ürün adı istiyor.
- Kredi limiti kontrolü API'lerde tutarlı değil; limit denetimini kendi tarafımızda (oda başı günlük/konaklama limiti) tutmak güvenli.
- Vergi çifte hesaplama riski (OPERA örneği) nedeniyle her adapter'da "vergiyi PMS mi ekler, biz mi göndeririz" ayarı gerekir.

### Gaps
- HTNG standart mesajları ve FIAS kayıt tipleri (PS/PA, kredi limiti alanları) için birincil kaynak bu araştırmada okunmadı; yalnızca Oracle'ın FIAS→REST eşlemesi doğrulandı.
- OHIP'te NO POST/limit aşımı halinde dönen hata kodu belgelenmiş olarak bulunamadı; void operasyonunun tam yolu okunmadı.
- OHIP, Mews, Cloudbeds, Apaleo partner/sertifikasyon ücretleri ve süreleri doğrulanmadı.
- Mews "Search customers" yanıt alanları (ör. check-out tarihi) okunmadı.

## 3. PMS API'si yokken fallback: dahili "oda defteri" (room ledger)

### Takeaway
PMS API'si olmayan (Türkiye'de küçük otellerin büyük kısmı için muhtemel) durumda, oda başına açık bakiyeyi kendi sistemimizde tutan, resepsiyonun onayladığı/kapatıp PMS'e elle işlediği bir defter gerekir. Büyük PMS'lerin kendi kontrolleri (in-house doğrulama, no-post bayrağı, fiş no referansı, void yerine ters kayıt, idempotency) bu defterin tasarım şablonudur.

### Cited Findings
- PMS'ler posting öncesi misafirin hâlâ in-house olduğunun doğrulanmasını ve misafir adının kullanıcıya onay için gösterilmesini öngörüyor. — [Oracle – Post POS Charges](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/t_post_pos_to_the_guest_account.htm)
- Rezervasyon bazında "odaya yazmayı kapat" bayrağı sektör standardı: OPERA `NOPOST`, Mews `Cashlist`, Cloudbeds `pos-room-charge=No`, Apaleo `isOpenForCharges`. — [Oracle OHIP FAQ](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/c_faq.htm); [Mews POS](https://docs.mews.com/connector-api/use-cases/point-of-sale); [Cloudbeds POS](https://developers.cloudbeds.com/docs/point-of-sale); [Apaleo](https://apaleo.dev/guides/business-cases/pos-integration/guest-reservation-postings)
- Yazılmış kayıt düzenlenmez; düzeltme ters/negatif kayıtla yapılır (Mews, Apaleo) veya void + yeniden post (Cloudbeds, OPERA). — [Mews POS](https://docs.mews.com/connector-api/use-cases/point-of-sale); [Cloudbeds POS](https://developers.cloudbeds.com/docs/point-of-sale)
- Her posting'e POS fiş numarası ve tekilleştirme referansı eklenir (`checkNumber`, `Notes`, `referenceID`). — [Oracle](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/t_post_pos_to_the_guest_account.htm); [Cloudbeds POS](https://developers.cloudbeds.com/docs/point-of-sale)
- Oda dışı/misafirsiz satışlar için ayrı hesap türleri var (Paymaster, house account, external folio). — [Mews POS](https://docs.mews.com/connector-api/use-cases/point-of-sale); [Cloudbeds POS](https://developers.cloudbeds.com/docs/point-of-sale); [Apaleo](https://apaleo.dev/guides/business-cases/pos-integration/non-reservation-postings)

### Inferences (tasarım önerisi; kaynakla doğrulanmamış mühendislik görüşü)
- Veri modeli: `Stay(room, guestSurname, checkIn, plannedCheckOut, status, postingAllowed, limit, pinHash)`; `LedgerEntry(stayId, orderId, amount, type=charge|reversal|settlement, createdBy, approvedBy, signatureRef)`. Defter append-only; düzeltme ters kayıtla.
- Stay yaşam döngüsü: resepsiyon check-in'de konaklamayı açar (elle veya PMS'ten CSV/Excel içe aktarma), check-out'ta kapatır; kapatma açık bakiyeyi "tahsil edildi / PMS'e işlendi" olarak mühürler ve yazdırılabilir/PDF/CSV döküm üretir. Gün sonu raporu: oda bazlı açık bakiye + kalem dökümü (night audit öncesi PMS'e elle işlemek için).
- Misafir doğrulama seçenekleri (zayıftan güçlüye): yalnız oda no (yetersiz) → oda no + soyad → oda no + check-in'de verilen PIN/kod → konaklamaya özel, check-out'ta geçersizleşen QR/token. Öneri: oda içi QR sabit olsa bile "odaya yaz" seçeneği konaklamaya bağlı PIN/soyad ile açılmalı; QR tek başına yetki sayılmamalı (önceki misafir/fotoğrafı çekilen QR riski).
- Kontroller: konaklama ve gün başına harcama limiti; limit üstünde veya ilk siparişte resepsiyon/garson onayı; "posting kapalı" bayrağı (peşin ödemeli/her şey dahil dışı misafir); check-out saatinden sonra otomatik kapanma; teslimde imza veya ekranda onay kaydı (zaman damgası, cihaz, IP); itiraz için sipariş-teslim-onay izinin saklanması; yanlış deneme sayısı sınırı (PIN brute force).
- Riskler: check-out sonrası gelen gecikmeli sipariş (açık bakiye tahsil edilemez) → check-out anında oda için bekleyen sipariş uyarısı; resepsiyonun PMS'e elle işlemeyi unutması → check-out ekranında zorunlu "bakiye kapatıldı" adımı; çift kayıt (hem defter hem PMS) → PMS adapter'ı devreye girince defter "mirror" moduna geçmeli, tek doğruluk kaynağı PMS olmalı.
- Yarı otomatik ara adım: API yokken bile gün sonu CSV/Excel dışa aktarımı, PMS'in toplu içe aktarma veya dosya tabanlı arayüzüne (Protel örneğindeki FTP dosya yaklaşımı gibi) uyarlanabilir.

### Gaps
- Türkiye'de oda hesabına yazılan F&B için mali belge (adisyon/fiş/e-fatura'nın kimde, ne zaman kesileceği), KVKK kapsamında misafir verisi saklama ve imza/rıza kaydının hukuki geçerliliği bu araştırmada incelenmedi.
- Oda-charge itiraz/dolandırıcılık oranlarına dair veri bulunamadı.
- Rakip QR sipariş ürünlerinin PMS'siz oda defteri uygulamalarına dair kaynak toplanmadı.

## 4. Türk kafelerinde yaygın POS/adisyon sistemleri ve sipariş enjeksiyonu

### Takeaway
Kamuya açık sipariş-yazma API'si doğrulanan iki sistem var: Adisyo (REST `SaveOrder`, restoran başına anahtar; webhook yok) ve SambaPOS (yerel GraphQL API; sanal terminal üzerinden ticket). Simpra'nın bir API Hub'ı var ama dışarıdan check oluşturma uç noktası kamuya açık sayfadan doğrulanamadı. Menulux, Şefim, Mikro, Logo, Akınsoft, Pos365 için açık API bulunamadı.

### Cited Findings
**Adisyo**
- Sipariş `POST https://ext.adisyo.com/api/External/v2/SaveOrder` ile gönderilir; başlıklar `x-api-key`, `x-api-secret`, `x-api-consumer`. — [Adisyo Developers – Save Order](https://developers.adisyo.com/en-US/save-order)
- `x-api-key` entegratör firma için genelde sabit, `x-api-secret` restoran/şube bazlıdır; anahtarlar Adisyo tarafından verilir. Ürünler API'den eklenemez; panelden tanımlanır, API ile çekilip `productunitid` ile eşleştirilir. — [Adisyo Developers – FAQ](https://developers.adisyo.com/en-US/faq)
- Webhook henüz yok; sipariş değişiklikleri Recent/Completed Orders periyodik çekilerek karşılaştırılır. Rate limit var ve müşteri bazında artırılmaz. Ayrı test ortamı yok. — [Adisyo Developers – FAQ](https://developers.adisyo.com/en-US/faq)
- Belgelenmiş örnek senaryo "kendi sitenizden Adisyo'ya sipariş aktarma". — [Adisyo – Example scenario](https://developers.adisyo.com/en-US/example-scenarios/example-1)

**SambaPOS**
- SambaPOS'un GraphQL API'si var; mutation/sorgular yerel API arayüzünde belgeleniyor. Forum kullanıcılarına göre `addTicket` mutation'ı otomasyonları tetiklemediği için fiilen terk edilmiş; önerilen yol sanal terminal kaydedip "terminal ticket" oluşturmak (SambaPOS'un kendi mobil istemcileri de böyle çalışıyor), böylece yazdırma ve otomasyon SambaPOS'ta kalıyor. (Forum yorumu, resmi açıklama değil.) — [SambaPOS Forum – addProduct using GraphQL](https://forum.sambapos.com/t/sambapos-addproduct-using-graphql/23084); [SambaPOS Forum – createTicket issue](https://forum.sambapos.com/t/graphql-integration-createticket-issue/20638)
- Üçüncü taraf web sipariş (GloriaFood) entegrasyonunda `addTicket` ile bazı ürünlerin siparişe yansımaması ve vergi eksikliği sorunları bildirilmiş. — [SambaPOS Forum – GloriaFood integration](https://forum.sambapos.com/t/gloriafood-integration-orders-with-wrong-names/26074)
- Topluluk, SambaPOS için özel web sipariş arayüzü geliştiriyor (emsal var). — [SambaPOS Forum – Building a web order interface](https://forum.sambapos.com/t/building-a-web-order-interface-for-sambapos/25666)

**Simpra**
- Simpra API Hub; POS, Inventory ve Check&Place API dokümanlarına tek erişim noktası. POS API: check/sipariş yönetimi, menü/stok, CRM, finansal rapor, personel/işletme; bearer token (Global/Enterprise/Property scope), base URL `https://api.simpra.app`. — [Simpra API Hub](https://developers.simprasuite.com/); [Simpra POS API Reference](https://developers.simprasuite.com/simpra-pos)
- Simpra'nın kendi QR menüsü var; menü/fiyatı POS'tan çeker, siparişi mutfağa ve POS'a aynı anda iletir; Simpra Marketplace'ten etkinleştirilir. — [Simpra – QR Menü](https://simprasuite.com/restoran-otomasyonu/qr-menu/)

**Menulux**
- Kendi QR menü/sipariş modülü var; entegrasyon listesinde online sipariş platformları (Yemeksepeti, Getir, Trendyol, Migros Yemek), muhasebe (Logo, Mikro, Netsis) ve ödeme (iyzico, Stripe) yer alıyor. — [Menulux – Dijital QR Menü](https://www.menulux.com/en/restaurant-pos/digital-menu/digital-qr-menu); [Menulux – Restaurant POS](https://www.menulux.com/en/restaurant-automation)

**Otel POS'ları**
- Cloudbeds/Toast örneği: üçüncü taraf POS'un PMS oda-charge entegrasyonu ayrı abonelik gerektirebiliyor. — [Toast – Cloudbeds integration](https://support.toasttab.com/en/article/Getting-Started-with-the-Cloudbeds-Integration?lang=en_US)

### Inferences
- Rakip POS'ların çoğu kendi QR menü modülünü sattığı için (Simpra, Menulux) üçüncü taraf QR sipariş aracına sipariş-yazma API'si açma teşvikleri zayıf; "POS'a enjekte et" her yerde mümkün olmayacak. Bu, standalone mod (kendi sipariş paneli + mutfak yazıcısı/KDS) ihtiyacını güçlendirir.
- Adisyo adapter'ı: bulut-bulut, en kolay; ürün eşleme tablosu (`productunitid`) ve durum için polling gerekir. Masa siparişi alanlarının desteği SaveOrder şemasından doğrulanmalı.
- SambaPOS adapter'ı: API işletmenin yerel ağındaki SambaPOS sunucusunda çalıştığı için bizim buluttan erişim için işletmeye kurulacak yerel ajan (outbound bağlantı açan) gerekir; aynı ajan yazıcı köprüsü olarak da kullanılabilir.
- API'siz POS'larda pragmatik yol: sipariş bizim panelde/yazıcıda çıkar, kasiyer POS'a elle girer ("çift giriş") veya oda charge'ları POS'a hiç girilmeden resepsiyon defterinde kalır.

### Gaps
- Menulux, Şefim, Mikro, Logo, Akınsoft, Pos365, Protel POS: sipariş enjeksiyonu için açık API/webhook kamuya açık kaynaklarda bulunamadı; doğrulanamadı.
- Simpra POS API'sinde dış sistemden check/sipariş oluşturma uç noktası, webhook desteği ve token edinme süreci açık sayfadan doğrulanamadı (referansın detay sayfaları okunamadı).
- Micros Simphony (Transaction Services / STS Gen2) sipariş API'si bu araştırmada incelenmedi.
- Adisyo SaveOrder JSON şeması (masa no, sipariş tipi, not, ödeme tipi alanları) ve API ücretlendirmesi okunamadı.
- SambaPOS 6 ile API'nin güncel durumu ve lisans koşulu doğrulanmadı (forumda dokümanın güncellendiği yönünde yorum var).
- Türkiye'de kafe POS pazar payı verisi bulunamadı.

## 5. Standalone mutfak çıktısı: yazıcı ve KDS seçenekleri

### Takeaway
Bulut tabanlı bir sipariş sisteminde yerel PC/tablet olmadan yazdırmanın iki üretici yolu var; ikisi de "yazıcı sunucuyu yoklar" (pull) modelinde: Star CloudPRNT ve Epson Server Direct Print. Diğer seçenekler yerel ajan veya tarayıcı tabanlı KDS ekranıdır.

### Cited Findings
- Star CloudPRNT: yazıcı belirli aralıkla bulut servisini yoklar; sipariş servisleri işleri JSON tabanlı protokolle sunar; Star'ın termal fiş, etiket ve matris mutfak yazıcılarında yerleşik. Star, tablet arızalansa da siparişlerin basılmaya devam ettiğini vurguluyor. CloudPRNT Next MQTT tabanlı. — [Star EMEA – What is CloudPRNT](https://star-emea.com/what-is-cloudprnt/); [Star Micronics – Online ordering](https://starmicronics.com/online-order-printing-solutions-labels-receipts-food-delivery-apps/)
- Epson Server Direct Print: Epson ePOS yazıcı sunucuyu yoklar; yazıcının web arayüzünde (TM-i Settings → Services → Server Direct Print) sunucu URL'si ve "Interval" ayarlanır; bir üçüncü taraf kılavuzu 5 değerini öneriyor ve her aralıkta kuyruktaki tüm fişlerin işlendiğini belirtiyor. — [Odoo docs – Epson Server Direct Print](https://www.odoo.com/documentation/master/applications/sales/point_of_sale/configuration/epson_server_direct_print.html); [WCPOS – Cloud Printing](https://docs.wcpos.com/receipts/cloud-printing.md)
- Epson ePOS-Print XML, ağdaki TM yazıcıya XML/HTTP ile baskı gönderme arayüzüdür (yerel ağ içinden). — [Epson ePOS-Print XML reference](https://download4.epson.biz/sec_pubs/pos/reference_en/epos_print/index.html)
- Epson ayrıca yazıcıya doğrudan bağlanan KDS denetleyicileri (TrueOrder KDS) satıyor. — [Epson – Kitchen Display System](https://epson.com/kitchen-display-system)

### Inferences
- Seçenek matrisi (öneri): (a) KDS/sipariş paneli (tablet/PC tarayıcı, sesli uyarı) — sıfır donanım, MVP varsayılanı; (b) CloudPRNT/Server Direct Print destekli yazıcı — yerel yazılım gerektirmez, yoklama aralığı kadar gecikme; (c) yerel print agent (küçük Windows/Android/Raspberry servis; buluta outbound WebSocket açar, LAN'daki herhangi bir ESC/POS yazıcıya TCP 9100 ile yazar) — mevcut ucuz yazıcılarla çalışır, kurulum/bakım yükü var; (d) tarayıcıdan doğrudan yazıcıya (ePOS-Print, WebUSB/Bluetooth) — tarayıcı sekmesinin açık kalmasına bağlı.
- Türkçe karakterler için ESC/POS'ta kod sayfası (ör. PC857/Windows-1254) seçimi veya raster/bitmap baskı gerekir; ucuz klon yazıcılarda kod sayfası desteği tutarsız olabilir — sahada test edilmeli.
- Yazıcı durumunu (kâğıt bitti, kapak açık, çevrimdışı) geri okuyabilen yollar (CloudPRNT, ePOS, ajan) tercih edilmeli; iş "basıldı" onayı gelene kadar kuyrukta kalmalı ve panelde "basılamadı" alarmı çıkmalı.

### Gaps
- PrintNode ve benzeri bulut baskı servisleri bu araştırmada incelenmedi (fiyat, ESC/POS raw desteği doğrulanmadı).
- Epson Server Direct Print'in resmi Epson dokümanındaki aralık sınırları/protokol detayı okunamadı; CloudPRNT yoklama aralığı varsayılanı doğrulanmadı.
- Türkiye'de kafelerde yaygın yazıcı markaları (Possify, Perkon, Xprinter vb.) ve bunların bulut baskı desteği hakkında kaynak toplanmadı.

## 6. Gerçek zamanlı mimari desenleri

### Takeaway
Bu başlıkta birincil kaynak toplanmadı; yalnızca PMS/POS API'lerinin dayattığı kısıtlar kaynaklıdır (idempotency referansı, webhook yokluğunda polling, pull modelli yazıcılar). Geri kalanı mühendislik önerisidir.

### Cited Findings
- Cloudbeds her işlemde `referenceID` ayarlanmasını ister; referanssız yeniden gönderim mükerrer kalem yaratır (idempotent posting'in sektördeki karşılığı). — [Cloudbeds – Point of Sale](https://developers.cloudbeds.com/docs/point-of-sale)
- Adisyo'da webhook olmadığından durum senkronu polling ile yapılır ve rate limit'e tabidir. — [Adisyo FAQ](https://developers.adisyo.com/en-US/faq)
- OPERA'da check-in olayları streaming (push) veya business event polling ile alınabilir. — [Oracle – Post POS Charges](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/t_post_pos_to_the_guest_account.htm)
- Bulut yazıcılar pull modeliyle çalışır; tablet/PC arızasından bağımsız basabilir. — [Star EMEA – CloudPRNT](https://star-emea.com/what-is-cloudprnt/)

### Inferences (öneri)
- Sipariş gönderimi: istemci tarafında üretilen `idempotencyKey` (UUID) ile `POST /orders`; sunucu aynı anahtarı tekrar görürse ilk sonucu döner (zayıf Wi-Fi'da çift tıklama/yeniden deneme güvenli).
- Mutfak/panel kanalı: sunucu→panel için SSE veya WebSocket; bağlantı koptuğunda otomatik yeniden bağlanma + "son görülen sıra no'dan itibaren" kaçanları çekme (cursor/sequence); ek güvence olarak 15–30 sn'lik yedek polling. Yalnız push'a güvenilmemeli.
- Teslim onayı: her sipariş panel/yazıcı tarafından açıkça ACK'lenir; N saniyede ACK gelmezse eskalasyon (sesli alarm, ikinci cihaz, garson telefonu bildirimi, gerekirse misafire "siparişiniz henüz onaylanmadı" durumu).
- Outbox deseni: sipariş DB'ye yazılırken aynı transaction'da "gönderilecek işler" (yazıcı işi, POS enjeksiyonu, PMS posting) outbox'a yazılır; worker'lar yeniden deneme + üstel bekleme + dead-letter ile işler. PMS posting başarısızsa sipariş iptal edilmez; charge "beklemede" kalır ve resepsiyon ekranında elle işleme düşer.
- Çevrimdışı tolerans: panel PWA olarak son sipariş listesini yerelde tutar; yerel ajan varsa internet kesilse bile kuyruktaki işleri basar. İnternet tamamen yoksa misafir QR siparişi zaten veremez — panelde "bağlantı yok" göstergesi ve garsonla siparişe dönüş prosedürü gerekir.
- Durum makinesi: `placed → accepted → preparing → ready → delivered → (charged_to_room | paid)`; ayrıca `posting_status: none|pending|posted|failed|reversed` siparişten bağımsız izlenmeli.

### Gaps
- Sipariş sistemlerinin gerçek zamanlı mimarisine dair birincil/karşılaştırmalı kaynak toplanmadı; bu bölüm tümüyle doğrulanmamış tasarım önerisidir.

## 7. Öneri: aşamalı entegrasyon stratejisi ve adapter arayüzü

### Takeaway
Önce tamamen bağımsız çalışan ürün (kendi sipariş paneli/KDS + yazıcı + dahili oda defteri), sonra belgeli ve erişilebilir sistemler için adapter'lar: POS tarafında Adisyo ve SambaPOS, PMS tarafında HotelRunner (ve ticari görüşmeyle Elektraweb). Bu sıralama, kamuya açık doküman bulunabilirliğine dayanır.

### Cited Findings
- Dokümanı açık ve sipariş yazılabilen POS'lar: Adisyo (REST) ve SambaPOS (GraphQL, yerel). — [Adisyo Developers](https://developers.adisyo.com/en-US/save-order); [SambaPOS Forum](https://forum.sambapos.com/t/sambapos-addproduct-using-graphql/23084)
- Dokümanı açık Türk PMS posting API'si: HotelRunner (In-House / Fetch Extras / Posting / Order Cancel). — [HotelRunner Developers](https://developers.hotelrunner.com/custom-apps/pos-integrations/posting)
- Uluslararası PMS'lerde posting modelleri ortak adımlara sahip (arama → bayrak kontrolü → posting → düzeltme) ama hedef kimlik ve düzeltme yöntemi farklı. — [Oracle](https://docs.oracle.com/en/industries/hospitality/integration-platform/pcpig/t_post_pos_to_the_guest_account.htm); [Mews](https://docs.mews.com/connector-api/use-cases/point-of-sale); [Cloudbeds](https://developers.cloudbeds.com/docs/point-of-sale); [Apaleo](https://apaleo.dev/guides/business-cases/pos-integration/guest-reservation-postings)

### Inferences (öneri)
- Aşama 0 (MVP, entegrasyonsuz): QR menü + sipariş; işletme paneli/KDS; opsiyonel yazıcı (CloudPRNT/ePOS veya yerel ajan); dahili oda defteri (`InternalLedgerAdapter`) + resepsiyon ekranı + gün sonu/çıkış dökümü (PDF/CSV).
- Aşama 1: Stay verisini kolaylaştırma — PMS'ten in-house listesi CSV/Excel içe aktarma; defterden PMS'e elle işleme için dışa aktarma şablonları.
- Aşama 2: İlk gerçek adapter'lar — `AdisyoPosAdapter`, `SambaPosAdapter` (yerel ajan ile), `HotelRunnerPmsAdapter`; Elektraweb ile partnerlik görüşmesi.
- Aşama 3: Talebe göre OHIP/Mews/Cloudbeds/Apaleo ve Simpra; dosya tabanlı (FTP/CSV) genel adapter.
- Arayüz taslağı:
  - `PmsAdapter`: `capabilities()` (guestLookup, posting, void, stayEvents, creditLimit, itemized), `listInHouse()`, `lookupGuest({room, surname})`, `postCharge({stayRef, checkNo, lines, taxMode, idempotencyKey})`, `reverseCharge({pmsTxnRef | negatif satır})`, `getStayStatus(stayRef)`, `healthCheck()`.
  - `PosAdapter`: `capabilities()` (orderInject, menuSync, statusRead, tableOrders), `syncMenu()` / ürün eşleme tablosu, `submitOrder({table|room, lines, notes, idempotencyKey})`, `getOrderStatus()`, `cancelOrder()`.
  - `PrintAdapter`: `print(job)`, `status()`; uygulamalar: CloudPRNT, Epson SDP, LocalAgent.
  - Ortak: adapter başına şifreli kimlik bilgisi + eşleme tabloları (ürün↔POS ürünü, kategori↔PMS gelir kodu/departman, vergi modu); tüm çağrılar outbox üzerinden, idempotent; yetenek bayraklarına göre UI davranışı (ör. `guestLookup` yoksa PIN ile dahili doğrulama); adapter hatasında otomatik olarak dahili deftere düşme.
- İlke: dahili defter her zaman yazılır (denetim izi); PMS adapter'ı varsa defter kaydı PMS işlem numarasıyla eşleştirilir, yoksa defter tek doğruluk kaynağıdır.

### Gaps
- Adapter önceliklendirmesi pazar payı verisine değil doküman erişilebilirliğine dayanıyor; hedef müşterilerin gerçekte hangi PMS/POS'u kullandığı saha araştırmasıyla doğrulanmalı.
- Partner programı maliyetleri (Elektraweb, HotelRunner, Simpra, OHIP, Mews, Cloudbeds) doğrulanmadı; iş planına etkisi bilinmiyor.
