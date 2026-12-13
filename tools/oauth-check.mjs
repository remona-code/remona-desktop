// reMona — masaüstü OAuth istemcisi kontrolü (Electron'suz, yerleşik sahte sunucu).
//
//   node tools/oauth-check.mjs
//
// Yerleşik OAuth 2.0 + PKCE sahte platform sunucusu başlatılır (isteğe bağlı
// REMONA_PLATFORM_DIR ile gerçek platform sunucusuna da koşabilir) ve akış
// baştan sona sınanır: PKCE yetkilendirme → onay → loopback geri çağrı →
// jeton değişimi → ağ geçidinden istek → jeton yenileme → çıkış → H2 XSS ve
// H5 HTTPS koruma kapıları.
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const PLATFORM_DIR = process.env.REMONA_PLATFORM_DIR ? path.resolve(process.env.REMONA_PLATFORM_DIR) : '';

const require = createRequire(import.meta.url);
const { ProviderStore } = require(path.join(APP, 'providers', 'store.js'));
const { createOAuthClient } = require(path.join(APP, 'providers', 'oauth.js'));
const { createProviderGateway } = require(path.join(APP, 'providers', 'gateway.js'));

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const check = (name, cond, extra = '') => (cond ? ok : bad)(name, extra);

// ── Sahte "tarayıcı" ──────────────────────────────────────────────────────
// Uygulamanın sistem tarayıcısında yaptığı işi taklit eder: yetkilendirme
// adresine gider (oturum çereziyle), onay sayfasını POST eder ve yönlendirmeyi
// loopback geri çağrı sunucusuna teslim eder.

function fakeBrowser(cookie) {
  const seen = { urls: [] };
  return async function open(url) {
    seen.urls.push(url);
    const first = await fetch(url, { headers: { cookie }, redirect: 'manual' });
    if (first.status === 302) {
      const location = first.headers.get('location') || '';
      if (location.startsWith('http://127.0.0.1')) {
        await fetch(location);                    // loopback geri çağrısı
        return;
      }
      throw new Error('beklenmeyen yönlendirme: ' + location);
    }
    if (first.status === 200) {
      // Onay sayfası: formu aynı parametrelerle "İzin ver" diyerek POST et.
      const html = await first.text();
      if (!html.includes('Authorize reMona IDE')) throw new Error('onay sayfası beklenmiyordu');
      const params = new URLSearchParams(new URL(url).search);
      params.set('decision', 'allow');
      const posted = await fetch(new URL('/oauth/authorize', url).toString(), {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: params.toString(),
        redirect: 'manual',
      });
      const location = posted.headers.get('location') || '';
      if (posted.status === 302 && location.startsWith('http://127.0.0.1')) {
        await fetch(location);
        return;
      }
      throw new Error('onay sonrası yönlendirme beklenmiyordu: ' + posted.status + ' ' + location);
    }
    throw new Error('beklenmeyen yanıt: ' + first.status);
  };
}

// ── Yerleşik sahte OAuth / Platform sunucusu (veya REMONA_PLATFORM_DIR) ───

