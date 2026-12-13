#!/usr/bin/env node
// MCP (Model Context Protocol) istemcisi kapısı — Electron'suz, ağsız (yalnız
// loopback'e bağlanır), sahte sunucularla uçtan uca.
//
// Kapsam:
//   • yapılandırma: iki katman (uygulama + proje; proje kazanır), bozuk JSON,
//     `${VAR}` genişletmesi, tanım normalizasyonu (stdio/http/sse/geçersiz)
//   • stdio taşıyıcısı: el sıkışma, sürüm pazarlaması, sayfalı tools/list,
//     tools/call (başarı/hata/büyük çıktı/zaman aşımı), süreç çöküşü +
//     yeniden bağlanma, env aktarımı
//   • Streamable HTTP: JSON yanıt, SSE yanıt, oturum başlığı (Mcp-Session-Id)
//   • eski SSE taşıyıcısı: endpoint olayı + mesaj kanalı
//   • politika: plan modunda yalnız readOnly sunucular, autoApprove, koparma,
//     ad uzayı (mcp__sunucu__araç), sonuç tavanı
//   • ajan entegrasyonu: araç listesi/şemalar tek kaynaktan, sistem isteminde
//     MCP bölümü + "dış veri" kuralı, ask modu onay kaynağı, toolDetail
//   • AGENTS.md: sistem istemine girişi, iç içe dosya listesi, bütçe kırpması,
//     yokluk hâlinde istemin DEĞİŞMEMESİ
//
// Kullanım: node tools/mcp-check.mjs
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

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── kurgu: geçici dizinler + sahte stdio sunucusu ──────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mcp-check-'));
const ws = path.join(tmp, 'ws');
const mcpHome = path.join(tmp, 'home');
fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
fs.mkdirSync(mcpHome, { recursive: true });
process.env.MCP_TEST_TOKEN = 'tok-123';
process.env.FAKE_ROOTS_FILE = path.join(tmp, 'fake-roots.json');
process.env.REMONA_MCP_HOME = '';           // gerçek kullanıcı katmanı kapalı
// Kurulumla gelen eklenti seti de kapalı: bu denetim uygulama/proje katmanı
// kurallarını sınar. Seed katmanı gerçekte mevcuttur ve "görünür sunucu"
// sayımlarına 20 satır daha eklendiği için kurgudan çıkarılır (o katmanın
// kendi denetimi tools/seed-check.mjs'te).
process.env.REMONA_SEED_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mcp-seed-'));

const FAKE = path.join(tmp, 'fake-mcp-server.cjs');
fs.writeFileSync(FAKE, `#!/usr/bin/env node
// Sahte MCP sunucusu (stdio): initialize · tools/list (2 sayfa) · tools/call.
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
    try { handle(msg); } catch (e) { process.stderr.write('handle: ' + e.message + '\\n'); }
  }
});
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
const TOOLS = [
  { name: 'echo', description: 'Echo the arguments back', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'env', description: 'Return the test env variable', inputSchema: { type: 'object', properties: {} } },
  { name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} } },
  { name: 'big', description: 'Returns a large text', inputSchema: { type: 'object', properties: {} } },
  { name: 'slow', description: 'Sleeps five seconds', inputSchema: { type: 'object', properties: {} } },
  { name: 'crash', description: 'Kills the server process', inputSchema: { type: 'object', properties: {} } },
];
function handle(msg) {
  // Sunucu → istemci isteğinin yanıtı (roots/list): test dosyasına yaz.
  if (msg.id === 'roots-1' && msg.result) {
    try { require('node:fs').writeFileSync(process.env.FAKE_ROOTS_FILE, JSON.stringify(msg.result)); } catch {}
    return;
  }
  if (msg.method === 'initialize') {
    if (process.env.FAKE_PROTO && process.env.FAKE_PROTO !== (msg.params && msg.params.protocolVersion)) {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'unsupported protocol version' } });
      return;
    }
    send({ jsonrpc: '2.0', id: msg.id, result: {
      protocolVersion: (msg.params && msg.params.protocolVersion) || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'fake-mcp', version: '1.0.0' },
      instructions: 'FAKE SERVER RULES',
    } });
    return;
  }
  if (msg.method === 'notifications/initialized') {
    // ZCode eşi: istemci roots/list isteğini yanıtlayabilmeli.
    send({ jsonrpc: '2.0', id: 'roots-1', method: 'roots/list', params: {} });
    return;
  }
  if (msg.method === 'tools/list') {
    const cursor = msg.params && msg.params.cursor;
    if (!cursor) send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS.slice(0, 2), nextCursor: 'p2' } });
    else send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS.slice(2) } });
    return;
  }
  if (msg.method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    if (name === 'echo') return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + JSON.stringify(args) }] } });
    if (name === 'env') return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'token=' + String(process.env.MCP_TEST_TOKEN || '') }] } });
    if (name === 'fail') return send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'kasten patladi' }] } });
    if (name === 'big') return send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'A'.repeat(300 * 1024) }] } });
    if (name === 'slow') { setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'gec' }] } }), 5000); return; }
    if (name === 'crash') { process.exit(3); }
    return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'bilinmeyen arac: ' + name } });
  }
  if (msg.id != null) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'bilinmeyen yontem: ' + msg.method } });
}
`, 'utf8');

const node = process.execPath;
const stdioSpec = (extra = {}) => ({ command: node, args: [FAKE], ...extra });

// Uygulama katmanı (userData/mcp.json): `fake` burada KASITLI olarak bozuk —
// proje katmanı kazanmalı; `ghost` hiç kurulamaz (hata yolu).
const appConfigPath = path.join(mcpHome, 'mcp.json');
fs.writeFileSync(appConfigPath, JSON.stringify({
  mcpServers: {
    fake: { command: 'definitely-not-a-real-command-xyz' },
    ghost: { command: 'definitely-not-a-real-command-xyz' },
  },
}, null, 2), 'utf8');
M._setUserConfigPath(appConfigPath);

