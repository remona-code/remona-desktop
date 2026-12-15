#!/usr/bin/env node
// D01 KAPISI — paralel iş grafiği ve yürütücüsü (Electron'suz, ağsız, saf Node).
//
// NE ÖLÇER (kabul ölçütü: "Bağımsız iki dal paralel yürür. Döngülü plan
// reddedilir ve üst bağımlılık durunca alt iş başlamaz."):
//   (a) iki bağımsız dal GERÇEKTEN eşzamanlı (gözlenen eşzamanlılık sayısı),
//   (b) döngülü plan reddi + hatada DÖNGÜ YOLU,
//   (c) bilinmeyen bağımlılık / çift kimlik / kendine bağımlılık /
//       geçersiz writeScope reddi,
//   (d) üst düğüm hatası → torunlar `blocked` ve HİÇ BAŞLAMADI; bağımsız dal
//       tamamlandı,
//   (e) abort: yeni başlangıç yok, uçuştakiler sinyali aldı, sonuç in-flight
//       ile not-started'ı ayırır,
//   (f) maxParallel tavanı gözlendi (varsayılan 3 dahil),
//   (g) yazma kapsamı çakışması id sırasıyla serileşti; çakışmayan paralel
//       kaldı; bekleme nedeni `write_scope_overlap`,
//   (h) iki koşu aynı olay/sıra/sonuç üretti; girdi sırası sonucu değiştirmedi,
//   (i) boş plan reddi, tek düğümlü plan ve tek düğümlü hata.
//
// Kullanım: node tools/plangraph-check.mjs
'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const G = require(path.join(appDir, 'providers', 'plan-graph.js'));
const R = require(path.join(appDir, 'providers', 'plan-runner.js'));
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
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const J = (v) => JSON.stringify(v);
const idsOf = (list) => (Array.isArray(list) ? list.join(',') : String(list));
const evType = (ev) => ev && ev.type;
const starts = (res) => res.events.filter((e) => evType(e) === 'node_started').map((e) => e.id);
const blocks = (res) => res.events.filter((e) => evType(e) === 'node_blocked').map((e) => e.id);

// ── (a) bağımsız iki dal eşzamanlı ──────────────────────────────────────────
{
  const plan = P([
    { id: 'a1', task: 'A dalı 1' },
    { id: 'a2', task: 'A dalı 2', dependsOn: ['a1'] },
    { id: 'b1', task: 'B dalı 1' },
    { id: 'b2', task: 'B dalı 2', dependsOn: ['b1'] },
  ]);
  let active = 0;
  let maxActive = 0;
  let finished = 0;
  let barrierAt = null;
  let release = () => {};
  const barrier = new Promise((resolve) => { release = resolve; });
  const started = [];
  const execute = async (node) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    started.push(node.id);
    // Bariyer ANI: ikinci düğüm girdiğinde henüz hiçbir düğüm bitmemiş
    // olmalı; bu, eşzamanlılığın varsayım değil GÖZLEM olduğunu kanıtlar.
    if (active === 2 && !barrierAt) barrierAt = { ids: started.slice(), finished };
    if (active >= 2) release();
    if (started.length <= 2) await barrier;
    active -= 1;
    finished += 1;
  };
  const res = await R.run(plan, { maxParallel: 2, execute });
  const observed = `başlangıç=${idsOf(started)} · maxActive=${maxActive} · bariyerde biten=${barrierAt ? barrierAt.finished : 'yok'}`;
  scenario('a', 'iki bağımsız dal eşzamanlı (maxActive=2, bariyerde biten=0)',
    observed,
    res.ok === true && maxActive === 2 && !!barrierAt && barrierAt.finished === 0
      && started.slice(0, 2).join(',') === 'a1,b1');
  check('(a) iki dalın ilk düğümleri bariyerde buluştu', JSON.stringify(barrierAt && barrierAt.ids) === JSON.stringify(['a1', 'b1']));
  check('(a) dört düğüm de tamamlandı', res.ok && res.counts.completed === 4, J(res.counts));
  check('(a) sonuç sırası deterministik', idsOf(res.order) === 'a1,a2,b1,b2', idsOf(res.order));
}

