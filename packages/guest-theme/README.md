# Misafir görünümü

`@qr/guest-theme` misafir ekranlarının yazı tiplerini, renklerini, yerleşimlerini ve marka ayarlarını içerir. Arayüz paketi çalışma alanında derlenir. Yeni bir görünüm yayımlamak için web uygulaması yeniden derlenir.

| Değişiklik                                          | Dosya                 |
| --------------------------------------------------- | --------------------- |
| Renkler, tipografi ve ortak kurallar                | `styles/base.css`     |
| Menü, kategori dizini ve sipariş ekranları          | `styles/*.module.css` |
| Marka, kapak, başlıklar, seçki ve kategori önceliği | `src/index.ts`        |
| Luwi ürün görsellerinin izin listesi                | `src/luwi.ts`         |

API yanıtının `brand` değeri bilinen bir profili seçer. Bilinmeyen markalarda genel görünüm kullanılır. Ürün kimlikleri işletmeler arasında ortak olabileceğinden fotoğrafı yalnızca ilgili profil seçer. Statik görsel dosyalarını web uygulaması sunar.

Menü araması, etkileşimler, ekranların HTML yapısı ve sepet durumu `apps/storefront` içinde kalır. Yeni tasarım farklı etkileşimler gerektirirse React bileşenleri de güncellenir. Sepet, tutar doğrulaması, sipariş veya ödeme kurallarını bu pakete eklemeyin.

## Kabul kontrolü

Proje kökünde `pnpm verify` çalıştırın. Ardından `pnpm demo` açıkken ayrı bir terminalde `pnpm --filter @qr/storefront e2e` çalıştırın. Türkçe ve İngilizce metinlerin dar alanlara sığdığını, uzun ürün adlarının kesilmediğini, gönderim uyarısının görünür kaldığını ve marka görsellerinin diğer işletmeye taşınmadığını doğrulayın.
