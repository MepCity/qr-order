# Teknik borç ve denetim bulguları

13 Aralık 2026 tarihli bağımsız denetimin (commit `b9af130`) sonuçlarıdır. Her kalemin durumu burada güncel tutulur. Kapanan kalem silinmez, `Kapandı` olarak işaretlenir ve commit kimliği yazılır.

Önem dereceleri: **K** üretime veya herkese açık yayına engel, **Y** yüksek, **O** orta, **D** düşük.

## Güvenlik ve kötüye kullanım

| No  | Önem | Bulgu                                                                                                                                         | Çözüm                                                                                                           | Aşama | Durum                                                                    |
| --- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------ |
| G1  | K    | Kök adres (`/`) sabit olarak `salon-12` masasının sipariş ekranını açıyor (`apps/storefront/src/app/page.tsx`).                               | Kök sayfa sipariş alamayan bir karşılama sayfası olur.                                                          | A     | Kapandı (`1d5aa4f`)                                                      |
| G2  | K    | Servis kodları tahmin edilebilir (`salon-12`) ve tüm işletmeler için tek ad alanında. 404 ile 409 farkı konum taramasına izin veriyor.        | En az 128 bit rastgele, yenilenebilir QR anahtarı. Görünen etiket anahtardan ayrılır.                           | B     | Kapandı (`d4b0c2d`)                                                      |
| G3  | K    | Oturum açma kimliksiz ve sınırsız. Ziyaretler önceden açık. `guests` tablosu sınırsız büyür.                                                  | Hız sınırı, ziyaret açma kuralı, süresi dolan kayıtlar için temizlik işi.                                       | B     | Kapandı (`9b2742e`)                                                      |
| G4  | Y    | Aynı anahtarla gelen paralel istekler veritabanı kilidinde bekleyip 10 bağlantılık ortak havuzu tüketebilir.                                  | `pg_try_advisory_xact_lock` ve 409 `IN_PROGRESS`, `lock_timeout`, işlem içi boşta kalma zaman aşımı.            | A     | Kapandı (`dc4b81f`)                                                      |
| G5  | Y    | İçerik güvenlik politikası eksik (`default-src`, `script-src` yok), HSTS ve Permissions-Policy yok. Misafir anahtarı `sessionStorage` içinde. | Sıkı CSP, eksik başlıklar. Anahtarın saklanma biçimi B aşamasında oturum tasarımıyla birlikte gözden geçirilir. | A     | Kısmen (`1d5aa4f`): CSP ve başlıklar tamam, anahtar saklama B aşamasında |
| G6  | O    | İşletme bağlamı çalışma rolünün kendisinin ayarlayabildiği bir değişken. Güvence tek kod yoluna dayanıyor.                                    | `set_config` tek yardımcıda kalır, başka kullanımı lint kuralıyla yasaklanır.                                   | A     | Kapandı (`dc4b81f`)                                                      |
| G7  | Y    | Sahip rolü süper kullanıcı. `FORCE ROW LEVEL SECURITY` yok. İleride sahip rolüyle çalışan süreçler ayrımı sessizce aşar.                      | Süper kullanıcı olmayan sahip, `FORCE RLS`, personel ve işçi süreçleri için ayrı roller.                        | B     | Kapandı (`d4b0c2d`)                                                      |

## Veri modeli

| No  | Önem | Bulgu                                                                                            | Çözüm                                                                     | Aşama | Durum               |
| --- | ---- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- | ----- | ------------------- |
| V1  | Y    | Şema sürümleme yok. Tek `001_init.sql` geçici veritabanına uygulanıyor.                          | Geçiş (migration) aracı ve sürüm tablosu.                                 | B     | Kapandı (`d4b0c2d`) |
| V2  | Y    | Hiyerarşi yalnız `venues → points`. İşletme, marka, şube, alan katmanları yok.                   | İşletme → marka → şube → alan → servis noktası modeli.                    | B     | Kapandı (`d4b0c2d`) |
| V3  | Y    | Kanal yalnız `CAFE` ve `ROOM`. Ayarlar yalnız servis noktasında.                                 | Genişleyebilir kanal türü ve işletme → şube → alan → nokta ayar kalıtımı. | B     | Kapandı (`d4b0c2d`) |
| V4  | Y    | Ürün seçenekleri ve set menü tablosu yok. Beş kampanya siparişe kapalı.                          | Seçenek grupları, ücretli ekstralar, seçimli set menü.                    | C     | Açık                |
| V5  | Y    | Şube bazında menü ve fiyat yok. Ürün sırası yok (menü kimliğe göre alfabetik). KDV oranı yok.    | Şube menüsü, sıra alanı, ürün başına vergi oranı.                         | B, C  | Kapandı (`d4b0c2d`) |
| V6  | O    | Denetim kaydı ve sipariş durum geçmişi yok.                                                      | Değiştirilemez olay kaydı.                                                | D     | Açık                |
| V7  | O    | Outbox'ı okuyan süreç yok. Kimlik, içerik, işlenme zamanı ve deneme sayısı alanları eksik.       | Outbox şeması tamamlanır, tüketici süreç yazılır.                         | E     | Açık                |
| V8  | D    | Alan kuralları 0 fiyatı kabul ediyor, veritabanı reddediyor. 1–20 adet sınırı üç yerde tekrarlı. | Tek kaynak: `@qr/domain` sabitleri.                                       | A     | Kapandı (`dc4b81f`) |

