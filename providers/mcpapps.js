'use strict';
// reMona — MCP Apps (`io.modelcontextprotocol/ui`) çekirdeği.
//
// NE YAPAR: bir MCP aracının sonucunda `ui://` kaynağı bildirildiğinde, o
// kaynağın HTML'ini arayüzde GÜVENLİ bir yüzeyde göstermek için gereken
// sözleşmeyi kurar: kaynak URI'si, görünürlük, görüntüleme kipi, CSP alan
// adları, izin listesi, yükseklik ipucu ve iframe'in sandbox/allow nitelikleri.
//
//   uzantı            "io.modelcontextprotocol/ui"
//   MIME              "text/html;profile=mcp-app"
//   araç _meta anahtarı "ui/resourceUri"
//   URI öneki         "ui://"                 (en çok 2048 karakter)
//   yüzey kimliği     /^[A-Za-z0-9][A-Za-z0-9_.-]*$/, en çok 128 karakter
//   görünürlük        "model" | "app"         (varsayılan ikisi)
//   görüntüleme kipi  "inline" | "fullscreen" | "pip"
//   CSP alanları      connectDomains / resourceDomains / frameDomains / baseUriDomains
//                     (her biri en çok 512 karakterlik dize dizisi)
//   izinler           camera | microphone | geolocation | clipboardWrite
//
// Zorlama iframe'in KENDİSİNDE uygulanır:
//   · sandbox her zaman `allow-scripts` (allow-same-origin ASLA — srcdoc +
//     allow-scripts + allow-same-origin bilinen kaçış yoludur),
//   · politika `<meta http-equiv="Content-Security-Policy">` olarak HTML'in
//     başına enjekte edilir (kaynak sunucudan gelen meta EZİLİR),
//   · `connect-src` yalnız bildirilen connectDomains; bildirilmezse 'none'.
//
// GÜVEN SINIRI: sunucudan gelen HER alan düşmanca kabul edilir. `sandbox`
// değeri, `allow` değeri ve CSP metni sunucudan ALINMAZ; yalnız doğrulanmış
// alanlardan biz üretiriz. Tanınmayan alan sessizce atılır (şema `.strict()`).

const EXTENSION = 'io.modelcontextprotocol/ui';
const APP_MIME = 'text/html;profile=mcp-app';
const URI_META_KEY = 'ui/resourceUri';
const URI_PREFIX = 'ui://';
const MAX_URI = 2048;
const MAX_SURFACE = 128;
const SURFACE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const MAX_HTML = 16 * 1024 * 1024;
const MAX_DOMAIN = 512;
const DEFAULT_VISIBILITY = Object.freeze(['model', 'app']);
const DISPLAY_MODES = Object.freeze(['inline', 'fullscreen', 'pip']);
const PERMISSIONS = Object.freeze(['camera', 'microphone', 'geolocation', 'clipboardWrite']);
// iframe `allow` karşılıkları — izin adı → permission policy feature adı.
const PERMISSION_FEATURES = Object.freeze({
  camera: 'camera',
  microphone: 'microphone',
  geolocation: 'geolocation',
  clipboardWrite: 'clipboard-write',
});
// Yükseklik ipuçları: pozitif tam sayı; aşırı değer arayüzü kilitlemesin.
const MAX_HEIGHT = 20000;
const MIN_HEIGHT = 80;

// readResourceUri — yalnız `ui://` ile başlayan ve 2048'i aşmayan URI geçer.
function readResourceUri(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t.startsWith(URI_PREFIX) || t.length > MAX_URI) return null;
  return t;
}

// readVisibility — bozuk/boş liste VARSAYILANA döner (reMona `fOr`).
function readVisibility(v) {
  if (!Array.isArray(v)) return [...DEFAULT_VISIBILITY];
  const t = v.filter((n) => n === 'model' || n === 'app');
  return t.length > 0 ? [...new Set(t)] : [...DEFAULT_VISIBILITY];
}

function readDisplayMode(v) {
  return DISPLAY_MODES.includes(v) ? v : undefined;
}

