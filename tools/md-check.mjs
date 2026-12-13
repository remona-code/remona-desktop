// check:md — renderer/markdown.js'in sözleşmesini gerçekten çalıştırarak ölçer.
// Modül DOM'suz yazılmıştır (yalnız `window`'a yazar), bu yüzden Node'da bir
// `window` taklidi verilip doğrudan çağrılabilir.
//
// İki iş vardır:
//   1) Mevcut satır içi davranış kalın/kod/bağlantı/atıf bozulmadı mı?
//   2) ::remona-file-citation yönergesi dosya çipine dönüşüyor mu?
//      (2) çapraz katman bir sözleşmedir: kurulumla gelen beceriler (xlsx,
//      docx, pdf, rapor üretimi) bu yöngeyi modele öğretir. Üretim (seed)
//      hangi yazımı üretiyorsa renderer O yazımı tanımak zorunda — iki taraf
//      ayrı ayrı doğru görünüp birbirini tanımazsa yönerge ekranda ham metin
//      olarak görünür ve kimse fark etmez.)
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { pass++; return; }
  fail++;
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

// ── markdown.js'i yükle ──────────────────────────────────────────────────────
const win = {};
global.window = win;
// eslint-disable-next-line no-new-func
new Function('window', read('renderer/markdown.js'))(win);
const md = win.RemonaMarkdown;
check('RemonaMarkdown yükleniyor', !!(md && typeof md.render === 'function'));
if (!(md && typeof md.render === 'function')) {
  for (const f of failures) console.log('FAIL ' + f);
  console.log(`\n${pass}/${pass + fail} denetim geçti`);
  process.exit(1);
}

const html = (s) => {
  try { return md.render(s); } catch (e) { return 'HATA: ' + (e && e.message); }
};

// ── 1. mevcut satır içi davranış ─────────────────────────────────────────────
const base = [
  ['kalın', '**kalın**', /<strong>kalın<\/strong>/],
  ['satır içi kod', '`kod`', /<code class="inline">kod<\/code>/],
  ['http bağlantısı', 'bkz https://ornek.com/a', /<a href="https:\/\/ornek\.com\/a">/],
  ['dosya bağlantısı', '[x](file:///C:/tmp/a.xlsx)', /data-open-file="C:\/tmp\/a\.xlsx"/],
  ['sohbet bağlantısı', '[x](conversation://abc)', /class="md-chat-link"/],
  ['yan hızlı', '~~sil~~', /<del>sil<\/del>/],
];
for (const [name, input, re] of base) check('satır içi: ' + name, re.test(html(input)), html(input));

// ── 2. ::remona-file-citation yönergesi ──────────────────────────────────────
const ENT = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const decode = (s) => String(s).replace(/&amp;|&lt;|&gt;|&quot;|&#39;/g, (m) => ENT[m]);
// ÖNEMLİ: ham HTML'den özniteliği çıkar, SONRA çöz. Tersi yanlıştır —
// çözülmüş değer içindeki ham `"` tırnaklı özniteliği böler ve yol "kırpılır".
function attrOf(h, name) {
  const m = String(h).match(new RegExp(name + '="([^"]*)"'));
  return m ? decode(m[1]) : null;
}

const directive = [
  ['yönerge etiketi', '::remona-file-citation{path="/a/b/rapor.docx" purpose="output"}', />rapor\.docx</],
  ['yönerge amacı', '::remona-file-citation{path="/a/b/x.pdf" purpose="output"}', /title="x\.pdf — ürettiği dosya"/],
  ['yönerge satır', '::remona-file-citation{path="/a/b/c.py#L42"}', /data-line="42"/],
  ['yönerge kod içinde değişmez', '`::remona-file-citation{path="/a/b"}`', /<code class="inline">::remona-file-citation/],
  ['yönerge kod bloğunda değişmez', '```\n::remona-file-citation{path="/a/b"}\n```', /<pre><code>::remona-file-citation/],
  ['yolsu yönerge çipe dönmez', '::remona-file-citation{purpose="output"}', /^(?!.*md-filecite)/],
];
for (const [name, input, re] of directive) check('yönerge: ' + name, re.test(html(input)), html(input));

// Büyük/küçük harf yazımlarının İKİSİ de tanınmalı: üretim kanonik olarak
// küçük harf yazar ama beceri metinlerinde karışık yazım geçebilir.
check('yönerge: reMona- yazımı da tanınıyor',
  /md-filecite/.test(html('::reMona-file-citation{path="/a/b/x.docx"}')),
  html('::reMona-file-citation{path="/a/b/x.docx"}'));

// Yol gidiş-dönüşü: yayımlanan öznitelik çözülünce modelin yazdığı yola
// BİREBİR eşit olmalı (ters kaçış, satır ayracı, tırnaklı tırnak, boşluk).
const roundTrips = [
  ['düz yol', '::remona-file-citation{path="C:\\out\\rapor.xlsx" purpose="output"}', 'C:\\out\\rapor.xlsx'],
  ['kaynak dosya', '::remona-file-citation{path="/a/b/girdi.csv" purpose="input"}', '/a/b/girdi.csv'],
  ['tırnak içeren yol', `::remona-file-citation{path='/a/b/"x".md'}`, '/a/b/"x".md'],
  ['satırlı yol', '::remona-file-citation{path="/a/b/c.py#L42"}', '/a/b/c.py'],
  ['boşluklu yol', '::remona-file-citation{path="/a/b/rapor satiri.docx"}', '/a/b/rapor satiri.docx'],
];
for (const [name, input, want] of roundTrips) {
  const got = attrOf(html(input), 'data-open-file');
  check('gidiş-dönüş: ' + name, got === want, `istenen ${want} · gelen ${got}`);
}

// ── 3. çapraz katman: seed'in ürettiği yazım renderer'ın tanıdığı yazım mı ──
const seedDir = path.join(ROOT, 'seed');
if (fs.existsSync(path.join(seedDir, 'seed.json'))) {
  const spellings = new Map();
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      let t = '';
      try { t = fs.readFileSync(p, 'latin1'); } catch { continue; }
      for (const m of t.match(/::[A-Za-z-]*file-citation/g) || []) {
        spellings.set(m, (spellings.get(m) || 0) + 1);
      }
    }
  };
  walk(seedDir);
  const unknown = [...spellings.keys()].filter((s) => !/^::remona-file-citation$/i.test(s));
  check('seed bir dosya yönergesi üretiyor', spellings.size > 0, [...spellings].map(([k, v]) => `${k}×${v}`).join(', '));
  check('seed YALNIZCA renderer\'ın tanıdığı yazımı üretiyor', unknown.length === 0, unknown.join(', ') || 'tamam');
  // Sınama dolu: tanınan yazımdan biri gerçekten çipe dönüşüyor mu?
  if (spellings.size) {
    const one = [...spellings.keys()][0];
    check('seed yazımı gerçekten çipe dönüşüyor', /md-filecite/.test(html(`${one}{path="/a/b/x.docx"}`)), one);
  }
} else {
  check('seed/ yok — çapraz katman denetimi atlandı', true);
}

for (const f of failures) console.log('FAIL ' + f);
console.log(`\n${pass}/${pass + fail} denetim geçti`);
process.exit(fail ? 1 : 0);
