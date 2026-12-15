// reMona — TARAYICI KANITINI BAĞLA (C09, SAF, BAĞIMSIZ).
//
// Amaç: plan §11 C09 kabulünü TEK yerde uygulamak:
//
//   "İki ekran genişliğinde önce ve sonra görüntüleri, etkileşim adımları ve
//    doğrulama sonucu aynı sürüme bağlıdır."
//
// KAYIT (JSON yan dosya)
//   { evidenceId, runId, chatId, url,
//     viewports: [{ width, before: {sha256, mime, ref},
//                          after:  {sha256, mime, ref} }],
//     steps: [{ action, target, value? }],
//     verdict: 'pass' | 'fail' | 'unverified',
//     sourceHash, criterionId?, recordedAt? }
//
// SÖZLEŞME
//   1. TAM İKİ GENİŞLİK: 390 ve 1280. Eksik, fazla ya da yinelenen genişlik
//      kaydı `unverified` yapar — ASLA `pass` değil. Her genişlikte hem
//      `before` hem `after` görüntüsü ZORUNLUDUR.
//   2. ADIMLAR: en az bir etkileşim adımı vardır; boş liste `unverified`dır.
//   3. GÖRÜNTÜ ÖZETİ: her görüntünün sha256'sı baytlardan hesaplanır ve
//      okuma yolunda YENİDEN denetlenir. Tutmayan özet `invalid`dır (oynama).
//   4. KAYNAK BAĞI: `sourceHash` C02'nin kaynak kapsamından gelir
//      (`providers/evidence.js` `hashSource`); burada İKİNCİ bir özet kuralı
//      YOKTUR. Kaynak sonradan değişirse C02 `compare` kararı `stale` verir.
//   5. KOŞU BAĞI: kayıt yalnız `runId`siyle açılır; başka koşuya taşınmış
//      kayıt `invalid`dır. `evidenceId` içerikten türetilir (`bev1-…`):
//      yan dosya elle düzenlenirse kimlik tutmaz (`tampered`).
//
// DEPOLAMA
//   <workspace>/.remona/evidence/browser/<runId>/<width>-before.png
//   <workspace>/.remona/evidence/browser/<runId>/<width>-after.png
//   <workspace>/.remona/evidence/browser/<runId>/<evidenceId>.json
//   Dosya sistemi ENJEKTE edilir (`{fs}`); kapı betiği ağ/Electron açmadan
//   sentetik PNG baytlarıyla yazar. Tarayıcı ÇALIŞTIRILMAZ; canlı yakalama
//   arayüzü (browser/observe.js + browser/control.js) bu modülün ÇAĞIRANIDIR.
//
// İki yükleyici yoktur: modül yalnız Node'da (CLI + ana süreç) yüklenir.
// Renderer bu dosyayı require etmez; kart `meta.browserEvidence` veri yolunu
// okur (bkz. docs/TARAYICI-KANITI.md).
'use strict';

const crypto = require('crypto');
const fsDefault = require('fs');
const path = require('path');
// C02 — kaynak özeti ve eskime kararı TEK kaynaktan; burada kopyalanmaz.
const evidence = require('./evidence');

const SCHEMA = 1;
const REQUIRED_WIDTHS = Object.freeze([390, 1280]);
const PHASES = Object.freeze(['before', 'after']);
const VERDICTS = Object.freeze(['pass', 'fail', 'unverified']);
const STATUSES = Object.freeze({
  VALID: 'valid',
  STALE: 'stale',
  INVALID: 'invalid',
  UNVERIFIED: 'unverified',
});
const ID_PREFIX = 'bev1-';
// C01/C02 ile AYNI dar kimlik deseni (tek kaynak kuralı).
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const ROOT_REL = '.remona/evidence/browser';
const SHOT_MIME = 'image/png';
const URL_MAX = 2000;
const REF_MAX = 300;
const STEP_ACTION_MAX = 40;
const STEP_TARGET_MAX = 200;
const STEP_VALUE_MAX = 300;
const STEPS_MAX = 100;
const RECORDED_MAX = 80;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const REASON_TEXT = Object.freeze({
  width_missing: 'genişlik eksik',
  width_extra: 'fazladan genişlik',
  width_duplicate: 'yinelenen genişlik',
  width_invalid: 'genişlik geçersiz',
  before_missing: 'önce görüntüsü yok',
  after_missing: 'sonra görüntüsü yok',
  steps_empty: 'etkileşim adımı yok',
  url_missing: 'adres yok',
  source_unbound: 'kaynak sürümü bağlanmamış',
  verdict_missing: 'doğrulama sonucu yok',
  sha_invalid: 'görüntü özeti geçersiz',
  mime_unsupported: 'görüntü türü desteklenmiyor',
  ref_invalid: 'görüntü yolu geçersiz',
  sha256_mismatch: 'görüntü özeti tutmuyor (oynanmış)',
  sha_unchecked: 'görüntü baytları denetlenmedi',
  image_missing: 'görüntü dosyası yok',
  image_unreadable: 'görüntü okunamadı',
  tampered: 'kayıt kimliği tutmuyor (oynanmış)',
  source_changed: 'kaynak değişti: kanıt eski',
  run_mismatch: 'kayıt başka koşuya ait',
  bad_json: 'yan dosya okunamadı',
  bad_record: 'kayıt geçersiz',
  evidence_exists: 'bu koşuda başka bir kanıt kaydı var',
  evidence_not_found: 'kanıt kaydı yok',
});

