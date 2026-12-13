// reMona — KULLANICI kural katmanı (ANA SÜREÇ).
//
// NEDEN: `providers/model-rules.js` kural motoruna iki katman ekler:
//   1. kullanıcının kendi yazdığı kurallar (dosya),
//   2. arayüzdeki "bu model için elle yetenek" ayarlarının (`mset`) kurala
//      dönüşmesi.
// Model diyaloğu (renderer/providers.js) ayarları `mset` olarak kaydeder;
// ajan döngüsü, görsel kapısı ve sıkıştırma eşiği aynı bildirimi buradan okur.
//
// KURAL SIRASI (sondaki ezer):
//   yerleşik (providers/model-rules.json)
//   → arayüzden türetilen (bu dosya, `mset`/`ctx`)
//   → kullanıcı dosyası (~/.remona/model-rules.json)
// Kullanıcı dosyası sonda çünkü elle yazılmış bir istisna, arayüzün ürettiği
// kuraldan daha bilinçli bir bildirimdir.
//
// BOZUK DOSYA DÜŞMEZ: kullanıcı dosyası bir iyileştirmedir, uygulamanın
// açılmasının önkoşulu değil. Okuma/ayrıştırma hatası `ok:false` + `error`
// olarak döner, katman boş kalır ve çağıran günlüğe yazabilir.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { appPath, adoptHome } = require('./appdir');
const modelRules = require('./model-rules');

const FILE_NAME = 'model-rules.json';
const FORMAT_VERSION = 1;

// Sınırlar gateway.js `modelCtx` ve store.js `sanitizeMSet` ile AYNI olmak
// zorunda: arayüz 8192 yazıp kural 8192 kabul ederken store 0 sayarsa iki
// katman aynı modelde farklı bağlam gösterir.
const CTX_MIN = 1024;
const CTX_MAX = 1e9;
const MAXOUT_MAX = 1e6;
const LEVELS_MAX = 12;
const LEVEL_CHARS = 24;

// userRulesPath — ~/.remona/model-rules.json (ev dizini katmanı).
function userRulesPath(home) {
  const base = home != null && String(home) ? String(home) : os.homedir();
  // appdir.adoptHome okuma yolundan çağrılır (yerleşik desen): eski `.remona`
  // kökündeki mcp.json/skills taşınırken bu dosya da aynı kökü paylaşır.
  adoptHome(base);
  return appPath(base, FILE_NAME);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function clipText(v, max) {
  const t = String(v == null ? '' : v).trim();
  return t.length > max ? t.slice(0, max) : t;
}

// ── okuma ──────────────────────────────────────────────────────────────────

// normalizeRuleList — ham listeyi motora verilebilir hâle getirir. Her kural
// TEK BAŞINA denenir: bozuk bir kural iyi olanları düşürmez (dosyanın tamamı
// çöpe gitmez), hata listesi çağırana döner.
function normalizeRuleList(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const rules = [];
  const errors = [];
  for (let i = 0; i < list.length; i++) {
    const rule = list[i];
    if (!isPlainObject(rule)) { errors.push(`#${i}: kural nesne değil`); continue; }
    try {
      modelRules.createModelRules([rule]);
      rules.push(rule);
    } catch (e) {
      errors.push(`#${i}: ` + String((e && e.message) || e).slice(0, 160));
    }
  }
  return { rules, errors };
}

// readRulesFile — dosyayı okur. Dosya yoksa `ok:true, rules:[]` (ilk kurulum
// normaldir, hata değildir); bozuksa `ok:false` + `error`.
function readRulesFile(home) {
  const file = userRulesPath(home);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, path: file, rules: [], errors: [], exists: false };
    return { ok: false, path: file, rules: [], errors: [], error: String((e && e.message) || e) };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, path: file, rules: [], errors: [], error: 'geçersiz JSON: ' + String((e && e.message) || e).slice(0, 160) };
  }
  const raw = Array.isArray(data) ? data : (isPlainObject(data) && Array.isArray(data.rules) ? data.rules : null);
  if (!raw) return { ok: false, path: file, rules: [], errors: [], error: 'beklenen biçim: { "rules": [ ... ] }' };
  const norm = normalizeRuleList(raw);
  return {
    ok: true,
    path: file,
    exists: true,
    rules: norm.rules,
    errors: norm.errors,
    ...(data.version !== undefined ? { version: data.version } : {}),
  };
}

// writeRulesFile — atomik yazma (tmp + rename): yarısı yazılmış bir kural
// dosyası, sonraki açılışta tüm kullanıcı kurallarını kaybettirirdi.
function writeRulesFile(rules, home) {
  const norm = normalizeRuleList(rules);
  if (norm.errors.length) return { ok: false, path: userRulesPath(home), rules: norm.rules, errors: norm.errors, error: 'geçersiz kural: ' + norm.errors[0] };
  const file = userRulesPath(home);
  const body = JSON.stringify({
    version: FORMAT_VERSION,
    note: 'reMona kullanıcı model kuralları — yerleşik kuralları ezer; bozuk kural yok sayılır.',
    rules: norm.rules,
  }, null, 2) + '\n';
  const tmp = file + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, body, 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, path: file, rules: norm.rules, written: norm.rules.length };
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* tmp yoktu ya da kilitli: asıl hata aşağıda */ }
    return { ok: false, path: file, rules: norm.rules, error: String((e && e.message) || e) };
  }
}

// ── arayüz ayarlarından (mset) kural türetme ───────────────────────────────

