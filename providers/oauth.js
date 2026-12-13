// reMona — OAuth 2.0 istemcisi (ANA SÜREÇ).
//
// Sağlayıcı deposundaki bir kayıt, kendi reMona Platform sitesine (mağaza)
// OAuth ile giriş yapabilir: kullanıcı gerçek tarayıcıda hesabına giriş yapar,
// uygulama yalnız kısa ömürlü erişim jetonu + yenileme jetonu alır. Şifre ve
// API anahtarı uygulamaya hiç geçmez.
//
// Akış (RFC 8252 — masaüstü/kamusal istemci):
//   1. 127.0.0.1 üzerinde rastgele portta geri çağrı sunucusu açılır.
//   2. Sistem tarayıcısında yetkilendirme adresi açılır (PKCE S256 + state).
//   3. Tarayıcı, onay sonrası geri çağrı adresine yönlenir; sunucu kodu yakalar.
//   4. Kod, PKCE doğrulayıcısıyla jeton ucunda değişilir.
//   5. Erişim jetonu + yenileme jetonu sağlayıcı kaydına yazılır (anahtar gibi
//      yalnız ana süreçte); isteklerde Bearer olarak kullanılır, süresi
//      dolmadan yenileme jetonuyla tazelenir.
//
// Test edilebilirlik: tarayıcı açma (openExternal) ve HTTP (fetchImpl) dışarıdan
// verilir; geri çağrı sunucusu gerçek 127.0.0.1 sunucusudur (desktop/tools/
// oauth-check.mjs akışı sahte "tarayıcı" ile baştan sona çalıştırır).
'use strict';

const http = require('http');
const crypto = require('crypto');

const CLIENT_ID = 'remona-ide';
const SCOPES = 'inference account';
const ACCESS_SKEW_MS = 2 * 60 * 1000;   // süresi geçmeden 2 dk önce yenile
const FLOW_TIMEOUT_MS = 3 * 60 * 1000;  // tarayıcı turu için üst sınır
const CALLBACK_PATH = '/callback';

const base64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function assertOAuthBaseUrl(baseUrl) {
  let u;
  try {
    u = new URL(String(baseUrl || '').trim());
  } catch {
    throw new Error('geçersiz OAuth taban adresi');
  }
  if (u.username || u.password) {
    throw new Error('OAuth adresi kimlik bilgisi içeremez');
  }
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && isLoopbackHost(u.hostname)) return u;
  throw new Error('OAuth için uzak adreslerde https:// zorunludur');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  if (!x.length || x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pkcePair() {
  const verifier = base64url(crypto.randomBytes(48));
  const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

// siteRoot — sağlayıcı adresinden site kökü: '…/v1' soyulur, böylece aynı akış
// canlı (https://remona.net/v1) ve yerel geliştirme (http://127.0.0.1:8090/v1)
// dağıtımlarında çalışır.
function siteRoot(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  return base.replace(/\/v1$/i, '');
}

function endpointsFor(baseUrl) {
  assertOAuthBaseUrl(baseUrl);
  const root = siteRoot(baseUrl);
  return {
    authorize: root + '/oauth/authorize',
    token: root + '/oauth/token',
    userinfo: root + '/oauth/userinfo',
    revoke: root + '/oauth/revoke',
  };
}

function authorizeUrl(endpoints, { redirectUri, state, challenge }) {
  const u = new URL(endpoints.authorize);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', CLIENT_ID);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  return u.toString();
}

function formPost(fetchImpl, url, params) {
  return fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams(params).toString(),
    redirect: 'manual',
  });
}

async function readError(res) {
  try {
    const j = await res.json();
    return (j && (j.error_description || j.error)) || ('HTTP ' + res.status);
  } catch {
    return 'HTTP ' + res.status;
  }
}

