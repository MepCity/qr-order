# Misafir API’si • v1

Tüm yollar `/v1/q/{anahtar}` altındadır. `{anahtar}` basılı QR’daki 128 bitlik rastgele değerdir: base64url, 22 karakter. Sunucu yalnız SHA-256 özetini saklar. İstek gövdesi JSON’dur. İşletme kimliği ve ödeme durumu istemciden kabul edilmez.

| Yöntem | Yol                   | Davranış                                                                                                                                                                   |
| ------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | /menu                 | Bağlı menü, fiyatlar, satış durumu, siparişin açık olup olmadığı ve çözülmüş ayarlar                                                                                       |
| POST   | /sessions             | Sipariş açıksa ziyarete katılır (gerekirse açar) ve 4 saatlik misafir anahtarı verir. Bkz. Ziyaretler.                                                                     |
| POST   | /orders               | Geçerli oturum ve istek anahtarıyla tur oluşturur. Tekrarı aynı kaydı döndürür.                                                                                            |
| GET    | /orders/{id}          | Sadece isteği veren oturumun kendi turu (fiş)                                                                                                                              |
| GET    | /rounds               | Oturumun kendi turları, misafir durumu (`status`) ve tur numarası (`number`), masanın açık ve görülmüş çağrıları (`calls`); ucuz `ETag` (`If-None-Match` → gövdesiz `304`) |
| POST   | /rounds/{id}/withdraw | Bekleyen (`AWAITING_*`) kendi turunu geri çeker (`WITHDRAWN`)                                                                                                              |
| POST   | /calls                | Garson (`WAITER`) veya hesap (`BILL`) çağrısı açar; aynı türde açık çağrı varsa onu `200` ile döndürür                                                                     |
| DELETE | /calls/{id}           | Ziyaretin `OPEN` durumundaki çağrısını geri çeker (`WITHDRAWN`)                                                                                                            |
| GET    | /bill                 | Hesap özeti: kendi turları, masanın diğer toplamı, ödenebilir/ayrılabilir tutarlar, `online` ve `buyerFields`; `ETag` (`If-None-Match` → `304`)                            |
| POST   | /payments             | Çevrimiçi ödeme başlatır (`CREATED`, 201). `Idempotency-Key` zorunlu; gereken alıcı alanları mühürlenir.                                                                   |
| GET    | /payments/{id}        | Ziyaretin ödemesi (`redirect` yalnız `PENDING` iken); `ETag` (`If-None-Match` → `304`)                                                                                     |
| POST   | /payments/{id}/cancel | Başlatan misafir ödemeden vazgeçer (`CREATED` → `CANCELLED`, `PENDING` → `cancelRequested: true`)                                                                          |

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
| `POST /calls`, `DELETE /calls/{id}`     | İstemci adresi | 20 anlık, dakikada 20   |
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