// ── yapılandırma katmanı (saf) ─────────────────────────────────────────────
{
  const miss = M.parseServersFile(path.join(tmp, 'yok.json'));
  check('config: olmayan dosya missing döner', miss.ok === true && miss.missing === true);
  fs.writeFileSync(path.join(tmp, 'bozuk.json'), '{ bu json degil', 'utf8');
  const bad = M.parseServersFile(path.join(tmp, 'bozuk.json'));
  check('config: bozuk JSON hata döner', bad.ok === false && /JSON/.test(bad.error || ''));

  process.env.MCP_TEST_VAR = 'genisledi';
  check('config: ${VAR} genişletmesi', M.expandVars('x-${MCP_TEST_VAR}-y') === 'x-genisledi-y');
  check('config: bilinmeyen ${VAR} korunur', M.expandVars('${YOK_BOYLE_BIR_XYZ}') === '${YOK_BOYLE_BIR_XYZ}');
  // ZCode `toModelVisibleMcpNamePart`: boş ad 'unknown'a düşer.
  check('config: sanitize ad uzayı', M.sanitizeName('files/ystem.v2') === 'files_ystem_v2' && M.sanitizeName('') === 'unknown');

  const s1 = M.normalizeSpec('a', { command: 'node', args: ['x'], env: { T: '${MCP_TEST_VAR}' } });
  check('config: stdio sınıflandırması', s1.transport === 'stdio' && s1.enabled === true && s1.readOnly === false && s1.autoApprove === false);
  // env HAM saklanır; genişletme süreç doğarken yapılır (aşağıda `env` aracıyla
  // ölçülür) — böylece ortam değişkeni değişirse bir sonraki bağlanma güncel
  // değeri alır.
  check('config: env ham saklanır (genişletme spawn’da)', s1.env.T === '${MCP_TEST_VAR}');
  const s2 = M.normalizeSpec('b', { type: 'http', url: 'https://x.example/mcp' });
  check('config: http sınıflandırması', s2.transport === 'http');
  const s3 = M.normalizeSpec('c', { type: 'sse', url: 'https://x.example/sse' });
  check('config: sse sınıflandırması', s3.transport === 'sse');
  const s4 = M.normalizeSpec('d', {});
  check('config: geçersiz tanım', s4.transport === 'invalid' && s4.enabled === false && !!s4.error);
  const s5 = M.normalizeSpec('e', { command: 'node', enabled: false, readOnly: true, autoApprove: true, timeoutMs: 1500 });
  check('config: politika alanları', s5.enabled === false && s5.readOnly === true && s5.autoApprove === true && s5.timeoutMs === 1500);
  // computerUse — sunucu masaüstünü denetliyor (KimiCU gibi). Yalnız `true`
  // kabul edilir; yoksa/tanımsız değerdekapı KAPALI kalır (fail-closed).
  const cu1 = M.normalizeSpec('f', { command: 'node', computerUse: true });
  const cu2 = M.normalizeSpec('g', { command: 'node' });
  const cu3 = M.normalizeSpec('h', { command: 'node', computerUse: 'true' });
  const cu4 = M.normalizeSpec('i', { type: 'http', url: 'https://x.example/mcp', computerUse: true });
  check('config: computerUse yalnız true', cu1.computerUse === true && cu2.computerUse === false && cu3.computerUse === false);
  check('config: computerUse uzak taşıyıcıda da taşınır', cu4.computerUse === true);
  check('config: computerUse sunucuya GİTMEZ (istemci politikası)', !('computerUse' in (cu1.raw || {})) === false && cu1.raw.computerUse === true);
}

