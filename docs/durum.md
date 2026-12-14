# Proje durumu ve devir notu

Bu belge, konuşma geçmişi olmadan projeyi devralacak kişi veya yapay zekâ içindir. Her aşama sonunda güncellenir.

Son güncelleme: 14 Aralık 2026.

## Ürün

Kafe, restoran ve oteller için çok işletmeli QR sipariş ve ödeme platformu. Misafir QR'ı okutur, menüden notlu sipariş verir ve işletmecinin konuma göre belirlediği yöntemle öder (hemen, kalkarken, kasada, oda hesabına). İlk hedef müşteri İstanbul Ataşehir'deki Luwi House Coffee ve aynı binadaki Livinton Hotel'dir. Ürün tek işletmeye bağlı değildir.

Hedef basit bir ilk sürüm değil, müşteriyle görüşmeden büyük oranda tamamlanan, ayarları değiştirilerek farklı işletmelere kurulabilen, uzun yıllar sürdürülebilir bir üründür. Hız için kaliteden ödün verilmez.

## Çalışma düzeni

- Geliştirmeyi ana oturum yönetir ve işleri böler ([AGENTS.md](../AGENTS.md)). Uygulama görevleri `agy` ile Gemini 4 Neon'a verilir ve ana oturumca denetlenir; yetersiz kalan görev Opus 5.5'e geri alınır. Küçük, tarif edilmiş düzeltmeler Sonnet 5.5 ile yapılır. Opus bağımsız incelemesi güvenlik açısından kritik değişikliklerde ve aşama kapanışında yapılır.
- İkinci bir yapay zekâ belirli aralıklarla bağımsız denetim yapar.
- Çalışma `main` dalında yürür. Doğrulanmış her adım `origin` (`MepCity/qr-order`) deposuna gönderilir.
- Commit mesajı tek satır, kısa ve açıklayıcıdır. Yapay zekâ imzası eklenmez.
- Müşteriyle henüz teknik görüşme yapılmadı. Müşteriye özgü her şey ayar veya bağlantı olarak kurulur, gerçek sağlayıcı yokken simülatör kullanılır. Simülatörde çalışan bağlantı canlıya hazır diye raporlanmaz.

## Bugünkü durum (commit `33a8c09`)

Çalışan: sunucuda çizilen, şubenin dillerinde misafir menüsü (arayüz kataloğu Türkçe ve İngilizce; dil tarayıcıdan algılanır, seçim çerezde saklanır, para birimi veriden gelir) (Luwi Ataşehir, 20 kategori, 147 fiyatlı satır), ürün penceresi, satır ve sipariş notları, nokta kapsamlı sepet, bağlantı kopmasında güvenli tekrar, sunucuda fiyat ve kural doğrulaması, ürün seçenekleri ve seçimli set menü (seçim paneli, menüye özel fiyat farkı ve satış durumu, sipariş anı kopyası), satır düzeyinde güvenlikle işletme ayrımı, PostgreSQL'e sipariş turu kaydı.

Ayrıca çalışan (D aşaması): personel hesapları, oturumlar, davet ve parola sıfırlama, yönetim API'si ve işletme paneli (`apps/panel`: yapı ve QR, menü, ayarlar, personel, denetim kaydı).

Yok: mutfak ve bar ekranı, açık adisyon, tahsilat, oda hesabı, kasa ve yazarkasa bağlantısı.

Doğrulama (14 Aralık 2026, bu oturumda çalıştırıldı):

| Komut               | Sonuç                                                                     |
| ------------------- | ------------------------------------------------------------------------- |
| `pnpm verify`       | 514 birim testi ve gerçek PostgreSQL üzerinde 150 entegrasyon testi geçti |
| `pnpm verify:e2e`   | 153 tarayıcı testi geçti (telefon ve masaüstü), kendi açtığı ortamda      |
| `pnpm format:check` | Temiz                                                                     |

Bağımsız denetim (`b9af130`) 4 kritik, 13 yüksek önemde bulgu çıkardı; A aşamasında 19 kalem kapandı. Hiçbiri yerel demoyu bozmaz, kritik olanlar herkese açık yayını engeller. Tam liste: [teknik-borc.md](teknik-borc.md).

