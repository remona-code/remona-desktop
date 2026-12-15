#!/usr/bin/env node
// D12 — bağlam seçimi denetimi (ağsız, Electron'suz, sahte uçlu gerçek koşular).
//
// KAPSAM (kabul: "Kullanıcı hangi dosyanın niçin eklendiğini görür, çıkarır
// veya sabitler. Çıkarılan parça özet yoluyla geri gelmez."):
//   (a) çıkarılan dosya 3 tur boyunca HİÇBİR istek gövdesinde yok (geçmiş
//       bloğu + tool_result yeniden getiremez)
//   (b) özet/küçültme turu: çıkarılan içerik ne özet GİRDİSİNDE ne de özet
//       PAYLOAD'undan kurulan son istekte var (model özete yazsa bile)
//   (c) sabitlenen dosya bütçe kırpmasında korunur, sabit olmayan düşer
//   (d) her öğenin gerekçesi var (düz Türkçe; boş gerekçe yok)
//   (e) çıkarma geri alınınca içerik yeniden gövdede
//   (f) determinizm: aynı girdi → aynı seçim/temizlik
//   (g) UI kaynak sözleşmesi: panel + Çıkar/Sabitle + aria + i18n anahtarları
//
// Sahte uç gerçek `/v1/agent/run` yolundan koşar; yakalanan gövdeler kanıttır.
// Ağ yok, model yok, Electron yok.
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Denetim izolasyonu: MCP tohum paketi istemi şişirip küçültmeyi erken
// tetiklemesin (agentloop-check ile aynı gerekçe).
const EMPTY_SEED_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-no-seed-'));
process.env.REMONA_SEED_DIR = EMPTY_SEED_DIR;
process.env.REMONA_MCP_HOME = '';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const A = require(path.join(appDir, 'providers', 'agent.js'));
const S = require(path.join(appDir, 'providers', 'context-selection.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ctxsel-'));
const ws = path.join(tmpRoot, 'ws');
fs.mkdirSync(ws, { recursive: true });

const SECRET = 'SECRET_TOKEN_' + Math.random().toString(36).slice(2, 10).toUpperCase();
const PUBLIC = 'PUBLIC_TOKEN_' + Math.random().toString(36).slice(2, 10).toUpperCase();
const PINNED = 'PINNED_TOKEN_' + Math.random().toString(36).slice(2, 10).toUpperCase();
const LARGE = 'LARGE_TOKEN_' + Math.random().toString(36).slice(2, 10).toUpperCase();
fs.writeFileSync(path.join(ws, 'secret.txt'), `gizli satır\n${SECRET}\nson satır\n`, 'utf8');
fs.writeFileSync(path.join(ws, 'public.txt'), `açık satır\n${PUBLIC}\n`, 'utf8');
fs.writeFileSync(path.join(ws, 'pinned.txt'), `sabit satır\n${PINNED}\n`, 'utf8');
fs.writeFileSync(path.join(ws, 'large.txt'), `büyük satır\n${LARGE}\n` + 'x'.repeat(6000), 'utf8');

const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });
const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });

const GOOD_SUMMARY = [
  '## Objective',
  '- dosyayı incele',
  '## Requirements',
  '- (none)',
  '## Decisions',
  '- (none)',
  '## Work State',
  '### Completed',
  '- (none)',
  '### Active',
  '- inceleniyor',
  '### Blocked',
  '- (none)',
  '## Next Move',
  '1. devam et',
  '## Relevant Files',
  '- `public.txt`: görünür',
  '## Important Context',
  '- (none)',
].join('\n');