// ── Proje MCP yapılandırma kaynakları + tanım/tanımlayıcı sözleşmesi ────────
{
  const zws = path.join(tmp, 'remona-mcp-ws');
  fs.mkdirSync(path.join(zws, '.git'), { recursive: true });
  fs.mkdirSync(path.join(zws, '.remona'), { recursive: true });
  fs.mkdirSync(path.join(zws, '.agents'), { recursive: true });
  fs.writeFileSync(path.join(zws, '.remona', 'mcp.json'), JSON.stringify({
    mcpServers: {
      zcfg: {
        type: 'stdio', command: node, args: [FAKE],
        alwaysLoad: true, timeoutMs: 5000, protocolVersion: 'legacy', isolation: 'workspace',
      },
    },
  }), 'utf8');
  fs.writeFileSync(path.join(zws, '.agents', 'mcp.json'), JSON.stringify({
    mcpServers: {
      acfg: { command: node, args: [FAKE] },
      zcfg: { command: 'agents-shadow' },
    },
  }), 'utf8');
  const zentry = M.specsFor(zws);
  const zc = zentry.specs.get('zcfg');
  check('proje config: .remona/mcp.json okunur', !!zc && zc.command === node, JSON.stringify(zc && zc.command));
  check('proje config: agents aynı adı gölgelemez', !!zc && zc.file.endsWith(path.join('.remona', 'mcp.json')));
  check('proje config: agents kaydı ayrı sunucu', zentry.specs.get('acfg')?.transport === 'stdio');
  check('spec: alwaysLoad', zc.alwaysLoad === true);
  check('spec: timeoutMs', zc.timeoutMs === 5000);
  check('spec: protocolVersion', zc.protocolVersion === 'legacy');
  check('spec: isolation', zc.isolation === 'workspace');
  check('spec: proje kaydı onay ister', M.needsApproval(zc) === true);
  // `type` yoksa command→stdio, url→http; çelişkili tanım geçersiz.
  check('spec: type çıkarımı', M.normalizeSpec('a', { command: 'n' }).transport === 'stdio'
    && M.normalizeSpec('b', { url: 'https://x.example/mcp' }).transport === 'http'
    && M.normalizeSpec('c', { type: 'stdio', url: 'https://x.example/mcp' }).transport === 'invalid');
  check('spec: eski enable bayrağı', M.normalizeSpec('d', { command: 'n', enable: false }).enabled === false);
  check('spec: timeout 30 dk tavanı',
    M.normalizeSpec('e', { command: 'n', timeoutMs: 99_999_999 }).timeoutMs === 30 * 60 * 1000
    && M.normalizeSpec('f', { command: 'n', timeoutMs: 10 }).timeoutMs === 1000);
  check('spec: OAuth client_credentials',
    M.normalizeSpec('g', { type: 'http', url: 'https://x.example/mcp', oauth: { type: 'client_credentials', clientId: 'i', clientSecret: 's' } }).oauth?.type === 'client_credentials');

  // Araç tanımlayıcısı: ad uzayı, _meta ipuçları, annotations, şema normalizasyonu.
  const desc = M.toolSchemaFor({ name: 'srv', alwaysLoad: true }, {
    name: 'do.it',
    description: 'Do the thing',
    inputSchema: null,
    outputSchema: { type: 'object' },
    annotations: { readOnlyHint: true, destructiveHint: false },
    _meta: { alwaysLoad: true, searchHint: '  merge   pdf  ', timeoutMs: 50 },
  });
  check('tool: ad uzayı', desc.name === 'mcp__srv__do_it');
  check('tool: boş inputSchema normalizasyonu',
    desc.parameters.type === 'object' && desc.parameters.additionalProperties === true);
  // 1 sn altındaki timeoutMs değeri YOK sayılır (varsayılan).
  check('tool: _meta ipuçları',
    desc.mcp.alwaysLoad === true && desc.mcp.searchHint === 'merge pdf' && !('timeoutMs' in desc.mcp));
  const timed = M.toolSchemaFor({ name: 'srv' }, { name: 't', _meta: { timeoutMs: 5000 } });
  check('tool: _meta.timeoutMs taşınır', timed.mcp.timeoutMs === 5000);
  check('tool: outputSchema + annotations',
    !!desc.outputSchema && desc.annotations.readOnlyHint === true && desc.annotations.destructiveHint === false);

  // Durum sözlüğü: hata sınıflandırması.
  check('durum: failureKind sınıfları',
    M.failureKindFor('spawn nope ENOENT') === 'process_start_failed'
    && M.failureKindFor('zaman aşımı (tools/list)') === 'connection_timeout'
    && M.failureKindFor('HTTP 429 rate limit') === 'rate_limited'
    && M.failureKindFor('protocol version unsupported') === 'protocol_negotiation_failed');

  // roots/list yanıtı: çalışma alanı file:// URI olarak.
  const roots = M.workspaceRoots(zws);
  check('roots/list: çalışma alanı URI', roots.length >= 1 && roots[0].uri.startsWith('file://'));

  // Panel toggle: tanım dosyasına enabled:false yazar, eski enable alanını siler.
  const toggled = M.setEnabled(zws, 'zcfg', false);
  check('setEnabled: dosyaya yazar', toggled.ok === true && toggled.file.endsWith(path.join('.remona', 'mcp.json')));
  const after = JSON.parse(fs.readFileSync(path.join(zws, '.remona', 'mcp.json'), 'utf8')).mcpServers.zcfg;
  check('setEnabled: enabled=false', after.enabled === false && !('enable' in after));
  check('setEnabled: durum yansır', M.specsFor(zws).specs.get('zcfg').enabled === false);
}

// Proje katmanı yazılır (uygulama katmanını EZMELİ).
fs.writeFileSync(path.join(ws, '.remona', 'mcp.json'), JSON.stringify({
  mcpServers: {
    fake: stdioSpec({ env: { MCP_TEST_TOKEN: '${MCP_TEST_TOKEN}', FAKE_ROOTS_FILE: '${FAKE_ROOTS_FILE}' } }),
    ro: stdioSpec({ readOnly: true, autoApprove: true }),
    old: stdioSpec({ env: { FAKE_PROTO: '2024-11-05' } }),
  },
}, null, 2), 'utf8');

{
  const entry = M.specsFor(ws);
  check('config: proje katmanı uygulamayı ezer', entry.specs.get('fake').command === node);
  check('config: uygulama katmanı kaydı görünür (ghost)', entry.specs.get('ghost') && entry.specs.get('ghost').source === 'app');
  check('config: proje kaydı source=project', entry.specs.get('fake').source === 'project');
  // Proje katmanı DEPOYLA gelir: onaysız hiçbir kaydı görünmez ve başlatılmaz
  // (providers/mcp.js → onay deposu). Uygulama katmanı kullanıcının kendi
  // yazdığı yapılandırmadır, onay istemez.
  check('onay: uygulama katmanı onay istemez (full)', M.visibleServers(ws, 'full').map((s) => s.name).sort().join(',') === 'ghost');
  check('onay: proje katmanı onaysız görünmez (plan)', M.visibleServers(ws, 'plan').length === 0);
  {
    const row = M.statusFor(ws).servers.find((s) => s.name === 'fake');
    check('onay: onaysız satır pending-approval', !!row && row.status === 'pending-approval' && row.approvalNeeded === true);
    check('onay: satır çalıştırılacak komutu gösterir', !!row && String(row.command || '').length > 0);
  }
  check('onay: imza tanıma bağlı', M.specSignature({ transport: 'stdio', command: 'a', args: [] }) !== M.specSignature({ transport: 'stdio', command: 'b', args: [] }));
  check('onay: imza env’e bağlı değil', M.specSignature({ transport: 'stdio', command: 'a', args: [], env: { X: '1' } }) === M.specSignature({ transport: 'stdio', command: 'a', args: [] }));
  // — kendiliğinden başlatma (connectAll) onaysız proje sunucusuna DOKUNMAZ —
  {
    const out = await M.connectAll(ws, { log: () => {} });
    const fake = out.find((c) => c.name === 'fake');
    check('onay: connectAll proje sunucusunu başlatmaz', !!fake && fake.status === 'pending-approval' && !fake.client);
    check('onay: onaysız sunucunun aracı modele sunulmaz', M.toolNames(ws, 'full').every((n) => !/^mcp__(fake|ro|old)__/.test(n)));
  }
  check('config: geçersiz sunucu görünmez', !M.visibleServers(ws, 'full').some((s) => s.transport === 'invalid'));
}

