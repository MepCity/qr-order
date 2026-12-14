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
- **Mühürleme**: X25519 + HKDF-SHA-256 + AES-256-GCM (Node `crypto`, ek bağımlılık yok). Açık anahtar API'de, özel anahtar yalnız ödeme hizmetinde. Ek doğrulama verisi (AAD) işletme ve hesap kimliğidir; şifreli metin başka hesaba taşınamaz. Anahtarlar sürüm numaralıdır, döndürülebilir. Panelde hesap için yalnız parmak izi ve tanımlanma zamanı görünür. Devre dışı bırakılan hesabın bilgisi iade süresi (varsayılan 400 gün) boyunca saklanır.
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

- `POST /v1/hooks/payments/{accountId}`: gövde sınırı 64 KB; bilinmeyen hesap 404. Olay `payment_events` tablosuna yazılır (gövde özetiyle tekil). Hız sınırı hesap ve IP başınadır ve yalnız kaydı korur; doğrulanmış sağlayıcı trafiğini düşürmeyecek kadar geniştir, ödeme hizmeti geçersiz imzalı olayları sayar ve eşik aşılınca uyarı üretir.
- Olaydan yalnız izinli alanlar ayrıştırılıp saklanır (referans, tutar, para birimi, durum, zaman). Ham gövde mühürlü tutulur ve 30 gün sonra silinir; özeti kalır.
- Ödeme hizmetinin adımları: (a) `CREATED` ödemelerin oturumunu açar, (b) olayları doğrular ve işler, (c) süresi geçen `PENDING` ödemeleri sorar, (d) `REQUESTED` iadeleri gönderir, `UNKNOWN` iadeleri sorar, (e) günlük mutabakatı çalıştırır, (f) bekleme sınırı dolmuş ön ödemeli turları reddeder (`expire_prepaid_rounds`), (g) vazgeçme istenmiş ödemeleri sorar. Her adım `FOR UPDATE SKIP LOCKED` ile; birden çok örnek güvenle çalışır. Sağlayıcı çağrısı veritabanı işlemi açıkken yapılmaz: önce "gönderiliyor" yazılır, sonra çağrılır, sonra sonuç yazılır.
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
- Defter kodu `public` tablolarına doğrudan dokunmaz. Turlar, ziyaretler, ayarlar, `outbox`, akış ve tahsil satırları için `public.ledger_*` köprülerini kullanır. Köprüler `qr_owner`'a ait, SECURITY DEFINER'dır ve yalnız `qr_ledger` çalıştırabilir. Ters yönde `public` kodu `ledger.round_refunded`, `round_held`, `visit_paying` ve `guest_payments_token` işlevlerini çağırır.
- Giriş rolleri `qr_payments` ve `qr_hooks`, diğer giriş rolleri gibi kurulur: parolalar `QR_PAYMENTS_PASSWORD` ve `QR_HOOKS_PASSWORD`, yalnız `CONNECT` hakkı, parametre günlüğü kapalı. Hiçbir giriş rolünün defter tablolarında hakkı yoktur; her şey işlevlerden geçer.
- Ödeme hizmetinin işlevleri kiracılar arası çalışır. Satırı kimliğiyle bulur, sonra `ledger.enter_tenant` ile `qr.tenant` değerini işlem boyunca o satırın kiracısına ayarlar. İşlev bitince eski değer geri yüklenmez; aynı işlemde başka kiracıya giren sonraki işlev değeri değiştirir.
- Hizmet ve bildirim işlevleri oturum rolünü denetler (`session_user`, `ledger.session_check`). Üst kullanıcının `SET ROLE qr_payments` yapması yetmez (42501).
- Yetkilerin rollere dağılımı:

