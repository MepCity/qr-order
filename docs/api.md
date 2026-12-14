# Misafir API’si • v1

Tüm yollar `/v1/q/{anahtar}` altındadır. `{anahtar}` basılı QR’daki 128 bitlik rastgele değerdir: base64url, 22 karakter. Sunucu yalnız SHA-256 özetini saklar. İstek gövdesi JSON’dur. İşletme kimliği ve ödeme durumu istemciden kabul edilmez.

| Yöntem | Yol          | Davranış                                                                                               |
| ------ | ------------ | ------------------------------------------------------------------------------------------------------ |
| GET    | /menu        | Bağlı menü, fiyatlar, satış durumu, siparişin açık olup olmadığı ve çözülmüş ayarlar                   |
| POST   | /sessions    | Sipariş açıksa ziyarete katılır (gerekirse açar) ve 4 saatlik misafir anahtarı verir. Bkz. Ziyaretler. |
| POST   | /orders      | Geçerli oturum ve istek anahtarıyla tur oluşturur. Tekrarı aynı kaydı döndürür.                        |
| GET    | /orders/{id} | Sadece isteği veren oturumun kendi turu (fiş)                                                          |

Bilinmeyen, biçimsiz, iptal edilmiş ve arşivlenmiş noktaya ait anahtar aynı yanıtı alır: 404 `UNKNOWN_POINT`. Yüzde kodlu anahtar (`%41…`) da biçimsiz sayılır; sunucu çözüp eşleştirmez. Bir servis noktasının birden çok etkin anahtarı olabilir (yeniden basım geçişi). Web istemcisi aynı kökenden `/api/v1/q/{anahtar}` yoluyla erişir, misafir sayfası `/q/{anahtar}` adresindedir.

Yollar birebir eşleşir: büyük harfli (`/V1/Q/…`), çift veya sondaki eğik çizgili (`//v1/q/…`, `…/menu/`) ve kodlanmış eğik çizgili biçimler takma ad sayılmaz, 404 alır (`NOT_FOUND` veya `UNKNOWN_POINT`). İstek kaydı yolu değil, izin listesindeki yol kalıbını yazar (`"route": "/v1/q/:token/menu"`) ve geçerli biçimli anahtar için özetinin ilk 12 onaltılık karakterini ayrı bir alanda tutar (`"point": "3f2a9c…"`). Listede olmayan her istek `"route": "UNMATCHED"` olarak kaydedilir. Anahtar hiçbir kayıtta, hata gövdesinde veya hata iletisinde yer almaz.

## Ziyaretler

Oturum açma, noktanın çözülmüş `visit.mode` ayarına göre davranır:

- `AUTO` (kafe masası): açık ziyaret yoksa ilk `POST /sessions` bir ziyaret açar. Aynı anda okutan telefonlar aynı ziyarete katılır. Ziyaret son hareketten `visit.idleMinutes` dakika sonra kapanır; hareket, oturum açılması veya tur verilmesidir. Menü okumak hareket sayılmaz. Kapanış süresi ziyaret açılırken ayardan kopyalanır. Boşta kalma süresi dolmuş ama işi bitmemiş (personel kararı bekleyen tur ya da servis edilmemiş fiş) ziyaret kapatılmaz ve yeni okutana devredilmez: `POST /sessions` 409 `TABLE_BUSY` alır; vitrin "Lütfen personele başvurun" der. Personel servis edip ya da masayı kapatınca sonraki okutma yeni ziyaret açar. Süresi dolmamış meşgul ziyarete katılınır.
- `STAFF`: yalnız personelin açtığı ziyarete katılınır. Açık ziyaret yoksa 409 `POINT_CLOSED`.
- `STAY` (oda): şimdilik `STAFF` ile aynıdır; konaklama doğrulaması H aşamasında gelir.

Ziyaret kapandığında (personel, temizlik işi veya boşta kalma süresi) o ziyaretteki tüm misafir anahtarları 401 `SESSION_INVALID` alır. Kapanış süresi dolan `AUTO` ziyaret, temizlik işi henüz kapatmamış olsa da kullanılamaz. Sonraki okutma yeni ve boş bir ziyaret açar; önceki misafirlerin turları görünmez.

## Hız sınırı

Sınırlar istemci adresi ve servis noktası başına, bellek içi jeton kovasıyla uygulanır:

| İstek                                   | Anahtar        | Varsayılan              |
| --------------------------------------- | -------------- | ----------------------- |
| `POST /sessions`                        | İstemci adresi | 10 anlık, dakikada 10   |
| `POST /sessions`                        | Servis noktası | 30 anlık, dakikada 30   |
| Diğer misafir istekleri                 | İstemci adresi | 120 anlık, dakikada 120 |
| Adresi bilinmeyen tüm misafir istekleri | Servis noktası | 240 anlık, dakikada 240 |
| Adresi bilinmeyen, noktası olmayan      | Tek ortak kova | 30 anlık, dakikada 30   |

Aşımda 429, `Retry-After` (saniye) ve `{ "statusCode": 429, "message": "RATE_LIMITED" }` döner. Sınır gövde okunmadan önce uygulanır: sınırı aşan istemci bozuk veya büyük gövdede de 400/413 değil 429 alır. Bir noktanın sınırı diğer noktaları etkilemez; nokta kovası yalnız gerçek bir noktaya çözülen anahtarda oluşur. IPv6 istemciler /64 öneki ile sayılır; IPv4 eşlemeli adres (`::ffff:1.2.3.4`, `::ffff:0102:0304`) IPv4 adresi sayılır, ilk 64 biti sıfır olan adresler (`::1`, `::`) tam adresiyle ayrı sayılır. Sunucu `X-Forwarded-For` ve benzeri başlıklara bakmaz, soket adresini kullanır. Önündeki vekil sunucu ancak `QR_TRUST_PROXY_SECRET` ile yapılandırılmışsa ve isteği bu sırla (`X-QR-Proxy-Secret`) gönderirse istemci adresini `X-QR-Client-Address` başlığında bildirebilir (`QR_TRUST_PROXY_ADDRESSES` verilmişse yalnız o adreslerden; sırsız `QR_TRUST_PROXY_ADDRESSES` başlatmayı durdurur). Başlık tam bir adres taşımalıdır: liste (`1.2.3.4, 5.6.7.8`), tekrarlanan başlık, eksik veya biçimsiz değer adres sayılmaz. Adresi bilinmeyen istek hiçbir zaman sınırsız kalmaz: anahtar gövdeden önce çözülür ve istek noktanın kovasından düşer; nokta bulunamazsa tek ortak küçük kovadan. İstek kaydı adresin kaynağını yazar (`"client": "socket" | "proxy" | "unknown"`), adresin kendisini yazmaz. Ayrıntı: [kararlar.md](kararlar.md) 09.

Web istemcisi menü yüklemesinde 429 alırsa `Retry-After` süresine uyarak en çok iki kez, rastgele gecikmeyle yeniden dener, sonra "çok yoğunuz" iletisi gösterir. Sipariş gönderimi 429'da otomatik tekrarlanmaz; bekleyen deneme korunur.

## Menü yanıtı

`GET /menu?locale=en` veya `Accept-Language` başlığıyla dil seçilir. Şubenin sunmadığı dilde şubenin varsayılan dili kullanılır. Bir adın seçilen dilde karşılığı yoksa varsayılan dildeki ad gelir. Bölüm, ürün, seçenek adları ve nokta etiketi (`point.label`) seçilen dilde gelir; `locales` şubenin sunduğu dillerdir, misafir arayüzünün dil seçicisi bunları listeler ([ceviri-katmani.md](ceviri-katmani.md)).

Misafir sayfasının ilk menüsünü vitrin sunucusu ister (sunucuda çizim, [sunucuda-cizim.md](sunucuda-cizim.md)): `GET /v1/q/{token}/menu` doğrudan API'ye gider, misafirin `Accept-Language` başlığını, açık dil seçimi varsa `?locale=` değerini ve tarayıcı vekilinin kullandığı güven başlıklarını (`X-QR-Proxy-Secret`, `X-QR-Client-Address`) taşır; çerez, `Referer` veya tarayıcının `x-qr-*` başlıkları gitmez. Bu istek 429'u beklemez, tek denemedir. Misafirin dil tercihiyle eşleşen dil yanıttaki dilden farklıysa `?locale=` ile ikinci bir istek yapılır. Dil değişimi, ret sonrası yenileme ve sunucunun alamadığı menünün yeniden denenmesi tarayıcıdan `/api/v1` vekili üzerinden yapılır.

