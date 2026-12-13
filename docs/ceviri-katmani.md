# Misafir arayüzü çeviri katmanı (C2)

Durum: uygulandı. Teknik borçta U6 kalemini ve T10'un "fiş seçenek adları şube dilinde" kısmını kapatır. Sunucuda çizim (C3) bu belgenin kapsamı dışındadır; C3 için gereken bilgiler sondadır.

## Amaç

Misafir menüyü kendi dilinde görmeli, dili değiştirince sepeti, açık kategorisi ve araması kaybolmamalı. Platform birçok işletmeye kurulacağı için arayüz "yalnız Türkçe ve İngilizce" veya "yalnız TL" varsaymaz: hangi dillerin sunulacağına şube karar verir, para birimi menü yanıtından gelir. Arayüzün kendi metinleri için bugün iki katalog vardır: Türkçe ve İngilizce.

## İki tür metin

- **İçerik:** bölüm, ürün, seçenek adları ve nokta etiketi. API'den istenen dilde gelir (`GET /menu?locale=`, [api.md](api.md)). Arayüz bunları çevirmez, yalnız gösterir.
- **Arayüz metni:** düğmeler, uyarılar, hata iletileri, ödeme yöntemi adları. `apps/storefront/src/i18n/` altındaki kataloglardan gelir.

## Kurallar

### Katalog

- Her dil bir TypeScript dosyasıdır (`tr.ts`, `en.ts`). Anahtar kümesini Türkçe katalog belirler; diğer katalogların tipi `Catalog`'dur, eksik veya fazla anahtar derleme hatasıdır.
- Anahtarlar düz ve noktalıdır (`bag.title`, `problem.retry`, `payment.ROOM_CHARGE`). Ödeme yöntemi, fiş durumu ve sipariş sorunu anahtarları türden üretilir (`payment.${Method}`, `problem.${Problem}`); yeni bir tür katalog anahtarı olmadan derlenmez.
- `t(anahtar, parametreler)` `{ad}` yer tutucularını doldurur. Sayılar arayüz dilinin biçimiyle yazılır. Çoğul ileti `{ one, other }` biçimindedir; biçim `Intl.PluralRules` ile `{count}` değerinden seçilir, `other` zorunludur.
- Bileşenlerde satır içi iki dilli ifade (`lang === 'tr' ? … : …`), elle yazılmış para işareti veya ikinci dil ad alanı (`nameEn`) yoktur. Bir birim testi vitrin ve `packages/guest-theme/src` kaynağını tarar; dil karşılaştırması, dile göre nesne araması (`{ tr: …, en: … }[`), `startsWith('tr')` denetimi, para işareti (₺ € £, dolar tutarı) veya `src/i18n` dışında `new Intl.NumberFormat(` dönerse kırılır.
- Hangi şubeye ait olduğu bilinmeyen sayfalar (giriş, bulunamadı, hata) bütün katalogları gösterir: misafirin olası dili başlık ve tam metinle, diğerleri tek satır özetle, her biri kendi `lang` değeriyle.

### İçerik dili ve arayüz dili

- İçerik dili menünün dilidir (`locale`). Arayüz kataloğu ondan çözülür: tam etiket, sonra ana dil, sonra İngilizce (`tr-CY` → `tr`, `de` → `en`).
- `<html lang>` içerik dilidir. Menü, kategori dizini, sepet ve ürün penceresinin kapsayıcıları arayüz kataloğunun dilini (`lang={i18n.ui}`), içlerindeki içerik düğümleri (ürün, kategori, seçenek adları, nokta etiketi, ürün penceresi başlığı) içerik dilini taşır. Almanca menüde İngilizce arayüz böylece doğru işaretlenir; diller aynıysa öznitelikler aynı değeri tekrarlar.
- Marka metni (`@qr/guest-theme`) hangi dilde seçildiyse o dille işaretlenir: Almanca menüde İngilizce kapak başlığı `lang="en"` alır. Şube adı şubenin varsayılan diliyle işaretlenir.
- Fişte şube dilinde saklanmış adlar şube diliyle işaretlenir. Seçenek satırı ("Grup: Seçenek (+fiyat)") katalog iletisinden parçalar halinde kurulur (`i18n.parts`); adlar kendi `lang` değerini korur.
- Arama kutusuna yazılan metin içerik dilindedir (`input lang`); kutunun adı gizli bir arayüz metninden gelir (`aria-labelledby`). Yer tutucu metin girdinin dilini paylaşır, DOM ayrı bir dil vermeye izin vermez.
- Arayüz iletisinin içine gömülü adlar (ör. "Seçim gerekli: A ve B", `aria-label` içindeki ürün adı) ayrı işaretlenemez; ileti arayüz dilinde okunur.
- Bir ürün adının istenen dilde karşılığı olmadığında API varsayılan dildeki adı gönderir, ama bunu ayrıca bildirmez. Bu yüzden düşen tek tek adlar işaretlenemez.

