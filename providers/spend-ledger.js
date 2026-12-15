// reMona — ORTAK BÜTÇE REZERVASYON DEFTERİ (B03).
//
// SORUN: bütçe bugüne kadar "tur bittikten sonra toplam ≥ tavan mı?" diye
// denetleniyordu. Eşzamanlı çağrılar (ön plan çocuklar, arka plan koşuları,
// yeniden denemeler, özet turları) bu kapıyı görmeden koşuyordu; ölçülen aşım
// tek koşuda 1,34×, sekiz çocukta 16,70×, arka planda 4,40×.
//
// ÇÖZÜM: çağrıdan ÖNCE "bu isteğin en yüksek bedeli" üst göreve atomik ayrılır.
// Node tek iş parçacıklıdır: `reserve` senkron çalışır, kontrol ile ekleme
// arasına başka bir istek giremez. Formül (plan §05 "Maliyet ve model seçimi"
// madde 3):
//
//     kalan = tavan − kesinleşen ücret − açık rezervasyonlar
//
// İstek durum makinesi (Harcama veri sözleşmesi: reserved/actual/status):
//
//     açık (open)
//       ├─ settle(actual)            → kesinleşti (settled)
//       ├─ cancel()                  → iptal_ücretsiz (cancelled_unbilled)
//       └─ cancel({ambiguous:true})  → iptal_belirsiz (cancelled_ambiguous)
//
// `cancelled_ambiguous` REZERVASYONU TUTMAYA DEVAM EDER: çağrı kesildi ama
// sağlayıcı fatura kesmiş olabilir; mutabakat (geç gelen `settle`) gelene kadar
// o para "harcanmış sayılmaz, yeniden de dağıtılmaz" (plan §05 madde 5).
//
// `settle` HER durumdan gerçek ücreti kaydeder — `cancelled_unbilled` sonrası
// gelen geç fatura dahil. Ücret rezervasyondan büyükse kalan NEGATİFE düşer ve
// `over` işareti görünür; sessizce sıfıra kırpılmaz.
//
// KİMLİK: defter `rootRunId` ile anahtarlanır (B01 kimlik zinciri). Ön plan
// çocuk `budget_usd: 0` taşısa da `root_run_id` ile AYNI defterden rezerve eder.
//
// Sınır (dürüst): defter SÜREÇ İÇİdir. Uygulama yeniden başlarsa açık
// rezervasyonlar kaybolur (kalıcı mutabakat C05'in işidir). Rezervasyon
// "en yüksek bedel" ile yapılır; kesinleşen tutar genellikle daha küçüktür ve
// fark bir sonraki çağrıya geri açılır.
'use strict';

// İstek durumları — dışarıya da bu adlarla raporlanır.
const STATES = Object.freeze({
  OPEN: 'open',
  SETTLED: 'settled',
  CANCELLED_UNBILLED: 'cancelled_unbilled',
  CANCELLED_AMBIGUOUS: 'cancelled_ambiguous',
});

// Kayan nokta payı: 0.1 + 0.2 gibi toplamlar tavanı bir epsilon aşmasın.
const EPS = 1e-12;
const ZERO = 0;

// rootRunId → defter. Süreç ömrü boyunca yaşar; `close`/`_reset` testler ve
// uzun oturumlu süreçler için. Bellek tavanı: açık rezervasyonu olmayan en eski
// defterler düşer (C05 kalıcı mutabakatı ayrıca kuracak).
const ledgers = new Map();
const MAX_LEDGERS = 200;
const LEDGER_TTL_MS = 10 * 60 * 1000;

