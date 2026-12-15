# Model ölçümü (D06)

`REMONA-PLAN.md` §11 · D06: "Her görev türü ve modelde başarı, p95 gecikme,
veri uygunluğu ve toplam maliyet kaydolur. Küçük örneklem uyarılır."
§05 "Maliyet ve model seçimi" 2–4 bu ölçümün tüketicisini tanımlar: kalan
modeller için **doğrulanmış kabul oranı**, **p95 gecikme** ve **kabul edilen
görev başına maliyet** kullanılır; yetersiz örnekte yalnız öneri sunulur,
otomatik seçim kapanır; aynı görev sınıfında **30 bağımsız örnek** asgari aday
eşiğidir. Fiyatı olmayan model "$0" diye raporlanmaz.

Bu belge ölçümün sözleşmesini, istatistiğini ve okuma yolunu tanımlar.
`providers/model-metrics.js` saf ve bağımlılıksızdır; yönlendirme (D07) bu
modülde **yapılmaz**. Kapı: `node tools/modelmetrics-check.mjs`.

## Kayıt sözleşmesi (gözlem)

Tek gözlem, dokuz alanlı bir nesnedir. Fazla alanlar taşınmaz.

| Alan | Tip | Anlam / kaynak |
|---|---|---|
| `model` | boş olmayan metin | Model kimliği (sağlayıcı model kaydındaki `id`). |
| `provider` | boş olmayan metin | Sağlayıcı kimliği. Aynı model iki sağlayıcıda olabilir. |
| `taskFamily` | boş olmayan metin | Plan §06'nın sekiz görev ailesinden biri (C03 `task.spec.family`). |
| `success` | boolean | **Tek başarı tanımı**: çevrimdışı puanlayıcı kararı `overall === "accepted"`. `partial` ve `rejected` başarısızdır. |
| `latencyMs` | sayı ≥ 0 | Koşunun `done.duration_ms` değeri. Yoksa gözlem **üretilmez** (gecikme uydurulmaz). |
| `costUsd` | sayı ≥ 0 veya null | C05 `done.cost.usd`; yalnız `cost.priced === true` iken sayıdır. Fiyatsızda **null**. |
| `priced` | boolean | C05 `done.cost.priced`. `false` ise maliyet bilinmiyordur; "$0" değildir. |
| `dataClassOk` | boolean | C06 dışa aktarım raporuna uygunluk (aşağıda). |
| `sampleId` | boş olmayan metin | Bağımsız örnek kimliği. Defterde **tekil**; tekrar reddedilir. |

Kanıt üretimi (çevrimdışı, canlı model yok):

```
C03 puanlayıcı  → verdict.overall / verdict.task.family
D01–D03 koşusu  → done.duration_ms
C05 maliyet     → done.cost {priced, usd, price_version, unpriced_calls}
C06 dışa aktarım→ outbound raporu/olayları {policyVersion, ok, refused, denied[], policyError}
```

`observationFromRun({model, provider, verdict, done, cost?, outbound?, sampleId})`
bu alanları tek gözleme indirger; `recordGradedRun(store, input)` doğrular ve
deftere ekler. Ağ, API anahtarı, saat ve rastgelelik yoktur.

### `dataClassOk` kuralı

Kaynak C06 `providers/outbound.js` raporudur (`evaluate` sonucu, `reportFromEvents`
çıktısı ya da `outbound` olay dizisi):

- Rapor yok, politika yok veya politika var ama veri sınıfı ihlali yok → `true`.
- `policyError` (bozuk politika, fail-closed), `refused > 0`, `ok === false`
  veya `denied`/`violations` içinde `data_not_allowed`, `secret_name`,
  `outside_workspace`, `policy_invalid` kodlarından biri → `false`.
- Sağlayıcı/eklenti izin reddi (`provider_not_allowed`, `source_not_allowed`)
  tek başına veri sınıfı ihlali **değildir**.

## İstatistik

Kırılım **model × görev ailesi**dir. Aynı model kimliği iki sağlayıcıda geçerse
istatistik birleşir; gruptaki `providers` dizisi hangi sağlayıcıların katıldığını
görünür kılar.