// ── (b) döngü reddi ve döngü yolu ──────────────────────────────────────────
{
  const plan = P([
    { id: 'a', dependsOn: ['b'] },
    { id: 'b', dependsOn: ['c'] },
    { id: 'c', dependsOn: ['a'] },
  ]);
  const v = G.validate(plan);
  const cycleText = v.ok ? '' : (v.error.cycle || []).join(' -> ');
  let executed = 0;
  const res = await R.run(plan, { execute: async () => { executed += 1; } });
  const observed = v.ok
    ? 'kabul edildi'
    : `${v.error.code} · ${cycleText} · koşucu ${executed} kez çağırdı`;
  scenario('b', 'PLAN_CYCLE + a -> b -> c -> a + yürütücü çağrılmadı',
    observed,
    !v.ok && v.error.code === G.ERROR_CODES.CYCLE
      && cycleText === 'a -> b -> c -> a'
      && v.error.message.includes('a -> b -> c -> a')
      && !res.ok && res.error && res.error.code === G.ERROR_CODES.CYCLE
      && executed === 0 && res.events.length === 0);
  check('(b) döngü yolu hata nesnesinde', !v.ok && J(v.error.cycle) === J(['a', 'b', 'c', 'a']));
  check('(b) koşucu döngülü planda hiçbir düğüm başlatmadı', executed === 0 && starts(res).length === 0);
}

// ── (c) şema doğrulama ──────────────────────────────────────────────────────
{
  const unknown = G.validate(P([{ id: 'a', dependsOn: ['z'] }]));
  const dup = G.validate(P([{ id: 'a' }, { id: 'a' }]));
  const self = G.validate(P([{ id: 'a', dependsOn: ['a'] }]));
  const badScopes = [
    ['metin', 'src'],
    ['mutlak', ['/etc/x']],
    ['sürücü', ['C:\\x']],
    ['kaçış', ['src/../x']],
    ['boş', ['']],
    ['sayı', [42]],
    ['joker', ['src/*']],
  ].map(([name, value]) => {
    const v = G.validate(P([{ id: 'a', writeScope: value }]));
    return { name, code: v.ok ? 'KABUL' : v.error.code };
  });
  const badScopesOk = badScopes.every((x) => x.code === G.ERROR_CODES.BAD_WRITE_SCOPE);
  const observed = [
    `unknown=${unknown.ok ? 'KABUL' : unknown.error.code}`,
    `dup=${dup.ok ? 'KABUL' : dup.error.code}`,
    `self=${self.ok ? 'KABUL' : self.error.code}`,
    `writeScope=${badScopes.map((x) => `${x.name}:${x.code}`).join(',')}`,
  ].join(' · ');
  scenario('c', 'PLAN_UNKNOWN_DEP · PLAN_DUPLICATE_ID · PLAN_SELF_DEP · tüm writeScope PLAN_BAD_WRITE_SCOPE',
    observed,
    !unknown.ok && unknown.error.code === G.ERROR_CODES.UNKNOWN_DEP
      && !dup.ok && dup.error.code === G.ERROR_CODES.DUPLICATE_ID
      && !self.ok && self.error.code === G.ERROR_CODES.SELF_DEP
      && badScopesOk);
  check('(c) bilinmeyen bağımlılık düğümü adlandırır',
    !unknown.ok && unknown.error.nodeId === 'a' && unknown.error.dependencyId === 'z');
  check('(c) çift bağımlılık tekilleşir (normalizasyon)',
    (() => {
      const v = G.validate(P([{ id: 'a', dependsOn: ['b', 'b'] }, { id: 'b' }]));
      return v.ok && J(v.plan.nodes[0].dependsOn) === J(['b']);
    })());
  check('(c) geçerli writeScope normalize edilir',
    (() => {
      const v = G.validate(P([{ id: 'a', writeScope: ['./src\\app.js', 'src/app.js', './src/app.js'] }]));
      return v.ok && J(v.plan.nodes[0].writeScope) === J(['src/app.js']);
    })());
  check('(c) `*` tüm çalışma alanı olarak kabul edilir',
    (() => {
      const v = G.validate(P([{ id: 'a', writeScope: ['*'] }]));
      return v.ok && v.plan.nodes[0].writeScope[0] === '*';
    })());
  check('(c) kapsam çakışması: aynı dosya/dizin/joker',
    G.scopeOverlap('src/app.js', 'src/app.js') === true
      && G.scopeOverlap('src', 'src/app.js') === true
      && G.scopeOverlap('*', 'x/y.js') === true
      && G.scopeOverlap('src/a.js', 'src/b.js') === false
      && G.scopeOverlap('', 'src/a.js') === false);
  check('(c) validate girdiyi DEĞİŞTİRMEZ', (() => {
    const input = P([{ id: 'b', dependsOn: ['a'] }, { id: 'a' }]);
    const before = J(input);
    G.validate(input);
    return J(input) === before;
  })());
  check('(c) normalizasyon girdi sırasından bağımsız', (() => {
    const one = G.validate(P([{ id: 'b', dependsOn: ['a'] }, { id: 'a', writeScope: ['z', 'y'] }]));
    const two = G.validate(P([{ id: 'a', writeScope: ['y', 'z'] }, { id: 'b', dependsOn: ['a'] }]));
    return one.ok && two.ok && J(one.plan) === J(two.plan);
  })());
}

