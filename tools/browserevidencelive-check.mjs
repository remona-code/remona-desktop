#!/usr/bin/env node
// check:browserevidencelive — C09 canlı kanıt üretiminin sözleşmesi.
//
// Electron/gerçek tarayıcı GEREKTİRMEZ: renderer'ın `evidence` komutu sahte `browserCall`
// ile, model döngüsü de sahte OpenAI SSE ucuyla değiştirilir. Sınanan şey
// ürünün kendi kodudur:
//   · iki genişlik + iki faz zorunlu; PNG'nin GERÇEK genişliği eşleşmeli;
//   · adımlar otomatik kaydedilir, yazılan metin/URL sorgusu kayda GİRMEZ;
//   · kayıt `browser-evidence.saveEvidence` ile aynı sürüme bağlanır;
//   · `done.browserEvidence` karta uygun `readRun` öğelerini taşır;
//   · görüntü base64'ü MODEL ÇIKTISINA sızmaz;
//   · alt ajan `:` kimliği Windows'ta güvenli dizine kodlanır.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agent = require(path.join(ROOT, 'providers', 'agent.js'));
const browserEvidence = require(path.join(ROOT, 'providers', 'browser-evidence.js'));
const runLib = require(path.join(ROOT, 'providers', 'browser-evidence-run.js'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok  ' + name + (detail ? '  — ' + detail : '')); return; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? '  — ' + detail : ''));
}

// ── sentetik PNG: imza + IHDR (saveEvidence/decodeShot yalnız bunları okur) ──
function png(width, height, tag) {
  const b = Buffer.alloc(48);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b.write(String(tag || 'x'), 24, 'ascii');
  return b;
}
const dataUrl = (w, h, tag) => 'data:image/png;base64,' + png(w, h, tag).toString('base64');
const shots = (phase) => [
  { width: 390, height: 844, dataUrl: dataUrl(390, 844, phase + '390') },
  { width: 1280, height: 800, dataUrl: dataUrl(1280, 800, phase + '1280') },
];

// ── 1) saf yardımcılar ─────────────────────────────────────────────────────
{
  ok('pngWidth 390', runLib.pngWidth(png(390, 844)) === 390, String(runLib.pngWidth(png(390, 844))));
  ok('pngWidth 1280', runLib.pngWidth(png(1280, 800)) === 1280);
  ok('PNG olmayan reddedilir', !runLib.decodeShot('data:image/jpeg;base64,AAAA').ok);
  const built = runLib.buildImages(shots('before'), shots('after'));
  ok('buildImages 4 kare üretir', built.ok && built.images.length === 4, JSON.stringify(built && built.error));
  const wrong = runLib.buildImages(
    [{ width: 390, dataUrl: dataUrl(710, 844, 'x') }],
    [{ width: 390, dataUrl: dataUrl(390, 844, 'y') }],
  );
  ok('ölçeklenmiş kare "390" sayılmaz', !wrong.ok && wrong.error === 'image_width_mismatch', JSON.stringify(wrong));
  const step = runLib.stepOf('type', { ref: 'e3', text: 'gizli-sifre' });
  ok('adımda yazılan metin yok', JSON.stringify(step) === '{"action":"type","target":"e3"}', JSON.stringify(step));
  const goto = runLib.stepOf('goto', { url: 'https://x.test/a?token=sir#frag' });
  ok('adımda URL sorgusu yok', goto && goto.target === 'https://x.test/a', JSON.stringify(goto));
  ok('bilinmeyen eylem adım üretmez', runLib.stepOf('console', {}) === null);
}

// ── 2) alt ajan koşu kimliği: Windows'ta `:` dizin adı olamaz ───────────────
{
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'c09-sub-'));
  const runId = 'kok:sub1@x1';
  const built = runLib.buildImages(shots('before'), shots('after'));
  const saved = browserEvidence.saveEvidence({
    workspace: ws, runId, chatId: 'c1', url: 'http://x.test/',
    steps: [{ action: 'click', target: '#b' }], verdict: 'pass',
    sourceHash: 'src1-test', images: built.images, recordedAt: 123,
  });
  ok('alt ajan kimliğiyle kayıt', saved.ok === true, JSON.stringify(saved));
  const rr = browserEvidence.readRun({ workspace: ws, runId, inline: true });
  ok('alt ajan kaydı geçerli okunur', rr.ok && rr.total === 1 && rr.items[0].status === 'valid',
    JSON.stringify(rr && rr.items && rr.items[0] && { status: rr.items[0].status, reasons: rr.items[0].reasons }));
  ok('kayıtta ham runId korunur', rr.items[0].record.runId === runId);
  const dirs = fs.readdirSync(path.join(ws, '.remona', 'evidence', 'browser'));
  ok('dizin adı Windows-güvenli', dirs.length === 1 && dirs[0].indexOf(':') < 0, JSON.stringify(dirs));
  ok('listRuns ham kimliği döndürür', browserEvidence.listRuns({ workspace: ws }).runs.includes(runId));
  const payload = runLib.readForPayload({ workspace: ws, runId });
  ok('payload dört görüntü taşır', payload.ok && Object.keys(payload.items[0].images || {}).length === 4);
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 3) sahte model + sahte browserCall ile GERÇEK ajan koşusu ───────────────
function startFakeModel(turns) {
  let idx = 0;
  const sse = (o) => 'data: ' + JSON.stringify(o) + '\n\n';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const turn = turns[Math.min(idx, turns.length - 1)];
      idx++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      if (turn.tool_calls) {
        for (const tc of turn.tool_calls) {
          res.write(sse({
            choices: [{ index: 0, delta: { tool_calls: [{ index: tc.index || 0, id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.arguments } }] } }],
          }));
        }
      }
      if (turn.content) res.write(sse({ choices: [{ index: 0, delta: { content: turn.content } }] }));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: turn.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: 'http://127.0.0.1:' + server.address().port + '/v1',
      close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(done); }),
    }));
  });
}