| Ölçü | Tanım |
|---|---|
| `n` | Gruptaki gözlem sayısı (fiyatsızlar dahil). |
| `accepted` / `failed` | `success === true` / `false`. |
| `successRate` | `accepted / n`; n = 0 → null. 6 hane yuvarlanır. |
| `wilson95` | Wilson skor aralığı, iki yönlü %95, **z = 1.96**. `p = k/n`: `(p + z²/2n ± z·√((p(1−p) + z²/4n)/n)) / (1 + z²/n)`. Sınırlar [0,1]'e kırpılır; n = 0 → null. |
| `p95LatencyMs` | **Nearest-rank**: gecikmeler küçükten büyüğe sıralanır, sıra `⌈0.95·n⌉` (1 tabanlı). Başarısız koşuların gecikmesi de girer; n = 0 → null. |
| `totalCostUsd` | **Fiyatlı** gözlemlerin USD toplamı; başarısız denemelerin harcaması dahildir. |
| `pricedCount` / `unpricedCount` | Fiyatlı / fiyatsız gözlem sayısı. |
| `costComplete` | `unpricedCount === 0`. `false` ise toplam maliyet **eksiktir**; "$0" diye okunmaz. |
| `costPerAcceptedUsd` | `totalCostUsd / (başarılı ∧ fiyatlı) sayısı`. Payda yalnız fiyatlı başarıdır: fiyatsız bir başarı maliyeti bilinmediği için ortalamayı seyreltmez. Fiyatlı başarı yoksa null. |
| `dataClassOk` | Gruptaki **tüm** gözlemler uygunsa true. |
| `dataClassOkRate` | uygun / n. |
| `smallSample` | `n < 30`. |
| `warning` | Yalnız küçük örneklemde, **birebir**: `küçük örneklem: <model> × <aile>: n=<n> < 30; otomatik seçim kapalı` |

`summary()`/`store.summary({model?, family?})` deterministiktir: gruplar önce
model, sonra aile kod noktası sırasıyla gelir; kayıtlar özetten önce
`(model, taskFamily, sampleId)` sırasına dizilir; aynı küme farklı giriş
sırasıyla **aynı baytları** verir. Oranlar 6, gecikme 3, USD 9 hane yuvarlanır;
`-0` sıfıra çevrilir. Süzgeç (`model`, `family`) hem gruplara hem toplamlara
uygulanır ve özette `filters` altında görünür.

### Küçük örneklem eşiği

Plan §05 madde 2: "İlk pilotta aynı görev sınıfında 30 bağımsız örneği asgari
aday eşiği say." Bu yüzden eşik `n < 30`dur:

- `n = 29` → `smallSample: true`, uyarı yukarıdaki birebir metin.
- `n = 30` → `smallSample: false`, `warning: null`.
- Uyarılar özetin `warnings` dizisinde de aynı metinlerle (grup sırasıyla) gelir.

Tekil `sampleId` kuralı eşiğin tekrarlarla şişirilmesini engeller: aynı örnek
ikinci kez eklenirse `E_DUP` hatası düşer. "Bağımsız örnek" tanımı çağıranın
sorumluluğundadır; defter yalnız kimlik tekliliğini garanti eder.

## Kanonik JSONL

`encodeJsonl(gözlemler)` sabit alan sırasını, tek satırı ve sondaki newline'ı
yazar; kayıtları `(model, taskFamily, sampleId)` sırasına dizer. Kanonik bir
dosya okunup yeniden yazıldığında **bayt-özdeştir**. `decodeJsonl` katıdır:
bozuk JSON, boş satır, eksik alan ve yinelenen `sampleId` satır numarasıyla
hata verir; CRLF ve BOM hoş görülür.

```
{"model":"remona-pro","provider":"saglayici-a","taskFamily":"Hata düzeltme","success":true,"latencyMs":1240,"costUsd":0.0021,"priced":true,"dataClassOk":true,"sampleId":"backoff-cap/good"}
```

`readJsonl(file, {fs})` ve `writeJsonl(file, gözlemler, {fs})` **fs'i enjekte
ister**; modül `node:fs` yüklemez. Böylece kapı bellek içi sahte fs ile de
çalışır, gerçek dosya yolu da aynı sözleşmeden geçer.

## Okuma yolu

```js
const M = require('./providers/model-metrics');

const store = M.createStore();                 // sampleId tekil defter
M.recordGradedRun(store, { model, provider, verdict, done, cost, outbound, sampleId });

store.summary();                               // tümü
store.summary({ model: 'remona-pro' });        // model süzgeci
store.summary({ family: 'Hata düzeltme' });    // aile süzgeci

const obs = M.readJsonl('metrics.jsonl', { fs: require('node:fs') });
M.summarize(obs, { model: 'remona-pro' });
```

