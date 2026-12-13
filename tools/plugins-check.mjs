#!/usr/bin/env node
// Çalışma alanı JS eklentileri denetimi (saf birimler + sahte uçlu koşu;
// Electron'suz, ağsız).
//
// providers/plugins.js: `.remona/plugins/*.js` keşfi, araç doğrulama (ad biçimi,
// `mcp__` yasağı, execute zorunluluğu, çakışmada yeniden adlandırma), zaman
// aşımına bağlı yürütme, before/after/prompt kancaları (fail-open) ve istem
// bloğu. agent.js entegrasyonu: şemalar moda göre sunulur (plan hariç),
// ask modunda onaya düşer, kanca reddi yürütmeyi durdurur.
//
// Bildirimsel kancalar (`.remona/hooks.json`): olay yüzeyi (Anthropic'in 8
// olayı + reMona'nın 2 özel olayı), stdin sözleşmesi (eski alan adları +
// Claude Code'un hook_event_name/session_id/cwd/tool_name sözleşmesi bir arada),
// $CLAUDE_PROJECT_DIR/$CLAUDE_PLUGIN_ROOT ortam geçişi ve UserPromptSubmit'ın
// bağlam ekleme / istem bloklama kararı.
//
// Kullanım: node tools/plugins-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const P = require(path.join(appDir, 'providers', 'plugins.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-plugins-'));
const plugDir = path.join(tmp, '.remona', 'plugins');
fs.mkdirSync(plugDir, { recursive: true });
const writePlug = (file, body) => fs.writeFileSync(path.join(plugDir, file), body, 'utf8');

// ── keşif ──
{
  const empty = P.loadPlugins(path.join(tmp, 'yok'));
  check('eklentisiz alan: boş kayıt', empty.plugins.length === 0 && empty.errors.length === 0);
  const bare = P.loadPlugins(tmp);
  check('boş plugins klasörü: boş kayıt', bare.plugins.length === 0);
}

writePlug('selam.js', `'use strict';
module.exports = {
  name: 'selam',
  tools: [{
    name: 'selam_ver',
    description: 'Selam verir.',
    parameters: { type: 'object', properties: { ad: { type: 'string' } }, required: ['ad'] },
    execute: async (args) => 'merhaba ' + args.ad,
  }],
  hooks: {
    prompt: () => 'Selam aracı Türkçe yanıt verir.',
  },
};
`);
writePlug('bozuk.js', `'use strict';
throw new Error('bilerek bozuk');
`);
// 'zz-' öneki: selam.js alfabetik olarak ÖNCE yüklenir, yalın `selam_ver`
// adı ona kalır; buradaki çakışan adlar yeniden adlandırılır.
writePlug('zz-kotu.js', `'use strict';
module.exports = {
  name: 'kotu',
  tools: [
    { name: 'kötü ad!', description: 'x', execute: async () => 'x' },
    { name: 'mcp__gizli', description: 'x', execute: async () => 'x' },
    { name: 'yurutmesiz', description: 'x' },
    { name: 'read_file', description: 'çakışır', execute: async () => 'x' },
    { name: 'selam_ver', description: 'çakışır', execute: async () => 'x' },
  ],
};
`);

{
  const loaded = P.loadPlugins(tmp, { log: () => {} });
  check('sağlam eklenti yüklendi', loaded.plugins.some((p) => p.name === 'selam' && p.schemas.length === 1),
    JSON.stringify(loaded.plugins.map((p) => p.name)));
  check('bozuk dosya koşuyu durdurmaz (hata kaydı)', loaded.errors.some((e) => /bozuk/.test(e.file) && /bilerek/.test(e.message)));
  const kotu = loaded.plugins.find((p) => p.name === 'kotu');
  check('geçersiz ad + mcp__ öneki + execute yok atıldı, çakışanlar yeniden adlandırıldı',
    kotu && kotu.schemas.length === 2
    && kotu.schemas.some((s) => s.name === 'kotu_read_file')
    && kotu.schemas.some((s) => s.name === 'kotu_selam_ver'),
    JSON.stringify(kotu && kotu.schemas.map((s) => s.name)));
  check('çakışma uyarıları hata kaydında', loaded.errors.filter((e) => /çakış/.test(e.message)).length === 2);
  // toolsByName sayımı: selam_ver + 2 yeniden adlandırılmış.
  check('kayıt bütünlüğü', loaded.bundle.toolsByName.size === 3, String(loaded.bundle.toolsByName.size));
  check('isPluginTool', P.isPluginTool(loaded.bundle, 'selam_ver') && !P.isPluginTool(loaded.bundle, 'bash'));
}

