#!/usr/bin/env node
// relay-check.mjs — genel bağlantı (relay): telefon ↔ köprü ↔ masaüstü turu.
//
// Electron ve çapraz depo dosya bağımlılığı GEREKTİRMEZ (tamamen kendi içinde
// çalışan sahte köprü sunucusu; gerçek köprü ile denemek için isteğe bağlı
// REMONA_RELAY_ENTRY=/yol/main.mjs verilebilir). Denetlenenler:
//   1) ayrık kimlik (C4): telefon QR adresinde yalnızca `channelId` bulunur,
//      `hostSecret` asla URL'ye/QR'a girmez ve `/_relay/*` uçları
//      `X-Relay-Host-Secret` başlığı olmadan 403 döner
//   2) parça + HttpOnly çerez kimliği (H4): `#t=` parçası → `POST /__auth`
//      → `Set-Cookie: remona_remote=...; HttpOnly; SameSite=Strict; Secure`;
//      `?t=` sorgu parametresi 403 reddedilir; loopback dışı `http://` engellenir
//   3) C3 yalıtımı: genel bağlantı (relay:) üzerinden `/__ipc`, `/__bridge.js`,
//      `/__remote.css`, `/__events`, `/__gw` ve masaüstü varlıkları 403 döner
//   4) telefon yolu: `/r/<channelId>/` sayfayı ve `/api/*` uçlarını taşır
//   5) uzun yoklama, Content-Type/Origin kapıları, gövde tavanı, TTL, bye ve fren
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

