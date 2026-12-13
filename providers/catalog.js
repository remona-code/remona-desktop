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

module.exports = { PRESETS, VENDOR_PRESETS, CUSTOM_PRESETS, preset, createProvider, publicProvider, supportsLocalAgent, hasCredential, supportsOAuth, isHidden, mainFirst, rendererPresets, visibleProviders };
