# Harcama yolları (spend paths)

Bu belge, modele giden **her çağrının** hangi kod yolundan çıktığını, hangi
kimlikle izlendiğini, hangi fiyatla ücretlendiğini ve reMona'nın hangi
defterine düştüğünü tek yerde toplar. Amaç, B03 (ortak bütçe rezervasyonu) ve
C05 (maliyet mutabakatı) işlerine ölçülmüş bir zemin vermek.

Ölçüm yöntemi: sentetik fatura. Sahte bir uç (`127.0.0.1`) her isteği bir fatura
satırı olarak kaydeder; kullanım belirleyicidir ve satır başına **tektir**
(parmak izi: giriş, önbellek, yazma, çıkış token'ları). Her yanıt tekil bir
çağrı kimliği taşır (gövde `id` + `x-request-id`). reMona'nın defteri `cost`
olaylarıdır: olaylar birikimlidir, ardışık iki olayın **farkı** tek çağrının
kaydıdır; C05 sonrası her olay son çağrının **deltasını** (`call`) ve çağrı
kimliğini taşır. `usage` akışı, `done.cost` (tam `calls[]`) ve kalıcı koşu
defteri (`providers/run-events.js`) ayrı ayrı sayılır. Ölçümler 14 Aralık
2026'da Node 24.16.0 / Windows üzerinde, ağsız ve Electron'suz alındı; canlı
sağlayıcı çağrılmadı. Yeniden üretmek için:

```
node tools/spendmap-check.mjs
node tools/costrecon-check.mjs
```

## Yol haritası

| Yol | Kod (dosya:satır) | Çağrı kimliği | Fiyat kaynağı | Muhasebe kuyusu | Bütçe denetimi | Kanıt | Durum |
|---|---|---|---|---|---|---|---|
| Ana döngü turu (Chat Completions) | `providers/agent.js:8387` → `:6832` | **`requestId` gönderilir (`x-request-id`) + sağlayıcı gövde/başlık kimliği deftere** (C05) | `priceOf` `agent.js:8089` ← sağlayıcı model kaydı + `price_version` | `accountUsage` → `cost` olayı → `done.cost.calls` | **çağrı öncesi rezervasyon** (`providers/spend-ledger.js`) + tur başı | `spendmap-check` "ana döngü" (3/3) · `budgetres-check` · `costrecon-check` | **uzlaşan** / rezerve |
| Ana döngü (Messages) | `agent.js:7878` → `:7019` | aynı (C05) | aynı | aynı | aynı | "Messages protokolü" (2/2) | **uzlaşan** |
| Ana döngü (Responses) | `agent.js:7880` → `:7171` | aynı (C05) | aynı | aynı (önbellek **okunuyor** — G-13 kapandı) | aynı | "Responses" (uzlaşan) | **uzlaşan** |
| Adım tavanı final turu | `agent.js:9191` | aynı (C05) | aynı | aynı | **çağrı öncesi rezervasyon** | "adım tavanı" (7/7) | **uzlaşan** |
| Ön plan alt ajan (aynı fiyat) | `subagent-run.js:136` → `agent.js:9025` | çocuk isteği kimlik türetir; `usage` işareti (`__remonaCall`) çocuğun modelini/kimliğini üst muhasebeye taşır | **çocuğun KENDİ modelinin fiyatı** (C05; G-12 kapandı) | çocuk `usage` → `accountUsage` → ayrı çağrı kaydı | **kök defterden rezervasyon** (B03; `root_run_id`, `budget_usd: 0`) | "ön plan çocuk" (4/4) · `costrecon` | **uzlaşan** / `usage` akışında **G-18** |
| Arka plan alt ajanı | `renderer/subagents.js:246` → `renderer/app.js:4177` → `/v1/agent/run` | koşu kimliği (`run_id`, `chat_id`) — çağrı kimliği C05 ile koşu içinde | model kaydı + `price_version` | **ayrı koşu**: kendi `runCost`, kendi `done.cost.calls` | **kök defter paylaşımı** (B03; `root_run_id`). Bugünkü renderer bu alanı **göndermiyor** → her koşu kendi defterini açar (G-3) | "arka plan" emülasyonu · `costrecon` | **G-3** |
| Tekrar (429/503/zaman aşımı) | `agent.js:8385-8469` | **her DENEME ayrı `requestId`** (C05) | aynı | başarısız deneme `cancelled_unbilled`/`pending` kaydı; USD yalnız başarılıda | **her deneme ayrı rezervasyon**; 4xx/5xx ücretsiz iade, zaman aşımı belirsiz | "tekrar 429/503/zaman aşımı" · `costrecon` | **uzlaşan** (denemeler görünür) |
| Kopan akış / belirsiz fatura | `agent.js:6818`, `:8441-8446` | aynı (C05) | aynı | **`pending` çağrı kaydı + `spend_pending` olayı** (C05) | rezervasyon **tutulur** (`cancelled_ambiguous`), mutabakat bekler | "kopan akış" | **uzlaşan** (kayıt var) / geç fatura mutabakatı açık |
| İptal (iptal edilen koşu) | `agent.js:8265`, `:9199-9202` | aynı (C05) | aynı | tamamlanan turlar + süren çağrılar `pending` (kendi çocuk defterlerinde) | süren çağrı belirsiz iptal → rezerve kalır; tamamlananlar kesinleşir | "iptal" · `costrecon` | **uzlaşan** (kayıt var) |
| Küçültme — taşma | `agent.js:8022` → `:8051` | aynı (C05) | aynı | özet çağrısı ayrı çağrı kaydı | **çağrı öncesi rezervasyon** (B03) | "taşma küçültmesi" (2/2) · `costrecon` | **uzlaşan** / `usage` akışında **G-18** |
| Küçültme — NUDGE | `agent.js:8024-8028` | aynı (C05) | aynı | **ilk özetin kullanımı düşer** | çağrı öncesi rezervasyon; kullanım kaybı sürer | "NUDGE" | **G-5** |
| Küçültme — boş özet | `agent.js:8044-8050` | aynı (C05) | aynı | **iki çağrı da düşer** | çağrı öncesi rezervasyon; kullanım kaybı sürer | "boş özet" | **G-5** |
| Guardian (denetçi) | `agent.js:7448-7471` | **`requestId` + sağlayıcı kimliği** (C05) | aynı + `price_version` | **`accountUsage`** (C05; G-6 kapandı) | yok | "guardian" (uzlaşan) | **uzlaşan** |
| Görsel üretim | `agent.js:5695` → `providers/imagegen.js:98` | **`requestId`** (C05) | `imageGenConfig.unitPriceUsd`/`price`; yoksa **unpriced** | **`done.cost.calls` birim kaydı** (C05; G-9 kısmen) | yok | "görsel" · `costrecon` | **kayıtlı** / cost olayı akışı dışı |
| Görüntü köprüsü (vizyon) | `agent.js:6014-6024`, `:7862-7873` → `providers/vision-evidence.js:487` | yok | vizyon modelinin kaydı | **yok** (`usage` kanaldan dönmez) | yok | "görüntü köprüsü" | **G-10** |
| Sohbet başlığı | `renderer/app.js:3015` | **dış kayıt sözleşmesi** (`externalCallRecord`); renderer bağlanmadı | istek gövdesinde fiyat yok | **dış kayıt** (C05 sözleşmesi; renderer çağırmalı) | yok | "başlık" (kaynak işlevi koşturuldu) · `costrecon` | **G-7** (renderer bağlanmalı) |
| "Bu arada" sorusu | `renderer/app.js:10347` | yok | yok | **yok** | yok | kaynak okuması | **G-8** |
| Sohbet modu | `renderer/app.js:3712`, `:3809`, `:3915` | yok | istatistik ekranı yerel fiyatlar | renderer `usageLog` (`_scope: 'chat'`) | **yok** (`runChat` gövdesinde bütçe alanı yok) | kaynak okuması + `stats.js` | **G-11** |
| Sohbet arama döngüsü | `providers/agent.js:9242` (`runLocalChatSearch`) | yok | yok | yalnız `usage` olayı; `cost` yok | yok | "sohbet araması" (2 satır, 0 cost) | **G-11** |
| Model sınama (TTFT) | `providers/gateway.js:670-726` | yok | yok | yok (ilk parçada keser) | yok | kaynak okuması (0 `usage`) | **G-11** |
| Otomasyon (zamanlanmış görev) | `renderer/app.js:16154` → sohbet/coder yolu | yolun kendisiyle aynı | yolun kendisiyle aynı | yolun kendisiyle aynı | `agent` modunda koşu başına | kaynak okuması (yeni yol yok) | **G-11** / **G-3** ile aynı |
| CLI (`remona`) | `cli/runtime.js:188` → `/v1/agent/run` | ana döngüyle aynı | aynı | aynı | `--budget` → `budget_usd` | kaynak okuması (yol aynı) | coder yolu = **uzlaşan** |
| Uzak/mobil (röle) | `providers/remote.js` → ağ geçidi → `/v1/agent/run` | aynı | aynı | aynı | aynı | kaynak okuması | coder yolu = **uzlaşan** |
| Kalıcı koşu defteri | `providers/run-events.js:400` | `requestId` + `price_version` (C05) | — | `cost` satırı **birikimli + `call` deltası kimlikli**; `usage` **geçici** (`:42-43`) | — | "kalıcı defter" | **G-16** (kimlik kapandı; usage açık) |
| Kullanım istatistikleri | `renderer/stats.js:94` ← `renderer/app.js:4390`, `:10440` | yok | `modelPriceLookup` | mesaj `meta.usage` + `usageLog` | — | "istatistik" | **G-15** |

Fiyatın tek kaynağı sağlayıcı model kaydıdır: uç `/v1/models` meta'sı
(`remona.price`) → `providers/gateway.js:626` → `providers/store.js:268`
(`sanitizeModelPrice`). Kendi ucunuz bu meta'yı vermiyorsa model **fiyatsızdır**
(G-14).

## Uzlaşan yollar

Ölçülen ve bire bir uzlaşan yollar: ana döngü (3/3), Messages (2/2), adım
tavanı final turu (7/7), aynı fiyatlı ön plan çocuk (4/4), çocuk 400 verdiğinde
tamamlanan turlar (3/3), taşma küçültmesi (2/2), 429/503/zaman aşımı sonrası
başarılı çağrı (1/1), iptal edilen koşuda tamamlanan dokuz çağrı (9/9), bütçe
senaryosunda tek koşu (6/6) ve iki kabul edilen çocuk (4/4). Her senaryoda
"defterde faturası olmayan kayıt" sayısı **0** ve toplamlar **sente kadar**
eşit.

Bu, "her çağrı bir kez ve doğru tutarla yazılıyor" demektir. C05 sonrası
*hangi çağrının* yazıldığı da görünür: her kayıt `requestId` + sağlayıcı
kimliği taşır, yeniden denemeler ayrı kayıttır (G-1 kapandı).

## Ortak bütçe rezervasyonu (B03)

Modül `providers/spend-ledger.js` (bağımlılıksız, süreç içi). API:
`open({rootRunId, capUsd})`, `reserve(rootRunId, requestId, maxCostUsd)`,
`settle(rootRunId, requestId, actualUsd)`, `cancel(rootRunId, requestId,
{ambiguous?})`, `remaining(rootRunId)`. Formül:
`kalan = tavan − kesinleşen − açık rezervasyonlar`.

Durum makinesi: `open → settled | cancelled_unbilled | cancelled_ambiguous`.
- `settle` HER durumdan gerçek ücreti yazar; ikinci settle çift saymaz.
- `cancel` açık rezervasyonu **tam bir kez** iade eder; ikinci cancel, settle
  sonrası cancel ve belirsiz iptal sonrası cancel no-op'tur.
- `cancelled_ambiguous` rezervasyonu **tutar**: çağrı kesildi ama fatura
  bilinmiyor; `settle` (mutabakat) gelene kadar kalan bütçeden düşülü kalır.
- Gerçek ücret rezervasyonu aşarsa kalan **negatife** düşer ve `overReserved`
  görünür; sıfıra kırpılmaz.

Çağrı yolları: ana döngü turu, adım tavanı finali, özet/NUDGE, yeniden deneme
(her deneme yeni `requestId`), ön plan çocuk (`root_run_id` ile AYNI defter),
arka plan çocuk (renderer `root_run_id` gönderdiğinde). Kök kimliği yoksa
defter açılmaz: doğrudan (kimliksiz) çağrılar eski tur-sonu kapısını korur.

50 eşzamanlı sahte istek (tavan $1, üst sınırlar $0,01–$0,04): **42/50 kabul**,
kabul edilen üst sınırların toplamı **$1,000000000**, aşım **$0,000000000**.
İptal matrisi: bir kez iptal iade eder, ikinci iptal etmez; settle sonrası iptal
iade etmez; rezervasyonu aşan fatura kalanı negatife düşürür; belirsiz iptal
rezerve kalır, mutabakatla kapanır. Kapı: `node tools/budgetres-check.mjs`
(41/41).

**Açık kalan (renderer):** arka plan çocuğu bugün `root_run_id` göndermiyor
(`renderer/app.js` → `runAgent` gövdesi). B03 kök paylaşımını tüketim tarafında
hazırladı; renderer'ın `payload.root_run_id = <ana sohbetin kök koşusu>` ve
`payload.parent_run_id` alanlarını göndermesiyle G-3 tam kapanır. Bu dosya B04
sahipliğinde olduğu için burada değiştirilmedi.

## Paralel deney: ortak tavan (B03 sonrası)

A05'in B03 öncesi ölçümü: tek üst bütçe `budget_usd = B` altında eşzamanlı ön
plan çocukları denetlenmiyordu (`subagent-run.js:103` çocuğa `budget_usd: 0`
verir; kapı yalnız ana döngünün tur başında, `agent.js:8269`, çalışır). Tek
koşu 1,34×, sekiz çocuk 41 çağrıda **16,70×** ($0,1437773 aşım), arka plan
4,40×; 41 `cost` olayının 38'i `over` idi.

B03 sonrası: her model çağrısı çağrıdan **ÖNCE** kök defterde en yüksek
bedeliyle rezerve edilir (`kalan = tavan − kesinleşen − açık rezervasyon`).
Aynı `spendmap-check` senaryoları, kök kimliği ve gerçekçi tavanla (en yüksek
tek çağrı = bağlam penceresi × en pahalı oran = $0,256):

| Senaryo | Tavan | Çağrı | Gerçek toplam | Aşım | Oran |
|---|---:|---:|---:|---:|---:|
| Tek koşu (1,5 × en yüksek çağrı) | $0,384000 | 6 | $0,0162801 | $0 | 0,04× |
| 8 eşzamanlı çocuk (2,05 × en yüksek çağrı) | $0,524800 | 4 | $0,0106210 | $0 | 0,02× |
| Arka plan: üst + 2 çocuk + sentez (2,05×) | $0,524800 | 4 | $0,0102724 | $0 | 0,02× |

Sekiz çocuktan yalnız **ikisi** rezerve edilebildi; altısı çağrı YAPMADAN
`budget` ile durdu. Arka planda üç çocuktan biri aynı şekilde çağrısız durdu.
Rezervasyon "en yüksek bedel"dir; fatura gerçek kullanımdır, fark bir sonraki
çağrıya geri açılır (yukarıdaki toplamlar tavanın çok altında kalır).

## Bilinmeyen fiyat (B03 sonrası)

A05'in B03 öncesi ölçümü: model kaydında `price` yoksa (`priceOf` → `null`)
token'lar sayılıyor, `done.cost.usd = 0`, `priced: false` oluyor ve bütçe kapısı
`price` olmadığı için **tamamen açıktı** (`agent.js:8269`): `$0,000001` bütçeyle
bile üç çağrı koştu; faturada gerçek karşılığı **$0,0236358**'ydi.

B03 sonrası: USD tavanı varsa ve fiyat güvenilir değilse çağrı **başlamaz**.
`priceForReservation` dört oranın (`in/cached/write/out`) hepsini açıkça
sayısal ister; eksik alan 0 sayılmaz (plan §05 madde 4: kesin sınır isteyen iş
bekletilir; kullanıcı token/süre sınırına geçebilir). Tavan yoksa eski davranış
sürer (`priced: false`, `usd: 0`). Ölçüm: `$0,000001` tavan + `run_id` → **0
çağrı**, fatura $0; kısmi `{in: 1}` fiyat + tavan → **0 çağrı**; kapsam
penceresi bilinmeyen model + tavan → **0 çağrı** (`no_max`). Birim fiyatlı
kayıt (`{unit, value}`) token fiyatı taşımadığı için aynı yoldan reddedilir.

## Bilinen boşluklar

Her boşluk `tools/spendmap-check.mjs` içindeki `KNOWN_GAPS` tablosunda adıyla
ve **ölçülen değeriyle sabitlidir**. Boşluk düzelirse ya da kötüleşirse kapı
düşer; sabit ve bu belge birlikte güncellenir. Sabitlerin hepsi yukarıdaki
komutun çıktısından alındı.

### G-1 · Çağrı kimliği — C05 ile kapandı
C05 öncesi: ne gönderilen ne alınan kimlik deftere taşınıyordu. C05 sonrası her
deneme `requestId` üretir (`<run>#<sıra>:<tür>`), bunu sağlayıcıya
`x-request-id` olarak **gönderir**, dönen gövde `id`'sini ve yanıt başlığındaki
`x-request-id`'yi **deftere yazar**. Ölçüm (aynı senaryolar): gönderilen kimlik
**86** satırda var (0 → 86), sağlayıcı kimliği taşıyan defter kaydı **91**
(0 → 91), sunulan farklı kimlik **21** (değişmedi). `costrecon-check` her
fiyatlı/model çağrısında `requestId` + `provider_request_id` arar.
**Kalan:** renderer başlık/"bu arada" çağrıları hâlâ kimliksiz (G-7/G-8).

### G-2 · Ortak tavan: tek koşu ve eşzamanlı çocuklar (B03 ile kapandı)
B03 öncesi: `subagent-run.js:103` çocuğa `budget_usd: 0` veriyordu; tek koşuda
1,34×, sekiz çocukta **16,70×** ($0,1437773 aşım), 41 `cost` olayının 38'i
`over`. B03 sonrası (aynı senaryolar, kök kimliği + gerçekçi tavan): tek koşu
6 çağrı / 0,04× / **aşım 0**; sekiz çocuktan yalnız ikisi rezerve edilebildi,
çocuk çağrısı 4 / 0,02× / **aşım 0**; `over` olayı 0. Sabit bu yeni değerlerle
güncellendi — rezervasyon kaldırılırsa kapı iki yönde de düşer.
**Kalan sınır:** kök kimliği taşımayan doğrudan çağrılar eski tur-sonu kapısını
korur (defter kök koşuya bağlanır).
**Öneri (B03):** yapıldı; `providers/spend-ledger.js` + `agent.js` çağrı öncesi
rezervasyon, iptalde tek iade.

### G-3 · Arka plan alt ajanlarında ortak tavan (B03 ile tüketim tarafı kapandı)
B03 öncesi: her arka plan çocuğu `renderer/app.js:4177` ile **aynı genel
bütçeyi** kendi koşusuna alıyordu; 1 + 3 + 1 = 5 koşu, B'nin **4,40 katı**.
B03 sonrası (çocuklara `root_run_id` verildiğinde): 5 koşu, 4 çağrı, 0,02×,
aşım 0; üç çocuktan biri rezervasyon reddiyle **çağrı yapmadan** durdu,
ikisi tamamlandı (`budget,finished,finished`).
**Açık kalan:** bugünkü renderer `root_run_id` göndermiyor; alan gelmeden her
arka plan koşusu kendi defterini açar (tavan çoğalmaz, ama ortak sayılmaz).
**Öneri (B03):** renderer `payload.root_run_id`/`parent_run_id` gönderir (B04
sahipliği); tüketim tarafı hazır.

### G-4 · Belirsiz faturalı çağrı — C05 ile kayıt eklendi
C05 öncesi: kopan akış (1 satır), zaman aşımı (1) ve iptal edilen koşuda süren
8 çalışma faturasında görünüyor ama defterde ne kullanım ne bekleme kaydı vardı
(**0**). C05 sonrası her deneme kendi `call` kaydını taşır: HTTP reddi
`cancelled_unbilled`, zaman aşımı/kopan akış/iptal **`pending`** + `usd: null`
ve `spend_pending` olayı. Ölçüm: ana akışta **2** (zaman aşımı + kopan akış),
iptal edilen koşunun 8 çocuğunda **8** (kendi kalıcı defterlerinde) = **10**
bekleme kaydı. `costrecon-check` bekleyen denemeyi ayrı kayıt olarak görür.
**Kalan:** geç gelen sağlayıcı faturasını `pending` kaydıyla elle eşleyen
mutabakat akışı (provider reconciliation API) yok; kayıt `settle` ile
kapatılabilir ama otomatik eşleme C05 dışıdır.

### G-5 · Küçültme kullanımı kayboluyor, kapı küçültmeden sonra çalışmıyor
NUDGE ikinci özet çağrısı ilkinin `usage`'ını ezer (1 satır kayıp); boş özet
dönüşü `accountUsage`'dan **önce** çıkar (2 satır kayıp). Proaktif küçültme tur
başındaki kapıdan **sonra** koşar: bütçe özet turunun yarısıyken özet turu
bütçeyi aştı, ana tur yine koştu, koşu `finished` ile bitti (2 çağrı, 4,05×,
2 `over` olayı).
**Etki:** özet maliyeti görünmez ve bütçe aşımı sessiz. **Öneri (C05/B03):**
B03 özet/NUDGE çağrısını da çağrı öncesi rezerve eder (bu senaryo kimliksiz
olduğu için eski 4,05× ölçümü sabit kaldı); C05 her özet çağrısının kullanımını
ayrı kaydeder.

### G-6 · Guardian çağrısı — C05 ile kapandı
C05 öncesi `agent.js` guardian'ın akışsız `chat/completions` yanıtındaki
`usage`'ı okumuyordu (1 fatura satırı, defterde 0). C05 sonrası yanıtın
`usage`/`id`'si `guardianSpend` ile aynı çağrı kaydına yazılır (requestId,
`price_version`, önbellek). Ölçüm: fatura **1**, defter **1**.
**Kalan:** guardian HARCAMA yapmaz (bütçe rezervasyonu yok) — bu bilinçli:
denetçi çağrısı küçük ve tek turdur; C05 yalnız görünürlüğü kapatır.