| Rol            | Çalıştırabildiği işlevler                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `qr_runtime`   | `guest_start_payment`, `guest_payment`, `guest_payment_by_return`, `guest_cancel_payment`, `guest_bill`                                                                                                                          |
| `qr_staff`     | `list_payments`, `payment_detail`, `list_refunds`, `request_refund`, `record_manual_refund`, `day_report`, `list_payment_accounts`, `set_payment_account`, `disable_payment_account`, `list_findings`                            |
| `qr_payments`  | `claim_payments`, `mark_session_opened`, `record_outcome`, `claim_refunds`, `complete_refund`, `claim_events`, `expire_prepaid_rounds`, `mark_event`, `find_payment`, `reconcile_accounts`, `reconcile_window`, `record_finding` |
| `qr_hooks`     | `hook_account`, `hook_record`                                                                                                                                                                                                    |
| `qr_worker`    | `purge_payment_data` (ayrıca E'deki `visit_busy`)                                                                                                                                                                                |
| `qr_platform`  | `set_platform_switch` (`qr_owner` kalıtımla)                                                                                                                                                                                     |
| `qr_owner`     | `round_refunded`, `round_held`, `guest_payments_token`, `visit_paying` (borç tanımları, hesap, ETag)                                                                                                                             |
| `qr_directory` | `visit_paying` (`visit_busy` içinden); `public.ledger_waiting_rounds` köprüsünün sahibi (kiracılar arası bekleyen ön ödemeli turlar, yalnız `qr_ledger` çağırır)                                                                 |

### Ödeme hizmeti için kurallar (G2)

- **Her hizmet çağrısı kendi işlemidir.** `claim_*`, `mark_session_opened`, `record_outcome`, `complete_refund`, `expire_prepaid_rounds`, `mark_event` ayrı ayrı ve otomatik onayla (ya da her biri tek `BEGIN … COMMIT` içinde) çağrılır. Nedeni `qr.tenant`: işlevler satırın kiracısına `ledger.enter_tenant` ile girer ve değeri işlem sonuna kadar bırakır; iki çağrıyı aynı işlemde birleştirmek ikinciyi ilkinin kiracısında başlatır ve kilitleri gereksiz uzatır. İşlemler READ COMMITTED olmalıdır (`write_check`).
- **Sağlayıcı çağrısı yalnız talep eden işlem onaylandıktan sonra yapılır.** `claim_*` satırı kiralar (ve iadeyi `SENDING` yapar) ve işlem biter; sağlayıcıyla konuşma bundan sonra, sonucu yazma ayrı bir işlemdir. Açık işlem içinde ağ çağrısı yapılmaz.
- **`amount` anlamı:** veritabanındaki ve `record_outcome`'a verilen tutar siparişe karşılık tahsil edilen tutardır; taksit veya finansman farkı gibi sağlayıcının eklediği ücretler dahil değildir. Uyarlama sağlayıcının yanıtını bu anlama çevirir (ör. iyzico `paidPrice` değil `price`; doğrulanacak).
- **Olay kimliği:** bir sonucu bildirimden çıkaran hizmet `record_outcome(…, event)` ile olay kimliğini verir; ödemede `outcome_event_id` olarak saklanır ve denetlenebilir. Olay ödemenin hesabına ait olmalıdır (`payments_event`). Ardından olayı `mark_event` ile `PROCESSED` yapar.
- **Sonuçlara göre hizmetin yaptığı:**
  - `claim_payments`: `OPEN` → sağlayıcı oturumu açılır, `mark_session_opened`; `ASK` → sağlayıcıya sorulur, kesin yanıt `record_outcome` ile yazılır, yanıt yoksa bir şey yazılmaz (kira dolunca yeniden alınır); `EXPIRE` → `record_outcome(EXPIRED)`; `CANCEL` → sağlayıcıya sorulur, ödenmemişse uyarlama destekliyorsa oturum kapatılır ve `record_outcome(CANCELLED)`, ödenmişse `record_outcome(CAPTURED, …)`; `BLOCKED` → hesabın sağlayıcısı veya kipi platformda kapalı, iş alınmadı: hizmet uyarı günlüğü yazar, kimlik bilgisi gelmez.
  - `record_outcome` sonucu: `CAPTURED` (`mismatch` alanı `AMOUNT`, `CURRENCY` ya da boş), `FAILED`, `EXPIRED`, `CANCELLED`, `UNCHANGED` → bitti; `REFERENCE_MISMATCH`, `REFERENCE_CONFLICT` → bulgu yazıldı, bu olay için son: olay `PROCESSED` yapılır, ödeme insana bırakılır.
  - `mark_session_opened` sonucu: `OPENED`, `UNCHANGED`, `ENDED` (ödeme bu arada bitmiş: oturum kapatılabilir), `REFERENCE_CONFLICT` (referans başka ödemenin: bulgu yazıldı, ödeme `CREATED` kalır, sonra `ASK` ile sorulur).
  - `claim_refunds`: `SEND` → sağlayıcıya gönderilir, `complete_refund`; `ASK` → sorulur; `BLOCKED` → yukarıdaki gibi.
  - `complete_refund` sonucu `retryId` taşıyorsa yeni bir otomatik iade açılmıştır; zamanı gelince `claim_refunds` onu verir.
  - `expire_prepaid_rounds(batch)`: dakikada bir çağrılır; `REJECTED`, `WAITING`, `BUSY` (ziyaret başka işlemde kilitli, sonra), `UNCHANGED` döner.
- **`UNKNOWN` iade kuralı:** belirsiz iade yeniden gönderilmez, sorulur. Sağlayıcı "bulunamadı" derse hizmet `complete_refund(…, 'NOT_FOUND')` çağırır; gönderimin üzerinden 24 saat geçmişse iade `FAILED` olur (otomatikse yeniden denenir), geçmemişse `UNKNOWN` kalır.
- **Misafir vazgeçince** hizmet, uyarlama destekliyorsa sağlayıcı oturumunu kapatır; desteklemiyorsa oturum kendi süresiyle (bizim süre − 2 dk) biter.

### İşlevler (hepsi `ledger.` şemasında)

Bütün tutarlar kuruştur (`bigint`, `…Minor`). JSON alan adları camelCase'tir. Personel işlevleri `identity.enter_staff` oturumu ister; izin denetimi `identity.permits` ile yapılır. Misafir işlevleri E'deki gibi `qr.tenant` ve oturum özeti ister.

**Misafir (`qr_runtime`)**

- `guest_start_payment(session_hash, request_key uuid, pay_scope 'OWN'|'TABLE'|'ROUND', round uuid = NULL, amount bigint = NULL, buyer bytea = NULL, buyer_key_version int = NULL) → ödeme JSON`.
  - `amount` NULL ise kapsamın ayrılabilir tamamı alınır. Tutar en az `minAmountMinor`'dır, ancak her şeyi ödüyorsa daha az olabilir. Kapsamın turlarına eskiden yeniye ayrılır.
  - Bekleyen ön ödemeli tur yalnız `ROUND` kapsamıyla ve tam tutarla ödenir.
  - Noktada çevrimiçi ödeme kapalıysa, etkin hesap yoksa ya da hesabın sağlayıcısı veya kipi platformda kapalıysa `payments_online_disabled` verir.
  - Aynı `request_key` aynı ödemeyi döndürür; anahtar farklı bir istekle gelirse `payments_request_key_reused` verir.
- `guest_payment(session_hash, payment) → JSON | NULL`, `guest_payment_by_return(session_hash, return_code) → JSON | NULL`: yalnız oturumun ziyaretindeki ödemeler; başka ziyaretin ödemesi için NULL döner.
- `guest_cancel_payment(session_hash, payment) → JSON | NULL`: yalnız ödemeyi başlatan misafir; başkası (aynı masadan bile) NULL alır. `CREATED` ödeme hemen `CANCELLED` olur, ön ödemeli tur `PAYMENT_CANCELLED` ile reddedilir. `PENDING` ödemede yalnız istek yazılır (`cancel_requested_at`, misafire `cancelRequested: true`), ödeme hizmeti uyarılır. Tekrar aynı yanıtı döndürür; başka biçimde bitmiş ödeme `payments_transition` verir.
- `guest_bill(session_hash) → JSON`:
  - `currency`, `online`, `minAmountMinor`;
  - `own[]`: kendi turları, her biri `roundId`, `number`, `state`, `totalMinor`, `payableMinor`, `availableMinor`;
  - `ownPayableMinor`, `othersPayableMinor` (diğerleri tek toplam olarak), `tablePayableMinor`, `tableAvailableMinor`, `heldMinor`;
  - `payments[]`.
- `guest_bill` içindeki `online`, platformda açık bir hesap yoksa `false` olur.
- Misafirin gördüğü ödeme alanları: `id`, `version`, `state`, `scope`, `roundId`, `amountMinor`, `currency`, `createdAt`, `expiresAt`, `returnCode`, `redirect` (yalnız `PENDING` iken), `cancelRequested`. Sağlayıcı referansı, sipariş kodu ve hesap gösterilmez.

**Personel (`qr_staff`)**

- `list_payments(branch, day = NULL, before_at = NULL, before_id = NULL, page_size = NULL)` ve `list_refunds(…)` (`payments.read`).
  - Yanıt: `{items, next}`. `next` değeri `{createdAt, id}` imlecidir.
  - Sayfa boyutu 1–100, varsayılan 50. İmleç yarım verilirse `payments_page` hatası döner.
- `payment_detail(payment) → JSON | NULL` (`payments.read`). Ödeme JSON'u ile birlikte gelir:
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
- `record_manual_refund(round, expected_version, method, amount, reason, reference = NULL) → iade JSON` (`payments.refund`). Kaynak `MANUAL`'dır, kayıt doğrudan `SUCCEEDED` doğar. Tutar en çok `−round_due` olabilir.
- `day_report(branch, day) → JSON` (`payments.read`). Alanlar:
  - `settlements[]`: `{source, method, afterClose, count, amountMinor}`;
  - `payableMinor`, `refundDebtMinor`;
  - `captures`: `{count, amountMinor, requestedMinor, unallocatedMinor, afterCloseMinor, lateCount, mismatchCount, otherCurrencyCount}`. Tutarlar sağlayıcının tahsil ettiğidir ve yalnız şubenin para biriminde tahsil edilenleri toplar; başka para birimindekiler `otherCurrencyCount` ile sayılır (tamamı iade edilir);
  - `refunds[]`: `{source, method, currency, count, amountMinor}`;
  - `pendingPayments`, `pendingRefunds`;
  - `stuckRefunds[]`: beş denemede de başarısız olan otomatik iadeler;
  - `unallocated[]`: `{paymentId, amountMinor, currency}`.
  - Elle tahsil kendi iş gününe, sağlayıcı payı tahsil anının iş gününe yazılır (05:00 kuralı).
- `list_payment_accounts()`, `set_payment_account(provider, mode, credential bytea, key_version, fingerprint)`, `disable_payment_account(account, expected_version)` (`payments.configure`).
  - Aynı sağlayıcı ve kiple gelen yazma kimlik bilgisini döndürür (rotasyon). Farklı sağlayıcı veya kip eski hesabı kapatır ve yenisini açar.
  - Kimlik bilgisi hiçbir yanıtta dönmez.
- `list_findings(before_at = NULL, before_id = NULL, page_size = NULL)` (`payments.read`).

**Ödeme hizmeti (`qr_payments`)**

- `claim_payments(batch 1–100, lease_seconds 5–600 = 60)`: `SKIP LOCKED` ile kilitlenmemiş ödemeleri alır. Her satır bir `action` taşır:
  - `OPEN`: hiç denenmemiş `CREATED` ödeme;
  - `CANCEL`: misafirin vazgeçmek istediği `PENDING` ödeme;
  - `ASK`: denenmiş `CREATED` ya da süresi geçmiş `PENDING` ödeme;
  - `EXPIRE`: hiç denenmemiş, süresi geçmiş `CREATED` ödeme;
  - `BLOCKED`: sağlayıcısı veya kipi platformda kapalı, açık ödemesi olan hesap başına bir satır (ödeme yok, kimlik bilgisi yok, kiralama yok).
  - Satırlar hesabın mühürlü kimlik bilgisiyle ve alıcı verisiyle gelir.
- `mark_session_opened(payment, reference, redirect jsonb)`: `CREATED` ödemeyi `PENDING` yapar ve alıcı verisini siler. Sonuç `OPENED`, `UNCHANGED`, `ENDED` ya da `REFERENCE_CONFLICT`'tir.
- `record_outcome(payment, outcome 'CAPTURED'|'FAILED'|'EXPIRED'|'CANCELLED', amount = NULL, currency = NULL, reference = NULL, occurred_at = NULL, event = NULL)`:
  - `CAPTURED` tutar ve para birimi ister (`payments_outcome`); karar 55'e göre her zaman tahsil yazılır, dağıtım kuralı uygulanır, kalan için otomatik iade açılır (`UNALLOCATED`), `outbox` kaydına `PAYMENT_CAPTURED` (tahsil edilen ve istenen tutarla) yazılır.
  - `captured_at = greatest(ödemenin oluşma anı, least(sağlayıcının zamanı, now()))`; iş günü buna göre (05:00 kuralı).
  - `CANCELLED` yalnız vazgeçme istenmiş ödemeye yazılır (`payments_outcome`).
  - `CAPTURED` ödemeye gelen `FAILED`/`EXPIRED`/`CANCELLED`: değişiklik yok (`UNCHANGED`) ve `STATE_MISMATCH` bulgusu.
  - Referans başka ödemenindeyse ya da ödemenin kendi referansından farklıysa: değişiklik yok, `REFERENCE_CONFLICT` bulgusu, sonuç `REFERENCE_CONFLICT` ya da `REFERENCE_MISMATCH`.
- `claim_refunds(batch, lease)`:
  - `SEND`: zamanı gelmiş (`not_before`) `REQUESTED` iade aynı işlemde `SENDING` yapılır.
  - `ASK`: `UNKNOWN` iade ile kirası dolmuş `SENDING` iade. Kirası dolan `SENDING` önce `UNKNOWN` olur ve yeniden gönderilmez.
  - `BLOCKED`: `claim_payments`'taki gibi.
- `complete_refund(refund, outcome 'SUCCEEDED'|'FAILED'|'UNKNOWN'|'NOT_FOUND', ref = NULL)`. `REQUESTED` iade yalnız `FAILED` olabilir. `NOT_FOUND` yukarıdaki 24 saat kuralıyla `FAILED` ya da `UNKNOWN` olur. `SUCCEEDED` olunca `outbox` kaydına `REFUND_SUCCEEDED` yazılır. Başarısız otomatik iade için yeniden deneme (`attempt_no` 2–5, `not_before`, `retry_of`) ya da `REFUND_STUCK` bulgusu aynı işlemde yazılır.
- `claim_events(batch, lease)` (her satır `action` `CHECK`, kapalı hesap için `BLOCKED`) ve `mark_event(event, 'PROCESSED'|'INVALID', invalid_reason, reference, amount, currency, status, at)`: olay bir kez işlenir.
- `expire_prepaid_rounds(batch 1–100)`: bekleme sınırı içinde ödemesi kalmamış ön ödemeli turları `PAYMENT_TIMEOUT` ile reddeder (karar 56). Ziyareti `SKIP LOCKED` ile alır, her denetimi kilit altında yineler; tekrar çağrılması zararsızdır.
- `find_payment(account, reference_or_order_code)`.
- Mutabakat: `reconcile_accounts()` ve `reconcile_window(account, from, to)` (pencere en çok 3 gün).
- `record_finding(account, kind, dedupe, payment, refund, reference, day, details jsonb) → boolean`:
  - `details` yalnız `FINDING_DETAIL_KEYS` anahtarlarını taşıyabilir; değerler sayı ya da en çok 64 karakterlik metindir.
  - Aynı `dedupe` anahtarı ikinci bulgu yazmaz.

**Bildirim, temizlik ve platform**

- `hook_account(account) → provider | NULL`.
- `hook_record(account, digest, body_sealed, key_version) → true | false | NULL`: yeni olay, aynı gövde ya da bilinmeyen hesap.
- `purge_payment_data(batch) → int` (`qr_worker`): 30 günden eski olay gövdelerini ve 400 günden uzun süredir kapalı hesapların kimlik bilgisini siler.
- `set_platform_switch(setting 'payments.liveEnabled'|'payments.simulatorEnabled', enabled) → boolean` (`qr_platform`); başka ad `payments_platform_switch` (22023). Yerel laboratuvarda örnek veri yazılırken simülatör anahtarı açılır (`packages/sample-data/src/cli/seed.ts`); testlerde `payments-support.ts` içindeki `world()` açar.

### E işlevlerinde değişenler

- `record_manual_settlement(round, version, method, amount, reference = NULL, force = false)`:
  - Kısmi tutar kabul edilir; üst sınır `round_payable`'dır.
  - Ödenecek bir şey yoksa `round_settlements_nothing_due` döner (E'deki `round_settlements_once` yerine).
  - Tur bekleme sınırı içindeki bir ödemenin ayırmasını taşıyorsa ve `force` verilmemişse `round_settlements_payment_in_progress` döner.
- `guest_withdraw_round` aynı durumda `rounds_payment_in_progress` verir (misafir API'si 409 `PAYMENT_IN_PROGRESS`).
- `visit_busy` artık açık ödemeyi de sayar; sayım bekleme sınırında (bitiş + 5 dk) biter.
- `close_visit(force = true)` bekleme sınırı içinde ödemesi olan ziyareti kapatmaz.
- Tahsil satırlarının, ayırmaların ve iade dağıtımlarının turu, satırın ziyaretine aittir: bileşik yabancı anahtarlar `(tenant_id, visit_id, round_id) → rounds` ve `(tenant_id, visit_id, payment_id) → payments`.
- `visit_detail` yanıtına şu alanlar eklenir:
  - ziyaret düzeyinde `payableMinor`;
  - her turda `payableMinor`, `heldMinor` ve `settlements[]`;
  - turun `endReasonCode` alanı.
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

| Kısıt                                                                                                                   | HTTP | Kod                   |
| ----------------------------------------------------------------------------------------------------------------------- | ---- | --------------------- |
| `payments_scope`, `payments_request_key_required`, `payments_buyer_data`, `payments_page`, `payment_accounts_*` (biçim) | 400  | `INVALID_REQUEST`     |
| `payments_request_key_reused`                                                                                           | 409  | `REQUEST_KEY_REUSED`  |
| `payments_online_disabled`                                                                                              | 409  | `ONLINE_DISABLED`     |
| `payments_limit`                                                                                                        | 429  | `PAYMENT_LIMIT`       |
| `payments_nothing_due`, `round_settlements_nothing_due`                                                                 | 409  | `NOTHING_DUE`         |
| `payments_amount_range`, `refunds_amount`                                                                               | 422  | `AMOUNT_OUT_OF_RANGE` |
| `payments_transition`                                                                                                   | 409  | `INVALID_TRANSITION`  |
| `payments_version`, `payment_accounts_version`                                                                          | 412  | `VERSION_MISMATCH`    |
| `refunds_one_open`                                                                                                      | 409  | `REFUND_IN_PROGRESS`  |
| `refunds_not_captured`                                                                                                  | 409  | `NOT_CAPTURED`        |
| `refunds_nothing_owed`                                                                                                  | 409  | `NO_REFUND_DUE`       |
| `refunds_method`                                                                                                        | 422  | `INVALID_METHOD`      |
| `refunds_account_unavailable`                                                                                           | 409  | `ACCOUNT_UNAVAILABLE` |
| `payment_accounts_live_disabled`                                                                                        | 409  | `LIVE_DISABLED`       |
| `payment_accounts_simulator_disabled`                                                                                   | 409  | `SIMULATOR_DISABLED`  |
| `payment_accounts_one_active`, `payments_provider_ref`                                                                  | 409  | `TRY_AGAIN`           |
| `round_settlements_payment_in_progress`, `rounds_payment_in_progress`                                                   | 409  | `PAYMENT_IN_PROGRESS` |
| `visits_closed`                                                                                                         | 409  | `VISIT_CLOSED`        |

Yalnız hizmetin ya da sistemin karşılaşacağı hatalar 500 olarak kalır: `payment_events_*`, `payments_claim`, `payments_window`, `payments_outcome`, `payments_event`, `refunds_outcome` ve `payments_platform_switch`.

HTTP eşlemesi bugün API'de olanlar: elle tahsilin `round_settlements_nothing_due` → `NOTHING_DUE`, `round_settlements_payment_in_progress` → `PAYMENT_IN_PROGRESS` (yönetim) ve geri çekmenin `rounds_payment_in_progress` → `PAYMENT_IN_PROGRESS` (misafir). Tablodaki diğer adlar (`payments_*`, `refunds_*`, `payment_accounts_*`, `visits_closed` ödeme yolunda) G2'de uçlarıyla birlikte bağlanır; o güne kadar hiçbir uç onları çağırmaz.