function startMockPlatform() {
  const accounts = new Map();
  const sessions = new Map();
  const codes = new Map();
  const tokens = new Map(); // token -> { kind, accountId, clientId, familyId, scope, revoked }
  const sha256b64url = (v) => crypto.createHash('sha256').update(String(v || ''), 'utf8').digest('base64url');
  const readBody = (req) => new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
  const sendJson = (res, status, obj, extraHeaders = {}) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...extraHeaders });
    res.end(body);
  };
  const cookieSid = (req) => {
    const m = /rmn_session=([^;]+)/.exec(String(req.headers.cookie || ''));
    return m ? decodeURIComponent(m[1]) : '';
  };
  const bearerOf = (req) => {
    const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
    return m ? m[1].trim() : '';
  };
  const issuePair = (email, clientId, scope) => {
    const familyId = crypto.randomBytes(8).toString('hex');
    const access = 'rmn_at_' + crypto.randomBytes(16).toString('hex');
    const refresh = 'rmn_rt_' + crypto.randomBytes(16).toString('hex');
    tokens.set(access, { kind: 'access', email, clientId, familyId, scope, revoked: false });
    tokens.set(refresh, { kind: 'refresh', email, clientId, familyId, scope, revoked: false });
    return { access, refresh };
  };

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'POST' && u.pathname === '/api/signup') {
      const b = JSON.parse((await readBody(req)) || '{}');
      const email = String(b.email || 'user@remona.local');
      const apiKey = 'sk-rmn-' + crypto.randomBytes(12).toString('hex');
      accounts.set(email, { email, apiKey });
      const sid = crypto.randomBytes(12).toString('hex');
      sessions.set(sid, email);
      return sendJson(res, 201, { ok: true, account: { email }, key: { secret: apiKey, name: 'default' } }, {
        'Set-Cookie': 'rmn_session=' + encodeURIComponent(sid) + '; Path=/; HttpOnly',
      });
    }
    if (req.method === 'GET' && u.pathname === '/oauth/authorize') {
      const email = sessions.get(cookieSid(req));
      if (!email) { res.writeHead(302, { Location: '/console/login' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><html><body><h1>Authorize reMona IDE</h1></body></html>');
    }
    if (req.method === 'POST' && u.pathname === '/oauth/authorize') {
      const email = sessions.get(cookieSid(req));
      const form = new URLSearchParams(await readBody(req));
      if (!email) { res.writeHead(401); return res.end(); }
      const redir = new URL(form.get('redirect_uri'));
      if (form.get('decision') !== 'allow') {
        redir.searchParams.set('error', 'access_denied');
        if (form.get('state')) redir.searchParams.set('state', form.get('state'));
        res.writeHead(302, { Location: redir.toString() });
        return res.end();
      }
      const code = crypto.randomBytes(16).toString('hex');
      codes.set(code, {
        email,
        clientId: form.get('client_id') || '',
        redirectUri: form.get('redirect_uri') || '',
        challenge: form.get('code_challenge') || '',
        scope: form.get('scope') || 'inference account',
      });
      redir.searchParams.set('code', code);
      if (form.get('state')) redir.searchParams.set('state', form.get('state'));
      res.writeHead(302, { Location: redir.toString() });
      return res.end();
    }
    if (req.method === 'POST' && u.pathname === '/oauth/token') {
      const form = new URLSearchParams(await readBody(req));
      const grant = form.get('grant_type');
      if (grant === 'authorization_code') {
        const entry = codes.get(form.get('code') || '');
        codes.delete(form.get('code') || '');
        if (!entry || entry.clientId !== form.get('client_id') || entry.redirectUri !== form.get('redirect_uri')
            || sha256b64url(form.get('code_verifier')) !== entry.challenge) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'PKCE/code verification failed' });
        }
        const pair = issuePair(entry.email, entry.clientId, entry.scope);
        return sendJson(res, 200, {
          token_type: 'Bearer', access_token: pair.access, refresh_token: pair.refresh,
          expires_in: 3600, scope: entry.scope, account: { email: entry.email, plan: 'free' },
        });
      }
      if (grant === 'refresh_token') {
        const rec = tokens.get(form.get('refresh_token') || '');
        if (!rec || rec.kind !== 'refresh' || rec.revoked || rec.clientId !== form.get('client_id')) {
          return sendJson(res, 400, { error: 'invalid_grant', error_description: 'invalid refresh token' });
        }
        for (const t of tokens.values()) if (t.familyId === rec.familyId) t.revoked = true;
        const pair = issuePair(rec.email, rec.clientId, rec.scope);
        return sendJson(res, 200, {
          token_type: 'Bearer', access_token: pair.access, refresh_token: pair.refresh,
          expires_in: 3600, scope: rec.scope, account: { email: rec.email, plan: 'free' },
        });
      }
      return sendJson(res, 400, { error: 'unsupported_grant_type' });
    }
    if (req.method === 'GET' && u.pathname === '/oauth/userinfo') {
      const rec = tokens.get(bearerOf(req));
      if (!rec || rec.kind !== 'access' || rec.revoked) return sendJson(res, 401, { error: 'invalid_token' });
      return sendJson(res, 200, { email: rec.email, plan: 'free' });
    }
    if (req.method === 'POST' && u.pathname === '/oauth/revoke') {
      const form = new URLSearchParams(await readBody(req));
      const rec = tokens.get(form.get('token') || '');
      if (rec) for (const t of tokens.values()) if (t.familyId === rec.familyId) t.revoked = true;
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && u.pathname === '/v1/models') {
      const b = bearerOf(req);
      const tok = tokens.get(b);
      const keyOk = [...accounts.values()].some((a) => a.apiKey === b);
      if (!keyOk && (!tok || tok.kind !== 'access' || tok.revoked)) {
        return sendJson(res, 401, { error: { message: 'unauthorized' } });
      }
      return sendJson(res, 200, {
        object: 'list',
        data: [
          { id: 'remona-coder-1', display_name: 'reMona Coder' },
          { id: 'remona-fast-1', display_name: 'reMona Fast' },
        ],
      });
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        base: `http://127.0.0.1:${server.address().port}`,
        kill: () => { try { server.close(); } catch { /* yoksay */ } },
      });
    });
  });
}