### G-7 · Sohbet başlığı çağrısı defter dışı
`renderer/app.js:3015`: akışsız istek, `usage` hiç okunmaz. Ölçüm: 1 satır,
`usageLog` 0, `meta.usage` yok, başlık yazıldı. C05 renderer'a AYNI kayıt
sözleşmesini verir (`agent.externalCallRecord`); `costrecon-check` bu sözleşmeyi
gerçek bir başlık yanıtıyla sınar. **Kalan:** renderer bu işlevi ÇAĞIRMIYOR —
bağlama B04/C05 kalır.
**Etki:** her sohbet için bir görünmez çağrı. **Öneri:** başlık isteğinin
`usage`'ı `externalCallRecord` ile koşu muhasebesine yazılır.

### G-8 · "Bu arada" sorusu defter dışı (kaynak okuması)
`renderer/app.js:10347`: akışsız istek, işlev gövdesinde `usage` yok.
**Etki:** yan panelden sorulan her soru görünmez. **Öneri:** G-7 ile aynı yol.

### G-9 · Görsel üretim ücreti — C05 ile kayıt eklendi
`/images/generations` çağrısı faturalanır; C05 sonrası `done.cost.calls`
içinde `kind: "image"` birim kaydı vardır. `imageGenConfig.unitPriceUsd` /
`price` sayısalsa `priced: true` + `usd`; yoksa **`unpriced`**, `usd: null`,
dört token boyutu `missing` içinde görünür (asla "$0"). Ölçüm: 1 fatura satırı
($0,04), `done.cost` birim kaydı **1**, cost OLAYI akışında **0** (kullanım
deltası yok; akış model çağrılarıyla bire bir kalır).
**Kalan (C05 dışı):** `providers/imagegen.js` `ok` alanı döndürmüyor,
`agent.js` `r.ok` arıyor → **başarılı ve ücretli** çağrı araçta
"görsel üretilemedi" olarak raporlanır (ölçümde dosya yazıldı, araç
`is_error: true`). **Öneri:** dönüş sözleşmesi tek biçime iner (`isError` ya da
`ok`, ikisi değil).

