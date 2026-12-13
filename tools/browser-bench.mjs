// browser-bench — tarayıcı ajanı ALGI (perception) taban ölçümü ve kapısı.
//
// Neden ayrı bir bench: "yeni ağaç eskisinden iyi" iddiası sayıya dayanmalı.
// Bu dosya iki şeyi yapar:
//
//   1) ÇEKİRDEK SÖZLEŞMESİ — `renderer/browser.js` içindeki SNAPSHOT_CORE_SRC
//      metnini GERÇEK dosyadan dilimleyip Node'da koşar (kopya test değil:
//      kaynak kırılırsa kapı kırılır). Ağaç/derinlik/ebeveyn/ref/rol/state
//      iddiaları burada doğrulanır.
//
//   2) ÖLÇÜM — `tools/fixtures/browser/*.html` sayfaları statik ayrıştırılır,
//      ürünün aday seçimi taklit edilir ve öğe sayısı / derinlik / prompt
//      karakter-token tahmini ölçülüp JSON tabanına yazılır.
//
// DÜRÜSTLÜK KURALI: statik ayrıştırma yerleşim (rect) bilemez, çalışma anında
// üretilen DOM'u göremez. Bu yüzden:
//   · `margin` (ekran dışı) ölçümü YAPILMAZ — gerçek tarayıcı ister (P3).
//   · script ile üretilen içerik (huge-5k, date-picker, shadow-form, iframe)
//     `skipped` yazılır. Sessizce 0 öğe ölçüp "yeşil" demek yalan olurdu.
//
// Kullanım:
//   node tools/browser-bench.mjs            # iddialar + ölçüm + taban yaz
//   node tools/browser-bench.mjs --json     # yalnız JSON (CI/karşılaştırma)
//   node tools/browser-bench.mjs --no-write # tabanı güncelleme
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(ROOT, 'tools', 'fixtures', 'browser');
const BASELINE = path.join(FIX, 'bench-baseline.json');

const argv = process.argv.slice(2);
const JSON_ONLY = argv.includes('--json');
const NO_WRITE = argv.includes('--no-write');
// --dump <fixture>  : o fixture'ın ağaç ve düz çıktısını yan yana basar.
// Ölçüm sayıları tek başına "neden pahalı"yı göstermiyor; biçimi gözle görmek
// için (ve P5 sıkıştırma işini doğrulamak için) bu bayrak var.
const DUMP = (() => { const i = argv.indexOf('--dump'); return i >= 0 ? argv[i + 1] : null; })();

let checks = 0;
let failures = 0;
const ok = (name) => { checks++; if (!JSON_ONLY) console.log('  ok  ' + name); };
const bad = (name, detail) => {
  checks++; failures++;
  if (!JSON_ONLY) console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
};

// ── 1) çekirdeği GERÇEK kaynaktan çıkar ────────────────────────────────────
const bjs = fs.readFileSync(path.join(ROOT, 'renderer', 'browser.js'), 'utf8');

function sliceCore(src) {
  const start = src.indexOf('const SNAPSHOT_CORE_SRC = `');
  if (start < 0) throw new Error('SNAPSHOT_CORE_SRC bulunamadı (renderer/browser.js)');
  const from = start + 'const SNAPSHOT_CORE_SRC = `'.length;
  const end = src.indexOf('\n  `;', from);
  if (end < 0) throw new Error('SNAPSHOT_CORE_SRC kapanışı bulunamadı');
  return src.slice(from, end);
}

let core;
try {
  const src = sliceCore(bjs);
  // Template literal'ın kaçışları çözülür: \\s → \s, \\n → \n.
  const decoded = src.replace(/\\\\/g, '\\');
  core = new Function(
    decoded + '\nreturn { roleFor, normName, marginOf, stateOf, buildTree, assignRefs, selectorMapOf, treeLines, ROLE_BY_TAG, INPUT_ROLE, CONTAINER_SEL };'
  )();
  ok(`snapshot çekirdeği GERÇEK kaynaktan yüklendi (${src.split('\n').length} satır, ${decoded.length} karakter)`);
} catch (e) {
  bad('snapshot çekirdeği yüklenemedi', String((e && e.message) || e));
  console.log(`\n0/${checks} geçti — çekirdek okunamadı`);
  process.exit(1);
}

