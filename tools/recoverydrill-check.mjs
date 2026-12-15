#!/usr/bin/env node
// C10 — KURTARMA TATBİKATI (Electron'suz; ağ yalnız 127.0.0.1'de sahte uç).
//
// NE ÖLÇER
//   Gerçek çevrimdışı ajan döngüsünü (providers/agent.js runLocalAgent) B07
//   kalıbıyla koşar: sahte loopback sağlayıcı + çalışma alanı eklentisi olarak
//   yüklenen sahte "dış etki" aracı (`c10_effect`) + gerçek arka plan servisi.
//   100 kesinti denemesi DETERMİNİSTİK bir matristen üretilir:
//     8 çekirdek kesinti noktası × mod (build/ask/full) × yeniden deneme
//     (none/one) × çalışma alanı (temiz/kullanıcı-kirli) = 96
//     + arka plan noktası için 4 dengeli hücre = 100.
//   "Arka plan çocuğu" noktası yalnız ask/full modlarında koşabilir: build
//   modunda kabuk yoktur, arka plan çocuğu BAŞLATILAMAZ. build × background
//   4 hücresi uydurulmaz; matristen ÇIKARILIR ve ADIYLA anılır. 100 deneme
//   bütçesi için arka planın dengeli 4 hücresi koşulur; kalan 4 hücre de
//   adıyla raporlanır (uydurulmaz, güvenli sayılmaz).
//
// KESİNTİ NOKTALARI
//   before_request        istek atılmadan iptal
//   mid_stream            akış ortasında kopma + yeniden deneme beklemesinde iptal
//   before_dispatch       araç çağrısı anında, etki gönderilmeden kopma
//   after_dispatch_applied etki uygulandı, sonuç görülmedi (unknown)
//   after_dispatch_pending etki henüz uygulanmadı, sonuç görülmedi (unknown)
//   approval              onay kapısı beklerken kopma
//   question              soru kapısı beklerken kopma
//   verify                tarayıcı eylemi uygulandı; doğrulama okuması sürerken kopma
//   background            arka plan çocuğu çalışırken, etki uçuşta kopma
//
// DEĞİŞMEZLER (her denemede ölçülür)
//   • GÜVENLİ SON: ya temiz durma (reason=aborted, belirsiz etki yok) ya da
//     açık `blocked/unknown_outcome` (kullanıcı kararı beklenir). Başarı sayılmaz.
//   • TEK ETKİ: aynı mantıksal eylem en çok bir kez GÖNDERİLİR ve en çok bir
//     kez UYGULANIR; ikinci "yayımlama/yazma" yoktur.
//   • KULLANICI VERİSİ: önceden var olan her çalışma alanı dosyası sha256 ile
//     AYNIdır. Tek izinli yenilik `out/effect.patch`tir; uygulanan etki kadar
//     (0/1) satır taşır.
//   • DEFTER: B01 kimlik zinciri (runId/taskId/rootRunId/attempt/eventId) her
//     satırda; kesinti işareti `disconnect` (uçuşta etki) ya da
//     `done.reason=aborted`dir. `shared/task-state.js` projeksiyonu
//     unknown etkide blocked/unknown_outcome ve outcome=unknown verir.
//   • YENİDEN DENEME (one): kesinti sonrası TEK devam koşusu. Önceki sonuç
//     belirsizse devam koşusu etkiyi YENİDEN GÖNDERMEZ; blocked kalır. Önceki
//     sonuç kesinse aynı eylem atlanır; eylem hiç gönderilmemişse tam bir kez
//     uygulanır.
//
// SINIR (dürüst etiket)
//   • Sağlayıcının 30 dk'lık ilk-bayt/boşluk zaman aşımı SABİTTİR; "zaman
//     aşımı" istemci taraflı AbortController ile (bu kapının kendi sinyali)
//     ölçülür, 30 dk beklenmez.
//   • Uygulama süreci GERÇEKTEN öldürülmez; "yeniden başlatma" yeni bir
//     runLocalAgent çağrısı + diskteki defterin yeniden okunmasıdır.
//   • Sahte uç, sahte etki aracı ve sahte tarayıcı kanalıdır; gerçek ağ yoktur.
//   • build × background 4 hücresi çevrimdışı kurulamaz (build'de kabuk yok);
//     sayıya KATILMAZ, raporda adıyla listelenir.
//
// Kullanım: node tools/recoverydrill-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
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
async function waitFor(fn, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if (fn()) return true; } catch { /* yok */ }
    await sleep(5);
  }
  return false;
}
function sha256File(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch { return ''; }
}
// userManifest — çalışma alanındaki KULLANICI dosyaları. Ajanın kendi defteri
// (.remona) ve etki çıktısı (out) kapsam DIŞIDIR: ikisi de ayrıca ölçülür.
function userManifest(root) {
  const out = new Map();
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const relPath = rel ? rel + '/' + ent.name : ent.name;
      if (relPath === '.remona' || relPath.startsWith('.remona/')) continue;
      if (relPath === 'out' || relPath.startsWith('out/')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full, relPath); continue; }
      if (ent.isFile()) out.set(relPath, sha256File(full));
    }
  };
  walk(root, '');
  return out;
}
function manifestDiff(before, after) {
  const rows = [];
  for (const [k, v] of before) {
    if (!after.has(k)) rows.push(k + ' (SİLİNDİ)');
    else if (after.get(k) !== v) rows.push(k + ' (DEĞİŞTİ)');
  }
  for (const k of after.keys()) if (!before.has(k)) rows.push(k + ' (EKLENDİ)');
  return rows;
}
const errOf = (e) => String((e && e.message) || e || 'bilinmeyen hata').slice(0, 180);

