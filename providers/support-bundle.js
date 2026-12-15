// reMona — REDAKTE DESTEK/TANI PAKETİ (B08).
//
// Neden ayrı modül: sahadaki bir arıza için kullanıcıdan "günlükleri gönder"
// demek, API anahtarlarının ve sohbet içeriğinin paketle dışarı çıkması riskini
// taşır. Bu paket VARSAYILAN OLARAK yalnız sırları maskelenmiş yapılandırmayı,
// sağlayıcı ENVANTERİNİ (anahtar değerleri yok), son günlük satırlarını ve koşu
// DEFTER ÖZETİNİ (kimlik/sayı, istem/cevap yok) taşır.
//
// Electron'a bağımlı DEĞİLDİR: ana süreç yol, sürüm, günlük kuyruğu ve koşu
// özetini geçirir; modül saf Node ile JSON yazar. Zip bağımlılığı yok.
//
// Redaksiyon TEK modülden gelir (providers/redact.js). Bu dosyada ikinci bir
// desen listesi yoktur.
'use strict';

const fs = require('fs');
const path = require('path');
const { MASK, createStats, redactText, redactDeep, SENSITIVE_KEY_RE } = require('./redact');

const FORMAT = 'remona-support-bundle';
const VERSION = 1;
const LOG_TAIL_MAX = 200;
const LOG_LINE_MAX = 2000;
const RUN_IDS_MAX = 100;
const RUNS_MAX = 500;

// Yapılandırma BEYAZ listesi. `automations` (istem metinleri), `visionBridge`
// (görüntü adayları) ve bilinmeyen alanlar DIŞARIDA: paket sohbet/istem içeriği
// taşımaz. `workspace` yalnız yoldur; yine de metin redaksiyonundan geçer.
const CONFIG_KEYS = [
  'defaultModel',
  'workspace',
  'effort',
  'search',
  'permMode',
  'permProfile',
  'planFirst',
  'fullAccessAsk',
  'guardian',
  'subagents',
  'computerUse',
  'imageGen',
  'terminal',
  'browser',
  'theme',
  'codeWrap',
  'chatWidth',
  'onboarded',
  'activeScreen',
];

function stringOf(v, max = 200) {
  return String(v == null ? '' : v).slice(0, max);
}

// sanitizeConfig — beyaz liste + derin redaksiyon. Dönen nesne yalnız
// yukarıdaki anahtarları taşır; sır adlı alanlar [MASKED] olur.
function sanitizeConfig(raw, stats) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of CONFIG_KEYS) {
    if (!(key in raw)) continue;
    let val = raw[key];
    // Tarayıcı URL'si sorgu dizesinde jeton taşıyabilir: yalnız genişlik kalır.
    if (key === 'browser' && val && typeof val === 'object') {
      out.browser = { width: Number(val.width) || 0 };
      continue;
    }
    out[key] = redactDeep(val, stats);
  }
  // Beyaz liste dışında kalan SIR ADLI alan düşürülmez, MASKELENİR: paketin
  // "sır maskelendi" sayacı görünür kalsın (değer yine taşınmaz).
  for (const key of Object.keys(raw)) {
    if (CONFIG_KEYS.includes(key) || key === 'automations' || key === 'visionBridge') continue;
    const val = raw[key];
    if (SENSITIVE_KEY_RE.test(key) && val !== '' && val != null) {
      out[key] = MASK;
      if (stats) stats.redactions = (Number(stats.redactions) || 0) + 1;
    }
  }
  return out;
}

// providerInventory — id/ad/adres/model + anahtarın YALNIZ varlık bilgisi.
// Girdi publicProvider olsa bile sır alanı gelirse maskelenir ve sayılır.
function providerInventory(list, stats) {
  const rows = [];
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p !== 'object') continue;
    const models = Array.isArray(p.models) ? p.models : [];
    const first = models.find((m) => m && m.id && m.enabled !== false) || models.find((m) => m && m.id);
    const rec = {
      id: stringOf(p.id, 80),
      name: redactText(stringOf(p.name, 120), stats),
      baseUrl: redactText(stringOf(p.baseUrl, 300), stats),
      kind: stringOf(p.kind, 20),
      enabled: p.enabled !== false,
      platform: p.platform === true,
      hasKey: p.hasKey === true || p.keyLocked === true || !!p.apiKey,
      model: first ? redactText(stringOf(first.id, 200), stats) : '',
      modelCount: models.length,
    };
    // Sır alanları: değeri taşınmaz; varlığı maskeyle görünür.
    if (p.apiKey !== undefined && p.apiKey !== '') {
      rec.apiKey = MASK;
      if (stats) stats.redactions = (Number(stats.redactions) || 0) + 1;
    }
    if (p.oauth) {
      rec.oauth = MASK;
      if (stats) stats.redactions = (Number(stats.redactions) || 0) + 1;
    }
    rows.push(rec);
    if (rows.length >= 100) break;
  }
  return rows;
}

