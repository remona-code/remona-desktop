// reMona — MODEL SEÇİMİ İÇİN ÖLÇÜM (D06; saf katman, BAĞIMLILIKSIZ).
//
// Plan §11 D06: "Her görev türü ve modelde başarı, p95 gecikme, veri uygunluğu
// ve toplam maliyet kaydolur. Küçük örneklem uyarılır."
// Plan §05 "Maliyet ve model seçimi" 2–4:
//   · benzer işlerde DOĞRULANMIŞ kabul oranı, p95 gecikme ve kabul edilen
//     görev başına maliyet kullanılır; yetersiz örnekte yalnız öneri sunulur,
//     otomatik seçim kapanır; aynı görev sınıfında 30 BAĞIMSIZ örnek eşiktir,
//   · fiyatı olmayan model "$0" diye raporlanmaz.
//
// NE YAPAR: bir gözlem kaydı sözleşmesi, doğrulama, (model × görev ailesi)
// kırılımında toplama, Wilson %95 aralığı, nearest-rank p95, kabul edilen
// görev başına maliyet, küçük örneklem uyarısı ve kanonik JSONL okuma/yazma.
//
// NE YAPMAZ: yönlendirme (D07) BURADA YAPILMAZ. Bu modül yalnız ölçümü
// biriktirir ve okur; aday sıralama/filtreleme D07'nin işidir. Canlı model,
// ağ, saat, rastgelelik ve dosya sistemi YOKTUR. `fs` çağırandan enjekte
// edilir; aynı girdi aynı baytları verir (deterministik).
//
// GÖZLEM (tam dokuz alan; fazlası yok sayılır):
//   model      — model kimliği (sağlayıcı model kaydındaki `id`)
//   provider   — sağlayıcı kimliği (aynı model iki sağlayıcıda olabilir)
//   taskFamily — C03/plan §06 görev ailesi
//   success    — puanlayıcı kararı "accepted" ise true (tek başarı tanımı)
//   latencyMs  — koşunun `done.duration_ms` değeri (uydurulmaz)
//   costUsd    — C05 maliyet metasındaki USD; fiyatsızda null (0 DEĞİL)
//   priced     — maliyet fiyatlı mı? (C05 `cost.priced === true`)
//   dataClassOk— C06 dışa aktarım politikasına uygunluk (aşağıya bakın)
//   sampleId   — bağımsız örnek kimliği; defterde TEKİL (tekrar sayılmaz)
//
// İSTATİSTİK TANIMLARI (küçük örneklemde bile görünür, abartılmaz):
//   başarı oranı      = accepted / n
//   Wilson %95        = z = 1.96 (standart normal, iki yönlü). p = k/n:
//                       (p + z²/2n ± z·√((p(1−p) + z²/4n)/n)) / (1 + z²/n)
//                       n = 0 → null. Sınırlar [0,1]'e kırpılır.
//   p95 gecikme       = nearest-rank: sıralı gecikmelerde sıra ⌈0.95·n⌉.
//                       n = 0 → null. Başarısız koşuların gecikmesi de girer.
//   toplam maliyet    = FİYATLI gözlemlerin USD toplamı (başarısız denemeler
//                       dahil). Fiyatsız çağrı toplama KATILMAZ, n'de ve
//                       `unpricedCount`ta SAYILIR; `costComplete` false olur.
//   kabul başına maliyet = toplam fiyatlı maliyet / (başarılı ∧ fiyatlı) sayısı.
//                       Payda yalnız fiyatlı başarıdır: fiyatsız bir başarı
//                       maliyeti bilinmediği için ortalamayı SEYRELTMEZ.
//                       Fiyatlı başarı yoksa null.
//   küçük örneklem    = n < 30. Uyarı metni BİREBİR:
//                       "küçük örneklem: <model> × <aile>: n=<n> < 30; otomatik seçim kapalı"
//                       Eşik 30: plan §05 madde 2 ("30 bağımsız örnek").
//   veri uygunluğu    = gruptaki TÜM gözlemler `dataClassOk` ise true;
//                       ayrıca `dataClassOkRate` = uygun / n.
//
// `dataClassOk` KAYNAĞI: C06 dışa aktarım raporu (providers/outbound.js
// `evaluate` sonucu ya da `reportFromEvents` çıktısı) ya da olay dizisi.
//   · rapor yok / politika yok / politika var ama veri sınıfı ihlali yok → true,
//   · `policyError` (bozuk politika; fail-closed), `refused > 0`, `ok === false`,
//     ya da `denied` içinde veri sınıfı kodu (data_not_allowed, secret_name,
//     outside_workspace, policy_invalid) → false.
//   Sağlayıcı/eklenti izin reddi tek başına veri sınıfı ihlali DEĞİLDİR.
//
// SINIR (dürüst): bu modül pilot verisini ÜRETMEZ. C13 eşlenik pilotu insan
// emeğidir ve bugün yoktur; çevrimdışı kanıt sentetik fikstür + C03 korpus
// derecelendirmesidir. (model × aile) anahtarı sağlayıcıyı BİRLEŞTİRİR;
// `providers` alanı hangi sağlayıcıların katıldığını görünür kılar.
'use strict';

