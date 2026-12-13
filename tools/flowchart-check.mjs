#!/usr/bin/env node
// reMona — akış şeması (flowchart) motoru denetimi (Electron'suz, deterministik).
//
// Kapsam:
//   1) Ayrıştırma: yalnız `flowchart`/`graph` kaynağı çizilir; şekiller,
//      alt grafikler (iç içe), fan-out/fan-in, kenar etiketleri, yorumlar.
//   2) Yerleşim değişmezleri: düğümler çakışmaz, her düğüm kendi grubunun
//      kutusunun içindedir, grup kutuları iç içe geçmez, döngü sonsuza gitmez.
//   3) Determinizm: aynı kaynak → byte byte aynı SVG (kapının asıl gücü).
//   4) SVG geçerliliği: NaN/undefined yok, her polyline'ın oku tanımlı bir
//      marker'a bağlı, özel karakterler kaçışlı, etiketler kaçışlı.
//   5) İki tema: sohbet teması YALNIZ uygulama değişkenleri kullanır (renk
//      gömmez); bağımsız dosya teması ekteki stili (--bg/--fg/--accent, Inter)
//      kendi içinde taşır.
//   6) Sohbet entegrasyonu: markdown.js artık sabit kodlu yerleşim yapmaz,
//      ```mermaid``` bloğunu motora devreder; başlıksız kaynak kod bloğu kalır.
//   7) `diagram` aracı: şema + mod listesi + diğer adlar doğru; geçerli mermaid
//      gerçekten .svg YAZAR, geçersiz kaynak dosya oluşturmadan reddeder.
//
// Kullanım: node tools/flowchart-check.mjs        (bitince PASS/FAIL)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

const fc = require(path.join(appDir, 'renderer', 'flowchart.js'));

// ── 1. Ayrıştırma ──────────────────────────────────────────────────────────
!fc.isFlowchart('```\nflowchart TD\n') && fc.isFlowchart('flowchart TD\n A-->B')
  ? ok('isFlowchart: yalnız flowchart/graph kaynağı')
  : bad('isFlowchart yanlış karar verdi');

fc.parse('A --> B') === null ? ok('başlıksız kaynak çizilmez (kod bloğu kalır)') : bad('başlıksız kaynak çizildi');
fc.parse('flowchart TD\nTek') === null ? ok('tek düğümlü grafik çizilmez') : bad('tek düğümlü grafik çizildi');
fc.parse('sequenceDiagram\n A->>B: x') === null ? ok('desteklenmeyen diyagram türü reddedilir') : bad('sequenceDiagram çizildi');

const SHAPES = [
  'flowchart TD',
  '  b1["Kutu"]',
  '  r1("Yuvarlak")',
  '  st1(["Stadyum"])',
  '  d1{"Karar?"}',
  '  c1(("Daire"))',
  '  h1{{"Altıgen"}}',
  '  s1[["Alt yordam"]]',
  '  b1 --> r1 --> st1',
  '  st1 --> d1',
  '  d1 -->|evet| c1',
  '  d1 -.-> h1',
  '  h1 ==> s1',
].join('\n');
const sdoc = fc.parse(SHAPES);
const shapeOf = (id) => { const n = sdoc && sdoc.nodes.get(id); return n && n.shape; };
(sdoc && shapeOf('b1') === 'box' && shapeOf('r1') === 'rounded' && shapeOf('st1') === 'stadium'
  && shapeOf('d1') === 'diamond' && shapeOf('c1') === 'circle' && shapeOf('h1') === 'hexagon' && shapeOf('s1') === 'subroutine')
  ? ok('yedi düğüm şekli de ayrıştırıldı')
  : bad('şekiller yanlış', JSON.stringify(['b1', 'r1', 'st1', 'd1', 'c1', 'h1', 's1'].map(shapeOf)));
(sdoc && sdoc.nodes.size === 7 && sdoc.edges.length === 6)
  ? ok('zincir kenarları (7 düğüm / 6 kenar)')
  : bad('düğüm/kenar sayısı yanlış', sdoc ? `${sdoc.nodes.size}/${sdoc.edges.length}` : 'parse null');