| HTTP | `message`                                                                        | İşlem                                                                                                                                                            |
| ---- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`, `INVALID_JSON`                                                | Alan, tip, istek anahtarı, adet, satır sayısı veya `locale` biçimini düzeltin.                                                                                   |
| 401  | `SESSION_REQUIRED`, `SESSION_INVALID`                                            | Oturum yok, süre dolmuş, ziyaret kapanmış veya konum değişmiş. Eski siparişi otomatik tekrarlamayın.                                                             |
| 401  | `LOGIN_FAILED`                                                                   | Yönetim: e-posta veya parola hatalı ya da hesap kapalı (ayırt edilmez).                                                                                          |
| 403  | `ORIGIN_REFUSED`, `PASSWORD_INCORRECT`                                           | Yönetim: istek panel kaynağından değil; parola değişiminde mevcut parola yanlış.                                                                                 |
| 403  | `TENANT_REQUIRED`, `PERMISSION_DENIED`                                           | Yönetim: önce işletme seçin; rolün bu işleme izni yok (veritabanı da reddeder).                                                                                  |
| 409  | `LAST_OWNER`, `CONFLICT`                                                         | Yönetim: işletmenin son sahibi düşürülemez; çakışan kayıt (benzersizlik, yabancı anahtar, kural).                                                                |
| 409  | `BRAND_FIXED`, `BRANCH_FIXED`                                                    | Yönetim: şubenin markası; alan veya servis noktasının şubesi değiştirilemez.                                                                                     |
| 409  | `AREA_BRANCH_MISMATCH`                                                           | Yönetim: servis noktasının alanı kendi şubesinde olmalıdır.                                                                                                      |
| 409  | `CURRENCY_LOCKED`                                                                | Yönetim: şubede açık ziyaret varken para birimi değiştirilemez.                                                                                                  |
| 409  | `OPEN_VISITS`                                                                    | Yönetim: altında açık ziyaret olan nokta, alan, şube veya marka arşivlenemez. Önce ziyareti kapatın.                                                             |
| 409  | `PARENT_ARCHIVED`                                                                | Yönetim: arşivlenmiş marka, şube veya alan altında kayıt eklenemez, arşivden çıkarılamaz, oraya taşınamaz.                                                       |
| 409  | `ORDER_MISMATCH`                                                                 | Yönetim: sıralama listesi mevcut etkin alt kayıtların birebir permütasyonu değildir.                                                                             |
| 409  | `OPTION_RANGE_INVALID`                                                           | Yönetim: seçenek grubunun `max` değeri `max(min, 1)` sınırından küçük olamaz.                                                                                    |
| 409  | `TRY_AGAIN`                                                                      | Yönetim: eşzamanlı işlemle çakıştı. `Retry-After` sonrası aynı isteği yeniden deneyin.                                                                           |
| 409  | `ALREADY_MEMBER`, `SIGN_IN_REQUIRED`                                             | Yönetim: adres zaten üye; hesabı olan adres daveti oturum açarak kabul eder (`invitations/join`).                                                                |
| 409  | `INVITATION_LIMIT`                                                               | Yönetim: işletmenin saatlik davet sınırı veya açık davet sınırı doldu. Açık davetleri geri alın, bekleyin.                                                       |
| 404  | `TOKEN_INVALID`                                                                  | Yönetim: davet veya sıfırlama anahtarı kullanılamaz (ayırt edilmez).                                                                                             |
| 503  | `TRY_AGAIN`                                                                      | Yönetim: deyim zaman aşımı; işlem geri alındı. `Retry-After` sonrası yeniden deneyin.                                                                            |
| 503  | `MAIL_DISABLED`                                                                  | Yönetim: posta teslimi kapalı (`QR_MAIL_MODE=disabled`); davet ve sıfırlama açılmaz.                                                                             |
| 503  | `PAYMENTS_UNAVAILABLE`                                                           | Çevrimiçi ödeme / bildirim / dönüş: bu sunucuda ödeme anahtarı, bildirim havuzu veya dönüş adresi yapılandırılmamış.                                             |
| 412  | `VERSION_MISMATCH`                                                               | Yönetim: kayıt siz okuduktan sonra değişti. Yeniden okuyup tekrar deneyin.                                                                                       |
| 428  | `PRECONDITION_REQUIRED`                                                          | Yönetim: güncelleme, arşivleme, iptal ve ayar yazımında `If-Match` başlığı zorunludur.                                                                           |
| 404  | `UNKNOWN_POINT`, `ORDER_NOT_FOUND`, `NOT_FOUND`                                  | Anahtar, oturuma ait sipariş veya yol bulunamadı.                                                                                                                |
| 409  | `PRICE_CHANGED`, `ITEM_UNAVAILABLE`                                              | `details.items` içindeki ürünleri gösterin, menüyü yenileyin ve tekrar onay isteyin.                                                                             |
| 409  | `POLICY_CHANGED`, `METHOD_UNAVAILABLE`                                           | Menüyü yenileyin, ödeme yöntemini yeniden seçtirin.                                                                                                              |
| 409  | `CURRENCY_CHANGED`                                                               | Şubenin para birimi değişti. Menüyü yenileyin, sepeti koruyup yeniden onay isteyin.                                                                              |
| 409  | `ORDERING_CLOSED`                                                                | Sipariş kapalı; neden `details.reason` içinde (menü yanıtıyla aynı kodlar).                                                                                      |
| 409  | `POINT_CLOSED`                                                                   | `STAFF`/`STAY` noktasında açık ziyaret yok. Personele başvurun.                                                                                                  |
| 409  | `TABLE_BUSY`                                                                     | Masanın önceki ziyareti boşta kaldı ama işi bitmedi. Personele başvurun (vitrin metni E3).                                                                       |
| 409  | `REQUEST_KEY_REUSED`                                                             | Anahtar bu ziyarette (yönetimde: bu işletmede, 24 saat) başka içerikle kullanılmış. Yeni anahtar.                                                                |
| 409  | `IN_PROGRESS`                                                                    | Aynı anahtarla ilk istek sürüyor. `Retry-After` sonrası aynı anahtar ve gövdeyle yeniden deneyin.                                                                |
| 413  | `PAYLOAD_TOO_LARGE`                                                              | Gövde `ORDER_BODY_LIMIT_BYTES` (447 KiB) sınırını aşıyor. Gövde okunmadı; bkz. aşağı.                                                                            |
| 415  | `UNSUPPORTED_MEDIA_TYPE`                                                         | Gövde UTF-8 kodlu JSON olmalı.                                                                                                                                   |
| 422  | `INVALID_SELECTION`                                                              | `details.items` içindeki satırların seçimlerini düzelttirin (menüyü yenileyin).                                                                                  |
| 422  | `TOTAL_LIMIT`                                                                    | Tur toplamı üst sınırı aşıyor. Sepeti bölün.                                                                                                                     |
| 422  | `SPEND_LIMIT`                                                                    | Ziyaretin toplam harcama limiti aşılıyor (`settings.ordering.spendLimitMinor`).                                                                                  |
| 422  | `NOTES_DISABLED`                                                                 | Bu noktada not kabul edilmiyor (`settings.ordering.notes=false`). Notları kaldırın.                                                                              |
| 422  | `WEAK_PASSWORD`                                                                  | Yönetim: yeni parola kurala uymuyor; neden `details.reason` içinde.                                                                                              |
| 422  | `SETTINGS_POLICY_VIOLATION`                                                      | Yönetim: ayar belgesi üst düzeyi genişletiyor veya desteklenmeyen ödeme yöntemi içeriyor (`details.issues`).                                                     |
| 429  | `RATE_LIMITED`                                                                   | Hız sınırı aşıldı (çağrılarda ayrıca ziyaret başına 10 dakikada 10 çağrı sınırı). `Retry-After` saniye bekleyin.                                                 |
| 429  | `STREAM_LIMIT`                                                                   | Yönetim: eşzamanlı canlı akış sınırı aşıldı (API süreci başına: oturum 4, işletme 50, toplam 500).                                                               |
| 405  | `METHOD_NOT_ALLOWED`                                                             | Yönetim: canlı akış yalnız `GET` ile açılır (`Allow: GET`); `HEAD` akış açmaz.                                                                                   |
| 409  | `CALLS_DISABLED`                                                                 | Bu noktada çağrı kapalı (`settings.service.callWaiter` açık değil). Çağrı düğmesini göstermeyin.                                                                 |
| 409  | `INVALID_TRANSITION`                                                             | Tur, fiş veya çağrı bulunduğu durumdan bu geçişi kabul etmez.                                                                                                    |
| 409  | `ROOM_CHARGE`, `AMOUNT_MISMATCH`, `NOTHING_DUE`                                  | Yönetim: oda hesabı kasada tahsil edilmez; tutar borca eşit değil; turun ödenecek borcu yok (tutardan önce bakılır).                                             |
| 409  | `PAYMENT_IN_PROGRESS`                                                            | Turu süren çevrim içi ödeme tutuyor (bitiş + 5 dk): misafir geri çekemez, yönetim zorlamasız tahsil edemez.                                                      |
| 409  | `ALREADY_VOIDED`, `VISIT_BUSY`, `VISIT_CLOSED`, `VISIT_OPEN`                     | Yönetim: kalem zaten iptal; ziyaret meşgul/kapalı veya noktada zaten açık ziyaret var.                                                                           |
| 409  | `NAME_TAKEN`, `STATION_LIMIT`, `STATION_ROUTED`, `STATION_BUSY`, `DEFAULT_ROUTE` | Yönetim: istasyon adı dolu, 20 istasyon sınırı, yönlendirmeli/meşgul istasyon arşivi, varsayılan yönlendirme silme.                                              |
| 422  | `REASON_REQUIRED`, `REASON_TOO_LONG`, `INVALID_REFERENCE`, `INVALID_METHOD`      | Yönetim: zorunlu neden eksik veya >200 karakter; referans 1–64 karakter değil; tahsil yöntemi geçersiz.                                                          |
| 428  | `VERSION_REQUIRED`                                                               | Yönetim: sürüm zorunlu (işlev düzeyi koruma; uç eksik `If-Match` için `PRECONDITION_REQUIRED` döner).                                                            |
| 409  | `ONLINE_DISABLED`                                                                | Misafir: noktada çevrimiçi ödeme kapalı, etkin hesap yok veya hesabın sağlayıcı/kip anahtarı kapalı.                                                             |
| 422  | `BUYER_DATA_REQUIRED`                                                            | Misafir: etkin ödeme hesabının istediği alıcı alanları veya açık rıza (`buyerConsent: true`) eksik.                                                              |
| 422  | `AMOUNT_OUT_OF_RANGE`                                                            | Ödeme/iade tutarı izinli aralığın dışında (asgari tutar, ödenebilir borç veya iade üst sınırı).                                                                  |
| 409  | `AMOUNT_CHANGED`                                                                 | Misafir: `exact` ile gönderilen tutar artık kapsamın ödenebilecek tamamı değil; hesap yeniden okunup sorulur.                                                    |
| 429  | `PAYMENT_LIMIT`                                                                  | Misafir: ziyaret başına en çok 5 açık ödeme veya 10 dakikada 10 başlatma sınırı aşıldı (`Retry-After`).                                                          |
| 409  | `REFUND_IN_PROGRESS`, `NOT_CAPTURED`, `NO_REFUND_DUE`, `ACCOUNT_UNAVAILABLE`     | Yönetim iade: açık iade sürüyor, ödeme tahsil edilmemiş, iade borcu yok veya hesap artık iade edemiyor.                                                          |
| 409  | `LIVE_DISABLED`, `SIMULATOR_DISABLED`, `PROVIDER_DISABLED`                       | Yönetim hesap: seçilen kip (`LIVE`) veya sağlayıcı platformda kapalı (`IYZICO` `TEST` için `payments.iyzicoEnabled`; `IYZICO` `LIVE` ve `PAYTR` uyarlaması yok). |
| 500  | `INTERNAL`                                                                       | Durum belirsizse aynı istek anahtarıyla yeniden deneyin.                                                                                                         |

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

## Misafir API’si: turlar ve çağrılar (E2)

Bütün uçlar geçerli misafir oturumu (`Authorization: Bearer <token>`) ve açık, boşta kalmamış ziyaret ister; aksi 401 `SESSION_REQUIRED` / `SESSION_INVALID`. Başka ziyarete veya oturuma ait tur/çağrı kimliği 404 `NOT_FOUND` alır.

- **`GET /v1/q/{token}/rounds`**: `{ "rounds": [ ... ], "calls": [ ... ] }` ve güçlü `ETag: "<32 hex>"` döner (`guest_rounds_token` / `guest_rounds`). `calls` ziyaretin (masanın) `OPEN` ve `ACKNOWLEDGED` çağrılarıdır, eskiden yeniye: `id, version, kind, state, createdAt, acknowledgedAt` (personel kimliği yok). Ziyaretin her oturumu aynı çağrıları görür; başka ziyaretin çağrısı hiç görünmez. Çağrı açılınca, görülünce, bitince ya da geri çekilince veya ziyaretin bir ödemesi değişince `ETag` değişir; misafir ekranı böylece "iletildi"den "görüldü"ye geçer, iş bitince rozeti kaldırır ve açık çağrı varken yoklamayı etkin aralıkta sürdürür. İstemci `If-None-Match` gönderdiğinde özet değişmemişse gövdesiz `304 Not Modified` döner. Her tur `id, number, state, status, paymentMethod, currency, totalMinor, voidedMinor, createdAt, reason, reasonCode, lines` taşır (`status` en gerideki iptal edilmemiş fişe göre belirlenir: `PENDING`, `RECEIVED`, `PREPARING`, `READY`, `SERVED`, `REJECTED`, `CANCELLED`, `WITHDRAWN`; `reasonCode` ön ödemeli tur sistemce reddedildiğinde `PAYMENT_TIMEOUT`, `PAYMENT_FAILED` veya `PAYMENT_CANCELLED` olur).
- **`POST /v1/q/{token}/rounds/{id}/withdraw`**: `AWAITING_*` durumundaki kendi turunu `WITHDRAWN` yapar (200, `GuestRound`). Kabul edilmiş veya bitmiş tur 409 `INVALID_TRANSITION`.
- **`POST /v1/q/{token}/calls`**: `{ "kind": "WAITER" | "BILL" }`. Yalnız noktanın çözümlenmiş `settings.service.callWaiter` ayarı açıksa (varsayılan kapalı; menü yanıtında `settings.service.callWaiter`); değilse oturum denetiminden sonra 409 `CALLS_DISABLED`. Açık veya onaylanmış aynı türde çağrı varsa onu, yoksa yeni çağrıyı 200 ile döndürür (`Call`). Ayrı `calls` istemci hız sınırı ailesinden geçer; veritabanı ayrıca ziyaret başına 10 dakikada en çok 10 çağrıya izin verir (429 `RATE_LIMITED`, `Retry-After`).
- **`DELETE /v1/q/{token}/calls/{id}`**: Ziyaretin `OPEN` durumundaki çağrısını `WITHDRAWN` yapar (200, `Call`); ayar sonradan kapatılsa da geri çekme açıktır. Onaylanmış veya bitmiş çağrı 409 `INVALID_TRANSITION`.

## Yönetim API’si: operasyon ve canlı akış (E2)

Tüm uçlar `/v1/admin/` altındadır ve yapısal önek korumasından geçer (`Cache-Control: no-store`; `GET`/`HEAD` dışında `Origin` ve `X-QR-Panel: 1` zorunlu). Sürüm gerektiren yazmalar `If-Match: "<version>"` ister (eksikse 428 `PRECONDITION_REQUIRED`, eskiyse 412 `VERSION_MISMATCH`) ve yeni `ETag` döner.

### İstasyonlar, yönlendirmeler ve satış durdurma

| Yöntem | Yol                                              | İzin             | Davranış                                                                                           |
| ------ | ------------------------------------------------ | ---------------- | -------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/branches/{id}/stations`               | `orders.read`    | `{ seq, stations, routes, stockOuts }`                                                             |
| POST   | `/v1/admin/branches/{id}/stations`               | `stations.write` | `{ name, position? }` → 201 `Station` + `ETag`. İsteğe bağlı `Idempotency-Key` (`admin_requests`). |
| PATCH  | `/v1/admin/stations/{id}`                        | `stations.write` | `{ name?, position? }` (`If-Match` zorunlu) → 200 `Station` + `ETag`.                              |
| POST   | `/v1/admin/stations/{id}/archive`                | `stations.write` | `If-Match` zorunlu → 200 `Station` + `ETag`. Yönlendirmeli veya meşgul istasyon 409.               |
| PUT    | `/v1/admin/branches/{id}/station-routes`         | `stations.write` | `{ areaId?, routingKey?, stationId }` → 200 `Route` (idempotent).                                  |
| DELETE | `/v1/admin/branches/{id}/station-routes`         | `stations.write` | Sorgu `?areaId=&routingKey=` → 200 `{ branchId, areaId, routingKey, removed }`. Varsayılan 409.    |
| PUT    | `/v1/admin/branches/{id}/stock-outs/{productId}` | `orders.manage`  | `{ until? }` (ISO-8601 veya `null`) → 200 `StockOut` (idempotent).                                 |
| DELETE | `/v1/admin/branches/{id}/stock-outs/{productId}` | `orders.manage`  | 200 `{ branchId, productId, removed }`.                                                            |

