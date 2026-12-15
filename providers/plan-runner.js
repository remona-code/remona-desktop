// reMona — PLAN YÜRÜTÜCÜSÜ (D01, enjekte edilebilir yürütücü).
//
// Amaç: `providers/plan-graph.js` planını BAĞIMSIZ dallar paralel koşacak
// şekilde yürütmek; bir düğüm başarısız/iptal/durursa YALNIZ ona bağlı alt
// işleri `blocked` yapmak, bağımsız dalları sürdürmek. Dosya sistemi, ağ,
// Electron ve canlı sağlayıcı YOKTUR; işi yapan fonksiyon `execute` olarak
// dışarıdan verilir. Bu yüzden masaüstü, komut satırı ve test aynı çekirdeği
// kullanır.
//
// SÖZLEŞME
//   run(plan, { execute, maxParallel, signal, onEvent, changesById,
//               actualChanges, hashOf, board, gate, gateConfig, gateProbes,
//               rootRunId, resourcePollMs })
//     · execute(node, { signal, node, nodeSignal }) → Promise; REDDETMEK
//       başarısızlıktır (çözülen `{ok:false, error}` de başarısız sayılır).
//       `node` kopyadır. Tamamlanan sonuç `{ok:true, changedFiles:[...],
//       changes:[...]}` döndürebilir; `changedFiles` D02 gerçek değişiklik
//       taramasına girer.
//     · maxParallel: eşzamanlı düğüm tavanı (varsayılan 3, 1..64 kırpılır).
//     · signal: AbortSignal; abort'ta YENİ düğüm başlamaz, uçuştakilere aynı
//       sinyal verilir, hiç başlamayanlar `cancelled/run_aborted` olur.
//     · onEvent: {type:'node_started'|'node_finished'|'node_blocked'|
//       'node_waited'|'node_cancel_requested'|'run_finished'|
//       'node_serialized'|'write_conflict_observed'|
//       'board_ownership_refreshed'|'board_ownership_stale'|
//       'board_ownership_failed', ...} kayıtlarını alır (tüketici hatası
//       koşuyu durdurmaz).
//     · changesById: id → değişiklik dizisi / yazma tanımı (plan zamanındaki
//       bilinen değişiklikler; çakışma matrisiyle aynı biçim).
//     · actualChanges(node, result): defterden gerçek değişiklik türetme
//       kancası; verilmezse yürütücü sonucundaki `changedFiles`/`changes`
//       kullanılır (write-conflicts.changesFromCalls buraya bağlanabilir).
//     · hashOf(path): silinen içeriğin özeti (delete+add taşıma eşleşmesi).
//     · board: {refresh(node, ctx)} pano sahipliği bağdaştırıcısı; verilmezse
//       pano tazelemesi yapılmaz.
//     · D03: gate hazır örnek; gateConfig/gateProbes koşucu içinde kapı kurar;
//       rootRunId para defteri anahtarıdır. `run()` dönen Promise'e
//       `.cancel(nodeId)` ve `.wake()` eklenir.
//   Dönen: { ok, outcome, aborted, results, events, order, inFlight,
//           notStarted, counts, conflicts, board? }
//     · results[id].state ∈ completed|failed|cancelled|blocked
//     · blocked kaydı `blockedBy` (başarısız/iptal ATA kimliği) ve `reason`.
//     · kapı beklemesi `resourceWait` ({reason,value,limit,count}) alanındadır.
//     · conflicts: gerçek değişikliklerden doğan çakışma kayıtları
//       ({a,b,reasons,source}); board yalnız board verildiyse.
//
// KURALLAR (REMONA-PLAN.md §05 "Paralel yürütme"):
//   · düğüm YALNIZ tüm `dependsOn` düğümleri BAŞARIYLA bittiyse başlar,
//   · yazma kapsamı çakışan hazır düğümler AYNI ANDA koşmaz; id sırasıyla
//     serileştirilir. Yalnız `same_file` beklemesi `write_scope_overlap`,
//     taşıma/şema/üretilen ya da gerçek değişiklik beklemesi `write_conflict`
//     nedenini taşır; çakışmayan düğümler paralel kalır,
//   · başarısız/iptal/durdurulan düğümün TÜM torunları `blocked` olur ve
//     HİÇ BAŞLAMAZ; bağımsız dallar etkilenmez,
//   · deterministiktir: aynı plan + aynı (deterministik) yürütücü aynı olay
//     dizisini, aynı sonucu ve aynı `order` listesini üretir; saat/rastgelelik
//     kullanılmaz. D03 kapısının saati enjekte edilir; yeniden deneme
//     zamanlayıcısı yalnız bekleyen düğümü yeniden değerlendirir.
//
// SONUÇ SINIFLARI `shared/task-state.js` sözlüğünü kullanır (SUCCESS/FAILURE/
// CANCELLED); ayrı bir durum makinesi kurulmaz. `blocked` düğüm, görev durum
// makinesindeki "iş bekliyor" anlamıyla aynı adı taşır.
//
// D02 — YAZMA ÇAKIŞMASI + PANO SAHİPLİĞİ (bu dosyadaki ekler)
//
//   · Hazır düğüm başlamadan ÖNCE `providers/write-conflicts.js` ile bildirilen
//     yazma kapsamları karşılaştırılır. Aynı dosya/dizin, taşınan dosya, ortak
//     şema (kilit dosyası, göç/şema, açık `sharedSchema`) ve üretilen kod
//     çakışmaları düğümü seri kuyruğa alır; çakışmayanlar paralel kalır.
//     D01 uyumluluğu: yalnız `same_file` nedeniyle bekleyen düğümün
//     `waitReason` değeri `write_scope_overlap` kalır; diğer sınıflar ve
//     gerçek değişiklikten doğan çakışmalar `write_conflict` yazar.
//   · Düğüm BİTİNCE yürütücünün döndürdüğü `changedFiles` (ya da
//     `opts.actualChanges(node, result)` ile defterden türetilen değişiklikler)
//     o düğümün tanımına EKLENİR. Bekleyen düğümler bu gerçek yollarla yeniden
//     karşılaştırılır; yeni çakışan düğüm `node_serialized` olayı ve
//     `waitedFor`/`waitReasons` ile seri kuyruğa yazılır. Hâlâ koşan bir düğümle
//     gerçek çakışma görülürse `write_conflict_observed` raporlanır (koşan iş
//     geriye dönük durdurulmaz — sınır dokümanda).
//   · Her TAMAMLANAN düğümden sonra `opts.board.refresh(node, ctx)` çağrılır
//     (enjekte edilebilir pano bağdaştırıcısı; gerçek depo gerekmez). CAS
//     eskimiş revizyonu `TEAM_TASK_STALE_REVISION` ile reddederse koşu sessiz
//     devam ETMEZ: `board_ownership_stale` olayı + `result.board.stale` ve
//     koşu sonucu `ok:false` olur. `createBoardOwnershipAdapter(board, {by})`
//     providers/team-board.js API'siyle (get/update; claim/release) çalışır.
//   · Engel/iptal yayılımı D01'deki gibidir; bu ekler onu değiştirmez.
//
// D03 — KAYNAK KAPISI + DÜĞÜM BAZLI İPTAL (bu dosyadaki ekler)
//
//   · Her hazır düğüm başlamadan ÖNCE `opts.gate` (providers/resource-gate.js)
//     çağrılır. Ret (`{ok:false, reason, value, limit}`) düğümü `waiting`
//     durumuna alır ve `node_waited` olayı yayınlar; düğüm BAŞARISIZ sayılmaz.
//     Kapı reddi küreseldir (aktif sayı, bellek, çağrı penceresi, para) ama
//     bekleyen düğüm bağımsız dalları DURDURMAZ. Bir düğüm bitince, çağrı
//     penceresi kayınca ya da `handle.wake()` çağrılınca bekleyenler yeniden
//     değerlendirilir; kabul edilen düğüm `resourceWait` alanıyla başlar.
//   · `gateConfig`/`gateProbes` verilirse kapı koşucu içinde kurulur; `gate`
//     önceden kurulmuş örnek olarak da verilebilir. `rootRunId` para defteri
//     (B03) sorgusunun anahtarıdır. Kapı yoksa davranış D01/D02 ile AYNIdır.
//   · `run()` döndürdüğü Promise bir TUTAMAÇ taşır: `handle.cancel(nodeId)`
//     TEK uçuştaki/bekleyen düğümü iptal eder (kendi AbortController'ı),
//     `handle.wake()` bekleyenleri yeniden dener, `handle.gate` kapıyı verir.
//     İptal edilen uçuştaki düğüm `cancelled` (kod `node_cancelled`), torunları
//     `blocked` olur; kardeşler etkilenmez. Bekleyen/sıradaki düğümün iptali
//     onu HİÇ BAŞLATMAZ. Koşu-geneli `signal` verildiğinde yürütücüye aynı
//     nesne verilir (D01 uyumluluğu); düğüm iptali için `ctx.nodeSignal` ayrı
//     AbortController'dır ve `cancel(nodeId)` onu abort eder.
//
// D03 kaynak/para bütçesi dolunca yeni iş bekler; bu dosya spawn YAPMAZ.
'use strict';

