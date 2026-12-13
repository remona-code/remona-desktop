#!/usr/bin/env node
// Tasarım görünüm eksenleri kapısı — `npm run check:appearance`
//
// NE ÖLÇER: iki KULLANICI TERCİHİNİN (köşe yuvarlaklığı · yoğunluk) tek
// kaynaktan yürüdüğünü ve yüzeye gerçekten bağlandığını.
//
//   A) Köşe yuvarlaklığı: --r-1..5 TEK çarpandan (--r-scale) türer; iki uç
//      kademe (sik/yuvarlak) kök değeri ezer; ince geometri tokenları
//      (--r-hair/--r-micro) çarpandan ETKİLENMEZ; pill dışı ham px yarıçap yok.
//   B) Yoğunluk: dikey ritim üç tokenla (--msg-gap · --tool-gap ·
//      --msg-pad-top) tanımlı ve üç kullanım yeri (mesaj · araç satırı ·
//      sohbet üst dolgusu) bu tokenları okuyor — sabit px kalmamış.
//   C) Bağ: iki seçici DOM'da, iki kademe listesi JS'te, dataset yazımı
//      applyAppearance'ta ve fill/wire ÇİFTİ her iki alanda da var (doldurulmayan
//      alan Ayarlar'dan çıkışta config'i SİLER — DESIGN.md).
//   D) Sözleşme temizliği: üst çubukta dikey ayraç yok (DESIGN.md: "üst çubuk
//      tek renktir ... dikey ayraç yoktur") ve giriş çağrısı iki kez yazılmıyor
//      (İlke 4) — giriş yokken hesap satırının alt metni gizli, satırın kendisi
//      (hesap menüsünün tek kapısı) duruyor.
//
// DUYARLILIK: ihlali kopya dosyaya enjekte edip kapının düştüğünü kanıtla —
//   node tools/appearance-check.mjs --css kopya.css
//   node tools/appearance-check.mjs --html kopya.html
//   node tools/appearance-check.mjs --js  kopya.js
//
// DİKKAT (2026-10-20 dersi): CSS yorumu, hemen ardından gelen kuralın
// seçicisine yapışır ve regex ayrıştırıcı o kuralı atlar. Bu yüzden yorumlar
// ÖLÇÜMDEN ÖNCE silinir.

import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const argOf = (flag) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : null;
};
const read = (p, flag) => {
  const override = argOf(flag);
  const target = override || p;
  try { return fs.readFileSync(path.isAbsolute(target) ? target : path.join(root, target), 'utf8'); }
  catch (e) { console.log('FAIL dosya okunamadı: ' + target + ' — ' + e.message); process.exit(1); }
};

const CSS_RAW = read('renderer/styles.css', '--css');
const HTML = read('renderer/index.html', '--html');
const APP = read('renderer/app.js', '--js');
// Yorumlar ölçümden önce silinir (yukarıdaki ders).
const CSS = CSS_RAW.replace(/\/\*[\s\S]*?\*\//g, '');

let pass = 0;
let fail = 0;
const ok = (label) => { pass++; console.log('PASS ' + label); };
const bad = (label, why) => { fail++; console.log('FAIL ' + label + (why ? ' — ' + why : '')); };
const check = (label, cond, why) => (cond ? ok(label) : bad(label, why));

// ── CSS yardımcıları ──────────────────────────────────────────────────────
// Bir seçicinin gövdesini (ilk eşleşen blok) döndürür.
function block(selector) {
  const i = CSS.indexOf(selector);
  if (i < 0) return null;
  const open = CSS.indexOf('{', i);
  if (open < 0) return null;
  let depth = 0;
  for (let j = open; j < CSS.length; j++) {
    if (CSS[j] === '{') depth++;
    else if (CSS[j] === '}') {
      depth--;
      if (depth === 0) return CSS.slice(open + 1, j);
    }
  }
  return null;
}
const declOf = (body, name) => {
  if (!body) return null;
  const m = new RegExp('(?:^|;|\\n)\\s*' + name.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;}]+)').exec(body);
  return m ? m[1].trim() : null;
};
const numOf = (v) => {
  const m = /^(-?[\d.]+)/.exec(String(v || ''));
  return m ? parseFloat(m[1]) : NaN;
};