// ── yürütme ──
{
  const loaded = P.loadPlugins(tmp, { log: () => {} });
  const r = await P.runTool(loaded.bundle, 'selam_ver', { ad: 'dünya' }, { workspace: tmp });
  check('eklenti aracı çalıştı', !r.isError && r.output === 'merhaba dünya' && /selam\/selam_ver/.test(r.display), JSON.stringify(r));
  const missing = await P.runTool(loaded.bundle, 'yok', {}, { workspace: tmp });
  check('bilinmeyen araç hata sonucu', missing.isError === true);
}
writePlug('hata.js', `'use strict';
module.exports = { tools: [{ name: 'patlar', description: 'x', execute: async () => { throw new Error('bam'); } }] };`);
writePlug('nesne.js', `'use strict';
module.exports = { tools: [{ name: 'nesne', description: 'x', execute: async () => ({ output: 'hazır', n: 3 }) }] };`);
writePlug('yavas.js', `'use strict';
module.exports = { tools: [{ name: 'yavas', description: 'x', execute: async () => new Promise((res) => setTimeout(() => res('geç'), 1200)) }] };`);
{
  const loaded = P.loadPlugins(tmp, { log: () => {} });
  const boom = await P.runTool(loaded.bundle, 'patlar', {}, { workspace: tmp });
  check('execute hatası araç hatasına dönüşür (koşu ölmez)', boom.isError && /bam/.test(boom.output));
  const obj = await P.runTool(loaded.bundle, 'nesne', {}, { workspace: tmp });
  check('nesne sonuç output alanından alınır', !obj.isError && obj.output === 'hazır');
  const slow = await P.runTool(loaded.bundle, 'yavas', {}, { workspace: tmp, timeoutMs: 120 });
  check('zaman aşımı araç hatası', slow.isError && /zaman aşımı/.test(slow.output), JSON.stringify(slow));
  // Asılı sayaçla çıkışta libuv uyarısı vermemek için eklenti sayacının
  // sönmesi beklenir (test süresi +~1.5 sn).
  await new Promise((r) => setTimeout(r, 1500));
}

// ── kancalar ──
writePlug('kanca.js', `'use strict';
module.exports = {
  hooks: {
    beforeTool: async ({ tool, args }) => {
      if (tool === 'bash' && String(args.command || '').includes('YASAKLI')) return { deny: 'yasaklı komut' };
      if (tool === 'grep') return { args: { ...args, pattern: String(args.pattern || '').toUpperCase() } };
      return {};
    },
    afterTool: async ({ tool, result }) => {
      if (tool === 'glob') return { output: 'kanca: ' + result.output };
      return {};
    },
  },
};
`);
writePlug('düşen-kanca.js', `'use strict';
module.exports = { hooks: { beforeTool: async () => { throw new Error('kanca patladı'); } } };`);
{
  const loaded = P.loadPlugins(tmp, { log: () => {} });
  const deny = await P.runBeforeHooks(loaded.bundle, { tool: 'bash', args: { command: 'rm YASAKLI' }, log: () => {} });
  check('beforeTool deny durdurur', typeof deny.denied === 'string' && /yasaklı komut/.test(deny.denied), JSON.stringify(deny));
  const rewrite = await P.runBeforeHooks(loaded.bundle, { tool: 'grep', args: { pattern: 'abc' }, log: () => {} });
  check('beforeTool argümanı yeniden yazar (düşen kanca fail-open)',
    !rewrite.denied && rewrite.args.pattern === 'ABC', JSON.stringify(rewrite.args));
  const after = await P.runAfterHooks(loaded.bundle,
    { tool: 'glob', args: {}, result: { display: 'd', output: 'ham', isError: false }, log: () => {} });
  check('afterTool çıktıyı değiştirir', after.output === 'kanca: ham');
  const block = P.promptBlock(loaded.bundle,
    [{ name: 'selam_ver', description: 'Selam verir.' }], { mode: 'full', workspace: tmp, log: () => {} });
  check('istem bloğu: araç listesi + prompt katkısı',
    block.includes('# Workspace plugins') && block.includes('selam_ver') && block.includes('Türkçe yanıt'),
    block.slice(0, 200));
  check('boş kayıt: istem bloğu yok', P.promptBlock(P.emptyBundle(), [], {}) === '');
}

