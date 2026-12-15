#!/usr/bin/env node
// reMona — NEGATİF SENARYO KİLİDİ (B11) — Electron'suz, ağsız, dış paketsiz.
//
// Plan kabul maddesi (REMONA-PLAN.md §11 B11):
//   "Kota yokluğu, tanımsız fiyat, test atlama, zaman aşımı ve eski sonuç için
//    en az 25 örnek sürekli sınanır."
//
// TEK KATALOG: beş zorunlu sınıf (kota, fiyat, test atlama, zaman aşımı, eski
// sonuç) ve ek olarak plan §10 risklerindeki olumsuz yollar. Her vaka GERÇEK
// modülü çevrimdışı içe aktarır; başka denetimi kabukla ÇAĞIRMAZ. Sibling
// denetimler (check:plangate, check:budgetres, check:testresult,
// check:taskstate, check:runid, check:permprofiles, check:workspaceclaim)
// aynı değişmezi uçtan uca da sınar; buradaki amaç tek, hızlı ve sürekli koşan
// bir negatif küme tutmaktır.
//
// KATALOG KAPISI: vaka sayısı 25'in altına düşerse, kimlik yinelenirse,
// bilinmeyen sınıf tanımlanırsa ya da zorunlu beş sınıftan birinde vaka
// kalmazsa bu betik KIRMIZI olur. Vaka çalışırken `must()` düşerse aynı
// şekilde kırmızıdır — hiçbir vaka sessizce atlanmaz.
//
// Kullanım: node tools/negativeset-check.mjs
'use strict';

import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');

// ── gerçek modüller (yalnız yerel; npm/Electron/ağ yok) ─────────────────────
const TS = require(path.join(appDir, 'shared', 'task-state.js'));            // A08
const RE = require(path.join(appDir, 'providers', 'run-events.js'));         // B01
const TR = require(path.join(appDir, 'providers', 'test-result.js'));        // B02
const CR = require(path.join(appDir, 'providers', 'critic.js'));             // B02 kanıtı
const Q = require(path.join(appDir, 'providers', 'quota.js'));               // kota penceresi
const L = require(path.join(appDir, 'providers', 'spend-ledger.js'));        // B03
const P = require(path.join(appDir, 'providers', 'perm-profiles.js'));       // B04
const W = require(path.join(appDir, 'providers', 'workspace-claim.js'));     // B05

// NOT: providers/agent.js BİLİNÇLİ olarak içe aktarılmaz. Fiyat kapısının
// çekirdeği `spend-ledger.upperBoundUsd`tir; uçtan uca çağrı reddi
// (unpriced/partial_price/no_max) check:budgetres'te sınanır. Böylece bu küme
// başka bir çalışanın agent.js düzenlemesinden bağımsız ve hızlı kalır.

// ── sabitler ───────────────────────────────────────────────────────────────
const NOW = 1760000000000; // sabit "şimdi": geri sayım metni deterministik
const T0 = 1760000000000;  // olay damgası (sıralama kaynağı DEĞİL)
const FIX = path.resolve(os.tmpdir(), 'remona-negativeset-fixture');
const REPO = path.join(FIX, 'repo');
const WT = path.join(FIX, 'worktrees', 'sa-1');
const UNRELATED = path.join(FIX, 'ilgisiz');
const OTHER_WT = path.join(FIX, 'baska-agac');

// ── sınıf sözlüğü ──────────────────────────────────────────────────────────
const CLASSES = {
  quota: 'kota',
  price: 'fiyat',
  skipped: 'test atlama',
  timeout: 'zaman aşımı',
  stale: 'eski sonuç',
  other: 'diğer',
};
const MANDATED = ['quota', 'price', 'skipped', 'timeout', 'stale'];
const CLASS_ORDER = MANDATED.concat(['other']);

// ── vaka yardımcıları ──────────────────────────────────────────────────────
function must(cond, detail) {
  if (!cond) throw new Error(detail || 'beklenen değişmez tutmadı');
}

let eventNo = 0;
// ev — görev durumu olay zarfı. `payload.attempt` AÇIKÇA taşınır: applyAll
// yeniden oynatma sırasını deneme numarasına göre kurar.
function ev(runId, seq, kind, payload, attempt = 0) {
  eventNo += 1;
  return {
    eventId: `neg-${runId}-${seq}-${kind}-${eventNo}`,
    runId,
    seq,
    kind,
    occurredAt: T0 + seq,
    schemaVersion: 1,
    payload: { attempt, ...(payload || {}) },
  };
}

// runPrefix — kabul edilmiş bir koşunun ilk dört olayı (seq 1..4).
function runPrefix(runId, attemptId) {
  return [
    ev(runId, 1, 'task_created', { taskId: `g-${runId}`, workspaceId: 'ws-neg', baseRevision: 'r1' }),
    ev(runId, 2, 'plan_submitted', {}),
    ev(runId, 3, 'plan_approved', {}),
    ev(runId, 4, 'attempt_started', { attempt: 1, attemptId }, 1),
  ];
}

// evidenceRun — zorunlu tek ölçüt + kanıt + inceleme; kabul kapısı buradan
// sınanır. `evidence` alanları çağıran tarafından belirlenir.
function evidenceRun(runId, attemptId, criterionVersion, evidence) {
  return runPrefix(runId, attemptId).concat([
    ev(runId, 5, 'criterion_added', { criterionId: 'c1', required: true, version: criterionVersion }, 1),
    ev(runId, 6, 'evidence_recorded', { criterionId: 'c1', result: 'passed', testsRun: 3, parseable: true, criterionVersion, ...evidence }, 1),
    ev(runId, 7, 'verify_started', {}, 1),
    ev(runId, 8, 'review_requested', {}, 1),
  ]);
}

