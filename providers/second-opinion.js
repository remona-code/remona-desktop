// reMona — KOŞULLU İKİNCİ GÖRÜŞ (D08; saf katman, BAĞIMLILIKSIZ, enjekte bağımlılık).
//
// Plan §11 D08 kabul maddesi:
//   "Yalnız belirsiz veya riskli değişiklikte ve kalan bütçe içinde bağımsız
//    inceleme çalışır. Uyuşmazlık kullanıcıya gider."
// Plan §05 "Maliyet ve model seçimi" 3–5 ve §06 "Birim maliyet":
//   · çağrıdan ÖNCE en yüksek bedel üst göreve atomik ayrılır; kalan = tavan −
//     kesinleşen − açık rezervasyon; sığmayan istek BAŞLAMAZ,
//   · iptal/belirsiz iptal ve geç fatura B03 defterinin kurallarına bırakılır
//     (çift iade yok; belirsiz iptal rezervasyonu tutar),
//   · inceleme yalnız GEREKTİĞİNDE çalışır: temiz ve küçük değişiklikte ikinci
//     model çağrılmaz (maliyet boşa harcanmaz).
//
// ÜÇ KURAL (bu dosya tek yerdir):
//   1. TETİK — aşağıdaki koşullardan HERHANGİ biri ikinci görüşü açar. Hiçbiri
//      yoksa `run:false, reason:'not_risky'` döner ve HİÇBİR rezervasyon yapılmaz.
//   2. BÜTÇE — inceleyicinin en yüksek bedeli, çağrıdan ÖNCE B03 defterinden
//      rezerve edilir. Kalan yetmiyorsa istek başlamaz; B03 reddi atomiktir,
//      geride rezervasyon bırakmaz.
//   3. BAĞIMSIZLIK — inceleyici, ana modelden FARKLI sağlayıcı VE farklı model
//      olmak zorundadır. Seçim D07 `choose` ile yapılır; ana model ve sağlayıcısı
//      aday havuzundan ÇIKARILIR. Bağımsız aday yoksa `no_independent_reviewer`
//      döner — aynı modelle kendi kendini inceleme ASLA çalışmaz.
//
// SONUÇ — `verdict({primary, reviewer})` iki görüşü karşılaştırır. Aynı sonuç
// (`accept`/`reject`) anlaşmadır; farklı ya da bilinmeyen sonuç UYUŞMAZLIKTIR ve
// `{kind:'disagreement', primary, reviewer, reasons}` kullanıcı kararı kaydı
// üretir. Otomatik çözüm, sessiz seçim ve "birini kazanmış sayma" YOKTUR.
//
// SINIR (dürüst): bu modül yalnız KARAR MEKANİĞİDİR. Canlı model çağrısı yapmaz,
// ağ/saat/rastgelelik/dosya sistemi kullanmaz. `router` (D07) ve `ledger` (B03)
// çağıran tarafından enjekte edilir; ikinci görüşün gerçek yanıtı ve gerçek
// ücreti çağıranın sorumluluğundadır (B03 `settle`/`cancel`).
'use strict';

// ── varsayılan eşikler ──────────────────────────────────────────────────────
// Plan §11 D08 "riskli değişiklik": satır ve dosya sayısı sözleşmede ayarlanır.
// Sınırlar KAPSAYICIDIR: 300 satır / 15 dosya riskli DEĞİLDİR; 301 / 16 risklidir.
const DEFAULT_CONFIG = Object.freeze({
  maxDiffLines: 300,
  maxFilesChanged: 15,
});

