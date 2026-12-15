// reMona — sağlayıcı ağ geçidi (ANA SÜREÇ, yalnız 127.0.0.1).
//
// Neden gerekli: büyük firmaların API'leri CORS'a açık değildir (renderer'dan
// doğrudan fetch edilemez) ve API anahtarları renderer'da durmamalıdır. Bu
// yüzden ana süreç, loopback'e bağlı küçük bir HTTP geçidi açar:
//
//   GET  /v1/providers                    → sağlayıcı listesi (anahtarsız)
//   POST /v1/providers/test   {id}        → bağlantı/anahtar sınaması
//   POST /v1/providers/models {id}        → model listesini çek + önbelleğe yaz
//   ALL  /v1/p/<id>/<yol>                 → isteği sağlayıcının ucuna iletir
//
// Renderer fetch eder; taban adresi sağlayıcıya özel olur. Kimlik doğrulama:
// geçit her açılışta rastgele bir Bearer jetonu üretir (renderer'a IPC ile
// verilir) — loopback'e bağlı olsa da başka bir yerel süreç kullanıcının API
// anahtarlarını kullanamaz.
//
// Yol eşlemesi:
//   OpenAI uyumlu uçlar → baştaki /v1 soyulur (/v1/chat/completions → /chat/completions)
//   kind 'anthropic'    → /v1/chat/completions, /v1/messages'a çevrilir (adaptör)
'use strict';

const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const anthropic = require('./anthropic');
const responses = require('./responses');
const quota = require('./quota');
const modelRules = require('./model-rules');
const git = require('./git');
const workspaceClaim = require('./workspace-claim');
const { revertToSnapshot } = require('./revert');
const { runLocalAgent, runLocalChatSearch, createSteerInbox } = require('./agent');
const runEvents = require('./run-events');
const visionBridge = require('./vision-evidence');
// C12 — sağlayıcı uyum matrisi: seçim kapısı gereken yetenekleri buradan
// çözer; ikinci bir "hangi model ne yapar" kuralı bu dosyada YAZILMAZ.
const providerCompat = require('./provider-compat');
// D09 — çevrimdışı çalışma profili: uç/araç kararı TEK kaynaktan okunur.
const offlineMode = require('./offline-mode');
const { supportsLocalAgent, hasCredential, supportsOAuth } = require('./catalog');

const MAX_BODY = 64 * 1024 * 1024; // 64 MiB (base64 görseller dahil)

// ── Bağlantı (yuva) yeniden kullanımı ──────────────────────────────────────
// Coder/sohbet turları model düşünmesi ve araç çalıştırması yüzünden saniyeler
// sürer; Node'un varsayılan ajanı boş yuvayı kısa sürede kapatır ve her tur
// yeni TCP+TLS el sıkışması öder (WAN'da tur başına 50–400 ms). Bu ajanlar
// sağlayıcı geçişlerinde ortaktır ve boş yuvaları uzun süre sıcak tutar.
// maxSockets yüksek tutulur: paralel alt ajan/araç akışları aynı uca gidebilir.
const httpAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 32, maxFreeSockets: 8 });
const httpsAgent = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 32, maxFreeSockets: 8 });

// Yanıt BAŞLIKLARI için üst sınır. Uzun düşünen modeller (reasoning eforu
// yüksek, derin araştırma) başlıkları dakikalarca geciktirebildiği için iki
// dakika çok kısa kalıyordu: akış ortasında 504 alıp sohbet kapanıyordu.
// 30 dakika: bu yalnız BAŞLIK öncesi ölü bağlantı dedektörüdür — yavaş ama
// çalışan istek kesilmesin; gerçek kopmalar istemcinin 10 denemeli artan
// aralıklı yeniden deneme döngüsüyle kurtarılır.
const FIRST_BYTE_TIMEOUT_MS = 1800000;

// Tek model sınamasının (Ayarlar → Model ayarları → satırdaki "Sına") toplam
// bütçesi. Düşünen modeller "ping" için bile onlarca saniye harcayabilir; bu
// süre dolunca sınama zaman aşımıyla döner ki panel asılı kalmasın.
const MODEL_TEST_TIMEOUT_MS = 60000;

// --------------------------------------------------------------- yardımcı ----

// ---------------------------------------------------------- arama yeteneği ----
//
// "Arama her zaman açık" kuralının TEK karar noktası. İki yol var:
//
//   nativeSearch = true  → modelin KENDİ yerleşik araması işaretli
//                          (Ayarlar → Model yetenekleri → "Yerleşik web araması")
//                          Arama O sağlayıcının kendi kanalından gelir.
//   nativeSearch = false → uygulamanın kendi arama altyapısı devrede
//                          (anahtarlıysa Brave/Firecrawl → anahtarsız gerçek
//                           web: Exa/Tavily/TinyFish/Parallel → son çare
//                           Wikipedia/Stack Exchange; bkz. providers/search.js).
//
// Kullanıcının açık seçimi (`searchMode`) yeteneğin ÜSTÜNDE durur: 'native'
// seçilmişse model yeteneği işaretli olmasa bile yerleşik arama yolu seçilir,
// 'local' seçilmişse model yeteneği işaretli olsa bile uygulama döngüsü koşar.
// Boş (undefined) seçimde karar yalnız model yeteneğine bakar.
//
// Bu karar hem sohbet hem coder yolunda kullanılır; iki modun arama davranışı
// böylece ayrışmaz. Arama anahtarları renderer'a ASLA sızmaz: yalnız ana
// süreçteki arama modülü okur.
function searchPolicy(store, p, modelId, searchMode) {
  const rec = (Array.isArray(p && p.models) ? p.models : []).find((m) => m && m.id === modelId);
  const capable = !!(rec && rec.mset && rec.mset.caps && rec.mset.caps.webSearch === true);
  let native = capable;
  if (searchMode === 'native') native = true;
  else if (searchMode === 'local') native = false;
  // Anahtar kümesi store'dan OLDUĞU GİBİ geçirilir (alanlar isteğe bağlı):
  // yeni bir uç eklendiğinde burada tek tek sayılmak zorunda kalmasın.
  const keys = store && typeof store.getSearch === 'function' ? store.getSearch() : {};
  return { capable, nativeSearch: native, searchOpts: { ...keys } };
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept',
    'Access-Control-Max-Age': '600',
    ...extra,
  };
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      fn(arg);
    };
    req.on('data', (c) => {
      if (settled) return;
      size += c.length;
      if (size > limit) {
        // SOKETİ HEMEN YIKMA: yanıt 413 yazılmadan bağlantı öldürülürse
        // istemci yalnızca "connection reset" görüyor, gerçek nedeni
        // (gövde çok büyük) hiç öğrenemiyor. Tüketmeyi bırak, çağırana
        // reddet; bağlantıyı çağıran taraf, yanıtı yazdıktan sonra kapatır.
        chunks.length = 0;
        finish(reject, new Error('istek gövdesi çok büyük'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!settled) finish(resolve, Buffer.concat(chunks)); });
    req.on('error', (e) => { chunks.length = 0; finish(reject, e); });
    // İstemci yükleme sırasında koptu: ne 'end' ne 'error' gelir, promise
    // süresiz asılı kalıyordu (ve tamponlanan gövde sızıntısı).
    req.on('aborted', () => { chunks.length = 0; finish(reject, new Error('istemci bağlantıyı kesti')); });
    req.on('close', () => {
      if (!req.complete) { chunks.length = 0; finish(reject, new Error('istek tamamlanmadan kapandı')); }
    });
  });
}

