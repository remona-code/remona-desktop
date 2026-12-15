// reMona — EKRANDAN GÖREV (D14, SAF, BAĞIMSIZ).
//
// Amaç: plan §11 D14 kabulünü TEK yerde uygulamak:
//
//   "Seçilen öğe ekran genişliği, erişilebilir adı ve yeniden üretim
//    adımlarıyla kaydolur. Hassas alan görüntüden çıkarılır."
//
// GİRDİ (tarayıcı seçimi — browser/observe.js yalnız METAVERİ geçirir)
//   { selector, role, accessibleName?, text?, label?, tag,
//     rect?, viewport:{width,height}, url,
//     steps:[{action,target,value?}],
//     field?:{type,autocomplete,name}, type?, autocomplete?, name?,
//     screenshot?:{maskedRef?|ref?|pixelsRef?, masked?, dataUrl?},
//     twoWidths?: {widths:[390,1280], sourceHash?, evidenceId?} | [390,1280],
//     sourceHash?, chatId? }
//
// ÇIKTI
//   { ok, status:'complete'|'incomplete', record|null, reasons[], masked[],
//     derived }
//
// KAYIT (JSON; `taskId` içerikten türetilir)
//   { schema, taskId, title,
//     element:{selector,role,accessibleName,tag,derived},
//     viewport:{width,height},
//     steps:[{action,target,value?}],
//     evidence:{twoWidths, screenshotRef, masked, maskedFields},
//     sourceHash, chatId? }
//
// KURALLAR
//   1. Eksik erişilebilir ad, rol, seçici ya da görünüm → `incomplete` +
//      gerekçe; ASLA tahmin edilmiş görev. Erişilebilir ad yoksa metin/etiket
//      yedeği kullanılır ve `derived` işaretlenir (ad yine de zorunludur).
//   2. Hassas alan (password, hidden, autocomplete cc-*/one-time-code, adı sır
//      desenine uyan alan) görüntüde maskelenmek ZORUNDADIR: yalnız maskeli
//      görüntü başvurusu saklanır; ham `dataUrl` kayda GİRMEZ. `masked[]`
//      neyin maskelendiğini adlandırır (alan + gerekçe).
//   3. Adımlar sıralı ve tekrarsızdır; her adımda `action` + `target` vardır.
//      Hassas öğeye yazılan değer `[MASKED]` olur; ham değer kayıttan ve
//      kayda yazılan her dosyadan silinir (sentinel kuralı).
//   4. İki genişlikli C09 kaydından gelen seçimde `sourceHash` + genişlikler
//      bağlanır; eksik/geçersiz bağ `incomplete`dır (tahmin yok).
//   5. `taskId` içerikten türetilir; aynı girdi aynı kimliği üretir. Saat
//      modüle girmez (deterministik).
//
// Bağımlılıksızdır: yalnız `crypto`/`fs`/`path` yerleşikleri ve B08
// (`providers/redact.js`) yüklenir. Ağ, Electron, tarayıcı YOKTUR; canlı
// yakalama çağıranın işidir (renderer/browser.js + browser/observe.js).
'use strict';

const crypto = require('crypto');
const fsDefault = require('fs');
const path = require('path');
// B08 — tek maskeleme kuralı; burada ikinci bir desen ailesi kurulmaz.
const redactDefault = require('./redact');

const SCHEMA = 1;
const ID_PREFIX = 'etask1-';
const STATUSES = Object.freeze({ COMPLETE: 'complete', INCOMPLETE: 'incomplete' });
const ROOT_REL = '.remona/element-tasks';
// C09 ile AYNI iki genişlik: seçim o kayıttan geldiyse bağ buradadır.
const REQUIRED_WIDTHS = Object.freeze([390, 1280]);
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;
const TASK_ID_RE = /^etask1-[0-9a-f]{16}$/;

const LIMITS = Object.freeze({
  selector: 300,
  name: 200,
  text: 400,
  tag: 40,
  role: 60,
  url: 2000,
  sourceHash: 200,
  ref: 300,
  chatId: 120,
  steps: 100,
  action: 40,
  target: 300,
  value: 300,
  title: 200,
});

