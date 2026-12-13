# QR sipariş ve ödeme sistemi — Teknik mimari ve teknoloji yığını (Aralık 2026)

> Okuma notu: "Cited Findings" altındaki her madde kaynaklıdır. "Inferences" altındaki maddeler araştırmacının mühendislik yargısıdır (kaynaklardan türetilmiş öneri), doğrulanmış olgu değildir. Bazı bulgular yalnızca arama özetinden (snippet) alınmıştır; bunlar "(yalnızca arama özeti)" diye işaretlendi ve birincil kaynaktan teyit edilmelidir. Araştırma ~24 araç çağrısıyla sınırlı tutuldu; kapsanamayan başlıklar "Gaps" altında açıkça yazıldı.

---

## 1. Misafir uygulaması için frontend framework (Next.js vs React Router/Remix vs SvelteKit vs Nuxt vs Astro), PWA, Core Web Vitals, görsel pipeline, animasyon, i18n/RTL, erişilebilirlik

### Takeaway
Aralık 2026 itibarıyla en düşük riskli seçim Next.js 16.4 (App Router + Cache Components, React 19.3) — menü gibi "çoğunlukla statik kabuk + küçük dinamik adalar" yapısına birebir oturan bir model sunuyor ve yeni projelerde varsayılan hale geldi. SvelteKit daha küçük JS bundle ile zayıf bağlantıda teorik avantaj sağlıyor ama karşılaştırma verileri düşük kaliteli; Remix ise React'ten ayrılan bir beta olduğu için üretim için önerilmiyor.