// Güvenlik yardımcıları: sabit zamanlı jeton doğrulama + SSRF / metadata koruması.
// Özel/yerel BYOK (127.0.0.1, localhost, LAN RFC1918) serbest kalır; yalnız
// bulut metadata/link-local adresleri, kimlik bilgili URL'ler ve OAuth için
// yerel olmayan düz http:// engellenir.
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function decodeIpv4Mapped(ip) {
  if (!ip.startsWith('::ffff:')) return null;
  const tail = ip.slice(7);
  if (net.isIPv4(tail)) return tail;
  const m = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
  if (!m) return null;
  const hi = parseInt(m[1], 16);
  const lo = parseInt(m[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isLoopbackHost(rawHost) {
  const h = String(rawHost || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  if (h.startsWith('127.')) return true;
  const mapped = decodeIpv4Mapped(h);
  if (mapped && mapped.startsWith('127.')) return true;
  return false;
}

function isBlockedMetadataIp(rawIp) {
  let ip = String(rawIp || '').replace(/^\[|\]$/g, '').toLowerCase();
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const mapped = decodeIpv4Mapped(ip);
  if (mapped) ip = mapped;
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    // 0.0.0.0/8 (belirsiz yerel yönlendirme) + 169.254.0.0/16 (bulut metadata / link-local)
    if (p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return true;
    if (ip === 'fd00:ec2::254') return true; // AWS IPv6 IMDSv2
    const firstWord = parseInt(ip.split(':')[0] || '0', 16);
    // fe80::/10 link-local (0xfe80..0xfebf)
    if (!Number.isNaN(firstWord) && (firstWord & 0xffc0) === 0xfe80) return true;
    return false;
  }
  return false;
}

function validateProviderUrl(rawUrl, provider) {
  let u;
  try { u = new URL(String(rawUrl || '')); } catch {
    throw new Error('geçersiz sağlayıcı adresi: ' + String(rawUrl || ''));
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('geçersiz protokol: yalnız http:// veya https:// desteklenir');
  }
  if (u.username || u.password) {
    throw new Error('sağlayıcı adresinde kullanıcı adı/şifre kullanılamaz');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new Error('sağlayıcı ana bilgisayar adı eksik');
  if (host === 'metadata.google.internal' || host === 'metadata.goog') {
    throw new Error('engellenmiş bulut metadata adresi');
  }
  if (net.isIP(host) && isBlockedMetadataIp(host)) {
    throw new Error('engellenmiş metadata/link-local adresi');
  }
  const needsHttps = Boolean(provider && (provider.oauth || supportsOAuth(provider)));
  if (needsHttps && u.protocol !== 'https:' && !isLoopbackHost(host)) {
    throw new Error('OAuth sağlayıcı adresi yalnız https:// (veya yerel loopback) olabilir');
  }
  return u;
}

async function assertSafeProviderUrl(rawUrl, provider) {
  const u = validateProviderUrl(rawUrl, provider);
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(host) || host === 'localhost') return u;
  let addrs = [];
  try {
    addrs = await dns.promises.lookup(host, { all: true });
  } catch {
    return u; // çözümlenemeyen DNS çağrıyı fetch/transport hatasına bırakır
  }
  for (const rec of addrs) {
    if (rec && rec.address && isBlockedMetadataIp(rec.address)) {
      throw new Error('engellenmiş metadata/link-local DNS çözünürlüğü');
    }
  }
  return u;
}

// authHeaderFor — bir sağlayıcı için HTTP Authorization başlığını üretir.
// Sağlayıcının kendi `apiKey` değeri veya OAuth erişim jetonu kullanılır.
// OAuth oturumu varsa jeton önce tazelenir (providers/oauth.js): süresi
// dolmak üzereyse yenileme jetonuyla sessizce yenilenir, bu yüzden fonksiyon
// asenkrondur ve çağıranlar bekler. `oauth` istemcisi enjekte edilir (testler
// sahte bir yenileyici verebilir).
async function authHeaderFor(provider, oauth) {
  if (provider.oauth && provider.oauth.accessToken) {
    const fresh = oauth ? await oauth.ensureFresh(provider) : provider;
    const token = (fresh && fresh.oauth && fresh.oauth.accessToken) || '';
    if (token) {
      if (provider.kind === 'anthropic') return anthropic.authHeaders(token);
      return { Authorization: 'Bearer ' + token };
    }
  }
  const key = String(provider.apiKey || '');
  if (!key && provider.keyLocked) {
    // CLI/ayrı süreç: anahtar dosyada şifreli, OS kasası bu süreçte yok.
    // "Anahtar yok" demek yanıltırdı; ne yapılacağını söyle.
    throw new Error('API anahtarı OS kasasında kilitli (bu süreçte çözülemedi) — masaüstü uygulamasında açın ya da anahtarı yeniden girin');
  }
  if (!key) return {};
  if (provider.kind === 'anthropic') return anthropic.authHeaders(key);
  if (provider.auth === 'none') return {};
  return { Authorization: 'Bearer ' + key };
}

// modelsUrl — sağlayıcının model listesi adresi.
function modelsUrl(provider) {
  const base = String(provider.baseUrl || '').replace(/\/+$/, '');
  return base + '/models';
}

// mapPath — renderer yolunu sağlayıcının yoluna çevirir (bkz. dosya başı).
function mapPath(provider, restPathAndQuery) {
  return restPathAndQuery.replace(/^\/v1(\/|$)/, '/');
}

// parseKeys — virgülle ayrılmış API anahtarlarını temizleyip dizi olarak döner.
// Tek anahtar → [anahtar], boş → [], virgülle ayrılmış → [k1, k2, ...].
// NVIDIA NIM gibi sağlayıcılar için hız sınırına (429) takıldığında sıradaki
// anahtara geçiş yapmak amacıyla kullanılır.
function parseKeys(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return String(raw).split(',').map((k) => k.trim()).filter(Boolean);
}

// authHeadersForKey — belirtilen tek anahtar için kimlik doğrulama başlıkları.
// authHeaderFor'ın oauth karmaşası olmadan, yalnız anahtar bazlı sürüm;
// 429 failover'da sıradaki anahtarın başlığını oluşturmak için kullanılır.
function authHeadersForKey(provider, key) {
  if (!key) return {};
  if (provider.kind === 'anthropic') return anthropic.authHeaders(key);
  if (provider.auth === 'none') return {};
  return { Authorization: 'Bearer ' + key };
}

function upstreamErrorText(p, status, text) {
  // Sağlayıcı ADI kullanıcıya dönen hata metnine yazılmaz; adlar yalnız
  // Ayarlar → Model ayarları'nda görünür. Günlükte (appLog) ad korunur.
  const who = '';
  // Mağaza kota kapıları (coder_plan_required / usage_window_exhausted): hazır
  // Türkçe mesaj + geri sayım döner (providers/quota.js). Tanınmayan gövde
  // genel metinle açılır.
  const quotaMsg = quota.quotaErrorFrom(status, String(text || ''), { who });
  if (quotaMsg) return quotaMsg;
  let msg = String(text || '').trim();
  try {
    const j = JSON.parse(msg);
    msg = (j.error && (j.error.message || j.error)) || j.message || msg;
  } catch { /* düz metin */ }
  msg = String(msg).replace(/\s+/g, ' ').slice(0, 300);
  if ((status === 401 || status === 403) && p.oauth && p.oauth.accessToken) {
    return `${who}oturum reddedildi (${status}) — Ayarlar → Model ayarları'ndan reMona hesabınıza yeniden giriş yapın${msg ? ' — ' + msg : ''}`;
  }
  if (status === 401 || status === 403) return `${who}API anahtarı reddedildi (${status})${msg ? ' — ' + msg : ''}`;
  if (status === 404) return `${who}uç noktada bu yol yok (404)${msg ? ' — ' + msg : ''}`;
  if (status === 429) return `${who}kota veya hız sınırı (429)${msg ? ' — ' + msg : ''}`;
  return `${who}HTTP ${status}${msg ? ' — ' + msg : ''}`;
}

// readFirstDelta — akıştan İLK içerik parçasını okur ve akışı keser (tek model
// sınaması bunun gelme süresini ölçer). Ağ geçidi anthropic/responses
// yanıtlarını chat biçimine çevirdiği için burada TEK biçim çözümlenir: `data:`
// satırları, `[DONE]` ve yorum (`:`) satırları atlanır. `error` alanı taşıyan
// parça hata sayılır. Dönüş: { got, text } | { got:false, error }.
async function readFirstDelta(res) {
  const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (!reader) {
    const text = await res.text().catch(() => '');
    return { got: false, error: text ? String(text).replace(/\s+/g, ' ').slice(0, 300) : 'yanıt gövdesi boş' };
  }
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) return { got: false, error: 'akış içerik üretmeden bitti' };
      buf += dec.decode(step.value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let j = null;
        try { j = JSON.parse(data); } catch { continue; }
        if (j && j.error) {
          const msg = (j.error && (j.error.message || j.error)) || 'uç hata döndü';
          return { got: false, error: String(msg).replace(/\s+/g, ' ').slice(0, 300) };
        }
        const ch = j && Array.isArray(j.choices) ? j.choices[0] : null;
        const d = ch && ch.delta;
        const m = ch && ch.message;
        const text = (d && (d.content || d.reasoning_content)) || (m && m.content) || '';
        if (typeof text === 'string' && text) return { got: true, text: text.trim().slice(0, 120) };
      }
    }
  } catch (e) {
    const msg = String((e && e.message) || e);
    return { got: false, error: /abort/i.test(msg) ? 'zaman aşımı' : msg };
  } finally {
    try { await reader.cancel(); } catch { /* akış zaten kapandı */ }
  }
}

// readSseAllText — köprü tek atışında TAM metni toplar (readFirstDelta yalnız
// ilk parçayı alır). Geçit anthropic/responses/zen fark etmeksizin OpenAI
// biçimli `data:` satırları üretir; akış yoksa JSON gövdesine düşer.
function jsonMessageText(raw) {
  try {
    const j = JSON.parse(String(raw || ''));
    const ch = j && Array.isArray(j.choices) ? j.choices[0] : null;
    const m = ch && ch.message;
    return String((m && m.content) || '');
  } catch { return ''; }
}
async function readSseAllText(res) {
  const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (!reader) {
    const raw = await res.text().catch(() => '');
    return jsonMessageText(raw);
  }
  const dec = new TextDecoder();
  let buf = '';
  let out = '';
  let err = '';
  let rawAll = '';
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      const piece = dec.decode(step.value, { stream: true });
      rawAll += piece;
      buf += piece;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        let j = null;
        try { j = JSON.parse(data); } catch { continue; }
        if (j && j.error) { err = String((j.error && (j.error.message || j.error)) || 'uç hata döndü'); continue; }
        const ch = j && Array.isArray(j.choices) ? j.choices[0] : null;
        const d = ch && ch.delta;
        const m = ch && ch.message;
        const text = (d && d.content) || (m && m.content) || '';
        if (typeof text === 'string') out += text;
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* akış kapandı */ }
  }
  if (err) throw new Error(String(err).replace(/\s+/g, ' ').slice(0, 300));
  if (!out.trim()) {
    const fallback = jsonMessageText(rawAll);
    if (fallback.trim()) return fallback;
  }
  return out;
}

// modelCtx — vendor model kaydından bağlam penceresi (token). Alan adı
// uçtan uca değişir: OpenRouter (context_length / top_provider),
// Ollama/VLLM benzerleri (context_window, max_model_len). Sadece pozitif
// ve makul değerler alınır (1 milyar üstü bozuk veri sayılır).
function modelCtx(r) {
  const cand = [
    r && r.context_length,
    r && r.context_window,
    r && r.max_model_len,
    r && r.top_provider && r.top_provider.context_length,
    r && r.limits && r.limits.max_context_window_tokens,
  ];
  for (const c of cand) {
    const n = Number(c);
    if (Number.isFinite(n) && n >= 1024 && n <= 1e9) return Math.round(n);
  }
  return 0;
}

// effortLevels — efor bildirimini SEVİYE LİSTESİne çevirir. Kabul edilen
// girdiler: düz metin (tek seviye), dizi, `{type:'effort', values:[…]}`. Metinler
// küçük harfe indirilir (arayüz etiketleri küçük harfli), yinelenenler atılır.
// Bozuk/taşkın veri sınırlanır: en fazla 12 seviye, her biri 24 karakter.
function effortLevels(v) {
  let arr = null;
  if (typeof v === 'string') arr = [v];
  else if (Array.isArray(v)) arr = v;
  else if (v && typeof v === 'object') {
    if (Array.isArray(v.values)) arr = v.values;
    else if (Array.isArray(v.levels)) arr = v.levels;
    else if (typeof v.values === 'string') arr = [v.values];
    else if (typeof v.levels === 'string') arr = [v.levels];
  }
  if (!arr) return [];
  const out = [];
  const seen = new Set();
  for (const x of arr) {
    const raw = (x && typeof x === 'object') ? (x.value || x.level || x.name) : x;
    const s = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase().slice(0, 24);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= 12) break;
  }
  return out;
}

// effortMeta — /v1/models satırındaki "düşünme eforu" bildirimini kanonik
// biçime çevirir: {supported, levels}.
//
// Neden burada: renderer sözleşmesi NESNE bekler (app.js effortOptionSupported,
// providers.js metaDefaults) ve depo bu nesneyi `typeof === 'object'` diye
// eler. Satırın üst düzeyindeki ham `reasoning_effort` bir DİZİ ya da metin
// olduğu için alan sessizce düşüyor ve model yeteneği seçiciye hiç ulaşmıyordu
// ("desteklenmeyen seviye pasifleşir" davranışı ölü koddu).
//
// Kaynaklar sırayla: mağaza `remona` meta bloğu, hazır kanonik nesne, doğrudan
// liste alanları, katalog `reasoning_options` ({type:'effort', values}) ve
// sonuç olarak yalnız "düşünüyor" bayrağı. Hiçbiri yoksa null döner: o zaman
// "meta yok → istemci karar vermez" davranışı korunur (bkz. app.js).
// `reasoning:false` açıkça eforu olmadığını söyler.
function effortMeta(r, meta, ruleSpec) {
  const caps = (r && r.capabilities && typeof r.capabilities === 'object' && !Array.isArray(r.capabilities))
    ? r.capabilities : null;

  // 1) Kanonik {supported, levels} nesnesi yayınlayan uçlar.
  for (const src of [meta && meta.effort, r && r.effort, caps && caps.effort]) {
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    if (src.supported === false) return { supported: false, levels: [] };
    const levels = effortLevels(src);
    if (levels.length || typeof src.supported === 'boolean') return { supported: true, levels };
  }

  // 2) Düz liste yayınlayan uçlar (metin de tek seviye sayılır).
  for (const src of [
    meta && meta.effortLevels,
    r && r.reasoning_effort,
    r && r.thinking_effort_level,
    r && r.effort_levels,
    caps && caps.reasoning_effort,
  ]) {
    const levels = effortLevels(src);
    if (levels.length) return { supported: true, levels };
  }

  // 3) Katalog biçimi (OpenCode Zen: reasoning_options:[{type:'effort',…}]).
  const opts = Array.isArray(r && r.reasoning_options) ? r.reasoning_options : [];
  for (const o of opts) {
    if (!o || typeof o !== 'object') continue;
    if (String(o.type || '').trim().toLowerCase() !== 'effort') continue;
    const levels = effortLevels(o);
    if (levels.length) return { supported: true, levels };
  }

  // 4) Yalnız "düşünüyor" bayrağı: seviye listesi yok → kısıt yok (tümü serbest).
  // 5) Uç HİÇBİR bildirimde bulunmadıysa yerleşik model kuralı devreye girer
  //    (providers/model-rules.json, ZCode'un declarative yetenek katmanı).
  //    Kural da yoksa null: "bilmiyorum" üç durumlu sözleşmenin parçasıdır —
  //    uydurma seviye yazmak menüyü yanlış kilitler.
  const on = (meta && typeof meta.reasoning === 'boolean') ? meta.reasoning
    : (r && typeof r.reasoning === 'boolean') ? r.reasoning
    : (caps && typeof caps.reasoning === 'boolean') ? caps.reasoning : null;
  if (on !== null) return { supported: on, levels: [] };
  return modelRules.effortMeta(ruleSpec) || null;
}