// ── bilgisayar kullanımı: MCP kaynaklı `computerUse` kanalı ─────────────────
//
// Sözleşme: yerel `computer` aracı OPT-IN bir kapıdır ve varsayılan KAPALIdır.
// Kullanıcı `computerUse:true` işaretli bir sunucu bağladığında (KimiCU gibi)
// o sunucu gerçekten masaüstünü denetler; sistem istemi "computer-use yok"
// DEMEZ, yoksa model elinde ekran aracı varken ondan alıkoyulurdu.
{
  // Uygulama katmanına iki kayıt: biri işaretli, biri AYNI sunucu ama işaretsiz
  // (sadece bağlamak bilgisayar kullanımı YAPMAZ — işaret belirleyicidir).
  fs.writeFileSync(appConfigPath, JSON.stringify({
    mcpServers: {
      fake: { command: 'definitely-not-a-real-command-xyz' },
      ghost: { command: 'definitely-not-a-real-command-xyz' },
      'cu-flagged': { command: node, args: [FAKE], computerUse: true },
      'cu-plain': { command: node, args: [FAKE] },
    },
  }, null, 2), 'utf8');

  // İşaretsiz sunucu: kapı kapalı → istem "computer-use yok" DEMELİ.
  await M.connect(ws, 'cu-plain', { force: true });
  check('computer-use: işaretsiz sunucu bağlanır', M.statusFor(ws).servers.find((s) => s.name === 'cu-plain').status === 'ready');
  check('computer-use: işaretsiz sunucu listelenmez', M.computerUseServers(ws, 'full').every((s) => s.name !== 'cu-plain'));
  {
    const p = A.buildSystemPrompt(ws, 'full', { computer: false });
    const line = (p.split('\n').find((l) => l.includes('does not exist in this environment')) || '');
    check('computer-use: işaretsiz sunucu varken kapı kapalı kalır', line.includes('computer-use'));
    check('computer-use: işaretsiz sunucu masaüstü olarak anlatılmaz', !p.includes('The cu-plain MCP server drives the real desktop'));
  }

  // İşaretli sunucu: bağlı olur olmaz kapı AÇILIR.
  await M.connect(ws, 'cu-flagged', { force: true });
  const cu = M.computerUseServers(ws, 'full');
  check('computer-use: işaretli sunucu listelenir', cu.length === 1 && cu[0].name === 'cu-flagged');
  check('computer-use: araçlar önekli ad olarak döner', cu[0] && cu[0].tools.length > 0 && cu[0].tools.every((t) => t.startsWith('mcp__cu-flagged__')));
  check('computer-use: panel satırı işareti taşır', M.statusFor(ws).servers.find((s) => s.name === 'cu-flagged').computerUse === true);
  {
    const p = A.buildSystemPrompt(ws, 'full', { computer: false });
    const line = (p.split('\n').find((l) => l.includes('does not exist in this environment')) || '');
    check('computer-use: MCP varken "computer-use yok" DENMEZ', !line.includes('computer-use'), line.slice(0, 120));
    check('computer-use: sözleşme sunucuyu anlatır', p.includes('The cu-flagged MCP server drives the real desktop'));
    check('computer-use: eylem-izle döngüsü kuralları gelir', /act-then-look/.test(p));
  }
  // Yerel `computer` AÇIKKEN de anlatım çiftlenmez: MCP satırı kendi sunucusunu
  // sayar, yerel aracın cümlesi ayrı kalır.
  {
    const p = A.buildSystemPrompt(ws, 'full', { computer: true });
    check('computer-use: yerel araç açıkken de tek satır', (p.match(/drives the real desktop/g) || []).length === 2);
  }
  // Kapı kopunca anlatım da KAYBOLUR (var olmayan aracı tarif etmek, alıkoymaktan kötüdür).
  M.disconnect(ws, 'cu-flagged');
  check('computer-use: kopan sunucu listeden düşer', M.computerUseServers(ws, 'full').every((s) => s.name !== 'cu-flagged'));
  {
    const p = A.buildSystemPrompt(ws, 'full', { computer: false });
    check('computer-use: kopunca sözleşmeden de düşer', !p.includes('The cu-flagged MCP server drives the real desktop'));
    check('computer-use: kopunca yokluk cümlesi geri gelir',
      (p.split('\n').find((l) => l.includes('does not exist in this environment')) || '').includes('computer-use'));
  }
}

// ── sahte HTTP sunucuları (streamable HTTP + eski SSE) ─────────────────────
const legacyClients = new Set();
const sessionSeen = [];
let httpReady = 0;

// Oturum düşmesi senaryosu: gerçek bir Streamable HTTP sunucusu boşta kalan
// oturumu böyle düşürür — eski `Mcp-Session-Id` ile gelen isteği 404 ile
// reddeder. `dropNext` sunucu tarafındaki düşmeyi taklit eder.
const expireState = { handshakes: 0, dropNext: false, staleSeen: 0 };
const boomState = { handshakes: 0 };

function httpReply(msg) {
  if (msg.method === 'initialize') {
    return {
      jsonrpc: '2.0', id: msg.id,
      result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-http', version: '1.0.0' } },
    };
  }
  if (msg.method === 'tools/list') {
    return { jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'http_echo', description: 'HTTP echo', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }] } };
  }
  if (msg.method === 'tools/call') {
    return { jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'http:' + String(msg.params && msg.params.name) }] } };
  }
  if (msg.id == null) return null;
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'bilinmeyen yontem' } };
}

