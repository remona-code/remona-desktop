#!/usr/bin/env node
// D02 KAPISI — yazma çakışmasını önden bulma + pano sahipliği tazeleme.
// Electron'suz, ağsız, canlı sağlayıcısız; gerçek depo yalnız geçici çalışma
// alanında providers/team-board.js ile kurulur.
//
// NE ÖLÇER (kabul ölçütü: "Aynı dosya, taşınan dosya ve ortak şema kullanan
// işler seri kuyruğa düşer. Pano sahipliği yenilenir."):
//   1. aynı dosya/dizin/glob → same_file; gözlenen serileştirme,
//   2. taşınan dosya: yama delete+add aynı içerik özeti, açık moves,
//      silme+yazma → moved_file; gözlenen serileştirme,
//   3. kilit dosyası / göç-şema / açık sharedSchema → shared_schema; seri,
//   4. ayrık dosyalar → paralel; GÖZLENEN eşzamanlılık (bariyer, maxActive),
//   5. gerçek değişiklik: yürütücü `changedFiles` döndürünce geç kalan düğüm
//      seri kuyruğa düşer (waitReason/waitedFor/node_serialized),
//   6. bilinmeyen kapsam (`**`, mutlak, `..`, bozuk glob) → çakışma,
//   7. pano sahipliği: claim → revizyon artar; release+claim → artar; eski
//      revizyon CAS ile reddedilir ve koşu `board_ownership_stale` raporlar,
//   8. determinizm: iki matris/iki koşu birebir aynı.
//
// Kullanım: node tools/writeconflicts-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const W = require(path.join(appDir, 'providers', 'write-conflicts.js'));
const R = require(path.join(appDir, 'providers', 'plan-runner.js'));
const TB = require(path.join(appDir, 'providers', 'team-board.js'));
const TS = require(path.join(appDir, 'shared', 'task-state.js'));

const startedAt = Date.now();
const results = [];
const scenarios = [];
const check = (name, ok, detail) => {
  const pass = !!ok;
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  return pass;
};
const scenario = (id, expected, observed, ok) => {
  scenarios.push({ id, expected, observed, ok: !!ok });
  check(`senaryo ${id}`, ok, `beklenen=${expected} · gözlenen=${observed}`);
};
const J = (v) => JSON.stringify(v);
const P = (nodes) => ({ nodes });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const includes = (list, value) => Array.isArray(list) && list.includes(value);

// Görev tanımı gereği geçici alan: $TEMP/remona-plan-D02/run-XXXX.
const scratchBase = path.join(os.tmpdir(), 'remona-plan-D02');
fs.mkdirSync(scratchBase, { recursive: true });
const TMP = fs.mkdtempSync(path.join(scratchBase, 'run-'));

// ── 1. motor: yol, glob, aynı dosya ────────────────────────────────────────
{
  const same = W.conflicts({ id: 'a', paths: ['src/app.js'] }, { id: 'b', paths: ['src/app.js'] });
  check('motor: aynı dosya → same_file', J(same) === J(['same_file']), J(same));
  check('motor: dizin kapsama (`src` ⊇ `src/app.js`)',
    J(W.conflicts({ paths: ['src'] }, { paths: ['src/app.js'] })) === J(['same_file']));
  check('motor: glob kesişimi (`src/*.js` ↔ `src/app.js`)',
    J(W.conflicts({ paths: ['src/*.js'] }, { paths: ['src/app.js'] })) === J(['same_file']));
  check('motor: `**` çok segment eşler',
    J(W.conflicts({ paths: ['src/**'] }, { paths: ['src/a/b.js'] })) === J(['same_file']));
  check('motor: ayrık glob (`*.js` ↔ `*.ts`)',
    J(W.conflicts({ paths: ['src/*.js'] }, { paths: ['src/*.ts'] })) === J([]));
  check('motor: ayrık dizin (`src/**` ↔ `lib/**`)',
    J(W.conflicts({ paths: ['src/**'] }, { paths: ['lib/**'] })) === J([]));
  check('motor: büyük/küçük harf duyarsız',
    J(W.conflicts({ paths: ['Src/App.js'] }, { paths: ['src/app.js'] })) === J(['same_file']));
  check('motor: salt okuma hiçbir şeyle çakışmaz',
    J(W.conflicts({ paths: [] }, { paths: ['src/app.js'] })) === J([]));
  check('motor: nedenler alfabetik ve tekrarsız',
    J(W.conflicts({ paths: ['dist/app.js'] }, { paths: ['dist/app.js'] })) === J(['generated', 'same_file']));
  check('motor: `./` ve ters eğik normalize edilir',
    W.normalizePath('./src\\app.js').path === 'src/app.js'
      && J(W.conflicts({ paths: ['./src\\app.js'] }, { paths: ['src/app.js'] })) === J(['same_file']));
}

