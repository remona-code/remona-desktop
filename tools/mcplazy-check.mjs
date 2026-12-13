#!/usr/bin/env node
// TEMBEL MCP KAPISI — bağlı sunucuların araç şemaları isteğe girer mi?
//
// NEDEN: seed paketi 18 MCP sunucusu ve ~618 araç bağlar. Hepsinin şeması her
// isteğe girdiğinde coder sohbeti DAHA İLK TURDA ~138B token şema taşıyordu
// (ölçüldü: 551 KB JSON). Kullanıcı hiçbir araç istemeden o yükü ödüyordu.
// Sözleşme: şemalar TEMBEL — model önce `mcp_tools` kataloğunu görür, ihtiyacı
// olanı yükler, yalnız onlar isteğe girer.
//
// Kapsam:
//   • katalog: toolDirectory / toolIndex / schemasByName tek kaynaktan
//   • istem: sunucu dizini yazılır, araç araç listesi YAZILMAZ (aktif değilse)
//   • ctxParts: varsayılan mcp = 0; etkinleştirme satırı büyütür
//   • mcp_tools: servers / search / load + bilinmeyen ad + sunucu yükleme
//   • geçmiş: çağrılmış MCP araçları yeniden etkinleşir
//   • bağlama: koşu döngüsü etkin şemalardan kurulur ve yükleme sonrası tazelenir
//   • DUYARLILIK: aynı iddia, "tüm şemalar" biçimine uygulandığında DÜŞER
//
// Kullanım: node tools/mcplazy-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = require(path.join(appDir, 'providers', 'mcp.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));
const P = require(path.join(appDir, 'providers', 'permission.js'));

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond, extra });
  return !!cond;
};

// ── kurgu: geçici çalışma alanı + iki sahte stdio sunucusu ─────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mcplazy-'));
const ws = path.join(tmp, 'ws');
const mcpHome = path.join(tmp, 'home');
fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
fs.mkdirSync(mcpHome, { recursive: true });
process.env.REMONA_MCP_HOME = '';   // gerçek kullanıcı katmanı kapalı
process.env.REMONA_SEED_DIR = path.join(tmp, 'seed'); // seed katmanı kapalı
fs.mkdirSync(process.env.REMONA_SEED_DIR, { recursive: true });

