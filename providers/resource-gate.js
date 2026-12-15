// reMona — KAYNAK KAPISI (D03).
//
// SORUN: paralel iş grafiği (D01) bağımsız dalları koşar, D02 yazma
// çakışmasını serileştirir; fakat CPU, bellek, çağrı ve para tavanı dolduğunda
// yeni düğümler yine başlıyordu. Bu modül "şimdi yeni bir iş kabul edilir mi?"
// sorusunu TEK yerde yanıtlar.
//
// SÖZLEŞME (saf, saat enjekte edilebilir, yan etkisiz karar):
//
//   const gate = createGate({
//     config: { maxParallel, maxMemoryMb, maxCallsPerWindow, windowMs, maxUsd },
//     probes: { now, memMb, remainingUsd },
//   });
//   gate.admit({ active, callsInWindow, rootRunId })
//     → { ok:true,  reason:null,     value:null, limit:null }
//     → { ok:false, reason:'parallel'|'memory'|'calls'|'budget', value, limit }
//   gate.noteCall()          // pencereye bir çağrı yaz (zaman damgalı)
//   gate.release()           // admit ile alınan İÇ slotu bırak (sayaç tabanı)
//   gate.msUntilWindowRoll() // çağrı penceresi ne zaman kayar (ms)
//   gate.snapshot()          // tanılama kopyası
//
// KURALLAR (sıra deterministiktir: parallel → memory → calls → budget):
//   · parallel: `active >= maxParallel` (aktif iş sayısı tavana ulaştı).
//     `active` çağırandan gelir (koşucu uçuştaki düğüm sayısını verir); yoksa
//     kapının kendi sayacı kullanılır ve `admit` onu bir artırır. Bu durumda
//     iş bitince `release()` çağrılmalıdır.
//   · memory: RSS/heap ölçümü (varsayılan `process.memoryUsage().rss`)
//     `maxMemoryMb` sınırını AŞARSA (eşitlik engellemez).
//   · calls: son `windowMs` içindeki çağrı sayısı `maxCallsPerWindow`a
//     ulaştıysa. Sayaç `noteCall()` zaman damgalarından süzülür; eski kayıtlar
//     düşer, pencere kayınca iş yeniden kabul edilir.
//   · budget: `remainingUsd(rootRunId)` ≤ 0 ise. Varsayılan ölçüm B03
//     `spend-ledger.remaining`dir ve TEMBEL yüklenir. Defter yoksa / kalan
//     bilinmiyorsa engelleme YOKTUR ("bilinmiyor" ile "sıfır" karışmaz).
//     `maxUsd` kapının ilân ettiği tavandır ve ret kaydında `limit` olarak
//     raporlanır; harcamayı bu modül izlemez.
//
// SINIR (dürüst): kapı kararı SENKRON ve saf bir kontroldür; kaynak ayırmaz,
// süreç/alt ajan doğurmaz, ağ veya Electron kullanmaz. Bellek ölçümü anlık
// bir göstergedir (OS baskısı, heap parçalanması ayrıca izlenmez). Çağrı
// sayacı SÜREÇ İÇİdir; yeniden başlatmada sıfırlanır. Para tavanı B03
// defterinin kalanıdır; bu modül kendi para defterini tutmaz.
'use strict';

const DEFAULT_WINDOW_MS = 60000;
const MAX_CALL_RECORDS = 4096;
const EPS = 1e-9;

function positiveNumber(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function positiveInteger(value) {
  const n = positiveNumber(value);
  return n == null ? null : Math.floor(n);
}

function normalizeConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const windowMs = positiveNumber(src.windowMs);
  return Object.freeze({
    // 0 ya da geçersiz değer "kapalı" demektir; sessizce 1'e kırpılmaz.
    maxParallel: positiveInteger(src.maxParallel),
    maxMemoryMb: positiveNumber(src.maxMemoryMb),
    maxCallsPerWindow: positiveInteger(src.maxCallsPerWindow),
    windowMs: windowMs == null ? DEFAULT_WINDOW_MS : windowMs,
    maxUsd: positiveNumber(src.maxUsd),
  });
}