// ── 2. bilinmeyen / global kapsam → çakışma (muhafazakâr) ──────────────────
{
  const unknowns = ['**', '*', 'C:/ws/a.js', '/etc/x', '\\\\server\\share\\x', '../x', 'src/[abc', 'src/{a,b}.js'];
  const observed = unknowns.map((p) => `${p}:${W.conflicts({ paths: [p] }, { paths: ['src/a.js'] }).join('+') || '-'}`);
  check('bilinmeyen: `**`, mutlak, `..`, bozuk glob → same_file',
    unknowns.every((p) => J(W.conflicts({ paths: [p] }, { paths: ['src/a.js'] })) === J(['same_file'])),
    observed.join(' · '));
  check('bilinmeyen: salt okumayla çakışmaz',
    J(W.conflicts({ paths: ['**'] }, { paths: [] })) === J([]));
  const m = W.conflictMatrix([{ id: 'u', writeScope: [] }, { id: 'v', writeScope: ['src/a.js'] }],
    { changesById: { u: [{ kind: 'write', path: '**' }] } });
  check('bilinmeyen: matriste çift aynı dosya',
    m.pairs.length === 1 && J(m.pairs[0].reasons) === J(['same_file']) && J(m.groups) === J([['u', 'v']]),
    J(m));
}

// ── 3. taşınan dosya ────────────────────────────────────────────────────────
const OLD_CONTENT = 'eski içerik\nikinci satır\nüçüncü';
const MOVE_PATCH = '*** Begin Patch\n*** Delete File: src/old.js\n*** Add File: src/new.js\n'
  + '+eski içerik\n+ikinci satır\n+üçüncü\n*** End Patch';
const moveChanges = W.changesFromPatchText(MOVE_PATCH, {
  hashes: { 'src/old.js': W.hashText(OLD_CONTENT) },
});
const moveDesc = W.normalizeDescriptor({ changes: moveChanges });
{
  check('taşıma: delete+add aynı içerik özeti taşımayı türetir',
    moveDesc.moves.length === 1 && moveDesc.moves[0].from === 'src/old.js'
      && moveDesc.moves[0].to === 'src/new.js' && moveDesc.moves[0].derived === 'content_hash',
    J(moveDesc.moves));
  check('taşıma: hedefe yazanla moved_file (+ hedef aynı dosya)',
    J(W.conflicts(moveDesc, { id: 'b', paths: ['src/new.js'] })) === J(['moved_file', 'same_file']),
    J(W.conflicts(moveDesc, { id: 'b', paths: ['src/new.js'] })));
  check('taşıma: kaynağa yazanla moved_file',
    J(W.conflicts(moveDesc, { id: 'b', paths: ['src/old.js'] })) === J(['moved_file']));
  const otherHash = W.normalizeDescriptor({
    changes: W.changesFromPatchText(MOVE_PATCH, { hashes: { 'src/old.js': W.hashText('başka') } }),
  });
  check('taşıma: farklı içerik özeti taşıma SAYILMAZ',
    otherHash.moves.length === 0
      && !includes(W.conflicts(otherHash, { id: 'b', paths: ['src/new.js'] }), 'moved_file'),
    J(otherHash.moves));
  check('taşıma: farklı özette silme+yazma yine moved_file',
    J(W.conflicts(otherHash, { id: 'b', paths: ['src/old.js'] })) === J(['moved_file']));
  check('taşıma: açık `moves` hedefe yazanla moved_file',
    includes(W.conflicts({ paths: [], moves: [{ from: 'src/a.js', to: 'src/b.js' }] },
      { paths: ['src/b.js'] }), 'moved_file'));
  check('taşıma: saf silme + aynı yolu yazan → moved_file',
    J(W.conflicts({ paths: [], deletes: ['src/x.js'] }, { paths: ['src/x.js'] })) === J(['moved_file']));
  check('taşıma: iki saf silme same_file (moved_file değil)',
    J(W.conflicts({ paths: [], deletes: ['src/x.js'] }, { paths: [], deletes: ['src/x.js'] }))
      === J(['same_file']));
}

