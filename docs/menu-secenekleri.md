# Ürün seçenekleri ve set menü tasarımı (C1)

Durum: uygulandı (`c0d78d6`). Uygulamadaki yorumlar ve sapmalar [veri-modeli.md](veri-modeli.md) ve [teknik-borc.md](teknik-borc.md) içindedir. Çeviri katmanı (C2) ve sunucuda çizim (C3) bu belgenin kapsamı dışındadır.

## Amaç

Misafir bir ürünü seçenekleriyle sipariş edebilmeli: süt türü, ek shot, pişirme derecesi, çıkarılacak malzeme. Set menüde ana ürün ve içecek seçilebilmeli. Bugün seçenek gerektiren setler örnek veride satışa kapalıdır (`BUNDLES_WITHOUT_OPTIONS`); bu iş bittiğinde açılır.

## Kavramlar

- **Seçenek grubu:** İşletme genelinde tanımlanır, birden çok ürüne bağlanabilir ("Süt seçimi", "Pişirme derecesi", "İçecek seçimi"). En az ve en çok seçim sayısı taşır. En az 1 ise zorunludur.
- **Seçenek:** Gruba aittir. Fiyat farkı sıfır veya pozitiftir; taban fiyat en ucuz bileşimdir. Bir seçenek satır başına en çok bir kez seçilir.
- **Bileşen ürün:** Seçenek isteğe bağlı olarak bir ürün kartına bağlanır. Set menü böyle kurulur: "Burger menü" ürününün "İçecek seçimi" grubundaki her seçenek bir içecek ürününe işaret eder. Bağlı ürünün istasyonu sipariş satırına kopyalanır; mutfak ve bar yönlendirmesi (E aşaması) bunu kullanır.
- **Menüye özel durum:** Seçeneğin fiyat farkı ve satışta olup olmadığı menü bazında ezilebilir. Şubeler arası fiyat farkı ve "yulaf sütü bitti" durumu böyle karşılanır.

## Şema

Dağıtım yapılmadığı için taban geçiş dosyaları yerinde düzenlenir (karar 11).

| Tablo                   | Anahtar                                          | Alanlar                                                                                                          |
| ----------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `option_groups`         | `(tenant_id, id)` kısa ad                        | `name` çok dilli, `min_select >= 0`, `max_select >= greatest(min_select, 1)`, zaman ve arşiv alanları            |
| `option_choices`        | `(tenant_id, group_id, id)`                      | `name` çok dilli, `position`, `price_delta_minor >= 0`, `product_id` (boş olabilir), `available`, zaman ve arşiv |
| `product_option_groups` | `(tenant_id, product_id, group_id)`              | `position`                                                                                                       |
| `menu_choice_overrides` | `(tenant_id, menu_id, group_id, choice_id)`      | `price_delta_minor` (boş: ezme yok), `available` (boş: ezme yok)                                                 |
| `line_selections`       | `(tenant_id, round_id, line_position, position)` | `group_id`, `choice_id`, `group_name`, `choice_name`, `price_delta_minor`, `product_id`, `station`               |

`lines` tablosuna `base_minor` (seçeneksiz birim fiyat) ve `station` eklenir. `unit_minor = base_minor + seçilen farkların toplamı` kuralı veritabanında denetlenmez, sipariş kaydı tek işlemde yazar ve test eder. `line_selections` satış anının kopyasıdır; sonradan ad veya fiyat değişse de geçmiş sipariş aynı kalır.

Tüm yeni tablolarda satır düzeyinde güvenlik zorunludur. Misafir rolü tanım tablolarını yalnız okur, `line_selections` tablosuna yalnız sütun düzeyinde ekleme yapar.

Sınırlar (`@qr/domain` içinde tek yerde): ürün başına en çok 10 grup, grup başına en çok 30 seçenek, satır başına en çok 20 seçim.

## Hesap kuralları

- Birim fiyat = menüdeki taban fiyat + seçilen seçeneklerin (menüye özel ezme uygulanmış) fiyat farkları.
- Vergi: satırın tamamı ana ürünün oranıyla kaydedilir. Farklı oranlı bileşenlerin paylaştırılması mali bağlantı aşamasına (H) bırakılmıştır ve teknik borca yazılır.
- Harcama limiti ve toplam sınırı seçenekli birim fiyat üzerinden hesaplanır.
- Arşivlenmiş grup ve seçenek misafire gösterilmez. Zorunlu bir grubun satışta hiçbir seçeneği kalmamışsa ürün "şu an sipariş edilemiyor" olarak döner; menü hata vermez.

