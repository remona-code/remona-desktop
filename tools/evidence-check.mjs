#!/usr/bin/env node
// C02 KAPISI — kanıtı sürüme bağla (Electron'suz, ağsız, saf Node).
//
// NE ÖLÇER:
// 1. KAPSAM ÖZETİ — kaynak/yama/test/ortam özetleri KARARLIDIR: dosya sırası,
//    CRLF/LF ve dosya sonu boşluğu önemsiz; içerik ve iç boşluk önemli.
//    Aynı yol iki kez verilirse reddedilir. Çağıranın verdiği özet korunur.
// 2. KAYIT — `evidenceId` içerikten türetilir; kayıt düzenlenirse
//    `evidence_tampered` (kimlik tutmaz).
// 3. ESKİME — kaynak, yama, ortam veya test tanımı değişince TAM gerekçe
//    (stale-source / stale-patch / stale-environment / stale-test); birden
//    çok değişiklik `stale-multiple` + tüm nedenler.
// 4. TATMİN — eski kanıt ASLA ölçütü tatmin etmez (criteria.js raporu
//    `criteria_unmet`); kural criteria.js'te, burada kopyalanmaz.
// 5. YENİDEN AÇMA — geçerli kanıt model çağrısı OLMADAN eserini döndürür;
//    eski kanıt açılmaz.
// 6. AJAN + DEFTER — istek kapsamı/kanıtı bağlanır, defter round-trip aynı
//    kaydı/kapsamı verir; replay idempotenttir.
// 7. CLI — `remona run <runId>` kaynak değişince ESKİ nedeni basar; `--json`
//    aynı durumu `criteria.items[].evidenceStatus` + `evidence.statuses` taşır;
//    bozulmuş defter kaydı `stale:tampered` görünür.
//
// Kullanım: node tools/evidence-check.mjs [--app <dizin>]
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

const E = require(path.join(appDir, 'providers', 'evidence.js'));
const C = require(path.join(appDir, 'providers', 'criteria.js'));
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

// Senaryo tablosu: final raporda "değişiklik → eski nedeni → tatmin engellendi
// mi" olarak kullanılır; her satır bir DAVRANIŞ iddiasıdır.
const scenarios = [];
const scenario = (change, expected, actual) => scenarios.push({ change, expected, actual });

const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── ortak girdiler ─────────────────────────────────────────────────────────
const K1 = {
  criterionId: 'K1', required: true, kind: 'hidden-test',
  testRef: 'tests/a.test.js::bos-girdi', reviewer: 'kalite', text: 'Boş girdi hata vermeli',
};
const F1 = {
  criterionId: 'F1', required: true, kind: 'forbidden-path',
  testRef: 'secrets/**', reviewer: 'guven',
};
const SET = C.defineSet([K1]).set;
const SRC = [
  { path: 'src/a.js', content: 'export const a = 1;\n' },
  { path: 'src/b.js', content: 'export const b = 2;\n' },
];
const TESTS = [{ path: 'tests/a.test.js', content: 'test("x", () => {});\n' }];
const ENV = { node: 'v24.0.0', platform: 'win32', model: 'test-model' };
const DIFF = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n+export const a = 1;\n';
const SCOPE = E.hashScope({ source: SRC, patch: DIFF, tests: TESTS, environment: ENV });

// ── 1) kapsam özeti ───────────────────────────────────────────────────────
section('kapsam özeti');
check('hashScope dört özet + yolları üretir',
  SCOPE.ok && /^src1-[0-9a-f]{16}$/.test(SCOPE.hashes.sourceHash)
  && /^patch1-[0-9a-f]{16}$/.test(SCOPE.hashes.patchHash)
  && /^test1-[0-9a-f]{16}$/.test(SCOPE.hashes.testHash)
  && /^env1-[0-9a-f]{16}$/.test(SCOPE.hashes.environmentHash)
  && same(SCOPE.paths.sourcePaths, ['src/a.js', 'src/b.js']),
  SCOPE.ok ? JSON.stringify(SCOPE.hashes) : SCOPE.error);

const reordered = E.hashScope({ source: [SRC[1], SRC[0]], patch: DIFF, tests: TESTS, environment: ENV });
check('dosya SIRASI özeti değiştirmez (kanonik sıralama)',
  reordered.ok && reordered.hashes.sourceHash === SCOPE.hashes.sourceHash,
  reordered.ok ? reordered.hashes.sourceHash : reordered.error);

const crlf = E.hashScope({
  source: [
    { path: './src/a.js', content: 'export const a = 1;\r\n' },
    { path: 'src/b.js', content: 'export const b = 2;\r\n\r\n' },
  ],
  patch: DIFF.replace(/\n/g, '\r\n'),
  tests: [{ path: 'tests/a.test.js', content: 'test("x", () => {});\r\n' }],
  environment: { model: 'test-model', platform: 'win32', node: 'v24.0.0' },
});
check('CRLF/LF + baştaki ./ + dosya sonu boşluğu özete GİRMEZ',
  crlf.ok && same(crlf.hashes, SCOPE.hashes),
  crlf.ok ? JSON.stringify(crlf.hashes) : crlf.error);

