# Paralel iş grafiği (D01)

Bu belge, **D01 "Paralel iş grafiğini yürüt"** işinin sözleşmesini anlatır:
`providers/plan-graph.js` (saf plan modeli) ve `providers/plan-runner.js`
(enjekte edilebilir yürütücü). **D02 koşucuya bağlandı** (yazma çakışması ve
pano sahipliği yenilemesi; bkz. `docs/YAZMA-CAKISMASI.md`); canlı alt ajan
doğurmaya bağlama ve kaynak tavanı **D03** işidir. D evresi A–C sonuçlarına
bağlıdır ve C14 insan kararı hâlen **açıktır**; bu belge yalnız mekanizmayı
tanımlar, D'nin fonlandığı iddiası değildir.

İki dosya da Electron, ağ, dosya sistemi ve canlı sağlayıcı kullanmaz. Plan
modeli saat/rastgelelik okumaz: aynı girdi her zaman aynı normalize planı,
aynı `order` listesini ve aynı hazır kümesini üretir.

## 1. Plan modeli

```js
{
  nodes: [
    {
      id: 'gorev-a',              // zorunlu, benzersiz, güvenli kimlik
      task: 'A dalını bitir',     // insan okur metin (boş olabilir)
      dependsOn: ['gorev-b'],     // bu düğüm bitmeden başlamaz
      writeScope: ['src/a.js'],   // yazacağı yollar (salt okuma: [])
      agent: 'explore',           // isteğe bağlı
      model: 'saglayici::model',  // isteğe bağlı
    },
  ],
}
```

| Alan | Kural |
|---|---|
| `id` | Metin; 1–120 karakter; `[A-Za-z0-9]` ile başlar, `[A-Za-z0-9._:@#-]` devam eder. `__proto__` gibi anahtarlar bu desenle düşer. |
| `task` | İsteğe bağlı metin; kırpılır, en çok 4000 karakter. Koşucu yalnız kimliği kullanır. |
| `dependsOn` | Dizi; en çok 32 öğe; tekrarlar tekilleşir, sıralanır. Kendine bağımlılık reddedilir. |
| `writeScope` | Dizi; en çok 64 yol; her yol en çok 200 karakter. Boş dizi = salt okuma. |
| `agent`, `model` | İsteğe bağlı metin (sırasıyla 120/200 karakter). Boş değer taşınmaz. |
| `nodes` | En az 1, en çok 256 düğüm. Boş plan reddedilir. |

Normalizasyon **deterministiktir**: düğümler kimliğe göre sıralanır;
`dependsOn` ve `writeScope` kendi içinde sıralanır ve tekilleşir. Girdi
sırası sonucu değiştirmez; `validate` girdiyi mutasyona uğratmaz.

## 2. Doğrulama kuralları

`validate(plan)` **fırlatmaz**; `{ ok:true, plan }` ya da
`{ ok:false, error: PlanGraphError }` döndürür. `order`, `ready`,
`descendants` ve `blockedBy` geçersiz planda `PlanGraphError` fırlatır.

| Kod | Neden |
|---|---|
| `PLAN_INVALID` | Plan/`nodes` nesne ya da dizi değil. |
| `PLAN_EMPTY` | `nodes` boş. |
| `PLAN_NODE_INVALID` | Düğüm nesne değil; `task`/`agent`/`model` metin değil. |
| `PLAN_BAD_ID` / `PLAN_DUPLICATE_ID` | Geçersiz ya da yinelenen düğüm kimliği. |
| `PLAN_BAD_DEP` / `PLAN_SELF_DEP` / `PLAN_UNKNOWN_DEP` | Bağımlılık biçimi bozuk, kendine dönüyor ya da var olmayan düğümü gösteriyor. |
| `PLAN_CYCLE` | Grafik döngülü. Hata `cycle` alanında **kapalı yolu** taşır. |
| `PLAN_BAD_WRITE_SCOPE` | `writeScope` dizi değil; öğe metin değil/boş; mutlak yol, sürücü yolu, `..` kaçışı, boş parça veya `*` dışında joker. |
| `PLAN_LIMIT` | Düğüm/bağımlılık/kapsam/yol/metin tavanı aşıldı. |

Döngü örneği: `a → b → c → a` için hata mesajı ve alanı:

```
plan bağımlılıklarında döngü var: a -> b -> c -> a
error.code  === 'PLAN_CYCLE'
error.cycle === ['a', 'b', 'c', 'a']
```

Döngü araması düğüm ve bağımlılıkları sıralı gezer; aynı grafik her zaman aynı
yolu ve aynı mesajı verir.

### Yazma kapsamı

`writeScope` yolları çalışma alanına **göreli** ve POSIX ayırıcılıdır
(`src/app.js`). Karşılaştırma biçiminde baştaki `./` ve sondaki `/` atılır.
Mutlak yol (`/etc/x`, `C:\x`), `..` kaçışı ve boş parça reddedilir. Tek başına
`*` tüm çalışma alanı anlamına gelir (team-board/collab ile aynı anlam);
başka joker kabul edilmez.

