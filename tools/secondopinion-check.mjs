#!/usr/bin/env node
// D08 — KOŞULLU İKİNCİ GÖRÜŞ KAPISI (ÇEVRİMDIŞI; canlı model/ağ/Electron YOK).
//
// Plan §11 D08 kabul maddesi:
//   "Yalnız belirsiz veya riskli değişiklikte ve kalan bütçe içinde bağımsız
//    inceleme çalışır. Uyuşmazlık kullanıcıya gider."
//
// KANITLANANLAR:
//   1) TETİKLER: test kanıtı pass değil · critic ok değil · desteklenmeyen
//      iddia · diff satır/dosya eşiği · gizli komşu · yıkıcı kabuk · çalışma
//      alanı dışı kapsam · ana model küçük örneklem/ölçüsüz. Temiz küçük
//      değişiklikte hiçbiri açılmaz ve HİÇ rezervasyon yapılmaz.
//   2) BÜTÇE: en yüksek bedel B03 defterinden ÖNCE rezerve edilir. Kalan
//      yetmezse `budget_insufficient` ve defterde İZ KALMAZ (atomik ret).
//   3) BAĞIMSIZLIK: inceleyici FARKLI sağlayıcı + FARKLI model; D07 `choose`
//      ana sağlayıcı/model ÇIKARILMIŞ havuzla çağrılır. Aday yoksa
//      `no_independent_reviewer`; aynı modelle kendi kendini inceleme YOK.
//   4) UYUŞMAZLIK: farklı/bilinmeyen sonuç `user_decision` üretir; anlaşmada
//      kullanıcı istemi yoktur. Otomatik çözüm yoktur.
//   5) TEK SAYIM: rezervasyon → settle bir kez yazar; ikinci settle
//      `already_settled`; iptal bir kez iade eder; belirsiz iptal rezervasyonu
//      TUTAR (B03 semantiği yeniden kullanılır, ikinci kopya yok).
//
// KULLANIM: node tools/secondopinion-check.mjs
// Çıkış: PASS ise 0, herhangi bir iddia düşerse 1.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const SO = require(path.join(appDir, 'providers', 'second-opinion.js'));
const L = require(path.join(appDir, 'providers', 'spend-ledger.js'));
const R = require(path.join(appDir, 'providers', 'model-router.js'));
const M = require(path.join(appDir, 'providers', 'model-metrics.js'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    console.log('  PASS  ' + label + (detail === undefined ? '' : '  — ' + String(detail)));
    return;
  }
  fail += 1;
  failures.push(label + (detail === undefined ? '' : ' — ' + String(detail)));
  console.log('  FAIL  ' + label + (detail === undefined ? '' : '  — ' + String(detail)));
}
function section(name) {
  console.log('\n— ' + name + ' —');
}
const near = (a, b, eps = 1e-12) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const sameList = (a, b) => Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((v, i) => v === b[i]);
const idsOf = (root) => (L.list(root) || []).map((e) => e.requestId);

// ── fikstür: sentetik D06 ölçümü + sağlayıcılar ────────────────────────────
const FAMILY = 'Hata düzeltme';
let sampleSeq = 0;

function obs(model, opts = {}) {
  const n = opts.n == null ? 30 : opts.n;
  const accepted = opts.accepted == null ? Math.min(n, 24) : opts.accepted;
  const perCall = accepted > 0 ? ((opts.cost == null ? 0.001 : opts.cost) * accepted) / n : 0;
  const out = [];
  for (let i = 0; i < n; i += 1) {
    sampleSeq += 1;
    out.push({
      model,
      provider: opts.provider || 'olcum',
      taskFamily: FAMILY,
      success: i < accepted,
      latencyMs: opts.p95 == null ? 100 : opts.p95,
      costUsd: perCall,
      priced: true,
      dataClassOk: true,
      sampleId: model + '#s' + sampleSeq,
    });
  }
  return out;
}

function provider(id, models) {
  return {
    id,
    name: id,
    kind: 'openai',
    models: models.map((m) => (typeof m === 'string' ? { id: m } : m)),
  };
}