```json
{
  "mode": "DEMO",
  "brand": { "name": "Luwi House Coffee", "theme": "luwi" },
  "branch": { "name": "Kadıköy" },
  "point": { "label": "Masa 5", "kind": "TABLE" },
  "currency": "TRY",
  "timeZone": "Europe/Istanbul",
  "locale": "tr",
  "locales": ["tr", "en"],
  "defaultLocale": "tr",
  "ordering": { "open": true },
  "settings": {
    "version": "9b1d…(32 hex)",
    "payment": { "methods": ["PAY_LATER"] },
    "ordering": { "notes": true, "staffApproval": false, "spendLimitMinor": null },
    "visit": { "mode": "AUTO" },
    "service": { "callWaiter": false }
  },
  "sections": [
    {
      "id": "sicak-icecekler",
      "name": "Sıcak İçecekler",
      "items": [
        {
          "id": "latte",
          "name": "Latte",
          "priceMinor": 22000,
          "available": true,
          "optionGroups": [
            {
              "id": "sut-secimi",
              "name": "Süt seçimi",
              "min": 0,
              "max": 1,
              "choices": [
                {
                  "id": "laktozsuz",
                  "name": "Laktozsuz süt",
                  "priceDeltaMinor": 0,
                  "available": true
                },
                { "id": "yulaf", "name": "Yulaf sütü", "priceDeltaMinor": 6000, "available": true }
              ]
            }
          ]
        },
        {
          "id": "espresso",
          "name": "Espresso",
          "priceMinor": 12000,
          "available": true,
          "optionGroups": []
        }
      ]
    }
  ]
}
```

- Bölümler ve ürünler menüdeki sırayla gelir. `available=false` olan ürünler listelenir ancak sipariş edilemez.
- Her ürün `optionGroups` taşır (seçeneği yoksa boş dizi), ürünün grup sırasıyla. `min` en az, `max` en çok seçim sayısıdır; `min >= 1` grup zorunludur. Seçenekler gösterim sırasıyla gelir; `priceDeltaMinor` bu menüdeki fiyat farkıdır (menüye özel ezme uygulanmış, sıfır veya pozitif), `priceMinor` ürünün seçenek farkları eklenmeden önceki taban fiyatıdır. Yazma katmanı her zorunlu grupta satışta, farksız bir seçenek ister; menüye özel ezme, kapatma veya arşivleme bunu sonradan bozabilir, bu yüzden sipariş edilebilen en düşük birim fiyat `priceMinor`’dan yüksek olabilir. `available=false` seçenek gösterilir ama seçilemez (menüye özel kapatma, seçeneğin kendisi kapalı veya bağlı bileşen ürün arşivlenmiş). Arşivlenmiş grup ve seçenek hiç gelmez; hiç seçeneği kalmayan isteğe bağlı grup da gelmez.
- Zorunlu bir grubun satıştaki seçeneği `min` sayısından azsa ürün `available=false` döner ("şu an sipariş edilemiyor"); grup ve kapalı seçenekleri yine listelenir, menü hata vermez. Ayrı bir neden alanı yoktur: istemci, `available=false` olan ürünün zorunlu bir grubunda yeterli satışta seçenek kalmadıysa nedeni bu sayabilir. `brand.theme` görsel kimliği belirler; tanınmayan temada genel görünüm kullanılır.
- Sipariş kapalıyken menü yine okunur: `ordering` `{ "open": false, "reason": "…" }` olur ve `payment.methods` boş gelir. Nedenler: `ORDERING_DISABLED` (herhangi bir düzeyde kapatılmış), `NO_PAYMENT_METHOD`, `TIME_ZONE_INVALID` (şubenin kayıtlı saat dilimi tanınmıyor; sunucu hata kaydı yazar), `OUTSIDE_SERVICE_HOURS` (şube saat diliminde), `NO_MENU`, `SETTINGS_INVALID` (kayıtlı bir ayar belgesi doğrulanamıyor), `POINT_CLOSED` (`STAFF`/`STAY` noktasında açık ziyaret yok; `AUTO` nokta bu nedenle kapanmaz).
- Arşivlenmiş menü, bölüm, ürün ve menü kalemleri listelenmez ve sipariş edilemez (`ITEM_UNAVAILABLE`).
- `settings.version` siparişte `policyVersion`, `currency` ise siparişte `currency` olarak geri gönderilir. Noktaya katkı veren herhangi bir ayar belgesi veya işletmenin ödeme yetenekleri değişince değişir.

## Yerel deneme

`pnpm demo` açıkken ikinci terminalde çalıştırın. Anahtar her demo başlangıcında yeniden üretilir ve `.local/seed/demo.json` dosyasına yazılır. Gerçek müşteri, banka veya otel verisi girmeyin.

```sh
point=$(node -p 'require("./.local/seed/demo.json").points["salon-12"].token')
url=http://127.0.0.1:3180/v1/q/$point
version=$(curl -fsS "$url/menu" | node -p 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).settings.version')
token=$(curl -fsS -X POST "$url/sessions" | node -p 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).token')
key=$(node -p 'crypto.randomUUID()')
curl -fsS "$url/orders" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $token" -H "Idempotency-Key: $key" \
  -d '{"payment":"PAY_LATER","policyVersion":"'$version'","currency":"TRY","note":"Birlikte gelsin","items":[{"productId":"iced-latte","expectedUnitMinor":23000,"quantity":1,"note":"Az buzlu","selections":[{"groupId":"sut-secimi","choiceIds":["yulaf"]}]}]}'
```

### Seçimler

Sipariş kalemi isteğe bağlı `selections` taşır; verilmezse boş sayılır. `expectedUnitMinor` seçenekler dahil birim fiyattır (menü fiyatı + seçilen farklar).

```json
{
  "productId": "latte",
  "quantity": 1,
  "expectedUnitMinor": 23000,
  "selections": [{ "groupId": "sut-secimi", "choiceIds": ["yulaf"] }]
}
```

- Biçim ve boyut 400 `INVALID_REQUEST` ile denetlenir: kimlikler `^[a-z0-9][a-z0-9-]{0,63}$`, satır başına en çok 10 grup girdisi ve toplam 20 seçim (`OPTION_LIMITS`, `@qr/domain`). Boş `choiceIds` taşıyan girdi hiç yazılmamış sayılır (doğrulamada da parmak izinde de).
- Seçimlerin ürüne uygunluğu 422 `INVALID_SELECTION` ile döner (bkz. Hatalar). Bir grup veya bir seçenek iki kez yazılırsa `DUPLICATE` olur.
- Sunucu seçimleri noktaya bağlı menüye göre doğrular ve fiyatlar (fiyat, satış durumu ve seçenekler tek sorguda, aynı anlık görüntüden okunur); birim fiyat = menü fiyatı + menüye özel ezme uygulanmış farklar. Harcama limiti ve toplam sınırı bu birim fiyatla hesaplanır. Satırın tamamı ana ürünün vergi oranıyla kaydedilir.
- Aynı ürün farklı seçimlerle ayrı satırdır. İstek parmak izi (`v4`) seçimleri sıradan bağımsız, onaylanan para birimini de içerir: aynı anahtarla grupları veya seçenekleri başka sırayla gönderen tekrar aynı turu alır, farklı seçim veya para birimi `REQUEST_KEY_REUSED` alır. Parmak izi sürüm önekiyle saklanır (`v4:` + SHA-256) ve tekrar, saklanan turun sürümüyle karşılaştırılır (`apps/api/src/fingerprint.ts`): yeni bir sürüm eklenince eskisi, onunla kaydedilmiş turlar tekrarlanabildiği sürece silinmez (birim testi her sürümün sabit çıktısını tutar). Bilinmeyen sürümlü bir tur tekrarlanırsa API karar vermez, 500 `INTERNAL` döner: istemci bekleyen denemeyi korur, ikinci tur oluşmaz.
- Satır, şubenin varsayılan dilindeki grup ve seçenek adlarını, farkı ve set menü bileşeninin ürününü ve istasyonunu (`line_selections`) aynı işlemde saklar; sonradan ad, fiyat veya istasyon değişse de kayıtlı tur değişmez.

### Para birimi