// normalizeCspOrigin — CSP alanlarına yalnız KÖKEN yazılabilir:
// https/wss (ya da yerel geliştirme için 127.0.0.1 http/ws), kimlik bilgisi,
// sorgu, parça ve yol yok. reMona `_vs` ile aynı kural.
function normalizeCspOrigin(v) {
  if (typeof v !== 'string') return null;
  let u;
  try {
    u = new URL(v.trim());
  } catch {
    return null;
  }
  const localHttp = u.hostname === '127.0.0.1' && (u.protocol === 'http:' || u.protocol === 'ws:');
  const schemeOk = u.protocol === 'https:' || u.protocol === 'wss:' || localHttp;
  if (!schemeOk) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== '/' && u.pathname !== '') return null;
  return u.origin;
}

function readOriginList(v) {
  if (!Array.isArray(v)) return undefined;
  const out = [];
  for (const raw of v) {
    if (typeof raw !== 'string' || raw.length > MAX_DOMAIN) continue;
    const o = normalizeCspOrigin(raw);
    if (o && !out.includes(o)) out.push(o);
  }
  return out.length ? out : undefined;
}

// readCsp — camelCase → snake_case → eski Chat Completions uyum anahtarı sırasıyla okur.
// Hiç alan yoksa undefined döner (boş politika üretilmez: "bildirim yok"
// ile "her şey yasak" ayrı şeylerdir ve ikincisi yanlış olurdu).
function readCsp(uiCsp, compatCsp) {
  const pick = (camel, snake) => readOriginList(uiCsp && uiCsp[camel])
    || readOriginList(uiCsp && uiCsp[snake])
    || readOriginList(compatCsp && compatCsp[snake]);
  const connectDomains = pick('connectDomains', 'connect_domains');
  const resourceDomains = pick('resourceDomains', 'resource_domains');
  const frameDomains = pick('frameDomains', 'frame_domains');
  const baseUriDomains = pick('baseUriDomains', 'base_uri_domains');
  const out = {};
  if (connectDomains) out.connectDomains = connectDomains;
  if (resourceDomains) out.resourceDomains = resourceDomains;
  if (frameDomains) out.frameDomains = frameDomains;
  if (baseUriDomains) out.baseUriDomains = baseUriDomains;
  return Object.keys(out).length ? out : undefined;
}

function readBoolean(v) {
  return typeof v === 'boolean' ? v : undefined;
}

function readSurfaceId(v) {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  if (t.length === 0 || t.length > MAX_SURFACE) return undefined;
  return SURFACE_RE.test(t) ? t : undefined;
}

function asRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : null;
}

function readPermissionList(v) {
  if (!Array.isArray(v)) return undefined;
  const out = [];
  for (const p of v) if (PERMISSIONS.includes(p) && !out.includes(p)) out.push(p);
  return out.length ? out : undefined;
}

function readHeightHint(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) return undefined;
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, n));
}

// normalizeUiMeta — araç sonucunun `_meta`sından uygulama bildirimini çıkarır.
// Geçerli bir `ui://` URI yoksa null: kaynak yoksa yüzey de yoktur.
function normalizeUiMeta(meta) {
  const t = asRecord(meta);
  if (!t) return null;
  const ui = asRecord(t.ui);
  const resourceUri = readResourceUri(ui && ui.resourceUri)
    || readResourceUri(t[URI_META_KEY]);
  if (!resourceUri) return null;
  const out = { resourceUri, visibility: readVisibility(ui && ui.visibility) };
  const mode = readDisplayMode(ui && ui.preferredModelDisplayMode);
  if (mode) out.preferredDisplayMode = mode;
  const csp = readCsp(ui && ui.csp, null);
  if (csp) out.csp = csp;
  const border = readBoolean(ui && ui.prefersBorder);
  if (border !== undefined) out.prefersBorder = border;
  const surface = readSurfaceId(ui && ui.surface);
  if (surface) out.surface = surface;
  const inline = readBoolean(ui && ui.showInline);
  if (inline !== undefined) out.showInline = inline;
  return out;
}