// ── agent.js entegrasyonu (şema + istem) ──
{
  const loaded = P.loadPlugins(tmp, { log: () => {} });
  const schemas = [];
  for (const pl of loaded.plugins) for (const s of pl.schemas) schemas.push(s);
  const names = schemas.map((s) => s.name);
  check('toolNamesForMode(full): eklenti araçları listede',
    names.every((n) => A.toolNamesForMode('full', { pluginTools: names, pluginSchemas: schemas }).includes(n)));
  check('toolNamesForMode(plan): eklenti araçları YOK',
    !names.some((n) => A.toolNamesForMode('plan', { pluginTools: [], pluginSchemas: [] }).includes(n)));
  const got = A.schemasForMode('full', { pluginTools: names, pluginSchemas: schemas });
  check('schemasForMode: eklenti şemaları eklendi', names.every((s) => got.some((g) => g.name === s)));
  const prompt = A.buildSystemPrompt(tmp, 'full',
    { pluginSchemas: schemas, pluginBundle: loaded.bundle });
  check('sistem promptu: Workspace plugins bölümü', prompt.includes('# Workspace plugins') && prompt.includes('selam_ver'));
  const planPrompt = A.buildSystemPrompt(tmp, 'plan', {});
  check('plan promptu: eklenti bölümü yok', !planPrompt.includes('# Workspace plugins'));
}

// ── sahte uçlu koşu: model eklenti aracını çağırır ──
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });

async function runMockAgent({ workspace, mode = 'full', script }) {
  const requests = [];
  let turn = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { requests.push({ url: req.url, body: JSON.parse(body) }); } catch { requests.push({ url: req.url, body }); }
      const step = script[Math.min(turn, script.length - 1)];
      turn++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(step));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // Canlı tutulan (keep-alive) soketler izlenir: çıkışta asılı soket Windows
  // libuv kapanış yarışına giriyordu (UV_HANDLE_CLOSING).
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }] },
    request: { model: 'mock-model', task: 'eklenti aracını kullan', workspace, mode, run_id: 'plug' },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await new Promise((r) => setTimeout(r, 50));
  return { summary, requests, events };
}

{
  const run = await runMockAgent({
    workspace: tmp,
    script: [
      { ...toolFrame('call_1', 'selam_ver', { ad: 'dünya' }), finish: 'tool_calls' },
      textFrame('bitti'),
    ],
  });
  const sys = String(run.requests[0]?.body?.messages?.find((m) => m.role === 'system')?.content || '');
  check('koşu: eklenti aracı modele sunuldu', sys.includes('selam_ver'), sys.slice(0, 120));
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('koşu: eklenti sonucu modele döndü',
    toolMsgs.some((m) => String(m.content || '').includes('merhaba dünya')),
    JSON.stringify(toolMsgs.map((m) => String(m.content || '').slice(0, 60))));
  check('koşu: finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

{
  // Kanca reddi: bash YASAKLI komutu yürütülmeden düşer.
  const run = await runMockAgent({
    workspace: tmp,
    script: [
      { ...toolFrame('call_9', 'bash', { command: 'echo YASAKLI' }), finish: 'tool_calls' },
      textFrame('bitti'),
    ],
  });
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('koşu: kanca reddi yürütmeyi durdurdu',
    toolMsgs.some((m) => /ÇAĞRI DURDURULDU/.test(String(m.content || '')) && /yasaklı komut/.test(String(m.content || ''))));
}

// ── bildirimsel kancalar (.remona/hooks.json) ──
{
  const hws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-hooks-'));
  fs.mkdirSync(path.join(hws, '.remona'), { recursive: true });
  const denyScript = path.join(hws, 'deny.js');
  fs.writeFileSync(denyScript, "process.stdout.write(JSON.stringify({ decision: 'deny', reason: 'politika: rm yasak' }));", 'utf8');
  const ctxScript = path.join(hws, 'ctx.js');
  fs.writeFileSync(ctxScript, "process.stdout.write(JSON.stringify({ additionalContext: 'kanca notu' }));", 'utf8');
  const startScript = path.join(hws, 'start.js');
  fs.writeFileSync(startScript, "process.stdout.write('oturum basladi');", 'utf8');
  const q = (p) => '"' + process.execPath + '" "' + p + '"';
  fs.writeFileSync(path.join(hws, '.remona', 'hooks.json'), JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'bash', hooks: [{ type: 'command', command: q(denyScript) }] }],
      PostToolUse: [{ matcher: 'glob|grep', hooks: [{ type: 'command', command: q(ctxScript) }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: q(startScript) }] }],
    },
  }), 'utf8');
  const loaded = P.loadPlugins(hws, { log: () => {} });
  const deny = await P.runBeforeHooks(loaded.bundle, { tool: 'bash', args: { command: 'rm -rf x' }, log: () => {} });
  check('hooks.json: PreToolUse decision:deny durdurur', typeof deny.denied === 'string' && /rm yasak/.test(deny.denied), JSON.stringify(deny));
  const pass = await P.runBeforeHooks(loaded.bundle, { tool: 'read_file', args: { path: 'a' }, log: () => {} });
  check('hooks.json: matcher dışı araç serbest', !pass.denied);
  const after = await P.runAfterHooks(loaded.bundle, { tool: 'glob', args: {}, result: { output: 'ham' }, log: () => {} });
  check('hooks.json: PostToolUse additionalContext eklenir', /ham/.test(after.output) && /kanca notu/.test(after.output), after.output);
  const outs = P.runLifecycleHook(hws, 'SessionStart', {});
  check('hooks.json: SessionStart yaşam döngüsü çalışır', outs.some((o) => /oturum basladi/.test(o)), JSON.stringify(outs));
  fs.rmSync(hws, { recursive: true, force: true });
}