### Panolar, turlar, fişler, adisyonlar ve çağrılar

| Yöntem | Yol                                          | İzin                                                 | Davranış                                                                                                                                                                        |
| ------ | -------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/branches/{id}/board?station=`     | `orders.read`                                        | `{ seq, tickets }` (canlı fiş kartları).                                                                                                                                        |
| GET    | `/v1/admin/branches/{id}/pass`               | `orders.read`                                        | `{ seq, tickets, calls }` (hazır fişler ve açık çağrılar).                                                                                                                      |
| GET    | `/v1/admin/branches/{id}/inbox`              | `orders.read`                                        | `{ seq, rounds, calls }` (karar bekleyen turlar ve açık çağrılar).                                                                                                              |
| GET    | `/v1/admin/branches/{id}/visits`             | `orders.read`                                        | `{ seq, visits }` (açık adisyonlar; her ziyarette tarihsel `currency` — ilk turunun para birimi, tur yoksa şube birimi — dahil).                                                |
| GET    | `/v1/admin/visits/{id}`                      | `orders.read`                                        | `{ seq, visit, spendMinor, dueMinor, payableMinor, roomChargeMinor, rounds, guests, calls }` + `ETag`. Her turda `payableMinor`, `heldMinor`, `settlements[]`, `endReasonCode`. |
| POST   | `/v1/admin/points/{id}/visits`               | `orders.manage`                                      | `{ mode: "STAFF" \| "STAY" }` → 201 `Visit` + `ETag`.                                                                                                                           |
| POST   | `/v1/admin/visits/{id}/close`                | `orders.manage` (`force: true` → `orders.void`)      | `{ reason?, force? }` (`If-Match` zorunlu) → 200 `Visit + dueMinor, roomChargeMinor` + `ETag`.                                                                                  |
| POST   | `/v1/admin/rounds/{id}/accept`               | `orders.manage`                                      | `If-Match` zorunlu → 200 `Round` + `ETag`.                                                                                                                                      |
| POST   | `/v1/admin/rounds/{id}/reject`               | `orders.manage`                                      | `{ reason }` (`If-Match` zorunlu) → 200 `Round` + `ETag`.                                                                                                                       |
| POST   | `/v1/admin/rounds/{id}/cancel`               | `orders.void`                                        | `{ reason }` (`If-Match` zorunlu) → 200 `Round` + `ETag`.                                                                                                                       |
| POST   | `/v1/admin/rounds/{id}/settlement`           | `orders.settle`                                      | `{ method, amountMinor, reference?, force? }` (`If-Match` zorunlu) → 200 `Round` + `ETag`.                                                                                      |
| POST   | `/v1/admin/rounds/{id}/room-approval`        | `orders.settle`                                      | `{ reference? }` (`If-Match` zorunlu) → 200 `Round` + `ETag`.                                                                                                                   |
| POST   | `/v1/admin/tickets/{id}/advance`             | `orders.manage`                                      | `If-Match` zorunlu → 200 `Ticket` + `ETag`.                                                                                                                                     |
| POST   | `/v1/admin/tickets/{id}/revert`              | `orders.manage` (`IN_PROGRESS`→`NEW`: `orders.void`) | `If-Match` zorunlu → 200 `Ticket` + `ETag`.                                                                                                                                     |
| POST   | `/v1/admin/tickets/{id}/cancel`              | `orders.manage` (başlamış işte `orders.void`)        | `{ reason }` (`If-Match` zorunlu) → 200 `Ticket` + `ETag`.                                                                                                                      |
| POST   | `/v1/admin/tickets/{id}/items/{n}/void`      | `orders.manage` (başlamış işte `orders.void`)        | `{ reason }` (`If-Match` zorunlu, fiş sürümü) → 200 `TicketCard` + `ETag`.                                                                                                      |
| POST   | `/v1/admin/calls/{id}/acknowledge`           | `orders.manage`                                      | `If-Match` zorunlu → 200 `Call` + `ETag`.                                                                                                                                       |
| POST   | `/v1/admin/calls/{id}/done`                  | `orders.manage`                                      | `If-Match` zorunlu → 200 `Call` + `ETag`.                                                                                                                                       |
| GET    | `/v1/admin/branches/{id}/feed?after=&limit=` | `orders.read`                                        | `{ seq, reset, more, events }` (`after` ≥ 0 tam sayı, `limit` 1–500, varsayılan 200).                                                                                           |

### Canlı akış (`GET /v1/admin/branches/{id}/stream`)

Server-Sent Events (`Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-store, no-transform`, `X-Accel-Buffering: no`). `no-transform` hiçbir vekilin veya sıkıştırma katmanının akışı yeniden yazmamasını (ve bu yüzden arabelleğe almamasını) ister; panel vekili de aynı başlığı gönderir ve uçtan uca test (`apps/panel/e2e/live-stream.spec.ts`) tarayıcının `gzip`/`br` istediği halde yanıtın `Content-Encoding` taşımadığını, ilk baytın 1 sn, misafir siparişinin 2 sn içinde geldiğini doğrular. `orders.read` izni ister; başka işletmenin şubesinde akış açılmadan 404 `NOT_FOUND` döner.

- **Yanıt sırası:** `GET` dışı yöntem 405 `METHOD_NOT_ALLOWED` (`Allow: GET`; çerçeve `HEAD` isteğini `GET` işleyicisine verirdi, akış ise gövdesiz bir yanıt için açık kalırdı), sonra oturum (401), işletme ve izin (403), istek (`id`, `after`, `Last-Event-ID`: 400), şube (404), sınırlar (429); ancak hepsi geçince 200 ve ilk bayt.

- **Kaldığı yerden devam:** `Last-Event-ID` başlığı veya `?after=<seq>` (ikisi birden varsa `Last-Event-ID` önceliklidir; negatif olmayan 64-bit tam sayı olmalı, aksi 400 `INVALID_REQUEST`). İkisi de yoksa akış o anki baştan başlar ve yalnızca sonraki değişiklikleri iletir.
- **Olaylar:**
  - `changed`: `id: <seq>`, `event: changed`, `data: {"seq":…,"kind":"ROUND|TICKET|CALL|VISIT|STATION|STOCK|PAYMENT","entityId":"…","visitId":…,"stationId":…,"at":"…"}`. API süreci başına tek `LISTEN qr_feed` bağlantısı yalnız şube kimliğiyle aboneleri uyandırır; her abone kendi oturumuyla `feed_read` çalıştırır. Başlangıç konumu (`after` verilmediğinde) `feed_position(branch)` ile okunur.
  - `reset`: `after` başın ötesindeyse veya 48 saatlik saklama süresinin gerisinde kalmışsa `event: reset`, `data: {"seq":<head>}` gider; istemci tam görünümü yeniden yükleyip o `seq` değerinden sürdürür.
  - **Kalp atışı:** her 20 saniyede bir `: heartbeat` yorumu gider (ilk açılışta ilk bayt `: connected` yorumuyla hemen gönderilir). Yalnız yerel kipte (`QR_MODE=local`) `QR_FEED_HEARTBEAT_MS` (250–20000) bu aralığı kısaltır; laboratuvarın tarayıcı testleri 2 saniye kullanır, böylece birkaç kalp atışını panel kaynağı üzerinden (kenar → Next vekili → API) saniyeler içinde ölçer. Yerel kip dışında değişken boş da olsa reddedilir.
- **Yedek yoklama:** bildirim gelmediğinde her 15 saniyede bir `feed_read` ile yedek yoklama yapılır; akış boşta veritabanı bağlantısı tutmaz.
- **Akış oturumu canlı tutmaz (kararlar 48):** akışın her veritabanı erişimi (açılış dahil) `withStaffPassive` ile `identity.enter_staff_passive` üzerinden yapılır: aynı oturum denetimi, ama `last_seen_at` güncellenmez ve işlem salt okunurdur. 12 saatlik boşta kalma süresini yalnız gerçek personel istekleri uzatır; açık bir pano sekmesi uzatmaz.
- **Oturum yenileme:** oturum, son başarılı okumadan en geç 60 saniye sonra yeniden doğrulanır; doğrulama (okuma kapısında bekleme veya yavaş veritabanı yüzünden) 60 + 10 saniye içinde tamamlanamazsa akış yine kapanır. Yani boşta süresi dolan oturumun akışı en geç ~70 saniyede kapanır. Oturum çıkışı, iptali, diğer oturumları sonlandırma, parola değişimi, işletme değişimi, kullanıcının kapatılması ile üyeliğin kaldırılması veya rolünün değişmesi veritabanında `qr_staff_session` kanalına yalnız kimlik içeren bir bildirim (`session:<id>` veya `user:<id>`) gönderir; o oturumun veya kullanıcının akışları beklemeden yeniden doğrulanır ve geçersizse kapanır. Bildirim yalnız bir tetikleyicidir: karar her zaman doğrulamanın kendisidir.
- **Okuma eşzamanlılığı (kararlar 49):** API süreci başına tek `LISTEN` bağlantısı (`qr_feed` ve `qr_staff_session`; TCP keepalive açık) şube bildirimlerini 150 ms pencerede birleştirir; her abone yine kendi oturumuyla okur (aboneler arasında veri paylaşılmaz). Bütün akış okumaları süreç başına 3 eşzamanlı okumalık bir kapıdan geçer (sırada en çok 500 okuma bekler; sıra doluysa okuma 429 `STREAM_LIMIT` ile reddedilir; bağlantısı kopan akışın sıradaki okuması beklemeden sıradan çıkar), böylece personel havuzunun (10 bağlantı) en az 7 bağlantısı her zaman yönetim isteklerine kalır. `LISTEN` bağlantısı koptuktan sonra her akış 1 saniyelik rastgele bir aralığa yayılarak yeniden okur.
- **Sınırlar ve yavaş tüketici:** sınırlar API süreci başınadır: oturum başına 4, işletme başına 50, toplam 500 eşzamanlı akış (aşım 429 `STREAM_LIMIT`; N süreçte N katı). Geri basınç altında sınırlı tampon aşılırsa bağlantı bellek büyütmek yerine kapatılır.
- **Panel vekili:** `apps/panel` `/api/admin/branches/{id}/stream` yolunda arabelleksiz ve boyut sınırsız akış vekili açar; aynı başlık izin listesi (ek olarak `Last-Event-ID`), `Origin`/`X-QR-Panel` damgası ve güvenilir vekil istemci adresi iletimini uygular, tarayıcı/API kopuşlarını iki yönlü aktarır ve kalp atışından uzun (45 sn) sessizlik zaman aşımı uygular.

## Ödeme bildirimleri (G2a)

`POST /v1/hooks/payments/{accountId}` sağlayıcının sunucudan sunucuya bildirim ucudur. Misafir ve yönetim sınırlarının dışındadır: Origin, çerez ve oturum istemez. JSON ayrıştırıcısından önce çalışır. Kendi `qr_hooks` havuzunu kullanır (`QR_HOOKS_DATABASE`). Bu rol yalnız hesabın sağlayıcısını sorabilir (`hook_account`) ve olay yazabilir (`hook_record`).

- **Gövde:** ham bayt olarak okunur; içerik türüne bakılmaz. Sınır sağlayıcı profilindedir: simülatör 2 KiB, hiçbir profil 64 KiB'tan fazla değil; aşılırsa 413 `PAYLOAD_TOO_LARGE` (öteki uçlarla aynı kod).
- **Bilinmeyen hesap:** UUID olmayan kimlik, bilinmeyen hesap ve bildirim profili olmayan sağlayıcının hesabı (iyzico, PayTR; karar 59) 404 `NOT_FOUND` döner, hiçbir şey yazılmaz.
- **Hız sınırı:** yalnız ıskalayan istekler sayılır (404 ve bozuk zarf 400), istemci başına dakikada 30; istemci adresi API'nin vekil güveni ayarıyla bulunur. Kova boşalınca o istemcinin her isteği, kova dolana kadar 429 `RATE_LIMITED` ve `Retry-After` alır. Bilinen hesaba gelen bildirimler sayılmaz: sağlayıcının birçok işletmenin paylaştığı adresi kısılmaz. `QR_RATE_LIMIT_FACTOR` sınırı ölçekler.
- **Hesap başına birikme sınırı:** hesabın işlenmemiş (`RECEIVED`) olayı 1000'e ulaştıysa hiçbir şey yazılmaz, 429 `RATE_LIMITED` (`Retry-After: 60`) döner ve günde bir `HOOK_BACKLOG` bulgusu düşer (`payment_hook_full` günlüğü).
- **Saklama:** gövde, sağlayıcı profilindeki imza başlığıyla birlikte bir zarfa konur. Zarf `QR_PAYMENTS_PUBLIC_KEY` ile hesaba bağlı mühürlenir. Aynı zarf ikinci kez gelirse bir kez saklanır. API mühür açamaz; imzayı ödeme hizmeti doğrular. API bu uçtan gelen olaya göre ödemenin durumunu değiştirmez.
- **Yanıt:** sağlayıcının beklediği yanıttır. Simülatör için 200 `text/plain` `OK`. Saklanmış, yinelenen ve sahte bildirim aynı yanıtı alır; sağlayıcı ayrım görmez.
- **Başlık sınırı:** profildeki başlık 256 bayttan uzunsa 400 `INVALID_REQUEST`.
- **Yapılandırma yoksa:** 503 `PAYMENTS_UNAVAILABLE`.
- **Yapılandırma kuralları:**
  - `QR_HOOKS_DATABASE` ile `QR_PAYMENTS_PUBLIC_KEY` birlikte verilir.
  - `QR_HOOKS_DATABASE` kullanıcısı `qr_hooks` olmalıdır.
  - Ortamda adı `QR_PAYMENTS_PRIVATE` ile başlayan herhangi bir değişken varsa API başlamaz.
- **Günlük:** istek kaydı yol yerine `/v1/hooks/payments/:accountId` kalıbını yazar. Ek kayıt (`payment_hook`) hesap kimliğini ve olayın yeni saklanıp saklanmadığını içerir. Gövde, imza ve başlık yazılmaz.

Ayrıntı ve hizmet tarafı: [tahsilat.md](tahsilat.md) "G2a".

## Misafir API’si: çevrimiçi ödeme ve dönüş (G2b)

Ödeme uçları misafir oturumu (`Authorization: Bearer <token>`) ister. Başlatma ve hesap okuması canlı oturum ve açık ziyaret ister; ödeme durumu okuma, vazgeçme ve dönüş ucu süresi dolmamış oturumla ziyaret kapandıktan sonra da çalışır (sağlayıcıdan geç dönen misafir durumunu görebilir).

### `GET /v1/q/{token}/bill`

Ziyaretin hesabını misafir görünümüyle döndürür (`Cache-Control: no-store`, güçlü `ETag`; `If-None-Match` eşleşirse gövdesiz `304 Not Modified`). Misafir kendi turlarını satır satır, masadaki diğer turları yalnız tek toplam (`othersPayableMinor`) olarak görür.

```json
{
  "currency": "TRY",
  "online": true,
  "buyerFields": [],
  "minAmountMinor": 100,
  "own": [
    {
      "roundId": "…",
      "number": 1,
      "state": "ACCEPTED",
      "totalMinor": 18000,
      "payableMinor": 18000,
      "availableMinor": 18000,
      "refundedMinor": 0
    }
  ],
  "ownPayableMinor": 18000,
  "othersPayableMinor": 0,
  "tablePayableMinor": 18000,
  "ownAvailableMinor": 18000,
  "tableAvailableMinor": 18000,
  "customMinMinor": 100,
  "customMaxMinor": 18000,
  "heldMinor": 0,
  "payments": []
}
```

`*PayableMinor` borcu gösterir; seçeneklerin şu an kabul edilen tutarları ayrıdır ve başlatmanın kullandığı kodla hesaplanır (G3): `ownAvailableMinor` ("yalnız benimkiler"), `tableAvailableMinor` (masanın tamamı), masanın bir kısmı için `customMinMinor`…`customMaxMinor`. Süren bir ödemenin ayırdığı tutar bunlardan düşülmüştür. `payments[]` öğelerinde `refundedMinor` (başarılı iadeler) vardır. Ekran seçenek tutarlarını, sınırları ve bölüştürmeyi yalnız bu alanlardan alır.

### `POST /v1/q/{token}/payments`

Yeni çevrimiçi ödeme kaydı (`CREATED`, `201 Created`) ve ayırmalarını yazar. `Idempotency-Key` (UUID) zorunludur: aynı anahtar ve aynı istek önceki ödemeyi döndürür, farklı istek 409 `REQUEST_KEY_REUSED`. API'de ödeme yapılandırması (`QR_PAYMENTS_PUBLIC_KEY` + `QR_HOOKS_DATABASE`) yoksa 503 `PAYMENTS_UNAVAILABLE`.

```json
{
  "scope": "OWN",
  "amountMinor": 10000
}
```

- `scope`: `OWN` (kendi turları), `TABLE` (masanın tamamı) veya `ROUND` (tek tur; `roundId` zorunlu, `AWAITING_PAYMENT` ön ödemeli tur yalnız `ROUND` kapsamıyla ve tam tutarla ödenir; diğer kapsamlarda `roundId` gönderilmez).
- `amountMinor`: isteğe bağlı tam sayı (≥ 1); verilmezse kapsamın ayrılabilir tamamı alınır.
- `exact` (G3): `true` ise `amountMinor` zorunludur (yoksa 400) ve kapsamın şu an ödenebilecek tamamına eşit olmalıdır; değilse 409 `AMOUNT_CHANGED` ve hiçbir şey yazılmaz. Vitrin düğmede gösterdiği tutarı her zaman gönderir: "yalnız benimkiler" `{ scope: "OWN", amountMinor: ownAvailableMinor, exact: true }`, masanın tamamı `{ scope: "TABLE", amountMinor: tableAvailableMinor, exact: true }`, ön ödemeli tur `{ scope: "ROUND", roundId, amountMinor: availableMinor, exact: true }`, girilen tutar `{ scope: "TABLE", amountMinor }` (aralık dışında 422 `AMOUNT_OUT_OF_RANGE`). `AMOUNT_CHANGED`, `AMOUNT_OUT_OF_RANGE` ya da `NOTHING_DUE` alan istemci hesabı yeniden okur ve misafire yeniden sorar; kendiliğinden başka tutarla ödemez.
- **Alıcı bilgisi (`buyer`, `buyerConsent`):** yalnız `GET /bill` yanıtındaki `buyerFields` boş değilse gönderilir; tam olarak `buyerFields` alanlarını ve `buyerConsent: true` taşır. Fazla alan, bilinmeyen alan (mühürlü veri dahil) veya `buyerFields` boşken `buyer` göndermek 400 `INVALID_REQUEST` alır; zorunlu alan veya onay eksikse 422 `BUYER_DATA_REQUIRED`. API veriyi açık anahtarla (`purpose: 'buyer'`, `tenantId`, `requestKey`) kendisi mühürler; alıcı değerleri günlükte veya hata gövdesinde yer almaz.
- **Ön ödeme (`ONLINE`):** `POST /v1/q/{token}/orders` yanıtı `id` ve `state: "AWAITING_PAYMENT"` döndürür; istemci hemen `{ "scope": "ROUND", "roundId": order.id }` ile ödemeyi başlatır.

```json
{
  "id": "…",
  "version": 1,
  "state": "CREATED",
  "scope": "OWN",
  "roundId": null,
  "amountMinor": 10000,
  "currency": "TRY",
  "createdAt": "2026-12-14T15:00:00.000Z",
  "expiresAt": "2026-12-14T15:15:00.000Z",
  "returnCode": "…(43 base64url)…",
  "redirect": null,
  "cancelRequested": false
}
```

### `GET /v1/q/{token}/payments/{id}` ve yoklama

Ziyaretin ödemesini döndürür (`ETag` + `If-None-Match` → `304`). Başka ziyaretin veya bilinmeyen kimlik 404 `NOT_FOUND`. Görünürlük **ziyaret** düzeyindedir, vazgeçme ise yalnız başlatana açıktır (aşağıda, karar 57): aynı ziyaretin başka oturumu kimliği bilirse ödemeyi okuyabilir, ama kimlik ona hiçbir yanıtta verilmez (`GET /bill` içindeki `payments[]` yalnız oturumun kendi ödemeleridir; kimlik tahmin edilemez UUID'dir). Bu, tahsilat.md "Misafir yalnız kendi ziyaretinin ödemelerini görür" ve `guest_payment` sözleşmesiyle aynıdır; karar 50 kalem düzeyindeki gizliliği korur, ödeme kalem taşımaz. `redirect` yalnız `state === "PENDING"` iken doludur; `CREATED` yanıtını alan istemci `If-None-Match` ile yoklar (1, 2, 4 … en çok 10 sn) ve `state === "PENDING"` + `redirect` geldiğinde yönlendirir.

### `POST /v1/q/{token}/payments/{id}/cancel`

Yalnız ödemeyi başlatan oturum vazgeçebilir (aynı masanın başka misafiri dahil başkası 404 `NOT_FOUND`). `CREATED` hemen `CANCELLED` olur (ön ödemeli tur `PAYMENT_CANCELLED` ile reddedilir); `PENDING` iken `cancelRequested: true` döner ve ödeme hizmeti sağlayıcıya sorarak sonlandırır.

### Dönüş uçları: `GET /v1/pay/{returnCode}` ve `POST /v1/pay/{returnCode}`

Dönüş adresinde QR anahtarı bulunmaz (`/v1/pay/{returnCode}`); istemci adresi başına hız sınırından (`guestPerClient`, adres bilinmiyorsa ortak `unresolved` kovası) geçer. İstek günlüğü yalnız `/v1/pay/:returnCode` kalıbını yazar.

- **`GET /v1/pay/{returnCode}`:** biçimi yanlış kod (`^[A-Za-z0-9_-]{43}$` değil) veritabanına gitmeden 400 `INVALID_REQUEST` alır.
  - **Oturumla:** `Authorization: Bearer <oturum>` ve cihaz deposundaki nokta anahtarı (`X-QR-Token: <qrToken>`, URL'de değil) ile. Hemen `ledger.guest_check_payment` çalıştırır (sağlayıcı bildirimi hiç gelmediyse ödeme hizmetini uyandırıp sağlayıcıya sordurur, 30 sn'de en çok bir kez). Yalnız `{ id, version, state, amountMinor, currency, createdAt, expiresAt, cancelRequested }` döndürür; oturumun ziyaretinde olmayan her kod 404 `NOT_FOUND`. Başlıklardan yalnız biri gelirse 401 `SESSION_REQUIRED`.
  - **Oturumsuz** (iki başlık da yok; başka tarayıcı, silinmiş oturum): `ledger.payment_by_return` ile yalnız `{ state, amountMinor, currency, expiresAt, version }`; ödemeyi, işletmeyi veya misafiri tanıtan alan yoktur. Yalnız son 24 saatte oluşturulmuş ödemeler bulunur; bilinmeyen, eski ve başka işletmenin kodu aynı 404 `NOT_FOUND` yanıtını alır. `PENDING` ödemede oturumlu yol gibi "şimdi sor" işini yapar. Vitrin bu durumda yalnız durumu ve "masadaki QR'ı yeniden okutun" yönlendirmesini gösterir.
  - İkisi de güçlü `ETag` döndürür (`If-None-Match` → `304`, `Cache-Control: no-store`); QR anahtarı veya `redirect` içermez. Dönüş sayfası 1, 2, 4 … en çok 10 sn arayla yoklar.
- **`POST /v1/pay/{returnCode}`:** sağlayıcı tarayıcıyı form POST ile döndürdüğünde gövdeyi okumadan yok sayar ve `303 See Other` ile `Location: {QR_PAYMENTS_RETURN_BASE}/odeme/{returnCode}` yanıtı verir (`Host` başlığı hiç okunmaz). `QR_PAYMENTS_RETURN_BASE` ayarlı değilse 503 `PAYMENTS_UNAVAILABLE`.

## Yönetim API’si: çevrimiçi tahsilat, iade ve gün sonu (G2b)

Tüm uçlar `/v1/admin/` önek koruması altındadır (`Cache-Control: no-store`, yazmalarda `Origin` ve `X-QR-Panel: 1`). İmleçli listeler `{ items, nextCursor }` döndürür (`limit` 1–100, varsayılan 50; en yeniden eskiye).

| Yöntem | Yol                                      | İzin                 | Davranış                                                                                                                                                                                                                |
| ------ | ---------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/v1/admin/payment-account`              | `payments.configure` | Etkin hesap (`account`, varsa `ETag`) ve geçmiş (`history`); `status`, `usable`, `blockedReason`; `hookUrl`: bildirim adresi (`{QR_PAYMENTS_HOOK_BASE}/v1/hooks/payments/{id}`), ayar yoksa `null`. Kimlik bilgisi yok. |
| PUT    | `/v1/admin/payment-account`              | `payments.configure` | `{ provider, mode, credential }` → 200 `Account` + `ETag`. Etkin hesap varken `If-Match` zorunlu (bkz. aşağı).                                                                                                          |
| POST   | `/v1/admin/payment-account/disable`      | `payments.configure` | Etkin hesabı kapatır (`If-Match` zorunlu) → 200 `Account` + `ETag`.                                                                                                                                                     |
| GET    | `/v1/admin/branches/{id}/payments`       | `payments.read`      | Şubenin ödemeleri (`?day=YYYY-MM-DD&visitId=&limit=&cursor=&state=`). Bilinmeyen/yabancı şube 404.                                                                                                                      |
| GET    | `/v1/admin/payments/{id}`                | `payments.read`      | Ödeme ayrıntısı (`holds`, `shares`, `refunds`, `refundedMinor`, `refundingMinor`, G3 ekleri aşağıda) + `ETag`.                                                                                                          |
| POST   | `/v1/admin/payments/{id}/refunds`        | `payments.refund`    | `{ amountMinor, reason }` (`If-Match`, zorunlu `Idempotency-Key`) → 201 `Refund` + `ETag`.                                                                                                                              |
| POST   | `/v1/admin/rounds/{id}/manual-refund`    | `payments.refund`    | `{ method, amountMinor, reason, reference? }` (`If-Match`, zorunlu `Idempotency-Key`) → 201 `Refund` + `ETag`.                                                                                                          |
| POST   | `/v1/admin/refunds/{id}/resolve`         | `payments.refund`    | `UNKNOWN` iadeyi elle kapatır: `{ outcome: "SUCCEEDED" \| "FAILED", reason }` (`If-Match`) → 200 `Refund` + `ETag`.                                                                                                     |
| GET    | `/v1/admin/branches/{id}/refunds`        | `payments.read`      | Şubenin iadeleri (`?day=YYYY-MM-DD&limit=&cursor=`). Bilinmeyen/yabancı şube 404.                                                                                                                                       |
| GET    | `/v1/admin/branches/{id}/day-report`     | `payments.read`      | `?day=YYYY-MM-DD[&locale=tr\|en]` → JSON (veya `Accept: text/csv` ile CSV). Bilinmeyen/yabancı şube 404.                                                                                                                |
| GET    | `/v1/admin/branches/{id}/day-report.csv` | `payments.read`      | `?day=YYYY-MM-DD[&locale=tr\|en]` → CSV dışa aktarımı.                                                                                                                                                                  |
| GET    | `/v1/admin/findings`                     | `payments.read`      | İşletmenin mutabakat bulguları (`?limit=&cursor=&paymentId=&branchId=&day=` ya da `?level=account&limit=&cursor=`).                                                                                                     |

