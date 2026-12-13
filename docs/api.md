# Misafir API’si • v1

Tüm yollar `/v1/q/{anahtar}` altındadır. `{anahtar}` basılı QR’daki 128 bitlik rastgele değerdir: base64url, 22 karakter. Sunucu yalnız SHA-256 özetini saklar. İstek gövdesi JSON’dur. İşletme kimliği ve ödeme durumu istemciden kabul edilmez.

| Yöntem | Yol          | Davranış                                                                                         |
| ------ | ------------ | ------------------------------------------------------------------------------------------------ |
| GET    | /menu        | Bağlı menü, fiyatlar, satış durumu, siparişin açık olup olmadığı ve çözülmüş ayarlar             |
| POST   | /sessions    | Sipariş açıksa ve açık ziyaret varsa 4 saatlik misafir anahtarı. Ziyaret daha erken kapanabilir. |
| POST   | /orders      | Geçerli oturum ve istek anahtarıyla tur oluşturur. Tekrarı aynı kaydı döndürür.                  |
| GET    | /orders/{id} | Sadece isteği veren oturumun kendi turu                                                          |

Bilinmeyen, biçimsiz ve iptal edilmiş anahtar aynı yanıtı alır: 404 `UNKNOWN_POINT`. Bir servis noktasının birden çok etkin anahtarı olabilir (yeniden basım geçişi). Web istemcisi aynı kökenden `/api/v1/q/{anahtar}` yoluyla erişir, misafir sayfası `/q/{anahtar}` adresindedir. İstek kaydında anahtar yer almaz; yerine özetinin ilk 12 karakteri yazılır (`/v1/q/~3f2a…/menu`).

## Menü yanıtı

`GET /menu?locale=en` veya `Accept-Language` başlığıyla dil seçilir. Şubenin sunmadığı dilde şubenin varsayılan dili kullanılır. Bir adın seçilen dilde karşılığı yoksa varsayılan dildeki ad gelir.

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
    "service": { "callWaiter": false }
  },
  "sections": [
    {
      "id": "sicak-icecekler",
      "name": "Sıcak İçecekler",
      "items": [{ "id": "espresso", "name": "Espresso", "priceMinor": 12000, "available": true }]
    }
  ]
}
```

- Bölümler ve ürünler menüdeki sırayla gelir. `available=false` olan ürünler listelenir ancak sipariş edilemez. `brand.theme` görsel kimliği belirler; tanınmayan temada genel görünüm kullanılır.
- Sipariş kapalıyken menü yine okunur: `ordering` `{ "open": false, "reason": "…" }` olur ve `payment.methods` boş gelir. Nedenler: `ORDERING_DISABLED`, `NO_PAYMENT_METHOD`, `OUTSIDE_SERVICE_HOURS` (şube saat diliminde), `NO_MENU`, `SETTINGS_INVALID` (kayıtlı bir ayar belgesi doğrulanamıyor), `POINT_CLOSED` (açık ziyaret yok).
- `settings.version` siparişte `policyVersion` olarak geri gönderilir. Noktaya katkı veren herhangi bir ayar belgesi veya işletmenin ödeme yetenekleri değişince değişir.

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
  -d '{"payment":"PAY_LATER","policyVersion":"'$version'","note":"Birlikte gelsin","items":[{"productId":"iced-latte","expectedUnitMinor":18000,"quantity":1,"note":"Az buzlu"}]}'
```

Aynı sipariş için bağlantı kesilirse aynı anahtarı ve gövdeyi kullanın. Ayrı bir sipariş turu için yeni UUID oluşturun. Aynı anahtar ve değişen içerik 409 `REQUEST_KEY_REUSED` döndürür. İçerik karşılaştırması alan sırasından ve notlardaki boşluk ile satır sonu farkından etkilenmez. Aynı anahtarla gönderilen ilk istek henüz sürüyorsa sunucu beklemez, 409 `IN_PROGRESS` ve `Retry-After: 1` döner. Eski siparişin tutarı fiyat veya ayar değişse bile korunur.

Her satırda adet 1–20, turda 1–40 satır, not başına en çok 300 Unicode kod noktası kabul edilir. Aynı ürün sepette birden çok satırda yer alabilir, her satır ayrı saklanır. Notlar NFC biçimine getirilir, `\r\n` `\n` olur, baştaki ve sondaki boşluk silinir. NUL karakteri reddedilir. Tutarlar para biriminin küçük birimindedir (TRY için kuruş), birim fiyat en az 1’dir. `expectedUnitMinor` müşterinin gördüğü fiyatı bildirir. Toplam, noktaya bağlı menüdeki sunucu fiyatından hesaplanır. Her satır, şubenin varsayılan dilindeki adı, birim fiyatı ve vergi oranını (`tax_rate_bp`) saklar. Tur, çözülmüş ayarların kopyasını ve sürümünü `policy` içinde saklar.

## Hatalar