## Sözleşme

Menü yanıtında her ürün `optionGroups` taşır (boş dizi olabilir):

```json
{
  "id": "sut-secimi",
  "name": "Süt seçimi",
  "min": 1,
  "max": 1,
  "choices": [{ "id": "yulaf", "name": "Yulaf sütü", "priceDeltaMinor": 2500, "available": true }]
}
```

Sipariş kalemi `selections` taşır; `expectedUnitMinor` seçenekler dahil birim fiyattır:

```json
{
  "productId": "latte",
  "quantity": 1,
  "expectedUnitMinor": 19500,
  "selections": [{ "groupId": "sut-secimi", "choiceIds": ["yulaf"] }]
}
```

- `selections` verilmezse boş sayılır; zorunlu grubu olan ürün için 422 döner.
- Geçersiz seçim: 422 `INVALID_SELECTION`, `details.items[{ index, productId, groupId?, reason }]`. Nedenler: `UNKNOWN_GROUP`, `UNKNOWN_CHOICE`, `DUPLICATE`, `MIN_NOT_MET`, `MAX_EXCEEDED`, `CHOICE_UNAVAILABLE`.
- Fiyat farkı değişmişse mevcut `PRICE_CHANGED` kullanılır; `currentUnitMinor` aynı seçimlerle güncel birim fiyattır.
- İstek parmak izi seçimleri sıradan bağımsız, kurallı biçimde içerir (seçeneklerle `v3`, para birimiyle bugünkü `v4`; sürümler için [api.md](api.md)). Aynı ürün farklı seçimlerle ayrı satırdır.
- Fiş satırında `selections[{ groupId, choiceId, groupName, choiceName, priceDeltaMinor }]` yer alır.

## Misafir arayüzü

Görsel yön F aşamasında yenilenecektir; burada işlev ve erişilebilirlik hedeflenir.

- Seçenekli ürün eklenirken bir seçim paneli açılır. Zorunlu gruplar işaretlidir, tamamlanmadan ekleme yapılamaz, eksik grup ekran okuyucuya bildirilir.
- Tek seçimli grup radyo düğmesi, çok seçimli grup onay kutusudur. En çok sınırına ulaşınca kalanlar devre dışı kalır.
- Panel seçimlere göre güncel fiyatı gösterir. Sepet satırı seçimleri listeler. Aynı ürün aynı seçim ve notla eklenirse adet artar, farklıysa ayrı satır olur.
- Sepet ve bekleyen istek kayıtları seçimleri taşır; eski biçimdeki yerel kayıt sessizce atılır.
- Satışta olmayan seçenek görünür ama seçilemez. Sunucu `INVALID_SELECTION` veya `PRICE_CHANGED` dönerse ilgili satır işaretlenir ve misafir düzeltebilir.

## Örnek veri

Luwi örnek verisinde gruplar ve fiyat farkları **varsayımdır**; işletmeden alınmış bilgi değildir ve kodda böyle işaretlenir. Kahvelerde süt seçimi ve ek shot, burgerlerde pişirme derecesi ve çıkarılacak malzeme, set menülerde ana ürün ve içecek seçimi tanımlanır. Ataşehir ve Kadıköy menülerinde en az bir seçenek farklı fiyat veya durumla ezilir.

## Kabul ölçütleri

1. Zorunlu grubu olan ürün seçimsiz sipariş edilemez; seçimli sipariş doğru toplamla kaydedilir ve fiş seçimleri gösterir.
2. Aynı istek anahtarıyla aynı seçimler aynı turu döndürür; farklı seçimler `REQUEST_KEY_REUSED` üretir.
3. Seçenek fiyat farkı sipariş öncesinde değişirse `PRICE_CHANGED`, seçenek satıştan kalkarsa `INVALID_SELECTION` döner.
4. Bir menüde ezilen fiyat farkı diğer menüyü etkilemez.
5. Seçenek adı veya fiyatı sonradan değişse de geçmiş siparişin satırları değişmez.
6. Başka işletmenin grup veya seçenek kimliği kullanılamaz.
7. Set menü satırı bileşen ürünün istasyonunu taşır.
8. Telefon ve masaüstünde seçim paneli klavye ve ekran okuyucu ile kullanılabilir; önceden satışa kapalı setler sipariş edilebilir.