// ruleConfigFromModelSettings — `mset` + `ctx` → kural `config` nesnesi.
// Yalnız AÇIKÇA verilmiş alanlar yazılır: eksik alan "bildirim yok" demektir
// (kural katmanı üç durumlu sözleşmeyi bozmaz).
function ruleConfigFromModelSettings(mset, ctx) {
  const ms = isPlainObject(mset) ? mset : {};
  const config = {};
  const props = {};

  const ctxValue = Number(ms.ctx !== undefined ? ms.ctx : ctx);
  if (Number.isFinite(ctxValue) && ctxValue >= CTX_MIN && ctxValue <= CTX_MAX) {
    props.contextWindow = Math.round(ctxValue);
  }

  const inputs = isPlainObject(ms.inputs) ? ms.inputs : null;
  if (inputs) {
    const inputFormat = {};
    if (typeof inputs.image === 'boolean') inputFormat.supportsImage = inputs.image;
    if (typeof inputs.video === 'boolean') inputFormat.supportsVideo = inputs.video;
    if (typeof inputs.pdf === 'boolean') inputFormat.supportsPdf = inputs.pdf;
    if (Object.keys(inputFormat).length) props.inputFormat = inputFormat;
  }

  const caps = isPlainObject(ms.caps) ? ms.caps : null;
  if (caps) {
    if (caps.structured === true) props.supportsJsonSchemaOutput = true;
    if (caps.webSearch === true) props.supportsNativeWebSearch = true;
    if (caps.midSystem === true) props.supportsMidConversationSystem = true;
  }

  if (Object.keys(props).length) config.properties = props;

  const optionSpecs = {};
  if (Array.isArray(ms.levels) && ms.levels.length) {
    const seen = new Set();
    const values = [];
    for (const raw of ms.levels) {
      const lv = clipText(raw, LEVEL_CHARS).toLowerCase();
      if (!lv || seen.has(lv)) continue;
      seen.add(lv);
      values.push(lv);
      if (values.length >= LEVELS_MAX) break;
    }
    if (values.length) optionSpecs.reasoningLevel = { values };
  }
  const maxOut = Number(ms.maxOut);
  if (Number.isFinite(maxOut) && maxOut > 0 && maxOut <= MAXOUT_MAX) {
    optionSpecs.maxOutputTokens = { max: Math.round(maxOut) };
  }
  if (Object.keys(optionSpecs).length) config.optionSpecs = optionSpecs;

  return config;
}

// ruleFromModelSettings — tek model için `manual-provider-model` kuralı.
// Bildirilecek alan yoksa null (boş kural listeyi kirletmez).
function ruleFromModelSettings(providerId, modelId, mset, ctx) {
  const pid = clipText(providerId, 120);
  const mid = clipText(modelId, 200);
  if (!pid || !mid) return null;
  const config = ruleConfigFromModelSettings(mset, ctx);
  if (!Object.keys(config).length) return null;
  return {
    type: 'manual-provider-model',
    providerId: pid,
    modelId: mid,
    note: 'Arayüzdeki model ayarlarından türetildi (' + pid + ' · ' + mid + ')',
    config,
  };
}

// derivedRulesFromProviders — store'daki sağlayıcı listesi → kural listesi.
// `providers` store.providers() çıktısıdır: her kayıtta `id` ve `models[]`
// (her modelde `id`, `ctx`, `mset`).
function derivedRulesFromProviders(providers) {
  const out = [];
  for (const p of Array.isArray(providers) ? providers : []) {
    if (!isPlainObject(p)) continue;
    const models = Array.isArray(p.models) ? p.models : [];
    for (const m of models) {
      if (!isPlainObject(m)) continue;
      const rule = ruleFromModelSettings(p.id, m.id, m.mset, m.ctx);
      if (rule) out.push(rule);
    }
  }
  return out;
}

// ── kurulum ────────────────────────────────────────────────────────────────

let lastState = {
  builtin: 0,
  derived: 0,
  file: 0,
  path: '',
  errors: [],
  fileError: '',
  installedAt: 0,
};

// install — kullanıcı katmanını motora bağlar. `providers` verilirse arayüz
// kuralları da türetilir. Dönen durum arayüzde/günlükte gösterilebilir.
function install(providers, home) {
  const read = readRulesFile(home);
  const derived = derivedRulesFromProviders(providers);
  const errors = read.errors.slice();
  if (read.error) errors.push(read.error);
  let installed = { builtin: 0, user: 0 };
  try {
    installed = modelRules.setUserRules(derived.concat(read.rules), { derived: derived.length, file: read.rules.length });
  } catch (e) {
    // setUserRules kendi içinde de düşmez; buraya gelmesi programlama hatasıdır
    // ve sessiz kalmamalı.
    errors.push('kurulum: ' + String((e && e.message) || e).slice(0, 160));
    installed = modelRules.setUserRules([], { derived: 0, file: 0 });
  }
  lastState = {
    builtin: installed.builtin,
    derived: derived.length,
    file: read.rules.length,
    path: read.path || userRulesPath(home),
    exists: !!read.exists,
    errors,
    fileError: read.error || '',
    installedAt: Date.now(),
  };
  return lastState;
}

function state() {
  return lastState;
}

// saveUserFileRules — dosyayı yazar ve katmanı YENİDEN kurar. `providers`
// çağıranda hazırsa türetilen kurallar da tazelenir.
function saveUserFileRules(rules, providers, home) {
  const written = writeRulesFile(rules, home);
  const st = install(providers, home);
  return { ...written, state: st };
}

module.exports = {
  FILE_NAME,
  FORMAT_VERSION,
  userRulesPath,
  readRulesFile,
  writeRulesFile,
  normalizeRuleList,
  ruleConfigFromModelSettings,
  ruleFromModelSettings,
  derivedRulesFromProviders,
  install,
  saveUserFileRules,
  state,
};