function callbackPage(ok, title, message) {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle} — reMona</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;background:#0f1115;color:#e8eaf0;display:flex;
align-items:center;justify-content:center;min-height:80vh;margin:0}
.card{background:#171a21;border:1px solid #262b36;border-radius:12px;padding:28px 32px;max-width:420px;text-align:center}
h1{font-size:18px;margin:0 0 8px} p{margin:0;color:#9aa3b2}
</style></head><body><div class="card"><h1>${safeTitle}</h1><p>${safeMessage}</p></div></body></html>`;
}

function createOAuthClient({ store, log = () => {}, openExternal, fetchImpl, onInvalidate = null } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  const openBrowser = openExternal || (() => Promise.reject(new Error('tarayıcı açıcısı yok')));
  // providerId → { server, timeout, reject, state }
  const flows = new Map();
  // providerId → yenileme sözleşmesi (EŞZAMANLILIK KİLİDİ). Yenileme jetonu
  // her kullanımda tüm aileyi döndürür (rotasyon); iki istek aynı anda yenilerse
  // ikincisi eski jetonu sunar ve mağaza AİLENİN TAMAMINI iptal eder
  // (invalid_grant) — kullanıcı sessizce oturumunu kaybederdi. Bu yüzden aynı
  // anda gelen yenilemeler TEK istekte birleşir.
  const refreshing = new Map();

  function emit(onEvent, providerId, stage, extra = {}) {
    if (typeof onEvent === 'function') {
      try { onEvent(String(providerId || ''), { stage, ...extra }); } catch { /* dinleyici hatası akışı düşürmez */ }
    }
  }

  function stopServer(flow) {
    if (flow.timeout) { clearTimeout(flow.timeout); flow.timeout = null; }
    if (flow.server) {
      const server = flow.server;
      flow.server = null;
      try { server.close(() => {}); } catch { /* zaten kapalı */ }
      // Bekleyen bir istek varsa close() bekler; açık bağlantıları da düşür.
      try { server.closeAllConnections?.(); } catch { /* eski Node */ }
    }
  }

  /**
   * start — OAuth giriş akışını başlatır. Tarayıcı onayını verene kadar
   * bekler; sonuç { ok, account } ya da { ok: false, error }.
   */
  async function start(providerId, { onEvent } = {}) {
    const id = String(providerId || '');
    const rec = store && store.get ? store.get(id) : null;
    if (!rec) return { ok: false, error: 'sağlayıcı bulunamadı' };
    if (!rec.baseUrl) return { ok: false, error: 'sağlayıcı adresi boş — platform adresini girin' };
    if (flows.has(id)) return { ok: false, error: 'giriş akışı zaten sürüyor' };
    // Bağlıyken giriş isteği kısa devre yapar. AMA jeton ölüyse (süresi dolmuş
    // + yenileme jetonu yok) akış baştan sürer: kullanıcı "giriş yap"a bastıysa
    // "zaten bağlı" deyip duvara toslamayız.
    if (rec.oauth && rec.oauth.accessToken) {
      const usable = !rec.oauth.expiresAt || rec.oauth.expiresAt > Date.now() || !!rec.oauth.refreshToken;
      if (usable) return { ok: true, already: true, account: rec.oauth.account || '' };
    }

    let endpoints;
    try {
      endpoints = endpointsFor(rec.baseUrl);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
    const { verifier, challenge } = pkcePair();
    const state = base64url(crypto.randomBytes(16));

    // Akış kaydı ÖNCE kurulur: geri çağrı işleyicisi bu nesneye bakar ve
    // sunucu dinlemeye başlamadan önce tanımlı olur.
    let flow;
    const done = new Promise((resolve, reject) => {
      flow = { resolve, reject, server: null, state, timeout: null };
    });
    // Callback openBrowser beklenirken erken reddedilirse Node unhandledRejection fırlatmasın.
    done.catch(() => {});

    // Geri çağrı sunucusu: yalnız bu makineye bağlanır (state doğrulaması
    // yerel bir sürecin kod enjekte etmesini engeller).
    const server = http.createServer((req, res) => {
      // K7a — Host kapısı: geri döngü dışı Host (DNS yeniden bağlama) geri
      // çağrıyı hiç alamaz; state doğrulaması ikinci şermit kalır.
      const cbHost = String(req.headers.host || '');
      if (!/^127\.0\.0\.1(:\d+)?$/i.test(cbHost) && !/^localhost(:\d+)?$/i.test(cbHost)) {
        res.writeHead(403);
        return res.end();
      }
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch {
        res.writeHead(400); return res.end();
      }
      if (url.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('reMona OAuth geri çağrısı');
      }
      const code = url.searchParams.get('code') || '';
      const gotState = url.searchParams.get('state') || '';
      const error = url.searchParams.get('error') || '';
      if (!code && !error) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('reMona OAuth geri çağrısı');
      }
      const html = (status, okFlag, title, message) => {
        res.writeHead(status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        res.end(callbackPage(okFlag, title, message));
      };
      // State doğrulaması İLK sırada koşar: state uyuşmazsa saldırganın error_description
      // metni sayfaya yansıtılmaz ve aktif akış yabancı bir sekmeyle düşürülmez.
      if (!safeEqual(gotState, state)) {
        html(400, false, 'Güvenlik hatası', 'state eşleşmedi — pencereyi kapatıp tekrar deneyin.');
        return;
      }
      if (error) {
        const description = url.searchParams.get('error_description') || error;
        html(200, false, 'Giriş reddedildi', description + ' — reMona uygulamasına dönebilirsiniz.');
        flow.reject(new Error('giriş reddedildi: ' + description));
        return;
      }
      html(200, true, 'Giriş tamamlandı', 'reMona Platform hesabınız bağlandı. Bu sekmeyi kapatıp uygulamaya dönebilirsiniz.');
      flow.resolve({ code });
    });

    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
    } catch (e) {
      stopServer({ server, timeout: null });
      throw new Error('geri çağrı sunucusu açılamadı: ' + String((e && e.message) || e));
    }
    flow.server = server;

    const port = server.address().port;
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    const url = authorizeUrl(endpoints, { redirectUri, state, challenge });
    flow.timeout = setTimeout(() => {
      flow.reject(new Error('tarayıcıda giriş zaman aşımına uğradı (3 dk)'));
    }, FLOW_TIMEOUT_MS);
    flows.set(id, flow);

    emit(onEvent, id, 'opening');
    try {
      await openBrowser(url);
    } catch (e) {
      flows.delete(id);
      stopServer(flow);
      return { ok: false, error: 'tarayıcı açılamadı: ' + String((e && e.message) || e) };
    }
    emit(onEvent, id, 'waiting');

    let code;
    try {
      ({ code } = await done);
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    } finally {
      flows.delete(id);
      stopServer(flow);
    }

    // Kodu jtonla değiş (PKCE doğrulayıcısıyla).
    emit(onEvent, id, 'exchanging');
    try {
      const res = await formPost(doFetch, endpoints.token, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: CLIENT_ID,
        code_verifier: verifier,
      });
      if (!res.ok) {
        return { ok: false, error: 'jeton alınamadı: ' + (await readError(res)) };
      }
      const tokens = await res.json();
      if (!tokens || !tokens.access_token) {
        return { ok: false, error: 'jeton yanıtı geçersiz' };
      }
      let account = (tokens.account && tokens.account.email) || '';
      if (!account) {
        try {
          const info = await doFetch(endpoints.userinfo, {
            headers: { Authorization: 'Bearer ' + tokens.access_token, Accept: 'application/json' },
            redirect: 'manual',
          });
          if (info.ok) {
            const j = await info.json();
            account = String(j.email || '');
          }
        } catch { /* hesap adı olmadan da bağlantı kurulmuş sayılır */ }
      }
      store.setOAuth(id, {
        type: 'remona',
        clientId: CLIENT_ID,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || '',
        expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
        scope: String(tokens.scope || SCOPES),
        account,
      });
      log('oauth: giriş tamamlandı (' + rec.name + (account ? ' → ' + account : '') + ')');
      emit(onEvent, id, 'done', { account });
      return { ok: true, account };
    } catch (e) {
      return { ok: false, error: 'jeton alınamadı: ' + String((e && e.message) || e) };
    }
  }

  /** cancel — süren akışı iptal eder (kullanıcı vazgeçti / pencere kapandı). */
  function cancel(providerId) {
    const id = String(providerId || '');
    const flow = flows.get(id);
    if (!flow) return { ok: false, error: 'süren akış yok' };
    flows.delete(id);
    stopServer(flow);
    flow.reject(new Error('giriş iptal edildi'));
    return { ok: true };
  }

  /** status — bağlı hesap ve jeton yaşı (renderer bu özeti gösterir). */
  function status(providerId) {
    const rec = store && store.get ? store.get(String(providerId || '')) : null;
    const oauth = rec && rec.oauth;
    if (!oauth || !oauth.accessToken) return { connected: false };
    return {
      connected: true,
      account: oauth.account || '',
      scope: oauth.scope || '',
      expiresAt: oauth.expiresAt || 0,
      expired: !!(oauth.expiresAt && oauth.expiresAt <= Date.now()),
    };
  }

  /** logout — jetonu iptal eder (ağ hatası önemsiz) ve kaydı temizler. */
  async function logout(providerId) {
    const id = String(providerId || '');
    const rec = store && store.get ? store.get(id) : null;
    if (!rec || !rec.oauth || !rec.oauth.accessToken) return { ok: true };
    try {
      const endpoints = endpointsFor(rec.baseUrl);
      await formPost(doFetch, endpoints.revoke, { token: rec.oauth.accessToken });
    } catch { /* çevrimdışı çıkış: yerel kayıt yine silinir */ }
    store.clearOAuth(id);
    log('oauth: çıkış yapıldı (' + rec.name + ')');
    return { ok: true };
  }

  /**
   * ensureFresh — jetonun süresi dolmak üzreyse yenileme jetonuyla tazeler.
   * Ağ hatasında MEVCUT jeton döner: hâlâ geçerliyse istek çalışmaya devam
   * eder, gerçekten geçersizse uç 401 döner ve arayüz yeniden giriş ister.
   * Aynı sağlayıcı için EŞZAMANLI çağrılar tek istekte birleşir (aşağıdaki
   * `refreshing` kilidi — rotasyonlu yenileme jetonunda yarış aileyi öldürür).
   */
  async function ensureFresh(rec) {
    const oauth = rec && rec.oauth;
    if (!oauth || !oauth.accessToken) return rec;
    if (!oauth.expiresAt || oauth.expiresAt - Date.now() > ACCESS_SKEW_MS) return rec;
    if (!oauth.refreshToken) return rec;
    const id = String((rec && rec.id) || '');
    const inflight = refreshing.get(id);
    if (inflight) return inflight;
    const task = refreshOnce(rec);
    refreshing.set(id, task);
    try {
      return await task;
    } finally {
      refreshing.delete(id);
    }
  }

  async function refreshOnce(rec) {
    const oauth = rec.oauth;
    try {
      const endpoints = endpointsFor(rec.baseUrl);
      const res = await formPost(doFetch, endpoints.token, {
        grant_type: 'refresh_token',
        refresh_token: oauth.refreshToken,
        client_id: CLIENT_ID,
      });
      if (!res.ok) {
        // RFC 6749 hatası: {error: KOD, error_description: metin}. Karar KOD'a
        // göre verilir (description serbest metindir, koda güvenilmez).
        let code = '';
        let detail = '';
        try {
          const j = await res.json();
          code = String((j && j.error) || '');
          detail = String((j && (j.error_description || j.error)) || ('HTTP ' + res.status));
        } catch {
          detail = 'HTTP ' + res.status;
        }
        // invalid_grant: yenileme jetonu geçersiz ya da ailesi iptal edilmiş
        // (yenileme yarışı / konsoldan uygulama koparıldı). Geri dönüşü yoktur:
        // kayıt temizlenir, arayüz "yeniden giriş" gösterir.
        if (/invalid_grant/i.test(code) || /invalid_grant/i.test(detail)) {
          store.clearOAuth(rec.id);
          log('oauth: oturum geçersiz, yeniden giriş gerekli (' + (rec.name || rec.id) + ')');
          if (typeof onInvalidate === 'function') {
            try { onInvalidate(String(rec.id || ''), 'relogin'); } catch { /* dinleyici hatası */ }
          }
          return store.get(rec.id) || rec;
        }
        throw new Error(detail);
      }
      const tokens = await res.json();
      if (!tokens || !tokens.access_token) throw new Error('jeton yanıtı geçersiz');
      const updated = store.patchOAuth(rec.id, {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || oauth.refreshToken,
        expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
        scope: String(tokens.scope || oauth.scope || ''),
      });
      log('oauth: jeton yenilendi (' + (rec.name || rec.id) + ')');
      return updated || rec;
    } catch (e) {
      log('oauth: jeton yenilenemedi (' + (rec.name || rec.id) + '): ' + String((e && e.message) || e));
      return rec;
    }
  }

  return { start, cancel, status, logout, ensureFresh, endpointsFor, siteRoot };
}

module.exports = { createOAuthClient, endpointsFor, siteRoot, pkcePair, base64url, assertOAuthBaseUrl, callbackPage, escapeHtml, CLIENT_ID, SCOPES, ACCESS_SKEW_MS };
