#!/usr/bin/env node
// C01 KAPISI — kabul ölçütlerini göreve bağla (Electron'suz, ağsız, saf Node).
//
// NE ÖLÇER:
// 1. ŞEMA — sabit kimlik, doğrulama türü, sorumlu, testRef biçimi; bilinmeyen
//    tür ve yinelenen kimlik REDDEDİLİR. Zorunlu maddede sorumlu zorunludur.
// 2. SÜRÜM — yeniden sıralama değişiklik DEĞİLDİR; içerik değişince madde
//    sürümü artar, küme özeti değişir. Silinen kimlik yeniden kullanılamaz.
// 3. ONAY — onay yalnız aynı `criteriaVersion`a bağlıyken geçerlidir; madde
//    değişince (A→B→A dahil) önceki onay DÜŞER.
// 4. KANIT — eski `criterionVersion` taşıyan kanıt ASLA `satisfied` olamaz;
//    zorunlu/isteğe bağlı ayrımı ve sıfır zorunlu ölçüt (`criteria_missing`)
//    korunur.
// 5. A08 KÖPRÜSÜ — mevcut `criterion_added` olayları durum makinesine
//    beslenir; eski kanıtla `accepted` reddedilir, güncel kanıtla kabul edilir.
// 6. DEFTER — normalleşmiş küme + onay aynı koşu defterine yazılır, replay
//    aynı seti/özeti verir; ikinci defter yoktur.
// 7. CLI — `remona run <runId>` ölçüt bölümünü basar; `--json` aynı raporu
//    `criteria` alanında taşır. Değişen küme, önceki onayı CLI'da GEÇERSİZ
//    gösterir (aynı taskId).
//
// Kullanım: node tools/criteria-check.mjs [--app <dizin>]
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const appFlag = argv.indexOf('--app');
const appDir = appFlag >= 0 && argv[appFlag + 1]
  ? path.resolve(argv[appFlag + 1])
  : path.resolve(import.meta.dirname, '..');

const C = require(path.join(appDir, 'providers', 'criteria.js'));
const TS = require(path.join(appDir, 'shared', 'task-state.js'));
const RE = require(path.join(appDir, 'providers', 'run-events.js'));
const agent = require(path.join(appDir, 'providers', 'agent.js'));