process.env.RELAY_MOUNT = '/r';
process.env.RELAY_DEVICE_TTL_MS = '1500';
process.env.RELAY_POLL_MAX_MS = '3000';
process.env.RELAY_REQ_TIMEOUT_MS = '1200';
process.env.RELAY_BODY_MAX = '4096';
process.env.RELAY_RATE_PER_MIN = '400';
process.env.RELAY_AUTH_FAILS = '5';
process.env.RELAY_AUTH_BLOCK_MS = '600';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { createRemote } = require(path.join(appDir, 'providers', 'remote.js'));
const { createRelay, deriveSplitCredentials } = require(path.join(appDir, 'providers', 'relay.js'));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── kendi içinde sahte köprü sunucusu (ayrık kimlik + çerez başlıkları) ───
function createMockRelayServer() {
  const MOUNT = process.env.RELAY_MOUNT || '/r';
  const DEVICE_TTL_MS = Number(process.env.RELAY_DEVICE_TTL_MS || 1500);
  const POLL_MAX_MS = Number(process.env.RELAY_POLL_MAX_MS || 3000);
  const REQ_TIMEOUT_MS = Number(process.env.RELAY_REQ_TIMEOUT_MS || 1200);
  const BODY_MAX = Number(process.env.RELAY_BODY_MAX || 4096);
  const RESP_MAX = 4 * 1024 * 1024;
  const AUTH_FAILS = Number(process.env.RELAY_AUTH_FAILS || 3);
  const AUTH_BLOCK_MS = Number(process.env.RELAY_AUTH_BLOCK_MS || 700);
  const KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;
  const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;

  const devices = new Map();
  const authFails = new Map();
  const sha = (s) => crypto.createHash('sha256').update(String(s || '')).digest();
  const sameSecret = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
  const online = (d) => !!d && d.lastPoll > 0 && (Date.now() - d.lastPoll) < DEVICE_TTL_MS;

  function noteFail(ip) {
    const f = authFails.get(ip) || { n: 0, until: 0 };
    f.n++;
    if (f.n >= AUTH_FAILS) { f.until = Date.now() + AUTH_BLOCK_MS; f.n = 0; }
    authFails.set(ip, f);
  }
  function isBlocked(ip) {
    const f = authFails.get(ip);
    return !!(f && f.until > Date.now());
  }
  function send(res, status, type, body, extra) {
    res.writeHead(status, Object.assign({
      'Content-Type': type,
      'Cache-Control': 'no-store',
    }, extra || {}));
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  }
  const json = (res, status, obj) => send(res, status, 'application/json; charset=utf-8', obj);

  function readBody(req, cap) {
    return new Promise((resolve) => {
      let n = 0;
      let over = false;
      const chunks = [];
      req.on('data', (d) => {
        n += d.length;
        if (n > cap) { over = true; chunks.length = 0; return; }
        chunks.push(d);
      });
      req.on('end', () => resolve(over ? null : Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => resolve(''));
    });
  }

  function deliver(d) {
    if (!d.queue.length || !d.waiters.length) return;
    const batch = d.queue.splice(0, d.queue.length);
    const w = d.waiters.shift();
    clearTimeout(w.timer);
    w.resolve(batch);
  }

  async function handleRelayApi(req, res, action) {
    const ip = String((req.socket && req.socket.remoteAddress) || '127.0.0.1');
    if (isBlocked(ip)) return json(res, 429, { ok: false, error: 'çok fazla hatalı anahtar' });
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'POST gerekli' });
    const raw = await readBody(req, action === 'reply' ? RESP_MAX : BODY_MAX);
    if (raw === null) return json(res, 413, { ok: false, error: 'gövde çok büyük' });
    let body = null;
    try { body = JSON.parse(raw || '{}'); } catch { body = null; }
    if (!body || typeof body !== 'object') return json(res, 400, { ok: false, error: 'JSON gövde gerekli' });

    const channelId = String(body.channelId || body.key || '');
    const hostSecret = String(req.headers['x-relay-host-secret'] || '');
    if (!KEY_RE.test(channelId) || !KEY_RE.test(hostSecret)) {
      noteFail(ip);
      return json(res, 403, { ok: false, error: 'cihaz kimliği veya host sırrı geçersiz' });
    }

    let d = devices.get(channelId);
    if (d && !sameSecret(hostSecret, d.hostSecret)) {
      noteFail(ip);
      return json(res, 403, { ok: false, error: 'host sırrı uyuşmuyor' });
    }

    if (action === 'hello') {
      if (!d) {
        d = { key: channelId, hostSecret, queue: [], waiters: [], pending: new Map(), lastPoll: 0 };
        devices.set(channelId, d);
      }
      while (d.waiters.length) {
        const w = d.waiters.shift();
        clearTimeout(w.timer);
        w.resolve([]);
      }
      d.lastPoll = Date.now();
      return json(res, 200, { ok: true, ttlMs: DEVICE_TTL_MS, queue: d.queue.length, serverTime: Date.now() });
    }
    if (!d) {
      noteFail(ip);
      return json(res, 403, { ok: false, error: 'kanal açık değil' });
    }
    if (action === 'poll') {
      d.lastPoll = Date.now();
      if (d.queue.length) return json(res, 200, { ok: true, events: d.queue.splice(0, d.queue.length) });
      const wait = Math.min(POLL_MAX_MS, Math.max(100, Number(body.wait) || 2000));
      await new Promise((resolve) => {
        const w = {
          resolve: (events) => { if (!res.writableEnded) json(res, 200, { ok: true, events }); resolve(); },
          timer: setTimeout(() => {
            const idx = d.waiters.indexOf(w);
            if (idx >= 0) d.waiters.splice(idx, 1);
            if (!res.writableEnded) json(res, 200, { ok: true, events: [] });
            resolve();
          }, wait),
        };
        d.waiters.push(w);
        req.on('close', () => {
          const idx = d.waiters.indexOf(w);
          if (idx >= 0) d.waiters.splice(idx, 1);
          clearTimeout(w.timer);
          resolve();
        });
      });
      return;
    }
    if (action === 'reply') {
      const id = String(body.id || '');
      const p = ID_RE.test(id) ? d.pending.get(id) : null;
      if (!p) return json(res, 404, { ok: false, error: 'istek bulunamadı' });
      clearTimeout(p.timer);
      p.resolve({ status: body.status, headers: body.headers, body: body.body });
      return json(res, 200, { ok: true });
    }
    if (action === 'bye') {
      d.lastPoll = 0;
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { ok: false, error: 'bilinmeyen relay yolu' });
  }

  async function handlePhone(req, res, channelId, rest, query) {
    const d = devices.get(channelId);
    if (!online(d)) {
      if (req.method === 'GET' && (rest === '/' || rest === '/index.html')) {
        return send(res, 503, 'text/html; charset=utf-8', '<html><body><b>Masaüstü şu an çevrimdışı</b><script>setTimeout(()=>location.reload(),5000)</script></body></html>');
      }
      return json(res, 503, { ok: false, error: 'masaüstü çevrimdışı — reMona açık mı?' });
    }
    let body = '';
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const raw = await readBody(req, BODY_MAX);
      if (raw === null) return json(res, 413, { ok: false, error: 'gövde çok büyük' });
      body = raw;
    }
    const id = crypto.randomBytes(8).toString('base64url');
    const ev = {
      id,
      method: req.method,
      path: rest + (query ? '?' + query : ''),
      headers: {
        'content-type': String(req.headers['content-type'] || ''),
        origin: String(req.headers.origin || ''),
        host: String(req.headers.host || ''),
        authorization: String(req.headers.authorization || ''),
        'x-remote-token': String(req.headers['x-remote-token'] || ''),
        cookie: String(req.headers.cookie || ''),
        'user-agent': String(req.headers['user-agent'] || ''),
      },
      body,
      clientIp: '203.0.113.10',
    };
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        d.pending.delete(id);
        if (!res.writableEnded) json(res, 504, { ok: false, error: 'masaüstü yanıt vermedi (zaman aşımı)' });
        resolve();
      }, REQ_TIMEOUT_MS);
      d.pending.set(id, {
        timer,
        resolve: (out) => {
          d.pending.delete(id);
          const headers = {};
          for (const [k, v] of Object.entries(out.headers || {})) {
            const lk = String(k).toLowerCase();
            if (['content-type', 'cache-control', 'content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-frame-options', 'set-cookie'].includes(lk)) {
              headers[lk] = String(v);
            }
          }
          res.writeHead(Number(out.status) || 200, Object.assign({ 'Cache-Control': 'no-store' }, headers));
          res.end(String(out.body === undefined ? '' : out.body));
          resolve();
        },
      });
      d.queue.push(ev);
      deliver(d);
    });
  }

  return http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    let p = u.pathname;
    if (!p.startsWith(MOUNT + '/')) return json(res, 404, { ok: false, error: 'yol yok' });
    p = p.slice(MOUNT.length);
    if (p === '/healthz') {
      let on = 0;
      for (const [, d] of devices) if (online(d)) on++;
      return json(res, 200, { ok: true, devices: devices.size, online: on });
    }
    if (p === '/' || p === '/index.html') {
      return send(res, 200, 'text/html; charset=utf-8', '<html><body>reMona uzaktan erişim · Ayarlar → Mobil</body></html>');
    }
    const rel = /^\/_relay\/(hello|poll|reply|bye)$/.exec(p);
    if (rel) return handleRelayApi(req, res, rel[1]).catch(() => json(res, 500, { ok: false, error: 'sunucu hatası' }));
    const m = /^\/([A-Za-z0-9_-]{16,64})(\/.*|)$/.exec(p);
    if (m) return handlePhone(req, res, m[1], m[2] || '/', u.searchParams.toString()).catch(() => json(res, 500, { ok: false, error: 'sunucu hatası' }));
    return json(res, 404, { ok: false, error: 'yol yok' });
  });
}

