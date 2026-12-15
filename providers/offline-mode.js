// reMona — ÇEVRİMDIŞI ÇALIŞMA PROFİLİ (D09, saf katman, TEK KARAR NOKTASI).
//
// NEDEN: "Çevrimdışı çalış" bir dilek değil, ölçülebilir bir söz olmalı. Bu
// modül, profil açıkken hangi uçların ve araçların reddedildiğini tek yerde
// tanımlar. Ağ geçidi (gateway.js) ve ajan döngüsü (agent.js) kendi kuralını
// YAZMAZ; karar buradan okunur.
//
// PROFİL: `{ enabled: true, allowLoopback: true }`
//   · enabled       → profil yürürlükte mi? (yalnız açık `true`; varsayılan kapalı)
//   · allowLoopback → loopback uçları serbest mi? (varsayılan `true`)
//
// YALNIZ LOOPBACK: `127.0.0.0/8`, `localhost`, `::1` (ve IPv4-eşlemli `::ffff:127.x`)
// kabul edilir. Bunun DIŞINDAKİ HER uç `external_endpoint` ile reddedilir.
// Ana bilgisayar ADI ÇÖZÜMLENEREK karar verilmez: `127.0.0.1.example.com` gibi
// bir ad loopback'e çözünse bile haricî sayılır (DNS kararı uygulamaya bırakılmaz).
//
// ENGELLENEN ARAÇLAR: web_search · web_fetch · browser · computer ·
// generate_image · video_project/video_storyboard/video_still/video_render ·
// design_ref · mcp_tools/list_mcp_resources/read_mcp_resource ve `mcp__*`
// ad alanındaki TÜM MCP araçları. Ret gerekçesi `network_tool_blocked`.
//
// DÜRÜST SINIR (uygulama düzeyi): bu modül uygulamanın KENDİ çağrılarını
// engeller. İşletim sistemi düzeyinde güvenlik duvarı/DNS yalıtımı SAĞLAMAZ;
// `bash` alt süreçleri, eklenti/MCP sunucuları, loopback sağlayıcının kendi
// yukarı akışı ve işletim sisteminin diğer süreçleri bu kapıdan geçmez.
// "Sistem düzeyinde desteklenen ortam" için bunlar da kapatılmalıdır
// (bkz. docs/CEVRIMDISI-PROFIL.md → "Uygulama düzeyi sınır").
//
// Bağımlılıksızdır (yalnız Node yerleşikleri); Electron'suz denetimler ve CLI
// aynı dosyayı yükler.
'use strict';

const PROFILE = 'offline';
const PROFILE_VERSION = 1;

// Loopback ana bilgisayar adları. `127.0.0.0/8` ayrıca sayısal olarak sınanır.
const LOOPBACK_HOSTS = Object.freeze(['localhost', '::1', '0:0:0:0:0:0:0:1']);

// Uygulamanın ağ kullanan araçları. `bash` BİLEREK listede değildir: alt süreç
// ağını uygulama düzeyinde güvenle sınırlayamayız (dürüst sınır belgede yazılı).
const NETWORK_TOOLS = Object.freeze([
  'web_search',
  'web_fetch',
  'browser',
  'computer',
  'generate_image',
  'video_project',
  'video_storyboard',
  'video_still',
  'video_render',
  'design_ref',
  'mcp_tools',
  'list_mcp_resources',
  'read_mcp_resource',
]);

// Modelin farklı yazımları aynı araca bağlanır (ajan döngüsündeki takma ad
// tablosunun ağla ilgili alt kümesi; kural burada bağımsız da geçerlidir).
const TOOL_ALIASES = Object.freeze({
  websearch: 'web_search',
  web_search: 'web_search',
  webfetch: 'web_fetch',
  web_fetch: 'web_fetch',
  browse: 'browser',
  web_browser: 'browser',
  browser: 'browser',
  computer: 'computer',
  image_gen: 'generate_image',
  imagegen: 'generate_image',
  create_image: 'generate_image',
  generate_image: 'generate_image',
});

const MCP_PREFIX = 'mcp__';

// ── yapılandırma ────────────────────────────────────────────────────────────

function boolOf(v) {
  if (v === true) return true;
  if (v === false) return false;
  return null;
}

