# Tahsilat (G aşaması)

Bu belge çevrimiçi tahsilatın tasarımıdır; bağımsız eleştiriden sonra gözden geçirilmiştir. E aşaması siparişi mutfağa kadar götürdü; para yalnız elle kayıtla (`record_manual_settlement`) işleniyordu. G, misafirin telefondan ödemesini, iadeyi, hesap bölmeyi ve gün sonu mutabakatını ekler. Gerçek sağlayıcıyla tahsilat bu aşamanın kapsamında değildir; bkz. "Canlı kullanım".

## İlkeler

1. **Kart verisi bize uğramaz.** Yalnız sağlayıcının barındırdığı ödeme sayfası/formu kullanılır (PCI SAQ-A). Kart numarası, son kullanma, CVV hiçbir uçta, kayıtta, günlükte yer almaz.
2. **Defter eklemelidir.** Tahsilat, iade ve dağıtım satırları değiştirilmez ve silinmez. Bakiye saklanmaz, işlevle hesaplanır.
3. **Tutarı sunucu belirler.** Misafir yalnız kapsamı ve "ne kadarını" ödeyeceğini seçer; üst sınır o anki ödenebilir borçtur. Para birimi işletmeden gelir.
4. **Sağlayıcının sözü doğrulanır.** Dönüş adresine ve bildirim gövdesine tek başına güvenilmez: imza doğrulanır, sağlayıcı destekliyorsa durum ayrıca sorulur, tutar ve para birimi kaydımızla karşılaştırılır.
5. **Her adım yinelenebilir.** Başlatma, bildirim, iade ve mutabakat ikinci kez çalıştığında ikinci bir para hareketi doğurmaz. Sağlayıcının yineleme anahtarını desteklediği varsayılmaz; belirsiz sonuç önce sorulur.
6. **Gizli anahtar internete açık süreçte durmaz.** Bkz. "Süreçler ve roller".
7. **Simülatör üretim kodunun yoludur.** Sağlayıcı arayüzünün bir uygulamasıdır; ayrı bir "demo dalı" yoktur. Yalnız yerel ve demo kipinde seçilebilir.

## Süreçler ve roller

| Süreç                                    | Veritabanı rolü      | Ne yapar                                                                                  | Gizli bilgi         |
| ---------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------- | ------------------- |
| API, misafir uçları                      | `qr_runtime`         | Ödeme ister, durumunu okur, vazgeçer                                                      | Yok                 |
| API, yönetim uçları                      | `qr_staff`           | İade ister, listeler, rapor okur, hesap bilgisini **mühürleyip** yazar                    | Yalnız açık anahtar |
| API, bildirim ucu                        | `qr_hooks` (yeni)    | Ham olayı ekler; başka hiçbir şey okuyamaz ve yazamaz                                     | Yok                 |
| Ödeme hizmeti (worker `payments` komutu) | `qr_payments` (yeni) | Sağlayıcıyla konuşur: başlatır, imza doğrular, sorar, iade eder; ödeme durumunu ilerletir | Özel anahtar        |

