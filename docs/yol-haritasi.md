# Yol haritası ve kabul ölçütleri

Aşamalar teknik bağımlılık sırasına göre dizilmiştir. Her aşama, kabul ölçütleri testle kanıtlanmadan kapanmaz. Denetim bulgularının hangi aşamada kapanacağı [teknik borç](teknik-borc.md) belgesinde yazılıdır. [Mimari kararlar](kararlar.md) veri sahipliğini ve dış sistemlerle çalışma kurallarını açıklar.

## Aşama sırası

| Aşama | Kapsam                                                                                                                                       | Durum                  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1, 2  | Katalog, kanal kuralları, sipariş kaydı ve misafir menüsü                                                                                    | Tamamlandı (`b9af130`) |
| A     | Sağlamlaştırma: denetimde bulunan güvenlik, kurtarma ve araç eksikleri. Mimari değişiklik içermez.                                           | Tamamlandı (`ea84f78`) |
| B     | Veri modeli: geçiş aracı, roller, işletme → marka → şube → alan → servis noktası, ayar kalıtımı, rastgele QR anahtarı, ziyaret yaşam döngüsü | Tamamlandı (`dceb6e0`) |
| C     | Menü derinliği: seçenekler, set menü, şube menüsü ve fiyatı, vergi oranı, çeviri katmanı, sunucuda çizim                                     | Tamamlandı (`1bf644c`) |
| D     | Kimlik ve yönetim: personel hesapları, roller, denetim kaydı, işletme paneli (menü, masa, oda, QR, kurallar)                                 | Tamamlandı (`64ec13f`) |
| E     | Operasyon: açık adisyon, mutfak ve bar ekranı, sipariş durumu, garson çağırma, canlı güncelleme (aşağıda 3)                                  | Sürüyor                |
| F     | Tasarım: tema sınırı, tasarım sistemi, nihai görsel yön, görsel hakları, performans ve erişilebilirlik bütçeleri                             | Bekliyor               |
| G     | Tahsilat: sağlayıcı arayüzü, simülatör, iyzico ve PayTR test ortamı, iade, hesap bölme, mutabakat (aşağıda 4)                                | Bekliyor               |
| H     | Otel ve mali bağlantılar: konaklama doğrulaması, oda hesabı, otel ve kasa yazılımı arayüzleri, yazarkasa adımı, simülatörler (aşağıda 5)     | Bekliyor               |
| I     | Üretim hazırlığı: izleme, yedekleme, yük testi, dağıtım, sızma testi, platform yönetimi, pilot                                               | Bekliyor               |

Tasarım (F) bilinçli olarak işlevden sonra gelir; arayüz o zamana kadar değiştirilebilir kalacak şekilde yazılır. Yazarkasa adımının sipariş akışındaki yeri E aşamasında ayrılır, gerçek cihaz bağlantısı işletme bilgisi gelince yapılır.

## A · Sağlamlaştırma

- Kök adres sipariş ekranı açmaz. Yanlış eşleşen ve kullanılmayan görseller yayından kalkar.
- Aynı anahtarla gelen paralel istekler bağlantı havuzunu tüketmez; ikinci istek beklemeden `IN_PROGRESS` alır.
- Bekleyen gönderimde oturum sona ererse veya anahtar çakışırsa misafir sepetini kurtarabilir. QR yeni sekmede yeniden okutulduğunda bekleyen gönderim çift siparişe dönüşmez.
- Fiyat veya satış durumu değişen ürünler hata yanıtında kimlikleriyle bildirilir.
- API sağlık ve hazırlık uçları sunar, her isteği korelasyon kimliğiyle kaydeder, ortam ayarlarını açılışta doğrular.
- Entegrasyon testleri birbirinden bağımsız çalışır. Denetimde listelenen eksik senaryolar eklenir.
- ESLint ve ortak `tsconfig` tüm paketlerde geçer. `pnpm verify` tarayıcı testlerini kendi açtığı ortamda çalıştırır ve başka bir demonun bağlantı noktasına ihtiyaç duymaz.