`currency` zorunludur ve misafirin fiyatları gördüğü menünün `currency` değeridir (`TRY`, `EUR`, `USD`, `GBP`). Şubenin para birimi artık başkaysa sipariş kaydedilmez, 409 `CURRENCY_CHANGED` döner; aynı tutarlar başka para biriminde başka bir siparişin tutarıdır. Denetim kayıt anında veritabanında da yapılır (`rounds_confirmed_currency`). Şubede açık ziyaret varken şubenin para birimi değiştirilemez (veri-modeli.md). İstemci menüyü yeniler, sepeti korur ve misafirden yeniden onay ister. Kaydedilmiş bir tur aynı anahtarla tekrarlanınca para birimi sonradan değişmiş olsa da ilk fiş döner.

### İstek anahtarı

`Idempotency-Key` bir UUID’dir; büyük-küçük harf farkı yoktur, sunucu küçük harfe çevirir (iki yazım aynı kilidi ve aynı turu paylaşır). Anahtar **ziyarete** bağlıdır, oturuma değil (kararlar.md 13): aynı ziyaretin herhangi bir oturumu aynı anahtar ve aynı içerikle gelirse ilk fişi alır, başka içerikle gelirse `REQUEST_KEY_REUSED` alır. Böylece misafirin aynı taslağı iki sekmeden göndermesi tek tur olur. Farklı anahtar her zaman ayrı turdur; sunucu siparişleri içerikten birleştirmez. Sonraki ziyarette ve başka işletmede aynı anahtar yeni bir sipariştir. `GET /orders/{id}` yalnız turu açan oturuma yanıt verir; aynı ziyaretin başka oturumu fişi yalnız anahtarı ve aynı içeriği bilerek `POST` ile alabilir.

Aynı sipariş için bağlantı kesilirse aynı anahtarı ve gövdeyi kullanın. Ziyaret bu arada kapanmış olsa da, oturum anahtarı süresi dolmadıkça aynı anahtar ve gövdeyle tekrar saklı fişi 201 ile döndürür; yeni sipariş ve `GET /orders/{id}` ise 401 `SESSION_INVALID` alır. Ayrı bir sipariş turu için yeni UUID oluşturun. Aynı anahtar ve değişen içerik 409 `REQUEST_KEY_REUSED` döndürür. İçerik karşılaştırması alan sırasından ve notlardaki boşluk ile satır sonu farkından etkilenmez. Aynı anahtarla gönderilen ilk istek henüz sürüyorsa sunucu beklemez, 409 `IN_PROGRESS` ve `Retry-After: 1` döner. Eski siparişin tutarı fiyat veya ayar değişse bile korunur.

Her satırda adet 1–20, turda 1–40 satır, not başına en çok 300 Unicode kod noktası kabul edilir. Aynı ürün sepette birden çok satırda yer alabilir, her satır ayrı saklanır. Notlar NFC biçimine getirilir, `\r\n` `\n` olur, baştaki ve sondaki boşluk silinir. NUL karakteri reddedilir. Tutarlar para biriminin küçük birimindedir (TRY için kuruş), birim fiyat en az 1’dir. `expectedUnitMinor` müşterinin gördüğü fiyatı bildirir. Toplam, noktaya bağlı menüdeki sunucu fiyatından hesaplanır. Her satır, şubenin varsayılan dilindeki adı, seçeneksiz fiyatı (`base_minor`), seçenekli birim fiyatı, vergi oranını (`tax_rate_bp`) ve ürünün istasyonunu saklar. Tur sunucuda para birimini, şube, alan, nokta ve o anki nokta etiketini, fiyatlandıran menüyü, uygulanan çözülmüş ayarları ve sürümünü saklar; bunlar fişte gösterilmez.

## Fiş

`POST /orders` ve `GET /orders/{id}` aynı gövdeyi döndürür:

```json
{
  "id": "…",
  "state": "AWAITING_STAFF",
  "method": "PAY_LATER",
  "currency": "TRY",
  "totalMinor": 18000,
  "note": "Birlikte gelsin",
  "createdAt": "2026-12-13T10:00:00.000Z",
  "items": [
    {
      "productId": "iced-latte",
      "name": "Iced Latte",
      "quantity": 1,
      "unitMinor": 23000,
      "note": "Az buzlu",
      "selections": [
        {
          "groupId": "sut-secimi",
          "choiceId": "yulaf",
          "groupName": "Süt seçimi",
          "choiceName": "Yulaf sütü",
          "priceDeltaMinor": 5000
        }
      ]
    }
  ]
}
```

`unitMinor` seçenekler dahildir. `selections` her satırda bulunur (seçimsiz satırda boş dizi), ürünün grup sırasıyla, sonra seçenek sırasıyla; adlar ve farklar sipariş anının kopyasıdır. Adlar şubenin varsayılan dilindedir; `groupId` ve `choiceId` istemcinin aynı seçeneği misafirin dilindeki güncel adla göstermesini sağlar.

## Hatalar

Her hata aynı gövdeyle döner: `{ "statusCode": 409, "message": "PRICE_CHANGED", "details": { … } }`. `message` sabit bir koddur, metin değildir. `details` yalnız ürün hatalarında (`items`) ve kapalı siparişte (`reason`) bulunur. `IN_PROGRESS` ve `RATE_LIMITED` ayrıca `Retry-After` başlığı taşır. Beklenmeyen hatalar ayrıntı vermez.