let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}`); return; }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
};
const section = (t) => console.log(`— ${t} —`);

// Senaryo tablosu: final raporda "senaryo → beklenen → gerçek" olarak
// kullanılır; her satır bir DAVRANIŞ iddiasıdır, PASS satırına ek olarak.
const scenarios = [];
const scenario = (name, expected, actual) => scenarios.push({ name, expected, actual });

const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── örnek küme ─────────────────────────────────────────────────────────────
const K1 = {
  criterionId: 'K1', required: true, kind: 'hidden-test',
  testRef: 'tests/k1.test.js::bos-girdi', reviewer: 'kalite', text: 'Boş girdi hata vermeli',
};
const F1 = {
  criterionId: 'F1', required: true, kind: 'forbidden-path',
  testRef: 'secrets/**', reviewer: 'guven',
};
const K2 = {
  criterionId: 'K2', required: false, kind: 'human',
  testRef: 'gozden gecir', reviewer: 'insan',
};

const base = C.defineSet([K1, F1, K2]);
check('temel küme: 3 madde, 2 zorunlu, sürüm üretildi',
  base.ok && base.set.totalCount === 3 && base.set.requiredCount === 2
  && /^cv1-[0-9a-f]{16}$/.test(base.set.criteriaVersion),
  base.ok ? `${base.set.totalCount}/${base.set.requiredCount}/${base.set.criteriaVersion}` : base.error);
check('temel küme: kimliğe göre sıralı (F1, K1, K2)',
  base.ok && base.set.criteria.map((c) => c.criterionId).join(',') === 'F1,K1,K2',
  base.ok ? base.set.criteria.map((c) => c.criterionId).join(',') : '');
scenario('temel küme', '2 zorunlu · cv1-…', base.ok ? `${base.set.requiredCount} zorunlu · ${base.set.criteriaVersion}` : base.error);

// K1'i sürüm 2'ye taşıyan değişiklik (içerik değişti).
const changed = C.changeSet(base.set, [
  Object.assign({}, K1, { testRef: 'tests/k1.test.js::sinir' }), F1, K2,
]);
check('içerik değişikliği: yalnız K1 değişti, sürüm 1→2',
  changed.ok && changed.changes.length === 1
  && changed.changes[0].criterionId === 'K1' && changed.changes[0].change === 'changed'
  && changed.changes[0].fromVersion === 1 && changed.changes[0].toVersion === 2,
  changed.ok ? JSON.stringify(changed.changes) : changed.error);
check('içerik değişikliği: küme özeti DEĞİŞTİ',
  changed.ok && changed.digestChanged === true
  && changed.criteriaVersion !== base.set.criteriaVersion,
  changed.ok ? changed.previousCriteriaVersion + '→' + changed.criteriaVersion : '');
scenario('madde içeriği değişti', 'K1 sürüm 2 · küme özeti değişti',
  changed.ok ? `K1 v2 · ${changed.criteriaVersion}` : changed.error);

// Sıra değişikliği: aynı üç madde, farklı dizi sırası.
const reordered = C.changeSet(base.set, [K2, F1, K1]);
check('yeniden sıralama: değişiklik YOK, sürümler ve özet aynı',
  reordered.ok && reordered.changes.length === 0
  && reordered.criteriaVersion === base.set.criteriaVersion
  && reordered.set.criteria.every((c) => c.version === 1),
  reordered.ok ? `${reordered.changes.length} değişiklik · ${reordered.criteriaVersion}` : reordered.error);
scenario('yeniden sıralama', '0 değişiklik · aynı cv1 özeti',
  reordered.ok ? `${reordered.changes.length} değişiklik · ${reordered.criteriaVersion}` : reordered.error);

// A→B→A: sürüm 3 olur, eski onay geri gelmez.
const reverted = C.changeSet(changed.set, [K1, F1, K2]);
check('içerik geri alındı: sürüm 3 (1 değil), özet ilk sürümden farklı',
  reverted.ok && reverted.changes[0].toVersion === 3
  && reverted.criteriaVersion !== base.set.criteriaVersion,
  reverted.ok ? `K1 v${reverted.changes[0].toVersion} · ${reverted.criteriaVersion}` : reverted.error);

// ── şema reddi ─────────────────────────────────────────────────────────────
section('şema');
{
  const cases = [
    ['bilinmeyen tür', [Object.assign({}, K1, { kind: 'manual' })], 'unknown_kind'],
    ['yinelenen kimlik', [K1, Object.assign({}, F1, { criterionId: 'K1' })], 'duplicate_criterion'],
    ['zorunlu maddede sorumlu yok', [Object.assign({}, K1, { reviewer: '' })], 'bad_reviewer'],
    ['geçersiz kimlik', [Object.assign({}, K1, { criterionId: '__proto__' })], 'bad_criterion_id'],
    ['gizli test ref boşluklu', [Object.assign({}, K1, { testRef: 'tests/a b.test.js' })], 'bad_test_ref'],
    ['required boolean değil', [Object.assign({}, K1, { required: 'evet' })], 'bad_required'],
    ['sürüm geçersiz', [Object.assign({}, K1, { version: 0 })], 'bad_version'],
  ];
  for (const [label, list, want] of cases) {
    const res = C.defineSet(list);
    check(`şema (${label}): ${want}`, res.ok === false && res.error === want, res.ok ? 'kabul edildi' : res.error);
  }
  scenario('şema reddi', '7 geçersiz kayıt reddedildi', fails.length === 0 ? '7/7 reddedildi' : 'bkz. FAIL');
  const optionalNoReviewer = C.defineSet([Object.assign({}, K2, { reviewer: '' })]);
  check('isteğe bağlı maddede sorumlu boş olabilir', optionalNoReviewer.ok === true);
  const prior = C.defineSet([K1], { retiredIds: ['K1'] });
  check('emekli kimlik defineSet ile yeniden kullanılamaz',
    prior.ok === false && prior.error === 'criterion_reused', prior.ok ? 'kabul edildi' : prior.error);
}

// ── onay ───────────────────────────────────────────────────────────────────
section('onay');
const approvalA = C.approvalFor(base.set, 'kalite', 1700000000000);
check('onay: küme sürümüne bağlı kayıt üretildi',
  approvalA.ok && approvalA.approval.criteriaVersion === base.set.criteriaVersion
  && approvalA.approval.approvedBy === 'kalite' && approvalA.approval.approvedAt === 1700000000000,
  approvalA.ok ? JSON.stringify(approvalA.approval) : approvalA.error);
const validA = C.checkApproval(base.set, approvalA.approval);
check('onay: aynı sürümde GEÇERLİ', validA.ok && validA.state === 'valid' && validA.valid === true);
const invalidAfterChange = C.checkApproval(changed.set, approvalA.approval);
check('onay: madde değişince GEÇERSİZ (criteria_changed)',
  invalidAfterChange.ok && invalidAfterChange.state === 'invalid'
  && invalidAfterChange.valid === false && invalidAfterChange.reason === 'criteria_changed',
  invalidAfterChange.ok ? invalidAfterChange.state + '/' + invalidAfterChange.reason : invalidAfterChange.error);
const invalidAfterRevert = C.checkApproval(reverted.set, approvalA.approval);
check('onay: içerik A→B→A dönse de GEÇERSİZ kalır',
  invalidAfterRevert.ok && invalidAfterRevert.state === 'invalid'
  && invalidAfterRevert.reason === 'criteria_changed');
const validAfterReorder = C.checkApproval(reordered.set, approvalA.approval);
check('onay: yalnız sıra değişince GEÇERLİ kalır',
  validAfterReorder.ok && validAfterReorder.state === 'valid');
const noneApproval = C.checkApproval(base.set, null);
check('onay: kayıt yoksa state none (geçerli değil)',
  noneApproval.ok && noneApproval.state === 'none' && noneApproval.reason === 'approval_missing');
const badApproval = C.checkApproval(base.set, { criteriaVersion: base.set.criteriaVersion });
check('onay: bozuk kayıt GEÇERSİZ (bad_approval)',
  badApproval.ok && badApproval.state === 'invalid' && badApproval.reason === 'bad_approval');
scenario('onay düşmesi', 'değişen kümede eski onay invalid/criteria_changed',
  invalidAfterChange.ok ? `${invalidAfterChange.state}/${invalidAfterChange.reason}` : invalidAfterChange.error);

// İsteğe bağlı madde değişikliği zorunlu özeti değiştirmez (belgelenmiş sınır).
const optChanged = C.changeSet(base.set, [K1, F1, Object.assign({}, K2, { testRef: 'yeniden gozden gecir' })]);
check('isteğe bağlı değişiklik: madde sürümü artar, ZORUNLU özet aynı kalır',
  optChanged.ok && optChanged.changes.length === 1
  && optChanged.changes[0].toVersion === 2
  && optChanged.criteriaVersion === base.set.criteriaVersion,
  optChanged.ok ? `K2 v${optChanged.changes[0].toVersion} · ${optChanged.criteriaVersion}` : optChanged.error);

// Silme + yeniden kullanım reddi.
const removed = C.changeSet(base.set, [K1, F1]);
check('silme: K2 removed, retiredIds içinde',
  removed.ok && removed.changes.some((c) => c.criterionId === 'K2' && c.change === 'removed')
  && removed.set.retiredIds.indexOf('K2') >= 0,
  removed.ok ? JSON.stringify(removed.changes) : removed.error);
const reuse = C.changeSet(removed.set, [K1, F1, K2]);
check('silinen kimlik aynı akışta yeniden eklenemez (criterion_reused)',
  reuse.ok === false && reuse.error === 'criterion_reused', reuse.ok ? 'kabul edildi' : reuse.error);

// ── kanıt raporu ───────────────────────────────────────────────────────────
section('kanıt');
const E = (over) => Object.assign({
  criterionId: 'K1', criterionVersion: 1, result: 'passed', testsRun: 3,
  skipped: false, parseable: true,
}, over || {});

const okReport = C.report(base.set, {
  K1: E({}),
  F1: E({ criterionId: 'F1', testsRun: 1 }),
  K2: E({ criterionId: 'K2', kind: 'human', result: 'passed', approvedBy: 'insan', parseable: undefined }),
});
check('kanıt: tüm zorunlu maddeler güncel sürümle karşılandı → accepted',
  okReport.ok && okReport.status === 'accepted' && okReport.requiredMissing.length === 0
  && okReport.satisfied === 3,
  okReport.ok ? okReport.status + '/' + okReport.satisfied : okReport.error);
check('kanıt: yasak yol (forbidden-path) da sıfır testle kanıt SAYILMAZ (A08 ile aynı)',
  C.report(base.set, { K1: E({}), F1: E({ criterionId: 'F1', testsRun: 0 }) }).items
    .find((i) => i.criterionId === 'F1').reason === 'zero-tests');
check('kanıt: insan onayı approvedBy ile tatmin olur',
  okReport.ok && okReport.items.find((i) => i.criterionId === 'K2').status === 'satisfied');
// ZORUNLU vs İSTEĞE BAĞLI: isteğe bağlı maddenin kanıtı yoksa/düştüyse kabul
// yine mümkündür; yalnız ZORUNLU maddeler kapıyı tutar.
const optionalMissing = C.report(base.set, {
  K1: E({}), F1: E({ criterionId: 'F1', testsRun: 1 }),
});
check('kanıt: isteğe bağlı kanıt yoksa zorunlular doluysa accepted',
  optionalMissing.ok && optionalMissing.status === 'accepted' && optionalMissing.missing === 1,
  optionalMissing.ok ? `${optionalMissing.status}/eksik=${optionalMissing.missing}` : optionalMissing.error);
const optionalFailed = C.report(base.set, {
  K1: E({}), F1: E({ criterionId: 'F1', testsRun: 1 }),
  K2: E({ criterionId: 'K2', result: 'failed' }),
});
check('kanıt: isteğe bağlı DÜŞEN madde kabulü engellemez (zorunlular dolu)',
  optionalFailed.ok && optionalFailed.status === 'accepted' && optionalFailed.unsatisfied === 1,
  optionalFailed.ok ? `${optionalFailed.status}/başarısız=${optionalFailed.unsatisfied}` : optionalFailed.error);

const oldEvidence = C.report(changed.set, {
  K1: E({ criterionVersion: 1 }),
  F1: E({ criterionId: 'F1', testsRun: 1 }),
  K2: E({ criterionId: 'K2', approvedBy: 'insan' }),
});
check('kanıt: ESKİ sürüm (v1) kanıtı v2 maddeyi ASLA tatmin etmez',
  oldEvidence.ok && oldEvidence.status === 'criteria_unmet'
  && oldEvidence.items.find((i) => i.criterionId === 'K1').status === 'unverified'
  && oldEvidence.items.find((i) => i.criterionId === 'K1').reason === 'stale-criterion-version'
  && oldEvidence.requiredMissing.indexOf('K1') >= 0,
  oldEvidence.ok ? JSON.stringify(oldEvidence.items.find((i) => i.criterionId === 'K1')) : oldEvidence.error);
scenario('eski sürüm kanıtı', 'K1 v1 kanıtı, K1 v2 → unverified/stale-criterion-version',
  oldEvidence.ok ? oldEvidence.items.find((i) => i.criterionId === 'K1').status + '/' + oldEvidence.items.find((i) => i.criterionId === 'K1').reason : 'hata');

const failed = C.report(changed.set, { K1: E({ criterionVersion: 2, result: 'failed' }) });
check('kanıt: düşen test → unsatisfied',
  failed.ok && failed.items.find((i) => i.criterionId === 'K1').status === 'unsatisfied'
  && failed.unsatisfied === 1);
const skipped = C.report(changed.set, { K1: E({ criterionVersion: 2, skipped: true }) });
check('kanıt: atlanan komut → unverified',
  skipped.ok && skipped.items.find((i) => i.criterionId === 'K1').status === 'unverified'
  && skipped.items.find((i) => i.criterionId === 'K1').reason === 'skipped');
const zero = C.report(changed.set, { K1: E({ criterionVersion: 2, testsRun: 0 }) });
check('kanıt: sıfır test → unverified',
  zero.ok && zero.items.find((i) => i.criterionId === 'K1').reason === 'zero-tests');
const unparseable = C.report(changed.set, { K1: E({ criterionVersion: 2, parseable: false }) });
check('kanıt: ayrıştırılamayan sonuç → unverified',
  unparseable.ok && unparseable.items.find((i) => i.criterionId === 'K1').reason === 'unparseable');
const wrongId = C.report(base.set, { K1: E({ criterionId: 'F1' }) });
check('kanıt: başka maddeye ait kanıt → unverified',
  wrongId.ok && wrongId.items.find((i) => i.criterionId === 'K1').reason === 'evidence-mismatch');
const humanNoApprover = C.report(base.set, { K2: E({ criterionId: 'K2', result: 'passed', parseable: undefined }) });
check('kanıt: insan onayında approvedBy yoksa → unverified',
  humanNoApprover.ok && humanNoApprover.items.find((i) => i.criterionId === 'K2').reason === 'approver-required');

// Sıfır zorunlu ölçüt: asla accepted değil.
const onlyOptional = C.defineSet([K2]);
const missing = C.report(onlyOptional.set, { K2: E({ criterionId: 'K2', approvedBy: 'insan' }) }, { approval: C.approvalFor(onlyOptional.set, 'kalite', 1).approval });
check('sıfır zorunlu ölçüt: criteria_missing (ASLA accepted)',
  missing.ok && missing.status === 'criteria_missing' && missing.criteriaMissing === true
  && missing.status !== 'accepted',
  missing.ok ? missing.status : missing.error);
scenario('zorunlu ölçüt yok', 'criteria_missing · accepted DEĞİL',
  missing.ok ? `${missing.status} · criteriaMissing=${missing.criteriaMissing}` : missing.error);

// Onay geçersizse tüm maddeler dolu olsa da accepted değil.
const approvalInvalidReport = C.report(changed.set, {
  K1: E({ criterionVersion: 2 }), F1: E({ criterionId: 'F1', testsRun: 1 }), K2: E({ criterionId: 'K2', approvedBy: 'insan' }),
}, { approval: approvalA.approval });
check('onay geçersiz: maddeler dolu olsa da rapor approval_invalid (accepted değil)',
  approvalInvalidReport.ok && approvalInvalidReport.status === 'approval_invalid'
  && approvalInvalidReport.approval.state === 'invalid'
  && approvalInvalidReport.approval.reason === 'criteria_changed',
  approvalInvalidReport.ok ? approvalInvalidReport.status : approvalInvalidReport.error);
scenario('onay geçersiz raporu', 'approval_invalid · accepted değil',
  approvalInvalidReport.ok ? approvalInvalidReport.status : approvalInvalidReport.error);

// ── A08 köprüsü: mevcut criterion_added olayları ──────────────────────────
section('A08 köprüsü');
{
  const setV2 = changed.set; // K1 v2, F1 v1, K2 v1
  const added = C.criterionAddedEvents(setV2, { runId: 'a08-run', attempt: 1, startSeq: 5, occurredAt: 1700000000000 });
  check('A08: criterion_added olayları üretildi (3 madde)',
    added.ok && added.events.length === 3
    && added.events.every((e) => e.kind === 'criterion_added' && e.schemaVersion === 1)
    && added.events[1].payload.criterionId === 'K1' && added.events[1].payload.version === 2,
    added.ok ? added.events.map((e) => e.payload.criterionId + ':v' + e.payload.version).join(',') : added.error);

  function a08Run(evidenceVersion) {
    const defs = [
      { kind: 'task_created', payload: { attempt: 0, taskId: 'gorev-c01', rootRunId: 'a08-run' } },
      { kind: 'plan_submitted', payload: { attempt: 0 } },
      { kind: 'plan_approved', payload: { attempt: 0 } },
      { kind: 'attempt_started', payload: { attempt: 1, attemptId: 'a1' } },
    ];
    let seq = 1;
    const events = defs.map((d) => ({
      eventId: 'a08-e' + (seq), runId: 'a08-run', seq: seq++, kind: d.kind,
      occurredAt: 1700000000000, schemaVersion: 1, payload: d.payload,
    }));
    for (const ev of added.events) {
      events.push(Object.assign({}, ev, { seq: seq++, eventId: ev.eventId }));
    }
    events.push({
      eventId: 'a08-e' + seq, runId: 'a08-run', seq: seq++, kind: 'evidence_recorded',
      occurredAt: 1700000000000, schemaVersion: 1,
      payload: {
        attempt: 1, criterionId: 'K1', result: 'passed', testsRun: 3,
        skipped: false, parseable: true, criterionVersion: evidenceVersion,
        sourceHash: 'src-1', patchHash: 'patch-1', environmentHash: 'env-1', testHash: 'test-1',
      },
    });
    // İkinci ZORUNLU madde (F1) için de kanıt: A08 tüm zorunlu maddeleri ister.
    events.push({
      eventId: 'a08-e' + seq, runId: 'a08-run', seq: seq++, kind: 'evidence_recorded',
      occurredAt: 1700000000000, schemaVersion: 1,
      payload: {
        attempt: 1, criterionId: 'F1', result: 'passed', testsRun: 1,
        skipped: false, parseable: true, criterionVersion: 1,
        sourceHash: 'src-1', patchHash: 'patch-1', environmentHash: 'env-1', testHash: 'test-1',
      },
    });
    events.push({ eventId: 'a08-e' + seq, runId: 'a08-run', seq: seq++, kind: 'scope_changed', occurredAt: 1700000000000, schemaVersion: 1, payload: { attempt: 1, sourceHash: 'src-1', patchHash: 'patch-1', environmentHash: 'env-1', testHash: 'test-1' } });
    events.push({ eventId: 'a08-e' + seq, runId: 'a08-run', seq: seq++, kind: 'verify_started', occurredAt: 1700000000000, schemaVersion: 1, payload: { attempt: 1 } });
    events.push({ eventId: 'a08-e' + seq, runId: 'a08-run', seq: seq++, kind: 'review_requested', occurredAt: 1700000000000, schemaVersion: 1, payload: { attempt: 1 } });
    const acceptedEv = { eventId: 'a08-e' + seq, runId: 'a08-run', seq, kind: 'accepted', occurredAt: 1700000000000, schemaVersion: 1, payload: { attempt: 1 } };
    const before = TS.replay(events);
    const res = TS.applyEvent(before, acceptedEv);
    return { before, res };
  }

  const staleRun = a08Run(1);
  check('A08: eski kanıt (v1) ile accepted REDDEDİLİR (criteria_unmet)',
    staleRun.res.applied === false && staleRun.res.reason === 'criteria_unmet'
    && staleRun.res.state.phase === TS.STATES.IN_REVIEW,
    staleRun.res.reason + '/' + staleRun.res.state.phase);
  check('A08: eski kanıtla sonuç ASLA success değil',
    TS.outcome(staleRun.before) !== TS.OUTCOMES.SUCCESS
    && TS.outcome(staleRun.res.state) === TS.OUTCOMES.UNKNOWN);
  const freshRun = a08Run(2);
  check('A08: güncel kanıt (v2) ile accepted/success',
    freshRun.res.applied === true && freshRun.res.state.phase === TS.STATES.ACCEPTED
    && TS.outcome(freshRun.res.state) === TS.OUTCOMES.SUCCESS,
    freshRun.res.reason + '/' + freshRun.res.state.phase);
  scenario('A08 eski kanıt', 'accepted reddedilir · criteria_unmet',
    staleRun.res.reason + '/' + staleRun.res.state.phase);
  scenario('A08 güncel kanıt', 'accepted/success', freshRun.res.state.phase + '/' + TS.outcome(freshRun.res.state));
}

// ── agent bağlama: doğrulama + defter olayları ────────────────────────────
section('agent bağlama');
{
  const emitted = [];
  const bound = agent.bindRunCriteria(
    { model: 'm', task: 'x', run_id: 'agent-run', criteria: [K1, F1] },
    (type, payload) => emitted.push({ type, payload }),
    () => {},
  );
  check('agent: geçerli küme bağlandı (2 zorunlu)',
    !!bound && bound.set.requiredCount === 2 && bound.set.criteriaVersion === C.defineSet([K1, F1]).set.criteriaVersion,
    bound ? String(bound.set.requiredCount) : 'bağlanmadı');
  check('agent: criteria + 2 criterion_added olayı yayıldı',
    emitted.length === 3 && emitted[0].type === 'criteria'
    && emitted[0].payload.criteriaVersion === bound.set.criteriaVersion
    && emitted.filter((e) => e.type === 'criterion_added').length === 2,
    emitted.map((e) => e.type).join(','));
  scenario('agent bağlama', 'criteria + 2 criterion_added', emitted.map((e) => e.type).join(','));

  const emitted2 = [];
  const appr2 = C.approvalFor(bound.set, 'kalite', 1700000000000);
  const bound2 = agent.bindRunCriteria({
    model: 'm', task: 'x', run_id: 'agent-run',
    criteria: [K1, F1], criteria_version: bound.set.criteriaVersion,
    criteria_approval: appr2.approval,
  }, (type, payload) => emitted2.push({ type, payload }), () => {});
  check('agent: criteria_version eşleşince kabul + onay olayı',
    !!bound2 && bound2.approval && bound2.approval.approvedBy === 'kalite'
    && emitted2.some((e) => e.type === 'criteria_approval' && e.payload.approvedBy === 'kalite'),
    emitted2.map((e) => e.type).join(','));

  const zeroEmitted = [];
  const zeroBound = agent.bindRunCriteria(
    { model: 'm', task: 'x', criteria: [K2] },
    (type, payload) => zeroEmitted.push({ type, payload }),
    () => {},
  );
  check('agent: sıfır zorunlu ölçüt raporu criteria_missing',
    !!zeroBound && zeroBound.report && zeroBound.report.status === 'criteria_missing'
    && zeroEmitted.some((e) => e.type === 'criteria' && e.payload.report.status === 'criteria_missing'),
    zeroBound && zeroBound.report ? zeroBound.report.status : 'rapor yok');

  const throws = (req) => {
    try { agent.bindRunCriteria(req, () => {}, () => {}); return ''; } catch (e) { return String((e && e.message) || e); }
  };
  const badKind = throws({ criteria: [Object.assign({}, K1, { kind: 'manual' })] });
  check('agent: geçersiz tür koşuyu reddeder (unknown_kind)',
    /kabul ölçütleri geçersiz/.test(badKind) && /unknown_kind/.test(badKind), badKind);
  const badVersion = throws({ criteria: [K1, F1], criteria_version: 'cv1-0000000000000000' });
  check('agent: criteria_version uyuşmazlığı koşuyu reddeder',
    /sürümü uyuşmuyor/.test(badVersion), badVersion);
  const versionOnly = throws({ criteria_version: 'cv1-0000000000000000' });
  check('agent: küme yokken criteria_version reddedilir',
    /listesi yok/.test(versionOnly), versionOnly);
  const approvalOnly = throws({ criteria_approval: appr2.approval });
  check('agent: küme yokken onay reddedilir', /listesi yok/.test(approvalOnly), approvalOnly);
  // Onay kaydı criteriaVersion TAŞIMAK ZORUNDA (plan §05 Onay sözleşmesi).
  const approvalNoVersion = throws({
    criteria: [K1], criteria_approval: { approvedBy: 'kalite', approvedAt: 1 },
  });
  check('agent: criteriaVersion taşımayan onay reddedilir',
    /kabul onayı geçersiz/.test(approvalNoVersion) && /criteriaVersion/.test(approvalNoVersion),
    approvalNoVersion);
}

// ── defter: küme + onay round-trip ────────────────────────────────────────
section('defter');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c01-'));
const chatId = 'sohbet-c01';
const runA = 'run-c01-a';
const runB = 'run-c01-b';

function writeRun(runId, set, approval) {
  const ledger = RE.createLedger({ root: tmpRoot, chatId, runId, taskId: 'gorev-c01' });
  const rep = C.report(set, {}, approval ? { approval } : {});
  ledger.emit('criteria', {
    criteriaVersion: set.criteriaVersion,
    criteria: set.criteria,
    retiredIds: set.retiredIds,
    report: rep,
  });
  if (approval) ledger.emit('criteria_approval', approval);
  const added = C.criterionAddedEvents(set, { runId, attempt: 1 });
  for (const ev of added.events) ledger.emit('criterion_added', ev.payload);
  ledger.emit('done', { reason: 'finished', steps: 1, tool_calls: 0, duration_ms: 10 });
  return ledger;
}

const ledgerA = writeRun(runA, base.set, approvalA.approval);
const ledgerB = writeRun(runB, changed.set, approvalA.approval); // ESKİ onay, DEĞİŞEN küme

const projA = RE.replayProject({ file: ledgerA.file });
check('defter: meta.criteria küme özetini ve maddeleri korur',
  projA.meta.criteria && projA.meta.criteria.criteriaVersion === base.set.criteriaVersion
  && same(projA.meta.criteria.criteria, base.set.criteria),
  projA.meta.criteria ? projA.meta.criteria.criteriaVersion : 'yok');
check('defter: criterion_added satırları meta.criteriaEvents içinde',
  Array.isArray(projA.meta.criteriaEvents) && projA.meta.criteriaEvents.length === 3,
  projA.meta.criteriaEvents ? String(projA.meta.criteriaEvents.length) : 'yok');
check('defter: run.criteria özeti zorunlu/isteğe bağlı sayılarını taşır',
  projA.run.criteria && projA.run.criteria.required === 2
  && projA.run.criteria.optional === 1 && projA.run.criteria.criteriaMissing === false,
  projA.run.criteria ? JSON.stringify({ r: projA.run.criteria.required, o: projA.run.criteria.optional }) : 'yok');
check('defter: replay iki kez AYNI sonucu verir (idempotent)',
  same(RE.replayProject({ file: ledgerA.file }).meta.criteria, projA.meta.criteria));
{
  const raw = RE.replay({ file: ledgerA.file });
  const taskEvents = C.taskEventsFromLedger(raw.events, { startSeq: 5 });
  // Gerçekçi A08 durumu: plan onaylandı, deneme 1 açık; ölçüt satırları
  // defterden gelir (seq 5..7). Köprü attempt alanını satırdan taşır.
  const seed = [
    { eventId: 'seed-1', runId: runA, seq: 1, kind: 'task_created', occurredAt: 1, schemaVersion: 1, payload: { attempt: 0, taskId: 'gorev-c01', rootRunId: runA } },
    { eventId: 'seed-2', runId: runA, seq: 2, kind: 'plan_submitted', occurredAt: 1, schemaVersion: 1, payload: { attempt: 0 } },
    { eventId: 'seed-3', runId: runA, seq: 3, kind: 'plan_approved', occurredAt: 1, schemaVersion: 1, payload: { attempt: 0 } },
    { eventId: 'seed-4', runId: runA, seq: 4, kind: 'attempt_started', occurredAt: 1, schemaVersion: 1, payload: { attempt: 1, attemptId: 'a1' } },
  ];
  let st = TS.replay(seed);
  let bridgeApplied = 0;
  for (const ev of taskEvents) {
    const res = TS.applyEvent(st, ev);
    if (res.applied) bridgeApplied += 1;
    st = res.state;
  }
  const rep = TS.criteriaReport(st);
  check('defter: criterion_added satırları A08 durumuna çevrildi',
    taskEvents.length === 3 && bridgeApplied === 3 && rep.required === 2 && st.criteria.K1.version === 1,
    `${taskEvents.length} olay · uygulanan ${bridgeApplied} · zorunlu ${rep.required}`);
}
scenario('defter round-trip', 'meta.criteria = yazılan küme · 3 criterion_added',
  projA.meta.criteria ? `${projA.meta.criteria.criteriaVersion} · ${projA.meta.criteriaEvents.length} satır` : 'yok');

// ── CLI: ölçüt bölümü + onay düşmesi ──────────────────────────────────────
section('CLI');
const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c01-ud-'));

function runCli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(appDir, 'bin', 'remona.js'), ...args], {
      env: {
        ...process.env,
        REMONA_USER_DATA: userRoot,
        REMONA_UI_SURFACE: 'classic',
        NO_COLOR: '1',
      },
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* çıktı */ } }, 30000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ status: -1, stdout, stderr: stderr + String(e.message) }); });
  });
}

const cliA = await runCli(['run', runA, '--dir', tmpRoot, '--no-color']);
check('CLI: çıkış kodu 0', cliA.status === 0, 'status=' + cliA.status + (cliA.stderr ? ' · ' + cliA.stderr.slice(0, 160) : ''));
check('CLI: ölçüt bölümü basıldı (sürüm + onay + madde durumu)',
  /ölçütler:/.test(cliA.stdout) && cliA.stdout.includes(base.set.criteriaVersion)
  && /onay: geçerli/.test(cliA.stdout) && /kanıt yok/.test(cliA.stdout)
  && /ölçüt durumu:/.test(cliA.stdout),
  cliA.stdout.split(/\r?\n/).filter((l) => /ölçüt/.test(l)).join(' | ').slice(0, 300));

const cliB = await runCli(['run', runB, '--dir', tmpRoot, '--no-color']);
check('CLI: değişen küme + eski onay → onay GEÇERSİZ görünür',
  /onay: GEÇERSİZ/.test(cliB.stdout) && /criteria_changed/.test(cliB.stdout)
  && /ölçüt durumu: approval_invalid/.test(cliB.stdout),
  cliB.stdout.split(/\r?\n/).filter((l) => /onay|ölçüt durumu/.test(l)).join(' | ').slice(0, 300));
scenario('CLI onay düşmesi', 'onay: GEÇERSİZ · ölçüt durumu approval_invalid',
  (/onay: GEÇERSİZ/.test(cliB.stdout) ? 'GEÇERSİZ' : 'geçerli') + ' · '
  + ((/ölçüt durumu: ([a-z_]+)/.exec(cliB.stdout) || [])[1] || 'yok'));

const cliJson = await runCli(['run', runB, '--dir', tmpRoot, '--json']);
let jsonReport = null;
try {
  const lines = cliJson.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  jsonReport = JSON.parse(lines[lines.length - 1]);
} catch { /* FAIL aşağıda */ }
check('CLI --json: criteria raporu makine okunur',
  !!jsonReport && jsonReport.criteria
  && jsonReport.criteria.status === 'approval_invalid'
  && jsonReport.criteria.required === 2
  && jsonReport.criteria.approval.state === 'invalid'
  && jsonReport.criteria.criteriaVersion === changed.criteriaVersion,
  jsonReport && jsonReport.criteria ? jsonReport.criteria.status : 'JSON yok');
check('CLI --json: onay kaydı ÖNCEKİ küme sürümünü taşır',
  !!jsonReport && jsonReport.criteria.approval.criteriaVersion === base.set.criteriaVersion,
  jsonReport && jsonReport.criteria ? jsonReport.criteria.approval.criteriaVersion : 'yok');
scenario('CLI JSON', 'criteria.status=approval_invalid · approval.criteriaVersion=eski',
  jsonReport && jsonReport.criteria ? `${jsonReport.criteria.status} · ${jsonReport.criteria.approval.criteriaVersion}` : 'JSON yok');

// ── sonuç kartı: masaüstü okuma yüzeyi ────────────────────────────────────
section('sonuç kartı');
{
  const vm = await import('node:vm');
  const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const START = '// >>> resultcard-model';
  const END = '// <<< resultcard-model';
  const a = appSrc.indexOf(START);
  const b = appSrc.indexOf(END);
  const lineEnd = a >= 0 ? appSrc.indexOf('\n', a) : -1;
  const block = a >= 0 && b > a && lineEnd > a ? appSrc.slice(lineEnd + 1, b) : '';
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const sandbox = {
    window: {},
    ICON: (name) => `<svg data-icon="${name}"></svg>`,
    esc,
    fmtSecs: (ms) => Math.round(ms / 1000) + ' sn',
    diffChipHTML: () => '',
    rfStatChip: () => '',
  };
  vm.createContext(sandbox);
  let rc = null;
  let vmErr = '';
  try {
    vm.runInContext(
      block + '\n;globalThis.__rc = { resultCardModel, resultCardHTML };',
      sandbox,
      { filename: 'renderer/app.js#resultcard-model' },
    );
    rc = sandbox.__rc;
  } catch (e) { vmErr = String((e && e.message) || e); }
  check('kart: resultcard-model bloğu vm\'de çalıştı', !!rc, vmErr);

  if (rc) {
    const testRec = {
      kind: 'test', runner: 'npm', testsRun: 1, passed: 1, failed: 0, skipped: 0,
      parseable: true, exitCode: 0, evidence: 'pass', reason: 'ok',
    };
    const timeline = [{ kind: 'tool', id: 't1', name: 'bash', status: 'ok', display: 'bash', output: 'ok', testResult: testRec }];
    const acceptedReport = C.report(base.set, {
      K1: E({}), F1: E({ criterionId: 'F1', testsRun: 1 }),
      K2: E({ criterionId: 'K2', approvedBy: 'insan' }),
    }, { approval: approvalA.approval });
    const msgOk = {
      role: 'assistant',
      meta: {
        agent: { reason: 'finished', steps: 1, tool_calls: 1, duration_ms: 10 },
        criteria: { criteriaVersion: base.set.criteriaVersion, criteria: base.set.criteria },
        criteriaApproval: approvalA.approval,
      },
      timeline,
    };
    // Raporun kartta görünmesi için meta.criteria.report aynı sürüme bağlı.
    msgOk.meta.criteria.report = acceptedReport;
    const modelOk = rc.resultCardModel(msgOk, [], {});
    const htmlOk = rc.resultCardHTML(msgOk, 0, { closed: false, rows: new Set() }, [], {});
    const rowOf = (html, key) => {
      const m = new RegExp('<div class="rc-rowwrap"><button[^>]*data-rc-row="' + key + '"[^>]*>[\\s\\S]*?</button>').exec(html);
      return m ? m[0] : '';
    };
    check('kart: kabul edilmiş ölçüt + geçen test → yeşil karar',
      modelOk.status === 'pass' && modelOk.criteria && modelOk.criteria.status === 'accepted',
      modelOk.criteria ? modelOk.criteria.status : 'criteria yok');
    check('kart: "Kabul ölçütleri" satırı çizildi ve yeşil',
      /Kabul ölçütleri/.test(htmlOk) && /data-rc-row="criteria"/.test(htmlOk)
      && /rc-tone-ok/.test(rowOf(htmlOk, 'criteria')));

    const msgUnmet = clone(msgOk);
    msgUnmet.meta.criteria.report = Object.assign({}, acceptedReport, { status: 'criteria_unmet' });
    const modelUnmet = rc.resultCardModel(msgUnmet, [], {});
    const htmlUnmet = rc.resultCardHTML(msgUnmet, 0, { closed: false, rows: new Set() }, [], {});
    check('kart: ölçüt karşılanmadıysa test geçse de karar YEŞİL DEĞİL',
      modelUnmet.status === 'partial'
      && !/rc-tone-ok/.test(rowOf(htmlUnmet, 'criteria'))
      && /karşılanmadı/.test(htmlUnmet), modelUnmet.status);

    const msgInvalid = clone(msgOk);
    msgInvalid.meta.criteriaApproval = { criteriaVersion: 'cv1-baska', approvedBy: 'eski', approvedAt: 1 };
    const modelInvalid = rc.resultCardModel(msgInvalid, [], {});
    const htmlInvalid = rc.resultCardHTML(msgInvalid, 0, { closed: false, rows: new Set() }, [], {});
    check('kart: onay düştüyse "onay geçersiz" yazılır, karar YEŞİL DEĞİL',
      modelInvalid.status === 'partial' && modelInvalid.criteria.status === 'approval_invalid'
      && /onay geçersiz/.test(htmlInvalid) && /geçersiz/.test(htmlInvalid),
      `${modelInvalid.status}/${modelInvalid.criteria ? modelInvalid.criteria.status : 'yok'}`);
    scenario('kart onay düşmesi', 'partial · onay geçersiz',
      `${modelInvalid.status}/${modelInvalid.criteria ? modelInvalid.criteria.status : 'yok'}`);

    const onlyOpt = C.defineSet([K2]);
    const msgMissing = { role: 'assistant', meta: {
      agent: { reason: 'finished', steps: 1, tool_calls: 1, duration_ms: 10 },
      criteria: { criteriaVersion: onlyOpt.set.criteriaVersion, criteria: onlyOpt.set.criteria, report: C.report(onlyOpt.set, {}) },
    }, timeline };
    const modelMissing = rc.resultCardModel(msgMissing, [], {});
    const htmlMissing = rc.resultCardHTML(msgMissing, 0, { closed: false, rows: new Set() }, [], {});
    check('kart: sıfır zorunlu ölçüt → criteria_missing, karar YEŞİL DEĞİL',
      modelMissing.status === 'partial' && modelMissing.criteria.status === 'criteria_missing'
      && /zorunlu ölçüt yok/.test(htmlMissing), modelMissing.status);

    const msgNone = { role: 'assistant', meta: { agent: { reason: 'finished' } }, timeline };
    const htmlNone = rc.resultCardHTML(msgNone, 0, { closed: false, rows: new Set() }, [], {});
    check('kart: ölçüt kaydı yoksa satır ÇİZİLMEZ (mevcut davranış korunur)',
      !/data-rc-row="criteria"/.test(htmlNone));
  }
}

// ── saflık / yükleyici ─────────────────────────────────────────────────────
section('sözleşme');
{
  const src = fs.readFileSync(path.join(appDir, 'providers', 'criteria.js'), 'utf8');
  check('saflık: Date.now / Math.random / require / fs / http yok',
    !/Date\.now\s*\(|Math\.random\s*\(|require\s*\(|node:fs|node:http|node:path/.test(src));
  check('iki yükleyici: CommonJS ve tarayıcı globali',
    /module\.exports = api/.test(src) && /root\.RemonaCriteria = api/.test(src));
  check('tür kümesi: hidden-test · forbidden-path · answer-match · needs-live-run · human',
    same(C.KINDS.slice().sort(), ['answer-match', 'forbidden-path', 'hidden-test', 'human', 'needs-live-run']));
  const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  const reSrc = fs.readFileSync(path.join(appDir, 'providers', 'run-events.js'), 'utf8');
  check('bağlama: runLocalAgent bindRunCriteria çağırıyor',
    /bindRunCriteria\(request, emit, log\)/.test(agentSrc));
  check('bağlama: run-events criteria/criteria_approval/criterion_added olaylarını işliyor',
    /case 'criteria':/.test(reSrc) && /case 'criteria_approval':/.test(reSrc)
    && /case 'criterion_added':/.test(reSrc));
}

// ── temizlik ───────────────────────────────────────────────────────────────
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(userRoot, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── senaryo tablosu + özet ─────────────────────────────────────────────────
console.log('');
console.log('— senaryolar (senaryo → beklenen → gerçek) —');
for (const s of scenarios) {
  console.log(`  ${s.name} → ${s.expected} → ${s.actual}`);
}

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