const innerSpace = E.hashScope({
  source: [{ path: 'src/a.js', content: 'export  const a = 1;\n' }, SRC[1]],
  patch: DIFF, tests: TESTS, environment: ENV,
});
check('İÇ boşluk özete girer (biçim değişikliği kanıtı eskitir)',
  innerSpace.ok && innerSpace.hashes.sourceHash !== SCOPE.hashes.sourceHash,
  innerSpace.ok ? innerSpace.hashes.sourceHash : innerSpace.error);

const dup = E.hashSource([SRC[0], { path: 'src/a.js', content: 'başka' }]);
check('aynı yol iki kez → duplicate_path',
  dup.ok === false && dup.error === 'duplicate_path',
  dup.ok ? 'kabul edildi' : dup.error);

const digestSrc = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const digestScope = E.hashScope({ source: digestSrc });
check('çağıranın verdiği özet AYNEN korunur + digests.source işaretlenir',
  digestScope.ok && digestScope.hashes.sourceHash === digestSrc
  && digestScope.digests.source === true && digestScope.paths.sourcePaths.length === 0,
  digestScope.ok ? digestScope.hashes.sourceHash : digestScope.error);

const diffReordered = E.hashPatch('+ikinci\n+birinci\n');
check('yama metni SIRA duyarlıdır (CRLF/LF duyarsız)',
  E.hashPatch('+ikinci\r\n+birinci\r\n').hash === diffReordered.hash
  && E.hashPatch('+birinci\n+ikinci\n').hash !== diffReordered.hash);

const envTrim = E.hashEnvironment({ node: ' v24.0.0 ', model: 'test-model', platform: 'win32' });
check('ortam değerleri kırpılır, anahtar sırası önemsiz',
  envTrim.ok && envTrim.hash === SCOPE.hashes.environmentHash,
  envTrim.ok ? envTrim.hash : envTrim.error);
const envChanged = E.hashEnvironment({ node: 'v999.0.0', platform: 'win32', model: 'test-model' });
check('ortam değeri değişince özet değişir',
  envChanged.ok && envChanged.hash !== SCOPE.hashes.environmentHash);

// Bağımlılık: kilit dosyası özeti ortam kapsamında taşınır. Değişimi
// `stale-environment` üretir (plan kabulünde "bağımlılık" ayrıca anılır).
const depA = E.hashEnvironment({ deps: { 'package-lock.json': 'sha256:aaa', 'package.json': 'sha256:bbb' } });
const depB = E.hashEnvironment({ deps: { 'package.json': 'sha256:bbb', 'package-lock.json': 'sha256:aaa' } });
const depC = E.hashEnvironment({ deps: { 'package-lock.json': 'sha256:ccc', 'package.json': 'sha256:bbb' } });
check('bağımlılık özeti: iç nesne anahtar sırası önemsiz, DEĞER değişimi önemli',
  depA.ok && depA.hash === depB.hash && depC.hash !== depA.hash,
  depA.ok ? depA.hash + '/' + (depC.ok ? depC.hash : depC.error) : depA.error);
scenario('aynı girdiler', 'dört özet aynı', SCOPE.ok ? 'dört özet üretildi' : 'hata');

// ── 2) kayıt + tahrifat ───────────────────────────────────────────────────
section('kayıt');
const made = E.makeRecord({
  criterionId: 'K1', criterionVersion: 1,
  sourceHash: SCOPE.hashes.sourceHash, patchHash: SCOPE.hashes.patchHash,
  environmentHash: SCOPE.hashes.environmentHash, testHash: SCOPE.hashes.testHash,
  result: 'passed', testsRun: 2, parseable: true,
  artifactRef: 'artifact.txt', recordedAt: 1700000000000,
});
check('makeRecord kanonik kaydı ve ev1- kimliğini üretir',
  made.ok && /^ev1-[0-9a-f]{16}$/.test(made.record.evidenceId)
  && made.record.sourceHash === SCOPE.hashes.sourceHash,
  made.ok ? made.record.evidenceId : made.error);
check('validate sağlam kaydı kabul eder',
  E.validate(made.record).ok === true);
check('aynı girdi AYNI evidenceId (deterministik)',
  E.makeRecord(made.record).record.evidenceId === made.record.evidenceId);

const noId = clone(made.record);
delete noId.evidenceId;
check('evidenceId yoksa reddedilir',
  E.validate(noId).ok === false && E.validate(noId).error === 'missing_evidence_id',
  E.validate(noId).error);

const badResult = clone(made.record);
badResult.result = 'basarili';
check('tanınmayan result reddedilir',
  E.makeRecord(badResult).ok === false && E.makeRecord(badResult).error === 'bad_result',
  E.makeRecord(badResult).error);

const badId = clone(made.record);
badId.criterionId = '../K1';
check('güvensiz criterionId reddedilir',
  E.makeRecord(badId).ok === false && E.makeRecord(badId).error === 'bad_criterion_id',
  E.makeRecord(badId).error);

