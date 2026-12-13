# Misafir menüsünün sunucuda çizilmesi (C3)

Durum: uygulandı. Teknik borçta U3 kalemini kapatır; aynı işle T8 ve L6 da kapanır (vitrin artık `@qr/domain` paketine bağımlıdır). `Shopping.tsx` bölünmesi (U7) bu belgenin kapsamı dışındadır.

## Amaç

Misafir QR'ı okuttuğunda ilk yanıt menünün kendisi olmalı: işletme, nokta, kategoriler, ürün adları, biçimlenmiş fiyatlar ve satış durumu, misafirin dilinde. Önceden ilk HTML yalnız "Menü açılıyor…" yazısıydı, menü tarayıcıda ikinci bir istekle geliyordu. Artık menü betik çalışmadan okunur ve kategori bağlantılarıyla gezilir; sipariş vermek için betik gerekir.

## İstek akışı

1. Tarayıcı `/q/<anahtar>` ister. Kenar (yük dengeleyici, yerelde `scripts/lab-edge.mjs`) bağlantı adresini kendi başlığına yazar.
2. `src/proxy.ts` CSP nonce'unu ekler ve yalnız bu yol için anahtarı iç başlığa (`x-storefront-point`) koyar; tarayıcının gönderdiği kopya her zaman silinir. Kök düzen alt bölümün parametresini okuyamadığı için `<html lang>` bu başlıktan bulunur.
3. Sunucu menüyü bir kez ister (`src/server/request-menu.ts`, `src/server/menu.ts`). React `cache` istek başınadır: kök düzen, nokta düzeni, üst veri ve sayfa aynı isteği paylaşır.
4. Dil: açık seçim (`qr-locale` çerezi) varsa `?locale=` ile, yoksa misafirin `Accept-Language` başlığıyla. Yanıt şubenin dillerini bildirir; aynı eşleşme tam tercih listesiyle yapılır ve yalnız sonuç farklıysa ikinci dil istenir (C2'deki `loadMenu`, sunucuda da aynı kod).
5. Menü ilk bayt süresi (`FIRST_BYTE_BUDGET_MS`, 1 sn) içinde gelirse nokta düzeni (`app/q/[token]/layout.tsx`) sayfayı doğrudan çizer: hiçbir şey akıtılmaz, menü ilk HTML'dedir, `<html lang>` menünün dilidir. Bilinmeyen nokta burada gerçek 404 alır.
6. Menü geç kalırsa düzen `children`'a düşer: `loading.tsx` önce gönderilir, `page.tsx` menüyü aynı yanıtın devamında akıtır. Durum kodu artık 200'dür (Next akış başladıktan sonra kodu değiştiremez), `<html lang>` misafirin olası arayüz dilidir ve tarayıcı menüye göre düzeltir. Betiksiz tarayıcı bu yolda yükleme yazısında kalır.
7. `Storefront` sunucunun menüsüyle hidrate olur, tarayıcı ilk menüyü yeniden istemez. Dil değişimi, sipariş reddi sonrası yenileme ve elle yeniden deneme eskisi gibi tarayıcıdan `/api/v1` vekiliyle yapılır.

Gerçek Luwi menüsüyle sayfa yanıtı yaklaşık 202 KiB HTML'dir (gzip 18 KiB); bunun 53 KiB'ı hidrasyon için menü verisidir (API yanıtının yaklaşık bir kopyası, `MenuData` biçiminde, ham API gövdesi değil).

## Güven ve önbellek kuralları

- Sunucu isteği doğrudan API'ye gider ama tarayıcı vekiliyle aynı kimliği taşır: sır ve kenarın yazdığı tek adres `src/api-upstream.ts` içindeki `addProxyTrust` ile eklenir; vekil ile sayfa aynı işlevi kullanır. Böylece adres başına hız sınırı sunucuda çizilen yüklemelerde de geçerlidir (`proxy-chain.spec.ts`, API kaydında `client: "proxy"`).
- Sunucu isteği yalnız `accept`, `accept-language` ve güven başlıklarını taşır. Çerez, `Referer` ve tarayıcının `x-qr-*` başlıkları gitmez.
- Önbellek yoktur: istek `cache: 'no-store'`, kök düzen `connection()` ile her sayfayı istek başına çizer (tam rota önbelleği yok), React `cache` istek kapsamlıdır, modül düzeyinde saklanan menü yoktur. Ardışık ve eşzamanlı açılan farklı noktalar birbirinin menüsünü görmez (tarayıcı testi).
- Ham QR anahtarı başlıkta, üst veride, hata iletisinde ve günlükte yer almaz. Sunucu günlüğü noktayı API ile aynı biçimde, anahtarın SHA-256 özetinin ilk 12 karakteriyle anar. `Referrer-Policy: no-referrer` başlığı ve sayfa üst verisindeki `referrer` sayfanın adresini üçüncü taraflara sızdırmaz. Anahtar sayfanın kendi adresinde ve hidrasyon verisinde (Next yönlendirici durumu, `Storefront` özelliği) durur; tarayıcının API çağrıları için gereklidir. Web katmanı erişim kaydı ayrı kalemdir (S2).
- Sayfa başlığı işletme ve şube adıdır (`Luwi House Coffee · Ataşehir · Menü`); anahtar sayfaları `noindex, nofollow` taşır, Open Graph üst verisi yoktur.

## Hata eşlemesi

| API yanıtı                                         | Sunucuda           | Misafirin gördüğü                                                   |
| -------------------------------------------------- | ------------------ | ------------------------------------------------------------------- |
| Biçimsiz anahtar                                   | API'ye sorulmaz    | 404, "QR kod tanınmadı" (`app/q/not-found.tsx`)                     |
| 404                                                | `invalid`          | 404, aynı bildirim (geç gelirse 200 ve aynı bildirim)               |
| 429                                                | `busy`, tek deneme | "Çok yoğunuz" ve "Tekrar dene"; tarayıcı `Retry-After` kadar bekler |
| 5xx, bağlantı yok, zaman aşımı (8 sn), bozuk gövde | `unavailable`      | "Menüye ulaşılamıyor" ve "Tekrar dene"; sunucu günlüğüne bir satır  |

429'da sunucunun denemesi ilk deneme sayılır: tarayıcı en çok iki kez daha dener (`menuRetry.ts`), sonra misafire bırakır. Bir sayfa toplamda istemci tarafı çizimdeki kadar istek yapar.

Next, kök bölümden sonra `notFound()` ile verilen 404'ün içeriğini sunucuda çizmez; boş bir hata kabuğu gönderir ve bildirimi tarayıcı çizer. Bu yüzden 404 bildirimi betik gerektirir; durum kodu ve `noindex` betiksiz de doğrudur.

## Sunucu ve istemci bileşenleri

- Sunucu: kök düzen, nokta düzeni, sayfa, `loading.tsx`, `not-found.tsx`, `generateMetadata`, `PointNotice` (404'te).
- İstemci: `Storefront` (dil değişimi, yenileme, yeniden deneme), `Menu` (arama, kategori seçimi, dil seçici, hızlı ekleme), `CategoryIndex`, `Shopping` ve pencereleri, `OptionPicker`. İstemci bileşenleri sunucuda da çizilir; menünün HTML'i onlardan gelir.
- Betiksiz gezinme için bölümler `id="section-<kategori>"` taşır, `<noscript>` içinde kategori bağlantıları vardır.

## Ortak kurallar (T8, L6)

`src/components/options.ts` seçim doğrulamasını ve satır fiyatını `@qr/domain` içindeki `validateSelections`, `canonicalSelections`, `isOrderable`, `sumCents` ile yapar; `src/i18n/locale.ts` dil eşleşmesini `matchLocale`, `firstOffered`, `parseAcceptLanguage` ile yapar. Paket yalnız saf modüllerden oluşur, `sideEffects: false` taşır; seçim işlevleri yapısal tiplerle (`SelectableGroup`) yerelleştirilmiş vitrin menüsünü de kabul eder. API davranışı değişmedi. İstemci paketi küçüldü (ilk yükleme JS'i 536,6 → 531,3 KiB, gzip 163,7 → 161,1 KiB).

## Testler

- Birim: sunucu menü yükleyicisi (başlıklar, kaynak, önbelleksizlik, dil, ikinci dil, 404/429/5xx/ağ/zaman aşımı, günlükte anahtar olmaması, depolama yuvası), sayfa üst verisi, sunucunun ve tarayıcının deneme sayımı.
- Tarayıcı (telefon ve masaüstü): betiksiz ilk HTML (`en-GB`, `de-DE` → Türkçe, saklı seçim), tarayıcının ilk menüyü istememesi, API'ye tam bir menü isteği, 404, yoğunluk ve erişilemezlik bildirimleri, geç menünün akıtılması, ardışık ve eşzamanlı farklı noktalar, vekil zincirinde güven başlıkları.
- Sunucu tarafı isteği tarayıcıda yakalanamaz. Yanıtı değiştirmesi gereken testler kendi vitrin sunucusunu bir API ikizinin önünde açar (`e2e/stack.ts`); ikiz değiştirilmeyen istekleri laboratuvar API'sine iletir.
- Her test `e2e/fixtures.ts` üzerinden çalışır: React'in bildirdiği her hidrasyon hatası testi düşürür; gezinmeler sayfa etkileşimli olana kadar bekler.

## Kabul ölçütleri

1. İlk yanıt menüyü misafirin dilinde içerir; betik olmadan okunur ve kategori bağlantılarıyla gezilir.
2. İlk yüklemede API'ye tek menü isteği gider, tarayıcı menü istemez.
3. Adres başına hız sınırı sunucuda çizilen yüklemelerde de geçerlidir; tarayıcının sahte başlıkları etkisizdir.
4. Bilinmeyen nokta 404 alır; yoğunluk ve erişilemezlik doğru bildirimi ve yeniden denemeyi gösterir.
5. Farklı noktalar ve işletmeler birbirinin menüsünü hiçbir koşulda görmez.
6. `<html lang>`, başlık ve `robots` ilk yanıtta doğrudur; başlıkta ve üst veride anahtar yoktur.
7. Hidrasyon uyarısı yoktur; mevcut sipariş, seçenek ve dil akışları değişmeden geçer.