// Sır ADI taşıyan erişilebilir adlar. Geniş tutulur: şüphede maskele.
// (B08'in İngilizce alan listesi + Türkçe arayüz sözcükleri.)
const SECRET_NAME_RE = /(?:password|passwd|pwd|parola|şifre|sifre|cvv|cvc|cvc2|card\s*number|kart\s*(?:no|numarası|numarasi)|secret|token|otp|one[- ]?time|doğrulama\s*kodu|dogrulama\s*kodu|verification\s*code|api[\s_-]*key|güvenlik\s*kodu|guvenlik\s*kodu)/i;
// Otomatik doldurma sınıfları: kart (cc-*) ve tek kullanımlık kod.
const SECRET_AUTOCOMPLETE_RE = /^(?:cc-.*|one-time-code|current-password|new-password)$/i;

const REASON_TEXT = Object.freeze({
  selector_missing: 'seçici yok',
  role_missing: 'erişilebilir rol yok',
  name_missing: 'erişilebilir ad yok',
  tag_missing: 'öğe türü yok',
  viewport_missing: 'görünüm ölçüsü yok',
  viewport_invalid: 'görünüm ölçüsü geçersiz',
  steps_empty: 'yeniden üretim adımı yok',
  step_invalid: 'adım geçersiz (action + target zorunlu)',
  screenshot_missing: 'seçim görüntüsü yok',
  screenshot_unmasked: 'hassas alan maskelenmemiş (ham görüntü kaydedilmez)',
  two_widths_invalid: 'iki genişlik bağı geçersiz (390 + 1280)',
  source_unbound: 'kaynak sürümü bağlanmamış',
  source_mismatch: 'kaynak sürümü çelişkili',
  bad_chat_id: 'sohbet kimliği geçersiz',
});

const MASK_TEXT = Object.freeze({
  password: 'parola alanı',
  hidden: 'gizli alan',
  secret_name: 'adı sır desenine uyan alan',
  value: 'hassas değer',
  screenshot: 'görüntü',
});

