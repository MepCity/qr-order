# Mimari kararlar

Bu kayıt tasarım kararlarını ve sonraki aşamaların sınırlarını tanımlar. Uygulama için doğrulama koşulları [yol haritasında](yol-haritasi.md) yer alır.

## 01 · Aynı kurallar, farklı arayüzler

İlk aşamada pnpm ile yönetilen tek bir TypeScript deposu kullanıyoruz. `@qr/domain` kanal ve ödeme kurallarını, `@qr/catalog` menü modelini ve örnek veriyi kapsar. Örnek fiyatlar, ürünler ve konumlar işletme onayı gerektirir.

NestJS API, PostgreSQL'e `pg` üzerinden parametreli SQL ile erişir. İşlem bütünlüğü gerektiren yazmalar aynı bağlantıda yürütülür. İleride Next.js menüsü ve personel ekranları aynı API'yi kullanacak. Ürün fiyatını, satışa uygunluğu, seçenek farklarını ve toplamı sunucu yeniden hesaplayacak. Para tutarları en küçük para biriminde tamsayı olarak işlenecek.

## 02 · QR, konum ve işletme sınırı

QR, hizmet noktasını bulmaya yarar. Oda hesabına harcama yetkisi veya önceki müşterilerin geçmişine erişim vermez. Sunucu işletmeyi, şubeyi ve servis noktasını kayıtlı QR bağından çözer. Personelin erişimi kendi işletme ve şube yetkileriyle sınırlanır.

PostgreSQL şeması satır düzeyinde güvenlik (RLS) kullanır. API bağlantısı tablo sahibi olmayan `qr_runtime` rolüyle kurulmalı. İşletme bağlamı yalnızca işlem boyunca geçerli olmalı. Aynı bağlantıyı sonraki istekte başka bir işletme kullanabilir.

Sipariş aşamasında sorgular, benzersizlik kuralları, önbellek ve canlı bildirimler işletme kapsamını korumalıdır. Bir işletmenin ürününü diğerinin siparişine eklemek veri katmanında da engellenmelidir. Aynı bina, kafe ve otelin aynı tüzel kişi olduğunu kanıtlamaz. Tahsilat hesabı ve mali belge sorumlusu pilot öncesinde doğrulanmalıdır.

## 03 · Kişi, tur ve adisyon

Bir masa ziyareti birden çok misafir oturumu ve sipariş turu içerebilir. Her ürün satırı, siparişi veren oturumla ilişkilendirilmeli. Aynı ürünü aynı seçeneklerle isteyen iki kişinin payları ayrı kalmalı. Mutfak ekranı bunları toplu gösterebilir. Ürün notu yalnızca ait olduğu satıra, sipariş notu ilgili tura bağlanır. Masa kapandığında eski ziyaretin erişimi sonlanır.

Kanalın izin verdiği yöntemler, etkin ödeme imkanları ve varsa yerel kısıtlar birlikte uygulanır. Kesişim boşsa sipariş durur. Her tur, işlem anındaki kural sürümünü ve seçilen yöntemi saklar. Örneğin kafe adisyonu çıkışta kapatılabilir. Otelde kartla peşin ödeme veya doğrulanmış konaklama hesabına aktarım sunulabilir. Sunucu seçimi işlem anında kanal politikasına göre doğrular. Peşin ödeme gereken sipariş doğrulanmadan hazırlık başlamaz.

## 04 · Dış sistemler ve tekrarlar

- **Kart.** Tarayıcının dönüş adresi başarı kanıtı sayılmaz. Sunucu sağlayıcı imzasını, işlem kimliğini, üye işyerini, tutarı ve para birimini kontrol eder. Gerekirse durumu sağlayıcıdan sorgular. Kart numarası ve güvenlik kodu uygulama kayıtlarına girmez.
- **Otel.** Oda numarası yerine doğrulanmış aktif konaklama esas alınır. Harcama izni ve limit kontrol edilir. PMS kaydı onaylanınca hareket “oda hesabına aktarıldı” olarak işaretlenir. Tahsilat ayrıca izlenir.
- **Tekrarlanan istekler.** Bir sipariş turunu tanımlayan tekrar anahtarı (idempotency key) işletme ve misafir oturumu kapsamında benzersizdir. Aynı anahtar ve içerik önceki sonucu döndürür. Farklı içerik çakışma üretir. Sağlayıcı olayları ve mali hareketler için ayrı benzersiz kayıtlar gerekir.
- **Belirsiz sonuç.** Zaman aşımında işlem beklemede kalır. Yeni tahsilat veya aktarım başlatılmadan önce ilk işlem referansıyla mutabakat yapılır. Eşzamanlı tahsilat taleplerinde kalan bakiye ve bekleyen paylar tek veritabanı işlemi içinde kontrol edilir.