### G-10 · Görüntü köprüsü kullanımı defter dışı
Vizyon çağrısı kullanım **bildirir** (`vision-evidence.js:581`), kanal
(`gateway.js:781`) yalnız `{ text }` döndürür, `agent.js:6014-6024` sonucu
kullanmaz. Ölçüm: 1 köprü çağrısı, 1 kullanım, defterde 0.
**Etki:** "ucuz metin + pahalı vizyon" ekonomisi ölçülemez.
**Öneri:** köprü `usage`'ı `accountUsage`'a taşınır (varsayılan kapalı olsa da).

### G-11 · Sohbet yollarında USD ve bütçe yok
Sohbet modu (`app.js:3712`; `runChat` gövdesinde bütçe alanı 0), sohbet arama
döngüsü (`agent.js:9242`; 2 fatura satırı, 0 `cost` olayı, 2 `usage` olayı,
bütçe parametresi yok) ve model sınama (`gateway.js:670`; `usage` 0) yalnız
token üretir; USD ve bütçe yoktur.
**Etki:** "harcama" yalnız coder koşularında anlamlı. **Öneri (C05):** sohbet
istekleri de aynı Harcama kaydına yazılır (plan §05 "Model ve tüketim": tek
rezervasyon defteri coder + sohbet).

### G-12 · Ön plan çocuk fiyatı — C05 ile kapandı
C05 öncesi çocuk `model: mock-cheap` ile koştuğunda bile fiyat üst koşunun
`priceOf(provider, model)` değeriydi (fatura $0,00052524, defter $0,0026262).
C05 sonrası çocuk `usage` olayı `__remonaCall` işaretiyle modelini/kimliğini
taşır; üst muhasebe fiyatı **çocuğun modelinden** çözer ve ayrı çağrı kaydı
açar. Ölçüm: fatura = defter = **$0,00577764**, uyumsuz **0** (önce 1).