// ── (d) üst hata → torunlar blocked, bağımsız dal sürer ────────────────────
{
  const plan = P([
    { id: 'p', task: 'üst' },
    { id: 'p1', dependsOn: ['p'] },
    { id: 'p2', dependsOn: ['p1'] },
    { id: 'x', task: 'bağımsız' },
    { id: 'y', dependsOn: ['x'] },
    { id: 'z', dependsOn: ['p', 'x'] }, // birleşme: p başarısızsa x bitse de başlamaz
  ]);
  const started = [];
  let pAttempts = 0;
  const execute = async (node) => {
    started.push(node.id);
    await Promise.resolve();
    if (node.id === 'p') {
      pAttempts += 1;
      throw Object.assign(new Error('üst iş patladı'), { code: 'P_FAIL' });
    }
  };
  const res = await R.run(plan, { execute, maxParallel: 2 });
  const p1 = res.results.p1;
  const p2 = res.results.p2;
  const observed = `başlayan=${idsOf(started)} · p1=${p1.state}/${p1.blockedBy} · p2=${p2.state}/${p2.blockedBy} · z=${res.results.z.state}/${res.results.z.blockedBy} · x=${res.results.x.state} · y=${res.results.y.state}`;
  scenario('d', 'p1,p2,z blocked (p) ve hiç başlamadı; x,y completed',
    observed,
    res.ok === false
      && res.results.p.state === 'failed'
      && p1.state === 'blocked' && p1.blockedBy === 'p'
      && p2.state === 'blocked' && p2.blockedBy === 'p'
      && res.results.z.state === 'blocked' && res.results.z.blockedBy === 'p'
      && res.results.x.state === 'completed' && res.results.y.state === 'completed'
      && !started.includes('p1') && !started.includes('p2') && !started.includes('z')
      && started.includes('x') && started.includes('y'));
  check('(d) engel gerekçesi üst hatayı taşır',
    p1.reason === 'üst iş patladı' && p1.error.code === 'blocked_by_dependency'
      && p1.error.ancestorId === 'p' && p1.error.ancestorState === 'failed',
    J(p1));
  check('(d) engellenen düğümler için node_started YOK',
    !res.events.some((e) => evType(e) === 'node_started'
      && (e.id === 'p1' || e.id === 'p2' || e.id === 'z')));
  check('(d) node_blocked olayları p1,p2,z sırasında',
    idsOf(blocks(res)) === 'p1,p2,z'
      && res.events.filter((e) => evType(e) === 'node_blocked').every((e) => e.blockedBy === 'p'));
  check('(d) başarısız düğüm bir kez koştu', pAttempts === 1);
  check('(d) koşu sonucu failure', res.outcome === TS.OUTCOMES.FAILURE, String(res.outcome));
}