| HTTP | `message`                                       | İşlem                                                                                                        |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 400  | `INVALID_REQUEST`, `INVALID_JSON`               | Alan, tip, istek anahtarı, adet, satır sayısı veya `locale` biçimini düzeltin.                               |
| 401  | `SESSION_REQUIRED`, `SESSION_INVALID`           | Oturum yok, süre dolmuş, ziyaret kapanmış veya konum değişmiş. Eski siparişi otomatik tekrarlamayın.         |
| 401  | `LOGIN_FAILED`                                  | Yönetim: e-posta veya parola hatalı ya da hesap kapalı (ayırt edilmez).                                      |
| 403  | `ORIGIN_REFUSED`, `PASSWORD_INCORRECT`          | Yönetim: istek panel kaynağından değil; parola değişiminde mevcut parola yanlış.                             |
| 403  | `TENANT_REQUIRED`, `PERMISSION_DENIED`          | Yönetim: önce işletme seçin; rolün bu işleme izni yok (veritabanı da reddeder).                              |
| 409  | `LAST_OWNER`, `CONFLICT`                        | Yönetim: işletmenin son sahibi düşürülemez; çakışan kayıt (benzersizlik, yabancı anahtar, kural).            |
| 409  | `BRAND_FIXED`, `BRANCH_FIXED`                   | Yönetim: şubenin markası; alan veya servis noktasının şubesi değiştirilemez.                                 |
| 409  | `AREA_BRANCH_MISMATCH`                          | Yönetim: servis noktasının alanı kendi şubesinde olmalıdır.                                                  |
| 409  | `CURRENCY_LOCKED`                               | Yönetim: şubede açık ziyaret varken para birimi değiştirilemez.                                              |
| 409  | `OPEN_VISITS`                                   | Yönetim: altında açık ziyaret olan nokta, alan, şube veya marka arşivlenemez. Önce ziyareti kapatın.         |
| 409  | `PARENT_ARCHIVED`                               | Yönetim: arşivlenmiş marka, şube veya alan altında kayıt eklenemez, arşivden çıkarılamaz, oraya taşınamaz.   |
| 409  | `ORDER_MISMATCH`                                | Yönetim: sıralama listesi mevcut etkin alt kayıtların birebir permütasyonu değildir.                         |
| 409  | `OPTION_RANGE_INVALID`                          | Yönetim: seçenek grubunun `max` değeri `max(min, 1)` sınırından küçük olamaz.                                |
| 409  | `TRY_AGAIN`                                     | Yönetim: eşzamanlı işlemle çakıştı. `Retry-After` sonrası aynı isteği yeniden deneyin.                       |
| 409  | `ALREADY_MEMBER`, `SIGN_IN_REQUIRED`            | Yönetim: adres zaten üye; hesabı olan adres daveti oturum açarak kabul eder (`invitations/join`).            |
| 409  | `INVITATION_LIMIT`                              | Yönetim: işletmenin saatlik davet sınırı veya açık davet sınırı doldu. Açık davetleri geri alın, bekleyin.   |
| 404  | `TOKEN_INVALID`                                 | Yönetim: davet veya sıfırlama anahtarı kullanılamaz (ayırt edilmez).                                         |
| 503  | `TRY_AGAIN`                                     | Yönetim: deyim zaman aşımı; işlem geri alındı. `Retry-After` sonrası yeniden deneyin.                        |
| 503  | `MAIL_DISABLED`                                 | Yönetim: posta teslimi kapalı (`QR_MAIL_MODE=disabled`); davet ve sıfırlama açılmaz.                         |
| 412  | `VERSION_MISMATCH`                              | Yönetim: kayıt siz okuduktan sonra değişti. Yeniden okuyup tekrar deneyin.                                   |
| 428  | `PRECONDITION_REQUIRED`                         | Yönetim: güncelleme, arşivleme, iptal ve ayar yazımında `If-Match` başlığı zorunludur.                       |
| 404  | `UNKNOWN_POINT`, `ORDER_NOT_FOUND`, `NOT_FOUND` | Anahtar, oturuma ait sipariş veya yol bulunamadı.                                                            |
| 409  | `PRICE_CHANGED`, `ITEM_UNAVAILABLE`             | `details.items` içindeki ürünleri gösterin, menüyü yenileyin ve tekrar onay isteyin.                         |
| 409  | `POLICY_CHANGED`, `METHOD_UNAVAILABLE`          | Menüyü yenileyin, ödeme yöntemini yeniden seçtirin.                                                          |
| 409  | `CURRENCY_CHANGED`                              | Şubenin para birimi değişti. Menüyü yenileyin, sepeti koruyup yeniden onay isteyin.                          |
| 409  | `ORDERING_CLOSED`                               | Sipariş kapalı; neden `details.reason` içinde (menü yanıtıyla aynı kodlar).                                  |
| 409  | `POINT_CLOSED`                                  | `STAFF`/`STAY` noktasında açık ziyaret yok. Personele başvurun.                                              |
| 409  | `TABLE_BUSY`                                    | Masanın önceki ziyareti boşta kaldı ama işi bitmedi. Personele başvurun (vitrin metni E3).                   |
| 409  | `REQUEST_KEY_REUSED`                            | Anahtar bu ziyarette (yönetimde: bu işletmede, 24 saat) başka içerikle kullanılmış. Yeni anahtar.            |
| 409  | `IN_PROGRESS`                                   | Aynı anahtarla ilk istek sürüyor. `Retry-After` sonrası aynı anahtar ve gövdeyle yeniden deneyin.            |
| 413  | `PAYLOAD_TOO_LARGE`                             | Gövde `ORDER_BODY_LIMIT_BYTES` (447 KiB) sınırını aşıyor. Gövde okunmadı; bkz. aşağı.                        |
| 415  | `UNSUPPORTED_MEDIA_TYPE`                        | Gövde UTF-8 kodlu JSON olmalı.                                                                               |
| 422  | `INVALID_SELECTION`                             | `details.items` içindeki satırların seçimlerini düzelttirin (menüyü yenileyin).                              |
| 422  | `TOTAL_LIMIT`                                   | Tur toplamı üst sınırı aşıyor. Sepeti bölün.                                                                 |
| 422  | `SPEND_LIMIT`                                   | Ziyaretin toplam harcama limiti aşılıyor (`settings.ordering.spendLimitMinor`).                              |
| 422  | `NOTES_DISABLED`                                | Bu noktada not kabul edilmiyor (`settings.ordering.notes=false`). Notları kaldırın.                          |
| 422  | `WEAK_PASSWORD`                                 | Yönetim: yeni parola kurala uymuyor; neden `details.reason` içinde.                                          |
| 422  | `SETTINGS_POLICY_VIOLATION`                     | Yönetim: ayar belgesi üst düzeyi genişletiyor veya desteklenmeyen ödeme yöntemi içeriyor (`details.issues`). |
| 429  | `RATE_LIMITED`                                  | Hız sınırı aşıldı. `Retry-After` saniye bekleyin; otomatik tekrar sınırlı tutulmalı.                         |
| 500  | `INTERNAL`                                      | Durum belirsizse aynı istek anahtarıyla yeniden deneyin.                                                     |

Gövde sınırı şema sınırlarından türetilir (`@qr/domain`, `order-body.ts`): her sınırı dolduran en büyük geçerli gövdenin en pahalı yazımı (`worstCaseJson`: dört boşluk girinti, ASCII dışı her karakter `\uXXXX` kaçışıyla), KiB’e yukarı yuvarlanmış. Notların en pahalısı kontrol karakterleri ve NFC’de birleşmeyen geniş karakterlerden oluşur; birim testi başka hiçbir notun daha pahalı olmadığını denetler. Not uzunluğu normalleştirmeden önce de sınırlıdır (`NOTE_RAW_MAX_LENGTH`, 1200 UTF-16 birimi, 400 `INVALID_REQUEST`): NFC birleştirme, `\r\n` ve kırpma notu kısaltabildiği için sınır, gönderilen metne konur. Geçerli hiçbir sipariş 413 almaz. Vitrin vekili de aynı sınırı uygular: `/api/v1/` isteğinin gövdesi sınırı aşarsa (bildirilen `Content-Length` veya parça parça gönderilmişse sayılan bayt) aynı 413 yanıtını kendisi verir; Next’in vekil için tuttuğu gövde (`proxyClientMaxBodySize`, sınırın iki katı) bu yüzden hiçbir zaman kesilmiş hâliyle API’ye ulaşmaz. 413 alan gövde okunmamıştır: ilk deneme için kesin rettir (istemci düzenlemeye döner, sepet korunur); daha önce yanıtı alınamamış bir denemenin tekrarı 413 alırsa ilk denemenin kaydedilip kaydedilmediği bilinmez, istemci bekleyen denemeyi korur. Vitrin göndermeden önce gövdenin gerçek UTF-8 boyutunu denetler.

Ürün hatalarında `details.items` sorunları sepet sırasıyla listeler; `index` sorunun bulunduğu ilk sepet satırıdır (0’dan başlar):

```json
{
  "statusCode": 409,
  "message": "ITEM_UNAVAILABLE",
  "details": {
    "items": [
      { "index": 0, "productId": "mocha", "reason": "PRICE_CHANGED", "currentUnitMinor": 20000 },
      { "index": 2, "productId": "cheesecake", "reason": "ITEM_UNAVAILABLE" }
    ]
  }
}
```

`reason` değeri `PRICE_CHANGED` veya `ITEM_UNAVAILABLE` olur. `ITEM_UNAVAILABLE` her ürün için bir kez, `PRICE_CHANGED` her ürün ve seçim bileşimi için bir kez listelenir. `currentUnitMinor` yalnız `PRICE_CHANGED` satırında bulunur ve o satırın seçimleriyle güncel birim fiyattır. Noktanın menüsünde olmayan, satışta olmayan veya zorunlu grubunda yeterli satışta seçeneği kalmayan ürün `ITEM_UNAVAILABLE` sayılır.

Seçim hatası 422 ile döner; her satırın her sorunu (grup ve neden başına bir kez) yer alır:

```json
{
  "statusCode": 422,
  "message": "INVALID_SELECTION",
  "details": {
    "items": [
      {
        "index": 0,
        "productId": "klasik-burger",
        "groupId": "pisirme-derecesi",
        "reason": "MIN_NOT_MET"
      },
      {
        "index": 1,
        "productId": "latte",
        "groupId": "sut-secimi",
        "reason": "CHOICE_UNAVAILABLE",
        "choiceIds": ["badem"]
      }
    ]
  }
}
```

Nedenler: `UNKNOWN_GROUP` (grup bu ürünün bu menüdeki grubu değil; başka işletmenin veya arşivlenmiş grup dahil), `UNKNOWN_CHOICE`, `DUPLICATE` (grup veya seçenek iki kez), `MIN_NOT_MET`, `MAX_EXCEEDED`, `CHOICE_UNAVAILABLE` (menüde veya seçenekte satışa kapalı). `groupId` bugün her nedende bulunur; istemci yokluğunu da kaldırabilmelidir. `choiceIds` isteğe bağlıdır; yalnız `UNKNOWN_CHOICE` ve `CHOICE_UNAVAILABLE` nedenlerinde bulunur ve ilgili grupta soruna yol açan benzersiz seçenek kimliklerini istekteki sırayla taşır.