const SCHEMA_VERSION = 1;
// Plan §05 madde 2: aynı görev sınıfında 30 bağımsız örnek asgari aday eşiği.
const SMALL_SAMPLE_MIN = 30;
// İki yönlü %95 standart normal çarpanı. Sabittir: aynı n aynı aralığı verir.
const WILSON_Z = 1.96;
const P95_Q = 0.95;

const OBSERVATION_FIELDS = Object.freeze([
  'model', 'provider', 'taskFamily', 'success', 'latencyMs',
  'costUsd', 'priced', 'dataClassOk', 'sampleId',
]);

// Veri sınıfını ilgilendiren C06 dışa aktarım kodları.
const DATA_CLASS_CODES = Object.freeze([
  'data_not_allowed', 'secret_name', 'outside_workspace', 'policy_invalid',
]);

class ModelMetricsError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.name = 'ModelMetricsError';
    this.code = code;
    if (extra && typeof extra === 'object') Object.assign(this, extra);
  }
}

// ── doğrulama ───────────────────────────────────────────────────────────────

function textOf(v, field) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new ModelMetricsError('E_FIELD', `${field}: boş olmayan metin olmalı`);
  return s;
}

function numberOf(v, field, min) {
  // null/boş/boolean SAYI DEĞİLDİR: Number(null) = 0 tuzağına düşmeyiz.
  if (v == null || v === '' || typeof v === 'boolean' || Array.isArray(v)) {
    throw new ModelMetricsError('E_FIELD', `${field}: sonlu ve ≥ ${min} sayı olmalı (gelen: ${String(v)})`);
  }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) {
    throw new ModelMetricsError('E_FIELD', `${field}: sonlu ve ≥ ${min} sayı olmalı (gelen: ${String(v)})`);
  }
  return n;
}

// normalizeObservation — dokuz alanı doğrular ve kanonik kopya döndürür.
// Fazla alanlar taşınmaz; fiyatsız gözlemde sayısal `costUsd` REDDEDİLİR
// (C05: fiyatsız çağrı "$0" değildir, bilinmeyendir).
function normalizeObservation(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ModelMetricsError('E_OBS', 'gözlem bir nesne olmalı');
  }
  const model = textOf(raw.model, 'model');
  const provider = textOf(raw.provider, 'provider');
  const taskFamily = textOf(raw.taskFamily, 'taskFamily');
  if (typeof raw.success !== 'boolean') {
    throw new ModelMetricsError('E_FIELD', 'success: boolean olmalı');
  }
  const latencyMs = numberOf(raw.latencyMs, 'latencyMs', 0);
  if (typeof raw.priced !== 'boolean') {
    throw new ModelMetricsError('E_COST', 'priced: boolean olmalı');
  }
  let costUsd = null;
  if (raw.priced === true) {
    costUsd = numberOf(raw.costUsd, 'costUsd', 0);
  } else if (raw.costUsd != null) {
    throw new ModelMetricsError('E_COST', 'fiyatsız gözlemde costUsd null olmalı (fiyatsız "$0" sayılmaz)');
  }
  if (typeof raw.dataClassOk !== 'boolean') {
    throw new ModelMetricsError('E_FIELD', 'dataClassOk: boolean olmalı');
  }
  const sampleId = textOf(raw.sampleId, 'sampleId');
  return {
    model,
    provider,
    taskFamily,
    success: raw.success,
    latencyMs,
    costUsd,
    priced: raw.priced,
    dataClassOk: raw.dataClassOk,
    sampleId,
  };
}