// ── (e) abort: yeni başlangıç yok, in-flight raporlanır ─────────────────────
{
  const plan = P([
    { id: 'a' },
    { id: 'b', dependsOn: ['a'] },
    { id: 'c' },
  ]);
  const ac = new AbortController();
  const started = [];
  let sameSignal = true;
  const execute = (node, ctx) => {
    started.push(node.id);
    if (ctx.signal !== ac.signal) sameSignal = false;
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('durduruldu'), { name: 'AbortError', code: 'ABORT_ERR' }));
      if (ctx.signal.aborted) { onAbort(); return; }
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      if (node.id === 'a') setTimeout(() => ac.abort(), 0);
    });
  };
  const res = await R.run(plan, { execute, maxParallel: 2, signal: ac.signal });
  const observed = `başlayan=${idsOf(started)} · inFlight=${idsOf(res.inFlight)} · notStarted=${idsOf(res.notStarted)} · a=${res.results.a.state} · b=${res.results.b.state} · c=${res.results.c.state}`;
  scenario('e', 'başlayan=a,c · inFlight=a,c · notStarted=b · üçü cancelled',
    observed,
    res.aborted === true
      && idsOf(started) === 'a,c'
      && idsOf(res.inFlight) === 'a,c'
      && idsOf(res.notStarted) === 'b'
      && res.results.a.state === 'cancelled'
      && res.results.b.state === 'cancelled'
      && res.results.c.state === 'cancelled'
      && res.ok === false);
  check('(e) uçuştaki yürütücüler AYNI sinyali aldı', sameSignal === true);
  check('(e) hiç başlamayan düğüm run_aborted taşır',
    res.results.b.error && res.results.b.error.code === 'run_aborted',
    J(res.results.b));
  check('(e) abort sonrası node_started olayı yok',
    idsOf(starts(res)) === 'a,c'
      && !res.events.some((e, i) => evType(e) === 'node_started'
        && i > res.events.findIndex((x) => x.type === 'node_finished' && x.id === 'a')));
  check('(e) run_finished in-flight/not-started anlık görüntüsünü taşır',
    (() => {
      const fin = res.events.find((e) => evType(e) === 'run_finished');
      return !!fin && fin.aborted === true && idsOf(fin.inFlight) === 'a,c' && idsOf(fin.notStarted) === 'b';
    })());
  check('(e) koşu sonucu cancelled', res.outcome === TS.OUTCOMES.CANCELLED, String(res.outcome));

  // Sinyal koşudan ÖNCE aborted: hiçbir yürütücü çağrılmaz.
  const pre = new AbortController();
  pre.abort();
  let calls = 0;
  const preRes = await R.run(plan, { execute: () => { calls += 1; }, signal: pre.signal });
  check('(e) önceden aborted sinyalde yürütücü çağrılmadı', calls === 0 && starts(preRes).length === 0);
  check('(e) önceden aborted sinyalde tüm düğümler cancelled',
    preRes.aborted === true && idsOf(preRes.notStarted) === 'a,b,c'
      && ['a', 'b', 'c'].every((id) => preRes.results[id].state === 'cancelled'));
}