// ── 3b. defter (run-events) çağrılarından türetme ─────────────────────────
{
  const calls = [
    { name: 'write_file', status: 'ok', args: { path: 'src/a.js', content: 'abc' } },
    { name: 'edit_file', status: 'ok', args: JSON.stringify({ path: 'src/b.js' }) },
    { name: 'patch', status: 'ok', args: { patch_text: MOVE_PATCH } },
    { name: 'edit_file', status: 'err', args: { path: 'src/hatali.js' } },
  ];
  const derived = W.changesFromCalls(calls, { hashes: { 'src/old.js': W.hashText(OLD_CONTENT) } });
  const kinds = derived.map((c) => `${c.kind}:${c.path || c.from + '>' + c.to}`).sort();
  check('defter: write_file/edit_file/patch değişiklikleri türetilir, hatalı çağrı atlanır',
    includes(kinds, 'write:src/a.js') && includes(kinds, 'edit:src/b.js')
      && includes(kinds, 'delete:src/old.js') && includes(kinds, 'add:src/new.js')
      && !kinds.some((k) => k.includes('hatali')), kinds.join(' · '));
  const files = W.changedFilesFromCalls(calls, { hashes: { 'src/old.js': W.hashText(OLD_CONTENT) } });
  check('defter: changedFilesFromCalls taşıma uçlarını içerir',
    J(files) === J(['src/a.js', 'src/b.js', 'src/new.js', 'src/old.js']), J(files));
  const ledgerCalls = {
    a1: [{ name: 'write_file', status: 'ok', args: { path: 'src/shared.js', content: 'x' } }],
  };
  const plan = P([
    { id: 'a1', writeScope: ['src/a.js'] },
    { id: 'z1', writeScope: ['src/shared.js'] },
  ]);
  const res = await R.run(plan, {
    maxParallel: 1,
    actualChanges: (node) => W.changesFromCalls(ledgerCalls[node.id] || []),
    execute: async () => ({ ok: true }),
  });
  check('defter: actualChanges(defter) gerçek çakışmayı seri kuyruğa yazar',
    res.ok === true && J(res.results.z1.waitedFor) === J(['a1'])
      && res.results.z1.waitReason === 'write_conflict'
      && res.conflicts.some((c) => c.a === 'a1' && c.b === 'z1' && c.source === 'actual_changes'),
    J(res.results.z1));
}

// ── 4. ortak şema / kilit dosyası ──────────────────────────────────────────
{
  check('şema: aynı kilit dosyası same_file + shared_schema',
    J(W.conflicts({ paths: ['package-lock.json'] }, { paths: ['package-lock.json'] }))
      === J(['same_file', 'shared_schema']));
  check('şema: farklı kilit dosyaları shared_schema',
    J(W.conflicts({ paths: ['package-lock.json'] }, { paths: ['pnpm-lock.yaml'] }))
      === J(['shared_schema']));
  check('şema: farklı göç dosyaları shared_schema',
    J(W.conflicts({ paths: ['migrations/001.sql'] }, { paths: ['migrations/002.sql'] }))
      === J(['shared_schema']));
  check('şema: schema dizini ↔ migrations shared_schema',
    J(W.conflicts({ paths: ['db/schema/users.sql'] }, { paths: ['migrations/001.sql'] }))
      === J(['shared_schema']));
  check('şema: `*.schema.*` shared_schema',
    J(W.conflicts({ paths: ['user.schema.json'] }, { paths: ['order.schema.yaml'] }))
      === J(['shared_schema']));
  check('şema: kilit dosyası ↔ kaynak dosya çakışmaz',
    J(W.conflicts({ paths: ['package-lock.json'] }, { paths: ['src/app.js'] })) === J([]));
  check('şema: açık sharedSchema globu (aynı glob)',
    J(W.conflicts(
      { paths: ['schemas/a.json'], sharedSchema: ['schemas/*.json'] },
      { paths: ['schemas/b.json'], sharedSchema: ['schemas/*.json'] },
    )) === J(['shared_schema']));
  check('şema: iki açık glob yalnız bildirimle de çakışır',
    J(W.conflicts(
      { sharedSchema: ['schemas/*.json'] },
      { sharedSchema: ['schemas/*.json'] },
    )) === J(['shared_schema']));
  check('şema: açık glob karşı tarafın yolunu kapsar',
    J(W.conflicts(
      { paths: ['src/a.js'], sharedSchema: ['schemas/*.json'] },
      { paths: ['schemas/user.json'] },
    )) === J(['shared_schema']));
  check('şema: ilgisiz açık globlar çakışmaz',
    J(W.conflicts(
      { paths: ['schemas/a.json'], sharedSchema: ['schemas/*.json'] },
      { paths: ['sql/a.sql'], sharedSchema: ['sql/*.sql'] },
    )) === J([]));
}