const STATUS_TEXT = Object.freeze({
  valid: 'geçerli',
  stale: 'eski',
  invalid: 'geçersiz',
  unverified: 'doğrulanmadı',
});

const VERDICT_TEXT = Object.freeze({
  pass: 'doğrulandı',
  fail: 'başarısız',
  unverified: 'doğrulanmadı',
  invalid: 'geçersiz',
});

function err(error, field, extra) {
  return Object.assign({ ok: false, error, field: field || '' }, extra || {});
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function controlFree(s) {
  return !/[\u0000-\u001f]/.test(s);
}

function str(v) {
  return v == null ? '' : String(v);
}

function uniq(list) {
  const seen = new Set();
  const out = [];
  for (const v of list) {
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

// sha256 — görüntü baytlarının küçük harf hex özeti. Kimlik/kapsam özetleri
// C02'nin hash64'üdür; BURADA kriptografik özet istenir (görüntü bütünlüğü).
function sha256(input) {
  if (!Buffer.isBuffer(input)) throw new TypeError('sha256: Buffer gerekli');
  return crypto.createHash('sha256').update(input).digest('hex');
}

function pngOk(buf) {
  return Buffer.isBuffer(buf) && buf.length > PNG_MAGIC.length
    && buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

// safeRef — saklanan görüntü yolu: göreli, `/` ayırıcılı, `..` içermez.
function safeRef(v) {
  const ref = str(v).trim().replace(/\\/g, '/');
  if (!ref || ref.length > REF_MAX || !controlFree(ref)) return '';
  if (ref.startsWith('/') || /^[A-Za-z]:/.test(ref)) return '';
  const parts = ref.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return '';
  return ref;
}

function shotRef(runId, width, phase) {
  return ROOT_REL + '/' + runId + '/' + width + '-' + phase + '.png';
}

// describeReason — CLI/kart için Türkçe gerekçe. Kod biçimi
// `aile[:genişlik[:aşama]]`dır; kayıt yalnız KOD taşır.
function describeReason(code) {
  const parts = str(code).split(':');
  const family = parts[0];
  const width = parts[1] || '';
  const phase = parts[2] || '';
  const base = REASON_TEXT[family] || family || 'bilinmeyen';
  const at = [width ? width + ' px' : '', phase === 'before' ? 'önce' : phase === 'after' ? 'sonra' : '']
    .filter(Boolean).join(' ');
  return at ? at + ' — ' + base : base;
}

function verdictText(v) {
  return VERDICT_TEXT[str(v)] || str(v) || '—';
}

function statusText(s) {
  return STATUS_TEXT[str(s)] || str(s) || '—';
}

// ── kayıt normalleştirme ─────────────────────────────────────────────────

function normalizeShot(raw, width, phase, reasons) {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    reasons.push('ref_invalid:' + width + ':' + phase);
    return null;
  }
  const sha = str(raw.sha256).trim().toLowerCase();
  const mime = str(raw.mime).trim().toLowerCase();
  const ref = safeRef(raw.ref);
  if (!SHA_RE.test(sha)) reasons.push('sha_invalid:' + width + ':' + phase);
  if (mime !== SHOT_MIME) reasons.push('mime_unsupported:' + width + ':' + phase);
  if (!ref) reasons.push('ref_invalid:' + width + ':' + phase);
  return { sha256: sha, mime, ref };
}

function normalizeViewports(raw, reasons) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const v of list) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const width = Number(v.width);
    if (!Number.isInteger(width) || width < 1 || width > 10000) {
      reasons.push('width_invalid:' + str(v.width));
      continue;
    }
    if (seen.has(width)) reasons.push('width_duplicate:' + width);
    seen.add(width);
    out.push({
      width,
      before: normalizeShot(v.before, width, 'before', reasons),
      after: normalizeShot(v.after, width, 'after', reasons),
    });
  }
  out.sort((a, b) => a.width - b.width);
  for (const width of REQUIRED_WIDTHS) {
    if (!seen.has(width)) reasons.push('width_missing:' + width);
  }
  for (const width of Array.from(seen).sort((a, b) => a - b)) {
    if (REQUIRED_WIDTHS.indexOf(width) < 0) reasons.push('width_extra:' + width);
  }
  for (const v of out) {
    if (REQUIRED_WIDTHS.indexOf(v.width) < 0) continue;
    if (!v.before) reasons.push('before_missing:' + v.width);
    if (!v.after) reasons.push('after_missing:' + v.width);
  }
  return out;
}