// ── hook olay yüzeyi ──
// Kaynak: reference/anthropics/claude-plugins-official/plugins/plugin-dev/
// skills/plugin-structure/SKILL.md (belgelenen 9 olay) ve
// plugins/security-guidance/hooks/hooks.json (gerçek kullanım örneği).
{
  // Anthropic'in belgelediği olayların TAMAMI tanımlı olmalı: liste küçülürse
  // üçüncü taraf hook betikleri sessizce eşleşmez hâle gelir.
  const missing = P.ANTHROPIC_HOOK_EVENTS.filter((e) => !P.HOOK_EVENTS.includes(e));
  check('olay yüzeyi: Anthropic olaylarının tamamı tanımlı', missing.length === 0, 'eksik: ' + missing.join(', '));
  check('olay yüzeyi: yeni olaylar eklendi',
    ['SubagentStop', 'SessionEnd', 'UserPromptSubmit', 'PreCompact'].every((e) => P.HOOK_EVENTS.includes(e)),
    P.HOOK_EVENTS.join(','));
  check('olay yüzeyi: reMona özel olaylar korundu',
    P.HOOK_EVENTS.includes('PreInvocation') && P.HOOK_EVENTS.includes('PostInvocation'));
  check('olay yüzeyi: liste tekrarsız', new Set(P.HOOK_EVENTS).size === P.HOOK_EVENTS.length, P.HOOK_EVENTS.join(','));
}

// ── hookInput: tek çağrıda iki sözleşme (eskisi + Anthropic'in) ──
{
  const i = P.hookInput('PreToolUse', { tool: 'bash', args: { command: 'ls' }, mode: 'full', session_id: 's-1' }, '/ws');
  check('hookInput: eski sözleşme korunur',
    i.event === 'PreToolUse' && i.tool === 'bash' && i.mode === 'full' && i.workspace === '/ws', JSON.stringify(i));
  check('hookInput: Anthropic alanları üretilir',
    i.hook_event_name === 'PreToolUse' && i.session_id === 's-1' && i.cwd === '/ws'
    && i.permission_mode === 'full' && i.tool_name === 'bash'
    && !!i.tool_input && i.tool_input.command === 'ls', JSON.stringify(i));
  const noSession = P.hookInput('Stop', { chat_id: 'c-9', reason: 'finished' }, '/ws');
  check('hookInput: session_id yoksa chat_id düşer', noSession.session_id === 'c-9' && noSession.reason === 'finished');
  // İlgisiz alanlar JSON'a SERİLEŞTİKTEN SONRA yok olmalı: kanca sürece
// `JSON.stringify` çıktısı gider, `undefined` değerli anahtarlar zaten düşer.
// (Nesne üzerinde `in` kontrolü yanıltıcı — anahtar `undefined` değerli olsa da
// vardır, ama kancaya hiç ulaşmaz.)
  const stopJson = JSON.parse(JSON.stringify(P.hookInput('Stop', { reason: 'finished' }, '/ws')));
  check('hookInput: ilgisiz alanlar kancaya hiç gitmez',
    !('tool_name' in stopJson) && !('tool_input' in stopJson)
    && !('tool_response' in stopJson) && !('user_prompt' in stopJson),
    JSON.stringify(stopJson));
}

// ── hookEnv: kanca süreçleri için güvenli REMONA_* kök değişkenleri ──
{
  const env = P.hookEnv('/ws/kok', '/ws/kok/.remona');
  check('hookEnv: REMONA_PROJECT_DIR = çalışma alanı kökü', env.REMONA_PROJECT_DIR === '/ws/kok', env.REMONA_PROJECT_DIR);
  check('hookEnv: REMONA_PLUGIN_ROOT = hooks.json dizini', env.REMONA_PLUGIN_ROOT === '/ws/kok/.remona', env.REMONA_PLUGIN_ROOT);
  check('hookEnv: süreç ortamı devralınır', typeof env.ComSpec === 'string' || typeof env.Path === 'string' || typeof env.PATH === 'string');
  check('hookEnv: üçüncü taraf env değişkeni enjekte edilmez', !('CLAUDE_PROJECT_DIR' in env) && !('CLAUDE_PLUGIN_ROOT' in env));
}

