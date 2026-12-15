# Artımlı depo indeksi (D10)

Bu belge **D10 "Depo indeksini artımlı güncelle"** işinin sözleşmesini anlatır:
`providers/repo-map.js` içindeki `createIncrementalIndex`. Amaç, depo haritasını
(`scan`) her değişiklikte baştan kurmadan tazelemek ve **eski satır numarası
döndürmemektir**.

Kabul ölçütü (plan §11 D10): *"Ekleme, silme, taşıma ve dal değişiminde eski
satır dönmez. 10 bin dosyalık sabit depoda gecikme kaydedilir."*

Denetim: `node tools/repoindex-check.mjs` (ağsız, Electron'suz, ESM) —
**77/77 geçti**. Ölçümler §6'dadır. Bu belge mekanizmayı tanımlar; D evresinin
fonlandığı iddiası değildir.

## 1. Kullanım

```js
const RM = require('./providers/repo-map');

const idx = RM.createIncrementalIndex('/proje', {
  limits: { maxFiles: 11000, maxTotalBytes: 64 * 1024 * 1024 }, // isteğe bağlı
});

idx.build();                      // tam tarama; generation 1

idx.applyBatch({                  // yalnız değişen dosyaları okur; generation 2
  added:   ['src/yeni.js'],
  changed: ['src/a.js'],
  removed: ['src/eski.js'],
  moved:   [{ from: 'src/b.js', to: 'src/lib/b.js' }],
});

idx.findSymbol('parse', { expectedGeneration: 2 });
// { ok:true, generation:2, total:1, results:[{ rel, name, kind, line }] }

idx.findSymbol('parse', { expectedGeneration: 1 });
// { ok:false, stale_generation:true, generation:2, expected:1, results:[], reason }

idx.branchSwitch({ from: 'main', to: 'feature', generation: 42 });
// tüm girdiler geçersiz; varsayılan olarak diskten yeniden kurulur
```

Dönen nesne:

| Üye | İş |
|---|---|
| `build()` | Tam tarama; nesli **+1** artırır. |
| `applyBatch(batch)` | Ekle/değiştir/sil/taşı partisi; nesli **+1** artırır. |
| `branchSwitch(opts)` | Dal değişimi: tüm indeks geçersiz; `rebuild:false` verilmezse yeniden kurar. |
| `files(opts)` | Yaşayan yolların sıralı listesi. |
| `findSymbol(ad, opts)` | Simge arama; sonuçlar `rel + line` taşır. |
| `render(opts)` | Bütçeye sığan harita metni (mevcut `render` sarmalı). |
| `snapshot(opts)` | `scan` biçimine yakın salt-okunur kopya (codeindex'e beslenebilir). |
| `generation()` / `stats()` | Nesil ve iç durum. |
| `entry(rel)` / `isTombstoned(rel)` | Tek girdiye/kayda erişim (tanı ve kimlik testi). |

Tüm sorgular `opts.expectedGeneration` kabul eder. Nesil eşleşmezse sonuç
**döndürülmez**: `stale_generation:true` + `generation` + `expected` + boş
`results`. Bayat sonuçla taze sonuç asla karışmaz.

## 2. Parti şeması

```js
{
  added:   ['yol/a.js'],                    // yeni veya yeniden eklenen
  changed: ['yol/b.js'],                    // içeriği değişen
  removed: ['yol/c.js'],                    // silinen
  moved:   [{ from: 'yol/d.js', to: 'yol/e.js' }],
}
```

| Alan | Kural |
|---|---|
| Yollar | Göreli, `/` ayırıcı. `\` normalize edilir; `./` atılır. Mutlak yol, sürücü harfi, `..` segmenti ve boş segment **reddedilir** (`rejected` sayılır). |
| Sıra | Silmeler → taşımaların `from` yolu → hedef yollar (`added` ∪ `changed` ∪ `moved.to`). Hedefler tekilleştirilip sıralanır. Aynı parti + aynı ağaç = aynı sonuç. |
| Öncelik | `removed` daima kazanır: bir yol hem silinmiş hem eklenmişse son durum **yok**tur. |
| Atlanan dizin | `node_modules`, `.git`, `dist`… altındaki yollar yok sayılır (`ignored`); indekse girmez. |
| Diskte yok | Hedef dosya okunamıyorsa eski girdi düşer ve yol **tombstone** olur (`missing`). Eski satır kalmaz. |
| Tavan | Dosya `maxFileBytes` üstündeyse veya toplam bayt tavanı aşılıyorsa girdi düşer/tombstone olur (`tooBig` / `capped`). |
| Taşma | `{ overflow:true }` (fswatch taşması) **uygulanmaz**: `{ ok:false, full_rebuild_required:true }`. Çağıran `build()` çağırmalıdır; yarım uygulama eski satır bırakabilir. |

Parti raporu: `{ generation, added, changed, removed, moved, reindexed, reused,
missing, tooBig, ignored, rejected, tombstones, files, capped }`.
`reused`, bu partide **hiç dokunulmayan** ve nesne kimliği korunan girdi
sayısıdır.

## 3. Nesil (generation) ve bayat okuma

* `createIncrementalIndex` nesil 0'da başlar; ilk `build()` **1** yapar.
* Her `applyBatch` nesli **+1** artırır (boş/geçersiz parti artırmaz).
* `branchSwitch` en az **+1** artırır; çağıran daha büyük bir `generation`
  verdiyse ona sıçrar (`max(current+1, istenen)`). Nesil asla azalmaz.
* Her sorgu sonucu `generation` taşır; çağıran elindeki sonucun hangi nesle ait
  olduğunu bilir.
* `expectedGeneration` mevcut nesle eşit değilse sorgu `stale_generation`
  reddiyle döner. Eski nesil için sonuç **boş**tur; sessizce taze sonuca
  karışmaz.

## 4. "Eski satır dönmez" kuralları

1. **Dosya girdisi atomiktir.** `changed`/`added`/`moved.to` için dosya
   diskten yeniden okunur, eski `symbols` ve `idents` kümesi düşürülür, yenisi
   tek adımda konur. Aynı yolun eski satırları artık bellekte yoktur.
2. **Tombstone.** Silinen, taşınan kaynak ve diskte bulunmayan hedef yollar
   `tombstones` kümesine yazılır; sorgular yalnız **yaşayan** girdiler üzerinde
   gezer. Yol yeniden eklenirse tombstone temizlenir.
3. **Taşıma.** `from` girdisi düşürülür, `to` diskten okunur. Sonuçta yalnız yeni
   yol görünür; eski yol `files` ve `findSymbol` çıktısında **yoktur**.
4. **Dal değişimi.** `branchSwitch` tüm girdileri, refs'i ve tombstone'ları
   atar; varsayılan olarak ağacı diskten yeniden kurar. Eski dala ait hiçbir
   satır yeni nesilde dönmez. `rebuild:false` indeksi **boş** bırakır: güvenli
   ama kullanışsız ara durum; çağıran `build()` ile doldurur.
5. **Taşma.** fswatch taşma partisi tam yeniden tarama ister; yarım uygulama
   yapılmaz.

Determinizm: aynı ağaç ve aynı parti dizisi, `snapshot` projeksiyonunda tam
`scan` ile **birebir** aynıdır (yol, skor, simge türü, satır, tanıtıcı sayısı).
Denetim bunu hem işlevsel fixture'da hem dal sonrası ağaçta sınar.

## 5. Sınırlar (dürüstlük)

* **Yeniden adlandırma sezgisi yok.** Modül VCS çalıştırmaz. `moved` bilgisini
  çağıran (fswatch + git farkı) verir. Verilmezse izleyici `added` + `removed`
  üretir: eski yol yine tombstone olur, eski satır dönmez; yalnız "taşıma"
  sayacı artmaz.
* **İkili dosyalar.** NUL içeren dosya girdisi yaşar (`files` içinde görünür)
  ama simge üretmez; satır döndürmez.
* **Tavanlar.** Varsayılan `LIMITS`: 4000 dosya, 256 KB/dosya, 24 MB toplam.
  10 bin dosyalık ölçümde `maxFiles:11000`, `maxTotalBytes:64 MB` açıkça
  verilir (varsayılan tavan korunur). Toplam bayt tavanı aşılırsa yeni hedef
  **düşer** (bayat girdi tutulmaz).
* **Senkron.** `build`/`applyBatch`/`branchSwitch` aynı iş parçacığında
  çalışır; 10 bin dosyada tam kurulum ~3,4 sn, tek dosya ~4 ms. Arayüzü
  bloklamamak için çağıran bir işçiye taşımalıdır. Küçük partide tam tarama
  YOKTUR: yalnız değişen dosya okunur, skor geçişi meta veri üzerinde O(N)'dir.
* **Bellek.** Girdi başına simge listesi + tanıtıcı kümesi tutulur; tombstone
  kümesi `build`/`branchSwitch`'e kadar büyür (küçük metinler). 10 bin dosyada
  ölçülen indeks kurulumu ~3,4 sn; bellek tavanı ayrıca ölçülmedi.
* **Yol büyük/küçük harf.** `rel` yolları birebir anahtardır. Windows'ta
  yalnız harf farkıyla gelen iki yol iki girdi olabilir; çağıran normalleştirmeli.
* **codeindex.** Anlamsal vektör indeksi (`providers/codeindex.js`) bu işte
  artımlı güncellenmez. Taze harita gerekirse `idx.snapshot().map` çıktısı
  `buildIndex`e verilir; vektör kurulumu tam yeniden yapılır. D10 kapsamı
  repo-map simge/satır indeksidir.
* **fswatch bağı.** Parti şeması `fswatch.watch` çıktısıyla uyumludur
  (`added/changed/removed`); taşmada `build()` gerekir. Bağlama ayrı iştir.

## 6. Ölçüm — 10 bin dosyalık sentetik depo

Koşul: Windows 10 x64, Node v24.16.0, geçici klasör, ağ yok. Depo: 100 dizin ×
100 dosya, deterministik JS içeriği (dosya başına 4 simge). `node
tools/repoindex-check.mjs` toplam ~9–10 sn (ölçülen bir koşuda 9,7 sn;
kurulum + ölçüm + temizlik).

| Ölçüm | Süre (ms) |
|---|---:|
| kurulum (10k dosya yazımı) | 1683,84 |
| **tam kurulum** (`build`, 10 000 dosya) | **3170,77** |
| **tek dosya değişim** (5 örnek medyanı) | **4,98** |
| tek dosya ekleme | 3,73 |
| tek dosya silme | 2,90 |
| **5 dosyalık parti** (3 örnek medyanı) | **7,25** (1,46× tek dosya) |
| **dal değişimi** (tam yeniden kurulum) | **3712,14** |

Bütçe: parti ≤ `max(5 × tek dosya medyanı, 25 ms)` (25 ms kronometre gürültüsü
tabanı). Ölçülen 7,25 ms, tek dosya 4,98 ms → **1,46×**; tam kurulumun
~1/400'ü. Tek işlemler için 250 ms, tam kurulum/dal için 15/20 sn üst sınırı
denetimde ayrıca sınanır.

Senaryo tablosu (denetim çıktısı):

| İşlem | Nesil | Eski satır döndü? | Not |
|---|---:|---|---|
| changed app.js | 2 | hayır | alpha 1→4; nesil 1 reddedildi |
| changed volatile.js (simge silindi) | 3 | hayır | vanish yok |
| added new.js | 4 | hayır | neon new.js:1 |
| removed gone.js | 5 | hayır | ghost yok; tombstone |
| moved old/moved.js → new/moved.js | 6 | hayır | yalnız yeni yol |
| re-added gone.js | 9 | hayır | ghost yok; reborn var |
| branchSwitch main → feature | 42 | hayır | alpha 4→1; mobile yok |
| branchSwitch rebuild:false | 43 | hayır | indeks boş |

## 7. Denetim ve kayıt

```
node tools/repoindex-check.mjs   → === repoindex-check === 77/77 geçti
node tools/repomap-check.mjs     → === repomap-check === 66/66 geçti
node tools/codeindex-check.mjs   → === codeindex-check === 65/65 geçti
node tools/ctxproviders-check.mjs→ === ctxproviders-check === 74/74 geçti
node tools/negativeset-check.mjs → === 38/38 geçti ===
node tools/feature-parity.mjs    → === feature-parity === 85/85 geçti
```

Kayıt (orchestrator ekler): `package.json` →
`"check:repoindex": "node tools/repoindex-check.mjs"`; `tools/ci-tiers.json` →
`{ name:"check:repoindex", file:"tools/repoindex-check.mjs", tier:"nightly",
owner:"Ajan", critical:false, measuredMs:9733,
baselineTally:"=== repoindex-check === 77/77 geçti" }`.

Neden NIGHTLY: 10 bin dosyalık kurulum + dal yeniden kurulumu ~7 sn; fast
bütçesi (45 sn) ve fast kademesinin ölçüm disiplini için uygun değil.
