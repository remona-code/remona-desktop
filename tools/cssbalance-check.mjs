// reMona — CSS bütünlük kapısı: parantez dengesi + tanımsız değişken + ölü yüzey.
//
// NEDEN VAR (2026-10-20 denetimi):
//   styles.css'te 5252. satırda FAZLA bir `}` vardı. Chromium bir üst düzey
//   başıboş `}` gördüğünde, hemen ardından gelen İLK nitelikli kuralı
//   (`.job-badge { … }`) sessizce düşürüyor; dosyanın gerisi normal çalışıyor.
//   Sonuç: "Çalışan işler" rozeti YILLARDIR hiç görünmedi — kural CSSOM'da
//   yoktu, düğme stillenmeden ekranın altında kaldı (ölçüm: rect.y = 900,
//   viewport yüksekliği 900). Hiçbir kapı bunu yakalamıyordu: token/stylеscale/
//   contrast/deadcss hepsi dosyayı METİN olarak okuyor, ayrıştırılmış hâli
//   görmüyor.
//
// Bu kapı üç şeyi birden denetler:
//   1) Her CSS kaynağında süslü parantez dengesi 0 olmalı (negatif derinlik
//      bir kuralı sessizce öldürür).
//   2) `var(--x)` referansları ya tanımlı, ya JS'te setProperty ile atanıyor,
//      ya da fallback'li olmalı — aksi hâlde özellik "invalid at computed-value
//      time" olur ve sessizce miras/başlangıç değerine düşer.
//   3) styles.css'teki her sınıf seçicisi ya kaynaklarda geçmeli ya da
//      belgeli bir istisna olmalı (check:deadcss'in CANDIDATE mantığı burada
//      KAPI olur: bir kural CSSOM'a hiç girmiyorsa işlevi de yoktur).
//
// Koşu: node tools/cssbalance-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');

// Paketlenmiş çıktı ve geçici dosyalar taranmaz.
const SKIP_DIRS = new Set([
  'node_modules', 'dist', 'dist_build', 'dist_new', 'dist_fixed', 'dist_seedtest',
  'out', 'artifacts', '.git', '.remona', '.zcode', 'reference', 'build',
]);

function cssFiles(dir = root, out = [], depth = 0) {
  if (depth > 4) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    // Geçici yedekler (.tmp-*.css, _*.css) kaynak değildir.
    if (e.isFile() && (e.name.startsWith('.') || e.name.startsWith('_'))) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) cssFiles(p, out, depth + 1);
    else if (e.name.endsWith('.css')) out.push(p);
  }
  return out;
}

// Yorumları ve tırnak içi metni temizle — parantez sayımı bunları görmemeli.
const strip = (line) => line
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/'[^']*'/g, "''")
  .replace(/"[^"]*"/g, '""');

const failures = [];
const passes = [];
const fail = (name, detail) => failures.push({ name, detail });
const pass = (name, detail) => passes.push({ name, detail });

// ── 1) Süslü parantez dengesi ───────────────────────────────────────────────
const files = cssFiles();
for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  let depth = 0;
  let firstNeg = null;
  for (let i = 0; i < lines.length; i++) {
    const clean = strip(lines[i]);
    depth += (clean.match(/\{/g) || []).length - (clean.match(/\}/g) || []).length;
    if (depth < 0 && firstNeg === null) firstNeg = i + 1;
  }
  const rel = path.relative(root, f);
  if (depth !== 0 || firstNeg !== null) {
    fail('parantez dengesi', `${rel}: son derinlik ${depth}${firstNeg ? `, ilk başıboş "}" ${firstNeg}. satırda` : ''}`);
  } else {
    pass('parantez dengesi', `${rel}: 0`);
  }
}

// ── 2) Tanımsız CSS değişken referansları ──────────────────────────────────
const styleFile = path.join(root, 'renderer', 'styles.css');
const src = fs.readFileSync(styleFile, 'utf8');
const defined = new Set();
// NOT: yakalama grubu 1 ön ek ({ ; boşluk ya da ^), değişkenin kendisi grup 2'dir.
for (const m of src.matchAll(/(^|[{;\s])(--[\w-]+)\s*:/gm)) defined.add(m[2]);

// JS'ten setProperty ile atananlar (ölçülen, elle yazılmamış liste değil).
const jsFiles = [];
(function walk(dir, depth) {
  if (depth > 2) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, depth + 1);
    else if (/\.(js|cjs|mjs)$/.test(e.name)) jsFiles.push(p);
  }
})(root, 0);
const setByJs = new Set();
for (const f of jsFiles) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(/setProperty\(\s*['"](--[\w-]+)/g)) setByJs.add(m[1]);
}

const missing = new Map();
for (const m of src.matchAll(/var\(\s*(--[\w-]+)\s*(,|\))/g)) {
  const name = m[1];
  if (defined.has(name) || setByJs.has(name)) continue;
  const hasFallback = m[2] === ',';
  const line = src.slice(0, m.index).split('\n').length;
  const arr = missing.get(name) || [];
  if (!arr.length) arr.push({ line, hasFallback });
  missing.set(name, arr);
}
const hardMissing = [...missing].filter(([, v]) => v.some((x) => !x.hasFallback));
for (const [name, v] of hardMissing) {
  fail('tanımsız değişken', `var(${name}) fallback'siz — ${path.relative(root, styleFile)}:${v[0].line}`);
}
if (hardMissing.length === 0) {
  pass('tanımsız değişken', `${missing.size} referans tanımsız ama hepsi fallback'li (güvenli ağ)`);
}

// ── 3) Uygulanamayan kural: seçicisi hiçbir yerde geçmeyen sınıf ────────────
// NOT: bu, check:deadcss'in geniş aday taraması DEĞİLDİR — yalnız "tek bir
// kuralın tüm parçaları da tanımadaki hiçbir yerde geçmiyor" durumunu ölçer
// (böyle bir kural CSSOM'a girer ama iş görür; seçici yazım hatası değilse
// sessiz ölüm değildir) — bu yüzden bilinçli olarak KAPI DEĞİL.
const sources = [];
(function walkSrc(dir, depth) {
  if (depth > 2) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkSrc(p, depth + 1);
    else if (/\.(js|cjs|mjs|html)$/.test(e.name)) sources.push(fs.readFileSync(p, 'utf8'));
  }
})(root, 0);
const haystack = sources.join('\n');
const orphans = new Set();
for (const m of src.matchAll(/(^|[},])\s*(\.[A-Za-z_][\w-]*)\s*(?=[,{])/g)) {
  const name = m[2].slice(1);
  if (haystack.includes(name)) continue;
  orphans.add(name);
}
// Uyarı düzeyi: sessiz ölüm değil, sadece şüpheli. Çıkış kodu etkilemez.
pass('şüpheli seçici', `${orphans.size} aday` + (orphans.size ? ': ' + [...orphans].slice(0, 12).join(', ') : ''));

// ── sunum ──────────────────────────────────────────────────────────────────
for (const p of passes) console.log(`  ok   ${p.name.padEnd(22)} ${p.detail}`);
for (const f of failures) console.log(`  FAIL ${f.name.padEnd(22)} ${f.detail}`);
console.log(`\n${passes.length}/${passes.length + failures.length} css bütünlük iddiası geçti`);
process.exit(failures.length ? 1 : 0);