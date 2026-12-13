# Proje durumu ve devir notu

Bu belge, konuşma geçmişi olmadan projeyi devralacak kişi veya yapay zekâ içindir. Her aşama sonunda güncellenir.

Son güncelleme: 13 Aralık 2026.

## Ürün

Kafe, restoran ve oteller için çok işletmeli QR sipariş ve ödeme platformu. Misafir QR'ı okutur, menüden notlu sipariş verir ve işletmecinin konuma göre belirlediği yöntemle öder (hemen, kalkarken, kasada, oda hesabına). İlk hedef müşteri İstanbul Ataşehir'deki Luwi House Coffee ve aynı binadaki Livinton Hotel'dir. Ürün tek işletmeye bağlı değildir.

Hedef basit bir ilk sürüm değil, müşteriyle görüşmeden büyük oranda tamamlanan, ayarları değiştirilerek farklı işletmelere kurulabilen, uzun yıllar sürdürülebilir bir üründür. Hız için kaliteden ödün verilmez.

## Çalışma düzeni

- Geliştirmeyi ana oturum yönetir, uygulama işlerini alt ajanlara böler ([AGENTS.md](../AGENTS.md)). Büyük işler Opus 5.5, küçük işler Sonnet 5.5 ile, orta çaba düzeyinde yürütülür.
- İkinci bir yapay zekâ belirli aralıklarla bağımsız denetim yapar.
- Çalışma `main` dalında yürür. Uzak depo yoktur, izinsiz gönderim yapılmaz.
- Commit mesajı tek satır, kısa ve açıklayıcıdır. Yapay zekâ imzası eklenmez.
- Müşteriyle henüz teknik görüşme yapılmadı. Müşteriye özgü her şey ayar veya bağlantı olarak kurulur, gerçek sağlayıcı yokken simülatör kullanılır. Simülatörde çalışan bağlantı canlıya hazır diye raporlanmaz.

## Bugünkü durum (commit `9b2742e`)

Çalışan: Türkçe ve İngilizce misafir menüsü (Luwi Ataşehir, 20 kategori, 147 fiyatlı satır), ürün penceresi, satır ve sipariş notları, nokta kapsamlı sepet, bağlantı kopmasında güvenli tekrar, sunucuda fiyat ve kural doğrulaması, satır düzeyinde güvenlikle işletme ayrımı, PostgreSQL'e sipariş turu kaydı.

Yok: yönetim paneli, personel hesapları, mutfak ve bar ekranı, açık adisyon, tahsilat, oda hesabı, kasa ve yazarkasa bağlantısı, ürün seçenekleri.

Doğrulama (13 Aralık 2026, bu oturumda çalıştırıldı):

| Komut               | Sonuç                                                                     |
| ------------------- | ------------------------------------------------------------------------- |
| `pnpm verify`       | 316 birim testi ve gerçek PostgreSQL üzerinde 107 entegrasyon testi geçti |
| `pnpm verify:e2e`   | 74 tarayıcı testi geçti (telefon ve masaüstü), kendi açtığı ortamda       |
| `pnpm format:check` | Temiz                                                                     |

Bağımsız denetim (`b9af130`) 4 kritik, 13 yüksek önemde bulgu çıkardı; A aşamasında 19 kalem kapandı. Hiçbiri yerel demoyu bozmaz, kritik olanlar herkese açık yayını engeller. Tam liste: [teknik-borc.md](teknik-borc.md).

## Belgeler

| Belge                              | İçerik                                           |
| ---------------------------------- | ------------------------------------------------ |
| [kararlar.md](kararlar.md)         | Mimari kararlar ve gerekçeleri                   |
| [yol-haritasi.md](yol-haritasi.md) | Aşamalar ve kabul ölçütleri                      |
| [teknik-borc.md](teknik-borc.md)   | Denetim bulguları ve durumları                   |
| [api.md](api.md)                   | Misafir API sözleşmesi                           |
| `reports/`, `research_notes/`      | Pazar, mevzuat, entegrasyon ve rakip araştırması |

Değişiklik geçmişi için `git log` esas alınır.

## Araştırmadan gelen ve koda yansıması gereken kısıtlar

- **Paraya dokunulmaz.** Her işletme kendi ödeme sağlayıcı hesabını bağlar (önce iyzico, ardından PayTR). Platform fon tutmaz.
- **Yazarkasa.** GİB GMP-3 kılavuzuna göre sipariş yazılımı, siparişi en geç hazırlığa gönderdiği anda yazarkasaya kaydetmek zorundadır. "Yalnız kasada öde" bu yükümlülüğü kaldırmaz. Sipariş akışında hazırlığa gönderim, mali kayıt adımının arkasına takılabilecek ayrı bir adım olarak tasarlanır. Kılavuzun güncelliği mali müşavirle doğrulanmadı.
- **Oda hesabı ödeme değildir**, otel hesabına yazılan bir harcama kaydıdır. QR tek başına yetki vermez; aktif konaklama doğrulanır.
- **Ödeme sağlayıcıları alıcı bilgisi ister** (iyzico: ad, soyad, kimlik numarası, e-posta, adres; PayTR: e-posta, ad, adres, telefon). "Hiçbir şey sormadan öde" akışı sağlayıcıyla netleşmeden varsayılmaz.
- **Luwi.** İki şube farklı menü ve fiyat kullanır. Livinton'ın rezervasyon motorunda protel imzası vardır; otel yazılımının protel olduğu çıkarımdır. Kasa yazılımı ve yazarkasa bilinmiyor.
- **Görseller.** Canlı menüde üretilmiş yemek görseli kullanılmaz. Demo ve tanıtım için kullanılabilir.

## Sıradaki iş

B aşaması (veri modeli) kod olarak tamamlandı; bağımsız incelemesi sürüyor.

- **Tamamlanan:** A (sağlamlaştırma), B1 (sürümlü şema, şube hiyerarşisi, ayar kalıtımı, rastgele QR anahtarı), B2 (ziyaret yaşam döngüsü, hız sınırı, temizlik işi, B1 inceleme düzeltmeleri). Son doğrulama `9b2742e` üzerinde: 316 birim, 107 entegrasyon, 74 tarayıcı testi geçti.
- **Sırada:** B2'nin bağımsız incelemesi ve bulgularının düzeltilmesi; ardından C aşaması (ürün seçenekleri, set menü, çeviri katmanı, sunucuda çizim).
- **Açık kalanlar:** [teknik-borc.md](teknik-borc.md) içinde S1–S4 ve R6.

3180 ve 3181 bağlantı noktalarında bu çalışmadan önce başlatılmış eski bir demo çalışıyor olabilir; güncel kodla uyumsuzdur. Kapatıp `pnpm demo` ile yeniden başlatın.