const PROVIDERS = [
  provider('p1', ['birincil']),
  provider('p2', ['ikinci']),
  provider('p3', ['ucuncu']),
];
const METRICS = M.summarize([
  ...obs('birincil', { accepted: 30, cost: 0.01 }),
  ...obs('ikinci', { accepted: 30, cost: 0.002 }),
  ...obs('ucuncu', { accepted: 30, cost: 0.005 }),
]);

function fresh(root, capUsd = 1) {
  L._reset();
  L.open({ rootRunId: root, capUsd });
}

function base(over = {}) {
  const input = {
    primary: { provider: 'p1', model: 'birincil' },
    change: { filesChanged: ['src/a.js', 'src/b.js'], diffLines: 40 },
    evidence: { testEvidence: 'pass', criticVerdict: 'ok', claimsUnsupported: false },
    budget: { remainingUsd: 1, capUsd: 1, rootRunId: 'r-d08' },
    router: R,
    ledger: L,
    routerInput: {
      providers: PROVIDERS,
      needs: { caps: [], taskFamily: FAMILY },
      metrics: METRICS,
    },
    reviewerMaxCostUsd: 0.05,
  };
  return {
    ...input,
    ...over,
    primary: { ...input.primary, ...(over.primary || {}) },
    change: { ...input.change, ...(over.change || {}) },
    evidence: { ...input.evidence, ...(over.evidence || {}) },
    budget: { ...input.budget, ...(over.budget || {}) },
  };
}

// ── senaryo tablosu ─────────────────────────────────────────────────────────
const table = [];
function row(id, decision, budgetText, outcome) {
  table.push({
    id,
    fires: decision.run === true ? 'run' : 'no-run/' + decision.reason,
    triggers: (decision.triggers || []).join(',') || '—',
    budget: budgetText,
    outcome,
  });
}

// ═══ 0) temel: temiz küçük değişiklik → inceleme YOK, rezervasyon YOK ══════
section('0) temiz küçük değişiklik');
{
  fresh('r-clean');
  const r = SO.shouldReview(base({ budget: { rootRunId: 'r-clean' } }));
  ok(r.run === false && r.reason === 'not_risky', '0a: temiz değişiklik → run:false, reason:not_risky',
    r.run + '/' + r.reason);
  ok(sameList(r.triggers, []), '0b: hiçbir tetik yok', JSON.stringify(r.triggers));
  ok(idsOf('r-clean').length === 0 && near(L.remaining('r-clean'), 1),
    '0c: defterde satır yok, kalan değişmedi', 'satır=' + idsOf('r-clean').length + ' kalan=' + L.remaining('r-clean'));
  row('clean', r, 'rezervasyon yok · kalan $1', 'istem yok');
}

