// reMona — KURALA BAĞLI MODEL YÖNLENDİRME (D07; saf katman, TEK KARAR NOKTASI).
//
// Plan §11 D07: "Önce izin ve yetenek elemesi, sonra maliyet ve başarı
// karşılaştırması yapılır. Sabit model tercihi üstün gelir."
// Plan §05 "Maliyet ve model seçimi" 1–5:
//   1. izinli sağlayıcı + veri sınıfı + araç/görsel yeteneği + bağlam süzülür;
//      kullanıcı modeli sabitlerse DEĞİŞTİRİLMEZ,
//   2. kalan modellerde doğrulanmış kabul oranı, p95 ve kabul başına maliyet
//      kullanılır; yetersiz örnekte öneri sunulur, otomatik seçim kapanır,
//   5. hedef tutmazsa sabit modele dönülür — sabit tercih her zaman üstündür.
//
// AŞAMA SIRASI ZORUNLUDUR (bu dosya tek yerdir):
//   1. permission — izin profili (B04 kimliği + profil nesnesinin sağlayıcı/
//      model listeleri) ve veri sınıfı süzgeci. Profil REDDEDİYORSA aday
//      elenir; maliyet/başarı GÖRÜLMEZ.
//   2. capability — C12 `provider-compat.check`: `none` her zaman elenir,
//      `unknown` yalnız açık `bestEffort:true` ile geçer (`none` yine geçmez).
//   3. policy — C06 `outbound` sağlayıcı allowlist'i. Politika bozuksa
//      fail-closed: hiçbir aday geçmez.
//   4. ranking — D06 ölçümü: Wilson ALT sınırı yüksek → kabul başına maliyet
//      düşük → p95 düşük → model kimliği → sağlayıcı kimliği (deterministik).
//      Maliyet/p95 bilinmiyorsa SONA düşer; "bilinmiyor" asla "$0" değildir.
//   5. small_sample — adaylardan HERHANGİ biri ölçüsüz ya da n < 30 ise
//      otomatik seçim KAPANIR (`ok:false`, `reason:'small_sample'`); adaylar
//      öneri olarak listelenir. Kullanıcı modeli sabitlediyse bu kapı ve
//      sıralama UYGULANMAZ.
//
// SABİT MODEL: sabit tercih maliyet/başarı karşılaştırmasını ezer; ancak
// izin profili, yetenek ve sağlayıcı politikasından GEÇMEK ZORUNDADIR.
// Geçemezse sessizce başka modele düşülmez: `pinned_not_allowed` (izin/
// politika) ya da `pinned_capability_missing` (yetenek) ile açık ret döner.
//
// SAF: ağ, canlı model, saat, rastgelelik ve dosya sistemi YOKTUR. fs'ye
// dokunan `readPolicy` çağrılmaz; politika nesnesi `normalizePolicy` ile
// normalize edilir. Aynı girdi aynı baytları verir.
'use strict';

const compat = require('./provider-compat');
const permProfiles = require('./perm-profiles');
const outbound = require('./outbound');
const modelMetrics = require('./model-metrics');

// Yürütülen aşamaların kanonik sırası (decision.stages bu sırayla gelir).
const PIPELINE = Object.freeze(['permission', 'capability', 'policy', 'ranking', 'small_sample']);
const STAGE_ORDER = Object.freeze(['permission', 'capability', 'policy', 'ranking']);
// Açık ret kodları (top-level `reason`). Başarıda reason ''dır.
const REASONS = Object.freeze({
  small_sample: 'small_sample',
  no_candidate: 'no_candidate',
  pinned_not_allowed: 'pinned_not_allowed',
  pinned_capability_missing: 'pinned_capability_missing',
  pinned_not_found: 'pinned_not_found',
  pinned_ambiguous: 'pinned_ambiguous',
  invalid_input: 'invalid_input',
});
const SMALL_SAMPLE_MIN = modelMetrics.SMALL_SAMPLE_MIN;

// ── küçük yardımcılar ──────────────────────────────────────────────────────

function textOf(v) {
  if (typeof v === 'string') return v.trim();
  if (v == null) return '';
  return String(v).trim();
}