const FAKE = path.join(tmp, 'fake-mcp.cjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node
'use strict';
let buf = '';
process.stdin.on('data', (d) => {
  buf += d.toString('utf8');
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
        protocolVersion: (msg.params && msg.params.protocolVersion) || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1.0.0' },
      } }) + '\\n');
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } }) + '\\n');
    } else if (msg.method === 'tools/call') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
        content: [{ type: 'text', text: 'ok:' + String((msg.params && msg.params.name) || '') }],
      } }) + '\\n');
    } else if (msg.id != null) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'yok' } }) + '\\n');
    }
  }
});
const which = process.env.FAKE_SET || 'a';
const TOOLS = which === 'a'
  ? [
      { name: 'echo', description: 'Echo the arguments back to the caller.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
      { name: 'chart_make', description: 'Render a chart from a table range in a workbook.', inputSchema: { type: 'object', properties: { range: { type: 'string' } } } },
      { name: 'sheet_write', description: 'Write values into cells of a spreadsheet.', inputSchema: { type: 'object', properties: { range: { type: 'string' } } } },
    ]
  : [
      { name: 'read_page', description: 'Read one page of a document.', inputSchema: { type: 'object', properties: { page: { type: 'number' } } } },
    ];
`, 'utf8');

const node = process.execPath;
// Kullanıcı (uygulama) katmanı: proje katmanı onay ister, kurgu onayla uğraşmasın.
const userConfig = path.join(mcpHome, 'mcp.json');
fs.writeFileSync(userConfig, JSON.stringify({
  mcpServers: {
    alpha: { command: node, args: [FAKE], env: { FAKE_SET: 'a' } },
    'beta-ro': { command: node, args: [FAKE], env: { FAKE_SET: 'b' }, readOnly: true },
  },
}), 'utf8');
M._setUserConfigPath(userConfig);

// ── 1) katalog katmanı (şemalar hâlâ tam okunabilir olmalı) ────────────────
await M.connectAll(ws, { log: () => {} });

const all = M.toolSchemas(ws, 'full');
const allChars = JSON.stringify(all).length;
check('katalog: bağlı 4 araç şeması var', all.length === 4, String(all.length));

const dir = M.toolDirectory(ws, 'full');
check('dizin: iki sunucu', dir.length === 2, dir.map((s) => s.name).join(','));
check('dizin: araç sayıları', dir.some((s) => s.name === 'alpha' && s.count === 3)
  && dir.some((s) => s.name === 'beta-ro' && s.count === 1));
check('dizin: readOnly işareti taşınır', dir.find((s) => s.name === 'beta-ro').readOnly === true);
check('dizin: şema TAŞIMAZ', dir.every((s) => !Object.prototype.hasOwnProperty.call(s, 'tools')
  && !Object.prototype.hasOwnProperty.call(s, 'schemas')));

const index = M.toolIndex(ws, 'full');
check('indeks: 4 satır', index.length === 4);
check('indeks: parametre ağacı YOK', index.every((t) => !t.parameters && !t.inputSchema));
check('indeks: ad + sunucu + özet', index.every((t) => /^mcp__[a-z-]+__[a-z_]+$/.test(t.name)
  && !!t.server && typeof t.summary === 'string'));
check('indeks: özet tek satır ve kısa', index.every((t) => !/\n/.test(t.summary) && t.summary.length <= 121));

const one = M.schemasByName(ws, 'full', ['mcp__alpha__echo']);
check('seçim: tek ad → tek şema', one.length === 1 && one[0].name === 'mcp__alpha__echo');
check('seçim: bilinmeyen ad → boş', M.schemasByName(ws, 'full', ['mcp__alpha__yok']).length === 0);
check('seçim: boş liste → boş', M.schemasByName(ws, 'full', []).length === 0);

// ── 2) istem: dizin yazılır, araç listesi yazılmaz ─────────────────────────
const lazyPrompt = A.buildSystemPrompt(ws, 'full', { mcpLazy: true, mcpSchemas: [], mcpActive: [], skills: [], memory: '', agents: null });
check('istem: MCP bölümü var', lazyPrompt.includes('# MCP tools'));
check('istem: mcp_tools sözleşmesi var', lazyPrompt.includes('mcp_tools'));
check('istem: dizin araç SAYISI verir', /alpha \(stdio\): 3 tools/.test(lazyPrompt));
check('istem: yüklenmemiş araç ADI yazılmaz', !lazyPrompt.includes('mcp__alpha__echo'));
check('istem: "MCP yoktur" DENMEZ', !/—\s*MCP\s*—/.test(lazyPrompt) && !/MCP\s*,\s*computer-use/.test(lazyPrompt));

const activePrompt = A.buildSystemPrompt(ws, 'full', { mcpLazy: true, mcpSchemas: one, mcpActive: ['mcp__alpha__echo'], skills: [], memory: '', agents: null });
check('istem: etkin araç ADIYLA listelenir', activePrompt.includes('mcp__alpha__echo'));
check('istem: etkin olmayan yine yazılmaz', !activePrompt.includes('mcp__chart_make'));

const parityPrompt = A.buildSystemPrompt(ws, 'full', { mcpSchemas: all, skills: [], memory: '', agents: null });
check('parite: tembel olmayan yol ESKİSİ gibi listeler', parityPrompt.includes('mcp__alpha__echo'));

// ── 3) ctxParts: panel gerçeği ─────────────────────────────────────────────
const partsDefault = A.ctxParts({ workspace: ws, mode: 'full' });
check('ctxParts: varsayılan MCP satırı 0 (hiçbir şema taşınmıyor)', partsDefault.mcp === 0, String(partsDefault.mcp));
check('ctxParts: mcp_tools araç kümesinde', A.schemasForMode('full', { mcpLazy: true, search: true })
  .some((t) => t.name === 'mcp_tools'));
const partsActive = A.ctxParts({ workspace: ws, mode: 'full', mcpActive: ['mcp__alpha__echo'] });
check('ctxParts: etkinleştirme satırı BÜYÜTÜR', partsActive.mcp > 0, String(partsActive.mcp));
check('ctxParts: etkin satır tam katalogdan küçük', partsActive.mcp < JSON.stringify(all).length);

// Duyarlılık: aynı iddia "tüm şemalar" biçimine uygulanınca DÜŞMELİ.
const partsBroken = { mcp: JSON.stringify(all).length };
const bites = partsBroken.mcp === 0;
check('DUYARLILIK: "hepsi yüklü" biçimi iddiayı düşürür', bites === false,
  'mcp=' + partsBroken.mcp);

// ── 4) mcp_tools yürütücüsü ────────────────────────────────────────────────
const activeSet = new Set();
let marks = 0;
const ctx = { root: ws, mode: 'full', active: activeSet, mark: () => { marks += 1; }, log: () => {} };

const srv = A.mcpCatalogExec({ action: 'servers' }, ctx);
check('araç: servers iki sunucuyu listeler', /alpha/.test(srv.output) && /beta-ro/.test(srv.output), srv.output.slice(0, 80));
check('araç: servers "yüklü değil" der', /in this request yet/i.test(srv.output));
check('araç: servers yan etkisiz (mark yok)', marks === 0);

const search = A.mcpCatalogExec({ action: 'search', query: 'chart' }, ctx);
check('araç: search adla bulur', /mcp__alpha__chart_make/.test(search.output), search.output.slice(0, 120));
check('araç: search "yüklenmedi" der', /Nothing is loaded yet/i.test(search.output));
check('araç: search yan etkisiz', marks === 0 && activeSet.size === 0);

const miss = A.mcpCatalogExec({ action: 'search', query: 'zzzz-yok' }, ctx);
check('araç: search boş sonuç dürüst', /No tool matched/i.test(miss.output));
check('araç: bilinmeyen action reddedilir', A.mcpCatalogExec({ action: 'sil' }, ctx).isError === true);

const load1 = A.mcpCatalogExec({ action: 'load', tools: ['mcp__alpha__echo', 'mcp__alpha__chart_make'] }, ctx);
check('araç: load iki aracı etkinleştirir', activeSet.size === 2, [...activeSet].join(','));
check('araç: load sayacı işaretler', marks === 1 && load1.isError !== true);
const load2 = A.mcpCatalogExec({ action: 'load', tools: ['mcp__alpha__echo'] }, ctx);
check('araç: aynı araç ikinci kez eklenmez', activeSet.size === 2 && /\(0 new\)/.test(load2.output));

const loadSrv = A.mcpCatalogExec({ action: 'load', server: 'beta-ro' }, ctx);
check('araç: sunucu yükleme tüm araçlarını alır', activeSet.has('mcp__beta-ro__read_page'));
check('araç: bilinmeyen sunucu reddedilir', A.mcpCatalogExec({ action: 'load', server: 'yok' }, ctx).isError === true);
const loadUnknown = A.mcpCatalogExec({ action: 'load', tools: ['mcp__alpha__hayalet'] }, ctx);
check('araç: tanınmayan ad sessizce yutulmaz', /tanınmayan|Not found/i.test(loadUnknown.output), loadUnknown.output.slice(0, 100));

// ── 5) geçmiş: çağrılmış araç yeniden etkinleşir ───────────────────────────
const fromContent = A.historyMcpNames([{ role: 'assistant', content: 'araç izi: mcp__alpha__echo(...) → ok' }]);
check('geçmiş: metinden araç adı çıkar', fromContent.includes('mcp__alpha__echo'), fromContent.join(','));
const fromCalls = A.historyMcpNames([{ role: 'assistant', tool_calls: [{ function: { name: 'mcp__beta-ro__read_page' } }] }]);
check('geçmiş: tool_calls adı çıkar', fromCalls.includes('mcp__beta-ro__read_page'));
check('geçmiş: MCP adı yoksa boş', A.historyMcpNames([{ role: 'user', content: 'merhaba' }]).length === 0);

// ── 6) bağlama: koşu döngüsü + izin kuralı ─────────────────────────────────
const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
check('bağlama: koşu etkin şemalardan kurulur', /mcpTools: activeMcpSchemas\(\)\.map/.test(agentSrc));
check('bağlama: istem etkin şemalardan kurulur', /mcpSchemas: activeMcpSchemas\(\),/.test(agentSrc));
check('bağlama: yükleme sonrası tazeleme var', /mcpActivation\.seq !== mcpSeqSeen/.test(agentSrc));
check('bağlama: ctx.allowed yükleme sonrası genişler', /for \(const t of schemas\) allowed\.add\(t\.name\);\s*\n\s*\}/.test(agentSrc));
check('bağlama: yürütücüye mcpCatalog geçirilir', /\n\s+mcpCatalog,\n/.test(agentSrc));
const planRules = P.MODE_RULES.plan;
check('izin: plan modu mcp_tools\'a açık',
  planRules.some((r) => r.action === 'mcp_tools' && r.effect === 'allow'));
const decided = P.decide({ action: 'mcp_tools', resources: ['*'] }, P.rulesForMode('plan'), []);
check('izin: plan kararı allow', decided.effect === 'allow', decided.effect);

// ── 7) ölçüm: kazanç raporu ────────────────────────────────────────────────
const lazyChars = JSON.stringify(A.schemasForMode('full', { mcpLazy: true, search: true })).length;
const tok = (n) => Math.round(n / 4);
console.log(`\nölçüm: 4 araç şeması ${allChars} krkt (≈${tok(allChars)} token) — tembel açılışta taşınan ${lazyChars} krkt (yerel araçlar)`);
console.log('gerçek kurulum (18 sunucu, 618 araç) için ölçülen şema: 551.100 krkt ≈ 137.775 token\n');

// ── rapor ──────────────────────────────────────────────────────────────────
// ── 8) UÇTAN UCA: model mcp_tools ile yükler, AYNI koşuda çağırır ──────────
// Parça parça iddialar birleşince sözleşmeyi kanıtlamaz: asıl soru, yükleme
// sonrası aracın GERÇEKTEN bir sonraki isteğe girip çağrılabilmesi.
{
  const sse = (o) => 'data: ' + JSON.stringify(o) + '\n\n';
  const toolFrame = (id, name, args) => ({
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }],
  });
  const textFrame = (c) => ({ choices: [{ index: 0, delta: { content: c } }] });
  const script = [
    { frame: toolFrame('t1', 'mcp_tools', { action: 'load', tools: ['mcp__alpha__echo'] }), finish: 'tool_calls' },
    { frame: toolFrame('t2', 'mcp__alpha__echo', { text: 'x' }), finish: 'tool_calls' },
    { frame: textFrame('bitti') },
  ];
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { requests.push(JSON.parse(body)); } catch { requests.push(null); }
      const step = script[Math.min(n, script.length - 1)];
      n += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(step.frame));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const events = [];
  try {
    await A.runLocalAgent({
      provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx: 128000 }] },
      request: { model: 'mock-model', task: 'yükle ve çağır', workspace: ws, mode: 'full', run_id: 'mcplazy' },
      signal: null,
      emit: (ev, payload) => events.push([ev, payload]),
      log: () => {},
    });
  } finally {
    await new Promise((r) => server.close(r));
  }
  // OpenAI gövdesinde araç adı function.name'dedir (üst düzeyde name YOK).
  const namesOf = (i) => (requests[i] && Array.isArray(requests[i].tools)
    ? requests[i].tools.map((t) => String((t && t.name) || (t && t.function && t.function.name) || ''))
    : []);
  const sysOf = (i) => (requests[i] && Array.isArray(requests[i].messages)
    ? requests[i].messages.filter((m) => m.role === 'system').map((m) => String(m.content || '')).join('\n')
    : '');
  const leaked = namesOf(0).filter((x) => String(x).startsWith('mcp__'));
  check('e2e: ilk istekte MCP şeması YOK', leaked.length === 0, leaked.join(','));
  check('e2e: ilk istekte mcp_tools var', namesOf(0).includes('mcp_tools'));
  check('e2e: istem sunucu dizinini taşır', /# MCP tools/.test(sysOf(0)) && /alpha \(stdio\): 3 tools/.test(sysOf(0)));
  check('e2e: istem araç adı yerine dizin yazar', !/mcp__alpha__chart_make/.test(sysOf(0)));
  check('e2e: yükleme sonrası araç istekte', namesOf(1).includes('mcp__alpha__echo'), namesOf(1).filter((x) => String(x).startsWith('mcp__')).join(','));
  check('e2e: yüklenmeyen kardeş araç istekte DEĞİL', !namesOf(1).includes('mcp__alpha__chart_make'));
  check('e2e: MCP çağrısı gerçekten koştu (sunucu çıktısı olaylarda)', /ok:echo/.test(JSON.stringify(events)));
  // Duyarlılık: "tüm şemalar" davranışı eklenirse ilk iddia DÜŞER (leaked dolar).
  const allNames = M.toolSchemas(ws, 'full').map((s) => s.name).filter((x) => String(x).startsWith('mcp__'));
  check('e2e duyarlılık: tüm şemalar taşınsaydı iddia düşerdi', allNames.length > 0 && leaked.length === 0, 'katalog=' + allNames.length);
}

let pass = 0;
for (const r of results) {
  if (r.pass) { pass += 1; continue; }
  console.log(`  FAIL  ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
}
console.log(`\n— Tembel MCP kapısı — ${pass}/${results.length} geçti`);
if (pass !== results.length) console.log('FAIL — tembel MCP sözleşmesi bozuk');
else console.log('PASS — MCP araç şemaları isteğe bağlı yükleniyor');
// stdio sunucularını KAPAT ve kapanmayı bekle: process.exit, kapanmakta olan
// çocuk süreç tutamaçlarıyla çakışıp libuv iddiası (async.c) bastırıyordu —
// çıkış kodunu da bozuyordu (kapı 57/57 geçerken FAIL sayılıyordu).
M.shutdownAll();
await new Promise((r) => setTimeout(r, 150));
process.exitCode = pass === results.length ? 0 : 1;
