# Kaynak paylaştırıcı (D03)

Bu belge **D03 "Kaynak paylaştırıcı kur"** işinin sözleşmesini anlatır:
`providers/resource-gate.js` (saf, saat ve ölçüm enjekte edilebilir kapı) ve
`providers/plan-runner.js` içindeki D03 ekleri (kabul beklemesi + düğüm bazlı
iptal). Kapı Electron, ağ, süreç, dosya sistemi ve canlı sağlayıcı kullanmaz;
alt ajan doğurmaz. Gerçek kaynak değerleri dışarıdan **probe** olarak verilir.

Kabul ölçütü (plan §11 D03): "CPU, bellek, çağrı ve para bütçesi dolduğunda
yeni iş bekler. Kullanıcı tek alt işi diğerlerini bozmadan iptal eder."

## 1. Sınırlar

```js
const { createGate } = require('./providers/resource-gate');

const gate = createGate({
  config: {
    maxParallel,        // eşzamanlı düğüm/iş tavanı (CPU payı)
    maxMemoryMb,        // süreç RSS tavanı (MB)
    maxCallsPerWindow,  // kayan pencere içindeki çağrı tavanı
    windowMs,           // kayan pencere uzunluğu (varsayılan 60000)
    maxUsd,             // ilân edilen para tavanı (raporlama)
  },
  probes: {
    now,                // () => ms; varsayılan Date.now
    memMb,              // () => MB; varsayılan process.memoryUsage().rss
    remainingUsd,       // (rootRunId) => USD | null; varsayılan B03 defteri
  },
});
```

| Alan | Varsayılan | Kural |
|---|---:|---|
| `maxParallel` | kapalı | Pozitif tam sayıya indirgenir; `0`/geçersiz = **kapalı**. Kapalıyken engelleme yoktur. |
| `maxMemoryMb` | kapalı | Pozitif sayı; `0`/geçersiz = kapalı. Ölçüm **aşarsa** bekletir (eşitlik engellemez). |
| `maxCallsPerWindow` | kapalı | Pozitif tam sayı; `0`/geçersiz = kapalı. Pencere içi sayı **≥ tavan** ise bekletir. |
| `windowMs` | `60000` | Pozitif sayı; `0`/geçersiz = varsayılan. Çağrı kayıtları bu pencereden süzülür. |
| `maxUsd` | kapalı | Pozitif sayı; yalnız ret kaydındaki `limit` alanında raporlanır. Harcama **izlemez** (aşağıya bakın). |

Tüm sınırlar kapalıyken kapı her zaman `{ok:true}` döner: "sınır yok" ile
"ölçüm bilinmiyor" aynı şey değildir ama ikisi de **engellemez**.

## 2. Kabul kuralları

`admit({ active, callsInWindow, rootRunId })` tek karar noktasıdır. Ret sırası
**deterministiktir**:

| Sıra | Neden | Koşul | `value` | `limit` |
|---:|---|---|---|---|
| 1 | `parallel` | `active >= maxParallel` | gözlenen aktif sayı | `maxParallel` |
| 2 | `memory` | `memMb() > maxMemoryMb` | ölçülen MB | `maxMemoryMb` |
| 3 | `calls` | pencere sayısı `>= maxCallsPerWindow` | pencere sayısı | `maxCallsPerWindow` |
| 4 | `budget` | `remainingUsd(rootRunId) <= 0` | kalan USD | `maxUsd` (yoksa `null`) |

Kurallar:

- **Aktif sayı çağırandan gelir.** Koşucu uçuştaki düğüm sayısını verir.
  `active` verilmezse kapı kendi iç sayacını kullanır ve kabulde bir artırır;
  iş bitince `release()` çağrılmalıdır. `release()` sayacı negatife düşürmez.
- **Bellek probe'u** varsayılan olarak süreç RSS'idir. Probe `null`/`undefined`
  döndürür ya da fırlatırsa ölçüm **bilinmiyor** sayılır ve engelleme olmaz.
  `Number(null) === 0` tuzağı bilinçli olarak kapatılmıştır.
- **Çağrı sayacı** `noteCall()` zaman damgalarından süzülür. `callsInWindow`
  dışarıdan da verilebilir (test/oracle için); verilen değer olduğu gibi
  kullanılır. Kayıtlar süreç içidir, yeniden başlatmada sıfırlanır.
- **Para** `remainingUsd(rootRunId)` ölçümüdür. Varsayılan ölçüm B03
  `providers/spend-ledger.js` → `remaining(rootRunId)`dir ve **tembel**
  yüklenir. Defter yoksa (ya da kalan `null` ise) engelleme yoktur; kalan `0`
  ya da negatifse iş bekler. `maxUsd` yalnız ilân edilen tavandır; bu modül
  kendi para defterini tutmaz.

`admit` hiçbir kaynak ayırmaz; kararı verir. `active` verilmediyse yalnız iç
slot sayacı değişir. Aynı probe değerleri + aynı saat → aynı karar.

## 3. Bekleme anlamı (koşucu)

Koşucu her hazır düğüm için bağımlılık ve yazma çakışması kontrollerinden
**sonra** `gate.admit({active: uçuştaki sayısı, rootRunId})` çağırır. Kabul
edilen her düğüm için `gate.noteCall()` yazılır; yani çağrı bütçesi **alt iş
başlangıcı** düzeyindedir (düğüm içindeki tek tek sağlayıcı çağrıları D03'ün
değil, model katmanının sayacıdır).