// ── test çıktısı fikstürleri (elle yazılmış, kayıtlı koşucu biçimleri) ─────
const JEST_PASS = [
  'PASS src/cart.test.js',
  '  ✓ toplam kuponu düşer (5 ms)',
  '  ✓ sıfır kupon toplamı değiştirmez (1 ms)',
  '',
  'Test Suites: 1 passed, 1 total',
  'Tests:       2 passed, 2 total',
].join('\n');
const JEST_SKIP = [
  'PASS src/cart.test.js',
  'Test Suites: 1 passed, 1 total',
  'Tests:       2 passed, 1 skipped, 3 total',
].join('\n');
const JEST_SKIPPED_ONLY = 'Tests:       2 skipped, 2 total';
const JEST_ZERO = 'No tests found, exiting with code 0\nTest Suites: 0 of 0 total\nTests:       0 total';
const JEST_BAD = "Error: Cannot find module 'jest-cli'";

const classify = (input) => TR.classify(input);

// ── workspace-claim sahte bağımlılıkları (diske YAZMAZ, git ÇALIŞTIRMAZ) ──
function claimDeps(git) {
  const fsStub = {
    existsSync: () => true,
    statSync: () => ({ isDirectory: () => true }),
    realpathSync: (p) => p,
  };
  return { fs: fsStub, git };
}
const CLAIM = (workspace) => ({
  workspace,
  runId: 'kok:sub1',
  parentRunId: 'kok',
  parentWorkspace: REPO,
});
const worktrees = (list) => ({
  repoRoot: () => REPO,
  worktreeList: async () => ({ ok: true, worktrees: list }),
  currentBranch: async (dir) => (dir === WT ? 'main' : 'main'),
  commonRoot: () => REPO,
});