// logLines — son N satır. Girdi `{kind,text,ts}` ya da düz metin olabilir
// (ana süreç bellek kuyruğunu geçirir). Her satır redaksiyondan geçer.
function logLines(tail, stats) {
  const list = Array.isArray(tail) ? tail.slice(-LOG_TAIL_MAX) : [];
  const out = [];
  for (const row of list) {
    if (typeof row === 'string') {
      out.push(redactText(row.slice(0, LOG_LINE_MAX), stats));
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const kind = stringOf(row.kind, 40) || 'main';
    let ts = '';
    const at = Number(row.ts);
    if (Number.isFinite(at) && at > 0) {
      try { ts = new Date(at).toISOString() + ' '; } catch { ts = ''; }
    }
    out.push(ts + '[' + kind + '] ' + redactText(stringOf(row.text, LOG_LINE_MAX), stats));
  }
  return out;
}

// runSummary — yalnız kimlik, sayaç ve boyut. İstem/cevap alanları (prompt,
// answer, output, messages) YAPISAL olarak dışarıda: paket sohbet taşımaz.
function runSummary(runs) {
  const rows = [];
  const byChat = {};
  let count = 0;
  for (const r of Array.isArray(runs) ? runs : []) {
    if (count >= RUNS_MAX) break;
    if (!r || typeof r !== 'object') continue;
    const runId = stringOf(r.runId, 120);
    if (!runId) continue;
    const chatId = stringOf(r.chatId, 80);
    count += 1;
    const bucket = chatId || '(genel)';
    byChat[bucket] = (byChat[bucket] || 0) + 1;
    if (rows.length < RUN_IDS_MAX) {
      rows.push({
        runId,
        chatId,
        v: Number(r.v) || 0,
        size: Number(r.size) || 0,
        mtime: Number(r.mtime) || 0,
      });
    }
  }
  return { count, byChat, ids: rows };
}

// buildSupportBundle — saf fonksiyon (test/denetim doğrudan çağırır).
function buildSupportBundle(input = {}, stats) {
  const st = stats || createStats();
  const app = (input.app && typeof input.app === 'object') ? input.app : {};
  const now = Number(input.now) > 0 ? Number(input.now) : Date.now();
  let generatedAt = '';
  try { generatedAt = new Date(now).toISOString(); } catch { generatedAt = ''; }
  return {
    format: FORMAT,
    version: VERSION,
    generatedAt,
    app: {
      name: 'reMona Desktop',
      version: redactText(stringOf(app.version, 40), st),
      platform: stringOf(app.platform || process.platform, 40),
      arch: stringOf(app.arch || process.arch, 40),
      node: stringOf(app.node || process.versions.node, 40),
      electron: redactText(stringOf(app.electron, 40), st),
    },
    // Nelerin DIŞARIDA olduğu paketin kendisinde yazılıdır: alıcı "sohbet
    // içeriği yok" bilgisini tahmin etmek zorunda kalmaz.
    contents: {
      config: true,
      providers: true,
      logs: true,
      runSummary: true,
      chatContent: false,
      prompts: false,
      answers: false,
      attachments: false,
      apiKeys: false,
    },
    config: sanitizeConfig(input.config, st),
    providers: providerInventory(input.providers, st),
    logs: logLines(input.logTail, st),
    runs: runSummary(input.runs),
    redactions: Number(st.redactions) || 0,
  };
}

// writeSupportBundle — atomik yazım (tmp + rename), 0600. Mutlak yol şart:
// göreli bir yol süreç cwd'sine göre sürpriz yere yazabilirdi.
function writeSupportBundle(input = {}) {
  const outPath = String(input.outPath || '').trim();
  if (!outPath || !path.isAbsolute(outPath)) {
    return { ok: false, error: 'mutlak çıktı yolu gerekli' };
  }
  const stats = createStats();
  const bundle = buildSupportBundle(input, stats);
  bundle.redactions = Number(stats.redactions) || 0;
  const body = JSON.stringify(bundle, null, 2);
  try {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const tmp = outPath + '.tmp';
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, outPath);
    return {
      ok: true,
      path: outPath,
      bytes: Buffer.byteLength(body),
      redactions: bundle.redactions,
      counts: {
        providers: bundle.providers.length,
        logs: bundle.logs.length,
        runs: bundle.runs.count,
      },
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

module.exports = {
  FORMAT,
  VERSION,
  LOG_TAIL_MAX,
  CONFIG_KEYS,
  sanitizeConfig,
  providerInventory,
  logLines,
  runSummary,
  buildSupportBundle,
  writeSupportBundle,
};