// --------------------------------------------------- çalışma alanı (B05) ----
//
// A04 açığı: geçit `body.workspace`e güveniyordu. Artık koşu kimliği taşıyan
// isteklerde (çocuk koşu: `parent_run_id`; kök koşu: `root_run_id`) defter
// AÇILMADAN ve ajan ÇAĞRILMADAN önce sahiplik doğrulanır. Kimlik yoksa bu
// blok hiç çalışmaz — bugünkü davranış ve gecikme aynı kalır.
//
// SALT OKUR: yalnız `rev-parse` + `worktree list --porcelain` (geçit `run`
// çağrılarında `locks:false` → `--no-optional-locks` kullanılır) ve fs okuma.
// Hiçbir dosya/dizin yazılmaz, oluşturulmaz, silinmez; kullanıcının commit
// edilmemiş işi korunur.

async function gitCurrentBranch(dir) {
  try {
    const r = await git.run(dir, ['--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'], { locks: false });
    if (!r.ok) return '';
    const s = String(r.out || '').trim();
    return s === 'HEAD' ? '' : s; // ayrık HEAD → boş (beklenen dalla eşleşmez)
  } catch { return ''; }
}

async function gitCommonRoot(dir) {
  try {
    const r = await git.run(dir, ['--no-optional-locks', 'rev-parse', '--git-common-dir'], { locks: false });
    if (!r.ok) return '';
    let p = String(r.out || '').trim();
    if (!p) return '';
    if (!path.isAbsolute(p)) p = path.resolve(dir, p);
    try { p = fs.realpathSync(p); } catch { p = path.resolve(p); }
    return path.basename(p) === '.git' ? path.dirname(p) : p;
  } catch { return ''; }
}

// findParentWorkspaceFromLedger — `parent_workspace` GÖNDERİLMEDİĞİNDE
// kullanılan belgelenmiş yedek: üst koşunun kalıcı defter satırı, kaydın
// tutulduğu çalışma alanının kökünü verir. Adaylar: iddia edilen çalışma
// alanı, onun depo kökü ve ortak `.git` dizininden çıkan ANA ağaç. Kayıt
// bulunamazsa '' döner → verify fail-closed `parent_mismatch` verir.
async function findParentWorkspaceFromLedger({ workspace, parentRunId }) {
  const ws = String(workspace || '').trim();
  const parentRun = String(parentRunId || '').trim();
  if (!ws || !parentRun) return '';
  const candidates = [];
  const push = (p) => {
    const s = String(p || '').trim();
    if (s && !candidates.some((x) => workspaceClaim.samePath(path, x, s))) candidates.push(s);
  };
  push(ws);
  push(git.repoRoot(ws));
  try { push(await gitCommonRoot(ws)); } catch { /* yoksay */ }
  for (const root of candidates) {
    let hit = null;
    try { hit = runEvents.findRun(root, parentRun); } catch { hit = null; }
    if (hit) return root;
  }
  return '';
}

const workspaceClaimDeps = {
  fs,
  path,
  git: {
    repoRoot: (dir) => git.repoRoot(dir),
    worktreeList: (dir) => git.worktreeList(dir),
    currentBranch: gitCurrentBranch,
    commonRoot: gitCommonRoot,
  },
  // Üst kaydı kalıcı defterden okuma yetkisi geçitte kalır; modül yalnız
  // sonucu kullanır (workspace-claim yalnız Node yerleşiklerini kullanır).
  findParentWorkspace: findParentWorkspaceFromLedger,
};

// verifyClaimForRun — gövdedeki accepted alanlar:
//   workspace, run_id, task_id, root_run_id, parent_run_id, attempt,
//   parent_workspace (B05), expected_branch (B05).
// `body.task_id` TEK BAŞINA GÜVENİLMEZ: sahiplik, üstün çalışma alanı ve
// worktree kaydı/dalıyla kanıtlanır. Kimlik alanı yoksa null döner (doğrulama
// atlanır; mevcut çağrı yolları değişmez).
async function verifyClaimForRun(body, runId) {
  const parentRunId = String(body.parent_run_id || '').trim();
  const rootRunId = String(body.root_run_id || '').trim();
  if (!parentRunId && !rootRunId) return null;
  const expectedBranch = String(body.expected_branch || '').trim();
  return workspaceClaim.verify({
    workspace: String(body.workspace || '').trim(),
    runId: String(runId || '').trim(),
    rootRunId,
    parentRunId,
    parentWorkspace: String(body.parent_workspace || '').trim(),
    // Kök koşuda dal beklentisi yalnız AÇIKÇA verilirse uygulanır: kök koşu
    // kullanıcının mevcut dalında koşar, `remona/sa-*` beklenmez.
    expectedBranch,
  }, workspaceClaimDeps);
}

// Ret kodunun HTTP karşılığı: istek eksik/geçersizse 400, sahiplik ihlaliyse
// 403. Gövde her iki durumda da `{error:{message, code:'workspace_mismatch',
// reason}}` biçimindedir (renderer ve CLI tek sözleşme okur).
function workspaceClaimStatus(reason) {
  if (reason === 'not_exists' || reason === 'not_dir' || reason === 'not_a_repo') return 400;
  return 403;
}

// ------------------------------------------------------------------- geçit ----