// ── istatistik ──────────────────────────────────────────────────────────────

function clamp01(v) {
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

// wilson95 — Wilson skor aralığı (iki yönlü %95, z = 1.96). n = 0 → null.
function wilson95(accepted, n) {
  const k = Number(accepted);
  const total = Number(n);
  if (!Number.isInteger(total) || total <= 0 || !Number.isFinite(k) || k < 0 || k > total) return null;
  const p = k / total;
  const z = WILSON_Z;
  const z2 = z * z;
  const den = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / den;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / den;
  return { low: clamp01(center - half), high: clamp01(center + half) };
}

// nearestRankP95 — nearest-rank yüzdelik: sıra ⌈0.95·n⌉ (1 tabanlı).
// Değerler sıralanır; girdi sırası sonucu değiştirmez. n = 0 → null.
function nearestRankP95(values) {
  const xs = (Array.isArray(values) ? values : [])
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (!xs.length) return null;
  const rank = Math.max(1, Math.ceil(P95_Q * xs.length));
  return xs[Math.min(rank, xs.length) - 1];
}

function roundTo(v, digits) {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  const x = Math.round(v * f) / f;
  return Object.is(x, -0) ? 0 : x;
}

const roundRate = (v) => roundTo(v, 6);
const roundMs = (v) => roundTo(v, 3);
const roundUsd = (v) => roundTo(v, 9);

// compareObservations — bayt-düzeyinde kararlı sıra: model, aile, örnek kimliği.
// Toplama bu sırayla yapılır; böylece aynı küme farklı giriş sırasıyla da aynı
// özeti verir (kayan nokta toplamı sıraya duyarlı olmasın).
function compareObservations(a, b) {
  const keys = ['model', 'taskFamily', 'sampleId', 'provider'];
  for (const k of keys) {
    if (a[k] < b[k]) return -1;
    if (a[k] > b[k]) return 1;
  }
  return 0;
}

function statsOf(records) {
  const n = records.length;
  let accepted = 0;
  let costSum = 0;
  let pricedCount = 0;
  let unpricedCount = 0;
  let acceptedPriced = 0;
  let dataOk = 0;
  const latencies = [];
  for (const r of records) {
    if (r.success) accepted += 1;
    latencies.push(r.latencyMs);
    if (r.priced) {
      pricedCount += 1;
      costSum += r.costUsd;
      if (r.success) acceptedPriced += 1;
    } else {
      unpricedCount += 1;
    }
    if (r.dataClassOk) dataOk += 1;
  }
  return {
    n,
    accepted,
    failed: n - accepted,
    successRate: n ? roundRate(accepted / n) : null,
    wilson95: (() => {
      const w = wilson95(accepted, n);
      return w ? { low: roundRate(w.low), high: roundRate(w.high) } : null;
    })(),
    p95LatencyMs: roundMs(nearestRankP95(latencies)),
    totalCostUsd: roundUsd(costSum),
    pricedCount,
    unpricedCount,
    costComplete: unpricedCount === 0,
    costPerAcceptedUsd: acceptedPriced ? roundUsd(costSum / acceptedPriced) : null,
    dataClassOk: n > 0 && dataOk === n,
    dataClassOkRate: n ? roundRate(dataOk / n) : null,
  };
}

function warningOf(model, taskFamily, n) {
  if (n >= SMALL_SAMPLE_MIN) return null;
  return `küçük örneklem: ${model} × ${taskFamily}: n=${n} < ${SMALL_SAMPLE_MIN}; otomatik seçim kapalı`;
}

// summarize — (model × taskFamily) kırılımında deterministik özet.
// opts.model / opts.family: isteğe bağlı eşitlik süzgeci. Süzgeç toplamlara da
// uygulanır. Gruplar model, sonra aile kod noktası sırasıyla gelir.
function summarize(observations, opts = {}) {
  const list = Array.isArray(observations) ? observations : [];
  const filterModel = opts.model == null ? '' : textOf(opts.model, 'model');
  const filterFamily = opts.family == null ? '' : textOf(opts.family, 'family');

  const selected = list
    .map(normalizeObservation)
    .filter((o) => (!filterModel || o.model === filterModel) && (!filterFamily || o.taskFamily === filterFamily))
    .sort(compareObservations);

  const buckets = new Map();
  for (const o of selected) {
    const key = o.model + '\u0000' + o.taskFamily;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { model: o.model, taskFamily: o.taskFamily, providers: new Set(), records: [] };
      buckets.set(key, bucket);
    }
    bucket.providers.add(o.provider);
    bucket.records.push(o);
  }

  const groups = [...buckets.values()]
    .sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1
      : a.taskFamily < b.taskFamily ? -1 : a.taskFamily > b.taskFamily ? 1 : 0))
    .map((b) => {
      const s = statsOf(b.records);
      return {
        model: b.model,
        taskFamily: b.taskFamily,
        providers: [...b.providers].sort(),
        ...s,
        smallSample: s.n < SMALL_SAMPLE_MIN,
        warning: warningOf(b.model, b.taskFamily, s.n),
      };
    });

  const totals = statsOf(selected);
  return {
    schemaVersion: SCHEMA_VERSION,
    smallSampleMin: SMALL_SAMPLE_MIN,
    filters: { model: filterModel || null, family: filterFamily || null },
    totals: {
      ...totals,
      models: new Set(selected.map((o) => o.model)).size,
      families: new Set(selected.map((o) => o.taskFamily)).size,
      smallSample: totals.n < SMALL_SAMPLE_MIN,
    },
    groups,
    warnings: groups.filter((g) => g.warning).map((g) => g.warning),
  };
}

