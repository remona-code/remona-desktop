#!/usr/bin/env node
// reMona — uzaktan denetim: LAN'da GERÇEK masaüstü arayüzü + köprü.
//
// Electron GEREKMEZ: sunucu saf Node'dur (http + fs). Köprü de, sağlayıcı ağ
// geçidi proxy'si de gerçek HTTP üzerinden sürülür. Denetlenen sözler:
//
//   1) LAN istemcisi masaüstünün TA KENDİSİNİ alır (renderer/index.html +
//      styles.css + modüller) ve arayüz yalnız sayfanın KENDİ referanslarıyla
//      sınırlıdır — burası bir genel dosya sunucusu DEĞİLDİR.
//   2) `window.remona` yüzeyi iki taşıyıcıda AYNI tablodan üretilir; tarayıcı
//      köprüsü yöntem adını, kanalı ve ARGÜMANLARI birebir taşır (argümanların
//      sessizce düşmesi gerçek bir hataydı: store:save boş belgeyle gidiyordu).
//   3) Köprü uçları jeton kapısına tabidir; işleyici hatası reddedilen söze
//      çevrilir (ipcRenderer.invoke gibi).
//   4) Sağlayıcı ağ geçidi proxy'si jetonu ve GÖVDEYİ iletir ve yanıtı AKITIR
//      (ajan koşusu SSE'si bayt bayt görünmeli).
//   5) Genel bağlantı (relay) akış taşımadığı için kompakt telefon sayfası alır.
//   6) Depo birleştirme: iki istemci aynı depoyu yazar; bayat bir yazım
//      diğerininkini SİLEMEZ, silme yalnız AÇIK bildirimle olur.
//
// Kullanım: node tools/remote-desktop-check.mjs
'use strict';

import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createContext, runInContext } from 'node:vm';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { createRemote } = require(path.join(appDir, 'providers', 'remote.js'));
const { mergeStore, protectedCount } = require(path.join(appDir, 'providers', 'store-merge.js'));

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

// ── sahte sağlayıcı ağ geçidi ───────────────────────────────────────────────
// Gövdeyi GERÇEKTEN okur: proxy gövdeyi iletmezse burası boş kalır ve koşu
// askıda kalırdı (bu denetimin yakaladığı gerçek hata buydu).
const gw = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    if (req.url === '/v1/echo') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ seen: req.headers.authorization || '', url: req.url, bodyLen: body.length, body }));
      return;
    }
    if (req.url.startsWith('/v1/p/') || req.url.endsWith('/v1/agent/run')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write('event: step\ndata: ' + JSON.stringify({ n: 1, bodyLen: body.length }) + '\n\n');
      setTimeout(() => { res.write('event: done\ndata: {"ok":true}\n\n'); res.end(); }, 60);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end('{"error":"yok"}');
  });
});
await new Promise((r) => gw.listen(0, '127.0.0.1', r));
const gwPort = gw.address().port;

const calls = [];
const remote = createRemote({
  log: () => {},
  invoke: async (channel, args) => { calls.push([channel, args]); return { channel, args, ok: true }; },
  gatewayInfo: () => ({ base: 'http://127.0.0.1:' + gwPort, token: 'gw-token', port: gwPort }),
  onCommand: async () => ({ ok: true }),
  onQuery: async () => ({ ok: true }),
});
const st = await remote.start(0);
const base = 'http://127.0.0.1:' + st.port;
const T = st.token;

// ── 1. gerçek masaüstü sayfası ──────────────────────────────────────────────
console.log('— LAN: gerçek masaüstü arayüzü —');
const page = await fetch(base + '/');
const html = await page.text();
ok(page.status === 200 && /text\/html/.test(page.headers.get('content-type')), 'sayfa 200 + html');
ok(html.includes('id="app"') && html.includes('id="titlebar"') && html.includes('href="styles.css"'),
  'masaüstü iskeleti ve stili (aynı index.html + styles.css)');
ok(html.includes('src="/__bridge.js"'), 'sayfa köprüyü yükler (yüzey renderer modüllerinden ÖNCE)');
ok(html.indexOf('/__bridge.js') < html.indexOf('src="app.js"'), 'köprü app.js’ten önce gelir');
ok(html.includes('src="app.js"') && html.includes('src="browser.js"') && html.includes('src="terminal.js"'),
  'masaüstü modülleri servis edilir');
ok(/frame-ancestors 'none'/.test(String(page.headers.get('content-security-policy') || '')),
  'çerçeveleme/biçim kapıları taşınır');