// readResourceMeta — `resources/read` içeriğinin `_meta`sından çerçeve tercihlerini çıkarır.
function readResourceMeta(meta) {
  const t = asRecord(meta);
  if (!t) return {};
  const ui = asRecord(t.ui) || t;
  const out = {};
  const border = readBoolean(ui.prefersBorder);
  if (border !== undefined) out.prefersBorder = border;
  const h = readHeightHint(ui.heightHint);
  if (h !== undefined) out.heightHint = h;
  const mh = readHeightHint(ui.minFrameHeight);
  if (mh !== undefined) out.minFrameHeight = mh;
  const inline = readBoolean(ui.showInline);
  if (inline !== undefined) out.showInline = inline;
  const perms = readPermissionList(ui.permissions);
  if (perms) out.permissions = perms;
  return out;
}

function isAppMime(mimeType) {
  return String(mimeType || '').split(';').map((s) => s.trim().toLowerCase())[0] === 'text/html'
    && /profile\s*=\s*"?mcp-app"?/i.test(String(mimeType || ''));
}

// appVisibleTo — `visibility` 'app' içermiyorsa arayüz yüzeyi AÇILMAZ
// (sonuç yalnız modele aittir).
function appVisibleTo(descriptor) {
  const v = (descriptor && Array.isArray(descriptor.visibility)) ? descriptor.visibility : DEFAULT_VISIBILITY;
  return v.includes('app');
}

// cspDirectives — sunucu bildiriminden KATI bir politika üretir.
// `default-src 'none'` tabandır: bildirilmeyen her şey kapalıdır.
function cspDirectives(csp, relaxations) {
  const c = asRecord(csp) || {};
  const r = asRecord(relaxations) || {};
  const connect = Array.isArray(c.connectDomains) ? c.connectDomains : [];
  const resource = Array.isArray(c.resourceDomains) ? c.resourceDomains : [];
  const frames = Array.isArray(c.frameDomains) ? c.frameDomains : [];
  const base = Array.isArray(c.baseUriDomains) ? c.baseUriDomains : [];
  const script = ["'unsafe-inline'"];
  if (r.unsafeEval === true) script.push("'unsafe-eval'");
  if (r.wasmUnsafeEval === true) script.push("'wasm-unsafe-eval'");
  const d = [
    "default-src 'none'",
    `script-src ${script.join(' ')}`,
    "style-src 'unsafe-inline'",
    `img-src ${resource.concat(['data:']).join(' ')}`,
    `font-src ${resource.length ? resource.concat(['data:']).join(' ') : 'data:'}`,
    `media-src ${resource.length ? resource.join(' ') : "'none'"}`,
    `connect-src ${connect.length ? connect.join(' ') : "'none'"}`,
    `frame-src ${frames.length ? frames.join(' ') : "'none'"}`,
    `base-uri ${base.length ? base.join(' ') : "'none'"}`,
    "form-action 'none'",
    "object-src 'none'",
    "worker-src 'none'",
  ];
  return d;
}

function cspHeader(csp, relaxations) {
  return cspDirectives(csp, relaxations).join('; ');
}

// injectCspMeta — politikayı HTML'e yazar. Sunucunun kendi CSP meta'sı
// Varsa atılır: iki meta birleşir ve tarayıcı KESİŞİMİ uygular; bizim
// politikamız kısıtlayıcı olduğu için kalan bir gevşek meta etkisizdir, ama
// karışıklığı önlemek için tek meta bırakılır.
function injectCspMeta(html, header) {
  const src = String(html == null ? '' : html);
  const stripped = src.replace(
    /<meta[^>]+http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi,
    '',
  );
  const meta = `<meta http-equiv="Content-Security-Policy" content="${String(header).replace(/"/g, '&quot;')}">`;
  const head = stripped.search(/<head[^>]*>/i);
  if (head >= 0) {
    const end = head + stripped.slice(head).indexOf('>') + 1;
    return stripped.slice(0, end) + meta + stripped.slice(end);
  }
  const htmlTag = stripped.search(/<html[^>]*>/i);
  if (htmlTag >= 0) {
    const end = htmlTag + stripped.slice(htmlTag).indexOf('>') + 1;
    return stripped.slice(0, end) + '<head>' + meta + '</head>' + stripped.slice(end);
  }
  return meta + stripped;
}