// safeNumber — enjekte edilen ölçüm fırlatırsa ya da sayı olmayan değer
// döndürürse `null` (bilinmiyor). "Bilinmiyor" engelleme NEDENİ DEĞİLDİR.
function safeNumber(fn, ...args) {
  if (typeof fn !== 'function') return null;
  try {
    const raw = fn(...args);
    // `Number(null) === 0` tuzağı: bilinmeyen ölçüm sıfır sayılmamalı.
    if (raw == null || raw === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

// Varsayılan bellek ölçümü: süreç RSS (MB). process.memoryUsage yoksa null.
function defaultMemMb() {
  try {
    return process.memoryUsage().rss / (1024 * 1024);
  } catch {
    return null;
  }
}

// Varsayılan para ölçümü: B03 defteri. Tembel require — modül yüklenirken
// döngü kurulmaz ve defter kullanılmıyorsa yük de doğmaz.
function defaultRemainingUsd(rootRunId) {
  const key = String(rootRunId == null ? '' : rootRunId).trim();
  if (!key) return null;
  try {
    const ledger = require('./spend-ledger');
    return safeNumber(() => ledger.remaining(key));
  } catch {
    return null;
  }
}

function createGate(options) {
  const src = options && typeof options === 'object' ? options : {};
  // İki biçim de kabul edilir: createGate({config, probes}) ve
  // createGate({maxParallel, probes}). Üst düzey probe fonksiyonları probes
  // nesnesiyle birleşir; açık `config` alanı varsa yapılandırma odur.
  const inlineProbes = {};
  for (const name of ['now', 'memMb', 'remainingUsd']) {
    if (typeof src[name] === 'function') inlineProbes[name] = src[name];
  }
  const probes = src.probes && typeof src.probes === 'object' ? src.probes : {};
  const configSource = src.config && typeof src.config === 'object' ? src.config : src;
  const config = normalizeConfig(configSource);
  const now = typeof probes.now === 'function'
    ? probes.now
    : (typeof inlineProbes.now === 'function' ? inlineProbes.now : Date.now);
  const memMb = typeof probes.memMb === 'function'
    ? probes.memMb
    : (typeof inlineProbes.memMb === 'function' ? inlineProbes.memMb : defaultMemMb);
  const remainingUsd = typeof probes.remainingUsd === 'function'
    ? probes.remainingUsd
    : (typeof inlineProbes.remainingUsd === 'function'
      ? inlineProbes.remainingUsd
      : defaultRemainingUsd);

  const calls = []; // pencere içindeki çağrı zaman damgaları (monoton olmayabilir)
  let active = 0;   // yalnız çağıran `active` vermediğinde kullanılan iç sayaç
  let last = null;

  function clockNow() {
    const value = safeNumber(now);
    // Saat enjekte edildiyse gerçek saate DÜŞÜLMEZ: geçersiz ölçüm 0 sayılır,
    // böylece karar deterministiktir.
    return value == null ? 0 : value;
  }

  function prune(at) {
    if (!calls.length) return;
    const cutoff = at - config.windowMs;
    const kept = calls.filter((stamp) => stamp > cutoff);
    calls.length = 0;
    for (const stamp of kept) calls.push(stamp);
    if (calls.length > MAX_CALL_RECORDS) {
      calls.splice(0, calls.length - MAX_CALL_RECORDS);
    }
  }

  function windowCount(at) {
    prune(at);
    return calls.length;
  }

  function budgetRefusal(rootRunId) {
    const remaining = safeNumber(remainingUsd, rootRunId);
    if (remaining == null) return null; // defter yok / bilinmiyor → engelleme yok
    if (remaining <= EPS) {
      return { ok: false, reason: 'budget', value: remaining, limit: config.maxUsd };
    }
    return null;
  }

  // admit — TEK karar noktası. Ret sırası sabittir; aynı girdi + aynı probe
  // değerleri her zaman aynı kaydı üretir (yan etki: yalnız iç slot sayacı).
  function admit(input) {
    const req = input && typeof input === 'object' ? input : {};
    const at = clockNow();
    const activeIn = Number(req.active);
    const hasActive = Number.isFinite(activeIn) && activeIn >= 0;
    const measuredActive = hasActive ? Math.floor(activeIn) : active;
    let decision;

    if (config.maxParallel != null && measuredActive >= config.maxParallel) {
      decision = { ok: false, reason: 'parallel', value: measuredActive, limit: config.maxParallel };
    } else {
      const mem = config.maxMemoryMb == null ? null : safeNumber(memMb);
      if (config.maxMemoryMb != null && mem != null && mem > config.maxMemoryMb) {
        decision = { ok: false, reason: 'memory', value: mem, limit: config.maxMemoryMb };
      } else {
        const callsIn = Number(req.callsInWindow);
        const callCount = Number.isFinite(callsIn) && callsIn >= 0
          ? Math.floor(callsIn)
          : windowCount(at);
        if (config.maxCallsPerWindow != null && callCount >= config.maxCallsPerWindow) {
          decision = { ok: false, reason: 'calls', value: callCount, limit: config.maxCallsPerWindow };
        } else {
          decision = budgetRefusal(req.rootRunId)
            || { ok: true, reason: null, value: null, limit: null };
        }
      }
    }

    last = { at, ...decision };
    if (decision.ok && !hasActive) active += 1;
    return { ...decision };
  }

  // noteCall — pencereye bir çağrı yazar. Dönüş: pencerede görünen çağrı
  // sayısı (tavan karşılaştırmasıyla aynı ölçü).
  function noteCall(at) {
    const value = at == null || at === '' || !Number.isFinite(Number(at))
      ? clockNow()
      : Number(at);
    calls.push(value);
    prune(value);
    if (calls.length > MAX_CALL_RECORDS) {
      calls.splice(0, calls.length - MAX_CALL_RECORDS);
    }
    return calls.length;
  }

  // release — `admit` çağıran `active` VERMEDİYSE alınan iç slotu bırakır.
  // Koşucu aktif sayıyı kendisi verdiği için `release` çağırmaz; bağımsız
  // kullanımda admit/release eşleşir. Slot zaten boşsa negatife düşmez.
  function release() {
    if (active > 0) active -= 1;
    const at = clockNow();
    prune(at);
    return { active, calls: calls.length, windowMs: config.windowMs };
  }

  // msUntilWindowRoll — çağrı tavanı doluyken en eski kaydın pencereden
  // çıkmasına kalan süre. Tavan yoksa / kayıt yoksa 0.
  function msUntilWindowRoll() {
    if (config.maxCallsPerWindow == null || !calls.length) return 0;
    const at = clockNow();
    prune(at);
    if (!calls.length) return 0;
    let oldest = calls[0];
    for (const stamp of calls) if (stamp < oldest) oldest = stamp;
    return Math.max(0, oldest + config.windowMs - at);
  }

  function snapshot() {
    const at = clockNow();
    prune(at);
    return {
      config: { ...config },
      active,
      calls: calls.slice(),
      callsInWindow: calls.length,
      last: last ? { ...last } : null,
      now: at,
    };
  }

  return {
    config,
    admit,
    noteCall,
    release,
    msUntilWindowRoll,
    snapshot,
  };
}

module.exports = {
  DEFAULT_WINDOW_MS,
  createGate,
  normalizeConfig,
  defaultMemMb,
  defaultRemainingUsd,
};