ok(String(page.headers.get('x-frame-options')) === 'DENY' && String(page.headers.get('cache-control')) === 'no-store',
  'DENY + no-store');

console.log('— statik beyaz liste —');
const assets = [['/styles.css', /text\/css/], ['/app.js', /javascript/], ['/providers/quota.js', /javascript/],
  ['/vendor/qrcode-generator.js', /javascript/], ['/icons.js', /javascript/]];
for (const [p, type] of assets) {
  const r = await fetch(base + p);
  ok(r.status === 200 && type.test(String(r.headers.get('content-type'))), 'servis edilir: ' + p);
}
ok((await fetch(base + '/../../package.json')).status === 404, 'yol kaçışı 404');
ok((await fetch(base + '/providers/store.js')).status === 404, 'sayfanın istemediği modül 404');
ok((await fetch(base + '/package.json')).status === 404, 'kök dosya 404');

// ── 2. köprü + üretilen istemci ────────────────────────────────────────────
console.log('— köprü (window.remona) —');
const bridge = await fetch(base + '/__bridge.js');
const bridgeSrc = await bridge.text();
ok(bridge.status === 200 && /javascript/.test(String(bridge.headers.get('content-type'))), 'köprü 200 + js');
ok(bridgeSrc.includes("defineProperty(window, 'remona'"), 'window.remona tanımlanır');
ok(bridgeSrc.includes("'/__gw'") && !bridgeSrc.includes("'/__gw/' + encodeURIComponent"), 'ağ geçidi tabanı jetonsuz /__gw proxy kökenine çevrilir');
// Beklenen sayı SABİT DEĞİL, yüzey tablosunun kendisinden türetilir: yazılı
// sabit her yeni yöntemde bayatlıyor (git/süreç/collab setleri eklenince 107
// kalmıştı ve denetim "yüzeyin tamamı taşınır" derken yanlış kırmızı veriyordu).
// Asıl söz "hiçbiri düşmez" olduğu için ölçüt tablo olmalı. `localOnly`
// yöntemler (pano, video yazma) LAN köprüsüne BİLEREK konmaz; beklenen sayı
// da bu süzgeçten geçmiş tablodan türetilir (yoksa kapı yanlış kırmızı verir).
const apiMethods = require(path.join(appDir, 'shared', 'remona-api.js')).methods;
const expectedMethods = Object.values(apiMethods).filter((s) => !s.localOnly).length;
const methodCount = (bridgeSrc.match(/\["(invoke|send)","/g) || []).length;
ok(methodCount === expectedMethods,
  'yüzeyin tamamı taşınır, localOnly hariç (' + methodCount + '/' + expectedMethods + ' yöntem)');

const authHdr = { 'X-Remote-Token': T };
const authRes = await fetch(base + '/__auth', { method: 'POST', headers: authHdr });
const setCookie = String(authRes.headers.get('set-cookie') || '');
ok(authRes.status === 200 && /remona_remote=/.test(setCookie) && /HttpOnly/i.test(setCookie),
  'POST /__auth HttpOnly oturum çerezi verir');
const cookieHdr = setCookie.split(';')[0];

const ipc = await fetch(base + '/__ipc', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...authHdr },
  body: JSON.stringify({ channel: 'store:load', args: [] }),
});
const ipcJson = await ipc.json();
ok(ipc.status === 200 && ipcJson.ok === true && ipcJson.value.channel === 'store:load', 'çağrı işleyiciye düştü');
ok((await fetch(base + '/__ipc', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ channel: 'store:load', args: [] }),
})).status === 403, 'jetonsuz çağrı 403');
ok((await fetch(base + '/__ipc?t=' + T, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ channel: 'store:load', args: [] }),
})).status === 403, 'sorgu dizesi ?t= reddedilir → 403');
// C3: tehlikeli localOnly kanallar (term:open, providers:export, mcp:save, vb.) /__ipc üzerinden 403 dönmeli
for (const blockedCh of ['term:open', 'providers:export', 'mcp:save', 'market:install', 'updater:install', 'shell:openExternal', 'clipboard:readText', 'bilinmeyen:kanal']) {
  const bRes = await fetch(base + '/__ipc', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieHdr },
    body: JSON.stringify({ channel: blockedCh, args: [] }),
  });
  ok(bRes.status === 403, 'localOnly/izinsiz kanal sunucu kapısından döner (403): ' + blockedCh);
}
ok((await fetch(base + '/__ipc', {
  method: 'POST', headers: { 'Content-Type': 'text/plain', ...authHdr }, body: '{}',
})).status === 415, 'Content-Type kapısı (415)');
const argCall = await fetch(base + '/__ipc', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieHdr },
  body: JSON.stringify({ channel: 'store:save', args: [{ version: 1, chats: [{ id: 'x' }], projects: [] }] }),
});
const argJson = await argCall.json();
const saveCall = calls.find((c) => c[0] === 'store:save');
ok(argJson.ok === true && !!(saveCall && saveCall[1] && saveCall[1][0] && saveCall[1][0].version === 1),
  'çağrı ARGÜMANLARI taşır (boş belge hatası burada yakalanır)');