// ── 5. üretilen kod ────────────────────────────────────────────────────────
{
  check('üretilen: dist içinde farklı dosyalar generated',
    J(W.conflicts({ paths: ['dist/a.js'] }, { paths: ['dist/b.js'] })) === J(['generated']));
  check('üretilen: farklı üretilen dizinler generated',
    J(W.conflicts({ paths: ['dist/a.js'] }, { paths: ['out/b.js'] })) === J(['generated']));
  check('üretilen: `*.min.*` generated',
    J(W.conflicts({ paths: ['app.min.js'] }, { paths: ['vendor.min.css'] })) === J(['generated']));
  check('üretilen: dist ↔ src generated DEĞİL',
    J(W.conflicts({ paths: ['dist/a.js'] }, { paths: ['src/a.js'] })) === J([]));
}

// ── 6. matris: çiftler, gruplar, determinizm ───────────────────────────────
{
  const nodes = [
    { id: 'b', writeScope: ['src/app.js'] },
    { id: 'a', writeScope: ['src/app.js'] },
    { id: 'c', writeScope: ['src/app.js'] },
    { id: 'd', writeScope: ['src/other.js'] },
  ];
  const before = J(nodes);
  const m = W.conflictMatrix(nodes);
  const m2 = W.conflictMatrix(nodes.slice().reverse());
  check('matris: üç çift, tek grup, id sıralı',
    m.pairs.length === 3 && m.groupCount === 1 && J(m.groups) === J([['a', 'b', 'c']])
      && J(m.order) === J(['a', 'b', 'c', 'd'])
      && m.pairs.every((p) => J(p.reasons) === J(['same_file'])),
    J(m));
  check('matris: girdi sırası sonucu değiştirmez', J(m) === J(m2));
  check('matris: girdi DEĞİŞTİRİLMEZ', J(nodes) === before);
  const withChanges = W.conflictMatrix(
    [{ id: 'x', writeScope: ['src/x.js'] }, { id: 'y', writeScope: ['src/y.js'] }],
    { changesById: { x: [{ kind: 'write', path: 'src/y.js' }] } },
  );
  check('matris: changesById bilinen değişikliği ekler',
    withChanges.pairs.length === 1 && J(withChanges.pairs[0].reasons) === J(['same_file']),
    J(withChanges));
}

// ── 7. yürütücü: bildirilen çakışma serileşir, ayrık iş paralel ────────────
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
  const res = await R.run(plan, {
    maxParallel: 3,
    execute: async (node) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      spans[node.id] = { start: seq.length, end: -1 };
      seq.push('+' + node.id);
      await delay(5);
      seq.push('-' + node.id);
      spans[node.id].end = seq.length - 1;
      active -= 1;
    },
  });
  const bStart = res.events.find((e) => e.type === 'node_started' && e.id === 'b');
  scenario('same_file', 'a-b seri; c a ile paralel; b.wait=write_scope_overlap',
    `sıra=${seq.join(',')} · maxActive=${maxActive} · b.wait=${res.results.b.waitReason || '-'}/${(res.results.b.waitReasons || []).join('+')}`,
    res.ok === true && maxActive >= 2 && spans.b.start > spans.a.end
      && spans.c.start < spans.a.end && spans.a.start < spans.c.end
      && res.results.b.waitReason === 'write_scope_overlap'
      && J(res.results.b.waitedFor) === J(['a'])
      && !!bStart && bStart.waitReason === 'write_scope_overlap');
  check('yürütücü: b a bitmeden BAŞLAMADI', spans.b.start > spans.a.end);
  check('yürütücü: c (ayrık) a ile eşzamanlıydı',
    spans.c.start < spans.a.end && spans.a.start < spans.c.end, `maxActive=${maxActive}`);
  check('yürütücü: b bekleme nedenini taşır',
    J(res.results.b.waitReasons) === J(['same_file']));
  check('yürütücü: a,b,c tamamlandı', res.ok && res.counts.completed === 3);
}