### G-13 · Responses önbellek indirgemesi — C05 ile kapandı
`usageTokens` artık `input_tokens_details.cached_tokens` alanını okur;
`input_tokens` önbelleği içerdiği için isabet girdiden düşülür (Chat
Completions ile aynı kural). Ölçüm: fatura $0,0029303, defter $0,0029303
(önce $0,003833), defterde `cached` **1003** (önce 0), uyumsuz **0** (önce 2).
`costrecon-check` önbellek USD'sini bağımsız aritmetikle doğrular.

### G-14 · Bilinmeyen / kısmi / birim fiyat (C05 ile ayrıştı)
B03 öncesi: fiyatsız model `priced: false`, `usd: 0`, bütçe uygulanmazdı;
kısmi fiyat `priced: true` ve eksik alanlar 0; birim kayıt dört sıfır oran.
B03 sonrası USD tavanı + güvenilmez fiyat/pencere → **0 çağrı**, görünür
`budget_refusal` (`unpriced` / `partial_price` / `no_max`). C05 sonrası kayıt
düzeyi ayrışır:
- fiyatsız: `priced: false`, `priced_reason: "unpriced"`, token'lar **sayılır**,
  çağrı USD'si **null** (0 DEĞİL); koşu toplamına katılmaz. Koşu zarfındaki
  `usd: 0` yalnız sayısal birikimdir (eski istemci alanı); kayıt düzeyinde ve
  raporda "$0" YAZILMAZ — `unpriced` + token sayısı görünür.