// ══════════════════════════════════════════════════════════════════════════
// KATALOG — id · tek satır Türkçe açıklama · sınıf · modül/değişmez · sınama
// ══════════════════════════════════════════════════════════════════════════
const CASES = [
  // ── kota ────────────────────────────────────────────────────────────────
  {
    id: 'KOTA-01',
    desc: 'Hesap penceresi yok/boş → kapı uydurulmaz, boş kod plan kapısı açmaz (check:plangate)',
    cls: 'quota',
    mod: 'providers/quota.js :: blockedRunInfo/gateWire',
    run: () => {
      const noWindows = Q.blockedRunInfo({ plan: { id: 'pro', coder: true }, windows: [] }, NOW, null, 'm1');
      const noField = Q.blockedRunInfo({ plan: { id: 'pro', coder: true } }, NOW);
      const noAccount = Q.blockedRunInfo(null, NOW);
      must(noWindows === null, 'boş pencere listesi engel UYDURDU: ' + JSON.stringify(noWindows));
      must(noField === null, 'windows alanı yokken engel UYDURULDU');
      must(noAccount === null, 'hesap yokken engel UYDURULDU');
      must(Q.gateWire(null) === null && Q.isPlanGate('') === false, 'boş kod kapı sayıldı');
      return true;
    },
  },
  {
    id: 'KOTA-02',
    desc: 'Eksik pencere kaydı (yalnız exhausted) → token_exhausted, sayı eksikliği engeli düşürmez (check:plangate)',
    cls: 'quota',
    mod: 'providers/quota.js :: blockedRunInfo',
    run: () => {
      const info = Q.blockedRunInfo({ plan: { id: 'pro', coder: true }, windows: [{ exhausted: true }] }, NOW, null, 'm1');
      must(info && info.code === 'token_exhausted', 'eksik kayıt engeli düşürdü: ' + JSON.stringify(info));
      must(info.window && info.window.exhausted === true, 'pencere işareti taşınmadı');
      must(info.window.used === 0 && info.window.limit === 0, 'eksik sayı sıfıra çökmedi');
      must(typeof info.message === 'string' && info.message.length > 0, 'kullanıcı mesajı boş');
      return true;
    },
  },
  {
    id: 'KOTA-03',
    desc: '429 gövdesi pencere taşımıyor → yine ret; tanınmayan mağaza kodu kapı üretmez (check:plangate)',
    cls: 'quota',
    mod: 'providers/quota.js :: quotaErrorInfo',
    run: () => {
      const noWindow = Q.quotaErrorInfo(429, JSON.stringify({ error: { code: 'usage_window_exhausted' } }), { now: NOW });
      must(noWindow && noWindow.code === 'token_exhausted', 'penceresiz 429 kapıyı düşürdü');
      must(noWindow.window === null && /Kota penceresi doldu/.test(noWindow.message), 'genel mesaj yok');
      const unknown = Q.quotaErrorInfo(429, JSON.stringify({ error: { code: 'baska_kod' } }), { now: NOW });
      must(unknown === null, 'tanınmayan kod sahte kapı üretti');
      return true;
    },
  },

  // ── fiyat ────────────────────────────────────────────────────────────────
  {
    id: 'FIYAT-01',
    desc: 'Tanımsız/kısmi fiyat → en yüksek bedel null (sıfır sayılmaz); açık sıfır oran 0 kalır (check:budgetres)',
    cls: 'price',
    mod: 'providers/spend-ledger.js :: upperBoundUsd',
    run: () => {
      const ctx = 100000;
      const ub = (price) => L.upperBoundUsd({ price, contextTokens: ctx });
      must(ub(null) === null, 'fiyatsız modele tavan üretildi');
      must(ub({ in: 10 }) === null, 'kısmi fiyata tavan üretildi');
      must(ub({ in: 10, cached: 10, write: 10 }) === null, 'çıkış oranı eksikken tavan üretildi');
      must(ub({ in: 10, cached: 10, write: 10, out: -1 }) === null, 'negatif orana tavan üretildi');
      must(L.upperBoundUsd({ price: { in: 10, cached: 10, write: 10, out: 10 }, contextTokens: 0 }) === null,
        'bağlam penceresi yokken tavan üretildi');
      must(ub({ in: 10, cached: 10, write: 10, out: 10 }) === 1, 'tam fiyat tavanı yanlış');
      must(ub({ in: 0, cached: 0, write: 0, out: 0 }) === 0, 'açık sıfır oran null oldu (ücretsiz sanıldı)');
      return true;
    },
  },
  {
    id: 'FIYAT-02',
    desc: 'Tavanlı defterde sayısal olmayan/negatif en yüksek bedel → bad_max, girdi yok, kalan değişmez (check:budgetres)',
    cls: 'price',
    mod: 'providers/spend-ledger.js :: reserve',
    run: () => {
      L._reset();
      const root = 'fiyat-02';
      L.open({ rootRunId: root, capUsd: 1 });
      const undef = L.reserve(root, 'r-undef', undefined);
      const neg = L.reserve(root, 'r-neg', -1);
      must(undef.ok === false && undef.reason === 'bad_max', 'undefined bedel kabul edildi: ' + JSON.stringify(undef));
      must(neg.ok === false && neg.reason === 'bad_max', 'negatif bedel kabul edildi: ' + JSON.stringify(neg));
      must(undef.remaining === 1 && neg.remaining === 1, 'ret kalanı bozdu');
      must(L.state(root).entries === 0 && L.state(root).reservedUsd === 0, 'ret deftere girdi bıraktı');
      return true;
    },
  },
  {
    id: 'FIYAT-03',
    desc: 'Tavansız defter + bilinmeyen fiyat → no_cap; defter yok → no_ledger, kalan null (sınırsız değil)',
    cls: 'price',
    mod: 'providers/spend-ledger.js :: open/reserve/remaining',
    run: () => {
      L._reset();
      L.open({ rootRunId: 'fiyat-03', capUsd: 0 });
      const noCap = L.reserve('fiyat-03', 'r1', 0.1);
      const noLedger = L.reserve('yok-03', 'r1', 0.1);
      must(noCap.ok === false && noCap.reason === 'no_cap', 'tavansız defter sınırsız davrandı');
      must(noCap.remaining === 0, 'tavansız kalan 0 değil');
      must(noLedger.ok === false && noLedger.reason === 'no_ledger', 'deftersiz rezervasyon kabul edildi');
      must(noLedger.remaining === null && L.remaining('yok-03') === null, 'defter yokluğu sınırsız sanıldı');
      return true;
    },
  },

  // ── test atlama ──────────────────────────────────────────────────────────
  {
    id: 'ATLA-01',
    desc: 'Jest özeti "2 geçti, 1 atlandı" → kanıt unverified/skipped, pass değil (check:testresult)',
    cls: 'skipped',
    mod: 'providers/test-result.js :: classify',
    run: () => {
      const r = classify({ command: 'npx jest', exitCode: 0, stdout: JEST_SKIP, stderr: '' });
      must(r.evidence === 'unverified' && r.reason === 'skipped', 'atlanan test kanıt oldu: ' + JSON.stringify(r));
      must(r.testsRun === 3 && r.passed === 2 && r.failed === 0 && r.skipped === 1, 'sayımlar yanlış');
      return true;
    },
  },
  {
    id: 'ATLA-02',
    desc: 'Yalnız atlanan testler → unverified/skipped-only; geçen test yok (check:testresult)',
    cls: 'skipped',
    mod: 'providers/test-result.js :: classify',
    run: () => {
      const r = classify({ command: 'npm test', exitCode: 0, stdout: JEST_SKIPPED_ONLY });
      must(r.evidence === 'unverified' && r.reason === 'skipped-only', 'yalnız atlanan test kanıt oldu: ' + JSON.stringify(r));
      must(r.passed === 0 && r.skipped === 2 && r.testsRun === 2, 'sayımlar yanlış');
      return true;
    },
  },
  {
    id: 'ATLA-03',
    desc: 'Kanıtta skipped=true → ölçüt sağlanmaz, accepted criteria_unmet, sonuç unknown (check:taskstate)',
    cls: 'skipped',
    mod: 'shared/task-state.js :: criterionSatisfied/applyEvent',
    run: () => {
      const runId = 'atla-03';
      const st = TS.replay(evidenceRun(runId, 'a-atla', 1, { skipped: true }));
      must(st.phase === 'in_review', 'beklenen faz in_review değil: ' + st.phase);
      must(TS.criterionSatisfied(st, 'c1') === false, 'atlanan komut ölçütü sağladı');
      const acc = TS.applyEvent(st, ev(runId, 9, 'accepted', {}, 1));
      must(acc.applied === false && acc.reason === 'criteria_unmet', 'atlanan kanıtla kabul: ' + acc.reason);
      must(TS.outcome(st) === TS.OUTCOMES.UNKNOWN, 'sonuç success/unknown dışı');
      return true;
    },
  },

  // ── zaman aşımı ──────────────────────────────────────────────────────────
  {
    id: 'ZAMAN-01',
    desc: 'Geçen özet gelse bile timedOut test → unverified/timeout, testler sayılmaz (check:testresult)',
    cls: 'timeout',
    mod: 'providers/test-result.js :: classify',
    run: () => {
      const r = classify({ command: 'npm test', exitCode: 0, stdout: JEST_PASS, timedOut: true });
      must(r.evidence === 'unverified' && r.reason === 'timeout', 'zaman aşımı kanıt oldu: ' + JSON.stringify(r));
      must(r.testsRun === 0 && r.passed === 0 && r.parseable === false, 'kısmi çıktı sayıldı');
      return true;
    },
  },
  {
    id: 'ZAMAN-02',
    desc: 'Test olmayan komut zaman aşımı → non_test; test komutu boş çıktıyla → timeout, unparseable değil',
    cls: 'timeout',
    mod: 'providers/test-result.js :: classify',
    run: () => {
      const build = classify({ command: 'npm run build', exitCode: null, stdout: '', timedOut: true });
      must(build.kind === 'non_test' && build.evidence === 'unverified' && build.reason === 'non-test',
        'olmayan test komutu test sayıldı: ' + JSON.stringify(build));
      const test = classify({ command: 'npm test', exitCode: null, stdout: '', timedOut: true });
      must(test.kind === 'test' && test.reason === 'timeout', 'boş çıktılı zaman aşımı timeout değil: ' + test.reason);
      return true;
    },
  },
  {
    id: 'ZAMAN-03',
    desc: 'Critic: zaman aşımına uğramış test kaydı + "testler geçti" → test-unverified, verdict fail (check:testresult)',
    cls: 'timeout',
    mod: 'providers/critic.js :: audit',
    run: () => {
      const testResult = classify({ command: 'npm test', exitCode: 0, stdout: JEST_PASS, timedOut: true });
      const r = CR.audit({
        summary: 'Testler geçti, her şey doğrulandı.',
        toolCalls: [{ name: 'bash', status: 'ok', testResult }],
      });
      must(r.verdict === 'fail', 'kanıtsız doğrulama geçti: ' + r.verdict);
      must(r.issues.some((i) => i.code === 'test-unverified'), 'test-unverified işareti yok');
      return true;
    },
  },

  // ── eski sonuç ───────────────────────────────────────────────────────────
  {
    id: 'ESKI-01',
    desc: 'Kanıt sürümü 1, ölçüt sürümü 2 → eski kanıt geçersiz, accepted criteria_unmet (check:taskstate)',
    cls: 'stale',
    mod: 'shared/task-state.js :: criterionSatisfied',
    run: () => {
      const runId = 'eski-01';
      const events = runPrefix(runId, 'a-eski').concat([
        ev(runId, 5, 'criterion_added', { criterionId: 'c1', required: true, version: 1 }, 1),
        ev(runId, 6, 'evidence_recorded', { criterionId: 'c1', result: 'passed', testsRun: 2, parseable: true, criterionVersion: 1 }, 1),
        ev(runId, 7, 'criterion_added', { criterionId: 'c1', required: true, version: 2 }, 1),
        ev(runId, 8, 'verify_started', {}, 1),
        ev(runId, 9, 'review_requested', {}, 1),
      ]);
      const st = TS.replay(events);
      must(TS.criterionSatisfied(st, 'c1') === false, 'eski sürüm kanıtı ölçütü sağladı');
      const rep = TS.criteriaReport(st);
      must(rep.missing.includes('c1'), 'eksik ölçüt listelenmedi');
      const acc = TS.applyEvent(st, ev(runId, 10, 'accepted', {}, 1));
      must(acc.applied === false && acc.reason === 'criteria_unmet', 'eski kanıtla kabul: ' + acc.reason);
      must(TS.outcome(st) === TS.OUTCOMES.UNKNOWN, 'eski kanıt success üretti');
      return true;
    },
  },
  {
    id: 'ESKI-02',
    desc: 'Kapsam sourceHash değişti → önceki kanıt bayat, accepted criteria_unmet (check:taskstate)',
    cls: 'stale',
    mod: 'shared/task-state.js :: criterionSatisfied/scope_changed',
    run: () => {
      const runId = 'eski-02';
      const events = runPrefix(runId, 'a-scope').concat([
        ev(runId, 5, 'criterion_added', { criterionId: 'c1', required: true, version: 1 }, 1),
        ev(runId, 6, 'evidence_recorded', { criterionId: 'c1', result: 'passed', testsRun: 2, parseable: true, criterionVersion: 1, sourceHash: 'h1' }, 1),
        ev(runId, 7, 'scope_changed', { sourceHash: 'h2' }, 1),
        ev(runId, 8, 'verify_started', {}, 1),
        ev(runId, 9, 'review_requested', {}, 1),
      ]);
      const st = TS.replay(events);
      must(st.hashes.sourceHash === 'h2' && st.evidence.c1.sourceHash === 'h1', 'kapsam/kanıt özeti ayrışmadı');
      must(TS.criterionSatisfied(st, 'c1') === false, 'değişen kapsam eski kanıtı kabul etti');
      const acc = TS.applyEvent(st, ev(runId, 10, 'accepted', {}, 1));
      must(acc.applied === false && acc.reason === 'criteria_unmet', 'bayat kapsamla kabul: ' + acc.reason);
      return true;
    },
  },
  {
    id: 'ESKI-03',
    desc: 'Eski seq olayı reddedilir (stale_seq) ve durum aynı nesne kalır (check:taskstate)',
    cls: 'stale',
    mod: 'shared/task-state.js :: applyEvent/orderError',
    run: () => {
      const runId = 'eski-03';
      const base = TS.replay(runPrefix(runId, 'a-seq'));
      const oldSeq = { ...ev(runId, 2, 'plan_submitted', {}), eventId: 'eski-seq-yeni-kimlik' };
      const r = TS.applyEvent(base, oldSeq);
      must(r.applied === false && r.reason === 'stale_seq', 'eski seq kabul edildi: ' + r.reason);
      must(r.state === base, 'ret durumu değiştirdi');
      must(base.eventCount === 4 && base.lastSeqByRun[runId] === 4, 'sayaçlar bozuldu');
      return true;
    },
  },
  {
    id: 'ESKI-04',
    desc: 'Eski denemeden gelen olay stale_attempt ile reddedilir, durum değişmez (check:taskstate)',
    cls: 'stale',
    mod: 'shared/task-state.js :: applyEvent/orderError',
    run: () => {
      const runId = 'eski-04';
      const base = TS.replay(runPrefix(runId, 'a-att'));
      const r = TS.applyEvent(base, {
        eventId: 'eski-attempt-olayi',
        runId,
        seq: 5,
        kind: 'evidence_recorded',
        occurredAt: T0 + 5,
        schemaVersion: 1,
        payload: { attempt: 0, criterionId: 'c1', result: 'passed', testsRun: 1, parseable: true, criterionVersion: 1 },
      });
      must(r.applied === false && r.reason === 'stale_attempt', 'eski deneme olayı kabul edildi: ' + r.reason);
      must(r.state === base, 'ret durumu değiştirdi');
      return true;
    },
  },
  {
    id: 'ESKI-05',
    desc: 'Defterde bilinmeyen/eski done sebebi → state unknown; finished bile başarı değil (check:runevents)',
    cls: 'stale',
    mod: 'providers/run-events.js :: stateOf',
    run: () => {
      const done = (reason) => RE.stateOf([{ type: 'done', payload: { reason } }]);
      must(done('harika_bitti').state === 'unknown', 'bilinmeyen sebep başarıya çevrildi');
      must(done('').state === 'unknown', 'boş sebep unknown değil');
      must(done('finished').state === 'in_review', 'finished doğrudan başarı sayıldı');
      must(RE.stateOf([]).state === 'open', 'defter boşken open değil');
      return true;
    },
  },

  // ── diğer (plan §10 riskleri + A08/B03/B04/B05 yolları) ─────────────────
  {
    id: 'TEST-SIFIR',
    desc: 'Sıfır test (Jest "No tests found") → unverified/zero-tests, asla pass (check:testresult)',
    cls: 'other',
    mod: 'providers/test-result.js :: classify',
    run: () => {
      const r = classify({ command: 'npx jest', exitCode: 0, stdout: JEST_ZERO });
      must(r.evidence === 'unverified' && r.reason === 'zero-tests', 'sıfır test kanıt oldu: ' + JSON.stringify(r));
      must(r.testsRun === 0 && r.passed === 0, 'sıfır test sayımları yanlış');
      return true;
    },
  },
  {
    id: 'TEST-BOZUK',
    desc: 'Özet yok/ayrıştırılamaz → unverified/unparseable; sıfırdan farklı çıkış tek başına "fail" değil (check:testresult)',
    cls: 'other',
    mod: 'providers/test-result.js :: classify',
    run: () => {
      const bad = classify({ command: 'npm test', exitCode: 1, stdout: JEST_BAD });
      const zeroOut = classify({ command: 'npm test', exitCode: 0, stdout: '' });
      must(bad.evidence === 'unverified' && bad.reason === 'unparseable', 'bozuk çıktı "fail" sayıldı');
      must(zeroOut.evidence === 'unverified' && zeroOut.reason === 'unparseable', 'boş çıktı kanıt sayıldı');
      must(bad.parseable === false && bad.testsRun === 0, 'ayrıştırılamayan çıktı ayrıştı');
      return true;
    },
  },
  {
    id: 'BUTCE-RET',
    desc: 'Kalanı aşan rezervasyon REDDEDİLİR: insufficient + required, defter değişmez (check:budgetres)',
    cls: 'other',
    mod: 'providers/spend-ledger.js :: reserve',
    run: () => {
      L._reset();
      const root = 'butce-ret';
      L.open({ rootRunId: root, capUsd: 1 });
      must(L.reserve(root, 'a', 0.6).ok === true, 'ilk rezervasyon reddedildi');
      const over = L.reserve(root, 'b', 0.5);
      must(over.ok === false && over.reason === 'insufficient', 'tavan aşan rezervasyon kabul edildi');
      must(over.required === 0.5 && over.remaining === 0.4, 'ret gerekçesi/kalan yanlış');
      const st = L.state(root);
      must(st.entries === 1 && st.reservedUsd === 0.6, 'ret defteri bozdu');
      return true;
    },
  },
  {
    id: 'IADE-CIFT',
    desc: 'İkinci iptal çift iade etmez; settle sonrası iptal de iade etmez (check:budgetres)',
    cls: 'other',
    mod: 'providers/spend-ledger.js :: cancel/settle',
    run: () => {
      L._reset();
      const root = 'iade-cift';
      L.open({ rootRunId: root, capUsd: 1 });
      L.reserve(root, 'x', 0.5);
      const first = L.cancel(root, 'x');
      const second = L.cancel(root, 'x');
      must(first.ok === true && first.refunded === true && first.refundedUsd === 0.5, 'ilk iade yanlış');
      must(second.ok === true && second.refunded === false, 'ikinci iptal çift iade etti');
      must(second.remaining === 1, 'çift iade kalanı şişirdi');
      const late = L.settle(root, 'x', 0.2);
      must(late.ok === true && L.state(root).settledUsd === 0.2, 'geç fatura işlenmedi');
      const afterSettle = L.cancel(root, 'x');
      must(afterSettle.refunded === false && afterSettle.remaining === 0.8, 'settle sonrası iade yapıldı');
      return true;
    },
  },
  {
    id: 'IZIN-BILINMEYEN',
    desc: 'Bilinmeyen profil kimliği read’e düşer; yazma reddedilir ve gerekçe profil kimliği taşır (check:permprofiles)',
    cls: 'other',
    mod: 'providers/perm-profiles.js :: resolveProfile/decide',
    run: () => {
      must(P.resolveProfile('owner') === 'read', 'bilinmeyen profil read’e düşmedi');
      must(P.validProfile('owner') === '', 'bilinmeyen profil geçerli sayıldı');
      const d = P.decide({ profile: 'owner', action: 'write', resource: 'src/a.js' });
      must(d.effect === 'deny' && d.profile === 'read', 'bilinmeyen profille yazıldı: ' + JSON.stringify(d));
      must(d.requestedProfile === 'owner' && /profil: read/.test(d.reason), 'ret gerekçesi profili adlandırmıyor');
      return true;
    },
  },
  {
    id: 'IZIN-GENISLETME',
    desc: 'Alt ajan üst izni genişletemez: istenen isolated, üst read → read; kabuk reddedilir (check:permprofiles)',
    cls: 'other',
    mod: 'providers/perm-profiles.js :: clampProfile/decide',
    run: () => {
      must(P.clampProfile('isolated', 'read') === 'read', 'profil yükseltildi (isolated > read)');
      must(P.clampProfile('edit', 'read') === 'read', 'profil yükseltildi (edit > read)');
      const shell = P.decide({ profile: 'isolated', parentProfile: 'read', action: 'shell', resource: 'ls' });
      must(shell.effect === 'deny' && shell.profile === 'read', 'kabuk çalıştı: ' + JSON.stringify(shell));
      const write = P.decide({ profile: 'isolated', parentProfile: 'edit', action: 'write', resource: 'src/a.js' });
      must(write.effect === 'allow' && write.profile === 'edit', 'geçerli düzenleme daraltılamadı');
      return true;
    },
  },
  {
    id: 'ALAN-ILGISIZ',
    desc: 'İlgisiz dizin çocuk koşuya verilmez: unrelated_dir, kök/dal yok (check:workspaceclaim)',
    cls: 'other',
    mod: 'providers/workspace-claim.js :: verify',
    run: async () => {
      const r = await W.verify(CLAIM(UNRELATED), claimDeps(worktrees([{ path: OTHER_WT, branch: 'remona/sa-2' }])));
      must(r.ok === false && r.reason === 'unrelated_dir', 'ilgisiz dizin kabul edildi: ' + JSON.stringify(r));
      must(r.root === '' && r.repo === null, 'ret sonrası kök/depo taşındı');
      return true;
    },
  },
  {
    id: 'ALAN-DAL',
    desc: 'Kayıt dalı ile canlı HEAD kopuk → wrong_branch, çocuk koşu başlamaz (check:workspaceclaim)',
    cls: 'other',
    mod: 'providers/workspace-claim.js :: verify',
    run: async () => {
      const r = await W.verify(CLAIM(WT), claimDeps(worktrees([{ path: WT, branch: 'remona/sa-1' }])));
      must(r.ok === false && r.reason === 'wrong_branch', 'yanlış dal kabul edildi: ' + JSON.stringify(r));
      must(/dalı tutarsız/.test(r.message), 'ret gerekçesi dalı göstermiyor');
      return true;
    },
  },
  {
    id: 'OLAY-TEKRAR',
    desc: 'Aynı olay iki kez teslim edilirse ikinci etki üretmez; defter satırı da tek kayda iner (check:runid)',
    cls: 'other',
    mod: 'shared/task-state.js :: applyEvent + providers/run-events.js :: parseLines',
    run: () => {
      const runId = 'olay-tekrar';
      const base = TS.replay(runPrefix(runId, 'a-dup'));
      const event = ev(runId, 5, 'criterion_added', { criterionId: 'c1', required: true, version: 1 }, 1);
      const first = TS.applyEvent(base, event);
      const second = TS.applyEvent(first.state, { ...event });
      must(first.applied === true, 'ilk teslim uygulanmadı');
      must(second.applied === false && second.duplicate === true, 'tekrar yeni etki üretti');
      must(second.state === first.state && second.state.eventCount === 5, 'tekrar durumu değiştirdi');
      const line = JSON.stringify({
        v: 2, eventId: 'ayni-kimlik', runId: 'r1', rootRunId: 'r1', taskId: 't1',
        parentRunId: '', attempt: 1, chatId: 'c1', seq: 1, turn: 1,
        type: 'tool_call', payload: { id: 'tc1', name: 'read_file' },
      });
      const parsed = RE.parseLines(line + '\n' + line.replace('"turn":1', '"turn":2') + '\n');
      must(parsed.events.length === 1 && parsed.duplicates === 1, 'defter tekrarı ayıklanmadı');
      return true;
    },
  },
  {
    id: 'ETKI-BELIRSIZ',
    desc: 'Kopma sonrası belirsiz dış etki uzlaşmadan açılmaz; açık onay sonrası bile sonuç unknown (check:taskstate)',
    cls: 'other',
    mod: 'shared/task-state.js :: disconnect/effect_confirmed/unblocked',
    run: () => {
      const runId = 'etki-belirsiz';
      const st = TS.replay(runPrefix(runId, 'a-fx').concat([
        ev(runId, 5, 'effect_dispatched', { effectId: 'fx1', actionId: 'act1', kind: 'push' }, 1),
        ev(runId, 6, 'disconnect', {}, 1),
      ]));
      must(st.phase === 'blocked' && st.blocked.reason === 'unknown_outcome', 'kopma blok üretmedi');
      must(TS.effectReport(st).unknown.join(',') === 'fx1', 'uçuştaki etki bilinmeyen sayılmadı');
      must(TS.outcome(st) === TS.OUTCOMES.UNKNOWN, 'belirsiz etki success üretti');
      const blockedOpen = TS.applyEvent(st, ev(runId, 7, 'unblocked', {}, 1));
      must(blockedOpen.applied === false && blockedOpen.reason === 'effect_unreconciled', 'uzlaşmadan açıldı');
      const confirmed = TS.applyEvent(st, ev(runId, 7, 'effect_confirmed', { effectId: 'fx1' }, 1));
      must(confirmed.applied === true && TS.effectReport(confirmed.state).confirmed.join(',') === 'fx1', 'onay işlenmedi');
      const opened = TS.applyEvent(confirmed.state, ev(runId, 8, 'unblocked', {}, 1));
      must(opened.applied === true && opened.state.phase === 'running', 'uzlaşma sonrası devam etmedi');
      must(TS.outcome(opened.state) === TS.OUTCOMES.UNKNOWN, 'uzlaşma sonrası success sanıldı');
      return true;
    },
  },
  {
    id: 'SONUC-BILINMEZ',
    desc: 'Bilinmeyen sonuç asla success değil: boş görev unknown, ölçütsüz kabul reddedilir (check:taskstate)',
    cls: 'other',
    mod: 'shared/task-state.js :: outcome/applyEvent',
    run: () => {
      const empty = TS.createState();
      must(TS.outcome(empty) === TS.OUTCOMES.UNKNOWN, 'boş görev unknown değil');
      must(TS.successEligible(empty) === false, 'boş görev başarıya uygun');
      const runId = 'sonuc-bilinmez';
      const st = TS.replay(runPrefix(runId, 'a-no').concat([
        ev(runId, 5, 'verify_started', {}, 1),
        ev(runId, 6, 'review_requested', {}, 1),
      ]));
      const acc = TS.applyEvent(st, ev(runId, 7, 'accepted', {}, 1));
      must(acc.applied === false && acc.reason === 'criteria_missing', 'ölçütsüz kabul: ' + acc.reason);
      must(TS.outcome(st) === TS.OUTCOMES.UNKNOWN, 'ölçütsüz görev success');
      return true;
    },
  },
  {
    id: 'YOL-YASAK',
    desc: 'Çalışma alanı dışına yazma (.., sürücü, UNC) reddedilir; iç yol açık kalır (check:permprofiles)',
    cls: 'other',
    mod: 'providers/perm-profiles.js :: decide/insideWorkspace',
    run: () => {
      const deny = (resource) => P.decide({ profile: 'edit', action: 'write', resource });
      for (const bad of ['../gizli.txt', 'C:/Windows/system32/x.txt', '//paylasim/uzak/x.txt']) {
        const d = deny(bad);
        must(d.effect === 'deny', 'yasak yol yazıldı: ' + bad + ' → ' + JSON.stringify(d));
        must(/çalışma alanı dışına/.test(d.detail), 'ret gerekçesi yol değil: ' + d.detail);
      }
      const ok = deny('src/a.js');
      must(ok.effect === 'allow', 'çalışma alanı içi yazma reddedildi');
      return true;
    },
  },
  {
    id: 'CRITIC-SAHTE',
    desc: 'Başarılı kabuk (ls) + "testler geçti" → kanıtsız doğrulama, verdict fail (check:testresult)',
    cls: 'other',
    mod: 'providers/critic.js :: audit',
    run: () => {
      const r = CR.audit({
        summary: 'Testler geçti, hepsi doğrulandı.',
        toolCalls: [{ name: 'bash', status: 'ok', args: { command: 'ls -la' } }],
      });
      must(r.verdict === 'fail', 'başarılı kabuk test kanıtı sayıldı');
      must(r.issues.some((i) => i.code === 'unsupported-test'), 'unsupported-test yok');
      must(r.counts.tests === 0, 'test sayacı yanlış');
      return true;
    },
  },
  {
    id: 'CRITIC-BOS',
    desc: 'Yazan araç çağrısı yokken "düzelttim" iddiası → unsupported-change, verdict fail',
    cls: 'other',
    mod: 'providers/critic.js :: audit',
    run: () => {
      const r = CR.audit({ summary: 'Dosyayı düzelttim.', toolCalls: [] });
      must(r.verdict === 'fail', 'kanıtsız değişiklik geçti');
      must(r.issues.some((i) => i.code === 'unsupported-change'), 'unsupported-change yok');
      must(r.claims.change === true && r.counts.writes === 0, 'iddia/kanıt ayrışmadı');
      return true;
    },
  },
  {
    id: 'KOMUT-TEST-DEGIL',
    desc: 'Test komutu olmayan başarılı kabuk (git status) kanıt sayılmaz; özet "testler: —" der (check:testresult)',
    cls: 'other',
    mod: 'providers/test-result.js :: classify/summarize',
    run: () => {
      const r = classify({ command: 'git status --short', exitCode: 0, stdout: '' });
      must(r.kind === 'non_test' && r.evidence === 'unverified' && r.reason === 'non-test', 'test olmayan komut kanıt oldu');
      must(/kanıt sayılmaz/.test(TR.summarize(r)), 'özet kanıtsızlığı söylemiyor');
      return true;
    },
  },
];

