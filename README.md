# QR • Çok işletmeli sipariş

**Aşama 2 — yerel misafir deneyimi.** Türkçe ve İngilizce menü, ürün seçimi, notlar, sepet ve sipariş kaydı çalışır. Tüm işlemler örnektir. Yönetici hesabı, gerçek tahsilat, oda ve kasa bağlantısı henüz yoktur.

## Çalıştırma

Node.js 24 LTS önerilir. pnpm 10.34.10 ve çalışır bir Docker kurulumu gerekir. Komutları proje kökünde çalıştırın.

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm demo
```

- `pnpm verify` paketleri derler, tip ve birim testlerinden sonra geçici PostgreSQL 16 üzerinde HTTP testlerini çalıştırır.
- `pnpm demo` yerel [masa](http://127.0.0.1:3181/salon-12), [oda](http://127.0.0.1:3181/oda-204), [bahçe](http://127.0.0.1:3181/bahce-7) ve [ikinci işletme](http://127.0.0.1:3181/diger-1) ekranlarını açılabilir hale getirir. Web 3181, API 3180 bağlantı noktalarını kullanır. Ctrl+C ikisini de kapatır.
- Demo çalışırken ikinci terminalde `pnpm --filter @qr/storefront e2e` komutu kurulu Chrome ile tarayıcı testlerini çalıştırır. Demo sıfırlandığında önceki oturumu taşımamak için yeni bir sekme açın.
- Her koşu bağımsız, rastgele bağlantı noktalı bir konteyner oluşturur. Veriler bellekte tutulur ve kapanışta silinir. Mevcut veritabanlarına bağlanılmaz. Beklenmedik kesintiden sonra `docker ps --filter label=qr.scope=local-demo` ile yalnız bu laboratuvarın konteynerlerini listeleyebilirsiniz.
- `pnpm test` Docker gerektirmeyen kontrolleri, `pnpm format:check` biçim denetimini çalıştırır.

## Demo verisi

| Servis kodu | İşletme ve konum    | Seçim                   |
| ----------- | ------------------- | ----------------------- |
| salon-12    | Luwi, Masa 12       | PAY_LATER               |
| bahce-7     | Luwi, Bahçe 7       | ONLINE                  |
| oda-204     | Luwi, Oda 204       | ONLINE veya ROOM_CHARGE |
| diger-1     | Örnek Kahve, Masa 1 | ONLINE                  |

Kaynak [Ataşehir QR menüsü](https://luwihouse.com/qr-menu-atasehir), 13 Aralık 2026. 20 kategori, 147 fiyatlı satır. Ürün adları Türkçe ve İngilizce. Oda ve masa dağılımı, harcama kuralları ve ikinci işletme sentetiktir. İçecek veya burger seçimi henüz tanımlanmayan beş kampanya hem arayüzde hem API’de siparişe kapalıdır. Görsel, alerjen, stok ve fiyatlar işletmece teyit edilmeden yayınlanmamalı.

Ürün görselleri yerel tasarım incelemesi için Luwi menüsünden alınmıştır. Güncel kapak görseli yapay zekâ ile oluşturulmuştur ve temsili bir kahve sahnesidir. Ürün kartlarında gerçek menü fotoğrafları kullanılır. Kaynak listesi `apps/storefront/photos.json` dosyasındadır. Yayın öncesi izinler doğrulanmalı ve her işletmenin kendi marka varlıkları kullanılmalıdır.

## Sınırlar

QR kod sadece konumu bulur. Yerel deney için ziyaretler önceden açılır. Üretimden önce QR yenileme, kötüye kullanım önlemleri, yetkilendirme, operasyon ekranları ve mali bağlantı doğrulaması gerekir. Yalnızca sipariş talebi oluşturulur. Kart çekilmez, otel hesabına harcama yazılmaz, mutfak fişi üretilmez.

[HTTP sözleşmesi](docs/api.md) · [Mimari kararlar](docs/kararlar.md) · [Kabul ölçütleri](docs/yol-haritasi.md)
