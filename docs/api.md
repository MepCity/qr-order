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

- `AUTO` (kafe masası): açık ziyaret yoksa ilk `POST /sessions` bir ziyaret açar. Aynı anda okutan telefonlar aynı ziyarete katılır. Ziyaret son hareketten `visit.idleMinutes` dakika sonra kapanır; hareket, oturum açılması veya tur verilmesidir. Menü okumak hareket sayılmaz. Kapanış süresi ziyaret açılırken ayardan kopyalanır.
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
    "visit": { "mode": "AUTO" },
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
- Sipariş kapalıyken menü yine okunur: `ordering` `{ "open": false, "reason": "…" }` olur ve `payment.methods` boş gelir. Nedenler: `ORDERING_DISABLED` (herhangi bir düzeyde kapatılmış), `NO_PAYMENT_METHOD`, `TIME_ZONE_INVALID` (şubenin kayıtlı saat dilimi tanınmıyor; sunucu hata kaydı yazar), `OUTSIDE_SERVICE_HOURS` (şube saat diliminde), `NO_MENU`, `SETTINGS_INVALID` (kayıtlı bir ayar belgesi doğrulanamıyor), `POINT_CLOSED` (`STAFF`/`STAY` noktasında açık ziyaret yok; `AUTO` nokta bu nedenle kapanmaz).
- Arşivlenmiş menü, bölüm, ürün ve menü kalemleri listelenmez ve sipariş edilemez (`ITEM_UNAVAILABLE`).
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

Aynı sipariş için bağlantı kesilirse aynı anahtarı ve gövdeyi kullanın. Ziyaret bu arada kapanmış olsa da, oturum anahtarı süresi dolmadıkça aynı anahtar ve gövdeyle tekrar saklı fişi 201 ile döndürür; yeni sipariş ve `GET /orders/{id}` ise 401 `SESSION_INVALID` alır. Ayrı bir sipariş turu için yeni UUID oluşturun. Aynı anahtar ve değişen içerik 409 `REQUEST_KEY_REUSED` döndürür. İçerik karşılaştırması alan sırasından ve notlardaki boşluk ile satır sonu farkından etkilenmez. Aynı anahtarla gönderilen ilk istek henüz sürüyorsa sunucu beklemez, 409 `IN_PROGRESS` ve `Retry-After: 1` döner. Eski siparişin tutarı fiyat veya ayar değişse bile korunur.

Her satırda adet 1–20, turda 1–40 satır, not başına en çok 300 Unicode kod noktası kabul edilir. Aynı ürün sepette birden çok satırda yer alabilir, her satır ayrı saklanır. Notlar NFC biçimine getirilir, `\r\n` `\n` olur, baştaki ve sondaki boşluk silinir. NUL karakteri reddedilir. Tutarlar para biriminin küçük birimindedir (TRY için kuruş), birim fiyat en az 1’dir. `expectedUnitMinor` müşterinin gördüğü fiyatı bildirir. Toplam, noktaya bağlı menüdeki sunucu fiyatından hesaplanır. Her satır, şubenin varsayılan dilindeki adı, birim fiyatı ve vergi oranını (`tax_rate_bp`) saklar. Tur sunucuda para birimini, şube, alan, nokta ve o anki nokta etiketini, fiyatlandıran menüyü, uygulanan çözülmüş ayarları ve sürümünü saklar; bunlar fişte gösterilmez.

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
      "unitMinor": 18000,
      "note": "Az buzlu"
    }
  ]
}
```

## Hatalar

Her hata aynı gövdeyle döner: `{ "statusCode": 409, "message": "PRICE_CHANGED", "details": { … } }`. `message` sabit bir koddur, metin değildir. `details` yalnız ürün hatalarında (`items`) ve kapalı siparişte (`reason`) bulunur. `IN_PROGRESS` ve `RATE_LIMITED` ayrıca `Retry-After` başlığı taşır. Beklenmeyen hatalar ayrıntı vermez.

| HTTP | `message`                                       | İşlem                                                                                                |
| ---- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 400  | `INVALID_REQUEST`, `INVALID_JSON`               | Alan, tip, istek anahtarı, adet, satır sayısı veya `locale` biçimini düzeltin.                       |
| 401  | `SESSION_REQUIRED`, `SESSION_INVALID`           | Oturum yok, süre dolmuş, ziyaret kapanmış veya konum değişmiş. Eski siparişi otomatik tekrarlamayın. |
| 404  | `UNKNOWN_POINT`, `ORDER_NOT_FOUND`, `NOT_FOUND` | Anahtar, oturuma ait sipariş veya yol bulunamadı.                                                    |
| 409  | `PRICE_CHANGED`, `ITEM_UNAVAILABLE`             | `details.items` içindeki ürünleri gösterin, menüyü yenileyin ve tekrar onay isteyin.                 |
| 409  | `POLICY_CHANGED`, `METHOD_UNAVAILABLE`          | Menüyü yenileyin, ödeme yöntemini yeniden seçtirin.                                                  |
| 409  | `ORDERING_CLOSED`                               | Sipariş kapalı; neden `details.reason` içinde (menü yanıtıyla aynı kodlar).                          |
| 409  | `POINT_CLOSED`                                  | `STAFF`/`STAY` noktasında açık ziyaret yok. Personele başvurun.                                      |
| 409  | `REQUEST_KEY_REUSED`                            | Anahtar başka içerikle kullanılmış. Yeni sipariş için yeni anahtar üretin.                           |
| 409  | `IN_PROGRESS`                                   | Aynı anahtarla ilk istek sürüyor. `Retry-After` sonrası aynı anahtar ve gövdeyle yeniden deneyin.    |
| 413  | `PAYLOAD_TOO_LARGE`                             | Gövde 64 KB sınırını aşıyor.                                                                         |
| 415  | `UNSUPPORTED_MEDIA_TYPE`                        | Gövde UTF-8 kodlu JSON olmalı.                                                                       |
| 422  | `TOTAL_LIMIT`                                   | Tur toplamı üst sınırı aşıyor. Sepeti bölün.                                                         |
| 422  | `SPEND_LIMIT`                                   | Ziyaretin toplam harcama limiti aşılıyor (`settings.ordering.spendLimitMinor`).                      |
| 422  | `NOTES_DISABLED`                                | Bu noktada not kabul edilmiyor (`settings.ordering.notes=false`). Notları kaldırın.                  |
| 429  | `RATE_LIMITED`                                  | Hız sınırı aşıldı. `Retry-After` saniye bekleyin; otomatik tekrar sınırlı tutulmalı.                 |
| 500  | `INTERNAL`                                      | Durum belirsizse aynı istek anahtarıyla yeniden deneyin.                                             |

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

`AWAITING_STAFF` personel, `AWAITING_PAYMENT` ödeme, `AWAITING_ROOM_APPROVAL` konaklama onayı bekler; başlangıç durumu ödeme yönteminden çıkar. Her tur için veritabanı aynı işlemde `outbox` tablosuna bir `ROUND_SUBMITTED` olayı yazar (`roundId`, `visitId`, `pointId`, `totalMinor`, `state`); API bu tabloya yazamaz. Olayı ileride bir çalışan süreç işleyecek. Bu olay üretim izni değildir.