// ═══ 1) her tetik ayrı ayrı ateşler ═════════════════════════════════════════
section('1) tetikler');
{
  const cases = [
    ['test-fail', { evidence: { testEvidence: 'fail' } }, 'test_evidence', 'r-t1'],
    ['test-unverified', { evidence: { testEvidence: 'unverified' } }, 'test_evidence', 'r-t1b'],
    ['critic-warn', { evidence: { criticVerdict: 'warn' } }, 'critic', 'r-t2'],
    ['claims-unsupported', { evidence: { claimsUnsupported: true } }, 'unsupported_claims', 'r-t3'],
    ['diff-lines', { change: { diffLines: 301 } }, 'diff_size', 'r-t4'],
    ['diff-files', { change: { filesChanged: Array.from({ length: 16 }, (_, i) => 'f' + i + '.js') } }, 'diff_size', 'r-t5'],
    ['secrets', { change: { touchesSecrets: true } }, 'secret_adjacent', 'r-t6'],
    ['destructive', { change: { destructiveShell: true } }, 'destructive_shell', 'r-t7'],
    ['outside', { change: { scopeOutsideWorkspace: true } }, 'scope_outside', 'r-t8'],
  ];
  for (const [id, over, trigger, root] of cases) {
    fresh(root);
    const r = SO.shouldReview(base({ ...over, budget: { rootRunId: root } }));
    ok(r.run === true && sameList(r.triggers, [trigger]) && !!r.reserve,
      '1:' + id + ' → run + tetik ' + trigger,
      r.run + '/' + (r.reason || '-') + ' tetik=' + JSON.stringify(r.triggers));
    const st = L.state(root);
    ok(st && st.list.length === 1 && st.list[0].requestId === r.reserve.requestId && st.list[0].state === 'open',
      '1:' + id + ' → tam bir açık rezervasyon',
      JSON.stringify(st && st.list.map((e) => e.requestId + ':' + e.state)));
    row(id, r, 'rezerve $' + r.reserve.maxCostUsd + ' · kalan $' + r.budget.remainingAfter, '—');
  }
}
{
  // Ana model ölçüsüz → uncertain_primary; inceleyici seçilebilir (ölçülü).
  fresh('r-t9');
  const metrics = M.summarize([...obs('ikinci', { accepted: 30 }), ...obs('ucuncu', { accepted: 30 })]);
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-t9' },
    routerInput: { providers: PROVIDERS, needs: { caps: [], taskFamily: FAMILY }, metrics },
  }));
  ok(r.run === true && sameList(r.triggers, ['uncertain_primary']),
    '1:uncertain-unmeasured → run + uncertain_primary', r.run + '/' + JSON.stringify(r.triggers));
  ok(!!r.reviewer && r.reviewer.provider === 'p2' && r.reviewer.model !== 'birincil',
    '1:uncertain-unmeasured → inceleyici yine bağımsız', JSON.stringify(r.reviewer));
  row('uncertain-unmeasured', r, 'rezerve $' + r.reserve.maxCostUsd, '—');
}
{
  // Ana model n=10 → küçük örneklem tetiği.
  fresh('r-t10');
  const metrics = M.summarize([...obs('birincil', { n: 10, accepted: 10 }), ...obs('ikinci', { accepted: 30 })]);
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-t10' },
    routerInput: {
      providers: [provider('p1', ['birincil']), provider('p2', ['ikinci'])],
      needs: { caps: [], taskFamily: FAMILY },
      metrics,
    },
  }));
  ok(r.run === true && sameList(r.triggers, ['uncertain_primary']),
    '1:uncertain-smallSample → run + uncertain_primary', r.run + '/' + JSON.stringify(r.triggers));
  row('uncertain-small', r, 'rezerve $' + r.reserve.maxCostUsd, '—');
}
{
  // Birden çok tetik: kanonik sıra + tekilleştirme. Ana model ölçüsüz olsun ki
  // sekiz tetiğin tamamı aynı anda ateşlensin.
  fresh('r-t11');
  const metrics = M.summarize([...obs('ikinci', { accepted: 30 }), ...obs('ucuncu', { accepted: 30 })]);
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-t11' },
    evidence: { testEvidence: 'fail', criticVerdict: 'fail', claimsUnsupported: true },
    change: { diffLines: 900, filesChanged: 40, touchesSecrets: true, destructiveShell: true, scopeOutsideWorkspace: true },
    routerInput: { providers: PROVIDERS, needs: { caps: [], taskFamily: FAMILY }, metrics },
  }));
  ok(r.run === true && sameList(r.triggers, SO.TRIGGER_ORDER),
    '1:çoklu tetik → kanonik sıra (8 kod, tekrar yok)', JSON.stringify(r.triggers));
  row('all-triggers', r, 'rezerve $' + r.reserve.maxCostUsd, '—');
}

