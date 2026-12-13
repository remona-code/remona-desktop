'use strict';
// reMona — bellek örnekleme kapısı.
//
// Eşik sabitleri:
//   heapDeltaRatio   0.05   (heapUsedKb %5'ten fazla oynarsa "değişti")
//   nativeDeltaRatio 0.10   (rssKb / externalKb %10)
//   heartbeatMs      300000 (5 dakikada bir, değişim olmasa da tek satır)
//
// Saniyede bir okur, ama günlüğe YALNIZ anlamlı değişimde ya da kalp atışında yazar.
// Örnek satır biçimi:
//   [memory] role=main reason=changed rssKb=… heapUsedKb=… counters.x=…

const HEAP_DELTA_RATIO = 0.05;
const NATIVE_DELTA_RATIO = 0.1;
const HEARTBEAT_MS = 300000;
// En kısa yazma aralığı 60 sn; daha sık okumak günlüğü şişirir.
const MIN_SAMPLE_MS = 60000;
const SAMPLE_FIELDS = ['rssKb', 'heapUsedKb', 'heapTotalKb', 'externalKb', 'arrayBuffersKb'];

// countersDiffer — sayaç nesnelerinde TEK bir fark yeter ("değişti").
// Anahtar birleşimi üzerinden yürür: bir sayaç kaybolduysa da farktır.
function countersDiffer(a, b) {
  const left = (a && typeof a === 'object') ? a : {};
  const right = (b && typeof b === 'object') ? b : {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const k of keys) if (left[k] !== right[k]) return true;
  return false;
}

// exceedsRatio — iki değer de sayıysa ve fark, ÖNCEKİ değerin oranını aşıyorsa
// true. Taban `Math.max(prev, 1)`: sıfıra yakın değerlerde oransal eşik
// patlamasın (0 → 1 geçişi "%sonsuz" olurdu).
function exceedsRatio(cur, prev, ratio) {
  if (typeof cur !== 'number' || typeof prev !== 'number') return false;
  return Math.abs(cur - prev) > Math.max(prev, 1) * ratio;
}

function bytesToKb(bytes) {
  return Math.round(Number(bytes) / 1024);
}

// sampleFromUsage — `process.memoryUsage()` → örnek alanları.
function sampleFromUsage(usage) {
  const u = (usage && typeof usage === 'object') ? usage : {};
  const out = {};
  if (typeof u.rss === 'number') out.rssKb = bytesToKb(u.rss);
  if (typeof u.heapUsed === 'number') out.heapUsedKb = bytesToKb(u.heapUsed);
  if (typeof u.heapTotal === 'number') out.heapTotalKb = bytesToKb(u.heapTotal);
  if (typeof u.external === 'number') out.externalKb = bytesToKb(u.external);
  if (typeof u.arrayBuffers === 'number') out.arrayBuffersKb = bytesToKb(u.arrayBuffers);
  return out;
}

// createMemorySampleWriteGate — her örnekte "yazmalı mıyım?" kararı.
// Döner: 'first' | 'changed' | 'heartbeat' | null (yazma).
// Durum YALNIZ yazma kararı verildiğinde güncellenir: aksi hâlde yavaş ama
// sürekli büyüme her örnekte eşiği aşar ve günlük dolar.
function createMemorySampleWriteGate(opts = {}) {
  const heapDelta = typeof opts.heapDeltaRatio === 'number' ? opts.heapDeltaRatio : HEAP_DELTA_RATIO;
  const nativeDelta = typeof opts.nativeDeltaRatio === 'number' ? opts.nativeDeltaRatio : NATIVE_DELTA_RATIO;
  const heartbeat = typeof opts.heartbeatMs === 'number' ? opts.heartbeatMs : HEARTBEAT_MS;
  let last = null;
  let lastAt = 0;

  return {
    evaluate(sample, now) {
      const s = (sample && typeof sample === 'object') ? sample : {};
      const t = Number.isFinite(now) ? Number(now) : 0;
      let reason = null;
      if (!last) {
        reason = 'first';
      } else if (
        exceedsRatio(s.heapUsedKb, last.heapUsedKb, heapDelta)
        || exceedsRatio(s.rssKb, last.rssKb, nativeDelta)
        || exceedsRatio(s.externalKb, last.externalKb, nativeDelta)
        || countersDiffer(s.counters, last.counters)
      ) {
        reason = 'changed';
      } else if (t - lastAt >= heartbeat) {
        reason = 'heartbeat';
      }
      if (reason) {
        last = { ...s, counters: { ...(s.counters || {}) } };
        lastAt = t;
      }
      return reason;
    },
    // Test ve teşhis için: son yazılan örnek.
    peek() { return last ? { ...last } : null; },
    reset() { last = null; lastAt = 0; },
  };
}

// formatMemorySampleLine — günlük satırı. Sayaçlar SIRALI yazılır: aynı
// değerler iki farklı sırada gelirse `diff` gürültüsü çıkar.
function formatMemorySampleLine(sample, reason, role = 'main') {
  const s = (sample && typeof sample === 'object') ? sample : {};
  const parts = ['[memory]', `role=${role}`, `reason=${reason}`];
  for (const f of SAMPLE_FIELDS) {
    const v = s[f];
    if (typeof v === 'number' && Number.isFinite(v)) parts.push(`${f}=${Math.round(v)}`);
  }
  const counters = (s.counters && typeof s.counters === 'object') ? s.counters : {};
  for (const k of Object.keys(counters).sort()) {
    const v = counters[k];
    if (typeof v === 'number' && Number.isFinite(v)) parts.push(`${k}=${Math.round(v)}`);
  }
  return parts.join(' ');
}

// start — örnekleyiciyi başlatır.
//
// opts: { log(satır), intervalMs (>= 60000'e kırpılır), counters() → nesne,
//         usage() → process.memoryUsage(), now() → Date.now(), gate }
// Döner: { stop(), tick(), gate }
// `tick()` dışa açıktır: kapı testleri ve elle teşhis aynı yolu kullanır.
function start(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const usage = typeof opts.usage === 'function' ? opts.usage : () => process.memoryUsage();
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const counters = typeof opts.counters === 'function' ? opts.counters : () => ({});
  const gate = opts.gate || createMemorySampleWriteGate(opts.gateOptions || {});
  const intervalMs = Math.max(MIN_SAMPLE_MS, Number(opts.intervalMs) || MIN_SAMPLE_MS);

  function tick() {
    let sample;
    try {
      sample = sampleFromUsage(usage());
      sample.counters = counters() || {};
    } catch {
      return null;
    }
    const reason = gate.evaluate(sample, now());
    if (reason) {
      try { log(formatMemorySampleLine(sample, reason)); } catch { /* günlük hatası ölçümü durdurmaz */ }
    }
    return reason;
  }

  const timer = setInterval(tick, intervalMs);
  // Ölçüm uygulamayı AÇIK TUTMASIN: kapanmayı bekleyen bir interval, uygulama
  // çıkışını geciktiren sızıntıdır.
  if (timer && typeof timer.unref === 'function') timer.unref();

  return {
    stop() { try { clearInterval(timer); } catch { /* yok */ } },
    tick,
    gate,
  };
}

module.exports = {
  HEAP_DELTA_RATIO,
  NATIVE_DELTA_RATIO,
  HEARTBEAT_MS,
  MIN_SAMPLE_MS,
  SAMPLE_FIELDS,
  countersDiffer,
  exceedsRatio,
  bytesToKb,
  sampleFromUsage,
  createMemorySampleWriteGate,
  formatMemorySampleLine,
  start,
};
