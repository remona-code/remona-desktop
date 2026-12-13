#!/usr/bin/env node
// K3 — prompt-cache disiplini kapısı (mimari set 01 §4.4 karşılığı).
//
// İddialar:
//   · STATİK bölüm önce, DİNAMİK bölüm sone: kabuk/araç sözleşmesi bilgisi,
//     gitStatus/DESIGN.md/AGENTS.md/hafıza blokları sonradan gelir.
//   · corrupt yok: buildSystemPrompt aynı girdiyle birebir aynı döner.
//   · anthropic-messages cache_control OPT-İN (prompt_cache:true) enjeksiyonu;
//     4xx'te sağlayıcı işaretlenir ve istek bir kez çıplak gövdeyle denenir.
//   · önceki davranış: opt-in kapalıyken system düz dize kalır (şema değişmez).
//   · araç sırası deterministik (iki çağrı aynı JSON).
//   · duyarlılık: enjeksiyon satırı çıkarılan bozuk kopyada iddia düşer.
//
// Kullanım: node tools/cache-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const eq = (name, got, want) => check(name, Object.is(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);

// ── 1) sıra: statik önce, dinamik sone ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cache-'));
execSync('git init -q', { cwd: tmp });
fs.writeFileSync(path.join(tmp, 'a.js'), 'console.log(1);\n', 'utf8');
execSync('git add a.js', { cwd: tmp });
execSync('git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -qm ilk', { cwd: tmp });

{
  const p = A.buildSystemPrompt(tmp, 'full', { search: false });
  const iShell = p.indexOf('# Shell contract');
  const iTool = p.indexOf('# Local tool contract');
  const iGit = p.indexOf('gitStatus: This is the git status');
  check('K3 sıra: shell sözleşmesi MEVCUT', iShell >= 0);
  check('K3 sıra: gitStatus MEVCUT (gerçek depoda)', iGit >= 0);
  check("K3 sıra: kabuk sözleşmesi gitStatus ÖNCESİNDE", iTool > iShell && iGit > iShell && iGit > iTool,
    `shell=${iShell} tool=${iTool} git=${iGit}`);
  const again = A.buildSystemPrompt(tmp, 'full', { search: false });
  eq('K3 düzen: aynı girdi birebir aynı prompt', again === p, true);
  // ağ bent: hafıza yazımı prompt'u değiştirir ama KABA PRENSİP: fark yalnız son bölgede
  const p2 = A.buildSystemPrompt(tmp, 'full', { search: false });
  eq('K3 düzen: ikinci çağrı yine birebir', p2 === p, true);
}

// hafıza etikisi: prompt'a # Project memory bölümü SONA girer
{
  const dir = path.join(tmp, '.remona');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'memory.md'), 'k1-notlar\n', 'utf8');
  const pm = A.buildSystemPrompt(tmp, 'full', { search: false });
  const iMem = pm.indexOf('# Project memory');
  const iGit = pm.indexOf('gitStatus: This is the git status');
  check('K3 sıra: hafıza bölümü MEVCUT', iMem > 0);
  // K3: gitStatus + DESIGN.md koşu KUYRUĞUDUR (persona-tail, ORDER 2000) ve
  // istemin EN SONUNDA durur — her dosya değişiminde yalnız kuyruk kırılır,
  // statik önek bozulmaz. Hafıza bloğu (ORDER 1200) bu yüzden git
  // fotoğrafından ÖNCE gelir; ters sıra, hafızaya yazılan her notun git
  // bölümünü de geçersiz kılması demek olurdu.
  check('K3 sıra: hafıza bölümü git KUYRUĞUNDAN ÖNCE', iMem < iGit, `mem=${iMem} git=${iGit}`);
  fs.rmSync(path.join(dir, 'memory.md'), { force: true });
}

// ── 2) anthropicSystemWithCache ──
{
  const blocks = A.anthropicSystemWithCache('merhaba sistem');
  check('K3 cache: düz dize → blok dizi', Array.isArray(blocks) && blocks.length === 1
    && blocks[0].type === 'text' && blocks[0].text === 'merhaba sistem'
    && blocks[0].cache_control && blocks[0].cache_control.type === 'ephemeral',
    JSON.stringify(blocks));
  const joined = A.anthropicSystemWithCache([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
  check('K3 cache: dizideki bloklar birleştirilir', joined.length === 1 && joined[0].text === 'a\n\nb');
  const gone = A.anthropicSystemWithCache([{ type: 'text', text: ' '
  }]);
  check('K3 cache: boş metne en azından boş blok döner', gone.length === 1 && gone[0].cache_control.type === 'ephemeral');
}

// ── 3) sahte uç: OPT-İN enjeksiyon + 4xx düşürme ──
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const okFrame = () => sse({ type: 'message_start', message: { usage: { input_tokens: 1, output_tokens: 1 } } })
  + sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } })
  + sse({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } })
  + sse({ type: 'message_stop' });
const DONEA = sse({ type: 'message_stop' });

