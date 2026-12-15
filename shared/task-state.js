// reMona — GÖREV YAŞAM DÖNGÜSÜ DURUM MAKİNESİ (ORTAK, SAF).
//
// Amaç: masaüstü, komut satırı ve arka plan aynı görev kaydını okusun. Bugün
// koşu sonu bilgisi üç yere dağılmıştır: `agent.js`in `done` zarfındaki serbest
// `reason` dizesi, renderer'ın `meta.stopped/interrupted` işaretleri ve komutun
// çıkış kodu. Aynı mantıksal sonuç (iptal, kopma, yeniden başlatma) bu üç
// yüzeyde farklı görünebiliyor. Bu modül olayları TEK bir saf indirgeyiciyle
// duruma çevirir ve sonucu `outcome()` ile sınıflandırır.
//
// SÖZLEŞME
//   1. SAF: Date.now / Math.random / dosya / ağ YOK. Aynı olay dizisi her zaman
//      aynı durumu üretir; bu yüzden "yeniden başlatma" defterin yeniden
//      oynatılmasıdır (replay).
//   2. OLAY ZARFI: { eventId, runId, seq, kind, occurredAt, schemaVersion,
//      payload }. `seq` koşu başına 1'den başlar ve MONOTON artar.
//   3. TEKRAR: aynı `eventId` ikinci kez gelirse YENİ ETKİ üretmez (idempotent).
//      Aynı `seq` farklı bir olayla gelirse olay REDDEDİLİR.
//   4. SIRA: boşluk (`seq > son+1`) ve eski (`seq <= son`) olay reddedilir.
//      Reddedilen olay durumu BOZMAZ (`reduce` aynı nesneyi döndürür).
//   5. SONUÇ: `success` YALNIZ kabul edilmiş (accepted) ve her ZORUNLU ölçüt
//      geçerli kanıtla sağlanmışsa. Test sayısı sıfır, atlanan komut,
//      ayrıştırılamayan sonuç veya uzlaşılmamış dış etki başarı ÜRETEMEZ.
//   6. DIŞ ETKİ: kopma sırasında sonucu bilinmeyen dış etki, açık
//      `effect_confirmed` / `effect_not_applied` olmadan sürdürülemez;
//      otomatik tekrar REDDEDİLİR.
//
// İki yüzey, tek dosya (providers/run-events.js kalıbı): ana süreçte/komutta
// `require`, renderer'da `<script>`. Dosya sistemi ve ağ kullanılmaz.
(function (root) {
  'use strict';

  const SCHEMA = 1;

  // ── durumlar ───────────────────────────────────────────────────────────────
  // Plan §05 "Durum geçişleri": Taslak → plan onayı → hazır → çalışıyor →
  // doğrulanıyor → incelemede → kabul edildi. İptal/başarısız/kısmi AYRI
  // terminal durumlardır; "başarısız" ile "bilinmeyen" karıştırılmaz.
  const STATES = Object.freeze({
    DRAFT: 'draft',
    AWAITING_PLAN_APPROVAL: 'awaiting_plan_approval',
    READY: 'ready',
    BLOCKED: 'blocked',
    RUNNING: 'running',
    VERIFYING: 'verifying',
    IN_REVIEW: 'in_review',
    ACCEPTED: 'accepted',
    CANCELLED: 'cancelled',
    FAILED: 'failed',
    PARTIAL: 'partial',
  });

  const ALL_PHASES = [
    STATES.DRAFT, STATES.AWAITING_PLAN_APPROVAL, STATES.READY, STATES.BLOCKED,
    STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.ACCEPTED,
    STATES.CANCELLED, STATES.FAILED, STATES.PARTIAL,
  ];
  const ACTIVE_PHASES = [
    STATES.DRAFT, STATES.AWAITING_PLAN_APPROVAL, STATES.READY, STATES.BLOCKED,
    STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW,
  ];
  // Başarı OLMAYAN terminal durumlar. `blocked` terminal değildir: iş bekliyor.
  const NON_SUCCESS_TERMINALS = [STATES.CANCELLED, STATES.FAILED, STATES.PARTIAL];

  // ── durma gerekçeleri ──────────────────────────────────────────────────────
  // Plan: "İzin, kaynak ve bütçe bekleyen işler açık gerekçeyle durur."
  // Dördüncü gerekçe kopma sonrası belirsiz dış etkidir: otomatik devam yok.
  const BLOCK_REASONS = Object.freeze({
    PERMISSION: 'permission',
    RESOURCE: 'resource',
    BUDGET: 'budget',
    UNKNOWN_OUTCOME: 'unknown_outcome',
  });
  const BLOCK_REASON_LIST = [
    BLOCK_REASONS.PERMISSION, BLOCK_REASONS.RESOURCE,
    BLOCK_REASONS.BUDGET, BLOCK_REASONS.UNKNOWN_OUTCOME,
  ];

  // ── sonuç projeksiyonu ─────────────────────────────────────────────────────
  const OUTCOMES = Object.freeze({
    SUCCESS: 'success',
    FAILURE: 'failure',
    CANCELLED: 'cancelled',
    PARTIAL: 'partial',
    UNKNOWN: 'unknown',
  });

  // ── olay türleri ───────────────────────────────────────────────────────────
  const EVENT_KINDS = Object.freeze([
    'task_created',
    'plan_submitted',
    'plan_approved',
    'plan_rejected',
    'attempt_started',
    'step_completed',
    'criterion_added',
    'evidence_recorded',
    'scope_changed',
    'effect_dispatched',
    'effect_confirmed',
    'effect_not_applied',
    'disconnect',
    'reconnect',
    'blocked',
    'unblocked',
    'verify_started',
    'review_requested',
    'review_rejected',
    'accepted',
    'cancelled',
    'failed',
    'partial',
    'cost_recorded',
  ]);

  const PLAN_KINDS = ['task_created', 'plan_submitted', 'plan_approved', 'plan_rejected'];
  const HASH_KEYS = ['sourceHash', 'patchHash', 'environmentHash', 'testHash'];

  // Hangi olay hangi durumda KABUL edilir. Bazı satırlar ayrıca gerekçe
  // denetimi ister (accepted → ölçüt/kanıt, unblocked → uzlaşma).
  const KIND_PHASES = {
    task_created: [STATES.DRAFT],
    plan_submitted: [STATES.DRAFT],
    plan_approved: [STATES.AWAITING_PLAN_APPROVAL],
    plan_rejected: [STATES.AWAITING_PLAN_APPROVAL],
    attempt_started: [STATES.READY, STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.FAILED, STATES.PARTIAL],
    step_completed: [STATES.RUNNING],
    criterion_added: [STATES.DRAFT, STATES.AWAITING_PLAN_APPROVAL, STATES.READY, STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW],
    evidence_recorded: [STATES.RUNNING, STATES.VERIFYING],
    scope_changed: [STATES.READY, STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.ACCEPTED],
    effect_dispatched: [STATES.RUNNING, STATES.IN_REVIEW],
    effect_confirmed: ALL_PHASES,
    effect_not_applied: ALL_PHASES,
    disconnect: [STATES.READY, STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.BLOCKED],
    reconnect: [STATES.READY, STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.BLOCKED],
    blocked: [STATES.READY, STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW],
    unblocked: [STATES.BLOCKED],
    verify_started: [STATES.RUNNING],
    review_requested: [STATES.VERIFYING],
    review_rejected: [STATES.IN_REVIEW],
    accepted: [STATES.IN_REVIEW],
    cancelled: [STATES.DRAFT, STATES.AWAITING_PLAN_APPROVAL, STATES.READY, STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.BLOCKED],
    failed: [STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.BLOCKED],
    partial: [STATES.RUNNING, STATES.VERIFYING, STATES.IN_REVIEW, STATES.BLOCKED],
    cost_recorded: ALL_PHASES,
  };

  // Kimlikler nesne anahtarı olarak da kullanılır (criterionId, effectId):
  // `__proto__` gibi anahtarlar durumu bozmasın diye dar bir desen uygulanır.
  const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;

  function idOf(v) {
    const s = v == null ? '' : String(v);
    return SAFE_ID.test(s) ? s : '';
  }

  function textOf(v, max) {
    const s = v == null ? '' : String(v);
    return s.length > (max || 400) ? s.slice(0, max || 400) : s;
  }

  // ── durum ──────────────────────────────────────────────────────────────────
  function createState(opts) {
    const o = opts || {};
    return {
      schemaVersion: SCHEMA,
      taskId: textOf(o.taskId, 200),
      rootRunId: textOf(o.rootRunId, 200),
      workspaceId: textOf(o.workspaceId, 200),
      baseRevision: textOf(o.baseRevision, 200),
      phase: STATES.DRAFT,
      attempt: 0,
      attemptId: '',
      runId: '',
      attempts: [],
      steps: [],
      criteria: {},
      evidence: {},
      hashes: { sourceHash: '', patchHash: '', environmentHash: '', testHash: '' },
      effects: {},
      effectActions: {},
      failures: [],
      review: null,
      reviews: [],
      blocked: null,
      cost: { usd: 0, tokens: 0 },
      costRequests: {},
      disconnected: false,
      disconnects: 0,
      reconnects: 0,
      reconciles: 0,
      lastSeqByRun: {},
      appliedIds: {},
      eventCount: 0,
      lastEvent: null,
    };
  }

  function clone(v) {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(clone);
    const out = {};
    for (const k of Object.keys(v)) out[k] = clone(v[k]);
    return out;
  }

  // ── olay doğrulama ─────────────────────────────────────────────────────────
  function normalizeEvent(ev) {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return { error: 'invalid_event', field: '' };
    const eventId = idOf(ev.eventId);
    if (!eventId) return { error: 'invalid_event', field: 'eventId' };
    const runId = idOf(ev.runId);
    if (!runId) return { error: 'invalid_event', field: 'runId' };
    const seq = Number(ev.seq);
    if (!Number.isInteger(seq) || seq < 1) return { error: 'invalid_event', field: 'seq' };
    const kind = String(ev.kind || '');
    if (EVENT_KINDS.indexOf(kind) < 0) return { error: 'unknown_kind', field: 'kind' };
    const schemaVersion = Number(ev.schemaVersion);
    if (!Number.isInteger(schemaVersion) || schemaVersion < 1 || schemaVersion > SCHEMA) {
      return { error: 'schema_version', field: 'schemaVersion' };
    }
    // Saat sırası TEK BAŞINA sıralama kaynağı değildir (plan: "Saat sırası tek
    // başına kullanılmaz"); yalnız olayın ne zaman olduğunu taşır.
    const clock = ev.occurredAt;
    const clockOk = (typeof clock === 'number' && Number.isFinite(clock))
      || (typeof clock === 'string' && clock.trim().length > 0);
    if (!clockOk) return { error: 'invalid_event', field: 'occurredAt' };
    const payload = (ev.payload && typeof ev.payload === 'object' && !Array.isArray(ev.payload))
      ? ev.payload : {};
    return { event: { eventId, runId, seq, kind, occurredAt: clock, schemaVersion, payload } };
  }

  // attemptOf — olayın deneme numarası. Plan olayları 0'dır (henüz deneme yok).
  // Diğer olaylar `payload.attempt` taşımıyorsa AKTİF denemeye aittir; bu,
  // olay sözleşmesini zorunlu alanla büyütmemek içindir. Yeniden oynatmada
  // (applyAll) sıralama için `payload.attempt` AÇIKÇA taşınmalıdır.
  function attemptOf(event, state) {
    const raw = event.payload ? event.payload.attempt : undefined;
    const n = Number(raw);
    if (PLAN_KINDS.indexOf(event.kind) >= 0) {
      if (raw !== undefined && n !== 0) return -1;
      return 0;
    }
    if (event.kind === 'attempt_started') {
      return (Number.isInteger(n) && n >= 1) ? n : -1;
    }
    if (Number.isInteger(n) && n >= 0) return n;
    return state.attempt;
  }

  // orderError — sıra/gap denetimi. `seq` her koşu kimliği için 1'den başlar,
  // boşluksuz artar. Eski denemeden gelen maliyet satırı tek istisnadır:
  // gecikmeli fatura önceki denemenin kaydına yazılır (silinmez).
  //
  // `opts.allowSeqGaps` — VARSAYILAN KAPALI. Bugünkü koşu defteri
  // (providers/run-events.js) GEÇİCİ tipleri diske yazmaz ama `seq` numarasını
  // TÜKETİR; defterden yaşam döngüsü olayı okuyan bağdaştırıcı (B01) boşlukları
  // "eksik olay" sanmamalıdır. Bu seçenek YALNIZ boşluğu hoş görür; eski/tekrar
  // `seq` yine reddedilir ve varsayılan sözleşme katı kalır.
  function orderError(state, event, attempt, opts) {
    const last = state.lastSeqByRun[event.runId] || 0;
    if (event.seq <= last) return 'stale_seq';
    if (event.seq > last + 1 && !(opts && opts.allowSeqGaps === true)) return 'gap';
    if (attempt < 0) return 'bad_attempt';
    if (attempt < state.attempt) {
      return event.kind === 'cost_recorded' ? '' : 'stale_attempt';
    }
    if (attempt > state.attempt) {
      if (event.kind === 'attempt_started' && attempt === state.attempt + 1) return '';
      return 'future_attempt';
    }
    if (event.kind === 'attempt_started') return 'bad_attempt'; // aynı numara ikinci kez
    return '';
  }

  // ── kanıt / ölçüt ──────────────────────────────────────────────────────────
  // "Bir sonucun geçerli sayılması": zorunlu maddelerin tamamı MEVCUT kaynak,
  // test ve ortamla eşleşmeli. Aşağıdaki tek fonksiyon bu kuralın tek yeridir.
  function criterionSatisfied(state, criterionId) {
    const c = state.criteria[criterionId];
    const e = state.evidence[criterionId];
    if (!c || !e) return false;
    if (e.result !== 'passed') return false;
    if (!(Number(e.testsRun) > 0)) return false;      // sıfır test → başarı yok
    if (e.skipped === true) return false;             // atlanan komut → başarı yok
    if (e.parseable !== true) return false;           // ayrıştırılamayan sonuç → yok
    if (Number(c.version) !== Number(e.criterionVersion)) return false;
    // Kapsam değiştiyse eski kanıt geçersizdir. Boş güncel özet "kapsamsız"
    // sayılır (henüz sürüm bağlanmamış); doluysa kanıt AYNI olmalıdır.
    for (const k of HASH_KEYS) {
      if (state.hashes[k] && e[k] !== state.hashes[k]) return false;
    }
    return true;
  }

  function criteriaReport(state) {
    const ids = Object.keys(state.criteria || {}).sort();
    const requiredIds = ids.filter((id) => state.criteria[id].required === true);
    const satisfiedIds = requiredIds.filter((id) => criterionSatisfied(state, id));
    const missing = requiredIds.filter((id) => satisfiedIds.indexOf(id) < 0);
    return {
      required: requiredIds.length,
      satisfied: satisfiedIds.length,
      missing,
      optional: ids.filter((id) => state.criteria[id].required !== true),
    };
  }

  // ── dış etki ───────────────────────────────────────────────────────────────
  function effectReport(state) {
    const out = { pending: [], unknown: [], confirmed: [], not_applied: [] };
    for (const id of Object.keys(state.effects || {}).sort()) {
      const fx = state.effects[id];
      if (out[fx.status]) out[fx.status].push(id);
    }
    return out;
  }

  function unsettledEffects(state) {
    const rep = effectReport(state);
    return rep.pending.concat(rep.unknown);
  }

  function hasUnsettledEffects(state) {
    return unsettledEffects(state).length > 0;
  }

  // ── geçişler ───────────────────────────────────────────────────────────────
  // applyKind — doğrulanmış olayı KOPYAYA uygular. `{ok:false, reason}` dönerse
  // çağıran özgün durumu döndürür: reddedilen olay durum bırakmaz.
  function applyKind(next, event, attempt) {
    const p = event.payload || {};

    switch (event.kind) {
      case 'task_created': {
        const hadIdentity = !!(next.taskId || next.rootRunId);
        const taskId = textOf(p.taskId, 200);
        if (!taskId && !next.taskId) return { ok: false, reason: 'bad_identity' };
        if (taskId && next.taskId && taskId !== next.taskId) return { ok: false, reason: 'identity_mismatch' };
        const rootRunId = textOf(p.rootRunId, 200) || event.runId;
        if (next.rootRunId && rootRunId !== next.rootRunId) return { ok: false, reason: 'identity_mismatch' };
        if (!next.taskId) next.taskId = taskId;
        next.rootRunId = next.rootRunId || rootRunId;
        if (p.workspaceId !== undefined) {
          const ws = textOf(p.workspaceId, 200);
          if (next.workspaceId && ws && ws !== next.workspaceId) return { ok: false, reason: 'identity_mismatch' };
          next.workspaceId = next.workspaceId || ws;
        }
        if (p.baseRevision !== undefined) {
          const rev = textOf(p.baseRevision, 200);
          if (next.baseRevision && rev && rev !== next.baseRevision) return { ok: false, reason: 'identity_mismatch' };
          next.baseRevision = next.baseRevision || rev;
        }
        return { ok: true, note: hadIdentity ? 'already' : '' };
      }

      case 'plan_submitted':
        next.phase = STATES.AWAITING_PLAN_APPROVAL;
        return { ok: true };

      case 'plan_approved':
        next.phase = STATES.READY;
        return { ok: true };

      case 'plan_rejected':
        next.phase = STATES.DRAFT;
        return { ok: true, note: textOf(p.reason, 200) };

      case 'attempt_started': {
        if (next.blocked) return { ok: false, reason: 'blocked' };
        if (hasUnsettledEffects(next)) return { ok: false, reason: 'effect_unreconciled' };
        const no = Number(p.attempt);
        if (!Number.isInteger(no) || no !== next.attempt + 1) return { ok: false, reason: 'bad_attempt' };
        const aid = idOf(p.attemptId);
        if (!aid) return { ok: false, reason: 'bad_attempt_id' };
        if (next.attempts.some((a) => a.attemptId === aid)) return { ok: false, reason: 'attempt_reused' };
        const from = next.phase;
        if (from === STATES.READY && next.attempt !== 0) return { ok: false, reason: 'bad_attempt' };
        const prior = currentAttempt(next);
        if (prior && !prior.endedReason) {
          // Kesilen/terk edilen deneme SİLİNMEZ: maliyeti ve sonucu saklanır.
          prior.endedReason = from === STATES.FAILED ? 'failed'
            : from === STATES.PARTIAL ? 'partial' : 'abandoned';
        }
        next.attempt = no;
        next.attemptId = aid;
        next.runId = event.runId;
        next.phase = STATES.RUNNING;
        next.review = null;
        next.attempts.push({
          attempt: no,
          attemptId: aid,
          runId: event.runId,
          reason: textOf(p.reason, 80) || (from === STATES.READY ? 'initial' : 'retry'),
          startedSeq: { runId: event.runId, seq: event.seq },
          endedReason: '',
          usd: 0,
          tokens: 0,
          steps: 0,
        });
        return { ok: true };
      }

      case 'step_completed': {
        const stepId = idOf(p.stepId);
        if (!stepId) return { ok: false, reason: 'bad_step' };
        const mine = next.steps.filter((s) => s.attempt === next.attempt);
        if (mine.some((s) => s.stepId === stepId)) return { ok: true, note: 'already' };
        const index = Number(p.index);
        if (Number.isInteger(index) && index !== mine.length + 1) return { ok: false, reason: 'step_order' };
        next.steps.push({
          attempt: next.attempt,
          stepId,
          index: mine.length + 1,
          atSeq: { runId: event.runId, seq: event.seq },
        });
        const cur = currentAttempt(next);
        if (cur) cur.steps += 1;
        return { ok: true };
      }

      case 'criterion_added': {
        const criterionId = idOf(p.criterionId);
        if (!criterionId) return { ok: false, reason: 'bad_criterion' };
        const version = Number(p.version);
        if (!Number.isInteger(version) || version < 1) return { ok: false, reason: 'bad_criterion' };
        const prev = next.criteria[criterionId];
        next.criteria[criterionId] = {
          criterionId,
          required: p.required === true,
          testRef: textOf(p.testRef, 300),
          reviewer: textOf(p.reviewer, 120),
          version,
          addedSeq: prev ? prev.addedSeq : { runId: event.runId, seq: event.seq },
        };
        return { ok: true };
      }

      case 'evidence_recorded': {
        const criterionId = idOf(p.criterionId);
        if (!criterionId) return { ok: false, reason: 'bad_criterion' };
        if (!next.criteria[criterionId]) return { ok: false, reason: 'unknown_criterion' };
        const result = String(p.result || '');
        if (['passed', 'failed', 'error', 'unknown'].indexOf(result) < 0) return { ok: false, reason: 'bad_evidence' };
        const testsRun = Number(p.testsRun);
        if (!Number.isInteger(testsRun) || testsRun < 0) return { ok: false, reason: 'bad_evidence' };
        const criterionVersion = Number(p.criterionVersion);
        if (!Number.isInteger(criterionVersion) || criterionVersion < 1) return { ok: false, reason: 'bad_evidence' };
        const evidence = {
          criterionId,
          result,
          testsRun,
          skipped: p.skipped === true,
          // Açıkça `true` denmeyen sonuç ayrıştırılamamış sayılır: eksik alan
          // yüzünden sahte başarı doğmasın (B02/C02 aynı kuralı kullanacak).
          parseable: p.parseable === true,
          criterionVersion,
          artifactRef: textOf(p.artifactRef, 300),
          recordedSeq: { runId: event.runId, seq: event.seq },
        };
        for (const k of HASH_KEYS) evidence[k] = p[k] === undefined ? '' : textOf(p[k], 200);
        next.evidence[criterionId] = evidence;
        return { ok: true };
      }

      case 'scope_changed': {
        let touched = 0;
        for (const k of HASH_KEYS) {
          if (p[k] === undefined) continue;
          if (typeof p[k] !== 'string') return { ok: false, reason: 'bad_scope' };
          if (!p[k]) continue;
          next.hashes[k] = textOf(p[k], 200);
          touched += 1;
        }
        if (!touched) return { ok: false, reason: 'bad_scope' };
        // Kapsam değişince önceki kanıt geçersizleşir: kabul edilmiş görev
        // yeniden doğrulamaya döner (sahte yeşil kalmaz).
        if (next.phase === STATES.ACCEPTED || next.phase === STATES.IN_REVIEW) {
          next.phase = STATES.VERIFYING;
        }
        return { ok: true };
      }

      case 'effect_dispatched': {
        // Sonucu bilinmeyen etki varken YENİ dış etki başlatılamaz.
        const rep = effectReport(next);
        if (rep.unknown.length) return { ok: false, reason: 'effect_unreconciled' };
        const effectId = idOf(p.effectId);
        const actionId = idOf(p.actionId);
        if (!effectId || !actionId) return { ok: false, reason: 'bad_effect' };
        // Bir onay iki dış etki üretmesin: aynı effectId ve aynı actionId
        // ikinci kez kullanılamaz (tek kullanımlık kimlik).
        if (next.effects[effectId]) return { ok: false, reason: 'duplicate_effect' };
        if (next.effectActions[actionId]) return { ok: false, reason: 'action_reused' };
        next.effects[effectId] = {
          effectId,
          actionId,
          kind: textOf(p.kind, 120) || 'external',
          status: 'pending',
          dispatchedSeq: { runId: event.runId, seq: event.seq },
          reconciledSeq: null,
        };
        next.effectActions[actionId] = effectId;
        return { ok: true };
      }

      case 'effect_confirmed':
      case 'effect_not_applied': {
        const effectId = idOf(p.effectId);
        if (!effectId) return { ok: false, reason: 'bad_effect' };
        const fx = next.effects[effectId];
        if (!fx) return { ok: false, reason: 'unknown_effect' };
        const want = event.kind === 'effect_confirmed' ? 'confirmed' : 'not_applied';
        if (fx.status === want) return { ok: true, note: 'already' };
        if (fx.status === 'confirmed' || fx.status === 'not_applied') {
          return { ok: false, reason: 'effect_conflict' };
        }
        fx.status = want;
        fx.reconciledSeq = { runId: event.runId, seq: event.seq };
        next.reconciles += 1;
        return { ok: true };
      }

      case 'disconnect': {
        next.disconnects += 1;
        next.disconnected = true;
        // Uçuştaki HER dış etkinin sonucu artık bilinmiyor. Karşı tarafın
        // durumu sorgulanana kadar görev `blocked/unknown_outcome` durur.
        let marked = 0;
        for (const id of Object.keys(next.effects)) {
          const fx = next.effects[id];
          if (fx.status !== 'pending') continue;
          fx.status = 'unknown';
          fx.unknownSeq = { runId: event.runId, seq: event.seq };
          marked += 1;
        }
        if (marked) {
          if (next.phase === STATES.BLOCKED) {
            next.blocked.reason = BLOCK_REASONS.UNKNOWN_OUTCOME;
            next.blocked.detail = 'kopma sonrası dış etkinin sonucu bilinmiyor';
          } else {
            next.blocked = {
              reason: BLOCK_REASONS.UNKNOWN_OUTCOME,
              from: next.phase,
              detail: 'kopma sonrası dış etkinin sonucu bilinmiyor',
              atSeq: { runId: event.runId, seq: event.seq },
            };
            next.phase = STATES.BLOCKED;
          }
        }
        return { ok: true, note: marked ? 'effect_unknown' : '' };
      }

      case 'reconnect': {
        next.disconnected = false;
        next.reconnects += 1;
        // Bağlantı geri gelmesi BAŞARI DEĞİLDİR ve belirsiz etkiyi çözmez.
        return { ok: true };
      }

      case 'blocked': {
        const reason = String(p.kind || '');
        if (BLOCK_REASON_LIST.indexOf(reason) < 0) return { ok: false, reason: 'bad_block_kind' };
        if (next.blocked) return { ok: false, reason: 'blocked' };
        next.blocked = {
          reason,
          from: next.phase,
          detail: textOf(p.detail, 300),
          atSeq: { runId: event.runId, seq: event.seq },
        };
        next.phase = STATES.BLOCKED;
        return { ok: true };
      }

      case 'unblocked': {
        if (!next.blocked) return { ok: false, reason: 'transition' };
        // Belirsiz dış etki uzlaşılmadan devam YOK. Onay açık olmalı.
        if (next.blocked.reason === BLOCK_REASONS.UNKNOWN_OUTCOME && hasUnsettledEffects(next)) {
          return { ok: false, reason: 'effect_unreconciled' };
        }
        const back = next.blocked.from;
        if (ACTIVE_PHASES.indexOf(back) < 0) return { ok: false, reason: 'transition' };
        next.phase = back;
        next.blocked = null;
        return { ok: true };
      }

      case 'verify_started': {
        if (hasUnsettledEffects(next)) return { ok: false, reason: 'effect_unreconciled' };
        next.phase = STATES.VERIFYING;
        return { ok: true };
      }

      case 'review_requested': {
        if (hasUnsettledEffects(next)) return { ok: false, reason: 'effect_unreconciled' };
        next.phase = STATES.IN_REVIEW;
        next.review = { decision: 'pending', atSeq: { runId: event.runId, seq: event.seq } };
        return { ok: true };
      }

      case 'review_rejected': {
        next.phase = STATES.RUNNING;
        next.review = {
          decision: 'rejected',
          reason: textOf(p.reason, 300),
          atSeq: { runId: event.runId, seq: event.seq },
        };
        if (next.review) next.reviews.push(clone(next.review));
        return { ok: true };
      }

      case 'accepted': {
        // Kabulün ÜÇ kapısı: uzlaşılmış dış etki, tanımlı zorunlu ölçüt,
        // geçerli kanıt. Herhangi biri eksikse durum `in_review` kalır.
        if (hasUnsettledEffects(next)) return { ok: false, reason: 'effect_unreconciled' };
        const rep = criteriaReport(next);
        if (rep.required === 0) return { ok: false, reason: 'criteria_missing' };
        if (rep.missing.length) return { ok: false, reason: 'criteria_unmet' };
        next.phase = STATES.ACCEPTED;
        next.review = { decision: 'accepted', atSeq: { runId: event.runId, seq: event.seq } };
        next.reviews.push(clone(next.review));
        return { ok: true };
      }

      case 'cancelled': {
        const cur = currentAttempt(next);
        if (cur && !cur.endedReason) cur.endedReason = 'cancelled';
        next.blocked = null;
        next.phase = STATES.CANCELLED;
        next.cancelReason = textOf(p.reason, 300);
        // Belirsiz dış etki SİLİNMEZ: iptal sınıflandırması `cancelled` olsa da
        // etkinin akıbeti `effectReport` ile ayrıca raporlanır (B07).
        return { ok: true };
      }

      case 'failed': {
        const reason = textOf(p.reason, 300) || 'failed';
        const cur = currentAttempt(next);
        if (cur) cur.endedReason = 'failed';
        next.failures.push({
          attempt: next.attempt,
          attemptId: next.attemptId,
          reason,
          atSeq: { runId: event.runId, seq: event.seq },
        });
        next.blocked = null;
        next.phase = STATES.FAILED;
        next.failureReason = reason;
        return { ok: true };
      }

      case 'partial': {
        const reason = textOf(p.reason, 300) || 'partial';
        const cur = currentAttempt(next);
        if (cur) cur.endedReason = 'partial';
        next.blocked = null;
        next.phase = STATES.PARTIAL;
        next.partialReason = reason;
        return { ok: true };
      }

      case 'cost_recorded': {
        const usd = Number(p.usd);
        const tokens = Number(p.tokens);
        if (!Number.isFinite(usd) || usd < 0) return { ok: false, reason: 'bad_cost' };
        if (!Number.isFinite(tokens) || tokens < 0) return { ok: false, reason: 'bad_cost' };
        // requestId varsa AYNI istek ikinci kez faturalanmaz (B03'ün tekil
        // çağrı kimliğiyle aynı kural). Yoksa yalnız eventId ayıklar.
        const requestId = idOf(p.requestId);
        if (requestId && next.costRequests[requestId]) return { ok: true, note: 'already' };
        next.cost.usd = Math.round((next.cost.usd + usd) * 1e9) / 1e9;
        next.cost.tokens += tokens;
        const no = Number(p.attempt);
        const target = Number.isInteger(no) && no >= 0 ? no : next.attempt;
        const rec = next.attempts.find((a) => a.attempt === target);
        if (rec) {
          rec.usd = Math.round((rec.usd + usd) * 1e9) / 1e9;
          rec.tokens += tokens;
        }
        if (requestId) next.costRequests[requestId] = { usd, tokens, atSeq: { runId: event.runId, seq: event.seq } };
        return { ok: true };
      }

      default:
        return { ok: false, reason: 'unknown_kind' };
    }
  }

  function currentAttempt(state) {
    if (!state.attempts.length) return null;
    return state.attempts[state.attempts.length - 1];
  }

  // ── indirgeyici ────────────────────────────────────────────────────────────
  //
  // applyEvent — TEK eşleme. SAF: girdi durumu değiştirmez; reddederse AYNI
  // nesneyi döndürür. Dönen `reason` tanılama içindir, akış kararı çağıranın.
  function applyEvent(state, ev, opts) {
    const src = (state && typeof state === 'object' && state.phase) ? state : createState();
    const norm = normalizeEvent(ev);
    if (norm.error) {
      return { state: src, applied: false, duplicate: false, reason: norm.error, field: norm.field || '' };
    }
    const event = norm.event;

    // 1) Idempotency: aynı olay kimliği ikinci kez etki üretmez. Sıra/eski
    //    denetiminden ÖNCE bakılır: tekrar teslim her zaman sessizdir.
    if (src.appliedIds[event.eventId]) {
      return { state: src, applied: false, duplicate: true, reason: 'duplicate', field: '' };
    }

    // 2) Sıra denetimi (gap / eski / gelecek deneme).
    const attempt = attemptOf(event, src);
    const badOrder = orderError(src, event, attempt, opts);
    if (badOrder) {
      return { state: src, applied: false, duplicate: false, reason: badOrder, field: '' };
    }

    // 3) Durum geçişi tablosu.
    const phases = KIND_PHASES[event.kind];
    if (!phases || phases.indexOf(src.phase) < 0) {
      return { state: src, applied: false, duplicate: false, reason: 'transition', field: src.phase };
    }

    // 4) Kopyaya uygula; gerekçe denetimi düşerse özgün durum korunur.
    const next = clone(src);
    const res = applyKind(next, event, attempt);
    if (!res.ok) {
      return { state: src, applied: false, duplicate: false, reason: res.reason || 'rejected', field: '' };
    }

    next.lastSeqByRun[event.runId] = Math.max(next.lastSeqByRun[event.runId] || 0, event.seq);
    next.appliedIds[event.eventId] = { runId: event.runId, seq: event.seq };
    next.eventCount += 1;
    next.lastEvent = { eventId: event.eventId, runId: event.runId, seq: event.seq, kind: event.kind };
    return { state: next, applied: true, duplicate: false, reason: '', field: '', note: res.note || '' };
  }

  // reduce — sözleşme yüzeyi: `state = reduce(state, event)`.
  // `opts.allowSeqGaps` yalnız defter bağdaştırıcısı içindir (bkz. orderError).
  function reduce(state, event, opts) {
    return applyEvent(state, event, opts).state;
  }

  // sortAttempt — yeniden oynatma sırası. Deneme numarası, sonra `seq`.
  // Saat DAMGASI kullanılmaz. `payload.attempt` taşımayan olay 0 sayılır;
  // bu yüzden kalıcı defterde deneme alanı AÇIKÇA yazılmalıdır.
  function sortAttempt(ev) {
    const p = ev && ev.payload;
    const n = Number(p && p.attempt);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }

  // applyAll — kalıcı defteri kanonik sıraya dizip uygular. Teslim sırası
  // karışık olsa da sonuç aynıdır; tekrarlar `applyEvent`te ayıklanır.
  function applyAll(state, events, opts) {
    const list = Array.isArray(events) ? events.slice() : [];
    list.sort((a, b) => {
      const aa = sortAttempt(a);
      const bb = sortAttempt(b);
      if (aa !== bb) return aa - bb;
      return (Number(a && a.seq) || 0) - (Number(b && b.seq) || 0);
    });
    let st = (state && typeof state === 'object' && state.phase) ? state : createState();
    for (const ev of list) st = applyEvent(st, ev, opts).state;
    return st;
  }

  // replay — sıfırdan yeniden oynatma ("yeniden başlatma"). Yeni süreç,
  // aynı defter: durum birebir aynı olmalıdır (deterministik).
  function replay(events, opts) {
    return applyAll(createState(opts), events, opts);
  }

  // ── sonuç ve görünüm ───────────────────────────────────────────────────────
  function successEligible(state) {
    if (!state || state.phase !== STATES.ACCEPTED) return false;
    if (hasUnsettledEffects(state)) return false;
    const rep = criteriaReport(state);
    return rep.required > 0 && rep.missing.length === 0;
  }

  // outcome — TEK sınıflandırma. "Bilinmeyen sonuç başarı sayılmaz": kabul
  // edilmiş görünse bile kanıt/etki kapısı düşerse `unknown` döner.
  function outcome(state) {
    if (!state) return OUTCOMES.UNKNOWN;
    switch (state.phase) {
      case STATES.CANCELLED: return OUTCOMES.CANCELLED;
      case STATES.FAILED: return OUTCOMES.FAILURE;
      case STATES.PARTIAL: return OUTCOMES.PARTIAL;
      case STATES.ACCEPTED: return successEligible(state) ? OUTCOMES.SUCCESS : OUTCOMES.UNKNOWN;
      default: return OUTCOMES.UNKNOWN;
    }
  }

  // signature — aynı mantıksal sonucu temsil eden dizileri karşılaştırmak
  // için dar görünüm. Tam durum, farklı olay SAYISINDAN dolayı ayrışabilir
  // (iptal `ready`de de `running`de de aynı son duruma iner); ölçülen şey
  // faz, sonuç, durma gerekçesi ve kanıt/etki özetidir.
  function signature(state) {
    const rep = criteriaReport(state);
    return {
      phase: state.phase,
      outcome: outcome(state),
      blocked: state.blocked ? state.blocked.reason : '',
      required: rep.required,
      satisfied: rep.satisfied,
      unknownEffects: effectReport(state).unknown.length,
      pendingEffects: effectReport(state).pending.length,
    };
  }

  // canon — anahtar sırasından bağımsız derin biçim. İki durumun eşitliği
  // `JSON.stringify(snapshot(a)) === JSON.stringify(snapshot(b))` ile ölçülür.
  function canon(v) {
    if (v == null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(canon);
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canon(v[k]);
    return out;
  }

  function snapshot(state) {
    return canon(state);
  }

  function allowedEvents(phase) {
    return EVENT_KINDS.filter((k) => (KIND_PHASES[k] || []).indexOf(phase) >= 0);
  }

  const api = {
    SCHEMA,
    STATES,
    ALL_PHASES,
    ACTIVE_PHASES,
    NON_SUCCESS_TERMINALS,
    BLOCK_REASONS,
    OUTCOMES,
    EVENT_KINDS,
    HASH_KEYS,
    createState,
    normalizeEvent,
    applyEvent,
    reduce,
    applyAll,
    replay,
    criterionSatisfied,
    criteriaReport,
    effectReport,
    unsettledEffects,
    successEligible,
    outcome,
    signature,
    snapshot,
    allowedEvents,
  };

  if (root) root.RemonaTaskState = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