// ── 8. ayrık işler: GÖZLENEN eşzamanlılık (bariyer) ────────────────────────
{
  const plan = P([
    { id: 'p1', writeScope: ['src/a.js'] },
    { id: 'p2', writeScope: ['src/b.js'] },
    { id: 'p3', writeScope: ['src/c.js'] },
  ]);
  let active = 0;
  let maxActive = 0;
  const started = [];
  let release = () => {};
  const barrier = new Promise((resolve) => { release = resolve; });
  const res = await R.run(plan, {
    maxParallel: 3,
    execute: async (node) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push(node.id);
      if (active === 3) release();
      await barrier;
      active -= 1;
    },
  });
  scenario('disjoint', 'üç ayrık iş eşzamanlı (maxActive=3), bekleme yok',
    `başlangıç=${started.join(',')} · maxActive=${maxActive} · bekleme=${res.order.map((id) => res.results[id].waitReason || '-').join(',')}`,
    res.ok === true && maxActive === 3 && J(started) === J(['p1', 'p2', 'p3'])
      && res.order.every((id) => !res.results[id].waitReason));
  check('ayrık: üçü de tamamlandı', res.counts.completed === 3);
}

// ── 9. taşınan dosya: yürütücüde seri ──────────────────────────────────────
{
  const plan = P([
    { id: 'm1', writeScope: ['src/old.js'] },
    { id: 'm2', writeScope: ['src/new.js'] },
  ]);
  const seq = [];
  let active = 0;
  let maxActive = 0;
  const res = await R.run(plan, {
    maxParallel: 2,
    changesById: { m1: { changes: moveChanges } },
    execute: async (node) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      seq.push('+' + node.id);
      await delay(5);
      seq.push('-' + node.id);
      active -= 1;
    },
  });
  scenario('moved_file', 'taşıma bilgisi olan m1, hedefe yazan m2 ile seri',
    `sıra=${seq.join(',')} · maxActive=${maxActive} · m2.wait=${res.results.m2.waitReason || '-'}/${(res.results.m2.waitReasons || []).join('+')}`,
    res.ok === true && maxActive === 1 && seq.join(',') === '+m1,-m1,+m2,-m2'
      && res.results.m2.waitReason === 'write_conflict'
      && includes(res.results.m2.waitReasons, 'moved_file')
      && J(res.results.m2.waitedFor) === J(['m1']));
}

// ── 10. ortak şema: yürütücüde seri ────────────────────────────────────────
{
  const plan = P([
    { id: 's1', writeScope: ['migrations/001.sql'] },
    { id: 's2', writeScope: ['migrations/002.sql'] },
  ]);
  let active = 0;
  let maxActive = 0;
  const res = await R.run(plan, {
    maxParallel: 2,
    execute: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(5);
      active -= 1;
    },
  });
  scenario('shared_schema', 'farklı göç dosyaları seri (maxActive=1)',
    `maxActive=${maxActive} · s2.wait=${res.results.s2.waitReason || '-'}/${(res.results.s2.waitReasons || []).join('+')}`,
    res.ok === true && maxActive === 1
      && res.results.s2.waitReason === 'write_conflict'
      && J(res.results.s2.waitReasons) === J(['shared_schema'])
      && J(res.results.s2.waitedFor) === J(['s1']));
}