const graph = require('./plan-graph');
const writeConflicts = require('./write-conflicts');
const resourceGate = require('./resource-gate');
const taskState = require('../shared/task-state');

const DEFAULT_MAX_PARALLEL = 3;
const MAX_PARALLEL_LIMIT = 64;
const DEFAULT_RESOURCE_POLL_MS = 50;
const MAX_RESOURCE_POLL_MS = 1000;

const NODE_STATES = Object.freeze({
  PENDING: 'pending',
  WAITING: 'waiting',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  BLOCKED: 'blocked',
});

const TERMINAL_STATES = new Set([
  NODE_STATES.COMPLETED,
  NODE_STATES.FAILED,
  NODE_STATES.CANCELLED,
  NODE_STATES.BLOCKED,
]);

function compareId(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function clip(value, max) {
  const s = String(value == null ? '' : value);
  return s.length > max ? s.slice(0, max) : s;
}

function normalizeMaxParallel(value) {
  if (value == null) return DEFAULT_MAX_PARALLEL;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_MAX_PARALLEL;
  return Math.max(1, Math.min(MAX_PARALLEL_LIMIT, Math.floor(n)));
}

// shapeError — dışarıya verilen HATA KAYDI deterministiktir: yığın izi,
// zaman damgası ve sağlayıcı ayrıntısı taşınmaz; kod + kısa mesaj yeter.
function shapeError(error, fallbackCode) {
  if (error == null) {
    return { code: fallbackCode || 'execute_failed', message: 'yürütücü hata verdi' };
  }
  if (typeof error === 'string') {
    return { code: fallbackCode || 'execute_failed', message: clip(error, 300) };
  }
  const named = error.name && error.name !== 'Error' ? error.name : '';
  const out = {
    code: clip(error.code || named || fallbackCode || 'execute_failed', 80),
    message: clip(error.message || error.reason || error, 300),
  };
  if (Array.isArray(error.cycle)) out.cycle = error.cycle.slice();
  if (error.field) out.field = String(error.field);
  return out;
}

function cloneError(error) {
  const out = { code: error.code, message: error.message };
  if (error.cause) out.cause = error.cause;
  if (error.ancestorId) out.ancestorId = error.ancestorId;
  if (error.ancestorState) out.ancestorState = error.ancestorState;
  if (error.reason) out.reason = error.reason;
  if (Array.isArray(error.cycle)) out.cycle = error.cycle.slice();
  if (error.field) out.field = error.field;
  return out;
}

// classifyError — başarısız düğümün sınıfı. Abort sırasında HER hata iptaldir
// (koşu zaten durduruldu). Klasik iptal/dur sinyalleri `cancelled`; gerisi
// `failed`. FAILURE/CANCEL/STOP üçü de torunları engeller.
function classifyError(error, abortedNow) {
  if (abortedNow) return NODE_STATES.CANCELLED;
  if (error == null) return NODE_STATES.FAILED;
  const name = String(error.name || '');
  const code = String(error.code || '');
  if (name === 'AbortError' || code === 'ABORT_ERR' || error.cancelled === true) {
    return NODE_STATES.CANCELLED;
  }
  if (error.stop === true || name === 'StopError' || code === 'STOP' || code === 'STOPPED') {
    return NODE_STATES.CANCELLED;
  }
  return NODE_STATES.FAILED;
}

// publicNode — yürütücüye KOPYA verilir: koşucunun planını kurcalayamaz.
function publicNode(node) {
  const out = {
    id: node.id,
    task: node.task,
    dependsOn: node.dependsOn.slice(),
    writeScope: node.writeScope.slice(),
  };
  if (node.agent) out.agent = node.agent;
  if (node.model) out.model = node.model;
  return out;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function emptyCounts() {
  return { completed: 0, failed: 0, cancelled: 0, blocked: 0, pending: 0, running: 0 };
}

function failureResult(error) {
  return {
    ok: false,
    outcome: taskState.OUTCOMES.FAILURE,
    aborted: false,
    results: {},
    events: [],
    order: [],
    inFlight: [],
    notStarted: [],
    counts: emptyCounts(),
    error: cloneError(shapeError(error)),
  };
}

// attachHandle — koşu sonucu Promise'ine D03 tutamacını ekler. Erken (plan/
// seçenek hatası) dönüşlerde iptal edilecek düğüm yoktur; no-op tutamaç verilir.
function attachHandle(promise, cancel, wake) {
  if (promise && typeof promise === 'object') {
    promise.cancel = typeof cancel === 'function' ? cancel : () => false;
    promise.wake = typeof wake === 'function' ? wake : () => 0;
  }
  return promise;
}

// ── koşu ────────────────────────────────────────────────────────────────────

function run(plan, options) {
  const opts = options || {};
  const events = [];

  const emit = (record) => {
    const frozen = deepFreeze(record);
    events.push(frozen);
    if (typeof opts.onEvent === 'function') {
      try {
        opts.onEvent(frozen);
      } catch {
        // Tüketici hatası koşuyu durdurmaz; kayıt yine de defterde kalır.
      }
    }
    return frozen;
  };

  const validated = graph.validate(plan);
  if (!validated.ok) return attachHandle(Promise.resolve(failureResult(validated.error)));

  const normalized = validated.plan;
  let order;
  try {
    order = graph.order(normalized);
  } catch (e) {
    return attachHandle(Promise.resolve(failureResult(e)));
  }

  if (typeof opts.execute !== 'function') {
    const error = new graph.PlanGraphError('PLAN_EXECUTOR_MISSING',
      'run(plan, { execute }) için bir yürütücü fonksiyon gerekli', { field: 'execute' });
    const result = failureResult(error);
    result.order = order.slice();
    return attachHandle(Promise.resolve(result));
  }

  const maxParallel = normalizeMaxParallel(opts.maxParallel);
  const signal = (opts.signal && typeof opts.signal === 'object'
    && typeof opts.signal.addEventListener === 'function') ? opts.signal : null;
  // Pano bağdaştırıcısı: yalnız `refresh` sözleşmesi. Verilmiş ama geçersizse
  // sessizce yok saymak yerine TİPLİ hata döndürülür (sahipsiz devam yok).
  const board = opts.board && typeof opts.board === 'object' && typeof opts.board.refresh === 'function'
    ? opts.board : null;
  if (opts.board != null && !board) {
    const error = new graph.PlanGraphError('PLAN_BOARD_INVALID',
      'board.refresh(node, ctx) fonksiyonu gerekli', { field: 'board' });
    const result = failureResult(error);
    result.order = order.slice();
    return attachHandle(Promise.resolve(result));
  }
  // D03 kaynak kapısı: önceden kurulmuş örnek (`gate`) ya da koşucu içinde
  // kurulacak yapılandırma (`gateConfig`/`gateProbes`). Geçersiz örnek sessizce
  // yok sayılmaz: kapı denetimi olmadan devam etmek bütçe sınırını gizlerdi.
  let gate = null;
  if (opts.gate != null) {
    gate = opts.gate;
    if (typeof gate !== 'object' || typeof gate.admit !== 'function'
      || typeof gate.noteCall !== 'function') {
      const error = new graph.PlanGraphError('PLAN_GATE_INVALID',
        'gate.admit ve gate.noteCall fonksiyonları gerekli', { field: 'gate' });
      const result = failureResult(error);
      result.order = order.slice();
      return attachHandle(Promise.resolve(result));
    }
  } else if (opts.gateConfig != null || opts.gateProbes != null) {
    gate = resourceGate.createGate({ config: opts.gateConfig, probes: opts.gateProbes });
  }
  const rootRunId = opts.rootRunId == null ? '' : String(opts.rootRunId);
  const changesById = opts.changesById && typeof opts.changesById === 'object'
    ? opts.changesById : null;
  // HAM plan düğümleri: plan-graph bilinmeyen alanları (moves/patch/boardTaskId)
  // düşürür; D02 çakışma tanımı için ham alanlar gerekir.
  const rawById = new Map();
  for (const raw of Array.isArray(plan.nodes) ? plan.nodes : []) {
    if (raw && typeof raw === 'object' && raw.id != null) rawById.set(String(raw.id), raw);
  }
  const nodeById = new Map(normalized.nodes.map((node) => [node.id, node]));
  const status = new Map(order.map((id) => [id, NODE_STATES.PENDING]));
  const info = new Map();     // terminal ayrıntı: {error, blockedBy, blockedState, reason}
  const waitInfo = new Map(); // id → {ids:Set, reasons:Set, sources:Set, reason}
  const gateWait = new Map(); // id → {reason, value, limit, count} (D03)
  const nodeControllers = new Map(); // id → AbortController (düğüm bazlı iptal)
  const userCancelled = new Set();   // iptal istenen uçuştaki düğümler
  let recheckTimer = null;
  const descriptorCache = new Map(); // `${id}|d` (bildirilen) / `${id}|f` (gerçek dâhil)
  const actualChanges = new Map();   // id → gerçek değişiklik kayıtları
  const conflictNotes = [];          // {a, b, reasons, source}
  const conflictKeys = new Set();
  const boardRefreshed = [];
  const boardStale = [];
  const boardFailed = [];
  let boardProblem = false;
  const running = new Set();
  let aborted = false;
  let abortSnapshot = { inFlight: [], notStarted: [] };
  let finished = false;
  let pumping = false;
  let repump = false;
  let cleanupSignal = () => {};
  let resolveRun = () => {};
  const runPromise = new Promise((resolve) => { resolveRun = resolve; });
  // D03 tutamacı: `await run(...)` değişmez; `.cancel(nodeId)` ve `.wake()`
  // aynı Promise üzerinden erişilir.
  attachHandle(runPromise, (nodeId) => cancelNode(nodeId), () => wake());

  function resultFor(id) {
    const state = status.get(id);
    const out = { state };
    const wait = waitInfo.get(id);
    if (wait && wait.ids.size) {
      out.waitedFor = [...wait.ids].sort(compareId);
      out.waitReason = wait.reason || 'write_scope_overlap';
      if (wait.reasons && wait.reasons.size) {
        out.waitReasons = [...wait.reasons].sort(compareId);
      }
    }
    const rec = info.get(id);
    if (rec) {
      if (rec.error) out.error = cloneError(rec.error);
      if (rec.blockedBy) {
        out.blockedBy = rec.blockedBy;
        out.blockedState = rec.blockedState;
        out.reason = rec.reason;
      }
    }
    // D03: kapı beklemesi ayrı alandır; D02 `waitReason` alanına dokunmaz.
    const gw = gateWait.get(id);
    if (gw) {
      out.resourceWait = {
        reason: gw.reason,
        value: gw.value,
        limit: gw.limit,
        count: gw.count,
      };
    }
    return out;
  }

  function markBlocked(id, ancestorId, ancestorState, reason) {
    const error = {
      code: 'blocked_by_dependency',
      ancestorId,
      ancestorState,
      reason,
    };
    status.set(id, NODE_STATES.BLOCKED);
    info.set(id, {
      state: NODE_STATES.BLOCKED,
      error,
      blockedBy: ancestorId,
      blockedState: ancestorState,
      reason,
    });
    emit({
      type: 'node_blocked',
      id,
      blockedBy: ancestorId,
      blockedState: ancestorState,
      reason,
    });
  }

  // propagateBlocked — başarısız/iptal/durdurulan düğümün TÜM torunları
  // engellenir. Torunlar id sıralıdır (deterministik olay dizisi). Zaten
  // terminal olan düğüme dokunulmaz (ilk engelleyen ata kazanır). D03: kapıda
  // bekleyen (henüz başlamamış) torun da engellenir.
  function propagateBlocked(ancestorId, ancestorState, reason) {
    for (const id of graph.descendants(normalized, ancestorId)) {
      const state = status.get(id);
      if (state !== NODE_STATES.PENDING && state !== NODE_STATES.WAITING) continue;
      markBlocked(id, ancestorId, ancestorState, reason);
    }
  }

  // ── yazma çakışması tanımları (D02) ───────────────────────────────────────
  // descriptorFor — düğümün yazma tanımı. `declaredOnly` bildirilen kapsam +
  // plan zamanındaki değişiklikler; tam tanım ayrıca GERÇEK değişiklikleri
  // taşır. Önbellek id+durum başına; gerçek değişiklik gelince geçersizlenir.
  function descriptorFor(id, declaredOnly) {
    const key = id + '|' + (declaredOnly ? 'd' : 'f');
    if (descriptorCache.has(key)) return descriptorCache.get(key);
    const node = nodeById.get(id);
    if (!node) return writeConflicts.normalizeDescriptor({});
    const raw = rawById.get(id) || {};
    let desc = writeConflicts.descriptorOf({
      id,
      writeScope: node.writeScope,
      changes: Array.isArray(raw.changes) ? raw.changes : [],
      moves: Array.isArray(raw.moves) ? raw.moves : [],
      deletes: Array.isArray(raw.deletes) ? raw.deletes : [],
      sharedSchema: Array.isArray(raw.sharedSchema) ? raw.sharedSchema : [],
      patch: raw.patch,
      patch_text: raw.patch_text,
      patches: raw.patches,
    }, { changesById, hashOf: opts.hashOf });
    if (!declaredOnly) {
      const actual = actualChanges.get(id);
      if (actual && actual.length) {
        desc = writeConflicts.mergeDescriptors(
          desc,
          writeConflicts.normalizeDescriptor({ id, changes: actual }),
        );
      }
    }
    descriptorCache.set(key, desc);
    return desc;
  }

  function conflictHit(id, otherId) {
    const reasons = writeConflicts.conflicts(descriptorFor(id), descriptorFor(otherId));
    if (!reasons.length) return null;
    const declaredReasons = writeConflicts.conflicts(
      descriptorFor(id, true), descriptorFor(otherId, true),
    );
    return { id: otherId, reasons, source: declaredReasons.length ? 'declared' : 'actual' };
  }

  function runningConflicts(nodeId) {
    const hits = [];
    for (const rid of [...running].sort(compareId)) {
      const hit = conflictHit(nodeId, rid);
      if (hit) hits.push(hit);
    }
    return hits;
  }

  // waitReasonFor — D01 uyumluluğu: yalnız bildirilen `same_file` beklemesi
  // `write_scope_overlap`; gerçek değişiklikten doğan ya da başka sınıftaki
  // (taşıma/şema/üretilen) bekleme `write_conflict` olarak raporlanır.
  function waitReasonFor(reasons, sources) {
    if (sources && sources.has('actual')) return 'write_conflict';
    const list = [...(reasons || [])];
    if (list.some((reason) => reason !== writeConflicts.REASONS.SAME_FILE)) return 'write_conflict';
    return 'write_scope_overlap';
  }

  function noteWait(id, hits) {
    const current = waitInfo.get(id) || {
      ids: new Set(), reasons: new Set(), sources: new Set(), reason: '',
    };
    for (const hit of hits) {
      if (!hit) continue;
      current.ids.add(hit.id);
      for (const reason of hit.reasons) current.reasons.add(reason);
      if (hit.source) current.sources.add(hit.source);
    }
    current.reason = waitReasonFor(current.reasons, current.sources);
    waitInfo.set(id, current);
  }

  function invalidateDescriptor(id) {
    descriptorCache.delete(id + '|d');
    descriptorCache.delete(id + '|f');
  }

  // normalizeActualChanges — yürütücü sonucu `changedFiles` (yol dizisi) ya da
  // değişiklik kayıtları; düz metin yollar da kabul edilir.
  function normalizeActualChanges(value) {
    const out = [];
    const push = (item) => {
      if (typeof item === 'string') { out.push({ kind: 'write', path: item }); return; }
      if (item && typeof item === 'object') out.push(item);
    };
    if (Array.isArray(value)) {
      for (const item of value) push(item);
    } else if (value && typeof value === 'object') {
      if (Array.isArray(value.changedFiles)) for (const item of value.changedFiles) push(item);
      else if (Array.isArray(value.changes)) for (const item of value.changes) push(item);
      else if (Array.isArray(value.files)) for (const item of value.files) push(item);
    }
    return out;
  }

  function resolveActualChanges(node, value) {
    let raw = value;
    if (typeof opts.actualChanges === 'function') {
      try {
        raw = opts.actualChanges(publicNode(node), value);
      } catch (e) {
        emit({
          type: 'actual_changes_failed',
          id: node.id,
          error: cloneError(shapeError(e, 'actual_changes_failed')),
        });
        return [];
      }
    }
    return normalizeActualChanges(raw);
  }

  function recordConflict(a, b, reasons, source) {
    const key = a + '\u0000' + b + '\u0000' + reasons.join(',') + '\u0000' + source;
    if (conflictKeys.has(key)) return;
    conflictKeys.add(key);
    conflictNotes.push({ a, b, reasons: reasons.slice(), source });
  }

  // recordActualChanges — TAMAMLANAN düğümün GERÇEK değişikliklerini tanımına
  // ekler. Bekleyen düğümler yeniden karşılaştırılır: yeni çakışan düğüm seri
  // kuyruğa yazılır (`node_serialized`). Hâlâ koşan bir düğümle çakışma
  // görülürse `write_conflict_observed` ayrıca raporlanır (koşan iş geriye
  // dönük durdurulmaz).
  function recordActualChanges(id, value) {
    const node = nodeById.get(id);
    if (!node) return;
    const actual = resolveActualChanges(node, value);
    if (!actual.length) return;
    actualChanges.set(id, actual);
    invalidateDescriptor(id);
    const writerFull = descriptorFor(id);
    const writerDeclared = descriptorFor(id, true);
    const pending = order.filter((x) => status.get(x) === NODE_STATES.PENDING
      || status.get(x) === NODE_STATES.WAITING).sort(compareId);
    for (const pid of pending) {
      const pendingNode = nodeById.get(pid);
      if (!pendingNode) continue;
      const badDep = pendingNode.dependsOn.some((dep) => {
        const st = status.get(dep);
        return st === NODE_STATES.FAILED || st === NODE_STATES.CANCELLED
          || st === NODE_STATES.BLOCKED;
      });
      if (badDep) continue;
      const reasons = writeConflicts.conflicts(descriptorFor(pid), writerFull);
      if (!reasons.length) continue;
      const declaredReasons = writeConflicts.conflicts(
        descriptorFor(pid, true), writerDeclared,
      );
      const source = declaredReasons.length ? 'declared' : 'actual';
      noteWait(pid, [{ id, reasons, source }]);
      if (source !== 'actual') continue;
      recordConflict(id, pid, reasons, 'actual_changes');
      emit({ type: 'node_serialized', id: pid, after: id, reasons, source: 'actual' });
    }
    for (const rid of [...running].sort(compareId)) {
      const reasons = writeConflicts.conflicts(writerFull, descriptorFor(rid));
      if (!reasons.length) continue;
      const declaredReasons = writeConflicts.conflicts(
        writerDeclared, descriptorFor(rid, true),
      );
      if (declaredReasons.length) continue;
      recordConflict(id, rid, reasons, 'observed_concurrent');
      emit({ type: 'write_conflict_observed', a: id, b: rid, reasons });
    }
  }

  // ── pano sahipliği tazeleme (D02) ─────────────────────────────────────────
  // Bağdaştırıcı sözleşmesi: refresh(node, ctx) SENKRON çalışır ve
  // {ok:true, taskId, revision, action} ya da {ok:false, code, message,
  // expectedRevision?, actualRevision?} döndürür. CAS eskimiş revizyonu
  // fırlatırsa ya da sonuçta bildirirse `board_ownership_stale` raporlanır.
  function boardRecordFailure(id, error, result) {
    const code = String((error && error.code) || (result && result.code) || '');
    const stale = code === 'TEAM_TASK_STALE_REVISION' || code === 'board_ownership_stale';
    const record = {
      nodeId: id,
      taskId: String((result && result.taskId) || (error && error.taskId) || ''),
      code: stale ? 'board_ownership_stale' : 'board_ownership_failed',
      sourceCode: code || 'board_ownership_failed',
      message: clip(String((error && error.message) || (result && result.message)
        || 'pano sahipliği yenilenemedi'), 300),
    };
    const expected = result && result.expectedRevision != null
      ? result.expectedRevision : (error && error.expectedRevision);
    const actual = result && result.actualRevision != null
      ? result.actualRevision : (error && error.actualRevision);
    if (expected != null) record.expectedRevision = expected;
    if (actual != null) record.actualRevision = actual;
    boardProblem = true;
    if (stale) boardStale.push(record);
    else boardFailed.push(record);
    emit({
      type: record.code,
      id,
      taskId: record.taskId,
      code: record.code,
      sourceCode: record.sourceCode,
      message: record.message,
      ...(record.expectedRevision != null ? { expectedRevision: record.expectedRevision } : {}),
      ...(record.actualRevision != null ? { actualRevision: record.actualRevision } : {}),
    });
  }

  function refreshBoardOwnership(id, value) {
    if (!board) return;
    const node = nodeById.get(id);
    if (!node) return;
    let out;
    try {
      out = board.refresh(publicNode(node), {
        nodeId: id,
        raw: rawById.get(id) || null,
        result: value == null ? null : value,
        signal,
      });
    } catch (e) {
      boardRecordFailure(id, e, null);
      return;
    }
    if (out && typeof out.then === 'function') {
      boardRecordFailure(id, {
        code: 'board_async_unsupported',
        message: 'pano bağdaştırıcısı senkron olmalı (Promise döndürdü)',
      }, null);
      return;
    }
    if (out && out.ok === false) {
      boardRecordFailure(id, null, out);
      return;
    }
    if (!out || typeof out !== 'object') {
      boardRecordFailure(id, {
        code: 'board_adapter_invalid',
        message: 'pano bağdaştırıcısı sonuç nesnesi döndürmedi',
      }, null);
      return;
    }
    const taskId = String(out.taskId != null ? out.taskId : (out.id != null ? out.id : ''));
    const revision = Number(out.revision);
    const record = {
      nodeId: id,
      taskId,
      revision: Number.isFinite(revision) ? revision : null,
      action: String(out.action || 'refresh'),
    };
    boardRefreshed.push(record);
    emit({
      type: 'board_ownership_refreshed',
      id,
      taskId: record.taskId,
      revision: record.revision,
      action: record.action,
    });
  }

  function finalizedConflicts() {
    return conflictNotes.slice().sort((a, b) => compareId(a.a, b.a) || compareId(a.b, b.b)
      || compareId(a.source, b.source) || compareId(a.reasons.join(','), b.reasons.join(',')));
  }

  // ── D03 kaynak kapısı yardımcıları ────────────────────────────────────────
  function hasWaiters() {
    for (const id of order) if (status.get(id) === NODE_STATES.WAITING) return true;
    return false;
  }

  // gateRefusal — kapıya "şimdi kabul edilir mi?" sorar. Kapı fırlatırsa
  // düğüm sessizce başlatılmaz: `error` alanıyla döner ve düğüm `failed`
  // (`resource_gate_failed`) olur.
  function gateRefusal() {
    if (!gate) return null;
    let out;
    try {
      out = gate.admit({ active: running.size, rootRunId });
    } catch (e) {
      return { error: shapeError(e, 'resource_gate_failed') };
    }
    if (!out || out.ok !== false) return null;
    return {
      reason: String(out.reason || 'parallel'),
      value: out.value == null ? null : out.value,
      limit: out.limit == null ? null : out.limit,
    };
  }

  // noteGateWait — düğüm `waiting` durumuna alınır; ILK ret ve ret nedeni/
  // değeri DEĞİŞTİĞİNDE `node_waited` yayınlanır (yeniden denemeler sessiz).
  function noteGateWait(id, refusal) {
    const current = gateWait.get(id) || { reason: '', value: null, limit: null, count: 0 };
    const changed = current.count === 0 || current.reason !== refusal.reason
      || current.value !== refusal.value || current.limit !== refusal.limit;
    current.reason = refusal.reason;
    current.value = refusal.value;
    current.limit = refusal.limit;
    current.count += 1;
    gateWait.set(id, current);
    status.set(id, NODE_STATES.WAITING);
    if (changed) {
      emit({
        type: 'node_waited',
        id,
        reason: refusal.reason,
        value: refusal.value,
        limit: refusal.limit,
      });
    }
  }

  function failGate(id, error) {
    const shaped = shapeError(error, 'resource_gate_failed');
    status.set(id, NODE_STATES.FAILED);
    info.set(id, { state: NODE_STATES.FAILED, error: shaped, reason: shaped.message });
    emit({ type: 'node_finished', id, state: NODE_STATES.FAILED, error: cloneError(shaped) });
    propagateBlocked(id, NODE_STATES.FAILED, shaped.message);
  }

  function clearRecheck() {
    if (recheckTimer) {
      clearTimeout(recheckTimer);
      recheckTimer = null;
    }
  }

  // scheduleGateRecheck — bekleyen düğüm varken koşuyu yeniden pompalar.
  // Çağrı penceresi dolduysa pencere kayma anı (msUntilWindowRoll) beklenir;
  // diğer nedenlerde kısa aralıkla yeniden denenir (bellek/para dışarıdan
  // düşebilir). Timer `unref` edilir: yalnız bekleyen iş için süreç ayakta
  // tutulmaz; `wake()` ve düğüm bitişi de yeniden pompalar.
  function scheduleGateRecheck() {
    if (!gate || finished || aborted) {
      clearRecheck();
      return;
    }
    if (!hasWaiters()) {
      clearRecheck();
      return;
    }
    if (recheckTimer) return;
    let wait = DEFAULT_RESOURCE_POLL_MS;
    const configured = Number(opts.resourcePollMs);
    if (Number.isFinite(configured) && configured >= 0) wait = configured;
    for (const id of order) {
      if (status.get(id) !== NODE_STATES.WAITING) continue;
      const gw = gateWait.get(id);
      if (gw && gw.reason === 'calls' && typeof gate.msUntilWindowRoll === 'function') {
        let roll = NaN;
        try { roll = Number(gate.msUntilWindowRoll()); } catch { roll = NaN; }
        if (Number.isFinite(roll) && roll < wait) wait = roll;
      }
    }
    if (wait > MAX_RESOURCE_POLL_MS) wait = MAX_RESOURCE_POLL_MS;
    if (wait < 5) wait = 5;
    recheckTimer = setTimeout(() => {
      recheckTimer = null;
      pump();
    }, wait);
    if (typeof recheckTimer.unref === 'function') recheckTimer.unref();
  }

  // cancelNode — kullanıcı TEK düğümü iptal eder. Uçuştaki düğümün KENDİ
  // AbortController'ı abort edilir; bekleyen/sıradaki düğüm hiç başlamaz.
  // Torunlar `blocked` olur, kardeşler etkilenmez.
  function cancelNode(rawId) {
    if (finished || aborted) return false;
    const id = String(rawId == null ? '' : rawId);
    if (!status.has(id)) return false;
    const state = status.get(id);
    if (TERMINAL_STATES.has(state)) return false;
    if (state === NODE_STATES.RUNNING) {
      userCancelled.add(id);
      emit({ type: 'node_cancel_requested', id });
      const controller = nodeControllers.get(id);
      if (controller) {
        try {
          controller.abort({ code: 'node_cancelled', message: 'düğüm iptal edildi (kullanıcı)' });
        } catch {
          // AbortController abort'u fırlatmaz; yine de savunma.
        }
      }
      return true;
    }
    // PENDING ya da WAITING: düğüm HİÇ BAŞLAMAZ; torunları engellenir.
    const error = { code: 'node_cancelled', message: 'düğüm iptal edildi (kullanıcı)' };
    status.set(id, NODE_STATES.CANCELLED);
    info.set(id, { state: NODE_STATES.CANCELLED, error, reason: error.message });
    emit({
      type: 'node_finished',
      id,
      state: NODE_STATES.CANCELLED,
      started: false,
      error: cloneError(error),
    });
    propagateBlocked(id, NODE_STATES.CANCELLED, error.message);
    pump();
    return true;
  }

  // wake — bekleyen düğümleri hemen yeniden dener (bellek/para dışarıdan
  // düştüğünde kullanıcı/çağıran tarafından çağrılır). Dönüş: bekleyen sayısı.
  function wake() {
    if (finished) return 0;
    pump();
    let count = 0;
    for (const id of order) if (status.get(id) === NODE_STATES.WAITING) count += 1;
    return count;
  }

  function settle(id, state, error, value) {
    if (!running.has(id)) return;
    running.delete(id);
    const cancelledByUser = userCancelled.has(id);
    // Yürütücü abort'u yok sayıp `completed` dönse bile kullanıcı iptali
    // kazanır: sonuç/gerçek değişiklik/pano tazelemesi YAZILMAZ.
    const finalState = cancelledByUser && state === NODE_STATES.COMPLETED
      ? NODE_STATES.CANCELLED
      : state;
    if (finalState === NODE_STATES.COMPLETED) {
      status.set(id, NODE_STATES.COMPLETED);
      info.delete(id);
      emit({ type: 'node_finished', id, state: NODE_STATES.COMPLETED });
      // D02: önce GERÇEK değişiklikler (bekleyenleri seri kuyruğa yazar),
      // sonra pano sahipliği tazelemesi. İkisi de yalnız TAMAMLANAN düğümde.
      recordActualChanges(id, value);
      refreshBoardOwnership(id, value);
    } else {
      const shaped = cancelledByUser && !aborted
        ? { code: 'node_cancelled', message: 'düğüm iptal edildi (kullanıcı)' }
        : shapeError(error, finalState === NODE_STATES.CANCELLED ? 'execute_cancelled' : 'execute_failed');
      // Abort sırasında bütün uçuştaki hatalar tek nedene bağlanır; orijinal
      // kod `cause` alanında korunur (hata yutulmaz).
      const finalError = aborted
        ? { code: 'run_aborted', message: 'koşu iptal edildi (abort sinyali)', cause: shaped.code }
        : shaped;
      status.set(id, finalState);
      info.set(id, { state: finalState, error: finalError, reason: finalError.message });
      emit({ type: 'node_finished', id, state: finalState, error: cloneError(finalError) });
      propagateBlocked(id, finalState, finalError.message);
    }
    nodeControllers.delete(id);
    userCancelled.delete(id);
    pump();
  }

  function start(id) {
    const node = nodeById.get(id);
    // D03: her başlayan düğüm bir çağrıdır. Sayaç hatası işi sessizce
    // sınırsız bırakmaz; düğüm `resource_gate_failed` ile düşer.
    if (gate) {
      try {
        gate.noteCall();
      } catch (e) {
        failGate(id, e);
        return;
      }
    }
    status.set(id, NODE_STATES.RUNNING);
    running.add(id);
    const nodeController = new AbortController();
    nodeControllers.set(id, nodeController);
    const nodeSignal = nodeController.signal;
    const wait = waitInfo.get(id);
    const startEvent = { type: 'node_started', id };
    if (wait && wait.ids.size) {
      startEvent.waitedFor = [...wait.ids].sort(compareId);
      startEvent.waitReason = wait.reason || 'write_scope_overlap';
      if (wait.reasons && wait.reasons.size) {
        startEvent.waitReasons = [...wait.reasons].sort(compareId);
      }
    }
    const gw = gateWait.get(id);
    if (gw) {
      startEvent.resourceWait = {
        reason: gw.reason,
        value: gw.value,
        limit: gw.limit,
        count: gw.count,
      };
    }
    emit(startEvent);
    const nodeCopy = publicNode(node);
    // Koşu-geneli sinyal D01 uyumluluğu için AYNI nesne olarak verilir; düğüm
    // bazlı iptal her zaman ayrıca `nodeSignal` üzerinden çalışır.
    const ctx = { signal: signal || nodeSignal, node: nodeCopy, nodeSignal };
    let output;
    try {
      output = opts.execute(nodeCopy, ctx);
    } catch (e) {
      settle(id, classifyError(e, aborted), e);
      return;
    }
    Promise.resolve(output).then((value) => {
      if (value && typeof value === 'object' && value.ok === false) {
        const err = value.error || { code: 'execute_not_ok', message: 'yürütücü başarısız döndü' };
        settle(id, classifyError(err, aborted), err);
        return;
      }
      settle(id, NODE_STATES.COMPLETED, null, value);
    }, (e) => {
      settle(id, classifyError(e, aborted), e);
    });
  }

  function pumpOnce() {
    if (finished || aborted) return;
    // Hazır adaylar ID SIRASINA göre gezilir: yazma kapsamı çakışan iki hazır
    // düğümden küçük id önce başlar; diğeri `write_scope_overlap` ile bekler.
    // D03: kapıda bekleyenler de adaydır; kabul edilirlerse yeniden başlar.
    const pending = order.filter((id) => status.get(id) === NODE_STATES.PENDING
      || status.get(id) === NODE_STATES.WAITING).sort(compareId);
    for (const id of pending) {
      if (running.size >= maxParallel) break;
      // Senkron yürütücü hatası bu turda bir torunu engellemiş olabilir:
      // anlık liste yerine GÜNCEL duruma bak (çift `node_blocked` olmasın).
      const stateNow = status.get(id);
      if (stateNow !== NODE_STATES.PENDING && stateNow !== NODE_STATES.WAITING) continue;
      const node = nodeById.get(id);
      // Savunma: engellenmiş/başarısız/iptal bağımlılık varsa düğüm başlamaz.
      let bad = null;
      for (const dep of node.dependsOn) {
        const depState = status.get(dep);
        if (depState === NODE_STATES.FAILED || depState === NODE_STATES.CANCELLED
          || depState === NODE_STATES.BLOCKED) { bad = dep; break; }
      }
      if (bad) {
        const depInfo = info.get(bad);
        let ancestorId = bad;
        let ancestorState = status.get(bad);
        let reason = (depInfo && depInfo.reason) || `bağımlılık tamamlanmadı: ${bad}`;
        if (ancestorState === NODE_STATES.BLOCKED && depInfo && depInfo.blockedBy) {
          ancestorId = depInfo.blockedBy;
          ancestorState = depInfo.blockedState || NODE_STATES.FAILED;
          reason = depInfo.reason || reason;
        }
        markBlocked(id, ancestorId, ancestorState, reason);
        continue;
      }
      let depsDone = true;
      for (const dep of node.dependsOn) {
        if (status.get(dep) !== NODE_STATES.COMPLETED) { depsDone = false; break; }
      }
      if (!depsDone) continue;
      const hits = runningConflicts(id);
      if (hits.length) {
        noteWait(id, hits);
        continue;
      }
      // D03: kaynak kapısı. Ret düğümü `waiting` yapar; başarısız SAYMAZ ve
      // bağımsız dalları durdurmaz (kabul edilen diğer adaylar başlar).
      const refusal = gateRefusal();
      if (refusal && refusal.error) {
        failGate(id, refusal.error);
        continue;
      }
      if (refusal) {
        noteGateWait(id, refusal);
        continue;
      }
      start(id);
    }
    // Savunma: geçerli DAG'da buraya düşülmez. Yine de hiçbir düğüm koşmuyor
    // ve bekleyen varsa koşu ASILI KALMAZ; açık `PLAN_STALLED` hatası yazılır.
    // D03: kapıda bekleyen varsa bu bir çıkmaz DEĞİLDİR (kaynak açılınca
    // başlar); stall yalnız hiç bekleyen yokken uygulanır.
    if (!aborted && running.size === 0 && !hasWaiters()) {
      const stuck = order.filter((id) => status.get(id) === NODE_STATES.PENDING).sort(compareId);
      for (const id of stuck) {
        if (status.get(id) !== NODE_STATES.PENDING) continue;
        const error = { code: 'PLAN_STALLED', message: 'plan ilerlemedi: bağımlılık çözülemedi' };
        status.set(id, NODE_STATES.FAILED);
        info.set(id, { state: NODE_STATES.FAILED, error, reason: error.message });
        emit({ type: 'node_finished', id, state: NODE_STATES.FAILED, error: cloneError(error) });
        propagateBlocked(id, NODE_STATES.FAILED, error.message);
      }
    }
  }

  function maybeFinish() {
    if (finished) return;
    for (const id of order) {
      if (!TERMINAL_STATES.has(status.get(id))) return;
    }
    finished = true;
    clearRecheck();
    try { cleanupSignal(); } catch { /* yoksay */ }
    const counts = emptyCounts();
    for (const id of order) counts[status.get(id)] = (counts[status.get(id)] || 0) + 1;
    // D02: pano sahipliği tazelenemediyse (özellikle eskimiş revizyon) koşu
    // sessizce BAŞARILI sayılmaz; tamamlanan düğüm sayısı yine raporlanır.
    const ok = counts.completed === order.length && !aborted && !boardProblem;
    let outcome;
    if (ok) outcome = taskState.OUTCOMES.SUCCESS;
    else if (counts.failed > 0) outcome = taskState.OUTCOMES.FAILURE;
    else if (aborted || counts.cancelled > 0) outcome = taskState.OUTCOMES.CANCELLED;
    else outcome = taskState.OUTCOMES.FAILURE;
    const results = {};
    for (const id of order) results[id] = resultFor(id);
    const inFlight = abortSnapshot.inFlight.slice();
    const notStarted = abortSnapshot.notStarted.slice();
    const conflicts = finalizedConflicts();
    const boardView = board ? {
      ok: !boardProblem,
      refreshed: boardRefreshed.slice(),
      stale: boardStale.slice(),
      failed: boardFailed.slice(),
    } : null;
    emit({
      type: 'run_finished',
      ok,
      outcome,
      aborted,
      completed: counts.completed,
      failed: counts.failed,
      cancelled: counts.cancelled,
      blocked: counts.blocked,
      inFlight,
      notStarted,
      conflicts,
      ...(boardView ? { boardOk: boardView.ok } : {}),
    });
    resolveRun({
      ok,
      outcome,
      aborted,
      results,
      events,
      order: order.slice(),
      inFlight,
      notStarted,
      counts,
      conflicts,
      ...(boardView ? { board: boardView } : {}),
    });
  }

  function pump() {
    if (finished) return;
    if (pumping) { repump = true; return; }
    pumping = true;
    do {
      repump = false;
      pumpOnce();
    } while (repump && !finished);
    pumping = false;
    scheduleGateRecheck();
    maybeFinish();
  }

  // onAbort — yeni düğüm BAŞLAMAZ. Uçuştakiler aynı sinyali zaten taşır;
  // hiç başlamayanlar (kapıda bekleyenler dâhil) `cancelled/run_aborted`
  // olarak kapanır. Koşu, uçuştaki düğümler yerleşene kadar bekler.
  function onAbort() {
    if (aborted || finished) return;
    aborted = true;
    clearRecheck();
    const inFlight = [...running].sort(compareId);
    const notStarted = order
      .filter((id) => status.get(id) === NODE_STATES.PENDING
        || status.get(id) === NODE_STATES.WAITING)
      .sort(compareId);
    abortSnapshot = { inFlight, notStarted };
    for (const id of notStarted) {
      const error = { code: 'run_aborted', message: 'koşu iptal edildi (abort sinyali)' };
      status.set(id, NODE_STATES.CANCELLED);
      info.set(id, { state: NODE_STATES.CANCELLED, error, reason: error.message });
      emit({
        type: 'node_finished',
        id,
        state: NODE_STATES.CANCELLED,
        started: false,
        error: cloneError(error),
      });
    }
    // Düğüm bazlı sinyaller de koşu abort'undan haberdar edilir (yürütücü
    // `ctx.nodeSignal` dinliyorsa aynı anda uyanır).
    for (const controller of nodeControllers.values()) {
      try { controller.abort({ code: 'run_aborted' }); } catch { /* yoksay */ }
    }
    pump();
  }

  cleanupSignal = () => {
    if (signal && typeof signal.removeEventListener === 'function') {
      try { signal.removeEventListener('abort', onAbort); } catch { /* yoksay */ }
    }
  };

  if (signal) {
    try { signal.addEventListener('abort', onAbort, { once: true }); } catch { /* yoksay */ }
    if (signal.aborted) onAbort();
    else pump();
  } else {
    pump();
  }

  return runPromise;
}

// createBoardOwnershipAdapter — providers/team-board.js API'sine (get/update)
// karşı çalışan ENJEKTE EDİLEBİLİR pano sahipliği bağdaştırıcısı. Gerçek depo
// burada AÇILMAZ; çağıran `createBoard(workspace)` sonucunu verir. Yenileme:
//   · pending görev  → claim (sahip `by`, durum in_progress, revizyon +1),
//   · bizim in_progress görevimiz → release + claim (revizyon +2),
//   · başka sahipte / completed → açık hata (sahipsiz devam yok).
// Her update GÜNCEL revizyonla yapılır; araya giren aktör CAS'ı düşürürse
// `TEAM_TASK_STALE_REVISION` yukarı fırlar ve yürütücü `board_ownership_stale`
// olarak raporlar. Bağdaştırıcı SENKRON çalışır (team-board dosya işlemleri
// senkrondur).
function createBoardOwnershipAdapter(board, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!board || typeof board.get !== 'function' || typeof board.update !== 'function') {
    throw new TypeError('createBoardOwnershipAdapter: board.get ve board.update gerekli');
  }
  const by = String(opts.by == null ? '' : opts.by).trim();
  const taskIdOf = typeof opts.taskIdOf === 'function'
    ? opts.taskIdOf
    : (node, info) => {
      if (info && info.raw && info.raw.boardTaskId != null) return String(info.raw.boardTaskId);
      return /^task-[1-9][0-9]*$/.test(String(node && node.id)) ? node.id : '';
    };

  return {
    refresh(node, info) {
      if (!by) {
        return {
          ok: false,
          code: 'board_actor_missing',
          message: 'pano sahipliği yenilemesi için `by` (aktör) gerekli',
        };
      }
      const taskId = String(taskIdOf(node, info) || '').trim();
      if (!taskId) {
        return {
          ok: false,
          code: 'board_task_missing',
          message: `düğüm ${node && node.id}: pano görev kimliği yok`,
        };
      }
      const task = board.get(taskId);
      if (!task) {
        return {
          ok: false,
          code: 'board_task_missing',
          message: `pano görevi yok: ${taskId}`,
          taskId,
        };
      }
      if (task.deleted) {
        return {
          ok: false,
          code: 'board_task_deleted',
          message: `pano görevi silinmiş (tombstone): ${taskId}`,
          taskId,
        };
      }
      // CAS hatasına görev kimliği ve beklenen revizyon eklenir: yürütücü
      // `board_ownership_stale` kaydında hangi görevin eskidiğini gösterebilir.
      const update = (revision, patch, meta) => {
        try {
          return board.update(taskId, revision, patch, meta);
        } catch (e) {
          if (e && typeof e === 'object') {
            if (e.taskId == null) e.taskId = taskId;
            if (e.expectedRevision == null) e.expectedRevision = revision;
          }
          throw e;
        }
      };
      if (task.status === 'pending') {
        const claimed = update(task.revision, {}, { action: 'claim', by });
        return {
          ok: true,
          taskId,
          revision: claimed.revision,
          action: 'claim',
          status: claimed.status,
          owner: claimed.owner,
        };
      }
      if (task.status === 'in_progress' && task.owner === by) {
        const released = update(task.revision, {}, { action: 'release', by });
        const claimed = update(released.revision, {}, { action: 'claim', by });
        return {
          ok: true,
          taskId,
          revision: claimed.revision,
          action: 'release+claim',
          status: claimed.status,
          owner: claimed.owner,
        };
      }
      if (task.status === 'in_progress') {
        return {
          ok: false,
          code: 'board_ownership_conflict',
          message: `pano görevi ${taskId} başka sahipte: ${task.owner || 'yok'}`,
          taskId,
          owner: task.owner,
        };
      }
      return {
        ok: false,
        code: 'board_ownership_unmanaged',
        message: `pano görevi ${taskId} '${task.status}': sahiplik yenilenemedi`,
        taskId,
        status: task.status,
      };
    },
  };
}

module.exports = {
  DEFAULT_MAX_PARALLEL,
  MAX_PARALLEL_LIMIT,
  NODE_STATES,
  normalizeMaxParallel,
  createBoardOwnershipAdapter,
  run,
};