// allowAttribute — izin ONaylanmadıkça hiçbir şey verilmez: varsayılan kapalı.
function allowAttribute(permissions, approved) {
  const declared = readPermissionList(permissions) || [];
  if (!declared.length) return '';
  const granted = Array.isArray(approved) ? approved : [];
  const parts = declared
    .filter((p) => granted.includes(p))
    .map((p) => `${PERMISSION_FEATURES[p]} 'src'`);
  return parts.join('; ');
}

// buildSurface — bir `resources/read` sonucunu arayüz yüzeyine çevirir.
// Döner: { ok, reason, html, csp, header, sandbox, allow, height, minHeight,
//          prefersBorder, displayMode, permissions }.
// `ok:false` ise `reason` kullanıcıya gösterilebilir kısa bir açıklamadır.
function buildSurface(input) {
  const i = asRecord(input) || {};
  const fail = (reason) => ({ ok: false, reason });
  const mime = String(i.mimeType || '');
  if (!isAppMime(mime)) return fail(`MCP App değil: ${mime || '(mime yok)'}`);
  const html = typeof i.html === 'string' ? i.html : '';
  if (!html.trim()) return fail('uygulama HTML\'i boş');
  if (html.length > MAX_HTML) return fail(`uygulama HTML'i çok büyük (${html.length} > ${MAX_HTML})`);
  const descriptor = asRecord(i.descriptor) || {};
  const resourceMeta = readResourceMeta(i.resourceMeta);
  const csp = readCsp(asRecord(i.uiMeta) && i.uiMeta.csp, i.compatCsp) || descriptor.csp || {};
  const relaxations = asRecord(i.cspRelaxations) || {};
  const header = cspHeader(csp, relaxations);
  const height = resourceMeta.heightHint || descriptor.heightHint || 360;
  return {
    ok: true,
    html: injectCspMeta(html, header),
    csp,
    header,
    // Güvenlik sınırı bizim elimizde: sunucudan gelen sandbox/allow YOK SAYILIR.
    sandbox: 'allow-scripts',
    allow: allowAttribute(resourceMeta.permissions || descriptor.permissions, i.approvedPermissions),
    height,
    minHeight: resourceMeta.minFrameHeight || MIN_HEIGHT,
    prefersBorder: resourceMeta.prefersBorder !== false && descriptor.prefersBorder !== false,
    displayMode: readDisplayMode(descriptor.preferredDisplayMode) || 'inline',
    permissions: resourceMeta.permissions || [],
  };
}

// buildClientCapabilities — sunucuya bildirilen istemci yetenekleri
// (reMona `buildMcpAppsClientCapabilities` birebir).
function buildClientCapabilities() {
  return { extensions: { [EXTENSION]: { mimeTypes: [APP_MIME] } } };
}

// appKey — aynı sunucunun aynı kaynağı tek yüzeydir (panel yeniden kullanılır).
function appKey(server, uri) {
  return `${String(server || '')}\u0000${String(uri || '')}`;
}

module.exports = {
  EXTENSION,
  APP_MIME,
  URI_META_KEY,
  URI_PREFIX,
  MAX_URI,
  MAX_HTML,
  DEFAULT_VISIBILITY,
  DISPLAY_MODES,
  PERMISSIONS,
  readResourceUri,
  readVisibility,
  readDisplayMode,
  normalizeCspOrigin,
  readOriginList,
  readCsp,
  readBoolean,
  readSurfaceId,
  normalizeUiMeta,
  readResourceMeta,
  isAppMime,
  appVisibleTo,
  cspDirectives,
  cspHeader,
  injectCspMeta,
  allowAttribute,
  buildSurface,
  buildClientCapabilities,
  appKey,
};