Öncelik: önce `ITEM_UNAVAILABLE` (seçimi geçerli ama fiyatı eskimiş satırlar aynı listede `PRICE_CHANGED` olarak gelir), sonra `INVALID_SELECTION`, sonra `PRICE_CHANGED`. Seçim hatası olan satırın fiyatı karşılaştırılmaz.

## İşletim

| Yöntem | Yol      | Davranış                                                     |
| ------ | -------- | ------------------------------------------------------------ |
| GET    | /healthz | Süreç ayakta: 200 `{ "status": "ok" }`. Veritabanına bakmaz. |
| GET    | /readyz  | Veritabanı sorgu kabul ediyor: 200, değilse 503 `NOT_READY`. |

Bu yollar `/v1` dışındadır ve misafir sözleşmesine dahil değildir. Her yanıt `X-Request-Id` başlığı taşır. İstekte gelen değer `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` kalıbına uyuyorsa aynen döner, uymuyorsa sunucu yeni bir UUID üretir. Sunucu her istek için bu kimliği içeren tek satırlık JSON kayıt yazar. Sorun bildirirken bu kimliği iletin.

`AWAITING_STAFF` personel, `AWAITING_PAYMENT` ödeme, `AWAITING_ROOM_APPROVAL` konaklama onayı bekler; başlangıç durumu ödeme yönteminden çıkar. Her tur için veritabanı aynı işlemde `outbox` tablosuna bir `ROUND_SUBMITTED` olayı yazar (`roundId`, `visitId`, `pointId`, `totalMinor`, `state`); API bu tabloya yazamaz. Olayı ileride bir çalışan süreç işleyecek. Bu olay üretim izni değildir.

## Yönetim API’si: kimlik (K1)

Personel uçları `/v1/admin/auth` altındadır; misafir uçlarıyla aynı uygulamada, ayrı modül ve ayrı bağlantı havuzuyla (`qr_staff`) çalışır. Yollar aynı izin listesindedir, birebir eşleşir ve kayda yalnız kalıp yazılır (`/v1/admin/auth/sessions/:id`). Hata gövdesi misafir API’siyle aynıdır.

| Yöntem | Yol            | Davranış                                                                                                |
| ------ | -------------- | ------------------------------------------------------------------------------------------------------- |
| POST   | /login         | `{ email, password }`. Başarıda 200, profil gövdesi ve yeni oturum çerezi. Her hata 401 `LOGIN_FAILED`. |
| POST   | /logout        | Oturumu kapatır, çerezi siler. Oturum zaten geçersizse de 204.                                          |
| GET    | /me            | `user`, `memberships`, seçili `tenant`, `role`, `permissions` (`@qr/domain` `can` tablosundan).         |
| POST   | /tenant        | `{ tenantId }`. Yalnız etkin üyeliği olan işletme seçilir; değilse 404 `NOT_FOUND`. Profil döner.       |
| GET    | /sessions      | Kişinin canlı oturumları: `id`, `tenantId`, `createdAt`, `lastSeenAt`, `expiresAt`, `current`.          |
| DELETE | /sessions      | Bu oturum dışındakilerin hepsini kapatır: `{ revoked }`.                                                |
| DELETE | /sessions/{id} | Kişinin kendi oturumlarından birini kapatır (204); başkasınınki veya bilinmeyen 404.                    |
| POST   | /password      | `{ currentPassword, newPassword }`. Başarıda 204 ve kişinin öteki oturumları kapanır.                   |

- **Çerez:** `__Host-qr-staff`, `HttpOnly; Secure; SameSite=Lax; Path=/`, `Domain` yok, `Max-Age` 30 gün (sunucu 12 saat boşta ve 30 gün mutlak süreyle ayrıca keser). Anahtar yalnız çerezdedir; gövdede, yolda veya kayıtta yer almaz. Aynı ad iki kez gelirse hiçbiri kabul edilmez. Yerel denemede http üzerinde çalışabilmek için `QR_STAFF_COOKIE_INSECURE=1` çerezi `qr-staff` adıyla ve `Secure` olmadan verir; bu ayar yalnız `QR_MODE=local` ve geri döngü adresli http panel kaynağıyla kabul edilir.
- **Önek sınırı:** `/v1/admin/` altındaki her istek, yönlendirmeden önce aynı ara katmandan geçer (`admin/admin-http.ts`): her yanıt `Cache-Control: no-store` taşır; `GET`/`HEAD` dışındaki her istek `Origin` başlığının `QR_PANEL_ORIGIN` ile birebir aynı olmasını ve `X-QR-Panel: 1` taşımasını ister, değilse gövde okunmadan 403 `ORIGIN_REFUSED`; ardından adres başına yönetim kovası uygulanır. Bu, rota başına değil önek başınadır: öneke eklenen yeni bir uç korumasız kalamaz (birim testi izin listesindeki her yolu ve listede olmayan bir öneki dener). CORS yanıtı verilmez, `OPTIONS` 404 alır.
- **Giriş sınırı:** gövde okunmadan önce adres başına kova (10, dakikada 5); türetmeden önce hesap ve adres başına kova (5, dakikada 1; yazılan e-postanın özeti ve istemci adresi), aşımda 429 `RATE_LIMITED` ve `Retry-After`. Hesabın bütün adreslerden toplamı için çok daha geniş bir kova (50, dakikada 10) yalnız yavaşlatır: boşsa giriş en çok 5 saniye bekletilir, reddedilmez; başka adreslerden gelen sel sahibini dışarıda bırakamaz. Veritabanı ayrıca hesap başına yavaşlatır (bkz. [kararlar.md](kararlar.md) 15). Parola türetme aynı anda en çok iki tanedir, en çok 16 istek bekler; kuyruk doluysa 429. Hesap kilitlenmez.
- **Maliyet veritabanındadır:** scrypt maliyeti `identity.kdf_policy` satırıdır (varsayılan N=2^17, r=8, p=1). API maliyet seçmez: giriş tuzu ve maliyeti `identity.login_challenge(email)` verir (bilinmeyen veya kapalı adreste sahte tuz ve politika maliyeti), parola değişimi yeni anahtarı politika maliyetiyle türetir. Eski maliyetle saklanmış hesap, başarılı girişten hemen sonra aynı parolayla yeniden türetilir (`rehash_staff_password`).
- **Tek tip hata:** bilinmeyen, devre dışı ve yanlış parolalı giriş aynı gövdeyi ve başlıkları alır ve aynı işi yapar (aynı uzunlukta tuz, aynı maliyetle bir türetme, bir veritabanı karşılaştırması; test bunları birebir karşılaştırır).
- **Parola kuralı:** NFC sonrası 12–128 kod noktası, yaygın listede değil, e-postanın yerel kısmını içermez; aksi 422 `WEAK_PASSWORD` ve `details.reason` (`TOO_SHORT`, `TOO_LONG`, `TOO_COMMON`, `CONTAINS_EMAIL`). Kural türetmeden önce denetlenir. Yanlış mevcut parola 403 `PASSWORD_INCORRECT`.
- **Yapılandırma:** `QR_STAFF_DATABASE` (zorunlu, `qr_staff` bağlantısı), `QR_PANEL_ORIGIN` (zorunlu, https; yalnız kaynak). `QR_STAFF_COOKIE_INSECURE`, `QR_MODE` `local` değilse değerinden bağımsız olarak açılışta reddedilir. Test kurulumu maliyeti veritabanında düşürür (`provision --test-staff-kdf`, yalnız süper kullanıcı).
- İlk `OWNER`: `QR_STAFF_CREATE_DATABASE=<qr_owner bağlantısı> pnpm staff:create --tenant <id> --email <adres> --name <ad>`. Parola komut satırından değil, terminalden gizli olarak (iki kez) veya standart girdinin ilk satırından okunur. Hesabı olan bir adres reddedilir (`staff_users_email_exists`) ve o hesabın parolasına dokunulmaz; başka işletmeye katılmak davetle olur (K4). `pnpm demo` her çalıştırmada `sahip@luwi.example` için rastgele bir parola üretir ve bir kez yazdırır.

### K2 ve sonrası: yönetim ucu yazmak

Her uç tek bir işlemde çalışır ve izni ilk sorgudan önce sorar; veritabanı aynı izni kendi kurallarıyla yeniden uygular:

