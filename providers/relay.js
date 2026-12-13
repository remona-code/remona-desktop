// Mobil uzaktan denetim — GENEL BAĞLANTI istemcisi (relay).
//
// Yerel sunucu yalnız LAN'a bakar; telefon mobil verideyken ona ulaşamaz.
// Bu istemci DIŞA doğru bir kanal açar (relay sunucusuna uzun yoklama):
//
//   masaüstü ──poll──► relay (remona.net/…) ◄──HTTPS── telefon
//        └──► istek yerel `dispatch`'ten geçer (AYNI jeton/CSRF/komut kapıları)
//             ve yanıt relay'e yazılır.
//
// Tasarım kararları:
//   • TEK istek yolu: relay'den gelen istek, LAN sunucusuyla AYNI `dispatch`
//     fonksiyonuna verilir — güvenlik kapıları iki yolda ayrışmaz.
//   • Gerçek telefon IP'si relay başlığından gelir ve `relay:` ön ekiyle
//     sayılır: jeton freni ve cihaz sayaçları telefon bazında çalışır; LAN
//     adaptörü bu başlığı GÖRMEZ (orada soket adresi esastır).
//   • Canlı akış (SSE) relay'den TAŞINMAZ: `{sse:true}` yanıtı 501'e çevrilir,
//     telefon otomatik olarak yoklamaya düşer.
//   • Yeniden bağlanma kademeli (1→2→4…15 sn); her başarılı yoklamada sıfırlanır.
//
// Saf Node: fetch + AbortController. Electron bilmez (DI ile test edilir).
'use strict';

const crypto = require('crypto');
const { URL } = require('url');

const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
const POLL_WAIT_MS = 20000;     // sunucunun beklediği süre
const POLL_ABORT_MS = 32000;    // ağ gecikmesi için pay
const MAX_INFLIGHT = 4;         // aynı anda işlenen telefon isteği

function isSafeRelayEndpoint(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') {
    const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1' || h.startsWith('127.');
  }
  return false;
}

function deriveSplitCredentials(rawKey, explicitChannelId, explicitHostSecret) {
  const chIn = String(explicitChannelId || '').trim();
  const hsIn = String(explicitHostSecret || '').trim();
  const kIn = String(rawKey || '').trim();
  if (chIn && hsIn) return { key: kIn || chIn, channelId: chIn, hostSecret: hsIn };
  if (kIn && hsIn) return { key: kIn, channelId: chIn || kIn, hostSecret: hsIn };
  if (!kIn) return { key: '', channelId: '', hostSecret: '' };
  const channelId = chIn || crypto.createHmac('sha256', kIn).update('remona-relay-channel-v1').digest('base64url').slice(0, 32);
  const hostSecret = crypto.createHmac('sha256', kIn).update('remona-relay-host-secret-v1').digest('base64url').slice(0, 43);
  return { key: kIn, channelId, hostSecret };
}

