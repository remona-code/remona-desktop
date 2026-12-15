#!/usr/bin/env node
// D03 KAPISI — kaynak paylaştırıcı: CPU/eşzamanlılık, bellek, çağrı penceresi
// ve para bütçesi dolunca iş BEKLER; kullanıcı TEK alt işi iptal eder,
// kardeşler bozulmaz. Electron'suz, ağsız, canlı sağlayıcısız, gerçek saat ve
// gerçek kaynak KULLANILMADAN (enjekte edilen probe'lar) sınanır.
//
// NE ÖLÇER (plan §11 D03 kabul ölçütü):
//   (a) maxParallel: gözlenen eşzamanlılık ≤ tavan; fazlası `waiting` +
//       `node_waited{reason:'parallel'}`; slot boşalınca başlar,
//   (b) bellek: probe tavanı aşınca bekle, probe düşünce (yeniden deneme ile)
//       başla,
//   (c) çağrı penceresi: tavan dolunca bekle, pencere kayınca başla,
//   (d) para: sahte defterde kalan 0 → bekle, kalan geri gelince başla,
//   (e) düğüm bazlı iptal: uçuştaki tek düğüm `cancelled`, torunları `blocked`,
//       kardeş dal tamamlanır (gözlenen sinyal + olaylar),
//   (f) bekleyen/sıradaki düğümün iptali: düğüm HİÇ BAŞLAMAZ, torunları
//       engellenir, diğer bekleyenler sürer,
//   (g) determinizm: iki koşu birebir aynı olay/sıra/sonuç,
//   (h) defter yok / tavan yok → engelleme YOK; varsayılan bellek probe'u RSS.
//
// Kullanım: node tools/resourcegate-check.mjs
'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const R = require(path.join(appDir, 'providers', 'plan-runner.js'));
const G = require(path.join(appDir, 'providers', 'resource-gate.js'));
const TS = require(path.join(appDir, 'shared', 'task-state.js'));

