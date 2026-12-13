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

## Bugünkü durum (commit `d4b0c2d`)

Çalışan: Türkçe ve İngilizce misafir menüsü (Luwi Ataşehir, 20 kategori, 147 fiyatlı satır), ürün penceresi, satır ve sipariş notları, nokta kapsamlı sepet, bağlantı kopmasında güvenli tekrar, sunucuda fiyat ve kural doğrulaması, satır düzeyinde güvenlikle işletme ayrımı, PostgreSQL'e sipariş turu kaydı.

Yok: yönetim paneli, personel hesapları, mutfak ve bar ekranı, açık adisyon, tahsilat, oda hesabı, kasa ve yazarkasa bağlantısı, ürün seçenekleri.

Doğrulama (13 Aralık 2026, bu oturumda çalıştırıldı):

| Komut               | Sonuç                                                                    |
| ------------------- | ------------------------------------------------------------------------ |
| `pnpm verify`       | 224 birim testi ve gerçek PostgreSQL üzerinde 60 entegrasyon testi geçti |
| `pnpm verify:e2e`   | 68 tarayıcı testi geçti (telefon ve masaüstü), kendi açtığı ortamda      |
| `pnpm format:check` | Temiz                                                                    |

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

Çalışma 13 Aralık 2026'da B aşamasının ortasında bilinçli olarak durduruldu. `main` dalı temiz ve doğrulanmış durumdadır.

- **Tamamlanan:** A aşaması (sağlamlaştırma) ve B1 (sürümlü şema, şube hiyerarşisi, ayar kalıtımı, rastgele QR anahtarı, iki şubeli Luwi örnek verisi). Son doğrulama `d4b0c2d` üzerinde: 224 birim, 60 entegrasyon, 68 tarayıcı testi geçti.
- **Yarım kalan (B2):** B1 incelemesindeki R1–R8 düzeltmeleri, ziyaret yaşam döngüsü, oturum açma hız sınırı ve temizlik işi. Görev yarıda durduruldu; yarım değişiklikler `git stash` içinde "B2 yarim" adıyla duruyor (61 dosya). **Doğrulanmadı ve gözden geçirilmedi.**
- **Devam ederken:** `git stash list` ile kaydı bulun. Ya `git stash pop` ile açıp eksikleri tamamlayın ve `pnpm lint`, `pnpm format:check`, `pnpm verify`, `pnpm verify:e2e` komutlarının hepsini geçirin, ya da kaydı bırakıp görevi baştan verin. Görevin tam tanımı [teknik-borc.md](teknik-borc.md) içindeki R1–R8 kalemleri ile [veri-modeli.md](veri-modeli.md) içindeki ziyaret, hız sınırı ve temizlik bölümleridir.
- **B2'den sonra:** C aşaması (ürün seçenekleri, set menü, çeviri katmanı, sunucuda çizim).

3180 ve 3181 bağlantı noktalarında bu oturumdan önce başlatılmış eski bir demo çalışıyor olabilir; güncel kodla uyumsuzdur. Kapatıp `pnpm demo` ile yeniden başlatın.