function numberOrNull(v) {
  if (v == null || v === '' || typeof v === 'boolean' || Array.isArray(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// listOf — dizi ya da tek metinden KİRLENMEYEN, sırası korunan liste.
function listOf(values) {
  const out = [];
  const add = (v) => {
    const s = textOf(v);
    if (s && out.indexOf(s) < 0) out.push(s);
  };
  for (const v of Array.isArray(values) ? values : (values == null ? [] : [values])) add(v);
  return out;
}

function patternsOf(...values) {
  const out = [];
  const add = (v) => {
    const s = textOf(v);
    if (s && out.indexOf(s) < 0) out.push(s);
  };
  for (const value of values) {
    for (const v of Array.isArray(value) ? value : (value == null ? [] : [value])) add(v);
  }
  return out;
}

function providerIdOf(provider) {
  if (!provider || typeof provider !== 'object') return '';
  return textOf(provider.id || provider.name);
}

function providerNameOf(provider) {
  if (!provider || typeof provider !== 'object') return '';
  return textOf(provider.name || provider.id);
}

function modelIdOf(model) {
  if (typeof model === 'string') return textOf(model);
  if (model && typeof model === 'object') return textOf(model.id || model.model);
  return '';
}

function matchesAny(patterns, values) {
  if (!patterns.length) return false;
  return patterns.some((pattern) => values.some((value) => value && outbound.globMatch(pattern, value)));
}

// ── profil (B04) ───────────────────────────────────────────────────────────
//
// `profile` iki biçimdedir:
//   · 'read' | 'edit' | 'isolated' — B04 kimliği; bilinmeyen kimlik `read`e düşer,
//   · { id, allowProviders?, denyProviders?, allowModels?, denyModels?,
//       dataClasses? } — B04 kimliği + bu router'ın DARALTICI listeleri.
// Sağlayıcı/model listeleri B04 sözleşmesinin parçası DEĞİLDİR (B04 eylem
// ailesini yönetir); yönlendirme çağıranı bu listelerle aday havuzunu
// daraltır. Liste yoksa eksen kısıtsızdır; bilinmeyen profil kimliği aksiyon
// kararında `read`e düşer (fail-closed), aday listesini GENİŞLETMEZ.
function profileView(input) {
  const isObj = !!input && typeof input === 'object' && !Array.isArray(input);
  const requested = isObj ? textOf(input.id || input.profile || input.name) : textOf(input);
  const active = input != null && (isObj || requested !== '');
  return {
    active,
    requested,
    id: active ? permProfiles.resolveProfile(requested) : '',
    allowProviders: patternsOf(isObj ? input.allowProviders : null, isObj ? input.allowedProviders : null),
    denyProviders: patternsOf(isObj ? input.denyProviders : null, isObj ? input.excludedProviders : null),
    allowModels: patternsOf(isObj ? input.allowModels : null, isObj ? input.allowedModels : null),
    denyModels: patternsOf(isObj ? input.denyModels : null, isObj ? input.excludedModels : null),
    dataClasses: patternsOf(isObj ? input.dataClasses : null, isObj ? input.allowedDataClasses : null),
  };
}

// ── politika (C06) ─────────────────────────────────────────────────────────
//
// `policy` ham nesne (normalize edilir) ya da `normalizePolicy` çıktısı
// (version taşır) olabilir. `readPolicy` ÇAĞRILMAZ: dosya sistemi bu modülün
// dışındadır; çağıran politikayı okur ve nesne olarak verir.
function policyView(input) {
  // Bozuk politika fail-closed'dur: C06 `normalizePolicy` nesne olmayan ham
  // girdiyi "politika yok"a çevirirdi; router bunu sessiz izin saymaz.
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) {
    const broken = outbound.normalizePolicy(null);
    broken.error = 'politika nesnesi olmalı (gelen: ' + (Array.isArray(input) ? 'dizi' : typeof input) + ')';
    return broken;
  }
  if (input && typeof input === 'object' && textOf(input.version)) return input;
  return outbound.normalizePolicy(input);
}

// policyDataClassesOf — router'ın veri sınıfı uzantısı. C06 `data` alanı
// DOSYA glob'larıdır, veri sınıfı değildir; karıştırılmaz. `dataClasses`
// C06 şemasında yoktur (bilinmeyen alan olarak yok sayılır) ve politika
// sürümüne GİRMEZ; belge bu sınırı açıkça yazar.
function policyDataClassesOf(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [];
  return patternsOf(input.dataClasses, input.data_classes);
}

// ── ölçüm (D06) ────────────────────────────────────────────────────────────
//
// `metrics` üç biçimde gelir:
//   · D06 gözlem dizisi (dokuz alan) → `summarize` ile kanonik özete çevrilir,
//   · { observations: [...] } → aynı,
//   · D06 özeti { groups: [...] } → olduğu gibi okunur.
// Kırılım model × görev ailesidir. Bir model birden çok ailede ölçülmüşse ve
// `needs.taskFamily` verilmemişse ölçüm BELİRSİZDİR: aday otomatik seçime
// girmez (ölçüsüz sayılır). Tek aile verilirse süzülür.
function metricsView(input, taskFamily) {
  const view = { source: 'none', error: '', byModel: new Map() };
  if (input == null) return view;

  let groups = null;
  let observations = null;
  if (Array.isArray(input)) {
    observations = input;
    view.source = 'observations';
  } else if (typeof input === 'object') {
    if (Array.isArray(input.observations)) {
      observations = input.observations;
      view.source = 'observations';
    } else if (Array.isArray(input.groups)) {
      groups = input.groups;
      view.source = 'summary';
    } else {
      view.error = 'metrics: gözlem dizisi ya da D06 özeti (groups) bekleniyor';
      return view;
    }
  } else {
    view.error = 'metrics: dizi ya da nesne olmalı';
    return view;
  }

  try {
    if (observations) {
      groups = modelMetrics.summarize(observations, taskFamily ? { family: taskFamily } : {});
    }
  } catch (err) {
    view.error = 'metrics: ' + String((err && err.message) || err);
    return view;
  }

  const wantedFamily = textOf(taskFamily);
  const buckets = new Map();
  for (const group of Array.isArray(groups) ? groups : []) {
    if (!group || typeof group !== 'object') continue;
    const model = textOf(group.model);
    if (!model) continue;
    const family = textOf(group.taskFamily);
    if (wantedFamily && family && family !== wantedFamily) continue;
    if (!buckets.has(model)) buckets.set(model, []);
    buckets.get(model).push(group);
  }
  for (const [model, list] of buckets) {
    if (list.length === 1) {
      const row = metricRowOf(list[0]);
      view.byModel.set(model, row ? { kind: 'row', row } : { kind: 'invalid' });
      continue;
    }
    view.byModel.set(model, {
      kind: 'ambiguous',
      families: list.map((g) => textOf(g.taskFamily)).filter(Boolean).sort(),
    });
  }
  return view;
}

function metricRowOf(group) {
  const n = numberOrNull(group && group.n);
  if (n == null || n < 0 || !Number.isInteger(n)) return null;
  const win = group && group.wilson95 && typeof group.wilson95 === 'object' ? group.wilson95 : null;
  return {
    taskFamily: textOf(group.taskFamily),
    n,
    successRate: numberOrNull(group.successRate),
    wilsonLow: win ? numberOrNull(win.low) : null,
    wilsonHigh: win ? numberOrNull(win.high) : null,
    p95LatencyMs: numberOrNull(group.p95LatencyMs),
    costPerAcceptedUsd: numberOrNull(group.costPerAcceptedUsd),
    costComplete: group.costComplete !== false,
    // D06 sözleşmesi boolean'dır; alan yoksa "ihlal yok" sayılır (ölçüm
    // raporunda `dataClassOk` daima yazılır, yokluğu eski/kısmi kayıttır).
    dataClassOk: group.dataClassOk !== false,
    smallSample: group.smallSample === true || n < SMALL_SAMPLE_MIN,
    warning: textOf(group.warning) || null,
  };
}

function metricFor(view, modelId) {
  const hit = view.byModel.get(modelId);
  if (!hit) return { status: 'missing' };
  if (hit.kind === 'row') return { status: 'ok', row: hit.row };
  if (hit.kind === 'ambiguous') return { status: 'ambiguous', families: hit.families };
  return { status: 'invalid' };
}

// scoreOf — adayın sıralama anahtarı + görünür ölçüm özeti. Ölçüsüz adayın
// `smallSample`ı true'dur: "ölçüm yok" da otomatik seçimi kapatır.
function scoreOf(metric) {
  if (metric.status !== 'ok') {
    return {
      measured: false,
      smallSample: true,
      reason: metric.status === 'ambiguous'
        ? 'ölçüm birden çok görev ailesinde (needs.taskFamily verilmeli): ' + (metric.families || []).join(', ')
        : (metric.status === 'invalid' ? 'ölçüm satırı geçersiz' : 'ölçüm yok'),
    };
  }
  const row = metric.row;
  return {
    measured: true,
    n: row.n,
    successRate: row.successRate,
    wilsonLow: row.wilsonLow,
    wilsonHigh: row.wilsonHigh,
    p95LatencyMs: row.p95LatencyMs,
    costPerAcceptedUsd: row.costPerAcceptedUsd,
    costComplete: row.costComplete,
    dataClassOk: row.dataClassOk,
    smallSample: row.smallSample,
    taskFamily: row.taskFamily,
    warning: row.warning,
  };
}

// Sıralama anahtarı: yüksek Wilson alt sınırı → düşük kabul başına maliyet →
// düşük p95 → model kimliği → sağlayıcı kimliği. Bilinmeyen maliyet/p95
// SONA düşer; "$0" sayılmaz.
function rankKey(candidate) {
  const score = candidate.score || {};
  const measured = score.measured === true;
  return {
    wilson: measured && Number.isFinite(score.wilsonLow) ? score.wilsonLow : -Infinity,
    cost: measured && Number.isFinite(score.costPerAcceptedUsd) ? score.costPerAcceptedUsd : Infinity,
    p95: measured && Number.isFinite(score.p95LatencyMs) ? score.p95LatencyMs : Infinity,
    model: candidate.modelId,
    provider: candidate.providerId,
  };
}

function compareRank(a, b) {
  const ka = rankKey(a);
  const kb = rankKey(b);
  if (ka.wilson !== kb.wilson) return kb.wilson - ka.wilson;
  if (ka.cost !== kb.cost) return ka.cost - kb.cost;
  if (ka.p95 !== kb.p95) return ka.p95 - kb.p95;
  if (ka.model !== kb.model) return ka.model < kb.model ? -1 : 1;
  if (ka.provider !== kb.provider) return ka.provider < kb.provider ? -1 : 1;
  return 0;
}

// ── adaylar ────────────────────────────────────────────────────────────────

function buildCandidates(providers) {
  const out = [];
  const seen = new Set();
  for (const provider of providers) {
    if (!provider || typeof provider !== 'object') continue;
    const providerId = providerIdOf(provider);
    if (!providerId) continue;
    const models = Array.isArray(provider.models) ? provider.models : [];
    for (const model of models) {
      const modelId = modelIdOf(model);
      if (!modelId) continue;
      const key = providerId + '\u0000' + modelId;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        provider,
        providerId,
        model,
        modelId,
        status: 'pending',
        stage: '',
        code: '',
        reason: '',
        capability: null,
        metricStatus: 'missing',
        score: null,
        preMetricStatus: '',
      });
    }
  }
  return out;
}