### Ödeme hesabı (`PUT /v1/admin/payment-account`)

- `SIMULATOR` için `mode` yalnız `TEST` olabilir; `credential` `{ merchantId: "sim_…", secret: "…(43)", buyerFields?: [...] }` biçimindedir. `IYZICO` için yalnız `TEST` kabul edilir ve `credential` sandbox anahtarları taşımalıdır (sandbox olmayan anahtar 400 `INVALID_REQUEST`); platform anahtarı `payments.iyzicoEnabled` kapalıysa 409 `PROVIDER_DISABLED`. `IYZICO` `LIVE` ve `PAYTR` her zaman 409 `PROVIDER_DISABLED` ile reddedilir; `payments.simulatorEnabled` kapalıysa 409 `SIMULATOR_DISABLED`.
- API `credentialVersion` değerini işletmenin o sağlayıcı ve kipteki en yüksek sürümünün bir fazlası olarak hesaplar, `requiredBuyerFields` ile zorunlu alıcı alanlarını çıkarır, `seal(publicKey, …, { purpose: 'credential', tenantId, provider, mode, credentialVersion })` ile mühürler ve `credentialFingerprint` ile parmak izini üretir.
- Etkin hesap varken yazma onun sürümünü `If-Match` ile verir: yoksa 428 `PRECONDITION_REQUIRED`, eskiyse 412 `VERSION_MISMATCH`. Hesap yokken `If-Match` gönderilirse 412. Aynı anda gelen iki yazmadan kimlik bilgisi sürümünü kaybeden 409 `TRY_AGAIN` (`Retry-After: 1`) alır; istemci hesabı yeniden okuyup tekrarlar.
- `usable: false`, `blockedReason: "UNUSABLE"` yalnız en son `ACCOUNT_UNUSABLE` bulgusu (`unusableAt`) hesabın son kimlik bilgisi değişiminden (`updatedAt`) yeniyse görünür; kimlik bilgisi yenilenince hesap yeniden kullanılabilir sayılır.
- API'de `QR_PAYMENTS_PUBLIC_KEY` yoksa 503 `PAYMENTS_UNAVAILABLE`. Doğrulama hataları yalnız alan adı ve sabit neden döndürür; gizli anahtar hiçbir yanıtta veya günlükte görünmez.