// ── 11. bilinmeyen kapsam: yürütücüde seri + matriste çift ─────────────────
{
  const plan = P([
    { id: 'u1', writeScope: [] },
    { id: 'u2', writeScope: ['src/a.js'] },
  ]);
  let active = 0;
  let maxActive = 0;
  const res = await R.run(plan, {
    maxParallel: 2,
    changesById: { u1: [{ kind: 'write', path: '**' }] },
    execute: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(5);
      active -= 1;
    },
  });
  scenario('unknown', '`**` global yazma → seri kuyruk',
    `maxActive=${maxActive} · u2.waitedFor=${(res.results.u2.waitedFor || []).join(',')} · u2.wait=${res.results.u2.waitReason || '-'}`,
    res.ok === true && maxActive === 1 && J(res.results.u2.waitedFor) === J(['u1']));
}

// ── 12. GERÇEK değişiklik: geç kalan düğüm seri kuyruğa düşer ──────────────
{
  const plan = P([
    { id: 'a1', writeScope: ['src/a.js'] },
    { id: 'c1', writeScope: ['src/c.js'] },
    { id: 'z1', writeScope: ['src/shared.js'] },
  ]);
  let releaseC = () => {};
  const cGate = new Promise((resolve) => { releaseC = resolve; });
  const started = [];
  let active = 0;
  let maxActive = 0;
  const res = await R.run(plan, {
    maxParallel: 2,
    execute: async (node) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push(node.id);
      try {
        if (node.id === 'a1') return { ok: true, changedFiles: ['src/shared.js'] };
        if (node.id === 'c1') { await cGate; return { ok: true }; }
        if (node.id === 'z1') { releaseC(); return { ok: true }; }
        return { ok: true };
      } finally {
        active -= 1;
      }
    },
  });
  const idx = (type, id) => res.events.findIndex((e) => e.type === type && e.id === id);
  const aFin = idx('node_finished', 'a1');
  const cStart = idx('node_started', 'c1');
  const cFin = idx('node_finished', 'c1');
  const zStart = idx('node_started', 'z1');
  const serialized = res.events.filter((e) => e.type === 'node_serialized' && e.id === 'z1');
  const observed = `başlangıç=${started.join(',')} · maxActive=${maxActive} · olay(a1↓,c1↑,z1↑,c1↓)=${aFin},${cStart},${zStart},${cFin} · z1.wait=${res.results.z1.waitReason || '-'}/${(res.results.z1.waitReasons || []).join('+')} · conflicts=${J(res.conflicts)}`;
  scenario('actual', 'a1 gerçek değişikliği paylaşılan yolu bildirince z1 seri kuyruğa düşer',
    observed,
    res.ok === true && maxActive === 2 && started.join(',') === 'a1,c1,z1'
      && aFin >= 0 && cStart >= 0 && zStart > aFin && cStart < aFin && zStart < cFin
      && res.results.z1.waitReason === 'write_conflict'
      && J(res.results.z1.waitReasons) === J(['same_file'])
      && J(res.results.z1.waitedFor) === J(['a1'])
      && serialized.length === 1
      && res.conflicts.some((c) => c.a === 'a1' && c.b === 'z1'
        && c.source === 'actual_changes' && J(c.reasons) === J(['same_file'])));
  check('actual: a1 ile c1 paralel kaldı (beyan edilen ayrık işler)',
    cStart < aFin && zStart > aFin, `cStart=${cStart} · aFin=${aFin}`);
  check('actual: z1 c1 ile paralel kaldı',
    zStart < cFin, `zStart=${zStart} · cFin=${cFin}`);
  check('actual: node_serialized olayı nedeni taşır',
    serialized.length === 1 && J(serialized[0].reasons) === J(['same_file'])
      && serialized[0].after === 'a1', J(serialized[0] || {}));
  check('actual: sonuç kaydı bekleme ayrıntısını taşır',
    J(res.results.z1.waitedFor) === J(['a1']) && J(res.results.z1.waitReasons) === J(['same_file']));
}

