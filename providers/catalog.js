// reMona — sağlayıcı kataloğu.
//
// IDE bir sağlayıcı süreci çalıştırmaz: yalnızca "sağlayıcı" (uç nokta +
// anahtar) tanımlar ve konuşur. Katalogda yalnız genel uyumlu uç ön ayarları
// yer alır: reMona Platform, Özel Uç Nokta (/v1/chat/completions), Özel
// İleti Ucu (/v1/messages) ve Yerel Uç Nokta (127.0.0.1:11434/v1).
// Kullanıcı istediği herhangi bir BYOK / yerel ucu kendi adresiyle ekleyebilir.
//
// Kayıt alanları:
//   kind    'Chat Completions'    → istekler olduğu gibi Chat Completions uyumlu uca gider
//           'Messages' → /v1/chat/completions istekleri /v1/messages'a çevrilir
//   auth    'bearer' | 'x-api-key' | 'none'
//   baseUrl KÖK adres (ör. https://remona.net/v1 veya yerel sunucu kökü)
//
// `agent: true` → uç nokta /v1/agent/run (araç döngüsü) sunuyor: coder koşusu
// oraya proxy'lenir; aksi hâlde döngü istemcide koşar (providers/agent.js).
'use strict';

// C12 — sağlayıcı uyum matrisi: presetlerin yetenek BEYANI burada durur;
// karar tek yerde (providers/provider-compat.js) verilir. `compat` alanı
// görünürlük içindir (publicProvider), istek kapısı aynı alanları kayıttan
// türetir; ikinci bir kural kopyası yoktur.
const providerCompat = require('./provider-compat');

// Üçüncü taraf ticari firma ön ayarları bilinçli olarak bulunmaz; geriye uyumluluk
// için boş dizi dışa açılır.
const VENDOR_PRESETS = [];