// ── aşamalar ───────────────────────────────────────────────────────────────

// 1) izin profili + veri sınıfı. Profil reddi maliyet/başarıdan ÖNCE gelir.
function permissionExclusion(candidate, spec, dataClasses, policyDataClasses) {
  const providerValues = [candidate.providerId, providerNameOf(candidate.provider)].filter(Boolean);
  const modelValues = [candidate.modelId, candidate.providerId + '::' + candidate.modelId];

  if (spec.denyProviders.length && matchesAny(spec.denyProviders, providerValues)) {
    return {
      code: 'profile_provider_denied',
      reason: 'profil: ' + spec.id + ' — sağlayıcı dışlandı: ' + candidate.providerId,
    };
  }
  if (spec.allowProviders.length && !matchesAny(spec.allowProviders, providerValues)) {
    return {
      code: 'profile_provider_denied',
      reason: 'profil: ' + spec.id + ' — sağlayıcı izinli listede değil: ' + candidate.providerId,
    };
  }
  if (spec.denyModels.length && matchesAny(spec.denyModels, modelValues)) {
    return {
      code: 'profile_model_denied',
      reason: 'profil: ' + spec.id + ' — model dışlandı: ' + candidate.providerId + '::' + candidate.modelId,
    };
  }
  if (spec.allowModels.length && !matchesAny(spec.allowModels, modelValues)) {
    return {
      code: 'profile_model_denied',
      reason: 'profil: ' + spec.id + ' — model izinli listede değil: ' + candidate.providerId + '::' + candidate.modelId,
    };
  }
  for (const dataClass of dataClasses) {
    if (spec.dataClasses.length && !matchesAny(spec.dataClasses, [dataClass])) {
      return {
        code: 'data_class_not_allowed',
        reason: 'profil: ' + spec.id + ' — veri sınıfı izinli değil: ' + dataClass,
      };
    }
    if (policyDataClasses.length && !matchesAny(policyDataClasses, [dataClass])) {
      return {
        code: 'data_class_not_allowed',
        reason: 'politika — veri sınıfı izinli değil: ' + dataClass,
      };
    }
  }
  return null;
}