const tampered = clone(made.record);
tampered.sourceHash = 'src1-0000000000000000';
const tamperV = E.validate(tampered);
check('kayıt düzenlendi → evidence_tampered (kimlik tutmaz)',
  tamperV.ok === false && tamperV.error === 'evidence_tampered',
  tamperV.ok ? 'kabul edildi' : tamperV.error);
const tamperedAt = clone(made.record);
tamperedAt.recordedAt = 1700000000001;
check('recordedAt düzenlendi → evidence_tampered',
  E.validate(tamperedAt).ok === false && E.validate(tamperedAt).error === 'evidence_tampered');

const fromPass = E.fromTestResult({ evidence: 'pass', testsRun: 3, skipped: 0, parseable: true }, {
  criterionId: 'K1', criterionVersion: 1, ...SCOPE.hashes,
});
const fromFail = E.fromTestResult({ evidence: 'fail', testsRun: 3, skipped: 0, parseable: true }, {
  criterionId: 'K1', criterionVersion: 1, ...SCOPE.hashes,
});
check('B02 testResult eşlemesi: pass → passed, fail → failed',
  fromPass.ok && fromPass.record.result === 'passed' && fromPass.record.testsRun === 3
  && fromFail.ok && fromFail.record.result === 'failed',
  (fromPass.ok ? fromPass.record.result : fromPass.error) + '/' + (fromFail.ok ? fromFail.record.result : fromFail.error));

// ── 3) eskime karşılaştırması ─────────────────────────────────────────────
section('eskime');
const dyn = 'src1-0000000000000000';
const cases = [
  ['kaynak değişti', { ...SCOPE.hashes, sourceHash: dyn }, 'stale-source', ['source']],
  ['yama değişti', { ...SCOPE.hashes, patchHash: dyn }, 'stale-patch', ['patch']],
  ['ortam değişti', { ...SCOPE.hashes, environmentHash: dyn }, 'stale-environment', ['environment']],
  ['test tanımı değişti', { ...SCOPE.hashes, testHash: dyn }, 'stale-test', ['test']],
];
for (const [name, current, expectStatus, expectReasons] of cases) {
  const cmp = E.compare(made.record, current);
  check(`${name} → ${expectStatus} + neden listesi`,
    cmp.ok && cmp.status === expectStatus && cmp.valid === false
    && same(cmp.reasons, expectReasons),
    cmp.ok ? cmp.status + '/' + JSON.stringify(cmp.reasons) : cmp.error);
  scenario(name, expectStatus, cmp.ok ? cmp.status + ' · tatmin engellendi' : cmp.error);
}
// Bağımlılık değişimi: kayıt ortam özetine kilit dosyası özetini taşır.
const depRecord = E.makeRecord({
  criterionId: 'K1', criterionVersion: 1,
  sourceHash: SCOPE.hashes.sourceHash, patchHash: SCOPE.hashes.patchHash,
  environmentHash: depA.hash, testHash: SCOPE.hashes.testHash,
  result: 'passed', testsRun: 2, parseable: true, recordedAt: 1700000000002,
});
const depCmp = E.compare(depRecord.record, { environmentHash: depC.hash });
check('bağımlılık değişti → stale-environment',
  depCmp.ok && depCmp.status === 'stale-environment' && same(depCmp.reasons, ['environment']),
  depCmp.ok ? depCmp.status : depCmp.error);
scenario('bağımlılık (deps) değişti', 'stale-environment', depCmp.ok ? depCmp.status + ' · tatmin engellendi' : depCmp.error);

const multi = E.compare(made.record, {
  sourceHash: dyn, patchHash: dyn, environmentHash: dyn, testHash: dyn,
});check('dört boyut birden değişti → stale-multiple + TÜM nedenler sırayla',
  multi.ok && multi.status === 'stale-multiple'
  && same(multi.reasons, ['source', 'patch', 'environment', 'test']),
  multi.ok ? multi.status + '/' + JSON.stringify(multi.reasons) : multi.error);
scenario('dört boyut birden', 'stale-multiple · [source,patch,environment,test]',
  multi.ok ? multi.status + '/' + multi.reasons.join('+') : multi.error);

const oneDim = E.compare(made.record, { sourceHash: SCOPE.hashes.sourceHash });
check('güncel özet verilmeyen boyut denetlenmez',
  oneDim.ok && oneDim.status === 'valid', oneDim.ok ? oneDim.status : oneDim.error);

const unboundRecord = E.makeRecord({
  criterionId: 'K1', criterionVersion: 1,
  sourceHash: '', patchHash: '', environmentHash: '', testHash: '',
  result: 'passed', testsRun: 1, parseable: true, recordedAt: 1,
});
const unbound = E.compare(unboundRecord.record, SCOPE.hashes);
check('bağlanmamış kanıt + güncel kapsam → stale (fail-closed)',
  unbound.ok && unbound.status === 'stale-multiple'
  && same(unbound.reasons, ['source', 'patch', 'environment', 'test']),
  unbound.ok ? unbound.status : unbound.error);