async function integration() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'c09-agent-'));
  const seen = [];
  const fakeBrowser = async (cmd, params) => {
    seen.push({ cmd, params });
    if (cmd === 'evidence') {
      const phase = String(params.phase || '');
      return { ok: true, phase, scope: params.chat, url: 'http://x.test/', title: 'Test', images: shots(phase) };
    }
    if (cmd === 'click') return { ok: true, url: 'http://x.test/', title: 'Test' };
    if (cmd === 'state') return { ok: true, url: 'http://x.test/', title: 'Test', elements: [], text: '' };
    return { ok: false, error: 'beklenmeyen ' + cmd };
  };
  const server = await startFakeModel([
    { tool_calls: [{ index: 0, id: 'w1', name: 'write_file', arguments: JSON.stringify({ path: 'app.js', content: 'const a=1;\n' }) }] },
    { tool_calls: [{ index: 0, id: 'e1', name: 'browser', arguments: JSON.stringify({ action: 'evidence', phase: 'before' }) }] },
    { tool_calls: [{ index: 0, id: 'c1', name: 'browser', arguments: JSON.stringify({ action: 'click', ref: 'e1' }) }] },
    { tool_calls: [{ index: 0, id: 'e2', name: 'browser', arguments: JSON.stringify({ action: 'evidence', phase: 'after', verdict: 'pass' }) }] },
    { content: 'bitti' },
  ]);
  const events = [];
  let summary = null;
  try {
    summary = await agent.runLocalAgent({
      provider: { id: 'test', name: 'Test', kind: 'openai', baseUrl: server.url, key: 'k', models: [{ id: 'm1', name: 'M1' }] },
      request: {
        model: 'm1', workspace: ws, task: 'kanıt', mode: 'full',
        chat_id: 'c1', browser_scope: 'c1', run_id: 'run-c09-int', history: [],
      },
      signal: null,
      emit: (e, p) => events.push({ e, p }),
      log: () => {},
      resolveAuth: async () => ({}),
      browserCall: fakeBrowser,
      computerEnabled: false,
    });
  } finally {
    await server.close();
  }

  const done = events.find((x) => x.e === 'done');
  ok('koşu tamamlandı', summary && summary.reason === 'finished', summary && summary.reason);
  ok('done tarayıcı kanıtı taşır', !!(done && done.p && Array.isArray(done.p.browserEvidence) && done.p.browserEvidence.length === 1));
  const item = done && done.p && done.p.browserEvidence && done.p.browserEvidence[0];
  ok('kanıt geçerli/pass', item && item.status === 'valid' && item.verdict === 'pass', JSON.stringify(item && { status: item.status, verdict: item.verdict, reasons: item.reasons }));
  ok('dört görüntü karta girdi', item && Object.keys(item.images || {}).length === 4, JSON.stringify(item && Object.keys(item.images || {})));
  ok('adım yalnız gerçek tıklama', item && JSON.stringify(item.record.steps) === '[{"action":"click","target":"e1"}]', JSON.stringify(item && item.record.steps));
  ok('kaynak sürümü bağı dolu', item && /^src1-[0-9a-f]{16}$/.test(String(item.record.sourceHash)), item && item.record.sourceHash);
  ok('kayıt koşuya bağlı', item && item.record.runId === 'run-c09-int');
  const toolOut = events.filter((x) => x.e === 'tool_result' && x.p && x.p.name === 'browser').map((x) => x.p.output || '').join('\n');
  ok('model çıktısında base64 YOK', toolOut.indexOf('data:image') < 0);
  ok('kapsam her tarayıcı çağrısına bağlandı', seen.filter((c) => c.cmd !== 'state').every((c) => c.params.chat === 'c1'));
  const rr = browserEvidence.readRun({ workspace: ws, runId: 'run-c09-int', inline: false });
  ok('diskten okunan kayıt aynı sonucu verir', rr.ok && rr.total === 1 && rr.items[0].status === 'valid');
  fs.rmSync(ws, { recursive: true, force: true });
}