// normalizeSteps — boş liste `steps_empty` gerekçesidir; bozuk adım REDDEDİLİR
// (yapısal hata sessizce "adım var" sayılamaz).
function normalizeSteps(raw) {
  if (raw == null) return { ok: true, steps: [] };
  if (!Array.isArray(raw)) return err('bad_steps', 'steps');
  if (raw.length > STEPS_MAX) return err('too_many_steps', 'steps');
  const steps = [];
  for (let i = 0; i < raw.length; i += 1) {
    const s = raw[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) return err('bad_step', 'steps', { index: i });
    const action = str(s.action).trim();
    const target = str(s.target).trim();
    if (!action || action.length > STEP_ACTION_MAX || !controlFree(action)) {
      return err('bad_step_action', 'steps', { index: i });
    }
    if (!target || target.length > STEP_TARGET_MAX || !controlFree(target)) {
      return err('bad_step_target', 'steps', { index: i });
    }
    const step = { action, target };
    if (s.value !== undefined && s.value !== null) {
      const value = str(s.value);
      if (value.length > STEP_VALUE_MAX || !controlFree(value)) {
        return err('bad_step_value', 'steps', { index: i });
      }
      step.value = value;
    }
    steps.push(step);
  }
  return { ok: true, steps };
}

// body — kimliğin tek kaynağı: kanonik alanlar. `verdict` HESAPLANMIŞ karardır.
function body(r) {
  return {
    schema: SCHEMA,
    runId: r.runId,
    chatId: r.chatId || '',
    url: r.url || '',
    criterionId: r.criterionId || '',
    sourceHash: r.sourceHash || '',
    recordedAt: r.recordedAt === undefined ? 0 : r.recordedAt,
    verdict: r.verdict,
    viewports: (Array.isArray(r.viewports) ? r.viewports : []).map((v) => ({
      width: v.width,
      before: v.before ? { sha256: v.before.sha256, mime: v.before.mime, ref: v.before.ref } : null,
      after: v.after ? { sha256: v.after.sha256, mime: v.after.mime, ref: v.after.ref } : null,
    })),
    steps: (Array.isArray(r.steps) ? r.steps : []).map((s) => (
      hasOwn(s, 'value') ? { action: s.action, target: s.target, value: s.value }
        : { action: s.action, target: s.target }
    )),
  };
}

// structuralReasons — kaydın kendi alanlarından okunan gerekçeler. `makeRecord`
// bunları HESAPLAR; `verifyRecord` yeniden türetir (yan dosya oynanmışsa kimlik
// zaten tutmaz, gerekçe metni de tutarlı kalır).
function structuralReasons(record) {
  const reasons = [];
  const views = normalizeViewports(record.viewports, reasons);
  if (!Array.isArray(record.steps) || !record.steps.length) reasons.push('steps_empty');
  if (!str(record.url).trim()) reasons.push('url_missing');
  if (!str(record.sourceHash).trim()) reasons.push('source_unbound');
  const verdict = str(record.verdict).trim();
  if (VERDICTS.indexOf(verdict) < 0) reasons.push('verdict_missing');
  return { reasons: uniq(reasons), viewports: views };
}

