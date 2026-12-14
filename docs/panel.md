# İşletme paneli (`apps/panel`)

`apps/panel` (`@qr/panel`), işletme personelinin yapı, QR bağlantıları, ayarlar, menü ve personel işlemlerini yönettiği ayrı bir Next.js uygulamasıdır. Kendi kaynağında çalışır (yerelde varsayılan `http://127.0.0.1:3182`, `QR_PANEL_PORT`) ve misafir vitrini (`apps/storefront`) ile çerez paylaşmaz.

## Güvenlik ve API vekili

- Tarayıcı yalnızca panel kaynağına (`/api/admin/*`) istek gönderir. `src/app/api/admin/[...path]/route.ts` istekleri sunucu tarafında API’nin `/v1/admin/*` uçlarına iletir.
- Oturum çerezi (`__Host-qr-staff`, yerelde `qr-staff`) `HttpOnly` olarak kalır; tarayıcı betikleri çerezi okumaz. Vekil çerezi ve `Set-Cookie` başlıklarını değiştirmeden aktarır; çerez, anahtar veya gövde günlüğe yazılmaz.
- Durum değiştiren isteklerde (`POST`, `PUT`, `PATCH`, `DELETE`) vekil önce tarayıcıdan gelen `Origin` ve `X-QR-Panel: 1` başlıklarını doğrular, ardından yapılandırılan `QR_PANEL_ORIGIN`, `X-QR-Panel: 1` ve güven başlıklarını (`X-QR-Proxy-Secret`, `X-QR-Client-Address`) ekleyerek API’ye iletir.
- Yönlendirme izlenmez (`redirect: 'manual'`, 3xx yanıtları 502 ile kesilir), istek/yanıt boyutu ve zaman aşımı sınırlıdır.
- Her sayfa istek başına çizilir (`connection()`), `src/proxy.ts` istek başına nonce tabanlı CSP (`frame-ancestors 'none'`) ve `Cache-Control: no-store` ekler. `Referrer-Policy: no-referrer` etkindir.
- Davet (`/davet#…`) ve parola sıfırlama (`/sifre-sifirla#…`) anahtarları URL parçasından yalnızca istemcide okunur, `history.replaceState` ile adresten silinir ve POST gövdesinde gönderilir.

## Ekranlar

- **Kimlik ve hesap:** `/giris`, `/sifre-unuttum`, `/sifre-sifirla`, `/davet` (yeni hesap kabulü ve mevcut hesapla katılım), `/` (işletme seçici ve özet), `/hesap` (işletme değiştirme, parola değişimi, açık oturumlar ve oturum kapatma).
- **Yapı ve QR:** `/yapi` (marka → şube → alan → servis noktası ağacı; ekleme, düzenleme, arşivleme/geri alma, imleç tabanlı sayfalama), `/yapi/nokta/[id]` (nokta ayrıntısı, `Idempotency-Key` ile QR bağlantısı oluşturma/iptal, tek seferlik ham bağlantı kopyalama ve yazdırılabilir SVG QR çıktısı) ve `/yapi/istasyonlar` (`stations.write` ile şube istasyonları oluşturma/yeniden adlandırma/sıralama/arşivleme ve yönlendirme anahtarı/alan kuralları ile zorunlu varsayılan istasyon yönetimi).
- **Operasyon:** `/operasyon/istasyon` (istasyon panosu: Yeni / Hazırlanıyor / Hazır sütunları, bilet yaşı sayacı, tek dokunuşla ilerletme, yetkiye göre geri alma ve gerekçeli iptal/kalem iptali, yeni bilet görsel/sesli uyarısı, ürün tükendi kaydı ve temizleme), `/operasyon/servis` (servis panosu: noktaya göre gruplanmış hazır biletleri servis etme ve açık garson/hesap çağrılarını görme/tamamlama), `/operasyon/gelen` (gelen kutusu: onay bekleyen turları kabul/gerekçeli reddetme, `orders.settle` ile oda onayı ve elle tahsilat kaydı), `/operasyon/adisyonlar` (açık ziyaretler, tur/kalem/iptal/tahsilat/oda hesabı ayrıntısı, `STAFF`/`STAY` noktalarında ziyaret açma ve kapama; gerekçeli ödenmemiş/zorla kapama).
- **Ayarlar:** `/ayarlar` (işletme, şube, alan ve nokta kapsamında düzenleme; yanında çözülmüş/devralınan değerler ve yerel/devralınan etiketleri; `If-Match` ve 412 çatışma görünümü).
- **Menü:** `/menu` (ürünler, gecikmeli `q` araması, imleç tabanlı sayfalama, çok dilli alanlar, `orderable` uyarıları, seçenek grubu bağlama ve sıralama), `/menu/secenekler` (seçenek grupları ve seçenekler, set bileşen ürünü, erişilebilir yukarı/aşağı sıralama, imleç sayfalama), `/menu/menuler` (menüler, bölümler, kalem fiyatları/satış durumu, seçenek ezmeleri, imleç sayfalama), `/menu/baglar` (şube/alan/nokta menü bağları).
- **Personel:** `/personel` (yalnız `OWNER`; üye rol değişimi, onaylı üyelik iptali, `Idempotency-Key` ile davet oluşturma ve iptal).
- **Denetim kaydı:** `/denetim` (yalnız `OWNER`; `GET /v1/admin/audit` üzerinden filtreler, okunabilir alan değişiklikleri ve imleç tabanlı sayfalama).

