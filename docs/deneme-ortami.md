# Deneme ortamı (stage)

Bu belge, sürekli açık duran bir Mac'te (ör. Mac mini) sistemin tamamını çalıştıran kalıcı deneme kurulumunu anlatır. Deneyenler kurulumu internetten tek bir https adıyla ve üç bağlantı noktasıyla açar. Kurulum ve işletme tek komutla yapılır: `pnpm stage`.

## Ne olduğu, ne olmadığı

Bu bir **deneme ortamıdır, üretim değildir.** API yalnız yerel kipte (`QR_MODE=local`) çalışır ve başka kipi bugün kabul etmez. Veriler örnek veridir; gerçek müşteri verisi, gerçek tahsilat, oda kaydı veya kasa işlemi kullanılmaz.

`pnpm demo`'dan farkı: veritabanı, anahtarlar ve QR bağlantıları yeniden başlatmada kaybolmaz; süreçler çökünce veya Mac yeniden açılınca kendiliğinden geri gelir; tarayıcılar sisteme `127.0.0.1` yerine Tailscale Funnel'ın verdiği https adresinden ulaşır.

Üretime hazır olmaktan şu noktalarda ayrılır:

- **E-posta kapalı** (`QR_MAIL_MODE=disabled`). Personel daveti ve parola sıfırlama 503 (`MAIL_DISABLED`) döner. Bu kabul edildi; sahip hesabı kurulumda komutla açılır. Posta zamanlayıcısı bu yüzden çalıştırılmaz.
- **Elektrik kesintisi.** Sert kesintiden sonra sistem kendiliğinden açılır: `up.pid` kilidi bayat sayılıp (önyüklemeden eski veya pid artık `stage.mjs up` değil) silinir.
- **Hız sınırları bellekte.** API yeniden başlayınca sayaçlar sıfırlanır; birden çok API kopyası yoktur.
- **Personel çerezi vitrine de gider.** Üç site tek ana makine adını paylaşır (yalnız bağlantı noktası farklıdır). Tarayıcı çerezleri bağlantı noktasına göre ayırmaz; `__Host-qr-staff` çerezi vitrin adresine de gönderilir. Üretimde panel ayrı bir ana makine adında olmalıdır.
- **Ödeme simülatörü yok.** Simülatörün sayfaları ve geri çağrıları yalnız geri döngü adresinde çalışır, hesapları bellektedir. Kurulum simülatör anahtarını kapatır (`payments.simulatorEnabled`), çevrimiçi ödeme yalnız iyzico test ortamı (sandbox) bağdaştırıcısıyla yapılır ve o da anahtarla açılır (aşağıda).
- **Yedekleme otomatik değil.** Yedeği operatör alır (aşağıda).
- QR bağlantıları yetki taşıyan adreslerdir: bağlantıyı bilen o noktayı açıp sipariş verebilir. Yalnız deneyenlerle paylaşılır.

## Ön koşullar

- macOS, kullanıcı oturumu açık (launchd kullanıcı ajanı; sudo gerekmez).
- Node 24–26, pnpm 10, git.
- Docker CLI ve çalışan bir Docker motoru (Docker Desktop veya colima). colima kullanılıyorsa oturum açılışında başlasın: `brew services start colima`. Betik yalnız `PATH` üzerindeki `docker` komutunu kullanır.
- Tailscale, Funnel bu makine için açık (yönetim panelinde Funnel izni). Funnel yalnız 443, 8443 ve 10000 numaralı genel bağlantı noktalarını açabilir.

## İlk kurulum

Aşağıda `H`, makinenin Tailscale adıdır (ör. `macmini.tailnet-adi.ts.net`; `tailscale status --json | grep DNSName` ile görülür).

```sh
git clone git@github.com:Workinton-Atasehir/qr-order.git && cd qr-order
pnpm install --frozen-lockfile
pnpm build
pnpm stage init \
  --web-origin https://H \
  --panel-origin https://H:8443 \
  --hook-origin https://H:10000
```

`init` bir kez çalışır:

1. `.local/stage` klasörünü (0700) ve içinde `state.json` dosyasını (0600) oluşturur: genel adresler, yerel bağlantı noktaları, rol parolaları, vekil sırrı, ödeme anahtar çifti, PostgreSQL yönetici parolası, konteyner ve birim adları, tamamlanan adımlar. Başka klasör için `QR_STAGE_DIR` verilir.
2. PostgreSQL 16'yı başlatır: `postgres:16-alpine`, konteyner `qr-stage-postgres`, birim `qr-stage-pgdata`, yeniden başlatma `unless-stopped`, yalnız `127.0.0.1:54329` üzerinde yayın.
3. Rolleri hazırlar, geçişleri uygular, geçiş penceresini kapatır.
4. Örnek veriyi **bir kez** yazar ve kaydını `.local/stage/seed.json` (0600) dosyasına koyar. QR anahtarlarının açık hâli yalnız buradadır.
5. Simülatör anahtarını kapatır.
6. Luwi işletmesine sahip hesabı açar (`--owner-email`, varsayılan `sahip@luwi.example`). Rastgele parola `.local/stage/owner-password.txt` (0600) dosyasına yazılır ve ekrana basılmaz.