function err(error, field) {
  return { ok: false, error, field: field || '' };
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function str(v) {
  return v == null ? '' : String(v);
}

function controlFree(s) {
  return !/[\u0000-\u001f]/.test(s);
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

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

// safeText — kırpılmış, denetim karakterlerinden arındırılmış, B08'den geçmiş
// metin. Uzunluk tavanı alan başına (LIMITS) uygulanır.
function safeText(v, max, redact, stats) {
  const s = str(v).trim();
  if (!s || !controlFree(s)) return '';
  const clean = redact ? redact.redactText(s, stats) : s;
  return clean.length > max ? clean.slice(0, max) : clean;
}

// safeRef — saklanan görüntü yolu: denetim karakterleri ve `data:` yasak
// (ham görüntü kayda giremez). Yol mutlak olabilir: masaüstü kaydı userData'ya
// yazar; kayıt yalnız BAŞVURU taşır.
function safeRef(v, redact, stats) {
  let ref = str(v).trim().replace(/\\/g, '/');
  if (!ref || ref.length > LIMITS.ref || !controlFree(ref)) return '';
  if (/^data:/i.test(ref)) return '';
  if (redact) ref = redact.redactText(ref, stats);
  return ref;
}

// classifyField — hassas alan sınıflandırıcısı. Girdi alanın TÜRÜ, otomatik
// doldurma sınıfı ve erişilebilir adıdır; DEĞERİ asla okunmaz.
function classifyField(field) {
  const f = field && typeof field === 'object' ? field : {};
  const type = str(f.type).trim().toLowerCase();
  const auto = str(f.autocomplete).trim().toLowerCase();
  const name = str(f.name == null ? f.accessibleName : f.name).trim();
  const reasons = [];
  if (type === 'password') reasons.push('password');
  if (type === 'hidden') reasons.push('hidden');
  if (auto && SECRET_AUTOCOMPLETE_RE.test(auto)) reasons.push('autocomplete:' + auto);
  if (name && SECRET_NAME_RE.test(name)) reasons.push('secret_name');
  return uniq(reasons);
}

function describeReason(code) {
  const parts = str(code).split(':');
  const base = REASON_TEXT[parts[0]] || parts[0] || 'bilinmeyen';
  const extra = parts.slice(1).join(':');
  return extra ? base + ' (' + extra + ')' : base;
}

function maskLabel(reason) {
  const parts = str(reason).split(':');
  if (parts[0] === 'autocomplete') return 'otomatik doldurma: ' + parts.slice(1).join(':');
  return MASK_TEXT[parts[0]] || parts[0];
}

// normalizeSteps — sıra KORUNUR, birebir tekrarlar atılır. Her adımda
// action + target zorunludur; ilk bozuk adım `{ok:false, badIndex}` döner
// (fail-closed: bozuk adım sessizce "adım var" sayılmaz).
function normalizeSteps(raw) {
  if (raw == null) return { ok: true, steps: [], badIndex: -1 };
  if (!Array.isArray(raw)) return { ok: false, error: 'bad_steps', badIndex: -1 };
  if (raw.length > LIMITS.steps) return { ok: false, error: 'too_many_steps', badIndex: -1 };
  const steps = [];
  const seen = new Set();
  for (let i = 0; i < raw.length; i += 1) {
    const s = raw[i];
    if (!s || typeof s !== 'object' || Array.isArray(s)) return { ok: false, error: 'bad_step', badIndex: i };
    const action = str(s.action).trim();
    const target = str(s.target).trim();
    if (!action || action.length > LIMITS.action || !controlFree(action)) {
      return { ok: false, error: 'bad_step_action', badIndex: i };
    }
    if (!target || target.length > LIMITS.target || !controlFree(target)) {
      return { ok: false, error: 'bad_step_target', badIndex: i };
    }
    let value;
    if (s.value !== undefined && s.value !== null) {
      value = str(s.value);
      if (value.length > LIMITS.value || !controlFree(value)) {
        return { ok: false, error: 'bad_step_value', badIndex: i };
      }
    }
    const key = action + '\u0000' + target + '\u0000' + (value === undefined ? '' : value);
    if (seen.has(key)) continue;
    seen.add(key);
    steps.push(value === undefined ? { action, target } : { action, target, value });
  }
  return { ok: true, steps, badIndex: -1 };
}

// maskStepValues — hassas öğeye yazılan değer maskelenir. Değer kaydın
// hiçbir yerinde görünmez; `masked[]` gerekçeyi adlandırır.
function maskStepValues(steps, selector, sensitive, mask) {
  const out = [];
  const masked = [];
  const seen = new Set();
  const put = (step) => {
    const key = step.action + '\u0000' + step.target + '\u0000' + (hasOwn(step, 'value') ? step.value : '');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(step);
  };
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (hasOwn(s, 'value') && sensitive.length && s.target === selector) {
      put({ action: s.action, target: s.target, value: mask });
      masked.push({ field: 'steps[' + i + '].value', reason: 'value' });
      continue;
    }
    put(s);
  }
  return { steps: out, masked };
}

// scrubSecrets — ham hassas değerleri kaydın HER dizesinden siler. B08
// redaksiyonu tek başına bilinmeyen bir sentinel değeri yakalayamaz; bu yüzden
// değerin kendisi toplanır ve birebir değiştirilir. Savunma derinliği: kayıt
// ham değeri taşımaz, taşısa bile burada silinir.
function scrubSecrets(value, secrets, mask, depth) {
  const d = depth || 0;
  if (d > 8) return mask;
  if (typeof value === 'string') {
    let out = value;
    for (const secret of secrets) {
      if (!secret) continue;
      out = out.split(secret).join(mask);
    }
    return out;
  }
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((x) => scrubSecrets(x, secrets, mask, d + 1));
  const out = {};
  for (const k of Object.keys(value)) out[k] = scrubSecrets(value[k], secrets, mask, d + 1);
  return out;
}

function normalizeWidths(raw) {
  const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.widths) ? raw.widths : null);
  if (!list) return null;
  const out = [];
  const seen = new Set();
  for (const v of list) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 10000) return null;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  out.sort((a, b) => a - b);
  if (out.length !== REQUIRED_WIDTHS.length) return null;
  for (let i = 0; i < REQUIRED_WIDTHS.length; i += 1) {
    if (out[i] !== REQUIRED_WIDTHS[i]) return null;
  }
  return out;
}