await integration();

// ── 4) doğrudan araç hataları (fail-closed) ─────────────────────────────────
async function toolErrors() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'c09-err-'));
  const fail = (msg) => ({ display: 'browser reddedildi', output: String(msg), isError: true });
  const ctx = {
    runId: 'run-err', chatId: 'c1', browserScope: 'c1', mode: 'full',
    sandbox: { root: ws, resolve: (rel) => path.join(ws, rel) },
    runState: { snapshots: new Map() },
    browserCall: async (cmd, params) => {
      if (cmd === 'evidence') return { ok: true, phase: params.phase, url: 'http://x.test/', images: shots(params.phase) };
      return { ok: true };
    },
  };
  let r = await agent.runBrowserTool({ action: 'evidence', phase: 'after', verdict: 'pass' }, ctx, fail);
  ok('önce olmadan after reddedilir', r.isError === true && /önce phase/.test(r.output), r.output);
  r = await agent.runBrowserTool({ action: 'evidence', phase: 'before' }, ctx, fail);
  ok('before açılır', r.isError !== true, r.output);
  r = await agent.runBrowserTool({ action: 'evidence', phase: 'before' }, ctx, fail);
  ok('ikinci before reddedilir', r.isError === true && /zaten açık/.test(r.output), r.output);
  r = await agent.runBrowserTool({ action: 'evidence', phase: 'after', verdict: 'pass' }, ctx, fail);
  ok('adımsız after reddedilir', r.isError === true && /adım[ıi]? yok/.test(r.output), r.output);

  const ctx2 = { ...ctx, runState: { snapshots: new Map() }, browserCall: async (cmd, params) => {
    if (cmd === 'evidence' && params.phase === 'before') return { ok: true, phase: 'before', url: 'http://x.test/', images: shots('before') };
    if (cmd === 'evidence') return { ok: true, phase: 'after', url: 'http://x.test/', images: [
      { width: 390, height: 844, dataUrl: dataUrl(710, 844, 'bad') },
      { width: 1280, height: 800, dataUrl: dataUrl(1280, 800, 'ok') },
    ] };
    return { ok: true };
  } };
  await agent.runBrowserTool({ action: 'evidence', phase: 'before' }, ctx2, fail);
  ctx2.runState.browserEvidence.steps.push({ action: 'click', target: 'e1' });
  r = await agent.runBrowserTool({ action: 'evidence', phase: 'after', verdict: 'pass' }, ctx2, fail);
  ok('yanlış görüntü genişliği reddedilir', r.isError === true && /(genişlik|görüntü)/.test(r.output), r.output);

  const noRun = { ...ctx, runId: '', runState: { snapshots: new Map() } };
  r = await agent.runBrowserTool({ action: 'evidence', phase: 'before' }, noRun, fail);
  ok('koşu kimliği yoksa fail-closed', r.isError === true && /koşu kimliği/.test(r.output), r.output);
  fs.rmSync(ws, { recursive: true, force: true });
}

await toolErrors();

console.log('\n' + pass + '/' + (pass + fail) + ' denetim geçti');
if (fail) {
  for (const f of failures) console.log('  ✗ ' + f);
}
// Windows/libuv: model sunucusu ve ajan döngüsünün kapanan soketleri aynı
// tikte process.exit ile buluşunca native assertion üretiyordu (check:stop
// ile aynı sınıf). Önce doğal teardown'a fırsat ver, sonra kodu uygula.
process.exitCode = fail ? 1 : 0;
setTimeout(() => process.exit(process.exitCode), 150).unref();