## Belgeler

| Belge                                      | İçerik                                           |
| ------------------------------------------ | ------------------------------------------------ |
| [kararlar.md](kararlar.md)                 | Mimari kararlar ve gerekçeleri                   |
| [yol-haritasi.md](yol-haritasi.md)         | Aşamalar ve kabul ölçütleri                      |
| [teknik-borc.md](teknik-borc.md)           | Denetim bulguları ve durumları                   |
| [api.md](api.md)                           | Misafir API sözleşmesi                           |
| [menu-secenekleri.md](menu-secenekleri.md) | Ürün seçenekleri ve set menü (C1)                |
| [ceviri-katmani.md](ceviri-katmani.md)     | Çeviri katmanı (C2)                              |
| [veri-modeli.md](veri-modeli.md)           | Veri modeli                                      |
| `reports/`, `research_notes/`              | Pazar, mevzuat, entegrasyon ve rakip araştırması |

Değişiklik geçmişi için `git log` esas alınır.

## Araştırmadan gelen ve koda yansıması gereken kısıtlar

- **Paraya dokunulmaz.** Her işletme kendi ödeme sağlayıcı hesabını bağlar (önce iyzico, ardından PayTR). Platform fon tutmaz.
- **Yazarkasa.** GİB GMP-3 kılavuzuna göre sipariş yazılımı, siparişi en geç hazırlığa gönderdiği anda yazarkasaya kaydetmek zorundadır. "Yalnız kasada öde" bu yükümlülüğü kaldırmaz. Sipariş akışında hazırlığa gönderim, mali kayıt adımının arkasına takılabilecek ayrı bir adım olarak tasarlanır. Kılavuzun güncelliği mali müşavirle doğrulanmadı.
- **Oda hesabı ödeme değildir**, otel hesabına yazılan bir harcama kaydıdır. QR tek başına yetki vermez; aktif konaklama doğrulanır.
- **Ödeme sağlayıcıları alıcı bilgisi ister** (iyzico: ad, soyad, kimlik numarası, e-posta, adres; PayTR: e-posta, ad, adres, telefon). "Hiçbir şey sormadan öde" akışı sağlayıcıyla netleşmeden varsayılmaz.
- **Luwi.** İki şube farklı menü ve fiyat kullanır. Livinton'ın rezervasyon motorunda protel imzası vardır; otel yazılımının protel olduğu çıkarımdır. Kasa yazılımı ve yazarkasa bilinmiyor.
- **Görseller.** Canlı menüde üretilmiş yemek görseli kullanılmaz. Demo ve tanıtım için kullanılabilir.

## Sıradaki iş

C aşaması sürüyor. C1 (ürün seçenekleri ve set menü), C2 (çeviri katmanı) ve C3 (sunucuda çizim) tamamlandı; üçü de bağımsız incelendi, bulgular düzeltildi.