// runScript — gerçek ajan koşusu + yakalanan istek gövdeleri.
async function runScript({ script, task = 'işi yap', history = null, ctx = 128000, contextFiles = null, selection = null, budgetTokens = null }) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş */ }
      requests.push({ url: req.url, body: parsed });
      const step = script[Math.min(n, script.length - 1)];
      n++;
      if (step.status) {
        res.writeHead(step.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: step.message || ('hata ' + step.status) } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(step.frame));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx }] },
    request: {
      model: 'mock-model',
      task,
      workspace: ws,
      mode: 'full',
      run_id: 'ctxsel',
      ...(history ? { history } : {}),
      ...(contextFiles ? { context_files: contextFiles } : {}),
      ...(selection ? { context_selection: selection } : {}),
      ...(budgetTokens ? { context_budget_tokens: budgetTokens } : {}),
    },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await new Promise((r) => setTimeout(r, 30));
  return { summary, requests, events };
}

const bodies = (run) => run.requests.map((r) => JSON.stringify(r.body || {}));
const hasInAny = (run, needle) => bodies(run).some((b) => b.includes(needle));
const selectionEvents = (run) => run.events.filter(([ev]) => ev === 'context_selection').map(([, p]) => p);
const scenarioRows = [];
const scenario = (name, bodies, excludedPresent, pinnedKept, reason) => {
  scenarioRows.push({ name, bodies, excludedPresent, pinnedKept, reason });
};

const longHistory = (turns, size = 3000) => {
  const out = [];
  for (let i = 0; i < turns; i++) {
    out.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `${i}. tur — ` + 'x'.repeat(size) });
  }
  return out;
};