- kısmi: `priced: false`, `priced_reason: "partial_price"`,
  `missing: ["cached","write","out"]`, USD null (eksik boyut 0 sayılmaz).
- birim kayıt: token fiyatı yok; `unit` + `missing` dört boyut görünür; birim
  ücret yapılandırmada sayısalsa `priced: true`.
Ölçülen sabit: bilinmeyen `{cagri:0, faturaUsd:0, usd:0, priced:false,
kayit:"unpriced", reason:"unpriced"}`, kısmi `{uyumsuz:0, faturaUsd:0,
defterUsd:0, priced:false, reason:"partial_price", eksik:"cached|write|out"}`,
birim `{priced:false, reason:"unit_price", eksik:"in|cached|write|out",
surumVar:true}`. `costrecon-check` fiyatsız koşuda faturada **$0,0155829**
karşılık varken defterin bu tutarı USD'ye katmadığını, çağrıları SAYDIĞINI ve
token parmak izlerinin eşleştiğini kanıtlar — "eksik fiyat ücretsiz değildir".

### G-15 · İstatistik defteri çift/eksik sayıyor
`renderer/app.js:4390` her turda `msg.meta.usage`'ı ezer ve aynı nesneyi
`usageLog`'a ekler; `stats.js:94` hem mesajları hem `coderUsage`'ı toplar.
Ölçüm (3 faturalı tur): canlı **4 kayıt / $0,0105629** (son tur iki kez),
`syncUsageLog` sonrası **2 kayıt / $0,0053686** (iki tur kayıp).
**Etki:** kullanıcının gördüğü "Toplam harcama" yanlış. **Öneri (C05):**
istatistik tek kaynaktan (koşu muhasebesi) beslenir; mesaj döngüsü coder
kayıtlarını saymaz.