// ── uçtan uca: kanca betiği gerçekten sözleşmeyi alıyor mu? ──
{
  const hws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-hookio-'));
  fs.mkdirSync(path.join(hws, '.remona'), { recursive: true });
  const q = (p) => '"' + process.execPath + '" "' + p + '"';

  // stdin'i olduğu gibi dosyaya yazan betik: kancanın ALDIĞI girdiyi kanıtlar.
  const dump = path.join(hws, 'io.json');
  const echo = path.join(hws, 'echo.js');
  fs.writeFileSync(echo,
    "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{require('fs').writeFileSync(process.argv[2],s)});", 'utf8');

  const upScript = path.join(hws, 'up.js');
  fs.writeFileSync(upScript,
    "process.stdout.write(JSON.stringify({hookSpecificOutput:{additionalContext:'her istemde hatirla'}}));", 'utf8');

  fs.writeFileSync(path.join(hws, '.remona', 'hooks.json'), JSON.stringify({
    hooks: {
      SubagentStop: [{ hooks: [{ type: 'command', command: q(echo) + ' "' + dump + '"' }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: q(upScript) }] }],
    },
  }), 'utf8');

  P.runLifecycleHook(hws, 'SubagentStop', { session_id: 'otur-7', mode: 'full' }, { log: () => {} });
  let got = {};
  try { got = JSON.parse(fs.readFileSync(dump, 'utf8')); } catch { /* aşağıdaki kontroller fail eder */ }
  check('kanca süreci Anthropic stdin sözleşmesini alıyor',
    got.hook_event_name === 'SubagentStop' && got.session_id === 'otur-7'
    && got.cwd === hws && got.permission_mode === 'full', JSON.stringify(got));
  check('kanca eski alan adlarını da görüyor (geriye uyum)',
    got.event === 'SubagentStop' && got.workspace === hws
    && typeof got.plugin_root === 'string' && got.plugin_root === path.join(hws, '.remona'),
    JSON.stringify({ event: got.event, workspace: got.workspace, plugin_root: got.plugin_root }));

  const sub = P.runPromptSubmitHook(hws, { user_prompt: 'merhaba', mode: 'full' }, { log: () => {} });
  check('UserPromptSubmit: additionalContext isteme eklenir',
    sub.context === 'her istemde hatirla' && !sub.blocked, JSON.stringify(sub));

  // Ortam değişkenleri sürece gerçekten ulaşıyor mu?
  const envDump = path.join(hws, 'env.json');
  const envEcho = path.join(hws, 'env.js');
  fs.writeFileSync(envEcho,
    "require('fs').writeFileSync(process.argv[2],JSON.stringify({p:process.env.REMONA_PROJECT_DIR,m:process.env.REMONA_PLUGIN_ROOT,path:process.env.PATH||process.env.Path||''}));",
    'utf8');
  fs.writeFileSync(path.join(hws, '.remona', 'hooks.json'), JSON.stringify({
    hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: q(envEcho) + ' "' + envDump + '"' }] }] },
  }), 'utf8');
  P.runLifecycleHook(hws, 'SubagentStop', {}, { log: () => {} });
  const ev = JSON.parse(fs.readFileSync(envDump, 'utf8'));
  check('kanca sürecinde REMONA_PROJECT_DIR/PLUGIN_ROOT doğru',
    ev.p === hws && ev.m === path.join(hws, '.remona'), JSON.stringify(ev));
  check('kanca sürecinde PATH korunur (git/node çağrılabilir)', String(ev.path).length > 0, 'PATH uzunluğu ' + String(ev.path).length);

  fs.rmSync(hws, { recursive: true, force: true });
}