## API

| No  | Önem | Bulgu                                                                                                 | Çözüm                                                             | Aşama | Durum               |
| --- | ---- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----- | ------------------- |
| A1  | O    | Menü okuması dahil her istekte satır kilidi alınıyor. Bunun için `UPDATE(id)` yetkisi verilmiş.       | Kilit yalnız sipariş işleminde kalır.                             | A     | Kapandı (`dc4b81f`) |
| A2  | O    | İstek parmak izi şemanın çıktı biçimine bağlı. Yeni alan eklenince yeniden denenen istekler 409 alır. | Sürüm önekli, açık alanlardan kurulan kanonik özet.               | A     | Kapandı (`dc4b81f`) |
| A3  | O    | İstek ve korelasyon kaydı, sağlık ve hazırlık uçları, yapılandırma şeması, gövde boyutu sınırı yok.   | Yapılandırılmış kayıt, `/healthz` ve `/readyz`, doğrulanan ortam. | A     | Kapandı (`dc4b81f`) |
| A4  | O    | `PRICE_CHANGED` ve `ITEM_UNAVAILABLE` hangi ürün olduğunu bildirmiyor. `TOTAL_LIMIT` 409 dönüyor.     | Hata gövdesinde ürün kimlikleri, 422.                             | A     | Kapandı (`dc4b81f`) |
| A5  | D    | Tur notunda satır sonu normalleştirilmiyor, satır notunda normalleştiriliyor.                         | Tek not normalleştirme işlevi.                                    | A     | Kapandı (`dc4b81f`) |
| A6  | O    | Entegrasyon testleri ortak durumu değiştiriyor ve sıraya bağımlı. Eksik senaryolar var.               | Test başına yalıtılmış veri, eksik senaryolar eklenir.            | A     | Kapandı (`dc4b81f`) |

Eksik API test senaryoları: başka işletmenin kimliğiyle yazma denemesi, UPDATE ve DELETE reddi, başka koddan sipariş okuma, eksik veya bozuk başlıklar, bozuk JSON, büyük gövde, aynı anahtarla eşzamanlı farklı gövdeler, aynı ürünün sepette iki kez geçmesi, 40 satır sınırı.

## Misafir arayüzü

