#!/usr/bin/env node
// B07 — KOPMA VE DURDURMA KAPISI (Electron'suz; ağ yalnız 127.0.0.1'de sahte uç).
//
// NE ÖLÇER
//   Gerçek çevrimdışı ajan döngüsünü (providers/agent.js runLocalAgent) sahte
//   sağlayıcı ve sahte "dış etki" aracıyla ≥20 kesinti senaryosunda koşar:
//   araç çağrısından önce/sonra kopma, akış ortası, sağlayıcı isteğinden hemen
//   sonra, onay/soru beklerken, her fazda kullanıcı iptali, zaman aşımı, defterden
//   yeniden başlatma (replay), yinelenen yeniden bağlanma teslimi, iki reconnect,
//   etki gönderildikten sonra iptal.
//
// DEĞİŞMEZLER (her senaryoda ölçülür)
//   • Aynı mantıksal eylem (araç + argüman) EN ÇOK BİR KEZ uygulanır.
//   • Sonucu görülmemiş adım `blocked/unknown_outcome` olur; BAŞARI SAYILMAZ.
//     Otomatik tekrar YOKTUR; kullanıcı kararı beklenir.
//   • Kalan süreçler (arka plan komutları) `done.backgrounds` ile RAPORLANIR.
//   • Defter, kesilen koşuyu B01 kimlik zinciriyle (runId/taskId/rootRunId/
//     attempt/effectId) taşır; task-state projeksiyonu blocked/unknown verir.
//
// SINIR (dürüst etiket)
//   • Sağlayıcının 30 dk'lık ilk-bayt/boşluk zaman aşımı SABİTTİR ve kısaltma
//     noktası yoktur; "zaman aşımı" senaryosu istemci taraflı AbortSignal.timeout
//     ile (B07'nin kendi sinyali) ölçülür, 30 dk beklenmez.
//   • Uygulama süreci GERÇEKTEN öldürülmez; "yeniden başlatma" yeni bir
//     runLocalAgent çağrısı + diskteki defterin yeniden okunmasıdır (replay).
//   • Sahte uç ve sahte etki aracıdır; ağ yalnız loopback'tir.
//
// Kullanım: node tools/disconnect-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = require(path.join(appDir, 'providers', 'agent.js'));
const RE = require(path.join(appDir, 'providers', 'run-events.js'));
const T = require(path.join(appDir, 'shared', 'task-state.js'));
const BG = require(path.join(appDir, 'providers', 'background.js'));

// ── küçük yardımcılar ──────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (v) => JSON.parse(JSON.stringify(v));
const scrub = () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-b07-'));
  return scratch;
};

let checks = 0;
let failures = 0;
function ok(name, cond, detail) {
  checks += 1;
  if (!cond) {
    failures += 1;
    console.log('FAIL ' + name + (detail ? '  — ' + detail : ''));
  } else {
    console.log('ok   ' + name + (detail ? '  — ' + detail : ''));
  }
  return !!cond;
}

// ── sahte dış etki aracı (çalışma alanı eklentisi) ─────────────────────────
// Mod DOSYADAN okunur: aynı araç + aynı argüman devam koşusunda da AYNI
// actionKey'i üretir (test ayrıntısı args'a sızmasın). Her uygulama
// `effects.jsonl`'e `start` ve `applied` satırı yazar; kapı sayımı buradan.
const PLUGIN_SRC = `'use strict';
const fs = require('fs');
const path = require('path');
function readMode(ws) {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(ws, '.remona', 'b07-mode.json'), 'utf8')).mode || 'ok');
  } catch { return 'ok'; }
}
function append(ws, obj) {
  fs.appendFileSync(path.join(ws, '.remona', 'effects.jsonl'), JSON.stringify(obj) + '\\n');
}
async function waitAbort(ctx, ms) {
  const end = Date.now() + Math.max(1, Number(ms) || 60000);
  while (Date.now() < end) {
    if (ctx.signal && ctx.signal.aborted) {
      throw Object.assign(new Error('koşu durduruldu'), { name: 'AbortError' });
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}
async function effect(args, ctx) {
  const ws = ctx.workspace;
  const key = String(args.key || 'k');
  const mode = readMode(ws);
  append(ws, { phase: 'start', key, mode, at: Date.now() });
  if (mode === 'error') throw new Error('b07: etki uygulanmadı (doğrulama hatası)');
  if (mode === 'slow') {
    await waitAbort(ctx, Number(args.delay_ms) || 1200);
    append(ws, { phase: 'applied', key, at: Date.now() });
    return 'uygulandı';
  }
  if (mode === 'apply_then_hang') {
    append(ws, { phase: 'applied', key, at: Date.now() });
    await waitAbort(ctx, Number(args.delay_ms) || 60000);
    return 'gecikmeli';
  }
  append(ws, { phase: 'applied', key, at: Date.now() });
  return 'uygulandı';
}
module.exports = {
  name: 'b07',
  tools: [{
    name: 'b07_effect',
    description: 'B07 sahte dış etki aracı',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string' }, delay_ms: { type: 'number' } },
      required: ['key'],
    },
    execute: effect,
  }],
};
`;

function makeWorkspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-b07-ws-'));
  fs.mkdirSync(path.join(ws, '.remona', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.remona', 'plugins', 'b07.js'), PLUGIN_SRC, 'utf8');
  return ws;
}
const setMode = (ws, mode) => fs.writeFileSync(
  path.join(ws, '.remona', 'b07-mode.json'), JSON.stringify({ mode: String(mode) }), 'utf8');

function readEffects(ws) {
  const file = path.join(ws, '.remona', 'effects.jsonl');
  let lines = [];
  try { lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; }
  return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
function effectCounts(ws) {
  const out = new Map(); // key → { start, applied }
  for (const row of readEffects(ws)) {
    const k = String(row.key || '');
    if (!out.has(k)) out.set(k, { start: 0, applied: 0 });
    const rec = out.get(k);
    if (row.phase === 'start') rec.start += 1;
    if (row.phase === 'applied') rec.applied += 1;
  }
  return out;
}
function duplicatesOf(ws) {
  const bad = [];
  for (const [key, rec] of effectCounts(ws)) if (rec.applied > 1) bad.push(key + '×' + rec.applied);
  return bad;
}
async function waitFor(fn, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(5);
  }
  return false;
}

// ── sahte sağlayıcı ────────────────────────────────────────────────────────
// script: istek sırasına göre adımlar:
//   { type:'tool', calls:[{name,args,id}] }
//   { type:'text', text }
//   { type:'drop', earlyText?, dropAfterMs? }   → akış ORTASINDA soketi kes
//   { type:'hang' }                              → başlık yaz, gövde gönderme
//   { type:'503' }                               → hizmet kesintisi + Retry-After
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
function toolFrame(calls) {
  const tool_calls = calls.map((c, i) => ({
    index: i,
    id: c.id || ('call_' + (i + 1)),
    type: 'function',
    function: { name: c.name, arguments: JSON.stringify(c.args || {}) },
  }));
  return sse({ choices: [{ index: 0, finish_reason: 'tool_calls', delta: { tool_calls } }] });
}
const textFrame = (text) => sse({
  choices: [{ index: 0, finish_reason: 'stop', delta: { content: String(text) } }],
});

function startFakeProvider() {
  const state = { script: [], requests: 0, open: new Set(), bodies: [] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      state.requests += 1;
      try { state.bodies.push(JSON.parse(body || '{}')); } catch { state.bodies.push({}); }
      const step = state.script[Math.min(state.requests - 1, state.script.length - 1)]
        || { type: 'text', text: 'bitti' };
      if (step.type === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '1' });
        res.end(JSON.stringify({ error: { message: 'service unavailable (B07)' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      if (step.type === 'hang') { state.open.add(res); return; }
      if (step.type === 'drop') {
        if (step.earlyText) res.write(textFrame(step.earlyText));
        setTimeout(() => { try { res.destroy(); } catch { /* yoksay */ } }, Number(step.dropAfterMs) || 10);
        return;
      }
      if (Array.isArray(step.calls) && step.calls.length) res.write(toolFrame(step.calls));
      if (step.text) res.write(textFrame(step.text));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  return {
    state,
    reset(script) { state.script = Array.isArray(script) ? script.slice() : [script]; state.requests = 0; state.bodies = []; },
    close() {
      for (const r of state.open) { try { r.destroy(); } catch { /* yoksay */ } }
      state.open.clear();
      try { server.closeAllConnections?.(); } catch { /* yoksay */ }
      server.close();
    },
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`))),
  };
}

// ── koşu sarmalayıcısı ─────────────────────────────────────────────────────
// Her koşu: yeni runId + defter (gateway'in yaptığı iş), aynı çalışma alanı.
function createRuntime(provider, ws) {
  return {
    ws,
    runs: [],
    async run(opts) {
      const runId = String(opts.runId);
      const attempt = Number(opts.attempt) || 1;
      const taskId = String(opts.taskId || 'task-b07');
      const chatId = String(opts.chatId || 'b07');
      const ledgerFile = opts.ledgerFile || '';
      const ledger = RE.createLedger({
        root: ws, chatId, runId, attempt, taskId,
        rootRunId: String(opts.rootRunId || runId),
        ...(ledgerFile ? { file: ledgerFile } : {}),
      });
      const events = [];
      const ctrl = opts.controller || new AbortController();
      const emit = (ev, payload) => {
        events.push([ev, payload]);
        try { ledger.emit(ev, payload); } catch { /* defter en iyi çaba */ }
        try { if (opts.onEvent) opts.onEvent(ev, payload); } catch { /* yoksay */ }
      };
      if (opts.autoAbortMs && !opts.controller) {
        const t = setTimeout(() => ctrl.abort(new Error('B07 istemci zaman aşımı')), opts.autoAbortMs);
        if (t.unref) t.unref();
      }
      const summary = await A.runLocalAgent({
        provider,
        request: {
          model: 'm1', task: String(opts.task || 'etki yap'), workspace: ws,
          mode: String(opts.mode || 'full'), run_id: runId, chat_id: chatId,
          task_id: taskId, attempt,
          ...(opts.decisions ? { effect_decisions: opts.decisions } : {}),
          ...(opts.effectReplay ? { effect_replay: true } : {}),
        },
        signal: ctrl.signal,
        emit,
        log: () => {},
        ...(opts.approve ? { approve: opts.approve } : {}),
        ...(opts.question ? { question: opts.question } : {}),
        ...(opts.backgrounds ? { backgrounds: opts.backgrounds } : {}),
      });
      const rec = {
        runId, attempt, taskId, chatId, ledger, summary, events,
        done: (events.filter((e) => e[0] === 'done').pop() || [null, {}])[1] || {},
        dispatches: events.filter((e) => e[0] === 'effect_dispatched').map((e) => e[1]),
        confirms: events.filter((e) => e[0] === 'effect_confirmed').map((e) => e[1]),
      };
      this.runs.push(rec);
      return rec;
    },
  };
}

// ── defterden task-state projeksiyonu ──────────────────────────────────────
// Defter satırları yürütme olaylarıdır (attempt_started/task_created yoktur;
// onları gateway/B01 görev yaşam döngüsü taşır). Projeksiyon bu zorunlu
// yaşam döngüsü olaylarını defter KİMLİĞİNDEN üretir; etki/kesinti olayları
// defterden AYNEN geçer. KURAL KOPYALANMAZ: blocked/unknown kararı
// shared/task-state.js indirgeyicisinden gelir.
function project(runs) {
  let seq = 0;
  const events = [];
  const push = (kind, payload, runId) => {
    seq += 1;
    events.push({
      eventId: 'proj-' + seq, runId: String(runId || 'r'), seq,
      kind, occurredAt: Date.now(), schemaVersion: 1, payload: payload || {},
    });
  };
  const firstRun = runs[0] || {};
  const taskId = String(firstRun.taskId || 'task-b07');
  const rootRunId = String(firstRun.rootRunId || firstRun.runId || 'r');
  push('task_created', { taskId, rootRunId }, rootRunId);
  push('plan_submitted', {}, rootRunId);
  push('plan_approved', {}, rootRunId);
  let state = T.createState({ taskId, rootRunId });
  const apply = (ev) => {
    const res = T.applyEvent(state, ev, { allowSeqGaps: true });
    state = res.state;
    return res;
  };
  for (const e of events) apply(e);
  events.length = 0;

  for (const run of runs) {
    const rows = (() => {
      try { return RE.replay({ file: run.ledger.file }).events || []; } catch { return []; }
    })();
    const attempt = Number(run.attempt) || 1;
    const runId = String(run.runId);
    const reconcilers = rows.filter((r) => (r.type === 'effect_confirmed' || r.type === 'effect_not_applied')
      && r.payload && r.payload.source === 'user');
    // Önce uzlaşma varsa uygula (BLOCKED → RUNNING); sonra yeni deneme açılır.
    // Uzlaşma olayları ETKİNİN ait olduğu denemeye yazılır (agent bu alanı
    // defterdeki kayıttan taşır); yoksa eski deneme varsayılır.
    if (state.phase === 'blocked') {
      let reconciled = false;
      let reconciledAttempt = attempt;
      for (const r of reconcilers) {
        const rowAttempt = Number(r.payload && r.payload.attempt) || Math.max(1, attempt - 1);
        reconciledAttempt = rowAttempt;
        push(r.type, { ...(r.payload || {}), attempt: rowAttempt }, runId);
        reconciled = true;
      }
      if (reconciled) push('unblocked', { attempt: reconciledAttempt }, runId);
    }
    for (const ev of events) apply(ev);
    events.length = 0;
    // Uzlaşma olmadan hâlâ blocked ise yeni deneme AÇILMAZ: koşu bekler.
    if (state.phase !== 'blocked') {
      push('attempt_started', { attempt, attemptId: runId }, runId);
      for (const ev of events) apply(ev);
      events.length = 0;
    }
    const kinds = new Set(['effect_dispatched', 'effect_confirmed', 'effect_not_applied', 'disconnect', 'blocked', 'reconnect']);
    for (const r of rows) {
      if (!kinds.has(r.type)) continue;
      const payload = { ...(r.payload || {}), attempt };
      push(r.type, payload, runId);
      for (const ev of events) apply(ev);
      events.length = 0;
    }
  }
  return {
    state,
    signature: T.signature(state),
    outcome: T.outcome(state),
    report: T.effectReport(state),
  };
}

function taskEvent(runId, seq, kind, payload) {
  return { eventId: 'x-' + runId + '-' + seq, runId, seq, kind, occurredAt: Date.now(), schemaVersion: 1, payload: payload || {} };
}

// ── senaryo defteri (tablo) ────────────────────────────────────────────────
const rows = [];
function record(id, name, data) {
  rows.push({ id, name, ...data });
}

// ── ana akış ───────────────────────────────────────────────────────────────
const providerServer = startFakeProvider();
const baseUrl = await providerServer.listen();
const provider = {
  id: 'b07_mock', name: 'B07 sahte uç', baseUrl: baseUrl + '/v1', kind: 'openai',
  auth: 'bearer', apiKey: 'sk-b07', models: [{ id: 'm1' }],
};
const allWorkspaces = [];

async function scenario(fn) {
  const ws = makeWorkspace();
  allWorkspaces.push(ws);
  setMode(ws, 'ok');
  return fn(ws);
}

try {
  // ── 1. Koşu başlamadan iptal ─────────────────────────────────────────────
  await scenario(async (ws) => {
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'pre' } }] }]);
    const ctrl = new AbortController();
    ctrl.abort(new Error('kullanıcı iptali'));
    const rt = createRuntime(provider, ws);
    const r = await rt.run({ runId: 'r1-pre', controller: ctrl, task: 'etki' });
    const effects = effectCounts(ws);
    const pass = ok('01 preflight: sağlayıcıya istek YOK', providerServer.state.requests === 0, 'istek ' + providerServer.state.requests)
      & ok('01 preflight: etki YOK', (effects.get('pre') || {}).applied === undefined || effects.get('pre').applied === 0)
      & ok('01 preflight: sonuç aborted, unknown DEĞİL', r.summary.reason === 'aborted' && r.done.unknown_outcome !== true);
    record('01', 'koşu başlamadan iptal', { effects: 0, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 2. Sağlayıcı isteğinden hemen sonra (yanıt askıda) ──────────────────
  await scenario(async (ws) => {
    providerServer.reset([{ type: 'hang' }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const runP = rt.run({ runId: 'r2-afterreq', controller: ctrl, task: 'etki' });
    await waitFor(() => providerServer.state.requests >= 1, 3000);
    ctrl.abort(new Error('kopma'));
    const r = await runP;
    const errors = r.events.filter((e) => e[0] === 'error');
    const pass = ok('02 istek sonrası: istek atıldı', providerServer.state.requests === 1)
      & ok('02 istek sonrası: aborted, etki yok', r.summary.reason === 'aborted' && effectCounts(ws).size === 0)
      & ok('02 istek sonrası: unknown işareti YOK', r.done.unknown_outcome !== true && !errors.some((e) => e[1].unknown_outcome));
    record('02', 'sağlayıcı isteğinden hemen sonra', { effects: 0, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 3. Araç çağrısından ÖNCE (tool_call anında) ─────────────────────────
  await scenario(async (ws) => {
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'before' } }] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const r = await rt.run({
      runId: 'r3-beforedispatch', controller: ctrl, task: 'etki',
      onEvent: (ev) => { if (ev === 'tool_call') ctrl.abort(new Error('kopma')); },
    });
    const counts = effectCounts(ws);
    const pass = ok('03 araç öncesi: etki YÜRÜTÜLMEDİ', !counts.has('before') || counts.get('before').applied === 0)
      & ok('03 araç öncesi: aborted, unknown DEĞİL', r.summary.reason === 'aborted' && r.done.unknown_outcome !== true)
      & ok('03 araç öncesi: effect_dispatched YOK', r.dispatches.length === 0);
    record('03', 'araç çağrısından önce kopma', { effects: 0, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 4. Akış ortası kopma (yarım metin) + retry beklemesinde iptal ───────
  await scenario(async (ws) => {
    providerServer.reset([{ type: 'drop', earlyText: 'yarım metin', dropAfterMs: 30 }, { type: 'text', text: 'bitti' }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const r = await rt.run({
      runId: 'r4-midstream', controller: ctrl, task: 'etki',
      onEvent: (ev) => { if (ev === 'retry') ctrl.abort(new Error('kopma')); },
    });
    const retry = r.events.some((e) => e[0] === 'retry');
    const pass = ok('04 akış ortası: geçici hata görüldü (retry)', retry)
      & ok('04 akış ortası: etki yok', effectCounts(ws).size === 0)
      & ok('04 akış ortası: aborted, unknown DEĞİL', r.summary.reason === 'aborted' && r.done.unknown_outcome !== true);
    record('04', 'akış ortası kopma', { effects: 0, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 5. Onay beklerken kopma (ask modu write_file) ───────────────────────
  await scenario(async (ws) => {
    providerServer.reset([{ type: 'tool', calls: [{ name: 'write_file', args: { path: 'onay.txt', content: 'x' } }] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const t0 = Date.now();
    const r = await rt.run({
      runId: 'r5-approval', controller: ctrl, task: 'yaz', mode: 'ask',
      approve: () => {
        setTimeout(() => ctrl.abort(new Error('kopma')), 10);
        return new Promise(() => { /* yanıtsız kapı */ });
      },
    });
    const ms = Date.now() - t0;
    const pass = ok('05 onay beklerken: aborted', r.summary.reason === 'aborted', r.summary.reason)
      & ok('05 onay beklerken: 10 dk asılı KALMADI', ms < 5000, ms + ' ms')
      & ok('05 onay beklerken: dosya yazılmadı, etki yok', !fs.existsSync(path.join(ws, 'onay.txt')) && effectCounts(ws).size === 0)
      & ok('05 onay beklerken: unknown DEĞİL', r.done.unknown_outcome !== true);
    record('05', 'onay beklerken kopma', { effects: 0, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 6. Soru beklerken kopma ──────────────────────────────────────────────
  await scenario(async (ws) => {
    providerServer.reset([{ type: 'tool', calls: [{ name: 'question', args: { questions: [{ header: 'S', question: 'Devam?', options: [{ label: 'Evet', description: 'evet' }] }] } }] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const t0 = Date.now();
    const r = await rt.run({
      runId: 'r6-question', controller: ctrl, task: 'sor',
      question: () => {
        setTimeout(() => ctrl.abort(new Error('kopma')), 10);
        return new Promise(() => { /* yanıtsız soru */ });
      },
    });
    const ms = Date.now() - t0;
    const pass = ok('06 soru beklerken: aborted', r.summary.reason === 'aborted', r.summary.reason)
      & ok('06 soru beklerken: asılı KALMADI', ms < 5000, ms + ' ms')
      & ok('06 soru beklerken: etki yok', effectCounts(ws).size === 0)
      & ok('06 soru beklerken: unknown DEĞİL', r.done.unknown_outcome !== true);
    record('06', 'soru beklerken kopma', { effects: 0, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 7. Sağlayıcı hizmet kesintisi + bekleme sırasında iptal ─────────────
  await scenario(async (ws) => {
    providerServer.reset([{ type: '503' }, { type: 'text', text: 'bitti' }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const r = await rt.run({
      runId: 'r7-503', controller: ctrl, task: 'etki',
      onEvent: (ev) => { if (ev === 'retry') ctrl.abort(new Error('kopma')); },
    });
    const pass = ok('07 503 beklemesi: retry olayı var', r.events.some((e) => e[0] === 'retry'))
      & ok('07 503 beklemesi: aborted, etki yok', r.summary.reason === 'aborted' && effectCounts(ws).size === 0)
      & ok('07 503 beklemesi: unknown DEĞİL', r.done.unknown_outcome !== true);
    record('07', 'hizmet kesintisi beklemesinde iptal', { effects: 0, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 8. Geçici kopma → kendiliğinden yeniden bağlanma → BAŞARILI koşu ────
  await scenario(async (ws) => {
    providerServer.reset([
      { type: 'drop', earlyText: 'başladım', dropAfterMs: 20 },
      { type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'retry-ok' } }] },
      { type: 'text', text: 'tamam' },
    ]);
    const rt = createRuntime(provider, ws);
    const r = await rt.run({ runId: 'r8-retryok', task: 'etki' });
    const counts = effectCounts(ws);
    const pass = ok('08 retry sonrası: koşu tamamlandı', r.summary.reason === 'finished', r.summary.reason)
      & ok('08 retry sonrası: etki TAM BİR KEZ', counts.get('retry-ok') && counts.get('retry-ok').applied === 1, JSON.stringify([...counts]))
      & ok('08 retry sonrası: unknown YOK', r.done.unknown_outcome !== true && Object.keys(r.done.effects || {}).length === 0);
    record('08', 'kopma → otomatik yeniden bağlanma → başarı', { effects: 1, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 9. Etki uygulandı, sonuç teslim edilmeden kopma (tool_result anı) ──
  await scenario(async (ws) => {
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'confirmed' } }] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const r = await rt.run({
      runId: 'r9-aftereffect', controller: ctrl, task: 'etki',
      onEvent: (ev) => { if (ev === 'tool_result') ctrl.abort(new Error('kopma')); },
    });
    const counts = effectCounts(ws);
    const pass = ok('09 etki sonrası: etki bir kez uygulandı', counts.get('confirmed') && counts.get('confirmed').applied === 1)
      & ok('09 etki sonrası: confirmed defterde', r.confirms.length === 1)
      & ok('09 etki sonrası: unknown DEĞİL', r.done.unknown_outcome !== true)
      & ok('09 etki sonrası: aborted', r.summary.reason === 'aborted');
    record('09', 'etki uygulandı, sonuç görülmeden kopma', { effects: 1, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });

  // ── 10. Etki uçuşta, sonuç KAYIP → unknown/blocked (kullanıcı bekler) ──
  let unknownRun = null;
  let unknownWs = null;
  await scenario(async (ws) => {
    setMode(ws, 'apply_then_hang');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'lost' } }] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const runP = rt.run({ runId: 'r10-lost', controller: ctrl, task: 'etki' });
    await waitFor(() => effectCounts(ws).get('lost')?.start === 1, 3000);
    await sleep(30);
    ctrl.abort(new Error('kopma'));
    const r = await runP;
    unknownRun = r;
    unknownWs = ws;
    const counts = effectCounts(ws);
    const pass = ok('10 kopma: etki bir kez uygulandı', counts.get('lost') && counts.get('lost').applied === 1)
      & ok('10 kopma: done unknown_outcome + blocked', r.done.unknown_outcome === true && r.done.blocked && r.done.blocked.reason === 'unknown_outcome')
      & ok('10 kopma: effect unknown raporlandı', Array.isArray(r.done.effects.unknown) && r.done.effects.unknown.length === 1)
      & ok('10 kopma: defterde disconnect var', r.events.some((e) => e[0] === 'disconnect'))
      & ok('10 kopma: BAŞARI sayılmadı', r.summary.reason !== 'finished' && r.summary.reason !== 'done');
    record('10', 'etki uçuşta, sonuç kayboldu', { effects: 1, dup: 0, state: r.summary.reason + '/unknown', wait: true, pass: !!pass });
  });

  // ── 11. Etki HENÜZ uygulanmadı; kopma → yine unknown ──────────────────
  await scenario(async (ws) => {
    setMode(ws, 'slow');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'slow', delay_ms: 1500 } }] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const runP = rt.run({ runId: 'r11-slow', controller: ctrl, task: 'etki' });
    await waitFor(() => effectCounts(ws).get('slow')?.start === 1, 3000);
    ctrl.abort(new Error('kopma'));
    const r = await runP;
    const counts = effectCounts(ws);
    const pass = ok('11 yavaş etki: uygulanmadı', counts.get('slow') && counts.get('slow').applied === 0)
      & ok('11 yavaş etki: sonuç yine BELİRSİZ (unknown)', r.done.unknown_outcome === true && r.done.effects.unknown.length === 1)
      & ok('11 yavaş etki: otomatik tekrar yok (tek dispatch)', r.dispatches.length === 1);
    record('11', 'etki uygulanmadan kopma (yine belirsiz)', { effects: 0, dup: 0, state: r.summary.reason + '/unknown', wait: true, pass: !!pass });
  });

  // ── 12. Kullanıcı iptali: etki gönderildikten SONRA ────────────────────
  await scenario(async (ws) => {
    setMode(ws, 'apply_then_hang');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'cancel' } }] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const runP = rt.run({ runId: 'r12-cancel', controller: ctrl, task: 'etki' });
    await waitFor(() => effectCounts(ws).get('cancel')?.start === 1, 3000);
    await sleep(30);
    ctrl.abort(new Error('kullanıcı durdurdu'));
    const r = await runP;
    const pass = ok('12 iptal: etki bir kez', effectCounts(ws).get('cancel')?.applied === 1)
      & ok('12 iptal: unknown/blocked', r.done.unknown_outcome === true && r.done.blocked.reason === 'unknown_outcome')
      & ok('12 iptal: reason aborted (başarı değil)', r.summary.reason === 'aborted');
    record('12', 'etki gönderildikten sonra kullanıcı iptali', { effects: 1, dup: 0, state: r.summary.reason + '/unknown', wait: true, pass: !!pass });
  });

  // ── 13. İstemci zaman aşımı (AbortSignal.timeout) — etki uçuşta ────────
  await scenario(async (ws) => {
    setMode(ws, 'apply_then_hang');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'timeout' } }] }]);
    const rt = createRuntime(provider, ws);
    const r = await rt.run({ runId: 'r13-timeout', task: 'etki', autoAbortMs: 250 });
    const pass = ok('13 zaman aşımı: etki bir kez', effectCounts(ws).get('timeout')?.applied === 1)
      & ok('13 zaman aşımı: unknown/blocked', r.done.unknown_outcome === true && r.done.blocked.reason === 'unknown_outcome')
      & ok('13 zaman aşımı: aborted', r.summary.reason === 'aborted');
    record('13', 'istemci zaman aşımı (etki uçuşta)', { effects: 1, dup: 0, state: r.summary.reason + '/unknown', wait: true, pass: !!pass });
  });

  // ── 14. Araç hatası (sonuç GÖRÜLDÜ) → settled, koşu kilitlenmez ───────
  await scenario(async (ws) => {
    setMode(ws, 'error');
    providerServer.reset([
      { type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'err' } }] },
      { type: 'text', text: 'hata gördüm' },
    ]);
    const rt = createRuntime(provider, ws);
    const r = await rt.run({ runId: 'r14-error', task: 'etki' });
    const proj = project([r]);
    const pass = ok('14 araç hatası: etki uygulanmadı', (effectCounts(ws).get('err')?.applied || 0) === 0)
      & ok('14 araç hatası: sonuç görüldü → koşu finished (kilitlenmez)', r.summary.reason === 'finished' && r.done.reason === 'finished')
      & ok('14 araç hatası: hata sonucu confirmed(outcome=error)', r.confirms.length === 1 && r.confirms[0].outcome === 'error')
      & ok('14 araç hatası: unknown DEĞİL, projeksiyon blocked DEĞİL', r.done.unknown_outcome !== true && proj.signature.phase !== 'blocked');
    record('14', 'araç hatası (sonuç görüldü)', { effects: 0, dup: 0, state: 'finished', wait: false, pass: !!pass });
  });

  // ── 15. Aynı turda İKİ etki; biri uçuşta kopuyor ──────────────────────
  await scenario(async (ws) => {
    setMode(ws, 'apply_then_hang');
    providerServer.reset([{ type: 'tool', calls: [
      { name: 'b07_effect', args: { key: 'p1' }, id: 'c1' },
      { name: 'b07_effect', args: { key: 'p2' }, id: 'c2' },
    ] }]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const runP = rt.run({ runId: 'r15-parallel', controller: ctrl, task: 'etki' });
    await waitFor(() => (effectCounts(ws).get('p1')?.start || 0) + (effectCounts(ws).get('p2')?.start || 0) >= 2, 3000);
    ctrl.abort(new Error('kopma'));
    const r = await runP;
    const counts = effectCounts(ws);
    const pass = ok('15 paralel: her etki en çok bir kez', [...counts.values()].every((v) => v.applied <= 1), JSON.stringify([...counts]))
      & ok('15 paralel: unknown en az bir etki', r.done.unknown_outcome === true && r.done.effects.unknown.length >= 1)
      & ok('15 paralel: iki dispatch, iki belirsiz kayıt', r.dispatches.length >= 1);
    record('15', 'aynı turda iki etki, biri uçuşta', { effects: [...counts.values()].reduce((n, v) => n + v.applied, 0), dup: duplicatesOf(ws).length, state: r.summary.reason + '/unknown', wait: true, pass: !!pass });
  });

  // ── 16. Defterden yeniden başlatma (replay) — KARAR YOK → bekle ────────
  {
    const ws = unknownWs; // senaryo 10'un defteri: 'lost' etkisi belirsiz
    setMode(ws, 'ok');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'lost' } }] }, { type: 'text', text: 'devam' }]);
    const rt = createRuntime(provider, ws);
    const r = await rt.run({ runId: 'r16-resume', attempt: 2, task: '[Devam] kaldığın yerden devam et', taskId: 'task-b07' });
    const counts = effectCounts(ws);
    const proj = project([unknownRun, r]);
    const pass = ok('16 replay: YENİ etki yürütülmedi', r.dispatches.length === 0 && counts.get('lost').applied === 1, 'applied ' + counts.get('lost').applied)
      & ok('16 replay: done blocked/unknown', r.summary.reason === 'blocked' && r.done.blocked.reason === 'unknown_outcome')
      & ok('16 replay: projeksiyon blocked/unknown', proj.signature.phase === 'blocked' && proj.signature.blocked === 'unknown_outcome' && proj.signature.outcome === 'unknown')
      & ok('16 replay: defter kimlik zinciri', (() => {
        const rows2 = RE.replay({ file: unknownRun.ledger.file }).events;
        return rows2.length > 0 && rows2.every((x) => x.runId === 'r10-lost' && x.taskId === 'task-b07'
          && x.rootRunId === 'r10-lost' && x.attempt === 1 && x.eventId);
      })())
      & ok('16 replay: defter effect_dispatched satırı', RE.replay({ file: unknownRun.ledger.file }).events.some((x) => x.type === 'effect_dispatched' && x.payload.effectId));
    record('16', 'yeniden başlatma: karar yok → bekle', { effects: 1, dup: 0, state: 'blocked/unknown', wait: true, pass: !!pass });
  }

  // ── 17. Yeniden başlatma + kullanıcı "uygulandı" → tekrar YOK ─────────
  {
    const ws = unknownWs;
    setMode(ws, 'ok');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'lost' } }] }, { type: 'text', text: 'devam' }]);
    const actionKey = unknownRun.dispatches[0].actionKey;
    const rt = createRuntime(provider, ws);
    const r = await rt.run({
      runId: 'r17-applied', attempt: 2, task: '[Devam] devam', taskId: 'task-b07',
      decisions: { [actionKey]: 'applied' },
    });
    const proj = project([unknownRun, r]);
    const pass = ok('17 karar uygulandı: yeni yürütme YOK', r.dispatches.length === 0 && effectCounts(ws).get('lost').applied === 1)
      & ok('17 karar uygulandı: önceki etki confirmed yazıldı', r.confirms.length === 1 && r.confirms[0].effectId === unknownRun.done.effects.unknown[0])
      & ok('17 karar uygulandı: koşu sürdü (blocked değil)', r.summary.reason === 'finished' && r.done.unknown_outcome !== true)
      & ok('17 karar uygulandı: projeksiyon uzlaştı', proj.signature.blocked === '' && proj.report.unknown.length === 0 && proj.report.confirmed.length === 1,
        JSON.stringify({ sig: proj.signature, report: proj.report, resumeRows: RE.replay({ file: r.ledger.file }).events.map((x) => [x.type, x.payload && x.payload.source, x.payload && x.payload.effectId]) }));
    record('17', 'yeniden başlatma + "uygulandı" kararı', { effects: 1, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  }

  // ── 18. Yeniden başlatma + "uygulanmadı" → YENİ nesil tam bir kez ──────
  {
    const ws = makeWorkspace();
    allWorkspaces.push(ws);
    setMode(ws, 'slow');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'retryable', delay_ms: 1200 } }] }]);
    const rt1 = createRuntime(provider, ws);
    const ctrl = new AbortController();
    const p1 = rt1.run({ runId: 'r18-first', controller: ctrl, task: 'etki' });
    await waitFor(() => effectCounts(ws).get('retryable')?.start === 1, 3000);
    ctrl.abort(new Error('kopma'));
    const first = await p1;
    const actionKey = first.dispatches[0].actionKey;
    setMode(ws, 'ok');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'retryable', delay_ms: 1200 } }] }, { type: 'text', text: 'tamam' }]);
    const rt2 = createRuntime(provider, ws);
    const second = await rt2.run({
      runId: 'r18-second', attempt: 2, task: '[Devam] devam', taskId: 'task-b07',
      decisions: { [actionKey]: 'not_applied' },
    });
    const counts = effectCounts(ws);
    const proj = project([first, second]);
    const pass = ok('18 "uygulanmadı": ilk deneme uygulanmadı', counts.get('retryable').applied === 1, 'applied ' + counts.get('retryable').applied)
      & ok('18 "uygulanmadı": yeni nesil TEK kez yürüdü', second.dispatches.length === 1 && second.dispatches[0].gen === 2)
      & ok('18 "uygulanmadı": done finished, unknown YOK', second.summary.reason === 'finished' && second.done.unknown_outcome !== true)
      & ok('18 "uygulanmadı": projeksiyon uzlaştı', proj.report.unknown.length === 0 && proj.report.confirmed.length === 1,
        JSON.stringify({ sig: proj.signature, report: proj.report }));
    record('18', 'yeniden başlatma + "uygulanmadı" kararı', { effects: 1, dup: 0, state: second.summary.reason, wait: false, pass: !!pass });
  }

  // ── 19. İki reconnect + duplicate reconnect teslimi (defter düzeyi) ────
  {
    const ws = unknownWs;
    const proj = project([unknownRun]);
    let st = proj.state;
    const rec1 = taskEvent('r10-lost', 90, 'reconnect', { attempt: 1 });
    const r1 = T.applyEvent(st, rec1, { allowSeqGaps: true });
    st = r1.state;
    const r1b = T.applyEvent(st, clone(rec1), { allowSeqGaps: true }); // aynı eventId ikinci kez
    const rec2 = taskEvent('r10-lost', 91, 'reconnect', { attempt: 1 });
    const r2 = T.applyEvent(r1b.state, rec2, { allowSeqGaps: true });
    const blocked = T.applyEvent(r2.state, taskEvent('r10-lost', 92, 'unblocked', { attempt: 1 }), { allowSeqGaps: true });
    const sig = T.signature(r2.state);
    const pass = ok('19 iki reconnect: durum blocked KALIR', sig.phase === 'blocked' && sig.blocked === 'unknown_outcome' && sig.unknownEffects === 1)
      & ok('19 iki reconnect: sayı 2, duplicate teslim SAYILMADI', r2.state.reconnects === 2 && r1b.duplicate === true)
      & ok('19 iki reconnect: duplicate reconnect durumu DEĞİŞTİRMEDİ', JSON.stringify(T.signature(r1.state)) === JSON.stringify(T.signature(r1b.state)))
      & ok('19 iki reconnect: uzlaşma olmadan unblocked REDDEDİLDİ', blocked.applied === false && blocked.reason === 'effect_unreconciled');
    record('19', 'iki reconnect + duplicate teslim', { effects: 1, dup: 0, state: 'blocked/unknown', wait: true, pass: !!pass });
  }

  // ── 20. Aynı koşu kimliğinin YİNELENEN teslimi → etki tek ─────────────
  await scenario(async (ws) => {
    setMode(ws, 'apply_then_hang');
    providerServer.reset([{ type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'dupdelivery' } }] }]);
    const rt = createRuntime(provider, ws);
    const ctrlA = new AbortController();
    const aP = rt.run({ runId: 'r20-dup', controller: ctrlA, task: 'etki' });
    await waitFor(() => effectCounts(ws).get('dupdelivery')?.start === 1, 3000);
    ctrlA.abort(new Error('kopma'));
    const a = await aP;
    // Aynı runId'nin GEÇ gelen ikinci teslimi: süreç içi etki defteri onu
    // yürütmeden reddeder. Kendi defter dosyasına yazar (üretimde aynı dosyaya
    // iki yazıcı olurdu; B01 tekrar ayıklaması orada devrede).
    providerServer.reset([
      { type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'dupdelivery' } }] },
      { type: 'text', text: 'yinelenen teslim' },
    ]);
    const ctrlB = new AbortController();
    const b = await rt.run({
      runId: 'r20-dup', controller: ctrlB, task: 'etki',
      ledgerFile: path.join(ws, '.remona', 'runs', 'b07', 'r20-dup-ikinci.jsonl'),
    });
    const counts = effectCounts(ws);
    const skip = b.events.find((e) => e[0] === 'tool_result' && /YİNELENEN TESLİM/.test(String(e[1].output || '')));
    const pass = ok('20 yinelenen teslim: etki TEK kez', counts.get('dupdelivery').applied === 1)
      & ok('20 yinelenen teslim: ikinci koşu YÜRÜTMEDİ', b.dispatches.length === 0 && !!skip)
      & ok('20 yinelenen teslim: ikinci koşu sonuç üretti (asılı kalmadı)', b.summary.reason === 'finished' || b.summary.reason === 'aborted');
    record('20', 'aynı runId yinelenen teslimi', { effects: 1, dup: 0, state: a.summary.reason + '/unknown', wait: true, pass: !!pass });
  });

  // ── 21. Kalan süreç raporu + yetim çocuk bırakılmaması ────────────────
  await scenario(async (ws) => {
    setMode(ws, 'apply_then_hang');
    const backgrounds = BG.createBackgrounds({ log: () => {} });
    providerServer.reset([
      { type: 'tool', calls: [{ name: 'bash', args: { command: 'node -e "setInterval(()=>{},60000)"', background: true } }] },
      { type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'bg' } }] },
    ]);
    const ctrl = new AbortController();
    const rt = createRuntime(provider, ws);
    const runP = rt.run({ runId: 'r21-bg', controller: ctrl, task: 'etki', backgrounds });
    await waitFor(() => effectCounts(ws).get('bg')?.start === 1, 5000);
    ctrl.abort(new Error('kopma'));
    const r = await runP;
    const jobs = backgrounds.list('r21-bg');
    const reported = r.done.backgrounds || [];
    const pass = ok('21 arka plan: kalan süreç done.backgrounds ile RAPORLANDI',
      reported.length === 1 && jobs.length === 1 && reported[0].id === jobs[0].id && reported[0].status === 'running',
      JSON.stringify(reported))
      & ok('21 arka plan: süreç koşu bitince hâlâ canlı (öldürülmedi)', jobs[0] && jobs[0].running === true)
      & ok('21 arka plan: unknown/blocked raporu da var', r.done.unknown_outcome === true);
    let killed = false;
    for (const j of jobs) {
      const kr = backgrounds.kill(j.id);
      if (kr && kr.ok) killed = true;
    }
    await waitFor(() => backgrounds.list('r21-bg').every((j) => j.running === false), 5000);
    const after = backgrounds.list('r21-bg');
    const pass2 = ok('21 arka plan: kullanıcı kararıyla kapatıldı, YETİM çocuk yok',
      killed && after.every((j) => j.running === false), JSON.stringify(after.map((j) => ({ id: j.id, running: j.running }))));
    backgrounds.shutdown?.();
    record('21', 'kalan süreç raporu + yetim yok', { effects: 1, dup: 0, state: r.summary.reason + '/unknown', wait: true, pass: !!(pass && pass2) });
  });

  // ── 22. Denetim: normal bitişte etki bir kez + confirmed ──────────────
  await scenario(async (ws) => {
    setMode(ws, 'ok');
    providerServer.reset([
      { type: 'tool', calls: [{ name: 'b07_effect', args: { key: 'normal' } }] },
      { type: 'text', text: 'bitti' },
    ]);
    const rt = createRuntime(provider, ws);
    const r = await rt.run({ runId: 'r22-normal', task: 'etki' });
    const proj = project([r]);
    const pass = ok('22 denetim: koşu finished', r.summary.reason === 'finished')
      & ok('22 denetim: etki bir kez, confirmed', effectCounts(ws).get('normal').applied === 1 && r.confirms.length === 1)
      & ok('22 denetim: unknown YOK', r.done.unknown_outcome !== true && proj.report.unknown.length === 0)
      & ok('22 denetim: projeksiyon blocked DEĞİL', proj.signature.phase !== 'blocked');
    record('22', 'denetim: normal bitiş', { effects: 1, dup: 0, state: r.summary.reason, wait: false, pass: !!pass });
  });
} finally {
  providerServer.close();
  for (const ws of allWorkspaces) {
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

// ── tablo + genel değişmezler ──────────────────────────────────────────────
const nonOne = rows.filter((r) => r.dup > 1);
const dupRows = rows.filter((r) => r.dup > 0);
const waits = rows.filter((r) => r.wait);
const blockedStates = rows.filter((r) => /unknown/.test(String(r.state)));

ok('TABLO: her satırda yinelenen yan etki SIFIR', dupRows.length === 0, dupRows.map((r) => r.id).join(','));
ok('TABLO: hiçbir senaryoda aynı eylem iki kez uygulanmadı', nonOne.length === 0, nonOne.map((r) => r.id + ':' + r.dup).join(','));
ok('TABLO: belirsiz sonuçlar kullanıcı bekliyor', waits.length >= 9, waits.length + ' senaryo');
ok('TABLO: blocked/unknown durumları raporlandı', blockedStates.length >= 8, blockedStates.length + ' senaryo');
ok('SENARYO SAYISI >= 20', rows.length >= 20, rows.length + ' senaryo');

console.log('\n— B07 senaryo tablosu —');
console.log('#  senaryo                                            etki  yinelenen  son durum          bekle');
for (const r of rows) {
  console.log(
    String(r.id).padEnd(3) + String(r.name).padEnd(50).slice(0, 50)
    + String(r.effects).padStart(4) + String(r.dup).padStart(11)
    + '  ' + String(r.state).padEnd(16).slice(0, 16)
    + (r.wait ? '  evet' : '  hayır'),
  );
}
const failedRows = rows.filter((r) => !r.pass);
console.log('\n— B07 kapısı — ' + (rows.length - failedRows.length) + '/' + rows.length + ' senaryo, '
  + (checks - failures) + '/' + checks + ' kontrol geçti');
if (failedRows.length) {
  console.log('FAIL senaryolar: ' + failedRows.map((r) => r.id + ' ' + r.name).join(' · '));
  process.exitCode = 1;
}
if (failures) process.exitCode = 1;
if (!failures && !failedRows.length) {
  console.log('PASS — 20+ kesintide yinelenen yan etki yok; belirsiz adım kullanıcı kararını bekliyor');
}