await fetch(base + '/__ipc', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...authHdr },
  body: JSON.stringify({ channel: 'browser:cmdReply', args: ['id1', { ok: true }], oneway: true }),
});
const pubCall = calls.find((c) => c[0] === 'browser:cmdReply');
ok(!!(pubCall && pubCall[1] && pubCall[1][0] === 'id1'), 'tek yön çağrı argümanları taşır');

const thrower = createRemote({ invoke: async () => { throw new Error('patladı'); } });
await thrower.start(0);
const tst = thrower.status();
const errRes = await fetch('http://127.0.0.1:' + tst.port + '/__ipc', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Remote-Token': tst.token },
  body: JSON.stringify({ channel: 'store:load', args: [] }),
});
const errJson = await errRes.json();
ok(errRes.status === 200 && errJson.ok === false && /patladı/.test(errJson.error),
  'işleyici hatası reddedilen söze çevrilir (ipcRenderer.invoke gibi)');
await thrower.stop();
// `invoke` HİÇ verilmezse (yalnız kompakt yol kullanılıyorsa) köprü uçları
// sessizce yok sayılmaz: 501 döner ve sunucu ayağını korur.
const bare = createRemote({ log: () => {} });
await bare.start(0);
const bst = bare.status();
const noBridge = await fetch('http://127.0.0.1:' + bst.port + '/__ipc', {
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Remote-Token': bst.token }, body: JSON.stringify({ channel: 'store:load', args: [] }),
});
ok(noBridge.status === 501, 'köprü bağlı değilse 501 (sunucu ayakta kalır)', 'durum=' + noBridge.status);
ok((await fetch('http://127.0.0.1:' + bst.port + '/')).status === 200,
  'köprüsüz sunucu arayüzü yine servis eder');
await bare.stop();

console.log('— üretilen köprü istemcisi (tarayıcı kodu) —');
{
  const sent = [];
  const listeners = {};
  const ctx = createContext({
    window: {},
    location: { origin: 'http://127.0.0.1:9999', pathname: '/', search: '', hash: '#t=jeton' },
    history: { replaceState() {} },
    console, encodeURIComponent, decodeURIComponent,
    fetch: async (url, opts) => {
      if (String(url) === '/__auth') {
        sent.push({ url: '/__auth', headers: opts && opts.headers });
        return { ok: true, json: async () => ({ ok: true }) };
      }
      const body = JSON.parse(String(opts && opts.body));
      sent.push({ url: String(url), body, headers: opts && opts.headers });
      const value = body.channel === 'providers:list'
        ? { providers: [], gateway: { base: 'http://127.0.0.1:1234', token: 'gw', port: 1234 } }
        : { yankı: body.args, kanal: body.channel };
      return { json: async () => ({ ok: true, value }) };
    },
    EventSource: function (url) { listeners.url = url; return { onmessage: null, onopen: null }; },
  });
  runInContext(bridgeSrc, ctx);
  await new Promise((r) => setTimeout(r, 15));
  const api = ctx.window.remona;
  ok(!!api && typeof api.storeSave === 'function', 'istemci yüzeyi oluşur',
    'yöntem sayısı: ' + Object.keys(api || {}).length);
  const res = await api.storeSave({ version: 1, chats: [{ id: 'x' }] });
  const call = sent.find((c) => c.body && c.body.channel === 'store:save');
  ok(!!(call && call.body.args && call.body.args[0] && call.body.args[0].version === 1 && call.body.args[0].chats.length === 1),
    'istemci ÇAĞRI + ARGÜMAN gönderir');
  ok(!!(res && res.yankı && res.yankı[0] && res.yankı[0].version === 1), 'istemci yanıtı çözer');
  await api.browserCall('goto', { url: 'http://x' });
  const bcall = sent.find((c) => c.body && c.body.channel === 'browser:cmd');
  ok(!!(bcall && bcall.body.args[0] === 'goto' && bcall.body.args[1].url === 'http://x'),
    'argüman dönüşümü uygulanır (browserCall: metin + nesne)');
  await api.computerSetEnabled('evet');
  const ccall = sent.find((c) => c.body && c.body.channel === 'computer:setEnabled');
  ok(!!(ccall && ccall.body.args[0] === false), 'boolean dönüşümü uygulanır (computerSetEnabled)');
  await api.storePath();
  const scap = sent.find((c) => c.body && c.body.channel === 'store:path');
  ok(!!(scap && Array.isArray(scap.body.args) && scap.body.args.length === 0), 'argümansız çağrı boş dizi gönderir');
  ok(listeners.url === '/__events', 'istemci olay akışına URL jetonu olmadan bağlanır', String(listeners.url));
  const pl = await api.providersList();
  ok(!!(pl && pl.gateway && pl.gateway.base === 'http://127.0.0.1:9999/__gw'), 'providersList ağ geçidi tabanını jetonsuz /__gw proxy’sine çevirir');
}