Hiçbir komut sır yazdırmaz. `state.json` zaten varsa `init` reddeder. Yarıda kalan kurulum `pnpm stage init --resume` ile tamamlanır; örnek veri ve sahip hesabı tekrarlanmaz. Örnek veri yazımı yarıda kesildiyse veritabanının durumu bilinemeyeceği için devam reddedilir; o zaman kurulum silinip baştan yapılır.

İsteğe bağlı bayraklar: `--rate-limit-factor N` (verilmezse üretim sınırları), `--iyzico-reporting on|off` (iyzico raporlama servisi, [tahsilat.md](tahsilat.md) "G4a"), `--container-name`, `--volume-name` ve bağlantı noktaları (`--api-port` 4180, `--web-port` 4181, `--panel-port` 4182, `--hook-port` 4183, `--web-next-port` 4191, `--panel-next-port` 4192, `--postgres-port` 54329). Bağlantı noktası doluysa `init` ve `up` açık bir hatayla durur.

Ardından launchd ajanını kurun (betik `launchctl` çağırmaz, kurulumu operatör yapar):

```sh
mkdir -p ~/Library/LaunchAgents
pnpm --silent stage launchd --print > ~/Library/LaunchAgents/com.qr.stage.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.qr.stage.plist
pnpm stage status
pnpm stage links
```

Şablon `deploy/launchd/com.qr.stage.plist.template` dosyasındadır; `--print` bu klonun yolunu, kullanılan `node` dosyasını ve `docker` klasörünü `PATH` içine yazar. Ajan oturum açılınca başlar (`RunAtLoad`), çökerse yeniden başlatılır (`KeepAlive`). Çıktısı `.local/stage/logs/launchd.*.log` dosyalarına gider.

## Çalışırken

- `pnpm stage up`: launchd'nin ön planda çalıştırdığı komut. Konteyner durmuşsa başlatır (birimi asla yeniden oluşturmaz), geçiş penceresini açıp yeni geçişleri uygular ve pencereyi kapatır, sonra API'yi, ödeme hizmetini, vitrini, paneli, iki sayfa kenarını, bildirim kenarını ve temizlik zamanlayıcısını (60 sn) çalıştırıp izler. Çıkan süreç 1 sn'den başlayıp 30 sn'ye kadar ikiye katlanan bekleyişle yeniden başlatılır; 60 sn ayakta kalan süreç bekleyişi sıfırlar. SIGTERM veya Ctrl+C süreçleri ters sırayla durdurur. `up` derleme yapmaz: derleme çıktısı yoksa açık bir hatayla durur.
- Günlükler: `.local/stage/logs/<süreç>.log`, her biri 10 MB'ta döndürülür, eski beş dosya (`.1` … `.5`) saklanır.
- `pnpm stage status`: konteyner durumu, her sürecin numarası, ayakta kalma süresi ve yeniden başlatma sayısı, üç genel adres, API `/readyz`, vitrin `/`, panel `/giris` ve bildirim kenarı sağlığı. Bir şey ayakta değilse sıfır olmayan kodla çıkar.
- `pnpm stage links`: örnek noktaların adları ve genel QR adresleri, panel adresi ve sahip parolasının dosya yolu.
- `pnpm stage iyzico on|off`: `payments.iyzicoEnabled` platform anahtarı. Açıkken sahip panelde (Ayarlar → Ödeme) iyzico **test** hesabını sandbox anahtarlarıyla tanımlayabilir.

## Trafik ve Tailscale Funnel

| Genel adres       | Yerel            | Ne                                                                       |
| ----------------- | ---------------- | ------------------------------------------------------------------------ |
| `https://H`       | `127.0.0.1:4181` | Vitrin kenarı → Next (4191): `/q/<anahtar>`, `/odeme/<kod>`, `/api/v1/*` |
| `https://H:8443`  | `127.0.0.1:4182` | Panel kenarı → Next (4192): panel ve `/api/admin/*`                      |
| `https://H:10000` | `127.0.0.1:4183` | Bildirim kenarı → API (4180): yalnız `POST /v1/hooks/payments/<hesap>`   |

```sh
tailscale funnel --bg --https=443 http://127.0.0.1:4181
tailscale funnel --bg --https=8443 http://127.0.0.1:4182
tailscale funnel --bg --https=10000 http://127.0.0.1:4183
tailscale funnel status
```

Kapatmak için `tailscale funnel reset`. TLS'yi Funnel bu Mac'te sonlandırır; kenarlar yalnız `127.0.0.1` üzerinde dinler. Funnel için yalnız `http://` hedefleri kullanılır, hiçbir zaman `--tcp` veya `--tls-terminated-tcp` eşlemesi kullanılmaz; çünkü o zaman ziyaretçi adresi kaybolur ve tüm ziyaretçiler tek bir hız sınırını paylaşır.

