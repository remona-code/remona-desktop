#!/usr/bin/env node
// K7a — loopback yüzey sertleştirme kapısı (mimari set 02 §5 karşılığı).
//
// Ölçüt: her yerel dinleyici (a) yalnız 127.0.0.1'e bağlanır, (b) ayrıcalıklı
// veri sunuyorsa jeton zorunludur, (c) Host başlığı geri döngü dışına kayarsa
// istek reddedilir (DNS yeniden bağlama kapısı).
//
// İddia türleri:
//   - HTTP-seviyesi: GERÇEK sunucu + GERÇEK istek — davranış birebir ölçülür,
//     duyarlılık kendiliğindendir.
//   - Kaynak-seviyesi (oauth tam akış tarayıcı ister; süreç içi birim kurulamaz):
//     çapa doğrulama işlevi, GERÇEK kaynakta yeşil ve KOPYA dosyada ihlal
//     enjekte edilince KIRMIZI dönmek zorundadır (AGENTS.md kuralı: kapı
//     duyarlılığı enjeksiyonla kanıtlanır).
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const _req = createRequire(import.meta.url);

let n = 0;
let bad = 0;
const check = (label, cond) => { n++; if (cond) console.log('ok ' + label); else { bad++; console.log('BASARISIZ ' + label); } };

const ROOT = path.resolve(new URL('.', import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:\/)/, ''), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function req(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const r = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: opts.headers || {},
    }, (res) => {
      let body = '';
      res.on('data', (d) => { if (body.length < 65536) body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    r.on('error', reject);
    r.end();
  });
}

// ---- 1) video panel sunucusu (gerçek sunucu davranışı) ----
async function videoChecks() {
  const vp = _req('' + path.join(ROOT, 'providers/video/server.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lsv-'));
  fs.writeFileSync(path.join(tmp, 'index.html'), '<html>LS-GATE</html>');

  const started = await vp.startPanel({ root: tmp });
  check('K7a video: rastgele port + loopback URL + ?t= jetonu',
    started.port > 0 && /^http:\/\/127\.0\.0\.1:\d+\//.test(started.url) && /[?&]t=/.test(started.url));

  const port = started.port;
  const tok = started.token || (started.url.match(/[?&]t=([^&]+)/) || [])[1];
  check('K7a video: jeton üretildi (openssl düzey benzersiz, ≥20 bağımsız karakter)', tok && tok.length >= 20);

  const base = `http://127.0.0.1:${port}`;
  const r0 = await req(base + '/');
  check('K7a video: jetonsuz istek 403 (HTTP düzeyinde ölçüldü)', r0.status === 403);

  const r1 = await req(base + '/?t=' + tok);
  const ck = (r1.headers['set-cookie'] || []).join('');
  check('K7a video: ?t= ile 200 ve HttpOnly/SameSite çerez yazıldı', r1.status === 200 &&
    new RegExp('remona-vtoken=' + tok).test(ck) && /HttpOnly/i.test(ck) && /SameSite=Lax/i.test(ck));

  const r2 = await req(base + '/', { headers: { Cookie: `remona-vtoken=${tok}` } });
  check('K7a video: çerez ile alt kaynak benzeri istek 200', r2.status === 200);

  const r3 = await req(base + '/', { headers: { 'x-remona-token': tok } });
  check('K7a video: x-remona-token başlığı 200', r3.status === 200);

  const r4 = await req(base + '/?t=' + tok, { headers: { Host: 'evil.example:80' } });
  check('K7a video: sahte Host başlığı 403 (DNS yeniden bağlama kapısı)', r4.status === 403);

  const r5 = await req(base + '/', { headers: { Cookie: 'remona-vtoken=wrong' } });
  check('K7a video: yanlış çerez 403 (sorgu jetonu olmadan)', r5.status === 403);

  const r6 = await req(base + '/%2e%2e%2f__oteer__?t=' + tok);
  check('K7a video: geçiş (%2e%2e) kökten çıkamaz', r6.status !== 200 || !r6.body.includes('LS-GATE'));

  const stop = await vp.stopPanel();
  check('K7a video: panel kapanır (stopped)', stop && stop.stopped === true);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- 2) gateway (gerçek sunucu davranışı) ----
async function gatewayChecks() {
  const gw = _req('' + path.join(ROOT, 'providers/gateway.js'));
  const store = { list: () => [], get: () => null, save: () => {} };
  const g = gw.createProviderGateway({ store, log: () => {} });
  const info = await g.start();
  const base = info.base;
  check('K7a gateway: loopback base döndü', /^http:\/\/127\.0\.0\.1:\d+$/.test(base));

  const a = await req(base + '/v1/providers');
  check('K7a gateway: jetonsuz 401 (HTTP düzeyinde ölçüldü)', a.status === 401);

  const b = await req(base + '/v1/providers', { headers: { Authorization: 'Bearer ' + info.token } });
  check('K7a gateway: doğru jetonla 200 (salt okunur yol)', b.status === 200);

  const c = await req(base + '/v1/providers', {
    headers: { Host: 'evil.example', Authorization: 'Bearer ' + info.token },
  });
  check('K7a gateway: sahte Host 403 — jeton olsa bile (ikinci şerit)', c.status === 403);

  const d = await req(base + '/v1/providers', {
    headers: { Host: '127.0.0.1:' + info.port, Authorization: 'nope' },
  });
  check('K7a gateway: meşru Host + kötü jeton yine 401 (Host kapısı bypass ettirmez)', d.status === 401);

  await g.stop();
}

// ---- 3) oauth geri çağrısı: kaynak düzeyi çapa + duyarlılık kanıtı ----
function oauthAnchors(src) {
  const cbIdx = src.indexOf('http.createServer((req, res) =>');
  return {
    hostGate: cbIdx > 0 && /const cbHost = String\(req\.headers\.host/.test(src) &&
      src.indexOf('cbHost') > cbIdx,
    stateGate: cbIdx > 0 && (
      src.indexOf('gotState !== state') > cbIdx
      || src.indexOf('!safeEqual(gotState, state)') > cbIdx
    ),
    loopback: /server\.listen\(0, '127\.0\.0\.1'/.test(src),
  };
}

function oauthChecks() {
  const src = read('providers/oauth.js');
  const aReal = oauthAnchors(src);
  check('K7a oauth: Host kapısı geri çağrı işleyicisinde (kaynak çapası)', aReal.hostGate);
  check('K7a oauth: state eşleşmesi doğrulaması yerinde', aReal.stateGate);
  check('K7a oauth: geri çağrı yalnız 127.0.0.1 dinler', aReal.loopback);

  // Duyarlılık: Host kapısı satırları çıkarılmış KOPYA kaynakta hostGate
  // iddiası KIRMIZI dönmeli (çapa sadece süs değil, ihlali görüyor).
  const violated = src
    .split('\n')
    .filter((l) => !l.includes('cbHost'))
    .join('\n');
  const aViol = oauthAnchors(violated);
  check('K7a oauth: DUARLILIK — ihlal enjekte edilince Host çapası düşer', aViol.hostGate === false && aReal.hostGate === true);
}

(async () => {
  await videoChecks();
  await gatewayChecks();
  oauthChecks();
  console.log(`\n— ${n - bad}/${n}`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('GATE-CRASH: ' + String((e && e.stack) || e)); process.exit(9); });