### G-16 · Kalıcı defterde cost kimliği — C05 ile kısmen kapandı
`run-events.js` `cost` satırları hâlâ birikimli toplamı taşır, ama C05 her
satıra **`call` deltası** ekler: `requestId`, `provider_request_id`,
`price_version`, `priced`, `usd`, `status`. Projeksiyon `meta.costCalls` bu
kimlikleri ayrıca listeler. Ölçüm (3 turlu koşu): cost satırı **3**, kimlikli
cost satırı **3**, `meta.costCalls` **3**, usage satırı **0**.
**Kalan:** `usage` olayı hâlâ GEÇİCİ (diske yazılmaz) — run-events sahipliği
C05'te yalnız cost meta'sıdır; tur bazlı kullanım penceresi çökerse kaybolur.
**Öneri:** `usage` kalıcı olay olur (C06/B? kapsamı).

### G-17 · Renderer yeniden denemesinde `meta.cost` eziliyor (kaynak okuması)
`renderer/app.js:4510-4516`: her `done` çerçevesi `msg.meta.cost`'u yeniden
yazar. Aynı mesaj yeniden koşulduğunda (kopma sonrası `reuseMsg`) önceki
denemenin maliyeti kaybolur; koşu başına `runCost` sıfırdan başlar.
**Etki:** başarısız denemeler toplamdan düşer. **Öneri (C05):** mesaj maliyeti
denemelerin **toplamı** olarak tutulur (`meta.cost.runs[]`).