// Genel ve platform ön ayarları: kullanıcı adresi/anahtarı kendisi verir.
const CUSTOM_PRESETS = [
  {
    id: 'remona-platform',
    label: 'reMona Platform',
    hint: 'remona.net — hesapla giriş veya API anahtarı (sk-rmn-…)',
    baseUrl: 'https://remona.net/v1',
    kind: 'openai',
    auth: 'bearer',
    keyHint: 'sk-rmn-…',
    keyLabel: 'Platform anahtarı',
    vision: true,
    agent: false,
    // platform: coder turları `x-remona-mode: coder` ile işaretlenir (platform
    // Coder paketi pencerelerini buna göre ölçer) ve kullanım pencereleri
    // /v1/account'tan okunup arayüzde gösterilir.
    platform: true,
    oauth: true,
    // C12: mağaza beş yeteneği de sunar; kota /v1/account pencerelerinden gelir.
    compat: { stream: 'full', tools: 'full', cancel: 'full', vision: 'full', quota: 'full', feed: 'account' },
    note: 'reMona Platform: konsoldan anahtar alın (sk-rmn-…) ya da <b>reMona hesabınızla OAuth ile giriş yapın</b> — tarayıcıda onay verirsiniz, uygulama yalnız kısa ömürlü bir jeton saklar. Model listesi /v1/models\'tan gelir. Coder döngüsü yerelde koşar ve kullanım pencereleri Ayarlar → İstatistik ekranında görünür.',
    // Başlangıç listesi: ağa ulaşılmadan önce seçici boş kalmasın.
    fallbackModels: [
      { id: 'remona-pro', name: 'reMona Pro', ctx: 1000000, vision: true },
      { id: 'remona-fast', name: 'reMona Fast', ctx: 1000000, vision: true },
      { id: 'remona-reason', name: 'reMona Reason', ctx: 1048576, vision: true },
    ],
  },
  {
    id: 'custom',
    label: 'Özel uç nokta (Chat Completions)',
    hint: '/v1/chat/completions uyumlu herhangi bir HTTP sunucusu',
    baseUrl: '',
    kind: 'openai',
    auth: 'bearer',
    keyHint: 'gerekmiyorsa boş bırakın',
    keyOptional: true,
    vision: true,
    agent: false,
    allowAgent: true,
    // C12: akış/araç/iptal protokolde; görsel uç metasına bağlı; kota penceresi
    // yok — yalnız yanıt usage alanı taşırsa kullanım görünür.
    compat: { stream: 'full', tools: 'full', cancel: 'full', vision: 'partial', quota: 'partial', feed: 'usage' },
    note: 'Standart /v1/chat/completions ve /v1/models uçlarını sunan herhangi bir özel ya da uzak sunucu. Ajan koşusunu işaretlerseniz istek /v1/agent/run ucuna gider.',
  },
  {
    id: 'custom-messages',
    label: 'Özel uç nokta (Messages API)',
    hint: '/v1/messages biçimini kullanan özel HTTP sunucusu',
    baseUrl: '',
    kind: 'anthropic',
    auth: 'x-api-key',
    keyHint: 'API anahtarı',
    keyOptional: false,
    vision: true,
    agent: false,
    // C12: Messages protokolü akış/araç/iptal/görsel sunar; kota penceresi yok.
    compat: { stream: 'full', tools: 'full', cancel: 'full', vision: 'partial', quota: 'partial', feed: 'usage' },
    note: 'İstekler /v1/messages protokolüne çevrilir (x-api-key kimlik başlığı).',
  },
  {
    id: 'local',
    label: 'Yerel uç nokta',
    hint: 'http://127.0.0.1:11434/v1 — yerel model sunucusu (anahtarsız)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    kind: 'openai',
    auth: 'none',
    keyHint: '',
    keyOptional: true,
    vision: true,
    agent: false,
    // C12: yerel uçta akış/araç/iptal protokolde; görsel model kaydına bağlı;
    // kota feed'i YOK — yokluk "sıfır" diye raporlanmaz.
    compat: { stream: 'full', tools: 'full', cancel: 'full', vision: 'partial', quota: 'none', feed: 'none' },
    note: 'Aynı makinede çalışan herhangi bir yerel /v1 sunucusu (anahtar gerektirmez).',
  },
];

const PRESETS = [...VENDOR_PRESETS, ...CUSTOM_PRESETS];
const BY_ID = new Map(PRESETS.map((p) => [p.id, p]));

// preset — ön ayar kimliğinden kaydı çözer (bilinmeyen kimlik null döner).
function preset(id) {
  return BY_ID.get(String(id || '')) || null;
}

// createProvider — katalogdaki ön ayardan yeni bir sağlayıcı kaydı üretir.
// (kimlik ve anahtar ekleme/doğrulama providers/store.js'te yapılır)
function createProvider(presetId, overrides = {}) {
  const p = preset(presetId);
  if (!p) return null;
  const now = Date.now();
  return {
    id: overrides.id || '',
    preset: p.id,
    name: overrides.name || p.label,
    baseUrl: String(overrides.baseUrl || p.baseUrl || '').trim(),
    kind: p.kind,
    auth: p.auth,
    keyHint: p.keyHint || '',
    keyOptional: p.keyOptional === true,
    vision: overrides.vision === undefined ? p.vision !== false : overrides.vision === true,
    agent: overrides.agent === undefined ? p.agent === true : overrides.agent === true,
    platform: p.platform === true || overrides.platform === true,
    hidden: p.hidden === true && overrides.hidden !== false,
    enabled: overrides.enabled !== false,
    models: Array.isArray(overrides.models) ? overrides.models : (p.fallbackModels || []).slice(),
    modelsFetchedAt: 0,
    lastTest: null,
    createdAt: now,
    updatedAt: now,
  };
}

// supportsLocalAgent — coder (araç döngüsü) bu sağlayıcıda İSTEMCİDE koşabilir
// mi? Özel uçta kullanıcı "ajan koşusu sunuyor" işaretlediyse istek o uca
// proxy'lenir; diğer uyumlu uçlarda döngü ana süreçte koşar (providers/agent.js).
function supportsLocalAgent(p) {
  if (!p) return false;
  if (p.agent === true) return false;
  return p.kind === 'openai' || p.kind === 'anthropic';
}