```ts
return this.staff.withStaff(token, requestId, async (db, context) => {
  requirePermission(context, 'menu.write'); // 403 TENANT_REQUIRED / PERMISSION_DENIED
  const { rowCount } = await db.query(
    'UPDATE products SET name = $1 WHERE tenant_id = $2 AND id = $3 AND version = $4',
    [name, context.tenantId, id, version],
  );
  const exists = (await db.query('SELECT 1 FROM products WHERE id = $1', [id])).rowCount === 1;
  expectOneRow(rowCount, exists); // 412 VERSION_MISMATCH / 404 NOT_FOUND
});
```

- İşletme `context.tenantId`’dir (giriş işleminde sabitlenir, işlem boyunca değişmez); istekten işletme alınmaz.
- Veritabanı hataları `withStaff` içinde tek bir eşlemeden geçer (`admin/staff-errors.ts`): `42501` → 403 `PERMISSION_DENIED`; bilinen kısıt adları kendi kodlarına (ör. `memberships_last_owner` → 409 `LAST_OWNER`); öteki `23xxx` → 409 `CONFLICT`; `22xxx` → 400 `INVALID_REQUEST`; `40001`, `40P01`, `55P03` → 409 `TRY_AGAIN` (`Retry-After: 1`); `57014` (deyim zaman aşımı; işlem geri alınmıştır) → 503 `TRY_AGAIN` (`Retry-After: 1`); gerisi 500. Yeni bir kısıt adı kullanıcıya özel bir yanıt gerektiriyorsa oraya eklenir.
- Yol `/v1/admin/` altında ve `http.ts` izin listesinde olmalıdır; önek sınırı (no-store, kaynak denetimi, hız sınırı) kendiliğinden uygulanır.

## Yönetim API’si: yapı, QR bağlantıları ve ayarlar (K2)

Tüm uçlar `/v1/admin/` altındadır; seçili işletme oturumdan alınır, istekten kabul edilmez. Okuma uçları `catalog.read`, yapı ve QR yazmaları `structure.write`, ayar yazmaları `settings.write` izni ister. Doğrulama hataları `400 INVALID_REQUEST` gövdesinde `details.fields` (`[{ field, reason }]`) döndürür.

### Yapı (`brands`, `branches`, `areas`, `points`)

| Yöntem | Yol                               | Davranış                                                                                     |
| ------ | --------------------------------- | -------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/{kaynak}`              | Sayfalı liste: `{ items, nextCursor }`. Sıra `created_at ASC, id ASC`.                       |
| GET    | `/v1/admin/{kaynak}/{id}`         | Tek kayıt ve `ETag: "<version>"`. Başka işletmenin veya bilinmeyen kimlik 404.               |
| POST   | `/v1/admin/{kaynak}`              | Yeni kayıt (201) ve `ETag`. İsteğe bağlı `Idempotency-Key` (UUID) destekler.                 |
| PATCH  | `/v1/admin/{kaynak}/{id}`         | Kısmi güncelleme (200) ve yeni `ETag`. `If-Match: "<version>"` zorunlu.                      |
| POST   | `/v1/admin/{kaynak}/{id}/archive` | Arşivler (`archivedAt` dolar, 200) ve yeni `ETag`. `If-Match` zorunlu; zaten arşivliyse 409. |
| POST   | `/v1/admin/{kaynak}/{id}/restore` | Arşivden çıkarır (200) ve yeni `ETag`. `If-Match` zorunlu; arşivli değilse 409.              |

- **Filtre ve sayfalama:** `archived=exclude|include|only` (varsayılan `exclude`), `limit` (1–100, varsayılan 50), `cursor` (opak imleç). Ek filtreler: `branches` için `brandId`, `areas` için `branchId`, `points` için `branchId` ve `areaId`.
- **Yineleme (`Idempotency-Key`):** UUID biçimindedir (büyük-küçük harf fark etmez, küçük harfe çevrilir). Bütün yönetim oluşturma uçları (yapı ve menü) aynı kaydı kullanır: `admin_requests` (işletme, anahtar, kaynak, istek özeti, oluşan kaydın kimliği, zaman; `admin/idempotency.ts`, [kararlar.md](kararlar.md) 25). İstek özeti yol parametreleri ile ayrıştırılmış gövdenin kanonik JSON’unun SHA-256’sıdır (kırpma ve etiket alan sırası fark yaratmaz). Kurallar:
  - Aynı anahtar, aynı kaynak ve aynı özet: kaydedilen kayıt güncel haliyle 201 döner (bu arada düzenlenmiş veya arşivlenmiş olsa da); yeni kayıt açılmaz.
  - Aynı anahtar, başka içerik, başka yol parametresi veya başka kaynak: 409 `REQUEST_KEY_REUSED`.
  - Aynı anda gelen aynı anahtar: 409 `IN_PROGRESS` (`Retry-After: 1`; işletme ve anahtar üzerinde işlem süreli danışma kilidi).
  - Kaydın kimliği anahtardan türetilmez: rastgele UUID veya çağıranın kısa adı (`id`). Kısa ad doluysa, anahtar yeni olsa da 409 `CONFLICT`; başkasının kaydı hiçbir zaman 201 ile dönmez.
  - Anahtar işletmeye bağlıdır; başka işletmede aynı anahtar ayrı bir istektir. Kayıtlar 24 saat tutulur, worker’ın temizlik işi siler; sonra aynı anahtar yeni bir istek sayılır.
  - `qr_staff` kaydı yalnız okur ve ekler (oluşturma yetkisi olan rollerle); değiştiremez, silemez.
- **Eşzamanlılık (`If-Match`):** `If-Match: "<version>"` eksikse 428 `PRECONDITION_REQUIRED`, biçimsizse 400 `INVALID_REQUEST`, sürüm eskiyse 412 `VERSION_MISMATCH`.
- **İş kuralları:** şube başka markaya taşınamaz (`409 BRAND_FIXED`); alan ve nokta başka şubeye taşınamaz (`409 BRANCH_FIXED`); noktanın alanı kendi şubesinde olmalıdır (`409 AREA_BRANCH_MISMATCH`); şubede açık ziyaret varken para birimi değişmez (`409 CURRENCY_LOCKED`); altında açık ziyaret olan nokta, alan, şube veya marka arşivlenmez (`409 OPEN_VISITS`); arşivlenmiş bir üstün altında kayıt eklenmez, arşivden çıkarılmaz, nokta oraya taşınmaz (`409 PARENT_ARCHIVED`; geri alma yukarıdan aşağı yapılır); şube saat dilimi geçerli bir IANA bölgesi, `defaultLocale` `locales` içinde olmalıdır. Kurallar veritabanında zorlanır, API ayrıca önceden denetleyebilir ([veri-modeli.md](veri-modeli.md)). Sınırlar `@qr/domain` `STRUCTURE_LIMITS`’tedir.

### QR bağlantıları

| Yöntem | Yol                              | Davranış                                                                                                                                                                                                                      |
| ------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/points/{id}/qr-links` | Noktanın bağlantıları: `{ items: [{ id, pointId, state, createdAt, revokedAt, version }] }`.                                                                                                                                  |
| POST   | `/v1/admin/points/{id}/qr-links` | Yeni 128 bitlik anahtar üretir (201, `ETag`, `Cache-Control: no-store`, isteğe bağlı `Idempotency-Key`). İlk yanıtta `token` ve `tokenShown: true` döner; aynı anahtarla tekrarda `token` dönmez ve `tokenShown: false` olur. |
| POST   | `/v1/admin/qr-links/{id}/revoke` | Bağlantıyı iptal eder (200, `ETag`). `If-Match` zorunlu; zaten iptalse 409.                                                                                                                                                   |

Anahtarın kendisi ve SHA-256 özeti listeleme yanıtında veya denetim kaydında yer almaz. İptal edilen bağlantı misafir API’sinde 404 `UNKNOWN_POINT` alır.

### Ayarlar