// ── 3. akan ağ geçidi proxy'si ─────────────────────────────────────────────
console.log('— sağlayıcı ağ geçidi proxy’si (/__gw) —');
const echo = await fetch(base + '/__gw/v1/echo', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieHdr, Authorization: 'Bearer gw-token' },
  body: JSON.stringify({ selam: 'dünya' }),
});
const echoJson = await echo.json();
ok(echo.status === 200 && echoJson.url === '/v1/echo', 'proxy ağ geçidine çerezle ulaşır');
ok(echoJson.seen === 'Bearer gw-token', 'ağ geçidi jetonu iletilir (remote çerezi sızmaz)');
ok(echoJson.bodyLen > 0 && /selam/.test(echoJson.body), 'gövde iletilir (yoksa koşu askıda kalır)');
ok((await fetch(base + '/__gw/v1/echo', { headers: { Cookie: 'remona_remote=yanlis' } })).status === 403, 'yanlış proxy çerezi 403');

const started = Date.now();
const runRes = await fetch(base + '/__gw/v1/p/p1/v1/agent/run', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieHdr, Authorization: 'Bearer gw-token' },
  body: JSON.stringify({ run_id: 'r1' }),
});
const reader = runRes.body.getReader();
const dec = new TextDecoder();
let streamed = '';
let firstChunkAt = 0;
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  if (!firstChunkAt) firstChunkAt = Date.now();
  streamed += dec.decode(value, { stream: true });
}
ok(/text\/event-stream/.test(String(runRes.headers.get('content-type'))), 'koşu yolu SSE döner');
ok(streamed.includes('event: step') && streamed.includes('event: done'), 'SSE olayları taşınır');
ok(/bodyLen":[1-9]/.test(streamed), 'koşu isteğinin gövdesi ağ geçidine ulaşır');
ok(firstChunkAt > 0 && (firstChunkAt - started) < 55, 'proxy AKITIR (yanıt bitmeden bayt gelir)',
  String(firstChunkAt - started) + 'ms');

// ── 4. olay akışı ──────────────────────────────────────────────────────────
console.log('— köprü olay akışı (/__events) —');
ok((await fetch(base + '/__events')).status === 403, 'jetonsuz olay akışı 403');
const evRes = await fetch(base + '/__events', { headers: { Cookie: cookieHdr } });
ok(evRes.status === 200 && /text\/event-stream/.test(String(evRes.headers.get('content-type'))), 'olay akışı 200 + SSE');
const evReader = evRes.body.getReader();
const seen = [];
const evP = (async () => {
  const d = new TextDecoder();
  let buf = '';
  const until = Date.now() + 3000;
  while (Date.now() < until && seen.length < 2) {
    const { value, done } = await evReader.read();
    if (done) break;
    buf += d.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const rec = buf.slice(0, i); buf = buf.slice(i + 2);
      const m = /^data: (.*)$/m.exec(rec);
      if (m) { try { seen.push(JSON.parse(m[1])); } catch { /* nabız */ } }
    }
  }
})();
await new Promise((r) => setTimeout(r, 150));
remote.pushEvent('app:log', { kind: 'gateway', text: 'merhaba' });
remote.pushEvent('term:data', { chatId: 'c1', data: 'ls' });
await evP;
ok(seen.length >= 2, 'olaylar istemciye ulaşır (' + seen.length + ' kayıt)');
ok(seen.some((s) => s.ch === 'app:log' && s.p && s.p.text === 'merhaba'), 'kanal adı + yük korunur');
ok(typeof remote.bridgeClients() === 'number', 'köprü istemci sayısı raporlanır');