function capabilitySummary(check) {
  return {
    kind: check.kind,
    protocol: check.protocol,
    quotaFeed: check.quotaFeed,
    statuses: { ...check.statuses },
    missing: check.missing.slice(),
    unknown: check.unknown.slice(),
    degraded: check.degraded.slice(),
  };
}

// ── sabit model ────────────────────────────────────────────────────────────

function parsePinned(pinnedModel) {
  if (pinnedModel == null) return null;
  if (typeof pinnedModel === 'string') {
    const s = textOf(pinnedModel);
    if (!s) return null;
    const ix = s.indexOf('::');
    if (ix > 0) {
      const provider = textOf(s.slice(0, ix));
      const model = textOf(s.slice(ix + 2));
      if (model) return { provider, model, label: provider + '::' + model };
    }
    return { provider: '', model: s, label: s };
  }
  if (typeof pinnedModel === 'object' && !Array.isArray(pinnedModel)) {
    const model = textOf(pinnedModel.model || pinnedModel.id);
    const provider = textOf(pinnedModel.provider || pinnedModel.providerId);
    if (!model) return null;
    return { provider, model, label: provider ? provider + '::' + model : model };
  }
  return null;
}

function resolvePinned(candidates, pin) {
  const hits = candidates.filter((c) => c.modelId === pin.model
    && (!pin.provider || c.providerId === pin.provider || providerNameOf(c.provider) === pin.provider));
  if (!hits.length) return { status: 'not_found', hits };
  if (hits.length > 1) return { status: 'ambiguous', hits };
  return { status: 'found', candidate: hits[0], hits };
}