// ── (f) maxParallel tavanı ─────────────────────────────────────────────────
{
  const plan = P(['n1', 'n2', 'n3', 'n4', 'n5'].map((id) => ({ id })));
  let active = 0;
  let maxActive = 0;
  const started = [];
  const res = await R.run(plan, {
    maxParallel: 2,
    execute: async (node) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push(node.id);
      await delay(2);
      active -= 1;
    },
  });
  scenario('f', 'gözlenen eşzamanlılık = 2, beşi de tamam',
    `maxActive=${maxActive} · başlayan=${idsOf(started)}`,
    maxActive === 2 && res.ok && res.counts.completed === 5 && idsOf(started) === 'n1,n2,n3,n4,n5');
  check('(f) eşzamanlılık tavanı AŞILMADI', maxActive <= 2, String(maxActive));

  // Varsayılan tavan 3: altı bağımsız düğümde gözlenen eşzamanlılık 3 olmalı.
  let dActive = 0;
  let dMax = 0;
  const dRes = await R.run(
    P(['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map((id) => ({ id }))),
    {
      execute: async () => {
        dActive += 1;
        dMax = Math.max(dMax, dActive);
        await delay(1);
        dActive -= 1;
      },
    },
  );
  check('(f) varsayılan maxParallel=3 gözlendi', dMax === 3 && dRes.counts.completed === 6, `max=${dMax}`);
  check('(f) normalizeMaxParallel sınırları', R.normalizeMaxParallel(undefined) === 3
    && R.normalizeMaxParallel(0) === 1 && R.normalizeMaxParallel(999) === 64);
}

// ── (g) yazma kapsamı çakışması serileşir ─────────────────────────────────
{
  const plan = P([
    { id: 'a', writeScope: ['src/app.js'] },
    { id: 'b', writeScope: ['src/app.js'] },
    { id: 'c', writeScope: ['src/other.js'] },
  ]);
  const seq = [];
  const spans = {};
  let active = 0;
  let maxActive = 0;
  const execute = async (node) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    spans[node.id] = { start: seq.length, end: -1 };
    seq.push('+' + node.id);
    await delay(5);
    seq.push('-' + node.id);
    spans[node.id].end = seq.length - 1; // '-id' olayının indeksi
    active -= 1;
  };
  const res = await R.run(plan, { execute, maxParallel: 3 });
  const bStart = res.events.find((e) => evType(e) === 'node_started' && e.id === 'b');
  const observed = `sıra=${idsOf(seq)} · maxActive=${maxActive} · b.wait=${res.results.b.waitReason || '-'} · b.waitedFor=${idsOf(res.results.b.waitedFor || [])}`;
  scenario('g', 'a ve c paralel; b a bitmeden başlamaz; b.wait=write_scope_overlap',
    observed,
    res.ok === true
      && maxActive === 2
      && spans.a.start < spans.c.end && spans.c.start < spans.a.end
      && spans.b.start > spans.a.end
      && res.results.b.waitReason === 'write_scope_overlap'
      && idsOf(res.results.b.waitedFor) === 'a'
      && !!bStart && bStart.waitReason === 'write_scope_overlap');
  check('(g) çakışan çift id sırasıyla başladı (a önce)', spans.a.start < spans.b.start);
  check('(g) çakışmayan düğüm a ile eşzamanlıydı', spans.c.start < spans.a.end && spans.a.start < spans.c.end);
  check('(g) b a bitmeden BAŞLAMADI', spans.b.start > spans.a.end);
  check('(g) b için node_started bekleme nedenini kaydetti',
    !!bStart && idsOf(bStart.waitedFor) === 'a' && bStart.waitReason === 'write_scope_overlap');

  // Dizin kapsama: `src` ⊇ `src/app.js` → ikinci düğüm bekler.
  const nested = P([
    { id: 'd', writeScope: ['src'] },
    { id: 'e', writeScope: ['src/app.js'] },
  ]);
  let nActive = 0;
  let nMax = 0;
  const nRes = await R.run(nested, {
    maxParallel: 2,
    execute: async () => {
      nActive += 1;
      nMax = Math.max(nMax, nActive);
      await delay(3);
      nActive -= 1;
    },
  });
  check('(g) dizin kapsama çakışması da serileşti', nMax === 1 && nRes.ok
    && nRes.results.e.waitReason === 'write_scope_overlap', `max=${nMax}`);
}

// ── (h) deterministik olaylar/sıra/sonuç ───────────────────────────────────
{
  const nodes = [
    { id: 'a1' },
    { id: 'a2', dependsOn: ['a1'] },
    { id: 'b1' },
    { id: 'b2', dependsOn: ['b1'] },
    { id: 'c1', dependsOn: ['a2', 'b2'] },
  ];
  const plan = P(nodes);
  const once = () => R.run(plan, {
    maxParallel: 2,
    execute: async () => { await Promise.resolve(); },
  });
  const r1 = await once();
  const r2 = await once();
  const observed = `olaylar=${r1.events.length} · eşit=${J(r1.events) === J(r2.events)} · sıra=${idsOf(r1.order)}`;
  scenario('h', 'iki koşu birebir aynı olay/sıra/sonuç',
    observed,
    r1.ok && r2.ok && J(r1.events) === J(r2.events)
      && J(r1.results) === J(r2.results) && J(r1.order) === J(r2.order));
  check('(h) olay dizisi iki koşuda aynı', J(r1.events) === J(r2.events));
  check('(h) toplam sıra deterministik', idsOf(r1.order) === 'a1,a2,b1,b2,c1', idsOf(r1.order));
  check('(h) girdi sırası toplam sırayı değiştirmez', (() => {
    const shuffled = P(nodes.slice().reverse().map((n) => ({
      ...n,
      dependsOn: Array.isArray(n.dependsOn) ? n.dependsOn.slice().reverse() : n.dependsOn,
    })));
    return idsOf(G.order(shuffled)) === idsOf(G.order(plan))
      && J(G.validate(shuffled).plan) === J(G.validate(plan).plan);
  })());
  check('(h) ready/descendants/blockedBy deterministik', (() => {
    const ready0 = G.ready(plan, []);
    const ready1 = G.ready(plan, ['a1', 'b1']);
    const desc = G.descendants(plan, 'a1');
    const blocked = G.blockedBy(plan);
    return idsOf(ready0) === 'a1,b1'
      && idsOf(ready1) === 'a2,b2'
      && idsOf(desc) === 'a2,c1'
      && J(blocked) === J({ a1: [], a2: ['a1'], b1: [], b2: ['b1'], c1: ['a1', 'a2', 'b1', 'b2'] });
  })(), J(G.blockedBy(plan)));
}