let srv;
if (process.env.REMONA_RELAY_ENTRY) {
  const relayMod = await import(pathToFileURL(path.resolve(process.env.REMONA_RELAY_ENTRY)).href);
  srv = relayMod.createRelayServer();
} else {
  srv = createMockRelayServer();
}
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const relayPort = srv.address().port;
const relayBase = 'http://127.0.0.1:' + relayPort + '/r';

// ── masaüstü tarafı: yerel sunucu + relay istemcisi ───────────────────────
const RAW_KEY = 'k'.repeat(16) + '0f9a2b3c4d5e6f70';
const CREDS = deriveSplitCredentials(RAW_KEY);
const CH_ID = CREDS.channelId;
const HOST_SECRET = CREDS.hostSecret;
const publicBase = relayBase + '/' + CH_ID;

const calls = [];
const state = { chatId: 'c1', title: 'Köprü testi', mode: 'chat', running: false, messages: [{ role: 'user', text: 'merhaba' }], chats: [], models: [], projects: [], config: {}, pending: {}, roots: {} };
const remote = createRemote({
  log: () => {},
  stateProvider: () => state,
  onCommand: (kind, payload) => { calls.push({ kind, payload }); return { ok: true, data: { echo: kind } }; },
  onQuery: (kind, payload) => (kind === 'fsList' ? { ok: true, path: payload.path || '/tmp', parent: '/', root: '/tmp', entries: [{ name: 'a.txt', dir: false, path: '/tmp/a.txt', size: 3 }] } : { ok: true }),
  invoke: async (ch, args) => ({ ch, args }),
});
const local = await remote.start(0);
const TOKEN = local.token;
const tokenRelay = createRelay({
  log: () => {},
  dispatch: (req) => remote.dispatch(req),
  tokenProvider: () => remote.token(),
});

console.log('— ayrık kimlik & HTTPS kapısı (C4/H4) —');
ok(CH_ID !== RAW_KEY && HOST_SECRET !== CH_ID && HOST_SECRET.length >= 32,
  'deriveSplitCredentials yerel sırdan birbirinden ayrık channelId ve hostSecret üretir');