CLI (rapor üretir, hiçbir şey yazmaz):

```
node tools/modelmetrics-check.mjs --read metrics.jsonl
node tools/modelmetrics-check.mjs --read metrics.jsonl --json
node tools/modelmetrics-check.mjs --read metrics.jsonl --model=remona-pro --family="Hata düzeltme"
```

Bozuk girdide çıkış kodu 2'dir. `tools/modelmetrics-check.mjs` ayrıca sentetik
fikstürde Wilson (bilinen değerler), nearest-rank p95, maliyet, gruplama,
küçük örneklem metni, JSONL gidiş-dönüşü ve C03 korpusunun gerçek çevrimdışı
kararlarını kanıtlar; canlı model çağrısı yoktur.

## D07'ye devir (yönlendirme BURADA YOK)

D07 `store.summary()` çıktısını **aday havuzu** olarak tüketir. Önerilen sıra
(kural aşaması D07'de uygulanır, bu modül uygulamaz):

1. **Sert eleme:** kullanıcı sabit modeli → değiştirme (plan §05 madde 1).
   Sağlayıcı izni, veri bölgesi, araç/görsel yeteneği ve bağlam kapasitesi
   elenir (C12 `provider-compat`, `model-caps`).
2. **Veri uygunluğu:** `dataClassOk === false` aday **otomatik seçime girmez**;
   yalnız gerekçeli öneri olarak görünür.
3. **Yetersiz örnek:** `smallSample === true` aday otomatik seçime girmez;
   öneri olarak görünür. Gerekçe birebir uyarı metnidir.
4. **Sıralama (yeterli örnekte):** önce Wilson alt sınırı (`wilson95.low`) /
   başarı oranı yüksek, sonra `costPerAcceptedUsd` düşük, sonra `p95LatencyMs`
   düşük. Eşitlikte model kimliği kod noktası sırası (deterministik).
5. **Gerekçe:** her aday için `{model, provider, n, successRate, wilson95,
   p95LatencyMs, costPerAcceptedUsd, costComplete, dataClassOk, smallSample,
   warning}` alanlarından okunur bir metin üretilir; fiyatsız adayda
   `costComplete: false` gerekçeye **"maliyet eksik"** olarak girer, "$0" yazılmaz.
6. **Geri dönüş:** hedef performans tutmazsa kullanıcının sabit modeline dönülür
   (plan §05 madde 5). Sabit tercih her zaman üstündür.

Bu belge D07'nin algoritmasını **tarif eder**; kod D07'nin dosyalarında yazılır.

## Sınırlar (dürüst)

- **Pilot verisi yok.** C13 eşlenik pilotu insan emeğidir ve bu ağaçta mevcut
  değildir. Buradaki mekanik, sentetik fikstür + C03 korpusunun çevrimdışı
  puanlayıcısıyla kanıtlanır; **canlı model iddiası yoktur**.
- Gecikme yalnız `done.duration_ms`den gelir; koşu çerçevesi yoksa gözlem
  üretilmez. Ağ gecikmesi, sıra beklemesi ve model TTFT ayrıştırılmaz.
- Maliyet C05 metasının `priced/usd` alanlarına dayanır. Kısmi fiyat ve geç
  fatura C05'in kendi kapısında çözülür; burada fiyatsız gözlem "bilinmeyen"
  kalır ve maliyet ortalamasına katılmaz.
- `dataClassOk` raporun `denied` listesine duyarlıdır; canlı ajan politikası
  proaktif olarak elenen kaynakları da listelerse grup gereğinden **muhafazakâr**
  false olabilir. Rapor çağıran tarafından istenen öğelere indirgenebilir.
- Aynı model kimliği iki sağlayıcıda birleşik ölçülür; sağlayıcı bazlı ayrım
  için D07'nin gerekiyorsa anahtarı genişletmesi ayrı bir iştir.
- Wilson aralığı bağımsız Bernoulli örnekleri varsayar. `sampleId` tekilliği
  tekrarı engeller, ama örneklerin gerçekten bağımsızlığı (aynı depo/görev
  tekrarı) çağıranın deney tasarımına bağlıdır.