### Dil seçimi

1. Misafirin açık seçimi (`qr-locale` çerezi, bir yıl, `SameSite=Lax`).
2. Tarayıcı dilleri (`Accept-Language`, başlık yoksa `navigator.languages`).
3. Şubenin varsayılan dili.

Her tercih şubenin dillerine şu sırayla eşlenir: tam etiket, ana dil, aynı dilin bölgesel türü. Eşleşme saf bir işlevdir (`src/i18n/locale.ts`); `@qr/domain` içindeki `negotiateLocale` ve `parseAcceptLanguage` ile aynı kuraldır. Vitrin `@qr/domain` paketine bağımlı olmadığı için kod kopyalanmıştır; biri değişirse diğeri de değişmelidir.

Açık seçim bütün işletmeler için geçerlidir. Bir şubenin sunmadığı seçim atlanır ve sıra tarayıcı dillerine geçer. Seçim, menü o dilde gösterildikten sonra kaydedilir.

### Menünün yüklenmesi

- İlk istek açık seçimi `?locale=` ile taşır, yoksa dili API `Accept-Language` başlığından seçer. Yanıt şubenin dillerini bildirir; aynı eşleşme istemcide tam tercih listesiyle yapılır. Sonuçlar tutmazsa (başlık yolda düştüyse) menü bir kez daha, doğru dille istenir.
- Dil seçici şubenin `locales` listesini gösterir; her dil kendi dilindeki adıyla yazılır (`Intl.DisplayNames`: Türkçe, English, Deutsch). Şube tek dil sunuyorsa seçici görünmez.
- Seçici yükleme sırasında devre dışı kalmaz, `aria-busy` taşır. Windows ve Linux'ta ok tuşları her adımda seçimi değiştirir; her değişiklik yeni bir istektir, son seçim kazanır ve odak kontrolde kalır. Tamamlanan değişiklik kibar bir canlı bölgede yeni dilde duyurulur ("Menu language: Deutsch").
- Önbellek yoktur: her dil değişikliği menüyü yeniden çeker. Böylece eski bir kopyadaki fiyat, satış durumu veya ayar sürümü yanlış "yeni fiyat" ya da "tükendi" işareti üretmez. Yeni menü gelene kadar mevcut menü ekranda kalır.
- Yalnız en son başlatılan istek uygulanır (`menuSwitch.ts`, saf ve birim testli). Sunucu bir satırı reddettiği için yapılan yenileme, yüklenmekte olan bir dil değişikliğinin önüne geçer: seçici ekrandaki dile döner, geç gelen yanıt atılır, hiçbir parçası saklanmaz. Yenilemenin her çıkış yolunda (başarı, hata, yoğunluk) yükleme durumu temizlenir.
- Dil değişiminde yalnız menü verisi değişir. Sepet, açık kategori, arama, açık ürün penceresi ve bekleyen gönderim yerinde kalır. Arama yeni dildeki adlarda çalışır. Dil yüklenemezse eski dil kalır ve kısa bir uyarı görünür.

### Sepet ve fiş

- Sepet ve bekleyen gönderim kayıtları yalnız kimlik, adet, not, seçim kimlikleri ve onaylanan fiyatı taşır; ad taşımaz. Dil değişince eskiyen bir metin kalmaz (birim testiyle denetlenir).
- Fiş adları sunucuda sipariş anında şube dilinde saklanır. Fiş seçenekleri `groupId` ve `choiceId` taşır. Menüde ürün ve seçenek hâlâ varsa misafirin dilindeki güncel ad, yoksa saklanmış ad gösterilir. Fiyatlar her durumda fişteki tutarlardır.

### Biçimlendirme