### Ödeme listesi süzgeci

`GET /v1/admin/branches/{id}/payments?state=…`: durum süzgeci, tekrarlanan (`state=CREATED&state=PENDING`) ya da virgülle ayrılmış (`state=CREATED,PENDING`) biçimde; yalnız `CREATED`, `PENDING`, `CAPTURED`, `FAILED`, `EXPIRED`, `CANCELLED` (büyük harf). Bilinmeyen ya da boş değer 400 `INVALID_REQUEST`. İmleç süzgeçle sayfalanır; sonraki sayfalar aynı `state` ile istenir.

### Ekranların okuduğu alanlar (G3)

Ekranlar iş kuralını yeniden hesaplamaz; şu alanları gösterir:

- **Ödeme JSON'u** (liste ve ayrıntı): `inProgress`: ödeme `CREATED`/`PENDING` ve bekleme sınırı içinde (bitiş + 5 dk). Ziyaretin "ödeme sürüyor" rozeti bundandır.
- **Ödeme listesi:** `visitId` süzgeci (yalnız o ziyaretin ödemeleri; gün verilmedikçe bütün günler). `day` verilmezse şubenin şimdiki iş günü. Yanıt `{ items, nextCursor, seq, currentBusinessDay, day }`: `seq` aynı anlık görüntüdeki akış konumudur (ayrı akış okuması yok), `day` uygulanan gündür (yoksa `null`).
- **Ödeme ayrıntısı:** `pointLabel`; `refundableMinor` ve `refundParts[]` (`{ roundId | null, amountMinor }`, önce dağıtılmamış kısım): iade isteğinin kabul ettiği sınırın kendisi (aynı SQL işlevi); `refundBlocked` (`NOT_CAPTURED`, `ACCOUNT_UNAVAILABLE`, `REFUND_IN_PROGRESS` ya da `null`); `findings[]` (ödemenin bütün bulguları).
- **Bulgular:** `paymentId`, `branchId` (bulgunun ödemesinin ya da iadesinin şubesi), `day` (bulgunun iş günü) süzgeçleri; öğelerde `branchId`. Yalnız hesapla ilgili bulgular (`ACCOUNT_UNUSABLE`, `HOOK_BACKLOG`, `INVALID_EVENTS`, `RECONCILIATION_GAP`, bizde kaydı olmayan `MISSING_LOCAL` / `PROVIDER_PENDING_STALE`) şube süzgecinde görünmez.
  - Ödeme ya da iade anan bulgunun iş günü veritabanında iadenin, yoksa ödemenin iş günüdür (ödeme hizmeti gün yazmaz). Günü olmayan bulgu `branchId` + `day` süzgecinde `createdAt` anının şubenin saat dilimindeki iş gününe sayılır.
  - `level=account`: yalnız şubesi olmayan bulgular, bütün günler, en yeniden (gün sonu ekranının "ödeme hesabının bulguları" bölümü). `paymentId`, `branchId` ya da `day` ile birlikte ve `account` dışındaki değer 400 `INVALID_REQUEST`.
  - Öğelerde `refundState`: bulgunun iadesinin şimdiki durumu (yoksa `null`). Bulgular değişmez; `REFUND_UNRESOLVED`, iadesi `UNKNOWN` değilse kapanmış gösterilir ve çözüm düğmesi çıkmaz.
