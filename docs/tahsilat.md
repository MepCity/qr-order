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
- `LIVE` kipli hesap, platform düzeyinde açık bir anahtar olmadan oluşturulamaz (I aşamasında açılır).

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
- Son durumdaki ödemede etkin ayırma kalmaz.
- `EXPIRED`, `FAILED` veya `CANCELLED` bir ödeme için sonradan doğrulanmış tahsil gelirse ödeme `CAPTURED` olur (**geç tahsil**) ve dağıtım kuralı işler.
- İade edilen tutar ödemenin durumunu değiştirmez; "iade edilen" toplamı işlevle hesaplanır.

**İade**: `REQUESTED ─► SENDING ─► SUCCEEDED | FAILED | UNKNOWN`. `UNKNOWN` (zaman aşımı, belirsiz yanıt) yeniden gönderilmez; önce sağlayıcıya sorulur ve sonuca göre `SUCCEEDED` veya `FAILED` olur. Yeni iade kaydı yalnız kesin `FAILED` sonrasında açılabilir. `REQUESTED`, `SENDING` ve `UNKNOWN` iadeler borç hesabında gönderilmiş sayılır (aynı para iki kez iade edilmesin).

## Dağıtım (para turlara nasıl yazılır)

Tahsil doğrulandığında tek işlemde, kilit sırası E ile aynı (ziyaret → tur → …):

1. Ödemenin kapsamındaki her tur için tahsil satırı = `min(ayırma, o anki round_payable)`. Ödeme sürerken kalem iptal edilmiş ya da tur kapanmış olabilir.
2. Geç tahsilde ayırma kalmamıştır; tutar **yalnız ödemenin özgün kapsamındaki turlara**, aynı sınırla yazılır. Başka misafirin turuna para yazılmaz.
3. Yazılamayan her kuruş **dağıtılmamış** kalır; onun için otomatik iade kaydı (`REQUESTED`, neden `UNALLOCATED`) açılır ve panelde uyarı olarak görünür.
4. Ön ödemeli tur, `round_payable` sıfırlanınca `ACCEPTED` olur ve fişleri üretilir (E'deki tek kapının ikinci girişi). Ön ödeme her zaman tam tutardır.
5. Değişmez: `ödeme tutarı = tahsil satırları + dağıtılmamış`; bir turun tahsil satırları toplamı − iadeleri, tur değerini aşmaz.

### Çakışmalar

- Etkin ayırması olan turu misafir geri çekemez (`PAYMENT_IN_PROGRESS`); önce ödemeden vazgeçer.
- Etkin ayırması olan tura elle tahsil `PAYMENT_IN_PROGRESS` ile reddedilir. `orders.settle` yetkilisi "yine de kaydet" derse kayıt yazılır; çevrimiçi ödeme sonradan tahsil olursa o pay dağıtılmamış kalır ve otomatik iade edilir.
- Elle tahsil artık kısmi olabilir: tutar en çok `round_payable`. E'deki "zaten tahsil edildi" denetimi "ödenecek borç yok" (`NOTHING_DUE`) olur.
- Kalem iptali ve tur iptali ödeme sürerken serbesttir; sonucu madde 1 düzeltir.
- Ön ödemeli turun süre aşımı: tur, ödemesinin `EXPIRED`/`FAILED`/`CANCELLED` olduğu **aynı işlemde** sistem tarafından reddedilir (`REJECTED`, neden kodu `PAYMENT_TIMEOUT` veya `PAYMENT_FAILED`). Sağlayıcıda hâlâ bekleyen ödemesi olan tur reddedilmez. Bunun için kişisiz bir geçiş işlevi, turda `reason_code` sütunu ve denetim kaydında `SYSTEM` aktörü eklenir.
- Ziyaret kapanışı: `CREATED` veya `PENDING` ödemesi olan ziyaret meşguldür (`visit_busy`), kapanmaz ve yeni misafire `TABLE_BUSY` verir. Bu meşguliyet ödemenin bitiş zamanı + 5 dk ile sınırlıdır; sağlayıcı yanıt vermese de masa süresiz kilitlenmez. Kapalı ziyarete gelen tahsil E'deki `after_close` işaretiyle yazılır.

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
- Ödeme hizmetinin adımları: (a) `CREATED` ödemelerin oturumunu açar, (b) olayları doğrular ve işler, (c) süresi geçen `PENDING` ödemeleri sorar, (d) `REQUESTED` iadeleri gönderir, `UNKNOWN` iadeleri sorar, (e) günlük mutabakatı çalıştırır. Her adım `FOR UPDATE SKIP LOCKED` ile; birden çok örnek güvenle çalışır. Sağlayıcı çağrısı veritabanı işlemi açıkken yapılmaz: önce "gönderiliyor" yazılır, sonra çağrılır, sonra sonuç yazılır.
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
- Misafir yalnız kendi ziyaretinin ödemelerini görür; ödeme kimliği başka ziyaretten sorulursa 404.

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
4. Değişmezler rastgele üretilmiş, **eşzamanlı** hareket dizileriyle (ödeme, vazgeçme, kalem iptali, tur iptali, geri çekme, elle tahsil, iade, kapanış) doğrulanır: `ödeme = tahsil satırları + dağıtılmamış`; `iade ≤ tahsil`; son durumdaki ödemede ayırma yok; `round_due`, ödeme kayıtları ve gün sonu raporu birbirini tutar.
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