// ── B09 · üç başlangıç yolu ────────────────────────────────────────────────
//
// Yerel model · kendi anahtarı · reMona hesabı. Üç yol AYNI örnek göreve
// çıkar; çözümleme TEK yerde durur: arayüz (ilk açılış + Ayarlar) ve komut
// satırı bu fonksiyonu çağırır, hiçbir yüzey kendi "hazır mı" kuralını yazmaz.
//
// Sözleşme — resolveStartPath({ path, baseUrl, apiKey, model, account }) →
//   { ok, path, accountRequired, reason, reasonCode,
//     provider: { preset, name, baseUrl, kind, auth, apiKey, ... } | null,
//     existingProviderId, model }
//
// Sessiz geçiş YOKTUR: hesap yolu jeton taşımıyorsa `ok:false` +
// reasonCode `login_required` döner; yerel ya da anahtarlı yola düşülmez.
const START_PATHS = [
  { id: 'local', presetId: 'local', accountRequired: false },
  { id: 'own-key', presetId: 'custom', accountRequired: false },
  { id: 'account', presetId: 'remona-platform', accountRequired: true },
];

// START_REASONS metinleri komut satırında da görünür (orada çeviri yok).
// Arayüz aynı nedeni reasonCode üzerinden kendi sözlüğünden gösterir.
const START_REASONS = {
  unknown_path: 'bilinmeyen başlangıç yolu',
  not_loopback: 'yerel yol yalnız bu makinedeki uca bağlanır (127.0.0.1:… ya da localhost)',
  base_url_required: 'adres gerekli (https://…/v1)',
  invalid_url: 'geçersiz adres — http(s)://… biçiminde olmalı',
  key_required: 'API anahtarı gerekli',
  plain_http: 'anahtar düz http ile yalnız bu makinedeki bir uca gönderilebilir (https kullanın)',
  login_required: 'giriş gerekli — reMona hesabı bağlı değil',
};

function startFailure(path, reasonCode, accountRequired = false) {
  return {
    ok: false,
    path: String(path || ''),
    accountRequired: accountRequired === true,
    reasonCode,
    reason: START_REASONS[reasonCode] || 'başlangıç yolu çözülemedi',
    provider: null,
    existingProviderId: '',
    model: '',
  };
}

// normalizeStartUrl — kök adres; yalnız http(s), sonda "/" temizlenir.
function normalizeStartUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  return s;
}

