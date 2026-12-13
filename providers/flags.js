// reMona — özellik bayrakları, bellek modu ve tarayıcı politikası (ANA SÜREÇ, saf).
//
// NEDEN: masaüstü yeni yetenekleri `experimentalFeature/list` ile KAPALI doğurur;
// bizde böyle bir katman yoktu (her yeni davranış doğrudan açıktı). Ayrıca
// oturum belleği tek moddu ve tarayıcı politikası kod içine gömülüydü.
//
// ÜÇ SÖZLEŞME:
//
// 1) BAYRAKLAR — `<ws>/.remona/flags.json`:
//      { "flags": { "fswatch": true, "reviewMode": false } }
//    · Tanımlı olmayan bayrak YOK SAYILIR ve `unknown` listesinde DÖNER
//      (sessiz yutma yok; çağıran günlüğe yazar).
//    · Değer yalnız boolean; başka tip yok sayılır.
//    · Varsayılanlar KAPALI (kapalı doğur, açıkça aç).
//
// 2) BELLEK MODU — 'full' | 'session' | 'off':
//    · full    → `memory` aracı diske yazar (bugünkü davranış),
//    · session → yazar ama SÜREÇ BELLEĞİNDE kalır (diske gitmez),
//    · off     → araç HİÇ sunulmaz.
//
// 3) TARAYICI POLİTİKASI — `<ws>/.remona/browser.json`:
//      { approvalMode, historyApprovalMode, fullCdpAccess, webmcp, enterpriseLock }
//    · enterpriseLock:true iken UI anahtarları PASİF; politika dosyası
//      kullanıcı ayarını EZER (masaüstü "disabled by enterprise policy" eşi).
//    · Bilinmeyen approvalMode 'ask' (fail-closed).

'use strict';

const fs = require('fs');
const path = require('path');

// ── 1. bayraklar ────────────────────────────────────────────────────────────

// Kayıtlı bayraklar: ad → { default, description, scope }.
// Yeni bir yetenek eklenirken BURAYA yazılır; bilinmeyen ad okunmaz.
const FLAGS = {
  fswatch: { default: true, description: 'Çalışma alanı dosya izleme (fs_changed)', scope: 'agent' },
  reviewMode: { default: true, description: 'İnceleme modu (/incele) — salt-okunur tur', scope: 'agent' },
  guardian: { default: true, description: 'Guardian onay denetçisi', scope: 'security' },
  forkChat: { default: true, description: 'Sohbet dallandırma', scope: 'chat' },
  pluginShare: { default: false, description: 'Eklenti paylaşım defteri', scope: 'plugins' },
  remoteSkills: { default: false, description: 'Uzak beceri indirme (sha256)', scope: 'skills' },
  windowsJob: { default: true, description: 'Windows Job Object kum havuzu', scope: 'security' },
  browserPolicy: { default: true, description: 'Tarayıcı politikası dosyası', scope: 'browser' },
};

const FLAGS_FILE = path.join('.remona', 'flags.json');

function flagDefaults() {
  const out = {};
  for (const [k, v] of Object.entries(FLAGS)) out[k] = v.default;
  return out;
}

// normalizeFlags — ham ayarı güvenli değerlere çevirir.
// Döner: { values, unknown: string[], coerced: string[] }
function normalizeFlags(raw) {
  const src = raw && typeof raw === 'object' ? (raw.flags && typeof raw.flags === 'object' ? raw.flags : raw) : {};
  const values = flagDefaults();
  const unknown = [];
  const coerced = [];
  for (const [k, v] of Object.entries(src)) {
    if (!Object.prototype.hasOwnProperty.call(FLAGS, k)) { unknown.push(k); continue; }
    if (typeof v !== 'boolean') { coerced.push(k); continue; }
    values[k] = v;
  }
  return { values, unknown, coerced };
}

// readFlags — çalışma alanındaki bayrak dosyasını okur (yoksa varsayılanlar).
function readFlags(workspace) {
  const ws = String(workspace || '');
  let raw = null;
  if (ws) {
    try { raw = JSON.parse(fs.readFileSync(path.join(ws, FLAGS_FILE), 'utf8')); } catch { raw = null; }
  }
  return normalizeFlags(raw);
}

function flagEnabled(workspace, name) {
  const { values } = readFlags(workspace);
  return values[name] === true;
}

// listFlags — Ayarlar için satır listesi.
function listFlags(workspace) {
  const { values } = readFlags(workspace);
  return Object.entries(FLAGS).map(([name, meta]) => ({
    name,
    enabled: values[name] === true,
    default: meta.default === true,
    description: meta.description,
    scope: meta.scope,
  }));
}

// ── 2. bellek modu ──────────────────────────────────────────────────────────

const MEMORY_MODES = ['full', 'session', 'off'];

function normalizeMemoryMode(raw) {
  const s = String(raw == null ? '' : raw).toLowerCase();
  return MEMORY_MODES.includes(s) ? s : 'full';
}

// memoryToolVisible — araç şemada görünür mü.
function memoryToolVisible(mode) {
  return normalizeMemoryMode(mode) !== 'off';
}

// memoryTarget — yazımın nereye gideceği: 'disk' | 'session' | 'none'.
function memoryTarget(mode) {
  const m = normalizeMemoryMode(mode);
  if (m === 'off') return 'none';
  if (m === 'session') return 'session';
  return 'disk';
}

// ── 3. tarayıcı politikası ──────────────────────────────────────────────────

const BROWSER_FILE = path.join('.remona', 'browser.json');
const APPROVAL_MODES = ['ask', 'auto', 'never'];

const BROWSER_DEFAULTS = {
  approvalMode: 'ask',
  historyApprovalMode: 'ask',
  fullCdpAccess: false,
  webmcp: false,
  enterpriseLock: false,
};

function normalizeBrowserPolicy(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const mode = (v) => (APPROVAL_MODES.includes(String(v)) ? String(v) : 'ask');
  return {
    approvalMode: mode(src.approvalMode),
    historyApprovalMode: mode(src.historyApprovalMode),
    fullCdpAccess: src.fullCdpAccess === true,
    webmcp: src.webmcp === true,
    enterpriseLock: src.enterpriseLock === true,
  };
}

function readBrowserPolicy(workspace) {
  const ws = String(workspace || '');
  let raw = null;
  if (ws) {
    try { raw = JSON.parse(fs.readFileSync(path.join(ws, BROWSER_FILE), 'utf8')); } catch { raw = null; }
  }
  return normalizeBrowserPolicy(raw);
}

// browserControlsLocked — UI anahtarları pasif mi (kurumsal kilit).
function browserControlsLocked(workspace) {
  return readBrowserPolicy(workspace).enterpriseLock === true;
}

module.exports = {
  FLAGS,
  FLAGS_FILE,
  flagDefaults,
  normalizeFlags,
  readFlags,
  flagEnabled,
  listFlags,
  MEMORY_MODES,
  normalizeMemoryMode,
  memoryToolVisible,
  memoryTarget,
  BROWSER_FILE,
  BROWSER_DEFAULTS,
  APPROVAL_MODES,
  normalizeBrowserPolicy,
  readBrowserPolicy,
  browserControlsLocked,
};