// ── (i) boş / tek düğüm / yürütücü kapısı ─────────────────────────────────
{
  const empty = G.validate(P([]));
  const nullPlan = G.validate(null);
  const badShape = G.validate({ nodes: 'x' });
  const one = P([{ id: 'n1', task: 'tek iş' }]);
  const vOne = G.validate(one);
  const res = await R.run(one, { execute: async () => {} });
  const failRes = await R.run(one, { execute: async () => { throw Object.assign(new Error('patladı'), { code: 'N1' }); } });
  let missingCalls = 0;
  const missing = await R.run(one, { execute: undefined });
  const invalidRan = await R.run(P([{ id: 'x', dependsOn: ['y'] }]), { execute: () => { missingCalls += 1; } });
  const oneTypes = res.events.map((e) => e.type).join(',');
  scenario('i', 'boş plan PLAN_EMPTY; tek düğüm completed; hata failed; yürütücüsüz PLAN_EXECUTOR_MISSING',
    `empty=${empty.ok ? 'KABUL' : empty.error.code} · one=${res.results.n1.state} · fail=${failRes.results.n1.state}/${failRes.results.n1.error.code} · missing=${missing.error.code}`,
    !empty.ok && empty.error.code === G.ERROR_CODES.EMPTY
      && !nullPlan.ok && !badShape.ok
      && vOne.ok && idsOf(G.order(one)) === 'n1'
      && res.ok && res.results.n1.state === 'completed'
      && oneTypes === 'node_started,node_finished,run_finished'
      && !failRes.ok && failRes.results.n1.state === 'failed'
      && missing.error && missing.error.code === 'PLAN_EXECUTOR_MISSING'
      && !invalidRan.ok && missingCalls === 0);
  check('(i) boş plan reddi kodu', empty.error.code === G.ERROR_CODES.EMPTY);
  check('(i) nesne olmayan/eksik nodes reddi', !nullPlan.ok && nullPlan.error.code === G.ERROR_CODES.INVALID
    && !badShape.ok && badShape.error.code === G.ERROR_CODES.INVALID);
  check('(i) tek düğüm olay dizisi', oneTypes === 'node_started,node_finished,run_finished', oneTypes);
  check('(i) tek düğüm hatası failed', !failRes.ok && failRes.results.n1.error.code === 'N1');
  check('(i) geçersiz planda yürütücü çağrılmadı', missingCalls === 0 && invalidRan.events.length === 0);
}

// ── yürütücü sözleşmesi ekleri ─────────────────────────────────────────────
{
  const sync = await R.run(P([{ id: 's' }]), { execute: () => { throw new Error('senkron hata'); } });
  check('yürütücü: senkron throw failed', !sync.ok && sync.results.s.state === 'failed'
    && sync.results.s.error.message === 'senkron hata');
  const returned = await R.run(P([{ id: 'r' }]), {
    execute: async () => ({ ok: false, error: { code: 'R_FAIL', message: 'dönüş hatası' } }),
  });
  check('yürütücü: çözülen {ok:false} failed', !returned.ok && returned.results.r.state === 'failed'
    && returned.results.r.error.code === 'R_FAIL');
  const stopPlan = P([{ id: 's1' }, { id: 's2', dependsOn: ['s1'] }]);
  const stop = await R.run(stopPlan, {
    execute: async (node) => {
      if (node.id === 's1') throw Object.assign(new Error('dur'), { stop: true, code: 'STOP' });
    },
  });
  check('yürütücü: STOP cancelled ve torunu blocked',
    stop.results.s1.state === 'cancelled' && stop.results.s2.state === 'blocked'
      && stop.results.s2.blockedBy === 's1', J(stop.results));
}

// ── özet ───────────────────────────────────────────────────────────────────
const total = pass + fails.length;
const ms = Date.now() - startedAt;
console.log('');
console.log('SENARYO TABLOSU (senaryo → beklenen → gözlenen)');
for (const row of scenarios) {
  console.log(`${row.ok ? 'PASS' : 'FAIL'} (${row.id}) ${row.expected} → ${row.observed}`);
}
console.log('');
if (fails.length) {
  console.log(`=== plangraph-check === ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== plangraph-check === ${pass}/${total} geçti === (${ms} ms)`);