// normalizeConfig — ham profili kararlı, güvenli modele çevirir.
//   · Nesne değilse (metin/sayı/dizi) GÜVENLİ TARAF: profil AÇIK sayılır ve
//     hata görünür kalır — yazım hatası sessizce "serbest"e dönmez.
//   · `enabled` yalnız açık `true` ile açılır; `false`/yok → kapalı.
//   · `allowLoopback` yalnız açık `false` ile kapanır (varsayılan `true`).
function normalizeConfig(raw) {
  if (raw === undefined || raw === null) {
    return { profile: PROFILE, version: PROFILE_VERSION, enabled: false, allowLoopback: true, error: '', source: 'default' };
  }
  if (typeof raw === 'boolean') {
    return { profile: PROFILE, version: PROFILE_VERSION, enabled: raw, allowLoopback: true, error: '', source: 'boolean' };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      profile: PROFILE,
      version: PROFILE_VERSION,
      enabled: true,
      allowLoopback: true,
      error: 'profil nesnesi değil — güvenli taraf: çevrimdışı açık',
      source: 'invalid',
    };
  }
  const enabled = boolOf(raw.enabled);
  const allowLoopback = boolOf(raw.allowLoopback);
  let error = '';
  if (enabled === null && raw.enabled !== undefined) error = 'enabled mantıksal değil — güvenli taraf: çevrimdışı açık';
  if (allowLoopback === null && raw.allowLoopback !== undefined) error = 'allowLoopback mantıksal değil — varsayılan true';
  return {
    profile: PROFILE,
    version: PROFILE_VERSION,
    // Mantıksal olmayan `enabled` GÜVENLİ tarafa düşer (açık).
    enabled: enabled === null ? true : enabled,
    allowLoopback: allowLoopback === null ? true : allowLoopback,
    error,
    source: 'object',
  };
}

function envBool(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim().toLowerCase();
  if (!s) return null;
  if (['1', 'true', 'on', 'yes', 'evet', 'açık', 'acik'].indexOf(s) >= 0) return true;
  if (['0', 'false', 'off', 'no', 'hayır', 'hayir', 'kapalı', 'kapali'].indexOf(s) >= 0) return false;
  return true; // tanınmayan değer: güvenli taraf (açık)
}

// fromEnv — uygulama düzeyi ana anahtar: `REMONA_OFFLINE=1`.
// `REMONA_OFFLINE_ALLOW_LOOPBACK=0` loopback'i de kapatır (daha sıkı mod).
function fromEnv(env) {
  const e = env && typeof env === 'object' ? env : {};
  const on = envBool(e.REMONA_OFFLINE);
  const loop = envBool(e.REMONA_OFFLINE_ALLOW_LOOPBACK);
  return normalizeConfig({
    enabled: on === null ? false : on,
    allowLoopback: loop === null ? true : loop,
  });
}

// resolveConfig — çağıranın verdiği değer nesne, mantıksal ya da getter
// (işlev) olabilir. Boş değer ortamdan okunur. Getter hata verirse GÜVENLİ
// taraf: çevrimdışı açık.
function resolveConfig(value, env) {
  let v = value;
  if (typeof v === 'function') {
    try { v = v(); } catch (e) {
      return {
        profile: PROFILE,
        version: PROFILE_VERSION,
        enabled: true,
        allowLoopback: true,
        error: 'profil okuyucusu hata verdi — güvenli taraf: çevrimdışı açık',
        source: 'getter-error',
      };
    }
  }
  if (v === undefined || v === null) return fromEnv(env);
  return normalizeConfig(v);
}

// ── uç noktası kuralı ───────────────────────────────────────────────────────

function bareHost(rawHost) {
  return String(rawHost == null ? '' : rawHost).replace(/^\[|\]$/g, '').trim().toLowerCase();
}

