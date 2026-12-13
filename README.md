# QR • Çok işletmeli sipariş

**Aşama 1 — yerel sipariş API’si.** PostgreSQL üzerinde iki örnek işletme, dört servis noktası, fiyat kontrolü, misafir oturumu ve sipariş kaydı çalışır. Arayüz, yönetici hesabı ve canlı ödeme yoktur. Luwi verileri yalnızca geliştirme içindir.

## Çalıştırma

Node.js 24 LTS önerilir. pnpm 10.34.10 ve çalışır bir Docker kurulumu gerekir. Komutları proje kökünde çalıştırın.

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm demo
```

- `pnpm verify` paketleri derler, tip ve birim testlerinden sonra geçici PostgreSQL 16 üzerinde HTTP testlerini çalıştırır.
- `pnpm demo` yalnızca yerel ağ arayüzünde [Luwi menüsünü JSON olarak](http://127.0.0.1:3180/v1/points/salon-12/menu) sunar. Farklı bir port için `PORT=3181 pnpm demo` kullanın. Ctrl+C demo sürecini bitirir.
- Her koşu bağımsız, rastgele bağlantı noktalı bir konteyner oluşturur. Veriler bellekte tutulur ve kapanışta silinir. Mevcut veritabanlarına bağlanılmaz. Beklenmedik kesintiden sonra `docker ps --filter label=qr.scope=local-demo` ile yalnız bu laboratuvarın konteynerlerini listeleyebilirsiniz.
- `pnpm test` Docker gerektirmeyen kontrolleri, `pnpm format:check` biçim denetimini çalıştırır.

## Demo verisi

| Servis kodu | İşletme ve konum    | Seçim                   |
| ----------- | ------------------- | ----------------------- |
| salon-12    | Luwi, Masa 12       | PAY_LATER               |
| bahce-7     | Luwi, Bahçe 7       | ONLINE                  |
| oda-204     | Luwi, Oda 204       | ONLINE veya ROOM_CHARGE |
| diger-1     | Örnek Kahve, Masa 1 | ONLINE                  |

Kaynak [Ataşehir QR menüsü](https://luwihouse.com/qr-menu-atasehir), 13 Aralık 2026. 20 kategori, 147 fiyatlı satır. Ürün adları Türkçe ve İngilizce. Oda ve masa dağılımı, harcama kuralları ve ikinci işletme sentetiktir. Menüdeki paketler henüz seçeneklere ayrılmadı. Görsel, alerjen, stok ve fiyatlar işletmece teyit edilmeden yayınlanmamalı.

## Sınırlar

QR kod sadece konumu bulur. Yerel deney için ziyaretler önceden açılır. Üretimden önce QR yenileme, kötüye kullanım önlemleri, yetkilendirme, operasyon ekranları ve mali bağlantı doğrulaması gerekir. Yalnızca sipariş talebi oluşturulur. Kart çekilmez, otel hesabına harcama yazılmaz, mutfak fişi üretilmez.

[HTTP sözleşmesi](docs/api.md) · [Mimari kararlar](docs/kararlar.md) · [Kabul ölçütleri](docs/yol-haritasi.md)
