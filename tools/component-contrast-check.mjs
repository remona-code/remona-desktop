// reMona — bileşen-çifti kontrast kapısı.
//
// NEDEN AYRI BİR KAPI: tools/contrast-check.mjs yalnız METİN TOKENLARINI
// (--text/--muted/--dim/--subtle, --link/--accent-fg/…) yüzeylere karşı ölçer.
// Bir bileşenin KENDİ dolgusu üzerindeki metnini görmez. F3 vakası tam buydu:
// `.btn-oauth` `--accent` dolgu + `#fff` metin = **2.77:1** (AA 4.5) ve kapı
// PASS diyordu — çünkü ölçtüğü hiçbir çift o kombinasyon değildi.
//
// İddialar (iki tema için de):
//   1) VURGU CTA: `--accent-soft` zemin + `--accent-fg` metin, CTA'nın
//      binebileceği üç yüzeyde de ≥4.5:1.
//   2) KOD SÖZDİZİMİ: `--tk-*` katmanları `--bg-code` üzerinde ≥4.5:1.
//      Yorum (`--tk-com`) da METİNDİR: "süs" sayılıp AA'dan muaf tutulmaz.
//   3) SATIR NUMARASI: `--dim` `--bg-code` üzerinde ≥4.5:1.
//
// Yeni bir bileşen rengi eklerken buraya bir satır ekle; ölçülmeyen renk
// sessizce okunamaz hâle gelir.
//
// Koşu: node tools/component-contrast-check.mjs → ihlalde çıkış 1.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'renderer', 'styles.css');
const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);

const lightStart = lines.findIndex((l) => /html\[data-theme="light"\]\s*\{/.test(l));
if (lightStart < 0) { console.log('FAIL tema bloğu bulunamadı (html[data-theme="light"])'); process.exit(1); }

// Açık tema yalnız SAPAN tokenları override eder: bulunamazsa :root'a düş.
function token(name, theme) {
  const search = (from, to) => {
    const re = new RegExp('^\\s*' + name.replace(/-/g, '\\-') + ':\\s*([^;]+);');
    let v = null;
    for (let i = from; i < to; i++) { const m = re.exec(lines[i]); if (m) v = m[1].trim(); }
    return v;
  };
  if (theme === 'dark') return search(0, lightStart);
  return search(lightStart, lines.length) || search(0, lightStart);
}
function parse(v, theme, depth = 0) {
  if (!v || depth > 6) return null;
  v = v.trim();
  // yalın var(--x): token değerine in
  const vm = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v);
  if (vm) return parse(token(vm[1], theme), theme, depth + 1);
  // color-mix(in srgb, <renk> P%, transparent): alfa kanalı P/100'dür
  // (rgba(<renk>, P/100) ile birebir aynı sonuç — srgb karışımı premultipli)
  const cm = /^color-mix\(\s*in srgb\s*,\s*(.+?)\s+([\d.]+)%\s*,\s*transparent\s*\)$/i.exec(v);
  if (cm) {
    const b = parse(cm[1], theme, depth + 1);
    return b ? [b[0], b[1], b[2], +cm[2] / 100] : null;
  }
  const h = /#([0-9a-f]{6})\b/i.exec(v);
  if (h) { const n = parseInt(h[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1]; }
  const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/i.exec(v);
  if (!m) return null;
  return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
}
const color = (n, t) => parse(token(n, t), t);
const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = (c) => {
  const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
};
const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
const AA = 4.5;

// [etiket, metin tokenı, alfalı zemin katmanı | null, altındaki yüzey]
const CASES = [
  ['vurgu CTA @bg-menu', '--accent-fg', '--accent-soft', '--bg-menu'],
  ['vurgu CTA @bg-2', '--accent-fg', '--accent-soft', '--bg-2'],
  ['vurgu CTA @bg-3', '--accent-fg', '--accent-soft', '--bg-3'],
  ['kod: anahtar sözcük', '--tk-kw', null, '--bg-code'],
  ['kod: dize', '--tk-str', null, '--bg-code'],
  ['kod: sayı', '--tk-num', null, '--bg-code'],
  ['kod: yorum', '--tk-com', null, '--bg-code'],
  ['kod: gövde metni', '--code-fg', null, '--bg-code'],
  ['kod: satır numarası', '--dim', null, '--bg-code'],
  // ── yan panel + tarayıcı kromu (2026-10-20) ─────────────────────────────
  // Bu yüzeyler kendi tokenlarını kullanır ama hiçbir kapıda ölçülmüyordu:
  // tarayıcı durum satırı, panel başlığı, pasif sekme etiketi ve geliştirici
  // çekmecesinin sekme düğmeleri hep `--dim`/`--muted` üzerinde yaşar.
  ['panel durum satırı @bg-2', '--dim', null, '--bg-2'],
  ['panel başlığı @bg-2', '--muted', null, '--bg-2'],
  ['pasif sekme etiketi @bg-2', '--dim', null, '--bg-2'],
  ['çekmece sekmesi @bg-3', '--dim', null, '--bg-3'],
  ['konsol gövdesi @bg-code', '--code-fg', null, '--bg-code'],
];

console.log('— renderer/styles.css bileşen-çifti kontrastı (WCAG AA) —');
let bad = 0;
for (const theme of ['dark', 'light']) {
  for (const [label, fgName, layerName, baseName] of CASES) {
    const fg = color(fgName, theme);
    const base = color(baseName, theme);
    const layer = layerName ? color(layerName, theme) : null;
    if (!fg || !base || (layerName && !layer)) {
      console.log(`FAIL ${theme} ${label} — token okunamadı (${[fgName, baseName, layerName].filter(Boolean).join(', ')})`);
      bad++;
      continue;
    }
    const bg = layer ? over(layer, base) : base;
    const solid = fg[3] < 1 ? over(fg, bg) : fg;
    const r = ratio(solid, bg);
    const ok = r >= AA;
    if (!ok) bad++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${theme.padEnd(5)} ${label.padEnd(20)} ${fgName} = ${r.toFixed(2)}:1`);
  }
}

if (!bad) console.log(`BİLEŞEN KONTRAST TAM — ${CASES.length * 2} çiftin hepsi ≥${AA}:1`);

// ── metin DIŞI kontrast (WCAG 1.4.11): eşik 3:1 ─────────────────────────────
// Bir form kontrolü işaretsizken kendini YALNIZ çerçevesiyle anlatır; o çerçeve
// --border-2 (≈1.5:1) ile çizildiğinde kontrol görünmez olur. İşaretli durumun
// dolu vurgusu da zeminden ayrılmalı, glif de dolgudan.
const NON_TEXT = [
  ['kontrol sınırı @bg', '--border-control', '--bg'],
  ['kontrol sınırı @bg-2', '--border-control', '--bg-2'],
  ['kontrol sınırı @bg-3', '--border-control', '--bg-3'],
  // Girdi kutuları --bg-input üzerinde durur; ölçülen çift bu olmalı.
  ['kontrol sınırı @bg-input', '--border-control', '--bg-input'],
  ['işaretli dolgu @bg-2', '--accent-solid', '--bg-2'],
  ['glif @dolu vurgu', '--on-accent', '--accent-solid'],
  // Odak halkası bir görsel göstergedir (WCAG 2.4.11): odaklı durumu odaksız
  // durumdan ayırt ettirebilmesi için 3:1 ister. Halka alfalı olduğundan
  // altındaki yüzeyle karıştırılır — ölçüm ondan sonra yapılır.
  ['odak halkası @bg', '--ring', '--bg'],
  ['odak halkası @bg-2', '--ring', '--bg-2'],
  ['odak halkası @bg-3', '--ring', '--bg-3'],
];
const NT = 3;
console.log('\n— metin dışı (1.4.11) —');
let badNT = 0;
for (const theme of ['dark', 'light']) {
  for (const [label, fgName, baseName] of NON_TEXT) {
    const fg = color(fgName, theme);
    const base = color(baseName, theme);
    if (!fg || !base) {
      console.log(`FAIL ${theme} ${label} — token okunamadı`);
      badNT++;
      continue;
    }
    const c = fg[3] < 1 ? over(fg, base) : fg;
    const r = ratio(c, base);
    const ok = r >= NT;
    if (!ok) badNT++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${theme.padEnd(5)} ${label.padEnd(22)} = ${r.toFixed(2)}:1`);
  }
}
if (!badNT) console.log(`METİN DIŞI TAM — ${NON_TEXT.length * 2} çiftin hepsi ≥${NT}:1`);
else console.log(`BAŞARISIZ — ${badNT} metin dışı çift ${NT}:1 altında`);