// ── defter ──────────────────────────────────────────────────────────────────

// createStore — sampleId TEKİL defter. Tekil olmayan örnek REDDEDİLİR:
// "30 bağımsız örnek" eşiği tekrarlarla şişirilemez.
function createStore(initial) {
  const byId = new Map();
  function add(raw) {
    const obs = normalizeObservation(raw);
    if (byId.has(obs.sampleId)) {
      throw new ModelMetricsError('E_DUP', `sampleId tekrar etti: ${obs.sampleId}`, { sampleId: obs.sampleId });
    }
    byId.set(obs.sampleId, obs);
    return { ...obs };
  }
  if (initial != null) {
    if (!Array.isArray(initial)) throw new ModelMetricsError('E_OBS', 'başlangıç gözlem dizisi olmalı');
    for (const o of initial) add(o);
  }
  return {
    add,
    has(sampleId) { return byId.has(String(sampleId)); },
    get size() { return byId.size; },
    observations(opts = {}) {
      const model = opts.model == null ? '' : textOf(opts.model, 'model');
      const family = opts.family == null ? '' : textOf(opts.family, 'family');
      return [...byId.values()]
        .filter((o) => (!model || o.model === model) && (!family || o.taskFamily === family))
        .sort(compareObservations)
        .map((o) => ({ ...o }));
    },
    summary(opts = {}) {
      return summarize([...byId.values()], opts);
    },
    jsonl() {
      return encodeJsonl([...byId.values()]);
    },
    writeJsonl(file, opts = {}) {
      return writeJsonl(file, [...byId.values()], opts);
    },
  };
}

// ── JSONL (fs enjekte edilir; bu modül `node:fs` YÜKLEMEZ) ─────────────────