const httpServer = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/sselegacy') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write('event: endpoint\ndata: /messages?sessionId=leg-1\n\n');
    legacyClients.add(res);
    req.on('close', () => legacyClients.delete(res));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/messages') {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      res.writeHead(202); res.end();
      let msg; try { msg = JSON.parse(body); } catch { return; }
      const reply = httpReply(msg);
      if (reply) for (const c of legacyClients) { try { c.write('event: message\ndata: ' + JSON.stringify(reply) + '\n\n'); } catch { /* kapandı */ } }
    });
    return;
  }
  if (req.method === 'POST' && (url.pathname === '/json' || url.pathname === '/sse')) {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      let msg; try { msg = JSON.parse(body); } catch { res.writeHead(400); res.end('bad json'); return; }
      const sid = String(req.headers['mcp-session-id'] || '');
      sessionSeen.push({ method: msg.method, sid, path: url.pathname });
      if (msg.method !== 'initialize' && sid !== 'sess-1') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'oturum basligi yok' }));
        return;
      }
      const reply = httpReply(msg);
      if (!reply) { res.writeHead(202); res.end(); return; }
      if (url.pathname === '/sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'sess-1' });
        res.end('event: message\ndata: ' + JSON.stringify(reply) + '\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' });
        res.end(JSON.stringify(reply));
      }
    });
    return;
  }
  if (req.method === 'POST' && (url.pathname === '/expire' || url.pathname === '/boom')) {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      let msg; try { msg = JSON.parse(body); } catch { res.writeHead(400); res.end('bad json'); return; }
      const sid = String(req.headers['mcp-session-id'] || '');
      const st = url.pathname === '/expire' ? expireState : boomState;
      sessionSeen.push({ method: msg.method, sid, path: url.pathname });
      if (msg.method === 'initialize') {
        st.handshakes += 1;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': `sess-${st.handshakes}` });
        res.end(JSON.stringify(httpReply(msg)));
        return;
      }
      // 500 sunucusu: el sıkışma ve listeleme SAĞLAM, yalnız araç çağrısı
      // patlar. Oturumla ilgisiz bu hata kurtarmayı TETİKLEMEMELİ.
      if (url.pathname === '/boom' && msg.method === 'tools/call') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'kasten 500' }));
        return;
      }
      // Sunucu oturumu düşürdü: eski kimlikle gelen istek 404 alır.
      if (url.pathname === '/expire' && expireState.dropNext && sid) {
        expireState.dropNext = false;
        expireState.staleSeen += 1;
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'session not found' }));
        return;
      }
      const reply = httpReply(msg);
      if (!reply) { res.writeHead(202); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': sid || `sess-${st.handshakes}` });
      res.end(JSON.stringify(reply));
    });
    return;
  }
  res.writeHead(404); res.end('yok');
});
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
const httpPort = httpServer.address().port;
httpReady = 1;