| Yöntem | Yol                               | Davranış                                                                                                                      |
| ------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/settings/{scope}/{id}` | Düzeydeki belge (`document`, yoksa `{}`), sürümü (`version`, yoksa `0`), çözülmüş `effective` ve `effectiveVersion` + `ETag`. |
| PUT    | `/v1/admin/settings/{scope}/{id}` | Düzeydeki belgeyi değiştirir (200, `ETag`). `If-Match: "<version>"` zorunlu (ilk yazımda `"0"`).                              |

- Geçerli `{scope}` değerleri veritabanı şemasıyla uyumlu olarak `tenant`, `branch`, `area`, `point` düzeyleridir (`brand` düzeyi şemada yoktur).
- Belge `@qr/domain` ayar şemasıyla doğrulanır: biçim/alan hataları 400 `INVALID_REQUEST` (`details.fields`), üst düzeyi genişletme veya desteklenmeyen ödeme yöntemi 422 `SETTINGS_POLICY_VIOLATION` (`details.issues`). Her yazım veritabanı tetikleyicisiyle `settings_history` ve `identity.audit_log` kayıtlarına işlenir.

## Yönetim API’si: menü (K3)

Tüm uçlar `/v1/admin/` altındadır; seçili işletme oturumdan alınır. Okuma uçları `catalog.read`, yazma uçları `menu.write` izni ister. K2 ile aynı eşzamanlılık (`If-Match`/`ETag`, 412/428), doğrulama (`400 INVALID_REQUEST`, `details.fields`) ve denetim kaydı (`identity.audit_log`) kuralları geçerlidir.

### Ürünler ve seçenek grupları

| Yöntem | Yol                                                                        | Davranış                                                                                       |
| ------ | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/products`, `/v1/admin/option-groups`, `/v1/admin/menus`         | Sayfalı liste (`archived`, `limit`, `cursor`). Sıra `created_at ASC, id ASC`.                  |
| POST   | `/v1/admin/products`, `/v1/admin/option-groups`, `/v1/admin/menus`         | Yeni kayıt (201, `ETag`, `Idempotency-Key`). Ürün ve grup için isteğe bağlı kısa ad `id`.      |
| GET    | `/v1/admin/{kaynak}/{id}`                                                  | Tek kayıt ve `ETag`.                                                                           |
| PATCH  | `/v1/admin/{kaynak}/{id}`                                                  | Kısmi güncelleme (200, yeni `ETag`). `If-Match` zorunlu.                                       |
| POST   | `/v1/admin/{kaynak}/{id}/archive`, `/restore`                              | Arşivler / geri alır (200, yeni `ETag`). `If-Match` zorunlu; aynı durumdaysa 409.              |
| GET    | `/v1/admin/products/{id}/option-groups`                                    | Ürüne bağlı gruplar (`position ASC, group_id ASC`) ve ürünün `ETag` değeri.                    |
| PUT    | `/v1/admin/products/{id}/option-groups`                                    | `{ groupIds }` ile bağlı grupları ve sırasını atomik değiştirir (`If-Match` ürün sürümüdür).   |
| GET    | `/v1/admin/option-groups/{groupId}/choices`                                | Grubun seçenekleri (`archived`, `position ASC, id ASC`).                                       |
| POST   | `/v1/admin/option-groups/{groupId}/choices`                                | Yeni seçenek (201, `ETag`, `Idempotency-Key`); `productId` set menü bileşeni içindir.          |
| PUT    | `/v1/admin/option-groups/{groupId}/choices/order`                          | `{ choiceIds }` ile etkin seçenekleri atomik sıralar; eksik/fazla kimlik 409 `ORDER_MISMATCH`. |
| GET    | `/v1/admin/option-groups/{groupId}/choices/{choiceId}`                     | Tek seçenek ve `ETag`.                                                                         |
| PATCH  | `/v1/admin/option-groups/{groupId}/choices/{choiceId}`                     | Kısmi güncelleme (`If-Match` zorunlu).                                                         |
| POST   | `/v1/admin/option-groups/{groupId}/choices/{choiceId}/archive`, `/restore` | Arşivler / geri alır (`If-Match` zorunlu).                                                     |

- Ürün kartı (`products`) işletme genelinde `name`, `description`, `taxRateBp` ve `station` taşır; fiyat ve satış durumu menü kalemindedir (`menu_items`). `GET /products?q=` adda (her dilde, büyük/küçük harf duyarsız) alt dize arar; `q` kırpılır, 1–200 karakterdir. Arama dizinsizdir: satır güvenliği altında sızdırmaz olmayan işleçler dizin koşulu olamaz, sorgu işletmenin birincil anahtar aralığıyla sınırlı kalır (karar 20).
- Ürün ve grup okumaları hazır olma bilgisini taşır: ürün `orderable` ve `unsatisfiedGroupIds` (en azından az satışta seçeneği kalan zorunlu gruplar, `@qr/domain` `unsatisfiedGroups`), grup `sellableChoices` ve `satisfiable`. Hesap işletme düzeyindedir: menü ezmeleri ve menü kalemleri katılmaz.
- Veritabanı kuralları (`0003_menu.sql`): arşivli üst kayıt altında oluşturma veya geri alma 409 `PARENT_ARCHIVED`; ürün başına 10 grup, grup başına 30 etkin seçenek ve ürün başına toplam en çok 20 seçim 409 `OPTION_LIMIT`; set menünün kendini içermesi 409 `OPTION_SELF_REFERENCE`; bağlı menünün arşivlenmesi 409 `MENU_BOUND`. Adlar ve açıklamalar `@qr/domain` `MENU_LIMITS` ile sınırlıdır (ad 200, açıklama 1000 karakter, en çok 20 dil).
- Seçenek grupları `min` (`0..20`) ve `max` (`max(min, 1)..20`) sınırlarını `@qr/domain` `OPTION_LIMITS` ile doğrular; `PUT /products/{id}/option-groups` en çok 10 benzersiz grup kabul eder. Çok dilli metinler `LOCALE_PATTERN` ve uzunluk sınırlarıyla doğrulanır.

### Menü bölümleri, kalemleri, seçenek ezmeleri ve bağları