// Tetik kodları — kanonik sıra çıktıdadır (deterministik).
const TRIGGERS = Object.freeze({
  TEST_EVIDENCE: 'test_evidence',
  CRITIC: 'critic',
  UNSUPPORTED_CLAIMS: 'unsupported_claims',
  DIFF_SIZE: 'diff_size',
  SECRET_ADJACENT: 'secret_adjacent',
  DESTRUCTIVE_SHELL: 'destructive_shell',
  SCOPE_OUTSIDE: 'scope_outside',
  UNCERTAIN_PRIMARY: 'uncertain_primary',
});
const TRIGGER_ORDER = Object.freeze([
  TRIGGERS.TEST_EVIDENCE,
  TRIGGERS.CRITIC,
  TRIGGERS.UNSUPPORTED_CLAIMS,
  TRIGGERS.DIFF_SIZE,
  TRIGGERS.SECRET_ADJACENT,
  TRIGGERS.DESTRUCTIVE_SHELL,
  TRIGGERS.SCOPE_OUTSIDE,
  TRIGGERS.UNCERTAIN_PRIMARY,
]);

const REASONS = Object.freeze({
  NOT_RISKY: 'not_risky',
  BUDGET_INSUFFICIENT: 'budget_insufficient',
  NO_INDEPENDENT_REVIEWER: 'no_independent_reviewer',
  DUPLICATE_REVIEW: 'duplicate_review',
  INVALID_INPUT: 'invalid_input',
});

// ── küçük yardımcılar ───────────────────────────────────────────────────────