| No  | Önem | Bulgu                                                                                                                                   | Çözüm                                                                              | Aşama | Durum                                                                       |
| --- | ---- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------- |
| U1  | Y    | Bekleyen gönderimde 401 veya `REQUEST_KEY_REUSED` gelirse sepet kalıcı olarak kilitleniyor.                                             | Açık kurtarma eylemi ve sunucuda anahtarla tur sorgulama.                          | A     | Kapandı (`1d5aa4f`)                                                         |
| U2  | Y    | Bekleyen istek anahtarı sekmeye bağlı. QR yeniden okutulunca kaybolur, çift sipariş oluşabilir.                                         | Nokta ve ziyaret kapsamlı, süreli kalıcı saklama.                                  | A     | Kapandı (`1d5aa4f`)                                                         |
| U3  | Y    | Sayfanın tamamı istemcide çiziliyor. İlk HTML yalnız "Menü açılıyor…". `loading`, `error`, `not-found` ve sayfa üst verisi yok.         | Menü sunucuda çekilir. Yalnız sepet ve pencereler istemci bileşeni olur.           | C     | Açık                                                                        |
| U4  | Y    | API adresi `next.config.mjs` içinde sabit.                                                                                              | Ortam değişkeni.                                                                   | A     | Kapandı (`1d5aa4f`)                                                         |
| U5  | Y    | Tema paketi gerçek bir sınır değil: marka kodda kayıtlı, logo ve kategori adları bileşenlere gömülü, 56 sabit renk var.                 | Marka profili veri olarak gelir. CSS yalnız anlamsal değişken kullanır.            | F     | Açık                                                                        |
| U6  | Y    | Çeviri katmanı yok (yaklaşık 65 satır içi ifade). Para birimi sabit `₺`. Tarayıcı dili algılanmıyor.                                    | Mesaj kataloğu, `Intl` ile para ve çoğul, API'den gelen yerelleştirilmiş adlar.    | C     | Açık                                                                        |
| U7  | O    | `Shopping.tsx` 704 satır: durum makinesi, hata eşlemesi ve üç panel tek bileşende.                                                      | `useReducer` ve ayrı panel bileşenleri.                                            | C     | Açık                                                                        |
| U8  | O    | Sipariş fişi durağan. `GET /orders/{id}` kullanılmıyor.                                                                                 | Sipariş durumu takibi.                                                             | E     | Açık                                                                        |
| U9  | O    | `mode` değeri `DEMO` olmayan her yanıt "Menüye ulaşılamıyor" gösteriyor.                                                                | Mod yalnız bir uyarı şeridini belirler.                                            | A     | Kapandı (`1d5aa4f`)                                                         |
| U10 | O    | Görseller ham `<img>`, boyut ve `srcset` yok. `public/` 2,9 MB, önbellek başlığı `max-age=0`.                                           | Boyutlu ve duyarlı görseller, içerik özetli dosya adları, uzun önbellek.           | F     | Açık                                                                        |
| U11 | O    | Erişilebilirlik: tükenmiş ürünün ayrıntısına klavyeyle ulaşılamıyor, 6 px metin, düşük kontrastlı pasif durum, 40–42 px dokunma hedefi. | Nihai tasarımda 44 px hedef ve ölçülmüş kontrast. Klavye erişimi şimdi düzeltilir. | A, F  | Kısmen (`1d5aa4f`): klavye erişimi ve küçük metin tamam, kalan F aşamasında |
| U12 | D    | Ad yedeği tutarsız, sepet satırlarında dizin anahtarı, `[!!panel]` bağımlılığı.                                                         | Küçük düzeltmeler.                                                                 | A     | Kapandı (`1d5aa4f`)                                                         |

Eksik tarayıcı testleri: aynı masada iki cihaz, bekleyen gönderimde 401, `POLICY_CHANGED` ve `ITEM_UNAVAILABLE`, yeni sekmede yeniden okutma, dil değişiminde sepet içeriğinin doğrulanması.

## İçerik ve haklar

| No  | Önem | Bulgu                                                                                                                                                    | Çözüm                                                                    | Aşama | Durum               |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ----- | ------------------- |
| H1  | K    | 76 ürün fotoğrafının tamamı luwihouse.com'dan alınmış, yazılı izin yok.                                                                                  | Yazılı izin veya kendi çekimimiz. Herkese açık yayından önce şart.       | F     | Açık                |
| H2  | Y    | Yanlış eşleşen görseller ürünü yanlış temsil ediyor (ör. double espresso için Türk kahvesi, tavuklu quesadilla için etli). Bir görselde marka ürünü var. | Yanlış eşleşmeler kaldırılır, görseli olmayan ürün görselsiz gösterilir. | A     | Kapandı (`1d5aa4f`) |
| H3  | D    | `hero.webp` kullanılmıyor ama yayımlanıyor.                                                                                                              | Silinir.                                                                 | A     | Kapandı (`1d5aa4f`) |

## Araçlar ve süreç

| No  | Önem | Bulgu                                                                                                               | Çözüm                                                                  | Aşama | Durum               |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----- | ------------------- |
| T1  | O    | ESLint yok. `tsconfig` ayarları paketler arasında tutarsız.                                                         | Ortak temel `tsconfig`, ESLint, modül sınırı kuralları.                | A     | Kapandı (`ea84f78`) |
| T2  | O    | Sürüm sabitleme karışık. `engines` ile `.nvmrc` farklı. CI eylemleri etiketle sabitlenmiş, bağımlılık denetimi yok. | Tutarlı sabitleme, SHA ile eylemler, bağımlılık denetimi.              | A     | Kapandı (`ea84f78`) |
| T3  | O    | Tarayıcı testleri çalışan bir demoya ve sabit bağlantı noktalarına bağlı. `pnpm verify` bunları kapsamıyor.         | Bağlantı noktaları ayarlanabilir, tarayıcı testleri doğrulamaya girer. | A     | Kapandı (`1d5aa4f`) |
| T4  | D    | `lab.mjs` zorla sonlandırmada konteyneri bırakıyor (etiketle bulunabiliyor).                                        | Başlangıçta eski konteyner temizliği.                                  | A     | Kapandı (`1d5aa4f`) |
| T5  | D    | `@qr/catalog` genel adlı ama içeriği Luwi verisi. Luwi değerleri `seed.mjs` içine gömülü.                           | Örnek veri ayrı pakete, katalog modeli genel kalır.                    | B     | Kapandı (`d4b0c2d`) |