- Ret → düğüm `waiting` durumuna geçer; `node_waited` olayı
  `{id, reason, value, limit}` ile yayınlanır. Düğüm **başarısız değildir**,
  bağımsız dalları durdurmaz; diğer hazır düğümler kabul edilirse başlar.
- Yeniden değerlendirme tetikleyicileri: başka bir düğümün bitmesi, çağrı
  penceresinin kayması (`msUntilWindowRoll`), `handle.wake()` ve kısa
  yeniden deneme (varsayılan 50 ms, `resourcePollMs` ile değişir; üst sınır
  1000 ms). Timer `unref` edilir; süreç yalnız bekleyen iş için ayakta tutulmaz.
- Aynı ret nedeni/değeri ile yeniden denemek `node_waited` olayını
  **çoğaltmaz**; olay yalnız ilk rette ve neden/değer değiştiğinde yazılır.
- Kabul edilen düğüm `node_started` olayında ve sonuçta `resourceWait`
  (`{reason, value, limit, count}`) taşır. D02'nin `waitReason`/`waitedFor`
  alanları değişmez; yazma çakışması beklemesi ayrı kalır.
- Kapı fırlatırsa düğüm `failed` + `resource_gate_failed` olur ve torunları
  engellenir (sessiz sınırsız devam yok).
- Koşu, **tüm** düğümler terminal olana kadar biter sayılmaz. Yalnız kaynak
  bekleyen iş varsa koşu bekler; kullanıcı `cancel(id)` ile bitirebilir ya da
  dış koşul değişince `wake()` çağırabilir. (D01'in `PLAN_STALLED` savunması
  bekleyen varken uygulanmaz.)

Durum geçişi:

```
pending ──kaynak ret──▶ waiting ──kabul──▶ running ──▶ completed/failed/cancelled
   │                      │
   └──iptal/bağımlılık────┴──▶ cancelled/blocked
```

## 4. Düğüm bazlı iptal

`run()` döndürdüğü Promise bir **tutamaç** taşır; `await` değişmez:

```js
const handle = runner.run(plan, { execute, gate });
handle.cancel('gorev-b'); // YALNIZ bu düğüm
handle.wake();            // bekleyenleri hemen yeniden dene
```

| Durum | `cancel(nodeId)` etkisi |
|---|---|
| `running` | Düğümün KENDİ `AbortController`'ı abort edilir (`node_cancel_requested`). Yürütücü reddederse düğüm `cancelled` + `node_cancelled` olur; **torunları** `blocked`, kardeşler sürer. |
| `waiting` / `pending` | Düğüm **hiç başlamaz**: `node_finished{state:'cancelled', started:false}`, torunları `blocked`. |
| terminal | `false` döner; sonuç değişmez. |

Yürütücü abort'u yok sayıp başarı dönse bile kullanıcı iptali kazanır: sonuç,
gerçek değişiklikler ve pano tazelemesi **yazılmaz**.

Koşu-geneli `signal` verildiğinde D01 uyumluluğu için `ctx.signal` aynı nesne
kalır; düğümün kendi sinyali her zaman `ctx.nodeSignal` olarak verilir.
`cancel(nodeId)` bu `nodeSignal`ı abort eder. Yalnız koşu-geneli sinyali
dinleyen bir yürütücüde tek düğüm iptali etkisiz kalır; sözleşme `nodeSignal`ı
dinlemeyi gerektirir.

## 5. Dürüst sınırlar

- Bellek ölçümü **anlık** RSS/heap göstergesidir; OS baskısı, sayfa hatası ve
  heap parçalanması ayrıca izlenmez. Probe enjekte edildiğinde gerçek kaynak
  okunmaz.
- `maxUsd` bir **ilân**dır: kapı harcama saymaz. Para sınırı B03 defterinin
  kalanıdır; defter süreç içidir ve kalıcı mutabakat C05'in işidir.
- Çağrı penceresi süreç içi zaman damgalarıdır; yeniden başlatmada sıfırlanır.
- Kapı iş **doğurmaz**, iş **bölmez**, öncelik sırası kurmaz: yalnız "şimdi
  kabul edilir mi?" sorusunu yanıtlar. Sıra koşucunun deterministik id
  sırasıdır.
- Bekleme, torunların engellenmesini değiştirmez: D01/D02 yayılımı aynen
  geçerlidir; kapıda bekleyen torun da ata hatasında `blocked` olur.

## 6. Doğrulama

`node tools/resourcegate-check.mjs` — çevrimdışı, enjekte probe'larla 21
iddia: eşzamanlılık tavanı (gözlenen `maxActive ≤ limit`), bellek (yüksek →
bekle, düşük → başla), çağrı penceresi (dolu → bekle, kayınca → başla), para
(kalan 0 → bekle, geri gelince → başla), tek düğüm iptali (kardeş tamamlanır;
koşu sinyali varsa `nodeSignal` izole eder), bekleyen/sıradaki düğüm iptali
(hiç başlamaz, torun `blocked`), determinizm (iki koşu birebir aynı) ve
defter/tavan yokken engelleme olmaması. D01 (`plangraph-check`) ve D02
(`writeconflicts-check`) sayaçları değişmez.