// makeRecord — ham kayıttan kanonik kaydı üretir. Yapısal hata
// `{ok:false,error,field}`döner; EKSİK KANIT hata değildir: kayıt üretilir,
// `verdict` `unverified` olur ve gerekçeler `reasons`ta döner.
function makeRecord(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!r) return err('bad_record', 'record');

  const runId = str(r.runId).trim();
  if (!SAFE_ID.test(runId)) return err('bad_run_id', 'runId');
  const chatId = str(r.chatId == null ? '' : r.chatId).trim();
  if (chatId && !SAFE_ID.test(chatId)) return err('bad_chat_id', 'chatId');

  const url = str(r.url).trim();
  if (url.length > URL_MAX || !controlFree(url)) return err('bad_url', 'url');

  let sourceHash = str(r.sourceHash).trim();
  if (sourceHash.length > 200 || !controlFree(sourceHash)) return err('bad_source_hash', 'sourceHash');

  const criterionId = str(r.criterionId == null ? '' : r.criterionId).trim();
  if (criterionId && !SAFE_ID.test(criterionId)) return err('bad_criterion_id', 'criterionId');

  let recordedAt = 0;
  if (r.recordedAt !== undefined && r.recordedAt !== null && r.recordedAt !== '') {
    const n = Number(r.recordedAt);
    if (!Number.isFinite(n) || n < 0) return err('bad_recorded_at', 'recordedAt');
    recordedAt = n;
  }

  const stepsMade = normalizeSteps(r.steps);
  if (!stepsMade.ok) return stepsMade;

  const reasons = [];
  const viewports = normalizeViewports(r.viewports, reasons);
  if (!stepsMade.steps.length) reasons.push('steps_empty');
  if (!url) reasons.push('url_missing');
  if (!sourceHash) reasons.push('source_unbound');

  const declared = str(r.verdict).trim().toLowerCase();
  if (VERDICTS.indexOf(declared) < 0) reasons.push('verdict_missing');
  // Kural: gerekçe varsa karar ASLA `pass`/`fail` iddiası taşımaz — kanıt
  // tamamlanmamıştır (`unverified`). Aksi hâlde çağıranın kararı korunur.
  const verdict = reasons.length ? 'unverified' : (declared === 'unverified' ? 'unverified' : declared);

  const record = {
    evidenceId: '',
    runId,
    chatId,
    url,
    viewports,
    steps: stepsMade.steps,
    verdict,
    sourceHash,
    criterionId,
    recordedAt,
  };
  if (!criterionId) delete record.criterionId;
  record.evidenceId = ID_PREFIX + evidence.hash64(JSON.stringify(evidence.canon(body(record))));
  return { ok: true, record, verdict, reasons: uniq(reasons) };
}

// ── doğrulama ─────────────────────────────────────────────────────────────

function imageKey(width, phase) {
  return width + ':' + phase;
}

function imageOf(images, width, phase) {
  if (!images) return null;
  if (typeof images.get === 'function' && images.has && images.has(imageKey(width, phase))) {
    return images.get(imageKey(width, phase));
  }
  if (hasOwn(images, imageKey(width, phase))) return images[imageKey(width, phase)];
  return null;
}

// verifyRecord — kaydı YENİDEN doğrular:
//   · `evidenceId` içerikten türetilenle aynı mı (oynama),
//   · yapısal kurallar (iki genişlik, before+after, adımlar, kaynak bağı),
//   · verilen baytların sha256'sı kayıttakiyle aynı mı.
// Bayt verilmeyen görüntü `sha_unchecked` gerekçesidir: kayıt `valid` olamaz.
function verifyRecord(record, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  if (!record || typeof record !== 'object' || Array.isArray(record)) return err('bad_record', 'record');
  const made = makeRecord(record);
  if (!made.ok) return made;
  const canonical = made.record;
  const given = str(record.evidenceId).trim();
  if (!given) return err('missing_evidence_id', 'evidenceId');
  if (given !== canonical.evidenceId) {
    return {
      ok: true,
      valid: false,
      status: STATUSES.INVALID,
      verdict: 'invalid',
      reasons: ['tampered'],
      evidenceId: given,
      record: null,
      checked: 0,
    };
  }
  const reasons = made.reasons.slice();
  let checked = 0;
  const images = o.images;
  for (const v of canonical.viewports) {
    for (const phase of PHASES) {
      const shot = v[phase];
      if (!shot) continue;
      const bytes = imageOf(images, v.width, phase);
      if (!bytes) {
        reasons.push('sha_unchecked:' + v.width + ':' + phase);
        continue;
      }
      const buf = Buffer.isBuffer(bytes) ? bytes : (bytes && Buffer.isBuffer(bytes.data) ? bytes.data : null);
      if (!buf) {
        reasons.push('image_unreadable:' + v.width + ':' + phase);
        continue;
      }
      checked += 1;
      if (sha256(buf) !== shot.sha256) reasons.push('sha256_mismatch:' + v.width + ':' + phase);
    }
  }
  const uniqReasons = uniq(reasons);
  const mismatch = uniqReasons.some((x) => /^sha256_mismatch:/.test(x) || x === 'image_unreadable');
  if (mismatch) {
    return {
      ok: true,
      valid: false,
      status: STATUSES.INVALID,
      verdict: 'invalid',
      reasons: uniqReasons,
      evidenceId: given,
      record: canonical,
      checked,
    };
  }
  const incomplete = uniqReasons.length > 0;
  return {
    ok: true,
    valid: !incomplete,
    status: incomplete ? STATUSES.UNVERIFIED : STATUSES.VALID,
    verdict: incomplete ? 'unverified' : canonical.verdict,
    reasons: uniqReasons,
    evidenceId: given,
    record: canonical,
    checked,
  };
}

