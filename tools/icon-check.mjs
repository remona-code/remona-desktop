// İkon adı sözleşmesi — `renderer/icons.js` haritası ile işaretlemedeki/koddaki
// adlar arasındaki bağı ölçer.
//
// Neden var: `svg()` bilinmeyen bir adı SESSİZCE `tool` (İngiliz anahtarı) olarak
// çizer (`|| P.tool`). Bu yüzden `data-icon="body"` gibi bir yazım hatası ne hata
// verir ne test düşer — yalnız yanlış simge çizilir. Bug: "tam sayfa ekran
// görüntüsü" düğmesi bir süre anahtar simgesiyle durdu.
//
// Kapsam: (1) HTML'deki `data-icon="X"`, (2) `ICON()/ico()/svg()` çağrılarındaki
// dize sabitleri (üçlü koşul kolları dâhil), (3) `icon: 'X'` nesne alanları,
// (4) TOOL_ICONS tablosunun değerleri.
//
// `mark` istisnadır: haritada gövde olarak durmaz, `mount()` onu özel yoldan
// çizer (`RemonaIcons.mark`). Denetim onu "tanımlı" sayar.
//
// Kullanım:
//   node tools/icon-check.mjs                 → gerçek dosyalar
//   node tools/icon-check.mjs --html <yol>    → duyarlılık testi (başka işaretleme)

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const RD = path.join(root, 'renderer');

const args = process.argv.slice(2);
const htmlIdx = args.indexOf('--html');
const htmlFile = htmlIdx >= 0 ? args[htmlIdx + 1] : path.join(RD, 'index.html');

let fails = 0;
const fail = (msg) => { fails++; console.log('FAIL ' + msg); };
const pass = (msg) => console.log('PASS ' + msg);
const info = (msg) => console.log('INFO ' + msg);

// ── 1. tanımlı adlar ───────────────────────────────────────────────────────
const iconsSrc = fs.readFileSync(path.join(RD, 'icons.js'), 'utf8');
const mapStart = iconsSrc.indexOf('const P = {');
const mapEnd = iconsSrc.indexOf('\n  };', mapStart);
if (mapStart < 0 || mapEnd < 0) {
  fail('icons.js: P haritası bulunamadı');
  process.exit(1);
}
const mapBody = iconsSrc.slice(mapStart, mapEnd);
const defined = new Set(
  [...mapBody.matchAll(/^\s{4}'?([\w-]+)'?\s*:/gm)].map((m) => m[1])
);
// `mark` mount() içinde özel yoldan çizilir; haritada gövdesi yok.
defined.add('mark');
pass(`harita: ${defined.size} ad tanımlı (mark dâhil)`);

// ── 2. referanslar ─────────────────────────────────────────────────────────
const refs = []; // { name, where, how }
const addRef = (name, where, how) => {
  if (name) refs.push({ name, where, how });
};

const files = fs
  .readdirSync(RD)
  .filter((f) => f.endsWith('.js') || f.endsWith('.html'))
  .sort();

for (const f of files) {
  // icons.js kendi tanım dosyası: ICON çağrısı taraması orada anlamsız
  const isHtml = f.endsWith('.html');
  const filePath = isHtml ? htmlFile : path.join(RD, f);
  if (!fs.existsSync(filePath)) continue;
  const src = fs.readFileSync(filePath, 'utf8');
  const lines = src.split(/\r?\n/);

  lines.forEach((line, i) => {
    const at = `${path.basename(filePath)}:${i + 1}`;

    // (1) statik işaretleme — her dosyada olabilir
    for (const m of line.matchAll(/data-icon="([\w-]+)"/g)) {
      addRef(m[1], at, 'data-icon');
    }

    if (f === 'icons.js') return;

    // (2) ICON()/ico()/svg() — ilk argümandaki dize sabitleri (üçlü kollar dâhil).
    // `A.icon(...)` biçimi de var (alt ajanlar, kuyruk): yalnız `ICON` aramak
    // onların tamamını kaçırıyordu.
    for (const call of line.matchAll(/(?:\bA\.)?(?:ICON|icon|ico|svg)\(\s*([^,)]{1,80})/gi)) {
      // Karşılaştırma sabiti ikon adı DEĞİLDİR: `c.mode === 'agent' ? …: 'bolt'`
      // ifadesindeki 'agent' bir mod adı. Sabitleri ayıklamadan bu yanlış pozitif
      // veriyor.
      const argExpr = call[1]
        .replace(/['"][\w-]+['"]\s*(?:===|!==|==|!=)/g, ' ')
        .replace(/(?:===|!==|==|!=)\s*['"][\w-]+['"]/g, ' ');
      for (const lit of argExpr.matchAll(/['"]([\w-]+)['"]/g)) {
        addRef(lit[1], at, 'çağrı');
      }
    }

    // (3) `icon: 'X'` nesne alanları (izin modları, plan kartları, note tipleri…)
    for (const m of line.matchAll(/\bicon:\s*['"]([\w-]+)['"]/g)) {
      addRef(m[1], at, 'alan');
    }
  });
}

// (4) TOOL_ICONS tablosu — araç adı → ikon adı (app.js)
const appSrc = fs.readFileSync(path.join(RD, 'app.js'), 'utf8');
const toolStart = appSrc.indexOf('const TOOL_ICONS = {');
if (toolStart >= 0) {
  const toolEnd = appSrc.indexOf('};', toolStart);
  const block = appSrc.slice(toolStart, toolEnd);
  for (const m of block.matchAll(/(?:'?[\w-]+'?):\s*'([\w-]+)'/g)) {
    addRef(m[1], 'app.js:TOOL_ICONS', 'tablo');
  }
}

// ── 3. iddialar ────────────────────────────────────────────────────────────
const unknown = refs.filter((r) => !defined.has(r.name));
const unknownNames = [...new Set(unknown.map((r) => r.name))];

if (unknownNames.length === 0) {
  const uniq = new Set(refs.map((r) => r.name));
  pass(`ikon adları: ${refs.length} referansın hepsi haritada (${uniq.size} ayrı ad)`);
} else {
  fail(`haritada olmayan ${unknownNames.length} ad: ${unknownNames.join(', ')}`);
  for (const u of unknown.slice(0, 40)) {
    console.log(`     ${u.name.padEnd(14)} ${u.where}  (${u.how})`);
  }
}

// Kullanılmayan adlar BİLGİ düzeyinde: araç tabloları, üçlü koşullar ve
// çalışma zamanında seçilen adlar (perm.icon, TOOL_ICONS[w]) statik taramada
// görünmez — bu yüzden "kullanılmıyor" bir silme gerekçesi DEĞİLDİR.
const used = new Set(refs.map((r) => r.name));
const unused = [...defined].filter((n) => !used.has(n)).sort();
if (unused.length) info(`hiç anılmayan ${unused.length} ad (silme gerekçesi değil): ${unused.join(', ')}`);

console.log(fails === 0 ? 'ALL ICON CLAIMS PASS' : `${fails} FAIL`);
process.exit(fails === 0 ? 0 : 1);
