# QR • Çok işletmeli sipariş

**Aşama 2 — yerel misafir deneyimi.** Türkçe ve İngilizce menü, ürün seçimi, notlar, sepet ve sipariş kaydı çalışır. Tüm işlemler örnektir. Yönetici hesabı, gerçek tahsilat, oda ve kasa bağlantısı henüz yoktur.

## Çalıştırma

Node.js 24 LTS önerilir (`.nvmrc`, CI de 24 kullanır). `engines` alt sınırı 24'tür. pnpm 10.34.10 ve çalışır bir Docker kurulumu gerekir. Komutları proje kökünde çalıştırın.

```sh
pnpm install --frozen-lockfile
pnpm verify
pnpm verify:e2e
pnpm demo
```

- `pnpm verify` paketleri derler, tip ve birim testlerinden sonra geçici PostgreSQL 16 üzerinde HTTP testlerini çalıştırır.
- `pnpm verify:e2e` paketleri derler, boş bağlantı noktalarında geçici bir veritabanı, API ve web sunucusu açar, kurulu Chrome ile tüm tarayıcı testlerini çalıştırır ve hepsini kapatır. Test başarısızsa sıfır olmayan kodla çıkar. Çalışan bir `pnpm demo` ile çakışmaz: web çıktısı `apps/storefront/.local/next-e2e` klasörüne derlenir. Aynı anda yalnız bir `verify:e2e` çalışır. Ek argümanlar Playwright'a geçer, ör. `pnpm verify:e2e --project=mobile`.
- `pnpm demo` yerel [masa](http://127.0.0.1:3181/salon-12), [oda](http://127.0.0.1:3181/oda-204), [bahçe](http://127.0.0.1:3181/bahce-7) ve [ikinci işletme](http://127.0.0.1:3181/diger-1) ekranlarını açılabilir hale getirir. Kök adres yalnızca QR okutma yönergesi gösterir. Ctrl+C ikisini de kapatır.
- Bağlantı noktaları: web `QR_WEB_PORT` (varsayılan 3181), API `QR_API_PORT` (varsayılan 3180), ör. `QR_WEB_PORT=4181 QR_API_PORT=4180 pnpm demo`. Web sunucusu `/api/v1` isteklerini her istekte `QR_API_ORIGIN` adresine iletir (varsayılan `http://127.0.0.1:3180`). Demo bu değeri kendisi verir. `next start` elle çalıştırılıyorsa aynı değişken başlatırken verilir.
- Demo çalışırken ikinci terminalde `pnpm --filter @qr/storefront e2e` komutu tarayıcı testlerini o demoya karşı çalıştırır. Demo farklı bir web bağlantı noktasındaysa aynı `QR_WEB_PORT` değerini verin veya `QR_WEB_ORIGIN` ile tam adresi belirtin. Demo sıfırlandığında önceki oturumu taşımamak için yeni bir sekme açın.
- Her koşu bağımsız, rastgele bağlantı noktalı bir konteyner oluşturur. Veriler bellekte tutulur ve kapanışta silinir. Mevcut veritabanlarına bağlanılmaz. Konteynerler koşu kimliği ve başlatan sürecin numarasıyla etiketlenir. Yeni bir koşu, başlatan süreci artık yaşamayan eski konteynerleri kendisi siler, çalışan koşulara dokunmaz. `docker ps --filter label=qr.scope=local-demo` ile yalnız bu laboratuvarın konteynerlerini listeleyebilirsiniz.
- `pnpm test` Docker gerektirmeyen kontrolleri, `pnpm format:check` biçim denetimini çalıştırır.

## Kod kalitesi

Komutlar proje kökünde çalışır. CI aynı komutları sırayla çalıştırır ve biri başarısız olursa durur.

- `pnpm lint` tip bilgili ESLint denetimidir (`eslint.config.mjs`). `any`, beklenmeyen promise, tür içe aktarımı, `switch` kapsamı ve `eqeqeq` kuralları ile modül sınırlarını denetler: `@qr/domain` hiçbir çalışma alanı paketini, `@qr/catalog` yalnız `@qr/domain`'i, `@qr/guest-theme` hiçbir uygulamayı içe aktaramaz, uygulamalar birbirini içe aktaramaz ve paket kökünü aşan göreli yol kullanılamaz. Tip bilgisi için önce `packages/*` derlenir. `set_config(` çağrısı yalnız `apps/api/src/database.ts` içinde olabilir. Aynı kuralı `tenant-scope.test.ts` birim testi de denetler.
- `pnpm format:check` Prettier biçimini denetler, `pnpm format` düzeltir. Biçim için ESLint kuralı yoktur.
- `pnpm verify` paketleri derler, ESLint, tip denetimi ve birim testlerini çalıştırır, ardından geçici PostgreSQL üzerinde API testlerini koşar. Docker gerekir.
- `pnpm verify:e2e` tarayıcı testlerini kendi açtığı ortamda çalıştırır (yukarıya bakın).

Ortak TypeScript ayarları `tsconfig.base.json` dosyasındadır, paketler yalnız farklarını yazar. Bağımlılıklar tam sürümle sabitlenir, birden çok pakette geçen sürümler `pnpm-workspace.yaml` içindeki `catalog` bölümünden gelir. Güncellemeyi Dependabot haftalık açar. `pnpm audit --prod --audit-level high` CI'da çalışır.

## Demo verisi

| Servis kodu | İşletme ve konum    | Seçim                   |
| ----------- | ------------------- | ----------------------- |
| salon-12    | Luwi, Masa 12       | PAY_LATER               |
| bahce-7     | Luwi, Bahçe 7       | ONLINE                  |
| oda-204     | Luwi, Oda 204       | ONLINE veya ROOM_CHARGE |
| diger-1     | Örnek Kahve, Masa 1 | ONLINE                  |

Kaynak [Ataşehir QR menüsü](https://luwihouse.com/qr-menu-atasehir), 13 Aralık 2026. 20 kategori, 147 fiyatlı satır. Ürün adları Türkçe ve İngilizce. Oda ve masa dağılımı, harcama kuralları ve ikinci işletme sentetiktir. İçecek veya burger seçimi henüz tanımlanmayan beş kampanya hem arayüzde hem API’de siparişe kapalıdır. Görsel, alerjen, stok ve fiyatlar işletmece teyit edilmeden yayınlanmamalı.

Ürün görselleri yerel tasarım incelemesi için Luwi menüsünden alınmıştır. Güncel kapak görseli yapay zekâ ile oluşturulmuştur ve temsili bir kahve sahnesidir. Ürün kartlarında gerçek menü fotoğrafları kullanılır. Başka bir ürünü veya marka ürününü gösteren eşleşmeler kaldırıldı, bu ürünler görselsiz listelenir. Kaynak listesi `apps/storefront/photos.json` dosyasındadır. Yayın öncesi izinler doğrulanmalı ve her işletmenin kendi marka varlıkları kullanılmalıdır.

## Sınırlar

QR kod sadece konumu bulur. Yerel deney için ziyaretler önceden açılır. Üretimden önce QR yenileme, kötüye kullanım önlemleri, yetkilendirme, operasyon ekranları ve mali bağlantı doğrulaması gerekir. Yalnızca sipariş talebi oluşturulur. Kart çekilmez, otel hesabına harcama yazılmaz, mutfak fişi üretilmez.

[HTTP sözleşmesi](docs/api.md) · [Mimari kararlar](docs/kararlar.md) · [Kabul ölçütleri](docs/yol-haritasi.md)