// ═══ 2) eşik ayarı: varsayılan ve özel ═════════════════════════════════════
section('2) eşikler (config)');
{
  fresh('r-th1');
  const bound = SO.shouldReview(base({
    budget: { rootRunId: 'r-th1' },
    change: { filesChanged: Array.from({ length: 15 }, (_, i) => 'f' + i), diffLines: 300 },
  }));
  ok(bound.run === false && bound.reason === 'not_risky',
    '2a: tam 300 satır / 15 dosya → riskli DEĞİL (sınır kapsayıcı)', bound.reason);

  fresh('r-th2');
  const overLines = SO.shouldReview(base({ budget: { rootRunId: 'r-th2' }, change: { diffLines: 301 } }));
  ok(overLines.run === true && sameList(overLines.triggers, ['diff_size']), '2b: 301 satır → diff_size');

  fresh('r-th3');
  const customOk = SO.shouldReview(base({
    budget: { rootRunId: 'r-th3' },
    config: { maxDiffLines: 50, maxFilesChanged: 3 },
    change: { diffLines: 50, filesChanged: ['a', 'b', 'c'] },
  }));
  ok(customOk.run === false && customOk.reason === 'not_risky', '2c: özel eşikte 50/3 → riskli değil');

  fresh('r-th4');
  const customBad = SO.shouldReview(base({
    budget: { rootRunId: 'r-th4' },
    config: { maxDiffLines: 50, maxFilesChanged: 3 },
    change: { diffLines: 51, filesChanged: ['a', 'b', 'c'] },
  }));
  ok(customBad.run === true && sameList(customBad.triggers, ['diff_size']), '2d: özel eşikte 51 satır → diff_size');

  fresh('r-th5');
  const customFiles = SO.shouldReview(base({
    budget: { rootRunId: 'r-th5' },
    config: { maxDiffLines: 50, maxFilesChanged: 3 },
    change: { diffLines: 10, filesChanged: ['a', 'b', 'c', 'd'] },
  }));
  ok(customFiles.run === true && sameList(customFiles.triggers, ['diff_size']), '2e: özel eşikte 4 dosya → diff_size');

  fresh('r-th6');
  const unknownDiff = SO.shouldReview(base({
    budget: { rootRunId: 'r-th6' },
    change: { filesChanged: ['a'], diffLines: null },
  }));
  ok(unknownDiff.run === true && sameList(unknownDiff.triggers, ['diff_size'])
    && /bilinmiyor/.test(unknownDiff.triggerDetails.diff_size),
    '2f: diff boyutu bilinmiyorsa fail-closed → diff_size');
  row('thresholds', bound, 'rezervasyon yok', 'sınır temiz');
}

// ═══ 3) bütçe: rezervasyon ÖNCE, yetersizde İZ YOK ═════════════════════════
section('3) bütçe (B03)');
{
  fresh('r-b1', 0.1);
  L.reserve('r-b1', 'baska-is', 0.07);
  const before = L.state('r-b1');
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-b1', remainingUsd: 0.03, capUsd: 0.1 },
    change: { destructiveShell: true },
  }));
  const after = L.state('r-b1');
  ok(r.run === false && r.reason === 'budget_insufficient',
    '3a: kalan 0.03 < gerekli 0.05 → budget_insufficient', r.run + '/' + r.reason);
  ok(r.budget && near(r.budget.remainingUsd, 0.03) && near(r.budget.capUsd, 0.1) && near(r.budget.requiredUsd, 0.05),
    '3b: ret değer/tavan taşır (kalan 0.03, tavan 0.1, gerekli 0.05)',
    JSON.stringify(r.budget));
  ok(idsOf('r-b1').length === 1 && idsOf('r-b1')[0] === 'baska-is',
    '3c: defterde YALNIZ önceki istek var — inceleme izi yok', JSON.stringify(idsOf('r-b1')));
  ok(after.list.length === before.list.length && near(after.reservedUsd, 0.07) && near(after.settledUsd, 0)
    && near(after.remainingUsd, 0.03),
    '3d: rezerve/settled/kalan değişmedi (dangling rezervasyon yok)',
    JSON.stringify({ once: before.list.length, sonra: after.list.length, rezerve: after.reservedUsd, kalan: after.remainingUsd }));
  row('budget-insufficient', r, 'rezerve yok · kalan $0.03 · gerekli $0.05', 'çağrı başlamadı');

  // Tam kalan = en yüksek bedel → kabul (sınır).
  fresh('r-b2', 0.05);
  const exact = SO.shouldReview(base({
    budget: { rootRunId: 'r-b2', remainingUsd: 0.05, capUsd: 0.05 },
    change: { destructiveShell: true },
  }));
  ok(exact.run === true && near(exact.budget.remainingAfter, 0) && near(exact.reserve.maxCostUsd, 0.05),
    '3e: kalan tam 0.05 → rezervasyon kabul, kalan 0', JSON.stringify(exact.budget));

  // Çağıranın bildirdiği kalan defterden küçükse rezervasyon DENENMEZ.
  fresh('r-b3', 1);
  const callerLow = SO.shouldReview(base({
    budget: { rootRunId: 'r-b3', remainingUsd: 0.01, capUsd: 1 },
    change: { destructiveShell: true },
  }));
  ok(callerLow.run === false && callerLow.reason === 'budget_insufficient' && idsOf('r-b3').length === 0,
    '3f: çağıranın kalanı (0.01) yetmiyorsa deftere hiç yazılmaz', JSON.stringify(idsOf('r-b3')));

  // En yüksek bedel bilinmiyorsa "$0" sayılmaz.
  fresh('r-b4', 1);
  const noMax = SO.shouldReview(base({
    budget: { rootRunId: 'r-b4' },
    reviewerMaxCostUsd: undefined,
    change: { destructiveShell: true },
  }));
  ok(noMax.run === false && noMax.reason === 'budget_insufficient' && noMax.budget.code === 'no_max'
    && idsOf('r-b4').length === 0,
    '3g: en yüksek bedel yok → budget_insufficient/no_max, rezervasyon yok',
    JSON.stringify(noMax.budget));

  // Defter yoksa fail-closed.
  const noLedger = SO.shouldReview(base({
    ledger: null,
    budget: { rootRunId: 'r-yok' },
    change: { destructiveShell: true },
  }));
  ok(noLedger.run === false && noLedger.reason === 'budget_insufficient' && noLedger.budget.code === 'no_ledger',
    '3h: B03 defteri yoksa çağrı başlamaz', JSON.stringify(noLedger.budget));
  row('budget-no-max', noMax, 'rezerve yok · kalan $1', 'çağrı başlamadı');
}