### G-18 · `usage` olayı çocuk ve küçültme turlarını taşımıyor
Ön plan çocuk: 2/4 çağrı `usage` olayı üretir (çocuk `emit`i ana akışa
karışmaz, `subagent-run.js:160-168`); küçültme: 1/2. Koşu muhasebesi (`cost`)
tamdır, ama `usage` akışından beslenen bağlam paneli ve renderer istatistiği
bu turları görmez.
**Etki:** G-15 ile birleşince panel/istatistik daha da eksik.
**Öneri:** çocuk ve özet turlarının `usage`'ı ana akışa `usage` olayı olarak
(ya da istatistikte tek kaynak muhasebe) taşınır.

## C05 · Maliyet kaydı (tek çağrı sözleşmesi)

C05 her çağrıyı **kendi kaydıyla** deftere yazar. Kayıt `done.cost.calls[]`
tam, her `cost` olayında `call` alanı deltadır. Alanlar:

| Alan | Anlam |
|---|---|
| `requestId`, `attempt`, `kind` | istemci çağrı kimliği (sağlayıcıya `x-request-id` gider), deneme sırası, tür (`tur/final/guardian/image/title/child`) |
| `provider_request_id`, `provider_header_id` | sağlayıcının gövde `id`'si ve yanıt başlığı kimliği |
| `run_id`, `root_run_id`, `parent_run_id`, `attempt_no` | B01 kimlik zinciri |
| `model`, `price_version` | model ve **fiyat tablosu sürümü** (`pv1-<8 hex>`; FNV-1a, yalnız oranlardan) |
| `priced`, `priced_reason`, `missing`, `unit` | fiyat güvenilirliği: `ok / unpriced / partial_price / unit_price / mixed / unbilled / pending_usage`; eksik boyutlar ya da birim (`{unit, value, usd}`) GÖRÜNÜR |
| `tokens`, `cache` | giriş/önbellek/yazma/çıkış; önbellek isabeti `cached` fiyatından, `saved_usd` = tam girdi fiyatına göre tasarruf |
| `usd`, `status` | **yalnız fiyatlı ve kesinleşen** çağrıda sayı; fiyatsızda `null` (0 değil); `settled / pending / cancelled_unbilled / responded / refused` |

Kurallar:
1. Fiyat yoksa çağrı `unpriced` + token sayısıyla görünür; USD'ye **katılmaz**,
   `$0` diye **raporlanmaz**. `done.cost.priced=false` +
   `priced_reason=unpriced` + `unpriced_calls` sayacı.
2. Kısmi fiyatta eksik alan 0 sayılmaz; USD yazılmaz, `missing` görünür.
3. Birim fiyat `unit` alanıyla ayrı sayılır; token boyutları `missing`te kalır.
4. Her yeniden deneme AYRI `requestId` + AYRI kayıttır; başarısız deneme
   `cancelled_unbilled`/`pending`, USD `null`.
5. Önbellek alanı protokole göre TEK noktada normalleşir (`usageTokens`):
   Chat ve Responses `prompt/input` içinde, Messages dışında.

## B03 ve C05 için kısa girdi

1. **Rezervasyon defteri** çağrıdan önce çalışır ve **her** çağrıyı kapsar:
   ana döngü, ön/arka plan çocuk, özet, guardian, görsel, köprü, başlık,
   sohbet (B03). B03 ile ana döngü, adım tavanı finali, özet/NUDGE, yeniden
   deneme ve ön plan çocuk rezerve eder (G-2, G-5, G-14). C05 guardian'ı
   maliyet kaydına aldı (G-6); görsel `done.cost`ta birim kayıtlı (G-9).
   Köprü, başlık ve sohbet hâlâ açık (G-10, G-7, G-11).
