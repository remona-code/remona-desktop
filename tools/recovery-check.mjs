#!/usr/bin/env node
// recovery-check.mjs — yarım kalan tur onarımı + "Devam et" uçtan uca sınaması.
//
//   node tools/recovery-check.mjs        (bitince çıktı: PASS/FAIL)
//
// Neden: session'ların yarım kalması iki şekilde olur ve ikisi de burada
// sabitlenir —
//   B) Uygulama bir tur SÜRERKEN kapandıysa kayıtta canlı işaret
//      (running/retrying/reusePending) kalır; açılışta temizlenmeli ve tur
//      "kesildi" notuyla "Devam et"e hazır olmalı.
//   A/C) Durdurulan/kesilen son tur "Devam et" ile KALDIĞI YERDEN sürmeli:
//      aynı mesaj yeniden kullanılır (mesaj sayısı sabit, kısmi iş yerinde),
//      sohbette kısmi yanıt asistan turu + [Devam] notu, coder'da görev metni
//      [Devam] + yapılanlar + asıl görev olarak gider.
//   D) KOPAN koşu kendiliğinden yeniden bağlanırken de AYNI kural geçerlidir:
//      yeniden deneme sıfırdan koşmaz, kaldığı yerden sürer (5. bölüm).
//
// Gerçek uygulama (Electron) izole bir userData ile başlatılır; tohum store üç
// yarım tur taşır ve sahte sağlayıcı ucu gelen istekleri kaydeder. Tam
// ide-check'in aksine tarayıcı/alt ajan senaryolarına girmez: hızlı ve
// deterministiktir.
import './lang-pin.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');
const PORT = Number(process.env.RECOVERY_CDP_PORT || 9366);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-recovery-check-'));
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'a.txt'), 'merhaba\n', 'utf8');

const results = [];
const ok = (n, e = '') => results.push({ n, pass: true, e });
const bad = (n, e = '') => results.push({ n, pass: false, e });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── sahte sağlayıcı ucu ────────────────────────────────────────────────────
const chatRuns = [];   // /v1/chat/completions gövdeleri (sohbet + coder turları)

// ── coder "kopma" senaryosu (5. bölüm) ─────────────────────────────────────
// Gerçek bir bağlantı kopmasını uçtan uca taklit eder:
//   1. tur  → araç çağrısı (read_file) döner: koşuda KISMİ İŞ oluşur,
//   2. tur  → uç 400 + "fetch failed" ile düşer. Yerel döngü 400'ü DÖNÜLEMEZ
//             sayıp koşuyu bitirir (kendi içinde denemez); istemci ise metni
//             ağ hatası sayar (isTransientError) → otomatik yeniden bağlanma,
//   3. tur+ → yeniden bağlanan koşu biter.
// Sınanan sözleşme: yeniden bağlanan koşu KALDIĞI YERDEN sürer — kopan
// denemenin yaptığı iş görev metnine [Devam] + "yapılanlar" olarak girer ve
// mesajda yeni bir tur açılmaz.
const coder = { on: false, n: 0, calls: [] };
function coderReply(res, body) {
  coder.n++;
  const msgs = Array.isArray(body.messages) ? body.messages : [];
  coder.calls.push({ n: coder.n, msgs });
  const sse = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
  if (coder.n === 1) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } }] } }] });
    sse({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }
  if (coder.n === 2) {
    // Kopma: gövde "fetch failed" taşır (istemci geçici saysın), durum 400'dür
    // (yerel döngü kendi içinde denemesin — koşu burada biter).
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'fetch failed' } }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  sse({ choices: [{ index: 0, delta: { content: 'devam tamam: kalan adım bitti.' } }] });
  sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  res.write('data: [DONE]\n\n');
  res.end();
}