const { roleFor, marginOf, buildTree, selectorMapOf, treeLines } = core;

// ── 2) statik HTML ayrıştırıcı (fixture'lar için yeterli) ──────────────────
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function parseAttrs(s) {
  const out = {};
  const re = /([:\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(s))) {
    const k = m[1].toLowerCase();
    if (!k || k === '/') continue;
    out[k] = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
  }
  return out;
}

// Ürünün SEL'inin statik karşılığı (DOM'a bakmadan uygulanabilen kısım).
function isInteractive(n) {
  const a = n.attrs;
  if (a.role) {
    const r = String(a.role).toLowerCase();
    if (['button', 'link', 'tab', 'checkbox', 'radio', 'menuitem', 'switch', 'option', 'combobox', 'searchbox', 'textbox'].includes(r)) return true;
  }
  if (String(a.contenteditable) === 'true') return true;
  if (a.tabindex !== undefined && String(a.tabindex) !== '-1') return true;
  switch (n.tag) {
    case 'a': return !!a.href;
    case 'button': return true;
    case 'input': return String(a.type || 'text').toLowerCase() !== 'hidden';
    case 'select': case 'textarea': case 'summary': return true;
    default: return false;
  }
}

function isContainer(n) {
  if (n.attrs.role) return true;
  return ['form', 'fieldset', 'details', 'nav', 'main', 'header', 'footer', 'table', 'select', 'ul', 'ol'].includes(n.tag);
}

