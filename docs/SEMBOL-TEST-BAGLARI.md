# Sembol ve test bağları (D11)

Bu belge **D11 "Sembol ve test bağlarını sırala"** işinin sözleşmesini anlatır:
`providers/symbol-links.js`. Girdi, D10 artımlı depo indeksidir
(`repo-map.createIncrementalIndex`); çıktı, bir simgeyi kullanan **test ve
tüketici dosyalarının yol + satır ile sıralı listesidir**.

Kabul ölçütü (plan §11 D11): *"40 bilinen soruda ilk beş sonuçta doğru dosya
oranı en az %85 olur. Her öneri yolu ve satırıyla açılır."*

Denetim: `node tools/symbollinks-check.mjs` (ağsız, Electron'suz, ESM) —
**34/34 geçti**; 40 soruda **top-5 dosya 40/40 (%100)**, top-5 dosya:satır
40/40, top-1 18/40 (%45). Ölçüm §5'tedir. Bu belge mekanizmayı tanımlar;
D evresinin fonlandığı iddiası değildir.

## 1. Kullanım

```js
const RM = require('./providers/repo-map');
const SL = require('./providers/symbol-links');

const idx = RM.createIncrementalIndex('/proje');
idx.build();                                   // D10 nesli 1

const links = SL.createLinkIndex(idx);         // bağ indeksi (nesle bağlı)

const r = links.linksFor('parseCommand', {
  generation: idx.generation(),                // eşleşmezse RED
  limit: 5,
});
// {
//   ok: true, generation: 1, symbol: 'parseCommand',
//   count: 5, total: 7,
//   definitions: [{ file: 'src/parser/parse-command.js', line: 1 }],
//   results: [
//     { file: 'tests/parser/parse-command-alias.test.js', line: 3,
//       kind: 'test', score: 111,
//       why: 'doğrudan içe aktarım: parseCommand ← ../../src/parser/parse-command' },
//     ...
//   ],
// }
```

`linksFor` dönen zarf:

| Alan | Anlam |
|---|---|
| `ok` | Sorgu kabul edildi mi? |
| `generation` | Sonucun ait olduğu D10 nesli. |
| `symbol` | Sorgulanan simge (kırpılmış). |
| `definitions` | Simgenin **tüm** tanımları (`file`, `line`); aynı adlı sembollerde belirsizliği gösterir. |
| `count` / `total` | Dönen / bulunan bağ sayısı (`limit` öncesi). |
| `results` | `{file, line, kind, score, why}` satırları. `kind` = `test` \| `consumer`. |
| `reason` | Ret veya boş sonuç nedeni (varsa). |

Sorgu seçenekleri: `generation` (ya da `expectedGeneration`) ve `limit`
(varsayılan 10, en çok 100).

### Ret ve boş sonuç

| Durum | Dönüş |
|---|---|
| Nesil eşleşmiyor | `{ ok:false, stale_generation:true, generation, expected, results:[], reason }`. Eski sonuç taze sonuca karışmaz. |
| Bilinmeyen simge | `{ ok:true, results:[], reason:'bilinmeyen sembol: X' }`. Bağ **uydurulmaz**. |
| Boş sorgu | `{ ok:true, results:[], reason:'boş sembol adı' }`. |
| Boş indeks | `{ ok:true, results:[], reason:'indeks boş' }`. |

D10 `applyBatch`/`branchSwitch` nesli artırdığında bağ indeksi **otomatik
tazelenir**: çağıran yalnız güncel nesli vermelidir. Dosya içeriği nesil
başına bir kez okunur; nesiller arasında içerik önbelleği tutulmaz (bayat
satır riski yok).

### Enjekte edilebilir kaynak

`createLinkIndex` üç kaynak biçimini kabul eder:

```js
SL.createLinkIndex(d10Index);                         // files() + entry() + generation()
SL.createLinkIndex({ generation: 4, map: snap.map }); // D10 snapshot() çıktısı
SL.createLinkIndex({                                  // düz nesne; fs YOK
  generation: 3,
  files: [
    { rel: 'lib/a.js', symbols: [{ name: 'alpha', kind: 'fn', line: 1 }],
      text: 'function alpha() {}\n' },
    { rel: 'tests/a.test.js', symbols: [],
      text: "import { alpha } from '../lib/a';\nalpha();\n" },
  ],
});
```

Düz nesne/snapshot modunda dosyalar `symbols` taşımalıdır (D10 indeksi taşır);
`text` yoksa yalnız simge + yol + dizin yakınlığı kullanılır, import/başvuru
kenarı kurulamaz. `opts.readFile(rel, entry)` ile okuma tamamen dışarıdan
verilebilir.

## 2. Bağ sınıfları

| Sınıf | Nasıl bulunur | Örnek |
|---|---|---|
| Doğrudan import/require | `import { X }`, `import X from`, `const { X: Y } = require`, `const mod = require` + `mod.X` | Test, tanım dosyasından `X` alır. |
| Yeniden dışa aktarım | `export { X as Y } from`, `export * from`, `module.exports = require`, Python `from .mod import X` / paket `__init__` zinciri. En çok 4 kademe. | Test varil dosyasından `Y` alır; hedef tanım `X`. |
| Ad alanı (namespace) | `import * as ns` veya `const ns = require(...)`; `ns.X` kullanımı | `parser.parseCommand(...)` |
| Tanıtıcı başvurusu | Import kenarı yok; dosyada `X` kelime sınırıyla geçer | Dinamik yükleyici, global kullanım |
| Test gelenekleri | `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `*_test.go` | `kind:'test'` |
| Ad eşleşmesi | Dosya adı parçaları (camel/snake/kebab) simge parçalarını içerir | `parseCommand` → `parse-command.test.js` |
| Yol yakınlığı | Aynı dizin / ortak ata mesafesi | Tanıma yakın dosya üstte |

Test dosyası **değilse** `kind:'consumer'`dır. Yalnız yeniden dışa aktaran
dosyalar (ör. Python `__init__.py`, `export ... from` varilleri) tüketici
sayılmaz: gerçek kullanım satırı yoksa bağ üretilmez.

## 3. Sıralama

Ağırlıklar `providers/symbol-links.js` içindeki `WEIGHTS`:

| Sinyal | Puan |
|---|---:|
| Doğrudan import/require | 100 |
| Ad alanı erişimi | 96 |
| Yeniden dışa aktarım, 1 kademe | 92 |
| Yeniden dışa aktarım, 2 kademe | 86 |
| Yeniden dışa aktarım, 3+ kademe | 80 |
| Tanıtıcı başvurusu | 70 |
| Yalnız ad/yol eşleşmesi | 40 |
| Test dosyası bonusu | +10 |
| Aynı dizin bonusu | +6 |
| Yol yakınlığı bonusu | +0…5 (ortak atadan uzaklık) |

Sıra: **skor ↓ → test tüketici ↓ → dosya ↑ → satır ↑**. Skorlar 3 ondalığa
yuvarlanır; aynı ağaç + aynı nesil + aynı sorgu **birebir** aynı listeyi
verir. Plan sırası ("doğrudan import/başvuru > aynı dizin > ad eşleşmesi > yol
yakınlığı") sınıf ağırlıklarıyla korunur; dizin/yol bonusları yalnız yakın
skorları ayırır, `ad eşleşmesi` (40) hiçbir zaman `başvuru` (70) veya
`import` (100) üstüne çıkamaz.

Test bonusu bilinçlidir: soru "hangi test doğruluyor"dur. Bu yüzden varilden
geçen bir test (92 + 10 + yakınlık) doğrudan import eden bir tüketiciyi
(100 + yakınlık) geçebilir.

## 4. Satır sözleşmesi

Her öneri **1 tabanlı** `line` taşır ve dosya vardır:

1. Import edilen yerel adın **ilk gerçek kullanım satırı** (import/export
   satırları ve yorum satırları hariç). Test başlığındaki ad da kullanımdır.
2. Kullanım yoksa (ve dosya test ise) **import satırı**.
3. Ad alanı erişiminde `ns.simge` satırı.
4. Ad eşleşmesinde simgenin geçtiği ilk satır; hiç geçmiyorsa **1**.

Yorum satırları (`//`, `#`, `*`, `/*`, `--`) başvuru sayılmaz; dize içindeki
ad (test başlığı, dinamik yükleyici) sayılır. Denetim her önerinin satırının
gerçek dosya satır sayısı içinde olduğunu ayrıca sınar.

## 5. 40 soruluk bilinen fixture ve ölçüm

Fixture **ölçümden önce** tasarlandı; sentetik depo geçici klasörde yazılır,
D10 indeksiyle taranır, bağ indeksi kurulur. Depo 77 dosyadır: 28 JS/TS
kaynak, 3 Python paket dosyası, 1 Python uygulaması, 3 Python testi, 34 JS
testi, 5 tüketici, 3 markdown gürültü dosyası.

Her soru `{sembol, beklenen dosya, marker}` olarak tanımlıdır. Beklenen satır,
**marker'ın dosyada tek geçtiği** satırdan hesaplanır; böylece "bilinen doğru
satır" sıralama kodundan bağımsızdır ve fixture kendi kendini doğrular.

Sınıf dağılımı ve ölçülen sonuç (aynı koşu):

| Sınıf | Soru | Top-1 | Top-5 |
|---|---:|---:|---:|
| Doğrudan import | 6 | 4 | 6 |
| Yeniden dışa aktarım (1 kademe) | 4 | 2 | 4 |
| 2 kademe varil | 4 | 0 | 4 |
| Takma ad (import / yeniden ad) | 5 | 3 | 5 |
| Aynı ad, farklı dizin | 6 | 2 | 6 |
| İki düzey uzak test | 4 | 1 | 4 |
| Varsayılan dışa aktarım | 2 | 2 | 2 |
| Ad alanı (namespace) | 2 | 0 | 2 |
| Python | 3 | 2 | 3 |
| Tüketici (test değil) | 3 | 1 | 3 |
| Ad eşleşmesi (üretilmiş test) | 1 | 1 | 1 |
| **Toplam** | **40** | **18 (%45)** | **40 (%100)** |

Kabul ölçütü: top-5 doğru dosya ≥ 34/40 (%85). Ölçülen **40/40 (%100)**;
top-5 doğru **dosya:satır** da 40/40. Top-1'in %45 olması sıralamanın
anlamlı olduğunu gösterir: aynı simgeyi doğrudan import eden birden çok test
varsa dosya adı sırası belirleyicidir; derin/varil testleri doğal olarak
doğrudan import eden testlerin arkasında kalır.

Dürüstlük notu: ilk ölçüm **37/40 top-5 (%92,5), 36/40 dosya:satır (%90)**
verdi. Eksiklerin nedeni fixture'ı gevşetmek değil, gerçek uygulama
boşluklarıydı: (a) CommonJS `{ eski: yeni }` destructuring takma adı
ayrıştırılmıyordu, (b) `stats()` ilk sorgudan önce indeksi kurmuyordu,
(c) bir fixture import yolu bir dizin fazla `../` içeriyordu. (a) ve (b)
`providers/symbol-links.js` içinde düzeltildi; (c) fixture'da yol düzeltildi.
Ardından 40/40 ölçüldü. Fixture'ın soru kümesi, beklenen dosyalar ve
marker'lar bu düzeltmelerden **değişmedi**.

Örnek satırlar (denetim çıktısından):

| # | Sembol | Beklenen | Sınıf | Sıra |
|---:|---|---|---|---:|
| 1 | `parseCommand` | `tests/parser/parse-command.test.js:3` | doğrudan | 2 |
| 19 | `parseCommand` | `tests/parser/parse-command-alias.test.js:3` | takma ad | 1 |
| 21 | `parseCommand` | `tests/parser/legacy-parser.test.js:3` | yeniden ad | 5 |
| 26 | `parseCommand` | `tests/deep/unit/parser/parse-command.deep.test.js:3` | uzak test | 3 |
| 34 | `parse_command` | `py/tests/test_parser.py:4` | python | 1 |
| 37 | `parse_command` | `py/tests/test_package.py:4` | python (init varili) | 2 |
| 38 | `legacyRun` | `tests/generated/legacy-run.generated.test.js:1` | ad eşleşmesi | 1 |

## 6. Sınırlar (dürüstlük)

* **Dinamik dağıtım.** `obj[ad]()` veya çalışma anında üretilen ad, import
  kenarı üretmez; yalnız adın dosyada harfi geçmesi başvuru sayılır. Bu,
  `grep`in sınırıdır; bağ uydurulmaz.
* **Üretilmiş kod.** Şablondan üretilen test/istemci, simgeyi hiç anmıyorsa
  yalnız yol/ad eşleşmesiyle (40 puan) ve satır 1 ile görünür. Bu bilinçli bir
  düşük güven sınıfıdır.
* **Import biçimleri.** Tek satırlık ve `{`/`(` ile devam eden import/require
  ifadeleri ayrıştırılır. Karmaşık yeniden dışa aktarım (`export * as ns`,
  koşullu `require`, `import()`), TypeScript `paths` eşlemeleri (yalnız `@/`
  → `src/`, `~/` → kök) ve paket (`node_modules`) yolları çözülmez.
* **Diller.** JS/TS ve Python için import çözümlemesi vardır. Go, Rust, Java,
  C/C++ vb. yalnız tanıtıcı başvurusu + ad/yol eşleşmesi + dizin yakınlığıyla
  bağlanır; import kenarı yoktur.
* **Aynı ad.** `definitions` tüm tanımları listeler. Import kenarı tanımı
  kesin ayırır; importsuz başvuruda en yakın tanım seçilir ve sonuç
  belirsiz olabilir. Aynı adlı iki tanım arasında "doğru" seçim yapılamaz.
* **Variller.** Yalnız yeniden dışa aktaran dosya tüketici sayılmaz. Bir test
  sembolü import edip hiç kullanmıyorsa import satırıyla görünür (test
  sınıfı); bu, "bu test bu sembolü ithal ediyor" bilgisidir, kullanım değildir.
* **Yorum/dize.** Yorum satırları başvuru sayılmaz; dize içindeki ad sayılır.
  Bu, test başlıklarını yakalar ama bazen fazla eşleşme üretebilir.
* **Performans.** Bağ indeksi her nesilde tüm dosyaları bir kez okur ve
  ayrıştırır (O(dosya)); içerik nesiller arasında tutulmaz. 77 dosyalık
  fixture'da indeks kurulumu + 40 sorgu, D10 taramasıyla birlikte ~204 ms'dir.
  Binlerce dosyalık depoda çağıran bunu bir işçiye taşımalıdır; D11 için 10 bin
  dosya ölçümü yapılmadı.
* **Yeniden adlandırma.** Modül VCS çalıştırmaz; sembol yeniden adlandırıldıysa
  eski ad yeni tanıma bağlanmaz. `moved` bilgisi D10'a çağıran tarafından
  verilir.
* **Bellek.** Dosya başına tanıtıcı→ilk satır haritası ve import/reexport
  listeleri tutulur; ham metin kurulum sonunda atılır.

## 7. Denetim ve kayıt

```
node tools/symbollinks-check.mjs → === symbollinks-check === 34/34 geçti
```

Denetim kapsamı: 40 soru tablosu; top-5 dosya/dosya:satır ≥ %85; her öneride
dosya + geçerli satır; determinizm (iki kurulum, 40 soru); eski/gelecek nesil
reddi; bilinmeyen/boş/boş indeks; D10 `applyBatch` sonrası yeni test bağının
görünmesi ve silinen dosyanın bağının dönmemesi; fs'siz enjekte indeks;
snapshot sarmalı; test yolu/ad parçalama/JS-Python çözümleme yardımcıları;
modülde `http`/`fetch`/`child_process` bulunmaması.

Kayıt (orchestrator ekler; bu iş yalnız üç dosya sahiplenir):

`package.json` →
`"check:symbollinks": "node tools/symbollinks-check.mjs"`

`tools/ci-tiers.json` →
`{ name:"check:symbollinks", file:"tools/symbollinks-check.mjs",
tier:"nightly", owner:"Ajan", critical:false, measuredMs:204,
baselineTally:"=== symbollinks-check === 34/34 geçti" }`

NIGHTLY: D11 ataması gereği NIGHTLY kademesine yazılır; ölçülen toplam süre
~204 ms'dir (fixture yazımı + D10 taraması + 40 sorgu + temizlik).