check('compare bozuk kaydı reddeder (tahrifat karşılaştırmaya girmez)',
  E.compare(tampered, SCOPE.hashes).ok === false
  && E.compare(tampered, SCOPE.hashes).error === 'evidence_tampered');

const statusList = E.statuses([made.record], SCOPE.hashes);
check('statuses: sağlam kayıt valid',
  statusList.length === 1 && statusList[0].criterionId === 'K1'
  && statusList[0].status === 'valid' && statusList[0].evidenceId === made.record.evidenceId,
  statusList.length ? statusList[0].status : 'yok');
const tamperedStatus = E.statuses([tampered], SCOPE.hashes);
check('statuses: oynanmış kayıt ASLA valid değil',
  tamperedStatus.length === 1 && tamperedStatus[0].status === 'stale-tampered'
  && tamperedStatus[0].reasons[0] === 'tampered',
  tamperedStatus.length ? tamperedStatus[0].status : 'yok');
check('describeStatus sözlüğü: valid / stale:<boyut> / missing',
  E.describeStatus('valid') === 'valid'
  && E.describeStatus({ status: 'stale-source', reasons: ['source'] }) === 'stale:source'
  && E.describeStatus(multi) === 'stale:source+patch+environment+test'
  && E.describeStatus('missing') === 'missing');

// ── 4) yeniden açma (model çağrısı YOK) ───────────────────────────────────
section('yeniden açma');
let modelCalls = 0;
const modelStub = () => { modelCalls += 1; return 'model'; };
const reopened = E.reopen([made.record], made.record.evidenceId, SCOPE.hashes, {
  artifacts: { 'artifact.txt': 'rapor gövdesi' },
  model: modelStub,
});
check('geçerli kanıt yeniden açılır: eser döner, model ÇAĞRILMAZ',
  reopened.ok && reopened.valid === true && reopened.status === 'valid'
  && reopened.artifact === 'rapor gövdesi' && reopened.modelCalled === false
  && modelCalls === 0,
  reopened.ok ? reopened.status + '/' + String(reopened.artifact) : reopened.error);
scenario('geçerli kanıtı yeniden aç', 'valid · eser döndü · model 0 kez',
  reopened.ok ? reopened.status + ' · model=' + modelCalls : reopened.error);

const reopenedStale = E.reopen([made.record], made.record.evidenceId, {
  ...SCOPE.hashes, sourceHash: dyn,
}, { artifacts: { 'artifact.txt': 'rapor gövdesi' }, model: modelStub });
check('ESKİ kanıt yeniden AÇILMAZ: durum + gerekçe, eser yok',
  reopenedStale.ok && reopenedStale.valid === false && reopenedStale.status === 'stale-source'
  && reopenedStale.artifact === null && reopenedStale.modelCalled === false
  && modelCalls === 0,
  reopenedStale.ok ? reopenedStale.status + '/' + String(reopenedStale.artifact) : reopenedStale.error);
scenario('eski kanıtı yeniden aç', 'stale-source · eser YOK', reopenedStale.status);
check('bilinmeyen evidenceId → evidence_not_found',
  E.reopen([made.record], 'ev1-yok', SCOPE.hashes).error === 'evidence_not_found');

// ── 5) criteria.js: eski kanıt ASLA tatmin etmez ──────────────────────────
section('tatmin kapısı');
const evMap = { K1: made.record };
const okRep = C.report(SET, evMap, { evidenceStatus: { K1: 'valid' } });
check('güncel kapsam + geçen test → accepted',
  okRep.ok && okRep.status === 'accepted' && okRep.items[0].status === 'satisfied'
  && okRep.items[0].evidenceStatus === 'valid' && okRep.stale === 0,
  okRep.ok ? okRep.status + '/' + okRep.items[0].status : okRep.error);

const staleRep = C.report(SET, evMap, { evidenceStatus: { K1: { status: 'stale-source', reasons: ['source'] } } });
check('kaynak değişti → criteria_unmet · unverified/stale-evidence · ASLA tatmin değil',
  staleRep.ok && staleRep.status === 'criteria_unmet'
  && staleRep.items[0].status === 'unverified' && staleRep.items[0].reason === 'stale-evidence'
  && staleRep.items[0].evidenceStatus === 'stale:source'
  && same(staleRep.requiredMissing, ['K1']) && staleRep.stale === 1,
  staleRep.ok ? staleRep.status + '/' + staleRep.items[0].status + '/' + staleRep.items[0].reason : staleRep.error);
scenario('kaynak değişti → tatmin', 'criteria_unmet · unverified/stale-evidence',
  staleRep.ok ? staleRep.status + '/' + staleRep.items[0].reason : staleRep.error);

const multiRep = C.report(SET, evMap, { evidenceStatus: { K1: multi } });
check('birden çok değişiklik → evidenceStatus stale:source+patch+environment+test',
  multiRep.ok && multiRep.status === 'criteria_unmet'
  && multiRep.items[0].evidenceStatus === 'stale:source+patch+environment+test'
  && same(multiRep.items[0].staleReasons, multi.reasons),
  multiRep.ok ? multiRep.items[0].evidenceStatus : multiRep.error);

