# Yazma çakışmasını önden bulma (D02)

Bu belge **D02 "Yazma çakışmasını önden bul"** işinin sözleşmesini anlatır:
`providers/write-conflicts.js` (saf çakışma motoru) ve
`providers/plan-runner.js` içindeki D02 ekleri (gerçek değişiklikle seri
kuyruk + pano sahipliği tazeleme). Motor Electron, ağ, dosya sistemi, saat ve
rastgelelik kullanmaz; aynı girdi her zaman aynı çakışma matrisini verir.
Gerçek depo yalnız `providers/team-board.js` üzerinden, enjekte edilen bir
bağdaştırıcıyla ve geçici çalışma alanında sınanır.

Kabul ölçütü (plan §11 D02): "Aynı dosya, taşınan dosya ve ortak şema kullanan
işler seri kuyruğa düşer. Pano sahipliği yenilenir."

## 1. Çakışma sınıfları

`conflicts(a, b)` iki yazma tanımını karşılaştırır ve **alfabetik, tekrarsız**
neden listesi döndürür: `generated` < `moved_file` < `same_file` <
`shared_schema`.

| Neden | Kural |
|---|---|
| `same_file` | Eşit, dizin kapsayan (`src` ⊇ `src/app.js`) ya da glob-kesişen yollar. `*` tek segment, `**` sıfır/çok segment eşler. Karşılaştırma **büyük/küçük harf duyarsızdır** (Windows). Boş taraf (salt okuma) hiçbir şeyle çakışmaz. |
| `moved_file` | Bir taraf X'i siler/yeniden adlandırır, diğer taraf X'e ya da taşımanın **hedefine** yazar. Taşımalar üç kaynaktan gelir: açık `moves: [{from,to}]`, `patch` içindeki `*** Move to:` ve aynı içerik özetli `Delete File` + `Add File` çifti. Saf silme + aynı yolu yazan da `moved_file`'dır; iki saf silme `same_file`'dır. |
| `shared_schema` | İki taraf da aynı şema alanına dokunuyorsa. Alanlar: tüm kilit dosyaları tek `lockfile` alanı (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock` + yaygın kardeşleri); `schema/` ve `migrations/` segmentleri, `*.schema.*` dosyaları tek `schema` alanı; plandaki açık `sharedSchema` globları kendi alanları. Farklı göç dosyaları (001 ve 002) bu yüzden serileşir. |
| `generated` | İki taraf da üretilen alana dokunuyorsa: herhangi bir segmentte `dist`, `out`, `generated` ya da `*.min.*` taban adı. `dist/a.js` ↔ `dist/b.js` çakışır; `dist/a.js` ↔ `src/a.js` bu sınıftan çakışmaz. |

Nedenler birbirini dışlamaz: aynı kilit dosyasına iki yazma
`['same_file','shared_schema']` üretir; taşımanın hedefine yazma
`['moved_file','same_file']` olabilir (hedef hem taşıma hem yazma yoludur).

## 2. Muhafazakâr kurallar (bilinmeyen → çakışma)

- Boş olmayan ama çözülemeyen yol **global yazma** sayılır ve her yazmayla
  `same_file` çakışır: `**`, `*`, mutlak yol (`/etc/x`, `C:\x`,
  `\\sunucu\pay`), `..` kaçışı, bozuk glob (`src/[abc`, `***`), `{a,b}`,
  denetim karakteri, `.`/boş parçaya indirgenen yol.
- İki tarafta da jokerli segment varsa ve kesin dil kesişimi kanıtlanamıyorsa
  ortak literal ön/son ek uyumuna bakılır; şüphede çakışma **var** sayılır.
  `src/*.js` ↔ `src/*.ts` gibi son ekler açıkça uyumsuzsa çakışma yoktur.
- `normalizePath` yalnız `\` → `/`, baştaki `./`, boş segment ve sondaki `/`
  temizliği yapar; mutlak/kaçış yollarını **reddeder ve unknown işaretler**.
- İçerik özeti FNV-1a 32 bittir; kriptografik değildir, yalnız delete+add
  çiftinin "aynı içerik" eşleşmesini deterministik yapar.

## 3. API

```js
const W = require('./providers/write-conflicts');

W.conflicts(a, b, opts)                    // ['moved_file','same_file']
W.conflictMatrix(nodes, { changesById })   // { pairs, groups, order, ... }
W.descriptorOf(node, { changesById, hashes, hashOf })
W.normalizeDescriptor(raw, opts)
W.mergeDescriptors(declared, actual)       // plan + gerçek değişiklik
W.changesFromPatchText(patchText, { hashes })
W.changesFromCalls(calls, { hashes })      // run-events defter çağrıları
W.changedFilesFromCalls(calls)
W.hashText(text)
```

Tanım alanları: `paths`/`writeScope`/`writeScopes`/`files`, `deletes`,
`moves`, `sharedSchema`, `changes`, `patch`/`patch_text`/`patches`.
`changes` kaydı `{kind: write|edit|add|delete|move, path, from, to,
contentHash}` biçimindedir; bilinmeyen `kind` yazma sayılır (muhafazakâr).

`conflictMatrix` düğümleri kimliğe göre sıralar, tüm çiftleri üretir ve
çakışma grafiğinin bağlı bileşenlerini **seri gruplar** olarak döndürür.
Girdi sırası sonucu değiştirmez; `changesById` plan zamanında bilinen
değişiklikleri (ör. defterden gelen yama) ekler.

## 4. Yürütücü anlamı

Düğüm, tüm `dependsOn` düğümleri başarıyla bitince **hazırdır**. Hazır düğüm
başlamadan önce bildirilen yazma tanımı hâlâ koşan düğümlerle karşılaştırılır:

- Çakışan düğüm **başlamaz**; `waitedFor` ve `waitReason` kaydı bekler.
- D01 uyumluluğu: yalnız bildirilen `same_file` nedeniyle bekleyen düğümün
  `waitReason` değeri `write_scope_overlap` kalır. Taşıma/şema/üretilen ya da
  gerçek değişiklikten doğan bekleme `write_conflict` olur; ayrıntı
  `waitReasons` alanındadır.
- Çakışmayan hazır düğümler paralel koşar; `maxParallel` tavanı değişmez.
- Başarısız/iptal/durdurulan düğümün torunları D01'deki gibi `blocked` olur ve
  hiç başlamaz; D02 bu yayılımı değiştirmez.

Düğüm **tamamlanınca** yürütücünün döndürdüğü `changedFiles` (ya da
`opts.actualChanges(node, result)` ile defterden türetilen değişiklikler) o
düğümün tanımına eklenir. `changedFiles` yol dizisi ya da değişiklik
kayıtları olabilir; defterden türetmek için:

```js
const calls = ledger.callsForRun(node.runId); // {name, args, status}
writeConflicts.changesFromCalls(calls, { hashes });
```

Gerçek değişiklik eklendikten sonra bekleyen düğümler yeniden karşılaştırılır:

- Yeni çakışan bekleyen düğüm seri kuyruğa yazılır: `node_serialized` olayı,
  `waitedFor`/`waitReasons`; hazır olduğunda başlarsa `node_started` olayı da
  bu bekleme bilgisini taşır.
- Hâlâ koşan bir düğümle gerçek çakışma görülürse
  `write_conflict_observed` raporlanır ve `result.conflicts` kaydına
  `source:'observed_concurrent'` düşer. Koşan iş **geriye dönük durdurulmaz**;
  bu bilinçli sınırdır (gerçek değişiklik ancak düğüm bitince bilinir).
- Gerçek değişiklik bildirmeyen düğümler D01 davranışını aynen korur.

## 5. Pano sahipliği tazeleme

Her **tamamlanan** düğümden sonra `opts.board.refresh(node, ctx)` çağrılır.
Bağdaştırıcı senkrondur; `providers/team-board.js` API'siyle çalışan hazır
uygulama:

```js
const board = teamBoard.createBoard(workspace);
const adapter = runner.createBoardOwnershipAdapter(board, {
  by: 'runner-actor',
  taskIdOf: (node, info) => info.raw && info.raw.boardTaskId,
});
const res = await runner.run(plan, { execute, board: adapter });
```

Yenileme kuralları:

| Pano görevi | Eylem |
|---|---|
| `pending` | `claim` — sahip `by`, durum `in_progress`, revizyon +1 |
| `in_progress` ve sahip `by` | `release` + `claim` — revizyon +2 |
| `in_progress`, başka sahip | açık hata (`board_ownership_conflict`) |
| `completed` | açık hata (`board_ownership_unmanaged`) |
| tombstone / yok | açık hata (`board_task_deleted` / `board_task_missing`) |
| `by` boş | açık hata (`board_actor_missing`) |

Her `update` o anki `revision` ile yapılır (CAS). Araya giren aktör
revizyonu artırırsa `TEAM_TASK_STALE_REVISION` fırlar; yürütücü bunu
**yutar değil**:

- olay: `board_ownership_stale` (görev kimliği + beklenen revizyon),
- sonuç: `result.board.stale[]` ve `result.board.ok === false`,
- koşu: `ok:false`, `outcome:'failure'` (tamamlanan düğüm sayısı yine
  raporlanır; sessiz başarı yok).

Diğer pano hataları `board_ownership_failed` olarak raporlanır ve aynı şekilde
koşuyu başarısız sayar. Bağdaştırıcı Promise döndürürse
`board_async_unsupported` hatası yazılır (team-board senkrondur).

## 6. Sınırlar

- **Gerçek değişiklik yalnız bitişte bilinir.** Bir düğüm koşarken başka bir
  düğümle gerçekten çakışırsa serileştirme geriye dönük uygulanamaz; olay
  raporlanır. Beyan edilen kapsamlar bu yüzden erkenden doğru verilmelidir.
- `generated` yalnız "iki taraf da üretilen alana dokunuyor" kuralıyla
  yakalanır; kaynak → üretilen kod bağı bilinemez.
- `moved_file` içerik özeti eşleşmesi silinen içeriğin elde olmasına bağlıdır
  (`hashes`/`hashOf`). Özet yoksa delete+add çifti taşıma sayılmaz; yalnız
  silinen yola yazan taraf çakışır.
- Glob kesişimi kesin dil kesişimi değil, muhafazakâr bir yaklaşımdır; şüphede
  çakışma der.
- Motor tek süreçlidir; pano CAS'ı çok süreçli yarışta son-yazan-kazanır
  (team-board'un bilinen sınırı). D02 bunu sessizce kapatmaz, görünür kılar.
- `board_ownership_stale` koşuyu başarısız yapar; bu, pano sahipliğinin
  yenilendiği iddiasını kanıtsız bırakmamak içindir.
- Defterden türetilen yollar çalışma alanına göreli olmalıdır; mutlak yol
  bilinmeyen global yazma sayılır ve muhafazakâr biçimde her şeyle çakışır.

## 7. Kanıt

`tools/writeconflicts-check.mjs` (çevrimdışı): 67/67. Senaryolar aynı dosya
serileşmesi, taşınan dosya (içerik özeti + açık move), farklı göç dosyaları,
ayrık işlerin **gözlenen** eşzamanlılığı (bariyer, `maxActive=3`), gerçek
değişiklikle seri kuyruk (`node_serialized`, `waitedFor`), bilinmeyen kapsam,
gerçek team-board ile revizyon 1→2→4 ve CAS ile reddedilen eskimiş revizyon
(`board_ownership_stale`), matris/koşu determinizmini ölçer.
