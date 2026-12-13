#!/usr/bin/env node
// MCP KAYNAK (resource) denetimi — sahte stdio MCP sunucusuyla uçtan uca.
//
// providers/mcp.js resource yüzeyi + providers/agent.js `list_mcp_resources`
// ve `read_mcp_resource` araçları. opencode `core/mcp/index.ts` +
// `core/tool/plugin/mcp-resource.ts` eşi; sözleşmeler:
//
//   Resource         { server, name, uri, description?, mimeType? }
//   ResourceTemplate { server, name, uriTemplate, description?, mimeType? }
//   ResourceCatalog  { resources[], templates[] }   (sunucu→ad→uri sıralı)
//   ResourceContent  { server, uri, contents: text|blob }
//   resources/list · resources/templates/list · resources/read
//
// Kullanım: node tools/mcpresource-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const M = require(path.join(appDir, 'providers', 'mcp.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);

// ── sahte stdio MCP sunucusu ───────────────────────────────────────────────
// Gerçek JSON-RPC satır protokolü: tek satır JSON oku, tek satır JSON yaz.
const RESOURCE_DOC = 'docs://kilavuz/ilk';
function makeServer({ supportsResources = true, supportsTemplates = true, big = false } = {}) {
  const pad = big ? 500000 : 0;
  return [
    'const readline = require("readline");',
    'const rl = readline.createInterface({ input: process.stdin });',
    'const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");',
    `const RESOURCES = ${JSON.stringify([
      { server: 'x', name: 'kilavuz/ilk', uri: 'docs://kilavuz/ilk', description: 'Başlangıç belgesi', mimeType: 'text/markdown' },
      { server: 'x', name: 'toplantı/2', uri: 'docs://toplanti/2', mimeType: 'text/plain' },
    ])};`,
    'rl.on("line", (line) => {',
    '  let msg; try { msg = JSON.parse(line); } catch { return; }',
    '  if (!msg || !msg.id) return;',
    `  const id = msg.id;`,
    `  if (msg.method === "initialize") { return send({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", serverInfo: { name: "kaynak-sunucu", version: "1.0.0" }, capabilities: { tools: {}, resources: {} } } }); }`,
    `  if (msg.method === "tools/list") { return send({ jsonrpc: "2.0", id, result: { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object", properties: {} } }] } }); }`,
    `  if (msg.method === "resources/list") {`,
    `    if (${supportsResources ? 'false' : 'true'}) return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "resources yok" } });`,
    '    return send({ jsonrpc: "2.0", id, result: { resources: RESOURCES } });',
    '  }',
    `  if (msg.method === "resources/templates/list") {`,
    `    if (${supportsTemplates ? 'false' : 'true'}) return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "template yok" } });`,
    `    return send({ jsonrpc: "2.0", id, result: { resourceTemplates: [{ name: "kayıt", uriTemplate: "db://kayit/{id}", description: "Tek kayıt", mimeType: "application/json" }] } });`,
    '  }',
    '  if (msg.method === "resources/read") {',
    `    const uri = (msg.params && msg.params.uri) || "";`,
    `    if (uri === "docs://kilavuz/ilk") {`,
    `      const body = ${JSON.stringify('# Kılavuz\n\nBirinci bölüm.\nİkinci bölüm.\n')};`,
    '      return send({ jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "text/markdown", text: body + "y".repeat(' + pad + ') }] } });',
    '    }',
    `    if (uri === "docs://toplanti/2") {`,
    '      return send({ jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "image/png", blob: "iVBORw0KGgo=" }, { uri, text: "not metni" }] } });',
    '    }',
    `    if (uri === "db://kayit/7") { return send({ jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "application/json", text: '{"id":7}' }] } }); }`,
    '    return send({ jsonrpc: "2.0", id, error: { code: -32002, message: "kaynak bulunamadı" } });',
    '  }',
    '  if (msg.method === "tools/call") { return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "pong" }] } }); }',
    '  return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "bilinmeyen yöntem: " + msg.method } });',
    '});',
  ].join('\n');
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mcpres-'));
const serverFile = path.join(tmp, 'kaynak-sunucu.js');
const mcpFile = path.join(tmp, '.remona', 'mcp.json');
fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
const writeServer = (opts) => {
  fs.writeFileSync(serverFile, makeServer(opts), 'utf8');
  fs.writeFileSync(mcpFile, JSON.stringify({
    mcpServers: { 'kaynak-sunucu': { command: process.execPath, args: [serverFile], enabled: true, transport: 'stdio' } },
  }), 'utf8');
};

// ── 1) saf biçimlendiriciler (sunucu gerekmez) ─────────────────────────────
{
  const catalog = M.mergeCatalogs([
    { resources: [
      { server: 'b', name: 'ikinci', uri: 'x://2' },
      { server: 'a', name: 'bir', uri: 'x://1', description: 'Başlangıç belgesi', mimeType: 'text/markdown' },
    ], templates: [{ server: 'a', name: 't', uriTemplate: 'db://{id}', description: 'Tek kayıt', mimeType: 'application/json' }] },
    { resources: [{ server: 'a', name: 'bir', uri: 'x://1' }], templates: [] },   // yinelenen
  ]);
  eq('birleştirme: yinelenen kaynak elenir', catalog.resources.length, 2);
  eq('birleştirme: sunucu adıyla sıralı', catalog.resources.map((r) => r.server + ':' + r.uri), ['a:x://1', 'b:x://2']);
  eq('birleştirme: şablon ayrı koleksiyonda', catalog.templates.length, 1);
  check('birleştirme: yinelenen kayıt zengin alanları SİLMEZ',
    catalog.resources[0].mimeType === 'text/markdown' && catalog.resources[0].description === 'Başlangıç belgesi',
    JSON.stringify(catalog.resources[0]));

  const text = M.formatCatalog('', catalog);
  check('biçimlendirme: kaynak listelenir', text.includes('docs://2') || text.includes('x://2'), text.slice(0, 200));
  check('biçimlendirme: şablon yer tutucu uyarısı taşır', /uriTemplate/.test(text), text.slice(0, 240));
  check('biçimlendirme: açıklama + mime birlikte', /\(text\/markdown · Başlangıç belgesi\)|\(Başlangıç belgesi · text\/markdown\)/.test(text), text.slice(0, 240));
  const empty = M.formatCatalog('bos-sunucu', { resources: [], templates: [] });
  check('biçimlendirme: boş katalog dürüstçe söyler', /kaynak yok/.test(empty), empty);
  check('biçimlendirme: boşta sunucu adı görünür', empty.startsWith('bos-sunucu · '), empty);

  // İçerik biçimlendirme
  const doc = M.formatResourceContent({ server: 's', uri: 'u://1', contents: [{ type: 'text', uri: 'u://1', text: 'Merhaba', mimeType: 'text/plain' }] });
  check('içerik: başlık sunucu:uri', doc.includes('# s:u://1'), doc.slice(0, 120));
  check('içerik: metin geldi', doc.includes('Merhaba') && doc.includes('text/plain'), doc.slice(0, 160));
  const blob = M.formatResourceContent({ server: 's', uri: 'u://2', contents: [
    { type: 'blob', uri: 'u://2', blob: 'AAAA', mimeType: 'image/png' },
    { type: 'blob', uri: 'u://2', blob: 'BBBB', mimeType: 'application/octet-stream' },
  ] });
  check('içerik: görsel gösterilmez, tip+boyut bildirilir', /görsel \(image\/png\)/.test(blob) && /base64 blob · 4 karakter/.test(blob), blob.slice(0, 200));
  check('içerik: görsel base64 gövdesi gömülmez', !blob.includes('AAAA'), blob.slice(0, 200));
  check('içerik: PDF de görsel gibi işlenir',
    /PDF \(application\/pdf\)/.test(M.formatResourceContent({ server: 's', uri: 'u://3', contents: [{ type: 'blob', uri: 'u://3', blob: 'J', mimeType: 'application/pdf' }] })));
  const mixed = M.formatResourceContent({ server: 's', uri: 'u://4', contents: [
    { type: 'blob', uri: 'u://4', blob: 'AAAA', mimeType: 'image/png' },
    { type: 'text', uri: 'u://4', text: 'not metni' },
  ] });
  check('içerik: blob ve metin birlikte döner', /görsel/.test(mixed) && /not metni/.test(mixed), mixed.slice(0, 200));

  // Kırpma
  const huge = M.formatResourceContent({ server: 's', uri: 'u://5', contents: [{ type: 'text', uri: 'u://5', text: 'z'.repeat(500000) }] });
  check('içerik: devasa metin kırpılır', huge.length < 500000, String(huge.length));
  check('içerik: kırpma modele bildirilir', /kırpıldı/.test(huge), huge.slice(-200));
  const fits = M.formatResourceContent({ server: 's', uri: 'u://6', contents: [{ type: 'text', uri: 'u://6', text: 'k'.repeat(1000) }] }, { maxChars: 100000 });
  check('içerik: tavana sığan metin kırpılmaz', !/kırpıldı/.test(fits), fits.slice(-120));
}

// ── 2) canlı sahte sunucu: katalog + okuma ────────────────────────────────
{
  writeServer({});
  M.disconnect(tmp, 'kaynak-sunucu');
  const conn = await M.connect(tmp, 'kaynak-sunucu');
  check('canlı: sunucu bağlandı', conn && conn.status === 'ready', JSON.stringify({ s: conn && conn.status, e: conn && conn.error }));

  const cat = await M.resourcesFor(tmp, 'kaynak-sunucu');
  eq('canlı: kaynak sayısı', cat.resources.length, 2);
  check('canlı: kaynak alanları normalize', cat.resources[0].server === 'kaynak-sunucu' && !!cat.resources[0].uri && !!cat.resources[0].name, JSON.stringify(cat.resources[0]));
  eq('canlı: şablon sayısı', cat.templates.length, 1);
  check('canlı: şablon uriTemplate taşır', cat.templates[0].uriTemplate === 'db://kayit/{id}', JSON.stringify(cat.templates[0]));

  const all = await M.resourceCatalog(tmp);
  eq('canlı: tüm sunucu kataloğu', all.resources.length, 2);

  const doc = await M.readResource(tmp, 'kaynak-sunucu', 'docs://kilavuz/ilk');
  check('canlı: metin kaynağı okundu', doc.contents[0].type === 'text' && doc.contents[0].text.includes('Birinci bölüm'), JSON.stringify(doc.contents[0]).slice(0, 160));
  eq('canlı: sunucu alanı gerçek ad', doc.server, 'kaynak-sunucu');

  const mixed = await M.readResource(tmp, 'kaynak-sunucu', 'docs://toplanti/2');
  eq('canlı: iki parça döndü', mixed.contents.length, 2);
  check('canlı: blob + metin ayrımı', mixed.contents[0].type === 'blob' && mixed.contents[1].type === 'text', JSON.stringify(mixed.contents.map((c) => c.type)));

  const rec = await M.readResource(tmp, 'kaynak-sunucu', 'db://kayit/7');
  check('canlı: şablon genişletilmiş URI okundu', rec.contents[0].text.includes('"id":7'), JSON.stringify(rec.contents[0]).slice(0, 120));

  // Hata yolları — koşu ölmez, model bilgilendirilir.
  let e1 = ''; try { await M.readResource(tmp, 'yok-böyle-sunucu', 'x://1'); } catch (e) { e1 = String(e.message || e); }
  check('hata: bilinmeyen sunucu', /bulunamadı/.test(e1), e1);
  let e2 = ''; try { await M.readResource(tmp, 'kaynak-sunucu', 'yok://1'); } catch (e) { e2 = String(e.message || e); }
  check('hata: bilinmeyen URI yükselir', /kaynak bulunamadı/.test(e2), e2);
  let e3 = ''; try { await M.resourcesFor(tmp, ''); } catch (e) { e3 = String(e.message || e); }
  check('hata: boş sunucu adı', /gerekli/.test(e3), e3);

  M.disconnect(tmp, 'kaynak-sunucu');
}

// ── 3) kaynak sunmayan sunucu: BOŞ katalog, hata değil ─────────────────────
{
  writeServer({ supportsResources: false, supportsTemplates: false });
  M.disconnect(tmp, 'kaynak-sunucu');
  const conn = await M.connect(tmp, 'kaynak-sunucu');
  check('kaynaksız: sunucu yine bağlanır', conn && conn.status === 'ready', String(conn && conn.error));
  const cat = await M.resourcesFor(tmp, 'kaynak-sunucu');
  check('kaynaksız: katalog boş, hata değil', cat.resources.length === 0 && cat.templates.length === 0, JSON.stringify(cat));
  check('kaynaksız: boş katalog dürüstçe anlatılır', /kaynak yok/.test(M.formatCatalog('kaynak-sunucu', cat)));
  M.disconnect(tmp, 'kaynak-sunucu');
}

// ── 4) ajan uçtan uca: model aracı gerçekten çağırıyor ────────────────────
{
  writeServer({});
  M.disconnect(tmp, 'kaynak-sunucu');
  await M.connect(tmp, 'kaynak-sunucu');
  const requests = [];
  let n = 0;
  const frames = [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'r1', function: { name: 'list_mcp_resources', arguments: '{}' } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'r2', function: { name: 'read_mcp_resource', arguments: '{"server":"kaynak-sunucu","uri":"docs://kilavuz/ilk"}' } }] } }] },
    { choices: [{ index: 0, delta: { content: 'kılavuz okundu' } }] },
  ];
  const httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      try { requests.push(JSON.parse(body)); } catch { /* boş */ }
      const f = frames[Math.min(n, frames.length - 1)]; n++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify(f) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: f.choices[0].delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${httpServer.address().port}`;
  const events = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx: 128000 }] },
    request: { model: 'mock-model', task: 'kılavuzu oku', workspace: tmp, mode: 'full', run_id: 'mr' },
    signal: null,
    emit: (ev, pl) => events.push([ev, pl]),
    log: () => {},
  });
  await new Promise((r) => httpServer.close(r));
  const toolOut = requests.slice(1).flatMap((r) => (r.messages || []).filter((m) => m.role === 'tool').map((m) => String(m.content || ''))).join('\n');
  check('ajan: katalog çağrısı sonucu modele döndü', /docs:\/\/kilavuz\/ilk/.test(toolOut), toolOut.slice(0, 260));
  check('ajan: kaynak okuma sonucu modele döndü', /Birinci bölüm/.test(toolOut), toolOut.slice(0, 260));
  check('ajan: koşu finished', summary.reason === 'finished', JSON.stringify(summary));
  // OpenAI şema biçimi: {type:'function', function:{name, ...}}
  const callNames = requests.flatMap((r) => (Array.isArray(r.tools) ? r.tools : [])
    .map((t) => (t && t.function && t.function.name) || (t && t.name)).filter(Boolean));
  check('ajan: iki araç şemada sunuldu', callNames.includes('list_mcp_resources') && callNames.includes('read_mcp_resource'), callNames.filter((x) => x.includes('mcp')).join(','));
  M.disconnect(tmp, 'kaynak-sunucu');
}

// ── 5) izin: kaynak okuma "read" ailesinden ────────────────────────────────
{
  const P = require(path.join(appDir, 'providers', 'permission.js'));
  check('izin: kaynak okuma read ailesinde', P.actionForTool('read_mcp_resource') === 'read', P.actionForTool('read_mcp_resource'));
  eq('izin: kaynak URI\'si "sunucu:uri" kaynağı olarak üretilir', P.resourcesForTool('read_mcp_resource', { server: 's', uri: 'docs://a' }, null)[0], 's:docs://a');
  eq('izin: kaynak sunucusu kaynak olarak üretilir', P.resourcesForTool('list_mcp_resources', { server: 's' }, null)[0], 's');
}

// Sahte MCP sunucularının stdio kolları Windows'ta kapatılırken libuv bir
// uyarı basabiliyor ("UV_HANDLE_CLOSING"); süreç çıkışını bir tik erteleyerek
// temiz tutuyoruz.
M.shutdownAll();
fs.rmSync(tmp, { recursive: true, force: true });
await new Promise((r) => setTimeout(r, 200));

// ── rapor ─────────────────────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);