function createRelay({
  log = () => {},
  dispatch = async () => ({ status: 501, headers: {}, body: '{}' }),
  tokenProvider = () => '',
  fetchImpl = globalThis.fetch,
} = {}) {
  let running = false;
  let loopToken = 0;
  let cfg = { endpoint: '', key: '', channelId: '', hostSecret: '', enabled: false };
  let state = 'off';            // off | connecting | online | error
  let lastError = '';
  let latencyMs = 0;
  let requests = 0;
  let replies = 0;
  let lastPollAt = 0;
  let connectedAt = 0;
  let inflight = 0;
  const waiting = [];

  const url = (p) => cfg.endpoint.replace(/\/+$/, '') + p;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function publicUrl() {
    if (!cfg.endpoint || !cfg.channelId) return '';
    return cfg.endpoint.replace(/\/+$/, '') + '/' + encodeURIComponent(cfg.channelId) + '/';
  }

  function status() {
    const online = state === 'online';
    const pubUrl = publicUrl();
    const token = typeof tokenProvider === 'function' ? String(tokenProvider() || '').trim() : '';
    const publicUrlWithToken = pubUrl && token ? (pubUrl.replace(/\/+$/, '') + '/#t=' + encodeURIComponent(token)) : pubUrl;
    return {
      enabled: cfg.enabled === true,
      configured: !!(cfg.endpoint && cfg.channelId && cfg.hostSecret && isSafeRelayEndpoint(cfg.endpoint)),
      endpoint: cfg.endpoint,
      key: cfg.key,
      channelId: cfg.channelId,
      publicUrl: pubUrl,
      publicUrlWithToken,
      token,
      state,
      online,
      ready: online && (Date.now() - lastPollAt) < 45000,
      latencyMs,
      requests,
      replies,
      inflight,
      lastError,
      lastPollAt,
      connectedAt,
    };
  }

  async function post(path, body, timeoutMs, hostSecretOverride) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch { /* yoksay */ } }, timeoutMs);
    const secret = hostSecretOverride !== undefined ? hostSecretOverride : cfg.hostSecret;
    try {
      const started = Date.now();
      const res = await fetchImpl(url(path), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Relay-Host-Secret': String(secret || ''),
        },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: ctrl.signal,
        cache: 'no-store',
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text || '{}'); } catch { json = null; }
      return { ok: res.ok, status: res.status, json, ms: Date.now() - started };
    } finally { clearTimeout(timer); }
  }

  // acquire/release — aynı anda en çok MAX_INFLIGHT istek işlenir: yavaş bir
  // istek (dosya okuma, onay bekleme) kısa istekleri bloklamaz.
  function acquire() {
    if (inflight < MAX_INFLIGHT) { inflight++; return Promise.resolve(); }
    return new Promise((r) => waiting.push(r));
  }
  function release() {
    inflight--;
    const next = waiting.shift();
    if (next) { inflight++; next(); }
  }

  async function handleEvent(ev) {
    const ip = 'relay:' + String((ev && ev.clientIp) || '?');
    let out = null;
    try {
      out = await dispatch({
        method: (ev && ev.method) || 'GET',
        path: (ev && ev.path) || '/',
        headers: (ev && ev.headers) || {},
        body: (ev && typeof ev.body === 'string') ? ev.body : '',
        ip,
      });
    } catch (e) {
      out = { status: 500, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ok: false, error: String((e && e.message) || e) }) };
    }
    if (!out) out = { status: 500, headers: {}, body: '{}' };
    // Canlı akış relay'den taşınmaz (soket yok): telefon yoklamaya düşsün.
    // `proxy` de aynı kapıya girer: sağlayıcı ağ geçidi yolu (ajan koşusu SSE'si)
    // bayt bayt akmalıdır; uzun yoklamada koşu bitene kadar görünmez olurdu.
    if (out.sse === true || out.proxy) {
      out = { status: 501, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ok: false, error: 'canlı akış genel bağlantıda yok — yoklama kullanılıyor' }) };
    }
    requests++;
    const replyHeaders = {};
    if (out.headers && typeof out.headers === 'object') {
      for (const [k, v] of Object.entries(out.headers)) {
        if (v !== undefined && v !== null) replyHeaders[String(k).toLowerCase()] = String(v);
      }
    }
    const r = await post('/_relay/reply', {
      key: cfg.channelId,
      channelId: cfg.channelId,
      id: ev && ev.id,
      status: out.status,
      headers: replyHeaders,
      body: typeof out.body === 'string' ? out.body : String(out.body === undefined ? '' : out.body),
    }, 15000);
    if (r.ok) replies++;
    else log('yanıt iletilemedi (' + r.status + '): ' + (ev && ev.id));
  }

  async function runLoop(token) {
    let attempt = 0;
    while (running && token === loopToken) {
      try {
        state = attempt === 0 ? state : 'connecting';
        const hello = await post('/_relay/hello', { key: cfg.channelId, channelId: cfg.channelId, client: 'reMona ' + process.platform }, 12000);
        if (!hello.ok || !hello.json || hello.json.ok !== true) {
          throw new Error('köprü reddetti: ' + String((hello.json && hello.json.error) || ('HTTP ' + hello.status)));
        }
        latencyMs = hello.ms;
        state = 'online';
        connectedAt = Date.now();
        lastError = '';
        attempt = 0;
        log('genel bağlantı açık — ' + publicUrl() + ' (' + latencyMs + ' ms)');
        // Yoklama döngüsü: hata olursa dıştaki döngü geri çekilmeli yeniden bağlanır.
        while (running && token === loopToken) {
          const p = await post('/_relay/poll', { key: cfg.channelId, channelId: cfg.channelId, wait: POLL_WAIT_MS }, POLL_ABORT_MS);
          if (!p.ok || !p.json || p.json.ok !== true) {
            throw new Error('yoklama hatası: ' + String((p.json && p.json.error) || ('HTTP ' + p.status)));
          }
          latencyMs = p.ms;
          lastPollAt = Date.now();
          state = 'online';
          for (const ev of (Array.isArray(p.json.events) ? p.json.events : [])) {
            await acquire();
            handleEvent(ev).catch((e) => log('istek işlenemedi: ' + String((e && e.message) || e))).finally(release);
          }
        }
      } catch (e) {
        if (!running || token !== loopToken) break;
        state = 'error';
        lastError = String((e && e.message) || e);
        const anyInflight = inflight > 0;
        const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
        attempt++;
        log('genel bağlantı koptu (' + lastError + ') — ' + Math.round(wait / 1000) + ' sn sonra yeniden' + (anyInflight ? ' (işlenen istekler sürüyor)' : ''));
        await sleep(wait);
      }
    }
    state = running ? 'connecting' : 'off';
  }

  return {
    // configure — ayarları uygular; açık/kapalı geçişinde kanal kurulur/kapanır.
    configure(next = {}) {
      const prev = cfg;
      const creds = deriveSplitCredentials(next.key, next.channelId, next.hostSecret);
      cfg = {
        enabled: next.enabled === true,
        endpoint: String(next.endpoint || '').trim().replace(/\/+$/, ''),
        key: creds.key,
        channelId: creds.channelId,
        hostSecret: creds.hostSecret,
      };
      const changed = prev.enabled !== cfg.enabled
        || prev.endpoint !== cfg.endpoint
        || prev.channelId !== cfg.channelId
        || prev.hostSecret !== cfg.hostSecret;
      if (!changed) return status();
      if (running) { this.stop(); }
      if (cfg.enabled) {
        if (!cfg.endpoint || !cfg.channelId || !cfg.hostSecret) {
          state = 'error';
          lastError = 'uç noktası ya da anahtar eksik';
        } else if (!isSafeRelayEndpoint(cfg.endpoint)) {
          state = 'error';
          lastError = 'genel bağlantı adresi yalnız https:// (veya yerel loopback) olabilir';
        } else {
          this.start();
        }
      } else {
        state = 'off';
        lastError = '';
      }
      return status();
    },
    start() {
      if (running) return status();
      if (!cfg.endpoint || !cfg.channelId || !cfg.hostSecret) { state = 'error'; lastError = 'uç noktası ya da anahtar eksik'; return status(); }
      if (!isSafeRelayEndpoint(cfg.endpoint)) { state = 'error'; lastError = 'genel bağlantı adresi yalnız https:// (veya yerel loopback) olabilir'; return status(); }
      running = true;
      state = 'connecting';
      loopToken++;
      const token = loopToken;
      runLoop(token).catch((e) => { log('döngü düştü: ' + String((e && e.message) || e)); state = 'error'; });
      return status();
    },
    stop() {
      if (!running) { state = 'off'; return status(); }
      const wasChannelId = cfg.channelId;
      const wasHostSecret = cfg.hostSecret;
      running = false;
      loopToken++;
      state = 'off';
      // Köprüye "gidiyorum" de (kuyruktaki istekler hemen kapansın).
      post('/_relay/bye', { key: wasChannelId, channelId: wasChannelId }, 4000, wasHostSecret).catch(() => { /* yoksay */ });
      while (waiting.length) { inflight--; const w = waiting.shift(); w(); inflight++; }
      return status();
    },
    status,
    publicUrl,
    _cfg: () => ({ enabled: cfg.enabled, endpoint: cfg.endpoint, key: cfg.key, channelId: cfg.channelId, hasHostSecret: !!cfg.hostSecret }),
  };
}

module.exports = { createRelay, isSafeRelayEndpoint, deriveSplitCredentials };