const startedAt = Date.now();
let pass = 0;
const fails = [];
const scenarios = [];
const check = (name, ok, detail) => {
  if (ok) {
    pass += 1;
    console.log(`PASS ${name}`);
    return true;
  }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
  return false;
};
const scenario = (id, expected, observed, ok) => {
  scenarios.push({ id, expected, observed, ok: !!ok });
  check(`senaryo ${id}`, ok, `beklenen=${expected} · gözlenen=${observed}`);
};
const P = (nodes) => ({ nodes });
const J = (v) => JSON.stringify(v);
const idsOf = (list) => (Array.isArray(list) ? list.join(',') : String(list));
const tick = () => new Promise((resolve) => setImmediate(resolve));
const ticks = async (n = 2) => { for (let i = 0; i < n; i += 1) await tick(); };
const waitFor = async (fn, timeoutMs = 800) => {
  const t0 = Date.now();
  while (Date.now() - t0 <= timeoutMs) {
    if (fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return !!fn();
};
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const waitEvents = (events, id) => events.filter((e) => e.type === 'node_waited'
  && (id == null || e.id === id));

// ── (a) eşzamanlılık tavanı: gözlenen maxActive ≤ limit ────────────────────
{
  const plan = P([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]);
  const gate = G.createGate({ config: { maxParallel: 2 } });
  const live = [];
  const started = [];
  const releases = new Map();
  let active = 0;
  let maxActive = 0;
  const execute = (node) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    started.push(node.id);
    const d = deferred();
    releases.set(node.id, () => {
      active -= 1;
      d.resolve({ ok: true });
    });
    return d.promise;
  };
  const p = R.run(plan, {
    maxParallel: 6,
    gate,
    execute,
    onEvent: (ev) => live.push(ev),
  });
  await ticks(3);
  const firstWave = started.slice();
  const waited = waitEvents(live);
  const waitC = waited.find((e) => e.id === 'c');
  const waitD = waited.find((e) => e.id === 'd');
  const cWaitCount = waited.filter((e) => e.id === 'c').length;
  // Aynı ret değeriyle yeniden pompalamak olayı ÇOĞALTMAZ.
  p.wake();
  await ticks(2);
  const cWaitCountAfterWake = waitEvents(live, 'c').length;
  releases.get('a')();
  await ticks(3);
  const secondWave = started.slice();
  releases.get('b')();
  await ticks(3);
  releases.get('c')();
  releases.get('d')();
  const res = await p;
  const observed = `ilk=${idsOf(firstWave)} · maxActive=${maxActive} · c.wait=${waitC ? `${waitC.reason}/${waitC.value}/${waitC.limit}` : 'yok'} · d.wait=${waitD ? `${waitD.reason}/${waitD.value}/${waitD.limit}` : 'yok'} · wake sonrası c olayı=${cWaitCountAfterWake} · a bırakılınca=${idsOf(secondWave)}`;
  scenario('a', 'ilk dalga a,b · maxActive=2 · c,d reason=parallel(2/2) · tek olay · slot boşalınca c',
    observed,
    res.ok === true && idsOf(firstWave) === 'a,b' && maxActive === 2
      && !!waitC && waitC.reason === 'parallel' && waitC.value === 2 && waitC.limit === 2
      && !!waitD && waitD.reason === 'parallel'
      && cWaitCount === 1 && cWaitCountAfterWake === 1
      && secondWave.includes('c')
      && res.counts.completed === 4 && res.counts.failed === 0);
  check('(a) tümü tamamlandı ve eşzamanlılık tavanı AŞILMADI',
    res.counts.completed === 4 && maxActive <= 2, `completed=${res.counts.completed} max=${maxActive}`);
  check('(a) kapı ret değerleri koşu sonucunda `resourceWait` olarak görünür',
    res.results.c.resourceWait && res.results.c.resourceWait.reason === 'parallel'
      && res.results.c.resourceWait.limit === 2, J(res.results.c));
}

// ── (b) bellek: tavan üstünde bekle, düşünce başla ─────────────────────────
{
  let mem = 64;
  const gate = G.createGate({ config: { maxMemoryMb: 100 }, probes: { memMb: () => mem } });
  const plan = P([{ id: 'a' }, { id: 'b', dependsOn: ['a'] }]);
  const live = [];
  const started = [];
  const aDone = deferred();
  let bRuns = 0;
  const execute = (node) => {
    started.push(node.id);
    if (node.id === 'a') return aDone.promise.then(() => ({ ok: true }));
    bRuns += 1;
    return Promise.resolve({ ok: true });
  };
  const p = R.run(plan, {
    maxParallel: 4,
    gate,
    execute,
    onEvent: (ev) => live.push(ev),
    resourcePollMs: 10,
  });
  await ticks(2);
  const aStarted = started.slice();
  mem = 150; // bellek tavanı aştı
  aDone.resolve();
  await ticks(3);
  const waitEv = waitEvents(live, 'b').pop();
  const heldBack = !started.includes('b') && bRuns === 0;
  mem = 40; // bellek düştü → yeniden deneme başlatmalı
  const resumed = await waitFor(() => started.includes('b'), 700);
  const res = await p;
  const observed = `a başladı=${idsOf(aStarted)} · mem=150 iken b başladı mı=${!heldBack} · wait=${waitEv ? `${waitEv.reason}/${waitEv.value}/${waitEv.limit}` : 'yok'} · mem=40 sonrası b başladı=${resumed} · bRuns=${bRuns}`;
  scenario('b', 'a başlar; b mem yüksekken BEKLE (memory/150/100); mem düşünce b başlar',
    observed,
    idsOf(aStarted) === 'a' && heldBack && !!waitEv
      && waitEv.reason === 'memory' && waitEv.value === 150 && waitEv.limit === 100
      && resumed === true && bRuns === 1 && res.ok === true && res.counts.completed === 2);
}

// ── (c) çağrı penceresi: dolunca bekle, pencere kayınca başla ──────────────
{
  let now = 1000;
  const gate = G.createGate({
    config: { maxCallsPerWindow: 2, windowMs: 40 },
    probes: { now: () => now },
  });
  gate.noteCall(); // pencere 1/2 dolu
  const plan = P([{ id: 'a' }, { id: 'b' }]);
  const live = [];
  const started = [];
  const aDone = deferred();
  const p = R.run(plan, {
    maxParallel: 4,
    gate,
    execute: (node) => {
      started.push(node.id);
      if (node.id === 'a') return aDone.promise.then(() => ({ ok: true }));
      return Promise.resolve({ ok: true });
    },
    onEvent: (ev) => live.push(ev),
  });
  await ticks(3);
  const initialStarted = started.slice();
  const waitEv = waitEvents(live, 'b').pop();
  const heldBack = !started.includes('b');
  now += 41; // pencere kaydı (en eski kayıt düştü)
  const rolled = await waitFor(() => started.includes('b'), 700);
  aDone.resolve();
  const res = await p;
  const observed = `ilk=${idsOf(initialStarted)} · b bekleme=${waitEv ? `${waitEv.reason}/${waitEv.value}/${waitEv.limit}` : 'yok'} · pencere kayınca b başladı=${rolled} · pencere sayaç=${gate.snapshot().callsInWindow}`;
  scenario('c', 'a başlar; b BEKLER (calls/2/2); 41 ms sonra b başlar',
    observed,
    heldBack && !!waitEv && waitEv.reason === 'calls'
      && waitEv.value === 2 && waitEv.limit === 2
      && rolled === true && res.ok === true && res.counts.completed === 2
      && gate.snapshot().callsInWindow === 1);
}

// ── (d) para bütçesi: kalan 0 → bekle, kalan dönünce başla ─────────────────
{
  const ledger = { remaining: 5 };
  const gate = G.createGate({
    config: { maxUsd: 2 },
    probes: { remainingUsd: () => ledger.remaining },
  });
  const plan = P([{ id: 'a' }, { id: 'b', dependsOn: ['a'] }]);
  const live = [];
  const started = [];
  const aDone = deferred();
  const p = R.run(plan, {
    maxParallel: 4,
    gate,
    rootRunId: 'root-d03',
    execute: (node) => {
      started.push(node.id);
      if (node.id === 'a') return aDone.promise.then(() => ({ ok: true }));
      return Promise.resolve({ ok: true });
    },
    onEvent: (ev) => live.push(ev),
  });
  await ticks(2);
  ledger.remaining = 0; // bütçe tükendi
  aDone.resolve();
  await ticks(3);
  const waitEv = waitEvents(live, 'b').pop();
  const waitEventsSeen = waitEvents(live, 'b').length;
  const heldBack = !started.includes('b');
  ledger.remaining = 1.25; // kalan geri geldi
  const waitersAfterWake = p.wake();
  await ticks(2);
  const resumed = started.includes('b');
  const res = await p;
  const observed = `b bekleme=${waitEv ? `${waitEv.reason}/${waitEv.value}/${waitEv.limit}` : 'yok'} (olay ${waitEventsSeen}) · beklemede başladı mı=${!heldBack} · wake sonrası bekleyen=${waitersAfterWake} · kalan dönünce başladı=${resumed}`;
  scenario('d', 'b BEKLER (budget/0/2); kalan 1.25 olunca başlar',
    observed,
    heldBack && !!waitEv && waitEv.reason === 'budget'
      && waitEv.value === 0 && waitEv.limit === 2
      && waitEventsSeen >= 1 && waitersAfterWake === 0 && resumed === true && res.ok === true
      && res.counts.completed === 2);
}

// ── (e) düğüm bazlı iptal: kardeşler etkilenmez ────────────────────────────
{
  const plan = P([
    { id: 'a' },
    { id: 'a1', dependsOn: ['a'] },
    { id: 'b' },
    { id: 'b1', dependsOn: ['b'] },
  ]);
  const live = [];
  const started = [];
  const signals = {};
  const defs = new Map();
  const execute = (node, ctx) => {
    started.push(node.id);
    signals[node.id] = ctx.signal;
    if (node.id === 'a' || node.id === 'b') {
      const d = deferred();
      defs.set(node.id, d);
      const onAbort = () => d.reject(Object.assign(new Error('iptal edildi'), {
        name: 'AbortError',
        code: 'ABORT_ERR',
      }));
      if (ctx.signal.aborted) onAbort();
      else ctx.signal.addEventListener('abort', onAbort, { once: true });
      return d.promise;
    }
    return Promise.resolve({ ok: true });
  };
  const p = R.run(plan, { maxParallel: 2, execute, onEvent: (ev) => live.push(ev) });
  await ticks(2);
  const beforeCancel = started.slice();
  const cancelA = p.cancel('a');
  await ticks(3);
  const afterCancelStarted = started.slice();
  const aAborted = signals.a && signals.a.aborted === true;
  const bSignalIntact = signals.b && signals.b.aborted === false;
  const bStillRunning = !live.some((e) => e.type === 'node_finished' && e.id === 'b');
  defs.get('b').resolve({ ok: true });
  const res = await p;
  const observed = `başlayan=${idsOf(beforeCancel)} · cancel('a')=${cancelA} · a sinyali=${aAborted} · b sinyali bozulmadı=${bSignalIntact} · iptal sonrası başlayan=${idsOf(afterCancelStarted)} · a=${res.results.a.state}/${res.results.a.error && res.results.a.error.code} · a1=${res.results.a1.state}/${res.results.a1.blockedBy} · b=${res.results.b.state} · b1=${res.results.b1.state}`;
  scenario('e', 'a iptal (node_cancelled), a1 blocked; b,b1 completed; b sinyali sağ',
    observed,
    beforeCancel.sort().join(',') === 'a,b' && cancelA === true
      && aAborted && bSignalIntact && bStillRunning
      && !afterCancelStarted.includes('a1')
      && res.results.a.state === 'cancelled'
      && res.results.a.error && res.results.a.error.code === 'node_cancelled'
      && res.results.a1.state === 'blocked' && res.results.a1.blockedBy === 'a'
      && res.results.b.state === 'completed' && res.results.b1.state === 'completed'
      && res.counts.completed === 2 && res.counts.cancelled === 1 && res.counts.blocked === 1
      && res.outcome === TS.OUTCOMES.CANCELLED);
  check('(e) iptal olayları: node_cancel_requested → node_finished(cancelled) → node_blocked(a1)',
    (() => {
      const idxReq = live.findIndex((e) => e.type === 'node_cancel_requested' && e.id === 'a');
      const idxFin = live.findIndex((e) => e.type === 'node_finished' && e.id === 'a'
        && e.state === 'cancelled');
      const idxBlock = live.findIndex((e) => e.type === 'node_blocked' && e.id === 'a1');
      return idxReq >= 0 && idxFin > idxReq && idxBlock > idxFin;
    })(), J(live.filter((e) => e.id === 'a' || e.id === 'a1').map((e) => e.type)));
  check('(e) terminal düğüm ikinci kez iptal edilemez',
    p.cancel('a') === false && p.cancel('yok') === false);
}

// ── (e2) koşu sinyali varken düğüm iptali: ctx.nodeSignal izole eder ───────
{
  const runAc = new AbortController();
  const plan = P([{ id: 'a' }, { id: 'b' }]);
  const started = [];
  const signals = {};
  const sameRunSignal = {};
  const defs = new Map();
  const execute = (node, ctx) => {
    started.push(node.id);
    signals[node.id] = ctx.nodeSignal;
    sameRunSignal[node.id] = ctx.signal === runAc.signal;
    const d = deferred();
    defs.set(node.id, d);
    const onAbort = () => d.reject(Object.assign(new Error('iptal'), {
      name: 'AbortError',
      code: 'ABORT_ERR',
    }));
    if (ctx.nodeSignal.aborted) onAbort();
    else ctx.nodeSignal.addEventListener('abort', onAbort, { once: true });
    return d.promise;
  };
  const p = R.run(plan, { maxParallel: 2, signal: runAc.signal, execute });
  await ticks(2);
  const cancelA = p.cancel('a');
  await ticks(2);
  const aNodeAborted = signals.a && signals.a.aborted === true;
  const runIntact = runAc.signal.aborted === false;
  const bNodeIntact = signals.b && signals.b.aborted === false;
  defs.get('b').resolve({ ok: true });
  const res = await p;
  const observed = `ctx.signal koşu sinyali mi a=${sameRunSignal.a} b=${sameRunSignal.b} · cancel('a')=${cancelA} · nodeSignal a=${aNodeAborted} b=${bNodeIntact} · koşu sinyali bozulmadı=${runIntact} · a=${res.results.a.state} b=${res.results.b.state}`;
  scenario('e2', 'koşu sinyali aynı nesne kalır; cancel yalnız a nodeSignalını abort eder; b tamamlanır',
    observed,
    sameRunSignal.a === true && sameRunSignal.b === true
      && cancelA === true && aNodeAborted === true && bNodeIntact === true
      && runIntact === true && res.results.a.state === 'cancelled'
      && res.results.b.state === 'completed' && res.counts.completed === 1
      && res.counts.cancelled === 1);
}

// ── (f) bekleyen/sıradaki düğümün iptali: HİÇ BAŞLAMAZ ─────────────────────
{
  const plan = P([
    { id: 'q1' },
    { id: 'q2' },
    { id: 'q3' },
    { id: 'q4', dependsOn: ['q3'] },
  ]);
  const gate = G.createGate({ config: { maxParallel: 1 } });
  const live = [];
  const started = [];
  const q1Done = deferred();
  const execute = (node) => {
    started.push(node.id);
    if (node.id === 'q1') return q1Done.promise.then(() => ({ ok: true }));
    return Promise.resolve({ ok: true });
  };
  const p = R.run(plan, {
    maxParallel: 4,
    gate,
    execute,
    onEvent: (ev) => live.push(ev),
  });
  await ticks(3);
  const q3Wait = waitEvents(live, 'q3').pop();
  const q2Wait = waitEvents(live, 'q2').pop();
  const cancelQ3 = p.cancel('q3');
  await ticks(2);
  const startedAfterCancel = started.slice();
  q1Done.resolve();
  const res = await p;
  const observed = `q1 çalışırken bekleyenler q2=${q2Wait ? q2Wait.reason : '-'} q3=${q3Wait ? q3Wait.reason : '-'} · cancel('q3')=${cancelQ3} · iptal sonrası başlayan=${idsOf(startedAfterCancel)} · q3=${res.results.q3.state}/${res.results.q3.error && res.results.q3.error.code} · q4=${res.results.q4.state}/${res.results.q4.blockedBy} · q2=${res.results.q2.state}`;
  scenario('f', 'q3 bekleyen iptal → HİÇ BAŞLAMAZ; q4 blocked; q2 sürer ve tamamlanır',
    observed,
    !!q2Wait && q2Wait.reason === 'parallel' && !!q3Wait && q3Wait.reason === 'parallel'
      && cancelQ3 === true && !startedAfterCancel.includes('q3')
      && !started.includes('q3')
      && res.results.q3.state === 'cancelled'
      && res.results.q3.error && res.results.q3.error.code === 'node_cancelled'
      && res.results.q4.state === 'blocked' && res.results.q4.blockedBy === 'q3'
      && res.results.q2.state === 'completed' && res.results.q1.state === 'completed'
      && res.counts.completed === 2 && res.counts.cancelled === 1
      && res.counts.blocked === 1 && res.outcome === TS.OUTCOMES.CANCELLED);
  check('(f) q3 için node_started YOK, q4 için node_blocked var',
    !started.includes('q3')
      && !res.events.some((e) => e.type === 'node_started' && e.id === 'q3')
      && res.events.some((e) => e.type === 'node_blocked' && e.id === 'q4'));
}

// ── (f2) sıradaki (bağımlılığı bitmemiş) düğüm iptali: sonra da başlamaz ──
{
  const plan = P([{ id: 'p' }, { id: 'c', dependsOn: ['p'] }, { id: 's' }]);
  const started = [];
  const pDone = deferred();
  const p = R.run(plan, {
    maxParallel: 3,
    execute: (node) => {
      started.push(node.id);
      if (node.id === 'p') return pDone.promise.then(() => ({ ok: true }));
      return Promise.resolve({ ok: true });
    },
  });
  await ticks(2);
  const cancelC = p.cancel('c');
  pDone.resolve();
  const res = await p;
  const observed = `başlayan=${idsOf(started)} · cancel('c')=${cancelC} · p bittikten sonra c=${res.results.c.state} · başladı mı=${started.includes('c')} · s=${res.results.s.state}`;
  scenario('f2', 'sıradaki c iptal → p bitince de BAŞLAMAZ; p ve s tamamlanır',
    observed,
    cancelC === true && !started.includes('c')
      && res.results.c.state === 'cancelled'
      && res.results.c.error && res.results.c.error.code === 'node_cancelled'
      && res.results.p.state === 'completed' && res.results.s.state === 'completed'
      && res.counts.completed === 2 && res.counts.cancelled === 1);
}

// ── (g) determinizm: iki koşu birebir aynı ─────────────────────────────────
{
  const plan = P([
    { id: 'a1' },
    { id: 'a2', dependsOn: ['a1'] },
    { id: 'b1' },
    { id: 'b2', dependsOn: ['b1'] },
  ]);
  const makeGate = () => G.createGate({
    config: { maxParallel: 2, maxCallsPerWindow: 10, windowMs: 1000 },
    probes: { now: () => 5000, memMb: () => 20, remainingUsd: () => 5 },
  });
  const once = () => R.run(plan, {
    maxParallel: 2,
    gate: makeGate(),
    rootRunId: 'root-det',
    execute: async () => { await Promise.resolve(); },
  });
  const r1 = await once();
  const r2 = await once();
  const observed = `olaylar=${r1.events.length}/${r2.events.length} · eşit=${J(r1.events) === J(r2.events)} · sıra=${idsOf(r1.order)} · tamam=${r1.counts.completed}/${r2.counts.completed}`;
  scenario('g', 'iki koşu aynı olay/sıra/sonuç üretir',
    observed,
    r1.ok === true && r2.ok === true
      && J(r1.events) === J(r2.events)
      && J(r1.results) === J(r2.results)
      && J(r1.order) === J(r2.order)
      && idsOf(r1.order) === 'a1,a2,b1,b2');
  const g1 = G.createGate({ config: { maxParallel: 2 }, probes: { now: () => 7, memMb: () => 1 } });
  const g2 = G.createGate({ config: { maxParallel: 2 }, probes: { now: () => 7, memMb: () => 1 } });
  const feed = (gate) => [gate.admit({ active: 0 }), gate.admit({ active: 2 }),
    gate.noteCall(7), gate.admit({ active: 1 }), gate.snapshot()];
  const d1 = feed(g1);
  const d2 = feed(g2);
  check('(g) aynı probe değerleriyle kapı kararı da deterministik', J(d1) === J(d2), J(d1));
}

// ── (h) defter yok / tavan yok → engelleme yok; varsayılanlar ──────────────
{
  const free = G.createGate({});
  const freeAdmit = free.admit({});
  const nullLedger = G.createGate({ probes: { remainingUsd: () => null } })
    .admit({ rootRunId: 'yok' });
  const noCap = G.createGate({ config: { maxUsd: 3 }, probes: { remainingUsd: () => null } })
    .admit({ rootRunId: 'yok' });
  const nullMem = G.createGate({ config: { maxMemoryMb: 1 }, probes: { memMb: () => null } })
    .admit({ active: 0 });
  const throwingMem = G.createGate({
    config: { maxMemoryMb: 1 },
    probes: { memMb: () => { throw new Error('ölçüm yok'); } },
  }).admit({ active: 0 });
  const exhausted = G.createGate({ probes: { remainingUsd: () => 0 } })
    .admit({ rootRunId: 'bitti' });
  const defaultMem = G.defaultMemMb();
  const observed = `boş kapı=${freeAdmit.ok} · defter yok=${nullLedger.ok} · defter yok+tavan=${noCap.ok} · bellek bilinmiyor=${nullMem.ok} · probe fırlattı=${throwingMem.ok} · tükenmiş defter=${exhausted.reason}/${exhausted.value} · varsayılan RSS MB=${Number(defaultMem).toFixed(1)}`;
  scenario('h', 'defter/tavan yok ve bilinmeyen probe → kabul; tükenmiş defter → budget',
    observed,
    freeAdmit.ok === true && nullLedger.ok === true && noCap.ok === true
      && nullMem.ok === true && throwingMem.ok === true
      && exhausted.ok === false && exhausted.reason === 'budget' && exhausted.value === 0
      && Number.isFinite(defaultMem) && defaultMem > 0 && defaultMem < 1024 * 1024);

  const slot = G.createGate({ config: { maxParallel: 1 } });
  const first = slot.admit();
  const blocked = slot.admit();
  const released = slot.release();
  const afterRelease = slot.admit();
  check('(h) iç slot: admit → ret(parallel) → release → admit',
    first.ok === true && blocked.ok === false && blocked.reason === 'parallel'
      && blocked.value === 1 && blocked.limit === 1
      && released.active === 0 && afterRelease.ok === true,
    `first=${first.ok} blocked=${blocked.reason} released=${released.active} again=${afterRelease.ok}`);
  const callsOverride = G.createGate({ config: { maxCallsPerWindow: 3 } })
    .admit({ callsInWindow: 5 });
  check('(h) callsInWindow dışarıdan verilebilir (değer korunur)',
    callsOverride.ok === false && callsOverride.reason === 'calls'
      && callsOverride.value === 5 && callsOverride.limit === 3, J(callsOverride));
  const cfg = G.normalizeConfig({ maxParallel: 0, maxCallsPerWindow: 2.9, windowMs: 0 });
  check('(h) yapılandırma normalizasyonu: 0 = kapalı, pencere varsayılan',
    cfg.maxParallel === null && cfg.maxCallsPerWindow === 2
      && cfg.windowMs === G.DEFAULT_WINDOW_MS, J(cfg));
  let invalidCalls = 0;
  const invalidHandle = R.run(P([{ id: 'x' }]), {
    gate: { admit: 'yok' },
    execute: () => { invalidCalls += 1; },
  });
  const invalid = await invalidHandle;
  check('(h) geçersiz kapı sessizce yok sayılmaz: PLAN_GATE_INVALID, yürütücü çağrılmadı',
    invalid.ok === false && invalid.error && invalid.error.code === 'PLAN_GATE_INVALID'
      && invalidCalls === 0
      && typeof invalidHandle.cancel === 'function' && invalidHandle.cancel('x') === false,
    J(invalid.error));

  // gateConfig + gateProbes: koşucu kapıyı kendi kurar.
  const w1 = deferred();
  const cfgLive = [];
  const cfgRes = R.run(P([{ id: 'w1' }, { id: 'w2' }]), {
    maxParallel: 2,
    gateConfig: { maxParallel: 1 },
    gateProbes: { now: () => 1, memMb: () => 1, remainingUsd: () => 1 },
    onEvent: (ev) => cfgLive.push(ev),
    execute: (node) => (node.id === 'w1'
      ? w1.promise.then(() => ({ ok: true }))
      : Promise.resolve({ ok: true })),
  });
  await ticks(2);
  const cfgWait = waitEvents(cfgLive, 'w2').pop();
  w1.resolve();
  const cfgOut = await cfgRes;
  check('(h) gateConfig/gateProbes yoluyla kurulan kapı da bekletir ve sonra başlatır',
    !!cfgWait && cfgWait.reason === 'parallel' && cfgWait.value === 1
      && cfgOut.ok === true && cfgOut.counts.completed === 2, J(cfgWait));
}

// ── özet ───────────────────────────────────────────────────────────────────
const total = pass + fails.length;
const ms = Date.now() - startedAt;
console.log('');
console.log('SENARYO TABLOSU (sınır → neden → bekledi mi/başladı mı → gözlenen)');
for (const row of scenarios) {
  console.log(`${row.ok ? 'PASS' : 'FAIL'} (${row.id}) ${row.expected} → ${row.observed}`);
}
console.log('');
if (fails.length) {
  console.log(`=== resourcegate-check === ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== resourcegate-check === ${pass}/${total} geçti === (${ms} ms)`);