## B aşaması bağımsız incelemesi (`d4b0c2d`)

Yeni veri modeli ayrı bir veritabanında denenerek incelendi. Kritik bulgu çıkmadı. Satır düzeyinde güvenlik, rol sınırları, anahtar arama işlevi ve harcama limiti yarışı deneyle doğrulandı.

| No  | Önem | Bulgu                                                                                                                                                                         | Çözüm                                                                               | Aşama | Durum                                                                     |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------- |
| R1  | Y    | Büyük harfli veya çift eğik çizgili yolda QR anahtarı istek kaydına düz yazılıyor.                                                                                            | İzin listeli yol kaydı, harf duyarlı yönlendirme.                                   | B     | Kapandı (`9b2742e`)                                                       |
| R2  | Y    | Geçiş sağlama toplamı satır sonuna duyarlı; `.gitattributes` yok. Windows'ta dağıtımı durdurur.                                                                               | Satır sonu normalleştirme, `.gitattributes`.                                        | B     | Kapandı (`9b2742e`)                                                       |
| R3  | O    | Çalışma rolü outbox'a ve sunucunun belirlemesi gereken sütunlara serbestçe yazabiliyor.                                                                                       | Sütun düzeyinde yetki, olay türü kısıtı.                                            | B     | Kapandı (`9b2742e`)                                                       |
| R4  | O    | Sipariş turunda para birimi ve şube, nokta, menü bilgisi saklanmıyor.                                                                                                         | Sipariş anında kopyalanır.                                                          | B     | Kapandı (`9b2742e`)                                                       |
| R5  | O    | Alt düzey, üst düzeyin sipariş kapatma ve harcama limiti ayarını ezebiliyor.                                                                                                  | Kapatma tüm düzeylerde VE, limit en küçük değer. Ayar geçmişi tutulur.              | B     | Kapandı (`9b2742e`)                                                       |
| R6  | O    | İşletme bağlamı veritabanında zorlanmıyor; denetim satır bazlı ve belirli klasörlerle sınırlı.                                                                                | Denetim genişletilir. Veritabanında zorlama personel API'siyle birlikte ele alınır. | B, D  | Kısmen (`9b2742e`): denetim genişledi, veritabanında zorlama D aşamasında |
| R7  | O    | Geçiş çalıştırıcısında kilit ve sorgu zaman aşımı yok; oturum ayarları dosyalar arasında sızabiliyor.                                                                         | Dosya başına zaman aşımı, dosyalar arası sıfırlama.                                 | B     | Kapandı (`9b2742e`)                                                       |
| R8  | D    | Ham QR anahtarı tarayıcı depolama anahtarlarında; fiş çözülmüş ayarların tamamını gösteriyor; arşiv alanları ve bazı dizinler eksik; saat dilimi yalnız biçimce denetleniyor. | Küçük düzeltmeler.                                                                  | B     | Kapandı (`9b2742e`)                                                       |

## B2 sonrası açık kalanlar (`9b2742e`)

| No  | Önem | Bulgu                                                                                                                                                       | Çözüm                                                    | Aşama | Durum               |
| --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ----- | ------------------- |
| S1  | O    | Vekilin istemci adresini ve sırrı API'ye ilettiği yalnız birim testiyle sınandı; yerel ortamda adres başına sınır web üzerinden gelen trafikte etkin değil. | Uçtan uca test; sunucuda çizimden önce zorunlu.          | C     | Kapandı (`dceb6e0`) |
| S2  | D    | `/q/<anahtar>` adresi web katmanının erişim kayıtlarında ham anahtar bırakabilir.                                                                           | Web katmanında kayıt maskeleme, barındırma ayarı.        | I     | Açık                |
| S3  | D    | Sağlama toplamı tek başına CR karakterini de LF'e çeviriyor; PgBouncer algılaması gerçek PgBouncer ile denenmedi.                                           | Geçiş dosyalarında CR yasağı; dağıtım provasında deneme. | I     | Açık                |
| S4  | D    | Sipariş vermiş misafir oturumları süresiz saklanıyor.                                                                                                       | Saklama süresi ve anonimleştirme (KVKK).                 | E     | Açık                |