## Canlı veri modeli ve sınırlar

- Operasyon ekranları ilk görünümü HTTP ile yükler (`seq` dahil), ardından panel kaynağındaki `/api/admin/branches/{id}/stream` SSE vekiline bağlanır. Tarayıcıda yerleşik `EventSource` SSE yorum satırlarını (`: heartbeat`) ve 401/403/404/429 durum kodlarını gizlediği için canlı katman (`src/lib/sse-transport.ts`, `src/lib/live-stream-controller.ts`, `src/lib/use-live-view.ts`) aynı SSE vekiline `fetch` akışıyla bağlanır, `Last-Event-ID` ile kaldığı yerden devam eder ve `changed` olaylarında 120 ms birleştirmeyle ilgili görünümü yeniden çeker (olay yükü içerik kaynağı olarak kullanılmaz).
- Akış her başarılı okumadan sonra, açık akış yoksa ve kip izin veriyorsa açılır. İlk okuma geçici bir hatayla (502, ağ) düşerse aynı geri çekilmeyle yeniden denenir; `401`, `403`, `404` yeniden denenmez. `reset` olayında görünüm baştan yüklenir. 45 saniyeden uzun sessizlikte (kalp atışı veya olay gelmezse) bağlantı kapatılıp üstel tavan altında tam rastgele sapmayla (bekleme `rastgele × min(30 s, 1 s × 2^deneme)`; tavan 1 s → 2 s → 4 s → … → 30 s) yeniden bağlanılır, böylece aynı anda kopan ekranlar aynı anda dönmez. `401` oturumu `/giris` sayfasına yönlendirir, `403`/`404` katalog hata iletisini gösterir, `429 STREAM_LIMIT` 15 saniyelik yoklamaya düşer, durum çubuğunda bildirilir ve `Retry-After` süresinden (yoksa 60 s) sonra 0–15 s sapmayla akışı yeniden dener; akış açılınca yoklama biter.
- Görünüm verisi şube ve görünüm anahtarıyla (istasyon) birlikte tutulur: şube ya da istasyon değişince eski fişler aynı çizimde kaybolur, yenisi gelene kadar yükleniyor gösterilir.
- Sayfa gizlendiğinde (`visibilitychange`) akış açık kalır ancak yeniden yükleme görünür olana dek ertelenir (gizliyken biten bir okumanın arkasında bekleyen yeniden okuma da kaybolmaz, görünür olunca çalışır); `offline`/`online` olaylarında bağlantı kesilir ve geri geldiğinde yeniden açılır. Tüm panolarda `role="status"` durum göstergesi (`Canlı`, `Yeniden bağlanıyor`, `Çevrimdışı — son güncelleme SS:DD`, `15 sn yoklama`) görünür kalır.
- Bilet yaşları sayfa başına tek bir saatten okunur (`src/lib/ticker.ts`: dinleyen varken saniyede bir, sekme gizliyken durur, görünür olunca hemen güncellenir); kart başına sayaç yoktur.
- Adisyon ayrıntısı seçimi izler (`use-visit-detail.ts`, `src/lib/latest-loader.ts`): önceki istek iptal edilir, seçili olmayan ziyaretin geç yanıtı atılır, ayrıntı ve işlemleri yalnız seçili ziyarete aittir. Kapatma ve zorla kapatma her zaman onay ister; onay penceresi noktayı ve tur sayısını yazar.
- İşlem düğmeleri çift dokunmaya karşı eşzamanlı bir kilitle korunur (`src/lib/action-lock.ts`, `use-ops-action.ts`): aynı karede ikinci dokunuş isteği yinelemez.
- Durum değiştiren operasyon işlemlerinde iyimser arayüz (optimistic UI) kullanılmaz: kart üzerinde bekleyen durum gösterilir, `If-Match` ile gönderilir ve sunucu yanıtı/yeniden yükleme ile güncellenir. `412 VERSION_MISMATCH` hatasında görünüm yenilenir ve başka bir cihazın güncellediği bildirilir.
- Şube ve istasyon seçimi cihaz başına yalnızca geçerli UUID biçiminde `localStorage` içinde saklanır ve yalnız ilk açılışta varsayılan olur; açık ekran kendi seçimini, istasyon var oldukça korur; hassas veri tutulmaz. Pano dokunma hedefleri tablet kullanımı için en az 44 px yüksekliğindedir; yeni bilet görsel vurgusu `prefers-reduced-motion` tercihine uyar ve sesli uyarı (Web Audio API ile üretilen ton, dosya bağımlılığı olmadan) yalnızca kullanıcı açıkça açtıktan sonra çalar.

