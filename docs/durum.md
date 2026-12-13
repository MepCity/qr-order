# Proje durumu ve devir notu

Bu belge, konuşma geçmişi olmadan projeyi devralacak kişi veya yapay zekâ içindir. Her aşama sonunda güncellenir.

Son güncelleme: 13 Aralık 2026.

## Ürün

Kafe, restoran ve oteller için çok işletmeli QR sipariş ve ödeme platformu. Misafir QR'ı okutur, menüden notlu sipariş verir ve işletmecinin konuma göre belirlediği yöntemle öder (hemen, kalkarken, kasada, oda hesabına). İlk hedef müşteri İstanbul Ataşehir'deki Luwi House Coffee ve aynı binadaki Livinton Hotel'dir. Ürün tek işletmeye bağlı değildir.

Hedef basit bir ilk sürüm değil, müşteriyle görüşmeden büyük oranda tamamlanan, ayarları değiştirilerek farklı işletmelere kurulabilen, uzun yıllar sürdürülebilir bir üründür. Hız için kaliteden ödün verilmez.

## Çalışma düzeni

- Geliştirmeyi ana oturum yönetir, uygulama işlerini alt ajanlara böler ([AGENTS.md](../AGENTS.md)). Büyük uygulama görevleri ve bağımsız incelemeler Opus 5.5, küçük işler (belirli bulgu düzeltmeleri, dar değişiklikler, belge güncellemeleri, mekanik düzenlemeler) Sonnet 5.5 ile, orta çaba düzeyinde yürütülür.
- İkinci bir yapay zekâ belirli aralıklarla bağımsız denetim yapar.
- Çalışma `main` dalında yürür. Doğrulanmış her adım `origin` (`MepCity/qr-order`) deposuna gönderilir.
- Commit mesajı tek satır, kısa ve açıklayıcıdır. Yapay zekâ imzası eklenmez.
- Müşteriyle henüz teknik görüşme yapılmadı. Müşteriye özgü her şey ayar veya bağlantı olarak kurulur, gerçek sağlayıcı yokken simülatör kullanılır. Simülatörde çalışan bağlantı canlıya hazır diye raporlanmaz.

## Bugünkü durum (commit `da14464`)

Çalışan: şubenin dillerinde misafir menüsü (arayüz kataloğu Türkçe ve İngilizce; dil tarayıcıdan algılanır, seçim çerezde saklanır, para birimi veriden gelir) (Luwi Ataşehir, 20 kategori, 147 fiyatlı satır), ürün penceresi, satır ve sipariş notları, nokta kapsamlı sepet, bağlantı kopmasında güvenli tekrar, sunucuda fiyat ve kural doğrulaması, ürün seçenekleri ve seçimli set menü (seçim paneli, menüye özel fiyat farkı ve satış durumu, sipariş anı kopyası), satır düzeyinde güvenlikle işletme ayrımı, PostgreSQL'e sipariş turu kaydı.

Yok: yönetim paneli, personel hesapları, mutfak ve bar ekranı, açık adisyon, tahsilat, oda hesabı, kasa ve yazarkasa bağlantısı, sunucuda çizim.

Doğrulama (13 Aralık 2026, bu oturumda çalıştırıldı):

| Komut               | Sonuç                                                                     |
| ------------------- | ------------------------------------------------------------------------- |
| `pnpm verify`       | 486 birim testi ve gerçek PostgreSQL üzerinde 150 entegrasyon testi geçti |
| `pnpm verify:e2e`   | 130 tarayıcı testi geçti (telefon ve masaüstü), kendi açtığı ortamda      |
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

C aşaması sürüyor. C1 (ürün seçenekleri ve set menü) ve C2 (çeviri katmanı) tamamlandı; ikisi de bağımsız incelendi, bulgular düzeltildi.

- **Son doğrulama (`da14464`):** 486 birim, 150 entegrasyon, 130 tarayıcı testi geçti (4 tarayıcı testi mobil kopyası olduğu için atlanır).
- **Dikkat:** C1 ve C2 taban geçiş dosyalarını yerinde değiştirdi (karar 11). Başka makinedeki eski yerel veritabanı sağlama toplamı uyuşmazlığı verir; yeniden oluşturulmalıdır.
- **C1 notları:** Luwi seçenek grupları ve fiyat farkları varsayımdır. Süt seçimi isteğe bağlıdır; tek ana ürünlü setlerde yalnız içecek grubu vardır. `priceMinor` seçeneksiz taban fiyattır. Sunucu reddinden sonra istemci menüyü yerinde yeniden çeker.
- **C2 notları:** Arayüz metinleri `apps/storefront/src/i18n` kataloglarındadır; bileşenlerde satır içi iki dilli ifade ve para simgesi bir testle yasaklıdır. Servis noktası adı çok dillidir. Türkçe fiyat biçimi `₺230` oldu. Dil seçimi `qr-locale` çerezindedir; sunucu sayfası çerezi ve `Accept-Language` başlığını okur.
- **Sırada:** C3 sunucuda çizim (U3) ve `Shopping.tsx` bölünmesi (U7); T7, T8, L6 bu işle birlikte ele alınır. Ardından Q1 (mutasyon denemesi) ve C aşamasının kapanışı.
- **Her aşamada:** uygulama, ana ajanın kendi doğrulaması, bağımsız inceleme, bulguların düzeltilmesi, belgelerin güncellenmesi, gönderim. Kurallar [AGENTS.md](../AGENTS.md) içindedir.
- **Açık kalanlar:** [teknik-borc.md](teknik-borc.md) içinde durumu "Açık" olan kalemler.