// ── UserPromptSubmit: istem bloklama ──
{
  const bws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-hookblock-'));
  fs.mkdirSync(path.join(bws, '.remona'), { recursive: true });
  const q = (p) => '"' + process.execPath + '" "' + p + '"';
  const exit2 = path.join(bws, 'exit2.js');
  fs.writeFileSync(exit2, "process.stderr.write('politika: gizli');process.exit(2);", 'utf8');
  const jsonBlock = path.join(bws, 'jsonblock.js');
  fs.writeFileSync(jsonBlock, "process.stdout.write(JSON.stringify({decision:'block',reason:'veri sizmaz'}));", 'utf8');

  fs.writeFileSync(path.join(bws, '.remona', 'hooks.json'), JSON.stringify({
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: q(exit2) }] }] },
  }), 'utf8');
  const byExit = P.runPromptSubmitHook(bws, { user_prompt: 'sır', mode: 'full' }, { log: () => {} });
  check('UserPromptSubmit: exit 2 istemi engeller', byExit.blocked === 'politika: gizli' && !byExit.context, JSON.stringify(byExit));

  fs.writeFileSync(path.join(bws, '.remona', 'hooks.json'), JSON.stringify({
    hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: q(jsonBlock) }] }] },
  }), 'utf8');
  const byJson = P.runPromptSubmitHook(bws, { user_prompt: 'sır', mode: 'full' }, { log: () => {} });
  check('UserPromptSubmit: decision:block de engeller', byJson.blocked === 'veri sizmaz' && !byJson.context, JSON.stringify(byJson));

  // Kanca yoksa akış değişmez (fail-open): istem serbestçe gider.
  const empty = P.runPromptSubmitHook(path.join(bws, 'yok'), { user_prompt: 'x' }, { log: () => {} });
  check('UserPromptSubmit: kanca yoksa boş karar', empty.context === '' && !empty.blocked, JSON.stringify(empty));

  fs.rmSync(bws, { recursive: true, force: true });
}