- **Gün sonu:** `day` verilmezse şubenin şimdiki iş günü; yanıtta `currentBusinessDay`.
- **Şube** (`GET /v1/admin/branches`, `/branches/{id}`): `currentBusinessDay`. Şubenin para birimi değişikliği (`PATCH /v1/admin/branches/{id}`) yalnızca süren iş varken reddedilir (karar 66): açık ziyaret varken 409 `CURRENCY_LOCKED`, sonlanmamış ödeme (`CREATED`/`PENDING`), sonlanmamış iade (`REQUESTED`/`SENDING`/`UNKNOWN`) veya serbest bırakılmamış ayırma varken 409 `CURRENCY_UNSETTLED`. Kapalı ziyaretlerdeki ödenmemiş borç, iade borcu ve bitmiş ödemelerin dağıtılmamış bakiyesi değişikliği engellemez; bu kayıtlara sonradan yapılan elle tahsilat ve iadeler özgün tarihsel para birimlerini korur.
- **Açık adisyonlar ve ziyaret ayrıntısı** (`GET /v1/admin/branches/{id}/visits`, `GET /v1/admin/visits/{id}`): açık adisyon listesindeki her ziyarette ve ziyaret ayrıntısında ziyaret düzeyinde tarihsel `currency` (ilk turunun para birimi, tur yoksa şube birimi; karar 62); ayrıntıda ayrıca ziyaret ve tur düzeyinde `refundDebtMinor` (iade borcu, `max(−due, 0)`, elle iadenin üst sınırı).
- **Ayarlar** (`GET`/`PUT /v1/admin/settings/{scope}/{id}`): `effective.payment` içinde `online`, `minAmountMinor`, `timeoutMinutes`: düğümün zincirinin çözümü (nokta için veritabanının kullandığı `ledger_point_payment` ile aynı; bir şema testi ikisini karşılaştırır).