const httpReject = tokenRelay.configure({ enabled: true, endpoint: 'http://relay.example.com/r', key: RAW_KEY });
ok(httpReject.state === 'error' && /https/.test(httpReject.lastError),
  'loopback dışı http:// relay adresi reddedilir (HTTPS zorunlu)');
tokenRelay.configure({ enabled: false });

console.log('— köprü ayakta —');
const health0 = await (await fetch(relayBase + '/healthz')).json();
ok(health0.ok === true && health0.devices === 0, 'sağlık ucu cihaz sayısını verir');
const info = await (await fetch(relayBase + '/')).text();
ok(/uzaktan erişim/.test(info) && /Ayarlar → Mobil/.test(info), 'bilgi sayfası telefonu masaüstüne yönlendirir');

console.log('— telefon çevrimdışıyken —');
const offlineApi = await fetch(publicBase + '/api/state');
const offlineBody = await offlineApi.json();
ok(offlineApi.status === 503 && /çevrimdışı/.test(String(offlineBody.error || '')), 'kanal kapalıyken API 503 + açıklama');
const offlinePage = await fetch(publicBase + '/');
const offlineHtml = await offlinePage.text();
ok(offlinePage.status === 503 && /çevrimdışı/.test(offlineHtml) && /location\.reload/.test(offlineHtml), 'kanal kapalıyken sayfa kendini yenileyen bilgi sayfası verir');

console.log('— ayrık kimlik: host sırrı olmadan kanal ele geçirilemez —');
const badHello = await fetch(relayBase + '/_relay/hello', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'kisa' }) });
ok(badHello.status === 403, 'eksik/kısa cihaz anahtarı → 403');
const noSecretHello = await fetch(relayBase + '/_relay/hello', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ key: CH_ID, channelId: CH_ID, client: 'evil' }),
});
ok(noSecretHello.status === 403, 'X-Relay-Host-Secret olmadan /_relay/hello → 403');

console.log('— masaüstü bağlanıyor —');
tokenRelay.configure({ enabled: true, endpoint: relayBase, key: RAW_KEY });
tokenRelay.start();
for (let i = 0; i < 40 && tokenRelay.status().state !== 'online'; i++) await sleep(100);
const rs = tokenRelay.status();
ok(rs.state === 'online' && rs.online === true, 'masaüstü kanalı ONLINE (' + rs.state + ')');
ok(new RegExp('/r/' + CH_ID + '/$').test(String(rs.publicUrl)), 'genel adres yalnızca channelId içerir: ' + rs.publicUrl);
ok(String(rs.publicUrlWithToken).includes('/#t=' + encodeURIComponent(TOKEN))
  && !String(rs.publicUrlWithToken).includes('?t=')
  && !String(rs.publicUrlWithToken).includes(HOST_SECRET),
  'QR/genel adres #t= parçasını kullanır (?t= ve hostSecret SIZDIRMAZ)');
ok(!Object.prototype.hasOwnProperty.call(rs, 'hostSecret'), 'status() hostSecret sızdırmaz');

// Kanalı bilen saldırgan host sırrı uydurarak kanalı çalamaz
const hijackHello = await fetch(relayBase + '/_relay/hello', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Relay-Host-Secret': 'saldirgan-' + 'x'.repeat(24) },
  body: JSON.stringify({ key: CH_ID, channelId: CH_ID, client: 'attacker' }),
});
ok(hijackHello.status === 403, 'yanlış X-Relay-Host-Secret ile kanal ele geçirilemez → 403');