## QR kod üretici (`src/qr/`)

Harici bağımlılık eklenmeden ISO/IEC 18004 uyumlu (Bayt kipi, hata düzeltme düzeyi M, 1–10 sürümleri, maske ceza seçimi, 4 modül sessiz bölge) SVG yol üreticisi yazıldı. Birim testleri Reed-Solomon tablolarını standart vektörlerle, BCH/Golay biçim ve sürüm bilgilerini ve 1–10 sürümleri boyunca gidiş-dönüş doğruluğunu sınar. Gidiş-dönüşün iki katmanı vardır: `src/qr/decode.test-helper.ts` projenin kendi yazdığı matris çözücüsüdür (aynı ekibin yazdığı için bağımsız sayılmaz); bağımsız kanıt `src/qr/qr-jsqr.test.ts`'tir: kodlayıcının matrisi testte piksele çevrilir (sessiz bölge ve ölçekle) ve üçüncü taraf `jsqr` (yalnız geliştirme bağımlılığı) ile okunur; 1–10 sürümlerinin kapasite sınırları, gerçekçi mağaza bağlantısı, çok baytlı UTF-8 ve 240 tohumlu rastgele yük birebir eşitlikle sınanır, kapasite aşımı türlü hata (`QrCapacityError`) verir ve QR çıktısı bunu katalog iletisiyle gösterir. Tarayıcı testi (`e2e/helpers.ts`) çizilen SVG'yi `data:` adresiyle (CSP değişmeden) Chrome'un `BarcodeDetector`'ına okutur; yalnız `BarcodeDetector` yoksa veya `qr_code` biçimini desteklemiyorsa nedeni not düşülerek atlanır, başka her hata testi düşürür.

## Çeviri ve para birimleri

Arayüz metinleri `src/i18n/` altında Türkçe (`tr`) ve İngilizce (`en`) kataloglardadır; dil tercihi `qr-panel-locale` çerezinde tutulur. Para tutarları ana birimde girilir ve `@qr/domain` yardımcılarıyla tamsayı küçük birime çevrilir (kayan nokta aritmetiği kullanılmaz).

## Doğrulama

- `pnpm demo`: API, vitrin ve paneli başlatır; panel adresini ve tek kullanımlık `sahip@luwi.example` parolasını yazdırır.
- `pnpm verify`: `@qr/panel` derleme, tip denetimi, lint ve birim testlerini çalıştırır.
- `pnpm verify:e2e`: gerçek API, veritabanı, posta işçisi, vitrin ve panel yığını üzerinde 360 px ve 1280 px tarayıcı testlerini çalıştırır.