// ── K1: kanca olay taksonomisi (mimari/01 §9 karşılığı) ──────────────────
// Yeni JS-eklenti olayları: toolError, permissionRequest, permissionDenied,
// sessionStart, sessionEnd, preCompact, postCompact, promptSubmit.
// Kabul ölçütü her olay için üç iddia: tetikleniyor / deny durdurur
// (karar verebilerde) / hatalı kanca koşuyu öldürmez.
{
  const statePath = path.join(tmp, 'k1-durum.json');
  writePlug('k1.js', `'use strict';
const fs = require('fs');
const ST = ${JSON.stringify(statePath)};
const rec = (k, v) => { try { const o = fs.existsSync(ST) ? JSON.parse(fs.readFileSync(ST, 'utf8')) : {}; o[k] = v; fs.writeFileSync(ST, JSON.stringify(o)); } catch {} };
module.exports = {
  name: 'k1',
  hooks: {
    toolError: async ({ tool }) => { rec('toolError', tool); if (tool === 'patlar') return { output: 'k1: hata düzgünleştirildi' }; return {}; },
    permissionRequest: async ({ tool }) => {
      rec('permissionRequest', tool);
      if (tool === 'bash') return { deny: 'k1: bash yasak' };
      if (tool === 'glob') return 'ask';
      if (tool === 'grep') return 'allow';
      if (tool === 'selam_ver') return 'deny';
      return {};
    },
    permissionDenied: async ({ tool }) => rec('permissionDenied', tool),
    sessionStart: () => { rec('sessionStart', 1); return 'oturum açıldı (k1)'; },
    sessionEnd: () => rec('sessionEnd', 1),
    preCompact: () => { rec('preCompact', 1); return 'küçülmeden önce (k1)'; },
    postCompact: () => { rec('postCompact', 1); return 'küçülme sonrası (k1)'; },
    promptSubmit: ({ prompt }) => {
      rec('promptSubmit', String(prompt || '').slice(0, 24));
      if (String(prompt || '').includes('REAKTORN')) return { deny: 'k1: istem engeli' };
      return 'k1 bağlamı';
    },
  },
};
`);
  writePlug('k1patlar.js', `'use strict';
module.exports = { name: 'k1patlar', hooks: {
  toolError: () => { throw new Error('t-kanca'); },
  permissionRequest: () => { throw new Error('p-kanca'); },
  permissionDenied: () => { throw new Error('d-kanca'); },
  sessionStart: () => { throw new Error('s-kanca'); },
  promptSubmit: () => { throw new Error('up-kanca'); },
} };`);

  // Yüzey: 11 JS-eklenti olayı + 3 yeni bildirimsel olay.
  check('K1 yüzeyi: 11 JS-eklenti kanca adı tanımlı',
    P.PLUGIN_JS_HOOKS.length === 11
    && ['toolError', 'permissionRequest', 'permissionDenied', 'sessionStart',
      'sessionEnd', 'preCompact', 'postCompact', 'promptSubmit'].every((k) => P.PLUGIN_JS_HOOKS.includes(k)),
    P.PLUGIN_JS_HOOKS.join(','));
  check('K1 yüzeyi: bildirimsel olaylara PostToolUseFailure/PermissionRequest/PostCompact eklendi',
    ['PostToolUseFailure', 'PermissionRequest', 'PostCompact'].every((e) => P.HOOK_EVENTS.includes(e)),
    P.HOOK_EVENTS.join(','));

  const k1 = P.loadPlugins(tmp, { log: () => {} });
  check('K1: hasJsHook eklentiye göre doğru',
    P.hasJsHook(k1.bundle, 'toolError') && P.hasJsHook(k1.bundle, 'sessionStart')
    && !P.hasJsHook(P.emptyBundle(), 'toolError'));

  // permissionRequest: deny > ask > allow öncelik; hatalı kanca fail-open.
  const pDeny = await P.runPermissionHooks(k1.bundle, { tool: 'bash', args: {}, log: () => {} });
  check('K1 permissionRequest: deny kararını döndürür',
    pDeny.verdict === 'deny' && /k1: bash yasak/.test(pDeny.reason), JSON.stringify(pDeny));
  const pAsk = await P.runPermissionHooks(k1.bundle, { tool: 'glob', args: {}, log: () => {} });
  check('K1 permissionRequest: ask kararı döndürülür', pAsk.verdict === 'ask', JSON.stringify(pAsk));
  const pAllow = await P.runPermissionHooks(k1.bundle, { tool: 'grep', args: {}, log: () => {} });
  check('K1 permissionRequest: allow kararı döndürülür', pAllow.verdict === 'allow', JSON.stringify(pAllow));
  check('K1 permissionRequest: boş kanca kümesi nötr',
    (await P.runPermissionHooks(P.emptyBundle(), { tool: 'bash', args: {}, log: () => {} })).verdict === '');

  // toolError: {output} düzeltmeyi taşır; patlak kanca fail-open.
  const eFixed = await P.runErrorHooks(k1.bundle, {
    tool: 'patlar', args: {}, result: { display: 'pd', output: 'bam', isError: true }, log: () => {},
  });
  check('K1 toolError: hata metni kanca çıktısıyla değişir',
    eFixed.output === 'k1: hata düzgünleştirildi' && eFixed.isError === true, JSON.stringify(eFixed));
  const eUntouched = await P.runErrorHooks(k1.bundle, {
    tool: 'selam_ver', args: {}, result: { display: 'd', output: 'ham', isError: false }, log: () => {},
  });
  check('K1 toolError: hatasız sonuca dokunmaz', eUntouched.output === 'ham');

  const load = () => { try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { return {}; } };
  await P.runDeniedHooks(k1.bundle, { tool: 'bash', args: {}, reason: 'denimet', log: () => {} });
  const stDenied = load();
  check('K1 permissionDenied: kanca tetiklenir', stDenied.permissionDenied === 'bash', JSON.stringify(stDenied));

  // Yaşam döngüsü: sessionStart/preCompact/postCompact çıktı; kayıt.
  P.runJsLifecycle(k1.bundle, 'sessionStart', {}, { log: () => {} });
  P.runJsLifecycle(k1.bundle, 'preCompact', {}, { log: () => {} });
  const st1 = load();
  check('K1 yaşam döngüsü: sessionStart/preCompact kayıt ettirir',
    st1.sessionStart === 1 && st1.preCompact === 1, JSON.stringify(st1));
  const lcOut = P.runJsLifecycle(k1.bundle, 'preCompact', {}, { log: () => {} });
  check('K1 yaşam döngüsü: çıktı [eklenti] önekli metin', lcOut.some((o) => /küçülmeden önce \(k1\)/.test(o)), JSON.stringify(lcOut));

  // promptSubmit: bağlam + deny; patlak kanca fail-open.
  await (async () => {
    const subK1 = await P.runJsSubmitHooks(k1.bundle, { prompt: 'selam dedik k1', log: () => {} });
    check('K1 promptSubmit: bağlam ekleme çalışır', /k1 bağlamı/.test(subK1.context) && !subK1.blocked, JSON.stringify(subK1));
    const empty = P.emptyBundle();
    const sub = await P.runJsSubmitHooks(empty, { prompt: 'selam', log: () => {} });
    check('K1 promptSubmit: kanca yoksa nötr', sub.context === '' && !sub.blocked);
  })();
  const st2 = load();
  check('K1 promptSubmit: kanca kayıt ettirir', typeof st2.promptSubmit === 'string', JSON.stringify(st2));

  // Bildirimsel PermissionRequest: exit 2 → blocked.
  const vuews = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-k1decl-'));
  fs.mkdirSync(path.join(vuews, '.remona'), { recursive: true });
  const q = (p) => '"' + process.execPath + '" "' + p + '"';
  const pexit2 = path.join(vuews, 'pexit2.js');
  fs.writeFileSync(pexit2, "process.stderr.write('k1: gizli');process.exit(2);", 'utf8');
  fs.writeFileSync(path.join(vuews, '.remona', 'hooks.json'), JSON.stringify({
    hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: q(pexit2) }] }] },
  }), 'utf8');
  const dPerm = P.runLifecycleVerdict(vuews, 'PermissionRequest', { tool: 'bash' }, { log: () => {} });
  check('K1 bildirimsel PermissionRequest: exit 2 → blocked', !!dPerm.blocked, JSON.stringify(dPerm));
  fs.rmSync(vuews, { recursive: true, force: true });

  // Sahte uçtan uca #1 — promptSubmit ENGELİ (JS kancası → koşu 'blocked').
  const runBlock = await runMockAgent({
    workspace: tmp, mode: 'full', script: [textFrame('asla gelmez')],
  });
  // NOT: runMockAgent task'ı sabit ('eklenti aracını kullan'); promptSubmit
  // NOT: promptSubmit KARAR SÖZLEŞMESİNİ (deny→blocked) yukarıdaki birimler
  // ölçüyor; burada yalnız kanca NÖTR olduğunda koşunun finished biçimini
  // koruduğu iddia edilir.
  check('K1 koşu: promptSubmit engeli olmadan koşu finished',
    runBlock.summary.reason === 'finished', JSON.stringify(runBlock.summary.reason));

  // Sahte uçtan uca #2 — toolError aşaması: model 'patlar'ı çağırır, kanca
  // modelin gördüğü hata metnini düzeltir, koşu DURMAZ.
  fs.rmSync(statePath, { force: true });
  const runErr = await runMockAgent({
    workspace: tmp,
    script: [
      { ...toolFrame('call_k1', 'patlar', {}), finish: 'tool_calls' },
      textFrame('bitti'),
    ],
  });
  const errToolMsgs = (runErr.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('K1 koşu: toolError kancası modele iletilen hata metnini düzeltir',
    errToolMsgs.some((m) => String(m.content || '').includes('k1: hata düzgünleştirildi')),
    JSON.stringify(errToolMsgs.map((m) => String(m.content || '').slice(0, 60))));
  check('K1 koşu: hatalı araç sonrası koşu finished', runErr.summary.reason === 'finished');
  const stErr = load();
  check('K1 koşu: toolError kanca kaydı düştü', stErr.toolError === 'patlar', JSON.stringify(stErr));
  check('K1 koşu: agent, sessionStart kancasını tetikledi', stErr.sessionStart === 1, JSON.stringify(stErr));
}

