// reMona — tasarım sözleşmesi kapısı (Dal A / TASARIM-PLANI-2026-10-17.md).
//
// İki iddia:
//   1) YAZI ÖLÇEĞİ — font-size px beyanları DESIGN.md'deki ölçek kümesine
//      uymak zorunda (fraksiyonel buyruklar yakın ölçek adımına yuvarlanır).
//   2) İLKE 3 (tek ikon sistemi) — renderer kaynaklarında ham ✓/✗/≈ simgesi
//      METİN olarak geçmez; durum işaretleri icons.js'ten gelir. Yorum
//      satırları sayılmaz.
//
// Koşu: node tools/stylescale-check.mjs → ihlal varsa listeler ve çıkış 1 verir.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const renderer = path.join(root, 'renderer');

// Yazı ölçeği (px) — bkz. DESIGN.md "Ölçüler".
const SCALE = new Set(['10.5', '11', '11.5', '12', '12.5', '13', '13.5', '14.2', '16', '22']);
// Ölçek dışında izinli istisnalar: hero/tekil yazı boyutları (marka, açılış
// çizimi, ayarlar sayfa başlığı) — DESIGN.md "Ölçüler" bölümünde belgeli.
const FONT_EXCEPTIONS = new Set(['26', '30', '34']);

// Ham metin simgeleri (İlke 3): durum işaretleri ikonla verilir.
const BAD = ['\u2713', '\u2717', '\u2248']; // ✓ ✗ ≈

const violations = [];
const fontOff = [];

// ── yardımcılar ──────────────────────────────────────────────────────────────
function stripComments(text, kind) {
  // Çok satırlı /* */ ve satır //
  if (kind === 'css') {
    return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  }
  if (kind === 'html') {
    return text.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  }
  // js: blok yorumları at, satır yorumlarını at ("//" tırnak içindeyse koru).
  let out = '';
  for (const line of text.split('\n')) {
    let cut = line.length;
    let inQ = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (inQ) {
        if (c === inQ) inQ = '';
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { inQ = c; continue; }
      if (c === '/' && line[i + 1] === '/') { cut = i; break; }
      if (c === '/' && line[i + 1] === '*') { cut = i; break; }
    }
    out += line.slice(0, cut) + '\n';
  }
  return out;
}

function push(arr, file, line, note) {
  arr.push(file + ':' + line + ' — ' + note);
}

// ── 1) font-size ölçeği ──────────────────────────────────────────────────────
const fontTargets = [
  { name: 'styles.css', kind: 'css' },
  ...fs.readdirSync(renderer).filter((f) => f.endsWith('.js')).map((f) => ({ name: f, kind: 'js' })),
  { name: 'index.html', kind: 'html' },
];

for (const t of fontTargets) {
  const file = path.join(renderer, t.name);
  const raw = fs.readFileSync(file, 'utf8');
  const lines = stripComments(raw, t.kind).split('\n');
  const re = /font-size:\s*([\d.]+)(px|rem|em|%)/g;
  lines.forEach((l, i) => {
    let m;
    while ((m = re.exec(l)) !== null) {
      if (m[2] === 'px') {
        const v = m[1];
        if (!SCALE.has(v) && !FONT_EXCEPTIONS.has(v)) {
          push(fontOff, t.name, i + 1, 'font-size: ' + v + 'px ölçek dışı'); 
        }
      }
      // rem/em/% geçer (kök ölçek / göreli boyut)
    }
  });
}

// ── 2) İlke 3: ham simge metni ───────────────────────────────────────────────
for (const t of fontTargets) {
  const file = path.join(renderer, t.name);
  const raw = fs.readFileSync(file, 'utf8');
  // CSS dosyası simgeler taramasına girmez; html ve js girer.
  if (t.kind === 'css') continue;
  const lines = stripComments(raw, t.kind).split('\n');
  lines.forEach((l, i) => {
    for (const s of BAD) {
      if (l.includes(s)) {
        push(violations, t.name, i + 1, 'ham simge metinde (U+' + s.codePointAt(0).toString(16).toUpperCase() + ')');
      }
    }
  });
  // content:'✓' benzeri CSS iffede: styles.css ayrı kontrol edilir.
}

// styles.css content beyanında simge (ikon metinle çizme yasak):
{
  const file = path.join(renderer, 'styles.css');
  const raw = fs.readFileSync(file, 'utf8');
  const lines = stripComments(raw, 'css').split('\n');
  lines.forEach((l, i) => {
    const m = /content:\s*["'][^"']*[\u2713\u2717\u2248]/.exec(l);
    if (m) push(violations, 'styles.css', i + 1, 'css content ham simge');
  });
}

// ── sunum ───────────────────────────────────────────────────────────────────
if (fontOff.length) {
  console.log('font-size ölçek dışı beyan: ' + fontOff.length);
  for (const v of fontOff) console.log('  ' + v);
} else {
  console.log('font-size ölçek: TAM (bütün beyanlar ölçek kümesinde)');
}
if (violations.length) {
  console.log('ham simge ihlali: ' + violations.length);
  for (const v of violations) console.log('  ' + v);
} else {
  console.log('ham simge: TAM (İlke 3 sağlanıyor)');
}
process.exit(fontOff.length || violations.length ? 1 : 0);