// ══════════════════════════════════════════════════════════════════════════
// KOŞU — hiçbir vaka atlanmaz; `must()` düşen vaka FAIL olarak raporlanır.
// ══════════════════════════════════════════════════════════════════════════
const caseResults = [];
const executed = [];

async function main() {
  console.log(`reMona — negatif senaryo kilidi (B11) · ${CASES.length} vaka · çevrimdışı`);
  for (const c of CASES) {
    let ok = false;
    let why = '';
    try {
      const value = c.run();
      ok = (value && typeof value.then === 'function' ? await value : value) === true;
      if (!ok) why = 'vaka true döndürmedi';
    } catch (e) {
      why = (e && e.message) || String(e);
    }
    executed.push(c.id);
    caseResults.push({ id: c.id, ok, why });
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.id} — ${c.desc}${why ? ' → ' + why : ''}`);
  }

  const casePass = caseResults.filter((r) => r.ok).length;
  console.log(`\nvakalar: ${casePass}/${CASES.length} geçti`);

  // ── katalog kapıları ────────────────────────────────────────────────────
  const gates = [];
  const gate = (id, ok, detail) => {
    gates.push({ id, ok: !!ok, detail: detail || '' });
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${id} — ${detail}`);
  };
  gate('KATALOG-01', CASES.length >= 25, `en az 25 vaka · bugün ${CASES.length}`);
  const ids = CASES.map((c) => c.id);
  gate('KATALOG-02', new Set(ids).size === ids.length, `kimlikler benzersiz · ${new Set(ids).size}/${ids.length}`);
  const badClass = CASES.filter((c) => !(c.cls in CLASSES)).map((c) => c.id);
  gate('KATALOG-03', badClass.length === 0, `tanımlı sınıf · ${badClass.join(',') || 'tamam'}`);
  const missingClasses = MANDATED.filter((cls) => !CASES.some((c) => c.cls === cls));
  gate('KATALOG-04', missingClasses.length === 0,
    `zorunlu beş sınıf kapsandı · eksik: ${missingClasses.join(',') || 'yok'}`);
  gate('KATALOG-05', executed.length === CASES.length && new Set(executed).size === CASES.length,
    `her vaka tam bir kez koştu · ${executed.length}/${CASES.length}`);
  const malformed = CASES.filter((c) => !/^[A-Z][A-Z0-9-]{2,}$/.test(c.id)
    || typeof c.desc !== 'string' || !c.desc
    || typeof c.mod !== 'string' || !c.mod
    || typeof c.run !== 'function').map((c) => c.id || '?');
  gate('KATALOG-06', malformed.length === 0, `kimlik/açıklama/modül/vaka alanları dolu · ${malformed.join(',') || 'tamam'}`);

  // ── sınıf kapsaması tablosu ─────────────────────────────────────────────
  console.log('\n— sınıf kapsaması —');
  const pad = (s, n) => String(s).padEnd(n).slice(0, n);
  console.log(pad('sınıf', 24) + pad('vaka', 6) + 'kimlikler');
  for (const cls of CLASS_ORDER) {
    const list = CASES.filter((c) => c.cls === cls);
    const mark = MANDATED.includes(cls) ? '' : ' (zorunlu değil)';
    console.log(pad(CLASSES[cls] + mark, 24) + pad(list.length, 6) + list.map((c) => c.id).join(', '));
  }

  const gatePass = gates.filter((g) => g.ok).length;
  const total = CASES.length + gates.length;
  const passed = casePass + gatePass;
  console.log(`\n=== ${passed}/${total} geçti ===`);
  if (passed !== total) {
    console.log(`KIRMIZI: ${caseResults.filter((r) => !r.ok).map((r) => r.id)
      .concat(gates.filter((g) => !g.ok).map((g) => g.id)).join(' · ')}`);
  }
  process.exit(passed === total ? 0 : 1);
}

await main();