async function startStore(stateDir) {
  if (!PLATFORM_DIR) return startMockPlatform();
  const env = { ...process.env, REMONA_STATE_DIR: stateDir };
  const child = spawn(process.execPath, [path.join(PLATFORM_DIR, 'server', 'main.mjs'), '--port', '0', '--no-gateway', '--quiet'], {
    env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let out = '';
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('platform sunucusu başlamadı: ' + out)), 20000);
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
      const match = out.match(/site:\s+(http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.stderr.on('data', (chunk) => { out += String(chunk); });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('platform çıktı (code ' + code + '): ' + out)); });
  });
  return { kill: () => child.kill(), base };
}

// ── Koşu ───────────────────────────────────────────────────────────────────

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-desktop-oauth-'));
const storeState = path.join(tmp, 'store-state');
const provDir = path.join(tmp, 'providers');
fs.mkdirSync(storeState, { recursive: true });
fs.mkdirSync(provDir, { recursive: true });

const store = await startStore(storeState);
const base = store.base;

const providerStore = new ProviderStore({ dir: provDir, log: () => {} });
const events = [];

try {
  // Hesap + oturum (konsol girişinin yerine geçer).
  const signup = await fetch(base + '/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'desktop-oauth@remona.local', password: 'parola1234' }),
  });
  const cookie = 'rmn_session=' + (signup.headers.get('set-cookie').match(/rmn_session=([^;]+)/) || [])[1];
  const signupBody = await signup.json();
  check('mağazada hesap açıldı', signup.status === 201 && signupBody.ok === true);

  // OAuth istemcisi + ağ geçidi (üretimdeki main.js kurulumunun aynısı).
  const invalidations = [];
  const oauth = createOAuthClient({
    store: providerStore,
    log: () => {},
    openExternal: fakeBrowser(cookie),
    fetchImpl: (...args) => fetch(...args),
    onInvalidate: (id, reason) => invalidations.push({ id, reason }),
  });
  const gateway = createProviderGateway({ store: providerStore, log: () => {}, oauth });

  // Sağlayıcı kaydı: reMona Platform (mağaza) ön ayarı.
  const created = providerStore.create({ presetId: 'remona-platform', baseUrl: base + '/v1' });
  check('platform sağlayıcısı eklendi', created.ok === true && !!created.provider);
  const pid = created.provider.id;

  const pub = providerStore.list()[0];
  check('katalog OAuth desteğini bildiriyor', pub.oauthSupported === true);
  check('başlangıçta bağlı değil', pub.oauth === null);

  // OAuth akışı: tarayıcı (sahte) + loopback + jeton değişimi.
  const started = await oauth.start(pid, {
    onEvent: (id, ev) => events.push({ id, stage: ev.stage }),
  });
  check('giriş akışı tamamlandı', started.ok === true && started.account === 'desktop-oauth@remona.local', JSON.stringify(started));
  check('ilerleme olayları akıyor', events.some((e) => e.stage === 'waiting') && events.some((e) => e.stage === 'exchanging'));

  const rec = providerStore.get(pid);
  check('jeton kayda yazıldı', !!rec.oauth && String(rec.oauth.accessToken).startsWith('rmn_at_') && !!rec.oauth.refreshToken);
  check('hesap adı kaydedildi', rec.oauth.account === 'desktop-oauth@remona.local');
  check('OAuth anahtarı yerine geçer (apiKey boş)', !rec.apiKey, JSON.stringify(rec.apiKey));

  const pubAfter = providerStore.list()[0];
  check('renderer görünümünde jeton sızmaz', !JSON.stringify(pubAfter).includes('rmn_at_') && !JSON.stringify(pubAfter).includes('refreshToken'));
  check('bağlı hesap rozeti', pubAfter.oauth && pubAfter.oauth.connected === true && pubAfter.oauth.account === 'desktop-oauth@remona.local');

  const status = oauth.status(pid);
  check('durum: bağlı + bitiş tarihi', status.connected === true && status.expiresAt > Date.now());

  // Kalıcılık: depo yeniden açıldığında oturum korunur (normalizeRecord).
  const reopened = new ProviderStore({ dir: provDir, log: () => {} });
  const reopenedRec = reopened.get(pid);
  check('oturum diskten geri yüklenir', !!reopenedRec.oauth && reopenedRec.oauth.accessToken === rec.oauth.accessToken
    && reopenedRec.oauth.account === 'desktop-oauth@remona.local');

  // Ağ geçidinden istek: OAuth jetonu siteye ulaşır.
  const models = await gateway.fetchModels(rec);
  check('ağ geçidi OAuth jetonuyla model listesi aldı', models.ok === true
    && Array.isArray(models.models) && models.models.length > 0, models.error || '');

  // Jeton yenileme: süreyi geçmişe çek, geçit yenilemeyi kendiliğinden yapsın.
  const beforeRefresh = providerStore.get(pid).oauth.accessToken;
  providerStore.patchOAuth(pid, { expiresAt: Date.now() - 60_000 });
  const models2 = await gateway.fetchModels(providerStore.get(pid));
  check('süresi dolmuş jeton yenilendi', models2.ok === true, models2.error || '');
  check('yeni erişim jetonu yazıldı', providerStore.get(pid).oauth.accessToken !== beforeRefresh);

  // Eşzamanlı yenileme: iki istek aynı anda gelirse TEK istekte birleşir —
  // aksi halde ikinci yenileme eski (döndürülmüş) jetonu sunar ve mağaza
  // ailenin TAMAMINI iptal eder (invalid_grant → oturum kaybı).
  providerStore.patchOAuth(pid, { expiresAt: Date.now() - 60_000 });
  const inflight = providerStore.get(pid);
  const [r1, r2] = await Promise.all([oauth.ensureFresh(inflight), oauth.ensureFresh(inflight)]);
  const afterRace = providerStore.get(pid);
  check('eşzamanlı yenileme tek akışta birleşir (aile ölmez)',
    !!afterRace.oauth && r1 && r2 && r1.oauth && r2.oauth &&
    r1.oauth.accessToken === r2.oauth.accessToken &&
    afterRace.oauth.accessToken === r1.oauth.accessToken,
    afterRace.oauth ? 'r1=' + String((r1.oauth || {}).accessToken).slice(0, 14) +
      ' r2=' + String((r2.oauth || {}).accessToken).slice(0, 14) : 'oturum kayboldu');

  // invalid_grant: yenileme jetonu geçersizse (konsoldan uygulama koparıldı /
  // aile iptal edildi) oturum temizlenir ve arayüz "yeniden giriş" görür.
  providerStore.patchOAuth(pid, { refreshToken: 'rmn_rt_gecersiz_jeton', expiresAt: Date.now() - 60_000 });
  await oauth.ensureFresh(providerStore.get(pid));
  check('geçersiz yenileme jetonu oturumu temizler (invalid_grant)',
    providerStore.get(pid).oauth === null, JSON.stringify(providerStore.get(pid).oauth));
  check('arayüze "yeniden giriş" haberi düşer',
    invalidations.some((x) => x.id === pid && x.reason === 'relogin'), JSON.stringify(invalidations));

  // Ölü jetonla giriş: süresi dolmuş + yenileme jetonu YOK. "Zaten bağlı" deyip
  // kısa devre yapmak yerine akış baştan sürer (kullanıcı girişe bastı).
  providerStore.setOAuth(pid, {
    type: 'remona', clientId: 'remona-ide',
    accessToken: 'rmn_at_eski_dolu_jeton', refreshToken: '',
    expiresAt: Date.now() - 60_000, scope: 'inference account',
    account: 'desktop-oauth@remona.local',
  });
  const relaunched = await oauth.start(pid, {});
  check('ölü jetonda giriş akışı yeniden sürer (already değil)',
    relaunched.ok === true && relaunched.already !== true &&
    String((providerStore.get(pid).oauth || {}).accessToken || '').startsWith('rmn_at_'),
    JSON.stringify(relaunched));

  // Çıkış: jeton iptal + kayıt temizliği.
  const oldToken = providerStore.get(pid).oauth.accessToken;
  const logout = await oauth.logout(pid);
  check('çıkış tamamlandı', logout.ok === true);
  check('kayıttan jeton silindi', providerStore.get(pid).oauth === null);
  const afterLogout = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + oldToken } });
  check('iptal edilen jeton sitede de öldü', afterLogout.status === 401);

  // API anahtarı yolu hâlâ çalışır (OAuth anahtarı yerine geçer, yanında dağışmaz).
  const withKey = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + signupBody.key.secret } });
  check('API anahtarı yolu bozulmadı', withKey.status === 200);

  // Giriş yapılmamış sağlayıcı: geçit anahtar/oturum ister.
  const fresh = providerStore.create({ presetId: 'remona-platform', baseUrl: base + '/v1' });
  const noCred = await gateway.fetchModels(providerStore.get(fresh.provider.id));
  check('girişsiz sağlayıcı 401 alır', noCred.ok === false && /API anahtarı reddedildi|giriş yapılmamış/.test(noCred.error), noCred.error || '');

  // ── H2: OAuth loopback XSS & state-first doğrulama ─────────────────────
  {
    const xssPayload = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    let badStateRes = null;
    let goodStateErrRes = null;
    const xssOAuth = createOAuthClient({
      store: providerStore,
      log: () => {},
      fetchImpl: (...args) => fetch(...args),
      openExternal: async (authUrl) => {
        const u = new URL(authUrl);
        const cb = u.searchParams.get('redirect_uri');
        const st = u.searchParams.get('state');
        badStateRes = await fetch(cb + '?error=access_denied&error_description=' + encodeURIComponent(xssPayload) + '&state=wrong-state');
        goodStateErrRes = await fetch(cb + '?error=access_denied&error_description=' + encodeURIComponent(xssPayload) + '&state=' + encodeURIComponent(st));
      },
    });
    const xssFlow = await xssOAuth.start(fresh.provider.id, {});
    const badHtml = badStateRes ? await badStateRes.text() : '';
    const errHtml = goodStateErrRes ? await goodStateErrRes.text() : '';
    check('H2: uyuşmayan state 400 döner ve error_description yansıtılmaz',
      badStateRes && badStateRes.status === 400 && !badHtml.includes('onerror') && !badHtml.includes('<script>alert'),
      `status=${badStateRes && badStateRes.status}`);
    check('H2: loopback error_description HTML kaçışlı (XSS kapalı)',
      goodStateErrRes && !errHtml.includes('<img') && !errHtml.includes('<script>') && errHtml.includes('&lt;img'),
      errHtml.slice(0, 160));
    check('H2: loopback yanıtı katı CSP ve nosniff başlıkları taşır',
      goodStateErrRes
      && /default-src 'none'/.test(String(goodStateErrRes.headers.get('content-security-policy') || ''))
      && goodStateErrRes.headers.get('x-content-type-options') === 'nosniff',
      String(goodStateErrRes && goodStateErrRes.headers.get('content-security-policy')));
    check('H2: reddedilen OAuth akışı güvenli hata döner', xssFlow && xssFlow.ok === false);
  }

  // ── H5: non-loopback http:// OAuth adresleri reddedilir ─────────────────
  {
    const httpRec = providerStore.create({ presetId: 'remona-platform', baseUrl: 'http://evil.example.com/v1' });
    check('H5: non-loopback http:// OAuth adresi reddedilir',
      httpRec.ok === true
        ? (await oauth.start(httpRec.provider.id, {})).ok === false
        : true);
    let threw = false;
    try { oauth.endpointsFor('http://evil.example.com/v1'); } catch { threw = true; }
    check('H5: endpointsFor non-loopback http:// fırlatır', threw === true);
    let userInfoThrew = false;
    try { oauth.endpointsFor('https://user:pass@remona.net/v1'); } catch { userInfoThrew = true; }
    check('H5: OAuth taban adresinde kullanıcı bilgisi reddedilir', userInfoThrew === true);
  }
} finally {
  store.kill();
}

// ── Rapor ──────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.pass);
for (const r of results) {
  console.log((r.pass ? 'PASS' : 'FAIL') + '  ' + r.name + (r.extra && !r.pass ? '  → ' + r.extra : ''));
}
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' masaüstü OAuth kontrolü geçti');
process.exit(failed.length ? 1 : 0);