const tamperedRep = C.report(SET, evMap, {
  evidenceStatus: { K1: E.statuses([tampered], SCOPE.hashes)[0] },
});
check('oynanmış kanıt → criteria_unmet · stale:tampered (tatmin YOK)',
  tamperedRep.ok && tamperedRep.status === 'criteria_unmet'
  && tamperedRep.items[0].status === 'unverified'
  && tamperedRep.items[0].evidenceStatus === 'stale:tampered',
  tamperedRep.ok ? tamperedRep.status + '/' + tamperedRep.items[0].evidenceStatus : tamperedRep.error);
scenario('kanıt kaydı oynandı', 'criteria_unmet · stale:tampered',
  tamperedRep.ok ? tamperedRep.status + '/' + tamperedRep.items[0].evidenceStatus : tamperedRep.error);

const failedRec = E.fromTestResult({ evidence: 'fail', testsRun: 2, parseable: true }, {
  criterionId: 'K1', criterionVersion: 1, ...SCOPE.hashes,
});
const failedStale = C.report(SET, { K1: failedRec.record }, { evidenceStatus: { K1: 'stale-source' } });
check('düşen test eski de olsa UNSATISFIED kalır (başarısızlık gizlenmez)',
  failedStale.ok && failedStale.items[0].status === 'unsatisfied'
  && failedStale.items[0].reason === 'test-failed');
check('kapsam durumu verilmeyen C01 çağrısı bozulmaz (evidenceStatus valid)',
  C.report(SET, evMap, {}).items[0].evidenceStatus === 'valid');

// ── 6) ajan bağlama ──────────────────────────────────────────────────────
section('ajan bağlama');
const baseReq = {
  criteria: [K1],
  criteria_scope: { source: SRC, patch: DIFF, tests: TESTS, environment: ENV },
  criteria_evidence: [{
    criterionId: 'K1',
    testResult: { evidence: 'pass', testsRun: 2, skipped: 0, parseable: true },
    artifactRef: 'artifact.txt',
    recordedAt: 1700000000000,
  }],
};
const emitted = [];
const bound = agent.bindRunCriteria(baseReq, (t, p) => emitted.push({ t, p }), () => {});
const types = emitted.map((e) => e.t);
check('ajan: criteria + criterion_added + criteria_scope + criteria_evidence olayları',
  !!bound && types.indexOf('criteria') === 0 && types.indexOf('criterion_added') > 0
  && types.indexOf('criteria_scope') > 0 && types.indexOf('criteria_evidence') > 0,
  types.join(','));
check('ajan: bağlı kanıtla rapor accepted',
  bound.report && bound.report.status === 'accepted'
  && bound.report.items[0].evidenceStatus === 'valid',
  bound.report ? bound.report.status + '/' + bound.report.items[0].evidenceStatus : 'rapor yok');
const scopeEv = emitted.find((e) => e.t === 'criteria_scope');
const evEv = emitted.find((e) => e.t === 'criteria_evidence');
check('ajan: kapsam olayı dört özet + yolları + digests bayraklarını taşır',
  !!scopeEv && scopeEv.p.sourceHash === SCOPE.hashes.sourceHash
  && scopeEv.p.testHash === SCOPE.hashes.testHash
  && same(scopeEv.p.sourcePaths, ['src/a.js', 'src/b.js'])
  && scopeEv.p.digests && scopeEv.p.digests.source === false,
  scopeEv ? JSON.stringify(scopeEv.p).slice(0, 160) : 'yok');
check('ajan: kanıt olayı evidenceId + durum taşır',
  !!evEv && /^ev1-[0-9a-f]{16}$/.test(evEv.p.evidenceId)
  && evEv.p.evidenceStatus === 'valid'
  && evEv.p.testsRun === 2 && evEv.p.parseable === true,
  evEv ? evEv.p.evidenceId + '/' + evEv.p.evidenceStatus : 'yok');
scenario('ajan kanıt bağlama', 'accepted · criteria_scope + criteria_evidence',
  bound.report ? bound.report.status + ' · ' + types.join(',') : 'bağlanmadı');

const emittedStale = [];
const boundStale = agent.bindRunCriteria({
  criteria: [K1],
  criteria_scope: { source: SRC, tests: TESTS, environment: ENV },
  criteria_current: { sourceHash: dyn },
  criteria_evidence: [{ criterionId: 'K1', result: 'passed', testsRun: 2, parseable: true, recordedAt: 2 }],
}, (t, p) => emittedStale.push({ t, p }), () => {});
check('ajan: criteria_current farklıysa kanıt ESKİ bağlanır ve rapor criteria_unmet',
  boundStale.report && boundStale.report.status === 'criteria_unmet'
  && boundStale.report.items[0].evidenceStatus === 'stale:source'
  && boundStale.evidence.stale === 1,
  boundStale.report ? boundStale.report.status + '/' + boundStale.report.items[0].evidenceStatus : 'rapor yok');
