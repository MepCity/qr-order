# Yol haritası ve kabul ölçütleri

İlk aşama geliştirme kapsamındadır. Sonraki aşamalar planlanmıştır. Aşağıdaki ölçütler test hedefidir. [Mimari kararlar](kararlar.md) veri sahipliğini ve dış sistemlerle çalışma kurallarını açıklar.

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
