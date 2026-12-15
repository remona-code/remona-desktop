#!/usr/bin/env node
// A08 KAPISI — görev durum makinesi (Electron'suz, ağsız, saf Node).
//
// NE ÖLÇER:
// 1. SÖZLEŞME — durumlar, olay türleri ve olay zarfı doğrulanır; bilinmeyen
//    tür/eksik alan reddedilir.
// 2. TEKRAR/SIRA — aynı eventId ikinci kez etki üretmez; boşluklu ve eski
//    `seq` durumu BOZMADAN reddedilir.
// 3. İPTAL — dört ayrı anda (hazır/çalışıyor/doğrulanıyor/kopma→yeniden
//    bağlanma) iptal AYNI mantıksal son duruma iner: cancelled/cancelled.
// 4. KESİNTİ — koşu ortasında çökme → yeniden başlatma → aynı defterin
//    yeniden oynatılması, çökmeden önceki durumu BİREBİR kurar; kalan olaylar
//    kesintisiz koşuyla aynı kabul durumuna ulaşır.
// 5. TEKRAR TESLİM — her olay iki kez ve karışık sırada verilse de sonuç
//    kanonik koşuyla aynıdır (tam durum eşitliği).
// 6. BELİRSİZ DIŞ ETKİ — etki çağrısından hemen sonra kopma: sonuç ASLA
//    'success' değil, 'unknown'; uzlaşma olmadan otomatik tekrar ve devam
//    reddedilir. Açık `effect_confirmed` / `effect_not_applied` sonrası devam
//    ve yeniden deneme mümkündür.
// 7. KANITSIZ BAŞARI — zorunlu ölçütte sıfır test, atlanan komut,
//    ayrıştırılamayan sonuç, eski sürüm veya değişen kapsam kabulü reddeder;
//    sonuç 'success' olamaz.
// 8. YENİDEN DENEME — yeni deneme kimliği alır; önceki denemenin maliyeti ve
//    başarısızlığı SİLİNMEZ.
//
// Kullanım: node tools/taskstate-check.mjs [--app <dizin>]
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const appFlag = argv.indexOf('--app');
const appDir = appFlag >= 0 && argv[appFlag + 1]
  ? path.resolve(argv[appFlag + 1])
  : path.resolve(import.meta.dirname, '..');

const TS = require(path.join(appDir, 'shared', 'task-state.js'));