// ── çıktı ──────────────────────────────────────────────────────────────────

function eligibleReason(candidate) {
  let reason = 'elemeleri geçti';
  const cap = candidate.capability;
  if (cap && cap.degraded && cap.degraded.length) reason += '; kısmi yetenek: ' + cap.degraded.join(', ');
  if (cap && cap.unknown && cap.unknown.length) reason += '; bestEffort ile bilinmeyen kabul edildi: ' + cap.unknown.join(', ');
  const score = candidate.score;
  if (score) {
    if (score.measured !== true) reason += '; ölçüm yok — otomatik seçim kapalı (' + score.reason + ')';
    else if (score.smallSample) reason += '; küçük örneklem (n=' + score.n + ' < ' + SMALL_SAMPLE_MIN + ') — otomatik seçim kapalı';
    else reason += '; ölçüm n=' + score.n;
  }
  return reason;
}

function candidateOutputs(candidates, pinnedCandidate, eligibleStage = 'ranking') {
  return candidates
    .slice()
    .sort((a, b) => {
      if (a.providerId !== b.providerId) return a.providerId < b.providerId ? -1 : 1;
      if (a.modelId !== b.modelId) return a.modelId < b.modelId ? -1 : 1;
      return 0;
    })
    .map((candidate) => {
      const pinned = candidate === pinnedCandidate;
      const out = {
        provider: candidate.providerId,
        model: candidate.modelId,
        status: candidate.status === 'excluded' ? 'excluded' : 'eligible',
        reason: pinned
          ? 'elemeleri geçti; sabit model tercihi (maliyet/başarı karşılaştırması uygulanmadı)'
          : (candidate.reason || (candidate.status === 'excluded' ? 'elendi' : eligibleReason(candidate))),
        stage: candidate.stage || (candidate.status === 'excluded' ? '' : (pinned ? 'pinned' : eligibleStage)),
      };
      if (candidate.code) out.code = candidate.code;
      if (candidate.capability) out.capability = candidate.capability;
      if (candidate.score) out.score = candidate.score;
      return out;
    });
}