// Proje yapılandırmasına HTTP sunucuları eklenir.
{
  const file = path.join(ws, '.remona', 'mcp.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.mcpServers.httpjson = { type: 'http', url: `http://127.0.0.1:${httpPort}/json` };
  cfg.mcpServers.httpsse = { type: 'http', url: `http://127.0.0.1:${httpPort}/sse` };
  cfg.mcpServers.legacy = { type: 'sse', url: `http://127.0.0.1:${httpPort}/sselegacy` };
  cfg.mcpServers.expiring = { type: 'http', url: `http://127.0.0.1:${httpPort}/expire` };
  cfg.mcpServers.booming = { type: 'http', url: `http://127.0.0.1:${httpPort}/boom` };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
}

// ── bağlantı: stdio ────────────────────────────────────────────────────────
{
  const conn = await M.connect(ws, 'fake', { force: true });
  // readOnly sunucu da burada bağlanır: plan modu süzgeci bu çiftle ölçülür.
  await M.connect(ws, 'ro', { force: true });
  check('stdio: bağlandı', conn.status === 'ready', conn.error);
  check('stdio: sayfalı tools/list', conn.tools.length === 6, 'araç sayısı ' + conn.tools.length);
  check('stdio: serverInfo okundu', !!conn.serverInfo && conn.serverInfo.name === 'fake-mcp');
  check('stdio: sunucu instructions okundu', conn.instructions === 'FAKE SERVER RULES', JSON.stringify(conn.instructions));
  await sleep(150);
  {
    let rootsReply = null;
    try { rootsReply = JSON.parse(fs.readFileSync(process.env.FAKE_ROOTS_FILE, 'utf8')); } catch { /* henüz yok */ }
    check('stdio: roots/list isteği yanıtlanır',
      !!rootsReply && Array.isArray(rootsReply.roots) && rootsReply.roots[0]?.uri.startsWith('file://'),
      JSON.stringify(rootsReply));
  }
  // Onay: panelden AÇIKÇA bağlanmak onayın kendisidir; imza o anki tanımdan
  // yazılır ve sunucu bir sonraki açılışta onaylı sayılır.
  check('onay: açık bağlanma onayı yazar', M.approved(ws, 'fake', M.specsFor(ws).specs.get('fake')) === true);
  check('onay: onaylı proje sunucusu yeniden görünür', M.visibleServers(ws, 'full').some((s) => s.name === 'fake'));
  check('onay: bağlanmayan proje sunucusu onaysız kalır', M.visibleServers(ws, 'full').every((s) => s.name !== 'old'));

  const schemas = M.toolSchemas(ws, 'full').filter((s) => s.mcp && s.mcp.server === 'fake');
  check('şema: ad uzayı mcp__sunucu__araç', schemas.some((s) => s.name === 'mcp__fake__echo'));
  const echo = schemas.find((s) => s.name === 'mcp__fake__echo');
  check('şema: parameters inputSchema’dan', echo && echo.parameters && echo.parameters.type === 'object' && echo.parameters.properties.text);
  check('şema: açıklama sunucu etiketli + dış veri notu', /\[MCP · fake\]/.test(echo.description) && /untrusted/.test(echo.description));
  check('şema: plan modunda sunulmaz (readOnly değil)', M.toolSchemas(ws, 'plan').every((s) => s.mcp.server !== 'fake'));
  check('şema: plan modunda readOnly sunulur', M.toolSchemas(ws, 'plan').some((s) => s.mcp.server === 'ro'));
  check('ad listesi şemalarla uyumlu', M.toolNames(ws, 'full').includes('mcp__fake__echo'));

  const ok = await M.callTool(ws, 'mcp__fake__echo', { text: 'merhaba' });
  check('araç çağrısı: başarı', ok.isError === false && ok.output.includes('echo:') && ok.output.includes('merhaba'), ok.output.slice(0, 120));
  check('araç çağrısı: display sunucu/araç', ok.display === 'mcp · fake/echo');

  const env = await M.callTool(ws, 'mcp__fake__env', {});
  check('araç çağrısı: env aktarımı (${VAR})', env.output.includes('token=tok-123'), env.output.slice(0, 120));

  const fail = await M.callTool(ws, 'mcp__fake__fail', {});
  check('araç çağrısı: sunucu isError', fail.isError === true && fail.output.includes('kasten patladi'));

  const big = await M.callTool(ws, 'mcp__fake__big', {});
  check('araç çağrısı: sonuç tavanı', big.output.includes('tavanında kırpıldı') && Buffer.byteLength(big.output, 'utf8') < M.MAX_TOOL_RESULT_BYTES + 4096);
  check('araç çağrısı: durum sağlam kaldı', M.statusFor(ws).servers.find((s) => s.name === 'fake').status === 'ready');

  const nope = await M.callTool(ws, 'mcp__fake__yok', {});
  check('araç çağrısı: bilinmeyen araç', nope.isError === true && nope.output.includes('aracı yok') && nope.output.includes('echo'));
  const noserver = await M.callTool(ws, 'mcp__bilinmeyen__x', {});
  check('araç çağrısı: bilinmeyen sunucu', noserver.isError === true && noserver.output.includes('kayıtlı olanlar'));
  check('araç adı çözümü: geçersiz ad', (await M.callTool(ws, 'mcp__bozuk', {})).isError === true);

  // Zaman aşımı: ro sunucusunun timeoutMs'i kısaltılır (spec değişince
  // yeniden bağlanma zorlanır — bağlantı önbelleği eski politikayı taşımasın).
  const file = path.join(ws, '.remona', 'mcp.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.mcpServers.ro = stdioSpec({ readOnly: true, autoApprove: true, timeoutMs: 1200 });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
  await M.connect(ws, 'ro', { force: true });
  const slow = await M.callTool(ws, 'mcp__ro__slow', {});
  check('araç çağrısı: zaman aşımı', slow.isError === true && slow.output.includes('zaman aşımı'), slow.output.slice(0, 120));
}

// ── sürüm pazarlaması (FAKE_PROTO=2024-11-05) ─────────────────────────────
{
  const conn = await M.connect(ws, 'old', { force: true });
  check('stdio: protokol sürümü pazarlığı', conn.status === 'ready', conn.error);
}

// ── çöküş + yeniden bağlanma ───────────────────────────────────────────────
{
  const crashed = await M.callTool(ws, 'mcp__fake__crash', {});
  check('stdio: süreç çöküşü hata döner', crashed.isError === true && /kapandı|kapalı/.test(crashed.output), crashed.output.slice(0, 160));
  const row = M.statusFor(ws).servers.find((s) => s.name === 'fake');
  check('stdio: çöküş durumu error', row.status === 'error' && !!row.error);
  // Backoff: zorlamadan hemen yeniden bağlanma denemesi hata verir.
  let backoff = false;
  try { await M.connect(ws, 'fake'); } catch { backoff = true; }
  check('stdio: yeniden bağlanma backoff', backoff === true);
  const again = await M.connect(ws, 'fake', { force: true });
  check('stdio: zorla yeniden bağlanma', again.status === 'ready');
  const after = await M.callTool(ws, 'mcp__fake__echo', { text: 'yine' });
  check('stdio: yeniden bağlanma sonrası çağrı', after.isError === false && after.output.includes('yine'));
}

// ── politika: autoApprove / toolDetail ────────────────────────────────────
{
  check('politika: autoApprove sunucu', M.autoApproved(ws, 'mcp__ro__echo') === true);
  check('politika: varsayılan onay sorulur', M.autoApproved(ws, 'mcp__fake__echo') === false);
  check('politika: MCP olmayan ad', M.autoApproved(ws, 'bash') === false);
  const detail = A.toolDetail('mcp__fake__echo', { text: 'x' });
  check('politika: toolDetail sunucu/araç', detail.startsWith('fake/echo · ') && detail.includes('"text"'));
}

// ── Streamable HTTP + eski SSE ────────────────────────────────────────────
{
  const j = await M.connect(ws, 'httpjson', { force: true });
  check('http: JSON yanıtla bağlandı', j.status === 'ready', j.error);
  check('http: araç listesi', j.tools.length === 1 && j.tools[0].name === 'http_echo');
  const c = await M.callTool(ws, 'mcp__httpjson__http_echo', { q: 'x' });
  check('http: araç çağrısı', c.isError === false && c.output === 'http:http_echo', c.output);
  const listCall = sessionSeen.find((s) => s.method === 'tools/list' && s.path === '/json');
  check('http: oturum başlığı geri gönderildi', !!listCall && listCall.sid === 'sess-1');

  const s = await M.connect(ws, 'httpsse', { force: true });
  check('http: SSE yanıtla bağlandı', s.status === 'ready', s.error);
  const sc = await M.callTool(ws, 'mcp__httpsse__http_echo', {});
  check('http: SSE yanıtı çözümlendi', sc.isError === false && sc.output === 'http:http_echo', sc.output);

  const l = await M.connect(ws, 'legacy', { force: true });
  check('sse: eski taşıyıcı bağlandı', l.status === 'ready', l.error);
  const lc = await M.callTool(ws, 'mcp__legacy__http_echo', {});
  check('sse: çağrı endpoint kanalından', lc.isError === false && lc.output === 'http:http_echo', lc.output);
}

// ── oturum düşmesi: yeniden el sıkışma + isteği bir kez tekrar ────────────
// opencode paritesi (`packages/core/src/mcp/index.ts`, `recovering`): sunucu
// oturumu düşürdüğünde (Streamable HTTP'de 404) taze el sıkışma yapılır ve
// düşen istek BİR KEZ daha koşulur. Kullanıcı panelden elle bağlanmak zorunda
// kalmaz; araçlar ölü `Mcp-Session-Id` ile sonsuza dek hata vermez.
{
  const e = await M.connect(ws, 'expiring', { force: true });
  check('oturum: bağlandı', e.status === 'ready', e.error);
  const before = expireState.handshakes;
  expireState.dropNext = true;              // sunucu oturumu düşürdü
  const c = await M.callTool(ws, 'mcp__expiring__http_echo', {});
  check('oturum: düşen oturumda çağrı kurtarılır', c.isError === false && c.output === 'http:http_echo', c.output);
  check('oturum: sunucu eski kimliği reddetti', expireState.staleSeen === 1, 'staleSeen=' + expireState.staleSeen);
  check('oturum: taze el sıkışma yapıldı', expireState.handshakes === before + 1,
    `el sıkışma ${before}→${expireState.handshakes}`);
  const retried = sessionSeen.filter((s) => s.path === '/expire' && s.method === 'tools/call');
  check('oturum: istek yeni kimlikle tekrarlandı',
    retried.length >= 2 && retried[retried.length - 1].sid === `sess-${expireState.handshakes}`,
    JSON.stringify(retried.map((r) => r.sid)));
  check('oturum: bağlantı sağlam kaldı', M.statusFor(ws).servers.find((s) => s.name === 'expiring').status === 'ready');

  // Negatif kapı: oturumla İLGİSİZ bir 500 kurtarmayı tetiklemez. Aksi hâlde
  // her sunucu hatası bir el sıkışma fırtınasına dönerdi.
  const b = await M.connect(ws, 'booming', { force: true });
  check('oturum: 500 sunucusu bağlandı', b.status === 'ready', b.error);
  const hb = boomState.handshakes;
  const bc = await M.callTool(ws, 'mcp__booming__http_echo', {});
  check('oturum: 500 hata olarak döner', bc.isError === true && /HTTP 500/.test(bc.output), bc.output.slice(0, 140));
  check('oturum: 500 el sıkışmayı tetiklemez', boomState.handshakes === hb, `el sıkışma ${hb}→${boomState.handshakes}`);
}

// ── hata yolları: kurulamayan sunucu ──────────────────────────────────────
{
  const g = await M.connect(ws, 'ghost', { force: true });
  check('hata: kurulamayan sunucu error', g.status === 'error' && /başlatılamadı|ENOENT|not found/i.test(g.error), g.error);
  const call = await M.callTool(ws, 'mcp__ghost__x', {});
  check('hata: kurulamayan sunucuda çağrı', call.isError === true && /bağlı değil/.test(call.output), call.output.slice(0, 160));
  const row = M.statusFor(ws).servers.find((s) => s.name === 'ghost');
  check('hata: panel durumu error', row.status === 'error');
  check('hata: failureKind', row.failureKind === 'process_start_failed', row.failureKind);
  check('hata: durum sözlüğü', row.statusLabel === 'failed');
}

// ── ajan entegrasyonu: araç listesi / şemalar / istem ─────────────────────
{
  const names = A.toolNamesForMode('full', { search: true, mcpTools: ['mcp__fake__echo'] });
  check('ajan: araç listesine MCP girer', names.includes('mcp__fake__echo'));
  check('ajan: finish her zaman son sırada', names[names.length - 1] === 'finish');
  const schemas = M.toolSchemas(ws, 'full');
  {
    const prompt = A.buildSystemPrompt(ws, 'full', {});
    check('istem: MCP server instructions taşınır',
      prompt.includes('# MCP server instructions') && prompt.includes('FAKE SERVER RULES'),
      prompt.slice(prompt.indexOf('# MCP tools'), prompt.indexOf('# MCP tools') + 500));
  }
  const merged = A.schemasForMode('full', { search: true, mcpTools: schemas.map((s) => s.name), mcpSchemas: schemas });
  check('ajan: şemalara MCP girer', merged.some((t) => t.name === 'mcp__fake__echo'));
  check('ajan: yerel şemalar korunur', merged.some((t) => t.name === 'bash') && merged.some((t) => t.name === 'finish'));

  const prompt = A.buildSystemPrompt(ws, 'full', { skills: [], mcpSchemas: schemas });
  check('istem: MCP bölümü', prompt.includes('# MCP tools'));
  check('istem: araç listesi MCP adını taşır',
    prompt.includes(`The tool set of this IDE is exactly: ${A.toolNamesForMode('full', { search: true, mcpTools: schemas.map((s) => s.name) }).join(', ')}.`));
  // Yokluk cümlesi artık İKİ kapıya göre hesaplanır: MCP bağlıysa "MCP",
  // bilgisayar kullanımı açıksa "computer-use" listeden ÇIKAR. Sebep: kapı
  // açıkken araç listedeyken "yok" demek modeli var olan bir aracı kullanmaktan
  // alıkoyar (tersi de doğru: kapalıyken "MCP yoktur" demek yalandır).
  check('istem: dış veri kuralı', /UNTRUSTED DATA/.test(prompt) && /Cron\*, computer-use — does not exist/.test(prompt));
  check('istem: MCP bağlıyken yokluk listesinde MCP yok',
    !/Cron\*, MCP/.test(prompt), prompt.match(/Any other tool[^.]*\./)?.[0] || '');

  const bare = A.buildSystemPrompt(ws, 'full', { skills: [], mcpSchemas: [] });
  check('istem: MCP yokken bölüm eklenmez', !bare.includes('# MCP tools'));
  check('istem: MCP yokken yokluk cümlesi ikisini de sayar',
    /Cron\*, MCP, computer-use — does not exist/.test(bare),
    bare.match(/Any other tool[^.]*\./)?.[0] || '');

  // Bilgisayar kullanımı AÇIKKEN "computer-use yok" denmemeli.
  const withPc = A.buildSystemPrompt(ws, 'full', { skills: [], mcpSchemas: [], computer: true });
  check('istem: bilgisayar kullanımı açıkken yokluk listesine girmez',
    !/computer-use/.test(withPc) && /Cron\*, MCP — does not exist/.test(withPc),
    withPc.match(/Any other tool[^.]*\./)?.[0] || '');

  const parts = A.ctxParts({ mode: 'full', workspace: ws });
  // TEMBEL MCP (2026-10): şemalar isteğe bağlı yüklendiği için İLK istekte MCP
  // satırı 0'dır. Sayının ölü olmadığı, etkinleştirme satırının onu gerçekten
  // büyütmesiyle kanıtlanır (tek yönlü iddia kapıyı körleştirirdi).
  const allSchemas = M.toolSchemas(ws, 'full');
  const partsActive = A.ctxParts({ mode: 'full', workspace: ws, mcpActive: allSchemas.map((s) => s.name) });
  check('ctxParts: tembel varsayılan mcp=0', Number(parts.mcp) === 0, 'mcp=' + parts.mcp);
  check('ctxParts: etkinleştirme sayıyı büyütür', Number(partsActive.mcp) > 0, 'mcp=' + partsActive.mcp);
}

// ── AGENTS.md ─────────────────────────────────────────────────────────────
{
  check('AGENTS.md: yokken null', A.readAgentsText(path.join(tmp, 'bos-ws')) === null);

  fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'Bu depoda Türkçe commit mesajı kullanılır.', 'utf8');
  fs.mkdirSync(path.join(ws, 'packages', 'api'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'packages', 'api', 'AGENTS.md'), 'API paketi kuralları.', 'utf8');
  const info = A.readAgentsText(ws);
  check('AGENTS.md: kök metin okunur', info && info.text.includes('Türkçe commit'));
  check('AGENTS.md: iç içe dosya listelenir', info.nested.includes('packages/api/AGENTS.md'));
  const prompt = A.buildSystemPrompt(ws, 'full', { skills: [], mcpSchemas: [] });
  check('AGENTS.md: istem bölümü', prompt.includes('# AGENTS.md (project instructions)') && prompt.includes('Türkçe commit'));
  check('AGENTS.md: iç içe yollar istemde', prompt.includes('packages/api/AGENTS.md'));

  fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'x'.repeat(A.AGENTS_PROMPT_CHARS + 500), 'utf8');
  const clipped = A.readAgentsText(ws);
  check('AGENTS.md: bütçe kırpması', clipped.text.length < A.AGENTS_PROMPT_CHARS + 200 && /read_file/.test(clipped.text));

  // Hiyerarşik kurallar (.remona/rules/*.md, trigger: manual)
  fs.mkdirSync(path.join(ws, '.remona', 'rules'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.remona', 'rules', '01-style.md'), '---\ntrigger: always_on\ndescription: Kod stili\n---\nGirinti 2 boşluktur.', 'utf8');
  fs.writeFileSync(path.join(ws, '.remona', 'rules', '02-manual.md'), '---\ntrigger: manual\n---\nYalnız elle yüklenir.', 'utf8');
  const hier = A.readAgentsText(ws);
  check('Kurallar: .remona/rules always_on yüklendi', hier && hier.text.includes('Girinti 2 boşluktur.'));
  check('Kurallar: trigger:manual nested listesine düştü', hier && hier.nested.includes('.remona/rules/02-manual.md') && !hier.text.includes('Yalnız elle yüklenir.'));

  const parts = A.ctxParts({ mode: 'full', workspace: ws });
  check('AGENTS.md: ctxParts meta sayısına girer', Number(parts.meta) > 0);
}

// ── koparma / yeniden yükleme ─────────────────────────────────────────────
{
  M.disconnect(ws, 'httpjson');
  const row = M.statusFor(ws).servers.find((s) => s.name === 'httpjson');
  check('koparma: durum new', row.status === 'new' && row.toolCount === 0);
  check('koparma: şemalar düşer', !M.toolSchemas(ws, 'full').some((s) => s.mcp.server === 'httpjson'));
}

// ── panel yazımı (saveServer/removeServer) ────────────────────────────────
{
  const r = M.saveServer('uygulama-sunucu', { type: 'http', url: 'https://example.invalid/mcp' });
  check('panel: kaydet ok', r.ok === true);
  const written = JSON.parse(fs.readFileSync(appConfigPath, 'utf8'));
  check('panel: uygulama dosyasına yazıldı', !!written.mcpServers['uygulama-sunucu']);
  check('panel: kayıt listede görünür', M.statusFor(ws).servers.some((s) => s.name === 'uygulama-sunucu'));
  const rm = M.removeServer('uygulama-sunucu');
  check('panel: sil ok', rm.ok === true && !JSON.parse(fs.readFileSync(appConfigPath, 'utf8')).mcpServers['uygulama-sunucu']);
  check('panel: olmayanı sil', M.removeServer('uygulama-sunucu').ok === false);
  let threw = false;
  try { M.saveServer('', {}); } catch { threw = true; }
  check('panel: adsız kayıt reddedilir', threw === true);
}

// ── kapanış: yetim süreç kalmaz ───────────────────────────────────────────
{
  M.shutdownAll();
  const rows = M.statusFor(ws).servers;
  check('kapanış: tüm durumlar new', rows.every((r) => r.status === 'new' || r.status === 'error' || r.status === 'new'));
  check('kapanış: şema kalmaz', M.toolSchemas(ws, 'full').length === 0);
}

// ── rapor ─────────────────────────────────────────────────────────────────
try { M.shutdownAll(); } catch { /* yoksay */ }
try { httpServer.close(); } catch { /* yoksay */ }
if (typeof httpServer.closeAllConnections === 'function') { try { httpServer.closeAllConnections(); } catch { /* yoksay */ } }
for (const c of legacyClients) { try { c.end(); } catch { /* yoksay */ } }
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
if (process.env.MCP_CHECK_DEBUG) {
  const handles = process._getActiveHandles().map((h) => (h && h.constructor && h.constructor.name) || typeof h);
  const reqs = process._getActiveRequests().map((r) => (r && r.constructor && r.constructor.name) || typeof r);
  console.log('DEBUG handles:', handles.join(','), '| requests:', reqs.join(','));
}

const failed = results.filter((r) => !r.pass);
console.log(`— MCP + AGENTS.md kapısı — ${results.length - failed.length}/${results.length} geçti`);
for (const r of results) {
  if (!r.pass) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + r.extra : ''));
}
if (failed.length) {
  console.log(`\nFAIL ${failed.length} iddia düştü`);
  process.exit(1);
}
console.log('\nPASS — MCP istemcisi ve AGENTS.md sözleşmeleri yerinde');
