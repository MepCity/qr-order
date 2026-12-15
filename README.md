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

- Sürekli açık, internetten erişilen deneme kurulumu (yerel kip, üretim değil): `pnpm stage`, ayrıntı [deneme-ortami.md](docs/deneme-ortami.md).
- `pnpm verify` paketleri derler, tip ve birim testlerinden sonra geçici PostgreSQL 16 üzerinde önce veritabanı (geçiş, rol, satır güvenliği), sonra HTTP, en son temizlik işi testlerini çalıştırır.
- `pnpm verify:e2e` paketleri derler, boş bağlantı noktalarında geçici bir veritabanı, API ve web sunucusu açar, kurulu Chrome ile tüm tarayıcı testlerini çalıştırır ve hepsini kapatır. Test başarısızsa sıfır olmayan kodla çıkar. Çalışan bir `pnpm demo` ile çakışmaz: web çıktısı `apps/storefront/.local/next-e2e` klasörüne derlenir. Aynı anda yalnız bir `verify:e2e` çalışır. Ek argümanlar Playwright'a geçer, ör. `pnpm verify:e2e --project=mobile`. Testler için yığın iki aralığı kısaltır, ikisi de yalnız `QR_MODE=local` ile kabul edilir: canlı akış kalp atışı 2 s (`QR_FEED_HEARTBEAT_MS`, üretimde 20 s) ve misafir durum yoklaması 1 s (`QR_GUEST_POLL_MS`, üretimde 10 s).
- `pnpm demo` geçici veritabanını hazırlar (roller, geçişler, örnek veri) ve aşağıdaki demo noktalarının tıklanabilir adreslerini (`http://127.0.0.1:3181/q/<anahtar>`) ziyaret biçimleriyle terminale yazar. Temizlik işini (`apps/worker`) her 60 saniyede bir çalıştırır. Bütün tarayıcılar 127.0.0.1'den geldiği için demo ve tarayıcı testleri hız sınırlarını 20 kat gevşetir (`QR_RATE_LIMIT_FACTOR`). QR anahtarları her başlangıçta yeniden üretilir ve `.local/seed/demo.json` dosyasına yazılır (git dışı). Kök adres yalnızca QR okutma yönergesi gösterir. Ctrl+C ikisini de kapatır.
- Bağlantı noktaları: web `QR_WEB_PORT` (varsayılan 3181), API `QR_API_PORT` (varsayılan 3180), ör. `QR_WEB_PORT=4181 QR_API_PORT=4180 pnpm demo`. Web sunucusu `/api/v1` isteklerini her istekte `QR_API_ORIGIN` adresine iletir (varsayılan `http://127.0.0.1:3180`). Demo bu değeri kendisi verir. `next start` elle çalıştırılıyorsa aynı değişken başlatırken verilir.
- Demo ve e2e, üretimdeki zinciri kurar: web bağlantı noktasında küçük bir kenar (`scripts/lab-edge.mjs`) dinler, bağlantı adresini `x-lab-client-address` başlığına yazar ve Next sunucusuna (iç, rastgele bağlantı noktası) iletir. Next bu adresi koşuya özel sırla (`QR_PROXY_SECRET`, `QR_CLIENT_ADDRESS_HEADER`) API'ye aktarır; API yalnız bu sırla ve 127.0.0.1'den gelen adrese güvenir (`QR_TRUST_PROXY_SECRET`, `QR_TRUST_PROXY_ADDRESSES`). `QR_PROXY_SECRET` ve `QR_CLIENT_ADDRESS_HEADER` birlikte verilir; yalnız biri verilirse `next start` başlamaz. Ayrıntı: [kararlar](docs/kararlar.md) 09.
- Demo çalışırken ikinci terminalde `pnpm --filter @qr/storefront e2e` komutu tarayıcı testlerini o demoya karşı çalıştırır; anahtarları `.local/seed/demo.json` dosyasından okur. Demo farklı bir web bağlantı noktasındaysa aynı `QR_WEB_PORT` değerini verin veya `QR_WEB_ORIGIN` ile tam adresi belirtin. Demo sıfırlandığında önceki oturumu taşımamak için yeni bir sekme açın.
- Her koşu bağımsız, rastgele bağlantı noktalı bir konteyner oluşturur. Veriler bellekte tutulur ve kapanışta silinir. Mevcut veritabanlarına bağlanılmaz. Konteynerler koşu kimliği ve başlatan sürecin numarasıyla etiketlenir. Yeni bir koşu, başlatan süreci artık yaşamayan eski konteynerleri kendisi siler, çalışan koşulara dokunmaz. `docker ps --filter label=qr.scope=local-demo` ile yalnız bu laboratuvarın konteynerlerini listeleyebilirsiniz.
- Demo ve e2e ayrıca boş bir bağlantı noktasında ödeme simülatörünü (`packages/payments`) ve ödeme hizmetini (`pnpm --filter @qr/worker payments`) başlatır. Mühürleme anahtarları her koşuda yeniden üretilir ve hiçbir yere yazılmaz: API yalnız açık anahtarı (`QR_PAYMENTS_PUBLIC_KEY`) ve `qr_hooks` bağlantısını (`QR_HOOKS_DATABASE`) alır; özel anahtar (`QR_PAYMENTS_PRIVATE_KEYS`) yalnız hizmete verilir. Vitrinin dönüş adresi (`QR_PAYMENTS_RETURN_BASE`, ör. `https://menu.example`) API'ye ve hizmete **aynı değerle** verilir: hizmet sağlayıcıya `<değer>/odeme/<kod>` dönüş adresini bildirir, API'nin `POST /v1/pay/<kod>` ucu formla dönen tarayıcıyı aynı adrese yönlendirir. İkisi ayrı süreç olduğundan eşitlik başlangıçta denetlenemez; dağıtım ikisini tek kaynaktan vermelidir. Ödeme ayarlıyken (`QR_PAYMENTS_PUBLIC_KEY`) API değişken yoksa başlamaz; `http://` yalnız yerel kipte ve geri döngü adresinde (127.0.0.1, localhost, [::1]) kabul edilir. Gerçek sağlayıcıya bağlanılmaz. Hem demo hem e2e, demo işletmesine simülatör hesabını sahibin oturumuyla API üzerinden kurar ve oturumu hemen kapatır. Değişkenler, anahtar döndürme ve simülatör: [tahsilat.md](docs/tahsilat.md) "G2a".
- **Demoda simülatörle ödeme:** `pnpm demo` başladıktan sonra terminale yazılan Luwi noktalarından birini açın (`salon-12` sonradan ödeme, `bahce-7` ön ödemeli). Sipariş verdikten sonra `salon-12`'de alt çubuktaki **Hesabı öde** düğmesine (veya `bahce-7`'de fişteki **Siparişi şimdi öde** düğmesine) tıklayın; tarayıcı simülatörün barındırılan ödeme sayfasına yönlenir. Sayfada gerçek kart alanı yoktur — **Ödemeyi onayla**, **Kart reddedildi**, **Onayla, bildirim hiç gelmez** gibi senaryo düğmelerinden birini seçin. Dönüş sayfası (`/odeme/<kod>`) sonucu API'den doğrular ve menüye dönüş bağlantısı sunar. Panelde (`http://127.0.0.1:3182`) `/odemeler`, `/gun-sonu` (CSV dahil) ve `/ayarlar/odeme` ekranlarından ödemeleri, iadeleri ve gün sonu raporunu izleyebilirsiniz.
- `pnpm test` Docker gerektirmeyen kontrolleri, `pnpm format:check` biçim denetimini çalıştırır.