function lastExclusionStage(candidates) {
  let best = '';
  let bestRank = -1;
  for (const candidate of candidates) {
    if (candidate.status !== 'excluded') continue;
    const rank = STAGE_ORDER.indexOf(candidate.stage);
    if (rank > bestRank) {
      bestRank = rank;
      best = candidate.stage;
    }
  }
  return best || 'no_candidate';
}

function makeResult(ok, reason, detail, chosen, candidates, decision) {
  return {
    ok: ok === true,
    reason: reason || '',
    detail: detail || '',
    chosen: chosen || null,
    candidates: Array.isArray(candidates) ? candidates : [],
    decision,
  };
}

function metricsUsedOf(candidates) {
  return candidates
    .filter((candidate) => candidate.score && candidate.score.measured === true)
    .slice()
    .sort((a, b) => {
      if (a.providerId !== b.providerId) return a.providerId < b.providerId ? -1 : 1;
      return a.modelId < b.modelId ? -1 : a.modelId > b.modelId ? 1 : 0;
    })
    .map((candidate) => ({
      provider: candidate.providerId,
      model: candidate.modelId,
      ...candidate.score,
    }));
}

// ── TEK KARAR ──────────────────────────────────────────────────────────────

// choose — aday havuzundan kurala bağlı model seçer.
//
// Girdi: {
//   providers: sağlayıcı kayıtları [{id,name,models:[{id,...}],...}],
//   needs: { caps: ['stream','tools',...], dataClasses?: [...], taskFamily?: '...' },
//   policy: C06 politikası (ham ya da normalize),
//   profile: 'read'|'edit'|'isolated' | {id, allow/denyProviders/Models, dataClasses},
//   metrics: D06 gözlemleri ya da özeti,
//   pinnedModel: 'model' | 'saglayici::model' | {provider,model},
//   bestEffort: boolean
// }
//
// Döner: {
//   ok, reason, detail, chosen: {provider,model}|null,
//   candidates: [{provider, model, status, reason, stage, score?, capability?}],
//   decision: {stage, stages, policyVersion, metricsUsed, profile, caps,
//              dataClasses, taskFamily, pinned, bestEffort, metricsSource,
//              metricsErrors, suggested?, blocking?}
// }
//
// Sessiz geçiş YOKTUR: ret dönerse çağıran başka model denemez; sabit model
// reddedilirse başka aday SEÇİLMEZ.
function choose(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const policy = policyView(src.policy);
  const spec = profileView(src.profile);
  const needs = src.needs && typeof src.needs === 'object' && !Array.isArray(src.needs) ? src.needs : {};
  const caps = compat.normalizeNeed(
    needs.caps != null ? needs.caps
      : needs.capabilities != null ? needs.capabilities
        : needs.need,
  );
  const dataClasses = listOf(needs.dataClasses);
  const taskFamily = textOf(needs.taskFamily);
  const bestEffort = src.bestEffort === true;
  const pin = parsePinned(src.pinnedModel);
  const metricView = metricsView(src.metrics, taskFamily);
  const policyDataClasses = policyDataClassesOf(src.policy);

  const decision = {
    stage: 'input',
    stages: [],
    policyVersion: textOf(policy.version),
    metricsUsed: [],
    profile: spec.id,
    caps,
    dataClasses,
    taskFamily: taskFamily || null,
    pinned: pin ? pin.label : '',
    bestEffort,
    metricsSource: metricView.source,
    metricsErrors: metricView.error ? [metricView.error] : [],
  };

  if (!Array.isArray(src.providers)) {
    return makeResult(false, REASONS.invalid_input, 'providers dizisi gerekli', null, [], decision);
  }

  const candidates = buildCandidates(src.providers);
  if (!candidates.length) {
    return makeResult(false, REASONS.no_candidate, 'aday yok: sağlayıcı/model listesi boş', null, [],
      { ...decision, stage: 'no_candidate' });
  }

  // 1) izin profili + veri sınıfı — MALİYET/BAŞARI GÖRÜLMEDEN.
  for (const candidate of candidates) {
    const exclusion = permissionExclusion(candidate, spec, dataClasses, policyDataClasses);
    if (exclusion) {
      candidate.status = 'excluded';
      candidate.stage = 'permission';
      candidate.code = exclusion.code;
      candidate.reason = exclusion.reason;
    }
  }
  decision.stages.push('permission');

  // 2) yetenek (C12). `none` bestEffort ile bile geçmez; `unknown` yalnız
  // açık bestEffort ile geçer.
  let survivors = candidates.filter((candidate) => candidate.status !== 'excluded');
  if (survivors.length) {
    decision.stages.push('capability');
    for (const candidate of survivors) {
      const check = compat.check({
        provider: candidate.provider,
        model: candidate.model,
        need: caps,
        bestEffort,
      });
      candidate.capability = capabilitySummary(check);
      if (!check.ok) {
        candidate.status = 'excluded';
        candidate.stage = 'capability';
        candidate.code = check.code || 'capability_missing';
        candidate.reason = check.reason || 'gerekli yetenek yok — sessiz geçiş yapılmadı';
      }
    }
  }

  // 3) C06 sağlayıcı allowlist'i. Politika bozuksa fail-closed.
  survivors = candidates.filter((candidate) => candidate.status !== 'excluded');
  if (survivors.length) {
    decision.stages.push('policy');
    for (const candidate of survivors) {
      if (policy.error) {
        candidate.status = 'excluded';
        candidate.stage = 'policy';
        candidate.code = 'policy_invalid';
        candidate.reason = 'proje politikası geçersiz: ' + policy.error;
        continue;
      }
      const report = outbound.evaluate({
        provider: { id: candidate.providerId, name: providerNameOf(candidate.provider) },
        policy,
        now: 0,
      });
      const denial = (Array.isArray(report.denied) ? report.denied : [])
        .find((item) => item && item.kind === 'provider');
      if (!report.ok || denial) {
        candidate.status = 'excluded';
        candidate.stage = 'policy';
        candidate.code = (denial && denial.code) || 'provider_not_allowed';
        candidate.reason = (denial && denial.reason) || 'sağlayıcı proje politikasında izinli değil';
      }
    }
  }

  survivors = candidates.filter((candidate) => candidate.status !== 'excluded');
  for (const candidate of survivors) candidate.preMetricStatus = 'eligible';

  // 4) ölçüm (D06) + veri sınıfı uygunluğu. Ölçüm burada YALNIZ sıralama ve
  // küçük örneklem kapısı içindir; sabit model bunları kullanmaz.
  const ranked = [];
  for (const candidate of survivors) {
    const metric = metricFor(metricView, candidate.modelId);
    candidate.metricStatus = metric.status;
    candidate.score = scoreOf(metric);
    if (metric.status === 'ok' && metric.row.dataClassOk === false) {
      candidate.status = 'excluded';
      candidate.stage = 'ranking';
      candidate.code = 'data_class_unfit';
      candidate.reason = 'veri sınıfı uygun değil (dataClassOk=false, aile: '
        + (metric.row.taskFamily || '?') + ') — otomatik seçime girmez';
      continue;
    }
    candidate.status = 'eligible';
    candidate.reason = eligibleReason(candidate);
    ranked.push(candidate);
  }

  // SABİT MODEL: izin/yetenek/politika geçtiyse kazanır; sıralama ve küçük
  // örneklem kapısı UYGULANMAZ.
  if (pin) {
    const match = resolvePinned(candidates, pin);
    if (match.status === 'not_found') {
      return makeResult(false, REASONS.pinned_not_found,
        'sabit model bulunamadı: ' + pin.label + ' (sessizce başka model seçilmedi)',
        null, candidateOutputs(candidates, null, 'policy'), { ...decision, stage: 'pinned' });
    }
    if (match.status === 'ambiguous') {
      return makeResult(false, REASONS.pinned_ambiguous,
        'sabit model birden çok sağlayıcıda: ' + pin.label + ' — sağlayıcı belirtilmeli (sessiz seçim yok)',
        null, candidateOutputs(candidates, null, 'policy'), { ...decision, stage: 'pinned' });
    }
    const pinned = match.candidate;
    if (pinned.preMetricStatus !== 'eligible') {
      const capabilityMiss = pinned.stage === 'capability';
      return makeResult(
        false,
        capabilityMiss ? REASONS.pinned_capability_missing : REASONS.pinned_not_allowed,
        'sabit model ' + pin.label + ' izin verilmedi — ' + pinned.reason + ' (başka modele geçilmedi)',
        null,
        candidateOutputs(candidates, null, 'policy'),
        { ...decision, stage: pinned.stage || 'pinned' },
      );
    }
    pinned.status = 'eligible';
    pinned.stage = 'pinned';
    pinned.code = '';
    pinned.reason = 'elemeleri geçti; sabit model tercihi (maliyet/başarı karşılaştırması uygulanmadı)';
    decision.metricsUsed = metricsUsedOf(candidates);
    return makeResult(true, '', '', { provider: pinned.providerId, model: pinned.modelId },
      candidateOutputs(candidates, pinned, 'policy'), { ...decision, stage: 'pinned' });
  }

  // 5) seçim / küçük örneklem / aday yok.
  if (!ranked.length) {
    return makeResult(false, REASONS.no_candidate,
      'seçilebilir aday yok — her adayın gerekçesi candidates listesinde',
      null, candidateOutputs(candidates, null),
      { ...decision, stage: lastExclusionStage(candidates) });
  }

  decision.stages.push('ranking');
  ranked.sort(compareRank);
  decision.metricsUsed = metricsUsedOf(candidates);

  const blocking = ranked.filter((candidate) => !candidate.score
    || candidate.score.measured !== true
    || candidate.score.smallSample === true);
  decision.stages.push('small_sample');
  if (blocking.length) {
    const suggestion = ranked[0];
    const parts = blocking.map((candidate) => {
      const score = candidate.score || {};
      if (score.measured !== true) return candidate.providerId + '::' + candidate.modelId + ': ' + (score.reason || 'ölçüm yok');
      return candidate.providerId + '::' + candidate.modelId + ': n=' + score.n + ' < ' + SMALL_SAMPLE_MIN
        + (score.warning ? ' — ' + score.warning : '');
    });
    decision.suggested = { provider: suggestion.providerId, model: suggestion.modelId };
    decision.blocking = blocking.map((candidate) => ({
      provider: candidate.providerId,
      model: candidate.modelId,
      n: candidate.score && candidate.score.measured === true ? candidate.score.n : 0,
      reason: candidate.score && candidate.score.measured === true
        ? (candidate.score.warning || 'n=' + candidate.score.n + ' < ' + SMALL_SAMPLE_MIN)
        : (candidate.score && candidate.score.reason) || 'ölçüm yok',
    }));
    return makeResult(false, REASONS.small_sample,
      'otomatik seçim kapalı — ' + parts.join('; ')
        + '; öneri: ' + suggestion.providerId + '::' + suggestion.modelId,
      null, candidateOutputs(candidates, null, 'small_sample'), { ...decision, stage: 'small_sample' });
  }

  const chosen = ranked[0];
  return makeResult(true, '', '', { provider: chosen.providerId, model: chosen.modelId },
    candidateOutputs(candidates, null), { ...decision, stage: 'ranking' });
}

module.exports = {
  PIPELINE,
  STAGE_ORDER,
  REASONS,
  SMALL_SAMPLE_MIN,
  choose,
  // saf yardımcılar (kapı/CLI aynı kuralı sınar; ikinci kopya yok)
  profileView,
  policyView,
  metricsView,
  parsePinned,
  compareRank,
};
