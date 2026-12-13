#!/usr/bin/env node
// modeltest-check.mjs — "Modeli sına" düğmesi (Ayarlar → Model ayarları → satır).
//
// Sağlayıcı sınaması (check:gateway) yalnız /v1/models listesini okur; modelin
// GERÇEKTEN yanıt verdiğini kanıtlamaz — kota, protokol uyuşmazlığı ya da
// kaldırılmış bir model listede görünse bile isteği düşürür. Bu denetim, satır
// düğmesinin arkasındaki zinciri ölçer:
//
//   1) gateway.testModel: kendi loopback ucuna küçük, akışlı bir sohbet isteği
//      gider — ajan döngüsüne GİRMEZ (gövdede localSearch yok), ilk içerik
//      parçası okunur ve akış KESİLİR: çağrı, akış bitmeden döner.
//   2) hata yolları model başına AYRI mesaj verir: kayıtlı olmayan model,
//      anahtarsız sağlayıcı, sessiz akış, hata parçası, HTTP 5xx.
//   3) protokol yönlendirmesi: anthropic sağlayıcısında istek /v1/messages'a
//      çevrilir ve x-api-key ile gider (gerçek sohbet yoluyla aynı).
//   4) sonuç KALICI DEĞİL: testModel depoya lastTest yazmaz (anlık ölçüm).
//   5) arayüz bağlantısı: düğme model satırında, sonuç YERİNDE yazılır (tam
//      yeniden çizim yok), IPC kanalı remona-api + main'de bağlı, rozet
//      stilleri (açık tema karşıtlığı dahil) yerinde.
//
// Kullanım: node tools/modeltest-check.mjs        (bitince PASS/FAIL)
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const { ProviderStore } = require(path.join(root, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(root, 'providers', 'gateway.js'));

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
// waitFor — kapanma gibi ASENKRON yan etkiler için sınırlı bekleme (denetim
// yarışı önler: ağ geçidi akışı kesince uç soketi bir sonraki tikte kapanır).
const waitFor = async (fn, ms = 1500) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return !!fn();
};

// ── sahte uçlar ───────────────────────────────────────────────────────────

const FRAME = (content) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content } }] }) + '\n\n';

function startMock({ models, sse, messages, script, holdFirst, failStatus, failBody } = {}) {
  const seen = { requests: [], held: false, closedAfterHold: false };
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.requests.push({ url, method: req.method, headers: req.headers, body: raw });
      if (url === '/v1/models' || url === '/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: (models || []).map((id) => ({ id, display_name: id })) }));
        return;
      }
      if (failStatus && url === sse) {
        res.writeHead(failStatus, { 'Content-Type': 'application/json' });
        res.end(failBody || JSON.stringify({ error: { message: 'uç hatası' } }));
        return;
      }
      if (sse && url === sse) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        if (holdFirst) {
          // İlk içerik parçası yazılır, akış AÇIK kalır: sınama akışı kesmezse
          // çağrı bütçeye kadar asılı kalır. İstemci kesince (beklenen) zamanlayıcı
          // temizlenir ve ÖLÜ sokete yazılmaz; kesmezse 3 sn'de akış kapanır, yani
          // hata "yavaş" olarak görünür (60 sn asılı kalmaz).
          seen.held = true;
          res.write(FRAME('merhaba'));
          const t = setTimeout(() => { try { if (!res.writableEnded) res.end(); } catch { /* yoksay */ } }, 3000);
          res.on('close', () => { seen.closedAfterHold = true; clearTimeout(t); });
          return;
        }
        res.end(script || FRAME('merhaba') + 'data: [DONE]\n\n');
        return;
      }
      if (messages && url === messages) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"claude-test","usage":{"input_tokens":7,"output_tokens":0}}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"merhaba"}}\n\n' +
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n' +
          'event: message_stop\ndata: {"type":"message_stop"}\n\n'
        );
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      seen,
      url: `http://127.0.0.1:${server.address().port}`,
      // closeAllConnections() ÇAĞRILMAZ: kapanmakta olan tutamaçlarla yarışıp
      // Windows'ta libuv assertion'ı düşürüyordu ("UV_HANDLE_CLOSING,
      // async.c"). Sınama akışı kestiği için soketler zaten kapanmış olur.
      close: () => server.close(),
    }));
  });
}