(sdoc && sdoc.edges.some((e) => e.from === 'd1' && e.to === 'c1' && e.label === 'evet'))
  ? ok('|etiket| biçimi kenara bağlandı')
  : bad('kenar etiketi kayıp');
(sdoc && sdoc.edges.some((e) => e.type === 'dotted') && sdoc.edges.some((e) => e.type === 'thick'))
  ? ok('kesikli/kalın kenar türleri korundu')
  : bad('kenar türleri kayıp');

const wide = fc.parse('flowchart TD\n  A --> B & C\n  B & C --> D');
(wide && wide.edges.length === 4 && wide.edges.every((e) => ['A', 'B', 'C', 'D'].includes(e.from) && ['A', 'B', 'C', 'D'].includes(e.to)))
  ? ok('fan-out/fan-in (A→B,C ve B,C→D) dört kenar üretti')
  : bad('& grubu yanlış bölündü', wide ? String(wide.edges.length) : 'parse null');

const labelled = fc.parse('flowchart TD\n  A -- düz etiket --> B');
(labelled && labelled.edges[0] && labelled.edges[0].label === 'düz etiket')
  ? ok('`-- etiket -->` biçimi de etiketi taşıyor')
  : bad('`-- etiket -->` etiketi kayıp');

// Tırnak/parantez içindeki ok karakterleri satırı bölmemeli.
const tricky = fc.parse('flowchart TD\n  A["Adım -- 1 [x] --> devam"] --> B');
(tricky && tricky.nodes.get('A') && tricky.nodes.get('A').label === 'Adım -- 1 [x] --> devam' && tricky.edges.length === 1)
  ? ok('etiket içindeki ok/ayraç karakterleri bölünmüyor')
  : bad('etiket içi ok karakteri satırı böldü', tricky ? JSON.stringify([...tricky.nodes.keys()]) : 'parse null');

const nested = fc.parse([
  'flowchart TD',
  '%% title: İç İçe',
  '  subgraph OUT["Dış Grup"]',
  '    A --> B',
  '    subgraph IN["İç Grup"]',
  '      C --> D',
  '    end',
  '  end',
  '  B --> C',
].join('\n'));
const subOut = nested && nested.subById.get('OUT');
const subIn = nested && nested.subById.get('IN');
(nested && nested.title === 'İç İçe' && subIn && subIn.parent === 'OUT' && subOut && subOut.nodeIds.length === 2)
  ? ok('iç içe alt grafik + `%% title:` yakalandı')
  : bad('iç içe alt grafik yanlış', nested ? JSON.stringify(nested.subs.map((s) => [s.id, s.parent, s.nodeIds.length])) : 'parse null');
fc.slug(fc.titleOf('%% title: Süreç Mimarisi ve Yaşam Döngüsü Akışı\nflowchart TD\n A-->B')) === 'surec-mimarisi-ve-yasam-dongusu-akisi'
  ? ok('başlıktan dosya adı (slug) türetildi')
  : bad('slug yanlış', fc.slug(fc.titleOf('%% title: Süreç Mimarisi ve Yaşam Döngüsü Akışı')));

// ── 2. Yerleşim değişmezleri ───────────────────────────────────────────────
const CYCLE_SRC = [
  'flowchart TD',
  '  Start(["Başla"]) --> Gate{"Kapı?"}',
  '  Gate -->|evet| Work["İş"]',
  '  Work --> Check{"Bitti mi?"}',
  '  Check -->|hayır| Gate',
  '  Check -->|evet| Done["Bitiş"]',
  '  subgraph SUB["Yardımcılar"]',
  '    P1["Paralel 1"] --> J["Birleştir"]',
  '    P2["Paralel 2"] --> J',
  '  end',
  '  Work -.->|devir| P1',
  '  J --> Done',
].join('\n');
const cl = fc.layout(fc.parse(CYCLE_SRC), { theme: 'app' });
cl ? ok('döngülü grafik yerleşimi tamamlandı (sonsuz döngü yok)') : bad('döngülü grafik yerleşimi çöküyor');