`scopeOverlap(a, b)` şu durumlarda `true` döner: tam eşleşme, dizin kapsama
(`src` ⊇ `src/app.js`) ve `*`. Karşılaştırma **küçük harfe indirgenir**:
Windows'ta `Src/App.js` ile `src/app.js` aynı dosyadır; serileştirme güvenli
tarafta kalır. Boş kapsam (salt okuma) hiçbir şeyle çakışmaz.

## 3. Sorgular

| Fonksiyon | Anlam |
|---|---|
| `order(plan)` | Determinist topolojik sıra. Hazır düğümler arasında **en küçük id** önce gelir; girdi sırası sonucu değiştirmez. |
| `ready(plan, doneSet)` | Bağımlılıklarının tamamı `doneSet` içinde olan ve kendisi henüz bitmemiş düğümler (id sıralı). |
| `descendants(plan, id)` | `id`'ye doğrudan/dolaylı bağımlı **tüm** düğümler (id sıralı, `id` hariç). |
| `blockedBy(plan)` | Her düğüm için **dolaylı** bağımlılıklar (tüm atalar), `descendants`ın tersi. Doğrudan bağımlılıklar düğümdeki `dependsOn` alanındadır. |

## 4. Yürütücü sözleşmesi

```js
const runner = require('./providers/plan-runner');
const res = await runner.run(plan, {
  execute: async (node, { signal, node: copy }) => { /* iş */ },
  maxParallel: 3,
  signal: abortController.signal,
  onEvent: (ev) => { /* pano/kart */ },
});
```

`execute` reddederse (ya da çözülen değer `{ ok:false }` ise) düğüm başarısız
sayılır. `node` bir **kopyadır**: yürütücü koşucunun planını değiştiremez.
`signal` uçuştaki bütün yürütücülere aynı nesne olarak verilir.

### Durumlar ve sonuç

`results[id].state` dört terminal durumdan biridir:
`completed` | `failed` | `cancelled` | `blocked`.

```js
{
  ok: false,                 // tüm düğümler completed ve abort yoksa true
  outcome: 'failure',        // shared/task-state.js OUTCOMES sözlüğü
  aborted: false,
  results: {
    a: { state: 'failed', error: { code: 'P1', message: '…' } },
    b: { state: 'blocked', blockedBy: 'a', blockedState: 'failed',
         reason: '…', error: { code: 'blocked_by_dependency', … } },
    c: { state: 'completed', waitedFor: ['d'], waitReason: 'write_scope_overlap' },
  },
  events: [ { type: 'node_started', id: 'a' }, … ],
  order: ['a', 'b', 'c'],
  inFlight: [],              // abort anında koşanlar
  notStarted: [],            // abort anında hiç başlamayanlar
  counts: { completed: 0, failed: 1, cancelled: 0, blocked: 1, pending: 0, running: 0 },
}
```

Sonuç sınıfı `shared/task-state.js` sözlüğünden gelir; ayrı bir durum makinesi
kurulmaz. `blocked` adı görev durum makinesindeki "iş bekliyor" karşılığıdır.

### Paralellik

- Varsayılan `maxParallel` **3**'tür; `1..64` aralığına kırpılır.
- Bir düğüm **yalnız** tüm `dependsOn` düğümleri başarıyla bittiyse başlar.
- Hazır düğümler id sırasıyla taranır; kapasite dolunca yenisi başlamaz.
- Bir düğüm bitince kapasite yeniden doldurulur; bağımsız dallar birbirini
  beklemez.

### Hata, iptal ve dur

Bir düğüm `failed`, `cancelled` (AbortError/`cancelled:true`) veya
durdurulmuş (`stop:true`, `code:'STOP'/'STOPPED'`) olursa:

1. o düğümün **tüm torunları** `blocked` olur ve **hiç başlamaz**;
2. her engellenen kayıt `blockedBy` (engelleyen ata kimliği) ve `reason`
   (atanın hata metni) taşır;
3. `node_blocked` olayı yayınlanır;
4. **bağımsız dallar çalışmaya devam eder**.

Zaten terminal olan bir düğüm sonradan gelen bir engelle yeniden yazılmaz
(ilk engelleyen ata kazanır).

### Abort

`signal` abort ettiğinde:

- **yeni düğüm başlamaz**;
- uçuştaki düğümler aynı sinyali taşır; sonuçları geldiğinde yazılır
  (çözülürse `completed`, reddederse `cancelled`);
- hiç başlamamış düğümler `cancelled` + `error.code:'run_aborted'` olur ve
  `started:false` alanıyla `node_finished` olayı yayınlanır;
- sonuç `aborted:true`, `inFlight` ve `notStarted` anlık görüntülerini taşır;
- koşu, uçuştaki düğümler yerleşene kadar bekler; yarıda bırakılmış sonuç
  döndürmez. Yürütücü sinyali yok sayarsa koşu da bekler (sözleşme: sinyale
  uyulur).