- **Sayfa kenarları** istemci adresini, TCP eşi geri döngü adresiyse (Funnel) `X-Forwarded-For` başlığının **son** değerinden, değilse bağlantının kendisinden alır ve iç başlığa (`x-stage-client-address`) yazar; tarayıcının o başlıkta gönderdiği değerin üzerine her zaman yazılır. Next bu adresi vekil sırrıyla API'ye aktarır, API yalnız bu sırla ve `127.0.0.1`'den gelene güvenir ([kararlar](kararlar.md) 09). API günlüğünde istekler `"client":"proxy"` olarak görünür.
- **Bildirim kenarı** API'nin başka hiçbir yolunu dışarı açmaz: başka yöntem veya yol 404 alır ve API'ye ulaşmaz. Gövde 64 KB ile sınırlıdır (üstü 413). Yalnız `content-type` ve sağlayıcı tanımlarındaki bildirim profillerinin adlandırdığı imza başlıkları geçer (`packages/payments/src/providers.ts`; liste derlenmiş paketten okunur).
- Panel, durum değiştiren isteklerde `Origin` başlığının `QR_PANEL_ORIGIN` ile (bağlantı noktası dahil) aynı olmasını ister; bu yüzden panel adresi `https://H:8443` olarak verilir.

## Güncelleme

```sh
cd qr-order
git pull --ff-only
pnpm install --frozen-lockfile
pnpm build
launchctl kickstart -k gui/$(id -u)/com.qr.stage
pnpm stage status
```

`kickstart -k` çalışan `up` sürecini durdurup yeniden başlatır; `up` açılışta yeni geçişleri uygular. Derleme sırasında çalışan sunucular eski çıktıyı kullanır, yeniden başlatma yenisine geçirir.

## Sırlar ve yedek

Sırlar yalnız `.local/stage` altındadır: `state.json` (rol parolaları, PostgreSQL yönetici parolası, vekil sırrı, ödeme anahtar çifti), `owner-password.txt`, `seed.json` (QR anahtarları). Klasör 0700, dosyalar 0600'dır ve git dışındadır. Ödeme anahtar çifti veritabanı boyunca aynı kalmalıdır: mühürlü kimlik bilgileri ve bildirimler onunla açılır.

Veritabanı yedeği (konteyner içindeki yerel bağlantıyla, parola gerekmez):

```sh
mkdir -p ~/qr-yedek
docker exec qr-stage-postgres pg_dump -U postgres -d qr_stage -Fc > ~/qr-yedek/qr_stage-$(date +%Y%m%d-%H%M).dump
cp -p .local/stage/state.json .local/stage/seed.json .local/stage/owner-password.txt ~/qr-yedek/
chmod -R go-rwx ~/qr-yedek
```

Yedek ancak aynı `state.json` ile anlamlıdır (roller ve anahtarlar onunla eşleşir). Aynı kuruluma geri yükleme: `launchctl bootout gui/$(id -u)/com.qr.stage`, sonra `docker exec -i qr-stage-postgres pg_restore -U postgres -d qr_stage --clean --if-exists < yedek.dump`, ardından ajanı yeniden `bootstrap` edin. Geri yükleme şu anki veriyi siler; önce yeni bir yedek alın.

## Sahip parolasını değiştirmek

Sahip hesabıyla panele girin, **Hesap** sayfasındaki parola değiştirme kartından yeni parolayı belirleyin. E-posta kapalı olduğu için "parolamı unuttum" çalışmaz. Değiştirdikten sonra `.local/stage/owner-password.txt` dosyasını yeni parolayla güncelleyin ya da silin; betik bu dosyayı yalnız kurulumda okur.

## Silmek

```sh
launchctl bootout gui/$(id -u)/com.qr.stage
rm ~/Library/LaunchAgents/com.qr.stage.plist
pnpm stage destroy --yes-delete-data
```

Bayraksız `destroy` yalnız ne silineceğini anlatır. Bayrakla: çalışan `up` sürecini durdurur, kurulumun etiketini taşıyan konteyneri ve birimi siler, `.local/stage` klasörünü kaldırır. Başka bir kurulumun veya etiketi uymayan bir konteynerin silinmesini reddeder. Önce ajanı kaldırın, yoksa launchd `up` sürecini yeniden başlatmayı dener.

## Testler

`pnpm test:stage` betiklerin birim testlerini çalıştırır (`scripts/stage/*.test.mjs`; `pnpm verify` de çalıştırır). Docker gerektiren uçtan uca deneme isteğe bağlıdır: `pnpm build` sonrası `QR_STAGE_SMOKE=1 pnpm test:stage`. Geçici klasörde, boş bağlantı noktalarında ve tek kullanımlık adlarla kurar, başlatır, misafir sayfasını, panel girişini ve bildirim kenarını dener, yeniden başlatıp aynı QR bağlantısının çalıştığını doğrular ve her şeyi siler.