function parseFixture(html) {
  let s = html.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '<script></script>');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '<style></style>');

  const nodes = [];
  const stack = [];
  const re = /<\/?([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  let m;
  let last = 0;
  while ((m = re.exec(s))) {
    // Etiketler arası metin: açık olan en üstteki düğümün görünür adı olur.
    const between = s.slice(last, m.index);
    if (between && stack.length) {
      const top = stack[stack.length - 1].node;
      const t = between.replace(/\s+/g, ' ').trim();
      if (t) top.text = (top.text ? top.text + ' ' : '') + t;
    }
    last = re.lastIndex;

    const tag = m[1].toLowerCase();
    if (m[0][1] === '/') {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].node.tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const attrSrc = m[2] || '';
    const node = {
      tag,
      attrs: parseAttrs(attrSrc),
      idx: nodes.length,
      parentIdx: stack.length ? stack[stack.length - 1].node.idx : -1,
      text: '',
    };
    nodes.push(node);
    const selfClose = /\/\s*$/.test(attrSrc) || VOID.has(tag);
    if (!selfClose) stack.push({ node, tag });
  }
  return nodes;
}

// Görünür ad: aria-label → for= ile bağlı <label> → alt/title → placeholder →
// görünür metin. (Bir DOM yok; elimizde olan bu.)
function labelMap(nodes) {
  const byFor = new Map();
  for (const n of nodes) {
    const f = n.attrs.for;
    if (f && n.text) byFor.set(f, (byFor.get(f) || '') + ' ' + n.text);
  }
  return byFor;
}

function nameOf(n, labels) {
  const a = n.attrs;
  if (a['aria-label']) return String(a['aria-label']).trim();
  if (a.id && labels.has(a.id)) return String(labels.get(a.id)).trim();
  if (a.alt) return String(a.alt).trim();
  if (a.title) return String(a.title).trim();
  if (a.placeholder) return String(a.placeholder).trim();
  if (n.text) return n.text.trim();
  return '';
}

// Ürünün SNAPSHOT_SRC'sindeki sıralamayı taklit et: etkileşimli adaylar
// (MAX) + ataları olan konteynerler (MAX_CONTAINERS), belge sırasında.
function buildRecords(nodes, MAX = 140, MAX_CONTAINERS = 60) {
  const labels = labelMap(nodes);
  const keep = new Set();
  let interactive = 0;
  for (const n of nodes) {
    if (interactive >= MAX) break;
    if (!isInteractive(n) || keep.has(n)) continue;
    keep.add(n);
    interactive++;
  }
  const containers = new Set();
  for (const n of keep) {
    let p = n.parentIdx;
    let guard = 0;
    while (p >= 0 && nodes[p] && guard++ < 40) {
      if (isContainer(nodes[p])) containers.add(nodes[p]);
      p = nodes[p].parentIdx;
    }
  }
  const ordered = [];
  for (const n of nodes) {
    if (keep.has(n) || containers.has(n)) ordered.push(n);
  }
  const limited = ordered.slice(0, MAX + MAX_CONTAINERS);
  const idx = new Map(limited.map((n, i) => [n, i]));
  const parentOf = (n) => {
    let p = n.parentIdx;
    let guard = 0;
    while (p >= 0 && nodes[p] && guard++ < 40) {
      if (idx.has(nodes[p])) return idx.get(nodes[p]);
      p = nodes[p].parentIdx;
    }
    return -1;
  };
  return limited.map((n) => {
    const a = n.attrs;
    const r = {
      tag: n.tag,
      interactive: keep.has(n),
      parentIdx: parentOf(n),
      name: nameOf(n, labels),
      // Yerleşim yok: rect sıfır. marginOf bunu 'viewport' sayar —
      // ekran-dışı ölçümü bu bench'in kapsamı DIŞINDA (gerçek tarayıcı ister).
      rect: { x: 0, y: 0, w: 0, h: 0 },
    };
    if (a.role) r.role = a.role;
    if (a.type) r.type = a.type;
    if (a.disabled !== undefined || String(a['aria-disabled']) === 'true') r.disabled = true;
    if (a.checked !== undefined || String(a['aria-checked']) === 'true') r.checked = true;
    if (a['aria-selected'] !== undefined) r.selected = String(a['aria-selected']) === 'true';
    if (a['aria-expanded'] !== undefined) r.expanded = String(a['aria-expanded']) === 'true';
    if (a.required !== undefined || String(a['aria-required']) === 'true') r.required = true;
    if (a.value) r.value = a.value;
    return r;
  });
}

// Eski (düz) biçimin token tahmini — kıyas için. Ürün 0.9.x'te modele
// `  e1 button [submit] Giriş yap` satırları gidiyordu.
function flatLines(nodes) {
  return nodes
    .filter((n) => n.interactive)
    .map((n) => `  ${n.ref} ${n.tag}${n.state && n.state.disabled ? ' [pasif]' : ''} ${n.name || ''}`)
    .join('\n');
}

// flatAllLines — ADİL TABAN. Yukarıdaki `flatLines` ürünün BUGÜNKÜ çıktısıdır:
// yalnız etkileşimli öğeleri, yalnız ref+etiket+pasif ile yazar (kapsayıcı
// düğümler ve rol/durum/çerçeve bilgisi yok). Onu doğrudan ağaçla
// karşılaştırmak elmayla armut olurdu: ağacın "pahalılığı"nın bir kısmı
// aslında düz biçimin ATLADIĞI bilgiyi taşımasıdır.
//
// SÖZCÜK DAĞARCIĞI AĞAÇLA AYNIDIR (required/disabled/expanded=…): tek fark
// yapıdır (girinti, <tag>, tırnaklı ad). Böylece ölçülen fark "fazladan bilgi"
// değil, gerçekten "fazladan yapı" olur.
function flatAllLines(nodes) {
  return nodes
    .map((n) => {
      // ETİKET HER ZAMAN YAZILIR. (Önceki sürüm rol==etiket iken etiketi de
      // atlıyordu; o zaman `e4 "Sepete ekle"` satırı düğmenin düğme mi div mi
      // olduğunu söylemiyordu — yani taban bilgi kaybediyordu ve "ağaç pahalı"
      // sonucu şişiyordu. Adil taban ağaçla AYNI bilgiyi taşımalı.)
      const parts = [n.ref, n.tag];
      if (n.tag === 'input' && n.type) parts.push('type=' + n.type);
      else if (n.role && n.role !== n.tag) parts.push('role=' + n.role);
      if (n.state) {
        if (n.state.required) parts.push('required');
        if (n.state.disabled) parts.push('disabled');
        if (n.state.checked === true) parts.push('checked');
        if (n.state.selected === true) parts.push('selected');
        if (n.state.expanded !== null) parts.push('expanded=' + n.state.expanded);
      }
      if (n.flags && n.flags.shadow) parts.push('shadow=' + n.flags.shadow);
      if (n.flags && n.flags.margin !== 'viewport') parts.push('margin=' + n.flags.margin);
      let line = parts.join(' ');
      if (n.name) line += ' "' + n.name + '"';
      else if (n.value) line += ' "' + n.value + '"';
      return line;
    })
    .join('\n');
}

const estTokens = (s) => Math.round(String(s).length / 4);

// ── 3) fixture'ları ölç ────────────────────────────────────────────────────
// `static`: içerik HTML kaynağında var → ölçülebilir.
// `runtime`: DOM çalışma anında (script) üretiliyor → burada ölçülemez.
const FIXTURES = [
  { name: 'nested-roles', kind: 'static', expect: { minInteractive: 8, minDepth: 1 } },
  { name: 'tall-page', kind: 'static', expect: { minInteractive: 4 } },
  { name: 'custom-select', kind: 'static', expect: { minInteractive: 4 } },
  { name: 'shadow-form', kind: 'runtime', why: 'shadow root script ile kuruluyor' },
  { name: 'iframe-same', kind: 'runtime', why: 'çerçeve içeriği srcdoc ile geliyor' },
  { name: 'iframe-cross', kind: 'runtime', why: 'çerçeve içeriği srcdoc ile geliyor' },
  { name: 'date-picker', kind: 'runtime', why: 'gün ızgarası script ile üretiliyor' },
  { name: 'huge-5k', kind: 'runtime', why: '5000 bağlantı script ile üretiliyor' },
];

const results = [];
for (const f of FIXTURES) {
  const file = path.join(FIX, f.name + '.html');
  if (!fs.existsSync(file)) { bad(`fixture eksik: ${f.name}.html`, file); continue; }
  if (f.kind === 'runtime') {
    results.push({ fixture: f.name, status: 'skipped', reason: f.why });
    ok(`fixture ${f.name}: skipped — ${f.why} (gerçek tarayıcı ister)`);
    continue;
  }
  const html = fs.readFileSync(file, 'utf8');
  const parsed = parseFixture(html);
  const raw = buildRecords(parsed);
  const nodes = buildTree(raw, { viewport: { w: 1440, h: 900 } });
  const tree = treeLines(nodes);
  const flat = flatLines(nodes);
  const flatAll = flatAllLines(nodes);
  const interactives = nodes.filter((n) => n.interactive).length;
  const maxDepth = nodes.reduce((a, n) => Math.max(a, n.depth), 0);

  results.push({
    fixture: f.name,
    status: 'measured',
    parsedNodes: parsed.length,
    nodes: nodes.length,
    interactive: interactives,
    maxDepth,
    treeChars: tree.length,
    treeTokens: estTokens(tree),
    flatChars: flat.length,
    flatTokens: estTokens(flat),
    flatAllChars: flatAll.length,
    flatAllTokens: estTokens(flatAll),
    tokenDeltaPct: estTokens(flat) ? Math.round((1 - estTokens(tree) / estTokens(flat)) * 100) : 0,
    tokenDeltaFairPct: estTokens(flatAll) ? Math.round((1 - estTokens(tree) / estTokens(flatAll)) * 100) : 0,
  });
  ok(`fixture ${f.name}: ${nodes.length} düğüm (${interactives} etkileşimli), derinlik ${maxDepth}, ağaç ~${estTokens(tree)} token`);

  if (DUMP === f.name) {
    console.log('\n─── dump: ' + f.name + ' ───');
    console.log('AĞAÇ (' + tree.length + ' karakter, ~' + estTokens(tree) + ' token):');
    console.log(tree);
    console.log('\nDÜZ/ADİL (' + flatAll.length + ' karakter, ~' + estTokens(flatAll) + ' token):');
    console.log(flatAll);
    console.log('\nBUGÜNKÜ DÜZ (' + flat.length + ' karakter, ~' + estTokens(flat) + ' token):');
    console.log(flat);
    console.log('─── /dump ───\n');
  }

  // Beklenti iddiaları (fixture sözleşmesi)
  const e = f.expect || {};
  if (typeof e.minInteractive === 'number') {
    interactives >= e.minInteractive
      ? ok(`  ${f.name}: ${interactives} etkileşimli öğe ≥ ${e.minInteractive}`)
      : bad(`  ${f.name}: etkileşimli öğe az`, `${interactives} < ${e.minInteractive}`);
  }
  if (typeof e.minDepth === 'number') {
    maxDepth >= e.minDepth
      ? ok(`  ${f.name}: ağaç derinliği ${maxDepth} ≥ ${e.minDepth}`)
      : bad(`  ${f.name}: ağaç düzleşmiş`, `derinlik ${maxDepth} < ${e.minDepth}`);
  }
}

// ── 4) çekirdek sözleşmesi ────────────────────────────────────────────────
if (!JSON_ONLY) console.log('— çekirdek sözleşmesi —');

// nested-roles: form > input ilişkisi gerçekten kuruluyor mu?
{
  const html = fs.readFileSync(path.join(FIX, 'nested-roles.html'), 'utf8');
  const nodes = buildTree(buildRecords(parseFixture(html)), { viewport: { w: 1440, h: 900 } });
  const form = nodes.find((n) => n.tag === 'form');
  form ? ok('nested-roles: <form> düğümü ağaçta') : bad('nested-roles: form düğümü yok');

  if (form) {
    const email = nodes.find((n) => n.tag === 'input' && n.role === 'textbox' && /posta/i.test(n.name));
    if (email) {
      // Ebeveyn zincirini yukarı yürü: form'a ulaşmalı.
      let p = email.parent;
      let guard = 0;
      let hit = false;
      while (p && guard++ < 20) {
        if (p === form.ref) { hit = true; break; }
        const pn = nodes.find((x) => x.ref === p);
        p = pn ? pn.parent : null;
      }
      hit
        ? ok(`nested-roles: e-posta alanı <form> altında (parent zinciri form'a ulaşıyor)`) 
        : bad('nested-roles: alan form altında değil', `parent=${email.parent}`);
      email.depth > form.depth
        ? ok(`nested-roles: alan derinliği (${email.depth}) form derinliğinden (${form.depth}) büyük`)
        : bad('nested-roles: derinlik ilişkisi bozuk', `${email.depth} ≤ ${form.depth}`);
    } else {
      bad('nested-roles: e-posta alanı bulunamadı');
    }

    // submit düğmesi de form içinde olmalı
    const submit = nodes.find((n) => n.tag === 'button' && /giri/i.test(n.name));
    submit && submit.depth > form.depth
      ? ok('nested-roles: gönder düğmesi form içinde (derinlik arttı)')
      : bad('nested-roles: gönder düğmesi form dışında kaldı');
  }

  // rol çıkarımı: select → combobox, input[type=email] → textbox
  const sel = nodes.find((n) => n.tag === 'select');
  sel && sel.role === 'combobox' ? ok('nested-roles: select rolü combobox') : bad('nested-roles: select rolü yanlış', sel && sel.role);
  const em = nodes.find((n) => n.tag === 'input' && n.role === 'textbox');
  em ? ok('nested-roles: input[type=email] rolü textbox') : bad('nested-roles: input rolü textbox değil');

  // state bayrakları
  const req = nodes.filter((n) => n.state.required).length;
  req >= 2 ? ok(`nested-roles: ${req} alanda required=true`) : bad('nested-roles: required bayrağı eksik', String(req));
  const dis = nodes.find((n) => n.tag === 'button' && n.state.disabled);
  dis ? ok('nested-roles: pasif düğme disabled=true') : bad('nested-roles: disabled bayrağı yok');
  const chk = nodes.find((n) => n.state.checked === true);
  chk ? ok('nested-roles: işaretli kutu checked=true') : bad('nested-roles: checked bayrağı yok');
  const exp = nodes.find((n) => n.state.expanded !== null);
  exp ? ok('nested-roles: aria-expanded okunuyor') : bad('nested-roles: expanded bayrağı okunmadı');

  // roller sözlüğü dolu mu
  Object.keys(core.ROLE_BY_TAG).length >= 20 && Object.keys(core.INPUT_ROLE).length >= 15
    ? ok('rol sözlükleri dolu (etiket + input tipi)')
    : bad('rol sözlükleri eksik');
}

// ref kararlılığı: sözleşme "aynı çağrı aynı ref" diyor (sürüm değişmediği sürece)
{
  const html = fs.readFileSync(path.join(FIX, 'nested-roles.html'), 'utf8');
  const rawA = buildRecords(parseFixture(html));
  const rawB = buildRecords(parseFixture(html));
  const a = buildTree(rawA, { viewport: { w: 1440, h: 900 } });
  const b = buildTree(rawB, { viewport: { w: 1440, h: 900 } });
  const same = a.length === b.length && a.every((n, i) => n.ref === b[i].ref);
  same ? ok('ref kararlılığı: iki ardışık derleme birebir aynı ref') : bad('ref kararlılığı bozuk');
  const uniq = new Set(a.map((n) => n.ref)).size;
  uniq === a.length ? ok('ref tekliği: çakışan ref yok') : bad('ref çakışıyor', `${uniq}/${a.length}`);
}

// selectorMap: her düğüm için giriş, ref anahtarları tutarlı
{
  const html = fs.readFileSync(path.join(FIX, 'custom-select.html'), 'utf8');
  const nodes = buildTree(buildRecords(parseFixture(html)), { viewport: { w: 1440, h: 900 } });
  const map = selectorMapOf(nodes);
  const keys = Object.keys(map);
  keys.length === nodes.length ? ok('selectorMap: her düğüm için giriş var') : bad('selectorMap eksik', `${keys.length}/${nodes.length}`);
  nodes.every((n) => map[n.ref] && map[n.ref].role === n.role)
    ? ok('selectorMap: rol alanı düğümle aynı')
    : bad('selectorMap: rol uyuşmazlığı');
}

// döngü koruması: kendini ebeveyn yapan bozuk kayıt sonsuz döngü yapmamalı
{
  const loop = [
    { tag: 'div', interactive: false, parentIdx: 1 },
    { tag: 'div', interactive: false, parentIdx: 0 },
  ];
  const t0 = Date.now();
  const nodes = buildTree(loop, { viewport: { w: 800, h: 600 } });
  const ms = Date.now() - t0;
  const capped = nodes.every((n) => n.depth <= 64);
  capped && ms < 1000
    ? ok(`döngü koruması: döngüsel ebeveyn zinciri kırıldı (${ms} ms, derinlik ≤ 64)`)
    : bad('döngü koruması yok', `${ms} ms`);
}

// marginOf saf sözleşmesi (yerleşim olmadan da doğrulanabilir)
{
  const vp = { h: 900 };
  const cases = [
    [{ x: 0, y: 10, w: 100, h: 30 }, 'viewport'],
    [{ x: 0, y: 1200, w: 100, h: 30 }, 'below'],
    [{ x: 0, y: -200, w: 100, h: 30 }, 'above'],
    [{ x: 0, y: 0, w: 0, h: 0 }, 'viewport'],
  ];
  const allOk = cases.every(([r, want]) => marginOf(r, vp) === want);
  allOk ? ok('marginOf: görünür/alt/üst/sıfır kutu sözleşmesi') : bad('marginOf sözleşmesi bozuk');
}

// ── 5) taban yaz ──────────────────────────────────────────────────────────
const report = {
  generatedAt: new Date().toISOString(),
  source: 'renderer/browser.js::SNAPSHOT_CORE_SRC',
  note: 'Statik ölçüm: yerleşim (rect) ve çalışma-anı DOM yok. script ile üretilen fixture' +
    'lar skipped. Ekran-dışı (margin) ölçümü P3 paketinde gerçek tarayıcıyla yapılır.',
  fixtures: results,
};

if (!JSON_ONLY) {
  console.log('— ölçüm özeti —');
  const measured = results.filter((r) => r.status === 'measured');
  const skipped = results.filter((r) => r.status === 'skipped');
  const totTree = measured.reduce((a, r) => a + r.treeTokens, 0);
  const totFlat = measured.reduce((a, r) => a + r.flatTokens, 0);
  const totFlatAll = measured.reduce((a, r) => a + r.flatAllTokens, 0);
  console.log(`  ölçülen: ${measured.length} fixture, atlanan: ${skipped.length}`);
  const pct = (tree, base) => (base ? `%${Math.round((1 - tree / base) * 100)}` : '—');
  console.log(`  toplam token tahmini — ağaç ${totTree}`);
  console.log(`    düz (bugünkü, yalnız etkileşimli)  ${totFlat}  → ağaç ${pct(totTree, totFlat)} ${totTree <= totFlat ? 'daha az' : 'daha ÇOK'}`);
  console.log(`    düz (adil, tüm düğümler + durum)   ${totFlatAll}  → ağaç ${pct(totTree, totFlatAll)} ${totTree <= totFlatAll ? 'daha az' : 'daha ÇOK'}`);
  if (totTree > totFlatAll) {
    const over = Math.round((totTree / totFlatAll - 1) * 100);
    console.log(`  OKUMA: ağacın yapısal fazlalığı %${over}. Karşılığında düz biçimin`);
    console.log('         HİÇ veremediği şeyi veriyor: ebeveyn/çocuk ilişkisi ve derinlik.');
    console.log('         %25 altındaysa kabul; üstündeyse P5 sıkıştırma paketi şart (plan §5).');
  } else if (totTree > totFlat) {
    console.log('  OKUMA: bugünkü düz biçim daha kısa, ama karşılığında kapsayıcıları ve');
    console.log('         durum alanlarını ATLIYOR (adil tabana bakın). Fark bilgi farkıdır.');
  }

  // ── regresyon kapısı ─────────────────────────────────────────────────────
  // Ölçüm tek başına bilgi; kapı olmadan sessizce bozulur. Ağaç biçimi
  // şişerse (yeni alan, girinti artışı, kapsayıcı patlaması) burada kırılır.
  const FAIR_BUDGET_PCT = 60;
  if (totFlatAll) {
    const over = Math.round((totTree / totFlatAll - 1) * 100);
    over <= FAIR_BUDGET_PCT
      ? ok(`token bütçesi: ağaç adil tabanın %${over} üstünde (eşik %${FAIR_BUDGET_PCT})`)
      : bad(`token bütçesi aşıldı: ağaç adil tabanın %${over} üstünde`, `eşik %${FAIR_BUDGET_PCT}`);
  }
  // Ağaç, düz biçimin veremediği yapıyı gerçekten taşıyor mu?
  if (measured.length) {
    const withDepth = results.filter((r) => r.status === 'measured' && r.maxDepth > 0).length;
    withDepth > 0
      ? ok(`yapı kanıtı: ${withDepth}/${measured.length} fixture ağaçta derinlik > 0 (düz listede bu yok)`)
      : bad('yapı kanıtı yok: hiçbir fixture derinlik üretmedi');
  }
}

if (JSON_ONLY) {
  console.log(JSON.stringify(report, null, 2));
} else if (!NO_WRITE) {
  fs.writeFileSync(BASELINE, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`  taban yazıldı: tools/fixtures/browser/bench-baseline.json`);
}

console.log(`\n${checks - failures}/${checks} geçti${failures ? ` — ${failures} KIRMIZI` : ''}`);
process.exit(failures ? 1 : 0);