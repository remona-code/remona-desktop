#!/usr/bin/env node
// reMona — "reMona hesabıyla giriş" uçtan uca testi (gerçek Electron + gerçek mağaza).
//
//   node tools/login-check.mjs        (bitince PASS/FAIL)
//
// Uygulamanın ASIL bağlantısı reMona Platform'dur: sol alttaki hesap bloğu
// giriş/çıkışı yönetir. Bu test o yolu baştan sona koşar:
//   A) giriş YOKKEN: hesap satırı "giriş yapılmadı", "giriş yap" çağrısı görünür,
//      üst çubukta bağlantı rozeti YOK (kaldırıldı), durumu çevrimdışı bandı söyler
//   B) hesap menüsü açılır: giriş çağrısı + görünüm seçenekleri; paket bölümü
//      giriş yapılmadığı için gizli
//   C) giriş: gerçek mağazaya karşı PKCE akışı (sahte tarayıcı, gerçek loopback
//      geri çağrısı + jeton değişimi) → hesap satırı hesap adına döner,
//      çevrimdışı bandı kalkar, paket satırı /v1/account'tan gelir (jeton çalıştı)
//   C2) açılış yolu: renderer yeniden açılır (jetonlar ana süreçte kalır) —
//      paket satırı TIKLAMASIZ okunur ve hesabın GERÇEK paketini söyler;
//      ücretsiz planda "etkin" DENMEZ (sabit/uydurma etiket yok)
//   D) çıkış: satır yeniden "giriş yapılmadı" olur, bant geri gelir, jeton silinir
//   E) anahtar sızmaz: providersList çıktısında access/refresh jetonu YOK
//
// Mağaza izole durum dizininde başlatılır (REMONA_STATE_DIR); hesap test
// içinde açılır. Tarayıcı sahtedir (REMONA_TEST_OAUTH_BROWSER) — geri çağrı
// sunucusu, PKCE ve jeton mantığı gerçektir.
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import './lang-pin.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const platformDir = process.env.REMONA_PLATFORM_DIR ? path.resolve(process.env.REMONA_PLATFORM_DIR) : '';
const electronPath = require('electron');

const EMAIL = 'login-check@remona.local';
const PASSWORD = 'parola1234';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

// ───────────────────── yerleşik sahte platform (veya REMONA_PLATFORM_DIR) ────

function startMockPlatform() {
  const accounts = new Map();
  const sessions = new Map();
  const codes = new Map();
  const tokens = new Map();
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
      const email = String(b.email || EMAIL);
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
          return sendJson(res, 400, { error: 'invalid_grant' });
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
          return sendJson(res, 400, { error: 'invalid_grant' });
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
      if (!tok || tok.kind !== 'access' || tok.revoked) return sendJson(res, 401, { error: { message: 'unauthorized' } });
      return sendJson(res, 200, { object: 'list', data: [{ id: 'remona-coder-1', display_name: 'reMona Coder' }] });
    }
    if (req.method === 'GET' && u.pathname === '/v1/account') {
      const b = bearerOf(req);
      const tok = tokens.get(b);
      if (!tok || tok.kind !== 'access' || tok.revoked) return sendJson(res, 401, { error: { message: 'unauthorized' } });
      return sendJson(res, 200, {
        ok: true,
        account: { email: tok.email, plan: 'free', balanceUsd: 0 },
        plan: { id: 'free', name: 'Free', coder: false, windows: [] },
        windows: [],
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
  if (!platformDir) return startMockPlatform();
  const child = spawn(process.execPath, [path.join(platformDir, 'server', 'main.mjs'), '--port', '0', '--no-gateway', '--quiet'], {
    env: { ...process.env, REMONA_STATE_DIR: stateDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('platform başlamadı: ' + out)), 25000);
    child.stdout.on('data', (chunk) => {
      out += String(chunk);
      const m = out.match(/site:\s+(http:\/\/127\.0\.0\.1:\d+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    child.stderr.on('data', (chunk) => { out += String(chunk); });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('platform çıktı (code ' + code + '): ' + out)); });
  });
  return { kill: () => child.kill(), base };
}

async function startMockChat() {
  let auth = "";
  const server = http.createServer((req, res) => {
    if (req.url.startsWith("/v1/models")) { res.writeHead(200,{"content-type":"application/json"}); res.end(JSON.stringify({object:"list",data:[{id:"mock-1",name:"Mock 1"}]})); return; }
    if (!req.url.startsWith("/v1/chat/completions")) { res.writeHead(404).end(); return; }
    auth = String(req.headers.authorization || "");
    req.on("data", () => {});
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: "giris sonrasi yanit" } }] }) + "\n\n");
      res.write("data: " + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + "\n\n");
      res.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, auth: () => auth })));
}