// isLoopbackStartUrl — adres BU makineye mi işaret ediyor? Yerel yol yalnız
// loopback kabul eder: "yerel model" sözü ağdaki başka bir sunucuya kaymaz.
function isLoopbackStartUrl(raw) {
  try {
    const h = new URL(String(raw)).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

// startPathId — komut satırı kısaltmaları (local / own-key / account).
function startPathId(value) {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'local' || v === 'yerel') return 'local';
  if (v === 'own-key' || v === 'ownkey' || v === 'kendi-anahtar' || v === 'key') return 'own-key';
  if (v === 'account' || v === 'hesap' || v === 'remona-account' || v === 'remona') return 'account';
  return '';
}

// resolveStartPath — seçilen yolu çalıştırılabilir sağlayıcı yapılandırmasına
// çevirir. Kayıt YAZMAZ (depo çağıranın işidir); yalnız karar verir.
function resolveStartPath(choice) {
  const c = choice && typeof choice === 'object' ? choice : {};
  const pathId = startPathId(c.path || c.id);
  if (!pathId) return startFailure('', 'unknown_path');
  const model = String(c.model || '').trim();

  if (pathId === 'local') {
    const lp = preset('local');
    const rawUrl = String(c.baseUrl || '').trim();
    let baseUrl = lp.baseUrl;
    if (rawUrl) {
      baseUrl = normalizeStartUrl(rawUrl);
      if (!baseUrl) return startFailure('local', 'invalid_url');
    }
    if (!isLoopbackStartUrl(baseUrl)) return startFailure('local', 'not_loopback');
    return {
      ok: true,
      path: 'local',
      accountRequired: false,
      reasonCode: '',
      reason: '',
      provider: {
        preset: lp.id,
        name: String(c.name || lp.label).trim().slice(0, 80) || lp.label,
        baseUrl,
        kind: 'openai',
        auth: 'none',
        apiKey: '',
        keyOptional: true,
        vision: true,
        agent: false,
        platform: false,
        models: model ? [{ id: model }] : [],
      },
      existingProviderId: '',
      model,
    };
  }

  if (pathId === 'own-key') {
    const cp = preset('custom');
    const rawUrl = String(c.baseUrl || '').trim();
    if (!rawUrl) return startFailure('own-key', 'base_url_required');
    const baseUrl = normalizeStartUrl(rawUrl);
    if (!baseUrl) return startFailure('own-key', 'invalid_url');
    // Anahtar düz http ile yalnız bu makineye gidebilir (store ile aynı kural).
    if (!/^https:/i.test(baseUrl) && !isLoopbackStartUrl(baseUrl)) {
      return startFailure('own-key', 'plain_http');
    }
    const apiKey = String(c.apiKey || '').trim().slice(0, 400);
    if (!apiKey || /^[•*]{4,}$/.test(apiKey)) return startFailure('own-key', 'key_required');
    return {
      ok: true,
      path: 'own-key',
      accountRequired: false,
      reasonCode: '',
      reason: '',
      provider: {
        preset: cp.id,
        name: String(c.name || cp.label).trim().slice(0, 80) || cp.label,
        baseUrl,
        kind: 'openai',
        auth: 'bearer',
        apiKey,
        keyOptional: false,
        vision: true,
        agent: false,
        platform: false,
        models: model ? [{ id: model }] : [],
      },
      existingProviderId: '',
      model,
    };
  }

  // reMona hesabı: OAuth jetonu YOKSA açık ret — başka yola düşülmez.
  const acc = c.account && typeof c.account === 'object' ? c.account : {};
  const token = String(acc.token || acc.accessToken || '').trim();
  const connected = acc.connected === true || !!token;
  if (!connected) {
    const failure = startFailure('account', 'login_required', true);
    failure.existingProviderId = String(c.existingProviderId || '');
    return failure;
  }
  const rp = preset('remona-platform');
  return {
    ok: true,
    path: 'account',
    accountRequired: false,
    reasonCode: '',
    reason: '',
    provider: {
      preset: rp.id,
      name: String(c.name || rp.label).trim().slice(0, 80) || rp.label,
      baseUrl: rp.baseUrl,
      kind: 'openai',
      auth: 'bearer',
      apiKey: '',
      keyOptional: false,
      vision: true,
      agent: false,
      platform: true,
      models: model ? [{ id: model }] : (rp.fallbackModels || []).slice(),
    },
    existingProviderId: String(c.existingProviderId || ''),
    model,
  };
}

// hasCredential — sağlayıcı istek atabilir durumda mı?
function hasCredential(p) {
  if (!p) return false;
  if (p.auth === 'none' || p.keyOptional === true) return true;
  if (String(p.apiKey || '').trim()) return true;
  if (p.keyLocked === true) return true;
  return !!(p.oauth && (p.oauth.accessToken || p.oauth.locked));
}

// supportsOAuth — kayıt, reMona Platform sitesine OAuth ile giriş yapabilir mi?
function supportsOAuth(p) {
  if (!p) return false;
  return (preset(p.preset) || {}).oauth === true;
}

// isHidden — kayıt/ön ayar arayüzde gizli mi?
function isHidden(p) {
  if (!p) return false;
  if (p.hidden === true || p.hidden === false) return p.hidden;
  return (preset(p.preset) || {}).hidden === true;
}

// rendererPresets — "Sağlayıcı ekle" kataloğu: gizli ön ayarlar çıkarılır.
function rendererPresets() {
  return PRESETS.filter((p) => p.hidden !== true);
}

function mainFirst(records) {
  const list = Array.isArray(records) ? records.slice() : [];
  list.sort((a, b) => Number(b && b.platform === true) - Number(a && a.platform === true));
  return list;
}

function visibleProviders(records) {
  return mainFirst((Array.isArray(records) ? records : []).filter((p) => p && !isHidden(p)));
}

// publicProvider — renderer'a giden görünüm: API anahtarı ASLA yer almaz.
function publicProvider(p) {
  if (!p) return null;
  return {
    id: p.id,
    preset: p.preset,
    name: p.name,
    baseUrl: p.baseUrl,
    kind: p.kind,
    enabled: p.enabled !== false,
    hidden: isHidden(p),
    vision: p.vision !== false,
    agent: p.agent === true,
    localAgent: supportsLocalAgent(p),
    platform: p.platform === true,
    // C12 — uyum satırı: her bağlantı için beş yeteneğin durumu ve gerekçesi
    // (kota feed'i dahil). Arayüz/CLI aynı görünümü okur; istek kapısı kararı
    // providers/provider-compat.js'te verir.
    compat: providerCompat.describe(p),
    hasKey: !!p.apiKey || p.keyLocked === true,
    keyLocked: p.keyLocked === true,
    oauthSupported: supportsOAuth(p),
    oauth: (p.oauth && (p.oauth.accessToken || p.oauth.locked))
      ? {
        connected: true,
        account: p.oauth.account || '',
        scope: p.oauth.scope || '',
        expiresAt: p.oauth.expiresAt || 0,
        locked: p.oauth.locked === true,
      }
      : null,
    keyHint: p.keyHint || '',
    keyLabel: (preset(p.preset) || {}).keyLabel || 'API anahtarı',
    keyOptional: p.keyOptional === true || (preset(p.preset) || {}).keyOptional === true,
    allowAgent: (preset(p.preset) || {}).allowAgent === true,
    note: (preset(p.preset) || {}).note || '',
    models: Array.isArray(p.models)
      ? p.models.map((m) => {
        const out = { id: m.id, name: m.name || m.id };
        if (typeof m.vision === 'boolean') out.vision = m.vision;
        if (m.effort && typeof m.effort === 'object') out.effort = m.effort;
        if (m.protocol) out.protocol = m.protocol;
        if (Number(m.ctx) >= 1024) out.ctx = Math.round(m.ctx);
        if (m.price && typeof m.price === 'object') out.price = m.price;
        if (Array.isArray(m.unitPrices) && m.unitPrices.length) out.unitPrices = m.unitPrices;
        if (m.free === true) out.free = true;
        if (m.priced === false) out.priced = false;
        if (typeof m.toolCall === 'boolean') out.toolCall = m.toolCall;
        if (typeof m.reasoning === 'boolean') out.reasoning = m.reasoning;
        if (Number(m.maxOutput) >= 256) out.maxOutput = Math.round(m.maxOutput);
        if (m.enabled === false) out.enabled = false;
        if (m.mset && typeof m.mset === 'object') out.mset = m.mset;
        return out;
      })
      : [],
    modelsFetchedAt: p.modelsFetchedAt || 0,
    lastTest: p.lastTest || null,
  };
}

module.exports = {
  PRESETS, VENDOR_PRESETS, CUSTOM_PRESETS, preset, createProvider, publicProvider,
  supportsLocalAgent, hasCredential, supportsOAuth, isHidden, mainFirst, rendererPresets, visibleProviders,
  // B09 — üç başlangıç yolu (tek çözümleme noktası).
  START_PATHS, START_REASONS, startPathId, normalizeStartUrl, isLoopbackStartUrl, resolveStartPath,
};