// sourceStale — C02 kararı: kaynak özeti değiştiyse `stale`. Kural burada
// kopyalanmaz; `evidence.compare` çağrılır.
function sourceStale(record, currentSourceHash) {
  const have = str(currentSourceHash).trim();
  if (!have) return { stale: false, reasons: [] };
  const made = evidence.makeRecord({
    criterionId: record.criterionId || 'browser-evidence',
    // C02 `validate` çıktısı yeniden doğrulanabilir olsun: sürüm 1 verilir
    // (varsayılan 0, `compare`in kendi `validate`ında reddedilir).
    criterionVersion: 1,
    result: record.verdict === 'pass' ? 'passed'
      : record.verdict === 'fail' ? 'failed' : 'unknown',
    sourceHash: record.sourceHash || '',
    recordedAt: record.recordedAt || 0,
  });
  if (!made.ok) return { stale: true, reasons: ['source_unbound'] };
  const cmp = evidence.compare(made.record, { sourceHash: have });
  if (!cmp.ok) return { stale: true, reasons: ['source_changed'] };
  if (cmp.valid) return { stale: false, reasons: [] };
  const unbound = (cmp.detail || []).some((d) => /_unbound$/.test(str(d.code)));
  return { stale: true, reasons: [unbound ? 'source_unbound' : 'source_changed'] };
}

// evaluate — kaydı KOŞU + KAYNAK bağıyla değerlendirir. Sıra: oynama >
// yanlış koşu > eski kaynak > eksik kanıt. `stale` kararı kaydı geçerli
// SAYMAZ (fail-closed).
function evaluate(record, current, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const v = verifyRecord(record, { images: o.images });
  if (!v.ok) return v;
  if (v.status === STATUSES.INVALID) return v;
  const runId = str(o.runId || (current && typeof current === 'object' ? current.runId : '')).trim();
  if (runId && v.record && v.record.runId !== runId) {
    return {
      ok: true,
      valid: false,
      status: STATUSES.INVALID,
      verdict: 'invalid',
      reasons: uniq(['run_mismatch'].concat(v.reasons)),
      evidenceId: v.evidenceId,
      record: v.record,
      checked: v.checked,
    };
  }
  const sourceHash = typeof current === 'string' ? current
    : (current && typeof current === 'object' ? current.sourceHash : '');
  const st = sourceStale(v.record, sourceHash);
  if (st.stale) {
    return {
      ok: true,
      valid: false,
      status: STATUSES.STALE,
      verdict: v.verdict === 'invalid' ? 'invalid' : v.verdict,
      stale: true,
      reasons: uniq(v.reasons.concat(st.reasons)),
      evidenceId: v.evidenceId,
      record: v.record,
      checked: v.checked,
    };
  }
  return Object.assign({}, v, { stale: false });
}

// ── depolama ──────────────────────────────────────────────────────────────

function fsOf(opts) {
  return opts && opts.fs ? opts.fs : fsDefault;
}

function workspaceOf(opts) {
  const ws = opts && opts.workspace ? path.resolve(String(opts.workspace)) : '';
  return ws;
}