## Kod kalitesi

Komutlar proje kökünde çalışır. CI aynı komutları sırayla çalıştırır ve biri başarısız olursa durur.

- `pnpm lint` tip bilgili ESLint denetimidir (`eslint.config.mjs`). `any`, beklenmeyen promise, tür içe aktarımı, `switch` kapsamı ve `eqeqeq` kuralları ile modül sınırlarını denetler: `@qr/domain` hiçbir çalışma alanı paketini, `@qr/database` yalnız `@qr/domain`'i, `@qr/sample-data` yalnız bu ikisini, `@qr/guest-theme` hiçbir uygulamayı içe aktaramaz. API kaynakları örnek veriyi, web istemcisi veritabanı paketlerini kullanamaz; temizlik işinin kaynakları (`apps/worker/src`) hiçbir çalışma alanı paketini kullanmaz, düz SQL yazar. Uygulamalar birbirini içe aktaramaz ve paket kökünü aşan göreli yol kullanılamaz. Tip bilgisi için önce `packages/*` derlenir. İşletme bağlamı yalnız `apps/api/src/database.ts` ve `packages/database/src/tenant-context.ts` içinde kurulabilir; ESLint ve depo genelini tarayan bir birim testi (`packages/database/test/unit/tenant-context.test.ts`) `set_config`, `SET qr.tenant`, `PGOPTIONS` ve bağlantı `options` alanını başka her yerde reddeder.
- `pnpm format:check` Prettier biçimini denetler, `pnpm format` düzeltir. Biçim için ESLint kuralı yoktur.
- `pnpm verify` paketleri derler, ESLint, tip denetimi ve birim testlerini çalıştırır, ardından geçici PostgreSQL üzerinde API testlerini koşar. Docker gerekir.
- `pnpm verify:e2e` tarayıcı testlerini kendi açtığı ortamda çalıştırır (yukarıya bakın).