scenario('kanıt eski kapsamda kaydedildi', 'criteria_unmet · stale:source',
  boundStale.report ? boundStale.report.status + '/' + boundStale.report.items[0].evidenceStatus : 'yok');

const throws = (req) => {
  try { agent.bindRunCriteria(req, () => {}, () => {}); return ''; } catch (e) { return String((e && e.message) || e); }
};
check('ajan: kapsam var, ölçüt yok → reddedilir (fail-closed)',
  /kapsamı verildi ama `criteria` listesi yok/.test(throws({ criteria_scope: { source: SRC } })));
check('ajan: bilinmeyen ölçüte kanıt → reddedilir',
  /bilinmeyen ölçüte/.test(throws({ criteria: [K1], criteria_evidence: [{ criterionId: 'YOK', result: 'passed' }] })));
check('ajan: yinelenen kapsam yolu → reddedilir',
  /kapsamı geçersiz/.test(throws({
    criteria: [K1],
    criteria_scope: { source: [SRC[0], { path: 'src/a.js', content: 'x' }] },
  })));
const digestBound = agent.bindRunCriteria({
  criteria: [K1],
  criteria_scope: { source: digestSrc },
  criteria_evidence: [{ criterionId: 'K1', result: 'passed', testsRun: 1, parseable: true }],
}, () => {}, () => {});
check('ajan: önceden verilmiş özet kapsamı digests.source=true ile saklanır',
  !!digestBound && digestBound.evidence.scope.digests.source === true
  && digestBound.evidence.scope.hashes.sourceHash === digestSrc);

// ── 7) defter round-trip ─────────────────────────────────────────────────
section('defter');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c02-'));
const chatId = 'sohbet-c02';
const ledger = RE.createLedger({ root: tmpRoot, chatId, runId: 'run-c02-a', taskId: 'gorev-c02' });
for (const e of emitted) ledger.emit(e.t, e.p);
ledger.emit('done', { reason: 'finished', steps: 1, tool_calls: 1, duration_ms: 5 });
const proj = RE.replayProject({ file: ledger.file });
check('defter: meta.criteriaScope dört özeti + yolları korur',
  proj.meta.criteriaScope && proj.meta.criteriaScope.sourceHash === SCOPE.hashes.sourceHash
  && same(proj.meta.criteriaScope.sourcePaths, ['src/a.js', 'src/b.js'])
  && proj.meta.criteriaScope.digests.source === false,
  proj.meta.criteriaScope ? proj.meta.criteriaScope.sourceHash : 'yok');
check('defter: meta.criteriaEvidence kaydı (evidenceId + durum) korur',
  Array.isArray(proj.meta.criteriaEvidence) && proj.meta.criteriaEvidence.length === 1
  && proj.meta.criteriaEvidence[0].evidenceId === evEv.p.evidenceId
  && proj.meta.criteriaEvidence[0].evidenceStatus === 'valid',
  Array.isArray(proj.meta.criteriaEvidence) ? String(proj.meta.criteriaEvidence.length) : 'yok');
check('defter: run.criteria.evidence ölçüt durumunu özetler',
  proj.run.criteria && proj.run.criteria.evidence
  && proj.run.criteria.evidence.valid === 1 && proj.run.criteria.evidence.stale === 0
  && proj.run.criteria.evidence.items[0].criterionId === 'K1',
  proj.run.criteria && proj.run.criteria.evidence ? JSON.stringify(proj.run.criteria.evidence) : 'yok');
check('defter: replay idempotent (aynı kapsam/kanıt)',
  same(RE.replayProject({ file: ledger.file }).meta.criteriaScope, proj.meta.criteriaScope)
  && same(RE.replayProject({ file: ledger.file }).meta.criteriaEvidence, proj.meta.criteriaEvidence));

// ── 8) CLI: metin + --json, eski neden, yeniden açma, tahrifat ───────────
section('CLI');
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c02-ws-'));
fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'export const a = 1;\n');
fs.writeFileSync(path.join(ws, 'src', 'b.js'), 'export const b = 2;\n');
fs.writeFileSync(path.join(ws, 'tests', 'a.test.js'), 'test("x", () => {});\n');
fs.writeFileSync(path.join(ws, 'artifact.txt'), 'kabul raporu gövdesi');

function workspaceScope() {
  return {
    source: [
      { path: 'src/a.js', content: fs.readFileSync(path.join(ws, 'src', 'a.js'), 'utf8') },
      { path: 'src/b.js', content: fs.readFileSync(path.join(ws, 'src', 'b.js'), 'utf8') },
    ],
    tests: [{ path: 'tests/a.test.js', content: fs.readFileSync(path.join(ws, 'tests', 'a.test.js'), 'utf8') }],
    environment: { node: process.version, platform: process.platform, model: 'test-model' },
  };
}

function writeRun(runId, scopeInput, evidenceInput, rootDir) {
  const root = rootDir || ws;
  const led = RE.createLedger({ root, chatId, runId, taskId: 'gorev-c02' });
  const events = [];
  agent.bindRunCriteria({
    criteria: [K1],
    criteria_scope: scopeInput,
    criteria_evidence: evidenceInput,
  }, (t, p) => events.push({ t, p }), () => {});
  for (const e of events) led.emit(e.t, e.p);
  led.emit('done', { reason: 'finished', steps: 1, tool_calls: 1, duration_ms: 5 });
  return led;
}

