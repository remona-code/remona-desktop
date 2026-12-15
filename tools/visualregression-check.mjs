#!/usr/bin/env node
// check:visualregression — E13 görsel regresyon sözleşmesi.
//
// Electron/gerçek tarayıcı GEREKTİRMEZ: görüntü kareleri sahte `browserCall`
// ile, model döngüsü sahte OpenAI SSE ucuyla değiştirilir. Sınanan ürün kodu:
//   · üç genişlik (390/768/1280) + önce/sonra bitmap zorunlu;
//   · değişen hücreler bölge kutularına birleşir (deterministik);
//   · erişilebilirlik ağacı eklenen/silinen/değişen düğümleri ayrılır;
//   · kayıt `<workspace>/.remona/visual-regression/<runId>/` altına yazılır;
//   · `done.visualRegression` karta uygun kayıt+görüntüleri taşır;
//   · görüntüler MODEL ÇIKTISINA sızmaz; alt ajan `:` kimliği kodlanır.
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
const vr = require(path.join(ROOT, 'providers', 'visual-regression.js'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok  ' + name + (detail ? '  — ' + detail : '')); return; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? '  — ' + detail : ''));
}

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

function bitmap(width, height, changed) {
  const data = Buffer.alloc(width * height * 4);
  if (changed) {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * width + x) * 4;
        data[i] = 255;
        data[i + 3] = 255;
      }
    }
  }
  return { width, height, data };
}

// ── 1) saf çekirdek ─────────────────────────────────────────────────────────
{
  const before = bitmap(390, 32, false);
  const after = bitmap(390, 32, true);
  const d = vr.diffBitmaps(before, after);
  ok('diff: değişen piksel sayılır', d.ok && d.changedPixels === 64, String(d.changedPixels));
  ok('diff: bölge kutusu üretilir', d.ok && d.regions.length === 1 && d.regions[0].x === 0 && d.regions[0].y === 0,
    JSON.stringify(d.regions));
  const same = vr.diffBitmaps(before, bitmap(390, 32, false));
  ok('diff: değişmeyen kare bölge üretmez', same.ok && same.changedPixels === 0 && same.regions.length === 0);
  const bad = vr.diffBitmaps(before, { width: 391, height: 32, data: Buffer.alloc(391 * 32 * 4) });
  ok('diff: boyut uyuşmazlığı hata', !bad.ok && bad.error === 'dimension_mismatch', JSON.stringify(bad));
  const a = vr.diffA11y(
    [{ key: 'a', role: 'button', name: 'Gönder' }, { key: 'b', role: 'link', name: 'Eski' }],
    [{ key: 'a', role: 'button', name: 'Gönder' }, { key: 'c', role: 'textbox', name: 'Yeni' }, { key: 'b', role: 'link', name: 'Yeni' }],
  );
  ok('a11y: eklenen/silinen/değişen ayrılır',
    a.counts.added === 1 && a.counts.removed === 0 && a.counts.changed === 1,
    JSON.stringify(a.counts));
  const a2 = vr.diffA11y([{ key: 'x', role: 'button', name: 'A' }], [{ key: 'x', role: 'button', name: 'A' }]);
  ok('a11y: aynı ağaç fark üretmez', a2.counts.added + a2.counts.removed + a2.counts.changed === 0);
}

