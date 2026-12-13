#!/usr/bin/env node
// Sohbet geçişi regresyon testi (yerel sağlayıcı akışı).
//
// Senaryo: Coder sohbeti A'da koşu AKARKEN sohbet B'ye geç, sonra A'ya dön.
// Beklenen:
//   - A'nın akışı geçişte ÖLMEZ (koşu tamamlanır, canlı metin yerinde kalır),
//   - B'ye geçmek A'nın "üretiliyor" rozetini düşürmez,
//   - geri dönüldüğünde canlı akışın tamamı A sohbetinde olur.
//
// Sahte uç: /v1/chat/completions yavaş bir OpenAI SSE akışı üretir (parça-i);
// coder koşusu yerel döngüyle bu uca gider. Eski sürüm web aynası (zai/chats
// pull) ve köprü uçlarını sınıyordu; ayna + köprü kaldırıldığı için senaryo
// yerel sağlayıcı akışına çevrildi.
//
// Kullanım: node tools/switch-check.mjs        (bitince çıktı: PASS/FAIL)

'use strict';

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

const CHAT_A = 'chatA';
const CHAT_B = 'chatB';
const CHUNKS = 10;

// ───────────────────────────── sahte sağlayıcı ucu ─────────────────────────

function startMockUpstream() {
  const seen = {
    runs: [], // { aborted, completed, text }
  };
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const json = (obj) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    if (url === '/v1/models' || url === '/models') {
      return json({ object: 'list', data: [{ id: 'glm-test', display_name: 'Test GLM' }] });
    }
    if (url === '/v1/chat/completions' && req.method === 'POST') {
      const run = { aborted: false, completed: false, text: '' };
      seen.runs.push(run);
      req.resume();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      let closed = false;
      // res 'close' normal bitişte de gelir: completed bayrağı ayırt eder.
      res.on('close', () => { closed = true; run.aborted = !run.completed; });
      let i = 0;
      const timer = setInterval(() => {
        if (closed) { clearInterval(timer); return; }
        if (i < CHUNKS) {
          const chunk = 'parca-' + i + ' ';
          run.text += chunk;
          res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: chunk } }] }) + '\n\n');
        } else {
          clearInterval(timer);
          run.completed = true;
          res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
          res.end('data: [DONE]\n\n');
        }
        i++;
      }, 300);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

// ───────────────────────────── Electron + CDP ─────────────────────────────

const PROVIDER_ID = 'p_switchtest';

function seedStore(userDataDir, config, chats, upUrl) {
  const dir = path.join(userDataDir, 'remona-desktop');
  fs.mkdirSync(dir, { recursive: true });
  const { __upUrl, ...cfg } = config;
  void __upUrl;
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    config: cfg,
    chats,
    projects: [],
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    providers: [{
      id: PROVIDER_ID, preset: 'custom', name: 'Test uç',
      baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
      apiKey: 'test-key', enabled: true,
      models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
    }],
  }, null, 2), 'utf8');
}

function mkChat(id, title, workspace, updatedAt) {
  return {
    id,
    title,
    mode: 'agent',
    model: PROVIDER_ID + '::glm-test',
    workspace,
    permMode: 'full',
    effort: '',
    messages: [
      { role: 'user', content: 'eski görev', ts: updatedAt - 60000 },
      { role: 'assistant', content: 'eski yanıt', ts: updatedAt - 50000, meta: { doneAt: updatedAt - 50000 } },
    ],
    createdAt: updatedAt - 120000,
    updatedAt,
  };
}

async function launch({ label, config, port }) {
  const tmp = mkdtemp('remona-switch-check-');
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const workspace = path.join(tmp, 'ws');
  fs.mkdirSync(workspace, { recursive: true });
  const now = Date.now();
  seedStore(userDataDir, { ...config, workspace }, [
    mkChat(CHAT_A, 'A — koşan', workspace, now),
    mkChat(CHAT_B, 'B — diğer', workspace, now - 1000),
  ], config.__upUrl);

  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' },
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
      if (!page) page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
    } catch { /* henüz açılmadı */ }
    if (!page) await sleep(150);
  }
  if (!page) throw new Error(label + ': CDP sayfası açılmadı');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error(label + ': CDP websocket yok')), { once: true });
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
  const close = () => {
    try { ws.close(); } catch { /* yoksay */ }
    try { child.kill(); } catch { /* yoksay */ }
  };
  return { ev, waitFor, close, appLog: () => appLog, pageErrors };
}

// ───────────────────────────── senaryo ─────────────────────────────