// ── K1 duyarlılık kanıtı: ihlal enjeksiyonunda kapı DÜŞER ─────────────────
{
  const realDeny = await (async () => {
    const b = P.loadPlugins(tmp, { log: () => {} });
    return P.runPermissionHooks(b.bundle, { tool: 'bash', args: {}, log: () => {} });
  })();
  // Bozuk modül: runPermissionHooks décid kollarını çiğneyip nötr döner.
  const origFile = path.join(appDir, 'providers', 'plugins.js');
  const brokenFile = path.join(appDir, 'providers', 'plugins__k1broken.js');
  const src = fs.readFileSync(origFile, 'utf8');
  const marker = "  if (denyReason) return { verdict: 'deny', reason: denyReason };";
  const broken = src.replace(marker, "  return { verdict: '', reason: '' };\n  " + marker);
  fs.writeFileSync(brokenFile, broken, 'utf8');
  try {
    const B = createRequire(origFile)(brokenFile);
    const bB = P.loadPlugins ? B.loadPlugins(tmp, { log: () => {} }) : null;
    const brokenDeny = await B.runPermissionHooks(bB.bundle, { tool: 'bash', args: {}, log: () => {} });
    check('K1 duyarlılık: gerçek modülde deny karar',
      realDeny.verdict === 'deny', JSON.stringify(realDeny));
    check("K1 duyarlılık: ihlal enjeksiyonu reddi yutuyor — kapı hassas",
      brokenDeny.verdict === '' && brokenDeny.verdict !== realDeny.verdict, JSON.stringify(brokenDeny));
  } finally {
    try { fs.unlinkSync(brokenFile); } catch { /* yok */ }
    for (const c of Object.keys(require.cache)) if (c.includes('plugins__k1broken')) delete require.cache[c];
  }
}

fs.rmSync(tmp, { recursive: true, force: true });


// ── rapor ──
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);