Ortak TypeScript ayarları `tsconfig.base.json` dosyasındadır, paketler yalnız farklarını yazar. Bağımlılıklar tam sürümle sabitlenir, birden çok pakette geçen sürümler `pnpm-workspace.yaml` içindeki `catalog` bölümünden gelir. Güncellemeyi Dependabot haftalık açar. `pnpm audit --prod --audit-level high` CI'da çalışır.

## Demo verisi

| Takma ad  | İşletme, şube ve konum         | Ödeme (alan ayarı)      | Ziyaret                           |
| --------- | ------------------------------ | ----------------------- | --------------------------------- |
| salon-12  | Luwi Ataşehir, Salon • Masa 12 | PAY_LATER               | AUTO, 45 dk boşta kalınca kapanır |
| bahce-7   | Luwi Ataşehir, Bahçe • Masa 7  | ONLINE                  | AUTO, 45 dk                       |
| oda-204   | Luwi Ataşehir, Otel • Oda 204  | ONLINE veya ROOM_CHARGE | STAFF, örnek veri açık başlatır   |
| kadikoy-5 | Luwi Kadıköy, Salon • Masa 5   | PAY_LATER               | AUTO, 45 dk                       |
| diger-1   | Örnek Kahve, Merkez • Masa 1   | ONLINE                  | STAFF, örnek veri açık başlatır   |

Takma adlar yalnız demo çıktısı ve testler içindir; adres rastgele QR anahtarını taşır. İşletme ONLINE, PAY_LATER ve ROOM_CHARGE’ı destekler, alanlar bunu daraltır. AUTO masada ziyaret ilk oturumla açılır; 45 dakika oturum açılmaz ve sipariş verilmezse kapanır, eski misafir anahtarları çalışmaz ve sonraki okutma boş bir ziyaret başlatır. STAFF noktadaki ziyareti kapatan personel ekranı henüz yoktur.

Ataşehir kaynağı [Ataşehir QR menüsü](https://luwihouse.com/qr-menu-atasehir), 13 Aralık 2026: 20 kategori, 147 fiyatlı satır. Kadıköy kaynağı [Kadıköy QR menüsü](https://luwihouse.com/qr-menu), aynı tarih: 11 kategori, 117 satır; İngilizce adlar bizim çevirimizdir. İki şubede satılan ürün tek ürün kartıdır, fiyatı şube menüsündedir (ör. Espresso Ataşehir 100 ₺, Kadıköy 120 ₺). Vergi oranları (%10 yiyecek-içecek, %20 hediyelik) doğrulanmamış yer tutuculardır. Oda ve masa dağılımı, harcama kuralları ve ikinci işletme sentetiktir. İçecek veya burger seçimi henüz tanımlanmayan beş kampanya hem arayüzde hem API’de siparişe kapalıdır. Görsel, alerjen, stok ve fiyatlar işletmece teyit edilmeden yayınlanmamalı.

Ürün görselleri yerel tasarım incelemesi için Luwi menüsünden alınmıştır. Ürün kartlarında gerçek menü fotoğrafları kullanılır. Başka bir ürünü veya marka ürününü gösteren eşleşmeler kaldırıldı, bu ürünler görselsiz listelenir. Kaynak listesi `apps/storefront/photos.json` dosyasındadır. Yayın öncesi izinler doğrulanmalı ve her işletmenin kendi marka varlıkları kullanılmalıdır.

## Sınırlar

QR kod sadece konumu bulur. Kafe masalarında ziyaret ilk okutmada açılır; oda ve STAFF noktalarında personel ekranı olmadığı için örnek veri ziyareti açık başlatır. Üretimden önce QR yenileme, kötüye kullanım önlemleri, yetkilendirme, operasyon ekranları ve mali bağlantı doğrulaması gerekir. Yalnızca sipariş talebi oluşturulur. Kart çekilmez, otel hesabına harcama yazılmaz, mutfak fişi üretilmez.

[HTTP sözleşmesi](docs/api.md) · [Mimari kararlar](docs/kararlar.md) · [Kabul ölçütleri](docs/yol-haritasi.md)