console.log('— A) köşe yuvarlaklığı ekseni (--r-scale) —');
const ROOT = block(':root');
check(':root bloğu okunuyor', !!ROOT, 'kök token bloğu bulunamadı');
const rScale = numOf(declOf(ROOT, '--r-scale'));
check('--r-scale kökte tanımlı ve sayısal', Number.isFinite(rScale), String(declOf(ROOT, '--r-scale')));
check('--r-scale kök değeri 1 (dengeli)', rScale === 1, 'kök değer ' + rScale);

let allScaled = true;
for (let i = 1; i <= 5; i++) {
  const v = declOf(ROOT, '--r-' + i);
  const has = !!v && /var\(--r-scale\)/.test(v);
  if (!has) allScaled = false;
  check('--r-' + i + ' çarpanı okuyor', has, 'değer: ' + v);
}
check('beş yarıçap tokenı da çarpandan türüyor', allScaled, 'en az biri sabit px');

// İnce geometri tokenları çarpandan bağımsız kalmalı: yoksa 0.7 çarpanında
// 2px'lik ilerleme çubuğu 1.4px'e düşer ve çizgi kaybolur.
for (const t of ['--r-hair', '--r-micro']) {
  const v = declOf(ROOT, t);
  check(t + ' çarpandan bağımsız', !!v && !/var\(--r-scale\)/.test(v), 'değer: ' + v);
}

const sik = block('html[data-radius="sik"]');
const yuv = block('html[data-radius="yuvarlak"]');
const sikV = numOf(declOf(sik, '--r-scale'));
const yuvV = numOf(declOf(yuv, '--r-scale'));
check('html[data-radius="sik"] kök değeri eziyor', !!sik && Number.isFinite(sikV) && sikV < 1, 'değer: ' + sikV);
check('html[data-radius="yuvarlak"] kök değeri eziyor', !!yuv && Number.isFinite(yuvV) && yuvV > 1, 'değer: ' + yuvV);

const bareRadius = (CSS.match(/border-radius:\s*(?!999px\b)[0-9.]+px/g) || []);
check('pill dışı ham px yarıçap yok', bareRadius.length === 0, bareRadius.slice(0, 6).join(' | '));

console.log('— B) yoğunluk ekseni (dikey ritim) —');
const RHYTHM = ['--msg-gap', '--tool-gap', '--msg-pad-top'];
for (const t of RHYTHM) {
  const v = declOf(ROOT, t);
  check(t + ' kökte tanımlı', !!v && /\d+(?:\.\d+)?px/.test(v), 'değer: ' + v);
}

const msgBody = block('.msg {');
check('.msg aralığı var(--msg-gap) okuyor',
  !!msgBody && /margin:[^;]*var\(--msg-gap\)/.test(msgBody) && !/margin:[^;]*\b\d+px\b[^;]*$/.test(msgBody),
  msgBody ? msgBody.trim().slice(0, 90) : 'blok yok');

const msgsBody = block('.messages {');
check('.messages üst dolgusu var(--msg-pad-top) okuyor',
  !!msgsBody && /padding:\s*var\(--msg-pad-top\)/.test(msgsBody),
  msgsBody ? msgsBody.trim().slice(0, 90) : 'blok yok');

const toolBody = block('.tool {');
check('.tool dikey aralığı var(--tool-gap) okuyor',
  !!toolBody && /margin:\s*var\(--tool-gap\)/.test(toolBody),
  toolBody ? toolBody.trim().slice(0, 90) : 'blok yok');

