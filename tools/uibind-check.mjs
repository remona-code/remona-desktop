// reMona — arayüz bağlama kapısı (check:uibind).
//
// NEDEN VAR: tasarım kapıları *görünüşü* ölçer (token, kontrast, ölçek).
// Hiçbiri "bu düğme bir şey yapıyor mu" sorusunu sormaz. Sonuç: iki yönlü
// sessiz arıza birikebiliyor —
//
//   (A) ÖLÜ YÜZEY: DOM'da bir kontrol var, hiçbir kod onu okumuyor.
//       Kullanıcı tıklar, hiçbir şey olmaz (Ayarlar → Dil, Tarayıcı paneli…).
//   (B) HAYALET HEDEF: JS `#id`'ye yazıyor, DOM'da o element hiç yok.
//       Kod çalışır, kimse görmez (görsel üretimi durum satırı, eski durum
//       çubuğu, terminal seçim bloğu).
//
// (B) daha sinsi: `if (el)` koruması yüzünden ne hata verir ne test düşer.
//
// BAĞLI SAYILMA ÖLÇÜTLERİ (A yönü) — biri yeter:
//   1. kimlik JS'te geçiyor (`#x`, `'x'`, `"x"`)
//   2. taşıdığı `data-*` için JS'te genel seçici var (`[data-cap]`, `[data-bpc=`)
//   3. sınıfı JS'te seçici olarak geçiyor (`.ob-job`)
//   4. atasındaki (≤3 seviye) kimlik/sınıf JS'te bağlı — delege edilmiş tıklama
//
// İSTİSNA: JS'in kendi ürettiği kimlikler (B yönünde) `id="x"` şablonundan ya
// da `.id = 'x'` atamasından toplanır; onlar DOM'da olmak zorunda değil.
//
// Koşu: node tools/uibind-check.mjs → ihlalde çıkış 1.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const RD = path.join(root, 'renderer');

const jsFiles = fs.readdirSync(RD).filter((f) => f.endsWith('.js'));
const blob = jsFiles.map((f) => fs.readFileSync(path.join(RD, f), 'utf8')).join('\n');
// `--html <yol>`: duyarlılık testi için başka bir işaretleme dosyası verilebilir
// (kapının kendisi kendi kopyasını denetleyebilsin — yoksa "hep PASS" bir kapı
// ile "hiçbir şeyi yakalamayan" kapı ayırt edilemez).
const htmlArgIdx = process.argv.indexOf('--html');
const htmlPath = htmlArgIdx > 0 && process.argv[htmlArgIdx + 1]
  ? path.resolve(process.argv[htmlArgIdx + 1])
  : path.join(RD, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

const CONTROL = new Set(['button', 'input', 'select', 'textarea']);
const VOID = new Set(['br', 'img', 'hr', 'meta', 'link', 'source', 'area', 'base', 'col', 'embed', 'param', 'track', 'wbr']);

// ── index.html'i ata yığınıyla tara (bağımlılık yok) ────────────────────────
const controls = [];
const stack = [];
const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>/g;
let m;
while ((m = tagRe.exec(html))) {
  const closing = m[1] === '/';
  const tag = m[2].toLowerCase();
  const attrsRaw = m[3];
  const selfClose = m[4] === '/';
  if (closing) {
    // eşleşen en yakın açılışı düşür
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].tag === tag) { stack.length = i; break; }
    }
    continue;
  }
  const attrs = {};
  for (const a of attrsRaw.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    attrs[a[1].toLowerCase()] = a[3] !== undefined ? a[3] : (a[4] !== undefined ? a[4] : (a[5] !== undefined ? a[5] : ''));
  }
  const line = html.slice(0, m.index).split('\n').length;
  const chain = stack.map((s) => s.attrs);
  if (CONTROL.has(tag)) controls.push({ tag, attrs, line, chain });
  if (!VOID.has(tag) && !selfClose) stack.push({ tag, attrs });
}