- **Son doğrulama (`33a8c09`):** 514 birim, 150 entegrasyon, 153 tarayıcı testi geçti (5 tarayıcı testi mobil kopyası olduğu için atlanır). Lint ve biçim temiz.
- **Dikkat:** C1 ve C2 taban geçiş dosyalarını yerinde değiştirdi (karar 11). Başka makinedeki eski yerel veritabanı sağlama toplamı uyuşmazlığı verir; yeniden oluşturulmalıdır.
- **C1 notları:** Luwi seçenek grupları ve fiyat farkları varsayımdır. Süt seçimi isteğe bağlıdır; tek ana ürünlü setlerde yalnız içecek grubu vardır. `priceMinor` seçeneksiz taban fiyattır. Sunucu reddinden sonra istemci menüyü yerinde yeniden çeker.
- **C2 notları:** Arayüz metinleri `apps/storefront/src/i18n` kataloglarındadır; bileşenlerde satır içi iki dilli ifade ve para simgesi bir testle yasaklıdır. Servis noktası adı çok dillidir. Türkçe fiyat biçimi `₺230` oldu. Dil seçimi `qr-locale` çerezindedir.
- **C3 notları:** Menü `app/q/[token]` altında sunucuda çekilir ve ilk HTML'de gelir; güven başlıkları tek işlevden (`src/api-upstream.ts`) üretilir. Tarayıcı testleri `./fixtures` içindeki `test` ile yazılır; sunucunun aldığı menüyü değiştiren testler `stack` düzeneğini kullanır. Mağaza `@qr/domain` kurallarını doğrudan kullanır.
- **Sırada (sırayla):** C aşaması kapandı (`1bf644c`; bağımsız inceleme ve mutasyon denemesi [teknik-borc.md](teknik-borc.md) içinde). Sıradaki iş D aşaması, tasarım [kimlik-ve-yonetim.md](kimlik-ve-yonetim.md): (1) K1 kimlik çekirdeği kapandı (`a92b437`, Opus; bağımsız inceleme commit öncesinde yapıldı); (2) K2 kapandı (`a08b499`, Neon); K3 kapandı (`7ef0c18`, Neon); menü kuralları ve K4 personel yönetimi kapandı (`90ef438`, Opus; bağımsız inceleme commit öncesinde); K5 panel kapandı (`98a3dc4`, Neon); K6 kapandı (`1ed403a`, Neon) ve bağımsız kapanış incelemesinin bulguları düzeltildi (`64ec13f`, Opus). **D aşaması kapandı.** E aşaması sürüyor (tasarım `docs/operasyon.md`): E1 veritabanı ve kurallar kapandı (`e9497ab`, Opus; bağımsız inceleme commit öncesinde); E2 uçlar ve canlı akış kapandı (`bff54d6`, Neon; bağımsız inceleme bulguları Opus ile düzeltildi, commit öncesinde); sırada E3 ekranlar (Neon), E4 kapanış.
- **Açık kalanlar:** [teknik-borc.md](teknik-borc.md) içinde durumu "Açık" olan kalemler.

## Neon denemeleri

Gemini 4 Neon'a verilen görevlerin sonucu burada tutulur (kural: [AGENTS.md](../AGENTS.md)).