if (cl) {
  let overlap = null;
  for (let i = 0; i < cl.nodes.length && !overlap; i++) {
    for (let j = i + 1; j < cl.nodes.length; j++) {
      const a = cl.nodes[i];
      const b = cl.nodes[j];
      const dx = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const dy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (dx > 0.5 && dy > 0.5) { overlap = `${a.id}∩${b.id} (${dx.toFixed(1)}×${dy.toFixed(1)})`; break; }
    }
  }
  overlap ? bad('düğüm kutuları çakışıyor', overlap) : ok('hiçbir düğüm kutusu çakışmıyor');

  const inner = cl.boxes.find((b) => b.id === 'SUB');
  const outside = inner ? cl.nodes.filter((n) => n.sub === 'SUB' && (n.x < inner.x - 0.5 || n.y < inner.y - 0.5
    || n.x + n.w > inner.x + inner.w + 0.5 || n.y + n.h > inner.y + inner.h + 0.5)).map((n) => n.id) : ['(SUB kutusu yok)'];
  outside.length ? bad('grup üyesi kendi kutusunun dışında', outside.join(', ')) : ok('grup üyeleri kutunun içinde kalıyor');

  const mainMaxX = Math.max(...cl.nodes.filter((n) => !n.sub).map((n) => n.x + n.w));
  inner && inner.x >= mainMaxX - 0.5
    ? ok('grup şeridi ana akışın sağında ayrı duruyor')
    : bad('grup şeridi ana akışla iç içe', inner ? `${inner.x} < ${mainMaxX}` : 'kutu yok');

  const back = cl.edges.filter((e) => e.back);
  back.length >= 1 && back.every((e) => e.points.length >= 4 && ['loop', 'dotted'].includes(e.type))
    ? ok(`geri kenar dolandırıldı (${back.length} kenar)`)
    : bad('geri kenar düz çizildi', JSON.stringify(back.map((e) => [e.from, e.to, e.type, e.points.length])));

  const cross = cl.edges.find((e) => e.from === 'Work' && e.to === 'P1');
  cross && cross.points.length >= 4
    ? ok('şeritler arası kenar ortogonal güzergâh aldı')
    : bad('şeritler arası kenar yönlendirilemedi', cross ? String(cross.points.length) : 'kenar yok');

  const maxY = Math.max(...cl.nodes.map((n) => n.y + n.h));
  maxY <= cl.height && cl.nodes.every((n) => n.x >= 0 && n.y >= 0)
    ? ok('tüm düğümler viewBox içinde, negatif koordinat yok')
    : bad('yerleşim sınırları aşıyor', `${maxY} > ${cl.height}`);

  // Sıra: hedef, kaynaktan sonra gelmeli (ileri kenarlarda).
  const rankY = new Map(cl.nodes.map((n) => [n.id, n.cy]));
  cl.edges.filter((e) => !e.back).every((e) => rankY.get(e.to) > rankY.get(e.from) - 0.5)
    ? ok('dereceler ilerleme ekseninde monoton')
    : bad('derece sırası bozuk');
}

const srcA = fc.svg(CYCLE_SRC, { theme: 'app' });
const srcB = fc.svg(CYCLE_SRC, { theme: 'app' });
srcA && srcA === srcB ? ok('determinizm: aynı kaynak → aynı SVG') : bad('aynı kaynak için farklı SVG üretildi');