Her hata aynı gövdeyle döner: `{ "statusCode": 409, "message": "PRICE_CHANGED", "details": { … } }`. `message` sabit bir koddur, metin değildir. `details` yalnız ürün hatalarında (`items`) ve kapalı siparişte (`reason`) bulunur. Beklenmeyen hatalar ayrıntı vermez.

| HTTP | `message`                                       | İşlem                                                                                             |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`, `INVALID_JSON`               | Alan, tip, istek anahtarı, adet, satır sayısı veya `locale` biçimini düzeltin.                    |
| 401  | `SESSION_REQUIRED`, `SESSION_INVALID`           | Oturum yok, süre dolmuş veya konum değişmiş. Eski siparişi otomatik tekrarlamayın.                |
| 404  | `UNKNOWN_POINT`, `ORDER_NOT_FOUND`, `NOT_FOUND` | Anahtar, oturuma ait sipariş veya yol bulunamadı.                                                 |
| 409  | `PRICE_CHANGED`, `ITEM_UNAVAILABLE`             | `details.items` içindeki ürünleri gösterin, menüyü yenileyin ve tekrar onay isteyin.              |
| 409  | `POLICY_CHANGED`, `METHOD_UNAVAILABLE`          | Menüyü yenileyin, ödeme yöntemini yeniden seçtirin.                                               |
| 409  | `ORDERING_CLOSED`                               | Sipariş kapalı; neden `details.reason` içinde (menü yanıtıyla aynı kodlar).                       |
| 409  | `POINT_CLOSED`                                  | Masa kapalı (açık ziyaret yok). Personele başvurun.                                               |
| 409  | `REQUEST_KEY_REUSED`                            | Anahtar başka içerikle kullanılmış. Yeni sipariş için yeni anahtar üretin.                        |
| 409  | `IN_PROGRESS`                                   | Aynı anahtarla ilk istek sürüyor. `Retry-After` sonrası aynı anahtar ve gövdeyle yeniden deneyin. |
| 413  | `PAYLOAD_TOO_LARGE`                             | Gövde 64 KB sınırını aşıyor.                                                                      |
| 415  | `UNSUPPORTED_MEDIA_TYPE`                        | Gövde UTF-8 kodlu JSON olmalı.                                                                    |
| 422  | `TOTAL_LIMIT`                                   | Tur toplamı üst sınırı aşıyor. Sepeti bölün.                                                      |
| 422  | `SPEND_LIMIT`                                   | Ziyaretin toplam harcama limiti aşılıyor (`settings.ordering.spendLimitMinor`).                   |
| 422  | `NOTES_DISABLED`                                | Bu noktada not kabul edilmiyor (`settings.ordering.notes=false`). Notları kaldırın.               |
| 500  | `INTERNAL`                                      | Durum belirsizse aynı istek anahtarıyla yeniden deneyin.                                          |

Ürün hatalarında `details.items` sorunlu her ürünü bir kez, sepet sırasıyla listeler:

```json
{
  "statusCode": 409,
  "message": "ITEM_UNAVAILABLE",
  "details": {
    "items": [
      { "productId": "mocha", "reason": "PRICE_CHANGED", "currentUnitMinor": 20000 },
      { "productId": "cheesecake", "reason": "ITEM_UNAVAILABLE" }
    ]
  }
}
```

`reason` değeri `PRICE_CHANGED` veya `ITEM_UNAVAILABLE` olur. `currentUnitMinor` yalnız `PRICE_CHANGED` satırında bulunur. Bir ürün bile satışta değilse üst düzey `message` `ITEM_UNAVAILABLE`, aksi halde `PRICE_CHANGED` olur. Noktanın menüsünde olmayan ürün `ITEM_UNAVAILABLE` sayılır.

## İşletim

| Yöntem | Yol      | Davranış                                                     |
| ------ | -------- | ------------------------------------------------------------ |
| GET    | /healthz | Süreç ayakta: 200 `{ "status": "ok" }`. Veritabanına bakmaz. |
| GET    | /readyz  | Veritabanı sorgu kabul ediyor: 200, değilse 503 `NOT_READY`. |

Bu yollar `/v1` dışındadır ve misafir sözleşmesine dahil değildir. Her yanıt `X-Request-Id` başlığı taşır. İstekte gelen değer `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` kalıbına uyuyorsa aynen döner, uymuyorsa sunucu yeni bir UUID üretir. Sunucu her istek için bu kimliği içeren tek satırlık JSON kayıt yazar. Sorun bildirirken bu kimliği iletin.

`AWAITING_STAFF` personel, `AWAITING_PAYMENT` ödeme, `AWAITING_ROOM_APPROVAL` konaklama onayı bekler. Her tur aynı işlemde `outbox` tablosuna bir `ROUND_SUBMITTED` olayı yazar; bunu ileride bir çalışan süreç işleyecek. Bu olay üretim izni değildir.