// body — kimliğin tek kaynağı: kanonik alanlar. `taskId` HESAPLANMIŞ değerdir.
function body(record) {
  return {
    schema: SCHEMA,
    title: record.title,
    element: {
      selector: record.element.selector,
      role: record.element.role,
      accessibleName: record.element.accessibleName,
      tag: record.element.tag,
      derived: record.element.derived === true,
    },
    viewport: { width: record.viewport.width, height: record.viewport.height },
    steps: (Array.isArray(record.steps) ? record.steps : []).map((s) => (
      hasOwn(s, 'value') ? { action: s.action, target: s.target, value: s.value }
        : { action: s.action, target: s.target }
    )),
    evidence: {
      twoWidths: Array.isArray(record.evidence.twoWidths) ? record.evidence.twoWidths.slice() : null,
      screenshotRef: record.evidence.screenshotRef,
      masked: record.evidence.masked === true,
      maskedFields: (record.evidence.maskedFields || []).slice(),
    },
    sourceHash: record.sourceHash || '',
    chatId: record.chatId || '',
  };
}

// buildTask — ham seçimden görev kaydı. Eksik alan HATA değildir: `incomplete`
// durumu + gerekçeler döner; kayıt ÜRETİLMEZ (tahmin edilmiş görev yok).
function buildTask(raw, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const redact = o.redact && typeof o.redact.redactText === 'function' ? o.redact : redactDefault;
  const mask = str(redact.MASK || redactDefault.MASK || '[MASKED]');
  const stats = o.stats && typeof o.stats === 'object' ? o.stats : null;
  const d = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!d) return err('bad_selection', 'selection');

  const reasons = [];
  const masked = [];

  const selector = safeText(d.selector, LIMITS.selector, redact, stats);
  if (!selector) reasons.push('selector_missing');
  const tag = safeText(d.tag, LIMITS.tag, redact, stats);
  if (!tag) reasons.push('tag_missing');
  const role = safeText(d.role, LIMITS.role, redact, stats);
  if (!role) reasons.push('role_missing');

  // Erişilebilir ad ÖNCELİKLİDİR; yoksa etiket/metin yedeği kullanılır ve
  // `derived` işaretlenir. İkisi de yoksa görev üretilmez.
  let accessibleName = safeText(d.accessibleName, LIMITS.name, redact, stats);
  let derived = false;
  let nameSource = accessibleName ? 'provided' : '';
  if (!accessibleName) {
    accessibleName = safeText(d.label, LIMITS.name, redact, stats);
    if (accessibleName) { derived = true; nameSource = 'label'; }
  }
  if (!accessibleName) {
    accessibleName = safeText(d.text, LIMITS.text, redact, stats);
    if (accessibleName) { derived = true; nameSource = 'text'; }
  }
  if (!accessibleName) reasons.push('name_missing');

  const vp = d.viewport && typeof d.viewport === 'object' ? d.viewport : null;
  const vw = vp ? Number(vp.width) : NaN;
  const vh = vp ? Number(vp.height) : NaN;
  if (!vp) reasons.push('viewport_missing');
  else if (!Number.isInteger(vw) || !Number.isInteger(vh) || vw < 1 || vh < 1 || vw > 10000 || vh > 10000) {
    reasons.push('viewport_invalid');
  }

  // Hassas alan sınıflandırması: tür + autocomplete + erişilebilir ad.
  const field = d.field && typeof d.field === 'object' ? d.field : {};
  const sensitive = classifyField({
    type: field.type !== undefined ? field.type : d.type,
    autocomplete: field.autocomplete !== undefined ? field.autocomplete : d.autocomplete,
    name: accessibleName || str(field.name) || str(d.name),
  });
  for (const r of sensitive) masked.push({ field: 'element', reason: r });
  // Hassas alanın adı GÖVDE METNİNDEN türetildiyse metin değer olabilir:
  // kayda ham metin yerine maske yazılır (ad yine kayıtlı, sır değil).
  if (sensitive.length && nameSource === 'text' && accessibleName) {
    accessibleName = mask;
    masked.push({ field: 'element.accessibleName', reason: 'value' });
  }

  const stepsMade = normalizeSteps(d.steps);
  if (!stepsMade.ok) reasons.push('step_invalid:' + stepsMade.badIndex);
  const normalized = stepsMade.ok ? stepsMade.steps : [];
  if (!normalized.length) reasons.push('steps_empty');
  const maskedSteps = maskStepValues(normalized, selector, sensitive, mask);
  for (const m of maskedSteps.masked) masked.push(m);

  // Görüntü: ham dataUrl ASLA kayda girmez; yalnız başvuru saklanır. Hassas
  // alan varsa başvurunun maskeli olduğu AÇIKÇA işaretlenmelidir (fail-closed).
  const shot = d.screenshot && typeof d.screenshot === 'object' ? d.screenshot : null;
  // `pixelsRef` de bir başvurudur (descriptor sözleşmesi); ham bayt değildir.
  const rawRef = shot ? safeRef(shot.maskedRef || shot.ref || shot.pixelsRef, redact, stats) : '';
  let screenshotRef = rawRef;
  let imageMasked = false;
  if (sensitive.length) {
    if (!shot) reasons.push('screenshot_missing');
    else if (!rawRef || shot.masked !== true) reasons.push('screenshot_unmasked');
    else {
      imageMasked = true;
      masked.push({ field: 'screenshot', reason: 'screenshot' });
    }
  } else if (!shot || !rawRef) {
    reasons.push('screenshot_missing');
  } else {
    imageMasked = shot.masked === true;
  }

  // İki genişlikli C09 bağı: seçim o kayıttan geldiyse sourceHash + genişlikler
  // birlikte bağlanır. Eksik bağ tahminle doldurulmaz.
  const two = d.twoWidths || d.capture || null;
  let twoWidths = null;
  let sourceHash = safeText(d.sourceHash, LIMITS.sourceHash, redact, stats);
  if (two) {
    twoWidths = normalizeWidths(two);
    if (!twoWidths) reasons.push('two_widths_invalid');
    const bound = safeText(two.sourceHash, LIMITS.sourceHash, redact, stats);
    if (!bound) reasons.push('source_unbound');
    if (sourceHash && bound && sourceHash !== bound) reasons.push('source_mismatch');
    if (!sourceHash) sourceHash = bound;
  }

  let chatId = '';
  if (d.chatId !== undefined && d.chatId !== null && str(d.chatId).trim() !== '') {
    chatId = str(d.chatId).trim();
    if (!SAFE_ID.test(chatId)) reasons.push('bad_chat_id');
  }

  const uniqueReasons = uniq(reasons);
  if (uniqueReasons.length) {
    return {
      ok: true,
      status: STATUSES.INCOMPLETE,
      record: null,
      reasons: uniqueReasons,
      masked,
      derived,
    };
  }

  // Ham hassas değerler: maskelenen adım değerleri + çağıranın açıkça
  // bildirdikleri. Kayıt bu değerlerin hiçbirini taşımaz.
  const secrets = [];
  for (let i = 0; i < normalized.length; i += 1) {
    if (!hasOwn(normalized[i], 'value')) continue;
    if (maskedSteps.masked.some((m) => m.field === 'steps[' + i + '].value')) secrets.push(normalized[i].value);
  }
  if (Array.isArray(d.sensitiveValues)) {
    for (const v of d.sensitiveValues) if (str(v)) secrets.push(str(v));
  }
  if (str(d.value)) secrets.push(str(d.value));

  let record = {
    schema: SCHEMA,
    taskId: '',
    title: accessibleName.length > LIMITS.title ? accessibleName.slice(0, LIMITS.title) : accessibleName,
    element: { selector, role, accessibleName, tag, derived },
    viewport: { width: vw, height: vh },
    steps: maskedSteps.steps,
    evidence: {
      twoWidths,
      screenshotRef,
      masked: imageMasked,
      maskedFields: uniq(masked.map((m) => m.reason)),
    },
    sourceHash,
  };
  if (chatId) record.chatId = chatId;

  // Savunma derinliği: B08 + bilinen ham değerler. Kimlik SONRADAN hesaplanır
  // (temizlenmiş gövdeden), böylece aynı girdi aynı kimliği üretir.
  record = scrubSecrets(record, uniq(secrets), mask);
  record.taskId = ID_PREFIX + sha256(JSON.stringify(body(record))).slice(0, 16);

  return {
    ok: true,
    status: STATUSES.COMPLETE,
    record,
    reasons: [],
    masked,
    derived,
  };
}