const evInput = [{
  criterionId: 'K1',
  testResult: { evidence: 'pass', testsRun: 2, skipped: 0, parseable: true },
  artifactRef: 'artifact.txt',
  recordedAt: 1700000000000,
}];
writeRun('run-c02-ok', workspaceScope(), evInput);

const userRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c02-ud-'));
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
function lastJson(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(lines[i]); } catch { /* sonraki */ }
  }
  return null;
}

const cliOk = await runCli(['run', 'run-c02-ok', '--dir', ws, '--no-color']);
check('CLI: geçerli kanıt "geçerli" + yeniden açıldı satırı + accepted',
  cliOk.status === 0 && /kanıt: geçerli/.test(cliOk.stdout)
  && /kanıt yeniden açıldı: K1 → artifact\.txt/.test(cliOk.stdout)
  && /ölçüt durumu: accepted/.test(cliOk.stdout),
  cliOk.stdout.split(/\r?\n/).filter((l) => /kanıt|ölçüt durumu/.test(l)).join(' | ').slice(0, 300));

const cliJsonOk = lastJson((await runCli(['run', 'run-c02-ok', '--dir', ws, '--json'])).stdout);
check('CLI --json: geçerli kanıt + yeniden açılan eser model çağırmadan',
  !!cliJsonOk && cliJsonOk.criteria && cliJsonOk.criteria.status === 'accepted'
  && cliJsonOk.criteria.items[0].evidenceStatus === 'valid'
  && cliJsonOk.evidence.statuses[0].status === 'valid'
  && cliJsonOk.evidence.reopened.length === 1
  && /kabul raporu/.test(cliJsonOk.evidence.reopened[0].artifact || '')
  && cliJsonOk.evidence.reopened[0].modelCalled === false,
  cliJsonOk && cliJsonOk.criteria ? cliJsonOk.criteria.status : 'JSON yok');

// Kaynak değişti: sonraki rapor güncel özeti yeniden hesaplar.
fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'export const a = 2;\n');
const cliStale = await runCli(['run', 'run-c02-ok', '--dir', ws, '--no-color']);
check('CLI: kaynak değişince ESKİ (kaynak · stale:source) yazar',
  cliStale.status === 0 && /kanıt: ESKİ \(kaynak: stale:source\)/.test(cliStale.stdout)
  && /eski kanıt: stale-evidence/.test(cliStale.stdout)
  && /ölçüt durumu: criteria_unmet/.test(cliStale.stdout)
  && !/kanıt yeniden açıldı/.test(cliStale.stdout),
  cliStale.stdout.split(/\r?\n/).filter((l) => /kanıt|ölçüt durumu/.test(l)).join(' | ').slice(0, 300));
scenario('CLI · kaynak değişti', 'ESKİ (kaynak) · criteria_unmet · yeniden açma YOK',
  /kanıt: ESKİ/.test(cliStale.stdout) ? 'ESKİ/kaynak · criteria_unmet' : 'görülmedi');

const cliJsonStale = lastJson((await runCli(['run', 'run-c02-ok', '--dir', ws, '--json'])).stdout);
check('CLI --json: criteria.items[0].evidenceStatus = stale:source + reopened boş',
  !!cliJsonStale && cliJsonStale.criteria
  && cliJsonStale.criteria.status === 'criteria_unmet'
  && cliJsonStale.criteria.items[0].evidenceStatus === 'stale:source'
  && same(cliJsonStale.criteria.items[0].staleReasons, ['source'])
  && cliJsonStale.evidence.statuses[0].status === 'stale:source'
  && cliJsonStale.evidence.reopened.length === 0,
  cliJsonStale && cliJsonStale.criteria ? cliJsonStale.criteria.status + '/' + cliJsonStale.criteria.items[0].evidenceStatus : 'JSON yok');
scenario('CLI JSON · kaynak değişti', 'stale:source · reopened=0',
  cliJsonStale && cliJsonStale.criteria ? cliJsonStale.criteria.items[0].evidenceStatus : 'JSON yok');