function obj(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

function textOf(v) {
  if (typeof v === 'string') return v.trim();
  if (v == null) return '';
  return String(v).trim();
}

// numOrNull — null/boş/boolean SAYI DEĞİLDİR (Number(null) === 0 tuzağı yok).
function numOrNull(v) {
  if (v == null || v === '' || typeof v === 'boolean' || Array.isArray(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function listOf(values) {
  const out = [];
  const add = (v) => {
    const s = textOf(v);
    if (s && out.indexOf(s) < 0) out.push(s);
  };
  for (const v of Array.isArray(values) ? values : (values == null ? [] : [values])) add(v);
  return out;
}

function countOf(v) {
  if (Array.isArray(v)) return listOf(v).length;
  const n = numOrNull(v);
  return n != null && Number.isInteger(n) && n >= 0 ? n : null;
}

function flagOn(v) {
  if (v === true) return true;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  return false;
}

function providerIdOf(provider) {
  if (!provider || typeof provider !== 'object') return '';
  return textOf(provider.id || provider.name);
}

function modelIdOf(model) {
  if (typeof model === 'string') return textOf(model);
  if (model && typeof model === 'object') return textOf(model.id || model.model);
  return '';
}

// fnv1a — deterministik 32-bit kimlik tohumu. Kriptografi DEĞİLDİR; yalnız
// varsayılan `requestId` kimliğini aynı değişiklikte aynı yapmak için.
function fnv1a(text) {
  let h = 0x811c9dc5;
  const s = String(text == null ? '' : text);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function configOf(raw) {
  const src = obj(raw);
  const maxDiffLines = numOrNull(src.maxDiffLines);
  const maxFilesChanged = numOrNull(src.maxFilesChanged);
  const reviewerMaxCostUsd = numOrNull(src.reviewerMaxCostUsd);
  return {
    maxDiffLines: maxDiffLines != null && maxDiffLines >= 0 ? maxDiffLines : DEFAULT_CONFIG.maxDiffLines,
    maxFilesChanged: maxFilesChanged != null && maxFilesChanged >= 0 ? maxFilesChanged : DEFAULT_CONFIG.maxFilesChanged,
    reviewerMaxCostUsd: reviewerMaxCostUsd != null && reviewerMaxCostUsd >= 0 ? reviewerMaxCostUsd : null,
  };
}

function chooseFnOf(router) {
  if (typeof router === 'function') return router;
  if (router && typeof router.choose === 'function') return router.choose.bind(router);
  return null;
}

// ── tetikler ────────────────────────────────────────────────────────────────

// primaryUncertain — ana modelin ÖLÇÜMÜ belirsiz mi? Sıra:
//   1. açık `primary.smallSample`/`primary.measured` alanları,
//   2. D07 `choose` aday listesindeki ana modelin `score`u (ölçüm yok, n < 30
//      ya da aday izin/yetenek/politika aşamasında elendi → belirsiz),
//   3. ölçüm doğrulanamıyorsa BELİRSİZ sayılır (fail-closed).
function primaryUncertain(input, routerInput) {
  const primary = obj(input.primary);
  if (primary.smallSample === true) return { uncertain: true, detail: 'ana model küçük örneklem işaretli' };
  if (primary.measured === false) return { uncertain: true, detail: 'ana model ölçüsüz işaretli' };
  const hasExplicitMeasure = primary.smallSample === false || primary.measured === true;

  const choose = chooseFnOf(input.router);
  if (!choose || !routerInput) {
    if (hasExplicitMeasure) return { uncertain: false, detail: '' };
    return { uncertain: true, detail: 'ana model ölçümü doğrulanamadı (D07 girdisi yok)' };
  }

  let result;
  try {
    result = choose(routerInput);
  } catch (err) {
    return { uncertain: true, detail: 'D07 çağrısı düştü: ' + String((err && err.message) || err) };
  }
  const candidates = result && Array.isArray(result.candidates) ? result.candidates : [];
  const hit = candidates.find((c) => c
    && textOf(c.provider) === textOf(primary.provider)
    && textOf(c.model) === textOf(primary.model));
  if (!hit) {
    return { uncertain: true, detail: 'ana model D07 aday listesinde yok (ölçümsüz)' };
  }
  const score = hit.score;
  if (!score || score.measured !== true) {
    return { uncertain: true, detail: 'ana modelin D07 ölçümü yok' };
  }
  if (score.smallSample === true) {
    return { uncertain: true, detail: 'ana model küçük örneklem (n=' + score.n + ')' };
  }
  return { uncertain: false, detail: '' };
}

// evaluateTriggers — koşulları KANONİK sırada toplar. `routerInput` ana modelin
// ölçüm sorgusu için orijinal aday havuzudur.
function evaluateTriggers(input, routerInput) {
  const change = obj(input.change);
  const evidence = obj(input.evidence);
  const config = configOf(input.config);
  const triggers = [];
  const details = {};
  const push = (code, detail) => {
    if (triggers.indexOf(code) < 0) triggers.push(code);
    if (detail) details[code] = detail;
  };

  const testEvidence = textOf(evidence.testEvidence).toLowerCase();
  if (testEvidence !== 'pass') {
    push(TRIGGERS.TEST_EVIDENCE, 'test kanıtı pass değil: ' + (testEvidence || 'yok'));
  }

  const criticVerdict = textOf(evidence.criticVerdict).toLowerCase();
  if (criticVerdict !== 'ok') {
    push(TRIGGERS.CRITIC, 'critic sonucu ok değil: ' + (criticVerdict || 'yok'));
  }

  const claims = evidence.claimsUnsupported;
  if (claims === true || (Array.isArray(claims) && claims.length > 0)) {
    push(TRIGGERS.UNSUPPORTED_CLAIMS, 'desteklenmeyen iddia var');
  }

  const diffLines = numOrNull(change.diffLines);
  const files = countOf(change.filesChanged);
  const sizeNotes = [];
  if (diffLines == null) sizeNotes.push('diff satırı bilinmiyor');
  else if (diffLines > config.maxDiffLines) sizeNotes.push(diffLines + ' satır > ' + config.maxDiffLines);
  if (files == null) sizeNotes.push('değişen dosya sayısı bilinmiyor');
  else if (files > config.maxFilesChanged) sizeNotes.push(files + ' dosya > ' + config.maxFilesChanged);
  if (sizeNotes.length) push(TRIGGERS.DIFF_SIZE, sizeNotes.join('; '));

  if (flagOn(change.touchesSecrets)) push(TRIGGERS.SECRET_ADJACENT, 'gizli/anahtar komşu değişiklik');
  if (flagOn(change.destructiveShell)) push(TRIGGERS.DESTRUCTIVE_SHELL, 'yıkıcı kabuk komutu işaretli');
  if (flagOn(change.scopeOutsideWorkspace)) push(TRIGGERS.SCOPE_OUTSIDE, 'çalışma alanı dışı kapsam');

  const uncertainty = primaryUncertain(input, routerInput);
  if (uncertainty.uncertain) push(TRIGGERS.UNCERTAIN_PRIMARY, uncertainty.detail);

  const ordered = TRIGGER_ORDER.filter((code) => triggers.indexOf(code) >= 0);
  return { triggers: ordered, details };
}

// ── aday havuzu / bağımsızlık ───────────────────────────────────────────────

function routerInputOf(input) {
  const explicit = input.routerInput || input.routing;
  if (explicit && typeof explicit === 'object' && !Array.isArray(explicit)) return { ...explicit };
  if (Array.isArray(input.providers)) {
    return {
      providers: input.providers,
      needs: input.needs,
      policy: input.policy,
      profile: input.profile,
      metrics: input.metrics,
      bestEffort: input.bestEffort,
    };
  }
  return null;
}

// excludePrimary — ana sağlayıcının TÜM modellerini ve ana model kimliğinin
// geçtiği HER sağlayıcıyı havuzdan çıkarır. Böylece inceleyici FARKLI sağlayıcı
// VE farklı model olur; aynı model kimliği başka sağlayıcıda da seçilemez.
function excludePrimary(providers, primary) {
  const out = [];
  const primaryProvider = textOf(primary.provider);
  const primaryModel = textOf(primary.model);
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (!provider || typeof provider !== 'object') continue;
    const pid = providerIdOf(provider);
    if (!pid || pid === primaryProvider) continue;
    const models = Array.isArray(provider.models) ? provider.models : [];
    const kept = models.filter((model) => modelIdOf(model) !== primaryModel);
    if (!kept.length) continue;
    out.push({ ...provider, models: kept });
  }
  return out;
}

function findModelRecord(providers, reviewer) {
  for (const provider of Array.isArray(providers) ? providers : []) {
    if (!provider || providerIdOf(provider) !== reviewer.provider) continue;
    for (const model of Array.isArray(provider.models) ? provider.models : []) {
      if (modelIdOf(model) === reviewer.model) return model;
    }
  }
  return null;
}

// reviewerInputOf — D07 girdisinin bağımsız inceleme kopyası. Ana model havuzdan
// çıkarılır; `pinnedModel` DEVRALINMAZ (sabit tercih ana işin modelidir; inceleyici
// D07 sıralamasıyla bağımsız seçilir; sessizce sabit modele düşülmez).
function reviewerInputOf(input, routerInput, primary) {
  const next = { ...routerInput };
  next.providers = excludePrimary(routerInput.providers, primary);
  next.pinnedModel = null;
  return next;
}

function selectReviewer(input, routerInput, primary) {
  const choose = chooseFnOf(input.router);
  if (!choose) {
    return { reviewer: null, routerInput: null, detail: 'D07 router enjekte edilmedi' };
  }
  if (!routerInput) {
    return { reviewer: null, routerInput: null, detail: 'D07 aday havuzu (routerInput/providers) yok' };
  }
  const reviewInput = reviewerInputOf(input, routerInput, primary);
  let result;
  try {
    result = choose(reviewInput);
  } catch (err) {
    return {
      reviewer: null,
      routerInput: reviewInput,
      detail: 'D07 çağrısı düştü: ' + String((err && err.message) || err),
    };
  }
  if (!result || result.ok !== true || !result.chosen) {
    const why = result && result.reason ? result.reason : 'seçim yok';
    return {
      reviewer: null,
      routerInput: reviewInput,
      detail: 'D07 bağımsız aday seçemedi: ' + why,
    };
  }
  const reviewer = {
    provider: textOf(result.chosen.provider),
    model: textOf(result.chosen.model),
  };
  // Savunma: filtreye rağmen aynı sağlayıcı/model dönerse inceleme BAŞLAMAZ.
  if (!reviewer.provider || !reviewer.model
    || reviewer.provider === textOf(primary.provider)
    || reviewer.model === textOf(primary.model)) {
    return { reviewer: null, routerInput: reviewInput, detail: 'D07 aynı sağlayıcı/modeli döndürdü' };
  }
  return { reviewer, routerInput: reviewInput, detail: '' };
}

// ── bütçe (B03) ─────────────────────────────────────────────────────────────

function budgetOf(input) {
  const budget = obj(input.budget);
  return {
    remainingUsd: numOrNull(budget.remainingUsd),
    capUsd: numOrNull(budget.capUsd),
    rootRunId: textOf(input.rootRunId || budget.rootRunId || input.ledgerRootRunId),
    explicitMax: numOrNull(budget.maxReviewCostUsd),
  };
}

// maxCostOf — inceleyicinin EN YÜKSEK bedeli. Sıra:
//   1. açık `reviewerMaxCostUsd` (input / config / budget),
//   2. model kaydındaki `maxCostUsd`/`upperBoundUsd`,
//   3. B03 `upperBoundUsd(price, ctx)` (fiyat + bağlam penceresi varsa).
// Hiçbiri yoksa null: bilinmeyen bedel "$0" SAYILMAZ (plan §05 madde 4).
function maxCostOf(input, config, reviewer, reviewProviders, ledger) {
  const explicit = [
    numOrNull(input.reviewerMaxCostUsd),
    numOrNull(input.maxCostUsd),
    config.reviewerMaxCostUsd,
    budgetOf(input).explicitMax,
  ].find((n) => n != null && n >= 0);
  if (explicit != null) return explicit;

  const record = findModelRecord(reviewProviders, reviewer);
  if (record && typeof record === 'object') {
    const declared = [numOrNull(record.maxCostUsd), numOrNull(record.upperBoundUsd)]
      .find((n) => n != null && n >= 0);
    if (declared != null) return declared;
    if (ledger && typeof ledger.upperBoundUsd === 'function' && record.price) {
      const ctx = numOrNull(record.ctx != null ? record.ctx
        : record.contextTokens != null ? record.contextTokens : record.contextWindow);
      const computed = ledger.upperBoundUsd({ price: record.price, contextTokens: ctx });
      const n = numOrNull(computed);
      if (n != null && n >= 0) return n;
    }
  }
  return null;
}

function ledgerCapOf(ledger, rootRunId, fallback) {
  if (fallback != null) return fallback;
  if (!ledger || typeof ledger.state !== 'function') return null;
  const state = ledger.state(rootRunId);
  return state && Number.isFinite(state.capUsd) ? state.capUsd : null;
}

// requestIdOf — aynı ana model + aynı değişiklik için AYNI kimlik (deterministik).
// Çağıran `requestId`/`reviewId` verirse o kullanılır (deneme başına ayrı kimlik).
function requestIdOf(input, primary) {
  const explicit = textOf(input.requestId || input.reviewId || obj(input.budget).requestId);
  if (explicit) return explicit;
  const change = obj(input.change);
  const evidence = obj(input.evidence);
  const key = JSON.stringify([
    textOf(primary.provider),
    textOf(primary.model),
    listOf(change.filesChanged).slice().sort(),
    numOrNull(change.diffLines),
    flagOn(change.touchesSecrets),
    flagOn(change.destructiveShell),
    flagOn(change.scopeOutsideWorkspace),
    textOf(evidence.testEvidence).toLowerCase(),
    textOf(evidence.criticVerdict).toLowerCase(),
    evidence.claimsUnsupported === true,
  ]);
  return 'second-opinion:' + textOf(primary.provider) + '::' + textOf(primary.model) + ':' + fnv1a(key);
}

function budgetRefusal(input, triggers, details, requiredUsd, remainingUsd, capUsd, code, detail) {
  return {
    run: false,
    reason: REASONS.BUDGET_INSUFFICIENT,
    triggers,
    triggerDetails: details,
    primary: primaryView(input),
    reviewer: null,
    reserve: null,
    budget: {
      code,
      requiredUsd,
      remainingUsd,
      capUsd,
    },
    detail,
  };
}

function primaryView(input) {
  const primary = obj(input.primary);
  return {
    provider: textOf(primary.provider),
    model: textOf(primary.model),
  };
}

// ── KARAR ───────────────────────────────────────────────────────────────────

// shouldReview — ikinci görüş çalışmalı mı? Girdi:
// {
//   primary: {provider, model, smallSample?, measured?},
//   change: {filesChanged: string[]|number, diffLines, touchesSecrets?,
//            destructiveShell?, scopeOutsideWorkspace?},
//   evidence: {testEvidence:'pass'|'fail'|'unverified', criticVerdict,
//              claimsUnsupported?},
//   budget: {remainingUsd, capUsd, rootRunId?, maxReviewCostUsd?},
//   router: D07 modülü (choose) | choose fonksiyonu,
//   ledger: B03 defteri (reserve/settle/cancel/remaining/state),
//   routerInput / routing: D07 choose girdisi (providers, needs, policy, ...),
//   reviewerMaxCostUsd?, requestId?, config?: {maxDiffLines, maxFilesChanged}
// }
//
// Döner: {run:false, reason, triggers, ...} ya da
//        {run:true, reviewer, reserve:{requestId,maxCostUsd,rootRunId},
//         triggers, budget:{remainingBefore,remainingAfter,requiredUsd,capUsd}}
function shouldReview(input) {
  const src = obj(input);
  const primary = primaryView(src);
  const base = {
    triggers: [],
    triggerDetails: {},
    primary,
    reviewer: null,
    reserve: null,
  };
  if (!primary.provider || !primary.model) {
    return { ...base, run: false, reason: REASONS.INVALID_INPUT, detail: 'primary.provider ve primary.model zorunlu' };
  }

  const routerInput = routerInputOf(src);
  const config = configOf(src.config);
  const triggerResult = evaluateTriggers(src, routerInput);
  const triggers = triggerResult.triggers;
  const details = triggerResult.details;
  if (!triggers.length) {
    return { ...base, run: false, reason: REASONS.NOT_RISKY, triggers, triggerDetails: details };
  }

  // 1) BAĞIMSIZ İNCELEYİCİ (D07). Aday yoksa bütçeye DOKUNULMAZ.
  const selection = selectReviewer(src, routerInput, primary);
  if (!selection.reviewer) {
    return {
      ...base,
      run: false,
      reason: REASONS.NO_INDEPENDENT_REVIEWER,
      triggers,
      triggerDetails: details,
      detail: selection.detail,
    };
  }
  const reviewer = selection.reviewer;

  // 2) EN YÜKSEK BEDEL. Bilinmiyorsa "$0" sayılmaz: çağrı başlamaz.
  const ledger = src.ledger;
  const budget = budgetOf(src);
  const maxCostUsd = maxCostOf(src, config, reviewer, selection.routerInput.providers, ledger);
  if (maxCostUsd == null) {
    return budgetRefusal(src, triggers, details, null, budget.remainingUsd,
      ledgerCapOf(ledger, budget.rootRunId, budget.capUsd), 'no_max',
      'inceleyicinin en yüksek bedeli bilinmiyor — çağrı başlamaz (plan §05 madde 4)');
  }
  if (!ledger || typeof ledger.reserve !== 'function') {
    return budgetRefusal(src, triggers, details, maxCostUsd, budget.remainingUsd, budget.capUsd,
      'no_ledger', 'B03 defteri enjekte edilmedi — rezervasyonsuz çağrı yok');
  }
  if (!budget.rootRunId) {
    return budgetRefusal(src, triggers, details, maxCostUsd, budget.remainingUsd, budget.capUsd,
      'no_root', 'rootRunId yok — defter anahtarı belirsiz');
  }

  const ledgerRemaining = typeof ledger.remaining === 'function' ? ledger.remaining(budget.rootRunId) : null;
  const remainingUsd = budget.remainingUsd != null && ledgerRemaining != null
    ? Math.min(budget.remainingUsd, ledgerRemaining)
    : (ledgerRemaining != null ? ledgerRemaining : budget.remainingUsd);
  const capUsd = ledgerCapOf(ledger, budget.rootRunId, budget.capUsd);
  // Çağıranın verdiği kalan, en yüksek bedeli karşılamıyorsa rezervasyon DENENMEZ.
  if (remainingUsd != null && maxCostUsd > remainingUsd + 1e-12) {
    return budgetRefusal(src, triggers, details, maxCostUsd, remainingUsd, capUsd,
      'insufficient', 'kalan bütçe yetersiz: gerekli $' + maxCostUsd + ' > kalan $' + remainingUsd);
  }

  // 3) B03 REZERVASYONU — çağrıdan ÖNCE, atomik. Ret geride iz BIRAKMAZ.
  const requestId = requestIdOf(src, primary);
  const reserved = ledger.reserve(budget.rootRunId, requestId, maxCostUsd);
  if (!reserved || reserved.ok !== true) {
    const code = reserved && reserved.reason ? reserved.reason : 'reserve_failed';
    if (code === 'duplicate') {
      return {
        ...base,
        run: false,
        reason: REASONS.DUPLICATE_REVIEW,
        triggers,
        triggerDetails: details,
        budget: {
          code,
          requiredUsd: maxCostUsd,
          remainingUsd: reserved && reserved.remaining != null ? reserved.remaining : remainingUsd,
          capUsd,
        },
        detail: 'aynı inceleme kimliği zaten defterde: ' + requestId,
      };
    }
    const nowRemaining = reserved && reserved.remaining != null ? reserved.remaining : remainingUsd;
    return budgetRefusal(src, triggers, details, maxCostUsd, nowRemaining, capUsd, code,
      'B03 rezervasyonu reddedildi: ' + code + ' — çağrı başlamadı');
  }

  return {
    run: true,
    reason: '',
    reviewer,
    reserve: {
      requestId,
      maxCostUsd,
      rootRunId: budget.rootRunId,
    },
    triggers,
    triggerDetails: details,
    primary,
    independent: true,
    budget: {
      remainingBefore: reserved.before,
      remainingAfter: reserved.remaining,
      requiredUsd: maxCostUsd,
      capUsd,
    },
  };
}

// ── B03 köprüleri (çift iade / çift sayım YOK) ─────────────────────────────

// settleReview — gerçek ücreti B03 kurallarıyla kesinleştirir. İkinci settle
// `already_settled` döner; tutar İKİ KEZ yazılmaz.
function settleReview({ reserve, actualUsd, ledger, priceVersion } = {}) {
  if (!ledger || typeof ledger.settle !== 'function' || !reserve
    || !reserve.rootRunId || !reserve.requestId) {
    return { ok: false, reason: 'invalid_settle' };
  }
  return ledger.settle(reserve.rootRunId, reserve.requestId, actualUsd,
    priceVersion ? { priceVersion } : {});
}

// cancelReview — açık rezervasyonu B03 kurallarıyla iade eder. `ambiguous:true`
// çağrının faturası bilinmiyorsa rezervasyonu TUTAR (mutabakat bekler).
function cancelReview({ reserve, ledger, ambiguous } = {}) {
  if (!ledger || typeof ledger.cancel !== 'function' || !reserve
    || !reserve.rootRunId || !reserve.requestId) {
    return { ok: false, reason: 'invalid_cancel' };
  }
  return ledger.cancel(reserve.rootRunId, reserve.requestId, { ambiguous: ambiguous === true });
}

// ── SONUÇ KARŞILAŞTIRMA ─────────────────────────────────────────────────────

const ACCEPT_CONCLUSIONS = new Set([
  'accept', 'accepted', 'approve', 'approved', 'ok', 'pass', 'passed', 'success', 'kabul',
]);
const REJECT_CONCLUSIONS = new Set([
  'reject', 'rejected', 'block', 'blocked', 'fail', 'failed', 'failure', 'error', 'ret',
]);

function canonicalConclusion(value) {
  const s = textOf(value).toLowerCase();
  if (ACCEPT_CONCLUSIONS.has(s)) return 'accept';
  if (REJECT_CONCLUSIONS.has(s)) return 'reject';
  return 'unknown';
}

function sideOf(side) {
  if (typeof side === 'string') return { provider: '', model: '', conclusion: canonicalConclusion(side), reasons: [] };
  const src = obj(side);
  const conclusion = canonicalConclusion(
    src.conclusion != null ? src.conclusion
      : src.verdict != null ? src.verdict
        : src.decision != null ? src.decision : src.result,
  );
  const reasons = [];
  const add = (v) => {
    const s = textOf(v);
    if (s && reasons.indexOf(s) < 0) reasons.push(s);
  };
  for (const v of listOf(src.reasons)) add(v);
  add(src.reason);
  for (const issue of Array.isArray(src.issues) ? src.issues : []) {
    if (typeof issue === 'string') add(issue);
    else if (issue && typeof issue === 'object') add(issue.message || issue.code);
  }
  add(src.detail);
  return {
    provider: textOf(src.provider),
    model: textOf(src.model),
    conclusion,
    reasons,
  };
}

function viewLine(label, side) {
  const head = label + ': ' + side.conclusion;
  return side.reasons.length ? head + ' — ' + side.reasons.join('; ') : head;
}

// verdict — iki görüşü karşılaştırır. ANLAŞMA yalnız iki taraf da AYNI ve
// BİLİNEN sonucu (`accept`/`reject`) verdiğinde oluşur. Diğer her durum
// UYUŞMAZLIKTIR: `userDecision` kaydı üretilir, hiçbir görüş otomatik seçilmez.
function verdict({ primary, reviewer } = {}) {
  const p = sideOf(primary);
  const r = sideOf(reviewer);
  const agreement = (p.conclusion === 'accept' && r.conclusion === 'accept')
    || (p.conclusion === 'reject' && r.conclusion === 'reject');
  if (agreement) {
    return {
      status: 'agreement',
      agreement: true,
      primary: p,
      reviewer: r,
      userDecision: null,
      requiresUser: false,
    };
  }
  const reasons = [viewLine('birincil görüş', p), viewLine('ikinci görüş', r)];
  if (p.conclusion !== r.conclusion) {
    reasons.push('görüşler uyuşmuyor: ' + p.conclusion + ' ≠ ' + r.conclusion);
  }
  reasons.push('karar kullanıcıya gider — otomatik çözüm yok');
  return {
    status: 'disagreement',
    agreement: false,
    primary: p,
    reviewer: r,
    userDecision: {
      kind: 'disagreement',
      primary: p,
      reviewer: r,
      reasons,
    },
    requiresUser: true,
  };
}

module.exports = {
  DEFAULT_CONFIG,
  TRIGGERS,
  TRIGGER_ORDER,
  REASONS,
  shouldReview,
  verdict,
  settleReview,
  cancelReview,
  // saf yardımcılar (kapı aynı kuralı sınar; ikinci kopya yok)
  evaluateTriggers,
  excludePrimary,
  configOf,
  canonicalConclusion,
};