async function scenarioSwitch() {
  const mock = await startMockUpstream();
  let app = null;
  try {
    app = await launch({
      label: 'switch',
      port: 9451,
      config: { __upUrl: mock.url, defaultModel: PROVIDER_ID + '::glm-test' },
    });

    const ready = await app.waitFor(`(() => {
      const inp = document.querySelector('#input');
      const composer = document.querySelector('#composer');
      return inp && composer && !composer.hidden ? 1 : 0;
    })()`, { timeout: 30000 });
    if (!ready) { bad('uygulama hazır olmadı', app.appLog().slice(-600)); return; }

    // Açılışta A seçili olmalı (en yeni coder sohbeti).
    const activeId = await app.ev(`(() => { const a = document.querySelector('.chat-item.active'); return a ? a.dataset.id : ''; })()`);
    if (activeId !== CHAT_A) { bad('beklenen aktif sohbet ' + CHAT_A + ', gelen: ' + activeId); return; }

    // Koşuyu başlat.
    await app.ev(`(() => {
      const inp = document.querySelector('#input');
      inp.value = 'test gorevi';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#btnSend').click();
      return 1;
    })()`);

    // mock tarafından gözle: istek geldi mi?
    const runStartDeadline = Date.now() + 15000;
    while (Date.now() < runStartDeadline && !mock.seen.runs.length) await sleep(200);
    if (!mock.seen.runs.length) { bad('koşu isteği sağlayıcı ucuna hiç ulaşmadı', app.appLog().slice(-600)); return; }
    ok('koşu başladı (/v1/chat/completions)');

    // İlk parça ekrana geldi mi?
    const firstChunk = await app.waitFor(`(() => { const m = document.querySelector('#messages'); return m && /parca-0/.test(m.innerText) ? 1 : 0; })()`, { timeout: 10000 });
    firstChunk ? ok('canlı metin ekranda (parca-0)') : bad('canlı metin görünmedi');

    // B sohbetine geç.
    await app.ev(`(() => {
      const items = [...document.querySelectorAll('.chat-item')];
      const b = items.find((x) => x.dataset.id === '${CHAT_B}');
      if (b) b.click();
      return b ? 1 : 0;
    })()`);
    await sleep(1200);
    const onB = await app.ev(`(() => { const a = document.querySelector('.chat-item.active'); return a ? a.dataset.id : ''; })()`);
    onB === CHAT_B ? ok('B sohbetine geçildi') : bad('geçiş olmadı, aktif: ' + onB);

    // Geçişten sonra A'nın akışı hâlâ canlı mı?
    const stillStreaming = await app.ev(`(() => {
      const item = [...document.querySelectorAll('.chat-item')].find((x) => x.dataset.id === '${CHAT_A}');
      return item && item.querySelector('.ci-state .spinner') ? 1 : 0;
    })()`);
    stillStreaming ? ok('A kenar çubuğunda "üretiliyor" rozeti duruyor') : bad('A rozeti geçişte düştü');

    // A'ya geri dön: koşu SÜRERKEN içerik korunmalı.
    await app.ev(`(() => {
      const items = [...document.querySelectorAll('.chat-item')];
      const a = items.find((x) => x.dataset.id === '${CHAT_A}');
      if (a) a.click();
      return 1;
    })()`);
    await sleep(900);

    const runStillAlive = !mock.seen.runs[0].completed && !mock.seen.runs[0].aborted;
    if (!runStillAlive) {
      bad('koşu beklenenden erken bitti — geçiş ölçümü yapılamadı');
    } else {
      const keptLive = await app.waitFor(`(() => { const m = document.querySelector('#messages'); return m && /parca-[0-9]/.test(m.innerText) ? 1 : 0; })()`, { timeout: 3000 });
      keptLive ? ok('geri dönünce canlı akış içeriği yerinde') : bad('canlı akış metni geçişte kayboldu');
    }

    // Koşu geçişe rağmen TAMAMLANMALI.
    const runEndDeadline = Date.now() + 20000;
    while (Date.now() < runEndDeadline && !mock.seen.runs[0].completed && !mock.seen.runs[0].aborted) await sleep(300);
    if (mock.seen.runs[0].aborted) {
      bad('koşu geçişte ÖLDÜ (istemci isteği kesti)');
    } else if (mock.seen.runs[0].completed) {
      ok('koşu geçişe rağmen tamamlandı (' + CHUNKS + ' parça)');
    } else {
      bad('koşu ne tamamlandı ne kesildi (asılı)');
    }

    // Son parçalar ekranda mı? (canlı içerik korunmuş olmalı)
    const lastChunk = await app.waitFor(`(() => { const m = document.querySelector('#messages'); return m && /parca-9/.test(m.innerText) ? 1 : 0; })()`, { timeout: 8000 });
    lastChunk ? ok('canlı akışın tamamı A sohbetinde') : bad('canlı akış içeriği A\'da eksik/ezilmiş');

    const finalActive = await app.ev(`(() => { const a = document.querySelector('.chat-item.active'); return a ? a.dataset.id : ''; })()`);
    finalActive === CHAT_A ? ok('A hâlâ aktif sohbet') : bad('aktif sohbet beklenmedik: ' + finalActive);

    app.pageErrors.length ? bad('renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('renderer istisnası yok');
  } catch (e) {
    bad('senaryo çalıştırılamadı', String((e && e.message) || e));
  } finally {
    if (app) app.close();
    mock.server.close();
  }
}

// ───────────────────────────── koşum + rapor ─────────────────────────────

await scenarioSwitch();

console.log('\n=== switch-check ===');
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
}
const failed = results.filter((x) => !x.pass);
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