- Para `Intl.NumberFormat(içerik dili, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', trailingZeroDisplay: 'stripIfInteger' })` ile yazılır: `₺230`, `₺230,50`, `€1,500.50`, Almancada `1.500,50 €`. İşaretin yeri ve bölünmez boşluk `Intl`'den gelir.
- Biçimlendirici küçük birim basamağını ISO 4217'den alır (TRY 2, JPY 0, KWD 3) ve tanınmayan kodu tutarın yanına yazar. Platform ise bugün yalnız iki basamaklı para birimlerine izin verir: `branches.currency` ve `rounds.currency` denetimleri TRY, EUR, USD ve GBP ile sınırlıdır, `@qr/domain` fiyat hesabı iki basamak varsayar. Sıfır veya üç basamaklı bir para birimi açmak için önce şema ve alan kuralları genişletilmelidir. API tutarları küçük birimde tam sayıdır.
- Adetler ve sayılar arayüz dilinin biçimiyle, liste birleştirme `Intl.ListFormat` ile yapılır.

### Sunucu hata kodları

API hata gövdesi değişmez. `classifyFailure` kodu bir sipariş sorununa (`Problem`) çevirir, her sorunun katalogda iletisi vardır. Bilinmeyen kod ve durumlar genel iletilere düşer: 400 ve 422 "bilgileri kontrol edin", 409 "menüyü yenileyin", diğerleri bağlantı veya güvenli tekrar iletisi. Menü yüklemesinde 404 "QR tanınmadı", 429 "çok yoğunuz", diğerleri "menüye ulaşılamıyor" olur.

### Nokta etiketi

Eskiden İngilizce görünüm `Salon → Indoor`, `Masa → Table` metin değiştirmesiyle üretiliyordu. Artık `service_points.label` çok dilli `jsonb`'dir (ürün adlarıyla aynı biçim). Yazma katmanı şubenin varsayılan dilinde metin ister, API etiketi menüyle aynı dile çevirir, sipariş turu varsayılan dildeki metni saklar ([veri-modeli.md](veri-modeli.md)). Metin değiştirme kodu kaldırıldı.

## Yeni dil ekleme

**Yalnız içerik (katalog gerekmez):** şubenin `locales` listesine dili ekleyin, adları o dilde girin. Seçici dili kendiliğinden listeler. Arayüz metni İngilizce kalır ve `lang="en"` ile işaretlenir.

**Arayüz kataloğu:**

1. `apps/storefront/src/i18n/<dil>.ts` dosyasını `en.ts`'ten kopyalayın, tipi `Catalog` kalsın, metinleri çevirin.
2. `messages.ts` içindeki `CATALOGS` nesnesine ekleyin.
3. Çoğul iletilerde dilin `Intl.PluralRules` biçimlerini (`one`, `few`, `many`…) yazın. Test, dilde olmayan bir biçimi reddeder.
4. `i18n.test.ts` içindeki katalog listesi beklentisini güncelleyin. Anahtar, yer tutucu ve boş metin denetimleri kendiliğinden çalışır.
5. Yeni dilde dar alanların taşmadığını tipografi tarayıcı testiyle kontrol edin.

Sağdan sola yazılan diller için `dir` desteği ve yerleşim incelemesi ayrıca gerekir; bugün yoktur.

## Kabul ölçütleri

1. Tarayıcı dili İngilizce olan misafir menüyü İngilizce, şubenin sunmadığı dilde (ör. Almanca) şubenin varsayılan dilinde görür.
2. Açık dil seçimi sayfa yenilenince ve başka bir noktada korunur, tarayıcı dilinin önüne geçer.
3. Dil değişince sepet, seçenekler, açık kategori ve arama korunur. İçerik her değişimde yeni dilde ve güncel fiyatla çekilir. Yalnız en son istek uygulanır; arada sipariş reddiyle yapılan yenileme seçiciyi takılı bırakmaz.
4. Seçici klavyeyle kullanılabilir: art arda değişiklikte odak kontrolde kalır, son seçim kazanır, tamamlanan değişiklik duyurulur.
5. `<html lang>` içerik dilini izler. Arayüz kataloğu farklıysa arayüz metni kendi diliyle işaretlenir.
6. Fiyatlar menünün para birimiyle `Intl` üzerinden yazılır. Kodda elle yazılmış para işareti yoktur.
7. Sipariş iki dilde de baştan sona verilir. Sepet ve fiş seçenek adları misafirin dilindedir.
8. Sunucu hata kodları katalog iletilerine çevrilir, bilinmeyen kod genel ileti alır.
9. Telefon ve masaüstü tarayıcı testlerinde yukarıdakiler sınanır.