| Yöntem | Yol                                                                 | Davranış                                                                                       |
| ------ | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/menus/{menuId}/sections`                                 | Menünün bölümleri (`archived`, `position ASC, id ASC`).                                        |
| POST   | `/v1/admin/menus/{menuId}/sections`                                 | Yeni bölüm (201, `ETag`, `Idempotency-Key`, isteğe bağlı kısa ad `id`).                        |
| PUT    | `/v1/admin/menus/{menuId}/sections/order`                           | `{ sectionIds }` ile etkin bölümleri atomik sıralar; permütasyon değilse 409 `ORDER_MISMATCH`. |
| GET    | `/v1/admin/menus/{menuId}/sections/{sectionId}`                     | Tek bölüm ve `ETag`.                                                                           |
| PATCH  | `/v1/admin/menus/{menuId}/sections/{sectionId}`                     | Kısmi güncelleme (`If-Match` zorunlu).                                                         |
| POST   | `/v1/admin/menus/{menuId}/sections/{sectionId}/archive`, `/restore` | Arşivler / geri alır (`If-Match` zorunlu).                                                     |
| GET    | `/v1/admin/menus/{menuId}/sections/{sectionId}/items`               | Bölümdeki kalemler (`archived`, `position ASC, product_id ASC`).                               |
| POST   | `/v1/admin/menus/{menuId}/sections/{sectionId}/items`               | Ürünü bölüme fiyat ve satış durumuyla ekler (201, `ETag`, `Idempotency-Key`).                  |
| PUT    | `/v1/admin/menus/{menuId}/sections/{sectionId}/items/order`         | `{ productIds }` ile bölümdeki etkin kalemleri atomik sıralar (409 `ORDER_MISMATCH`).          |
| GET    | `/v1/admin/menus/{menuId}/items/{productId}`                        | Tek menü kalemi ve `ETag`.                                                                     |
| PATCH  | `/v1/admin/menus/{menuId}/items/{productId}`                        | `sectionId`, `position`, `priceMinor`, `available` günceller (`If-Match` zorunlu).             |
| POST   | `/v1/admin/menus/{menuId}/items/{productId}/archive`, `/restore`    | Arşivler / geri alır (`If-Match` zorunlu).                                                     |
| GET    | `/v1/admin/menus/{menuId}/choice-overrides`                         | Menünün seçenek ezmeleri (isteğe bağlı `groupId` filtresi).                                    |
| GET    | `/v1/admin/menus/{menuId}/choice-overrides/{groupId}/{choiceId}`    | Tek seçenek ezmesi ve `ETag`.                                                                  |
| PUT    | `/v1/admin/menus/{menuId}/choice-overrides/{groupId}/{choiceId}`    | Ezme oluşturur veya günceller (`If-Match` zorunlu, ilk yazımda `"0"`). En az bir alan dolu.    |
| DELETE | `/v1/admin/menus/{menuId}/choice-overrides/{groupId}/{choiceId}`    | Ezmeyi kaldırır (204, `If-Match` zorunlu).                                                     |
| GET    | `/v1/admin/menu-bindings`                                           | Menü bağları (isteğe bağlı `scope`, `scopeId`, `menuId` filtreleri).                           |
| GET    | `/v1/admin/menu-bindings/{scope}/{id}`                              | Düğümün (`branch`, `area`, `point`) menü bağı ve `ETag`.                                       |
| PUT    | `/v1/admin/menu-bindings/{scope}/{id}`                              | `{ menuId }` ile düğüme menü bağlar (`If-Match` zorunlu, ilk yazımda `"0"`).                   |
| DELETE | `/v1/admin/menu-bindings/{scope}/{id}`                              | Menü bağını kaldırır (204, `If-Match` zorunlu).                                                |

- Bölümler menüye bağlıdır (`(menu_id, id)`), menü kalemleri `(menu_id, product_id)` anahtarlıdır; bir ürün bir menüde en çok bir kez bulunur ve `PATCH` ile aynı menüdeki başka bölüme taşınabilir.
- Sıralama uçları üst kaydı `FOR SHARE`, etkin alt satırları artan kimlik sırasıyla `FOR UPDATE` kilitleyerek karşılıklı beklemeyi (deadlock) önler; eşzamanlı sıralamalardan biri kazanır ve sonuç her zaman geçerli bir permütasyondur.
- `menu-bindings` yazmaları `settings` ile aynı hiyerarşi kilit sırasını (`lockChainForWrite`) izler ve hedef menüyü `FOR SHARE` tutar.
- Fiyat değişimi açık misafir sepetlerini bozmaz (sipariş `409 PRICE_CHANGED` alır); arşivlenen ürün misafir menüsünden düşer.

## Yönetim API’si: personel (K4)

Personel ve davet uçları `staff.manage` izni ister (yalnız `OWNER`). Kurallar `identity` işlevlerindedir (`0007_staff_admin.sql`); API ayrıştırır, çağırır, biçimlendirir.

| Yöntem | Yol                                 | Davranış                                                                                                                                                                                                                |
| ------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/staff`                   | Etkin üyeler: `userId`, `email`, `displayName`, `role`, `state` (`ACTIVE`/`DISABLED`), `joinedAt`, `lastSeenAt`, `version`.                                                                                             |
| GET    | `/v1/admin/staff/{userId}`          | Tek üye ve `ETag` (üyelik sürümü).                                                                                                                                                                                      |
| PATCH  | `/v1/admin/staff/{userId}`          | `{ role }`; `If-Match` zorunlu. Kendi üyeliği 403, son sahip 409 `LAST_OWNER`, eski sürüm 412.                                                                                                                          |
| POST   | `/v1/admin/staff/{userId}/revoke`   | Üyeliği kalıcı kapatır (204); `If-Match` zorunlu.                                                                                                                                                                       |
| GET    | `/v1/admin/invitations`             | Son 200 davet; `state`: `PENDING`, `ACCEPTED`, `REVOKED`, `EXPIRED`. Anahtar hiçbir yanıtta yoktur.                                                                                                                     |
| POST   | `/v1/admin/invitations`             | `{ email, role }` (201, isteğe bağlı `Idempotency-Key`). Aynı anahtarla tekrarda ikinci davet veya e-posta oluşturulmaz. Adresin açık daveti geri alınır; etkin üye 409 `ALREADY_MEMBER`; sınır 409 `INVITATION_LIMIT`. |
| POST   | `/v1/admin/invitations/{id}/revoke` | Açık daveti geri alır (204); yoksa 404.                                                                                                                                                                                 |
| POST   | `/v1/admin/invitations/join`        | Her oturum: `{ token }`; davet bu hesabın adresine ise katılır (200 `{ tenantId, role }`), değilse 404 `TOKEN_INVALID`.                                                                                                 |

Oturumsuz adımlar `/v1/admin/auth/` altındadır, giriş sınır ailesindedir (adres başına kova, gövde okunmadan önce) ve `Origin` ile `X-QR-Panel: 1` ister:

| Yöntem | Yol                            | Davranış                                                                                                                                                                               |
| ------ | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/auth/invitations/inspect`    | `{ token }` → `role`, `expiresAt`, `signInRequired`. Hiçbir şeyi değiştirmez; panel sayfa açılınca kabul etmez.                                                                        |
| POST   | `/auth/invitations/accept`     | Yalnız yeni adres: `{ token, password, displayName }` (eksik alan 400). Adresin hesabı varsa 409 `SIGN_IN_REQUIRED`: hesap oturum açıp `join` ile katılır. Yanıt `{ tenantId, role }`. |
| POST   | `/auth/password-reset/request` | `{ email }`; her adrese aynı 202 `{}`. Posta yalnız etkin hesap için kuyruğa girer.                                                                                                    |
| POST   | `/auth/password-reset/confirm` | `{ token, newPassword }` (204). Hesabın bütün oturumları ve öteki sıfırlamaları kapanır.                                                                                               |

- **Anahtar:** 256 bit, base64url; veritabanı üretir (`identity.new_token`), yalnız özetini saklar ve ham anahtarı posta kuyruğuna (`identity.mail_outbox`) koyar. API anahtarı hiç görmez; hiçbir yanıtta, API günlüğünde, `audit_log`’da veya `auth_events`’te yoktur. Postadaki bağlantı anahtarı parçada taşır (`{QR_PANEL_ORIGIN}/davet#…`, `/sifre-sifirla#…`). Kullanılmış, süresi geçmiş, geri alınmış, bilinmeyen, başka adrese ait ve devre dışı hesaba ait anahtar aynı 404 `TOKEN_INVALID` alır. Anahtar geçerli çıkmadan türetme yapılmaz. Parola değişince açık sıfırlamalar, davet edenin sahipliği bitince açtığı davetler geçersizleşir.
- **Posta:** kuyruğu worker’ın `mail` komutu `qr_mailer` rolüyle teslim eder ([kararlar.md](kararlar.md) 24). `QR_MAIL_MODE`: `log` (bağlantıyı günlüğe yazar; worker yalnız yerel kipte ve geri dönüş adresindeki panelle çalıştırır) veya `disabled` (varsayılan). `disabled` iken davet oluşturma ve sıfırlama isteği 503 `MAIL_DISABLED` döner, hiçbir kayıt açılmaz.
- **Sınır:** sıfırlama isteği yazılan adres ve istemci başına kovadan geçer (giriş kovasıyla aynı boyut, ayrı anahtar); veritabanı hesap başına saatte en çok üç sıfırlama üretir, fazlası sessizce düşer. Davet: işletme başına saatte 50 oluşturma ve en çok 100 açık davet (409 `INVITATION_LIMIT`).
- **Rol:** üyenin zaten sahip olduğu rol yeniden atanırsa hiçbir şey değişmez (200, sürüm ve denetim kaydı aynı kalır).

## Yönetim API’si: denetim kaydı

Denetim kaydı okuma ucu `audit.read` izni ister (yalnız `OWNER`, `@qr/domain`).

| Yöntem | Yol               | Davranış                                                                                                                                   |
| ------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/v1/admin/audit` | Seçili işletmenin `identity.audit_log` kayıtları: `{ items, nextCursor }`. En yeniden eskiye (`occurred_at DESC, id DESC`), `limit` 1–100. |

- **Filtreler:** `entity` (tablo adı, `^[a-z][a-z_]{0,62}$`), `entityId` (1–300 karakter), `actorId` (UUID), `action` (`INSERT`, `UPDATE`, `DELETE`), `from` ve `to` (saat dilimli ISO-8601 zaman damgası; ikisi birlikte verildiğinde `from <= to` ve aralık en çok 90 gün), `limit` (varsayılan 50, en çok 100), `cursor` (opak imleç). Geçersiz parametre veya aralık 400 `INVALID_REQUEST` (`details.fields`) döner.
- **Satır biçimi:** `{ id, occurredAt, actor, action, entity, entityId, before, after, correlationId }`. `actor` sistem veya sahip aracı yazımlarında `null`, personel yazımlarında `{ id, displayName }` biçimindedir (`displayName` etkin üyeler için `identity.list_members()` üzerinden çözülür; üyeliği kaldırılmış eski personel için `null` kalır).
- **Gizlilik:** veritabanı tetikleyicisi `identity.audited_tables` izin listesiyle yalnızca izinli sütunları yazar; QR veya davet anahtarı, parola özeti ve tuz hiçbir zaman kayda girmez ve yanıtta yer almaz.