// ── 2) kayıt + depolama (alt ajan `:` kimliği dahil) ────────────────────────
{
  const widths = [390, 768, 1280].map((width) => ({
    width, before: bitmap(width, 32, false), after: bitmap(width, 32, true),
  }));
  const made = vr.buildRecord({
    runId: 'kok:sub1@x1', url: 'http://x.test/', widths,
    a11yBefore: [{ key: 'a', role: 'button', name: 'Eski' }],
    a11yAfter: [{ key: 'a', role: 'button', name: 'Yeni' }],
    recordedAt: 1,
  });
  ok('kayıt üç genişlikle üretilir', made.ok && made.record.widths.length === 3, JSON.stringify(made));
  ok('kayıt kimliği vreg1-', made.ok && /^vreg1-[0-9a-f]{16}$/.test(made.record.visualId));
  ok('kayıt a11y değişimini taşır', made.ok && made.record.a11y.counts.changed === 1);
  const made2 = vr.buildRecord({
    runId: 'kok:sub1@x1', url: 'http://x.test/', widths,
    a11yBefore: [{ key: 'a', role: 'button', name: 'Eski' }],
    a11yAfter: [{ key: 'a', role: 'button', name: 'Yeni' }],
    recordedAt: 1,
  });
  ok('kayıt deterministik', made.ok && made2.ok && made.record.visualId === made2.record.visualId);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'vreg-check-'));
  const images = [];
  for (const width of [390, 768, 1280]) {
    for (const phase of ['before', 'after']) images.push({ width, phase, data: png(width, 32, phase + width) });
  }
  const saved = vr.saveVisual({ workspace: ws, record: made.record, images });
  ok('kayıt diske yazılır', saved.ok === true, JSON.stringify(saved));
  const dirs = fs.readdirSync(path.join(ws, '.remona', 'visual-regression'));
  ok('dizin Windows-güvenli (ham `:` yok)', dirs.length === 1 && dirs[0].indexOf(':') < 0, JSON.stringify(dirs));
  const rr = vr.readVisual({ workspace: ws, runId: 'kok:sub1@x1', inline: true });
  ok('kayıt geri okunur', rr.ok && rr.total === 1, JSON.stringify(rr && { total: rr.total }));
  ok('altı görüntü inline döner', rr.ok && Object.keys(rr.items[0].images || {}).length === 6);
  const payload = vr.readForPayload({ workspace: ws, runId: 'kok:sub1@x1' });
  ok('kart payload altı görüntü taşır', payload.ok && Object.keys(payload.items[0].images || {}).length === 6);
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
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'vreg-agent-'));
  const fakeBrowser = async (cmd, params) => {
    if (cmd === 'visual') {
      const phase = String(params.phase || '');
      const changed = phase === 'after';
      return {
        ok: true, phase, scope: params.chat, url: 'http://x.test/', title: 'Test',
        a11y: changed
          ? [{ key: 'a', role: 'button', name: 'Gönder' }, { key: 'b', role: 'textbox', name: 'Yeni' }]
          : [{ key: 'a', role: 'button', name: 'Gönder' }],
        images: [390, 768, 1280].map((width) => ({
          width, height: 800,
          dataUrl: dataUrl(width, 800, phase + width),
          bitmap: bitmap(width, 800, changed),
        })),
      };
    }
    if (cmd === 'click') return { ok: true, url: 'http://x.test/', title: 'Test' };
    if (cmd === 'state') return { ok: true, url: 'http://x.test/', title: 'Test', elements: [], text: '' };
    return { ok: false, error: 'beklenmeyen ' + cmd };
  };
  const server = await startFakeModel([
    { tool_calls: [{ index: 0, id: 'v1', name: 'browser', arguments: JSON.stringify({ action: 'visual', phase: 'before' }) }] },
    { tool_calls: [{ index: 0, id: 'c1', name: 'browser', arguments: JSON.stringify({ action: 'click', ref: 'e1' }) }] },
    { tool_calls: [{ index: 0, id: 'v2', name: 'browser', arguments: JSON.stringify({ action: 'visual', phase: 'after' }) }] },
    { content: 'bitti' },
  ]);
  const events = [];
  let summary = null;
  try {
    summary = await agent.runLocalAgent({
      provider: { id: 'test', name: 'Test', kind: 'openai', baseUrl: server.url, key: 'k', models: [{ id: 'm1', name: 'M1' }] },
      request: {
        model: 'm1', workspace: ws, task: 'görsel', mode: 'full',
        chat_id: 'c1', browser_scope: 'c1', run_id: 'run-vreg-int', history: [],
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
  ok('done görsel kayıt taşır', !!(done && done.p && Array.isArray(done.p.visualRegression) && done.p.visualRegression.length === 1));
  const item = done && done.p && done.p.visualRegression && done.p.visualRegression[0];
  ok('kayıt üç genişlik + bölge taşır', item && item.record.widths.length === 3
    && item.record.widths.every((w) => w.regions.length === 1 && w.changedPixels > 0),
  JSON.stringify(item && item.record.widths.map((w) => ({ w: w.width, px: w.changedPixels, r: w.regions.length }))));
  ok('a11y eklenen düğüm sayılır', item && item.record.a11y.counts.added === 1, JSON.stringify(item && item.record.a11y.counts));
  ok('altı görüntü karta girdi', item && Object.keys(item.images || {}).length === 6);
  const out = events.filter((x) => x.e === 'tool_result' && x.p && x.p.name === 'browser').map((x) => x.p.output || '').join('\n');
  ok('model çıktısında base64 YOK', out.indexOf('data:image') < 0);
  const rr = vr.readVisual({ workspace: ws, runId: 'run-vreg-int', inline: false });
  ok('diskten okunan kayıt aynı', rr.ok && rr.total === 1);
  fs.rmSync(ws, { recursive: true, force: true });
}

await integration();

// ── 4) doğrudan araç hataları (fail-closed) ─────────────────────────────────
async function toolErrors() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'vreg-err-'));
  const fail = (msg) => ({ display: 'browser reddedildi', output: String(msg), isError: true });
  const ctx = {
    runId: 'run-err', chatId: 'c1', browserScope: 'c1', mode: 'full',
    sandbox: { root: ws, resolve: (rel) => path.join(ws, rel) },
    runState: { snapshots: new Map() },
    browserCall: async (cmd, params) => {
      if (cmd === 'visual') {
        return {
          ok: true, phase: params.phase, url: 'http://x.test/',
          a11y: [],
          images: [390, 768, 1280].map((width) => ({
            width, height: 800, dataUrl: dataUrl(width, 800, params.phase + width), bitmap: bitmap(width, 800, params.phase === 'after'),
          })),
        };
      }
      return { ok: true };
    },
  };
  let r = await agent.runBrowserTool({ action: 'visual', phase: 'after' }, ctx, fail);
  ok('önce olmadan after reddedilir', r.isError === true && /önce phase/.test(r.output), r.output);
  r = await agent.runBrowserTool({ action: 'visual', phase: 'before' }, ctx, fail);
  ok('before açılır', r.isError !== true, r.output);
  r = await agent.runBrowserTool({ action: 'visual', phase: 'before' }, ctx, fail);
  ok('ikinci before reddedilir', r.isError === true && /zaten açık/.test(r.output), r.output);
  const noRun = { ...ctx, runId: '', runState: { snapshots: new Map() } };
  r = await agent.runBrowserTool({ action: 'visual', phase: 'before' }, noRun, fail);
  ok('koşu kimliği yoksa fail-closed', r.isError === true && /koşu kimliği/.test(r.output), r.output);
  const two = { ...ctx, runState: { snapshots: new Map() }, browserCall: async () => ({
    ok: true, phase: 'before', url: 'http://x.test/', a11y: [], images: [390, 768].map((w) => ({ width: w, dataUrl: dataUrl(w, 800, 'x'), bitmap: bitmap(w, 800, false) })),
  }) };
  r = await agent.runBrowserTool({ action: 'visual', phase: 'before' }, two, fail);
  ok('iki genişlik reddedilir', r.isError === true && /üç genişlik/.test(r.output), r.output);
  fs.rmSync(ws, { recursive: true, force: true });
}

await toolErrors();

console.log('\n' + pass + '/' + (pass + fail) + ' denetim geçti');
if (fail) for (const f of failures) console.log('  ✗ ' + f);
// Windows/libuv: model sunucusu ve ajan döngüsü soketleri aynı tikte
// kapanırken native assertion üretiyordu; önce teardown, sonra çıkış.
process.exitCode = fail ? 1 : 0;
setTimeout(() => process.exit(process.exitCode), 150).unref();