| Görev                                                                                             | Sonuç                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Karar                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T7 arka uç yarısı: `INVALID_SELECTION` kalemine `choiceIds` (`33a8c09`, `gemini-4-neon-high`)     | İlk çalıştırma boşa gitti: başsız kipte komut çalıştırmak istedi, izin otomatik reddedildi, hiçbir değişiklik yapmadı. Komut çalıştırmadan yalnız düzenleme yapması söylenen ikinci çalıştırma görevi tam yaptı: altı dosya, hepsi sınır içinde, davranış tarife uygun, mevcut `toEqual` beklentileri gevşetilmeden güncellendi, 7 yeni birim testi. Ana oturum değişikliği okudu; lint, biçim, `verify` ve `verify:e2e` ilk denemede geçti. Opus incelemesi yapılmadı (güvenlik açısından kritik değil; aşama kapanışında bakılacak).                                                                                                                                                                                                                                                                                                        | Kalite yeterli; dar tarifli arka uç görevlerinde Neon ile devam. Tek görevlik kanıt; daha geniş görevde yeniden değerlendirilmeli.                           |
| U7 ve T7 kalanı: `Shopping.tsx` bölünmesi, mağazada `choiceIds` (`e2cff62`, `gemini-4-neon-high`) | İlk çalıştırma yine boşa gitti (izinli olmayan bir kabuk komutu denedi). "Yalnız `pnpm` çalıştır" kuralı ve `--settings` ile verilen izinle ikinci çalıştırma görevi tam yaptı: 883 satırlık bileşen 319 satıra indi, saf durum indirgeyicisi ve üç panel ayrıldı, 13 yeni birim testi. Tarayıcı testlerine dokunmadı; lint, biçim, `verify` ve `verify:e2e` (153) ilk denemede geçti.                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Kalite yeterli; güçlü test ağı olan yeniden düzenlemeler Neon'a verilebilir. `agy` her çağrıda `--settings` izni ve "yalnız pnpm" uyarısıyla çalıştırılmalı. |
| K2: yönetim API'si, yapı, QR ve ayar uçları (`a08b499`, `gemini-4-neon-high`)                     | Tek çalıştırmada tamamladı: 29 uç, 18 yeni dosya, 13 entegrasyon ve 25 birim testi. Lint, biçim, `verify` ve `verify:e2e` ilk denemede geçti. Kapsam dışına çıkmadı, göçlere dokunmadı; bunun yerine şemadaki dört boşluğu raporladı (açık ziyaretli noktanın arşivi, şubenin markası, yapı sınırları, marka kapsamlı ayar). Dört servis dosyası birbirine çok benziyor (yinelenen kod).                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Kalite yeterli. Veritabanının zorladığı güvenlik sınırı içinde kalan CRUD işleri Neon'a verilebilir; kimlik, yetki ve kilit gerektiren işler Opus'ta kalır.  |
| K3: menü yönetim uçları (`7ef0c18`, `gemini-4-neon-high`)                                         | Tek çalıştırmada tamamladı: 24 yeni dosya, ortak yardımcıları yeniden kullandı, kiracı ayrımı ve başlık testlerini K3 uçlarını kapsayacak şekilde genişletti. Lint, biçim, `verify` ve `verify:e2e` ilk denemede geçti. Menü tablolarında veritabanının zorlamadığı yedi kural grubunu raporladı; hiçbirini yalnız API'de zorlamadı.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Kalite yeterli. Beş saatlik Gemini kotasının yarısından fazlasını kullandı; büyük görevler arasında kota izlenmeli.                                          |
| K5: işletme paneli `apps/panel` (`98a3dc4`, `gemini-4-neon-high`)                                 | Tek çalıştırmada tamamladı: yeni Next.js uygulaması (272 dosya), bağımlılıksız QR kodlayıcı (yayımlanmış vektörler ve projenin kendi yazdığı test çözücüsüyle gidiş dönüş; raporlanan "Chrome'un kendi okuyucusuyla doğrulama" aslında hiç çalışmadı: SVG `blob:` adresiyle yüklendiği için panelin CSP'si engelledi ve hata "desteklenmiyor" sayılıp test atlandı. D kapanış incelemesinde düzeltildi: `data:` adresi, yalnız okuyucu yoksa atlama, ayrıca `jsqr` ile bağımsız birim testi), gerçek yığına karşı 8 tarayıcı senaryosu (iki ekran boyutunda 16 test). Kilit dosyasına yalnız yeni paket girdi. Eksikler: 14 ekran dosyası 250 satır sınırını aşıyor (en büyüğü 511), menü düzenleme ekranlarının tarayıcı testi yok, listeler ilk 100 kayıtla sınırlı. API'de eksik olan dört şeyi raporladı (denetim kaydı okuma ucu dahil). | Kalite yeterli, sınır aşımları K6'da kapatılır. Arayüz işleri de Neon'a verilebilir; dosya boyutu sınırı görevde daha sert yazılmalı.                        |
| E2: operasyon uçları ve canlı akış (`bff54d6`, `gemini-4-neon-high`)                              | Tek çalıştırmada 28 yönetim ucu, SSE akışı, misafir durum/geri çekme/çağrı uçları ve panel akış vekili; sözleşmeye bağlı kaldı ve on belirsizliği kendisi raporladı (yanlış adlandırdığım ayar dahil). Bağımsız inceleme üç yüksek bulgu çıkardı: açık akışın oturumu süresiz canlı tutması, abone başına okumanın bağlantı havuzunu tüketmesi, çağrının ayara bağlanmaması.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Kalite yeterli ama eşzamanlılık ve kaynak sınırı gibi tarif edilmeyen konularda zayıf; akış gibi kritik parçalar Neon yazsa da Opus incelemesi şart.         |

`.agy/settings.json` (yalnız `pnpm` izni) kullanıcı onayıyla eklendi, ancak bu dosyayla henüz hiçbir `agy` çalıştırması yapılmadı: kural sözdizimi `agy` hata iletisindeki örneğe (`command(<hedef>)`) göre yazıldı ve denenmedi. İlk kullanımda Neon'un `pnpm` çalıştırabildiği doğrulanmalı.
