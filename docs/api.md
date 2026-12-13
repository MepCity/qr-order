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

Aynı sipariş için bağlantı kesilirse aynı anahtarı ve gövdeyi kullanın. Ayrı bir sipariş turu için yeni UUID oluşturun. Aynı anahtar ve değişen içerik 409 döndürür. Eski siparişin tutarı fiyat değişse bile korunur.

Her satırda adet 1–20, turda 1–40 satır, not başına en çok 300 Unicode kod noktası kabul edilir. TRY tutarları kuruştur. `expectedUnitMinor` müşterinin gördüğü fiyatı bildirir. Toplam, sunucudaki fiyattan hesaplanır.

| HTTP | İşlem                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------ |
| 400  | Alan, tip, anahtar veya miktarı düzeltin.                                                                          |
| 401  | Oturum yok, süre dolmuş veya konum değişmiş. Eski siparişi otomatik tekrarlamayın.                                 |
| 404  | Konum veya oturuma ait sipariş bulunamadı.                                                                         |
| 409  | Fiyat, stok ya da kural değiştiğinde menüyü yenileyin ve tekrar onay isteyin. Kapalı masa için personele başvurun. |
| 500  | Durum belirsizse aynı istek anahtarıyla yeniden deneyin.                                                           |

`AWAITING_STAFF` personel, `AWAITING_PAYMENT` ödeme, `AWAITING_ROOM_APPROVAL` konaklama onayı bekler. `ROUND_SUBMITTED` olayını ileride bir çalışan süreç işleyecek. Bu olay üretim izni değildir.