// `backgroundsRef` TEBLİ İŞARETİ (getter): gateway arka plan yöneticisinden
// önce kuruluyor, bu yüzden nesneyi değil geç gelen erişim yolunu alıyoruz.
// Çağrıldığı anda yönetici hazırdır (runLocalAgent sırasında).
//
// `browserCall(cmd, params)` ana süreçteki tarayıcı paneli komut kanalıdır
// (bkz. main.js). Ajan döngüsü ana süreçte koştuğu için renderer'daki panel
// yüzeyine yalnız bu kanaldan ulaşır.
function createProviderGateway({ store, log = () => {}, oauth = null, backgroundsRef = null, collabRef = null, browserCall = null, videoCall = null, computer = null, computerEnabledRef = null, visionBridgeRef = null, offlineProfile = null }) {
  const token = crypto.randomBytes(24).toString('hex');
  let server = null;
  let port = 0;
  let base = '';

  const info = () => ({ base, token, port });

  // ---- D09: çevrimdışı profil kapısı ----
  //
  // Profil nesnesi, mantıksal değer ya da getter olabilir; verilmezse ortam
  // anahtarı (`REMONA_OFFLINE=1`) okunur. Varsayılan KAPALI — normal davranış
  // değişmez. Profil açıkken loopback DIŞINDAKİ hiçbir sağlayıcı ucuna istek
  // gitmez: ret, çağrı/okuma başlamadan ve DNS çözümlemesi yapılmadan verilir.
  function offlineConfig() {
    return offlineMode.resolveConfig(typeof offlineProfile === 'function' ? offlineProfile() : offlineProfile);
  }

  // offlineEndpointRefusal — uç reddi varsa kullanıcıya dönen JSON gövdesi.
  // `code:'offline_refused'` makine okunur; `reason` loopback dışı uçta
  // `external_endpoint`tir. Hiçbir sağlayıcı çağrısı denemedi.
  function offlineEndpointRefusal(rawUrl) {
    const cfg = offlineConfig();
    if (!cfg.enabled) return null;
    const r = offlineMode.checkEndpoint(rawUrl, cfg);
    if (r.ok) return null;
    log(`çevrimdışı profil: uç reddedildi (${r.reason}) — ${r.endpoint || String(rawUrl || '')}`);
    return {
      error: {
        message: r.message + ' — hiçbir istek gönderilmedi.',
        code: 'offline_refused',
        reason: r.reason,
        endpoint: r.endpoint || String(rawUrl || ''),
        loopback: r.loopback === true,
      },
    };
  }

  // ---- C12: yetenek kapısı (seçim/ret, sessiz geçiş YOK) ----
  //
  // Seçili sağlayıcı + model, isteğin gerektirdiği yetenekleri karşılamıyorsa
  // istek UCA GİTMEDEN 400 ile reddedilir:
  //   · `none`    → yetenek yok (ör. tools isteği toolCall:false modelde)
  //   · `unknown` → uç/kayıt bildirmiyor; açık `best_effort:true` onayı yoksa ret
  // Ret gövdesi `code:'capability_missing'` taşır. Burada BAŞKA sağlayıcı ya
  // da model denenmez: sessiz geçiş yoktur. `partial` ret değildir (destek var,
  // sınır görünür). Kota isteğin ön koşulu değildir; görünürlüğü
  // publicProvider.compat.quotaFeed'ten okunur.
  function capabilityRefusal(p, body, extra, opts) {
    const needs = providerCompat.deriveNeeds(body, extra);
    const caps = Object.keys(needs);
    if (!caps.length) return null;
    const src = body && typeof body === 'object' ? body : {};
    const bestEffort = src.best_effort === true || src.allow_unknown_capability === true;
    const model = String(src.model || '').trim();
    const r = providerCompat.check({
      provider: p,
      model,
      need: caps,
      bestEffort,
      // Sohbet geçidi: tools alanını çevirmeyen protokolde (Messages) partial
      // yeterli değildir — araç şeması sessizce düşeceğine istek reddedilir.
      requireFull: opts && Array.isArray(opts.requireFull) ? opts.requireFull : [],
    });
    if (r.ok) return null;
    log(`${p.name}: yetenek reddi (${caps.join(',')}) — ${r.reason}`);
    // Coder koşusunda araç yeteneği yoksa kullanıcıya NEDEN ve NE YAPMALI
    // söylenir. Genel yetenek reddi doğru davranıştır (istek uca gitmez,
    // sessiz geçiş yok) ama "desteklenmiyor: araç (none)" tek başına model
    // değiştirmeyi öğretmez; agent.js'deki koruma mesajıyla aynı dili kullan.
    const toolsMissing = opts && opts.coderRun === true && (r.missing || []).includes('tools');
    return {
      error: {
        message: toolsMissing
          ? `İstek reddedildi — ${r.reason}. Seçili model araç çağıramıyor; ` +
            'coder modu araç destekleyen sohbet modelleriyle çalışır. Model listesinden başka bir model seçin.'
          : `İstek reddedildi — ${r.reason}`,
        code: 'capability_missing',
        reason: r.reason,
        provider_id: String(p.id || ''),
        model,
        missing: r.missing,
        unknown: r.unknown,
        degraded: r.degraded,
        hint: r.unknown.length && !bestEffort
          ? 'bilinmeyen yetenek için açık onay: gövdeye best_effort:true ekleyin'
          : 'destekleyen bir sağlayıcı/model seçin — otomatik geçiş yapılmaz',
      },
    };
  }

  // ---- model listesi + bağlantı sınaması (main tarafı) ----

  // Aynı sağlayıcı için EŞZAMANLI /models çekimleri tek isteğe iner: açılışta
  // test + boot adımı + renderer tazelemesi üst üste binebiliyor ve ücretsiz
  // hat IP kotasını boşuna yiyordu.
  const modelsInflight = new Map();

  function fetchModels(p) {
    const key = String((p && (p.id || p.baseUrl)) || '');
    const running = modelsInflight.get(key);
    if (running) return running;
    const job = fetchModelsNow(p).finally(() => { modelsInflight.delete(key); });
    modelsInflight.set(key, job);
    return job;
  }

  async function fetchModelsNow(p) {
    const url = modelsUrl(p);
    // D09 — çevrimdışı profil: model listesi de bir ağ çağrısıdır; haricî
    // uçta DNS bile denenmez.
    const offlineDenial = offlineEndpointRefusal(url);
    if (offlineDenial) {
      return { ok: false, offline_refused: true, reason: offlineDenial.error.reason, error: offlineDenial.error.message };
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    try {
      await assertSafeProviderUrl(url, p);
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          ...(await authHeaderFor(p, oauth)),
        },
        redirect: 'manual',
        signal: ctrl.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        return { ok: false, error: `yönlendirme desteklenmiyor (HTTP ${res.status})` };
      }
      const text = await res.text();
      if (!res.ok) return { ok: false, error: upstreamErrorText(p, res.status, text) };
      let j = null;
      try { j = JSON.parse(text); } catch { return { ok: false, error: 'model listesi JSON değil' }; }
      const rows = Array.isArray(j && j.data) ? j.data : (Array.isArray(j && j.models) ? j.models : []);

      const models = [];
      for (const r of rows) {
        const id = String((r && (r.id || r.name || r.model)) || '').trim();
        if (!id) continue;
        const mods = (r && r.architecture && r.architecture.input_modalities) || null;
        // Mağaza (reMona Platform) /v1/models meta bloğu (`remona`): görünen ad,
        // yayın fiyatı + ücretsiz/fiyatlanmamış işaretleri ve bağlam penceresi
        // (bkz. stepfun/catalog.mjs openAiModelList).
        const meta = (r && r.remona && typeof r.remona === 'object') ? r.remona : null;
        // Kural motoru: uç yetenek yayınlamadığında bağlam/efor buradan gelir.
        const spec = modelRules.resolveModelSpec(p, id);
        const rec = {
          id,
          name: String((r && (r.display_name || r.name)) || (meta && meta.name) || id),
          // Ucun /v1/models meta'sı varsa korunur (görsel + efor).
          vision: Array.isArray(mods) ? mods.includes('image') : null,
          // Düşünme eforu yeteneği: uç hangi biçimde bildirirse bildirsin
          // kanonik {supported, levels} nesnesine çevrilir (bkz. effortMeta).
          // null ise uç yayınlamıyor — renderer istemci karar vermez.
          effort: effortMeta(r, meta, spec),
          // vendor bağlam penceresi (bağlam göstergesi için)
          ctx: (meta && Number(meta.context) >= 1024) ? Math.round(Number(meta.context)) : (modelCtx(r) || modelRules.contextWindow(spec)),
        };
        const _se = Array.isArray(r && r.supported_endpoints) ? r.supported_endpoints : [];
        if (_se.includes('/messages')) rec.protocol = 'anthropic';
        else if (_se.includes('/chat/completions')) rec.protocol = 'chat';
        else if (_se.includes('/responses')) rec.protocol = 'responses';
        if (/free/i.test(id)) rec.free = true;
        if (meta) {
          if (meta.price && typeof meta.price === 'object') rec.price = meta.price;
          if (Array.isArray(meta.unitPrices) && meta.unitPrices.length) rec.unitPrices = meta.unitPrices;
          if (meta.free === true) rec.free = true;
          if (meta.priced === false) rec.priced = false;
          // Kullanılabilirlik: araç çağırma (coder için zorunlu), görme,
          // düşünce ve çıktı tavanı (bkz. stepfun/catalog.mjs remona bloğu).
          if (typeof meta.toolCall === 'boolean') rec.toolCall = meta.toolCall;
          if (typeof meta.vision === 'boolean') rec.vision = meta.vision;
          if (typeof meta.reasoning === 'boolean') rec.reasoning = meta.reasoning;
          if (Number(meta.maxOutput) >= 256) rec.maxOutput = Math.round(Number(meta.maxOutput));
        }
        models.push(rec);
        if (models.length >= 800) break;
      }
      if (!models.length) return { ok: false, error: 'model listesi boş döndü' };
      models.sort((a, b) => a.name.localeCompare(b.name, 'tr'));
      return { ok: true, models };
    } catch (e) {
      const m = String((e && e.message) || e);
      return { ok: false, error: /abort/i.test(m) ? 'model listesi zaman aşımı' : m };
    } finally {
      clearTimeout(t);
    }
  }

  async function testProvider(p) {
    // Model listesi hem adresi hem anahtarı sınar.
    const r = await fetchModels(p);
    if (!r.ok) return r;
    return { ok: true, detail: `${r.models.length} model` };
  }

  // testModel — TEK modeli sınar: uca küçük, akışlı bir sohbet isteği gider ve
  // İLK yanıt parçasının gelme süresi ölçülür (TTFT). Sağlayıcı sınaması
  // (testProvider) yalnız /v1/models listesini okur ve modelin GERÇEKTEN yanıt
  // verdiğini kanıtlamaz: kota, protokol uyuşmazlığı ya da kaldırılmış model
  // listede görünse bile isteği düşürür. Bu yol gerçek sohbet yolunu kullanır
  // ama ajan döngüsüne GİRMEZ: istek kendi loopback ağ geçidimize `localSearch`
  // olmadan gider, geçit onu birebir uca iletir (runLocalChatRequest → proxy).
  // Böylece protokol yönlendirmesi, kimlik başlıkları ve ücretsiz hat biçimi
  // gerçek istekle aynıdır. Akış ilk içerik parçasında KESİLİR: sınama ne
  // kotayı ne de bekleme süresini şişirir.
  //
  // Dönüş: { ok:true, ms, text } | { ok:false, ms, error }.
  async function testModel(p, modelId) {
    const mid = String(modelId || '').trim();
    if (!mid) return { ok: false, error: 'model belirtilmedi' };
    if (!(Array.isArray(p.models) ? p.models : []).some((m) => m && m.id === mid)) {
      return { ok: false, error: 'model kayıtlı değil: ' + mid };
    }
    if (!hasCredential(p)) {
      return {
        ok: false,
        error: supportsOAuth(p)
          ? 'giriş yapılmamış — reMona hesabıyla giriş yapın ya da API anahtarı girin'
          : 'API anahtarı yok — aşağıdaki alana yazıp kaydedin',
      };
    }
    if (!base) return { ok: false, error: 'ağ geçidi hazır değil' };
    // D09 — tek model sınaması da sağlayıcı ucuna gider: çevrimdışı profilde
    // haricî uç sınanmaz (yerel ağ geçidimize bile istek açılmaz).
    const offlineTest = offlineEndpointRefusal(p.baseUrl);
    if (offlineTest) return { ok: false, offline_refused: true, reason: offlineTest.error.reason, error: offlineTest.error.message };

    const ctrl = new AbortController();
    const budget = setTimeout(() => ctrl.abort(), MODEL_TEST_TIMEOUT_MS);
    const t0 = Date.now();
    try {
      const res = await fetch(`${base}/v1/p/${encodeURIComponent(p.id)}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: 'Bearer ' + token,
        },
        signal: ctrl.signal,
        // Akış ZORUNLU: anthropic/responses çeviricileri ve ücretsiz hat biçimi
        // akış üzerinden normalize edilir; tek biçimli SSE çözümlenir. Gövdede
        // `localSearch` YOKTUR — ağ geçidi isteği araç döngüsüne sokmaz.
        body: JSON.stringify({ model: mid, messages: [{ role: 'user', content: 'ping' }], stream: true }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, ms: Date.now() - t0, error: upstreamErrorText(p, res.status, text) };
      }
      const out = await readFirstDelta(res);
      const ms = Date.now() - t0;
      if (!out.got) return { ok: false, ms, error: out.error || 'yanıt vermedi' };
      return { ok: true, ms, text: out.text || '' };
    } catch (e) {
      const ms = Date.now() - t0;
      const msg = String((e && e.message) || e);
      return {
        ok: false,
        ms,
        error: /abort/i.test(msg)
          ? `yanıt vermedi (${Math.round(MODEL_TEST_TIMEOUT_MS / 1000)} sn zaman aşımı)`
          : msg,
      };
    } finally {
      clearTimeout(budget);
      // Yarıda kalan istek (hata, zaman aşımı) için iptal şart: soket serbest
      // kalsın. Akış zaten okunup kesildiyse abort etkisizdir (boşta duran
      // bağlantıyı undici kendi yönetir).
      try { ctrl.abort(); } catch { /* yoksay */ }
    }
  }

  // ---- görüntü köprüsü (D2): vizyon sağlayıcısına TEK atış ----
  // Köprü `call(payload)` ile buraya bağlanır. Sağlayıcı seçimi:
  //   1) payload.provider (store kayıt id'si ya da preset adı),
  //   2) yoksa kimlik bilgisi olan ilk `vision:true` etkin kayıt.
  // Model: payload.model, yoksa kaydın ilk modeli. İstek KENDİ loopback
  // proxy'mizden geçer: protokol çevirisi (anthropic/responses/zen), kimlik
  // başlıkları ve anahtar rotasyonu tek yerde kalır — köprü ikinci bir ağ
  // yığını doğurmaz.
  async function visionBridgeCall(payload) {
    const wantProvider = String((payload && payload.provider) || '').trim();
    const wantModel = String((payload && payload.model) || '').trim();
    let p = null;
    if (wantProvider) {
      p = store.listRaw().find((x) => x && (x.id === wantProvider || x.preset === wantProvider)) || null;
      if (!p) throw new Error('görüntü köprüsü: sağlayıcı bulunamadı: ' + wantProvider);
      if (p.enabled === false) throw new Error('görüntü köprüsü: sağlayıcı kapalı: ' + wantProvider);
      if (!hasCredential(p)) throw new Error('görüntü köprüsü: sağlayıcıda kimlik bilgisi yok: ' + (p.name || wantProvider));
    } else {
      p = store.listRaw().filter((x) => x && x.enabled !== false && hasCredential(x)).find((x) => x.vision === true) || null;
      if (!p) throw new Error('görüntü köprüsü: görsel destekli sağlayıcı yapılandırılmamış');
    }
    const models = Array.isArray(p.models) ? p.models : [];
    const model = wantModel || String((models.find((m) => m && m.id) || {}).id || '');
    if (!model) throw new Error('görüntü köprüsü: sağlayıcıda model yok: ' + (p.name || p.id));
    if (!base) throw new Error('görüntü köprüsü: ağ geçidi hazır değil');
    // D09 — köprü de model çağrısıdır: çevrimdışı profilde haricî uç reddedilir.
    const offlineBridge = offlineEndpointRefusal(p.baseUrl);
    if (offlineBridge) throw new Error(offlineBridge.error.message);
    const budget = Math.min(120000, Math.max(5000, Number(payload && payload.timeoutMs) || 90000));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), budget);
    try {
      const res = await fetch(base + '/v1/p/' + encodeURIComponent(p.id) + '/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: 'Bearer ' + token },
        signal: ctrl.signal,
        body: JSON.stringify({
          model,
          stream: true,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: String((payload && payload.prompt) || '') },
              { type: 'image_url', image_url: { url: String((payload && payload.dataUrl) || '') } },
            ],
          }],
        }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(upstreamErrorText(p, res.status, text));
      }
      const text = await readSseAllText(res);
      if (!text.trim()) throw new Error('görüntü köprüsü: sağlayıcı boş yanıt döndü');
      return { text };
    } finally {
      clearTimeout(timer);
      try { ctrl.abort(); } catch { /* yoksay */ }
    }
  }

  // ---- istek iletimi ----

  // proxy — sohbet isteğini uca iletir. Hedef uç, modelin YERLİ protokolüne
  // göre seçilir (zen kaydında `protocol`; diğer sağlayıcılarda kind):
  //   chat      → /chat/completions      (doğrudan aktarım, SSE birebir)
  //   responses → /responses             (responses.js çevirir)
  //   anthropic → /messages              (anthropic.js çevirir)
  // Protokol istek gövdesindeki modele bağlı olduğu için gövde önce okunur.
  // proxy(req, res, p, rest, preBody) — `preBody` verilmişse gövde zaten
  // okunmuş demektir ve yeniden okunmaz. Yönlendirme, sohbet arama kararı için
  // gövdeyi önce okuduğundan normal sohbet istekleri bu yoldan geçer.
  function proxy(req, res, p, restPathAndQuery, preBody) {
    // D09 — çevrimdışı profil: haricî sağlayıcı ucuna istek GÖVDESİ BİLE
    // okunmadan, DNS/bağlantı denenmeden ret. Loopback uçlar aynen çalışır.
    const offlineProxy = offlineEndpointRefusal(p && p.baseUrl);
    if (offlineProxy) return json(res, 403, offlineProxy);
    if (!hasCredential(p)) {
      const hint = supportsOAuth(p)
        ? ' — Ayarlar → Model ayarları: reMona hesabınızla giriş yapın ya da API anahtarı girin'
        : ' — Ayarlar → Model ayarları';
      return json(res, 400, { error: { message: `giriş yapılmamış${hint}`, type: 'no_key' } });
    }

    const baseUrl = String(p.baseUrl || '').replace(/\/+$/, '');
    const isChatPath = /^\/v1\/chat\/completions(\?|$)/.test(restPathAndQuery);
    const query = restPathAndQuery.includes('?') ? restPathAndQuery.slice(restPathAndQuery.indexOf('?')) : '';
    let transport = baseUrl.startsWith('https:') ? https : http;

    const onBody = async (bodyBuf) => {
      let payload = bodyBuf;
      let parsedBody = null;
      const parseBody = () => {
        if (parsedBody === null) {
          try { parsedBody = JSON.parse(bodyBuf.toString('utf8')); } catch { parsedBody = false; }
        }
        return parsedBody || null;
      };

      // C12 — yetenek kapısı: uç isteği GÖRMEDEN önce ret. Gereksinim yoksa
      // (düz sohbet, model listesi…) hiçbir ek iş yapılmaz. Sohbet yolunda
      // araç şeması TAM destek ister: geçit gövdeyi çevirirken `tools`
      // alanını düşüren protokol (Messages) bu yolda araçsız çalıştırılmaz.
      const refusal = capabilityRefusal(p, parseBody(), null, { requireFull: isChatPath ? ['tools'] : [] });
      if (refusal) return json(res, 400, refusal);

      // Yol: hangi uca gidilecek?
      let route = 'openai';
      if (isChatPath) {
        if (p.kind === 'anthropic') route = 'anthropic';
        else {
          // Karma uçlar (reMona Platform / OpenAI-uyumlu): modelin protocol alanına göre yönlendir.
          const mid = String((parseBody() || {}).model || '').trim();
          const rec = Array.isArray(p.models) ? p.models.find((m) => m && m.id === mid) : null;
          const proto = rec && rec.protocol ? rec.protocol : '';
          if (proto === 'anthropic') route = 'anthropic';
          else if (proto === 'responses') route = 'responses';
        }
      }
      let target;
      try {
        if (route === 'anthropic') target = new URL(baseUrl + '/messages' + query);
        else if (route === 'responses') target = new URL(baseUrl + '/responses' + query);
        else target = new URL(baseUrl + mapPath(p, restPathAndQuery));
        await assertSafeProviderUrl(target.toString(), p);
      } catch (err) {
        return json(res, 400, { error: { message: String((err && err.message) || ('geçersiz sağlayıcı adresi: ' + baseUrl)), type: 'bad_url' } });
      }
      transport = target.protocol === 'https:' ? https : http;

      const fwdHeaders = { Accept: req.headers['accept'] || 'application/json' };
      if (req.headers['content-type']) fwdHeaders['Content-Type'] = req.headers['content-type'];
      fwdHeaders['Accept-Encoding'] = 'identity'; // gövdeyi aynen aktarıyoruz
      Object.assign(fwdHeaders, await authHeaderFor(p, oauth));
      const usesXApiKey = route === 'anthropic'
        && (p.kind === 'anthropic' || p.auth === 'x-api-key');

      // Çoklu-anahtarlı sağlayıcılar için hız sınırı failover:
      // virgülle ayrılmış anahtarlar parse edilir; 429 alındığında sıradaki
      // anahtarla yeniden denenir. Tek anahtar olduğunda davranış değişmez.
      const keys = parseKeys(String(p.apiKey || ''));
      const keyCount = keys.length > 0 ? keys.length : 1;

      if (route === 'anthropic') {
        const body = parseBody() || {};
        const model = String(body.model || '').trim();
        const translated = anthropic.buildRequest(body, model);
        if (p.kind === 'anthropic' || p.auth === 'x-api-key') {
          delete fwdHeaders.Authorization;
        }
        payload = Buffer.from(JSON.stringify(translated), 'utf8');
        fwdHeaders['Content-Type'] = 'application/json';
      } else if (route === 'responses') {
        const body = parseBody() || {};
        const model = String(body.model || '').trim();
        const translated = responses.buildRequest(body, model);
        payload = Buffer.from(JSON.stringify(translated), 'utf8');
        fwdHeaders['Content-Type'] = 'application/json';
      }

      // attempt(idx) — keys[idx] ile tek deneme. 429 geldiyse ve sıradaki
      // anahtar varsa, yanıtın boşaltılmasıyla birlikte sıradaki anahtarla
      // yeniden denenir. Dönüş: Promise, yanıt istemciye tamamlandığında çözülür.
      function attempt(idx) {
        return new Promise((resolve) => {
          const h = { ...fwdHeaders };
          if (keys.length > 0) {
            if (usesXApiKey) h['x-api-key'] = keys[idx];
            else Object.assign(h, authHeadersForKey(p, keys[idx]));
          }
          const upReq = transport.request({
            protocol: target.protocol,
            hostname: target.hostname,
            port: target.port || (target.protocol === 'https:' ? 443 : 80),
            path: target.pathname + target.search,
            method: req.method,
            agent: target.protocol === 'https:' ? httpsAgent : httpAgent,
            headers: { ...h, 'Content-Length': Buffer.byteLength(payload) },
          });

          let sentHeaders = false;
          const firstByte = setTimeout(() => {
            if (!sentHeaders) {
              try { upReq.destroy(); } catch { /* yoksay */ }
              if (!res.headersSent) json(res, 504, { error: { message: `uç nokta yanıt vermedi (zaman aşımı)`, type: 'timeout' } });
              resolve();
            }
          }, FIRST_BYTE_TIMEOUT_MS);

          res.on('close', () => { try { upReq.destroy(); } catch { /* yoksay */ } });

          upReq.on('error', (err) => {
            clearTimeout(firstByte);
            if (sentHeaders || res.headersSent) { try { res.end(); } catch { /* yoksay */ } return; }
            json(res, 502, { error: { message: `bağlantı hatası — ${String((err && err.message) || err)}`, type: 'upstream_unreachable' } });
            resolve();
          });

          upReq.on('response', (upRes) => {
            sentHeaders = true;
            clearTimeout(firstByte);
            const ctype = String(upRes.headers['content-type'] || '');
            const model = String((parseBody() || {}).model || '');

            // Hız sınırı (429) + sıradaki anahtar var → yanıtı tüketen sonra
            // sıradaki anahtarla yeniden dene.
            if (upRes.statusCode === 429 && idx + 1 < keyCount) {
              upRes.resume();
              upRes.on('end', () => { resolve(attempt(idx + 1)); });
              upRes.on('error', () => { resolve(attempt(idx + 1)); });
              return;
            }

            // Çevrilen protokoller (anthropic / responses).
            if (route === 'anthropic' || route === 'responses') {
              const adapter = route === 'anthropic' ? anthropic : responses;
              if (upRes.statusCode !== 200) {
                let raw = '';
                upRes.setEncoding('utf8');
                upRes.on('data', (c) => { raw += c; });
                upRes.on('end', () => { json(res, upRes.statusCode, { error: { message: upstreamErrorText(p, upRes.statusCode, raw), type: 'upstream_error' } }); resolve(); });
                return;
              }
              if (ctype.includes('text/event-stream')) {
                res.writeHead(200, corsHeaders({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' }));
                const translator = adapter.createStreamTranslator({
                  model,
                  send: (frame) => { try { res.write(frame); } catch { /* istemci gitti */ } },
                  end: () => { try { res.end(); } catch { /* yoksay */ } resolve(); },
                });
                upRes.setEncoding('utf8');
                upRes.on('data', (c) => translator.feed(c));
                upRes.on('end', () => translator.close());
                upRes.on('error', () => translator.close());
                return;
              }
              let raw = '';
              upRes.setEncoding('utf8');
              upRes.on('data', (c) => { raw += c; });
              upRes.on('end', () => {
                try {
                  const j = JSON.parse(raw);
                  if (j && j.type === 'error') { json(res, upRes.statusCode || 502, { error: { message: upstreamErrorText(p, 502, raw), type: 'upstream_error' } }); resolve(); return; }
                  json(res, 200, adapter.fromResponse(j));
                  resolve();
                } catch {
                  json(res, 502, { error: { message: `yanıt çözümlenemedi`, type: 'bad_upstream_body' } });
                  resolve();
                }
              });
              return;
            }

            // Doğrudan aktarım (OpenAI uyumlu uçlar) — NVIDIA NIM burada.
            const headers = corsHeaders({
              'Content-Type': ctype || 'application/json; charset=utf-8',
              'Cache-Control': upRes.headers['cache-control'] || 'no-store',
            });
            for (const hh of ['x-request-id', 'retry-after']) {
              if (upRes.headers[hh]) headers[hh] = upRes.headers[hh];
            }
            res.writeHead(upRes.statusCode || 502, headers);
            upRes.on('error', (e) => {
              try { if (!res.writableEnded) res.end(); } catch { /* yoksay */ }
            });
            upRes.pipe(res);
            upRes.on('end', () => resolve());
            upRes.on('error', () => resolve());
          });

          upReq.end(payload);
        });
      }

      attempt(0);
    };

    (preBody ? Promise.resolve(preBody) : readBody(req))
      .then(onBody)
      .catch((e) => {
        if (!res.headersSent) json(res, 413, { error: { message: String((e && e.message) || e), type: 'bad_request' } });
      });
  }

  // ---- yerel ajan koşusu (istemci tarafı araç döngüsü) ----
  //
  // Uç kendi `/v1/agent/run` ucunu sunmuyorsa istek uca GİTMEZ: döngü burada
  // (ana süreçte) koşar ve tek bir SSE olay sözleşmesi yayınlanır. Böylece
  // coder modu tüm OpenAI uyumlu / Anthropic sağlayıcılarda çalışır; API
  // anahtarı yine ana süreçten dışarı çıkmaz.
  // ---- koşu ortası kullanıcı mesajı (steer) ----
  //
  // Yerel koşu sözleşmesi: POST /v1/agent/steer {run_id, text}. Koşu
  // başlarken kimliğini kaydeder; döngü her model turunun öncesinde kuyruğu
  // boşaltır ve mesajı sistem turu olarak okur. Kayıt koşu bitince silinir:
  // bilinmeyen kimlik 404'tür — koşu çoktan bitti, istemci mesajı kuyruğa alır.
  const steerRuns = new Map(); // run_id → { push, drain }

  // ── onay kapıları (yerel koşular) ──
  //
  // Döngü iki durumda buradan onay ister: "Değişiklikten önce sor" modunda
  // değiştiren her çağrı ve her modda hassas dosya çağrıları. Full access'te
  // ikincisi Ayarlar → Genel → Güvenlik anahtarıyla kapatılabilir
  // (istek `full_access_ask:false` taşır); ask/plan/build etkilenmez. İstek
  // SSE'de `approval` olayı olarak renderer'a gider,
  // Kullanıcının kararı POST /v1/agent/approve ile geri döner. Sözleşme:
  // {run_id, id, allow, always, tool, scope}; olay ayrıca reason:'sensitive'
  // taşır ve `save` (kalıcı kalıp) + `action` (izin aksiyonu) bilgisini de
  // taşır — böylece "her zaman izin ver" bir KURAL olarak yazılabilir.
  //
  // İki "her zaman" kapsamı vardır:
  //   · `always`  → YALNIZ bu koşuda, araç adına göre (mevcut sözleşme).
  //   · `scope:'always'` → kalıcı: `<ws>/.zai/permissions.json` içine
  //     {action, resource} allow kuralı yazılır (opencode `Request.save` eşi).
  //
  // HASSAS isteklerde kalıcı izin GEÇERSİZDİR: sır dosyaları sonraki
  // koşularda sessizce açık kalmasın diye her erişim yeniden sorulur.
  const approvalRuns = new Map(); // run_id → gate
  const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000; // karar beklenirken koşu sonsuza kilitlenmez

  function createApprovalGate(send) {
    const pending = new Map(); // id → { resolve, timer }
    const always = new Set();  // bu koşuda "hep izin ver" denen HASSAS OLMAYAN araçlar
    let seq = 0;
    return {
      request(tool, detail, meta) {
        const name = String(tool || '');
        const sensitive = !!(meta && meta.sensitive === true);
        if (!sensitive && always.has(name)) return Promise.resolve({ allow: true, always: true });
        const id = 'ap' + (++seq);
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            if (!pending.has(id)) return;
            pending.delete(id);
            resolve({ allow: false, reason: 'timeout' });
          }, APPROVAL_TIMEOUT_MS);
          const save = !sensitive && Array.isArray(meta && meta.save) ? meta.save.map(String).filter(Boolean) : [];
          pending.set(id, { resolve, timer, tool: name, sensitive, save });
          send('approval', {
            id,
            tool: name,
            detail: String(detail || ''),
            reason: sensitive ? 'sensitive' : '',
            // Kalıcı izin için gereken bilgi (proje kuralına yazılacak).
            action: String((meta && meta.action) || ''),
            resources: Array.isArray(meta && meta.resources) ? meta.resources.map(String) : [],
            save,
            persistable: save.length > 0,
            // Guardian yükseltmesi: kararı reddedilen eylem kullanıcıya
            // gerekçeleriyle gösterilir ve "yine de çalıştır" sunulur.
            guardian: meta && meta.guardian ? meta.guardian : null,
          });
        });
      },
      resolve(id, decision) {
        const key = String(id || '');
        const p = pending.get(key);
        if (!p) return false;
        pending.delete(key);
        clearTimeout(p.timer);
        const allow = decision && decision.allow === true;
        if (allow && decision.always === true && !p.sensitive) always.add(p.tool);
        p.resolve({
          allow,
          always: allow && !p.sensitive && decision && decision.always === true,
          // Kalıcı kural istenmişse ve istenebiliyorsa `save`'ı geri ver;
          // ajan döngüsü bunu `.zai/permissions.json`'a yazar.
          save: allow && !p.sensitive && p.save.length && decision && decision.scope === 'always' ? p.save : null,
          action: String((decision && decision.action) || ''),
          // "Yine de çalıştır": guardian reddini kullanıcı geçersiz kıldı.
          // Ajan döngüsü bunu eylem imzasına yazar ve aynı imza için bir daha
          // sormaz (Codex approveGuardianDeniedAction eşi).
          guardianOverride: allow && !!(decision && decision.guardian_override === true),
        });
        return true;
      },
      cancelAll() {
        for (const [, p] of pending) {
          clearTimeout(p.timer);
          p.resolve({ allow: false, reason: 'cancelled' });
        }
        pending.clear();
      },
    };
  }

  // ── soru kapısı (question aracı) ──
  //
  // Model koşu ortasında kullanıcıya soru sorar: soru SSE'de `question`
  // olayıyla renderer'a gider, yanıt POST /v1/agent/answer ile geri döner.
  // Sözleşme: {run_id, id, answers:[[..],..]} ya da {run_id, id,
  // dismissed:true, message?}. Onay kapısıyla aynı iskelet (onay yok, yalnız
  // yanıt/kapatma); karar 10 dk beklenir, sonra yanıtsız-kapatma sayılır.
  const questionRuns = new Map(); // run_id → gate

  function createQuestionGate(send) {
    const pending = new Map(); // id → { resolve, timer }
    let seq = 0;
    return {
      request(questions) {
        const id = 'q' + (++seq);
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            if (!pending.has(id)) return;
            pending.delete(id);
            resolve({ dismissed: true, message: '', reason: 'timeout' });
          }, APPROVAL_TIMEOUT_MS);
          pending.set(id, { resolve, timer });
          send('question', { id, questions });
        });
      },
      resolve(id, decision) {
        const key = String(id || '');
        const p = pending.get(key);
        if (!p) return false;
        pending.delete(key);
        clearTimeout(p.timer);
        if (decision && decision.dismissed === true) {
          p.resolve({ dismissed: true, message: String(decision.message || '') });
        } else {
          const raw = decision && Array.isArray(decision.answers) ? decision.answers : [];
          p.resolve({ answers: raw.map((a) => (Array.isArray(a) ? a.map((x) => String(x == null ? '' : x)) : [String(a == null ? '' : a)])) });
        }
        return true;
      },
      cancelAll() {
        for (const [, p] of pending) {
          clearTimeout(p.timer);
          p.resolve({ dismissed: true, message: '', reason: 'cancelled' });
        }
        pending.clear();
      },
    };
  }

  function answerLocalRunRequest(req, res) {
    readBody(req, 64 * 1024).then((buf) => {
      let body = {};
      try { body = JSON.parse(buf.toString('utf8')); } catch { /* boş gövde */ }
      const runId = String(body.run_id || '').trim();
      const id = String(body.id || '').trim();
      if (!runId || !id) return json(res, 400, { error: { message: 'run_id ve id gerekli', type: 'invalid_request_error' } });
      const gate = questionRuns.get(runId);
      if (!gate) return json(res, 404, { error: { message: 'bu run_id ile canlı koşu yok', type: 'invalid_request_error' } });
      const okResolved = gate.resolve(id, body);
      if (!okResolved) return json(res, 404, { error: { message: 'bekleyen soru bulunamadı (yanıtlanmış olabilir)', type: 'invalid_request_error' } });
      log(`soru yanıtı: ${id} → ${body.dismissed === true ? 'kapatıldı' : 'yanıtlandı'}`);
      return json(res, 200, { ok: true });
    }).catch((e) => json(res, 400, { error: { message: String((e && e.message) || e), type: 'bad_request' } }));
  }

  // ── sıfırlama ("bu noktaya sıfırla") ──
  //
  // POST /v1/agent/revert {workspace, chat_id, snapshot_id}: sınır koşudan
  // sonraki değişimleri dosyalara geri yazar, sonraki anlık görüntü
  // kayıtlarını siler. Koşu gerektirmez (koşu bitmiş de olabilir); ileti
  // kırpması renderer tarafındadır.
  function revertLocalRunRequest(req, res) {
    readBody(req, 16 * 1024).then((buf) => {
      let body = {};
      try { body = JSON.parse(buf.toString('utf8')); } catch { /* boş gövde */ }
      const workspace = String(body.workspace || '').trim();
      const chatId = String(body.chat_id || '').trim();
      const snapshotId = String(body.snapshot_id || '').trim();
      if (!workspace || !chatId || !snapshotId) {
        return json(res, 400, { error: { message: 'workspace, chat_id ve snapshot_id gerekli', type: 'invalid_request_error' } });
      }
      const conversationOnly = body.conversation_only === true || body.conversationOnly === true;
      let out;
      try {
        out = revertToSnapshot(workspace, chatId, snapshotId, { conversationOnly });
      } catch (e) {
        return json(res, 400, { error: { message: String((e && e.message) || e), type: 'invalid_request_error' } });
      }
      log(`sıfırlama: ${chatId}/${snapshotId} → ${conversationOnly ? 'yalnız konuşma' : out.restored.length + ' dosya'}`);
      return json(res, 200, { ok: true, restored: out.restored, deletedSnapshots: out.deletedSnapshots, ...(conversationOnly ? { conversationOnly: true } : {}) });
    }).catch((e) => json(res, 400, { error: { message: String((e && e.message) || e), type: 'bad_request' } }));
  }

  function approveLocalRunRequest(req, res) {
    readBody(req, 16 * 1024).then((buf) => {
      let body = {};
      try { body = JSON.parse(buf.toString('utf8')); } catch { /* boş gövde */ }
      const runId = String(body.run_id || '').trim();
      const id = String(body.id || '').trim();
      if (!runId || !id) return json(res, 400, { error: { message: 'run_id ve id gerekli', type: 'invalid_request_error' } });
      const gate = approvalRuns.get(runId);
      if (!gate) return json(res, 404, { error: { message: 'bu run_id ile canlı koşu yok', type: 'invalid_request_error' } });
      const okResolved = gate.resolve(id, {
        allow: body.allow === true,
        always: body.always === true,
        scope: body.scope === 'always' ? 'always' : '',
        action: String(body.action || ''),
        guardian_override: body.guardian_override === true,
      });
      if (!okResolved) return json(res, 404, { error: { message: 'bekleyen onay bulunamadı (karar verilmiş olabilir)', type: 'invalid_request_error' } });
      const scope = body.scope === 'always' ? ' · kalıcı kural' : (body.always === true ? ' (koşu boyunca)' : '');
      log(`onay kararı: ${id} → ${body.allow === true ? 'izin' : 'ret'}${scope}`);
      return json(res, 200, { ok: true });
    }).catch((e) => json(res, 400, { error: { message: String((e && e.message) || e), type: 'bad_request' } }));
  }

  function steerLocalRunRequest(req, res, p) {
    readBody(req, 64 * 1024).then((buf) => {
      let body = {};
      try { body = JSON.parse(buf.toString('utf8')); } catch { /* boş gövde */ }
      const runId = String(body.run_id || '').trim();
      const text = String(body.text || '').trim();
      if (!runId) return json(res, 400, { error: { message: 'run_id gerekli', type: 'invalid_request_error' } });
      if (!text) return json(res, 400, { error: { message: 'text gerekli', type: 'invalid_request_error' } });
      const inbox = steerRuns.get(runId);
      if (!inbox) {
        return json(res, 404, { error: { message: 'bu run_id ile canlı koşu yok (koşu bitmiş olabilir)', type: 'invalid_request_error' } });
      }
      const depth = inbox.push(text);
      log(`${p.name}: steer iletildi (${depth}. mesaj)`);
      return json(res, 200, { ok: true, queued: depth });
    }).catch((e) => json(res, 400, { error: { message: String((e && e.message) || e), type: 'bad_request' } }));
  }

  function runLocalAgentRequest(req, res, p) {
    // D09 — coder koşusu da model çağrısıdır: çevrimdışı profilde haricî uç
    // için SSE başlığı yazılmaz, defter açılmaz, model çağrısı SIFIR olur.
    const offlineRun = offlineEndpointRefusal(p && p.baseUrl);
    if (offlineRun) return json(res, 403, offlineRun);
    if (!hasCredential(p)) {
      const hint = supportsOAuth(p)
        ? ' — Ayarlar → Model ayarları: reMona hesabınızla giriş yapın ya da API anahtarı girin'
        : ' — Ayarlar → Model ayarları';
      return json(res, 400, { error: { message: `giriş yapılmamış${hint}`, type: 'no_key' } });
    }
    // Kalıcı koşu defteri (F3): SSE GEÇİCİDİR. Buradan geçen HER olay önce
    // deftere yazılır, sonra istemciye verilir — pencere çökerse ya da aynı
    // sohbet ikinci pencerede açılırsa zaman çizelgesi defterden yeniden
    // üretilebilsin (bkz. providers/run-events.js).
    let ledger = null;
    const send = (event, payload) => {
      if (ledger) {
        // "En iyi çaba": defter hatası ne koşuyu ne akışı düşürür.
        try { ledger.emit(event, payload); } catch { /* yoksay */ }
      }
      if (res.writableEnded || res.destroyed) return;
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`); } catch { /* istemci gitti */ }
    };
    const ctrl = new AbortController();
    res.on('close', () => {
      const e = new Error('koşu durduruldu');
      e.name = 'AbortError';
      ctrl.abort(e);
    });
    // Duruş yoklaması: model uzun düşünürken/kabuk uzun sürerken akış canlı kalsın.
    // B05: SSE başlıkları DOĞRULAMADAN SONRA yazılır; bu yüzden yoklama da
    // gövde okunup sahiplik onaylanınca başlar (ret yolu saf JSON döner).
    let keepAlive = null;
    readBody(req).then(async (buf) => {
      let body = {};
      try { body = JSON.parse(buf.toString('utf8')); } catch { /* boş gövde */ }
      // C12 — coder döngüsü araç/akış/iptal ister: seçili model bunları
      // sunmuyorsa koşu BAŞLAMAZ (SSE başlığı yazılmaz, model çağrısı SIFIR).
      const refusal = capabilityRefusal(p, body, { tools: true, stream: true, cancel: true }, { coderRun: true });
      if (refusal) return json(res, 400, refusal);
      // Koşu kimliği (run_id): istemci gönderdiyse koşu ortası mesaj kabul
      // edilir; kayıt koşu boyunca durur, bitince silinir.
      const runId = String(body.run_id || '').trim();
      // B05 — ÇALIŞMA ALANI SAHİPLİĞİ: defter açılmadan ve ajan çağrılmadan
      // önce iddia doğrulanır. Kimlik yoksa (kök koşu kimliksiz) hiç çalışmaz.
      // Ret: 400/403 + JSON; SSE başlığı yazılmaz, model çağrısı SIFIR olur.
      const claim = await verifyClaimForRun(body, runId);
      if (claim && claim.ok !== true) {
        const reason = String(claim.reason || 'parent_mismatch');
        log(`${p.name}: çalışma alanı reddedildi — ${reason}: ${claim.message || ''}`);
        return json(res, workspaceClaimStatus(reason), {
          error: {
            message: `Çalışma alanı doğrulanamadı (${reason}): ${claim.message || 'sahiplik kanıtlanamadı'}`,
            code: 'workspace_mismatch',
            reason,
          },
        });
      }
      res.writeHead(200, corsHeaders({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      }));
      keepAlive = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* yoksay */ } }, 5000);
      // Defter kökü ÇALIŞMA ALANI: anlık görüntülerle aynı yerleşim
      // (<çalışma alanı>/.remona/runs/<chatId>/<runId>.jsonl). Çalışma alanı
      // yoksa defter sessizce kapalı kalır (dosya yolu üretilmez).
      ledger = runEvents.createLedger({
        root: String(body.workspace || '').trim(),
        chatId: String(body.chat_id || '').trim(),
        runId: runId || `kosu-${Date.now().toString(36)}`,
        turn: body.turn,
        // Kimlik zinciri (B01): istemci deneme/kök bilgisini açıkça verdiyse
        // korunur; vermediyse runId'den türetilir (kök koşu → kendi kökü).
        taskId: String(body.task_id || '').trim(),
        rootRunId: String(body.root_run_id || '').trim(),
        parentRunId: String(body.parent_run_id || '').trim(),
        attempt: body.attempt,
      });
      const inbox = runId ? createSteerInbox() : null;
      if (inbox) steerRuns.set(runId, inbox);
      // Onay kapısı (ask modu + hassas dosya): koşu kimliği varsa kurulur ve
      // döngüye verilir.
      const gate = runId ? createApprovalGate(send) : null;
      if (gate) approvalRuns.set(runId, gate);
      // Soru kapısı (question aracı): koşu kimliği varsa kurulur; karar
      // /v1/agent/answer ile gelir, yanıtsız kapatma koşuyu bitirir.
      const qgate = runId ? createQuestionGate(send) : null;
      if (qgate) questionRuns.set(runId, qgate);
      try {
        // Arama kararı burada verilir: model yeteneği işaretliyse arama
        // sağlayıcının kendi kanalından, değilse uygulamanın arama altyapısından
        // gelir. Anahtarlar burada enjekte edilir (renderer'dan gelen gövdeye
        // güvenilmez — istemci kendi anahtarını gönderemez).
        const pol = searchPolicy(store, p, String(body.model || '').trim(), body.searchMode);
        body.nativeSearch = pol.nativeSearch;
        if (!pol.nativeSearch) body.search = pol.searchOpts;
        const imageGenEnabled = typeof store.isImageGenReady === 'function' ? store.isImageGenReady() : false;
        const imageGenConfig = typeof store.getImageGen === 'function' ? store.getImageGen() : null;
        // D2 görüntü köprüsü: ayar store'dan (config.visionBridge), çağrı
        // kanalı bu geçidin kendi loopback proxy'sinden geçer. Varsayılan
        // KAPALI: ayar yoksa/etkin değilse option null kalır (davranış aynı).
        let visionBridgeOpt = null;
        try {
          const settings = typeof visionBridgeRef === 'function' ? visionBridgeRef() : null;
          const vbCfg = visionBridge.readEvidenceConfig(settings);
          if (vbCfg.enabled) {
            visionBridgeOpt = { config: vbCfg, call: visionBridgeCall, log: (m) => log('köprü: ' + m) };
          }
        } catch (e) {
          log('görüntü köprüsü ayarı okunamadı: ' + String((e && e.message) || e));
        }
        const summary = await runLocalAgent({
          provider: p,
          request: body,
          signal: ctrl.signal,
          emit: send,
          log: (m) => log(`${p.name}: ${m}`),
          // Koşu ortası mesajlar bu kuyruktan okunur (bkz. steerLocalRunRequest).
          steer: inbox ? () => inbox.drain() : null,
          // Onay istekleri (ask modu + hassas dosya): karar /v1/agent/approve
          // ile gelir; hassas isteklerde "hep izin ver" sunucu tarafında yok
          // sayılır (gate.request meta.sensitive).
          approve: gate ? (tool, detail, meta) => gate.request(tool, detail, meta) : null,
          // Soru istekleri (question aracı): yanıt /v1/agent/answer ile gelir.
          question: qgate ? (questions) => qgate.request(questions) : null,
          // Arka plan komutları (bash background:true): süreç bu koşudan
          // bağımsız yaşar, bitiş tur başında modele bildirilir. Koşu BİTMİŞ
          // olsa bile süreçler öldürülmez — kullanıcı onları açıkça kapatmadı
          // (opencode recovery eşi).
          backgrounds: typeof backgroundsRef === 'function' ? (backgroundsRef() || null) : null,
          // Ajanlar arası koordinasyon defteri (bkz. providers/collab.js):
          // yazma kapıları ve `collab` aracı bunun üzerinden çalışır. Servis
          // yoksa koordinasyon kapalıdır (araç sunulmaz, kapı kurulmaz).
          collab: typeof collabRef === 'function' ? (collabRef() || null) : null,
          // Gömülü tarayıcı paneli (renderer'da yaşar) ve masaüstü denetimi
          // (ana süreç) — ikisi de kanaldan gelir, kanallar yoksa araç "bu
          // koşuda kullanılamıyor" hatası döner (sessizce sahte sonuç üretilmez).
          browserCall: typeof browserCall === 'function' ? browserCall : null,
          videoCall: typeof videoCall === 'function' ? videoCall : null,
          computer: computer || null,
          // Bilgisayar kullanımı kullanıcı ayarı (Ayarlar → Genel): kapalıyken
          // araç şemada bile görünmez. Kapı `full access` iznine ek olarak çalışır.
          computerEnabled: typeof computerEnabledRef === 'function' ? computerEnabledRef() === true : false,
          imageGenEnabled,
          imageGenConfig,
          // D2 — görüntü köprüsü (null = kapalı; agent.js davranışı değişmez).
          visionBridge: visionBridgeOpt,
          // D09 — çevrimdışı profil ajan döngüsüne de geçer: ağ araçları
          // reddedilir (network_tool_blocked) ve her model turu aynı uç
          // kapısından geçer.
          offline: offlineConfig(),
          // Kimlik başlıkları her turda çözülür: OAuth jetonunun süresi koşu
          // süresince dolarsa yenileme burada devreye girer (asıl jeton
          // anahtar/oturum mantığıyla aynı yoldan geçer).
          resolveAuth: async (extra = {}) => ({ ...(await authHeaderFor(p, oauth)), ...extra }),
        });
        log(`${p.name}: yerel coder ${summary.reason} · ${summary.steps} adım · ${summary.toolCalls} araç`);
      } catch (e) {
        // Döngü başlamadan düşen hatalar (çalışma alanı yok, model seçilmedi…)
        const msg = String((e && e.message) || e);
        log(`${p.name}: yerel coder hatası — ${msg}`);
        // `service_down`: sağlayıcı katmanı kendi deneme bütçesini tüketti —
        // işaret arayüze taşınır ki aynı tur sıfırdan on kez daha koşmasın.
        send('error', { message: msg, service_down: e && e.service_down === true });
        send('done', { reason: 'error', final_text: '', steps: 0, tool_calls: 0, duration_ms: 0, error: msg });
      } finally {
        if (inbox) steerRuns.delete(runId);
        if (gate) { gate.cancelAll(); approvalRuns.delete(runId); }
        if (qgate) { qgate.cancelAll(); questionRuns.delete(runId); }
        clearInterval(keepAlive);
        // Disk tavanı: sohbet başına en yeni N koşu kalır (TTL değil, sayı —
        // en yeni koşular kurtarma için değerlidir, en eskiler değil).
        if (ledger && ledger.file && ledger.stats && ledger.stats.written > 0) {
          try { runEvents.pruneRuns(String(body.workspace || '').trim(), String(body.chat_id || '').trim(), 40); } catch { /* yoksay */ }
        }
        try { res.end(); } catch { /* yoksay */ }
      }
    }).catch((e) => {
      clearInterval(keepAlive);
      if (!res.headersSent) json(res, 413, { error: { message: String((e && e.message) || e), type: 'bad_request' } });
      else { send('error', { message: String((e && e.message) || e) }); try { res.end(); } catch { /* yoksay */ } }
    });
  }

  // ---- sohbet araması (uygulama döngüsü) ----
  //
  // Sohbet isteği `localSearch:true` taşır ve bu bir AÇMA/KAPAMA anahtarı
  // değil, kanal bildirimidir: arama her hâlükârda açıktır. Alanı kendisi
  // işleyen uçlara istek DOKUNULMADAN iletilir; bilmeyen uçlar için döngü
  // burada, ana süreçte koşar — aksi hâlde sohbet modunda arama sessizce
  // kaybolurdu.
  //
  // Kanal kararı `searchPolicy` ile verilir (tek karar noktası): model
  // yeteneği işaretliyse ya da `searchMode:'native'` seçiliyse sağlayıcının
  // kendi araması, değilse uygulamanın araçları.
  function runLocalChatRequest(req, res, p, rest, bodyBuf) {
    // D09 — sohbet araması yolu proxy'yi atlar (döngü burada koşar); uç kapısı
    // bu yüzden ayrıca burada. Haricî uçta hiçbir model çağrısı başlamaz.
    const offlineChat = offlineEndpointRefusal(p && p.baseUrl);
    if (offlineChat) return json(res, 403, offlineChat);
    if (!hasCredential(p)) {
      const hint = supportsOAuth(p)
        ? ' — Ayarlar → Model ayarları: reMona hesabınızla giriş yapın ya da API anahtarı girin'
        : ' — Ayarlar → Model ayarları';
      return json(res, 400, { error: { message: `giriş yapılmamış${hint}`, type: 'no_key' } });
    }
    let body = null;
    try { body = JSON.parse(bodyBuf.toString('utf8')); } catch { /* boş gövde */ }
    // Arama istenmiyorsa eski yol (birebir aktarım) korunur.
    if (!body || body.localSearch !== true) return proxy(req, res, p, rest, bodyBuf);
    // C12 — arama döngüsü SSE üretir ve istemci iptalini dinler. Araç zorunlu
    // tutulmaz: araç çağıramayan modelde döngü kurulamaz ve istek aşağıdaki
    // mevcut araçsız aktarım yolundan geçer (sohbet görsel/ucuz modelde de
    // çalışır). Açık `tools` isteyen sohbet yukarıdaki proxy kapısından geçer.
    const loopRefusal = capabilityRefusal(p, body, { stream: true, cancel: true });
    if (loopRefusal) return json(res, 400, loopRefusal);
    // Araç çağıramayan model (görsel/video/ses vb.): arama döngüsü kurulamaz —
    // istek araç eklenmeden, DEĞİŞTİRİLMEDEN iletilir (eski davranış korunur).
    const modelRec = (Array.isArray(p.models) ? p.models : []).find((m) => m && m.id === String(body.model || '').trim());
    if (modelRec && modelRec.toolCall === false) return proxy(req, res, p, rest, bodyBuf);

    // Arama kararı ve anahtarlar ana süreçte kalır: renderer'dan gelen
    // gövdeye güvenilmez, `searchMode` yalnız kanal tercihidir.
    const pol = searchPolicy(store, p, String(body.model || '').trim(), body.searchMode);
    const request = {
      model: body.model,
      messages: body.messages,
      reasoning_effort: body.reasoning_effort,
      // Eşleme yolu (renderer `effortLevel` taşır): arama döngüsü gövdeyi
      // yeniden kurduğu için seviye burada da taşınır — agent.js uygular.
      effortLevel: body.effortLevel,
      nativeSearch: pol.nativeSearch,
      search: pol.searchOpts,
    };
    const model = String(body.model || '');

    res.writeHead(200, corsHeaders({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    }));
    const frame = (delta, finish, extra) => {
      if (res.writableEnded || res.destroyed) return;
      const payload = {
        id: 'chatcmpl-local', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000),
        model, choices: [{ index: 0, delta, finish_reason: finish || null }],
        ...(extra || {}),
      };
      try { res.write(`data: ${JSON.stringify(payload)}\n\n`); } catch { /* istemci gitti */ }
    };
    const emit = (event, payload) => {
      if (event === 'assistant_text') frame({ content: String((payload && payload.text) || '') });
      else if (event === 'reasoning') frame({ reasoning_content: String((payload && payload.text) || '') });
      else if (event === 'sources') frame({ search_sources: (payload && payload.sources) || [] });
      // Tur usage'ı son parçayla birlikte gider: bağlam pencereleri paneli ve
      // önbellek isabeti bu kayıttan beslenir (coder yoluyla aynı sözleşme).
      else if (event === 'usage') frame({}, null, { usage: payload || {} });
      else if (event === 'error') frame({ error: { message: String((payload && payload.message) || 'arama hatası'), type: 'local_search_error', service_down: !!(payload && payload.service_down) } });
    };
    // Duruş yoklaması: arama turları uzun sürebilir, akış canlı kalsın.
    const keepAlive = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* yoksay */ } }, 5000);
    const ctrl = new AbortController();
    res.on('close', () => {
      const e = new Error('istek durduruldu');
      e.name = 'AbortError';
      ctrl.abort(e);
    });
    const imageGenEnabled = typeof store.isImageGenReady === 'function' ? store.isImageGenReady() : false;
    const imageGenConfig = typeof store.getImageGen === 'function' ? store.getImageGen() : null;
    runLocalChatSearch({
      provider: p,
      request,
      signal: ctrl.signal,
      emit,
      log: (m) => log(`${p.name}: ${m}`),
      resolveAuth: async (extra = {}) => ({ ...(await authHeaderFor(p, oauth)), ...extra }),
      imageGenEnabled,
      imageGenConfig,
      // D09 — çevrimdışı profilde ağ araçları (web_search/web_fetch) reddedilir.
      offline: offlineConfig(),
    }).then((summary) => {
      log(`${p.name}: sohbet araması ${summary.mode} · ${summary.turns} tur · ${summary.sources} kaynak`);
    }).catch((e) => {
      const msg = String((e && e.message) || e);
      log(`${p.name}: sohbet araması hatası — ${msg}`);
      // Sağlayıcı hizmet kesintisi (bütçe tükendi): işaret arayüze taşınır.
      emit('error', { message: msg, service_down: e && e.service_down === true });
    }).finally(() => {
      clearInterval(keepAlive);
      frame({}, 'stop');
      try { if (!res.writableEnded) { res.write('data: [DONE]\n\n'); res.end(); } } catch { /* yoksay */ }
    });
  }

  function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders());
      return res.end();
    }
    // K7a — Host kapısı: jetonun yanına ikinci şermit. remote.js vekili Host
    // başlığını 127.0.0.1:port olarak yeniden yazdığı için meşru hiçbir akış
    // kapıya takılmaz; DNS yeniden bağlamada Host saldırganın alanına kayar.
    const gh = String(req.headers.host || '').toLowerCase();
    if (!/^127\.0\.0\.1(:\d+)?$/.test(gh) && !/^localhost(:\d+)?$/.test(gh)) {
      return json(res, 403, { error: { message: 'yanlış Host başlığı', type: 'gateway_host' } });
    }
    const auth = String(req.headers.authorization || '');
    if (!safeEqual(auth, 'Bearer ' + token)) {
      return json(res, 401, { error: { message: 'ağ geçidi jetonu geçersiz', type: 'gateway_auth' } });
    }

    if (url.pathname === '/v1/providers' && req.method === 'GET') {
      return json(res, 200, { ok: true, providers: store.list() });
    }

    // Koşu defteri (F3) — SALT OKUNUR. İki iş: (a) run_id verilmişse o koşunun
    // olaylarını ve projeksiyonunu döndür, (b) verilmemişse sohbetin koşularını
    // listele. Yazma yolu yoktur: defteri yalnız koşuyu yürüten süreç besler.
    // Kimlik doğrulaması yukarıdaki jeton kapısından geçer; yol üretimi
    // `safeName` ile sınırlanır (dizin geçişi imkânsız).
    if (url.pathname === '/v1/agent/events' && req.method === 'GET') {
      const workspace = String(url.searchParams.get('workspace') || '').trim();
      const chatId = String(url.searchParams.get('chat_id') || '').trim();
      const runId = String(url.searchParams.get('run_id') || '').trim();
      if (!workspace) return json(res, 400, { ok: false, error: 'workspace gerekli' });
      if (!runId) {
        return json(res, 200, { ok: true, runs: runEvents.listRuns(workspace, chatId) });
      }
      // replayProject: olaylar + projeksiyon + kimlik zinciri + sıralı adımlar
      // + tekrar/legacy sayaçları TEK geçişte. Masaüstü ve CLI aynı özeti okur.
      const r = runEvents.replayProject({ root: workspace, chatId, runId });
      return json(res, 200, {
        ok: true,
        run_id: runId,
        file: r.file,
        missing: r.missing === true,
        events: r.events,
        skipped_lines: r.skippedLines,
        duplicates: r.duplicates || 0,
        legacy: r.legacy === true,
        run: r.run,
        steps: r.steps,
        // Projeksiyon: defterden kurulan zaman çizelgesi. Renderer bunu yalnız
        // `timeline` boş/yarım kaldığında kullanır (canlı yol tek kaynak kalır).
        parts: url.searchParams.get('project') === '0' ? undefined : r.parts,
        meta: url.searchParams.get('project') === '0' ? undefined : r.meta,
      });
    }

    if (url.pathname === '/v1/providers/test' && req.method === 'POST') {
      return readBody(req, 1024 * 64).then(async (buf) => {
        let body = {};
        try { body = JSON.parse(buf.toString('utf8')); } catch { /* boş */ }
        const p = store.get(body.id);
        if (!p) return json(res, 404, { ok: false, error: 'sağlayıcı bulunamadı' });
        const r = await testProvider(p);
        const pub = store.setLastTest(p.id, r);
        return json(res, 200, { ok: r.ok === true, detail: r.detail || '', error: r.error || '', provider: pub });
      }).catch((e) => json(res, 400, { ok: false, error: String((e && e.message) || e) }));
    }

    if (url.pathname === '/v1/providers/models' && req.method === 'POST') {
      return readBody(req, 1024 * 64).then(async (buf) => {
        let body = {};
        try { body = JSON.parse(buf.toString('utf8')); } catch { /* boş */ }
        const p = store.get(body.id);
        if (!p) return json(res, 404, { ok: false, error: 'sağlayıcı bulunamadı' });
        const r = await fetchModels(p);
        if (!r.ok) {
          // D09 — çevrimdışı ret makine okunur alanlarla döner (çağrı yok).
          return json(res, 200, {
            ok: false,
            error: r.error,
            ...(r.offline_refused === true ? { offline_refused: true, reason: r.reason || 'external_endpoint' } : {}),
          });
        }
        store.setModels(p.id, r.models);
        return json(res, 200, { ok: true, count: r.models.length, provider: store.list().find((x) => x.id === p.id) });
      }).catch((e) => json(res, 400, { ok: false, error: String((e && e.message) || e) }));
    }

    const m = /^\/v1\/p\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (m) {
      const p = store.get(m[1]);
      if (!p) return json(res, 404, { error: { message: 'sağlayıcı bulunamadı: ' + m[1], type: 'unknown_provider' } });
      if (p.enabled === false) return json(res, 409, { error: { message: `bağlantı kapalı (Ayarlar → Model ayarları)`, type: 'provider_disabled' } });
      const rest = (m[2] || '/') + url.search;
      // Coder: uç kendi /v1/agent/run ucunu sunuyorsa istek ona gider; aksi
      // hâlde döngü yerelde koşar.
      if (req.method === 'POST' && /^\/v1\/agent\/run(\?|$)/.test(rest) && supportsLocalAgent(p)) {
        return runLocalAgentRequest(req, res, p);
      }
      // Koşu ortası mesaj: yerel koşularda kuyruk burada.
      if (req.method === 'POST' && /^\/v1\/agent\/steer(\?|$)/.test(rest) && supportsLocalAgent(p)) {
        return steerLocalRunRequest(req, res, p);
      }
      // ask modu onay kararı: yerel koşularda kapı burada.
      if (req.method === 'POST' && /^\/v1\/agent\/approve(\?|$)/.test(rest) && supportsLocalAgent(p)) {
        return approveLocalRunRequest(req, res);
      }
      // soru yanıtı (question aracı): yerel koşularda kapı burada.
      if (req.method === 'POST' && /^\/v1\/agent\/answer(\?|$)/.test(rest) && supportsLocalAgent(p)) {
        return answerLocalRunRequest(req, res);
      }
      // sıfırlama ("bu noktaya sıfırla"): koşu gerektirmez; çalışma alanı
      // dosyalarını anlık görüntüye geri yazar (ileti kırpması istemcide).
      if (req.method === 'POST' && /^\/v1\/agent\/revert(\?|$)/.test(rest)) {
        return revertLocalRunRequest(req, res);
      }
      // Sohbet: arama kanalı kararı gövdede olduğu için gövde ÖNCE okunur.
      // Uç `localSearch` alanını bilmiyorsa döngü ana süreçte koşar →
      // `runLocalChatRequest`.
      if (req.method === 'POST' && /^\/v1\/chat\/completions(\?|$)/.test(rest) && supportsLocalAgent(p)) {
        return readBody(req)
          .then((buf) => runLocalChatRequest(req, res, p, rest, buf))
          .catch((e) => {
            if (!res.headersSent) json(res, 413, { error: { message: String((e && e.message) || e), type: 'bad_request' } });
          });
      }
      // Sohbet: gövde DOKUNMADAN iletilir. Arama anahtarı (`localSearch`) ve
      // kanal seçimi (`searchMode`) sağlayıcının kararıdır; alanı tanımayan
      // uçlar bilmedikleri alanları yok sayar.
      return proxy(req, res, p, rest);
    }

    return json(res, 404, { error: { message: 'bilinmeyen ağ geçidi yolu: ' + url.pathname, type: 'not_found' } });
  }

  return {
    info,
    async start() {
      if (server) return info();
      server = http.createServer((req, res) => {
        try {
          handle(req, res);
        } catch (e) {
          if (!res.headersSent) json(res, 500, { error: { message: String((e && e.message) || e), type: 'gateway_error' } });
        }
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          port = server.address().port;
          base = `http://127.0.0.1:${port}`;
          resolve();
        });
      });
      log(`sağlayıcı ağ geçidi hazır: ${base}`);
      return info();
    },
    async stop() {
      if (!server) return;
      const s = server;
      server = null;
      // `close()` tek başına YETMEZ: istemcinin keep-alive bağlantısı açık
      // kaldıkça callback hiç gelmez ve CLI kapanışta asılı kalır (ölçüldü:
      // `e2e ask` 90 sn zaman aşımı). Önce boştaki bağlantılar, sonra üst
      // sınırla hepsi kapatılır; kapanış 1,5 sn'yi geçmez.
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        try {
          if (typeof s.closeIdleConnections === 'function') s.closeIdleConnections();
        } catch { /* eski Node */ }
        try {
          s.close(() => { clearTimeout(timer); resolve(); });
        } catch { clearTimeout(timer); resolve(); }
        const force = setTimeout(() => {
          try { if (typeof s.closeAllConnections === 'function') s.closeAllConnections(); } catch { /* yoksay */ }
        }, 50);
        if (force.unref) force.unref();
      });
    },
    fetchModels,
    testProvider,
    testModel,
  };
}

module.exports = { createProviderGateway, modelsUrl, mapPath, modelCtx, effortMeta, effortLevels, validateProviderUrl, assertSafeProviderUrl };