## B2 bağımsız incelemesi (`9b2742e`)

Kritik bulgu yok. Ziyaret açma yarışı, harcama limiti yarışı, yol izin listesi, rol sınırları ve temizlik işinin eşzamanlı çalışması deneyle doğrulandı.

| No  | Önem | Bulgu                                                                                                                                                                                                                                                                                                                | Çözüm                                                                            | Aşama | Durum               |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----- | ------------------- |
| P1  | Y    | İstemci adresi bilinmediğinde (başlık yok veya liste biçiminde) menü, sipariş ve fiş için hız sınırı hiç uygulanmıyor. Yerel ortam tam bu durumda çalışıyor.                                                                                                                                                         | Adres yoksa nokta başına sınır; eksik yapılandırmada açılış reddi; liste kuralı. | B     | Kapandı (`dceb6e0`) |
| P2  | O    | Veritabanı sipariş turu kurallarını zorlamıyor: kapalı ziyarete tur, yanlış para birimi, tutarsız durum, sahte outbox içeriği yazılabiliyor.                                                                                                                                                                         | Tetikleyici ve kısıtlar; outbox içeriği veritabanında üretilir.                  | B     | Kapandı (`dceb6e0`) |
| P3  | O    | Güvenli olmayan bağlamda (yerel ağ adresi üzerinden http) sipariş verilemiyor; telefonla yerel deneme çalışmaz.                                                                                                                                                                                                      | Saf JS özet yedeği.                                                              | B     | Kapandı (`dceb6e0`) |
| P4  | O    | Ayar geçmişi yazıcıya bağlı; doğrudan yazımda geçmiş oluşmuyor.                                                                                                                                                                                                                                                      | Geçmiş, tetikleyiciyle yazılır.                                                  | B     | Kapandı (`dceb6e0`) |
| P5  | O    | Ayar ile menü bağlaması ayrı sorgulardan okunuyor; aynı anda değişirlerse tur eski ayarı ve yeni menüyü taşıyabilir.                                                                                                                                                                                                 | Tek sorguda okuma; yarış testi güçlendirilir.                                    | B     | Kapandı (`dceb6e0`) |
| P6  | D    | Küçük kalemler: IPv4 eşlemeli adres anahtarı, son etkinlik zamanının geri alınabilmesi, temizlik komutunun bağlantı hatası çıktısı, işlevlerde varsayılan çalıştırma yetkisi, temizlik rolünün tur sahipliği görünümü, geçiş tarayıcısı açıkları, gövde ayrıştırma sırası, kapanan ziyarette yinelenen isteğin fişi. | Tek tek düzeltme ve test.                                                        | B     | Kapandı (`dceb6e0`) |
| P7  | D    | Hız sınırı süreç başına çalışır; geniş IPv6 bloğu olan saldırgan her istekte yeni kova alır.                                                                                                                                                                                                                         | Paylaşılan depo ve daha geniş önek kovası.                                       | I     | Açık                |

## B2 düzeltmelerinden kalanlar (`dceb6e0`)

| No  | Önem | Bulgu                                                                                          | Çözüm                                   | Aşama | Durum |
| --- | ---- | ---------------------------------------------------------------------------------------------- | --------------------------------------- | ----- | ----- |
| Q1  | D    | Yeni testlerin düzeltme olmadan kaldığı sistematik olarak gösterilmedi (P5 yarış testi dahil). | Seçili testler için mutasyon denemesi.  | C     | Açık  |
| Q2  | D    | Sahip rolü `qr_directory` rolüne geçebiliyor.                                                  | Rol ayrımı personel API'siyle birlikte. | D     | Açık  |

## Doğrulanamayanlar

- CI iş akışı hiç çalıştırılmadı (uzak depo yok). Eylem sürümleri ve Dependabot ayarı ilk gönderimde doğrulanmalı.
- ESLint 9 kullanılıyor; React ve erişilebilirlik eklentileri 10 sürümünü destekleyince yükseltilmeli.
- Gerçek cihazda klavye açıkken sepet erişimi, ekran okuyucu davranışı ve ölçülmüş kontrast oranları.
- Havuz tükenmesi senaryosu (G4) çalıştırılarak denenmedi, kod okumasından çıkarımdır.
- Luwi ile görsel kullanım anlaşması olup olmadığı.