for (const n of ['ferah', 'sik']) {
  const b = block('html[data-density="' + n + '"]');
  const missing = RHYTHM.filter((t) => !declOf(b, t));
  check('html[data-density="' + n + '"] üç ritim tokenını eziyor', !!b && missing.length === 0,
    missing.length ? 'eksik: ' + missing.join(', ') : 'blok yok');
}

console.log('— C) yüzey ↔ kod bağı (Ayarlar → Görünüm) —');
function selectOptions(id) {
  const i = HTML.indexOf('id="' + id + '"');
  if (i < 0) return null;
  const end = HTML.indexOf('</select>', i);
  if (end < 0) return null;
  const seg = HTML.slice(i, end);
  return (seg.match(/<option\s+value="([^"]+)"/g) || []).map((s) => /value="([^"]+)"/.exec(s)[1]);
}
const radiusOpts = selectOptions('inRadius');
const densityOpts = selectOptions('inDensity');
check('#inRadius seçicisi üç kademe taşıyor', !!radiusOpts && radiusOpts.join(',') === 'sik,dengeli,yuvarlak',
  radiusOpts ? radiusOpts.join(',') : 'seçici yok');
check('#inDensity seçicisi üç kademe taşıyor', !!densityOpts && densityOpts.join(',') === 'ferah,dengeli,sik',
  densityOpts ? densityOpts.join(',') : 'seçici yok');

check('RADIUS_STEPS üç kademeyi taşıyor', /RADIUS_STEPS\s*=\s*\[\s*'sik'\s*,\s*'dengeli'\s*,\s*'yuvarlak'\s*\]/.test(APP));
check('DENSITIES üç kademeyi taşıyor', /DENSITIES\s*=\s*\[\s*'ferah'\s*,\s*'dengeli'\s*,\s*'sik'\s*\]/.test(APP));
check('applyAppearance dataset.radius yazıyor', /dataset\.radius\s*=/.test(APP));
check('applyAppearance dataset.density yazıyor', /dataset\.density\s*=/.test(APP));

// fill/wire çifti: alan doldurulmazsa Ayarlar'dan çıkışta config silinir.
const fillFn = (APP.match(/function fillAppearance\([\s\S]*?\n  \}/) || [''])[0];
const wireFn = (APP.match(/function wireAppearance\([\s\S]*?\n  \}/) || [''])[0];
for (const [id, label] of [['#inRadius', 'köşe yuvarlaklığı'], ['#inDensity', 'yoğunluk']]) {
  check('fillAppearance ' + label + ' alanını dolduruyor', fillFn.includes("$('" + id + "')"));
  check('wireAppearance ' + label + ' alanını bağlıyor',
    wireFn.includes("$('" + id + "')") && new RegExp("if \\([a-z]\\) [a-z]\\.onchange = \\(\\) => \\{ state\\.config\\.").test(wireFn));
}
check('yeni alanlar persist yolundan geçiyor (config tümüyle yazılır)',
  /config:\s*state\.config/.test(APP), 'persist payload config taşımıyor');

console.log('— D) sözleşme temizliği —');
check('üst çubukta dikey ayraç işaretlemesi yok', !/class="tb-div"/.test(HTML));
check('.tb-div CSS kuralı yok', !/\.tb-div\s*\{/.test(CSS));
const subHide = /\.side-account:not\(\.signed-in\)\s+#saSub\s*\{[^}]*display:\s*none/.test(CSS);
check('giriş yokken hesap satırı alt metni gizli (çift çağrı yok)', subHide);

console.log('');
const total = pass + fail;
if (fail === 0) {
  console.log('PASS — ' + pass + '/' + total + ' iddia · görünüm eksenleri (köşe yuvarlaklığı + yoğunluk) tek kaynaktan yürüyor');
  process.exit(0);
}
console.log('FAIL — ' + pass + '/' + total + ' geçti · ' + fail + ' kırmızı');
process.exit(1);