// encodeJsonl — kanonik biçim: sabit alan sırası, tek satır, sondaki newline.
// Kayıtlar (model, aile, örnek kimliği) sırasına dizilir; aynı küme aynı
// baytları verir. Kanonik bir dosyanın okunup yeniden yazılması bayt-özdeştir.
function encodeJsonl(observations) {
  const list = (Array.isArray(observations) ? observations : [])
    .map(normalizeObservation)
    .sort(compareObservations);
  if (!list.length) return '';
  return list.map((o) => JSON.stringify({
    model: o.model,
    provider: o.provider,
    taskFamily: o.taskFamily,
    success: o.success,
    latencyMs: o.latencyMs,
    costUsd: o.costUsd,
    priced: o.priced,
    dataClassOk: o.dataClassOk,
    sampleId: o.sampleId,
  })).join('\n') + '\n';
}

// decodeJsonl — katı ayrıştırma. Boş satır (son satır hariç), bozuk JSON,
// geçersiz gözlem ve yinelenen sampleId hata verir; hata satır numarasını taşır.
// CRLF ve BOM hoş görülür (sürüm kontrolü / Windows checkout).
function decodeJsonl(text) {
  let src = text == null ? '' : String(text);
  if (src.charCodeAt(0) === 0xFEFF) src = src.slice(1);
  src = src.replace(/\r\n/g, '\n');
  if (!src.trim()) return [];
  const lines = src.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const out = [];
  const seen = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const line = lines[i];
    if (!line.trim()) throw new ModelMetricsError('E_JSONL', `satır ${lineNo}: boş satır`, { line: lineNo });
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      throw new ModelMetricsError('E_JSONL', `satır ${lineNo}: geçerli JSON değil (${err.message})`, { line: lineNo });
    }
    let obs;
    try {
      obs = normalizeObservation(parsed);
    } catch (err) {
      if (err instanceof ModelMetricsError) {
        throw new ModelMetricsError(err.code, `satır ${lineNo}: ${err.message}`, { line: lineNo, cause: err });
      }
      throw err;
    }
    if (seen.has(obs.sampleId)) {
      throw new ModelMetricsError('E_DUP', `satır ${lineNo}: sampleId tekrar etti: ${obs.sampleId}`, {
        line: lineNo, sampleId: obs.sampleId,
      });
    }
    seen.set(obs.sampleId, obs);
    out.push(obs);
  }
  return out;
}

function requireFs(fsApi) {
  if (!fsApi || typeof fsApi.readFileSync !== 'function') {
    throw new ModelMetricsError('E_FS', 'okuma için fs enjekte edilmeli (readFileSync)');
  }
  return fsApi;
}

function readJsonl(file, opts = {}) {
  const fsApi = requireFs(opts.fs);
  return decodeJsonl(fsApi.readFileSync(file, 'utf8'));
}

function writeJsonl(file, observations, opts = {}) {
  const fsApi = requireFs(opts.fs);
  if (typeof fsApi.writeFileSync !== 'function') {
    throw new ModelMetricsError('E_FS', 'yazma için fs enjekte edilmeli (writeFileSync)');
  }
  const text = encodeJsonl(observations);
  fsApi.writeFileSync(file, text, 'utf8');
  return text;
}

// ── C03 / C05 / C06 köprüleri (saf; canlı model yok) ───────────────────────

// costMetaOf — C05 `done.cost` metasından (priced, costUsd). Kural: USD yalnız
// `priced === true` VE sayısal VE ≥ 0 iken alınır. Aksi halde fiyatsız sayılır;
// "$0" diye raporlanmaz (plan §05 madde 4).
function costMetaOf(cost) {
  if (!cost || typeof cost !== 'object' || Array.isArray(cost)) {
    return { priced: false, costUsd: null, reason: 'missing', priceVersion: null, unpricedCalls: null };
  }
  const usd = cost.usd == null || cost.usd === '' || typeof cost.usd === 'boolean' ? NaN : Number(cost.usd);
  const priced = cost.priced === true && Number.isFinite(usd) && usd >= 0;
  return {
    priced,
    costUsd: priced ? usd : null,
    reason: String(cost.priced_reason || (priced ? 'ok' : 'unpriced')),
    priceVersion: cost.price_version == null ? null : String(cost.price_version),
    unpricedCalls: Number.isFinite(Number(cost.unpriced_calls)) ? Number(cost.unpriced_calls) : null,
  };
}

function hasDataClassDenial(items) {
  return (Array.isArray(items) ? items : []).some((d) => d && DATA_CLASS_CODES.includes(String(d.code)));
}

