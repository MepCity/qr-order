# Misafir API’si • v1

Tüm yollar `/v1/points/{code}` altındadır. İstek gövdesi JSON’dur. İşletme kimliği ve ödeme durumu istemciden kabul edilmez.

| Yöntem | Yol          | Davranış                                                                        |
| ------ | ------------ | ------------------------------------------------------------------------------- |
| GET    | /menu        | Güncel ürün, fiyat, satış durumu, kanal ve ödeme seçenekleri                    |
| POST   | /sessions    | Açık ziyaret için 4 saatlik misafir anahtarı. Ziyaret daha erken kapanabilir.   |
| POST   | /orders      | Geçerli oturum ve istek anahtarıyla tur oluşturur. Tekrarı aynı kaydı döndürür. |
| GET    | /orders/{id} | Sadece isteği veren oturumun kendi turu                                         |

Web istemcisi aynı kökenden `/api/v1/points/{code}` yoluyla erişir. Menü yanıtındaki `brand` görsel kimliği belirler. Tanınmayan markalarda genel görünüm kullanılır. `available=false` olan ürünler listelenebilir ancak sipariş edilemez.

## Yerel deneme

`pnpm demo` açıkken ikinci terminalde çalıştırın. Gerçek müşteri, banka veya otel verisi girmeyin.

```sh
url=http://127.0.0.1:3180/v1/points/salon-12
token=$(curl -fsS -X POST "$url/sessions" | node -p 'JSON.parse(require("node:fs").readFileSync(0,"utf8")).token')
key=$(node -p 'crypto.randomUUID()')
curl -fsS "$url/orders" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $token" -H "Idempotency-Key: $key" \
  -d '{"payment":"PAY_LATER","policyVersion":1,"note":"Birlikte gelsin","items":[{"productId":"iced-latte","expectedUnitMinor":18000,"quantity":1,"note":"Az buzlu"}]}'
```

Aynı sipariş için bağlantı kesilirse aynı anahtarı ve gövdeyi kullanın. Ayrı bir sipariş turu için yeni UUID oluşturun. Aynı anahtar ve değişen içerik 409 `REQUEST_KEY_REUSED` döndürür. İçerik karşılaştırması alan sırasından ve notlardaki boşluk ile satır sonu farkından etkilenmez. Aynı anahtarla gönderilen ilk istek henüz sürüyorsa sunucu beklemez, 409 `IN_PROGRESS` ve `Retry-After: 1` döner. İstemci kısa bir süre sonra aynı anahtar ve gövdeyle yeniden dener. Eski siparişin tutarı fiyat değişse bile korunur.

Her satırda adet 1–20, turda 1–40 satır, not başına en çok 300 Unicode kod noktası kabul edilir. Aynı ürün sepette birden çok satırda yer alabilir, her satır ayrı saklanır. Notlar NFC biçimine getirilir, `\r\n` `\n` olur, baştaki ve sondaki boşluk silinir. NUL karakteri reddedilir. TRY tutarları kuruştur, birim fiyat en az 1 kuruştur. `expectedUnitMinor` müşterinin gördüğü fiyatı bildirir. Toplam, sunucudaki fiyattan hesaplanır.

## Hatalar

Her hata aynı gövdeyle döner: `{ "statusCode": 409, "message": "PRICE_CHANGED", "details": { … } }`. `message` sabit bir koddur, metin değildir. `details` yalnız ürün hatalarında bulunur. Beklenmeyen hatalar ayrıntı vermez.

| HTTP | `message`                                       | İşlem                                                                                                    |
| ---- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`, `INVALID_JSON`               | Alan, tip, istek anahtarı, adet veya satır sayısını düzeltin. JSON dışı gövde de `INVALID_REQUEST` olur. |
| 401  | `SESSION_REQUIRED`, `SESSION_INVALID`           | Oturum yok, süre dolmuş veya konum değişmiş. Eski siparişi otomatik tekrarlamayın.                       |
| 404  | `UNKNOWN_POINT`, `ORDER_NOT_FOUND`, `NOT_FOUND` | Konum, oturuma ait sipariş veya yol bulunamadı.                                                          |
| 409  | `PRICE_CHANGED`, `ITEM_UNAVAILABLE`             | `details.items` içindeki ürünleri gösterin, menüyü yenileyin ve tekrar onay isteyin.                     |
| 409  | `POLICY_CHANGED`, `METHOD_UNAVAILABLE`          | Menüyü yenileyin, ödeme yöntemini yeniden seçtirin.                                                      |
| 409  | `POINT_CLOSED`                                  | Masa kapalı. Personele başvurun.                                                                         |
| 409  | `REQUEST_KEY_REUSED`                            | Anahtar başka içerikle kullanılmış. Yeni sipariş için yeni anahtar üretin.                               |
| 409  | `IN_PROGRESS`                                   | Aynı anahtarla ilk istek sürüyor. `Retry-After` sonrası aynı anahtar ve gövdeyle yeniden deneyin.        |
| 413  | `PAYLOAD_TOO_LARGE`                             | Gövde 64 KB sınırını aşıyor.                                                                             |
| 415  | `UNSUPPORTED_MEDIA_TYPE`                        | Gövde UTF-8 kodlu JSON olmalı.                                                                           |
| 422  | `TOTAL_LIMIT`                                   | Tur toplamı üst sınırı aşıyor. Sepeti bölün.                                                             |
| 500  | `INTERNAL`                                      | Durum belirsizse aynı istek anahtarıyla yeniden deneyin.                                                 |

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

`reason` değeri `PRICE_CHANGED` veya `ITEM_UNAVAILABLE` olur. `currentUnitMinor` yalnız `PRICE_CHANGED` satırında bulunur. Bir ürün bile satışta değilse üst düzey `message` `ITEM_UNAVAILABLE`, aksi halde `PRICE_CHANGED` olur. Katalogda olmayan ürün `ITEM_UNAVAILABLE` sayılır.

## İşletim

| Yöntem | Yol      | Davranış                                                     |
| ------ | -------- | ------------------------------------------------------------ |
| GET    | /healthz | Süreç ayakta: 200 `{ "status": "ok" }`. Veritabanına bakmaz. |
| GET    | /readyz  | Veritabanı sorgu kabul ediyor: 200, değilse 503 `NOT_READY`. |

Bu yollar `/v1` dışındadır ve misafir sözleşmesine dahil değildir. Her yanıt `X-Request-Id` başlığı taşır. İstekte gelen değer `[A-Za-z0-9][A-Za-z0-9._-]{0,63}` kalıbına uyuyorsa aynen döner, uymuyorsa sunucu yeni bir UUID üretir. Sunucu her istek için bu kimliği içeren tek satırlık JSON kayıt yazar. Sorun bildirirken bu kimliği iletin.

`AWAITING_STAFF` personel, `AWAITING_PAYMENT` ödeme, `AWAITING_ROOM_APPROVAL` konaklama onayı bekler. `ROUND_SUBMITTED` olayını ileride bir çalışan süreç işleyecek. Bu olay üretim izni değildir.