Abort edilmiş koşu, bütün düğümler `completed` olsa bile `ok:true` dönmez.

## 5. Yazma kapsamı serileştirmesi

Plan §05 "Paralel yürütme": ilişkili şema, kilit dosyası ve üretilen kod
değişiklikleri **seri** sıraya konur. Koşucu bunu şöyle uygular:

- hazır ve kapsamı **çakışan** iki düğüm aynı anda koşmaz;
- hangisinin önce başlayacağı **id sırasıyla** belirlenir (deterministik);
- bekleyen düğümün sonucunda ve `node_started` olayında
  `waitReason:'write_scope_overlap'`, `waitedFor:[…]` kaydedilir;
- çakışmayan düğümler paralel kalır (ör. `src/a.js` ile `src/b.js`);
- kapsam çakışması bir **kilit değildir**: yalnız bu koşunun zamanlamasını
  serileştirir. Süreçler arası yol sahipliği `providers/collab.js`,
  kalıcı görev/kapsam görünürlüğü `providers/team-board.js` işidir; **D02 bu iki
  katmanı koşucuya bağladı** — pano sahipliği revizyonlu (CAS) yenilenir, bayat
  revizyon `board_ownership_stale` ile reddedilir.

Dizin kapsama da çakışır: `src` ile `src/app.js` aynı anda koşmaz. `*` bütün
yollar ile çakışır.

## 6. Olaylar

`onEvent` ve dönen `events` şu kayıtları taşır:

| Tür | Alanlar |
|---|---|
| `node_started` | `id`; beklemişse `waitedFor`, `waitReason`. |
| `node_finished` | `id`, `state`; başarısız/iptalde `error`; abort'ta hiç başlamayan için `started:false`. |
| `node_blocked` | `id`, `blockedBy`, `blockedState`, `reason`. |
| `run_finished` | `ok`, `outcome`, `aborted`, sayımlar, `inFlight`, `notStarted`. |

Olay kayıtları dondurulur (`Object.freeze`); tüketici hatası koşuyu durdurmaz.
**Determinizm sınırı dürüstçe:** topolojik `order`, hazır kümesi ve engelleme
sırası her zaman deterministiktir. Paralel düğümlerin bitiş sırası yürütücünün
zamanlamasına bağlıdır; deterministik bir `execute` ile iki koşu birebir aynı
olay dizisini üretir (`tools/plangraph-check.mjs` senaryo h).

## 7. Sınırlar

| Sınır | Değer |
|---|---|
| Düğüm sayısı | 256 |
| Kimlik | 120 karakter |
| Görev metni | 4000 karakter |
| Bağımlılık / düğüm | 32 |
| Yazma kapsamı / düğüm | 64 yol |
| Yol | 200 karakter |
| `maxParallel` | varsayılan 3, en çok 64 |
| Plan dosyası | Yalnız bellekte; koşucu diske yazmaz |

## 8. Bağlama taslağı (D03 — bilinçli olarak bağlanmadı; D02 bağlandı)

`renderer/subagents.js` bugün kendi worker havuzunu kurar; `team-board`
görevleri kalıcı tutar. D02/D03'te plan, panodan üretilip koşucuya verilebilir:

```js
const plan = { nodes: board.list().tasks.map((t) => ({
  id: t.id,
  task: t.subject,
  dependsOn: t.dependsOn,
  writeScope: t.writeScopes,
  agent: t.agent,
  model: t.model,
})) };

const res = await runner.run(plan, {
  maxParallel,
  signal: parentAbort.signal,
  execute: async (node, { signal }) => {
    const child = await spawnChild({ task: node.task, signal });
    if (!child.ok) throw Object.assign(new Error(child.error), { code: child.code });
  },
  onEvent: (ev) => boardEvents.push(ev),
});
```

Notlar:

- `team-board` claim kapısı zaten "tüm bağımlılıklar `completed`" kuralını
  uygular; koşucu aynı kuralı ikinci kez uygular (savunma katmanı).
- `team-board.writeScopes` çakışması bugün yalnız **uyarıdır**; koşucunun
  serileştirmesi D02'de pano sahipliği yenilemesiyle birleştirildi.
- Bütçe/kaynak tavanı (D03) dolduğunda `maxParallel` düşürülecek; koşucunun
  sözleşmesi değişmez.
- `renderer/subagents.js` ve `providers/agent.js` bu işte **değiştirilmedi**.

## 9. Denetim

```bash
node tools/plangraph-check.mjs
```

Kapı çevrimdışıdır ve şu senaryoları gerçekten koşar: iki bağımsız dalın
eşzamanlılığı (gözlenen eşzamanlılık sayısıyla), döngü yolu, şema redleri,
üst hata → torun `blocked`, abort, `maxParallel` tavanı, yazma kapsamı
serileştirmesi, iki koşunun birebir aynı olay/sıra/sonucu ve boş/tek düğümlü
planlar. Çıktı `N/M geçti` biçimindedir. Kapı NIGHTLY kademesindedir (fast
bütçesi doludur).