- Ödeme başlatma eşzamansızdır: misafir ucu ödemeyi ve ayırmayı yazar (`CREATED`), `pg_notify` ile ödeme hizmetini uyarır; hizmet sağlayıcı oturumunu açar ve yönlendirme bilgisini yazar (`PENDING`). Misafir sayfası ödeme durumunu yoklar ve hazır olunca yönlendirir (hedef: 2 sn içinde; 10 sn'de hazır değilse "şu an kullanılamıyor").
- Bildirim ucu imza doğrulamaz, çünkü anahtarı yoktur: gövdeyi boyut ve hesap denetiminden sonra kaydeder, sağlayıcının beklediği yanıtı verir. Doğrulama ve işleme ödeme hizmetindedir. Ele geçirilmiş bir bildirim ucu "ödendi" üretemez.
- Ödeme tabloları ve işlevleri giriş yapamayan `qr_ledger` rolüne aittir (`qr_identity` örneği). `CAPTURED` yazan, tahsil satırı üreten, iade sonucunu işleyen işlevleri yalnız `qr_payments` çağırabilir. `qr_staff` ve `qr_runtime` doğrudan SQL ile bunları yapamaz.
- **Mühürleme**: X25519 + HKDF-SHA-256 + AES-256-GCM (Node `crypto`, ek bağımlılık yok). Açık anahtar API'de, özel anahtar yalnız ödeme hizmetinde. Ek doğrulama verisi (AAD) amaca göre işletme, sağlayıcı, kip ve kimlik bilgisi sürümü, alıcı verisinde istek anahtarı, olayda hesaptır ("G2a" altında "Mühürleme"); şifreli metin başka bağlama taşınamaz. Anahtarlar sürüm numaralıdır, döndürülebilir. Panelde hesap için yalnız parmak izi ve tanımlanma zamanı görünür. Devre dışı bırakılan hesabın bilgisi iade süresi (varsayılan 400 gün) boyunca saklanır.
- Platform düzeyinde iki anahtar vardır, ikisi de varsayılan kapalıdır ve yalnız `qr_platform` değiştirir (karar 58): `payments.liveEnabled` (`LIVE` hesaplar; I aşamasında açılır) ve `payments.simulatorEnabled` (simülatör; yerel laboratuvar, testler ve demo açıkça açar). Kapalı anahtarın hesabı etkin yazılamaz, onunla ödeme başlatılamaz ve ödeme hizmeti onun işini almaz (bkz. "G1 sözleşmesi").

## Kavramlar

- **Ödeme hesabı (`payment_accounts`)**: işletmenin bir sağlayıcıdaki hesabı: sağlayıcı (`SIMULATOR`, `IYZICO`, `PAYTR`), kip (`TEST`, `LIVE`), mühürlü kimlik bilgisi. İşletme başına bir etkin hesap.
- **Ödeme (`payments`)**: bir ziyaret için tek tahsilat girişimi: tutar, para birimi, hesap, durum, sağlayıcı referansı, bitiş zamanı, iş günü. Sağlayıcıya giden sipariş numarası yalnız harf ve rakamdan oluşan ayrı bir alandır (UUID değil). Ödeme `(hesap, sağlayıcı referansı)` ile aranır.
- **Ayırma (`payment_holds`)**: ödeme sürerken hangi turdan ne kadarın bu ödemeye ayrıldığı; ödemenin **kapsamını** da tanımlar.
- **Tahsil satırı (`round_settlements`)**: E'deki tablo genişler: birincil anahtar kendi kimliği olur (tura birden çok satır), kaynak `MANUAL` veya `PROVIDER`, sağlayıcı kaynaklıysa `payment_id`.
- **İade (`refunds`, `refund_allocations`)**: bir ödemenin (veya elle tahsilin) geri verilmesi; tur bazında dağıtılır.
- **Sağlayıcı olayı (`payment_events`)**: gelen her bildirimin kaydı ve işlenme durumu.

### Borç tanımları (tek kaynak)

- `round_due(tur)` = tur değeri − tahsil satırları + başarılı ve gönderilmiş iadeler. E'deki gibi; eksi olabilir (iade borcu).
- `round_payable(tur)` = bekleyen ön ödemeli turda (`AWAITING_PAYMENT`) tur toplamı; kabul edilmiş turda `max(round_due, 0)`; diğer durumlarda 0. Ayırma, tahsil ve elle kayıt **yalnız bunu** kullanır.
- Ayrılabilir tutar = `round_payable − etkin ayırmalar`.
- Ziyaretin ödenebilir borcu = turların `round_payable` toplamı. Eksi borçlu tur başka turun borcunu düşürmez; iade ayrı işlemdir.

## Durum makineleri

**Ödeme**

```
CREATED ─► PENDING ─► CAPTURED
   │          ├─────► FAILED
   │          ├─────► EXPIRED
   └──────────┴─────► CANCELLED   (misafir vazgeçti)
```

- `EXPIRED` yalnız sağlayıcı "ödenmedi" dediğinde yazılır. Süre dolunca sağlayıcıya sorulur; yanıt alınamazsa ödeme `PENDING` kalır. Sağlayıcı oturumunun süresi bizim süremizden kısa tutulur (bizim süre − 2 dk).
- **Bekleme sınırı** (karar 56): ödemenin yol açtığı her bekleme `bitiş zamanı + 5 dk` ile sınırlıdır. Bu andan sonra ödeme `PENDING` kalsa bile ayırmaları sayılmaz (ayrılabilir tutar, `PAYMENT_IN_PROGRESS` retleri, `visit_paying`, misafirin hesabı), ön ödemeli turu bekletmez. Sonra gelen tahsil geç tahsil gibi işlenir: tura yazılamayan her kuruş iade edilir.
- `CANCELLED`: `CREATED` ödemeden misafir vazgeçince hemen; `PENDING` ödemede misafir yalnız vazgeçme **ister**, ödeme hizmeti sağlayıcıya sorar ve "ödenmedi" yanıtıyla yazar (karar 57). Ödenmişse normal tahsil işlenir.
- Son durumdaki ödemede etkin ayırma kalmaz.
- `EXPIRED`, `FAILED` veya `CANCELLED` bir ödeme için sonradan doğrulanmış tahsil gelirse ödeme `CAPTURED` olur (**geç tahsil**) ve dağıtım kuralı işler.
- İade edilen tutar ödemenin durumunu değiştirmez; "iade edilen" toplamı işlevle hesaplanır.

**İade**: `REQUESTED ─► SENDING ─► SUCCEEDED | FAILED | UNKNOWN`. `UNKNOWN` (zaman aşımı, belirsiz yanıt) yeniden gönderilmez; önce sağlayıcıya sorulur ve sonuca göre `SUCCEEDED` veya `FAILED` olur. Sağlayıcı iadeyi hiç tanımıyorsa ("bulunamadı") gönderimden 24 saat geçene kadar `UNKNOWN` kalır, sonra `FAILED` olur. Yeni iade kaydı yalnız kesin `FAILED` sonrasında açılabilir (ödeme başına tek açık iade). `REQUESTED`, `SENDING` ve `UNKNOWN` iadeler borç hesabında gönderilmiş sayılır (aynı para iki kez iade edilmesin). Dağıtılmamış tutarın otomatik iadesi `FAILED` olursa sistem onu artan aralıklarla (5, 20, 80, 320 dk) yeniden ister, toplam en çok 5 deneme; beşincisi de başarısız olursa `REFUND_STUCK` bulgusu yazılır ve gün sonu raporunda görünür (para kasadan elle iade edilir).

## Dağıtım (para turlara nasıl yazılır)

Tahsil doğrulandığında tek işlemde, kilit sırası E ile aynı (ziyaret → tur → …). Sağlayıcının doğruladığı tutar **tahsil edilen tutardır** (karar 55): ödeme her durumda `CAPTURED` olur, `captured_minor` sağlayıcının tutarıdır, istenen tutar `amount_minor` olarak ayrıca kalır.

1. Ödemenin kapsamındaki her tur için, ayırma sırasıyla (eskiden yeniye), tahsil satırı = `min(ayırma, o anki round_payable, min(tahsil, istenen) − önceki paylar)`. Ödeme sürerken kalem iptal edilmiş ya da tur kapanmış olabilir.
2. Geç tahsilde ayırma kalmamıştır; tutar **yalnız ödemenin özgün kapsamındaki turlara**, aynı sınırla yazılır. Başka misafirin turuna para yazılmaz.
3. Tutar farkı: istenenden fazla gelirse kapsam yukarıdaki sınırla ödenir, fazlası dağıtılmamış kalır. Az gelirse ön ödemede (`ROUND` kapsamı, `AWAITING_PAYMENT` tur) hiçbir şey tura yazılmaz, tur sistemce reddedilir (`PAYMENT_FAILED`) ve tahsilin tamamı iade edilir; diğer kapsamlarda gelen tutar özgün kapsama eskiden yeniye aynı sınırla yazılır. Para birimi farklıysa hiçbir şey yazılmaz, tamamı (o para biriminde) iade edilir, ön ödemeli tur reddedilir. Her farkta `AMOUNT_MISMATCH` ya da `CURRENCY_MISMATCH` bulgusu yazılır.
4. Yazılamayan her kuruş **dağıtılmamış** kalır; onun için otomatik iade kaydı (`REQUESTED`, neden `UNALLOCATED`, tahsil para biriminde) açılır ve panelde uyarı olarak görünür.
5. Ön ödemeli tur, `round_payable` sıfırlanınca `ACCEPTED` olur ve fişleri üretilir (E'deki tek kapının ikinci girişi). Ön ödeme her zaman tam tutardır.
6. Değişmez: `tahsil edilen (captured_minor) = tahsil satırları + dağıtılmamış`; tahsil satırları istenen tutarı aşmaz; bir turun tahsil satırları toplamı − iadeleri, tur değerini aşmaz.

### Çakışmalar

- "Etkin ayırma" bu bölümde bekleme sınırı içindeki ödemenin bırakılmamış ayırmasıdır (karar 56).
- Etkin ayırması olan turu misafir geri çekemez (`PAYMENT_IN_PROGRESS`); önce ödemeden vazgeçer.
- Etkin ayırması olan tura elle tahsil `PAYMENT_IN_PROGRESS` ile reddedilir. `orders.settle` yetkilisi "yine de kaydet" derse kayıt yazılır; çevrimiçi ödeme sonradan tahsil olursa o pay dağıtılmamış kalır ve otomatik iade edilir.
- Elle tahsil artık kısmi olabilir: tutar en çok `round_payable`. E'deki "zaten tahsil edildi" denetimi "ödenecek borç yok" (`NOTHING_DUE`) olur.
- Kalem iptali ve tur iptali ödeme sürerken serbesttir; sonucu madde 1 düzeltir.
- Ön ödemeli turun süre aşımı: tur, ödemesinin `EXPIRED`/`FAILED`/`CANCELLED` olduğu ya da eksik veya başka para biriminde tahsil edildiği **aynı işlemde** sistem tarafından reddedilir (`REJECTED`, neden kodu `PAYMENT_TIMEOUT`, `PAYMENT_FAILED` veya `PAYMENT_CANCELLED`). Bunun için kişisiz bir geçiş işlevi, turda `end_reason_code` sütunu ve denetim kaydında `SYSTEM` aktörü vardır.
- Sağlayıcı hiç yanıt vermezse (karar 56): bekleme sınırı içinde ödemesi olmayan ön ödemeli tur, ödeme hizmetinin `expire_prepaid_rounds` adımıyla `PAYMENT_TIMEOUT` nedeniyle reddedilir; hiç ödeme başlatılmamışsa tur açıldıktan `payment.timeoutMinutes + 5` dk sonra. Ödeme `PENDING` kalır; sonra tahsil gelirse tamamı iade edilir. Bu, E'deki "kasada öde" yolu için de geçerlidir: ön ödemeli (`ONLINE`) tur süre sınırı içinde elle tahsil edilmezse reddedilir.
- Ziyaret kapanışı: `CREATED` veya `PENDING` ödemesi olan ziyaret meşguldür (`visit_busy`), kapanmaz ve yeni misafire `TABLE_BUSY` verir. Bu meşguliyet bekleme sınırıyla biter; bekleyen ön ödemeli tur da süpürme adımıyla reddedildiği için sağlayıcı yanıt vermese de masa süresiz kilitlenmez. Kapalı ziyarete gelen tahsil E'deki `after_close` işaretiyle yazılır.

## Misafir akışları

**Ön ödeme (`PAY_NOW`)**: sipariş gönderilir, tur `AWAITING_PAYMENT` olur, misafir doğrudan ödeme adımına geçer. Kapsam yalnız o turdur.

**Kalkarken ödeme (`PAY_LATER`)**: misafir "Hesabı öde"yi açar. Kendi turlarını kalem kalem, masadaki diğer siparişleri **tek satırda toplam tutar** olarak görür (E'deki "misafir başkasının turunu görmez" kararı kalem düzeyinde korunur; karar 50). Seçenekler:

- yalnız benim siparişlerim,
- masanın tamamı,
- tutar gir (en az `payment.minAmountMinor`, en çok ödenebilir borç; eşit bölme bunun kısayoludur: kişi sayısını istemci tutara çevirir). Tutar, kapsama eskiden yeniye dağıtılır.

**Alıcı bilgisi**: her sağlayıcı uyarlaması hangi alıcı alanlarını zorunlu tuttuğunu bildirir (`requiredBuyerFields`). Misafirden yalnız bunlar istenir, açık rıza metniyle. Değerler açık anahtarla mühürlenip ödeme satırına yazılır, ödeme hizmeti sağlayıcıya iletir ve oturum açılınca siler. Simülatör hiçbir alan istemez. iyzico ve PayTR'nin gerçek zorunlu alanları sözleşme ve test ortamıyla doğrulanana kadar bilinmiyor sayılır.

**Dönüş**: misafir sağlayıcıdan `{vitrin adresi}/odeme/{dönüş kodu}` adresine döner. Adres yapılandırmadan kurulur (`Host` başlığından değil). QR anahtarı sağlayıcıya ve `Referer` başlığına gitmez: dönüş kodu ödemeye özel, tahmin edilemez ve yalnız durumu gösterir; misafir oturumu cihazdan okunur ve menüye dönüş oradan yapılır. Sayfa sonucu adresten okumaz, API'den yoklar (1, 2, 4 … en çok 10 sn; 2 dk sonra "kontrol ediliyor, personele sorabilirsiniz"). Sekme kapanırsa bir şey kaybolmaz.

**Sağlayıcı kapalıyken**: misafir "çevrimiçi ödeme şu an kullanılamıyor, personele ödeyebilirsiniz" görür. Ön ödeme kuralı olan konumda sipariş alınmaz ve neden söylenir.

**Oda hesabı (`ROOM_CHARGE`)** G'de değişmez; H aşamasının konusudur.

## Personel akışları

- **İade**: yetkili kişi bir ödemeyi iade eder; neden zorunludur. Tutar hem o ödemenin iade edilmemiş kısmını hem de ilgili turların iade borcunu (`−round_due`) aşamaz: iade için önce kalem iptal edilir. Kalem iptalinden doğan iade borcu panelde "iade bekliyor" olarak görünür ve ekranı önceden doldurur.
- **Elle tahsil ve elle iade**: nakit ve kart cihazı için; elle iade `refunds` tablosuna `MANUAL` kaynakla yazılır.
- **Ödeme hesabı**: sahip sağlayıcıyı seçer ve kimlik bilgisini girer; yazıldıktan sonra hiçbir uçtan okunamaz.
- **Gün sonu (mutabakat)**: şube ve iş günü için: yönteme ve kaynağa göre tahsil, iade, açık borç, iade borcu, kapanış sonrası tahsiller, bekleyen ve dağıtılmamış ödemeler; sağlayıcının hareket listesiyle farklar. CSV dışa aktarım. Bir tahsil, **tahsil anının** iş gününe (05:00 kuralı) yazılır. Sağlayıcı listesi takvim gününe göre geldiği için eşleştirme iki günü örten pencereyle yapılır.
- Ödeme değişiklikleri şube akışına yeni `PAYMENT` türüyle düşer; misafirin `guest_rounds_token` değeri de değişir.

## Sağlayıcı arayüzü

```ts
interface PaymentProvider {
  readonly requiredBuyerFields: readonly BuyerField[];
  readonly capabilities: { partialRefund: boolean; list: boolean; fetch: boolean };
  start(input: StartInput): Promise<StartResult>; // yönlendirme adresi veya form içeriği + sağlayıcı referansı
  verify(raw: StoredEvent): Promise<ProviderEvent>; // imza doğrulaması; geçersizse hata
  acknowledge(): HookReply; // bildirim ucunun vereceği yanıt (ör. düz "OK"); gizli bilgi gerektirmez
  fetch(reference: string): Promise<ProviderStatus>;
  refund(input: RefundInput): Promise<RefundResult>; // sonuç: kesin başarı, kesin ret veya belirsiz
  fetchRefund(reference: string): Promise<RefundStatus>;
  list(window: TimeWindow): AsyncIterable<ProviderTransaction>;
}
```

- Uygulamalar `packages/payments` altında. API yalnız `acknowledge` ve mühürleme yardımcılarını kullanır.
- Sağlayıcıya giden her çağrının zaman aşımı, sınırlı yeniden denemesi ve devre kesicisi vardır. Sağlayıcıdan gelen yönlendirme adresi, uyarlamanın izinli alan adı listesiyle denetlenir.
- **Simülatör**: kendi barındırılan sayfası ve bildirim göndericisi vardır. Senaryolar: başarılı, reddedildi, yarıda bırakıldı, bildirim gecikti, iki kez geldi, hiç gelmedi, sahte imzalı, tutar uyuşmuyor, süre dolduktan sonra tahsil, iade başarısız, iade belirsiz, sağlayıcı kapalı.
- **iyzico ve PayTR (G4)**: test ortamı kimlik bilgisi gelince yazılır ve o ortamda doğrulanır. Belgeden yazılıp kendi örnek yanıtlarımızla sınanan uyarlama bir şey kanıtlamaz; bu yüzden G4 kimlik bilgisini bekler. Arayüz, bilinen farklarını karşılayacak biçimde tasarlanmıştır (tarayıcının POST ile dönmesi, panelde tanımlı tek bildirim adresi, düz metin yanıt, sepet kalemi zorunluluğu); bunlar doğrulanmamış varsayımlardır.

## Bildirimler, ödeme hizmeti, mutabakat

- `POST /v1/hooks/payments/{accountId}`: gövde sınırı sağlayıcı profilindedir (simülatör 2 KB, üst sınır 64 KB); bilinmeyen hesap ve bildirim profili olmayan sağlayıcı 404. Olay `payment_events` tablosuna yazılır (gövde özetiyle tekil). Hız sınırı yalnız ıskalayan isteklere (bilinmeyen hesap, bozuk zarf) istemci başına uygulanır; sağlayıcının gerçek trafiği hiç kısılmaz. Kaydı hesap başına işlenmemiş olay sınırı korur (1000; aşımda 429 ve günde bir `HOOK_BACKLOG` bulgusu). Ödeme hizmeti geçersiz imzalı olayları sayar ve eşik aşılınca uyarı üretir.
- Olaydan yalnız izinli alanlar ayrıştırılıp saklanır (referans, tutar, para birimi, durum, zaman). Ham gövde mühürlü tutulur ve 30 gün sonra silinir; `INVALID` olayın gövdesi hemen silinir. Özet kalır.
- Ödeme hizmetinin adımları: (a) `CREATED` ödemelerin oturumunu açar, (b) olayları doğrular ve işler, (c) süresi geçen ya da misafirin dönüş sayfasından sorduğu `PENDING` ödemeleri sorar, (d) `REQUESTED` iadeleri gönderir, `UNKNOWN` iadeleri sorar, (e) mutabakatı kendi şeridinde çalıştırır, (f) bekleme sınırı dolmuş ön ödemeli turları reddeder (`expire_prepaid_rounds`), (g) vazgeçme istenmiş ödemeleri sorar. Her adım `FOR UPDATE SKIP LOCKED` ile ve hesaplar arasında adil sırayla iş alır; birden çok örnek güvenle çalışır (karar 61). Sağlayıcı çağrısı veritabanı işlemi açıkken yapılmaz: önce "gönderiliyor" yazılır, sonra çağrılır, sonra sonuç yazılır.
- Mutabakat farkları `reconciliation_findings` tablosuna yazılır (bizde var onda yok, onda var bizde yok, tutar farklı, durum farklı). Otomatik düzeltme yoktur; "onda tahsil, bizde bekliyor" durumu zaten (c) adımıyla çözülür, kalan farklar insana bırakılır.

## Yetkiler, ayarlar, sınırlar

| Yetki                                     | Roller         |
| ----------------------------------------- | -------------- |
| `payments.read` (ödeme listesi, gün sonu) | OWNER, MANAGER |
| `payments.refund`                         | OWNER, MANAGER |
| `payments.configure` (ödeme hesabı)       | OWNER          |

Ayarlar (hiyerarşiden miras): `payment.online` (varsayılan kapalı), `payment.minAmountMinor`, `payment.timeoutMinutes` (5–30, varsayılan 15).

- Ziyaret başına aynı anda en çok 5 açık ödeme; 10 dakikada en çok 10 başlatma (`PAYMENT_LIMIT`).
- Misafirin başlatma isteği `Idempotency-Key` taşır; aynı anahtar aynı ödemeyi döndürür.
- Misafir yalnız kendi ziyaretinin ödemelerini görür; ödeme kimliği başka ziyaretten sorulursa 404. Ödemeden yalnız onu başlatan misafir vazgeçebilir; aynı masanın başka misafirine de 404 (karar 57).

## Alt adımlar

| Adım | Kapsam                                                                                                        | Kim      |
| ---- | ------------------------------------------------------------------------------------------------------------- | -------- |
| G1   | Tablolar, roller, borç tanımları, ayırma, dağıtım, iade, çakışma kuralları, işlev sözleşmesi                  | Opus     |
| G2   | `packages/payments` (arayüz, mühürleme, simülatör), ödeme hizmeti, misafir/yönetim/bildirim uçları, mutabakat | Opus     |
| G3   | Misafirde ödeme ve hesap bölme, panelde ödemeler, iade, ödeme hesabı, gün sonu                                | Neon     |
| G4   | iyzico ve PayTR uyarlamaları: test ortamı kimlik bilgisi gelince                                              | Bekliyor |
| G5   | Bağımsız kapanış incelemesi ve düzeltmeler                                                                    | Opus     |

## Kabul ölçütleri

1. Simülatörün her senaryosu uçtan uca testlidir (yukarıdaki on iki senaryo).
2. Ön ödemeli tur yalnız doğrulanmış tahsille mutfağa düşer; dönüş adresini değiştirmek, sahte imzalı bildirim göndermek ya da başka bir ödemenin bildirimini yinelemek turu serbest bırakmaz.
3. Aynı borca eşzamanlı N ödeme başlatıldığında ayırmaların toplamı borcu aşmaz. Hiçbir senaryoda bir turun net tahsili tur değerini aşmaz; aşan her kuruş iade kaydına dönüşür.
4. Değişmezler rastgele üretilmiş, **eşzamanlı** hareket dizileriyle (ödeme, vazgeçme, kalem iptali, tur iptali, geri çekme, elle tahsil, iade, kapanış, tutar ve para birimi farkı, bekleme sınırının dolması) doğrulanır: `tahsil edilen = tahsil satırları + dağıtılmamış`; sağlayıcı payı yalnız ödemenin ayırdığı turlara; `iade ≤ tahsil`; son durumdaki ödemede ayırma yok; `round_due`, ödeme kayıtları ve gün sonu raporu birbirini tutar.
5. Bildirim ve ödeme hizmeti adımları iki kez ve eşzamanlı çalıştırıldığında sonuç aynıdır. Belirsiz iade ikinci kez gönderilmez.
6. Bir işletmenin ödemesi, hesabı, olayı ve raporu başka işletmeden görülmez (uç matrisi ve satır güvenliği testleri).
7. Kart verisi alanı hiçbir şemada, günlükte ve testte yoktur; günlüklerde kimlik bilgisi ve alıcı verisi görünmez (test günlük çıktısını tarar). Alıcı verisi oturum açıldıktan sonra veritabanında kalmaz.
8. `qr_staff`, `qr_runtime` ve `qr_hooks` bağlantılarıyla doğrudan SQL ile `CAPTURED` üretilemez, tahsil satırı (kaynak `PROVIDER`) yazılamaz, kimlik bilgisi çözülemez.
9. 05:00 sınırının iki yanındaki tahsiller doğru iş gününe düşer; mutabakat ikisini de eşleştirir.
10. Sağlayıcı kapalıyken sipariş akışı (ön ödeme dışı) çalışır, ödeme ekranı durumu söyler, hiçbir ödeme `PENDING` kalıp masayı süresiz kilitlemez.

## Canlı kullanım

Bu aşamanın sonunda sistem **simülatörle** eksiksiz çalışır. Bu, gerçek tahsilata hazır olduğu anlamına gelmez: iyzico ve PayTR uyarlamaları test ortamında doğrulanmadan yazılmış sayılmaz; canlı tahsilat ayrıca sağlayıcı sözleşmesi, mali belge (H) ve üretim hazırlığı (I) ister.

## Bilinçli olarak dışarıda

- Bahşiş (sağlayıcıda sepet kalemi ve iade sırası soruları netleşince), ürün seçerek hesap bölme, kayıtlı kart, taksit, Apple Pay / Google Pay, çoklu para birimi.
- Pazaryeri/alt üye işyeri modeli: her işletme kendi sağlayıcı hesabıyla tahsil eder.
- Mali belge ve yazarkasa (H). `PAYMENT_CAPTURED` ve `REFUND_SUCCEEDED` olayları `outbox` tablosuna yazılır; tüketici H'de gelir.
- Personelin misafir adına çevrimiçi ödeme başlatması; iade borcu olmadan "gönül iadesi".
- Mutabakat farklarının otomatik düzeltilmesi.

## G1 sözleşmesi

Veritabanı kuralları ve işlev sözleşmesi: `packages/database/migrations/0011_payments.sql` (tablolar, kurallar, borç tanımları, köprüler) ve `0012_payments_api.sql` (işlevler, izinler). Etki alanı sabitleri: `@qr/domain` içinde `online-payment.ts` (durumlar, geçişler, `PAYMENT_LIMITS`, `PAYMENT_ERRORS`), `settings.ts` (`payment.online`, `minAmountMinor`, `timeoutMinutes`, `resolvePaymentSettings`), `staff.ts` (`payments.*` yetkileri). Testler: `packages/database/test/integration/payments*.test.ts` (`payments-rules.test.ts`: kararlar 55–58 ve bağımsız incelemenin küçük bulguları; `payments-concurrency.test.ts`: tohumlu eşzamanlı koşu, `QR_PAYMENTS_SEEDS=1,2,3` ile birden çok tohum).

### Roller ve sahiplik

- `ledger` şeması ve içindeki her şey `qr_ledger` (NOLOGIN) rolüne aittir. `qr_owner` bu şemada yalnız göç penceresinde çalışır; pencere kapanınca hakkı kalmaz (`closeMigrationWindow` iki şemayı da, `identity` ve `ledger`, yabancı sahipli nesne için denetler).
- Defter kodu `public` tablolarına doğrudan dokunmaz. G3 köprüleri: `ledger_branch_now(tenant, branch)` (şubenin iş günü ve akış konumu) ve `ledger_point_label(tenant, point)`. `qr_staff` şube yanıtının `currentBusinessDay` alanı için `public.business_day` çalıştırabilir. Turlar, ziyaretler, ayarlar, `outbox`, akış ve tahsil satırları için `public.ledger_*` köprülerini kullanır. Köprüler `qr_owner`'a ait, SECURITY DEFINER'dır ve yalnız `qr_ledger` çalıştırabilir. Ters yönde `public` kodu `ledger.round_refunded`, `round_held`, `visit_paying` ve `guest_payments_token` işlevlerini çağırır.
- Giriş rolleri `qr_payments` ve `qr_hooks`, diğer giriş rolleri gibi kurulur: parolalar `QR_PAYMENTS_PASSWORD` ve `QR_HOOKS_PASSWORD`, yalnız `CONNECT` hakkı, parametre günlüğü kapalı. Hiçbir giriş rolünün defter tablolarında hakkı yoktur; her şey işlevlerden geçer.
- Ödeme hizmetinin işlevleri kiracılar arası çalışır. Satırı kimliğiyle bulur, sonra `ledger.enter_tenant` ile `qr.tenant` değerini işlem boyunca o satırın kiracısına ayarlar. İşlev bitince eski değer geri yüklenmez; aynı işlemde başka kiracıya giren sonraki işlev değeri değiştirir.
- Hizmet ve bildirim işlevleri oturum rolünü denetler (`session_user`, `ledger.session_check`). Üst kullanıcının `SET ROLE qr_payments` yapması yetmez (42501).
- Yetkilerin rollere dağılımı:

| Rol            | Çalıştırabildiği işlevler                                                                                                                                                                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qr_runtime`   | `guest_start_payment`, `guest_payment`, `guest_payment_by_return`, `guest_cancel_payment`, `guest_check_payment`, `guest_bill`, `payment_by_return` (oturumsuz dönüş sayfası, G2b eki)                                                                                                 |
| `qr_staff`     | `list_payments`, `payment_detail`, `list_refunds`, `refund_detail` (G2b eki), `request_refund`, `record_manual_refund`, `resolve_refund`, `day_report`, `list_payment_accounts`, `set_payment_account`, `disable_payment_account`, `list_findings`                                     |
| `qr_payments`  | `claim_payments`, `mark_session_opened`, `record_outcome`, `claim_refunds`, `complete_refund`, `release_refund`, `defer_claim`, `claim_events`, `expire_prepaid_rounds`, `mark_event`, `find_payment`, `claim_reconciliation`, `mark_reconciled`, `reconcile_window`, `record_finding` |
| `qr_hooks`     | `hook_account`, `hook_record`                                                                                                                                                                                                                                                          |
| `qr_worker`    | `purge_payment_data` (ayrıca E'deki `visit_busy`)                                                                                                                                                                                                                                      |
| `qr_platform`  | `set_platform_switch` (`qr_owner` kalıtımla)                                                                                                                                                                                                                                           |
| `qr_owner`     | `branch_has_unsettled`, `round_refunded`, `round_held`, `guest_payments_token`, `visit_paying` (süren iş varken para birimi koruması — karar 66, borç tanımları, hesap, ETag)                                                                                                          |
| `qr_directory` | `visit_paying` (`visit_busy` içinden); `public.ledger_waiting_rounds` köprüsünün sahibi (kiracılar arası bekleyen ön ödemeli turlar, yalnız `qr_ledger` çağırır)                                                                                                                       |

### Ödeme hizmeti için kurallar (G2)

- **Her hizmet çağrısı kendi işlemidir.** `claim_*`, `mark_session_opened`, `record_outcome`, `complete_refund`, `release_refund`, `defer_claim`, `expire_prepaid_rounds`, `mark_event`, `mark_reconciled` ayrı ayrı ve otomatik onayla (ya da her biri tek `BEGIN … COMMIT` içinde) çağrılır. Nedeni `qr.tenant`: işlevler satırın kiracısına `ledger.enter_tenant` ile girer ve değeri işlem sonuna kadar bırakır; iki çağrıyı aynı işlemde birleştirmek ikinciyi ilkinin kiracısında başlatır ve kilitleri gereksiz uzatır. İşlemler READ COMMITTED olmalıdır (`write_check`).
- **Sağlayıcı çağrısı yalnız talep eden işlem onaylandıktan sonra yapılır.** `claim_*` satırı kiralar (ve iadeyi `SENDING` yapar) ve işlem biter; sağlayıcıyla konuşma bundan sonra, sonucu yazma ayrı bir işlemdir. Açık işlem içinde ağ çağrısı yapılmaz.
- **Kira ve jeton (karar 61).** Her talep satırı yeni bir `claim_token` ve verilen kirayı (`lease_ms`) taşır. Hizmetin yazma işlevleri (`mark_session_opened`, `record_outcome`, `complete_refund`, `release_refund`, `defer_claim`, `mark_event`, `mark_reconciled`) bu jetonu son parametre olarak alır; jeton satırınkiyle tutmuyorsa hiçbir şey değişmez ve sonuç `STALE` olur (hata değil). Jeton verilmişse kira bitmiş olsa da, satırı başkası almadıkça yazma kabul edilir; jetonsuz (NULL) çağrı yalnız şu an kimsenin tutmadığı satıra yazabilir. Hizmet bir turda yalnız boş şerit sayısı kadar satır alır ve sağlayıcıyı ancak kalan kira o çağrının en kötü süresini karşılıyorsa çağırır.
- **Bekletme.** Bitirilemeyen kalem `defer_claim(kind 'PAYMENT'|'REFUND'|'EVENT', id, claim)` ile kirasını bırakır ve `not_before = now() + min(600, 10·2^deferrals)` saniye bekler (`DEFERRED`, `STALE`, `UNCHANGED`). Misafirin vazgeçmesi ve dönüş sayfasının sorması (`guest_check_payment`) bekleyen ödemeyi hemen yeniden alınır yapar.
- **`amount` anlamı:** veritabanındaki ve `record_outcome`'a verilen tutar siparişe karşılık tahsil edilen tutardır; taksit veya finansman farkı gibi sağlayıcının eklediği ücretler dahil değildir. Uyarlama sağlayıcının yanıtını bu anlama çevirir (ör. iyzico `paidPrice` değil `price`; doğrulanacak).
- **Olay kimliği:** bir sonucu bildirimden çıkaran hizmet `record_outcome(…, event)` ile olay kimliğini verir; ödemede `outcome_event_id` olarak saklanır ve denetlenebilir. Olay ödemenin hesabına ait olmalıdır (`payments_event`). Ardından olayı `mark_event` ile `PROCESSED` yapar.
- **Sonuçlara göre hizmetin yaptığı:**
  - `claim_payments`: `OPEN` → sağlayıcı oturumu açılır, `mark_session_opened`; `ASK` → sağlayıcıya sorulur, kesin yanıt `record_outcome` ile yazılır, yanıt yoksa bir şey yazılmaz ve kalem bekletilir (`defer_claim`); `EXPIRE` → `record_outcome(EXPIRED)`; `CANCEL` → sağlayıcıya sorulur, ödenmemişse uyarlama destekliyorsa oturum kapatılır ve `record_outcome(CANCELLED)`, ödenmişse `record_outcome(CAPTURED, …)`; `BLOCKED` → hesabın sağlayıcısı veya kipi platformda kapalı, iş alınmadı: hizmet uyarı günlüğü yazar, kimlik bilgisi gelmez.
  - `record_outcome` sonucu: `CAPTURED` (`mismatch` alanı `AMOUNT`, `CURRENCY` ya da boş), `FAILED`, `EXPIRED`, `CANCELLED`, `UNCHANGED` → bitti; `REFERENCE_MISMATCH`, `REFERENCE_CONFLICT` → bulgu yazıldı, bu olay için son: olay `PROCESSED` yapılır, ödeme insana bırakılır.
  - `mark_session_opened` sonucu: `OPENED`, `UNCHANGED`, `ENDED` (ödeme bu arada bitmiş: oturum kapatılabilir), `OPENED_ELSEWHERE` (ödeme başka referansla `PENDING`: başka bir sahip önce açmış; hiçbir şey değişmez, `REFERENCE_CONFLICT` bulgusu yazılır, ilk oturum geçerli kalır ve hizmet sağlayıcıda hiçbir şeyi kapatmaz, çünkü sipariş kodu misafirin gerçek oturumunu da gösterir), `REFERENCE_CONFLICT` (referans başka ödemenin: bulgu yazıldı, ödeme `CREATED` kalır, sonra `ASK` ile sorulur), `STALE`.
  - `claim_refunds`: `SEND` → sağlayıcıya gönderilir, `complete_refund`; gönderilmediği kesinse (`not_sent`) `release_refund`; `ASK` → sorulur (karar 60); `BLOCKED` → yukarıdaki gibi.
  - `complete_refund` sonucu `retryId` taşıyorsa yeni bir otomatik iade açılmıştır; zamanı gelince `claim_refunds` onu verir.
  - `expire_prepaid_rounds(batch)`: dakikada bir çağrılır; `REJECTED`, `WAITING`, `BUSY` (ziyaret başka işlemde kilitli, sonra), `UNCHANGED` döner.
- **`UNKNOWN` iade kuralı:** belirsiz iade yeniden gönderilmez, sorulur. `UNKNOWN` yalnız isteğin sağlayıcıya ulaşmış olabileceği durumdur; hiç gönderilmediği kesin iade `REQUESTED`'e döner. Sağlayıcı "bulunamadı" derse hizmet `complete_refund(…, 'NOT_FOUND')` çağırır; gönderimin üzerinden 24 saat geçmişse iade `FAILED` olur (otomatikse yeniden denenir), geçmemişse `UNKNOWN` kalır ve bekletilir. Uyarlama iade sorgulayamıyorsa ya da sorgu 24 saat yanıtsız kalırsa `REFUND_UNRESOLVED` bulgusu yazılır ve iadeyi personel `resolve_refund` ile çözer (karar 60).
- **Bağlanamayan hesap (karar 59):** uyarlaması olmayan ya da kimlik bilgisi açılamayan hesapta olay `INVALID` (`NO_ADAPTER`, `CREDENTIAL`), hiç gönderilmemiş ödeme `FAILED`, `SENDING` iade `REQUESTED` olur; diğer kalemler bekletilir. Hesap, neden ve gün başına tek `ACCOUNT_UNUSABLE` bulgusu.
- **Misafir vazgeçince** hizmet, uyarlama destekliyorsa sağlayıcı oturumunu kapatır; desteklemiyorsa oturum kendi süresiyle (bizim süre − 2 dk) biter.

### İşlevler (hepsi `ledger.` şemasında)

Bütün tutarlar kuruştur (`bigint`, `…Minor`). JSON alan adları camelCase'tir. Personel işlevleri `identity.enter_staff` oturumu ister; izin denetimi `identity.permits` ile yapılır. Misafir işlevleri E'deki gibi `qr.tenant` ve oturum özeti ister.

**Misafir (`qr_runtime`)**

- `guest_start_payment(session_hash, request_key uuid, pay_scope 'OWN'|'TABLE'|'ROUND', round uuid = NULL, amount bigint = NULL, buyer bytea = NULL, buyer_key_version int = NULL, exact boolean = false) → ödeme JSON`.
  - `exact` (G3 eki): `amount`, misafire kapsamın tamamı olarak gösterilen tutardır (`guest_bill`: `ownAvailableMinor`, `tableAvailableMinor`, turun `availableMinor`); kapsamın şimdi ödenebilecek tutarı tam olarak bu değilse `payments_amount_changed` (409 `AMOUNT_CHANGED`). `exact` tutarsız gelirse `payments_scope`. Böylece misafir gösterilenden başka bir tutar ödemez.
  - Hesap alıcı alanı istiyorsa (`buyer_fields` boş değil) alıcı verisi zorunludur: yoksa `payments_buyer_required`. Alıcı verisi işletme ve bu `request_key` için mühürlenir.
  - `amount` NULL ise kapsamın ayrılabilir tamamı alınır. Tutar en az `minAmountMinor`'dır, ancak her şeyi ödüyorsa daha az olabilir. Kapsamın turlarına eskiden yeniye ayrılır.
  - Bekleyen ön ödemeli tur yalnız `ROUND` kapsamıyla ve tam tutarla ödenir.
  - Noktada çevrimiçi ödeme kapalıysa, etkin hesap yoksa ya da hesabın sağlayıcısı veya kipi platformda kapalıysa `payments_online_disabled` verir.
  - Aynı `request_key` aynı ödemeyi döndürür; anahtar farklı bir istekle gelirse `payments_request_key_reused` verir.
- `guest_payment(session_hash, payment) → JSON | NULL`, `guest_payment_by_return(session_hash, return_code) → JSON | NULL`: yalnız oturumun ziyaretindeki ödemeler; başka ziyaretin ödemesi için NULL döner.
- `guest_check_payment(session_hash, return_code) → JSON | NULL`: dönüş sayfasının "şimdi sor" isteği. Ödeme dönüş koduyla ve yalnız oturumun ziyaretinde bulunur; `PENDING` ise en çok 30 saniyede bir `check_requested_at` yazar, bekletmeyi kaldırır ve hizmeti uyarır; ödeme bir sonraki turda `ASK` ile sorulur. Yanıt `guest_payment_by_return` ile aynıdır.
- `payment_by_return(code) → {state, amountMinor, currency, expiresAt, version} | NULL` (G2b eki): cihazda misafir oturumu olmadan açılan dönüş sayfası için. Kiracı bağlamı olmadan, yalnız dönüş koduyla ve yalnız son 24 saatte oluşturulmuş ödemelerde arar; kodun biçimi (`^[A-Za-z0-9_-]{43}$`) yanlışsa, ödeme yoksa, eskiyse ya da çağıranın bağlamı başka kiracıdaysa aynı NULL'u döner (kâhin yok). Yanıt ödemeyi, işletmeyi veya misafiri tanıtan hiçbir alan taşımaz. `PENDING` ödemede `guest_check_payment` ile aynı sınırlı "şimdi sor" işini yapar (30 saniyede bir). Okuma `ledger.payments` üzerindeki `return_lookup` satır kuralıyla yapılır: yalnız `qr_runtime` oturumunda, işlevin işlem içinde ayarlayıp hemen sildiği `ledger.return_lookup` değerine eşit kodu gösterir; yazmak için işlev ödemenin kiracısına (`qr.tenant`, işlem boyunca) girer. API onu kendi işleminde, tek çağrı olarak yapar.
- `guest_cancel_payment(session_hash, payment) → JSON | NULL`: yalnız ödemeyi başlatan misafir; başkası (aynı masadan bile) NULL alır. `CREATED` ödeme hemen `CANCELLED` olur, ön ödemeli tur `PAYMENT_CANCELLED` ile reddedilir. `PENDING` ödemede yalnız istek yazılır (`cancel_requested_at`, misafire `cancelRequested: true`), ödeme hizmeti uyarılır. Tekrar aynı yanıtı döndürür; başka biçimde bitmiş ödeme `payments_transition` verir.
- `guest_bill(session_hash) → JSON`:
  - `currency`, `online`, `minAmountMinor`;
  - `own[]`: kendi turları, her biri `roundId`, `number`, `state`, `totalMinor`, `payableMinor`, `availableMinor`, `refundedMinor` (G3: tura dönen, başarısız olmayan iadeler);
  - `ownPayableMinor`, `othersPayableMinor` (diğerleri tek toplam olarak), `tablePayableMinor`, `heldMinor`;
  - G3 eki, seçeneklerin şu an kabul edilen tutarları, `guest_start_payment` ile aynı kod (`scope_rounds`): `ownAvailableMinor` (OWN), `tableAvailableMinor` (TABLE), masanın bir kısmı için `customMinMinor` = `least(minAmountMinor, tableAvailableMinor)` ve `customMaxMinor` = `tableAvailableMinor`. Ekranlar seçenek tutarını, düğmedeki tutarı, sınırları ve bölüştürme yardımcısını yalnız bunlardan alır;
  - `payments[]`: oturumun ödemeleri, her biri `refundedMinor` (G3: başarılı iadeler) ile;
  - `buyerFields`: etkin hesabın istediği alıcı alanları (boş liste: hiçbiri).
- `guest_bill` içindeki `online`, platformda açık bir hesap yoksa `false` olur.
- Misafirin gördüğü ödeme alanları: `id`, `version`, `state`, `scope`, `roundId`, `amountMinor`, `currency`, `createdAt`, `expiresAt`, `returnCode`, `redirect` (yalnız `PENDING` iken), `cancelRequested`. Sağlayıcı referansı, sipariş kodu ve hesap gösterilmez.

**Personel (`qr_staff`)**

- `list_payments(branch, day = NULL, before_at = NULL, before_id = NULL, page_size = NULL, states text[] = NULL)` ve `list_refunds(…)` (`payments.read`).
  - Yanıt: `{items, next}`. `next` değeri `{createdAt, id}` imlecidir.
  - Sayfa boyutu 1–100, varsayılan 50. İmleç yarım verilirse `payments_page` hatası döner.
  - `states` (G2b eki): yalnız bu durumlardaki ödemeler; 1–6 bilinen durum, NULL öğe yok, yoksa `payments_page`. Sıra ve imleç süzgeçle aynı kalır. Dizin: `payments_branch_state (tenant_id, branch_id, state, created_at DESC, id DESC)`.
  - G3 eki: `list_payments(…, states, visit uuid = NULL)`; `day` NULL ise şubenin şimdiki iş günü, `visit` verilmişse (gün verilmedikçe) bütün günler. Yanıta aynı anlık görüntüden `seq` (şube akışının konumu), `currentBusinessDay` ve uygulanan `day` (yoksa NULL) eklenir; başka kiracının şubesi NULL. Ödeme JSON'unda `inProgress` (`CREATED`/`PENDING` ve `within_bound`). Dizin: `payments_visit`.
- `refund_detail(refund) → iade JSON | NULL` (`payments.read`, G2b eki): kiracının tek iadesi, `list_refunds` öğesiyle aynı biçimde. Yönetim API'si iade açan isteklerin tekrarını kaydettiği iade kimliğiyle bununla yanıtlar.
- `payment_detail(payment) → JSON | NULL` (`payments.read`). Ödeme JSON'u ile birlikte gelir:
  - G3 eki: `pointLabel` (noktanın etiketi), `refundableMinor` ve `refundParts[]` (`{roundId | null, amountMinor}`; önce dağıtılmamış kısım, sonra en yeni tur): `request_refund` sınırının kendisi (`ledger.refundable_parts`, ikisi de onu kullanır), yakalanmamışsa 0 ve boş; `refundBlocked` (`NOT_CAPTURED`, `ACCOUNT_UNAVAILABLE`, `REFUND_IN_PROGRESS` ya da NULL; `ledger.refund_blocked`, `request_refund` aynı sırayla bundan hata verir); `findings[]` (ödemenin bütün bulguları, en yeniden);
  - `refunds[]`;
  - `shares[]`: tahsil satırları;
  - `refundedMinor` ve `refundingMinor`;
  - `holds[]`: `{roundId, amountMinor, released}`.
  - Kimlik bilgisi, alıcı verisi, dönüş kodu ve yönlendirme yanıtta yer almaz.
- `request_refund(payment, expected_version, amount, reason) → iade JSON` (`payments.refund`).
  - Üst sınır: dağıtılmamış ve henüz iade edilmemiş tutar, artı her tur için `min(−round_due, bu ödemenin o tura yazdığı − başarısız olmayan iadeleri)`.
  - Sıra: önce dağıtılmamış tutar, sonra en yeni tur.
  - Ödeme başına aynı anda tek açık iade olabilir.
  - Ödemenin hesabı kapatılmışsa, kimlik bilgisi silinmişse ya da sağlayıcısı veya kipi platformda kapalıysa `refunds_account_unavailable` verir; para kasadan `record_manual_refund` ile verilir.
  - İade, tahsilin para biriminde (`captured_currency`) açılır.
- `record_manual_refund(round, expected_version, method, amount, reason, reference = NULL) → iade JSON` (`payments.refund`). Kaynak `MANUAL`'dır, kayıt doğrudan `SUCCEEDED` doğar. Tutar en çok `−round_due` olabilir; para birimi her zaman turun tarihsel `rounds.currency` değerinden alınır (karar 62).
- `day_report(branch, day = NULL) → JSON` (`payments.read`). `day` NULL: şubenin şimdiki iş günü (G3). Bütün parasal toplamlar kendi kayıtlı para birimlerine göre gruplanır (karar 64):
  - `settlements[]`: `{source, method, currency, afterClose, count, amountMinor}`;
  - `payable[]`, `refundDebt[]`: `{currency, amountMinor}` (yalnız tutarı sıfırdan büyük birimler);
  - `captures[]`: `{currency, count, amountMinor, requestedCount, requestedMinor, unallocatedMinor, afterCloseMinor, lateCount, mismatchCount, otherCurrencyCount}` (tahsil edilen para birimine, `captured_currency`, göre gruplu; `requestedCount` ve `requestedMinor` yalnız aynı para biriminde istenip tahsil edilen ödemeleri kapsar);
  - `refunds[]` (`SUCCEEDED`) ve `failedRefunds[]` (`FAILED`): `{source, method, currency, count, amountMinor}`;
  - `pendingPayments[]`: `{currency, count, amountMinor}`;
  - `pendingRefunds[]`: `{currency, state, count, amountMinor}` (`REQUESTED`, `SENDING`, `UNKNOWN` ayrı satırlarda);
  - `stuckRefunds[]`: beş denemede de başarısız olan otomatik iadeler (`{refundId, paymentId, amountMinor, currency, completedAt}`);
  - `unallocated[]`: `{paymentId, amountMinor, currency}`.
  - Elle tahsil kendi iş gününe, sağlayıcı payı tahsil anının iş gününe yazılır (05:00 kuralı).
- `list_payment_accounts()`, `set_payment_account(provider, mode, credential bytea, key_version, fingerprint, credential_version int, buyer_fields text[] = '{}')`, `disable_payment_account(account, expected_version)` (`payments.configure`).
  - Aynı sağlayıcı ve kiple gelen yazma kimlik bilgisini döndürür (rotasyon). Farklı sağlayıcı veya kip eski hesabı kapatır ve yenisini açar.
  - `credential_version`, işletmenin o sağlayıcı ve kipteki her önceki sürümünden büyük olmalıdır (`payment_accounts_credential_version`); kimlik bilgisi bu sürümle mühürlenir, böylece eski bir mühür yeniden yazılamaz. `buyer_fields` bilinen alıcı alanlarının yinelenmeyen listesidir (`payment_accounts_buyer_fields`).
  - Sağlayıcının platform anahtarı kapalıysa `payment_accounts_provider_disabled` (iyzico, PayTR) ya da `payment_accounts_simulator_disabled`; canlı kip kapalıysa `payment_accounts_live_disabled`.
  - Hesap JSON'u: `credentialVersion`, `buyerFields`, `enabled` (platform anahtarları), `receivedEvents` (işlenmemiş olay sayısı), `reconciledThrough` (son mutabık gün), `unusableAt` (son `ACCOUNT_UNUSABLE` bulgusu). Kimlik bilgisi hiçbir yanıtta dönmez.
- `resolve_refund(refund, expected_version, outcome 'SUCCEEDED'|'FAILED', reason) → iade JSON | NULL` (`payments.refund`): yalnız `UNKNOWN` iade (`refunds_not_unknown`); gerekçe zorunlu; sürüm tutmazsa `refunds_version`. Denetim kaydına personel olarak yazılır; iade JSON'unda `resolvedBy` ve `resolutionReason` görünür. `FAILED` otomatik iade yeniden denenir (karar 60).
- `list_findings(before_at = NULL, before_id = NULL, page_size = NULL, payment = NULL, branch = NULL, day = NULL, account_level = false)` (`payments.read`). G3 eki süzgeçler: ödeme, şube (bulgunun ödemesinin ya da iadesinin şubesi: `reconciliation_findings.branch_id`, yazarken tetikleyici `reconciliation_findings_branch` doldurur; yalnız hesapla ilgili bulguların şubesi yoktur) ve iş günü; imleç süzgeçlerle aynı kalır. Öğelerde `branchId`. Dizinler: `reconciliation_findings_payment`, `reconciliation_findings_branch`, `reconciliation_findings_account_level`.
  - G kapanışı eki (Y-1): bulgunun iş günü, ödeme ya da iade adıyorsa yazarken türetilir (aynı tetikleyici): iadenin günü, yoksa ödemenin günü; yazanın verdiği gün yalnız hesapla ilgili bulguda kalır (ödeme hizmeti gün vermez). Günü olmayan bulgu, şube süzgeciyle birlikte, `created_at` anının şubenin saat dilimindeki iş gününe (05:00 kuralı, SQL'de) sayılır; şubesiz gün süzgeci yalnız günü olan bulguları bulur.
  - `account_level = true`: yalnız şubesi olmayan (hesapla ilgili) bulgular, bütün günler, en yeniden; ödeme, şube ya da gün süzgeciyle birlikte verilirse (ya da NULL ise) `payments_page`. Gün sonu ekranının "ödeme hesabının bulguları" bölümü budur.
  - Bulgu JSON'unda (liste ve `payment_detail`) `refundState`: bulgunun iadesinin şimdiki durumu (iadesi yoksa NULL). Bulgular değişmez; `REFUND_UNRESOLVED` bulgusu, iadesi `UNKNOWN` değilse (personel `resolve_refund` ile çözmüşse) kapanmış sayılır. Başka bulgu türünün kapanma durumu yoktur.
  - `ledger_branch_now` köprüsü şubenin saat dilimini de (`time_zone`) döndürür.

**Ödeme hizmeti (`qr_payments`)**

- `claim_payments(batch 1–100, lease_seconds 5–600 = 60)`: `SKIP LOCKED` ile kilitlenmemiş ödemeleri alır. Her satır bir `action` taşır:
  - `OPEN`: hiç denenmemiş `CREATED` ödeme;
  - `CANCEL`: misafirin vazgeçmek istediği `PENDING` ödeme;
  - `ASK`: denenmiş `CREATED` ya da süresi geçmiş `PENDING` ödeme;
  - `EXPIRE`: hiç denenmemiş, süresi geçmiş `CREATED` ödeme;
  - `BLOCKED`: sağlayıcısı veya kipi platformda kapalı, açık ödemesi olan hesap başına bir satır (ödeme yok, kimlik bilgisi yok, kiralama yok).
  - Satırlar hesabın mühürlü kimlik bilgisiyle, `credential_version`, alıcı verisi ve `request_key` ile, ayrıca `claim_token` ve `lease_ms` ile gelir. Bekletilen ödeme (`not_before`) zamanı gelmeden alınmaz. Sıra hesaplar arasında adildir.
- `mark_session_opened(payment, reference, redirect jsonb, claim = NULL)`: `CREATED` ödemeyi `PENDING` yapar ve alıcı verisini siler. Sonuç `OPENED`, `UNCHANGED`, `OPENED_ELSEWHERE`, `ENDED`, `REFERENCE_CONFLICT` ya da `STALE`'dir.
- `record_outcome(payment, outcome 'CAPTURED'|'FAILED'|'EXPIRED'|'CANCELLED', amount = NULL, currency = NULL, reference = NULL, occurred_at = NULL, event = NULL, claim = NULL)`: `claim` olay verilmişse olayın, verilmemişse ödemenin jetonudur; tutmazsa `STALE`.
  - `CAPTURED` tutar ve para birimi ister (`payments_outcome`); karar 55'e göre her zaman tahsil yazılır, dağıtım kuralı uygulanır, kalan için otomatik iade açılır (`UNALLOCATED`), `outbox` kaydına `PAYMENT_CAPTURED` (tahsil edilen ve istenen tutarla) yazılır.
  - `captured_at = greatest(ödemenin oluşma anı, least(sağlayıcının zamanı, now()))`; iş günü buna göre (05:00 kuralı).
  - `CANCELLED` yalnız vazgeçme istenmiş ödemeye yazılır (`payments_outcome`).
  - `CAPTURED` ödemeye gelen `FAILED`/`EXPIRED`/`CANCELLED`: değişiklik yok (`UNCHANGED`) ve `STATE_MISMATCH` bulgusu.
  - Referans başka ödemenindeyse ya da ödemenin kendi referansından farklıysa: değişiklik yok, `REFERENCE_CONFLICT` bulgusu, sonuç `REFERENCE_CONFLICT` ya da `REFERENCE_MISMATCH`.
- `claim_refunds(batch, lease)`:
  - `SEND`: zamanı gelmiş (`not_before`) `REQUESTED` iade aynı işlemde `SENDING` yapılır.
  - `ASK`: `UNKNOWN` iade ile kirası dolmuş `SENDING` iade. Kirası dolan `SENDING` önce `UNKNOWN` olur ve yeniden gönderilmez.
  - `BLOCKED`: `claim_payments`'taki gibi.
- `complete_refund(refund, outcome 'SUCCEEDED'|'FAILED'|'UNKNOWN'|'NOT_FOUND', ref = NULL, claim = NULL)`. `REQUESTED` iade yalnız `FAILED` olabilir. `NOT_FOUND` yukarıdaki 24 saat kuralıyla `FAILED` ya da `UNKNOWN` olur; (hâlâ) `UNKNOWN` kalan iade bekletilir. `SUCCEEDED` olunca `outbox` kaydına `REFUND_SUCCEEDED` yazılır. Başarısız otomatik iade için yeniden deneme (`attempt_no` 2–5, `not_before`, `retry_of`) ya da `REFUND_STUCK` bulgusu aynı işlemde yazılır. Jeton tutmazsa `STALE`.
- `release_refund(refund, claim)`: gönderilmediği kesin `SENDING` iadeyi `REQUESTED`'e döndürür ve bekletir (`RELEASED`, `STALE`, `UNCHANGED`).
- `defer_claim(kind, item, claim)`: yukarıdaki bekletme.
- `claim_events(batch, lease)` (her satır `action` `CHECK`, kapalı hesap için `BLOCKED`; adil sıra, `claim_token`, `lease_ms`, `credential_version`) ve `mark_event(event, 'PROCESSED'|'INVALID', invalid_reason, reference, amount, currency, status, at, claim = NULL)`: olay bir kez işlenir; `INVALID` olayın mühürlü gövdesi hemen silinir, özeti kalır.
- `expire_prepaid_rounds(batch 1–100)`: bekleme sınırı içinde ödemesi kalmamış ön ödemeli turları `PAYMENT_TIMEOUT` ile reddeder (karar 56). Ziyareti `SKIP LOCKED` ile alır, her denetimi kilit altında yineler; tekrar çağrılması zararsızdır.
- `find_payment(account, reference_or_order_code)`.
- Mutabakat: `claim_reconciliation(batch, lease = 300)` sırası gelen hesapları birer UTC günüyle kiralar: gün `max(son mutabık gün + 1 ya da dün, bugün − 7)`'dir ve gün bitiminden 1,5 saat sonra sırası gelir; imleç `bugün − 7` sınırı nedeniyle mutabakatı yapılmamış günleri atlarsa atlanan tarih aralığı için tekil, hesap düzeyinde `RECONCILIATION_GAP` bulgusu yazılır. `mark_reconciled(account, claim, day)` günü saklar (`reconciliation_state`; `RECONCILED`, `STALE`). `reconcile_window(account, from, to)` bizim tarafımızı verir (pencere en çok 3 gün); tahsil edilmiş ödemelerde `captured_minor` ve `captured_currency` döndürür (karar 63). Aynı yerel kimliğe iki farklı başarılı sağlayıcı referansı gelirse `DUPLICATE_PROVIDER_REF`, yerel `provider_ref` dolu olup sağlayıcıdaki başarılı kaydın referansı farklıysa `REFERENCE_CONFLICT`, sağlayıcının başarılı kaydında `amountMinor` veya `currency` eksikse `PROVIDER_DATA_MISSING` bulgusu yazılır. Sağlayıcıdaki geçici `PENDING` durumları günün bitiminden en çok 24 saat sonrasına kadar (`RECONCILE_PENDING_DEFER_MAX_MS`) günü erteler; 24 saat aşıldığında hâlâ `PENDING` olan her kayıt için tekil `PROVIDER_PENDING_STALE` bulgusu yazılır ve sonraki günlerin ilerlemesi için gün mutabık işaretlenir.
- `record_finding(account, kind, dedupe, payment, refund, reference, day, details jsonb) → boolean`:
  - `details` yalnız `FINDING_DETAIL_KEYS` anahtarlarını taşıyabilir; değerler sayı ya da en çok 64 karakterlik metindir.
  - Aynı `dedupe` anahtarı ikinci bulgu yazmaz.
  - Şube ve iş günü ödemeden ya da iadeden türetilir (yukarıda `list_findings`); `day` yalnız ikisini de anmayan bulguda saklanır.

**Bildirim, temizlik ve platform**

- `hook_account(account) → provider | NULL`.
- `hook_record(account, digest, body_sealed, key_version) → 'STORED' | 'DUPLICATE' | 'FULL' | NULL`: yeni olay, aynı gövde, hesabın işlenmemiş olay sınırı dolu (1000; hiçbir şey yazılmaz, günde bir `HOOK_BACKLOG` bulgusu) ya da bilinmeyen hesap.
- `purge_payment_data(batch) → int` (`qr_worker`): 30 günden eski olay gövdelerini ve 400 günden uzun süredir kapalı hesapların kimlik bilgisini siler.
- `set_platform_switch(setting 'payments.liveEnabled'|'payments.simulatorEnabled'|'payments.iyzicoEnabled'|'payments.paytrEnabled', enabled) → boolean` (`qr_platform`); başka ad `payments_platform_switch` (22023). Yerel laboratuvarda örnek veri yazılırken simülatör anahtarı açılır (`packages/sample-data/src/cli/seed.ts`); testlerde `payments-support.ts` içindeki `world()` açar.

### E işlevlerinde değişenler

- `record_manual_settlement(round, version, method, amount, reference = NULL, force = false)`:
  - Kısmi tutar kabul edilir; üst sınır `round_payable`'dır.
  - Ödenecek bir şey yoksa `round_settlements_nothing_due` döner (E'deki `round_settlements_once` yerine).
  - Tur bekleme sınırı içindeki bir ödemenin ayırmasını taşıyorsa ve `force` verilmemişse `round_settlements_payment_in_progress` döner.
- `guest_withdraw_round` aynı durumda `rounds_payment_in_progress` verir (misafir API'si 409 `PAYMENT_IN_PROGRESS`).
- `visit_busy` artık açık ödemeyi de sayar; sayım bekleme sınırında (bitiş + 5 dk) biter.
- `close_visit(force = true)` bekleme sınırı içinde ödemesi olan ziyareti kapatmaz.
- Şube para birimi değişikliği (`branches_currency_guard`, `branches_currency_unsettled_guard`; karar 66): yalnız açık ziyaret (`branches_currency_open_visit`) veya süren ödeme/iade/etkin ayırma (`ledger.branch_has_unsettled` → `branches_currency_unsettled`) varken engellenir; kapalı ziyaretlerdeki ödenmemiş borç, iade borcu ve bitmiş ödemelerdeki dağıtılmamış tutar değişikliği engellemez. Tetikleyici savunma katmanı olarak şube satırında `FOR UPDATE` kilidi alır.
- Tahsil satırlarının, ayırmaların ve iade dağıtımlarının turu, satırın ziyaretine aittir: bileşik yabancı anahtarlar `(tenant_id, visit_id, round_id) → rounds` ve `(tenant_id, visit_id, payment_id) → payments`.
- `visit_detail` yanıtına şu alanlar eklenir:
  - ziyaret düzeyinde tarihsel `currency` (ilk turunun para birimi, tur yoksa şube birimi; karar 62) ve `payableMinor`;
  - her turda `payableMinor`, `heldMinor` ve `settlements[]`;
  - turun `endReasonCode` alanı.
  - G3: ziyaret ve tur düzeyinde `refundDebtMinor` (`max(−round_due, 0)` toplamı; gün sonu raporuyla aynı tanım).
- Akışa `PAYMENT` türü eklenir. `guest_rounds_token`, ödeme değişince de değişir.

### Bildirim ve olaylar

- `pg_notify('qr_payments', …)` yeni bir satır yazıldığında gönderilir:
  - yeni ödeme: `PAYMENT`;
  - yeni `REQUESTED` iade: `REFUND`;
  - yeni olay: `EVENT`.
- `outbox` olayları: `PAYMENT_CAPTURED` ve `REFUND_SUCCEEDED`. Tüketicileri H aşamasında gelir.
- Denetim kaydına yazılan satırlar:
  - ödeme, iade, hesap ve tahsil satırı değişiklikleri;
  - aktör türü `actor_kind`: `STAFF`, `GUEST`, `SYSTEM` ya da `TOOL`;
  - kimlik bilgisi, `buyer_sealed`, yönlendirme ve dönüş kodu yazılmaz.

### Kilit sırası

Önce ziyaret, sonra hiyerarşi, sonra ödemeler (kimliğe göre), sonra turlar (kimliğe göre), en son fişler.

- Ayırmalar her zaman ziyaret kilidi altında değişir.
- Hizmetin `claim_*` çağrıları yalnız kendi satırını kilitler ve hemen işlemi bitirir.
- Eşzamanlı testler bu sırada kilitlenme (40P01) görmez.

### Hata eşlemesi

`PAYMENT_ERRORS` (`@qr/domain`) kısıt adından API yanıtına eşlemedir. Her ad bir göçte tanımlıdır ya da göçten fırlatılır; bunu bir test denetler. Kodlar:

- 22023: parametre hataları (`payments_scope`, `payments_request_key_required`, `payments_buyer_data`, `payments_page`, `payments_outcome`, `payments_event`, `payments_claim`, `payments_window`, `payments_platform_switch`, `refunds_method`, `refunds_outcome`, `reconciliation_findings_details`, `payment_events_outcome`);
- 42501: rol ve izin hataları;
- 23505: `refunds_one_open`, `payment_accounts_one_active`, `payments_provider_ref` (aynı referansı iki hizmet çağrısı aynı anda yazarsa; yeniden deneme adlı `REFERENCE_CONFLICT` sonucunu alır);
- 23514: geri kalan her şey.

| Kısıt                                                                                                                                                         | HTTP | Kod                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | --------------------- |
| `payments_scope`, `payments_request_key_required`, `payments_buyer_data`, `payments_page`, `payment_accounts_*` (biçim, `credential_version`, `buyer_fields`) | 400  | `INVALID_REQUEST`     |
| `payments_request_key_reused`                                                                                                                                 | 409  | `REQUEST_KEY_REUSED`  |
| `payments_buyer_required`                                                                                                                                     | 422  | `BUYER_DATA_REQUIRED` |
| `payment_accounts_provider_disabled`                                                                                                                          | 409  | `PROVIDER_DISABLED`   |
| `refunds_version`                                                                                                                                             | 412  | `VERSION_MISMATCH`    |
| `refunds_not_unknown`                                                                                                                                         | 409  | `INVALID_TRANSITION`  |
| `payments_online_disabled`                                                                                                                                    | 409  | `ONLINE_DISABLED`     |
| `payments_limit`                                                                                                                                              | 429  | `PAYMENT_LIMIT`       |
| `payments_nothing_due`, `round_settlements_nothing_due`                                                                                                       | 409  | `NOTHING_DUE`         |
| `payments_amount_range`, `refunds_amount`                                                                                                                     | 422  | `AMOUNT_OUT_OF_RANGE` |
| `payments_amount_changed` (G3)                                                                                                                                | 409  | `AMOUNT_CHANGED`      |
| `payments_transition`                                                                                                                                         | 409  | `INVALID_TRANSITION`  |
| `payments_version`, `payment_accounts_version`                                                                                                                | 412  | `VERSION_MISMATCH`    |
| `refunds_one_open`                                                                                                                                            | 409  | `REFUND_IN_PROGRESS`  |
| `refunds_not_captured`                                                                                                                                        | 409  | `NOT_CAPTURED`        |
| `refunds_nothing_owed`                                                                                                                                        | 409  | `NO_REFUND_DUE`       |
| `refunds_method`                                                                                                                                              | 422  | `INVALID_METHOD`      |
| `refunds_account_unavailable`                                                                                                                                 | 409  | `ACCOUNT_UNAVAILABLE` |
| `payment_accounts_live_disabled`                                                                                                                              | 409  | `LIVE_DISABLED`       |
| `payment_accounts_simulator_disabled`                                                                                                                         | 409  | `SIMULATOR_DISABLED`  |
| `payment_accounts_one_active`, `payments_provider_ref`                                                                                                        | 409  | `TRY_AGAIN`           |
| `round_settlements_payment_in_progress`, `rounds_payment_in_progress`                                                                                         | 409  | `PAYMENT_IN_PROGRESS` |
| `visits_closed`                                                                                                                                               | 409  | `VISIT_CLOSED`        |

Yalnız hizmetin ya da sistemin karşılaşacağı hatalar 500 olarak kalır: `payment_events_*`, `payments_claim`, `payments_window`, `payments_outcome`, `payments_event`, `refunds_outcome` ve `payments_platform_switch`.

HTTP eşlemesi bugün API'de olanlar: elle tahsilin `round_settlements_nothing_due` → `NOTHING_DUE`, `round_settlements_payment_in_progress` → `PAYMENT_IN_PROGRESS` (yönetim) ve geri çekmenin `rounds_payment_in_progress` → `PAYMENT_IN_PROGRESS` (misafir). Tablodaki diğer adlar (`payments_*`, `refunds_*`, `payment_accounts_*`, `visits_closed` ödeme yolunda) G2'de uçlarıyla birlikte bağlanır; o güne kadar hiçbir uç onları çağırmaz.

## G2a: paket, hizmet ve bildirim ucu

G2a'da şunlar hazırdır:

- `packages/payments` (`@qr/payments`) paketi;
- ödeme hizmeti (`apps/worker`, `payments` komutu);
- bildirim ucu (`POST /v1/hooks/payments/{accountId}`);
- laboratuvar bağlantısı.

Misafir ve yönetim ödeme uçları G2b'dedir; ekranlar G3'te gelir.

### Paket

- **Ana giriş (`@qr/payments`):** API ve paneller bunu kullanabilir. Şunları içerir:
  - mühürleme (`seal`): X25519 ile geçici anahtar, ardından HKDF-SHA-256 ve AES-256-GCM;
  - anahtar sürümü ve parmak izi (`credentialFingerprint`);
  - bildirim profilleri (`HOOK_PROFILES`: yalnız simülatör, karar 59), zarf ve özet;
  - alıcı alanları (`BUYER_FIELDS`, `requiredBuyerFields(provider, credential)`);
  - türler.
- **`@qr/payments/service`:** mühür açma (`open`), uyarlamalar, kayıt defteri, HTTP sarmalayıcısı ve imza karşılaştırması. Bu girişi yalnız ödeme hizmeti kullanır. `apps/api`, `apps/panel` ve `apps/storefront` için ESLint bunu reddeder; ayrıca `packages/payments/test/unit/boundary.test.ts` hem depoyu hem ana girişin içe aktarım kapanışını tarar.
- **`@qr/payments/simulator`:** yalnız testler ve laboratuvar kullanır; `apps/worker/src` içinde yasaktır.
- **Uyarlama arayüzü:** `capabilities` (`resumeSession`, `cancel`, `list`, `refundLookup`), `requiredBuyerFields(credential)` (kimlik bilgisinden; simülatörde `buyerFields`), `bind(credential, account)`. Bağlı sağlayıcı `worstCaseMs('read'|'write')` ile bir çağrının en kötü süresini verir.

#### Mühürleme

Her mühür amacı, anahtar sürümünü ve aşağıdaki bağlamı ek bağlam (AAD) olarak bağlar. Bağlam tutmazsa mühür açılmaz; hizmet bunu okunamaz veri sayar.

| Mühür          | Bağlam                                        | Kim mühürler   | Güvence                                                                                                                                                  |
| -------------- | --------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kimlik bilgisi | işletme, sağlayıcı, kip, `credential_version` | yönetim API'si | Başka işletmeye, sağlayıcıya, kipe taşınamaz; eski bir mühür yeni sürümle yazılamaz (veritabanı sürümün büyümesini ister), hizmet satırdaki sürümle açar |
| Alıcı verisi   | işletme, ödemenin `request_key` değeri        | misafir API'si | Başka işletmenin ya da başka bir ödeme isteğinin alıcı verisi olarak kullanılamaz; oturum açılınca ya da ödeme bitince silinir                           |
| Olay           | hesap                                         | bildirim ucu   | Başka hesabın olayı olarak açılmaz; `INVALID` olunca gövde hemen, diğerleri 30 gün sonra silinir                                                         |

Mühür yalnız bütünlüğü ve gizliliği sağlar; mühürleyenin kimliğini kanıtlamaz (açık anahtarı bilen herkes mühürleyebilir). Bu yüzden hizmet bir olayın söylediğini yazmaz, sağlayıcıya sorar; kimlik bilgisini ve alıcı verisini yalnız kendi rolleriyle (`qr_staff`, `qr_runtime`) yazılabilen sütunlardan okur.

- **HTTP sarmalayıcısı:**
  - zaman aşımı;
  - yalnız güvenli (okuma) çağrılarda sınırlı yeniden deneme;
  - hesap başına devre kesici;
  - yanıt boyutu sınırı (256 KB);
  - uyarlama başına izinli sunucu listesi; yönlendirme izlenmez.

  Günlüğe gövde ya da gizli bilgi yazılmaz. Başarısız sonuç `sent` bilgisini taşır: istek süreçten hiç çıkmadıysa (`breaker_open`, `refused_host`, reddedilen bağlantı) uyarlama `not_sent`, çıkmış olabilirse (`timeout`, `network`, `unavailable`, `malformed`, `too_large`, `redirect`) `unknown` döner. Hizmet `not_sent` iadeyi geri bırakır, `unknown` iadeyi `UNKNOWN` yazar.

### Ortam değişkenleri

| Değişken                                                                                                                                                                                  | Kim           | Anlam                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QR_HOOKS_DATABASE`                                                                                                                                                                       | API           | `qr_hooks` bağlantısı (ayrı havuz, en çok 4 bağlantı)                                                                                                                                                                   |
| `QR_PAYMENTS_PUBLIC_KEY`                                                                                                                                                                  | API           | `v<sürüm>:<anahtar>`; yukarıdakiyle birlikte verilir, ikisi de yoksa uç 503 döner                                                                                                                                       |
| `QR_PAYMENTS_DATABASE`                                                                                                                                                                    | hizmet        | `qr_payments` bağlantısı                                                                                                                                                                                                |
| `QR_PAYMENTS_PRIVATE_KEYS`                                                                                                                                                                | yalnız hizmet | virgülle ayrılmış `v<sürüm>:<pkcs8>` listesi; API adı `QR_PAYMENTS_PRIVATE` ile başlayan herhangi bir değişken görürse başlamaz                                                                                         |
| `QR_SIMULATOR_CONTROL_TOKEN`                                                                                                                                                              | simülatör     | denetim API'sinin jetonu (en az 32 karakter); verilmezse rastgele üretilir ve kimse bilmez                                                                                                                              |
| `QR_PAYMENTS_RETURN_BASE`                                                                                                                                                                 | hizmet        | misafirin döneceği web kökü (`…/odeme/<dönüş kodu>`); yerelde döngü adresi, yoksa https                                                                                                                                 |
| `QR_PAYMENTS_HOOK_BASE`                                                                                                                                                                   | hizmet        | API kökü; bildirim adresi `…/v1/hooks/payments/<hesap>`                                                                                                                                                                 |
| `QR_SIMULATOR_ORIGIN`                                                                                                                                                                     | hizmet        | yalnız `QR_MODE=local` ve döngü adresi; verilmezse simülatör uyarlaması kaydedilmez                                                                                                                                     |
| `QR_SIMULATOR_REFUND_LOOKUP`                                                                                                                                                              | hizmet        | `on` (varsayılan) ya da `off`; yalnız `QR_SIMULATOR_ORIGIN` ile. `off`: uyarlama iade sorgulayamaz (karar 60); tarayıcı testleri                                                                                        |
| `QR_IYZICO_REPORTING`                                                                                                                                                                     | hizmet        | `off` (varsayılan) ya da `on`. `on`: iyzico uyarlaması raporlama servisini kullanır (başlatma yanıtı kaybolan ödemenin durumu, iade sorgusu, `refundLookup`); test ortamında çalıştığı doğrulandı (G4a, 15 Aralık 2026) |
| `QR_LAB_IYZICO`                                                                                                                                                                           | laboratuvar   | `off` (varsayılan) ya da `on`. `on`: örnek veri yazılırken `payments.iyzicoEnabled` açılır; panelde iyzico test hesabı tanımlanabilir                                                                                   |
| `QR_PAYMENTS_BATCH_SIZE` (20), `_LEASE_SECONDS` (60), `_CONCURRENCY` (4), `_SWEEP_MS` (5000), `_HTTP_TIMEOUT_MS` (10000), `_INVALID_EVENTS_THRESHOLD` (20), `_CONNECT_TIMEOUT_MS` (10000) | hizmet        | sınırlı; en yavaş çağrı (üç denemeli okuma) artı 2 sn kira süresine sığmalıdır                                                                                                                                          |

Hatalı değer hizmeti 2 koduyla durdurur. Hata iletisinde yalnız değişkenin adı yer alır, değeri yazılmaz.

### Anahtarlar ve döndürme

`node packages/payments/dist/cli/keygen.js <sürüm>` iki satır yazar:

- `QR_PAYMENTS_PUBLIC_KEY` API'ye verilir;
- `QR_PAYMENTS_PRIVATE_KEYS` yalnız hizmete verilir.

Döndürme adımları:

1. Yeni sürüm üretilir.
2. Yeni özel anahtar hizmetin listesine **eklenir**; eskisi listede kalır.
3. Hizmet yeniden başlatılır.
4. API'nin açık anahtarı yeni sürümle değiştirilir.
5. Eski sürümle mühürlenmiş veri kalmayınca eski özel anahtar listeden çıkarılabilir. Olay gövdeleri 30 gün sonra silinir. Kimlik bilgileri ise ancak yeni sürümle yeniden kaydedilince eski sürümden kurtulur; kapatılmış hesapların kimlik bilgisi kapatıldıktan 400 gün sonra silinir.

Satırdaki `key_version` mühürdeki sürümle eşleşmezse mühür açılmaz.

### Ödeme hizmeti

`pnpm --filter @qr/worker payments` komutu `qr_payments` rolüyle çalışır.

- Hizmet `LISTEN qr_payments` ile uyanır; bildirim gelmezse her `SWEEP_MS`'de bir tarar. Bekleme kuralı `loop-signal.ts` içindedir: döngü sürerken gelen bildirim sonraki beklemeyi atlatır, bekleme sırasında gelen beklemeyi bitirir, hatalardan sonraki geri çekilmeyi kısaltmaz; durdurma her beklemeyi bitirir. LISTEN bağlantısı koparsa ya da kurulamazsa kapatılır ve 0,5 sn'den başlayıp katlanan (en çok 60 sn) beklemeyle yeniden açılır; o arada tarama sürer.
- Her döngüde sırasıyla olaylar, ödemeler ve iadeler işlenir; dakikada bir ön ödemeli turların süresi denetlenir. Her talep turu yalnız `CONCURRENCY` kadar satır alır, böylece alınan satır şerit beklemez (karar 61). Kira, talep sorgusundan önce alınan monoton saatle ölçülür ve 1 sn pay bırakılır; kalan kira çağrının en kötü süresine yetmezse çağrı yapılmaz.
- Mutabakat kendi şeridindedir: beş dakikada bir sırası gelen hesapları alır, döngüyle eşzamanlı çalışır ve onu hiç bekletmez. Her hesap için bir gün işlenir (en çok bir hafta geriye), yavaş ya da yanıtsız sağlayıcı yalnız kendi hesabını geciktirir.
- `--once` tek döngü ve ardından bir mutabakat turu çalıştırır.
- Her veritabanı çağrısı kendi işlemidir. Sağlayıcı yalnız talep onaylandıktan sonra çağrılır. Her yazma talebin jetonunu taşır; `STALE` sonucu yalnız günlüğe yazılır.
- Bitirilemeyen kalem kendi beklemesini alır (`defer_claim`). Toplu bekleme (katlanarak, en çok 60 sn) yalnız talep ve bağlantı hatalarındadır. SIGTERM gelince eldeki iş biter.
- Günlükte yalnız kimlik, durum ve neden bulunur. Kimlik bilgisi, alıcı verisi, gövde ve imza yazılmaz.

Olay işleme:

- Hesap bağlanamazsa olay `INVALID` (`NO_ADAPTER` ya da `CREDENTIAL`) olur; bu olaylar `INVALID_EVENTS` sayacına girmez, hesap için `ACCOUNT_UNUSABLE` bulgusu yazılır (karar 59).
- Mühür açılır ve profil başlıklarıyla imza doğrulanır.
- Ödeme referansla ya da sipariş koduyla bulunur. Olayın söylediği **yazılmaz**: sağlayıcıya sorulur ve onun yanıtı `record_outcome(…, event)` ile kaydedilir. Yanıt başka bir sipariş kodunu ya da bildiğimizden farklı bir referansı taşıyorsa hiçbir şey yazılmaz, `REFERENCE_CONFLICT` bulgusu düşer (ödeme ve iade sorgularında da böyle).
- Geçersiz olay `INVALID` olarak işaretlenir ve gövdesi hemen silinir. Nedenleri: `BAD_SIGNATURE`, `MALFORMED`, `WRONG_ACCOUNT`, `UNREADABLE`, `BODY_PURGED`, `NO_ADAPTER`, `CREDENTIAL`.
- Hesap başına saatte `INVALID_EVENTS_THRESHOLD` sayısına ulaşılınca `INVALID_EVENTS` bulgusu yazılır. Sayaç her örneğin kendi belleğindedir.

Ödeme açma: hesap alıcı alanı istiyorsa hizmet alıcı verisini işletme ve `request_key` bağlamıyla açar ve yalnız istenen alanları gönderir; açılamazsa ya da bir alan eksikse ödeme `FAILED` olur (`payment_buyer_unreadable`). Yanıtsız ya da gönderilemeyen başlatma bekletilir ve sonra `ASK` ile sorulur.

Eski gövdeler temizlik işiyle silinir: `cleanup` komutu `ledger.purge_payment_data` çağırır ve sonucu `purgedPaymentData` alanında döner.

### Bildirim ucu

Ayrıntı: `docs/api.md` "Ödeme bildirimleri".

- Gövde ham bayt olarak okunur ve içerik türüne bakılmaz.
- Profildeki imza başlığı gövdeyle birlikte bir zarfa konur. Zarf olay bağlamıyla mühürlenir ve `hook_record` ile saklanır.
- Özet ham gövdenin değil **zarfın** SHA-256 değeridir (sapma 2).
- Gövde sınırı profildedir (simülatör 2 KB, en çok 64 KB). Profili olmayan sağlayıcının (iyzico, PayTR) hesabı 404 alır.
- Hız sınırı yalnız ıskalamaları sayar (bilinmeyen hesap, bozuk zarf), istemci adresi API'nin vekil güvenine göre bulunur. Hesap başına işlenmemiş olay 1000'e ulaşınca 429 döner ve günde bir `HOOK_BACKLOG` bulgusu yazılır.

### Simülatör

`node packages/payments/dist/cli/simulator.js` komutu `QR_MODE=local` ve `QR_SIMULATOR_PORT` ister. Simülatör yalnız 127.0.0.1'e bağlanır ve durumu bellekte tutar.

Yerel olmayan kipte başlamaz. Simülatör uyarlaması yalnız `payments.simulatorEnabled` anahtarı açıkken iş alır; bunu veritabanı uygular ve hizmet aşmaz.

Ödeme sayfası Türkçe ve İngilizcedir, kart alanı yoktur.

Senaryolar:

- `SUCCESS`, `DECLINED`, `ABANDONED`;
- `NOTIFY_DELAYED`, `NOTIFY_TWICE`, `NOTIFY_NEVER`;
- `FORGED_SIGNATURE`;
- `AMOUNT_MORE`, `AMOUNT_LESS`, `CURRENCY_MISMATCH`;
- `CAPTURE_AFTER_EXPIRY`;
- `REFUND_FAILS`, `REFUND_UNKNOWN_THEN_SUCCEEDS`, `REFUND_UNKNOWN_THEN_NOT_FOUND`.

Denetim API'si yalnız testler içindir. Yalnız döngü adresinden gelen ve `X-Sim-Control` başlığında bu çalıştırmanın jetonunu (`RunningSimulator.controlToken` ya da `QR_SIMULATOR_CONTROL_TOKEN`) taşıyan istekleri kabul eder; ötekiler 403 alır.

| Yöntem ve yol                           | İş                                                                                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /control/merchants`               | `{requireBuyer?}`: yeni üye işyeri; kimlik bilgisi JSON'u döner (`merchantId`, `secret`, `requireBuyer` ise `buyerFields: ["name","email"]`) |
| `PUT /control/merchants/{id}/fault`     | `{fault: "TIMEOUT" \| "ERROR" \| null}`: sağlayıcı kapalı                                                                                    |
| `PUT /control/merchants/{id}/behaviour` | `{delayMs, listDelayMs}`: sağlayıcı yavaş (liste ayrı)                                                                                       |
| `POST /control/sessions/{ref}/complete` | `{scenario, delayMs}`: misafirin sayfadaki seçimi                                                                                            |
| `GET /control/sessions/{ref}`           | oturum durumu                                                                                                                                |
| `POST /control/clock`                   | `{advanceMs}`: simülatör saati                                                                                                               |
| `GET /control/notifications`            | gönderilen bildirimler                                                                                                                       |

Alıcı isteyen üye işyeri, başlatmada istenen alanlar yoksa 422 `BUYER_REQUIRED` döner; değerleri saklamaz, yalnız verildiğini (`buyerGiven`) tutar.

### G2b için kesin kurallar

- **Alıcı alanları:** misafir API'si hangi alanların gerektiğini `guest_bill` yanıtındaki `buyerFields` değerinden öğrenir ve misafirden tam bunları, onayıyla ister. Yönetim API'si alanları kimlik bilgisini mühürlemeden önce `requiredBuyerFields(provider, credential)` ile öğrenir ve `set_payment_account`'a `buyer_fields` olarak verir; `null` dönerse kimlik bilgisi reddedilir.
- **Misafir başlatma:** API alıcı verisini kendisi mühürler: `seal(publicKey, JSON, {purpose:'buyer', tenantId, requestKey})`; `requestKey` aynı istekte `guest_start_payment`'a verilen `Idempotency-Key`'dir. Sürüm açık anahtardan (`publicKey.version`) alınır. Mühürlü veri hiçbir zaman istemciden alınmaz.
- **Ödeme hesabı:** kimlik bilgisi `seal(…, {purpose:'credential', tenantId, provider, mode, credentialVersion})` ile mühürlenir; bu dört değer `set_payment_account`'a verilen bağımsız değişkenlerle **birebir** aynı olmalıdır, yoksa hizmet açamaz (`ACCOUNT_UNUSABLE`). `credentialVersion`, `list_payment_accounts` yanıtındaki en büyük `credentialVersion` + 1'dir. Sürüm açık anahtardan alınır, parmak izi `credentialFingerprint` ile. Kimlik bilgisinin gövdesi hiçbir yanıtta, hatada ya da günlükte geri yazılmaz. Simülatör kimlik bilgisinin biçimi `{merchantId: "sim_…", secret, buyerFields?}` olur.
- **Yönlendirme:** `guest_payment` yalnız `PENDING` iken `redirect` değerini taşır; istemci başka durumda yönlendirmez. Oturum hizmetçe açıldığı için başlatma yanıtı `CREATED` olur; istemci yoklar. Vitrin yalnız `https` adresine (yerel kipte, `QR_MODE=local`, geri döngü `http` adresine de) ve yalnız adres biçimindeki yönlendirmeye gider; `PENDING` ödemenin yönlendirmesi bu kurala uymuyorsa misafire "hazırlanıyor" denmez, sayfanın bu cihazda açılamadığı söylenir ve vazgeçme açık kalır (`refused` evresi). Laboratuvar vitrini demoda da tarayıcı testlerinde de yerel kipte çalıştırır (`scripts/lab-env.mjs`), yoksa simülatör sayfası açılmaz.
- **Dönüş sayfası:** `…/odeme/<dönüş kodu>` açılınca API hemen `guest_check_payment` çağırır, ardından `guest_payment_by_return` ile yoklar. Cihazda misafir oturumu yoksa (başka tarayıcı, silinmiş oturum) `GET /v1/pay/{code}` başlıksız çağrılır ve `payment_by_return` yalnız durumu verir; vitrin o zaman yalnız durumu ve "masadaki QR'ı yeniden okutun" yönlendirmesini gösterir.
- **Vazgeçme:** `guest_cancel_payment` çağrılır; hizmet `CANCEL` adımını kendisi yürütür.
- **İade ve bulgular:** `request_refund`, `resolve_refund` ve `list_findings` çağrılır; gönderme ve sorma hizmettedir.
- **Hesap durumu (panel):** `list_payment_accounts` alanları `enabled`, `receivedEvents`, `reconciledThrough`, `unusableAt` gösterilir; `unusableAt` doluysa hesap kullanılamıyor uyarısı verilir.
- **Demo:** laboratuvar simülatörü ve hizmeti başlatır, ancak örnek veride ödeme hesabı yoktur. Hesap G2b veya G3'te eklenince uçtan uca demo çalışır.

### Sapmalar

1. **Bağlam bağlama:** kimlik bilgisi hesap yerine işletme, sağlayıcı, kip ve kimlik bilgisi sürümüne bağlanır, çünkü hesap kimliği mühürlemeden sonra oluşur. Alıcı verisi işletmeye ve ödemenin `request_key` değerine bağlanır, çünkü `qr_runtime` ödeme kimliğini mühürlemeden önce bilmez. Olay yalnız hesaba bağlanır, çünkü `hook_account` işletmeyi vermez.
2. **Olay özeti:** G1 yorumunda "ham gövdenin SHA-256'sı" yazar; uygulamada **zarfın** özeti kullanılır. Aynı gövdenin farklı imzalı sahte kopyası gerçeğini gölgeleyemez.
3. **Yanıt profili:** API uyarlamaları içe aktaramadığı için `acknowledge` yanıtı ana girişteki `HOOK_PROFILES` profilinden verilir. Bir test bunun uyarlamanın yanıtıyla aynı olduğunu kanıtlar.
4. **Arayüz:** `list` yinelenebilir akış değil sayfa (`ListResult`) döner. Uyarlama hesaba bağlanarak (`bind`) kullanılır.
5. **Gönderilmeden çöken iade:** hizmet talep ile gönderim arasında çökerse iade `UNKNOWN` olur ve sorulur. Sağlayıcı "bulunamadı" derse sözleşme gereği 24 saat `UNKNOWN` kalır, sonra `FAILED` olur. Yeniden gönderilmez.
6. **API ve gizli anahtar:** API adı `QR_PAYMENTS_PRIVATE` ile başlayan her değişkeni (büyük-küçük harf ayrımı olmadan) reddeder; değerine bakmaz.
7. **Geçersiz olay sayacı:** örnek başınadır. Birden çok örnekte eşik örnek başına uygulanır.

## G4a: iyzico (test ortamı)

iyzico'nun ortak ödeme sayfası (Checkout Form) için uyarlama. Yalnız test ortamı (`TEST`, `https://sandbox-api.iyzipay.com`) vardır; canlı uyarlama kayıtlı değildir ve canlıya giden kod yolu yoktur. Canlı adresler `packages/payments/src/iyzico/protocol.ts` içindeki `IYZICO_HOSTS` tablosuna ancak test ortamı denemesi ve inceleme sonrasında eklenir. Hizmet uyarlamayı her zaman kaydeder; işin dağıtılmasına `payments.iyzicoEnabled` anahtarı karar verir.

- **Kimlik bilgisi:** panel `{merchantId, secret}` gönderir; iyzico için `merchantId` API anahtarı, `secret` güvenlik anahtarıdır. İkisi de boş olmayan, en çok 128 karakterlik ve `sandbox-` ile başlayan dizgiler olmalıdır. Başka bir şey kimlik bilgisi sayılmaz (400).
- **Alıcı alanları:** iyzico sekiz alanın hepsini ister. Alan kümesine `city` ve `country` eklendi (0013). Uyarlama göndermeden önce denetler ve eksik ya da geçersiz alanda `BUYER_<ALAN>` koduyla reddeder: kimlik numarası 5–50 karakter, e-posta en çok 100 karakter, telefon boşlukları atıldıktan sonra `+` ve 8–15 rakam. Değer uydurulmaz, doldurulmaz.
- **Başlatma:** tutar kuruştan dizgi aritmetiğiyle iki ondalıklı yazılır (`12345` → `"123.45"`), tek çekim (`enabledInstallments: [1]`), sepet tek `VIRTUAL` kalemdir. Misafir yalnız `https://sandbox-cpp.iyzipay.com` kökenine gönderilir; başka adres `unknown refused_host` olur.
- **Durum:** jetonla sorulur (`classifyRetrieve`). `SUCCESS` ve `fraudStatus 1` → `CAPTURED` (`price`), `0` → `PENDING`, `-1` → `FAILED`; `FAILURE` → `FAILED`; diğer durumlar `PENDING`. `failure` yanıtında 5086/5087/5122 → bulunamadı (5122: bu jeton için tamamlanmış ödeme yok); diğer hata kodları `unknown` (süresi dolmuş jetonun yanıtı henüz doğrulanmadı).
- **Kapatma ve yeniden açma yok:** `cancel` ve `resumeSession` yeteneği yoktur. iyzico'nun jetonu kendi süresiyle (örnekte 1800 sn) biter.
- **İade:** önce jetonla ödeme okunur (iyzico `paymentId`), sonra tutar bazlı iade (`/v2/payment/refund`). Aynı gün "gün sonu gerekli" (10223) yanıtı ödenen tutarın tamamı içinse ödeme iptal edilir (`/payment/cancel`). Sonucu bilinmeyen yazma `unknown` olur, tekrarlanmaz.
- **Mutabakat:** günlük liste ödemeyi jetonla değil `paymentId` ile adlandırır; mutabakat eşleştiremeyeceği için `list` yeteneği kapalıdır.
- **Doğrulanmamış maddeler:** `pnpm --filter @qr/payments iyzico:probe -- --out rapor.json` hesap sahibinin kendi terminalinde test anahtarlarıyla (gizli girdi) çalıştırılır; rapor anahtar ve kart verisi içermez.

### Test hesabında doğrulananlar (15 Aralık 2026)

- **Tamamlanmış ödemesi olmayan jeton:** ödeme sorgusu HTTP 200 ve `status: failure`, `errorCode 5122` ("Gönderilen tokena ait ödeme bilgisi bulunamadı") döner, imza yoktur. Aynı yanıt başlatmadan hemen sonra, reddedilen kartın ardından ve 253 sn sonra da alınır. Reddedilen karttan sonra aynı sayfa başka kart kabul eder; yani ret kesin değildir ve `FAILURE` olarak bildirilmez.
- **Ödenmiş sayfa:** `status success`, `paymentStatus "SUCCESS"`, `fraudStatus 1`, `basketId` bizimki, `paymentId` rakamlardan oluşan dizgi, `price`/`paidPrice` JSON sayısı. İmza belgelenen kuralla doğrulandı; başlatma ve iade (v2) yanıtlarının imzaları da doğrulandı. `tokenExpireTime` `"1800"` dizgisidir.
- **Raporlama çalışıyor:** GET yalnız `randomKey` + yol ile imzalanınca kabul edilir; yola `{}` eklenirse HTTP 401 (`errorCode 8`) gelir. `paymentId` JSON sayısı, `paymentStatus` 1, `basketId` bizim değil iyzico'nun kendi numarasıdır. `createdDate` `Z` ile biter ama saat değeri UTC değil Türkiye saatidir. `refunds[]` kaydında `refundConversationId` bizim iade kimliğimizdir ve başarılı iadede `refundStatus` `1` sayısıdır. Günlük listede satırlar `transactionType "PAYMENT"`, `transactionDate "yyyy-MM-dd HH:mm:ss"`, `transactionStatus 2`; `conversationId` ve `basketId` bizimkidir.
- **İade (v2) yanıtı:** başarıda `paymentId` dizge, `price` sayı, `conversationId` bizim iade kimliğimiz, `retryable false`, imza doğrulandı.

Bunlardan çıkan iki kural:

- 5122 "ödeme yok" demektir (bulunamadı).
- Süresi dolan ve sağlayıcıda ödemesi bulunmayan ödeme `EXPIRED` olur ve oturum ömrü sonunda bir kez daha sorulur (geç tahsil yolu). Sağlayıcı ödemeyi hâlâ bekliyor (`PENDING`) diyorsa ödeme beklemeye devam eder.

Süresi dolmuş bağlantı da aynı yanıtı verir: başlatmadan 64 dakika sonra sorulan, hiç ödenmemiş bağlantı HTTP 200 ve `5122` döndürdü (15 Aralık 2026, deneme aracı `--token`).

Hâlâ doğrulanmayanlar: bildirim (webhook) ve imza başlığı; 3DS/SMS akışı; reddedilen ödemenin `FAILURE` olarak hiç bildirilip bildirilmediği; iptal (cancel) ve 10223.

### G4a düzeltmeleri (bağımsız inceleme sonrası)

- **Kapatılamayan oturuma geç soru (0014):** iyzico'nun ödeme sayfası bizce kapatılamaz; ödemeyi `FAILED`, `EXPIRED` veya `CANCELLED` yazdıktan sonra misafir aynı sayfadan hâlâ ödeyebilir. Bu yüzden uyarlama, oturumunun bitişten sonra ne kadar ödenebilir kaldığını söyler (`sessionOutlivesMs`; iyzico'da `IYZICO_SESSION_OUTLIVES_MS` = 35 dakika: 30 dakikalık jeton ve 5 dakika pay; simülatörde yok). Sağlayıcı başvurusu olan bir ödeme böyle bir uyarlamayla ödenmeden biterse `recheck_at = bitiş + bu süre` yazılır. Süre geçince ödeme hizmete bir kez daha verilir (`RECHECK`) ve sağlayıcıya sorulur: `CAPTURED` ise mevcut geç tahsil yolu kullanılır (dağıtım bir kez); başka kesin yanıtta (başarısız, süre sonrası hâlâ bekliyor, bulunamadı) yalnız `recheck_at` silinir; yanıt alınamazsa her zamanki geri çekilmeyle tekrar sorulur, `recheck_at`'ten 24 saat sonra tek bir `PROVIDER_RECHECK_UNRESOLVED` bulgusu yazılır ve soru bırakılır. Ödeme herhangi bir yoldan `CAPTURED` olursa `recheck_at` silinir. Anahtarı kapalı sağlayıcının soruları bekler ve `BLOCKED` olarak bildirilir.
- **İade yazmaları:** iade ve iptal yanıtı ancak HTTP durumu 500'den küçükse, hata kodu varsa ve kod hız sınırı (50000) değilse `failed` sayılır; kalan her şey `unknown` olur. Başarılı iptal yanıtında `conversationId` ve `price` varsa bizim iade kimliğimize ve ödenen tutara eşit olmalıdır, değilse `unknown`.
- **İade sorgusu:** raporlamada bulunan ama durumu boş veya eksik iade `pending` sayılır, asla bulunamadı değil. Raporlamada `1` sayısı, `'1'` ve `SUCCESS` (her harf boyutu) `succeeded` sayılır, `FAILURE` dahil kalan her durum `pending` kalır (yanlış bir `failed` yeniden iade denetirdi); okunamayan bir iade/iptal kaydı varken bizim kimliğimizle eşleşen okunabilir kayıt yoksa sonuç `not_found` değil `unknown` (`malformed`) olur.
- **Raporlamadan tahsil:** jetonu olmayan ödemede raporlama ödemeyi iyzico'nun `paymentId`'si ile adlandırır; arayüz başvuru ister ve yanlış türde başvuru saklanmamalıdır. Bu yüzden yalnız raporlamadan görülen `CAPTURED` yanıtı `unknown` olur (ödeme sorulmaya devam eder). Jetonsuz iadede raporlama okuması tek denemedir; yazmanın en kötü süresi üç tek denemedir.
- **Deneme aracı:** imzalar sınıflandırmadan bağımsız denetlenir (`verified`, `wrong`, `absent`, `not_checked(<neden>)`). İsteğe bağlı olarak başarısız test kartından sonra durum okunur ve aynı sayfanın yeni kart kabul edip etmediği (y/n) kaydedilir. Hiç ödenmeyen ikinci bir sayfanın jetonu çalışmanın sonunda yeniden sorulur (başlatmadan bu yana geçen saniye ile); `--token <jeton>` ile yalnız o jeton sorulur, süresi dolmuş jetonun yanıtı böyle kaydedilir. Rapor dosyası yalnız sahibince okunur (0600); var olan dosyanın izni yazmadan önce daraltılır.

## Yeni sağlayıcı eklemek

Çekirdek kod bir sağlayıcının adını koşulda kullanmaz; sağlayıcının tanımına (descriptor) sorar. Yeni bir sağlayıcı şu adımlarla eklenir:

1. **Klasör:** `packages/payments/src/<sağlayıcı>/` açılır. Sağlayıcıya özel her şey (protokol, istemci, eşleme, iade) burada kalır.
2. **Tanımın panele açık yarısı:** `packages/domain/src/payment-provider-forms.ts` içinde sağlayıcının formu (`provider`, doğrulanmış uyarlaması olan `modes`, iki kimlik alanının `labelKey` değerleri) yazılır ve `PROVIDER_FORMS` listesine eklenir. Panel `@qr/payments`'a bağlı olmadığı için bu yarıyı buradan okur. Sağlayıcı adı `PAYMENT_PROVIDERS` listesinde yoksa oraya ve veritabanının sağlayıcı kurallarına (yeni geçiş) eklenir.
3. **Tanım:** `<sağlayıcı>/descriptor.ts` içinde `ProviderDescriptor` yazılır: formun alanları, `parseCredential(raw, mode)`, `buyerFields(credential, mode)` ve bildirim profili (`hookProfile`). Bu dosya yalnız düz veri ve saf işlev içerir; HTTP istemcisine ulaşmaz (ana giriş noktası onu kullanır).
4. **Tanım listesi:** `packages/payments/src/providers.ts` içindeki `PROVIDER_DESCRIPTORS` listesine bir satır eklenir. Bildirim profilleri (`HOOK_PROFILES`), gereken alıcı alanları (`requiredBuyerFields`) ve yönetim API'sinin doğrulanmış uyarlama denetimi bu listeden türer.
5. **Uyarlama:** `<sağlayıcı>/adapter.ts` içinde `ProviderAdapter` yazılır (`capabilities`, `sessionOutlivesMs`, `bind`, `acknowledge`) ve `@qr/payments/service` girişinden dışa verilir. Sonucu kanıtlanmayan her yanıt `unknown` olur.
6. **Kayıt satırı:** `apps/worker/src/payments/main.ts` içindeki `buildRegistry` uyarlamayı açıkça oluşturur.
7. **Platform anahtarı:** sağlayıcının `payments.<sağlayıcı>Enabled` anahtarı ve `ledger.mode_enabled` içindeki karşılığı yoksa yeni bir geçişle eklenir. Anahtar kapalıyken iş dağıtılmaz ve hesap yazılamaz.
8. **Panel metinleri:** `payAccount.provider.<SAĞLAYICI>` ve formun adlandırdığı iki alan etiketi panelin Türkçe ve İngilizce kataloglarına eklenir. Panel testi her etiketin iki katalogda da olduğunu denetler.
9. **Testler:** uyarlamanın birim testleri (sahte `fetch` ile), tanım testi (`descriptors.test.ts`), hesap kaydı ve bildirim ucu için API testleri, ödeme hizmeti için tümleşik test.