// ═══ 4) bağımsızlık: farklı sağlayıcı VE farklı model ══════════════════════
section('4) bağımsızlık (D07)');
{
  fresh('r-i1');
  const calls = [];
  const spy = { choose(inp) { calls.push(inp); return R.choose(inp); } };
  const r = SO.shouldReview(base({ budget: { rootRunId: 'r-i1' }, router: spy, change: { destructiveShell: true } }));
  ok(r.run === true && r.reviewer.provider === 'p2' && r.reviewer.model === 'ikinci'
    && r.reviewer.provider !== r.primary.provider && r.reviewer.model !== r.primary.model,
    '4a: inceleyici farklı sağlayıcı + farklı model', JSON.stringify(r.reviewer));
  ok(calls.length === 2, '4b: D07 iki kez çağrıldı (ana ölçüm + inceleyici seçimi)', calls.length);
  const reviewPool = calls[1].providers;
  ok(reviewPool.every((p) => p.id !== 'p1')
    && reviewPool.every((p) => p.models.every((m) => (m.id || m) !== 'birincil')),
    '4c: inceleyici D07 havuzunda ana sağlayıcı/model YOK',
    JSON.stringify(reviewPool.map((p) => p.id + ':' + p.models.map((m) => m.id || m).join('+'))));
  ok(calls[1].pinnedModel === null, '4d: sabit model inceleyiciye DEVRALINMAZ (kendini seçme yolu kapalı)');
  row('independent', r, 'rezerve $' + r.reserve.maxCostUsd, '—');
}
{
  // Aynı sağlayıcıda başka model → bağımsız sayılmaz.
  fresh('r-i2');
  const providers = [provider('p1', ['birincil', 'birincil-2'])];
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-i2' },
    change: { destructiveShell: true },
    routerInput: { providers, needs: { caps: [], taskFamily: FAMILY }, metrics: METRICS },
  }));
  ok(r.run === false && r.reason === 'no_independent_reviewer' && idsOf('r-i2').length === 0,
    '4e: yalnız aynı sağlayıcı → no_independent_reviewer, rezervasyon yok',
    r.reason + ' ' + JSON.stringify(idsOf('r-i2')));
  row('same-provider', r, 'rezerve yok', 'çağrı başlamadı');
}
{
  // Aynı model kimliği başka sağlayıcıda → yine bağımsız değil.
  fresh('r-i3');
  const providers = [provider('p1', ['birincil']), provider('p2', ['birincil'])];
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-i3' },
    change: { destructiveShell: true },
    routerInput: { providers, needs: { caps: [], taskFamily: FAMILY }, metrics: METRICS },
  }));
  ok(r.run === false && r.reason === 'no_independent_reviewer' && idsOf('r-i3').length === 0,
    '4f: aynı model başka sağlayıcıda → no_independent_reviewer (kendini inceleme yok)',
    r.reason + ' ' + JSON.stringify(idsOf('r-i3')));
  row('same-model', r, 'rezerve yok', 'çağrı başlamadı');
}
{
  // D07 küçük örneklem: inceleyici otomatik seçilemez → inceleme başlamaz.
  fresh('r-i4');
  const metrics = M.summarize([
    ...obs('birincil', { accepted: 30 }),
    ...obs('ikinci', { n: 10, accepted: 10 }),
    ...obs('ucuncu', { n: 10, accepted: 10 }),
  ]);
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-i4' },
    change: { destructiveShell: true },
    routerInput: { providers: PROVIDERS, needs: { caps: [], taskFamily: FAMILY }, metrics },
  }));
  ok(r.run === false && r.reason === 'no_independent_reviewer' && /small_sample/.test(r.detail || '')
    && idsOf('r-i4').length === 0,
    '4g: D07 small_sample → no_independent_reviewer, rezervasyon yok', r.detail);
  row('reviewer-unmeasured', r, 'rezerve yok', 'çağrı başlamadı');
}
{
  // Sabit model ana modeli gösteriyorsa inceleyici yine bağımsız seçilir.
  fresh('r-i5');
  const calls = [];
  const spy = { choose(inp) { calls.push(inp); return R.choose(inp); } };
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-i5' },
    router: spy,
    change: { destructiveShell: true },
    routerInput: {
      providers: PROVIDERS,
      needs: { caps: [], taskFamily: FAMILY },
      metrics: METRICS,
      pinnedModel: { provider: 'p1', model: 'birincil' },
    },
  }));
  ok(r.run === true && r.reviewer.provider === 'p2' && r.reviewer.model === 'ikinci',
    '4h: ana model sabitlenmiş olsa da inceleyici bağımsız (p2/ikinci)', JSON.stringify(r.reviewer));
  ok(calls[1].pinnedModel === null, '4i: inceleyici çağrısında sabit model temizlendi');
  row('pinned-primary', r, 'rezerve $' + r.reserve.maxCostUsd, '—');
}