function mockServer({ failWith }) {
  const bodies = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { bodies.push(JSON.parse(body)); } catch { bodies.push(null); }
      if (failWith && bodies.length <= 1) {
        res.writeHead(failWith, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `HTTP ${failWith} ya` } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(okFrame() + DONEA);
      res.end();
    });
  });
  const listen = () => new Promise((r) => server.listen(0, '127.0.0.1', r));
  const close = () => new Promise((r) => server.close(r));
  return { server, bodies, listen, close };
}

{
  // OPT-İN AÇIK: ilk istekte system BLOK dizi + cache_control
  const m = mockServer({});
  await m.listen();
  const provider = { id: 't', name: 'T', kind: 'anthropic', baseUrl: `http://127.0.0.1:${m.server.address().port}`, prompt_cache: true };
  await A.callAnthropic({ provider, model: 'm1', system: 'sistem metni', messages: [{ role: 'user', content: 'selam' }], tools: [], signal: null, emit: () => {} });
  const sys = m.bodies[0] && m.bodies[0].system;
  check('K3 uç: opt-in açıkken system BLOK dizidir', Array.isArray(sys) && sys[0].cache_control
    && sys[0].text === 'sistem metni', JSON.stringify(sys));
  await m.close();
}
{
  // OPT-İN KAPALI: system düz dize — önceki davranış korunur
  const m = mockServer({});
  await m.listen();
  const provider = { id: 't', name: 'T', kind: 'anthropic', baseUrl: `http://127.0.0.1:${m.server.address().port}` };
  await A.callAnthropic({ provider, model: 'm1', system: 'sistem metni', messages: [{ role: 'user', content: 'selam' }], tools: [], signal: null, emit: () => {} });
  eq('K3 uç: opt-in kapalıyken system düz dize (önceki davranış)', typeof m.bodies[0].system, 'string');
  await m.close();
}
{
  // 4xx: kalıcı işaret + ikinci istekte çıplak gövde
  const m = mockServer({ failWith: 400 });
  await m.listen();
  const provider = { id: 't', name: 'T', kind: 'anthropic', baseUrl: `http://127.0.0.1:${m.server.address().port}`, prompt_cache: true };
  const out = await A.callAnthropic({ provider, model: 'm1', system: 'sistem metni', messages: [{ role: 'user', content: 'selam' }], tools: [], signal: null, emit: () => {} });
  check('K3 4xx: kalıcı işaret düşer', provider.promptCacheBroken === true, JSON.stringify(provider));
  check('K3 4xx: ilk istek blok dizi iken ikinci istek çıplak gövde',
    Array.isArray(m.bodies[0].system) && typeof m.bodies[1].system === 'string',
    `${JSON.stringify(m.bodies[0].system)} | ${JSON.stringify(m.bodies[1].system)}`);
  check('K3 4xx: ikinci deneme sonucu 200 (metin alındı)', out.text === 'ok', JSON.stringify(out));
  check('K3 4xx: iki istek birden', m.bodies.length === 2, String(m.bodies.length));
  await m.close();
}

// ── 4) araç sırası deterministik ──
{
  const a1 = JSON.stringify(A.toolNamesForMode('full', {}));
  const a2 = JSON.stringify(A.toolNamesForMode('full', {}));
  eq('K3 araç sırası deterministik', a1, a2);
}

// ── 5) duyarlılık kanıtı: enjeksiyon satırı çıkarılırsa iddia DÜŞER ──
{
  const origFile = path.join(appDir, 'providers', 'agent.js');
  const brokenFile = path.join(appDir, 'providers', 'agent__k3broken.js');
  const src = fs.readFileSync(origFile, 'utf8');
  const marker = 'if (cacheOn) body.system = anthropicSystemWithCache(system);';
  check('K3 duyarlılık: enjeksiyon çapası bulunur', src.includes(marker));
  if (src.includes(marker)) {
    fs.writeFileSync(brokenFile, src.replace(marker, '// enjeksiyon çıkarıldı (k3broken)'));
    try {
      const B = require(brokenFile);
      const m = mockServer({});
      await m.listen();
      const provider = { id: 't', name: 'T', kind: 'anthropic', baseUrl: `http://127.0.0.1:${m.server.address().port}`, prompt_cache: true };
      await B.callAnthropic({ provider, model: 'm1', system: 'sistem metni', messages: [{ role: 'user', content: 'selam' }], tools: [], signal: null, emit: () => {} });
      check('K3 duyarlılık: ihlal enjeksiyonında cache_control KAYBOLDU — kapı hassas',
        typeof m.bodies[0].system === 'string', JSON.stringify(m.bodies[0].system && m.bodies[0].system[0]));
      await m.close();
    } finally {
      for (const c of Object.keys(require.cache)) if (c.includes('agent__k3broken')) delete require.cache[c];
      try { fs.unlinkSync(brokenFile); } catch { /* yok */ }
    }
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
// process.exit() DEĞİL: mock sunucunun soketleri kapanırken zorla çıkış, Windows
// libuv'de "!(handle->flags & UV_HANDLE_CLOSING)" iddiasını düşürüyor ve kapı,
// bütün kontroller geçse bile kırmızı görünüyordu. exitCode ile döngü kendi
// kapanışını yapar; artık tutamaç kalmazsa süreç normal biter.
process.exitCode = failed === 0 ? 0 : 1;