## 1 · Katalog, kanal kuralları ve sipariş kaydı

- Temiz kurulumda paketler derlenir. Birim testleri ve gerçek PostgreSQL üzerinde entegrasyon testleri ayrı ayrı geçer.
- Örnek menüde ürün kimlikleri benzersizdir. Her kategori bağlantısı geçerlidir. Türkçe ve İngilizce adlar doludur. TRY fiyatları kuruş cinsinden tamsayıdır.
- Aynı katalog kullanıldığında masa ve oda farklı ödeme seçenekleri sunabilir. Tanımsız konuma başka bir işletmenin menüsü açılmaz. Demo sırasında dışarıya tahsilat veya oda hesabı isteği gitmez.
- Aynı misafir aynı siparişi eşzamanlı gönderirse tek tur, tek satır kümesi ve tek olay kaydı oluşur. Aynı anahtarla farklı gövde reddedilir. Yazma hatasında bu kayıtların tümü geri alınır.
- Peşin, oda hesabı ve personel onaylı siparişler doğru bekleme durumuna geçer. Kayıt tek başına mutfağa gönderim sayılmaz. Aynı veritabanı bağlantısıyla art arda iki işletmeye erişildiğinde ilk işletmenin kayıtları ikinciye görünmez.

## 2 · Next.js misafir menüsü

- Müşteri hesap açmadan QR ile doğru konuma ulaşır. Dil, kategori ve arama değişince sepet korunur. Ürün seçenekleri, satır notları ve genel not ödeme öncesinde görülebilir.
- 320, 390, 768 ve 1440 piksel genişlikte yatay taşma oluşmaz. iOS Safari ve Android Chrome üzerinde sipariş özeti klavye açıldığında da erişilebilir. Klavye odağı ve ekran okuyucu etiketleri kontrol edilir.

## 3 · Sipariş, açık adisyon ve operasyon

- Aynı masadan iki telefon aynı kahveyi sipariş eder. Tek adisyonda iki ayrı misafir payı oluşur. İkinci tur doğru ziyarete eklenir. Masa yeniden açılınca önceki tur görünmez.
- Aynı gönderim paralel yinelendiğinde bir sipariş ve istasyon başına tek hazırlık kaydı oluşur. Aynı anahtarla değişik içerik reddedilir. Bağlantı sonrası mutfak ve bar eksik kayıtları birer kez alır.
- Yetkili yönetici satış durumunu ve ödeme politikasını değiştirebilir. Eski sepetin fiyatı veya uygunluğu değiştiğinde müşteri yeniden onay verir. Başka işletmenin personeli siparişi ne okuyabilir ne değiştirebilir.

## 4 · Tahsilat ve kasa

- Sağlayıcının test ortamında başarılı, reddedilen, yarıda kalan ve yinelenen ödeme sınanır. Ön ödeme isteyen sipariş yalnızca doğrulanmış sonuçla mutfağa gider. Aynı bakiye için eşzamanlı iki ödeme fazla tahsilat yaratmaz.
- Kısmi iade ve iptal sonrası adisyon, sağlayıcı hareketleri ve kasa raporu tutar. Siparişin mali sisteme iletilme zamanı, belge türü ve cihaz bağlantısı işletmenin kasa sağlayıcısıyla pilot öncesinde doğrulanır.

## 5 · Otel ve pilot

- Aktif konaklama, oda değişimi, çıkış, harcama yasağı ve limit aşımı test edilir. Otel yönetim sistemi (PMS) yanıt vermezse misafire başarı gösterilmez. Sonradan gelen onay tek hareketle eşleşir.
- PMS erişimi yoksa otomatik aktarım kapalı kalır. Resepsiyon onaylı işleyiş seçilmişse görevli, zaman ve harici referans kaydedilir.
- Önce sınırlı sayıda masa ve odada bir servis vardiyası izlenir. Sipariş, tahsilat ve oda hesabı farkları sıfırlanmadan kapsam genişletilmez. Mevcut işleyişe dönüş ve yedekten geri yükleme provası tamamlanır.