{
  // D07 aday havuzu yoksa çökmeden açık ret.
  fresh('r-i6');
  const r = SO.shouldReview(base({
    budget: { rootRunId: 'r-i6' },
    change: { destructiveShell: true },
    routerInput: null,
    providers: undefined,
  }));
  ok(r.run === false && r.reason === 'no_independent_reviewer' && /aday havuzu/.test(r.detail || '')
    && idsOf('r-i6').length === 0,
    '4j: D07 aday havuzu yok → no_independent_reviewer (çökme yok)', r.detail);
  row('reviewer-no-pool', r, 'rezerve yok', 'çağrı başlamadı');
}

// ═══ 5) sonuç: anlaşma / uyuşmazlık ════════════════════════════════════════
section('5) verdict: anlaşma ve uyuşmazlık');
{
  const agree = SO.verdict({
    primary: { provider: 'p1', model: 'birincil', conclusion: 'accept', reasons: ['testler geçti'] },
    reviewer: { provider: 'p2', model: 'ikinci', conclusion: 'accept' },
  });
  ok(agree.status === 'agreement' && agree.agreement === true && agree.userDecision === null
    && agree.requiresUser === false,
    '5a: iki accept → agreement, kullanıcı istemi YOK', JSON.stringify(agree.status));

  const bothReject = SO.verdict({
    primary: { verdict: 'fail', issues: [{ message: 'test düştü' }] },
    reviewer: { verdict: 'reject', reasons: ['kanıt yok'] },
  });
  ok(bothReject.status === 'agreement' && bothReject.userDecision === null,
    '5b: iki reject → agreement (aynı sonuç), istem yok');

  const dis = SO.verdict({
    primary: { provider: 'p1', model: 'birincil', conclusion: 'accept', reasons: ['testler geçti', 'diff küçük'] },
    reviewer: { provider: 'p2', model: 'ikinci', conclusion: 'reject', reasons: ['kenar durumu eksik'] },
  });
  ok(dis.status === 'disagreement' && dis.agreement === false && dis.requiresUser === true,
    '5c: accept vs reject → disagreement + requiresUser');
  const ud = dis.userDecision || {};
  ok(ud.kind === 'disagreement' && ud.primary && ud.reviewer
    && ud.primary.conclusion === 'accept' && ud.reviewer.conclusion === 'reject'
    && Array.isArray(ud.reasons) && ud.reasons.length >= 3,
    '5d: user_decision her iki görüşü ve gerekçeleri taşır', JSON.stringify(ud).slice(0, 300));
  ok(!('chosen' in dis) && !('resolved' in dis) && !('winner' in dis),
    '5e: otomatik seçim/kazanan alanı YOK (asla sessiz çözüm)');

  const unknown = SO.verdict({
    primary: { verdict: 'warn' },
    reviewer: { verdict: 'ok' },
  });
  ok(unknown.status === 'disagreement' && unknown.userDecision
    && unknown.userDecision.primary.conclusion === 'unknown',
    '5f: bilinmeyen sonuç (warn) → uyuşmazlık, kullanıcıya', JSON.stringify(unknown.primary));

  const onlyOne = SO.verdict({});
  ok(onlyOne.status === 'disagreement' && onlyOne.userDecision && onlyOne.userDecision.reasons.length >= 3,
    '5g: iki taraf da yoksa anlaşma SAYILMAZ → kullanıcı kararı');

  const a = JSON.stringify(SO.verdict({
    primary: { conclusion: 'accept', reasons: ['bir', 'iki'] },
    reviewer: { conclusion: 'reject', reasons: ['üç'] },
  }));
  const b = JSON.stringify(SO.verdict({
    primary: { conclusion: 'accept', reasons: ['bir', 'iki'] },
    reviewer: { conclusion: 'reject', reasons: ['üç'] },
  }));
  ok(a === b, '5h: verdict deterministik (aynı girdi, bayt-özdeş çıktı)');
  row('agreement', { run: false, reason: '—', triggers: [] }, '—', 'istem yok');
  row('disagreement', { run: false, reason: '—', triggers: [] }, '—', 'user_decision: accept ≠ reject');
}

