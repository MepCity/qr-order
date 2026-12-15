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
- Alt ajan modeli (kullanım sınırını idareli kullanmak için hibrit düzen):
  - **Uygulama görevleri:** uygulama ve düzeltme turları (ödeme gibi kritik alanlar dahil) önce Antigravity komut satırıyla (`agy`) Gemini 4 Neon'a verilir, çünkü Claude modellerinin kullanım sınırı dardır. Görev öncesi `agy usage` ile kota kontrol edilir. Modeller `agy models`, kota `agy usage` ile görülür. Başsız kullanım (depo kökünden): `agy --settings .agy/settings.json --model gemini-4-neon-high --mode accept-edits -p="görev"` (istem `-p=` ile bitişik yazılır). İzin denetimlerini kapatan seçenek (`--dangerously-skip-permissions`) kullanılmaz. Göreve kapsam, dosya sınırı ve beklenen testler net yazılır.
  - **Neon'un komut izni:** `.agy/settings.json` dosyası yalnız `pnpm` komutuna izin verir (`permissions.allow: ["command(pnpm)"]`), böylece Neon kendi testlerini çalıştırabilir. Başka komuta izin eklenmez. Dosya `--settings` ile oturuma verilir; makinenin genel `agy` ayarı değiştirilmez. Başsız kipte izinsiz bir komut istenirse `agy` hiçbir çıktı üretmeden biter; görev metninde yalnız `pnpm` komutlarının çalıştırılabileceği, `git` dahil başka komutun çalıştırılmayacağı yazılır.
  - **Ana ajanın denetimi:** Neon'dan dönen her işi ana ajan kendisi kontrol eder: değişikliği okur, lint, biçim, `verify` ve `verify:e2e` çalıştırır, kabul ölçütlerine göre değerlendirir. Bulgular dosya ve satırıyla Neon'a geri gönderilir. Neon aynı işte ikinci kez yetersiz kalırsa (testleri zayıflatma, kapsam dışı değişiklik, tekrarlayan hata) yalnız o parça Opus'a alınır ve nedeni `docs/durum.md` içine yazılır.
  - **Opus (orta çaba):** yazmak için değil incelemek için kullanılır. Neon'un her teslimi en az Opus tarafından bağımsız incelenir; inceleme Neon'a verilmez. Opus yalnız Neon'un aynı işte ikinci kez yetersiz kaldığı parçayı devralır.
  - **Sonnet 5.5 (orta çaba):** küçük işler: dosyası ve satırı belli bulguların düzeltilmesi, dar kapsamlı değişiklikler, belge güncellemeleri, mekanik yeniden düzenlemeler. Sonnet karar vermez ve ana işi yapmaz; görevde ne yapılacağı açıkça yazılır.
  - Tasarım kararları ana ajanda kalır. Aynı anda tek yazar: `agy` çalışırken başka ajan aynı dosyalara dokunmaz. `agy` commit ve push yapmaz.
- Her uygulama görevinden sonra ana ajan `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm format:check`, `pnpm verify`, `pnpm verify:e2e` komutlarını kendisi çalıştırır. Bağımsız inceleme yukarıdaki kurala göre yapılır; bulgular `docs/teknik-borc.md` içine işlenir.
- Commit mesajı tek satırdır (ör. `fix(api): ...`). Commit ve PR metinlerinde yapay zekâ imzası, `Co-Authored-By` satırı veya benzeri yer almaz.
- Çalışma `main` dalında yürür. Doğrulanmış her adım `origin` (`Workinton-Atasehir/qr-order`) deposuna gönderilir. İşe başlamadan önce `git pull --ff-only` yapılır; aynı anda iki makinede düzenleme yapılmaz.
- Gereksinimler: Node 24–26, pnpm 10, Docker (testler tek kullanımlık PostgreSQL açar), Google Chrome (tarayıcı testleri).