// ── 5. relay kanalı: kompakt telefon sayfası ───────────────────────────────
console.log('— relay kanalı —');
const relayOut = await remote.dispatch({ method: 'GET', path: '/', headers: {}, ip: 'relay:203.0.113.9' });
ok(relayOut.status === 200 && !relayOut.body.includes('/__bridge.js') && relayOut.body.includes('api/state'),
  'relay kompakt telefon sayfasını alır (masaüstü arayüzü akış ister)');
ok((await remote.dispatch({ method: 'GET', path: '/__gw/v1/echo', headers: authHdr, ip: 'relay:203.0.113.9' })).status === 403,
  'relay’de proxy kapalı (403)');
ok((await remote.dispatch({ method: 'POST', path: '/__ipc', headers: { 'Content-Type': 'application/json', ...authHdr }, body: JSON.stringify({ channel: 'store:load', args: [] }), ip: 'relay:203.0.113.9' })).status === 403,
  'relay’de /__ipc kapalı (403 — C3)');

// ── 6. depo birleştirme (çok istemcili yazım) ──────────────────────────────
console.log('— depo birleştirme —');
{
  const disk = { config: { a: 1 }, chats: [{ id: 'c1', updatedAt: 5000, messages: [1, 2] }, { id: 'c2', updatedAt: 100, messages: [1] }] };

  // (a) web c1'e mesaj ekledi (daha yeni) → diskten yeni olan kazanır
  const fresh = { config: { a: 1 }, chats: [{ id: 'c1', updatedAt: 9000, messages: [1, 2, 3] }] };
  const m1 = mergeStore(disk, fresh);
  ok(m1.chats.find((c) => c.id === 'c1').messages.length === 3, 'yeni sürüm kazanır');
  ok(m1.chats.some((c) => c.id === 'c2'), 'gelen belgede olmayan sohbet KORUNUR (bayat kopya)');
  ok(protectedCount(disk, fresh, m1) === 1, 'korunan sohbet sayısı raporlanır');

  // (b) bayat masaüstü yazımı (c1 eski hâliyle) web mesajını silmez
  const stale = { config: { a: 1 }, chats: [{ id: 'c1', updatedAt: 4000, messages: [1, 2] }] };
  const m2 = mergeStore({ config: {}, chats: [{ id: 'c1', updatedAt: 9000, messages: [1, 2, 3] }] }, stale);
  ok(m2.chats.find((c) => c.id === 'c1').messages.length === 3, 'bayat yazım yeni mesajı SİLMEZ');

  // (c) yeni sohbet: bayat yazım onu da silmez
  const withNew = { chats: [{ id: 'n1', updatedAt: 10 }] };
  const m3 = mergeStore({ chats: [{ id: 'n1', updatedAt: 10 }, { id: 'c1', updatedAt: 1 }] }, withNew);
  ok(m3.chats.length === 2, 'diskteki yeni sohbet korunur');

  // (ç) açık silme bildirimi gerçekten siler
  const del = { chats: [{ id: 'c2', updatedAt: 100 }], deletedChatIds: ['c1'] };
  const m4 = mergeStore(disk, del);
  ok(!m4.chats.some((c) => c.id === 'c1'), 'AÇIK silme bildirimi sohbeti siler');
  ok(!('deletedChatIds' in m4), 'silme bildirimi belgeye yazılmaz (istek alanıdır)');

  // (d) eksik/bozuk belge diski bozmaz
  ok(mergeStore(disk, { version: 1 }).chats.length === 2, 'sohbetsiz belge diski bozmaz');
  ok(mergeStore(disk, null) === disk && mergeStore(null, { chats: [{ id: 'x' }] }).chats.length === 1,
    'boş taraf olduğu gibi geçer');
}

await remote.stop();
gw.close();
console.log('\n' + (fail ? 'BAŞARISIZ — ' + pass + ' geçti, ' + fail + ' kaldı' : 'TÜM TESTLER GEÇTİ — ' + pass + ' geçti, 0 kaldı'));
process.exit(fail ? 1 : 0);