// ═══ 6) B03 tek sayım: settle/cancel/ambiguous ═════════════════════════════
section('6) rezervasyon → tek settle / tek iade');
{
  fresh('r-l1', 1);
  const r = SO.shouldReview(base({ budget: { rootRunId: 'r-l1' }, change: { destructiveShell: true } }));
  const s1 = SO.settleReview({ reserve: r.reserve, ledger: L, actualUsd: 0.02 });
  const s2 = SO.settleReview({ reserve: r.reserve, ledger: L, actualUsd: 0.02 });
  const st = L.state('r-l1');
  ok(s1.ok === true && near(s1.remaining, 0.98), '6a: reserve→settle bir kez yazar (kalan 0.98)',
    JSON.stringify(s1));
  ok(s2.ok === false && s2.reason === 'already_settled' && st.list.length === 1
    && near(st.settledUsd, 0.02) && near(st.reservedUsd, 0),
    '6b: ikinci settle ÇİFT SAYMAZ (toplam 0.02)', JSON.stringify({ s2, settled: st.settledUsd }));
  row('settle-once', r, 'settled $0.02 · kalan $0.98', 'tek kayıt');
}
{
  fresh('r-l2', 1);
  const r = SO.shouldReview(base({ budget: { rootRunId: 'r-l2' }, change: { destructiveShell: true } }));
  const c1 = SO.cancelReview({ reserve: r.reserve, ledger: L });
  const c2 = SO.cancelReview({ reserve: r.reserve, ledger: L });
  ok(c1.ok === true && c1.refunded === true && near(c1.remaining, 1),
    '6c: iptal rezervasyonu iade eder (kalan 1)', JSON.stringify(c1));
  ok(c2.ok === true && c2.refunded === false && near(c2.remaining, 1),
    '6d: ikinci iptal ÇİFT İADE doğurmaz', JSON.stringify(c2));
  row('cancel-once', r, 'iade $0.05 · kalan $1', 'tek iade');
}
{
  fresh('r-l3', 1);
  const r = SO.shouldReview(base({ budget: { rootRunId: 'r-l3' }, change: { destructiveShell: true } }));
  const amb = SO.cancelReview({ reserve: r.reserve, ledger: L, ambiguous: true });
  const held = L.state('r-l3');
  const late = SO.settleReview({ reserve: r.reserve, ledger: L, actualUsd: 0.01 });
  ok(amb.refunded === false && near(amb.remaining, 0.95)
    && held.list[0].state === 'cancelled_ambiguous' && held.list[0].holdsReservation === true,
    '6e: belirsiz iptal rezervasyonu TUTAR (iade yok)', JSON.stringify(held.list[0]));
  ok(late.ok === true && near(late.remaining, 0.99) && near(L.state('r-l3').settledUsd, 0.01),
    '6f: geç mutabakat gerçek ücreti bir kez yazar', JSON.stringify(late));
  row('ambiguous-cancel', r, 'belirsiz iptal · rezerve held · settle $0.01', 'mutabakat bir kez');
}