// ───────────────────────────── Electron + CDP ─────────────────────────────

function seedUserData(userDataDir, { storeUrl, chatUrl }) {
  const dir = path.join(userDataDir, 'remona-desktop');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({
    version: 1, savedAt: Date.now(),
    // onboarded: true — test giriş akışına odaklanır (sihirbaz ayrı testte).
    config: { workspace: appDir, permMode: 'full', onboarded: true, defaultModel: 'mock-1', activeScreen: 'chat' },
    chats: [], projects: [],
  }, null, 2), 'utf8');
  // Ana sağlayıcı kaydı: mağaza adresi test sunucusuna bakar (preset platform).
  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify({
    version: 1, savedAt: Date.now(),
    providers: [{
      id: 'p_mock', preset: 'custom', name: 'Yerel Test',
      baseUrl: chatUrl + '/v1', kind: 'openai', auth: 'bearer',
      keyHint: 'test', keyOptional: false, vision: false, agent: false,
      platform: false, oauth: null, hidden: false, enabled: true, apiKey: 'test-key',
      models: [{ id: 'mock-1', name: 'Mock 1' }], modelsFetchedAt: Date.now(),
      lastTest: null, createdAt: Date.now(), updatedAt: Date.now(),
    }, {
      id: 'p_loginmain', preset: 'remona-platform', name: 'reMona Platform (mağaza)',
      baseUrl: storeUrl + '/v1', kind: 'openai', auth: 'bearer',
      keyHint: '', keyOptional: false, vision: true, agent: false,
      platform: true, oauth: null, hidden: false, enabled: true, apiKey: '',
      models: [{ id: 'remona-coder-1', name: 'reMona Coder' }], modelsFetchedAt: 0,
      lastTest: null, createdAt: Date.now(), updatedAt: Date.now(),
    }],
  }, null, 2), 'utf8');
}

async function launch({ port, storeUrl, chatUrl, cookie }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-login-check-'));
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  seedUserData(userDataDir, { storeUrl, chatUrl });

  // Ürün varsayılanı DSH olduğu için bu kapı reMona klasik yüzeyi AÇIKÇA ister
// (#saSignIn gibi klasik DOM düğümlerini doğrular).
const child = spawn(electronPath, ['.', '--classic-ui', `--remote-debugging-port=${port}`], {
    cwd: appDir,
    env: {
      ...process.env,
      REMONA_USER_DATA: userDataDir,
      REMONA_NO_BOOT: '1',
      // Sahte tarayıcı: yetkilendirme adresini gezer, onayı POST eder ve
      // loopback geri çağrısına gider (mağaza oturum çerezi ile).
      REMONA_TEST_OAUTH_BROWSER: '1',
      REMONA_TEST_OAUTH_COOKIE: cookie,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  child.stdout.on('data', (d) => { appLog += String(d); });
  child.stderr.on('data', (d) => { appLog += String(d); });

  let page = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !page) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      page = list.find((t) => t.type === 'page' && String(t.url || '').includes('index.html'));
    } catch { /* henüz açılmadı */ }
    if (!page) await sleep(150);
  }
  if (!page) throw new Error('CDP sayfası açılmadı');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
  let msgId = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (m) => {
    let msg;
    try { msg = JSON.parse(m.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      pageErrors.push(String((d.exception && (d.exception.description || d.exception.value)) || d.text || '').slice(0, 240));
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
    }, 60000);
  });
  await send('Runtime.enable');

  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result && r.result.value;
  };
  const waitFor = async (expr, { timeout = 30000, every = 200 } = {}) => {
    const end = Date.now() + timeout;
    for (;;) {
      let v = null;
      try { v = await ev(expr); } catch { /* sayfa geçişi */ }
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(every);
    }
  };
  const shot = async (name) => {
    let r;
    try {
      r = await send('Page.captureScreenshot', { format: 'png' });
    } catch (e) {
      console.log('ekran görüntüsü atlandı (' + String((e && e.message) || e).slice(0, 60) + '): ' + name);
      return;
    }
    const dir = path.join(appDir, 'artifacts');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), Buffer.from(r.data, 'base64'));
    console.log('ekran görüntüsü: ' + path.join(dir, name));
  };
  const close = () => {
    try { ws.close(); } catch { /* yoksay */ }
    try { child.kill(); } catch { /* yoksay */ }
  };
  // reload — renderer'ı sıfırdan açar (jetonlar ana süreçte kalır): açılış
  // yolunun (kendiliğinden paket okuma) sınandığı yer.
  const reload = () => send('Page.reload', { ignoreCache: true });
  return { ev, waitFor, shot, close, reload, appLog: () => appLog, pageErrors, tmp };
}