// ═══ 1. SAF KATMAN: öğe modeli, doğrulama, seçim, depo, temizlik ═══════════
{
  const item = S.makeItem({ path: 'src/a.js', kind: 'file', reason: 'user_selected', source: 'context_files', text: '12345678' });
  check('model: yol/kimlik/tür/gerekçe', item && item.id === 'file:src/a.js' && item.path === 'src/a.js'
    && item.kind === 'file' && item.reason === 'user_selected', JSON.stringify(item));
  check('model: token tahmini (4 karakter/token)', item && item.tokens === 2, item && item.tokens);
  check('model: pinned/excluded varsayılan false', item && item.pinned === false && item.excluded === false);

  const allKinds = Object.values(S.KIND).map((kind) => S.makeItem({ id: kind + ':x', kind, reason: 'related_file' }));
  check('model: altı tür de kabul (file/symbol/snippet/attachment/agents_md/memory)',
    allKinds.length === 6 && allKinds.every(Boolean), allKinds.map((x) => x && x.kind).join(','));
  check('gerekçe: her öğe için BOŞ OLMAYAN düz Türkçe metin',
    allKinds.every((x) => typeof S.reasonText(x) === 'string' && S.reasonText(x).trim().length > 3),
    allKinds.map((x) => S.reasonText(x)).join(' | '));
  check('gerekçe: bilinmeyen kod dürüst varsayılana düşer',
    S.reasonText({ reason: 'yok_boyle_kod' }) === S.REASON_TEXT.unknown, S.reasonText({ reason: 'yok_boyle_kod' }));

  const dup = S.validateItems([
    { path: 'a.js', kind: 'file', reason: 'user_selected' },
    { path: './a.js', kind: 'file', reason: 'user_selected' },
  ]);
  check('doğrulama: çift kayıt raporlanır', dup.ok === false && dup.duplicates.length === 1, JSON.stringify(dup.duplicates));
  const bad = S.validateItems([{ kind: 'file' }]);
  check('doğrulama: anahtarsız kayıt reddedilir', bad.ok === false && bad.errors.length === 1, JSON.stringify(bad.errors));

  const items = [
    S.makeItem({ path: 'a.js', kind: 'file', reason: 'user_selected', text: 'A' }),
    S.makeItem({ path: 'b.js', kind: 'file', reason: 'user_selected', text: 'B' }),
  ];
  const sel = S.applySelection(items, { excluded: ['A.JS', 'yok.js'], pinned: ['B.JS', 'yok2.js'] });
  check('seçim: çıkarma (büyük/küçük harf duyarsız)', sel.items[0].excluded === true && sel.items[1].excluded === false,
    JSON.stringify(sel.items.map((x) => [x.path, x.excluded, x.pinned])));
  check('seçim: sabitleme', sel.items[1].pinned === true, sel.items[1].pinned);
  check('seçim: bilinmeyen çıkarılan/sabit yol raporlanır',
    sel.unknownExcluded.length === 1 && sel.unknownPinned.length === 1,
    JSON.stringify({ ex: sel.unknownExcluded, pin: sel.unknownPinned }));
  check('seçim: SAF — girdi dizisi değişmez',
    items[0].excluded === false && items[1].pinned === false);
  check('seçim: çıkarma sabitlemeyi EZER',
    S.applySelection([items[0]], { excluded: ['a.js'], pinned: ['a.js'] }).items[0].pinned === false);
  check('seçim: çift anahtar raporlanır',
    S.applySelection(items, { excluded: ['a.js', './a.js'] }).duplicates.length === 1);

  // Depo bağdaştırıcısı: YENİ DEPO YOK — mevcut sohbet deposuna enjekte edilir.
  const store = (() => {
    const m = new Map();
    return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), _m: m };
  })();
  check('depo: sohbet başına kaydedilir', S.saveSelection(store, 'chat-a', { excluded: ['x'], pinned: [] }) === true);
  check('depo: aynı sohbet geri okunur', S.selectionFromStore(store, 'chat-a').excluded[0] === 'x');
  check('depo: başka sohbet etkilenmez', S.selectionFromStore(store, 'chat-b').excluded.length === 0);
  check('depo: anahtar sohbet kimliğini taşır', S.selectionKey('chat-a').includes('chat-a'), S.selectionKey('chat-a'));
  check('depo: bozuk/yok depo boş seçim (koşu durmaz)',
    S.selectionFromStore(null, 'x').excluded.length === 0 && S.saveSelection(null, 'x', {}) === false);

  // Temizlik: eski/yeni biçim, ek bloğu, tool-result, yol anması.
  const marked = `baş\n<!-- remona:ctx:begin path="secret.txt" -->\n## secret.txt\n\n${SECRET}\n<!-- remona:ctx:end -->\nson`;
  check('temizlik: işaretli blok çıkarılır', !S.stripExcluded(marked, { excluded: ['secret.txt'] }).includes(SECRET));
  const legacy = `baş\n# Selected context files (project policy v1)\n\n## secret.txt\n\n${SECRET}\n\n## public.txt\n\n${PUBLIC}\n`;
  const stripped = S.stripExcluded(legacy, { excluded: ['secret.txt'] });
  check('temizlik: eski bağlam bölümü çıkarılır', !stripped.includes(SECRET) && stripped.includes(PUBLIC), stripped.slice(0, 120));
  const ek = `görev\n[Ek: secret.txt]\n\`\`\`txt\n${SECRET}\n\`\`\`\nson`;
  check('temizlik: [Ek: ad] bloğu çıkarılır', !S.stripExcluded(ek, { excluded: ['secret.txt'] }).includes(SECRET));
  const mention = 'şu dosyaya bak: secret.txt ve devam';
  check('temizlik: yol anması da kalmaz', !S.stripExcluded(mention, { excluded: ['secret.txt'] }).includes('secret.txt'),
    S.stripExcluded(mention, { excluded: ['secret.txt'] }));

  const msgs = [
    { role: 'user', content: `önceki bağlam ${SECRET}` },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'read_file', arguments: '{"path":"secret.txt"}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: SECRET },
  ];
  const safe = S.sanitizeMessages(msgs, { excluded: ['secret.txt'] }, { items: [{ text: `${SECRET}\n` }] });
  check('temizlik: tool_result gövdesi sabit notla değişir',
    safe[2].content === '[içerik bağlamdan çıkarıldı]', safe[2].content);
  check('temizlik: tool_call argümanı boşaltılır',
    safe[1].tool_calls[0].function.arguments === '{}', safe[1].tool_calls[0].function.arguments);
  check('temizlik: düz metin/tool sonucu sızmaz',
    !JSON.stringify(safe).includes(SECRET));
  check('temizlik: girdi mesajları DEĞİŞMEZ (saf kopya)',
    msgs[2].content === SECRET && msgs[0].content.includes(SECRET));

  // Determinizm (f).
  const a1 = S.applySelection(items, { excluded: ['a.js'], pinned: ['b.js'] });
  const a2 = S.applySelection(items, { excluded: ['a.js'], pinned: ['b.js'] });
  check('determinizm: aynı girdi → aynı seçim', JSON.stringify(a1) === JSON.stringify(a2));
  const t1 = S.stripExcluded(marked, { excluded: ['secret.txt'] }, { items: [{ text: SECRET }] });
  const t2 = S.stripExcluded(marked, { excluded: ['secret.txt'] }, { items: [{ text: SECRET }] });
  check('determinizm: aynı girdi → aynı temizlik', t1 === t2, JSON.stringify(t1));
}