// ── depolama (fs ENJEKTE edilir) ──────────────────────────────────────────

function fsOf(opts) {
  return opts && opts.fs ? opts.fs : fsDefault;
}

function workspaceOf(opts) {
  return opts && opts.workspace ? path.resolve(String(opts.workspace)) : '';
}

function taskFile(workspace, taskId) {
  return path.join(workspace, '.remona', 'element-tasks', taskId + '.json');
}

// saveTask — YALNIZ tam kaydı yazar (`incomplete` çağrısı reddedilir). Aynı
// kimlik aynı kayıttır; ikinci yazma bayt bayt aynı içeriği üretir.
function saveTask(result, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const r = result && typeof result === 'object' ? result : null;
  if (!r || !r.record || r.status !== STATUSES.COMPLETE) {
    return err('incomplete', 'record');
  }
  const taskId = str(r.record.taskId).trim();
  if (!TASK_ID_RE.test(taskId)) return err('bad_task_id', 'taskId');
  const fsImpl = fsOf(o);
  const workspace = workspaceOf(o);
  if (!workspace) return err('bad_workspace', 'workspace');
  if (!fsImpl || typeof fsImpl.writeFileSync !== 'function' || typeof fsImpl.mkdirSync !== 'function') {
    return err('bad_fs', 'fs');
  }
  const dir = path.join(workspace, '.remona', 'element-tasks');
  const file = taskFile(workspace, taskId);
  try {
    fsImpl.mkdirSync(dir, { recursive: true });
    fsImpl.writeFileSync(file, JSON.stringify(r.record, null, 2), 'utf8');
  } catch (e) {
    return err('write_failed', 'fs');
  }
  return { ok: true, path: file, ref: ROOT_REL + '/' + taskId + '.json', record: r.record };
}