// ───────────────────────────── akış ─────────────────────────────

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-login-state-'));
let store = null;
let app = null;
let mockChat = null;

const stateText = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el ? el.textContent.trim() : ''; })()`;
// Gerçek görünürlük: `hidden` özniteliği VEYA gizli ata (display:none) yeter.
const visible = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); return el && !el.hidden && el.offsetParent !== null ? 1 : 0; })()`;

try {
  mockChat = await startMockChat();
  store = await startStore(path.join(tmp, 'store-state'));

  // Hesap: test içinde açılır (konsol girişinin yerine geçer).
  const signup = await fetch(store.base + '/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const setCookie = signup.headers.get('set-cookie') || '';
  const cookie = 'rmn_session=' + ((setCookie.match(/rmn_session=([^;]+)/) || [])[1] || '');
  (signup.status === 201 && cookie.length > 20)
    ? ok('mağazada hesap açıldı (izole durum dizini)')
    : bad('mağaza hesabı açılamadı', 'HTTP ' + signup.status);

  app = await launch({ port: 9458, storeUrl: store.base, chatUrl: mockChat.url, cookie });
  const { ev, waitFor } = app;

  // ── A) giriş yokken: satır + rozet reMona'nın durumunu söyler
  await waitFor(`document.querySelector('#saSignIn') ? 1 : 0`, { timeout: 20000 });
  // Açılış katmanı kapanır (REMONA_NO_BOOT: dizi koşmaz, katman yine kapanmalı):
  // açık kalırsa ekran görüntüleri ve kullanıcı tıklamaları maskelenir.
  const bootGone = await waitFor(`document.querySelector('#boot').hidden ? 1 : 0`, { timeout: 15000 });
  bootGone ? ok('A: açılış katmanı kapandı') : bad('A: açılış katmanı kapanmadı');
  const subOut = await ev(stateText('#saSub'));
  subOut === 'giriş yapılmadı'
    ? ok('A: hesap satırı giriş yapılmadı diyor', subOut)
    : bad('A: hesap satırı beklenmedik', subOut);
  (await ev(visible('#saSignIn'))) ? ok('A: "giriş yap" çağrısı görünür') : bad('A: giriş çağrısı görünmedi');
  // Üst çubukta bağlantı rozeti YOKTUR (kaldırıldı): kimliksizken bunu yalnız
  // çevrimdışı bandı söyler — "hazır" gibi bir durum iddiası hiçbir yerde
  // gösterilmez. Bant, sağlayıcı listesi yüklendikten SONRA sabitlenir.
  (await ev(`document.querySelector('#providerPill') ? 1 : 0`))
    ? bad('A: bağlantı rozeti geri gelmiş (kaldırılmıştı)')
    : ok('A: üst çubukta bağlantı rozeti YOK');
  // Yerel çalışan sağlayıcı varken "bağlantı yok" bandı GİZLİ olmalı.
  const banOut = await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); return b && b.hidden ? 1 : 0; })()`, { timeout: 20000 });
  banOut ? ok('A: çalışan yerel sağlayıcı varken bant gizli') : bad('A: bant gereksiz göründü', await ev(stateText('#offlineText')));
  await app.shot('login-01-giris-yok.png');

  // ── B) hesap menüsü: giriş çağrısı + görünüm; paket bölümü gizli
  await ev(`document.querySelector('#sideAccount').click(); 1`);
  const menuOpen = await waitFor(visible('#accountMenu'), { timeout: 5000 });
  menuOpen ? ok('B: hesap menüsü açıldı') : bad('B: hesap menüsü açılmadı');
  (await ev(visible('#amLogin'))) ? ok('B: menüde giriş çağrısı var') : bad('B: menüde giriş çağrısı yok');
  (await ev(visible('#amPlanSec'))) ? bad('B: giriş yokken paket bölümü göründü') : ok('B: giriş yokken paket bölümü gizli');
  // Çıkış, hesap eylemlerinin arasında DEĞİL; en altta ayrı bölümde ve yalnız
  // bağlıyken görünür (ZCode "Disconnect" düzeni).
  (await ev(visible('#amLogoutSec'))) ? bad('B: giriş yokken çıkış bölümü göründü') : ok('B: giriş yokken çıkış bölümü gizli');
  const lastSec = await ev(`(() => { const secs = [...document.querySelectorAll('#accountMenu > .am-sec')]; const last = secs[secs.length - 1]; return last ? (last.id || '(görünüm/uygulama)') : 'yok'; })()`);
  lastSec === 'amLogoutSec' ? ok('B: çıkış menünün EN SON bölümünde') : bad('B: çıkış bölümü sonda değil', String(lastSec));
  // Görünüm satırları: tema + arayüz modu. Sayfa yakınlaştırması menüde
  // DEĞİLDİR (ayrı düğme/kısayol) — satır sayısı değil, satırların KENDİSİ
  // sınanır ki menüye satır eklemek/çıkarmak testi bayatlatmasın.
  const viewLabels = await ev(`[...document.querySelectorAll('#accountMenu .am-row')].map((r) => r.getAttribute('aria-label')).join(' · ')`);
  viewLabels === 'Tema · Arayüz modu'
    ? ok('B: menüde görünüm satırları var (tema · arayüz)', viewLabels)
    : bad('B: görünüm satırları beklenmedik', String(viewLabels));
  await app.shot('login-02-hesap-menusu.png');

  // ── C) giriş: gerçek mağaza, PKCE akışı (sahte tarayıcı)
  await ev(`document.querySelector('#amLogin').click(); 1`);
  // Akış aşaması görünür (tarayıcı açılıyor / giriş bekleniyor).
  const pendingSeen = await waitFor(visible('#saPending'), { timeout: 15000 });
  pendingSeen ? ok('C: akış sürerken durum satırı göründü ("tarayıcıda giriş…")') : bad('C: akış durumu görünmedi');
  // Giriş bitince satırın ÜST satırı hesap adına (e-posta) döner.
  const signed = await waitFor(`(() => { const el = document.querySelector('#saName'); return el && /@/.test(el.textContent) ? 1 : 0; })()`, { timeout: 40000 });
  if (!signed) {
    bad('C: giriş tamamlanmadı', await ev(stateText('#saName')) + ' | ' + app.appLog().slice(-400));
  } else {
    ok('C: giriş tamamlandı — hesap satırı hesap adına döndü', await ev(stateText('#saName')));
    const name = await ev(stateText('#saName'));
    name === EMAIL ? ok('C: hesap adı (e-posta) satırda', name) : bad('C: hesap adı beklenmedik', name);
    (await ev(visible('#saSignIn'))) ? bad('C: girişten sonra çağrı hâlâ görünür') : ok('C: girişten sonra "giriş yap" çağrısı gizlendi');
    // Alt satır: /v1/account'tan gelen paket adı (jeton gerçekten çalıştı).
    // Etiket UYDURULMAZ: yeni hesap ÜCRETSİZ plandadır (mağaza varsayılanı) —
    // satır "etkin" DEMEMELİ. Eski sabit "Coder planı etkin" metni paket verisi
    // gelmeden de yazılıyordu: paketi olmayan hesaba paket uyduruyordu.
    const planShown = await waitFor(`(() => { const el = document.querySelector('#saSub'); return el && el.textContent.trim() === 'Ücretsiz plan' ? 1 : 0; })()`, { timeout: 20000 });
    planShown ? ok('C: paket satırı mağazadan geldi (jeton çalıştı)', await ev(stateText('#saSub'))) : bad('C: paket satırı gerçek durumu söylemiyor', await ev(stateText('#saSub')));
    // Menü başlığı (kullanıcının bildirdiği yer) aynı gerçeği söyler.
    const menuSub = await ev(stateText('#amAcctSub'));
    menuSub === 'Ücretsiz plan' ? ok('C: menü başlığı da gerçek paketi söylüyor', menuSub) : bad('C: menü başlığı "etkin" gibi uydurma metin taşıyor', menuSub);
    // Açılış yolu sınaması senaryonun SONUNDA koşar (renderer sıfırdan açılır):
    // yukarıdaki bant/menü/boş durum gözlemleri ilk açılışın durumunu okur.
    // Girişten sonra çevrimdışı bandı KALKAR (bağlantı gerçekten var): rozet
    // kaldırıldığına göre durumu söyleyen tek yüzey budur.
    const banIn = await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); return b && b.hidden ? 1 : 0; })()`, { timeout: 20000 });
    banIn ? ok('C: giriş sonrası çevrimdışı bandı kalktı') : bad('C: giriş sonrası bant hâlâ "bağlı değil" diyor', await ev(stateText('#offlineText')));
    const st = await ev(`window.remona.providersOAuthStatus('p_loginmain').then((s) => JSON.stringify(s))`);
    let stj = {};
    try { stj = JSON.parse(st || '{}'); } catch { /* yoksay */ }
    (stj.connected === true && stj.account === EMAIL)
      ? ok('C: OAuth durumu bağlı + hesap doğru', String(stj.account))
      : bad('C: OAuth durumu beklenmedik', String(st));
    // Menü: paket bölümü görünür, giriş çağrısı gizli
    await ev(`document.querySelector('#sideAccount').click(); 1`);
    await waitFor(visible('#accountMenu'), { timeout: 5000 });
    (await ev(visible('#amPlanSec'))) ? ok('C: girişten sonra paket bölümü göründü') : bad('C: paket bölümü görünmedi');
    (await ev(visible('#amLogin'))) ? bad('C: girişten sonra menüde giriş çağrısı duruyor') : ok('C: menüde giriş çağrısı gizlendi');
    // Boş durum giriş durumuna göre tazelenir: giriş kartı kaybolur, metin
    // "giriş yapın" demeyi bırakır (aksi hâlde giriş yapmış kullanıcıya
    // giriş çağrısı gösterilirdi).
    const emptySub = await waitFor(`(() => { const el = document.querySelector('#emptyState .empty-sub'); return el && !/giriş yapın/i.test(el.textContent) ? 1 : 0; })()`, { timeout: 10000 });
    emptySub ? ok('C: boş durum metni giriş yapıldığına göre tazelendi') : bad('C: boş durum metni hâlâ giriş istiyor', await ev(stateText('#emptyState .empty-sub')));
    (await ev(visible('#emptyLogin'))) ? bad('C: girişten sonra boş durumda giriş kartı duruyor') : ok('C: boş durumdaki giriş kartı gizlendi');
    await app.shot('login-03-giris-yapildi.png');

    // ── C2) açılış yolu: renderer sıfırdan açılır (jetonlar ana süreçte kalır,
    // oturum sürer). Paket satırı TIKLAMASIZ, kendiliğinden gerçek durumu
    // okumalı — eski hâlde açılışta paket hiç okunmuyordu ve satır sabit
    // "Coder planı etkin" metninde kalıyordu (kullanıcının gördüğü hata).
    await app.reload();
    const bootPlan = await waitFor(`(() => { const el = document.querySelector('#saSub'); return el && el.textContent.trim() === 'Ücretsiz plan' ? 1 : 0; })()`, { timeout: 30000 });
    const bootSub = await ev(stateText('#saSub'));
    const bootMenuSub = await ev(stateText('#amAcctSub'));
    bootPlan && bootMenuSub === 'Ücretsiz plan'
      ? ok('C2: açılışta paket satırı kendiliğinden okundu (tıklamasız)', bootSub)
      : bad('C2: açılışta paket satırı okunmadı / uydurma metin', bootSub + ' | ' + bootMenuSub);
    (await ev(visible('#saSignIn'))) ? bad('C2: yeniden açılışta giriş çağrısı göründü') : ok('C2: yeniden açılışta oturum korundu');
    const banBoot = await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); return b && b.hidden ? 1 : 0; })()`, { timeout: 20000 });
    banBoot ? ok('C2: açılışta çevrimdışı bandı çıkmadı (oturum bağlı)') : bad('C2: açılışta "bağlı değil" bandı göründü', await ev(stateText('#offlineText')));
    await app.shot('login-04-yeniden-acilis.png');

    // ── E) jetonlar renderer'a sızmaz
    const listJson = String(await ev(`window.remona.providersList().then((r) => JSON.stringify(r))`) || '');
    (!/accessToken|refreshToken|rmn_at_|rmn_rt_/.test(listJson))
      ? ok('E: jetonlar renderer listesinde YOK (yalnız hesap özeti)')
      : bad('E: jeton renderer listesine sızdı', listJson.slice(0, 200));
    /"connected":true/.test(listJson) ? ok('E: hesap özeti (connected) renderer\'da var') : bad('E: hesap özeti yok', listJson.slice(0, 200));

    // ── C3) giriş sonrası İLK GÖNDERİM: yerel sağlayıcı → mesaj
    await ev(`(() => { const i=document.querySelector('#input'); i.focus(); i.value='giris sonrasi ilk mesaj'; i.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()`);
    await sleep(200);
    await ev(`document.querySelector('#btnSend').click(); 1`);
    const replied = await waitFor(`/giris sonrasi yanit/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 30000 });
    replied ? ok('C3: giriş sonrası ilk mesaj yanıtlandı') : bad('C3: ilk mesaj yanıtlanmadı', String(await ev(`document.querySelector('#messages').textContent.slice(0,240)`)));
    /Bearer test-key/.test(mockChat.auth()) ? ok('C3: anahtar uca ulaştı') : bad('C3: anahtar uca ulaşmadı', mockChat.auth());
    await waitFor(`document.querySelector('#boot') && document.querySelector('#boot').hidden ? 1 : 0`, { timeout: 15000 });
    await sleep(800);
    await app.shot('login-05-ilk-mesaj.png');
    // D öncesi yerel sağlayıcıyı kaldır: bant yeniden doğsun.
    await ev(`window.remona.providersRemove('p_mock')`);
    await sleep(400);
    await app.reload();
    await waitFor(`document.querySelector('#saName') ? 1 : 0`, { timeout: 30000 });
    // ── D) çıkış
    await ev(`document.querySelector('#sideAccount').click(); 1`);
    await waitFor(visible('#accountMenu'), { timeout: 5000 });
    await ev(`document.querySelector('#accountMenu [data-am="logout"]').click(); 1`);
    const out = await waitFor(`(() => { const el = document.querySelector('#saSub'); return el && el.textContent.trim() === 'giriş yapılmadı' ? 1 : 0; })()`, { timeout: 15000 });
    out ? ok('D: çıkış sonrası satır yeniden girişsiz') : bad('D: çıkış sonrası satır beklenmedik', await ev(stateText('#saSub')));
    // Çıkışta bağlantı durumu yeniden sayılır: bant geri döner (rozet yok).
    const banBack = await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); const el = document.querySelector('#offlineText'); return b && !b.hidden && el ? el.textContent.trim() : ''; })()`, { timeout: 15000 });
    banBack === 'reMona hesabı bağlı değil'
      ? ok('D: çıkış sonrası çevrimdışı bandı geri geldi', banBack)
      : bad('D: çıkışta bant geri gelmedi', banBack || await ev(stateText('#offlineText')));
    const stAfter = await ev(`window.remona.providersOAuthStatus('p_loginmain').then((s) => JSON.stringify(s))`);
    !/"connected":true/.test(String(stAfter))
      ? ok('D: OAuth durumu temizlendi')
      : bad('D: oturum hâlâ bağlı', String(stAfter));
  }

  app.pageErrors.length ? bad('renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('renderer istisnası yok');
} catch (e) {
  bad('koşu', String((e && e.message) || e));
} finally {
  if (app) app.close();
  if (store) { try { store.kill(); } catch { /* yoksay */ } }
  if (mockChat) { try { mockChat.server.close(); } catch { /* yoksay */ } }
}

console.log('\n=== login-check ===');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const failed = results.filter((x) => !x.pass);
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