2. **Çağrı kimliği** (`requestId` + `providerRequestId`) her model kaydında
   bulunur; fatura satırı ile defter satırı kimlikle eşlenir (G-1 kapandı;
   kalıcı `cost` satırı deltası G-16'da kimliklidir).
3. **Harcama durumu**: `open | settled | cancelled_unbilled |
   cancelled_ambiguous`; kesilen/geç faturalar `cancelled_ambiguous` olarak
   rezerve kalır ve `settle` ile mutabık kapanır (G-4). Harcama veri
   sözleşmesindeki `pending` C05'te bu duruma eşlenir.
4. **Fiyat dürüstlüğü**: fiyatsız/kısmi/birim fiyat `priced: false` + görünür
   durum; sayısal tavan yalnız fiyatı ve penceresi bilinen çağrıda vaat edilir;
   bilinmeyen fiyatta çağrı bekletilir (G-14). Önbellek alanı protokole göre tek
   noktada normalleşir (G-13).
5. **Tek toplam**: koşu muhasebesi (`runCost` → `cost` → `done.cost`) tek
   kaynaktır; renderer istatistiği ondan türetilir (G-15, G-17, G-18).

## Denetim

`node tools/spendmap-check.mjs` (offline; sahte fatura ucu dışında ağ yok,
Electron yok). Kapı üç şeyi yapar:

1. Uzlaşan yolları **sert** doğrular: her faturalı çağrı defterde bir kez ve
   aynı tutarla, faturasız kayıt yok, toplamlar sente kadar eşit.
2. Paralel aşımı ve bilinmeyen fiyat davranışını **ölçer**.
3. `KNOWN_GAPS` sabitlerini karşılaştırır: bir boşluk düzelir ya da kötüleşirse
   `DEĞİŞTİ <id>` yazar ve kapıyı düşürür. Boşluk gizlenmez, adıyla görünür.

B03 ile G-2, G-3, G-14 (ve senaryo tavanları nedeniyle G-1'in sunulan kimlik
sayısı) yeni ölçülen değerlere sabitlendi. C05 ile G-1, G-4, G-6, G-9,
G-12, G-13, G-14 ve G-16 (kimlik kısmı) yeniden sabitlendi; G-2, G-3, G-5,
G-7, G-8, G-10, G-11, G-15, G-17, G-18 değişmedi. Kapı bugün
`142/142 geçti` verir (18 boşluk sabitli). Rezervasyon kapısı
`node tools/budgetres-check.mjs` ile `41/41 geçti` verir. C05 mutabakat kapısı:

```
node tools/costrecon-check.mjs
— maliyet mutabakatı kapısı — 63/63 geçti
PASS — fiyat sürümü, önbellek ve tekrar görünür; fiyatsız "$0" değil; fark ≤ %1
```

Yol tablosu (fatura ↔ defter, sentetik uç; 10 yol, 21 fiyatlı çağrı):

| Yol | Fatura USD | Defter USD | Fark | Çağrı (fatura/defter) |
|---|---:|---:|---:|---:|
| ana turlar | 0,007878600 | 0,007878600 | %0 | 3/3 |
| ön plan çocuk (mock-cheap) | 0,005777640 | 0,005777640 | %0 | 3/3 |
| arka plan çocuk (üst + 2 + sentez) | 0,010621000 | 0,010621000 | %0 | 4/4 |
| tekrar 429 | 0,002626200 | 0,002626200 | %0 | 2/2 |
| tekrar zaman aşımı | 0,002626200 | 0,002626200 | %0 | 2/2 |
| küçültme (taşma + özet) | 0,005310500 | 0,005310500 | %0 | 3/3 |
| görsel (birim $0,04) | 0,045252400 | 0,045252400 | %0 | 3/3 |
| sohbet başlığı (dış kayıt) | 0,002568100 | 0,002568100 | %0 | 1/1 |
| **grand total (fiyatlı)** | **0,082660640** | **0,082660640** | **%0,000000** | **21/21** |
| fiyatsız model | 0,015582900 (fatura karşılığı) | **unpriced** (2 çağrı) | — | 2/2 |
| kısmi fiyat | 0,002568100 (fatura karşılığı) | **unpriced** (1 çağrı) | — | 1/1 |

Önbellek tasarrufu görünür: **$0,001488960**. Fiyatsız/kısmi satırlar USD
toplamına katılmadı ama çağrı olarak SAYILDI ve token parmak izleri faturayla
eşleşti. Kapı ayrıca %0,5 farkın kabul, %1,5 farkın RET edildiğini ve fiyat
sürümünün tablo değişince değiştiğini sınar (eşik kanıtı).

Ölçüm tekrarlanabilir: aynı komutlar ard arda aynı sonucu verdi. Bu denetim
üretim muhasebesini değiştirmez; C05 için kanıt ve sabit üretir. G-5, G-7 (renderer
bağlanmadı), G-8, G-10, G-11, G-15, G-17 ve G-18 C05 kapsamı dışında kaldı.

Notlar (boşluk değil): `cost` olayının `tokens` alanı canlı referanstır
(`agent.js:8112`) — ağ geçidi olayı anında serileştirdiği için üretimde
etkisizdir, ama süreç içinde olayı tutan tüketici sonradan değişmiş görür; bu
kapı olayları yayın anında serileştirir. Ölçülmeyen yollar: CLI, röle/mobil ve
otomasyon aynı `/v1/agent/run` yolunu kullandığı için kod okumasıyla
eşlendi; ACP ile dış ajanın kendi faturası, video render işçisi (yerel, model
çağrısı yok) ve arama sağlayıcıları (model çağrısı değil) kapsam dışıdır.