// runDirName — koşu kimliğini DİZİN adına çevirir. Normal kimlikler
// değişmez; Windows'ta geçersiz `:`/`/` gibi karakterler yüzde-kodlanır
// (alt ajan kimlikleri `kok:sub1@x1` biçimindedir). Kayıt gövdesindeki runId
// HAM kalır; yalnız depolama yolu kodlanır, `listRuns` geri çözer.
const PATH_UNSAFE = /[<>:"/\\|?*\u0000-\u001f]/;
function runDirName(runId) {
  const id = str(runId);
  return PATH_UNSAFE.test(id) ? encodeURIComponent(id) : id;
}

function runDirOf(workspace, runId) {
  return path.join(workspace, '.remona', 'evidence', 'browser', runDirName(runId));
}

function collectImages(images) {
  const out = new Map();
  const put = (width, phase, data, mime) => {
    if (!Number.isInteger(width) || PHASES.indexOf(phase) < 0) return;
    out.set(imageKey(width, phase), { data, mime: str(mime || SHOT_MIME).trim().toLowerCase() });
  };
  if (Array.isArray(images)) {
    for (const it of images) {
      if (!it || typeof it !== 'object') continue;
      put(Number(it.width), str(it.phase || it.stage || '').trim(), it.data || it.buffer || it.bytes, it.mime);
    }
    return out;
  }
  if (images && typeof images === 'object') {
    for (const key of Object.keys(images)) {
      const m = /^(\d{1,5}):(before|after)$/.exec(key);
      if (!m) continue;
      const v = images[key];
      if (Buffer.isBuffer(v)) put(Number(m[1]), m[2], v, SHOT_MIME);
      else if (v && typeof v === 'object') put(Number(m[1]), m[2], v.data || v.buffer || v.bytes, v.mime);
    }
  }
  return out;
}

function imagesByShot(viewports, buffers) {
  const out = {};
  for (const v of viewports) {
    for (const phase of PHASES) {
      const hit = buffers.get(imageKey(v.width, phase));
      if (hit) out[imageKey(v.width, phase)] = hit.data;
    }
  }
  return out;
}

// saveEvidence — yakalanan görüntüleri diske yazar, kaydı yan dosyaya koyar
// ve kaydı YAZMADAN ÖNCE doğrular (özetler baytlardan hesaplanır). Eksik
// görüntü hata değildir: kayıt `unverified` olarak yazılır (gerekçesiyle).
function saveEvidence(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fsImpl = fsOf(o);
  if (!fsImpl || typeof fsImpl.writeFileSync !== 'function' || typeof fsImpl.mkdirSync !== 'function') {
    return err('bad_fs', 'fs');
  }
  const workspace = workspaceOf(o);
  if (!workspace) return err('bad_workspace', 'workspace');
  const runId = str(o.runId).trim();
  if (!SAFE_ID.test(runId)) return err('bad_run_id', 'runId');

  let sourceHash = str(o.sourceHash).trim();
  if (!sourceHash && o.source !== undefined) {
    const src = evidence.hashSource(o.source);
    if (!src.ok) return src;
    sourceHash = src.hash;
  }

  const buffers = collectImages(o.images);
  for (const key of buffers.keys()) {
    const width = Number(key.split(':')[0]);
    if (REQUIRED_WIDTHS.indexOf(width) < 0) return err('unsupported_width', 'images', { width });
    const hit = buffers.get(key);
    if (hit.mime !== SHOT_MIME) return err('mime_unsupported', 'images', { key });
    if (!pngOk(hit.data)) return err('not_png', 'images', { key });
  }

  const viewports = REQUIRED_WIDTHS.map((width) => {
    const shot = (phase) => {
      const hit = buffers.get(imageKey(width, phase));
      if (!hit) return null;
      return { sha256: sha256(hit.data), mime: SHOT_MIME, ref: shotRef(runDirName(runId), width, phase) };
    };
    return { width, before: shot('before'), after: shot('after') };
  });

  const made = makeRecord({
    runId,
    chatId: o.chatId,
    url: o.url,
    viewports,
    steps: o.steps,
    verdict: o.verdict,
    sourceHash,
    criterionId: o.criterionId,
    // Saat modüle girmez: `recordedAt` çağırandan gelir (yoksa 0). Aynı girdi
    // aynı kaydı ve aynı kimliği üretir.
    recordedAt: o.recordedAt,
  });
  if (!made.ok) return made;

  // Yazmadan ÖNCE kendi kapısından geçir: `pass` iddiası ancak baytların
  // özetleri tutuyorsa yazılır.
  const selfCheck = verifyRecord(made.record, { images: imagesByShot(made.record.viewports, buffers) });
  if (!selfCheck.ok) return selfCheck;
  if (selfCheck.status === STATUSES.INVALID) {
    return err('sha256_mismatch', 'images', { reasons: selfCheck.reasons });
  }

  const dir = runDirOf(workspace, runId);
  // Aynı koşuda TEK kayıt: görüntü dosya adları genişlik+aşamadır; ikinci bir
  // kayıt öncekinin görüntülerini sessizce ezerdi.
  let existing = [];
  try { existing = fsImpl.readdirSync(dir); } catch { existing = []; }
  for (const f of Array.isArray(existing) ? existing : []) {
    if (!/^bev1-[0-9a-f]{16}\.json$/.test(f)) continue;
    if (f !== made.record.evidenceId + '.json') {
      return err('evidence_exists', 'runId', { existing: f.replace(/\.json$/, '') });
    }
  }

  try {
    fsImpl.mkdirSync(dir, { recursive: true });
  } catch (e) {
    return err('mkdir_failed', 'workspace', { detail: str(e && e.message) });
  }

  const files = [];
  try {
    for (const v of made.record.viewports) {
      for (const phase of PHASES) {
        const shot = v[phase];
        if (!shot) continue;
        const hit = buffers.get(imageKey(v.width, phase));
        fsImpl.writeFileSync(path.join(dir, v.width + '-' + phase + '.png'), hit.data);
        files.push(shot.ref);
      }
    }
    const sidecar = path.join(dir, made.record.evidenceId + '.json');
    fsImpl.writeFileSync(sidecar, JSON.stringify(made.record, null, 2), 'utf8');
    return {
      ok: true,
      record: made.record,
      verdict: made.verdict,
      reasons: made.reasons,
      dir,
      sidecar,
      files,
    };
  } catch (e) {
    return err('write_failed', 'fs', { detail: str(e && e.message) });
  }
}

function readJson(fsImpl, file) {
  try {
    const text = fsImpl.readFileSync(file, 'utf8');
    return { ok: true, value: JSON.parse(String(text)) };
  } catch (e) {
    return { ok: false, error: str(e && e.message) };
  }
}

function loadShot(fsImpl, workspace, ref) {
  const clean = safeRef(ref);
  if (!clean) return { ok: false, code: 'ref_invalid' };
  const file = path.join(workspace, clean.split('/').join(path.sep));
  try {
    const buf = fsImpl.readFileSync(file);
    return Buffer.isBuffer(buf) ? { ok: true, data: buf, file } : { ok: false, code: 'image_unreadable' };
  } catch (e) {
    return { ok: false, code: e && e.code === 'ENOENT' ? 'image_missing' : 'image_unreadable' };
  }
}

function readRecordFiles(fsImpl, workspace, runId) {
  const dir = runDirOf(workspace, runId);
  let names = [];
  try { names = fsImpl.readdirSync(dir).filter((f) => /^bev1-[0-9a-f]{16}\.json$/.test(String(f))); }
  catch { names = []; }
  names.sort();
  return { dir, names };
}

// readOne — yan dosyayı okur, görüntüleri yükler ve kaydı DEĞERLENDİRİR.
function readOne(o, dir, file, current) {
  const fsImpl = fsOf(o);
  const workspace = workspaceOf(o);
  const sidecarRel = ROOT_REL + '/' + o.runId + '/' + file;
  const parsed = readJson(fsImpl, path.join(dir, String(file)));
  if (!parsed.ok) {
    return {
      ok: true,
      evidenceId: String(file).replace(/\.json$/, ''),
      runId: str(o.runId),
      status: STATUSES.INVALID,
      verdict: 'invalid',
      valid: false,
      stale: false,
      reasons: ['bad_json'],
      record: null,
      sidecar: sidecarRel,
    };
  }
  const raw = parsed.value && parsed.value.record && typeof parsed.value.record === 'object'
    ? parsed.value.record : parsed.value;
  const storedId = str(raw && raw.evidenceId).trim();
  const made = makeRecord(raw);
  if (!made.ok) {
    return {
      ok: true,
      evidenceId: storedId,
      runId: str(o.runId),
      status: STATUSES.INVALID,
      verdict: 'invalid',
      valid: false,
      stale: false,
      reasons: ['bad_record'],
      record: null,
      sidecar: sidecarRel,
      error: made.error,
    };
  }
  // Yan dosyadaki KİMLİK, içerikten yeniden türetilenle aynı olmalı. `makeRecord`
  // kimliği kendisi yazar; karşılaştırma için ÖNCEKİ değer saklanır (aksi
  // hâlde oynanmış yan dosya kendi kendini doğrular).
  if (!storedId || storedId !== made.record.evidenceId) {
    return {
      ok: true,
      evidenceId: storedId || made.record.evidenceId,
      runId: str(o.runId),
      status: STATUSES.INVALID,
      verdict: 'invalid',
      valid: false,
      stale: false,
      reasons: ['tampered'],
      record: null,
      sidecar: sidecarRel,
    };
  }
  const images = {};
  const extra = [];
  const inline = {};
  for (const v of made.record.viewports) {
    for (const phase of PHASES) {
      const shot = v[phase];
      if (!shot) continue;
      const got = loadShot(fsImpl, workspace, shot.ref);
      if (got.ok) {
        images[imageKey(v.width, phase)] = got.data;
        if (o.inline === true) {
          inline[imageKey(v.width, phase)] = 'data:' + SHOT_MIME + ';base64,' + got.data.toString('base64');
        }
      } else {
        extra.push(got.code + ':' + v.width + ':' + phase);
      }
    }
  }
  const ev = evaluate(made.record, current, { runId: o.runId, images });
  const reasons = uniq((ev.reasons || []).concat(extra));
  let status = ev.status;
  let verdict = ev.verdict;
  if (extra.length && status === STATUSES.VALID) {
    status = STATUSES.INVALID;
    verdict = 'invalid';
  }
  const item = {
    ok: true,
    evidenceId: made.record.evidenceId,
    runId: made.record.runId,
    criterionId: made.record.criterionId || '',
    url: made.record.url,
    recordedAt: made.record.recordedAt || 0,
    sourceHash: made.record.sourceHash,
    status,
    verdict,
    valid: status === STATUSES.VALID,
    stale: status === STATUSES.STALE,
    reasons,
    record: made.record,
    sidecar: sidecarRel,
  };
  if (o.inline === true) item.images = inline;
  return item;
}

function currentOf(o) {
  if (!o) return null;
  if (o.currentSourceHash !== undefined) return { sourceHash: o.currentSourceHash };
  if (o.current !== undefined) return o.current;
  return null;
}

// readRun — bir koşunun TÜM kanıt kayıtlarını okur (yan dosya sırasına göre).
function readRun(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fsImpl = fsOf(o);
  const workspace = workspaceOf(o);
  if (!workspace) return err('bad_workspace', 'workspace');
  const runId = str(o.runId).trim();
  if (!SAFE_ID.test(runId)) return err('bad_run_id', 'runId');
  const { dir, names } = readRecordFiles(fsImpl, workspace, runId);
  const current = currentOf(o);
  const items = names.map((f) => readOne(Object.assign({}, o, { runId }), dir, f, current));
  const counts = { valid: 0, stale: 0, invalid: 0, unverified: 0, pass: 0, fail: 0 };
  for (const it of items) {
    if (hasOwn(counts, it.status)) counts[it.status] += 1;
    if (it.verdict === 'pass') counts.pass += 1;
    else if (it.verdict === 'fail') counts.fail += 1;
  }
  return { ok: true, runId, total: items.length, counts, items };
}

function readEvidence(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const workspace = workspaceOf(o);
  if (!workspace) return err('bad_workspace', 'workspace');
  const runId = str(o.runId).trim();
  if (!SAFE_ID.test(runId)) return err('bad_run_id', 'runId');
  const id = str(o.evidenceId).trim();
  if (!/^bev1-[0-9a-f]{16}$/.test(id)) return err('evidence_not_found', 'evidenceId');
  const dir = runDirOf(workspace, runId);
  const file = id + '.json';
  let names = [];
  try { names = fsOf(o).readdirSync(dir); } catch { names = []; }
  if (Array.isArray(names) && names.indexOf(file) < 0) return err('evidence_not_found', 'evidenceId');
  return readOne(o, dir, file, currentOf(o));
}

// listRuns — kayıt bulunan koşu kimlikleri (CLI `remona browserevidence`).
function listRuns(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fsImpl = fsOf(o);
  const workspace = workspaceOf(o);
  if (!workspace) return err('bad_workspace', 'workspace');
  const dir = path.join(workspace, '.remona', 'evidence', 'browser');
  let names = [];
  try { names = fsImpl.readdirSync(dir); } catch { names = []; }
  const runs = (Array.isArray(names) ? names : [])
    .map((n) => {
      const s = String(n);
      if (s.indexOf('%') < 0) return s;
      try { return decodeURIComponent(s); } catch { return s; }
    })
    .filter((n) => SAFE_ID.test(String(n)))
    .sort();
  return { ok: true, runs };
}

module.exports = {
  SCHEMA,
  REQUIRED_WIDTHS,
  PHASES,
  VERDICTS,
  STATUSES,
  ID_PREFIX,
  ROOT_REL,
  sha256,
  safeRef,
  shotRef,
  describeReason,
  verdictText,
  statusText,
  makeRecord,
  verifyRecord,
  evaluate,
  sourceStale,
  saveEvidence,
  readRun,
  readEvidence,
  listRuns,
  runDirOf,
  imageKey,
};