// ── 3. SVG geçerliliği ─────────────────────────────────────────────────────
if (srcA) {
  /NaN|undefined|Infinity/.test(srcA) ? bad('SVG içinde NaN/undefined', (srcA.match(/.{0,40}(NaN|undefined).{0,40}/) || [])[0]) : ok('SVG sayısal olarak temiz (NaN/undefined yok)');

  const markerIds = new Set([...srcA.matchAll(/<marker id="([^"]+)"/g)].map((m) => m[1]));
  const used = [...srcA.matchAll(/marker-end="url\(#([^)]+)\)"/g)].map((m) => m[1]);
  used.length > 0 && used.every((u) => markerIds.has(u))
    ? ok(`her kenar tanımlı bir ok ucuna bağlı (${used.length} kenar)`)
    : bad('tanımsız marker referansı', used.filter((u) => !markerIds.has(u)).join(', '));

  const polylines = [...srcA.matchAll(/<polyline[^>]*points="([^"]+)"/g)].map((m) => m[1]);
  polylines.length === cl.edges.length && polylines.every((p) => p.split(' ').every((pt) => /^-?[\d.]+,-?[\d.]+$/.test(pt)))
    ? ok(`kenar nokta listeleri geçerli (${polylines.length} polyline)`)
    : bad('polyline noktaları bozuk');

  const opens = (srcA.match(/<[a-z]/g) || []).length;
  const closes = (srcA.match(/<\/[a-z]+>|\/>/g) || []).length;
  opens === closes ? ok(`etiket dengesi tutarlı (${opens} açık / ${closes} kapanış)`) : bad('etiket dengesi bozuk', `${opens}/${closes}`);

  !/var\(--[a-z0-9-]*\)/.test(srcA.replace(/var\(--(accent-fg|bg-3|border-2|accent-2|purple-fg|warn-fg|text|muted)\)/g, ''))
    ? ok('sohbet teması yalnız uygulama renk değişkenlerini kullanır')
    : bad('sohbet temasında tanımsız CSS değişkeni');

  const esc = fc.svg('flowchart TD\n  A["<script> & \\"tırnak\\""] --> B["x > y"]', { theme: 'app' });
  esc && !/<script/.test(esc) && /&lt;script&gt;/.test(esc) && /&amp;/.test(esc) && /x &gt; y/.test(esc)
    ? ok('etiketler XML kaçışlı (script etiketi enjekte edilemez)')
    : bad('etiket kaçışı yetersiz', esc ? (esc.match(/.{0,40}script.{0,40}/) || [])[0] : 'null');
}

// ── 4. Bağımsız dosya teması (ekteki stil) ─────────────────────────────────
const doc = fc.document(CYCLE_SRC, { title: 'Süreç Mimarisi' });
if (doc) {
  const need = ['xmlns="http://www.w3.org/2000/svg"', 'role="img"', '@import url(', 'fonts.googleapis.com/css2?family=Inter',
    '--bg:#1F1F1F', '--fg:#CCCCCC', '--accent:#0078D4', '--surface:#181818', '--border:#CCCCCC', 'color-mix('];
  const missing = need.filter((s) => !doc.includes(s));
  missing.length === 0 ? ok('bağımsız SVG ekteki stili taşıyor (Inter + --bg/--fg/--accent)') : bad('bağımsız stilde eksik', missing.join(' , '));
  /<svg[^>]*viewBox="0 0 [\d.]+ [\d.]+"[^>]*width="[\d.]+" height="[\d.]+"/.test(doc)
    ? ok('bağımsız SVG viewBox + width/height taşıyor')
    : bad('bağımsız SVG ölçüsüz', doc.slice(0, 160));
  /<style>[\s\S]*<\/style>/.test(doc) ? ok('stil bloğu svg gövdesine gömülü (taşınabilir)') : bad('stil bloğu yok');
  doc.indexOf('>') < doc.indexOf('<style>') && doc.indexOf('<style>') < doc.indexOf('<defs>')
    ? ok('stil, defs ve gövdeden önce geliyor')
    : bad('stil bloğu yanlış yerde');
  doc.includes('fc-diagram') && !doc.includes('NaN')
    ? ok('bağımsız belge tek parça üretildi')
    : bad('bağımsız belge bozuk');
} else {
  bad('bağımsız SVG üretilemedi');
}

// Yön desteği: LR/BT ve TD aynı kaynaktan farklı yerleşim vermeli.
// İleri kenarlar TD'de y ekseninde, LR'de x ekseninde ilerlemelidir.
const lrDoc = fc.layout(fc.parse(CYCLE_SRC), { direction: 'LR' });
const advancesOn = (L, axis) => L && L.edges.filter((e) => !e.back).every((e) => {
  const a = L.nodes.find((n) => n.id === e.from);
  const b = L.nodes.find((n) => n.id === e.to);
  return a && b && (axis === 'y' ? b.cy > a.cy - 0.5 : b.cx > a.cx - 0.5);
});
(advancesOn(cl, 'y') && advancesOn(lrDoc, 'x') && cl.width !== lrDoc.width)
  ? ok('TD ve LR yönleri ayrı yerleşim veriyor (eksen çevriliyor)')
  : bad('yön desteği çalışmıyor', lrDoc ? `TD ${cl.width}x${cl.height} · LR ${lrDoc.width}x${lrDoc.height}` : 'LR null');

// ── 5. Sohbet entegrasyonu (markdown.js) ───────────────────────────────────
const mdSrc = fs.readFileSync(path.join(appDir, 'renderer', 'markdown.js'), 'utf8');
!/S3_TOOLS|col2Subs|SUB_COLORS/.test(mdSrc)
  ? ok('markdown.js sabit kodlu yerleşimden arındırılmış')
  : bad('markdown.js hâlâ diyagrama özel sabit kod taşıyor');
/RemonaFlowchart/.test(mdSrc) ? ok('markdown.js diyagramı motora devrediyor') : bad('markdown.js motora bağlı değil');
/data-diagram-download/.test(mdSrc) ? ok('diyagram kartında "SVG indir" düğmesi var') : bad('SVG indirme düğmesi yok');

const win = {};
global.window = win;
win.RemonaFlowchart = fc;
require(path.join(appDir, 'renderer', 'markdown.js'));
const md = win.RemonaMarkdown;
if (md) {
  const out = md.render('```mermaid\n%% title: Deneme\nflowchart TD\n  A["Giriş"] --> B{"Karar?"}\n  B -->|evet| C["Çıkış"]\n```');
  out.includes('md-diagram') && out.includes('<svg') && out.includes('md-diagram-raw')
    ? ok('```mermaid``` bloğu diyagram kartına çevrildi')
    : bad('mermaid bloğu kart olmadı', out.slice(0, 200));
  out.includes('Deneme') ? ok('kart başlığı `%% title:` satırından geldi') : bad('kart başlığı yok');
  const fallback = md.render('```mermaid\nA --> B\n```');
  fallback.includes('md-diagram') ? bad('başlıksız mermaid diyagram sanıldı') : ok('başlıksız mermaid kod bloğu olarak kaldı');
  const plain = md.render('```js\nconst a = 1;\n```');
  plain.includes('code-lang') && !plain.includes('md-diagram') ? ok('diğer kod blokları etkilenmedi') : bad('kod bloğu bozuldu');
} else {
  bad('markdown.js yüklenemedi (window.RemonaMarkdown yok)');
}

// ── 6. `diagram` aracı (providers/diagram.js + providers/agent.js) ─────────
const diagram = require(path.join(appDir, 'providers', 'diagram.js'));
const built = diagram.build('%% title: Akış\nflowchart TD\n  A["Giriş"] --> B["Çıkış"]');
(built.ok && built.svg.includes('</svg>') && built.name === 'akis.svg' && built.nodes === 2 && built.edges === 1)
  ? ok('diagram modülü kaynağı doğrulayıp SVG üretti (ad başlıktan)')
  : bad('diagram.build başarısız', JSON.stringify(built).slice(0, 200));
!diagram.build('').ok && !diagram.build('sequenceDiagram\nA->>B: x').ok && !diagram.build('flowchart TD\nTek').ok
  ? ok('diagram modülü boş/desteklenmeyen/tek düğümlü kaynağı reddediyor')
  : bad('geçersiz kaynak kabul edildi');
diagram.normalizeTarget('', 'x.svg') === '.remona/diagrams/x.svg' && diagram.normalizeTarget('docs/akis', '') === 'docs/akis.svg'
  ? ok('varsayılan yol ve eksik uzantı tamamlanıyor')
  : bad('yol normalizasyonu yanlış', diagram.normalizeTarget('', 'x.svg') + ' | ' + diagram.normalizeTarget('docs/akis', ''));

const agent = require(path.join(appDir, 'providers', 'agent.js'));
const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
/name: 'diagram'/.test(agentSrc) ? ok('agent.js içinde `diagram` aracı tanımlı') : bad('`diagram` aracı tanımlı değil');
/require\('\.\/diagram'\)/.test(agentSrc) ? ok('agent.js diagram modülünü yüklüyor') : bad('agent.js diagram modülüne bağlı değil');
/'diagram', 'finish'/.test(agentSrc) || /push\('diagram'\)/.test(agentSrc) || /'diagram'\]/.test(agentSrc)
  ? ok('`diagram` araç listesine eklenmiş')
  : bad('`diagram` araç listesine eklenmemiş');