// decodeIpv4Mapped — `::ffff:127.0.0.1` biçimini IPv4'e indirger. Gateway'deki
// aynı yardımcının eşi; iki kapı aynı loopback tanımını kullanır.
function decodeIpv4Mapped(ip) {
  const s = String(ip || '');
  if (!s.toLowerCase().startsWith('::ffff:')) return null;
  const tail = s.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(tail)) return tail;
  const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
  if (!m) return null;
  const hi = parseInt(m[1], 16);
  const lo = parseInt(m[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

// isLoopbackHost — YALNIZ yukarıdaki katı küme. `localhost.` (kök nokta),
// `localhost.localdomain` ve loopback'e çözünen yabancı adlar kabul EDİLMEZ.
function isLoopbackHost(rawHost) {
  let h = bareHost(rawHost);
  const zone = h.indexOf('%');
  if (zone >= 0) h = h.slice(0, zone); // `::1%lo0`
  if (LOOPBACK_HOSTS.indexOf(h) >= 0) return true;
  if (h.startsWith('127.')) {
    const parts = h.split('.');
    if (parts.length !== 4) return false;
    for (let i = 1; i < 4; i++) {
      if (!/^\d{1,3}$/.test(parts[i])) return false;
      const n = Number(parts[i]);
      if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    }
    return true;
  }
  const mapped = decodeIpv4Mapped(h);
  if (mapped) return isLoopbackHost(mapped);
  return false;
}

// checkEndpoint — TEK uç kararı.
// Döner: { ok, allowed, enforced, reason, endpoint, host, loopback, message }
//   ok=true  → çağrı ilerleyebilir (profil kapalı ya da loopback)
//   reason   → 'external_endpoint' | 'loopback_not_allowed' | 'invalid_endpoint'
function checkEndpoint(url, config) {
  const cfg = normalizeConfig(config === undefined ? resolveConfig(null) : config);
  const raw = typeof url === 'string' ? url : (url && typeof url.href === 'string' ? url.href : String(url == null ? '' : url));
  if (!cfg.enabled) {
    return { ok: true, allowed: true, enforced: false, reason: '', endpoint: raw, host: '', loopback: null, message: '' };
  }
  let parsed;
  try { parsed = new URL(raw); } catch {
    return {
      ok: false,
      allowed: false,
      enforced: true,
      reason: 'invalid_endpoint',
      endpoint: raw,
      host: '',
      loopback: false,
      message: `Çevrimdışı profil: uç adresi geçersiz — ${raw || '(boş)'}`,
    };
  }
  const host = bareHost(parsed.hostname);
  const loopback = isLoopbackHost(host);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      allowed: false,
      enforced: true,
      reason: 'invalid_endpoint',
      endpoint: parsed.href,
      host,
      loopback,
      message: `Çevrimdışı profil: yalnız http(s) uçları desteklenir — ${parsed.protocol}`,
    };
  }
  if (loopback && cfg.allowLoopback === true) {
    return { ok: true, allowed: true, enforced: true, reason: '', endpoint: parsed.href, host, loopback: true, message: '' };
  }
  if (loopback) {
    return {
      ok: false,
      allowed: false,
      enforced: true,
      reason: 'loopback_not_allowed',
      endpoint: parsed.href,
      host,
      loopback: true,
      message: `Çevrimdışı profil: loopback uçları kapalı (allowLoopback:false) — ${host}`,
    };
  }
  return {
    ok: false,
    allowed: false,
    enforced: true,
    reason: 'external_endpoint',
    endpoint: parsed.href,
    host,
    loopback: false,
    message: `Çevrimdışı profil: haricî uç reddedildi (${host}) — yalnız loopback (127.0.0.1/localhost/::1) kabul edilir`,
  };
}

// assertEndpoint — ret durumunda fırlatır (ajan döngüsü model çağrısından önce).
function assertEndpoint(url, config) {
  const r = checkEndpoint(url, config);
  if (r.ok) return r;
  const err = new Error(r.message);
  err.offline_refusal = r.reason;
  err.offline_report = r;
  throw err;
}

// ── araç kuralı ─────────────────────────────────────────────────────────────

function canonicalToolName(name) {
  const raw = String(name == null ? '' : name).trim();
  const lower = raw.toLowerCase();
  if (TOOL_ALIASES[lower]) return TOOL_ALIASES[lower];
  return raw;
}

function isNetworkTool(name) {
  const tool = String(name == null ? '' : name).trim();
  if (!tool) return false;
  if (tool.toLowerCase().startsWith(MCP_PREFIX)) return true;
  const canonical = canonicalToolName(tool);
  return NETWORK_TOOLS.indexOf(canonical) >= 0;
}

// checkTool — TEK araç kararı. `args` ileride eylem bazlı daraltma için
// ayrılmıştır (ör. browser'ın yalnız okuma eylemi); bugün ad düzeyinde karar
// verilir ve tüm ağ araçları reddedilir.
function checkTool(name, config, args) {
  const cfg = normalizeConfig(config === undefined ? resolveConfig(null) : config);
  const tool = canonicalToolName(name);
  const raw = String(name == null ? '' : name);
  if (!cfg.enabled) {
    return { ok: true, blocked: false, enforced: false, reason: '', tool, args: args || null, message: '' };
  }
  if (!isNetworkTool(raw)) {
    return { ok: true, blocked: false, enforced: true, reason: '', tool, args: args || null, message: '' };
  }
  const shown = tool || raw;
  return {
    ok: false,
    blocked: true,
    enforced: true,
    reason: 'network_tool_blocked',
    tool: shown,
    args: args || null,
    message: `Çevrimdışı profil: "${shown}" ağ kullanan bir araç — engellendi (network_tool_blocked). `
      + 'Yalnız yerel araçlar çalışır; haricî trafik sıfır tutulur. Bu çağrıyı yineleme, yerel araçlarla ilerle.',
  };
}