function pruneLedgers() {
  if (ledgers.size <= MAX_LEDGERS) return;
  const now = Date.now();
  for (const [key, led] of ledgers) {
    if (ledgers.size <= MAX_LEDGERS) break;
    // Genç defter silinmez: arka plan çocuğu hâlâ doğmayı bekliyor olabilir.
    if (now - led.createdAt < LEDGER_TTL_MS) continue;
    if (openReservedOf(led) <= 0) ledgers.delete(key);
  }
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function openReservedOf(led) {
  let sum = ZERO;
  for (const e of led.entries.values()) if (e.holdsReservation) sum += e.reservedUsd;
  return sum;
}

function remainingUsd(led) {
  return led.capUsd - led.settledUsd - openReservedOf(led);
}

function summaryOf(led) {
  if (!led) return null;
  const reservedUsd = openReservedOf(led);
  return {
    rootRunId: led.rootRunId,
    capUsd: led.capUsd,
    settledUsd: led.settledUsd,
    reservedUsd,
    remainingUsd: led.capUsd - led.settledUsd - reservedUsd,
    over: led.settledUsd > led.capUsd + EPS,
    entries: led.entries.size,
  };
}

function entryCopy(e) {
  return {
    requestId: e.requestId,
    state: e.state,
    reservedUsd: e.reservedUsd,
    settledUsd: e.settledUsd,
    holdsReservation: e.holdsReservation,
    reservedAt: e.reservedAt,
    settledAt: e.settledAt,
    cancelledAt: e.cancelledAt,
    refundedUsd: e.refundedUsd || 0,
    overReserved: e.overReserved === true,
    unknown: e.unknown === true,
    reconciledFrom: e.reconciledFrom || '',
    // C05: rezervasyonun dayandığı fiyat tablosu sürümü (varsa). Rezervasyon
    // semantiği değişmez; mutabakat satırı fiyat sürümüyle eşlenebilir.
    priceVersion: e.priceVersion || null,
  };
}

// open — kök defteri AÇAR. Her kök koşu YENİ bir bütçe dönemidir: aynı
// rootRunId ile yeni bir koşu başlarsa eski defter (varsa) bırakılır, tavan
// yeni koşunun tavanıdır. Çocuk koşular `open` ÇAĞIRMAZ; üstün açtığı defteri
// `has`/`get` ile bulur (bkz. agent.js: yalnız kök koşu açar).
function open({ rootRunId, capUsd } = {}) {
  const key = String(rootRunId || '').trim();
  if (!key) return null;
  const cap = num(capUsd);
  const nextCap = cap != null ? cap : ZERO;
  const led = {
    rootRunId: key,
    capUsd: nextCap > 0 ? nextCap : ZERO,
    settledUsd: ZERO,
    entries: new Map(),
    createdAt: Date.now(),
  };
  ledgers.set(key, led);
  pruneLedgers();
  return summaryOf(led);
}

// has — bu kök için AÇIK bir defter var mı? Çocuk koşu kendi bütçesi 0 olsa da
// üstün defterini paylaşabilsin diye.
function has(rootRunId) {
  return ledgers.has(String(rootRunId || '').trim());
}

function get(rootRunId) {
  return ledgers.get(String(rootRunId || '').trim()) || null;
}

// reserve — ATOMİK kontrol + ekleme. Dönüş:
//   { ok:true,  remaining, before, reserved }
//   { ok:false, reason, remaining, required? }
// `remaining` rezervasyondan SONRAKİ kalandır; `before` öncesidir. Ret nedeni:
//   no_ledger | bad_request_id | bad_max | duplicate | no_cap | insufficient
function reserve(rootRunId, requestId, maxCostUsd, opts = {}) {
  const led = get(rootRunId);
  const id = String(requestId || '');
  if (!led) return { ok: false, reason: 'no_ledger', remaining: null };
  const before = remainingUsd(led);
  if (!id) return { ok: false, reason: 'bad_request_id', remaining: before };
  if (!(led.capUsd > 0)) return { ok: false, reason: 'no_cap', remaining: before };
  // `Number(null) === 0` tuzağı: boş/tanımsız üst sınır SIFIR maliyetli
  // rezervasyona dönüşmemeli (B11 bulgusu). Açıkça reddedilir.
  if (maxCostUsd == null || maxCostUsd === '') return { ok: false, reason: 'bad_max', remaining: before };
  const max = num(maxCostUsd);
  if (max == null) return { ok: false, reason: 'bad_max', remaining: before };
  const seen = led.entries.get(id);
  if (seen) return { ok: false, reason: 'duplicate', state: seen.state, remaining: before };
  // Tavanı epsilon kadar aşan istek kabul EDİLMEZ: kabul edilen üst sınırların
  // toplamı hiçbir an kalanı aşamaz (plan kabul maddesi).
  if (max > before + EPS) {
    return { ok: false, reason: 'insufficient', remaining: before, required: max };
  }
  const entry = {
    requestId: id,
    state: STATES.OPEN,
    reservedUsd: max,
    settledUsd: ZERO,
    holdsReservation: true,
    reservedAt: Date.now(),
    settledAt: 0,
    cancelledAt: 0,
    refundedUsd: 0,
    overReserved: false,
    priceVersion: opts && typeof opts.priceVersion === 'string' ? opts.priceVersion : null,
  };
  led.entries.set(id, entry);
  return { ok: true, remaining: remainingUsd(led), before, reserved: max };
}

// settle — gerçek ücreti kesinleştirir. `cancelled_unbilled` sonrası gelen geç
// fatura da buraya düşer (kayıp para yok). Aynı isteğe ikinci settle çift
// saymaz: `already_settled` döner. Bilinmeyen istek kimliği kaydedilir
// (`unknown:true`) — para harcandıysa defterde görünmelidir.
function settle(rootRunId, requestId, actualUsd, opts = {}) {
  const led = get(rootRunId);
  const id = String(requestId || '');
  if (!led) return { ok: false, reason: 'no_ledger', remaining: null };
  if (!id) return { ok: false, reason: 'bad_request_id', remaining: remainingUsd(led) };
  const actual = num(actualUsd);
  if (actual == null) return { ok: false, reason: 'bad_actual', remaining: remainingUsd(led) };
  let e = led.entries.get(id);
  if (!e) {
    // Bilinmeyen kimlik (geç fatura / kırpılmış defter): AÇIK bir kayıt gibi
    // kurulur ki aşağıdaki settle yolu GERÇEK tutarı yazsın. `state:settled`
    // ile kurulsaydı erken `already_settled` dönüşü tutarı sessizce sıfırlardı
    // (B11 negatif setinin bulduğu hata).
    e = {
      requestId: id,
      state: STATES.OPEN,
      reservedUsd: ZERO,
      settledUsd: ZERO,
      holdsReservation: false,
      reservedAt: 0,
      settledAt: 0,
      cancelledAt: 0,
      refundedUsd: 0,
      overReserved: false,
      unknown: true,
    };
    led.entries.set(id, e);
  }
  if (e.state === STATES.SETTLED) {
    return { ok: false, reason: 'already_settled', remaining: remainingUsd(led) };
  }
  // C05: kesinleşen kayıt fiyat sürümünü taşır (bilinmeyen kimlikte de yazılır).
  if (opts && typeof opts.priceVersion === 'string' && opts.priceVersion) e.priceVersion = opts.priceVersion;
  const from = e.state;
  // Açık ya da belirsiz rezervasyon serbest bırakılır; iptal_ücretsiz zaten
  // bırakmıştı (ikinci kez düşülmez).
  e.holdsReservation = false;
  e.state = STATES.SETTLED;
  e.settledUsd = actual;
  e.settledAt = Date.now();
  e.overReserved = e.reservedUsd > 0 && actual > e.reservedUsd + EPS;
  if (from !== STATES.OPEN) e.reconciledFrom = from;
  led.settledUsd += actual;
  return {
    ok: true,
    state: STATES.SETTLED,
    remaining: remainingUsd(led),
    overReserved: e.overReserved,
    unknown: e.unknown === true,
  };
}

// cancel — açık rezervasyonu iade eder. İade TAM BİR KEZ: ikinci cancel
// no-op'tur; settle sonrası cancel iade ETMEZ; belirsiz iptal sonrası cancel
// iade etmez (fatura hâlâ bilinmiyor). `opts.ambiguous:true` çağrının
// faturasının bilinmediğini söyler: rezervasyon TUTULUR.
function cancel(rootRunId, requestId, opts = {}) {
  const led = get(rootRunId);
  const id = String(requestId || '');
  if (!led) return { ok: false, reason: 'no_ledger', remaining: null };
  const e = led.entries.get(id);
  if (!e) return { ok: false, reason: 'unknown_request', remaining: remainingUsd(led) };
  if (e.state === STATES.SETTLED || e.state === STATES.CANCELLED_UNBILLED || e.state === STATES.CANCELLED_AMBIGUOUS) {
    return { ok: true, refunded: false, state: e.state, remaining: remainingUsd(led) };
  }
  const ambiguous = opts && opts.ambiguous === true;
  e.cancelledAt = Date.now();
  if (ambiguous) {
    // Faturası belirsiz: rezervasyon tutulur, mutabakat (`settle`) beklenir.
    e.state = STATES.CANCELLED_AMBIGUOUS;
    e.holdsReservation = true;
    return { ok: true, refunded: false, state: e.state, remaining: remainingUsd(led) };
  }
  e.state = STATES.CANCELLED_UNBILLED;
  e.holdsReservation = false;
  e.refundedUsd = e.reservedUsd;
  return {
    ok: true,
    refunded: true,
    refundedUsd: e.refundedUsd,
    state: e.state,
    remaining: remainingUsd(led),
  };
}

// remaining — kalan bütçe (tavan − kesinleşen − açık rezervasyon). Defter yoksa
// null: "sınırsız" ile "defter yok" karıştırılmasın.
function remaining(rootRunId) {
  const led = get(rootRunId);
  return led ? remainingUsd(led) : null;
}

// state — raporlama/oracle için defterin tam görünümü (kopya).
function state(rootRunId) {
  const led = get(rootRunId);
  if (!led) return null;
  const s = summaryOf(led);
  s.status = led.settledUsd > led.capUsd + EPS ? 'over' : (s.reservedUsd > 0 ? 'reserved' : 'open');
  s.createdAt = led.createdAt;
  s.list = [...led.entries.values()].map(entryCopy);
  return s;
}

function list(rootRunId) {
  const led = get(rootRunId);
  return led ? [...led.entries.values()].map(entryCopy) : [];
}

// close — defteri bellekten düşürür. Çağıran, kök koşunun gerçekten bitip
// bittiğinden emin olmalıdır (arka plan çocukları hâlâ kullanıyor olabilir).
function close(rootRunId) {
  const key = String(rootRunId || '').trim();
  return ledgers.delete(key);
}

// upperBoundUsd — tek çağrının en yüksek bedeli. Toplam token (giriş +
// önbellek + yazma + çıkış) modelin BAĞLAM PENCERESİNİ aşamaz; her token'ı en
// pahalı orandan fiyatlamak güvenli bir üst sınırdır. Fiyat ya da pencere
// bilinmiyorsa null: "kesin tavan" vaat edilmez (plan §05 madde 4).
function upperBoundUsd({ price, contextTokens } = {}) {
  if (!price || typeof price !== 'object') return null;
  let maxRate = 0;
  for (const k of ['in', 'cached', 'write', 'out']) {
    const v = Number(price[k]);
    if (!Number.isFinite(v) || v < 0) return null;
    if (v > maxRate) maxRate = v;
  }
  const ctx = Number(contextTokens);
  if (!Number.isFinite(ctx) || ctx <= 0) return null;
  const usd = (ctx * maxRate) / 1e6;
  return Number.isFinite(usd) ? usd : null;
}

// _reset — yalnız testler: bütün defterleri temizler.
function _reset() {
  ledgers.clear();
}

module.exports = {
  STATES,
  open,
  has,
  get,
  reserve,
  settle,
  cancel,
  remaining,
  state,
  list,
  close,
  upperBoundUsd,
  _reset,
};