// dataClassOkFromOutbound — C06 raporundan/olaylarından veri uygunluğu.
// Rapor yok ya da politika yok → true (varsayılan politika yalnız çekirdek
// sır/çalışma alanı kapılarını uygular). Bozuk politika fail-closed: false.
function dataClassOkFromOutbound(input) {
  if (input == null) return true;
  if (Array.isArray(input)) {
    const events = input.filter((e) => e && typeof e === 'object');
    if (!events.length) return true;
    // Hiçbir olay politika sürümü taşımıyorsa politika yoktur.
    if (!events.some((e) => String(e.policyVersion || '').trim())) return true;
    for (const e of events) {
      if (e.policyError) return false;
      if (e.ok === false || e.refused === true) return false;
      if (hasDataClassDenial(e.denied) || hasDataClassDenial(e.violations)) return false;
    }
    return true;
  }
  if (typeof input !== 'object') return true;
  if (input.policyError) return false;
  if (input.ok === false || Number(input.refused) > 0) return false;
  if (hasDataClassDenial(input.denied) || hasDataClassDenial(input.violations)) return false;
  return true;
}

// observationFromRun — puanlayıcı kararı + koşu sonu + C05/C06 metasından TEK
// gözlem üretir. Gecikme `done.duration_ms` yoksa UYDURULMAZ: hata verir.
//   input: {model, provider, taskFamily?, verdict, done, cost?, outbound?, sampleId}
//   `cost` verilmezse `done.cost` okunur.
function observationFromRun(input) {
  const src = input && typeof input === 'object' ? input : {};
  const verdict = src.verdict;
  if (!verdict || typeof verdict !== 'object' || Array.isArray(verdict)) {
    throw new ModelMetricsError('E_VERDICT', 'verdict (puanlayıcı kararı) gerekli');
  }
  if (typeof verdict.overall !== 'string' || !verdict.overall.trim()) {
    throw new ModelMetricsError('E_VERDICT', 'verdict.overall metin olmalı');
  }
  const done = src.done;
  if (!done || typeof done !== 'object' || Array.isArray(done)) {
    throw new ModelMetricsError('E_LATENCY', 'done çerçevesi gerekli: gecikme done.duration_ms alanından gelir');
  }
  const rawLatency = done.duration_ms;
  const latency = rawLatency == null || rawLatency === '' || typeof rawLatency === 'boolean' ? NaN : Number(rawLatency);
  if (!Number.isFinite(latency) || latency < 0) {
    throw new ModelMetricsError('E_LATENCY', 'done.duration_ms: sonlu ve ≥ 0 sayı olmalı (gecikme uydurulmaz)');
  }
  const taskFamily = src.taskFamily != null ? src.taskFamily : (verdict.task && verdict.task.family);
  const cost = src.cost !== undefined ? src.cost : done.cost;
  const meta = costMetaOf(cost);
  return normalizeObservation({
    model: src.model,
    provider: src.provider,
    taskFamily,
    success: verdict.overall === 'accepted',
    latencyMs: latency,
    costUsd: meta.costUsd,
    priced: meta.priced,
    dataClassOk: dataClassOkFromOutbound(src.outbound),
    sampleId: src.sampleId,
  });
}

// recordGradedRun — gözlemi doğrular ve deftere ekler; eklenen kopyayı döndürür.
function recordGradedRun(store, input) {
  if (!store || typeof store.add !== 'function') {
    throw new ModelMetricsError('E_STORE', 'createStore() defteri gerekli');
  }
  return store.add(observationFromRun(input));
}

module.exports = {
  SCHEMA_VERSION,
  SMALL_SAMPLE_MIN,
  WILSON_Z,
  OBSERVATION_FIELDS,
  DATA_CLASS_CODES,
  ModelMetricsError,
  normalizeObservation,
  wilson95,
  nearestRankP95,
  summarize,
  createStore,
  encodeJsonl,
  decodeJsonl,
  readJsonl,
  writeJsonl,
  costMetaOf,
  dataClassOkFromOutbound,
  observationFromRun,
  recordGradedRun,
};