### İade isteklerinin tekrarı

`POST /v1/admin/payments/{id}/refunds` ve `POST /v1/admin/rounds/{id}/manual-refund` `Idempotency-Key` (UUID) ister: yoksa ya da UUID değilse 400 `INVALID_REQUEST` (`fields: [{ field: "Idempotency-Key", reason: "required" | "must be a UUID" }]`) ve hiçbir şey yazılmaz; yanıtı kaybolan bir istek böylece ikinci iade olamaz. Aynı `Idempotency-Key` ve aynı gövdeyle tekrarlanırsa kaydedilen iade (`ledger.refund_detail`) döner (201); ilk istek henüz sürerken gelen tekrar 409 `IN_PROGRESS` (`Retry-After: 1`), başka gövdeyle gelen 409 `REQUEST_KEY_REUSED` alır.

### Gün sonu raporu ve CSV biçimi

`GET /v1/admin/branches/{id}/day-report?day=YYYY-MM-DD` JSON gövdesi: `branchId`, `businessDay`, `currentBusinessDay`, `settlements[]`, `payable[]`, `refundDebt[]`, `captures[]`, `refunds[]`, `failedRefunds[]`, `pendingPayments[]`, `pendingRefunds[]`, `stuckRefunds[]`, `unallocated[]`. Üst düzeyde tek şube para birimi yoktur; her parasal kalem kendi kayıtlı para birimine göre gruplanır (`pendingRefunds` ayrıca `state` alanıyla `REQUESTED`/`SENDING`/`UNKNOWN` ayrımını korur; karar 64). Tahsilatlar 05:00 iş günü sınırına göre gruplanır.