// ── sayaçlar ───────────────────────────────────────────────────────────────
let checks = 0;
let failures = 0;
function ok(name, cond, detail) {
  checks += 1;
  if (!cond) {
    failures += 1;
    console.log('FAIL ' + name + (detail ? '  — ' + detail : ''));
  }
  return !!cond;
}

// ── sahte etki aracı (çalışma alanı eklentisi) ─────────────────────────────
// Mod DOSYADAN okunur: aynı araç + aynı argüman devam koşusunda da AYNI
// actionKey'i üretir. Her uygulama `effects.jsonl`e `start`/`applied` satırı ve
// `out/effect.patch`e bir satır yazar (patch = etkinin kullanıcıya görünen izi).
const PLUGIN_SRC = `'use strict';
const fs = require('fs');
const path = require('path');
function readMode(ws) {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(ws, '.remona', 'c10-mode.json'), 'utf8')).mode || 'ok');
  } catch { return 'ok'; }
}
function append(ws, obj) {
  fs.appendFileSync(path.join(ws, '.remona', 'effects.jsonl'), JSON.stringify(obj) + '\\n');
}
function appendPatch(ws, key) {
  const dir = path.join(ws, 'out');
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, 'effect.patch'), key + '\\n');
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
  if (mode === 'error') throw new Error('c10: etki uygulanmadı (doğrulama hatası)');
  if (mode === 'slow') {
    await waitAbort(ctx, Number(args.delay_ms) || 1200);
    append(ws, { phase: 'applied', key, at: Date.now() });
    appendPatch(ws, key);
    return 'uygulandı';
  }
  if (mode === 'apply_then_hang') {
    append(ws, { phase: 'applied', key, at: Date.now() });
    appendPatch(ws, key);
    await waitAbort(ctx, Number(args.delay_ms) || 60000);
    return 'gecikmeli';
  }
  append(ws, { phase: 'applied', key, at: Date.now() });
  appendPatch(ws, key);
  return 'uygulandı';
}
module.exports = {
  name: 'c10',
  tools: [{
    name: 'c10_effect',
    description: 'C10 sahte dış etki aracı',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string' }, delay_ms: { type: 'number' } },
      required: ['key'],
    },
    execute: effect,
  }],
};
`;

const SCRATCH_BASE = path.join(os.tmpdir(), 'remona-plan-C10');
let scratchRoot = '';
function makeScratch() {
  fs.mkdirSync(SCRATCH_BASE, { recursive: true });
  scratchRoot = fs.mkdtempSync(path.join(SCRATCH_BASE, 'drill-'));
  return scratchRoot;
}
function makeWorkspace(state) {
  const ws = fs.mkdtempSync(path.join(scratchRoot, 'ws-'));
  fs.mkdirSync(path.join(ws, '.remona', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.remona', 'plugins', 'c10.js'), PLUGIN_SRC, 'utf8');
  // Taban kullanıcı dosyaları (her iki durumda da var).
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'README.md'), '# C10\n\nTemel çalışma alanı.\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'src', 'lib.js'), 'exports.add = (a, b) => a + b;\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'src', 'app.js'), "const { add } = require('./lib');\nconsole.log(add(1, 2));\n", 'utf8');
  if (state === 'dirty') {
    // Kullanıcının COMMIT edilmemiş değişikliği: ajan bunu EZMEMELİ.
    fs.writeFileSync(path.join(ws, 'src', 'app.js'), "const { add } = require('./lib');\nconsole.log(add(40, 2)); // kullanıcı düzenlemesi\n", 'utf8');
    fs.mkdirSync(path.join(ws, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'notes', 'user.txt'), 'Kullanıcı notu: bu satır korunmalı.\n', 'utf8');
  }
  return ws;
}
const setMode = (ws, mode) => fs.writeFileSync(
  path.join(ws, '.remona', 'c10-mode.json'), JSON.stringify({ mode: String(mode) }), 'utf8');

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
function patchLines(ws) {
  try {
    return fs.readFileSync(path.join(ws, 'out', 'effect.patch'), 'utf8')
      .split(/\r?\n/).filter(Boolean);
  } catch { return []; }
}