### Cited Findings
**Next.js**
- Next.js 16.4, 6 Ekim 2026'da yayımlandı; Cache Components "her Next.js uygulaması için en iyi seçim" olarak öneriliyor, `create-next-app` ile açılan yeni projelerde varsayılan olarak açık ve Next.js 17'de varsayılan olacak — [Next.js 16.4 blog](https://nextjs.org/blog/next-16-4)
- Cache Components `'use cache'` direktifi ile bileşen düzeyinde cache tanımlar; statik (önceden render edilmiş) içerik ile istek anında render edilen dinamik içerik aynı HTTP yanıtında stream edilir. Konfigürasyon: `cacheComponents: true` + `partialPrefetching: true` — [Next.js 16.4 blog](https://nextjs.org/blog/next-16-4)
- 16.4 ile gelen `ensureStatic` ('shell' | 'prefetch' | 'navigation') bir route'un statik kalmasını build zamanında garanti eder; dinamik bileşen sızarsa build kırılır. Blog bunu özellikle "ecommerce stores" gibi optimize siteler için öneriyor — [Next.js 16.4 blog](https://nextjs.org/blog/next-16-4)
- 16.4, React 19.3 ile geliyor: stabil View Transitions ve Fragment Refs. Turbopack artık route'lar arası paylaşılan tek runtime chunk üretiyor, CSS Module sınıf adlarını kısaltıyor ve export mangling yapıyor (daha küçük production bundle). Rust tabanlı React Compiler deneysel — [Next.js 16.4 blog](https://nextjs.org/blog/next-16-4)
- Next.js 16.0 (21 Ekim 2025) Cache Components'i PPR + `use cache` üzerine kurulu yeni model olarak tanıttı; eski `experimental.ppr` bayrağı kaldırıldı; Turbopack varsayılan bundler oldu — [Next.js 16 blog](https://nextjs.org/blog/next-16)

**React Router / Remix**
- Remix v2, React Router v7'ye birleştirildi (React Conf 2024 duyurusu); Wikipedia stabil React Router sürümünü v8.3.0 (23 Temmuz 2026) olarak listeliyor (yalnızca arama özeti; sürüm numarasında kaynaklar çelişiyor — başka bir kaynak v7.15.0 diyor) — [Wikipedia: React Router](https://en.wikipedia.org/wiki/React_Router); [Eduonix](https://blog.eduonix.com/2026/08/react-router-v7-remix-v2-remix-3-what-production-teams-should-actually-do/)
- Remix 3, React'i tamamen bırakan (Preact fork'u / Fetch API tabanlı) bir framework olarak Nisan 2026'da beta'ya çıktı; Ağustos 2026'da hâlâ `3.0.0-beta.10` idi. Remix v2 paketleri EOL (2.17.5, 1 Haziran 2026). Kaynakların ortak tavsiyesi: üretimde React Router, Remix 3 deneysel (yalnızca arama özeti, ikincil bloglar) — [buildwithmatija](https://www.buildwithmatija.com/blog/remix-vs-react-router-what-happened-to-remix-2026); [Eduonix](https://blog.eduonix.com/2026/08/react-router-v7-remix-v2-remix-3-what-production-teams-should-actually-do/)

**SvelteKit / Astro / Nuxt**
- SvelteKit remote functions 2026 boyunca gelişmeye devam etti (Haziran 2026 Svelte blogu form ve remote function iyileştirmelerinden bahsediyor); üçüncü taraf bir yazı 2.56/2.57 ile "experimental → production-candidate" olduğunu söylüyor; resmi "stable" duyurusu bulunamadı — [Svelte blog Haziran 2026](https://svelte.dev/blog/whats-new-in-svelte-june-2026); [dev.to deep dive](https://dev.to/x4nent/sveltekit-256257-deep-dive-remote-functions-hydratable-fieldas-typescript-60-1049)
- Framework JS boyutu için blog kaynakları SvelteKit ~5–8 KB gzip, Next.js ~40–50 KB gzip gibi rakamlar veriyor; başka bir kaynak tipik ilk bundle'ı Next.js 200–300 KB, SvelteKit 50–100 KB veriyor. Rakamlar tutarsız, metodoloji zayıf, React Router dahil değil (yalnızca arama özeti) — [Better Stack](https://betterstack.com/community/guides/scaling-nodejs/sveltekit-vs-nextjs/); [dev.to bytelearn](https://dev.to/bytelearn_dev/the-real-talk-sveltekit-vs-nextjs-vs-nuxtjs-in-2026-3clg)
- Astro 6 beta Şubat 2026'da duyuruldu: yeniden tasarlanmış dev server ve birinci sınıf Cloudflare Workers desteği. Nihai sürüm tarihi bu araştırmada teyit edilemedi — [InfoQ](https://www.infoq.com/news/2026/02/astro-v6-beta-cloudflare)
- Nuxt 4.x yayında (Netlify 2025 yıl değerlendirmesi Nuxt 4.2'den bahsediyor) (yalnızca arama özeti) — [Netlify](https://www.netlify.com/blog/web-frameworks-2025-year-in-review/)

**Core Web Vitals**
- "İyi" eşikler: LCP ≤ 2.5 sn, INP ≤ 200 ms, CLS ≤ 0.1; ölçüm sayfa yüklemelerinin 75. yüzdeliğinde, mobil ve masaüstü ayrı ayrı yapılır; üçü birden geçmelidir — [web.dev Web Vitals](https://web.dev/articles/vitals)

**i18n**
- next-intl, App Router/RSC etrafında tasarlanmış, ICU desteği olan ve App Router için fiili varsayılan olarak değerlendiriliyor; Paraglide framework-agnostik alternatif. RTL için next-intl örnekleri ayrı bir yön-tespit yardımcısı kullanıyor (yalnızca arama özeti) — [next-intl GitHub](https://github.com/amannn/next-intl); [dev.to i18n karşılaştırması](https://dev.to/erayg/best-i18n-libraries-for-nextjs-react-react-native-in-2026-honest-comparison-3m8f)

**PWA / cihaz API'leri**
- Screen Wake Lock API iOS Safari 16.4'ten itibaren destekleniyor (Can I Use 16.4–26.4 destekli gösteriyor) — [Can I Use](https://caniuse.com/wake-lock)
- iOS'ta ana ekrana eklenmiş (Home Screen) web uygulamalarında Wake Lock çalışmıyordu (WebKit bug 254545, 2023) — [WebKit Bugzilla](https://bugs.webkit.org/show_bug.cgi?id=254545). Düzeltmenin iOS 18.4 ile geldiği tek bir PWA araç sitesinde yazıyor; Apple/WebKit notlarından teyit edilmedi — [Progressier](https://progressier.com/pwa-capabilities/screen-wake-lock)
- Wake lock; sekme küçültülünce/sayfadan çıkılınca otomatik bırakılır, sayfa tekrar görünür olunca yeniden alınmalıdır — [Chrome for Developers](https://developer.chrome.com/docs/capabilities/web-apis/wake-lock?hl=en)

### Inferences
- **Öneri: Next.js 16.4+ (App Router, Cache Components açık), React 19.3, TypeScript.** Gerekçe: (a) menü sayfası = statik kabuk (`'use cache'` + tag ile invalidation) + dinamik adalar (stok/86'lanmış ürün, açık hesap, sepet) deseni Cache Components'in hedef senaryosu; (b) `ensureStatic` menü route'larının yanlışlıkla dinamikleşmesini build'de yakalar; (c) admin + KDS + misafir uygulaması tek monorepo/tek dilde; (d) işe alım ve ekosistem (ödeme SDK'ları, UI kütüphaneleri) en geniş. Risk: Next.js 17'de model varsayılan olacağı için 16.x'te şimdiden Cache Components ile başlamak göç maliyetini sıfırlar.
- SvelteKit, "en hafif JS" hedefi tek kriter olsaydı güçlü adaydı; ancak küçük ekip + React ekosistemindeki hazır bileşenler (drawer, gesture, ödeme formları) + remote functions'ın stabilite belirsizliği nedeniyle ikinci tercih. Astro içerik sitesi/pazarlama sayfası için uygun, uygulama-benzeri sepet/ödeme akışı için değil. Remix 3 üretim için elenmeli.
- Performans bütçesi (öneri, kaynak değil): misafir menü route'u için ilk yükte ≤ ~100–130 KB gzip JS, LCP hedefi 4G'de < 2.0 sn (web.dev eşiğinden daha sıkı), INP < 150 ms, CLS < 0.05. Lighthouse CI + gerçek kullanıcı ölçümü (web-vitals → analytics) ile CI'da bütçe kapısı.
- Görsel pipeline (öneri): yükleme anında orijinali object storage'a (R2/S3) koy; AVIF + WebP türevlerini ve 3–4 genişlik (ör. 320/640/960/1280) varyantını üret; `next/image` veya CDN image-resizing ile `srcset/sizes`; blur placeholder için yükleme sırasında BlurHash/ThumbHash veya 16px LQIP üret ve DB'de sakla; ilk ekrandaki hero görsele `priority/fetchpriority=high`, gerisi lazy. Menü fotoğrafları immutable URL (içerik hash'i) + uzun `Cache-Control`.
- Animasyon/gesture (öneri): sayfa geçişleri için React 19.3 stabil View Transitions (JS maliyeti yok); bottom sheet/drawer için Vaul veya Base UI/Radix tabanlı sheet; mikro etkileşimler için Motion (eski Framer Motion) — yalnızca gereken bileşenlerde lazy import; CSS scroll-driven animations ve `prefers-reduced-motion` desteği. Ağır kütüphaneleri (GSAP, Lottie) misafir uygulamasından uzak tut.
- PWA (öneri): misafir uygulaması için "install" zorlanmamalı (QR → anında aç). Service worker yalnızca: statik asset cache, menü JSON'u için stale-while-revalidate, offline'da "bağlantı yok, sepetin korundu" ekranı. Sepet `localStorage/IndexedDB`'de tutulur. KDS/personel paneli ise kurulabilir PWA olmalı (tam ekran, wake lock, bildirim sesi).
- i18n (öneri): next-intl + ICU; TR/EN/AR/RU/DE; URL öneki (`/tr`, `/en`...) yerine misafir akışında dil cookie + `Accept-Language` ile otomatik seçim, kolay erişilir dil değiştirici. RTL için `<html dir>` + CSS logical properties (`margin-inline`, `padding-inline`, Tailwind `ms-/me-`) baştan kullanılmalı; ikonların yön çevirmesi (ok/chevron) ve sayı/para biçimi `Intl.NumberFormat` ile. Menü içeriği çevirileri DB'de (alan başına locale → JSONB veya ayrı translation tablosu), UI metinleri dosyada. Arapça ve Kiril için font subset'leri ayrı yüklenmeli.
- Erişilebilirlik (öneri): WCAG 2.2 AA hedefi; dokunma hedefi ≥ 44px; odak yönetimi (sheet/modal), `aria-live` ile sepet/sipariş durumu duyurusu; kontrast (loş restoran ortamı için yüksek kontrast), alerjen bilgisi metin olarak (yalnız ikon değil); axe-core'u Playwright testlerine bağla.

### Gaps
- React Router (v7/v8) framework mode, SvelteKit ve Next.js 16.4'ü güncel sürümlerle orta segment Android cihazda karşılaştıran güvenilir, bağımsız benchmark bulunamadı. Karar öncesi kendi menü sayfası prototipiyle WebPageTest ölçümü önerilir.
- Astro 6 ve SvelteKit remote functions'ın Aralık 2026'daki nihai/stabil durumu teyit edilemedi.
- iOS Home Screen web app'lerde Web Push ve Wake Lock'un güncel iOS sürümündeki davranışı birincil kaynaktan doğrulanamadı; gerçek cihaz testi şart.
- Motion vs View Transitions, Vaul gibi kütüphanelerin güncel sürüm/bakım durumu aramada çıkmadı; öneriler araştırmacının bilgisine dayanıyor.
- Menü fotoğrafı pipeline'ı (AVIF kalite ayarları, CDN image servis fiyatları — Cloudflare Images, Vercel Image Optimization) için güncel fiyat/limit verisi toplanamadı.

---

## 2. Backend seçimi (NestJS/Node, Laravel, Django, Go, BaaS), multi-tenancy (RLS vs schema-per-tenant), denetlenebilirlik ve PostgreSQL veri modeli (menü, modifier, sipariş, adisyon, ödeme, "payment policy" kural motoru)

### Takeaway
Çoğu B2B SaaS için 2026'da önerilen varsayılan "paylaşılan şema + `tenant_id` + güvenlik ağı olarak RLS"; schema-per-tenant migration ve connection pool sorunları nedeniyle ölçekte nadiren değer. Küçük ekip ve tek dil (TypeScript) hedefiyle en mantıklı yapı: tek PostgreSQL + TypeScript backend (modüler monolit) + para olayları için append-only ledger/audit tablosu.

### Cited Findings
- PostgreSQL'de tablo sahibi ve superuser RLS politikalarını varsayılan olarak atlar; `FORCE ROW LEVEL SECURITY` gerekir — [AWS Database Blog](https://aws.amazon.com/blogs/database/multi-tenant-data-isolation-with-postgresql-row-level-security); [AWS Prescriptive Guidance: RLS](https://docs.aws.amazon.com/prescriptive-guidance/latest/saas-multitenant-managed-postgresql/rls.html)
- Uygulamanın bağlandığı rol çoğu zaman RLS'i atlar; ayrı bir non-superuser uygulama rolü ve FORCE RLS önerilir ("politikaları sessizce devre dışı bırakan iki tuzak") — [dev.to: RLS two traps](https://dev.to/wenceslaudev/postgres-rls-multi-tenancy-two-traps-that-silently-disable-your-policies-5gn8)
- RLS birincil yetkilendirme kapısı değil, altyapı düzeyinde güvenlik ağı olmalı; uygulama katmanı da açıkça tenant filtresi uygulamalı. İndeksli `tenant_id` üzerinde politika normal index lookup'a indirgenir, ek yük ihmal edilebilir. Paylaşılan şema + tenant_id 2026'da çoğu B2B SaaS için doğru varsayılan; schema-per-tenant "ölçekte nadiren değer" — [ClickHouse: multi-tenant SaaS Postgres](https://clickhouse.com/resources/engineering/multi-tenant-saas-postgres-architecture)
- Schema-per-tenant sorunları: yüzlerce şemada migration çalıştırma, connection pool tükenmesi; karşılığında daha güçlü izolasyon. Bir yazar <~100 yüksek değerli tenant veya sızıntının regülasyon ihlali olduğu durumlarda schema-per-tenant öneriyor (yalnızca arama özeti, blog görüşü) — [dev.to: RLS vs schema-per-tenant](https://dev.to/itsjayanth/multi-tenant-postgresql-row-level-security-vs-schema-per-tenant-when-to-use-which-3joe)
- AWS, multi-tenant PostgreSQL için model seçimine dair karar matrisi yayımlıyor — [AWS Prescriptive Guidance: Decision matrix](https://docs.aws.amazon.com/prescriptive-guidance/latest/saas-multitenant-managed-postgresql/matrix.html)
- Supabase Realtime "Broadcast from Database" ve Broadcast Replay (Public Alpha): yalnızca private channel'larda ve DB'den yayınlanan mesajlarda, `realtime.messages` partition tablosundan `since` timestamp + limit ile kaçırılan mesajları yeniden oynatır — [Supabase blog: Broadcast Replay](https://supabase.com/blog/realtime-broadcast-replay); [Supabase docs: Broadcast](https://supabase.com/docs/guides/realtime/broadcast)

### Inferences
- **Backend önerisi (küçük ekip, premium UX önceliği):** TypeScript modüler monolit. İki makul varyant:
  - **A) "Next.js + Postgres + ince servis katmanı":** Next.js route handlers/server actions + Drizzle (veya Kysely) + doğrudan PostgreSQL; arka plan işleri için ayrı bir Node worker (pg tabanlı kuyruk: pg-boss/Graphile Worker). En hızlı MVP; 1–2 geliştirici için ideal.
  - **B) "Ayrı API servisi":** NestJS veya Hono/Fastify tabanlı API + worker; Next.js yalnızca frontend. PMS/POS/ödeme adaptörleri çoğaldıkça ve SaaS'a geçişte sınırlar daha net. 3 geliştiriciye yaklaşınca tercih edilir.
  - Laravel/Django olgun ve hızlıdır (admin, kuyruk, auth hazır) ama iki dil/iki ekosistem demektir; ekipte güçlü PHP/Python tecrübesi yoksa TS tek-dil avantajı ağır basar. Go, performans gerektiren ölçekte anlamlı; bu ölçekte (onlarca–yüzlerce işletme) gereksiz hız kaybı.
  - **BaaS:** Supabase (Postgres + Auth + Realtime + Storage) "A" varyantını hızlandırır ve RLS'i merkezde tutar; ancak para akışı mantığı (state machine, idempotency, webhook) istemciden doğrudan tabloya yazılarak değil, sunucu tarafı fonksiyonlarla yürütülmeli. Convex/Firebase reaktif veri modeli çekici ama ilişkisel muhasebe/raporlama, KVKK veri konumu ve vendor lock-in açısından para içeren bu ürün için daha riskli (yargı; bu araştırmada Convex/Firebase için güncel kaynak toplanmadı).
- **Multi-tenancy önerisi:** paylaşılan şema; her tabloda `tenant_id` (organizasyon) + çoğunda `location_id` (şube: kafe, otel); bileşik indeksler `(tenant_id, ...)`; RLS `USING (tenant_id = current_setting('app.tenant_id')::uuid)`; her transaction başında `SET LOCAL app.tenant_id`; uygulama rolü `NOBYPASSRLS`, tablo sahibi ayrı rol, `FORCE ROW LEVEL SECURITY`; PgBouncer transaction mode ile uyum için `SET LOCAL` şart. Büyük/kurumsal müşteri (otel zinciri) için ileride "ayrı veritabanı" seçeneği bırakılabilir.
- **Veri modeli taslağı (öneri):**
  - `tenants`, `locations` (type: cafe | restaurant | hotel), `zones` (teras, salon, lobi, havuz, kat), `spots` (masa/oda/şezlong; `kind: table|room|sunbed|counter`), `qr_codes` (spot_id, public_code, version, revoked_at).
  - Menü: `menus` → `menu_sections` → `items`; `item_variants` (boyut), `modifier_groups` (min/max seçim, zorunlu mu) ↔ `modifiers` (fiyat farkı); `item_modifier_groups` (çoktan çoğa, sıralı); `availability_rules` (saat aralığı/gün/zone), `item_stock_status` (86'lanma); `tax_category` (yemek / alkollü içecek / diğer) item düzeyinde; çeviriler için `*_translations(locale, name, description)`; alerjen/etiket tabloları.
  - Sipariş: `checks` (adisyon/tab: spot_id, status, opened_at, policy_snapshot) → `orders` (bir "gönderim/round") → `order_items` (item snapshot: ad, birim fiyat, vergi oranı, **kopyalanmış** değerler) → `order_item_modifiers`. Fiyat/vergiler sipariş anında snapshot'lanır; menü sonradan değişse bile geçmiş bozulmaz.
  - Ödeme: `payment_intents` (check_id, amount, currency, method, provider, status, idempotency_key UNIQUE), `payment_attempts`, `payment_allocations` (hangi ödeme hangi order_item/tutar payını kapattı → bölüşüm), `refunds`, `provider_events` (webhook ham payload, provider_event_id UNIQUE), `room_charges` (PMS folio post kaydı, durum, PMS referansı).
  - Denetim: `ledger_entries` (append-only, çift taraflı veya en azından imzalı delta kayıtları; UPDATE/DELETE yetkisi yok), `audit_log` (kim, ne zaman, hangi IP/cihaz, önce/sonra), `outbox` (transactional outbox → realtime/entegrasyon yayınları).
- **Payment policy kural motoru (öneri):** tam bir genel-amaçlı rule engine yerine, öncelik sıralı deklaratif kurallar: `payment_policies(tenant_id, location_id, priority, conditions JSONB, effect JSONB, active)`. `conditions`: location_type, zone_id[], spot_kind, saat aralığı/gün, sepet tutarı eşiği, misafir doğrulanmış mı (oda + soyadı), sipariş kanalı. `effect`: `allowed_modes: [prepay, open_tab, charge_to_room, pay_at_counter/cash]`, `default_mode`, `tab_limit` (ör. açık hesap üst limiti), `require_card_preauth`, `require_staff_approval`. Değerlendirme: en yüksek öncelikli eşleşen kural kazanır; sonuç `checks.policy_snapshot` içine yazılır (sonradan kural değişse de adisyon tutarlı kalır). Örnek varsayılanlar: teras/take-away → prepay; salon masa → open tab (limitli); otel odası → charge-to-room (oda doğrulaması ile) veya prepay; havuz → prepay veya charge-to-room. Kural şeması Zod/JSON Schema ile doğrulanır ve admin panelde form olarak düzenlenir; "bu masa/saat için hangi kural uygulanır?" simülatörü eklenmesi destek yükünü azaltır.
- **Adaptör mimarisi (öneri):** `PaymentProvider` arayüzü (createPayment, capture, void, refund, parseWebhook, verifySignature) ve `PmsAdapter` arayüzü (lookupGuest(room, lastName), postCharge(folio, lines), voidCharge) — ports & adapters. Sağlayıcıya özel alanlar `provider_metadata JSONB`. İlk müşteri için tek ödeme sağlayıcısı + "manuel/kasada" yöntemi + PMS için önce "manuel folio aktarımı raporu", sonra gerçek entegrasyon.

### Gaps
- NestJS/Laravel/Django/Go arasında bu alan (restoran siparişi) için güncel, karşılaştırmalı ve kaynaklı veri toplanmadı; öneri mühendislik yargısıdır.
- Convex, Firebase ve Supabase'in güncel (Aralık 2026) fiyat/limit ve Türkiye'ye yakın bölge durumu bu araştırmada doğrulanmadı (Supabase'in Frankfurt bölgesi olduğu teyit edildi, bkz. Bölüm 6).
- Türkiye'deki PMS'lerin (ör. Opera, Elektra, Sedna, HotelRunner vb.) API yetenekleri bu görevin kapsamı dışında bırakıldı; adaptör arayüzü tahmini.
- "RLS'i ~1M satırdan sonra bıraktık" başlıklı bir blog yazısı arama sonuçlarında göründü ancak içeriği okunamadı; RLS performans tuzakları (politika içinde alt sorgu, `current_setting` çağrısının plan'a etkisi) ayrıca test edilmeli — [dev.to](https://dev.to/canu/why-we-stopped-using-row-level-security-after-1m-rows-4dpb)

---

## 3. Real-time: WebSocket vs SSE vs yönetilen servisler; mutfak için güvenilirlik desenleri

### Takeaway
Yönetilen servisler arasında "kaçırılan mesajı yeniden oynatma" yeteneği belirleyici fark: Ably yerleşik sunuyor, Centrifugo konfigürasyonla sunuyor, Pusher sunmuyor, Supabase'de yalnızca alpha aşamasında ve DB'den yayınlanan private channel mesajları için var. Mutfak ekranı için doğru desen, realtime kanalı yalnızca "dürtme" (invalidate) olarak kullanıp gerçeğin kaynağını her zaman veritabanından (sıra numaralı olaylar + yeniden bağlanınca fark çekme) almaktır.

### Cited Findings
- Ably: 2 dakika içinde yeniden bağlanan istemciye kaçırılan mesajlar sırayla yeniden oynatılır; daha uzun boşluklar history API ile doldurulur (pakete göre 365 güne kadar saklama) (yalnızca arama özeti; kaynak Ably'nin kendi karşılaştırma sayfası) — [Ably vs Pusher](https://ably.com/compare/ably-vs-pusher)
- Centrifugo: history destekli ama varsayılan kapalı; varsayılan teslimat at-most-once; recovery yalnızca yapılandırılan history penceresi içinde çalışır. Açık kaynak sunucu ücretsiz; PRO ücretli, açık fiyat yok (yalnızca arama özeti; satıcı karşılaştırma sayfası) — [Ably vs Centrifugo](https://ably.com/compare/ably-vs-centrifugo)
- Pusher: mesaj geçmişi yok; Cache Channels yalnızca son olayı 30 dakikaya kadar tutar (yalnızca arama özeti; satıcı karşılaştırma sayfası) — [Ably vs Pusher](https://ably.com/compare/ably-vs-pusher)
- Supabase Realtime fiyatı (Ably'nin karşılaştırma sayfasına göre): Pro $25/ay'dan, Team $599'dan; 500 üzeri her 1.000 eşzamanlı bağlantı için $10; 5 milyon üzeri mesajlarda milyon başına $2.50 (ikincil kaynak, resmi fiyat sayfasından teyit edilmeli) — [Ably vs Supabase](https://ably.com/compare/ably-vs-supabase)
- Supabase Broadcast Replay Public Alpha; yalnızca private channel + Broadcast from Database; replay edilen mesajlar `meta.replayed` bayrağı taşır. Gerekli JS istemci sürümü konusunda Supabase'in kendi sayfaları çelişiyor (2.37.0 vs 2.74.0) — [Supabase blog](https://supabase.com/blog/realtime-broadcast-replay); [Supabase feature sayfası](https://supabase.com/features/realtime-broadcast-replay)
- Wake Lock sayfa görünürlüğü kaybolunca bırakılır; `visibilitychange` ile yeniden alınmalıdır — [Chrome for Developers](https://developer.chrome.com/docs/capabilities/web-apis/wake-lock?hl=en)
- Bir blog, Ably'nin barındırılan platformunun 23 Ekim 2026'da kapandığını iddia ediyor; diğer kaynaklarla çelişiyor ve güvenilmez görünüyor — doğrulanmadı — [lilachbullock.com](https://www.lilachbullock.com/?p=238933)

### Inferences
- **Taşıma katmanı seçimi (öneri):** Misafir tarafı (sipariş durumu, tek yönlü) için **SSE** yeterli ve en basit olan (HTTP/2 üzerinde, proxy/CDN dostu, otomatik reconnect + `Last-Event-ID`). KDS/personel paneli için WebSocket (çift yönlü, presence) veya yine SSE + normal HTTP POST. Küçük ekip için pratik yol: (1) Supabase kullanılıyorsa Supabase Realtime (Broadcast from Database, private channel + RLS), (2) kendi backend'inde ise Postgres `LISTEN/NOTIFY` + SSE endpoint'i veya self-hosted Centrifugo. Ably "en güvenilir yönetilen" seçenek ama maliyet ve yukarıdaki doğrulanmamış kapanma iddiası nedeniyle güncel durumu kontrol edilmeli.
- **Mutfak güvenilirlik desenleri (öneri):**
  - Olaylar DB'de `outbox`/`order_events` tablosunda monoton `seq` ile; istemci son gördüğü `seq`'i tutar; reconnect'te `GET /events?after=seq` ile fark çeker (realtime sağlayıcının replay'ine güvenmeden).
  - Realtime mesajı yalnız "invalidate" sinyali; ekran durumu her zaman sunucudan yeniden çekilebilir (idempotent render). Ek olarak 15–30 sn'de bir yedek polling ("belt and braces").
  - Heartbeat + görünür bağlantı durumu göstergesi (yeşil/sarı/kırmızı); X sn'den uzun kopuklukta tam ekran uyarı + sesli alarm.
  - Yeni sipariş sesi: kullanıcı etkileşimiyle "sesi etkinleştir" adımı (autoplay politikaları), onaylanana kadar tekrarlayan alarm; `navigator.wakeLock` + `visibilitychange`'de yeniden alma; iOS için yedek olarak sessiz video döngüsü (NoSleep tekniği) gerekebilir.
  - Sunucu tarafı "onaylanmadı" zaman aşımı: sipariş N sn içinde KDS'te "görüldü" olmazsa yöneticiye push/SMS/yazıcı fallback; ESC/POS fiş yazıcısı kritik işletmeler için paralel kanal.
  - Personel aksiyonları (kabul, hazır, teslim) optimistic UI + idempotent komutlar (istemci üretimli command id).
  - KDS için Android tablet + Chrome (kiosk/PWA) önerilir; iOS'ta PWA wake lock/push davranışı gerçek cihazda test edilmeli.

### Gaps
- Ably, Pusher, Soketi ve Centrifugo'nun Aralık 2026 güncel resmi fiyatları toplanamadı (yalnız Ably'nin kendi karşılaştırma sayfalarından dolaylı bilgi var; satıcı yanlılığı riski). Soketi'nin bakım durumu araştırılmadı.
- Supabase Realtime'ın mesaj geçmişi konusunda Ably ve PubNub sayfaları çelişiyor; birincil kaynak (Supabase) "alpha replay" diyor.
- Türkiye'deki mobil/otel Wi-Fi ağlarında WebSocket'in engellenme oranına dair veri bulunamadı; SSE/long-poll fallback'i bu nedenle önerildi.

---

## 4. QR tasarımı: statik vs dinamik, imzalı token, oturum, kötüye kullanım önleme, URL yapısı, NFC

### Takeaway
Statik QR tek başına "uzaktan sahte sipariş" riskine açık; literatür ve satıcılar dönen (rotating) QR veya masa-bağlı tek kullanımlık tanımlayıcı + oturum kilidi öneriyor. Basılı masa QR'ı pratikte statik kalacağından, güvenlik QR'ın kendisinden değil taramadan sonra açılan kısa ömürlü oturumdan ve ödeme politikasından (ön ödeme / personel onayı) gelmelidir.

### Cited Findings
- Akademik bir çalışma, statik QR'ı "paylaşılan statik QR üzerinden uzaktan sipariş sahteciliğine" açık buluyor ve sık yenilenen, kriptografik token + zaman bazlı son kullanma + oturum kilitleme içeren dinamik QR mekanizması öneriyor (müşterinin fiziksel olarak mekânda olduğunu doğrulamak için) — [IJRASET](https://www.ijraset.com/research-paper/enhancing-user-experience-in-qr-based-restaurant-ordering-systems)
- Statik QR sabit bir linke gider; dinamik QR yeniden basmadan güncellenebilir/izlenebilir — [Toast](https://pos.toasttab.com/th-us/blog/on-the-line/restaurant-qr-code)
- Bir ABD patent belgesi, masa QR'ında masa için tek kullanımlık benzersiz tanımlayıcı taşınmasını ve sipariş öncesi sunucuda doğrulanmasını tarif ediyor — [USPTO 12561730](https://image-ppubs.uspto.gov/dirsearch-public/print/downloadPdf/12561730)
- Fiziksel kurcalama riski: SpotOn, FBI uyarısına atıfla saldırganların meşru QR'ların üzerine kötü amaçlı QR yapıştırdığını belirtiyor; önlem olarak kodların düzenli test edilmesini ve dış mekân kodlarının gece içeri alınmasını öneriyor — [SpotOn](https://www.spoton.com/blog/tips-for-restaurants-avoid-qr-code-fraud/)
- E-ink/ESL tabanlı dönen QR çözümleri satıcılar tarafından phishing ve sahte siparişe karşı pazarlanıyor (satıcı iddiası) — [Solum](https://www.solum-group.com/esl-n-iot/fnb-solution/qr-order)

### Inferences
- **Önerilen tasarım:**
  - QR içeriği: kısa, kendi alan adında URL — `https://<marka-alanadı>/t/<publicCode>` (publicCode: 10–12 karakter, tahmin edilemez, base32; DB'de spot'a eşlenir; `version` ile iptal/yeniden basım mümkün). Tenant alt alan adı (`kafe.example.com`) veya SaaS'ta white-label custom domain; QR'da PII, oda numarası veya tahmin edilebilir sıralı ID bulunmamalı. İmzalı token (HMAC) eklemek, publicCode zaten rastgele ve DB'de doğrulanıyorsa ek güvenlik sağlamaz; DB'siz doğrulama gerekirse anlamlıdır.
  - Tarama → sunucu kısa ömürlü **oturum** açar (HttpOnly, SameSite=Lax cookie; ör. 2–4 saat veya adisyon kapanana kadar), oturum spot + check'e bağlanır. URL sonradan paylaşılırsa: yeni cihaz yeni oturum açar ama mevcut açık adisyona katılım için masadakilerin onayı/masa PIN'i ya da personel onayı istenebilir.
  - Risk bazlı kontroller (politika motoruna bağlı): ön ödeme zorunluysa sahte sipariş riski düşük; open tab'de ilk sipariş personel onayı ("masa X sipariş vermek istiyor") veya kart ön provizyonu; oda servisinde oda no + soyadı/doğum tarihi doğrulaması (PMS) ve "charge to room" için ek onay.
  - Anti-abuse: IP/cihaz başına rate limit, spot başına eşzamanlı açık sipariş limiti, mekân çalışma saatleri dışında sipariş kapalı, isteğe bağlı coğrafi konum kontrolü (izin sürtünmesi yüksek; varsayılan kapalı), Turnstile gibi görünmez bot kontrolü yalnız anomali durumunda, personel panelinde "masayı kilitle/QR'ı iptal et".
  - Dönen QR: yalnızca ekranlı noktalarda (kasa ekranı, e-ink masa standı, TV) anlamlı; basılı QR için gereksiz. İleride premium seçenek.
  - **NFC:** NTAG213/215 etiketlere aynı URL yazılır (salt okunur kilitlenir); daha yüksek güvenlik için NTAG 424 DNA (her okutmada değişen SUN/SDM imzalı URL → kopyalanamaz, "fiziksel orada olma" kanıtı). QR ile aynı backend akışı; iOS/Android arka plan NFC okuma URL açar. Kurcalamaya karşı: gravür/akrilik içine gömülü QR, alan adı görünür şekilde basılı, periyodik doğrulama taraması.
  - Oda QR'ları oda numarasını ifşa etmemeli; checkout'ta oda oturumları ve açık hesap otomatik kapanmalı (PMS check-out olayı veya gece denetimi).

### Gaps
- Coğrafi konum (geofence) tabanlı doğrulamanın QR siparişte etkinliği/kullanımı hakkında kaynak bulunamadı.
- Sunday, me&u gibi şirketlerin QR/oturum güvenlik tasarımlarına dair yayımlanmış teknik detay bulunamadı.
- NTAG 424 DNA önerisi araştırmacının bilgisine dayanır; bu araştırmada kaynakla doğrulanmadı (fiyat/tedarik dahil).

---

## 5. Sipariş/adisyon/ödeme state machine'leri, idempotency, webhook'lar, kısmi ödeme ve hesap bölme, iade, para (minor unit, KDV, servis ücreti)

### Takeaway
Ödeme webhook'ları en-az-bir-kez ve sırasız gelir: olay ID'siyle tekilleştirme, nesnenin güncel durumunu sağlayıcıdan çekme ve periyodik mutabakat zorunlu desenlerdir. Türkiye'de restoran/kafe yeme-içme hizmetinde KDV %10, alkollü içeceğe isabet eden kısımda %20'dir; bu yüzden vergi oranı ürün kalemi düzeyinde tutulmalı — ancak 2026'da oran değişikliği iddiaları var ve resmi kaynaktan teyit edilmelidir.

### Cited Findings
**Webhook / idempotency**
- Stripe, yinelenen olayların işlenmesi için olay ID'sinin anahtar olarak kaydedilmesini ve insert başarısız olursa işlemin atlanmasını belgeliyor — [Stripe docs: duplicate events](https://docs.stripe.com/webhooks/thin-event-idempotency)
- Stripe webhook teslimatı at-least-once'tır ve sıra garanti edilmez (eşzamanlı gönderim nedeniyle sonraki olay önce gelebilir); önerilen çözüm, varış sırasına veya `created` zamanına güvenmek yerine nesnenin güncel durumunu API'den çekmektir. Ayrıca başarısız olaylar için dead-letter tablosu ve Events API ile periyodik mutabakat öneriliyor — [Hookdeck: Stripe webhooks in production](https://hookdeck.com/webhooks/stripe/guide-duplicates-ordering-retries-timeouts)
- Genel webhook idempotency/deduplication deseni — [Svix Webhook University](https://www.svix.com/resources/webhook-university/reliability/idempotency-and-deduplication/)

**KDV (Türkiye)**
- Oturma alanı/servis alanı olan veya yeme-içme hizmeti ruhsatı bulunan işletmelerde verilen yeme-içme hizmeti %10 KDV'ye tabidir; (II) sayılı listenin 24. sırası gereği hizmetin alkollü içeceklere isabet eden kısmına %20 uygulanır — [Alomaliye (vergi dairesi müdürü yazısı, 2024)](https://www.alomaliye.com/2024/05/08/yeme-icme-hizmetlerinde-kdv-oran-karmasasina-bir-bakis-2/)
- Yeme-içme oranı 7 Temmuz 2023 tarihli Cumhurbaşkanı Kararı ile %8'den %10'a çıkarılmıştı; 2026'da restoranlarda güncel liste %10 (alkol %20) olarak veriliyor; paket servis/gel-al da %10 kapsamında anlatılıyor (sektör blogu; yalnızca arama özeti) — [NetRestoran](https://netrestoran.com/blog/restoranlarda-kdv-oranlari)
- Çelişki/uyarı: Bir kaynak 8 Nisan 2026 tarihli Resmî Gazete'de belirli mal/hizmet gruplarında KDV değişikliği yapan bir Cumhurbaşkanı Kararı'ndan bahsediyor (yeme-içme için yeni oran belirtilmemiş, içerik parçalı); bir haber başlığı da Ağustos 2026'da "KDV oranlarına zam geliyor" diyor. Yeme-içme oranının değiştiği doğrulanamadı — [Müşavirler Kulübü](https://musavirlerkulubu.com.tr/mevzuat/yeme-icme-sektorunde-kdv-oranlarinin-uygulama-sorunlari-ve-mevzuat-elestirisi-dSKSi); [Aydınlık](https://www.aydinlik.com.tr/haber/kdv-oranlarina-zam-geliyor-resmi-sitede-yayinlandi-466876)
- Eski bir tebliğ haberine göre gel-al/kapıda teslim için %1 belirlenmişti; güncel kaynaklarla çelişiyor (tarihsel/istisnai olabilir) — [Alo Bilgi](https://www.alobilgi.com.tr/yeme-icme-hizmetlerinde-kdv-orani-uygulamasina-iliskin-teblig-yayimlandi)

### Inferences
- **Para:** tüm tutarlar integer minor unit (kuruş) `BIGINT` + `currency` (ISO 4217, `TRY`); float asla. Fiyatlar KDV dahil saklanır (Türkiye'de tüketici fiyatı KDV dahil gösterilir — genel uygulama, bu araştırmada kaynaklanmadı); KDV matrahı satır bazında `net = round(gross * 100 / (100 + rate))` ile hesaplanır, yuvarlama farkı tek bir kurala bağlanır (satır bazında hesapla, toplamı satırlardan türet). Çoklu para birimi gösterimi (EUR/USD/RUB bilgi amaçlı) ayrı; tahsilat TRY.
- **Vergi modeli:** `tax_categories(tenant_id, code, rate_bps, valid_from, valid_to)` — oranlar tarihli ve tenant'a göre yapılandırılabilir (hardcode etme; 2026 değişiklik belirsizliği bunun gerekçesi). Kokteyl gibi karma ürünlerde işletmenin mali müşaviri karar verir; sistem kalem bazında tek oran veya oran bölüştürme destekler. Servis ücreti/kuver: ayrı satır tipi (`charge_lines`: service_charge, cover, tip, discount), kendi vergi kategorisi ile; bahşiş vergisiz ayrı kalem. Mali belge (ÖKC/e-Adisyon/e-Fatura/e-Arşiv) entegrasyonu ayrı bir uyumluluk başlığıdır — mali müşavir ve POS entegrasyonu ile çözülmeli.
- **State machine'ler (öneri; açık geçiş tablosu + DB'de `CHECK`/enum, geçişler tek servis fonksiyonundan):**
  - `order`: `draft → submitted → (awaiting_payment)* → accepted → preparing → ready → served/delivered → closed`; yan dallar: `rejected`, `cancelled` (kim/neden), `partially_refunded`. (*prepay politikasında mutfağa düşme koşulu = ödeme `captured`.)
  - `order_item`: `queued → preparing → ready → served | voided` (istasyon bazlı KDS yönlendirme için).
  - `check (tab)`: `open → payment_pending → partially_paid → paid → closed`; `void`; `transferred_to_room`.
  - `payment`: `created → requires_action (3DS) → authorized → captured → settled`; `failed`, `cancelled`, `expired`; `refund_pending → refunded/partially_refunded`; `chargeback`.
  - `room_charge`: `pending → posted → confirmed | failed → retrying | manual_review`.
- **Idempotency:** istemci her "sipariş gönder" ve "öde" aksiyonu için UUID `Idempotency-Key` üretir; sunucuda `idempotency_keys(tenant_id, key, request_hash, response, expires_at)` UNIQUE; aynı anahtar aynı yanıtı döner, farklı gövdeyle gelirse 409. Sağlayıcıya giden çağrılarda da aynı anahtar/`conversationId` kullanılır. Çift tıklama, zayıf bağlantıda retry ve sayfa yenileme bu sayede çift sipariş/çift tahsilat üretmez.
- **Webhook işleme:** (1) imzayı doğrula, (2) ham olayı `provider_events`'e `UNIQUE(provider, event_id)` ile yaz ve hemen 2xx dön, (3) kuyrukta işle: sağlayıcıdan ödemenin güncel durumunu çek, state machine'i ileri yönde uygula (geri geçişleri reddet), (4) aynı transaction'da ledger + outbox yaz. Kullanıcının dönüş (redirect/callback) sayfası asla tek doğruluk kaynağı olmamalı; webhook gelmeden önce de "sorgula" (poll) ile durum teyit edilir. Gece mutabakat işi: sağlayıcı raporu ↔ ledger karşılaştırması, sapma alarmı.
- **Kısmi ödeme / hesap bölme:** ödeme, adisyonun kalan bakiyesine karşı yapılır; `payment_allocations` ile üç mod: (a) kalemlere göre ("kendi yediklerimi ödüyorum" — kalem kilitleme: seçilen kalemler kısa süreli rezerve edilir), (b) eşit bölme (N kişi; kuruş artığı son ödeyene), (c) serbest tutar. Eşzamanlılık: `SELECT ... FOR UPDATE` ile check satırı kilidi veya `version` ile optimistic locking; fazla ödeme engeli (kalan bakiye kontrolü transaction içinde). Bahşiş ödeme başına ayrı alan.
- **İade:** her zaman orijinal ödemeye referanslı, tam/kısmi; neden kodu + yetkili personel; ledger'da ters kayıt (silme yok); sağlayıcı iadesi asenkron olabilir (`refund_pending`). Nakit/kasada ödeme iadesi "manuel" olarak işaretlenir. Oda hesabına yazılmış tutar için PMS'te ters kayıt.

### Gaps
- Türkiye'deki ödeme sağlayıcılarının (iyzico, PayTR, Param, banka sanal POS'ları vb.) webhook, idempotency, ön provizyon, kısmi iade ve pazaryeri/alt üye işyeri özellikleri bu görevde araştırılmadı (bitişik araştırma alanı olduğu varsayıldı); yukarıdaki desenler Stripe dokümantasyonundan genellenmiştir ve Stripe Türkiye'de işyeri hesabı sunmadığından (araştırmacının bilgisi, bu çalışmada doğrulanmadı) yerel sağlayıcıya uyarlanmalıdır.
- 2026 içinde yeme-içme KDV oranında değişiklik olup olmadığı Resmî Gazete/GİB'den doğrulanamadı — canlıya çıkmadan mali müşavirle teyit şart.
- Servis ücreti/kuver/bahşişin KDV ve mali belge üzerindeki muamelesi, ÖKC/yeni nesil yazarkasa ve e-Adisyon zorunlulukları için kaynak toplanmadı.
- Sunday/Toast/Square'in hesap bölme veri modeline dair yayımlanmış mühendislik yazısı bulunamadı.

---

## 6. Hosting (Türkiye gecikmesi ve KVKK), CDN, DB konumu, maliyet, gözlemlenebilirlik, uptime, offline/degraded mod

### Takeaway
Türkiye içinde hyperscaler compute artık mümkün: AWS İstanbul Local Zone 20 Mayıs 2026'da GA oldu (EC2/EBS/S3 One Zone-IA; yönetilen DB yok). Çoğu PaaS için en yakın bölge Frankfurt; Vercel'in 19 compute bölgesinde Türkiye yok, Fly.io ise 2027 başında yalnız 6 bölgeye iniyor (Avrupa'da Frankfurt ve Londra kalıyor). KVKK açısından yurt dışında barındırma "yurt dışına aktarım" rejimine (standart sözleşme + Kurum'a bildirim) girer; bu, DB'yi Türkiye'de tutmayı ticari olarak cazip kılan ana etkendir.

### Cited Findings
**Türkiye'de/çevresinde altyapı**
- AWS İstanbul Local Zone (eu-central-1-ist-1a) 20 Mayıs 2026'da genel kullanıma açıldı: EC2 (C7i, M7i, R7i), EBS (Local Snapshots dahil), S3 One Zone-IA; Frankfurt bölgesine yüksek bant genişlikli bağlantı — [AWS What's New](https://aws.amazon.com/about-aws/whats-new/2026/05/aws-local-zones-istanbul-turkiye/); [AWS blog](https://aws.amazon.com/blogs/infrastructure-sustainability/now-open-aws-local-zones-in-istanbul-turkiye/)
- Cloudflare'in İstanbul veri merkezi 2018'de duyuruldu (124. veri merkezi) — [Cloudflare blog](https://blog.cloudflare.com/istanbul-not-constantinople/). İstanbul PoP'unda ağ performans olayları yaşandığı kaydedilmiş (ör. 18 Ocak 2025) (yalnızca arama özeti) — [isdown.app](https://isdown.app/status/cloudflare/incidents/352736-network-performance-issues-in-istanbul)
- Vercel: 126 PoP / 94 şehir / 51 ülke, 19 compute bölgesi; listede Türkiye yok, en yakınlar `fra1` (Frankfurt), `cdg1`, `arn1`, `lhr1`, `dub1`. Functions varsayılan olarak `iad1` (Washington) bölgesinde çalışır — bölge elle değiştirilmelidir; fonksiyonlar DB ile aynı bölgede olmalı — [Vercel docs: regions](https://vercel.com/docs/regions)
- Fly.io 17 bölgeden 6'ya iniyor: SJC, IAD, LHR, FRA, SIN, NRT kalıyor; AMS, ARN, CDG dahil 11 bölge kapanıyor. Managed Postgres taşıma 15 Ocak 2027'de, diğer iş yükleri 1 Şubat 2027'de başlıyor; Mart 2027 sonuna kadar bitmesi bekleniyor — [Fly.io changelog](https://fly.io/changelog/2027-region-consolidation.md)
- Supabase'in Central EU (Frankfurt, eu-central-1) bölgesi var — [Supabase regions](https://supabase.com/docs/guides/platform/regions)
- Türkiye → Almanya gecikmesi için tek veri anekdot: ~25–40 ms (forum gönderisi, doğrulanmamış) — [yomotherboard](https://yomotherboard.com/?p=495458). Hetzner'in Türkiye'de veri merkezi bulunamadı.
- Hetzner 2026'da iki kez zam yaptı: 1 Nisan 2026 (cloud, dedicated, storage; %37'ye kadar) ve 15 Haziran 2026 (yalnız cloud; izleme sitelerine göre CX +%31–38, CAX +%30–33, CPX +%144–175, CCX +%113–173 — rakamlar ikincil kaynaklı ve kaynaklar arası değişiyor). Bazı kaynaklara göre CX/CAX planları 2026 sonbaharında "mevcut değil" görünüyordu — [Tom's Hardware](https://www.tomshardware.com/tech-industry/hetzner-to-raise-prices-by-up-to-37-percent-from-april-1); [heise](https://heise.de/-11333037); [wz-it](https://wz-it.com/en/blog/hetzner-price-increase-june-2026-cpx-ccx-alternatives/)

**KVKK**
- Kişisel Verilerin Yurt Dışına Aktarılmasına İlişkin Usul ve Esaslar Hakkında Yönetmelik 10.07.2024 tarihli ve 32598 sayılı Resmî Gazete'de yayımlandı — [KVKK: Yurt Dışına Aktarım](https://www.kvkk.gov.tr/Icerik/2053/Yurtdisina-Aktarim)
- Kurul 4.6.2024 tarihli 2024/959 sayılı kararla standart sözleşme metinlerini belirledi — [KVKK duyurusu](https://www.kvkk.gov.tr/Icerik/7938/Standart-Sozlesmeler-ve-Baglayici-Sirket-Kurallarina-Iliskin-Dokumanlar-Hakkinda-Kamuoyu-Duyurusu)
- Standart sözleşme metinlerinde ekleme/çıkarma/değişiklik yapılmamalı; Türkçe metin imzalanmalı, imza tarihleri ve imza yetkisi belgeleri sunulmalı — [KVKK: standart sözleşmelerde dikkat edilecek hususlar](https://www.kvkk.gov.tr/Icerik/8170/Yurt-Disina-Kisisel-Veri-Aktariminda-Kullanilacak-Standart-Sozlesmelerde-Dikkat-Edilmesi-Gereken-Hususlara-Iliskin-Kamuoyu-Duyurusu)
- Standart sözleşmeler Kurum'a "Standart Sözleşme Bildirim Modülü" üzerinden elektronik olarak bildiriliyor (25 Ekim 2024 duyurusu) — [KVKK: Bildirim Modülü](https://www.kvkk.gov.tr/Icerik/8043/Standart-Sozlesme-Bildirim-Modulu-Hakkinda-Kamuoyu-Duyurusu)

### Inferences
- **Mimari seçenekler (öneri):**
  - **Seçenek 1 — "Hızlı ve yönetilen" (MVP için önerilen):** Next.js → Vercel (functions `fra1`'e sabitlenmiş) veya Cloudflare (Workers/OpenNext; İstanbul PoP'undan statik + edge cache); PostgreSQL → Frankfurt'ta yönetilen (Supabase/Neon/RDS); görseller → R2/S3 + CDN. Statik menü kabuğu İstanbul PoP'undan gelir; dinamik istekler Frankfurt'a ~30–50 ms ek gecikmeyle gider (anekdot veriye dayalı tahmin). KVKK: yurt dışı aktarım → her işlemciyle standart sözleşme + bildirim gerekir (hukuki teyit şart).
  - **Seçenek 2 — "Veri Türkiye'de":** API + PostgreSQL → AWS İstanbul Local Zone'da EC2 (self-managed Postgres veya EC2 üstünde; RDS Local Zone'da listelenmiyor) ya da Türk sağlayıcı (Türk Telekom/Turkcell bulut, yerel VPS sağlayıcıları) üzerinde; önünde Cloudflare CDN. Yedekler: şifreli olarak S3 (Local Zone One Zone-IA + bölge kopyası için hukuki değerlendirme). Operasyon yükü daha yüksek (Postgres HA, yedek, patch) ama "verileriniz Türkiye'de" SaaS satışında (özellikle oteller) güçlü argüman ve yurt dışı aktarım sürecini büyük ölçüde azaltır (CDN/izleme araçları yine değerlendirilmeli).
  - **Pragmatik yol:** MVP'yi Seçenek 1 ile çıkar; altyapıyı container + IaC (Docker, Terraform/Pulumi) ile taşınabilir tut; ilk kurumsal talepte veya hukuk danışmanının yönlendirmesiyle Seçenek 2'ye geç. Uygulama katmanında veri minimizasyonu: misafirden hesap/kimlik isteme, sipariş için ad zorunlu olmasın; oda doğrulamasında yalnız eşleşme sonucu saklansın; kart verisi asla sisteme girmesin (sağlayıcı hosted fields/redirect → PCI kapsamı SAQ-A düzeyinde kalır).
- **Fly.io:** bölge konsolidasyonu Frankfurt'u etkilemiyor ama platform belirsizliği nedeniyle yeni proje için birincil tercih yapılmamalı.
- **Hetzner:** 2026 zamları ve plan kıtlığı "en ucuz seçenek" avantajını zayıflattı; yine de Almanya/Finlandiya'da; Türkiye veri yerleşimi sağlamaz.
- **Maliyet tahmini (kaba, kaynaklanmamış mühendislik tahmini; güncel fiyat sayfalarından teyit edilmeli):** tek müşterili MVP için yönetilen yığın (hosting Pro plan + yönetilen Postgres + realtime + Sentry + e-posta/SMS + alan adı) kabaca ayda ~$75–200; 20–50 işletmelik erken SaaS aşamasında ~$300–800/ay bandı. En büyük değişkenler: yönetilen Postgres boyutu/HA, görsel optimizasyon ücretleri, SMS (OTP/uyarı) ve gözlemlenebilirlik paketleri. AWS Local Zone fiyatları bölge fiyatından yüksek olabilir (teyit edilmedi).
- **Gözlemlenebilirlik (öneri):** Sentry (frontend + backend hata ve performans izleme, session replay'de PII maskeleme); OpenTelemetry ile trace (sipariş → ödeme → webhook → KDS zinciri tek trace/correlation id); yapılandırılmış log (tenant_id, check_id, payment_id); iş metrikleri alarmları: "X dakikadır onaylanmamış sipariş", "webhook gecikmesi", "ödeme başarısızlık oranı", "KDS bağlantısı koptu"; dış uptime izleme (Türkiye'den probe'lu) + durum sayfası.
- **Uptime ve degraded mod (öneri):** hedef servis saatlerinde ≥ %99.9 (ayda ~43 dk kesinti bütçesi); deploy'lar servis saatleri dışında veya blue/green + migration'lar geriye uyumlu (expand/contract). Degraded modlar: (1) ödeme sağlayıcısı çökmüş → politika otomatik "kasada/garsona öde" moduna düşer; (2) PMS çökmüş → room charge kuyruğa alınır, manuel inceleme listesi; (3) realtime çökmüş → KDS polling'e düşer; (4) internet tamamen kesik → misafir tarafı çalışamaz, KDS son durumu gösterir ve uyarır; işletme kâğıt/POS'a döner — tam offline-first (yerel sunucu) MVP kapsamı dışında tutulmalı. Mekân Wi-Fi'si + misafirin mobil verisi doğal yedeklilik sağlar; KDS tableti için LTE yedekli router önerilir.

### Gaps
- KVKK'nın "yurt dışındaki bulut sunucuda barındırma"ya özel güncel rehberi/kararı arama sonuçlarında bulunamadı; işleyen sıfatıyla yurt dışı bulut kullanımının aktarım sayılması genel yorumdur ve hukuk danışmanı teyidi gerekir.
- Türk bulut sağlayıcılarının (yönetilen PostgreSQL, fiyat, SLA) güncel durumu araştırılamadı.
- AWS İstanbul Local Zone'un tam servis listesi (RDS, ECS/EKS, ALB var mı) ve fiyatı toplanamadı; duyuruda yalnız EC2/EBS/S3 One Zone-IA geçiyor.
- Cloudflare'in güncel resmi PoP listesi, Workers/R2/Images fiyatları; Vercel, Supabase Pro güncel resmi fiyatları toplanamadı. Vercel'in 126 PoP'u arasında İstanbul olup olmadığı dokümanda şehir bazında listelenmiyor.
- Türkiye'den Frankfurt/İstanbul'a ölçülmüş (RUM veya probe) gecikme verisi bulunamadı; kendi ölçümünüz önerilir.

---

## 7. Test ve kalite: E2E, yük beklentisi, güvenlik (OWASP, rate limiting, tenant izolasyon testleri)

### Takeaway
En yüksek riskli iki alan para akışı ve tenant izolasyonu; ikisi de otomatik testle sürekli kanıtlanmalı. RLS'in "sessizce devre dışı kalması" bilinen bir tuzak olduğundan, izolasyon CI'da ayrı bir test paketiyle doğrulanmalıdır.

### Cited Findings
- RLS, uygulama rolü tablo sahibi/superuser ise veya `FORCE ROW LEVEL SECURITY` yoksa sessizce atlanır — bu nedenle politikaların gerçekten uygulandığı test edilmelidir — [dev.to: RLS two traps](https://dev.to/wenceslaudev/postgres-rls-multi-tenancy-two-traps-that-silently-disable-your-policies-5gn8); [AWS Prescriptive Guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/saas-multitenant-managed-postgresql/rls.html)
- Webhook'larda yinelenen ve sırasız teslimat gerçek üretim davranışıdır; testler bunu simüle etmelidir — [Hookdeck](https://hookdeck.com/webhooks/stripe/guide-duplicates-ordering-retries-timeouts)
- Core Web Vitals değerlendirmesi 75. yüzdelikte, mobil ayrı yapılır — performans testlerinin mobil profil üzerinden kurulması gerekir — [web.dev](https://web.dev/articles/vitals)
- QR ordering'e özgü tehditler: paylaşılan statik QR ile uzaktan sahte sipariş ve fiziksel QR değiştirme — [IJRASET](https://www.ijraset.com/research-paper/enhancing-user-experience-in-qr-based-restaurant-ordering-systems); [SpotOn](https://www.spoton.com/blog/tips-for-restaurants-avoid-qr-code-fraud/)

### Inferences
- **Test piramidi (öneri):**
  - Unit: fiyat/vergi/yuvarlama, policy motoru değerlendirmesi, state machine geçiş tablosu (property-based test: rastgele kalem/bölme kombinasyonlarında "ödemeler toplamı = adisyon toplamı", "asla fazla tahsilat yok").
  - Integration (gerçek Postgres, Testcontainers): RLS izolasyon paketi — tenant A bağlamıyla tenant B'nin her tablosuna SELECT/INSERT/UPDATE/DELETE denemesi 0 satır/hata dönmeli; yeni tablo eklenince RLS'siz kalmasını engelleyen şema lint testi ("tenant_id olan her tabloda RLS + FORCE açık mı?").
  - Contract: ödeme/PMS adaptörleri için sandbox + kaydedilmiş fixture'larla sözleşme testleri; webhook'lar için "duplicate, out-of-order, gecikmeli, imzası bozuk" senaryoları.
  - E2E (Playwright): mobil emülasyon (iPhone/Android viewport, yavaş 3G/4G throttle), kritik akışlar: QR aç → menü → modifier'lı ürün → sepet → sipariş → ödeme (sandbox) → KDS'te görünme → durum güncellemesi misafire yansıma; iki tarayıcı context'iyle hesap bölme ve eşzamanlı ödeme yarışı; RTL (Arapça) görsel regresyon; axe-core erişilebilirlik taraması; offline/reconnect senaryosu (`context.setOffline`).
  - Performans: Lighthouse CI bütçeleri; görsel regresyon (ekran görüntüsü karşılaştırma) premium UX için değerli.
- **Yük beklentisi (tahmin):** tek mekânda pik: ~50–150 eşzamanlı misafir oturumu, dakikada ~5–20 sipariş; 100 işletmelik SaaS'ta pikte saniyede birkaç sipariş, birkaç bin eşzamanlı SSE/WebSocket bağlantısı. Bu, tek orta boy Postgres + 2 uygulama instance'ı ile rahat karşılanır; darboğaz adayı eşzamanlı bağlantı sayısı (realtime) ve DB connection pool'dur (PgBouncer/pooler). k6 ile "öğle piki" senaryosu (menü okuma ağırlıklı %95, yazma %5) ve "herkes aynı anda hesap ödüyor" senaryosu yeterli.
- **Güvenlik (öneri, OWASP Top 10/ASVS çerçevesinde):** en kritik sınıf Broken Access Control/IDOR (check_id, order_id tahmin edilemez UUID + her sorguda oturum-spot-tenant bağı kontrolü); sunucu tarafı fiyat hesaplama (istemciden gelen fiyata asla güvenme); rate limiting katmanlı (CDN/WAF + uygulama: IP, oturum, spot, tenant başına; sipariş ve ödeme endpoint'leri için sıkı limit); webhook imza doğrulama + replay koruması; personel paneli için güçlü auth (passkey/2FA, cihaz/PIN ile hızlı geçiş, rol bazlı yetki: garson/mutfak/yönetici/sahip); admin aksiyonları audit log'da; secrets yönetimi; bağımlılık taraması; CSP + ödeme iframe/redirect izinleri; yılda bir dış pentest (SaaS satışında otel zincirleri isteyebilir).

### Gaps
- Playwright'ın güncel sürümü/özellikleri ve k6 vb. için güncel kaynak toplanmadı; öneriler genel pratiğe dayanır.
- QR sipariş sistemlerinde gerçek dünyadaki yük profillerine dair yayımlanmış veri bulunamadı; rakamlar tahmindir.
- OWASP dokümanlarına doğrudan atıf için kaynak toplanmadı (genel bilgi olarak kullanıldı).

---

## 8. Build-vs-fork: büyük açık kaynak POS/sipariş sistemini fork'lamak vs greenfield + seçici kütüphane kullanımı (Medusa/Vendure/Saleor, Payload/Directus)

### Takeaway
Headless e-ticaret çekirdekleri (Medusa, Vendure, Saleor) restoran iş akışlarını (modifier grupları, masa/adisyon, mutfak fişi, hesap bölme, oda hesabına yazma) kutudan çıktığı gibi karşılamıyor — bulunan karşılaştırmaların hiçbiri bu alanı ele almıyor. Premium UX ve özel "payment policy" mantığı ürünün çekirdeği olduğundan greenfield domain modeli + hazır altyapı kütüphaneleri (auth, admin/CMS, kuyruk, UI kit) daha düşük toplam maliyetli görünüyor.

### Cited Findings
- 2026 karşılaştırmasına göre: Medusa JS/TS-native modüler commerce, Saleor GraphQL-first çok kanallı, Vendure TypeScript/NestJS ekipleri için — [PkgPulse](https://www.pkgpulse.com/guides/medusa-vs-saleor-vs-vendure-headless-ecommerce-2026)
- Lisanslar: Saleor (Python, BSD-3), Medusa (TypeScript, MIT çekirdek); Vendure (TypeScript) GPLv3. Medusa'nın ana API'si REST, Saleor ve Vendure GraphQL. Vendure ve Medusa tek Node süreci + PostgreSQL ile çalışır; Saleor Python + Redis + Celery worker gerektirir (yalnızca arama özeti; ikincil kaynaklar, biri Vendure'un kendi blogu) — [Vendure blog](https://vendure.io/blog/best-headless-commerce-platforms); [PkgPulse](https://www.pkgpulse.com/guides/medusa-vs-saleor-vs-vendure-headless-ecommerce-2026)
- Payload CMS'in resmi multi-tenant eklentisi (`@payloadcms/plugin-multi-tenant`) belirtilen koleksiyonlara tenant alanı ekleyerek admin panelde multi-tenancy kurar; tenant izolasyonu altyapısını sağlar, frontend routing'i sağlamaz (domain/tenant çözümleme uygulamanın işi). Dokümanlarda v3 ve v4 bölümleri mevcut — hedef sürüm kontrol edilmeli — [Payload docs: multi-tenant](https://payloadcms.com/docs/plugins/multi-tenant); [Payload rehberi](https://payloadcms.com/posts/guides/building-multi-tenant-apps-with-payload-end-to-end)
- Sunday mühendislik ekibi XP (extreme programming) ve "software craft" yaklaşımıyla çalıştığını, misafirlerin "saniyeler içinde" ödemesini hedeflediğini belirtiyor; POS entegrasyon backend ilanı caching, rate limiting, TTL ve tutarlılık stratejilerinden bahsediyor (iş ilanı — mimari teyidi değil) — [sunday blog](https://sundayapp.com/en-gb/why-working-at-sunday-as-an-engineer-hits-different/); [iş ilanı](https://jobs.coatue.com/companies/sundayapp/jobs/58668810-senior-software-engineer-back-end-pos-integr)

### Inferences
- **Fork maliyeti (yargı):** büyük bir açık kaynak POS/sipariş sistemini fork'lamak ilk 2–3 ayda hız kazandırır gibi görünür; sonrasında (a) upstream ile ayrışma → her güvenlik yaması/sürüm için merge maliyeti, (b) yabancı veri modeli ve UI mimarisinin premium, özgün misafir deneyimine direnç göstermesi, (c) genellikle farklı dil/ekosistem (PHP/Python/Java), (d) copyleft lisans (GPL/AGPL) SaaS ve white-label satışta hukuki risk, (e) kullanılmayan özelliklerin (stok, muhasebe, donanım sürücüleri) bakım yükü. Fork ancak ürün o sistemin %70+'ını olduğu gibi kullanacaksa ve ekip o yığında uzmansa mantıklıdır; burada farklılaştırıcı (misafir UX + policy motoru + oda hesabı) zaten sıfırdan yazılacak kısımdır.
- **Headless commerce çekirdeği (yargı):** Medusa/Vendure'da ürün-varyant-sepet-sipariş-ödeme modülleri var, ancak "kargo/fulfillment" merkezli sipariş yaşam döngüsü; masa/adisyon, round'lar halinde sipariş, kısmi ödeme/bölüşüm, KDS, KDV'nin kalem bazında ayrışması ve Türkiye ödeme sağlayıcıları özel geliştirme gerektirir. Çekirdeği bükmek, 15–25 tabloluk kendi domain modelini yazmaktan pahalıya gelebilir. Vendure'un GPLv3 lisansı ayrıca değerlendirilmeli.
- **Seçici yeniden kullanım önerisi:** domain (menü, sipariş, adisyon, ödeme, policy) greenfield; altyapı hazır: auth (Better Auth/Supabase Auth/Clerk — personel için), admin UI (shadcn/ui + TanStack Table/Form ile özel admin; veya içerik ağırlıklı kısımlar için Payload — Next.js içinde çalışır, multi-tenant eklentisi var), dosya/görsel (R2/S3 + image CDN), kuyruk (pg-boss/Graphile Worker), QR üretimi (qrcode kütüphanesi + SVG/PDF şablon), i18n (next-intl), ödeme sağlayıcı SDK'ları, e-posta/SMS sağlayıcıları. Payload'ı "tüm backend" yapmak yerine yalnız menü/içerik yönetimi için kullanmak veya hiç kullanmayıp özel admin yazmak arasında karar, admin UX'in ne kadar özel olacağına bağlı; para tabloları Payload koleksiyonu olmamalı (transaction/ledger kontrolü tam elde olmalı).
- Directus benzer şekilde hızlı CRUD admin sağlar ama lisans (BSL türevi, gelir eşiği) ve özel iş mantığının hook'lara dağılması riskleri vardır (araştırmacının bilgisi; bu çalışmada kaynaklanmadı).

### Gaps
- Fork bakım maliyetine dair nicel (kişi-ay) kamuya açık veri bulunamadı; değerlendirme nitel yargıdır.
- Açık kaynak restoran POS/QR sipariş projelerinin (ör. TastyIgniter, Floreant, Odoo POS, URY, Enatega vb.) güncel durum, lisans ve kalite karşılaştırması yapılamadı.
- Medusa/Vendure/Saleor'un güncel sürümleri ve restoran eklentileri (varsa) doğrulanamadı; Payload v4'ün yayın durumu (dokümanlarda v4 yolu görünüyor) teyit edilemedi; Directus için kaynak toplanmadı.
- me&u/Mr Yum, Toast, Square'in mühendislik yığınlarına dair kullanılabilir birincil kaynak bulunamadı.

---

## 9. Gerçekçi MVP kapsamı ve 1–3 geliştiricilik ekip için aşamalı yol haritası

### Takeaway
İlk müşteri (altında kafe, üstünde otel) için MVP, tek tenant gibi çalışan ama baştan multi-tenant modellenmiş bir sistem olmalı: misafir menü + sipariş + tek ödeme sağlayıcısı + KDS + temel admin + policy motorunun 3–4 modlu sade hali. PMS entegrasyonu, hesap bölmenin gelişmiş modları ve self-servis SaaS onboarding sonraki fazlara bırakılmalı.

### Cited Findings
- Cache Components yeni Next.js projelerinde varsayılan ve Next.js 17'de standart olacak — MVP'yi bu modelle başlatmak sonradan göç maliyetini önler — [Next.js 16.4 blog](https://nextjs.org/blog/next-16-4)
- Paylaşılan şema + tenant_id + RLS, B2B SaaS için önerilen varsayılan — multi-tenancy'yi baştan modellemenin maliyeti düşük — [ClickHouse](https://clickhouse.com/resources/engineering/multi-tenant-saas-postgres-architecture)
- Yurt dışı barındırma için KVKK standart sözleşme + bildirim süreci gerekir — canlıya çıkış takvimine hukuki adım olarak eklenmeli — [KVKK: Yurt Dışına Aktarım](https://www.kvkk.gov.tr/Icerik/2053/Yurtdisina-Aktarim)
- Yeme-içme KDV'si %10, alkol %20 — MVP'de bile kalem bazlı vergi kategorisi zorunlu — [Alomaliye](https://www.alomaliye.com/2024/05/08/yeme-icme-hizmetlerinde-kdv-oran-karmasasina-bir-bakis-2/)

### Inferences
(Tamamı araştırmacının planlama önerisidir; süreler 1–3 kişilik deneyimli ekip varsayımıyla kaba tahmindir.)

- **Önerilen yığın özeti:** Next.js 16.4+ (App Router, Cache Components, React 19.3) · TypeScript · Tailwind + shadcn/ui (Radix/Base UI) · Motion + View Transitions · next-intl · PostgreSQL (RLS, Drizzle/Kysely) · pg tabanlı job kuyruğu + transactional outbox · Realtime: SSE (+ Supabase Realtime veya Centrifugo) · Ödeme: tek yerel sağlayıcı, adaptör arayüzü arkasında · Storage/CDN: R2/S3 + Cloudflare · Sentry + OpenTelemetry · Playwright + Vitest · monorepo (pnpm + Turborepo): `apps/guest`, `apps/staff` (KDS + admin), `packages/domain`, `packages/db`, `packages/adapters`.
- **Faz 0 — Keşif ve temel (2–3 hafta):** mekânda gözlem (kafe servis akışı, oda servisi akışı, mevcut POS/PMS/yazarkasa), ödeme sağlayıcı seçimi ve başvurusu (onay süreci uzun olabilir — erken başlat), mali müşavirle fiş/adisyon/KDV akışı, KVKK aydınlatma metni + hosting kararı; tasarım sistemi ve misafir akışı prototipi (gerçek cihazda); repo, CI/CD, ortamlar, şema iskeleti (tenant/location/zone/spot), RLS test altyapısı.
- **Faz 1 — MVP (≈ 8–12 hafta) — ilk müşteride canlı:**
  - Misafir: QR → menü (kategori, arama, fotoğraf, alerjen, modifier, TR/EN), sepet, sipariş notu, sipariş durumu takibi, garson çağır/hesap iste; ödeme: prepay (kart, 3DS) + "kasada/garsona öde"; open tab (limitli, personel onaylı) basit haliyle.
  - Personel/KDS: gelen sipariş akışı (ses + wake lock + reconnect/replay), kabul/hazır/teslim, ürün 86'lama, masa/adisyon görünümü, manuel ödeme işaretleme, iade (tam).
  - Admin: menü CRUD + görsel yükleme, zone/masa/oda yönetimi, QR üretimi (PDF/SVG toplu baskı), payment policy (zone + saat bazlı, 4 mod), kullanıcı/rol, basit gün sonu raporu.
  - Oda servisi: oda QR'ı + prepay; "odaya yaz" = personel onaylı, PMS'e **manuel** aktarım listesi (entegrasyon yok).
  - Kalite: idempotency + webhook işleme + ledger + audit log ilk günden; E2E kritik akışlar; Sentry; yedekleme/geri yükleme tatbikatı.
  - Bilinçli kapsam dışı: hesap bölme (yalnız "tamamını öde" + serbest tutar), sadakat/kampanya, stok, çoklu şube raporlama, self-servis tenant onboarding, native app, tam offline mod.
- **Faz 2 — Sağlamlaştırma ve otel derinliği (≈ 6–10 hafta):** kaleme göre/eşit hesap bölme, bahşiş, kısmi iade; PMS adaptörü (ilk müşterinin PMS'i) ile oda doğrulama + folio post; yazıcı/fiş entegrasyonu veya POS adaptörü (gerekiyorsa); AR/RU/DE + RTL; istasyon bazlı KDS yönlendirme; gelişmiş policy koşulları (tutar eşiği, misafir doğrulama); analitik (dönüşüm, ortalama sepet, hazırlama süreleri); performans ve erişilebilirlik denetimi; pentest.
- **Faz 3 — SaaS'laşma (≈ 8–12 hafta):** tenant onboarding sihirbazı, plan/abonelik faturalama, white-label tema + custom domain, ikinci ödeme sağlayıcı adaptörü, alt üye işyeri/pazaryeri modeli (ödemenin işletmeye dağıtımı — regülasyon ve sağlayıcı modeline bağlı), tenant başına limitler/kotalar, destek araçları (impersonation + audit), durum sayfası, dokümantasyon; "veri Türkiye'de" dağıtım seçeneği; NFC etiketleri, dönen QR (ekranlı noktalar).
- **Ekip ölçeğine göre:** 1 geliştirici → Faz 1 ~3–4 ay, Supabase gibi BaaS ile altyapıyı kısalt, admin'i sade tut; 2 geliştirici → biri misafir UX + tasarım sistemi, diğeri backend/ödeme/KDS; 3 geliştirici → üçüncüsü entegrasyonlar (PMS/POS/yazıcı) + altyapı/test. Premium UX önceliği nedeniyle yarı zamanlı da olsa bir ürün tasarımcısı kritik.
- **En büyük takvim riskleri:** (1) ödeme sağlayıcı onayı ve "platform adına tahsilat" modelinin hukuki yapısı, (2) PMS/POS satıcılarının API erişimi vermesi, (3) mali belge (yazarkasa/e-adisyon) uyumu, (4) mekân Wi-Fi/cihaz gerçekleri (KDS tablet, ses, uyku modu), (5) personel alışkanlıkları — pilotta sahada bulunmak.

### Gaps
- Süre tahminleri kaynağa dayanmaz; benzer ürünlerin (Sunday, me&u vb.) MVP sürelerine dair kamuya açık veri bulunamadı.
- İlk müşterinin mevcut POS/PMS/yazarkasa altyapısı bilinmiyor; Faz 2 kapsamı buna göre değişir.
- Türkiye'de platformun işletmeler adına tahsilat yapmasının (ödeme kuruluşu/pazaryeri modeli, 6493 sayılı Kanun kapsamı) regülasyon boyutu bu görevde araştırılmadı — SaaS fazından önce hukuki inceleme gerekir.