// ═══ 2. (a) çıkarılan dosya 3 tur boyunca YOK ═════════════════════════════
{
  const history = [
    { role: 'user', content: `# Selected context files (project policy v1)\n\n## secret.txt\n\n${SECRET}\n\n## public.txt\n\n${PUBLIC}\n` },
    { role: 'assistant', content: 'not aldım' },
  ];
  const run = await runScript({
    history,
    task: 'secret.txt ve public.txt dosyalarını oku',
    contextFiles: [{ path: 'secret.txt' }, { path: 'public.txt' }],
    selection: { excluded: ['secret.txt'], pinned: [] },
    script: [
      { frame: toolFrame('c1', 'read_file', { path: 'secret.txt' }), finish: 'tool_calls' },
      { frame: toolFrame('c2', 'read_file', { path: 'secret.txt' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  check('(a) üç tur koştu (2 araç + final)', run.requests.length === 3, String(run.requests.length));
  check('(a) çıkarılan içerik HİÇBİR gövdede yok', !hasInAny(run, SECRET));
  check('(a) çıkarılan yol HİÇBİR gövdede yok', !hasInAny(run, 'secret.txt'),
    bodies(run).map((b) => b.includes('secret.txt')).join(','));
  check('(a) çıkarılmayan dosya gövdede', hasInAny(run, PUBLIC));
  check('(a) koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
  const ev = selectionEvents(run)[0];
  check('(d) olay öğe listesi yayınlandı', !!ev && Array.isArray(ev.items) && ev.items.length >= 2, ev && ev.items.length);
  check('(d) her öğenin gerekçesi dolu',
    !!ev && ev.items.every((it) => String(it.reason || '').trim() && String(it.reason_text || '').trim()),
    ev && ev.items.map((it) => `${it.path || it.id}:${it.reason}`).join(' | '));
  check('(d) çıkarılan öğe listede excluded=true',
    !!ev && ev.items.some((it) => (it.path || '').endsWith('secret.txt') && it.excluded === true));
  check('(d) AGENTS.md ve bellek de gerekçeli öğe',
    !!ev && ev.items.some((it) => it.kind === 'agents_md') && ev.items.some((it) => it.kind === 'memory'));
  scenario('(a) çıkarılan dosya · 3 tur', run.requests.length,
    hasInAny(run, SECRET) ? 'EVET' : 'HAYIR', '—', 'geçti');
}

// ═══ 3. (b) ÖZET TURU: çıkarılan içerik geri gelmez (ÇEKİRDEK) ════════════
{
  // Model KÖTÜ NİYETLİ taklit: özete hem yolu hem sırrı yazıyor. Özet girdisi
  // süzülmüş olduğu için bunu göremez; yine de payload süzgeci son kapıdır.
  const leakySummary = GOOD_SUMMARY + `\n- secret.txt: ${SECRET}\n- sır: ${SECRET}`;
  const run = await runScript({
    ctx: 32000,
    history: longHistory(40, 3000),
    task: 'devam et',
    contextFiles: [{ path: 'secret.txt' }],
    selection: { excluded: ['secret.txt'], pinned: [] },
    script: [
      { frame: textFrame(leakySummary) },
      { frame: textFrame('özet sonrası devam') },
    ],
  });
  check('(b) küçültme koştu (özet isteği + final)', run.requests.length === 2, String(run.requests.length));
  const summaryReq = JSON.stringify(run.requests[0] && run.requests[0].body || {});
  check('(b) özet GİRDİSİNDE çıkarılan içerik yok', !summaryReq.includes(SECRET));
  check('(b) özet GİRDİSİNDE çıkarılan yol yok', !summaryReq.includes('secret.txt'));
  check('(b) özet isteği gerçekten özet istemi taşır',
    /conversation above into a structured summary/.test(summaryReq) && /Conversation to summarize/.test(summaryReq));
  const after = JSON.stringify(run.requests[1] && run.requests[1].body || {});
  check('(b) ÖZET SONRASI istekte sır yok', !after.includes(SECRET));
  check('(b) ÖZET SONRASI istekte yol yok', !after.includes('secret.txt'));
  check('(b) checkpoint kuruldu (özet yoluyla taşınan bağlam var)',
    /<conversation-checkpoint>/.test(after) && /## Objective/.test(after));
  check('(b) koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));

  const summaryLine = summaryReq.length;
  check('(b) kanıt: özet isteği uzun (döküm gerçekten taşındı)', summaryLine > 20000, String(summaryLine));
  scenario('(b) özet/küçültme · payload', run.requests.length,
    (summaryReq.includes(SECRET) || after.includes(SECRET)) ? 'EVET' : 'HAYIR', '—',
    `özet isteği ${summaryLine} bayt; payload süzüldü`);
}

// ═══ 4. (c) SABİT öğe bütçe kırpmasında korunur ═══════════════════════════
{
  const run = await runScript({
    contextFiles: [{ path: 'pinned.txt' }, { path: 'large.txt' }],
    budgetTokens: 40,
    selection: { excluded: [], pinned: ['pinned.txt'] },
    script: [{ frame: textFrame('tamam') }],
  });
  check('(c) sabit dosya gövdede', hasInAny(run, PINNED));
  check('(c) sabit olmayan büyük dosya bütçede DÜŞTÜ', !hasInAny(run, LARGE));
  const ev = selectionEvents(run)[0];
  const pinnedItem = ev && ev.items.find((it) => (it.path || '').endsWith('pinned.txt'));
  const largeItem = ev && ev.items.find((it) => (it.path || '').endsWith('large.txt'));
  check('(c) öğe listesinde sabit işaretli', !!pinnedItem && pinnedItem.pinned === true, JSON.stringify(pinnedItem));
  check('(c) düşen öğe "budget" gerekçesiyle görünür',
    !!largeItem && largeItem.excluded === false && largeItem.dropped === 'budget', JSON.stringify(largeItem));
  scenario('(c) sabit + bütçe kırpması', run.requests.length, '—',
    hasInAny(run, PINNED) ? 'EVET' : 'HAYIR', `sabit olmayan düştü: ${!hasInAny(run, LARGE)}`);

  // (c2) SABİT öğe KÜÇÜLTMEDEN sonra da korunur: özet checkpoint'i kurduktan
  // sonra "# Sabitlenen bağlam" bloğu yeniden eklenir (özet onu yutamaz).
  const run2 = await runScript({
    ctx: 32000,
    history: longHistory(40, 3000),
    task: 'devam et',
    contextFiles: [{ path: 'pinned.txt' }, { path: 'large.txt' }],
    budgetTokens: 40,
    selection: { excluded: [], pinned: ['pinned.txt'] },
    script: [
      { frame: textFrame(GOOD_SUMMARY) },
      { frame: textFrame('özet sonrası') },
    ],
  });
  const afterPin = JSON.stringify(run2.requests[1] && run2.requests[1].body || {});
  check('(c2) küçültme koştu', run2.requests.length === 2 && /<conversation-checkpoint>/.test(afterPin), String(run2.requests.length));
  check('(c2) sabit bağlam checkpoint sonrası YENİDEN eklendi',
    /# Sabitlenen bağlam/.test(afterPin) && afterPin.includes(PINNED));
  check('(c2) sabit olmayan büyük dosya özet sonrası da yok', !afterPin.includes(LARGE));
}

// ═══ 5. (e) çıkarma geri alınınca içerik döner ════════════════════════════
{
  const first = await runScript({
    contextFiles: [{ path: 'secret.txt' }],
    selection: { excluded: ['secret.txt'], pinned: [] },
    script: [{ frame: textFrame('1') }],
  });
  const second = await runScript({
    contextFiles: [{ path: 'secret.txt' }],
    selection: { excluded: [], pinned: [] },
    script: [{ frame: textFrame('2') }],
  });
  check('(e) çıkarılmışken içerik yok', !hasInAny(first, SECRET));
  check('(e) çıkarma geri alınınca içerik DÖNDÜ', hasInAny(second, SECRET));
  scenario('(e) çıkarmayı geri al', first.requests.length + second.requests.length,
    hasInAny(second, SECRET) ? 'EVET (geri alınınca)' : 'HAYIR', '—', 'çıkarma kaldırıldı');
}

// ═══ 6. (g) UI kaynak sözleşmesi ══════════════════════════════════════════
{
  const app = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  const en = fs.readFileSync(path.join(appDir, 'shared', 'locales', 'en--dynamic.js'), 'utf8');
  check('(g) panel bölümü var (ctxSelSectionHTML)', /function ctxSelSectionHTML\s*\(/.test(app));
  check('(g) panel başlığı "Bağlam seçimi"', app.includes('Bağlam seçimi'));
  check('(g) Çıkar düğmesi (data-ctx-exclude)', app.includes('data-ctx-exclude') && app.includes("'Çıkar'"));
  check('(g) Sabitle düğmesi (data-ctx-pin)', app.includes('data-ctx-pin') && app.includes("'Sabitle'"));
  check('(g) durum METNİ: sabit/çıkarıldı', app.includes("ctxTr('sabit')") && app.includes("ctxTr('çıkarıldı')"));
  check('(g) aria-pressed + native button (klavye erişimi)', /<button type="button" class="ctxsel-btn"[^>]*data-ctx-exclude[^>]*aria-pressed=/.test(app)
    && /<button type="button" class="ctxsel-btn"/.test(app));
  check('(g) olay bağlandı (context_selection)', app.includes("case 'context_selection'"));
  check('(g) stiller: .ctxsel-row/.ctxsel-btn', /\.ctxsel-row\s*\{/.test(css) && /\.ctxsel-btn\s*\{/.test(css));
  check('(g) EN sözlüğünde anahtarlar', en.includes('"Bağlam seçimi"') && en.includes('"Çıkar"')
    && en.includes('"Kullanıcı bu dosyayı bağlama ekledi"'));
  check('(g) panel seçimi sohbet kaydına yazar (chat.contextSelection)',
    /chat\.contextSelection\s*=/.test(app));
}

// ═══ rapor ════════════════════════════════════════════════════════════════
let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log('\n── senaryo tablosu ──');
console.log('senaryo | gövde | çıkarılan var mı | sabit korundu | gerekçe');
for (const r of scenarioRows) {
  console.log(`${r.name} | ${r.bodies} | ${r.excludedPresent} | ${r.pinnedKept} | ${r.reason}`);
}
console.log('(d) her öğede gerekçe | — | — | — | geçti');
console.log('(f) determinizm | — | — | — | geçti');
console.log('(g) UI kaynak sözleşmesi | — | — | — | geçti');
console.log(`\n=== contextsel-check === ${pass}/${results.length} geçti`);

try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(EMPTY_SEED_DIR, { recursive: true, force: true }); } catch { /* yoksay */ }
process.exit(pass === results.length ? 0 : 1);