// ── yetenek bildirimi ───────────────────────────────────────────────────────

// capabilities — profil açıkken NE UYGULANIYOR, NE UYGULANMIYOR. İkinci liste
// bilerek doludur: uygulama düzeyinde kanıtlanan sıfır trafik, işletim sistemi
// düzeyinde yalıtımın yerine geçmez. Arayüz/CLI/belge bu listeyi tek kaynaktan
// okur; sınır gizlenmez.
function capabilities(config) {
  const cfg = normalizeConfig(config === undefined ? resolveConfig(null) : config);
  return {
    profile: PROFILE,
    version: PROFILE_VERSION,
    config: { enabled: cfg.enabled, allowLoopback: cfg.allowLoopback },
    error: cfg.error,
    loopbackHosts: LOOPBACK_HOSTS.slice(),
    enforced: [
      {
        id: 'provider_endpoint',
        what: 'Model çağrısı ve model listesi uçları',
        rule: 'Yalnız loopback (127.0.0.0/8, localhost, ::1); diğerleri external_endpoint ile reddedilir',
        where: 'providers/gateway.js (proxy, models, testModel, vision köprüsü) · providers/agent.js (runLocalAgent, runLocalChatSearch)',
      },
      {
        id: 'network_tools',
        what: 'Ağ kullanan uygulama araçları',
        rule: 'network_tool_blocked; çağrı yürütülmez ve ağ istemcisi başlatılmaz',
        tools: NETWORK_TOOLS.slice(),
      },
      {
        id: 'mcp_tools',
        what: 'MCP araçları',
        rule: `"${MCP_PREFIX}" önekli tüm adlar network_tool_blocked`,
      },
    ],
    notEnforced: [
      {
        id: 'os_firewall',
        what: 'İşletim sistemi güvenlik duvarı / paket süzgeci',
        why: 'Uygulama yönetici yetkisiyle sistem güvenlik duvarı kurmaz; bu bir dağıtım ön koşuludur (ör. Windows Defender Firewall giden kuralı, macOS PF).',
      },
      {
        id: 'dns_isolation',
        what: 'DNS yalıtımı',
        why: 'Uygulama sistem çözümleyicisini değiştirmez; doğrudan IP kullanan alt süreçler DNS\'e uğramadan da çıkabilir.',
      },
      {
        id: 'subprocess_network',
        what: 'Alt süreçler ve opak çalıştırıcılar',
        why: 'bash/shell, eklenti araçları, MCP sunucuları ve yerel doğrulayıcılar kendi ağ çağrılarını yapabilir; bunlar uygulamanın HTTP kapısından geçmez.',
      },
      {
        id: 'loopback_provider_uplink',
        what: 'Loopback sağlayıcının kendi yukarı akışı',
        why: '127.0.0.1\'deki yerel model/proxy süreci kendi içinden haricî trafik üretebilir; uygulama yalnız kendi çağrısının loopback\'te kaldığını kanıtlar.',
      },
      {
        id: 'native_provider_search',
        what: 'Sağlayıcının yerleşik web araması',
        why: 'nativeSearch işaretli istek sağlayıcıya gider; uç loopback ise çağrı yereldir, ancak uç sağlayıcının kendi arama ağı ayrıca yalıtılmalıdır.',
      },
    ],
    note: 'Uygulama düzeyinde sıfır haricî trafik kanıtlanır. "Sistem düzeyinde desteklenen ortam" için işletim sistemi güvenlik duvarı/DNS yalıtımı da açık olmalıdır; uygulama bunu garanti etmez.',
  };
}

module.exports = {
  PROFILE,
  PROFILE_VERSION,
  LOOPBACK_HOSTS,
  NETWORK_TOOLS,
  MCP_PREFIX,
  normalizeConfig,
  fromEnv,
  resolveConfig,
  isLoopbackHost,
  checkEndpoint,
  assertEndpoint,
  canonicalToolName,
  isNetworkTool,
  checkTool,
  capabilities,
};