// Tahrifat: defter satırındaki sourceHash elle değiştirilir; kimlik tutmaz.
const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-c02-ws2-'));
fs.mkdirSync(path.join(ws2, 'src'), { recursive: true });
fs.mkdirSync(path.join(ws2, 'tests'), { recursive: true });
fs.writeFileSync(path.join(ws2, 'src', 'a.js'), 'export const a = 1;\n');
fs.writeFileSync(path.join(ws2, 'src', 'b.js'), 'export const b = 2;\n');
fs.writeFileSync(path.join(ws2, 'tests', 'a.test.js'), 'test("x", () => {});\n');
fs.writeFileSync(path.join(ws2, 'artifact.txt'), 'kabul raporu gövdesi');
const scope2 = {
  source: [
    { path: 'src/a.js', content: fs.readFileSync(path.join(ws2, 'src', 'a.js'), 'utf8') },
    { path: 'src/b.js', content: fs.readFileSync(path.join(ws2, 'src', 'b.js'), 'utf8') },
  ],
  tests: [{ path: 'tests/a.test.js', content: fs.readFileSync(path.join(ws2, 'tests', 'a.test.js'), 'utf8') }],
  environment: { node: process.version, platform: process.platform, model: 'test-model' },
};
const tamperLedger = writeRun('run-c02-tamper', scope2, evInput, ws2);
{
  const raw = fs.readFileSync(tamperLedger.file, 'utf8');
  const lines = raw.split(/\r?\n/).filter(Boolean).map((line) => {
    const obj = JSON.parse(line);
    if (obj.type === 'criteria_evidence') obj.payload.sourceHash = 'src1-0000000000000000';
    return JSON.stringify(obj);
  });
  fs.writeFileSync(tamperLedger.file, lines.join('\n') + '\n');
}
const cliTamper = await runCli(['run', 'run-c02-tamper', '--dir', ws2, '--no-color']);
check('CLI: defterdeki kanıt satırı oynandıysa stale:tampered (sahte yeşil YOK)',
  cliTamper.status === 0 && /stale:tampered/.test(cliTamper.stdout)
  && /bozulmuş kayıt/.test(cliTamper.stdout)
  && /ölçüt durumu: criteria_unmet/.test(cliTamper.stdout),
  cliTamper.stdout.split(/\r?\n/).filter((l) => /kanıt|ölçüt durumu/.test(l)).join(' | ').slice(0, 300));
const cliJsonTamper = lastJson((await runCli(['run', 'run-c02-tamper', '--dir', ws2, '--json'])).stdout);
check('CLI --json: tahrifat stale:tampered + criteria_unmet',
  !!cliJsonTamper && cliJsonTamper.criteria
  && cliJsonTamper.criteria.status === 'criteria_unmet'
  && cliJsonTamper.criteria.items[0].evidenceStatus === 'stale:tampered'
  && cliJsonTamper.evidence.statuses[0].status === 'stale:tampered',
  cliJsonTamper && cliJsonTamper.criteria ? cliJsonTamper.criteria.items[0].evidenceStatus : 'JSON yok');
scenario('CLI · defter kaydı oynandı', 'stale:tampered · criteria_unmet',
  cliJsonTamper && cliJsonTamper.criteria ? cliJsonTamper.criteria.items[0].evidenceStatus : 'JSON yok');

// ── 9) sözleşme / kaynak denetimleri ─────────────────────────────────────
section('sözleşme');
{
  const evSrc = fs.readFileSync(path.join(appDir, 'providers', 'evidence.js'), 'utf8');
  check('saflık: Date.now / Math.random / require / fs / http / path yok',
    !/Date\.now\s*\(|Math\.random\s*\(|require\s*\(|node:fs|node:http|node:path/.test(evSrc));
  check('iki yükleyici: CommonJS ve tarayıcı globali',
    /module\.exports = api/.test(evSrc) && /root\.RemonaEvidence = api/.test(evSrc));
  const reSrc = fs.readFileSync(path.join(appDir, 'providers', 'run-events.js'), 'utf8');
  check('defter: criteria_scope + criteria_evidence olayları işleniyor',
    /case 'criteria_scope':/.test(reSrc) && /case 'criteria_evidence':/.test(reSrc)
    && /meta\.criteriaEvidence/.test(reSrc));
  const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  check('ajan: bindRunEvidence bağlı ve dışa açık',
    /bindRunEvidence\(req, set, note\)/.test(agentSrc) && /^\s*bindRunEvidence,/m.test(agentSrc));
  const cliSrc = fs.readFileSync(path.join(appDir, 'cli', 'commands.js'), 'utf8');
  check('CLI: güncel kapsamı evidence.js ile yeniden hesaplıyor',
    /require\('\.\.\/providers\/evidence'\)/.test(cliSrc)
    && /evidenceLib\.hashSource\(readScopeFiles/.test(cliSrc)
    && /evidenceOfRun\(ws, proj\)/.test(cliSrc));
  const cardSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  check('kart: eski kanıt "eski kanıt" sözcüğüyle gösterilir',
    /evidenceStatus: String\(it\.evidenceStatus/.test(cardSrc) && /eski kanıt/.test(cardSrc));
  const locSrc = fs.readFileSync(path.join(appDir, 'shared', 'locales', 'en--dynamic.js'), 'utf8');
  check('i18n: "eski kanıt" anahtarı eklendi',
    /"eski kanıt": "stale evidence"/.test(locSrc));
}

// ── temizlik ──────────────────────────────────────────────────────────────
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(ws2, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(userRoot, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── senaryo tablosu + özet ────────────────────────────────────────────────
console.log('');
console.log('— senaryolar (değişiklik → eski nedeni → tatmin engellendi mi) —');
for (const s of scenarios) {
  console.log(`  ${s.change} → ${s.expected} → ${s.actual}`);
}

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