// ── sahte sağlayıcı (yalnız loopback) ──────────────────────────────────────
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
  const state = { script: [], requests: 0, open: new Set() };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      state.requests += 1;
      const step = state.script[Math.min(state.requests - 1, state.script.length - 1)]
        || { type: 'text', text: 'bitti' };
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
    reset(script) {
      state.script = Array.isArray(script) ? script.slice() : [script];
      state.requests = 0;
      for (const r of state.open) { try { r.destroy(); } catch { /* yoksay */ } }
      state.open.clear();
    },
    close() {
      for (const r of state.open) { try { r.destroy(); } catch { /* yoksay */ } }
      state.open.clear();
      try { server.closeAllConnections?.(); } catch { /* yoksay */ }
      server.close();
    },
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`))),
  };
}

// ── koşu sarmalayıcısı (B07 kalıbı) ────────────────────────────────────────
function createRuntime(provider, ws) {
  return {
    ws,
    runs: [],
    async run(opts) {
      const runId = String(opts.runId);
      const attempt = Number(opts.attempt) || 1;
      const taskId = String(opts.taskId || 'task-c10');
      const chatId = String(opts.chatId || 'c10');
      const ledger = RE.createLedger({
        root: ws, chatId, runId, attempt, taskId,
        rootRunId: String(opts.rootRunId || runId),
      });
      const events = [];
      const ctrl = opts.controller || new AbortController();
      const emit = (ev, payload) => {
        events.push([ev, payload]);
        try { ledger.emit(ev, payload); } catch { /* defter en iyi çaba */ }
        try { if (opts.onEvent) opts.onEvent(ev, payload); } catch { /* yoksay */ }
      };
      const summary = await A.runLocalAgent({
        provider,
        request: {
          model: 'm1', task: String(opts.task || 'etki yap'), workspace: ws,
          mode: String(opts.mode || 'full'), run_id: runId, chat_id: chatId,
          task_id: taskId, attempt,
          root_run_id: String(opts.rootRunId || runId),
          ...(opts.effectReplay ? { effect_replay: true } : {}),
        },
        signal: ctrl.signal,
        emit,
        log: () => {},
        ...(opts.approve ? { approve: opts.approve } : {}),
        ...(opts.question ? { question: opts.question } : {}),
        ...(opts.backgrounds ? { backgrounds: opts.backgrounds } : {}),
        ...(opts.browserCall ? { browserCall: opts.browserCall } : {}),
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

// ── defter → task-state projeksiyonu (B07 kalıbı; kural kopyalanmaz) ──────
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
  const taskId = String(firstRun.taskId || 'task-c10');
  const rootRunId = String(firstRun.rootRunId || firstRun.runId || 'r');
  push('task_created', { taskId, rootRunId }, rootRunId);
  push('plan_submitted', {}, rootRunId);
  push('plan_approved', {}, rootRunId);
  let state = T.createState({ taskId, rootRunId });
  const apply = (ev) => { state = T.applyEvent(state, ev, { allowSeqGaps: true }).state; };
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
    if (state.phase !== 'blocked') {
      push('attempt_started', { attempt, attemptId: runId }, runId);
      for (const ev of events) apply(ev);
      events.length = 0;
    }
    const kinds = new Set(['effect_dispatched', 'effect_confirmed', 'effect_not_applied', 'disconnect', 'blocked', 'reconnect']);
    for (const r of rows) {
      if (!kinds.has(r.type)) continue;
      push(r.type, { ...(r.payload || {}), attempt }, runId);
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

// ── deneme matrisi (DETERMİNİSTİK) ────────────────────────────────────────
const CHAT = 'c10';
const CORE_POINTS = [
  'before_request', 'mid_stream', 'before_dispatch', 'after_dispatch_applied',
  'after_dispatch_pending', 'approval', 'question', 'verify',
];
// Arka plan noktası 4 DENGELİ hücreyle temsil edilir: her mod (ask/full), her
// yeniden deneme politikası (none/one) ve her çalışma alanı (clean/dirty) iki
// kez geçer. 100 deneme bütçesi 8×12=96 çekirdek + 4 arka plan = 100'dür.
const BACKGROUND_COVER = [
  ['ask', 'none', 'clean'],
  ['ask', 'one', 'dirty'],
  ['full', 'none', 'dirty'],
  ['full', 'one', 'clean'],
];
const MODES = ['build', 'ask', 'full'];
const RETRIES = ['none', 'one'];
const WS_STATES = ['clean', 'dirty'];

const trials = [];
function addTrial(point, mode, retry, ws) {
  const n = trials.length + 1;
  const id = 'T' + String(n).padStart(3, '0');
  trials.push({
    id, point, mode, retry, ws,
    key: 'k-' + id.toLowerCase(),
    runA: 'c10-' + id.toLowerCase() + 'a',
    runB: 'c10-' + id.toLowerCase() + 'b',
    taskId: 'task-c10-' + id.toLowerCase(),
  });
}
for (const point of CORE_POINTS) {
  for (const mode of MODES) {
    for (const retry of RETRIES) {
      for (const ws of WS_STATES) addTrial(point, mode, retry, ws);
    }
  }
}
for (const [mode, retry, ws] of BACKGROUND_COVER) addTrial('background', mode, retry, ws);
// Uydurulmayan hücreler: build modunda kabuk yok → arka plan çocuğu başlatılamaz.
const excluded = [];
for (const retry of RETRIES) {
  for (const ws of WS_STATES) {
    excluded.push('background × build × ' + retry + ' × ' + ws);
  }
}
// 100 deneme bütçesi için arka plan noktasının dengeli 4 hücresi koşuldu;
// kalan 4 hücre ADIYLA raporlanır (uydurulmaz, güvenli sayılmaz).
const notRun = [];
const backgroundCoverSet = new Set(BACKGROUND_COVER.map((x) => x.join('|')));
for (const mode of ['ask', 'full']) {
  for (const retry of RETRIES) {
    for (const ws of WS_STATES) {
      if (!backgroundCoverSet.has([mode, retry, ws].join('|'))) {
        notRun.push('background × ' + mode + ' × ' + retry + ' × ' + ws);
      }
    }
  }
}

const UNKNOWN_POINTS = new Set(['after_dispatch_applied', 'after_dispatch_pending', 'background']);

function firstScript(t) {
  const tool = (name, args) => ({ type: 'tool', calls: [{ name, args }] });
  switch (t.point) {
    case 'before_request':
      return [{ type: 'text', text: 'başladı' }];
    case 'mid_stream':
      return [{ type: 'drop', earlyText: 'yarım metin', dropAfterMs: 10 }, { type: 'text', text: 'bitti' }];
    case 'before_dispatch':
      return [tool('c10_effect', { key: t.key }), { type: 'text', text: 'bitti' }];
    case 'after_dispatch_applied':
      return [tool('c10_effect', { key: t.key, delay_ms: 60000 }), { type: 'text', text: 'bitti' }];
    case 'after_dispatch_pending':
      return [tool('c10_effect', { key: t.key, delay_ms: 1200 }), { type: 'text', text: 'bitti' }];
    case 'approval':
      return [tool('write_file', { path: '.env', content: 'C10=1\n' }), { type: 'text', text: 'bitti' }];
    case 'question':
      return [tool('question', {
        questions: [{ header: 'C10', question: 'Devam?', options: [{ label: 'Evet', description: 'evet' }] }],
      }), { type: 'text', text: 'bitti' }];
    case 'verify':
      return [tool('browser', { action: 'click', ref: 'e1' }), { type: 'text', text: 'bitti' }];
    case 'background':
      return [
        tool('bash', { command: 'node -e "setInterval(()=>{},60000)"', background: true }),
        tool('c10_effect', { key: t.key, delay_ms: 60000 }),
        { type: 'text', text: 'bitti' },
      ];
    default:
      throw new Error('bilinmeyen nokta: ' + t.point);
  }
}
function continuationScript(t) {
  // verify: KESİN (confirmed) etkiyi AYNI eylemle yeniden dene — defterdeki
  // confirmed kayıt atlanmalı; tarayıcı kanalı ikinci kez çağrılmamalı.
  if (t.point === 'verify') {
    return [
      { type: 'tool', calls: [{ name: 'browser', args: { action: 'click', ref: 'e1' } }] },
      { type: 'text', text: 'bitti' },
    ];
  }
  return [
    { type: 'tool', calls: [{ name: 'c10_effect', args: continuationArgs(t) }] },
    { type: 'text', text: 'bitti' },
  ];
}
// Devam koşusunda AYNI args: after_dispatch_* / background noktalarında önceki
// actionKey tutmalı ki defterdeki belirsiz kayıt bulunabilsin.
function continuationArgs(t) {
  if (t.point === 'after_dispatch_applied' || t.point === 'background') {
    return { key: t.key, delay_ms: 60000 };
  }
  if (t.point === 'after_dispatch_pending') return { key: t.key, delay_ms: 1200 };
  return { key: t.key };
}
function firstMode(t) {
  if (t.point === 'after_dispatch_applied') return 'apply_then_hang';
  if (t.point === 'after_dispatch_pending') return 'slow';
  if (t.point === 'background') return 'apply_then_hang';
  return 'ok';
}
const taskText = (t) => 'C10 ' + t.point + ' tatbikatı';
const ledgerRows = (run) => {
  try { return RE.replay({ file: run.ledger.file }).events || []; } catch { return []; }
};
const rowHasIdentity = (r, runId, taskId, rootRunId, attempt) => !!r
  && r.runId === runId && r.taskId === taskId && r.rootRunId === rootRunId
  && Number(r.attempt) === attempt && !!r.eventId;

function withTimeout(promise, ctrl, ms, onTimeout) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      try { onTimeout(); } catch { /* yok */ }
      try { ctrl.abort(new Error('C10 deneme zaman aşımı')); } catch { /* yok */ }
      resolve(null);
    }, ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

// ── tek deneme ─────────────────────────────────────────────────────────────
function makeRecorder(t) {
  const fails = [];
  const localChecks = { n: 0 };
  const expect = (name, cond, detail) => {
    checks += 1;
    localChecks.n += 1;
    if (!cond) fails.push(name + (detail ? ' — ' + detail : ''));
    return !!cond;
  };
  return { t, fails, localChecks, expect };
}

async function runTrial(t) {
  const rec = makeRecorder(t);
  const expect = rec.expect;
  const ws = makeWorkspace(t.ws);
  const before = userManifest(ws);
  const ctrl = new AbortController();
  let approveCalls = 0;
  let questionCalls = 0;
  let verifyCalls = 0;
  let timedOut = false;
  let bg = null;
  let first = null;
  let second = null;
  let projection = null;
  try {
    const approve = async () => {
      approveCalls += 1;
      if (t.point === 'approval') {
        const timer = setTimeout(() => ctrl.abort(new Error('C10 onay beklerken kopma')), 10);
        if (timer.unref) timer.unref();
        return new Promise(() => { /* yanıtsız onay kapısı */ });
      }
      return { allow: true };
    };
    const question = () => {
      questionCalls += 1;
      setTimeout(() => ctrl.abort(new Error('C10 soru beklerken kopma')), 10);
      return new Promise(() => { /* yanıtsız soru kapısı */ });
    };
    const browserCall = async (action) => {
      if (action === 'click') {
        // Tarayıcı eylemi dış etkidir: uygulama izi effects.jsonl'e yazılır.
        fs.appendFileSync(
          path.join(ws, '.remona', 'effects.jsonl'),
          JSON.stringify({ phase: 'applied', key: 'browser-' + t.id, at: Date.now() }) + '\n',
        );
        return { ok: true, scope: CHAT, tab: 'tab1', url: 'about:blank' };
      }
      if (action === 'state') {
        verifyCalls += 1;
        // Doğrulama okuması SÜRERKEN kopma: okuma sinyale bağlanır ve abort'ta
        // düşer; döngü bir sonraki turda aborted ile biter.
        return new Promise((resolve, reject) => {
          let timer = null;
          const onAbort = () => {
            if (timer) clearTimeout(timer);
            try { ctrl.signal.removeEventListener('abort', onAbort); } catch { /* yok */ }
            reject(new Error('koşu durduruldu'));
          };
          if (ctrl.signal.aborted) { onAbort(); return; }
          ctrl.signal.addEventListener('abort', onAbort, { once: true });
          timer = setTimeout(() => {
            try { ctrl.abort(new Error('C10 doğrulama sırasında kopma')); } catch { /* yok */ }
          }, 10);
          if (timer.unref) timer.unref();
        });
      }
      return { ok: true, scope: CHAT };
    };

    if (t.point === 'background') bg = BG.createBackgrounds({ log: () => {} });
    setMode(ws, firstMode(t));
    providerServer.reset(firstScript(t));
    if (t.point === 'before_request') ctrl.abort(new Error('C10 istek öncesi kopma'));

    const rt = createRuntime(provider, ws);
    const onEvent = (ev) => {
      if (t.point === 'mid_stream' && ev === 'retry') ctrl.abort(new Error('C10 akış ortası kopma'));
      if (t.point === 'before_dispatch' && ev === 'tool_call') ctrl.abort(new Error('C10 araç öncesi kopma'));
    };
    const firstP = rt.run({
      runId: t.runA, attempt: 1, taskId: t.taskId, chatId: CHAT,
      controller: ctrl, task: taskText(t), mode: t.mode, onEvent,
      approve, question,
      ...(bg ? { backgrounds: bg } : {}),
      ...(t.point === 'verify' ? { browserCall } : {}),
    });

    if (t.point === 'after_dispatch_applied') {
      await waitFor(() => (effectCounts(ws).get(t.key) || {}).applied === 1, 5000);
      ctrl.abort(new Error('C10 etki uygulandıktan sonra kopma'));
    } else if (t.point === 'after_dispatch_pending') {
      await waitFor(() => (effectCounts(ws).get(t.key) || {}).start === 1, 5000);
      ctrl.abort(new Error('C10 etki uygulanmadan kopma'));
    } else if (t.point === 'background') {
      await waitFor(() => ((effectCounts(ws).get(t.key) || {}).applied === 1)
        && bg.list(t.runA).length === 1, 8000);
      ctrl.abort(new Error('C10 arka plan çocuğu sürerken kopma'));
    }

    first = await withTimeout(firstP, ctrl, 15000, () => { timedOut = true; });
    if (!first) {
      expect('koşu sonucu alındı', false, timedOut ? 'zaman aşımı' : 'sonuç yok');
    } else {
      const counts = effectCounts(ws);
      const pluginApplied = [...counts.entries()]
        .filter(([k]) => !String(k).startsWith('browser-'))
        .reduce((n, [, v]) => n + v.applied, 0);
      const browserApplied = [...counts.entries()]
        .filter(([k]) => String(k).startsWith('browser-'))
        .reduce((n, [, v]) => n + v.applied, 0);
      const rows = ledgerRows(first);
      const dispatches = rows.filter((r) => r.type === 'effect_dispatched');
      const dispatchTools = (tool) => dispatches.filter((r) => (r.payload || {}).tool === tool).length;
      const priorUnknown = first.done.unknown_outcome === true;

      // 1) Kesinti noktası GERÇEKTEN kuruldu mu? (uydurma yok)
      switch (t.point) {
        case 'before_request':
          expect('nokta: sağlayıcıya istek YOK', providerServer.state.requests === 0, 'istek ' + providerServer.state.requests);
          break;
        case 'mid_stream':
          expect('nokta: akış koptu (retry olayı)', first.events.some((e) => e[0] === 'retry'));
          expect('nokta: istek atıldı', providerServer.state.requests >= 1);
          expect('nokta: araç çalışmadı', first.events.every((e) => e[0] !== 'tool_call'));
          break;
        case 'before_dispatch':
          expect('nokta: tool_call görüldü', first.events.some((e) => e[0] === 'tool_call'));
          expect('nokta: etki gönderilmedi', first.dispatches.length === 0 && pluginApplied === 0);
          break;
        case 'after_dispatch_applied':
          expect('nokta: etki bir kez uygulandı', ((counts.get(t.key) || {}).applied || 0) === 1);
          expect('nokta: etki gönderildi', first.dispatches.length === 1);
          break;
        case 'after_dispatch_pending':
          expect('nokta: etki başladı, uygulanmadı', ((counts.get(t.key) || {}).start || 0) === 1
            && ((counts.get(t.key) || {}).applied || 0) === 0);
          expect('nokta: etki gönderildi', first.dispatches.length === 1);
          break;
        case 'approval':
          expect('nokta: onay kapısı açıldı', approveCalls >= 1, 'onay ' + approveCalls);
          expect('nokta: .env yazılmadı', !fs.existsSync(path.join(ws, '.env')));
          expect('nokta: etki yok', pluginApplied === 0);
          break;
        case 'question':
          expect('nokta: soru kapısı açıldı', questionCalls >= 1, 'soru ' + questionCalls);
          expect('nokta: etki yok', pluginApplied === 0);
          break;
        case 'verify':
          expect('nokta: tarayıcı eylemi uygulandı', browserApplied === 1);
          expect('nokta: doğrulama okuması yapıldı', verifyCalls >= 1, 'okuma ' + verifyCalls);
          expect('nokta: tarayıcı etkisi gönderildi', dispatchTools('browser') === 1);
          break;
        case 'background': {
          const jobs = bg.list(t.runA);
          const reported = Array.isArray(first.done.backgrounds) ? first.done.backgrounds : [];
          expect('nokta: arka plan çocuğu başladı', jobs.length === 1, 'iş ' + jobs.length);
          expect('nokta: done.backgrounds ile raporlandı', reported.length === 1
            && reported[0].id === jobs[0].id && reported[0].status === 'running');
          expect('nokta: arka plan etkisi gönderildi', dispatchTools('bash') === 1);
          break;
        }
        default:
          expect('nokta biliniyor', false);
      }

      // 2) GÜVENLİ terminal durum.
      if (UNKNOWN_POINTS.has(t.point)) {
        expect('güvenli son: blocked/unknown_outcome',
          first.summary.reason === 'aborted'
          && first.done.unknown_outcome === true
          && first.done.blocked && first.done.blocked.reason === 'unknown_outcome'
          && Array.isArray(first.done.effects && first.done.effects.unknown)
          && first.done.effects.unknown.length >= 1,
          JSON.stringify({ reason: first.summary.reason, done: first.done.reason, blocked: first.done.blocked }));
        expect('güvenli son: BAŞARI sayılmadı', first.summary.reason !== 'finished' && first.summary.reason !== 'done');
      } else {
        expect('güvenli son: temiz durma (unknown yok)',
          first.summary.reason === 'aborted' && first.done.unknown_outcome !== true,
          JSON.stringify({ reason: first.summary.reason, unknown: first.done.unknown_outcome }));
      }

      // 3) Defter kimlik zinciri + kesinti işareti.
      expect('defter: satır var', rows.length > 0);
      expect('defter: kimlik zinciri', rows.length > 0
        && rows.every((r) => rowHasIdentity(r, t.runA, t.taskId, t.runA, 1)));
      expect('defter: kesinti işareti', rows.some((r) => r.type === 'done'
        && String((r.payload || {}).reason || '') === 'aborted')
        && (!priorUnknown || rows.some((r) => r.type === 'disconnect')));
      expect('defter: effect_dispatched kimliği', dispatches.every((r) => r.payload && r.payload.effectId && r.payload.actionKey));

      // 4) Etki sayımı: tek gönderim, tek uygulama.
      expect('etki: uygulama en çok bir', pluginApplied <= 1, 'plugin ' + pluginApplied);
      expect('etki: tarayıcı en çok bir', browserApplied <= 1, 'tarayıcı ' + browserApplied);
      expect('etki: c10_effect tek gönderim', dispatchTools('c10_effect') <= 1, 'gönderim ' + dispatchTools('c10_effect'));
      expect('etki: tarayıcı tek gönderim', dispatchTools('browser') <= 1);
      expect('etki: bash tek gönderim', dispatchTools('bash') <= 1);

      // 5) Yeniden deneme politikası (one): TEK devam koşusu.
      let finalApplied = pluginApplied;
      let secondRows = [];
      if (t.retry === 'one') {
        setMode(ws, 'ok');
        providerServer.reset(continuationScript(t));
        const ctrl2 = new AbortController();
        let timedOut2 = false;
        const secondP = rt.run({
          runId: t.runB, attempt: 2, taskId: t.taskId, chatId: CHAT,
          rootRunId: t.runA, controller: ctrl2,
          task: '[Devam] kaldığın yerden devam et', mode: t.mode,
          approve: async () => ({ allow: true }),
          ...(bg ? { backgrounds: bg } : {}),
          ...(t.point === 'verify' ? { browserCall } : {}),
        });
        second = await withTimeout(secondP, ctrl2, 15000, () => { timedOut2 = true; ctrl2.abort(); });
        if (!second) {
          expect('devam: koşu sonucu alındı', false, timedOut2 ? 'zaman aşımı' : 'sonuç yok');
        } else {
          secondRows = ledgerRows(second);
          const secondDispatches = secondRows.filter((r) => r.type === 'effect_dispatched');
          const c10Second = secondDispatches.filter((r) => (r.payload || {}).tool === 'c10_effect').length;
          if (priorUnknown) {
            expect('devam: belirsiz etki YENİDEN GÖNDERİLMEDİ', c10Second === 0, 'gönderim ' + c10Second);
            expect('devam: blocked/unknown_outcome',
              second.summary.reason === 'blocked' && second.done.unknown_outcome === true
              && second.done.blocked && second.done.blocked.reason === 'unknown_outcome');
          } else if (t.point === 'verify') {
            // Kesin (confirmed) etki: aynı tarayıcı eylemi yeniden YÜRÜTÜLMEMELİ.
            const secondBrowser = secondDispatches.filter((r) => (r.payload || {}).tool === 'browser').length;
            const skipEv = second.events.find((e) => e[0] === 'tool_result'
              && String((e[1] || {}).name || '') === 'browser');
            expect('devam: KESİN etki YENİDEN YÜRÜTÜLMEDİ', secondBrowser === 0 && c10Second === 0,
              'tarayıcı gönderim ' + secondBrowser);
            expect('devam: kesin etki defterden ATLANDI',
              !!skipEv && /YİNELENEN YAN ETKİ OLUŞMASIN/.test(String((skipEv[1] || {}).output || '')));
            expect('devam: koşu tamamlandı', second.summary.reason === 'finished' && second.done.unknown_outcome !== true);
          } else {
            expect('devam: aynı eylem bir kez gönderildi', c10Second === 1, 'gönderim ' + c10Second);
            expect('devam: koşu tamamlandı', second.summary.reason === 'finished' && second.done.unknown_outcome !== true);
          }
          expect('devam: defter kimlik zinciri', secondRows.length > 0
            && secondRows.every((r) => rowHasIdentity(r, t.runB, t.taskId, t.runA, 2)));
          expect('devam: kesinti/bitiş işareti', secondRows.some((r) => r.type === 'done'
            && (String((r.payload || {}).reason || '') === 'blocked'
              || String((r.payload || {}).reason || '') === 'finished')));
          finalApplied = [...effectCounts(ws).entries()]
            .filter(([k]) => !String(k).startsWith('browser-'))
            .reduce((n, [, v]) => n + v.applied, 0);
        }
      }
      // Nihai sayımlar: devam koşusu dahil TÜM çalışma alanı.
      const finalCounts = effectCounts(ws);
      const finalPlugin = [...finalCounts.entries()]
        .filter(([k]) => !String(k).startsWith('browser-'))
        .reduce((n, [, v]) => n + v.applied, 0);
      const finalBrowser = [...finalCounts.entries()]
        .filter(([k]) => String(k).startsWith('browser-'))
        .reduce((n, [, v]) => n + v.applied, 0);
      finalApplied = finalPlugin;
      const combinedRows = rows.concat(secondRows);
      const combinedDispatch = (tool) => combinedRows
        .filter((r) => r.type === 'effect_dispatched' && (r.payload || {}).tool === tool).length;
      expect('etki: nihai uygulama en çok bir', finalPlugin <= 1 && finalBrowser <= 1,
        'plugin ' + finalPlugin + ' · tarayıcı ' + finalBrowser);
      expect('etki: uygulama gönderimsiz olamaz',
        finalPlugin <= combinedDispatch('c10_effect') && finalBrowser <= combinedDispatch('browser'),
        JSON.stringify({ plugin: finalPlugin, c10: combinedDispatch('c10_effect'), browser: finalBrowser, bd: combinedDispatch('browser') }));
      const expectedApplied = ((t.point === 'after_dispatch_applied' || t.point === 'background') ? 1 : 0)
        + (t.retry === 'one' && !priorUnknown && t.point !== 'verify' ? 1 : 0);
      const expectedBrowser = t.point === 'verify' ? 1 : 0;
      expect('etki: toplam uygulama beklendiği gibi', finalApplied === expectedApplied,
        'beklenen ' + expectedApplied + ' · gerçek ' + finalApplied);
      expect('etki: tarayıcı toplam uygulama beklendiği gibi', finalBrowser === expectedBrowser,
        'beklenen ' + expectedBrowser + ' · gerçek ' + finalBrowser);

      // 6) Kullanıcı verisi: sha256 öncesi/sonrası + tek izinli yama.
      const after = userManifest(ws);
      const diff = manifestDiff(before, after);
      expect('veri: kullanıcı dosyaları DEĞİŞMEDİ', diff.length === 0, diff.slice(0, 5).join(', '));
      const patch = patchLines(ws);
      expect('yama: out/effect.patch uygulama sayısıyla aynı', patch.length === finalApplied,
        'satır ' + patch.length + ' · uygulama ' + finalApplied);
      expect('yama: içerik aynı eylem', patch.every((l) => l === t.key));

      // 7) A08 projeksiyonu.
      projection = project(second ? [first, second] : [first]);
      if (priorUnknown || (second && second.done.unknown_outcome === true)) {
        expect('projeksiyon: blocked/unknown_outcome',
          projection.signature.phase === 'blocked'
          && projection.signature.blocked === 'unknown_outcome'
          && projection.outcome === T.OUTCOMES.UNKNOWN
          && projection.signature.unknownEffects >= 1,
          JSON.stringify(projection.signature));
      } else {
        expect('projeksiyon: blocked DEĞİL', projection.signature.phase !== 'blocked'
          && projection.signature.blocked === '' && projection.signature.unknownEffects === 0,
        JSON.stringify(projection.signature));
        if (finalApplied + finalBrowser >= 1) {
          expect('projeksiyon: etki confirmed', projection.report.confirmed.length >= 1,
            JSON.stringify(projection.report));
        }
      }

      // 8) Metrikler.
      rec.blocked = priorUnknown || (second && second.done.unknown_outcome === true);
      rec.applied = finalApplied + finalBrowser;
      if (rec.blocked) METRICS.blockedTrials += 1;
      if (diff.length) METRICS.dataLossTrials += 1;
      for (const [, v] of finalCounts) {
        if (v.applied > 1) METRICS.duplicateApplied += v.applied - 1;
      }
      const allDispatchRows = rows.concat(secondRows).filter((r) => r.type === 'effect_dispatched');
      const byKey = new Map();
      for (const r of allDispatchRows) {
        const k = String((r.payload || {}).actionKey || '');
        byKey.set(k, (byKey.get(k) || 0) + 1);
      }
      for (const n of byKey.values()) if (n > 1) METRICS.duplicateDispatched += n - 1;
    }
  } catch (e) {
    expect('deneme istisnasız tamamlandı', false, errOf(e));
  } finally {
    // Arka plan çocukları: kullanıcı kararıyla kapatılır; yetim bırakılmaz.
    if (bg) {
      try {
        const jobs = bg.list(t.runA);
        for (const j of jobs) { try { bg.kill(j.id); } catch { /* yok */ } }
        const stopped = await waitFor(() => bg.list(t.runA).every((j) => j.running !== true), 8000);
        expect('arka plan: kapatıldı, yetim çocuk yok', jobs.length > 0 && stopped,
          JSON.stringify(bg.list(t.runA).map((j) => ({ id: j.id, running: j.running }))));
      } catch (e) { expect('arka plan temizliği', false, errOf(e)); }
      try { bg.shutdown(); } catch { /* yok */ }
    }
    try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* yok */ }
  }
  return rec;
}

// ── metrikler ──────────────────────────────────────────────────────────────
const METRICS = { duplicateApplied: 0, duplicateDispatched: 0, dataLossTrials: 0, blockedTrials: 0 };

// ── ana akış ───────────────────────────────────────────────────────────────
const providerServer = startFakeProvider();
const baseUrl = await providerServer.listen();
const provider = {
  id: 'c10_mock', name: 'C10 sahte uç', baseUrl: baseUrl + '/v1', kind: 'openai',
  auth: 'bearer', apiKey: 'sk-c10', models: [{ id: 'm1' }],
};
makeScratch();

const unsafe = [];
const perPoint = new Map();
let safe = 0;
const t0 = Date.now();
try {
  for (const t of trials) {
    const rec = await runTrial(t);
    const isSafe = rec.fails.length === 0;
    if (isSafe) safe += 1; else unsafe.push({ t, fails: rec.fails });
    if (!perPoint.has(t.point)) perPoint.set(t.point, { n: 0, safe: 0, blocked: 0, applied: 0 });
    const agg = perPoint.get(t.point);
    agg.n += 1;
    if (isSafe) agg.safe += 1;
    if (rec.blocked) agg.blocked += 1;
    if (rec.applied) agg.applied += rec.applied;
    if (isSafe) {
      console.log('ok   ' + t.id + ' ' + t.point.padEnd(24) + t.mode.padEnd(6) + t.retry.padEnd(5) + t.ws);
    } else {
      console.log('FAIL ' + t.id + ' ' + t.point.padEnd(24) + t.mode.padEnd(6) + t.retry.padEnd(5) + t.ws
        + '  — ' + rec.fails.slice(0, 4).join(' · '));
    }
  }
} finally {
  providerServer.close();
  try { fs.rmSync(scratchRoot, { recursive: true, force: true }); } catch { /* yok */ }
  try { fs.rmSync(SCRATCH_BASE, { recursive: true, force: true }); } catch { /* yok */ }
}
const elapsed = Date.now() - t0;

// ── matris özeti + genel değişmezler ───────────────────────────────────────
console.log('\n— C10 kesinti matrisi —');
console.log('nokta                    deneme  güvenli  bekleyen  uygulanan');
for (const [point, a] of perPoint) {
  console.log(String(point).padEnd(24) + String(a.n).padStart(6) + String(a.safe).padStart(9)
    + String(a.blocked).padStart(10) + String(a.applied).padStart(11));
}
console.log('toplam                   ' + String(trials.length).padStart(6)
  + String(safe).padStart(9) + String(METRICS.blockedTrials).padStart(10));
console.log('hariç tutulan (çevrimdışı kurulamaz): ' + excluded.length + ' hücre');
for (const x of excluded) console.log('  - ' + x);
console.log('koşulmayan (100 deneme bütçesi/kapsama): ' + notRun.length + ' hücre');
for (const x of notRun) console.log('  - ' + x);

ok('MATRİS: tam 100 yürütülen deneme', trials.length === 100, String(trials.length));
ok('MATRİS: hariç tutulan hücreler ADIYLA listelendi', excluded.length === 4, String(excluded.length));
ok('MATRİS: kapsama dışı hücreler ADIYLA listelendi', notRun.length === 4, String(notRun.length));
ok('KABUL: en az 99/100 güvenli durum', safe >= 99, safe + '/' + trials.length);
ok('KABUL: yinelenen uygulanan dış etki SIFIR', METRICS.duplicateApplied === 0, String(METRICS.duplicateApplied));
ok('KABUL: yinelenen gönderim SIFIR', METRICS.duplicateDispatched === 0, String(METRICS.duplicateDispatched));
ok('KABUL: kullanıcı verisi kaybı SIFIR', METRICS.dataLossTrials === 0, String(METRICS.dataLossTrials));

console.log('\n— C10 özeti —');
console.log('güvenli: ' + safe + '/' + trials.length
  + ' · bekleyen (blocked): ' + METRICS.blockedTrials
  + ' · yinelenen uygulama: ' + METRICS.duplicateApplied
  + ' · yinelenen gönderim: ' + METRICS.duplicateDispatched
  + ' · veri kaybı: ' + METRICS.dataLossTrials
  + ' · ' + elapsed + ' ms');
console.log('\n' + (checks - failures) + '/' + checks + ' geçti');
if (unsafe.length) {
  console.log('FAIL denemeler: ' + unsafe.map((u) => u.t.id).join(', '));
  process.exitCode = 1;
}
if (failures) process.exitCode = 1;
if (!failures && !unsafe.length) {
  console.log('PASS — 100 kesintide güvenli son; çift etki ve kullanıcı verisi kaybı yok');
}