// OpenAI uyumlu tek turluk akış: [Devam] notu taşıyan istekte devam metni,
// aksi hâlde taze yanıt. Coder koşusu da bu uçtan geçer (yerel araç döngüsü).
const up = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (url === '/v1/models' || url === '/models') {
    return json({ object: 'list', data: [{ id: 'glm-test', display_name: 'Test GLM' }] });
  }
  if (url === '/v1/chat/completions' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* yoksay */ }
      if (coder.on) return coderReply(res, body);
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const cont = msgs.some((m) => m.role === 'user' && String(m.content || '').includes('[Devam]'));
      chatRuns.push({ msgs, cont });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const frame = (text) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`);
      frame(cont ? 'devam tamam: kalan adım bitti.' : 'taze yanıt.');
      res.write('data: [DONE]\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const upUrl = `http://127.0.0.1:${up.address().port}`;

// ── tohum store ────────────────────────────────────────────────────────────
const now = Date.now();
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
// Sağlayıcı kaydı: koşular bu uca gitsin (köprü kaldırıldı; kayıtlar
// providers.json'da yaşar, store config'inde köprü adresi yoktur).
const PROVIDER_ID = 'p_recovtest1';
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: now,
  providers: [{
    id: PROVIDER_ID, preset: 'custom', name: 'Test uç',
    baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'test-key', enabled: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
}, null, 2), 'utf8');
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1,
  savedAt: now,
  config: {
    defaultModel: PROVIDER_ID + '::glm-test', workspace: workspaceDir, permMode: 'full',
    activeScreen: 'chat',
    subagents: { auto: false, max: 3 },
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats: [
    {
      id: 'chatA', mode: 'chat', title: 'Yarım sohbet', createdAt: now, updatedAt: now,
      messages: [
        { role: 'user', content: 'uzun bir yanıt üret', ts: now },
        {
          role: 'assistant', content: 'kısmi metin: birinci bölüm', ts: now,
          timeline: [{ kind: 'text', text: 'kısmi metin: birinci bölüm' }],
          meta: { stopped: true, note: 'kullanıcı durdurdu', doneAt: now },
        },
      ],
    },
    {
      id: 'chatB', mode: 'agent', title: 'Kesilen coder', createdAt: now, updatedAt: now,
      workspace: workspaceDir,
      messages: [
        { role: 'user', content: 'a.txt dosyasını oku ve özetle', ts: now },
        {
          role: 'assistant', content: '', ts: now,
          timeline: [{ kind: 'text', text: 'yarıda kalan coder işi: a.txt okunuyordu' }],
          meta: { agent: true, running: true, retrying: true, retryAttempt: 3, transient: true, note: 'bağlantı koptu — 4. denemeye kadar bekleniyor' },
        },
      ],
    },
    {
      id: 'chatC', mode: 'agent', title: 'Durdurulan coder', createdAt: now, updatedAt: now,
      workspace: workspaceDir,
      messages: [
        { role: 'user', content: 'b.txt dosyasını incele ve raporla', ts: now },
        {
          role: 'assistant', content: 'coder kısmi: ilk adım bitti', ts: now,
          timeline: [
            { kind: 'text', text: 'coder kısmi: ilk adım bitti' },
            { kind: 'tool', name: 'read_file', args: { path: 'b.txt' }, status: 'ok', output: '1 satır', streaming: false },
          ],
          meta: { agent: true, stopped: true, note: 'kullanıcı durdurdu', doneAt: now },
        },
      ],
    },
    {
      // 5. bölüm: komposterden gönderilecek görev ile kopacak coder koşusu.
      // Boş sohbet listede görünmeyebileceği için bir user turu ile tohumlanır.
      id: 'chatD', mode: 'agent', title: 'Kopan coder', createdAt: now, updatedAt: now,
      workspace: workspaceDir,
      messages: [
        { role: 'user', content: 'a.txt dosyasına bir bak', ts: now },
      ],
    },
  ],
  projects: [],
}, null, 2), 'utf8');