// ── 13. determinizm: matris + koşu iki kez birebir aynı ────────────────────
{
  const nodes = [
    { id: 'a', writeScope: ['src/a.js'], moves: [{ from: 'src/x.js', to: 'src/y.js' }] },
    { id: 'b', writeScope: ['src/y.js'] },
    { id: 'c', writeScope: ['migrations/1.sql'] },
    { id: 'd', writeScope: ['migrations/2.sql'] },
    { id: 'e', writeScope: ['dist/a.js'] },
    { id: 'f', writeScope: ['dist/b.js'] },
  ];
  const m1 = W.conflictMatrix(nodes);
  const m2 = W.conflictMatrix(nodes.slice().reverse());
  check('determinizm: matris iki koşuda birebir aynı', J(m1) === J(m2), J(m1));
  const runOnce = () => R.run(
    P([{ id: 'a1', writeScope: ['src/a.js'] }, { id: 'z1', writeScope: ['src/shared.js'] }]),
    {
      maxParallel: 1,
      execute: async (node) => (node.id === 'a1'
        ? { ok: true, changedFiles: ['src/shared.js'] }
        : { ok: true }),
    },
  );
  const r1 = await runOnce();
  const r2 = await runOnce();
  check('determinizm: iki koşu aynı olay dizisi',
    J(r1.events) === J(r2.events) && J(r1.results) === J(r2.results),
    `olaylar=${r1.events.length}`);
  check('determinizm: conflicts kaydı aynı', J(r1.conflicts) === J(r2.conflicts));
}