// readTask — yan dosyayı okur ve KİMLİĞİ yeniden doğrular (oynama sessiz
// kalmaz). Görüntü çözümlenmez; kayıt yalnız başvuru taşır.
function readTask(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fsImpl = fsOf(o);
  const workspace = workspaceOf(o);
  if (!workspace) return err('bad_workspace', 'workspace');
  const taskId = str(o.taskId).trim();
  if (!TASK_ID_RE.test(taskId)) return err('bad_task_id', 'taskId');
  let text;
  try {
    text = fsImpl.readFileSync(taskFile(workspace, taskId), 'utf8');
  } catch {
    return err('task_not_found', 'taskId');
  }
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch {
    return err('bad_json', 'taskId');
  }
  const stored = str(parsed && parsed.taskId).trim();
  // Kimlik gövdeden yeniden türetilir: yan dosya oynanmışsa tutmaz.
  const copy = Object.assign({}, parsed, { taskId: '' });
  const expected = ID_PREFIX + sha256(JSON.stringify(body(copy))).slice(0, 16);
  if (stored !== expected) return { ok: false, error: 'tampered', field: 'taskId' };
  return { ok: true, record: parsed };
}

function listTasks(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fsImpl = fsOf(o);
  const workspace = workspaceOf(o);
  if (!workspace) return err('bad_workspace', 'workspace');
  let names = [];
  try { names = fsImpl.readdirSync(path.join(workspace, '.remona', 'element-tasks')); } catch { names = []; }
  const tasks = (Array.isArray(names) ? names : [])
    .map((f) => str(f))
    .filter((f) => /^etask1-[0-9a-f]{16}\.json$/.test(f))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
  return { ok: true, tasks };
}

module.exports = {
  SCHEMA,
  ID_PREFIX,
  STATUSES,
  ROOT_REL,
  REQUIRED_WIDTHS,
  LIMITS,
  classifyField,
  describeReason,
  maskLabel,
  normalizeSteps,
  normalizeWidths,
  buildTask,
  saveTask,
  readTask,
  listTasks,
};