// ── Electron + CDP ─────────────────────────────────────────────────────────
const child = spawn(electronPath, ['.', `--remote-debugging-port=${PORT}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
child.stdout.on('data', (d) => { appLog += String(d); });
child.stderr.on('data', (d) => { appLog += String(d); });

async function findPage() {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
      if (page) return page;
    } catch { /* henüz */ }
    await sleep(600);
  }
  throw new Error('CDP sayfası açılmadı');
}

let ws = null;
let msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); } }, 30000);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result && r.result.value;
}
async function waitFor(expr, { timeout = 20000, label = expr } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* geçiş */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('bekleme zaman aşımı: ' + label);
    await sleep(200);
  }
}
// Sohbeti seç: liste GECİKMELİ dolabilir (açılış uzadıkça) — bulunana kadar
// sınırlı süre denenir. Tek denemede pes etmek, açılışın ne kadar sürdüğüne
// bağlı sahte "sohbet seçilemedi" hatası üretiyordu.
async function clickChat(title) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const found = await ev(`(() => {
      const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => x.textContent.includes(${JSON.stringify(title)}));
      if (!it) return 0;
      it.click();
      return 1;
    })()`);
    if (found) return 1;
    await sleep(250);
  }
  return 0;
}
// Ekran değiştir: sohbet listesi aktif ekrana göre süzülür (Coder sohbetleri
// yalnız Coder ekranında görünür).
//
// Tıklama YETMİYOR: düğme DOM'da olsa bile dinleyicisi app.js açılışı bitmeden
// bağlanmamış olabilir ve o anki tıklama sessizce boşa gider (ölçüldü: dil
// paketleri app.js'ten önce yüklendiği için açılış uzadı ve bu kontrol
// "coder sohbeti seçilemedi" diye düştü — ürün sağlamdı). Bu yüzden ETKİN EKRAN
// gerçekten değişene kadar sınırlı süre denenir.
async function switchScreen(mode) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const clicked = await ev(`(() => {
      const b = [...document.querySelectorAll('#screenSwitch .ss-btn')].find((x) => x.dataset.screen === ${JSON.stringify(mode)});
      if (!b) return 0;
      b.click();
      return 1;
    })()`);
    if (clicked) {
      await sleep(300);
      const active = await ev(`(() => { const a = document.querySelector('#screenSwitch .ss-btn.active'); return a ? a.dataset.screen : ''; })()`);
      if (active === mode) return 1;
    }
    await sleep(250);
  }
  return 0;
}

try {
  const page = await findPage();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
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
  await send('Runtime.enable');
  await waitFor(`!!document.querySelector('#composer')`, { label: 'uygulama kabuğu' });

  // 1) Açılış toparlaması: B'deki canlı işaretler temizlenmeli, "kesildi" olmalı.
  await switchScreen('agent');
  await sleep(400);
  const pickedB = await clickChat('Kesilen coder');
  await sleep(600);
  pickedB ? ok('coder sohbeti seçildi') : bad('coder sohbeti seçilemedi');
  const bTail = await ev(`(() => { const el = document.querySelector('#messages'); return el ? el.textContent : ''; })()`);
  const bNote = /uygulama kapandı — yanıt burada durdu/.test(String(bTail));
  const bStaleRetry = /yeniden deneniyor/.test(String(bTail));
  bNote && !bStaleRetry
    ? ok('açılış toparlaması: bayat işaretler temizlendi, "kesildi" notu yazıldı')
    : bad('açılış toparlaması çalışmadı', JSON.stringify(String(bTail).slice(0, 160)));
  const bCont = await ev(`document.querySelector('#messages [data-continue]') ? 1 : 0`);
  bCont ? ok('kesilen coder turunda "Devam et" düğmesi var') : bad('kesilen coder turunda devam düğmesi yok');

  // 2) Coder devamı: [Devam] + kısmi iş + asıl görev görev metnine girmeli;
  //    aynı mesaj sürmeli (yeni mesaj eklenmemeli).
  const bCount = await ev(`document.querySelectorAll('#messages .msg').length`);
  await ev(`document.querySelector('#messages [data-continue]').click(), true`);
  const bDone = await waitFor(`/devam tamam/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 25000, label: 'coder devam yanıtı' }).catch(() => 0);
  const bCountAfter = await ev(`document.querySelectorAll('#messages .msg').length`);
  const bKept = await ev(`/yarıda kalan coder işi/.test(document.querySelector('#messages').textContent) ? 1 : 0`);
  const bRun = chatRuns.filter((r) => r.cont).pop();
  const bRunText = bRun ? bRun.msgs.map((m) => String(m.content || '')).join('\n') : '';
  bDone ? ok('coder "Devam et" turu tamamlandı') : bad('coder devam turu tamamlanmadı', appLog.slice(-400));
  bRun && /yarıda kalan coder işi/.test(bRunText) && /a\.txt dosyasını oku ve özetle/.test(bRunText)
    ? ok('coder devam görevi [Devam] + yapılanlar + asıl görev taşıyor')
    : bad('coder devam görevi eksik', JSON.stringify(bRunText.slice(0, 200)));
  bCountAfter === bCount && bKept
    ? ok('coder devamı aynı mesajı sürdürdü (mesaj sayısı sabit, kısmi iş yerinde)')
    : bad('coder devamı mesaj yapısını bozdu', `${bCount} → ${bCountAfter}, kısmi=${bKept}`);

  // 3) Sohbet devamı: kısmi yanıt ASİSTAN turu olarak gitmeli + [Devam] user notu.
  await switchScreen('chat');
  await sleep(400);
  await clickChat('Yarım sohbet');
  await sleep(600);
  const aCont = await ev(`document.querySelector('#messages [data-continue]') ? 1 : 0`);
  aCont ? ok('durdurulan sohbette "Devam et" düğmesi var') : bad('durdurulan sohbette devam düğmesi yok');
  const aCount = await ev(`document.querySelectorAll('#messages .msg').length`);
  await ev(`document.querySelector('#messages [data-continue]').click(), true`);
  const aDone = await waitFor(`/devam tamam/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 25000, label: 'sohbet devam yanıtı' }).catch(() => 0);
  const aCountAfter = await ev(`document.querySelectorAll('#messages .msg').length`);
  const aKept = await ev(`/kısmi metin/.test(document.querySelector('#messages').textContent) ? 1 : 0`);
  const aRun = chatRuns.filter((r) => r.cont).pop();
  aDone ? ok('sohbet "Devam et" turu tamamlandı') : bad('sohbet devam turu tamamlanmadı', appLog.slice(-400));
  const aHasNote = !!aRun && aRun.msgs.some((m) => m.role === 'user' && String(m.content || '').includes('[Devam]'));
  const aHasPartial = !!aRun && aRun.msgs.some((m) => m.role === 'assistant' && String(m.content || '').includes('kısmi metin'));
  aHasNote && aHasPartial
    ? ok('sohbet devamı [Devam] notu + kısmi yanıtı (asistan turu) gönderdi')
    : bad('sohbet devam bağlamı eksik', JSON.stringify({ aHasNote, aHasPartial }));
  aCountAfter === aCount && aKept
    ? ok('sohbet devamı aynı mesajı sürdürdü (mesaj sayısı sabit, kısmi yanıt yerinde)')
    : bad('sohbet devamı mesaj yapısını bozdu', `${aCount} → ${aCountAfter}, kısmi=${aKept}`);

  // 5) KOPAN koşu KALDIĞI YERDEN sürer (kendiliğinden yeniden bağlanma).
  // Koşu gerçekten kopar: 1. turda araç çağrısı (kısmi iş), 2. turda uç 400 +
  // "fetch failed". İstemci bunu geçici sayıp otomatik yeniden bağlanır;
  // yeniden deneme kopan denemenin işini [Devam] bağlamı olarak geri vermeli
  // ve mesaj yapısını bozmamalıdır.
  await switchScreen('agent');
  await sleep(400);
  const pickedD = await clickChat('Kopan coder');
  await sleep(500);
  pickedD ? ok('kopma: coder sohbeti seçildi') : bad('kopma: coder sohbeti seçilemedi');
  const dCount0 = await ev(`document.querySelectorAll('#messages .msg').length`);
  coder.on = true;
  await ev(`(() => {
    document.querySelector('#input').value = 'a.txt dosyasını oku ve özetle';
    document.querySelector('#btnSend').click();
    return 1;
  })()`);
  const dDone = await waitFor(`/devam tamam/.test(document.querySelector('#messages').textContent) ? 1 : 0`, { timeout: 40000, label: 'kopma sonrası yeniden bağlanma' }).catch(() => 0);
  coder.on = false;
  dDone ? ok('kopan koşu yeniden bağlanmayla tamamlandı') : bad('kopan koşu tamamlanmadı', appLog.slice(-400));
  const dCount1 = await ev(`document.querySelectorAll('#messages .msg').length`);
  const dText = await ev(`(() => { const el = document.querySelector('#messages'); return el ? el.textContent : ''; })()`);
  const dKept = /read_file|a\.txt/.test(String(dText));
  const dStale = /fetch failed|HTTP 400/.test(String(dText));
  const dCallText = (c) => (c ? c.msgs.map((m) => String(m.content || '')).join('\n') : '');
  const dFirst = coder.calls[0] || null;
  const dRetry = coder.calls.find((c) => c.n >= 3) || null;
  coder.calls.length >= 3
    ? ok('kopma: yeniden koşu istendi (uçtan 3+ istek)', String(coder.calls.length))
    : bad('kopma: yeniden koşu yok', 'istek sayısı ' + coder.calls.length);
  dFirst && !/\[Devam\]/.test(dCallText(dFirst))
    ? ok('kopma: ilk koşu taze başladı ([Devam] yok)')
    : bad('kopma: ilk koşu [Devam] taşıyor', dCallText(dFirst).slice(0, 140));
  dRetry && /\[Devam\]/.test(dCallText(dRetry)) && /Şu ana kadar yapılanlar/.test(dCallText(dRetry)) && /read_file/.test(dCallText(dRetry))
    ? ok('kopma: yeniden bağlanan koşu KALDIĞI YERDEN sürdü ([Devam] + yapılanlar + araç izi)')
    : bad('kopma: yeniden bağlanan koşu kaldığı yerden sürmedi', dCallText(dRetry).slice(0, 300));
  dRetry && /a\.txt dosyasını oku ve özetle/.test(dCallText(dRetry))
    ? ok('kopma: devam görevi asıl görevi de taşıyor')
    : bad('kopma: devam görevi asıl görevi taşımıyor');
  dCount1 === dCount0 + 2 && dKept
    ? ok('kopma: yeniden bağlanma mesaj yapısını bozmadı (yeni tur açılmadı, kısmi iş yerinde)')
    : bad('kopma: yeniden bağlanma mesaj yapısını bozdu', `${dCount0} → ${dCount1}, kısmi=${dKept}`);
  dStale ? bad('kopma: kopma hatası ekranda kaldı', 'hata satırı temizlenmedi') : ok('kopma: başarılı yeniden bağlanmadan sonra hata satırı kalmadı');

  // 4) Renderer istisnası yok
  pageErrors.length ? bad('renderer istisnası: ' + pageErrors.slice(0, 2).join(' | ')) : ok('renderer istisnası yok');
} catch (e) {
  bad('sonda çalıştırılamadı', String((e && e.message) || e));
} finally {
  try { child.kill(); } catch { /* yoksay */ }
  try { up.close(); } catch { /* yoksay */ }
}

console.log('\n=== recovery-check ===');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.n}${r.e ? '  — ' + r.e : ''}`);
const failed = results.filter((x) => !x.pass);
if (failed.length) console.log('\n--- uygulama günlüğü (son 1200) ---\n' + appLog.slice(-1200) + '\ntemp: ' + tmp);
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