// ── 14. pano sahipliği: gerçek team-board + CAS ────────────────────────────
{
  const ws = fs.mkdtempSync(path.join(TMP, 'ws-'));
  const board = TB.createBoard(ws, { now: () => 1700000000000 });
  const t1 = board.create({ subject: 'D02 pano görevi', writeScopes: ['src/a.js'] }, { by: 'owner' });
  const adapter = R.createBoardOwnershipAdapter(board, { by: 'runner', taskIdOf: () => t1.id });
  const plan = P([{ id: 'n1' }]);

  const run1 = await R.run(plan, { execute: async () => ({ ok: true }), board: adapter });
  const after1 = board.get(t1.id);
  scenario('board_refresh', 'pending → claim; revizyon 1→2; sahip runner',
    `ok=${run1.ok} · board=${J(run1.board)} · görev=${after1.status}/${after1.owner}/rev${after1.revision}`,
    run1.ok === true && !!run1.board && run1.board.ok === true
      && run1.board.refreshed.length === 1
      && run1.board.refreshed[0].taskId === t1.id
      && run1.board.refreshed[0].revision === 2
      && run1.board.refreshed[0].action === 'claim'
      && after1.revision === 2 && after1.status === 'in_progress' && after1.owner === 'runner'
      && run1.events.some((e) => e.type === 'board_ownership_refreshed' && e.revision === 2));

  const run2 = await R.run(plan, { execute: async () => ({ ok: true }), board: adapter });
  const after2 = board.get(t1.id);
  scenario('board_renew', 'in_progress/bizim → release+claim; revizyon 2→4',
    `ok=${run2.ok} · board=${J(run2.board)} · görev=${after2.status}/${after2.owner}/rev${after2.revision}`,
    run2.ok === true && run2.board.refreshed[0].revision === 4
      && run2.board.refreshed[0].action === 'release+claim'
      && after2.revision === 4 && after2.status === 'in_progress' && after2.owner === 'runner');

  // Yarışta başka aktör revizyonu artırırsa adapter'ın CAS'ı düşer; koşu
  // sessiz devam etmez.
  const t2 = board.create({ subject: 'eskimiş revizyon' }, { by: 'owner' });
  let raced = false;
  const racing = {
    get: (id) => board.get(id),
    update: (id, revision, patch, meta) => {
      if (!raced) {
        raced = true;
        const cur = board.get(id);
        board.update(id, cur.revision, { description: 'başka ajan' }, { action: 'edit', by: 'other' });
      }
      return board.update(id, revision, patch, meta);
    },
  };
  const staleAdapter = R.createBoardOwnershipAdapter(racing, { by: 'runner', taskIdOf: () => t2.id });
  const staleRun = await R.run(P([{ id: 'n2' }]), { execute: async () => ({ ok: true }), board: staleAdapter });
  const afterStale = board.get(t2.id);
  const staleEvent = staleRun.events.find((e) => e.type === 'board_ownership_stale');
  scenario('board_stale', 'CAS eskimiş revizyonu reddeder → board_ownership_stale, ok=false',
    `ok=${staleRun.ok}/${staleRun.outcome} · stale=${J(staleRun.board && staleRun.board.stale)} · görev=rev${afterStale.revision}/${afterStale.owner || 'sahipsiz'}`,
    staleRun.ok === false && staleRun.outcome === TS.OUTCOMES.FAILURE
      && staleRun.results.n2.state === 'completed' && staleRun.counts.completed === 1
      && !!staleRun.board && staleRun.board.ok === false && staleRun.board.stale.length === 1
      && staleRun.board.stale[0].code === 'board_ownership_stale'
      && staleRun.board.stale[0].taskId === t2.id
      && staleRun.board.stale[0].expectedRevision === 1
      && !!staleEvent && staleEvent.code === 'board_ownership_stale'
      && afterStale.revision === 2 && afterStale.owner == null);

  // Bağdaştırıcıdan bağımsız: sonuçta stale bildiren sahte pano da raporlanır.
  const fakeStale = {
    refresh: () => ({
      ok: false, code: 'TEAM_TASK_STALE_REVISION', taskId: 'task-9',
      expectedRevision: 3, actualRevision: 4,
    }),
  };
  const fakeRun = await R.run(P([{ id: 'n3' }]), { execute: async () => ({ ok: true }), board: fakeStale });
  check('pano: sahte bağdaştırıcı stale sonucu raporlanır',
    fakeRun.ok === false && fakeRun.board.stale[0].code === 'board_ownership_stale'
      && fakeRun.board.stale[0].sourceCode === 'TEAM_TASK_STALE_REVISION'
      && fakeRun.board.stale[0].expectedRevision === 3
      && fakeRun.board.stale[0].actualRevision === 4, J(fakeRun.board));

  // Tazeleme yalnız TAMAMLANAN düğümde çağrılır.
  let refreshCalls = 0;
  const fakeOk = {
    refresh: () => {
      refreshCalls += 1;
      return { ok: true, taskId: 'task-7', revision: 2, action: 'claim' };
    },
  };
  const failRun = await R.run(P([{ id: 'n4' }]), {
    execute: async () => { throw new Error('iş patladı'); },
    board: fakeOk,
  });
  check('pano: başarısız düğümde tazeleme çağrılmaz',
    refreshCalls === 0 && failRun.ok === false && failRun.board.refreshed.length === 0);

  const noActor = R.createBoardOwnershipAdapter(board, { taskIdOf: () => t2.id });
  const actorRun = await R.run(P([{ id: 'n5' }]), { execute: async () => ({ ok: true }), board: noActor });
  check('pano: aktörsüz bağdaştırıcı açık hata verir',
    actorRun.ok === false && actorRun.board.failed.length === 1
      && actorRun.board.failed[0].code === 'board_ownership_failed'
      && actorRun.board.failed[0].sourceCode === 'board_actor_missing', J(actorRun.board));

  let invalidCalls = 0;
  const invalidRun = await R.run(P([{ id: 'n6' }]), {
    execute: () => { invalidCalls += 1; },
    board: {},
  });
  check('pano: geçersiz bağdaştırıcı PLAN_BOARD_INVALID (sessiz devam yok)',
    !invalidRun.ok && invalidRun.error.code === 'PLAN_BOARD_INVALID' && invalidCalls === 0);
}

// ── özet + temizlik ────────────────────────────────────────────────────────
const total = results.length;
const failed = results.filter((r) => !r.pass).length;
const ms = Date.now() - startedAt;
console.log('');
console.log('SENARYO TABLOSU (senaryo → nedenler → seri/paralel → gözlenen)');
for (const row of scenarios) {
  console.log(`${row.ok ? 'PASS' : 'FAIL'} (${row.id}) ${row.expected} → ${row.observed}`);
}
console.log('');
for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await delay(300); }
}
try { fs.rmdirSync(scratchBase); } catch { /* başka koşular varsa kalsın */ }
console.log(failed === 0
  ? `=== writeconflicts-check === ${total}/${total} geçti === (${ms} ms)`
  : `=== writeconflicts-check === ${total - failed}/${total} geçti — KIRMIZI: ${results.filter((r) => !r.pass).map((r) => r.name).join(' · ')} === (${ms} ms)`);
process.exit(failed === 0 ? 0 : 1);