console.log('— telefon: sayfa, __auth çerez değişimi ve ?t= reddi —');
const pageRes = await fetch(publicBase + '/');
const html = await pageRes.text();
ok(pageRes.status === 200 && /id="view"/.test(html) && /EventSource\(/.test(html), 'sayfa köprü üzerinden servis edilir');
ok(!html.includes(TOKEN) && !html.includes(HOST_SECRET), 'sayfa HTML gövdesinde jeton ya da hostSecret gömülü DEĞİL');
ok(/^text\/html\b/i.test(String(pageRes.headers.get('content-type') || '')), 'sayfa text/html Content-Type başlığıyla döner');

// ?t= artık kabul edilmez!
const queryTokRes = await fetch(publicBase + '/api/state?t=' + TOKEN);
ok(queryTokRes.status === 403, 'sorgu dizesi ?t= ile API çağrısı reddedilir → 403');

// #t= → POST /__auth ile HttpOnly; SameSite=Strict; Secure çerez değişimi
const authRes = await fetch(publicBase + '/__auth', {
  method: 'POST',
  headers: { 'X-Remote-Token': TOKEN },
});
const setCookie = String(authRes.headers.get('set-cookie') || '');
ok(authRes.status === 200 && /remona_remote=/.test(setCookie) && /HttpOnly/i.test(setCookie) && /SameSite=Strict/i.test(setCookie) && /Secure/i.test(setCookie),
  'POST /__auth HttpOnly; SameSite=Strict; Secure oturum çerezi verir');
const cookiePair = setCookie.split(';')[0];

const stRes = await fetch(publicBase + '/api/state', { headers: { Cookie: cookiePair } });
const stBody = await stRes.json();
ok(stRes.status === 200 && stBody.title === 'Köprü testi', 'telefon çerezle durumu köprüden okur');

console.log('— C3: relay üzerinden tehlikeli masaüstü köprü uçları KAPALI —');
const relayIpc = await fetch(publicBase + '/__ipc', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
  body: JSON.stringify({ channel: 'term:open', args: [] }),
});
ok(relayIpc.status === 403, 'relay üzerinden /__ipc → 403 (RCE kapalı)');
ok((await fetch(publicBase + '/__bridge.js', { headers: { Cookie: cookiePair } })).status === 403, 'relay üzerinden /__bridge.js → 403');
ok((await fetch(publicBase + '/__gw/v1/echo', { headers: { Cookie: cookiePair } })).status === 403, 'relay üzerinden /__gw → 403');

console.log('— telefon: kapılar ve komutlar —');
ok((await fetch(publicBase + '/api/state')).status === 403, 'jetonsuz/çerezsiz durum → 403');
ok((await fetch(publicBase + '/api/send', { method: 'POST', headers: { Cookie: cookiePair }, body: '{}' })).status === 415, 'Content-Type kapısı köprüde de işler');
const evil = await fetch(publicBase + '/api/send', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Remote-Token': TOKEN, Origin: 'http://kotu.example' },
  body: JSON.stringify({ text: 'x' }),
});
ok(evil.status === 403, 'yabancı Origin → 403');

const sendRes = await fetch(publicBase + '/api/send', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
  body: JSON.stringify({ text: 'köprüden selam' }),
});
const sendBody = await sendRes.json();
ok(sendRes.status === 200 && sendBody.ok === true && sendBody.data && sendBody.data.echo === 'send', 'mesaj komutu çerezle köprüden geçer');
const filesRes = await fetch(publicBase + '/api/files', { headers: { 'X-Remote-Token': TOKEN } });
const filesBody = await filesRes.json();
ok(filesRes.status === 200 && filesBody.entries && filesBody.entries.length === 1, 'okuma sorgusu başlıkla köprüden geçer');
const evRes = await fetch(publicBase + '/api/events', { headers: { Cookie: cookiePair } });
ok(evRes.status === 501, 'canlı akış köprüden TAŞINMAZ → 501');

console.log('— uzun yoklama ve tavanlar —');
{
  const t0 = Date.now();
  let live = null;
  const pending = fetch(publicBase + '/api/state?wait=800&rev=' + stBody.rev, { headers: { Cookie: cookiePair } })
    .then((r) => r.json())
    .then((j) => { live = j; return Date.now() - t0; });
  await sleep(150);
  state.activity = 'canlı adım: uzun yoklama';
  remote.broadcast();
  const ms = await pending;
  ok(!!live && live.activity === 'canlı adım: uzun yoklama' && ms < 700, 'yayın uzun yoklamayı ANINDA yanıtlar (' + ms + ' ms)');
  state.activity = '';
}
const big = await fetch(publicBase + '/api/send', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
  body: JSON.stringify({ text: 'x'.repeat(6000) }),
});
ok(big.status === 413, 'gövde tavanı köprüde uygulanır (413)');

let blocked = 0;
for (let i = 0; i < 6; i++) {
  blocked = (await fetch(relayBase + '/_relay/hello', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'kisa' }) })).status;
}
ok(blocked === 429, 'art arda bozuk anahtar denemesinden sonra köprü freni (429)');
await sleep(700); // test IP engeli kalksın ki stop() /_relay/bye gönderebilsin

console.log('— bye ve kapanış —');
tokenRelay.stop();
await sleep(200);
const byeRes = await fetch(publicBase + '/api/state', { headers: { Cookie: cookiePair } });
ok(byeRes.status === 503, 'stop()/bye sonrası telefon anında 503 çevrimdışı görür');
tokenRelay.configure({ enabled: false });
ok(tokenRelay.status().publicUrl === '', 'kapalıyken genel adres üretilmez');

srv.close();
await remote.stop();
await sleep(60);
console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