// ═══ 7) determinizm + saflık ════════════════════════════════════════════════
section('7) determinizm ve saflık');
{
  fresh('r-d1');
  const a = JSON.stringify(SO.shouldReview(base({ budget: { rootRunId: 'r-d1' } })));
  fresh('r-d1');
  const b = JSON.stringify(SO.shouldReview(base({ budget: { rootRunId: 'r-d1' } })));
  ok(a === b, '7a: aynı girdi + aynı defter dönemi → bayt-özdeş karar');

  fresh('r-d2');
  const c = JSON.stringify(SO.shouldReview(base({ budget: { rootRunId: 'r-d2' }, change: { destructiveShell: true } })));
  fresh('r-d2');
  const d = JSON.stringify(SO.shouldReview(base({ budget: { rootRunId: 'r-d2' }, change: { destructiveShell: true } })));
  ok(c === d, '7b: riskli yolda da reserve/requestId deterministik');

  const src = fs.readFileSync(path.join(appDir, 'providers', 'second-opinion.js'), 'utf8');
  ok(!/\brequire\s*\(/.test(src) && !/\bimport\s+/.test(src),
    '7c: modül bağımlılık yüklemez (router/ledger enjekte edilir)');
  ok(!/Date\.now|Math\.random/.test(src), '7d: saat/rastgelelik yok');
  ok(!/fetch\s*\(|node:http|node:https|createServer/.test(src), '7e: ağ yok');
  ok(!/\bfs\.|node:fs/.test(src), '7f: dosya sistemi yok');
  ok(typeof SO.shouldReview === 'function' && typeof SO.verdict === 'function'
    && typeof SO.settleReview === 'function' && typeof SO.cancelReview === 'function',
    '7g: sözleşme dışa açık (shouldReview/verdict/settleReview/cancelReview)');
}

// ── senaryo tablosu + sayaç ────────────────────────────────────────────────
console.log('\n── senaryo tablosu ──');
console.log('vaka | çalıştı/neden | tetikler | bütçe | sonuç');
for (const t of table) {
  console.log([t.id, t.fires, t.triggers, t.budget, t.outcome].join(' | '));
}
if (failures.length) console.log('\nyeşil olmayan: ' + failures.join(' · '));
console.log('\n=== secondopinion-check === ' + pass + '/' + (pass + fail) + ' geçti');
process.exit(fail ? 1 : 0);