// ── JS tarafı indeksleri ───────────────────────────────────────────────────
const created = new Set();
for (const r of [/\bid="([A-Za-z0-9_-]+)"/g, /\bid='([A-Za-z0-9_-]+)'/g, /\.id\s*=\s*['"]([A-Za-z0-9_-]+)['"]/g]) {
  for (const x of blob.matchAll(r)) created.add(x[1]);
}
const selIds = new Map(); // #id → ilk geçtiği yer
jsFiles.forEach((f) => {
  fs.readFileSync(path.join(RD, f), 'utf8').split(/\r?\n/).forEach((line, i) => {
    for (const x of line.matchAll(/['"`]#([A-Za-z0-9_-]+)/g)) {
      // '#'+hex renk sabiti seçici değildir ('#fff', '#7dd3fc', …)
      if (/^[0-9a-fA-F]{3,8}$/.test(x[1])) continue;
      if (!selIds.has(x[1])) selIds.set(x[1], f + ':' + (i + 1));
    }
  });
});
const dataSel = new Set([...blob.matchAll(/\[data-([a-z0-9-]+)/g)].map((x) => x[1]));

function boundByAttrs(attrs) {
  const id = attrs.id;
  if (id && (selIds.has(id) || blob.includes("'" + id + "'") || blob.includes('"' + id + '"'))) return 'id';
  for (const k of Object.keys(attrs)) {
    if (k.startsWith('data-') && dataSel.has(k.slice(5))) return 'data:' + k;
  }
  const cls = (attrs.class || '').split(/\s+/).filter(Boolean);
  for (const c of cls) if (blob.includes('.' + c)) return 'class:.' + c;
  return null;
}

// ── A yönü: ölü kontrol ────────────────────────────────────────────────────
const inert = [];
for (const c of controls) {
  if (c.attrs.type === 'hidden') continue;
  let why = boundByAttrs(c.attrs);
  if (!why) {
    for (let d = c.chain.length - 1, k = 0; d >= 0 && k < 3; d--, k++) {
      why = boundByAttrs(c.chain[d]);
      if (why) { why = 'ata(' + why + ')'; break; }
    }
  }
  if (!why) inert.push(c);
}

// ── B yönü: hayalet hedef ──────────────────────────────────────────────────
const domIds = new Set([...html.matchAll(/\sid="([A-Za-z0-9_-]+)"/g)].map((x) => x[1]));
const ghost = [...selIds.keys()].filter((id) => !domIds.has(id) && !created.has(id));

// ── rapor ─────────────────────────────────────────────────────────────────
const tagOf = (c) => '<' + c.tag + (c.attrs.id ? ' #' + c.attrs.id : '') + '>';
let fail = 0;

if (inert.length) {
  fail += inert.length;
  console.log('FAIL ölü yüzey: ' + inert.length + ' kontrol hiçbir koda bağlı değil');
  for (const c of inert.slice(0, 40)) {
    const label = (c.attrs['aria-label'] || c.attrs.title || '').slice(0, 70);
    console.log('   ' + String(c.line).padStart(5) + '  ' + tagOf(c).padEnd(30) + ' ' + label);
  }
  if (inert.length > 40) console.log('   … +' + (inert.length - 40));
} else {
  console.log('PASS ölü yüzey: ' + controls.length + ' kontrolün hepsi bağlı');
}

if (ghost.length) {
  fail += ghost.length;
  console.log('FAIL hayalet hedef: ' + ghost.length + ' kimlik JS\'te seçiliyor ama DOM\'da yok');
  for (const id of ghost.slice(0, 40)) console.log('   #' + id.padEnd(26) + selIds.get(id));
  if (ghost.length > 40) console.log('   … +' + (ghost.length - 40));
} else {
  console.log('PASS hayalet hedef: JS\'in yazdığı ' + selIds.size + ' kimliğin hepsi DOM\'da ya da JS üretimi');
}

console.log(fail ? '\nBAĞLAMA EKSİK — ' + fail + ' ihlal' : '\nBAĞLAMA TAM — iki yön de temiz');
process.exit(fail ? 1 : 0);