let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}`); return; }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
};
const section = (t) => console.log(`— ${t} —`);

const S = TS.STATES;
const O = TS.OUTCOMES;
const R1 = 'run-1';
const R2 = 'run-2';
const T0 = 1700000000000;
let sequences = 0;

// makeEvents — koşu başına 1'den başlayan `seq` ve `eventId` üretir. Kesi
// noktalarından sonra aynı koşuya devam ederken `startSeq` verilir; böylece
// aynı mantıksal dizinin parçaları birebir aynı olayları taşır.
function makeEvents(runId, defs, startSeq) {
  let n = (startSeq || 1) - 1;
  return defs.map(([kind, payload]) => {
    n += 1;
    return {
      eventId: runId + '-e' + n,
      runId,
      seq: n,
      kind,
      occurredAt: T0 + n,
      schemaVersion: 1,
      payload: Object.assign({}, payload || {}),
    };
  });
}

const eq = (a, b) => JSON.stringify(TS.snapshot(a)) === JSON.stringify(TS.snapshot(b));
// Aynı mantıksal son durum: faz + sonuç + durma gerekçesi + belirsiz etki.
// Ölçüt SAYISI gruba göre değişebilir (iptal `ready`de ölçütsüz, `verifying`de
// kanıtlıdır) ama sonuç sınıfı aynıdır; kapı bunu sabitler.
const logical = (state) => JSON.stringify({
  phase: state.phase,
  outcome: TS.outcome(state),
  blocked: state.blocked ? state.blocked.reason : '',
  unknownEffects: TS.effectReport(state).unknown.length,
  pendingEffects: TS.effectReport(state).pending.length,
});
const applyList = (state, events) => events.reduce((st, ev) => TS.reduce(st, ev), state);

const SCOPE = {
  attempt: 1, sourceHash: 'src-1', patchHash: 'patch-1',
  environmentHash: 'env-1', testHash: 'test-1',
};
const CRITERION = {
  attempt: 1, criterionId: 'c1', required: true,
  testRef: 'npm test', reviewer: 'kalite', version: 1,
};
const EVIDENCE = {
  attempt: 1, criterionId: 'c1', result: 'passed', testsRun: 3,
  skipped: false, parseable: true, criterionVersion: 1,
  sourceHash: 'src-1', patchHash: 'patch-1',
  environmentHash: 'env-1', testHash: 'test-1', artifactRef: 'log-1',
};

// Kanonik mutlu yol: plan → çalış → ölçüt+kanıt → doğrula → incele → kabul.
const happyDefs = [
  ['task_created', { attempt: 0, taskId: 'gorev-1', rootRunId: R1, workspaceId: 'ws-1', baseRevision: 'rev-1' }],
  ['plan_submitted', { attempt: 0 }],
  ['plan_approved', { attempt: 0 }],
  ['attempt_started', { attempt: 1, attemptId: 'a1', reason: 'initial' }],
  ['scope_changed', SCOPE],
  ['step_completed', { attempt: 1, stepId: 's1', index: 1 }],
  ['step_completed', { attempt: 1, stepId: 's2', index: 2 }],
  ['criterion_added', CRITERION],
  ['evidence_recorded', EVIDENCE],
  ['verify_started', { attempt: 1 }],
  ['review_requested', { attempt: 1 }],
  ['accepted', { attempt: 1 }],
];
const happy = makeEvents(R1, happyDefs);

// ── 1. sözleşme ────────────────────────────────────────────────────────────
section('sözleşme');
{
  // Saflık kaynak düzeyinde de çivilenir: modül Electron/Node/ağ/saat
  // kullanırsa "aynı defter aynı durum" sözü tutulamaz.
  const src = fs.readFileSync(path.join(appDir, 'shared', 'task-state.js'), 'utf8');
  check('saflık: Date.now / Math.random / require / fs / http yok',
    !/Date\.now\s*\(|Math\.random\s*\(|require\s*\(|node:fs|node:http|node:path/.test(src));
  check('iki yükleyici: CommonJS ve tarayıcı globali',
    /module\.exports = api/.test(src) && /root\.RemonaTaskState = api/.test(src));
}
check('durumlar: 11 durum, plan §05 ayrımıyla',
  Object.keys(S).length === 11
  && ['draft', 'awaiting_plan_approval', 'ready', 'blocked', 'running', 'verifying', 'in_review', 'accepted', 'cancelled', 'failed', 'partial']
    .every((p) => TS.ALL_PHASES.indexOf(p) >= 0),
  Object.values(S).join(','));
check('durma gerekçeleri: izin/kaynak/bütçe/bilinmeyen sonuç',
  JSON.stringify(Object.values(TS.BLOCK_REASONS).sort())
  === JSON.stringify(['budget', 'permission', 'resource', 'unknown_outcome'].sort()));
check('olay türleri: zarf, plan, kanıt, dış etki ve terminal olayları var',
  TS.EVENT_KINDS.length >= 20
  && ['task_created', 'attempt_started', 'evidence_recorded', 'effect_dispatched', 'disconnect', 'accepted', 'cancelled', 'failed', 'partial']
    .every((k) => TS.EVENT_KINDS.indexOf(k) >= 0),
  TS.EVENT_KINDS.length + ' tür');
{
  const fresh = TS.createState({ taskId: 'gorev-1' });
  check('başlangıç: taslak ve sonuç bilinmiyor',
    fresh.phase === S.DRAFT && TS.outcome(fresh) === O.UNKNOWN,
    fresh.phase + '/' + TS.outcome(fresh));
  const bad = [
    [{}, 'invalid_event'],
    [Object.assign({}, happy[0], { eventId: '' }), 'invalid_event'],
    [Object.assign({}, happy[0], { seq: 0 }), 'invalid_event'],
    [Object.assign({}, happy[0], { occurredAt: undefined }), 'invalid_event'],
    [Object.assign({}, happy[0], { kind: 'uydurma' }), 'unknown_kind'],
    [Object.assign({}, happy[0], { schemaVersion: 99 }), 'schema_version'],
  ];
  const reasons = bad.map(([ev]) => TS.applyEvent(fresh, ev).reason);
  check('zarf: bozuk olaylar nedeniyle reddedilir',
    JSON.stringify(reasons) === JSON.stringify(bad.map((x) => x[1])), reasons.join(','));
}

// ── 2. idempotency + sıra ──────────────────────────────────────────────────
section('idempotency ve sıra');
{
  const st0 = TS.createState();
  const st1 = applyList(st0, happy.slice(0, 5));
  const dup = TS.applyEvent(st1, happy[4]);
  check('tekrar: aynı eventId yeni etki üretmez',
    dup.applied === false && dup.duplicate === true && dup.reason === 'duplicate' && dup.state === st1,
    dup.reason);
  const changed = TS.applyEvent(st1, Object.assign({}, happy[4], { payload: { attempt: 1, sourceHash: 'baska' } }));
  check('tekrar: aynı eventId farklı gövdeyle gelse de ilk kayıt kazanır',
    changed.duplicate === true && changed.state === st1);
}
{
  // Boşluk: seq 3, seq 2 gelmeden REDDEDİLİR; durum kutusu aynı kalır.
  const st = applyList(TS.createState(), happy.slice(0, 1));
  const gap = TS.applyEvent(st, happy[2]);
  check('sıra boşluğu reddedilir, durum bozulmaz',
    gap.applied === false && gap.reason === 'gap' && gap.state === st,
    gap.reason + ' / olay=' + st.eventCount);
}
{
  // Eski seq: aynı koşuda geri dönüş yok.
  const st = applyList(TS.createState(), happy.slice(0, 3));
  const stale = TS.applyEvent(st, Object.assign({}, happy[1], { eventId: R1 + '-e9' }));
  check('eski seq reddedilir, durum bozulmaz',
    stale.applied === false && stale.reason === 'stale_seq' && stale.state === st,
    stale.reason);
}
{
  // Gelecek deneme: deneme numarası atlanamaz.
  const st = applyList(TS.createState(), happy.slice(0, 4));
  const skipped = TS.applyEvent(st, makeEvents(R2, [['attempt_started', { attempt: 3, attemptId: 'a3' }]])[0]);
  check('deneme numarası atlanamaz (future_attempt)',
    skipped.applied === false && skipped.reason === 'future_attempt' && skipped.state === st,
    skipped.reason);
}
{
  // Bugünkü koşu defteri (providers/run-events.js) GEÇİCİ tiplerin `seq`ini
  // tüketir ama satırı diske yazmaz: yaşam döngüsü olaylarında boşluk görünür.
  // Varsayılan sözleşme katıdır; defter bağdaştırıcısı açıkça gevşetir.
  const gapped = happy.map((ev) => (ev.seq >= 5 ? Object.assign({}, ev, { seq: ev.seq + 3 }) : ev));
  const strict = TS.replay(gapped);
  const loose = TS.replay(gapped, { allowSeqGaps: true });
  check('defter boşluğu: varsayılan KATI (gap reddedilir)',
    strict.phase !== S.ACCEPTED && strict.eventCount < happy.length,
    strict.phase + '/' + strict.eventCount);
  check('defter boşluğu: allowSeqGaps ile accepted/success',
    TS.outcome(loose) === O.SUCCESS && loose.eventCount === happy.length,
    loose.phase + '/' + TS.outcome(loose));
}

// ── 3. grup: iptal — aynı son durum ────────────────────────────────────────
section('grup A — iptal (4 dizi)');
{
  const cancelReady = makeEvents(R1, happyDefs.slice(0, 3))
    .concat(makeEvents(R1, [['cancelled', { attempt: 0, reason: 'kullanıcı iptal etti' }]], 4));
  const cancelRunning = makeEvents(R1, happyDefs.slice(0, 7))
    .concat(makeEvents(R1, [['cancelled', { attempt: 1, reason: 'kullanıcı iptal etti' }]], 8));
  const cancelVerifying = makeEvents(R1, happyDefs.slice(0, 10))
    .concat(makeEvents(R1, [['cancelled', { attempt: 1, reason: 'kullanıcı iptal etti' }]], 11));
  const cancelledAfterDisconnect = makeEvents(R1, happyDefs.slice(0, 7))
    .concat(makeEvents(R1, [
      ['disconnect', { attempt: 1 }],
      ['reconnect', { attempt: 1 }],
      ['cancelled', { attempt: 1, reason: 'kullanıcı iptal etti' }],
    ], 8));
  const states = [cancelReady, cancelRunning, cancelVerifying, cancelledAfterDisconnect]
    .map((events) => TS.replay(events));
  const first = TS.signature(states[0]);
  check('iptal: dört dizi de cancelled/cancelled',
    states.every((s) => s.phase === S.CANCELLED && TS.outcome(s) === O.CANCELLED),
    states.map((s) => s.phase + '/' + TS.outcome(s)).join(', '));
  check('iptal: dört dizi AYNI mantıksal son durumda',
    states.every((s) => logical(s) === logical(states[0])),
    JSON.stringify(first));
  check('iptal: hiçbir dizi başarı sayılmıyor',
    states.every((s) => TS.outcome(s) !== O.SUCCESS));
  check('iptal: kopma→yeniden bağlanma iptali engellemez',
    states[3].phase === S.CANCELLED && states[3].reconnects === 1);
  sequences += 4;
}

// ── 4. grup: kesinti / yeniden başlatma ────────────────────────────────────
section('grup B — kesinti ve yeniden başlatma (3 dizi)');
{
  const straight = TS.replay(happy);
  check('kesintisiz koşu: accepted/success',
    straight.phase === S.ACCEPTED && TS.outcome(straight) === O.SUCCESS);
  sequences += 1;

  // Çökme anı: adımlar bitmiş, doğrulama başlamamış.
  const beforeCrash = TS.replay(happy.slice(0, 7));
  const replayed = TS.replay(happy.slice(0, 7));
  check('çökme ortası: durum running',
    beforeCrash.phase === S.RUNNING && beforeCrash.attempt === 1);
  check('yeniden başlatma: aynı defter çökmeden önceki durumu BİREBİR kurar',
    eq(beforeCrash, replayed),
    `olay=${replayed.eventCount} fark=${eq(beforeCrash, replayed)}`);
  const continued = applyList(replayed, makeEvents(R1, happyDefs.slice(7), 8));
  check('kesinti sonrası devam: kesintisiz koşuyla AYNI kabul durumu',
    eq(continued, straight) && TS.outcome(continued) === O.SUCCESS);
  sequences += 1;

  // Doğrulama başladıktan sonra çökme.
  const beforeCrash2 = TS.replay(happy.slice(0, 10));
  check('çökme doğrulamada: durum verifying',
    beforeCrash2.phase === S.VERIFYING);
  check('ikinci çökme: yeniden oynatma durumu birebir kurar',
    eq(beforeCrash2, TS.replay(happy.slice(0, 10))));
  const continued2 = applyList(TS.replay(happy.slice(0, 10)), makeEvents(R1, happyDefs.slice(10), 11));
  check('ikinci kesinti sonrası devam: kabul durumu aynı',
    eq(continued2, straight));
  check('kesinti grubu: AYNI mantıksal son durum',
    logical(continued) === logical(straight) && logical(continued2) === logical(straight));
  sequences += 1;
}

// ── 5. grup: tekrarlı teslim / karışık sıra ────────────────────────────────
section('grup C — tekrarlı teslim (2 dizi)');
{
  const canonical = TS.replay(happy);
  let twice = TS.createState();
  let duplicateCount = 0;
  for (const ev of happy) {
    const first = TS.applyEvent(twice, ev);
    if (!first.applied) { twice = first.state; continue; }
    twice = first.state;
    const second = TS.applyEvent(twice, ev);
    if (second.duplicate === true && second.applied === false) duplicateCount += 1;
    twice = second.state;
  }
  check('tekrarlı teslim: her olay iki kez, ikinci teslim etkisiz',
    duplicateCount === happy.length,
    duplicateCount + '/' + happy.length);
  check('tekrarlı teslim: son durum kanonik koşuyla AYNI',
    eq(twice, canonical) && twice.eventCount === happy.length,
    `olay=${twice.eventCount}/${happy.length}`);
  sequences += 1;

  // deterministic karıştırma: çift indeksler baştan, tek indeksler sondan.
  const order = [0, 11, 1, 10, 2, 9, 3, 8, 4, 7, 5, 6];
  const shuffled = order.map((i) => happy[i]);
  const sorted = TS.applyAll(TS.createState(), shuffled);
  check('karışık sıra: kanonik sıraya çözülür, son durum AYNI',
    eq(sorted, canonical),
    `olay=${sorted.eventCount}`);
  sequences += 1;

  // Karışık teslimin ham `reduce` ile yapılması reddedilir; kurtarma yolu
  // applyAll'dır. Bu, "eski/bozuk sıra durumu bozmaz" kuralının kanıtı.
  let naive = TS.createState();
  let rejectedCount = 0;
  for (const ev of shuffled) {
    const r = TS.applyEvent(naive, ev);
    if (!r.applied && !r.duplicate) rejectedCount += 1;
    naive = r.state;
  }
  check('karışık sıra ham reduce ile reddedilir (kurtarma: applyAll)',
    rejectedCount > 0 && naive.eventCount < happy.length,
    `red=${rejectedCount} uygulanan=${naive.eventCount}/${happy.length}`);
}

// ── 6. grup: belirsiz dış etki ─────────────────────────────────────────────
section('grup D — belirsiz dış etki (3 dizi)');
{
  const uncertainDefs = happyDefs.slice(0, 7).concat([
    ['criterion_added', CRITERION],
    ['evidence_recorded', EVIDENCE],
    ['effect_dispatched', { attempt: 1, effectId: 'fx1', actionId: 'act1', kind: 'pull_request' }],
    ['disconnect', { attempt: 1 }],
  ]);
  const uncertainEvents = makeEvents(R1, uncertainDefs);
  const base = TS.replay(uncertainEvents);
  check('kopma: dış etki sonucu bilinmiyor, görev blocked/unknown_outcome',
    base.phase === S.BLOCKED
    && base.blocked && base.blocked.reason === 'unknown_outcome'
    && base.effects.fx1.status === 'unknown',
    base.phase + '/' + (base.blocked && base.blocked.reason));
  check('kopma: sonuç ASLA success değil, unknown',
    TS.outcome(base) === O.UNKNOWN && TS.outcome(base) !== O.SUCCESS,
    TS.outcome(base));
  sequences += 1;

  const shuffledBase = TS.applyAll(TS.createState(), uncertainEvents.slice().reverse());
  const doubledBase = (() => {
    const all = [];
    for (const ev of uncertainEvents) { all.push(ev); all.push(ev); }
    return TS.applyAll(TS.createState(), all);
  })();
  check('kopma: karışık ve çift teslim aynı belirsiz duruma iner',
    eq(shuffledBase, base) && eq(doubledBase, base));
  sequences += 2;

  // Yeniden bağlanma tek başına uzlaşma DEĞİLDİR ve otomatik tekrarı açmaz.
  const reconnectEv = makeEvents(R1, [['reconnect', { attempt: 1 }]], 12)[0];
  const reconnected = TS.reduce(base, reconnectEv);
  check('yeniden bağlanma: durum blocked/unknown kalır',
    reconnected.phase === S.BLOCKED && TS.outcome(reconnected) === O.UNKNOWN);
  const retryEv = makeEvents(R2, [['attempt_started', { attempt: 2, attemptId: 'a2', reason: 'retry' }]], 1)[0];
  const retryTry = TS.applyEvent(reconnected, retryEv);
  check('otomatik tekrar: uzlaşma olmadan REDDEDİLİR',
    retryTry.applied === false && retryTry.state === reconnected,
    retryTry.reason);
  const unblockEv = makeEvents(R1, [['unblocked', { attempt: 1 }]], 13)[0];
  const unblockTry = TS.applyEvent(reconnected, unblockEv);
  check('devam: uzlaşma olmadan unblocked REDDEDİLİR',
    unblockTry.applied === false && unblockTry.reason === 'effect_unreconciled',
    unblockTry.reason);
}

// ── 7. grup: açık uzlaşma ──────────────────────────────────────────────────
section('grup E — uzlaşma sonrası devam/yeniden deneme (2 dizi)');
{
  const baseDefs = happyDefs.slice(0, 7).concat([
    ['criterion_added', CRITERION],
    ['evidence_recorded', EVIDENCE],
    ['effect_dispatched', { attempt: 1, effectId: 'fx1', actionId: 'act1', kind: 'pull_request' }],
    ['disconnect', { attempt: 1 }],
  ]);
  const base = TS.replay(makeEvents(R1, baseDefs));

  // (a) Karşı taraf "uygulandı" dedi: aynı deneme doğrulanıp kabul edilir.
  const confirmed = applyList(base, makeEvents(R1, [
    ['effect_confirmed', { attempt: 1, effectId: 'fx1' }],
    ['unblocked', { attempt: 1 }],
    ['verify_started', { attempt: 1 }],
    ['review_requested', { attempt: 1 }],
    ['accepted', { attempt: 1 }],
  ], 12));
  check('uzlaşma (confirmed): accepted/success',
    confirmed.phase === S.ACCEPTED && TS.outcome(confirmed) === O.SUCCESS,
    confirmed.phase + '/' + TS.outcome(confirmed));
  check('uzlaşma (confirmed): etki confirmed, deneme sayısı 1',
    confirmed.effects.fx1.status === 'confirmed' && confirmed.attempts.length === 1);
  sequences += 1;

  // (b) Karşı taraf "uygulanmadı" dedi: YENİ deneme kimliğiyle tekrar.
  const notApplied = applyList(base, makeEvents(R1, [
    ['effect_not_applied', { attempt: 1, effectId: 'fx1', reason: 'istek ulaşmadı' }],
    ['unblocked', { attempt: 1 }],
  ], 12));
  const retried = applyList(notApplied, makeEvents(R2, [
    ['attempt_started', { attempt: 2, attemptId: 'a2', reason: 'retry' }],
    ['evidence_recorded', Object.assign({}, EVIDENCE, { attempt: 2 })],
    ['verify_started', { attempt: 2 }],
    ['review_requested', { attempt: 2 }],
    ['accepted', { attempt: 2 }],
  ]));
  check('uzlaşma (not_applied): yeni deneme ile accepted/success',
    retried.phase === S.ACCEPTED && TS.outcome(retried) === O.SUCCESS,
    retried.phase + '/' + TS.outcome(retried));
  check('uzlaşma (not_applied): etki not_applied, iki deneme kimliği korunur',
    retried.effects.fx1.status === 'not_applied'
    && retried.attempts.length === 2
    && retried.attempts[0].attemptId === 'a1'
    && retried.attempts[1].attemptId === 'a2');
  sequences += 1;
  check('uzlaşma grubu: iki dizi aynı mantıksal kazanç (accepted/success)',
    logical(confirmed) === logical(retried), JSON.stringify(TS.signature(confirmed)));
}

// ── 8. grup: kanıtsız başarı yok ───────────────────────────────────────────
section('grup F — kanıtsız başarı (6 dizi + 1)');
{
  // Zorunlu ölçüt + kanıt + doğrulama + inceleme; kabul denemesi.
  // Olay sırası kapının kendisidir: her vaka AÇIKÇA kurulur.
  function reviewEvents(evidence, after) {
    const head = makeEvents(R1, happyDefs.slice(0, 8));       // 1..8
    const ev = makeEvents(R1, [['evidence_recorded', evidence]], 9);
    const extra = Array.isArray(after) ? makeEvents(R1, after, 10) : [];
    const base = 10 + extra.length;
    const tail = makeEvents(R1, [
      ['verify_started', { attempt: 1 }],
      ['review_requested', { attempt: 1 }],
      ['accepted', { attempt: 1 }],
    ], base);
    return head.concat(ev, extra, tail);
  }

  const variants = [
    ['sıfır test', Object.assign({}, EVIDENCE, { testsRun: 0 }), [], 'criteria_unmet'],
    ['atlanan komut', Object.assign({}, EVIDENCE, { skipped: true }), [], 'criteria_unmet'],
    ['ayrıştırılamayan sonuç', Object.assign({}, EVIDENCE, { parseable: false }), [], 'criteria_unmet'],
    ['başarısız test', Object.assign({}, EVIDENCE, { result: 'failed' }), [], 'criteria_unmet'],
    ['eski ölçüt sürümü', Object.assign({}, EVIDENCE, { criterionVersion: 2 }), [], 'criteria_unmet'],
    ['değişen kapsam', EVIDENCE, [['scope_changed', { attempt: 1, sourceHash: 'src-2' }]], 'criteria_unmet'],
  ];
  for (const [label, evidence, after, reason] of variants) {
    const events = reviewEvents(evidence, after);
    const beforeAccept = TS.replay(events.slice(0, -1));
    const beforeOutcome = TS.outcome(beforeAccept);
    const accepted = events[events.length - 1];
    const res = TS.applyEvent(beforeAccept, accepted);
    check(`kanıtsız (${label}): kabul reddedilir (${reason})`,
      res.applied === false && res.reason === reason
      && res.state.phase === S.IN_REVIEW,
      res.reason + '/' + res.state.phase);
    check(`kanıtsız (${label}): sonuç success DEĞİL`,
      beforeOutcome !== O.SUCCESS && TS.outcome(res.state) !== O.SUCCESS
      && TS.outcome(res.state) === O.UNKNOWN,
      beforeOutcome + '→' + TS.outcome(res.state));
    sequences += 1;
  }

  // Hiç zorunlu ölçüt tanımlanmamış: kanıt zinciri yok, kabul yok.
  const noCriteriaDefs = [
    ['task_created', { attempt: 0, taskId: 'gorev-1', rootRunId: R1 }],
    ['plan_submitted', { attempt: 0 }],
    ['plan_approved', { attempt: 0 }],
    ['attempt_started', { attempt: 1, attemptId: 'a1' }],
    ['scope_changed', SCOPE],
    ['step_completed', { attempt: 1, stepId: 's1', index: 1 }],
    ['verify_started', { attempt: 1 }],
    ['review_requested', { attempt: 1 }],
    ['accepted', { attempt: 1 }],
  ];
  const noCriteria = makeEvents(R1, noCriteriaDefs);
  const beforeNo = TS.replay(noCriteria.slice(0, -1));
  const noRes = TS.applyEvent(beforeNo, noCriteria[noCriteria.length - 1]);
  check('kanıtsız (ölçüt yok): kabul reddedilir (criteria_missing)',
    noRes.applied === false && noRes.reason === 'criteria_missing'
    && noRes.state.phase === S.IN_REVIEW,
    noRes.reason);
  check('kanıtsız (ölçüt yok): sonuç success DEĞİL',
    TS.outcome(noRes.state) === O.UNKNOWN);
  sequences += 1;

  // Kanıt SAĞLAM olsa bile kabul edilmeden önce sonuç success değildir.
  const satisfiedReview = TS.replay(makeEvents(R1, happyDefs.slice(0, 11)));
  check('success yalnız accepted sonrası: incelemede sonuç unknown',
    TS.outcome(satisfiedReview) === O.UNKNOWN
    && TS.criteriaReport(satisfiedReview).satisfied === 1,
    TS.outcome(satisfiedReview));

  // Savunma katmanı: kabul edilmiş bir durumun kanıtı sonradan bozulursa
  // `outcome` yine success DEMEMELİ (kabul olayı bunu engeller; projeksiyon
  // ayrıca kapıyı tutar).
  const accepted = TS.replay(happy);
  const tamper = (fn) => {
    const copy = JSON.parse(JSON.stringify(accepted));
    fn(copy);
    return copy;
  };
  check('accepted: successEligible true', TS.successEligible(accepted) && TS.outcome(accepted) === O.SUCCESS);
  const staleScope = tamper((s) => { s.hashes.sourceHash = 'src-baska'; });
  check('accepted + değişen kapsam: outcome unknown',
    TS.outcome(staleScope) === O.UNKNOWN && TS.successEligible(staleScope) === false);
  const zeroTest = tamper((s) => { s.evidence.c1.testsRun = 0; });
  check('accepted + sıfır test: outcome unknown',
    TS.outcome(zeroTest) === O.UNKNOWN && TS.successEligible(zeroTest) === false);
  const unknownEffect = tamper((s) => { s.effects.fx9 = { effectId: 'fx9', status: 'unknown' }; });
  check('accepted + belirsiz etki: outcome unknown',
    TS.outcome(unknownEffect) === O.UNKNOWN && TS.successEligible(unknownEffect) === false);
}

// ── 9. yeniden deneme: kimlik + korunan maliyet/başarısızlık ──────────────
section('grup G — yeniden deneme (2 dizi)');
{
  const baseDefs = [
    ['task_created', { attempt: 0, taskId: 'gorev-1', rootRunId: R1 }],
    ['plan_submitted', { attempt: 0 }],
    ['plan_approved', { attempt: 0 }],
    ['attempt_started', { attempt: 1, attemptId: 'a1' }],
    ['scope_changed', SCOPE],
    ['criterion_added', CRITERION],
    ['cost_recorded', { attempt: 1, usd: 0.3, tokens: 1000, requestId: 'req-1' }],
  ];
  const failedEvents = makeEvents(R1, baseDefs.concat([
    ['failed', { attempt: 1, reason: 'test_failed' }],
  ]));
  const failed = TS.replay(failedEvents);
  check('başarısız deneme: failed/failure',
    failed.phase === S.FAILED && TS.outcome(failed) === O.FAILURE
    && failed.attempts[0].endedReason === 'failed'
    && failed.failures[0].reason === 'test_failed');

  // Aynı attemptId ikinci kez kullanılamaz.
  const retryStart = makeEvents(R2, [['attempt_started', { attempt: 2, attemptId: 'a1' }]], 1)[0];
  const reuse = TS.applyEvent(failed, retryStart);
  check('yeniden deneme: aynı attemptId reddedilir',
    reuse.applied === false && reuse.reason === 'attempt_reused' && reuse.state === failed,
    reuse.reason);

  const retried = applyList(failed, makeEvents(R2, [
    ['attempt_started', { attempt: 2, attemptId: 'a2', reason: 'retry' }],
    ['cost_recorded', { attempt: 2, usd: 0.1, tokens: 500, requestId: 'req-2' }],
    ['evidence_recorded', Object.assign({}, EVIDENCE, { attempt: 2 })],
    ['verify_started', { attempt: 2 }],
    ['review_requested', { attempt: 2 }],
    ['accepted', { attempt: 2 }],
  ]));
  check('yeniden deneme: yeni kimlikle accepted/success',
    retried.phase === S.ACCEPTED && TS.outcome(retried) === O.SUCCESS
    && retried.attempts.length === 2
    && retried.attempts[1].attemptId === 'a2');
  check('yeniden deneme: önceki maliyet ve başarısızlık SİLİNMEZ',
    retried.attempts[0].usd === 0.3
    && retried.attempts[0].endedReason === 'failed'
    && retried.failures.length === 1
    && retried.failures[0].reason === 'test_failed'
    && retried.cost.usd === 0.4,
    `önceki=${retried.attempts[0].usd} toplam=${retried.cost.usd}`);
  sequences += 1;

  // Gecikmeli fatura eski denemeye yazılır, toplam korunur. (R1 son seq 8.)
  const late = TS.applyEvent(retried, makeEvents(R1, [
    ['cost_recorded', { attempt: 1, usd: 0.2, tokens: 100, requestId: 'req-3' }],
  ], 9)[0]);
  check('gecikmeli fatura eski denemeye yazılır',
    late.applied === true && late.state.attempts[0].usd === 0.5
    && late.state.cost.usd === 0.6,
    late.applied ? `${late.state.attempts[0].usd}/${late.state.cost.usd}` : late.reason);

  // Aynı requestId ikinci kez faturalanmaz (yeni eventId olsa bile).
  const doubleBill = TS.applyEvent(late.state, makeEvents(R1, [
    ['cost_recorded', { attempt: 1, usd: 0.2, tokens: 100, requestId: 'req-3' }],
  ], 10)[0]);
  check('aynı requestId ikinci kez faturalanmaz',
    doubleBill.applied === true && doubleBill.note === 'already'
    && doubleBill.state.cost.usd === 0.6,
    doubleBill.note + '/' + doubleBill.state.cost.usd);

  // Eski denemeden gelen yaşam döngüsü olayı (maliyet değil) reddedilir.
  const staleAttempt = TS.applyEvent(retried, makeEvents(R1, [
    ['step_completed', { attempt: 1, stepId: 's9', index: 1 }],
  ], 9)[0]);
  check('eski denemeden yaşam döngüsü olayı reddedilir (stale_attempt)',
    staleAttempt.applied === false && staleAttempt.reason === 'stale_attempt'
    && staleAttempt.state === retried,
    staleAttempt.reason);

  // Kısmi sonuç ayrı terminaldir; yeniden deneme onu da sürdürür.
  const partialEvents = makeEvents(R1, baseDefs.concat([
    ['partial', { attempt: 1, reason: 'iki adım tamam' }],
  ]));
  const partial = TS.replay(partialEvents);
  check('kısmi sonuç: partial/partial (başarıdan ayrı terminal)',
    partial.phase === S.PARTIAL && TS.outcome(partial) === O.PARTIAL);
  const partialRetry = applyList(partial, makeEvents(R2, [
    ['attempt_started', { attempt: 2, attemptId: 'a2', reason: 'retry' }],
    ['evidence_recorded', Object.assign({}, EVIDENCE, { attempt: 2 })],
    ['verify_started', { attempt: 2 }],
    ['review_requested', { attempt: 2 }],
    ['accepted', { attempt: 2 }],
  ]));
  check('kısmi sonuç sonrası yeniden deneme accepted/success',
    TS.outcome(partialRetry) === O.SUCCESS
    && partialRetry.attempts[0].endedReason === 'partial');
  check('yeniden deneme grubu: iki dizi aynı mantıksal kazanç',
    logical(retried) === logical(partialRetry));
  sequences += 1;
}

// ── 10. dış etki: tek kullanımlık kimlik ───────────────────────────────────
section('dış etki — tek kullanımlık kimlik');
{
  const runningDefs = happyDefs.slice(0, 7).concat([
    ['criterion_added', CRITERION],
    ['evidence_recorded', EVIDENCE],
    ['effect_dispatched', { attempt: 1, effectId: 'fx1', actionId: 'act1', kind: 'pull_request' }],
  ]);
  const st = TS.replay(makeEvents(R1, runningDefs));
  check('etki: uçuşta pending',
    st.effects.fx1.status === 'pending' && st.phase === S.RUNNING);

  const sameEffect = TS.applyEvent(st, makeEvents(R1, [
    ['effect_dispatched', { attempt: 1, effectId: 'fx1', actionId: 'act2' }],
  ], 11)[0]);
  check('aynı effectId ikinci kez gönderilemez',
    sameEffect.applied === false && sameEffect.reason === 'duplicate_effect'
    && sameEffect.state === st,
    sameEffect.reason);

  const sameAction = TS.applyEvent(st, makeEvents(R1, [
    ['effect_dispatched', { attempt: 1, effectId: 'fx2', actionId: 'act1' }],
  ], 11)[0]);
  check('aynı onay kimliği (actionId) ikinci etki üretmez',
    sameAction.applied === false && sameAction.reason === 'action_reused'
    && sameAction.state === st,
    sameAction.reason);

  const verifyTry = TS.applyEvent(st, makeEvents(R1, [['verify_started', { attempt: 1 }]], 11)[0]);
  check('uçuştaki etki varken doğrulamaya geçilemez',
    verifyTry.applied === false && verifyTry.reason === 'effect_unreconciled'
    && verifyTry.state === st,
    verifyTry.reason);

  // İptal, belirsiz etkiyi SİLMEZ: sınıflandırma cancelled, etki raporu ayrı.
  const cancelledUnknown = TS.replay(makeEvents(R1, runningDefs.concat([
    ['disconnect', { attempt: 1 }],
    ['cancelled', { attempt: 1, reason: 'kullanıcı vazgeçti' }],
  ])));
  check('iptal belirsiz etkiyi silmez (cancelled + effectReport.unknown)',
    TS.outcome(cancelledUnknown) === O.CANCELLED
    && TS.effectReport(cancelledUnknown).unknown.indexOf('fx1') >= 0,
    TS.outcome(cancelledUnknown) + '/' + TS.effectReport(cancelledUnknown).unknown.join(','));
}

// ── 11. durum geçişi tablosu ───────────────────────────────────────────────
section('geçiş tablosu');
{
  const draftAllowed = TS.allowedEvents(S.DRAFT);
  const acceptedAllowed = TS.allowedEvents(S.ACCEPTED);
  check('tablo: taslakta plan/iptal/ölçüt var, attempt yok',
    draftAllowed.indexOf('plan_submitted') >= 0
    && draftAllowed.indexOf('cancelled') >= 0
    && draftAllowed.indexOf('criterion_added') >= 0
    && draftAllowed.indexOf('attempt_started') < 0,
    draftAllowed.join(','));
  check('tablo: kabulde yalnız kapsam/maliyet/uzlaşma olayları',
    acceptedAllowed.indexOf('scope_changed') >= 0
    && acceptedAllowed.indexOf('cost_recorded') >= 0
    && acceptedAllowed.indexOf('attempt_started') < 0
    && acceptedAllowed.indexOf('cancelled') < 0,
    acceptedAllowed.join(','));
  const draftState = TS.replay(happy.slice(0, 2));
  const badTransition = TS.applyEvent(draftState, makeEvents(R1, [['verify_started', { attempt: 0 }]], 3)[0]);
  check('tablo: taslakta verify_started reddedilir',
    badTransition.applied === false && badTransition.reason === 'transition'
    && badTransition.state === draftState,
    badTransition.reason);
}

// ── rapor ──────────────────────────────────────────────────────────────────
check(`dizi sayısı: ${sequences} olay dizisi sınandı (en az 8)`,
  sequences >= 8, String(sequences));

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