`Accept: text/csv` başlığıyla veya `/v1/admin/branches/{id}/day-report.csv?day=YYYY-MM-DD` yolundan istenen CSV:

- `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="day-report-<şube>-YYYY-MM-DD.csv"`; `<şube>` şube adının küçük harf ASCII kısaltmasıdır (Türkçe harfler çevrilir, diğerleri `-`, en çok 40 karakter, boş kalırsa `branch`).
- UTF-8 BOM (`\uFEFF`) ile başlar, satır sonu `\r\n`.
- `?locale=tr` (varsayılan): alan ayracı noktalı virgül (`;`), ondalık ayracı virgül. `?locale=en`: alan ayracı virgül (`,`), ondalık ayracı nokta. Başka değer 400.
- Sütunlar: `section;key;source;method;currency;count;amount;note` (en: virgülle). `META` bölümü yalnızca `META;branch` ve `META;businessDay` satırlarını içerir; şube para birimi `META` satırından kaldırılmıştır, çünkü her parasal satır kendi kayıtlı `currency` sütununu taşır. Her para birimi ayrı satırdır (`REFUND;completed`, `REFUND;failed`, `PENDING;refunds_requested`, `PENDING;refunds_sending`, `PENDING;refunds_unknown` dahil); `CAPTURES;requested` satırındaki `count` (`requestedCount`) yalnızca tahsil para birimiyle aynı para biriminde istenen ödemeleri sayarak `requestedMinor` ile aynı kümeyi kapsar.
- Tutarlar metin değil sayıdır: `@qr/domain` `CURRENCY_MINOR_DIGITS` basamak sayısıyla kayan nokta yuvarlaması olmadan yazılır (ör. `TRY` için `18050` → tr `180,50`, en `180.50`; eksi tutar `-120,00` olarak sayı kalır).
- Formül enjeksiyonu koruması yalnız metin hücrelerine uygulanır: `=`, `+`, `-`, `@`, sekme veya CR ile başlayan metnin başına tek tırnak (`'`) eklenir; alan ayracı, `"`, CR veya LF içeren hücreler çift tırnak içine alınır.