// ── arayüz bağlantısı (kaynak) ────────────────────────────────────────────

console.log('— arayüz bağlantısı —');
const read = (p) => fs.readFileSync(path.join(root, ...p.split('/')), 'utf8');
const provSrc = read('renderer/providers.js');
const apiSrc = read('shared/remona-api.js');
const mainSrc = read('main.js');
const gwSrc = read('providers/gateway.js');
const cssSrc = read('renderer/styles.css');
const iconSrc = read('renderer/icons.js');

ok(/data-pact="mtest"[\s\S]{0,400}ico\('play'/.test(provSrc) && /class="ms-model[\s\S]{0,1600}data-pact="mtest"/.test(provSrc),
  'sınama düğmesi MODEL SATIRININ içinde (her model için ayrı)');
ok(/<span class="ms-testres" data-testres>/.test(provSrc),
  'satırda sonuç yuvası var (data-testres)');
ok(/kind === 'mtest'[\s\S]{0,120}runModelTest\(id, act\.dataset\.mtest/.test(provSrc),
  'tıklama işleyicisi satır sınamasına bağlı (data-mtest → runModelTest)');
ok(/async function runModelTest\(pid, mid, row\)[\s\S]{0,260}\.pending\) return;/.test(provSrc),
  'aynı satırda ikinci sınama başlatılmaz (beklerken kilitli)');
ok(/await api\.providersTestModel\(pid, mid\)/.test(provSrc),
  'arayüz köprü çağrısını (api.providersTestModel) kullanır');
ok(/function paintTestRow\(row, state\)[\s\S]{0,220}querySelector\('\[data-testres\]'\)/.test(provSrc),
  'sonuç satıra YERİNDE yazılır (tam yeniden çizim yok)');
ok(/function testBadgeHTML\(t\)[\s\S]{0,400}ms-badge test ok/.test(provSrc),
  'rozet üç durumu ayırır: bekliyor / ok / hata');
ok(/providersTestModel: \{ channel: 'providers:testModel'/.test(apiSrc),
  'remona-api: providersTestModel → providers:testModel kanalı');
ok(/ipcMain\.handle\('providers:testModel'[\s\S]{0,240}gateway\.testModel\(p, model\)/.test(mainSrc),
  'main: IPC kanalı gateway.testModel\'e bağlı');
ok(/async function testModel\(p, modelId\)/.test(gwSrc) && /^\s*testModel,$/m.test(gwSrc),
  'gateway: testModel yazılı ve dışa açık');
ok(/play: '<polygon/.test(iconSrc) && /ico\('play', 14\)/.test(provSrc),
  'oynat (play) ikonu var ve düğmede kullanılıyor');
ok(/\.ms-badge\.test\.ok \{/.test(cssSrc) && /\.ms-badge\.test\.err \{/.test(cssSrc) && /\.ms-badge\.test\.pending \{/.test(cssSrc),
  'rozet stilleri: ok / hata / bekliyor');
ok(/\.ms-testres:empty \{ display: none; \}/.test(cssSrc),
  'boş rozet yer KAPLAMAZ (satır aralığı ikiye katlanmaz)');
ok(/html\[data-theme="light"\] \.ms-badge\.test\.ok \{ color: #166534; \}/.test(cssSrc),
  'açık temada rozet karşıtlığı düzeltilir (#166534)');

// ── uçtan uca: gateway.testModel ──────────────────────────────────────────

async function run() {
  const main = await startMock({ models: ['mock-model-1'], sse: '/v1/chat/completions', holdFirst: true });
  const quiet = await startMock({ models: ['sessiz-1'], sse: '/v1/chat/completions', script: 'data: [DONE]\n\n' });
  const errDelta = await startMock({ models: ['hata-1'], sse: '/v1/chat/completions', script: 'data: {"error":{"message":"kota bitti"}}\n\n' });
  const broken = await startMock({ models: ['bozuk-1'], sse: '/v1/chat/completions', failStatus: 500, failBody: JSON.stringify({ error: { message: 'iç hata' } }) });
  const msgMock = await startMock({ models: ['msg-test'], messages: '/v1/messages' });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-modeltest-'));
  const store = new ProviderStore({ dir, log: () => {} });
  const mk = (opts) => store.create(opts).provider.id;

  const idMain = mk({ presetId: 'custom', name: 'Mock Sınama', baseUrl: `${main.url}/v1`, apiKey: 'sk-test-123' });
  const idQuiet = mk({ presetId: 'custom', name: 'Mock Sessiz', baseUrl: `${quiet.url}/v1`, apiKey: 'sk-quiet' });
  const idErr = mk({ presetId: 'custom', name: 'Mock Hata', baseUrl: `${errDelta.url}/v1`, apiKey: 'sk-err' });
  const idBroken = mk({ presetId: 'custom', name: 'Mock 500', baseUrl: `${broken.url}/v1`, apiKey: 'sk-broken' });
  const idClaude = mk({ presetId: 'custom-messages', name: 'Mock Messages', baseUrl: `${msgMock.url}/v1`, apiKey: 'sk-msg-test' });
  const idNoKey = mk({ presetId: 'remona-platform', name: 'Anahtarsız', baseUrl: 'https://api.example.com/v1' });

  store.setModels(idMain, [{ id: 'mock-model-1', name: 'Mock Model 1' }]);
  store.setModels(idQuiet, [{ id: 'sessiz-1', name: 'Sessiz 1' }]);
  store.setModels(idErr, [{ id: 'hata-1', name: 'Hata 1' }]);
  store.setModels(idBroken, [{ id: 'bozuk-1', name: 'Bozuk 1' }]);
  store.setModels(idClaude, [{ id: 'msg-test', name: 'Messages Test' }]);
  // Anahtarsız sağlayıcıda da model KAYITLI olmalı: aksi halde sınama, kimlik
  // denetiminde durur ve asıl ölçmek istediğimiz anahtar kapısına hiç gelinmez.
  store.setModels(idNoKey, [{ id: 'mock-model-1', name: 'Mock Model 1' }]);

  const gw = createProviderGateway({ store, log: () => {} });
  await gw.start();
  const get = (id) => store.get(id);

  try {
    console.log('— uçtan uca: tek model sınaması —');

    // 1) başarılı sınama: ilk parça okunur ve akış KESİLİR
    const t0 = Date.now();
    const r = await gw.testModel(get(idMain), 'mock-gpt-1');
    const wall = Date.now() - t0;
    ok(r && r.ok === true, 'yanıt veren model ok=true: ' + JSON.stringify({ ok: r && r.ok, error: r && r.error }));
    ok(typeof r.ms === 'number' && r.ms >= 0, 'ilk parçaya kadar süre ölçüldü: ' + r.ms + ' ms');
    ok(r.text === 'merhaba', 'yanıt parçası taşınır (rozet ipucu): ' + JSON.stringify(r.text));
    ok(main.seen.held === true && wall < 20000, 'akış İLK parçada KESİLDİ (çağrı akış bitmeden döndü, ' + wall + ' ms)');
    ok(await waitFor(() => main.seen.closedAfterHold), 'istemci akışı kapatınca uç bağlantısı da kapandı (soket artığı yok)');

    // 2) istek gerçek sohbet yolunu kullanır ama ajan döngüsüne GİRMEZ
    const ping = main.seen.requests.find((q) => q.url === '/v1/chat/completions');
    ok(!!ping, 'istek uca sohbet yolundan geldi: /v1/chat/completions');
    ok(!!ping && ping.headers.authorization === 'Bearer sk-test-123',
      'anahtar main tarafında eklendi (istemci anahtar taşımaz)');
    const pb = (ping && ping.body) || '';
    ok(/"model":"mock-gpt-1"/.test(pb) && /"stream":true/.test(pb), 'gövde sınanan modeli ve akışı taşır');
    ok(/"content":"ping"/.test(pb), 'sınama mesajı küçük ("ping") — kota şişmez');
    ok(!/localSearch/.test(pb), 'istek araç döngüsüne sokulmaz (gövdede localSearch yok)');

    // 3) anthropic: protokol yönlendirmesi gerçek sohbet yoluyla aynı
    const rc = await gw.testModel(get(idClaude), 'claude-test');
    ok(rc && rc.ok === true, 'anthropic modeli de yanıt verdi: ' + JSON.stringify(rc && rc.error));
    const upA = claude.seen.requests.find((q) => q.url === '/v1/messages');
    ok(!!upA && upA.headers['x-api-key'] === 'sk-ant-test' && !upA.headers.authorization,
      'protokol çevrildi: /v1/messages + x-api-key (Authorization silindi)');

    // 4) hata yolları — model başına AYRI mesaj
    const rq = await gw.testModel(get(idQuiet), 'sessiz-1');
    ok(rq && rq.ok === false && /içerik üretmeden/.test(rq.error || ''),
      'sessiz akış hata olarak döndü: ' + JSON.stringify(rq && rq.error));
    const re = await gw.testModel(get(idErr), 'hata-1');
    ok(re && re.ok === false && /kota bitti/.test(re.error || ''),
      'akıştaki error parçası hata sayıldı: ' + JSON.stringify(re && re.error));
    const rb = await gw.testModel(get(idBroken), 'bozuk-1');
    ok(rb && rb.ok === false && /HTTP 500/.test(rb.error || ''),
      'HTTP 5xx net hata verdi: ' + JSON.stringify(rb && rb.error));
    const rn = await gw.testModel(get(idMain), 'kayitli-degil');
    ok(rn && rn.ok === false && /kayıtlı değil/.test(rn.error || ''),
      'kayıtlı olmayan model sınanmaz: ' + JSON.stringify(rn && rn.error));
    const rk = await gw.testModel(get(idNoKey), 'mock-gpt-1');
    ok(rk && rk.ok === false && /anahtar|giriş/i.test(rk.error || ''),
      'anahtarsız sağlayıcı yol gösterir: ' + JSON.stringify(rk && rk.error));
    const rempty = await gw.testModel(get(idMain), '');
    ok(rempty && rempty.ok === false, 'boş model kimliği reddedildi');
    ok(rb && rb.ms >= 0 && re && re.ms >= 0, 'hata yollarında da süre ölçülür (rozet ipucu)');

    // 5) sonuç KALICI DEĞİL: depoya lastTest yazılmaz
    const rec = get(idMain);
    ok(!rec.lastTest, 'testModel depoya lastTest YAZMAZ (anlık ölçüm, kalıcı durum değil)');
  } finally {
    await gw.stop();
    main.close(); quiet.close(); errDelta.close(); broken.close(); claude.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

await run();

console.log(fail ? `\nFAIL (${fail}/${pass + fail})` : `\nPASS (${pass}/${pass + fail})`);
// process.exit() ÇAĞRILMAZ. Bu ortamda (Node 24 / Windows) tamamlanmış iki
// undici isteğinden sonra process.exit() çağırmak, libuv'un async tutamacını
// kapanırken ikinci kez kapatıp süreci assertion ile düşürüyor:
//   "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), async.c line 94"
// (En küçük repro: iki fetch + process.exit → çökme; aynı kod doğal çıkışta
// temiz.) Denetim yalnız çıkış KODUNU bildirir; olay döngüsü kendiliğinden
// boşalır (ağ geçidi ve sahte uçlar finally'de kapatılır).
process.exitCode = fail ? 1 : 0;
