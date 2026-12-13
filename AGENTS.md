# QR çalışma protokolü

Kullanıcı bu projede alt ajanlarla iş bölümünü varsayılan çalışma biçimi olarak istedi.

- Ana ajan kapsamı, tasarım yönünü, veri sözleşmelerini ve kabul ölçütlerini belirler. Bağımsız uygulama ve inceleme işlerini alt ajanlara verir. Kendi sorumluluğu entegrasyon, çakışma çözümü, son inceleme ve doğrulamadır.
- Her göreve dosya sınırı ve beklenen test atanır. Aynı dosyada eşzamanlı düzenleme yapmayın. Bağımlılıkları ve kilit dosyasını tek kişi yönetsin.
- Alt ajanlar sonuç, değişen dosyalar, çalıştırılan testler ve kalan riskleri kısa iletir. Uzun çıktıları ana konuşmaya taşımayın. Çalışmayı devralmadan mevcut kullanıcı değişikliklerini kontrol edin.
- Misafir akışını mobil ve masaüstünde kontrol edin. İşletme ve QR noktası ayrımını, fiyat değişimini, hatalı ve yinelenen istekleri sınayın. Test kanıtı olmadan tamamlandı demeyin.
- Yerel denemede gerçek müşteri verisi, tahsilat, oda kaydı veya kasa işlemi kullanmayın. Harici yayın ve canlı bağlantılar için ayrı onay alın.

## Görsel ve işitsel içerik

Özgün görsel, video ve ses için yerleşik üretim araçlarını ve Higgsfield bağlantısını değerlendirin. Üç boyutlu sahne veya hareketli grafik gerektiğinde Blender ve After Effects için mevcut MCP bağlantılarını kontrol edin. Yeni kurulum ve ücretli işlem öncesinde kapsam ve maliyeti netleştirin. Ürün fotoğraflarında sunumun gerçeğe uygunluğunu, kullanım haklarını ve mobil yükleme maliyetini denetleyin. Hareketi azaltma tercihine uyun.

## Başka bir makinede veya oturumda devralma

Bu depo birden çok makinede ve oturumda sürdürülür. Devralan oturum şunlara uyar:

- Önce `docs/durum.md` okunur; sıradaki iş ve açık kalemler oradadır. Tasarım belgeleri `docs/` altındadır.
- Kullanıcı geliştirmenin yönetimini ana ajana bıraktı: aşamalar sırayla, onay beklemeden ilerler. Hız değil kalite önceliklidir. Tasarım (F aşaması) en sona bırakılır.
- Alt ajan modeli: büyük uygulama görevleri ve bağımsız incelemeler Opus (orta çaba) ile, küçük işler Sonnet 5.5 (orta çaba) ile yürütülür. Küçük iş: dosyası ve satırı belli inceleme bulgularının düzeltilmesi, dar kapsamlı değişiklikler, belge güncellemeleri, mekanik yeniden düzenlemeler. Sonnet karar vermez ve ana işi yapmaz; tasarım kararları ana ajanda kalır, Sonnet'e verilen görevde ne yapılacağı açıkça yazılır.
- Hibrit düzen (kullanım sınırını idareli kullanmak için): arka uç uygulama görevlerinin bir kısmı Antigravity komut satırıyla (`agy`) Gemini 4 Neon'a verilebilir. Modeller `agy models`, kota `agy usage` ile görülür. Başsız kullanım: `agy --model gemini-4-neon-high --mode accept-edits -p="görev"` (istem `-p=` ile bitişik yazılır). `--dangerously-skip-permissions` kullanılmaz.
  - Neon'a Opus kadar güvenilmez. Yalnız kapsamı, dosya sınırı ve beklenen testleri net tarif edilmiş arka uç görevleri verilir. Tasarım kararı, güvenlik açısından kritik değişiklik (roller, satır düzeyinde güvenlik, yetki, ödeme) ve bağımsız inceleme Neon'a verilmez.
  - Neon'un her çıktısını ana ajan doğrular (lint, biçim, `verify`, `verify:e2e`) ve Opus bağımsız incelemesinden geçirir.
  - Aynı anda tek yazar: `agy` çalışırken başka ajan aynı dosyalara dokunmaz. `agy` commit ve push yapmaz.
  - Neon'un payı deneme sonuçlarına göre ayarlanır; her denemenin sonucu ve inceleme bulguları `docs/durum.md` içine yazılır. Kalite yeterliyse pay artar, değilse bırakılır.
- Her uygulama görevinden sonra ana ajan `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm format:check`, `pnpm verify`, `pnpm verify:e2e` komutlarını kendisi çalıştırır, sonra ayrı bir salt okunur ajana bağımsız inceleme yaptırır ve bulguları `docs/teknik-borc.md` içine işler.
- Commit mesajı tek satırdır (ör. `fix(api): ...`). Commit ve PR metinlerinde yapay zekâ imzası, `Co-Authored-By` satırı veya benzeri yer almaz.
- Çalışma `main` dalında yürür. Doğrulanmış her adım `origin` (`MepCity/qr-order`) deposuna gönderilir. İşe başlamadan önce `git pull --ff-only` yapılır; aynı anda iki makinede düzenleme yapılmaz.
- Gereksinimler: Node 24–26, pnpm 10, Docker (testler tek kullanımlık PostgreSQL açar), Google Chrome (tarayıcı testleri).