// ── KULLANIM NÖBETİ: girdi sınırı --border-2'ye geri dönerse ─────────────────
// Token ölçümü tek başına yetmez: doğru token doğru YERDE kullanılmalı. Bir
// girdi kutusunun çerçevesi --border-2'ye dönerse oran 1.5:1'e düşer ama token
// ölçümü yine PASS verir (tokenın değeri değişmedi). Bu tarama o boşluğu kapatır:
// kontrolü tanımlayan sınır yalnız --border-control olabilir.
const CONTROL_SEL = /(^|[\s,>])(input|textarea|select)\b|#askInput|\.text-input|\.composer-box|\.model-select|\.mm-level-in|\.ms-add-input|\.num-inline|(-|\.)(att|rc|mkt|skl|bp)-?(search|filter|find-input|addr|device|size-in)\b|\.gt-new-input|\.btw-input/;
const regress = [];
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (!/border(-top|-right|-bottom|-left)?\s*:/.test(l)) continue;
  if (!/var\(--border-2\)/.test(l)) continue;
  let sel = null;
  for (let k = i; k >= 0 && k > i - 16; k--) {
    if (/\{\s*$/.test(lines[k]) && !/:\s/.test(lines[k])) { sel = lines[k].trim().replace(/\s*\{$/, ''); break; }
  }
  if (sel && CONTROL_SEL.test(sel)) regress.push(`${i + 1}  «${sel}»`);
}
console.log('\n— girdi sınırı nöbeti —');
if (regress.length) {
  console.log(`FAIL girdi çerçevesi --border-2 (≈1.5:1) — ${regress.length} yer`);
  regress.slice(0, 10).forEach((v) => console.log('   ' + v));
  badNT += regress.length;
} else {
  console.log('PASS girdi sınırları --border-control (≥3:1) — nöbet temiz');
}

bad += badNT;
if (bad) process.exit(1);
console.log('\nBİLEŞEN KONTRAST TAM — metin ve metin dışı bütün çiftler eşiğin üstünde');
process.exit(0);