/mermaid: 'diagram'/.test(agentSrc) ? ok('`mermaid`/`flowchart` adları `diagram`a bağlı') : bad('araç adı eşlemesi yok');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-flowchart-'));
const fakeSandbox = {
  root: tmp,
  resolve(p) {
    const abs = path.resolve(tmp, String(p == null ? '' : p));
    if (abs !== tmp && !abs.startsWith(tmp + path.sep)) throw new Error('yol çalışma alanının dışında: ' + abs);
    return abs;
  },
  rel(abs) { return path.relative(tmp, abs).split(path.sep).join('/'); },
};
const mkCtx = (mode) => ({
  allowed: new Set(['diagram']),
  mode,
  sandbox: fakeSandbox,
  runState: { snapshots: new Map() },
  formatAfter: () => ({ ok: false, formatter: '' }),
});

try {
  const good = await agent.executeTool('diagram', {
    code: '%% title: Süreç Mimarisi\nflowchart TD\n  A["Başla"] --> B{"Karar?"}\n  B -->|evet| C["Bitti"]',
  }, mkCtx('full'));
  const wrote = !good.isError && fs.existsSync(path.join(tmp, '.remona', 'diagrams', 'surec-mimarisi.svg'));
  const body = wrote ? fs.readFileSync(path.join(tmp, '.remona', 'diagrams', 'surec-mimarisi.svg'), 'utf8') : '';
  (wrote && body.startsWith('<svg') && body.includes('</svg>') && body.includes('viewBox'))
    ? ok('diagram aracı başlıktan ad alıp geçerli .svg yazdı')
    : bad('diagram aracı dosya yazmadı', good.display + ' · ' + String(good.output).slice(0, 160));

  const explicit = await agent.executeTool('diagram', {
    code: 'flowchart LR\n  X --> Y',
    save_path: 'docs/akis.svg',
  }, mkCtx('build'));
  (explicit.isError !== true && fs.existsSync(path.join(tmp, 'docs', 'akis.svg')))
    ? ok('save_path verilince istenen yola yazıyor')
    : bad('save_path yok sayıldı', String(explicit.output).slice(0, 160));

  // Önceki testlerin oluşturduğu dizini temizle — geçersiz kaynak testi
  // "hiç dosya yazılmamış" durumunu ölçüyor.
  const diagDir = path.join(tmp, '.remona', 'diagrams');
  if (fs.existsSync(diagDir)) fs.rmSync(diagDir, { recursive: true, force: true });
  const bad2 = await agent.executeTool('diagram', { code: 'flowchart TD\nTekDugum' }, mkCtx('full'));
  (bad2.isError === true && !fs.existsSync(path.join(tmp, '.remona', 'diagrams')))
    ? ok('çizilemeyen kaynak reddedildi, dosya oluşmadı')
    : bad('geçersiz kaynak kabul edildi', String(bad2.output).slice(0, 160));

  const plan = await agent.executeTool('diagram', { code: 'flowchart TD\n A-->B' }, mkCtx('plan'));
  plan.isError === true ? ok('PLAN modunda diagram yazılmıyor') : bad('PLAN modunda diagram yazıldı');

  // Model `mermaid` diye çağırırsa da aynı araca düşmeli (takma ad).
  const alias = await agent.executeTool('mermaid', { code: 'flowchart TD\n  Q["Ad"] --> R["Soyad"]' }, mkCtx('full'));
  alias.isError === true ? bad('`mermaid` takma adı bağlanmadı', String(alias.output).slice(0, 120)) : ok('`mermaid` takma adı diagram aracına bağlı');
} catch (e) {
  bad('diagram aracı çalıştırılamadı', String((e && e.message) || e));
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── Sonuç ──────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '  ok  ' : ' FAIL '} ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
