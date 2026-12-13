#!/usr/bin/env node
// agentload-check.mjs — ÇOK AJAN KOŞARKEN ARAYÜZ DAYANIKLILIĞI.
//
//   node tools/agentload-check.mjs
//
// Neden: kullanıcı "çok fazla ajan çalışırken kapanıyor, tıklanmıyor" diyor.
// Koşu sürerken renderChat HER karede çalışır (akış olayı → scheduleRender →
// renderChat → updateSendButton). Bu karelerden biri (a) açık bir menüyü
// kapatırsa ya da (b) bir şeridin DOM'unu yeniden kurarsa kullanıcı o arayüzü
// kullanamaz: "tıklıyorum, kapanıyor / olmuyor". Tarayıcı click'i yalnız bas
// (mousedown) ile bırak (mouseup) AYNI düğümde olduğunda üretir — düğüm her
// karede yenilenirse click hiç doğmaz.
//
// Bu betik gerçek uygulamayı (Electron) sahte bir ajan ucuyla açar, N koşuyu
// AYNI ANDA canlı tutar ve etkileşimleri GERÇEK fare olaylarıyla (CDP Input)
// dener. Ölçülenler:
//   A) koşu sürerken izin modu menüsü açık kalır mı
//   B) koşu sürerken efor menüsü açık kalır mı
//   C) koşu sürerken kenar çubuğu satırı seçilebilir mi
//   D) koşu sürerken proje "Daha fazla göster" çalışır mı
//   E) koşu sürerken KUYRUK ŞERİDİ düğmeleri gerçek tıklamayla çalışır mı
//   F) koşu sürerken ana iş parçacığı ne kadar kilitleniyor (zamanlayıcı sapması)
//   G) uygulama canlı kaldı mı (renderer istisnası / yanıtsız arayüz yok)
//
// Ayarlar: AGENTLOAD_N (eşzamanlı koşu, varsayılan 6), AGENTLOAD_CDP_PORT
// (varsayılan 9366), AGENTLOAD_SHOTS=1 (artifacts/agentload-*.png).
// Süre: ~3-4 dakika (Electron açılışı + 6 koşunun kurulması + etkileşim
// testleri). Daha hızlı bir tur için `AGENTLOAD_N=3`.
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

const CDP_PORT = Number(process.env.AGENTLOAD_CDP_PORT || 9366);
const AGENTS = Math.max(1, Math.min(12, Number(process.env.AGENTLOAD_N) || 6));
const tmp = mkdtemp('remona-agentload-');
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'a.txt'), 'merhaba\n', 'utf8');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────── sahte ajan ucu ─────────────────────────────
//
// /v1/agent/run: görev metni SUSTREAM içeriyorsa koşu UZUN akar (ölçüm boyunca
// canlı kalır) ve metin parçaları + araç çağrıları dönüşümlü gelir; yani
// zaman çizelgesi her karede değişir (yükün kaynağı). /v1/agent/steer
// eşlenmez (404) → koşu sürerken yazılan mesaj KUYRUĞA düşer.

let openRuns = 0;

// Koşu kayıtları: kaç istek geldi, kaçı erken kapandı (istemci iptali mi?).
const runs = [];

const up = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const json = (obj) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  if (url === '/v1/models' || url === '/models') {
    return json({ object: 'list', data: [{ id: 'glm-test', display_name: 'Test GLM' }] });
  }
  if (url === '/v1/agent/run' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* düz metin gövde */ }
      const task = String((body && body.task) || '');
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      const frame = (name, data) => {
        try { res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* istemci gitti */ }
      };

      if (!/SUSTREAM/.test(task)) {
        // Alt ajan devri: ana ajan görevi bölüyor → istemci `subagents`
        // olayıyla alt ajanları doğurur, her biri SUSTREAM göreviyle AKAR.
        if (/SUBPARENT/.test(task)) {
          // Devir koşusu da "uçta görüldü" sayılmalı: `startRun` doğrulaması
          // `runs` defterine bakar. Bu blok erken dönüyordu ve kayıt hiç
          // düşmüyordu → kapı "SUBPARENT uca ulaşmadı" diyordu (oySA koşu
          // gerçekten gönderilmiş, sohbet'te iki tur görünüyordu).
          runs.push({ task: task.replace(/\s+/g, ' ').slice(0, 48), full: task, t0: Date.now(), ended: true, endedAt: Date.now(), ms: 60 });
          frame('reasoning', { text: 'görev bağımsız parçalara ayrılıyor', request_id: 'r1' });
          frame('assistant_text', { text: 'Görevi alt ajanlara bölüyorum.\n', request_id: 'r1' });
          frame('done', { reason: 'subagents', final_text: 'Görevi alt ajanlara bölüyorum.', steps: 1, tool_calls: 0, duration_ms: 60, request_id: 'r1' });
          frame('subagents', {
            tasks: [
              { title: 'Alt A', task: 'SUSTREAM alt görev 1', mode: 'build' },
              { title: 'Alt B', task: 'SUSTREAM alt görev 2', mode: 'build' },
              { title: 'Alt C', task: 'SUSTREAM alt görev 3', mode: 'build' },
            ],
            request_id: 'r1',
          });
          res.end();
          return;
        }
        frame('assistant_text', { text: 'kısa yanıt', request_id: 'r0' });
        frame('done', { reason: 'completed', final_text: 'kısa yanıt', steps: 1, tool_calls: 0, duration_ms: 40, request_id: 'r0' });
        res.end();
        return;
      }

      openRuns++;
      // rec.task: günlük/teşhis için KISA etiket; rec.full: eşleştirme için
      // görevin TAMAMI (görev metninin başında hatırlatma notu olabiliyor —
      // kırpılmış metinle aramak "gönderildi" doğrulamasını yanıltıyordu).
      const rec = { task: task.replace(/\s+/g, ' ').slice(0, 48), full: task, t0: Date.now(), ended: false, endedAt: 0, ms: 0 };
      runs.push(rec);
      // Devir koşusu: yük görevlerinden biri görevi alt ajanlara böler. Böylece
      // kart testi, ayrı bir gönderim turuna (ve meşguliyet kapısına) bağlı olmaz.
      const isParent = (/SUBPARENT/i.test(task) || (/alt ajan kullan/i.test(task) && /Yük görevi 1\b/.test(task)));
      let n = 0;
      const timer = setInterval(() => {
        n++;
        frame('assistant_text', { text: `adım ${n} dökümü\n`, request_id: 'r' + n });
        if (n % 4 === 0) {
          const id = 'tc' + n;
          frame('tool_call', { id, index: n, name: 'read', arguments: JSON.stringify({ file: 'a.txt' }) });
          frame('tool_result', { id, name: 'read', display: 'read · a.txt', output: 'merhaba\n', is_error: false });
        }
        if (isParent && n === 12) {   // ~1,4 sn sonra: model görevi böldü
          frame('reasoning', { text: 'görev bağımsız parçalara ayrılıyor', request_id: 'rs' });
          frame('assistant_text', { text: 'Görevi alt ajanlara bölüyorum.\n', request_id: 'rs' });
          frame('done', { reason: 'subagents', final_text: 'Görevi alt ajanlara bölüyorum.', steps: 1, tool_calls: 0, duration_ms: 90, request_id: 'rs' });
          frame('subagents', {
            tasks: [
              { title: 'Alt A', task: 'SUSTREAM alt görev 1', mode: 'build' },
              { title: 'Alt B', task: 'SUSTREAM alt görev 2', mode: 'build' },
              { title: 'Alt C', task: 'SUSTREAM alt görev 3', mode: 'build' },
            ],
            request_id: 'rs',
          });
          clearInterval(timer);
          try { res.end(); } catch { /* yoksay */ }
        }
      }, 120);
      const stop = () => {
        clearInterval(timer);
        if (rec.ended) return;      // close iki kez gelebilir: sayaç bir kez düşer
        rec.ended = true; rec.endedAt = Date.now(); rec.ms = rec.endedAt - rec.t0;
        // Kopma nedeni: yanıt tamamlanmadıysa İSTEMCİ bağlantıyı kesmiştir
        // (uygulama koşuyu durdurdu/iptal etti). Bu ayrım "koşular neden bitti"
        // sorusunu ölçülebilir kılar.
        rec.clientGone = !res.writableEnded;
        openRuns = Math.max(0, openRuns - 1);
      };
      res.on('close', stop);
      res.on('error', stop);
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const upUrl = `http://127.0.0.1:${up.address().port}`;

// ───────────────────────────── store tohumu ─────────────────────────────

const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const PROVIDER_ID = 'p_loadtest1';
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  providers: [{
    id: PROVIDER_ID, preset: 'custom', name: 'Test ajan ucu',
    baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'test-key', enabled: true, agent: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
}, null, 2), 'utf8');

// Bir proje + N görev: hepsi aynı projede (proje grubu + "Daha fazla göster").
// Ek olarak bir "alt ajan" sohbeti: ana ajan görevi bölünce (subagents olayı)
// alt ajanlar doğar ve kartları ana sohbetin mesajına çizilir.
const PROJECT_ID = 'pl_load1';
const chats = [];
for (let i = 1; i <= AGENTS; i++) {
  chats.push({
    id: 'cload' + i,
    title: 'Yük görevi ' + i,
    mode: 'agent',
    projectId: PROJECT_ID,
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now() - i * 1000,
  });
}
chats.push({
  id: 'csub1',
  title: 'Alt ajan ana görevi',
  mode: 'agent',
  projectId: PROJECT_ID,
  messages: [],
  createdAt: Date.now(),
  updatedAt: Date.now() - (AGENTS + 1) * 1000,
});
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1,
  savedAt: Date.now(),
  config: {
    defaultModel: PROVIDER_ID + '::glm-test',
    workspace: workspaceDir,
    permMode: 'full',
    activeScreen: 'agent',
    subagents: { auto: false, max: 4 },
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats,
  projects: [{ id: PROJECT_ID, name: 'Yük Projesi', path: workspaceDir, collapsed: false }],
}, null, 2), 'utf8');

// ───────────────────────────── Electron + CDP ─────────────────────────────

const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
child.stdout.on('data', (d) => { appLog += String(d); });
child.stderr.on('data', (d) => { appLog += String(d); });

async function findPage() {
  const deadline = Date.now() + 90000;
  let seen = [];
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      seen = list.map((t) => t.type + ':' + String(t.url || '').slice(0, 60));
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'))
        || list.find((t) => t.type === 'page');
      if (page) return page;
    } catch { /* henüz açılmadı */ }
    await sleep(700);
  }
  throw new Error('CDP sayfası açılmadı (90 sn) — hedefler: ' + seen.join(' | '));
}

let ws = null;
let msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
    }, 60000);
  });
}

// Yük altında evaluate gecikebilir: bu ürün hatası DEĞİL, yeniden denenir.
async function ev(expr, { tries = 3 } = {}) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) last = new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
      else return r.result && r.result.value;
    } catch (e) { last = e; }
    await sleep(600);
  }
  throw last;
}

// Gerçek fare tıklaması: hit-test'ten geçer (kullanıcının yaptığı şey bu).
// Programatik .click() kapanan/tıklanmayan arayüzü MASKELER.
async function clickAt(selector, { settle = 0 } = {}) {
  const box = await ev(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el || el.hidden) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
    const top = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, hit: top && top.closest(${JSON.stringify(selector)}) ? 1 : 0 };
  })()`);
  if (!box) {
    const diag = await ev(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return 'seçici hiç eşleşmiyor';
      const r = el.getBoundingClientRect();
      const chain = [];
      let n = el;
      for (let i = 0; i < 6 && n; i++, n = n.parentElement) {
        const cs = getComputedStyle(n);
        chain.push((n.className || n.tagName) + '[' + Math.round(n.getBoundingClientRect().height) + 'px ' + cs.display + '/' + cs.visibility + ']');
      }
      return 'boyut ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' · zincir: ' + chain.join(' < ');
    })()`).catch(() => '');
    return { ok: false, why: 'eleman yok/görünmez' + (diag ? ' — ' + diag : '') };
  }
  if (!box.hit) {
    // ÜSTTEKİ elemanı adıyla bildir: "örtülü" tek başına hangi katmanın
    // engellediğini söylemiyor (üstte başka bir panel/şerit mi, hedefin kendi
    // çocuğu mu?). Konum karşılaştırması da taşma/yer değiştirme ayrımını verir.
    const diag = await ev(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return '';
      const r = el.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
      const top = document.elementFromPoint(cx, cy);
      if (!top) return 'noktada eleman yok (' + cx + ',' + cy + ')';
      const name = (n) => (n.id ? '#' + n.id : '') +
        (n.className && typeof n.className === 'string' && n.className.trim() ? '.' + n.className.trim().split(/\s+/).join('.') : '') || n.tagName;
      const chain = [];
      for (let n = top, i = 0; i < 4 && n; i++, n = n.parentElement) chain.push(name(n));
      const tr = top.getBoundingClientRect();
      return 'üstteki: ' + chain.join(' < ') + ' · üst konum ' + Math.round(tr.left) + ',' + Math.round(tr.top)
        + ' ' + Math.round(tr.width) + 'x' + Math.round(tr.height)
        + ' · hedef konum ' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
    })()`).catch(() => '');
    return { ok: false, why: 'merkezde başka eleman var (örtülü)' + (diag ? ' — ' + diag : '') };
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, buttons: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount: 1 });
  if (settle) await sleep(settle);
  return { ok: true };
}

async function shot(name) {
  if (!process.env.AGENTLOAD_SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const dir = path.join(appDir, 'artifacts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'agentload-' + name + '.png'), Buffer.from(r.data, 'base64'));
}

const pageErrors = [];

// ───────────────────────────── koşu ─────────────────────────────

try {
  const page = await findPage();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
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
  // Pencereyi öne al: örtülü pencerede Chromium kare üretmez ve kare ölçümü
  // anlamını yitirir (gerçek kullanıcı da pencereyi görürken kullanır).
  try { await send('Page.bringToFront'); } catch { /* pencere yoksa yoksay */ }

  const waitFor = async (expr, timeout = 25000, label = expr) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      let v = null;
      try { v = await ev(expr, { tries: 1 }); } catch { /* yük altında gecikme */ }
      if (v) return v;
      if (Date.now() > deadline) throw new Error('bekleme zaman aşımı: ' + label);
      await sleep(300);
    }
  };

  await waitFor(`!!document.querySelector('#composer')`, 30000, 'uygulama kabuğu');
  // Sağlayıcı bağlı: çevrimdışı bandı gizli.
  await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); return b && b.hidden ? 1 : 0; })()`, 25000, 'sağlayıcı bağlı');

  // Ölçüm sondaları: kare aralığı + zamanlayıcı gecikmesi (ana iş parçacığı ne
  // kadar kilitleniyor). Yük başlamadan kurulur.
  await ev(`(() => {
    const T0 = performance.now();
    window.__alLoad = { t: T0, t0: T0, max: 0, n: 0, sum: 0, long: [], phase: 'kurulum' };
    window.__alPhase = (p) => { window.__alLoad.phase = p; };
    (function frame() {
      const t = performance.now();
      const d = t - window.__alLoad.t;
      window.__alLoad.t = t; window.__alLoad.n++; window.__alLoad.sum += d;
      if (d > window.__alLoad.max) window.__alLoad.max = d;
      // 200 ms'yi aşan kareler AYRI kaydedilir: "hangi aşamada takıldı" sorusu
      // bu kayıttan yanıtlanır (kurulum mu, akış mı, test etkileşimi mi).
      if (d > 200 && window.__alLoad.long.length < 40) {
        window.__alLoad.long.push({ ms: Math.round(d), ph: window.__alLoad.phase, at: Math.round(t - window.__alLoad.t0) });
      }
      requestAnimationFrame(frame);
    })();
    window.__alTimer = { last: T0, max: 0, ticks: 0 };
    (function tick() {
      const t = performance.now();
      const d = t - window.__alTimer.last;
      window.__alTimer.last = t; window.__alTimer.ticks++;
      if (d > window.__alTimer.max) window.__alTimer.max = d;
      setTimeout(tick, 50);
    })();
    // Uzun görev gözlemcisi: ana iş parçacığının GERÇEKTEN kilitlendiği
    // aralıklar (tarayıcının kendi ölçümü). setTimeout sapması ölçüm gürültüsü
    // taşıyor (arka planda zamanlayıcı kısıtlaması); karar buradan verilir.
    window.__alLong = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (window.__alLong.length < 60) window.__alLong.push({ ms: Math.round(e.duration), ph: window.__alLoad.phase });
        }
      }).observe({ entryTypes: ['longtask'] });
    } catch { /* desteklenmiyorsa kare ölçümü kalır */ }
    return 1;
  })()`);

  const phase = (p) => ev(`window.__alPhase ? (window.__alPhase(${JSON.stringify(p)}), 1) : 0`);

  // N koşuyu başlat (her biri kendi sohbetinde AKAR).
  // DİKKAT: (1) proje katlaması ilk 5 görevi gösterir — 6. satır ancak liste
  // açılınca DOM'a girer; (2) bir sohbet meşgulken (ör. proje hatırlatma notu
  // otomatik bir koşu başlatmışsa) gönderim reddedilir. Bu yüzden: listeyi aç,
  // satır boşalana kadar bekle, gönder, koşunun gerçekten açıldığını doğrula.
  await ev(`(() => {
    const b = document.querySelector('.proj-more');
    if (b && /Daha fazla/.test(b.textContent)) b.click();
    return 1;
  })()`);
  await sleep(400);

  const rowState = (id) => ev(`(() => {
    const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => x.dataset.id === ${JSON.stringify(id)});
    if (!it) return 'yok';
    const st = it.querySelector('.ci-state');
    return st ? (/spinner/.test(st.innerHTML) ? 'akis' : 'rozet') : 'bos';
  })()`);

  // Sohbet SEÇİLİNCE uygulama proje hatırlatma notuyla otomatik bir koşu
  // başlatabiliyor; o sırada gönderim reddedilir (sohbet meşgul). Bu yüzden:
  // seç → otomatik koşu bitene kadar bekle → gönder → SUNUCUDA doğrula
  // (marker = uçta görülmesi beklenen görev metni parçası).
  const sentTo = (marker) => runs.filter((r) => String(r.full || r.task).includes(marker)).length;
  const startRun = async (c, text, marker) => {
    const task = text || ('SUSTREAM görev ' + c.title);
    // İşaret VARSAYILAN OLARAK GÖNDERİLEN METNİN KENDİSİDİR: eskiden
    // 'Yük görevi ' + başlık aranıyordu ama gönderilen metin 'SUSTREAM görev
    // ...' olduğu için doğrulama hiç tutmuyor ve teşhis "gönderim 0/6" diye
    // yanıltıyordu (koşular gerçekte açılmıştı).
    const mark = marker || task;
    await ev(`(() => {
      const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => x.dataset.id === ${JSON.stringify(c.id)});
      if (it) it.click();
      return !!it;
    })()`);
    for (let i = 0; i < 24; i++) {
      if (await rowState(c.id).catch(() => 'yok') === 'bos') break;
      await sleep(500);
    }
    // TEŞHİS: seçimden hemen sonra besteci meşgul mü? (otomatik koşu şüphesi)
    if (process.env.REMONA_DBG_LOAD) {
      const s0 = await ev(`(() => JSON.stringify({t:0, stop:!!(document.querySelector('#btnSend')||{classList:{contains:()=>false}}).classList.contains('stop'), active:(document.querySelector('.chat-item.active')||{dataset:{}}).dataset.id}))()`);
      await sleep(2000);
      const s1 = await ev(`(() => JSON.stringify({t:2, stop:!!(document.querySelector('#btnSend')||{classList:{contains:()=>false}}).classList.contains('stop'), active:(document.querySelector('.chat-item.active')||{dataset:{}}).dataset.id}))()`);
      console.log('DBG select(' + c.id + ') ' + s0 + ' → ' + s1);
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      await ev(`(() => {
        const inp = document.querySelector('#input');
        inp.value = ${JSON.stringify(task)};
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#btnSend').click();
        return 1;
      })()`);
      for (let i = 0; i < 10; i++) {
        if (sentTo(mark)) return true;
        await sleep(400);
      }
      await sleep(800); // meşguliyet geçsin, yeniden dene
    }
    // Teşhis: gönderim neden düşmedi? (aktif sohbet, düğme durumu, kuyruk)
    try {
      const dbg = await ev(`(() => JSON.stringify({
        active: (document.querySelector('.chat-item.active')||{}).dataset ? document.querySelector('.chat-item.active').dataset.id : '',
        btnTitle: (document.querySelector('#btnSend')||{}).title || '',
        btnStop: !!(document.querySelector('#btnSend')||{classList:{contains:()=>false}}).classList.contains('stop'),
        input: String((document.querySelector('#input')||{}).value||'').slice(0, 40),
        queue: document.querySelectorAll('#queueStrip .queue-item').length,
        runs: document.querySelectorAll('.chat-item.streaming, .chat-item[data-state="run"]').length,
        tail: String((document.querySelector('#messages')||{}).innerText||'').replace(/\s+/g,' ').slice(-240),
      }))()`);
      console.log('DBG startRun(' + c.id + ') → ' + dbg);
    } catch { /* yoksay */ }
    return false;
  };
  const started = [];
  for (const c of chats.filter((x) => x.id !== 'csub1')) {
    // İlk görev alt ajan devrini de tetikler (kart testi bu koşuya bağlanır).
    const txt = c.id === 'cload1'
      ? 'SUSTREAM görev Yük görevi 1 alt ajan kullan: görevi üç parçaya böl'
      : null;
    started.push(await startRun(c, txt));
  }
  await phase('yuk-kuruluyor');

  // Kaç sohbet canlı? Yükün gerçekten N eşzamanlı koşu olduğunu gösteren kanıt.
  const liveCount = () => ev(`(() => {
    const items = [...document.querySelectorAll('#chatList .chat-item')];
    const live = items.filter((x) => x.querySelector('.ci-state .spinner')).map((x) => x.dataset.id);
    const all = items.map((x) => {
      const st = x.querySelector('.ci-state');
      return x.dataset.id + (st ? (/spinner/.test(st.innerHTML) ? '*' : (st.classList.contains('err') ? '!' : '?')) : '');
    }).join(' ');
    return { live: live.length, ids: live.join(','), items: items.length, all };
  })()`);
  const minLive = Math.max(3, AGENTS - 1);
  const liveRunsCount = () => runs.filter((r) => !r.ended && /SUSTREAM/.test(String(r.full || ''))).length;
  // Boş sohbetlere yeniden gönderir — ama "boş" kararı SUNUCU gerçeğinden
  // verilir (kenar çubuğu rozeti gecikir; ona bakmak zaten koşan bir sohbete
  // ikinci görev gönderip kuyruk/koşu çalkantısı yaratıyordu: ölçüm penceresinde
  // açık koşu 6'dan 3'e düşüyordu). Düz yük görevi yeterli: devir koşusu
  // (cload1) ayrıca E2'de SUBPARENT ile tetiklenir.
  const openRunOf = (title) => runs.some((r) => !r.ended && /SUSTREAM/.test(String(r.full || ''))
    && String(r.full || '').includes('görev ' + title));
  const kickIdle = async () => {
    for (const c of chats.filter((x) => x.id !== 'csub1')) {
      if (openRunOf(c.title)) continue;   // bu sohbetin koşusu AÇIK: dokunma
      await startRun(c);
    }
  };
  // Yük kurulumu TEK anlık ölçümle karara bağlanmaz: kurulum anında koşular
  // henüz açılmamış ya da bir gönderim meşguliyet kapısına takılmış olabilir —
  // bu yüzden eski kod yanlış kırmızı veriyordu. Boş sohbetlere yeniden
  // gönderilir ve AÇIK koşu sayısı sınırlı süre yoklanır.
  let live = await liveCount();
  if (!live || live.live < AGENTS) await kickIdle();
  let settle = 0;
  while (liveRunsCount() < minLive && settle < 12) {
    await sleep(1200);
    live = await liveCount();
    if (liveRunsCount() >= minLive) break;
    await kickIdle();
    settle++;
  }
  const early = runs.filter((r) => r.ended && !/SUSTREAM/.test(String(r.full || '')));
  const liveRuns = runs.filter((r) => !r.ended && /SUSTREAM/.test(String(r.full || ''))).length;
  const runSum = `istek ${runs.length} · canlı yük koşusu ${liveRuns} · kapanan ${early.length}`
    + (early.length ? ' (ilk: ' + early.slice(0, 3).map((r) => r.task + ' ' + r.ms + 'ms').join(', ') + ')' : '');
  // KARAR sunucu tarafından verilir: kaç SUSTREAM koşusu AÇIK? Kenar çubuğu
  // sayacı yanıltıcıdır (koşu bitince/başka sohbete geçince rozet değişir ve
  // uygulama kendi sentez/hatırlatma turlarını da başlatır).
  liveRuns >= minLive
    ? ok(`eşzamanlı yük kuruldu: ${liveRuns} koşu akıyor`,
      `kenar çubuğu: ${live.all} · ${runSum}`)
    : bad('eşzamanlı koşu yükü kurulamadı',
      `kenar çubuğu: ${live && live.all} · ${runSum} · gönderim: ${started.filter(Boolean).length}/${AGENTS}`);
  await sleep(1500); // yük otursun (her karede N koşu olayı)

  // Ölçüm penceresi boyunca AÇIK koşu sayısı izlenir (500 ms). Pencerenin
  // SONUNDAKİ tek anlık sayım yanıltıcıydı: test kendi içinde bir alt ajan
  // DURDURUR ve devir koşuları tasarım gereği ~1,5 sn'de biter — bu yüzden
  // sonunda 2 koşu kalması "yük düştü" anlamına gelmez. Hüküm pencerenin
  // TEPESİNE dayanır; alt sınır bilgi olarak raporlanır.
  const loadTrack = { min: Infinity, peak: 0 };
  const loadTimer = setInterval(() => {
    const n = liveRunsCount();
    if (n < loadTrack.min) loadTrack.min = n;
    if (n > loadTrack.peak) loadTrack.peak = n;
  }, 500);

  // Ölçüm penceresi buradan başlar: kurulum telaşı (ilk tam çizimler) SAYILMAZ.
  // Ölçülen şey "koşular AKARKEN arayüz akıcı mı" sorusudur.
  await ev(`(() => {
    window.__alLoad.max = 0; window.__alLoad.sum = 0; window.__alLoad.n = 0; window.__alLoad.long = [];
    window.__alTimer.max = 0;
    window.__alLong = [];
    return 1;
  })()`);
  await phase('akis-suruyor');

  await shot('01-yuk-altinda');

  // A) İzin modu menüsü: gerçek tıklama, sonra bekle ve AÇIK mı bak.
  await phase('A-menuler');
  // Kapanıyorsa kullanıcı bu menüyü koşu sürerken hiç kullanamaz.
  const permClick = await clickAt('#btnPerm', { settle: 250 });
  const permOpen = permClick.ok
    ? await ev(`(() => { const m = document.querySelector('#permMenu'); return m && !m.hidden ? 1 : 0; })()`)
    : 0;
  await sleep(350);
  const permOpenLate = await ev(`(() => { const m = document.querySelector('#permMenu'); return m && !m.hidden ? 1 : 0; })()`);
  permClick.ok && permOpen && permOpenLate
    ? ok('koşu sürerken izin menüsü açık kalıyor')
    : bad('koşu sürerken izin menüsü kapanıyor/açılmıyor',
      `tıklama: ${permClick.ok ? 'ok' : permClick.why} · hemen: ${permOpen ? 'açık' : 'kapalı'} · 600ms sonra: ${permOpenLate ? 'açık' : 'kapalı'}`);
  await shot('02-perm-menu');
  await ev(`(() => { document.body.click(); return 1; })()`);
  await sleep(250);

  // B) MODEL MENÜSÜ (kullanıcı şikâyeti: "ajan çalışırken model seçme ekranı
  // açılıp kapanıyor"). Akış karesi listeyi yeniden kurarsa menü açılıp
  // kapanır ve tıklama hedefi kaybolur. Ölçülen: menü AÇIK kalıyor mu, liste
  // satırları duruyor mu ve bir satır gerçek tıklamayla seçilebiliyor mu.
  const mClick = await clickAt('#btnRunCfg', { settle: 300 });
  const mOpen = mClick.ok
    ? await ev(`(() => { const m = document.querySelector('#runCfgMenu'); return m && !m.hidden ? 1 : 0; })()`)
    : 0;
  await sleep(600);   // akış kareleri bu sürede menüyü yeniden kurmaya çalışır
  const mLate = await ev(`(() => {
    const m = document.querySelector('#runCfgMenu');
    const rows = m ? m.querySelectorAll('.rc-model, .rc-prov').length : 0;
    return { open: m && !m.hidden ? 1 : 0, rows };
  })()`);
  const mRow = await clickAt('#runCfgMenu .rc-prov, #runCfgMenu .rc-model', { settle: 400 });
  const mStill = await ev(`(() => { const m = document.querySelector('#runCfgMenu'); return m && !m.hidden ? 1 : 0; })()`);
  mClick.ok && mOpen && mLate && mLate.open && mLate.rows > 0
    ? ok('koşu sürerken model menüsü açık kalıyor', `${mLate.rows} satır · satır tıklaması: ${mRow.ok ? 'ok' : mRow.why} · sonrasında: ${mStill ? 'açık' : 'kapandı'}`)
    : bad('koşu sürerken model menüsü kapanıyor/açılmıyor (kullanıcı şikâyeti)',
      `tıklama: ${mClick.ok ? 'ok' : mClick.why} · hemen: ${mOpen ? 'açık' : 'kapalı'} · 600ms sonra: ${mLate ? (mLate.open ? 'açık' : 'kapalı') : 'yok'} · satır: ${mLate && mLate.rows}`);
  await shot('02b-model-menu');
  await ev(`(() => { document.body.click(); return 1; })()`);
  await sleep(250);

  // B2) ÜST ÇUBUK MENÜSÜ + AYARLAR EKRANI — kullanıcı "sadece model seçme
  // ekranı değil, herhangi bir ekran açılıp kapanıyor" dedi. Koşu sürerken
  // açılan diğer yüzeyler de akış karelerine dayanmalı (açık kalmalı, gerçek
  // tıklamayla kapanabilmeli).
  await phase('B3-diger-ekranlar');
  const hClick = await clickAt('#btnHeaderMenu', { settle: 250 });
  await sleep(1200);   // akış kareleri bu sürede menüyü yeniden kurmaya çalışır
  const hOpen = await ev(`(() => { const m = document.querySelector('#headerMenu'); return m && !m.hidden ? 1 : 0; })()`);
  await ev(`(() => { document.body.click(); return 1; })()`);
  await sleep(200);
  hClick.ok && hOpen
    ? ok('koşu sürerken üst çubuk menüsü açık kalıyor')
    : bad('üst çubuk menüsü koşu sırasında kapanıyor/açılmıyor',
      `tıklama: ${hClick.ok ? 'ok' : hClick.why} · 1,2 sn sonra: ${hOpen ? 'açık' : 'kapalı'}`);
  const sClick = await clickAt('#btnSettings', { settle: 500 });
  await sleep(1200);
  const sOpen = await ev(`(() => { const s = document.querySelector('#settingsScreen'); return s && !s.classList.contains('hidden') ? 1 : 0; })()`);
  const sBack = await clickAt('#btnSettingsBack', { settle: 400 });
  let sClosed = await ev(`(() => { const s = document.querySelector('#settingsScreen'); return s && s.classList.contains('hidden') ? 1 : 0; })()`);
  if (!sClosed) {
    // Güvenlik ağı: kapanmadıysa sonraki fazlar (kenar çubuğu) için Escape.
    await ev(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 1; })()`);
    await sleep(300);
    sClosed = await ev(`(() => { const s = document.querySelector('#settingsScreen'); return s && s.classList.contains('hidden') ? 1 : 0; })()`);
  }
  sClick.ok && sOpen && sClosed
    ? ok('koşu sürerken Ayarlar ekranı açık kalıyor (geri ile kapanıyor)')
    : bad('Ayarlar ekranı koşu sırasında kapanıyor/açılmıyor',
      `tıklama: ${sClick.ok ? 'ok' : sClick.why} · 1,2 sn sonra: ${sOpen ? 'açık' : 'kapalı'} · geri: ${sBack.ok ? 'ok' : sBack.why} · kapandı: ${sClosed}`);

  // C) Kenar çubuğu satırı: gerçek fare ile başka bir sohbete geç. Görünür
  await phase('C-kenar-cubugu');
  // (katlanmamış) bir satır seçilir — kullanıcının tıklayabileceği satır bu.
  const rowInfo = await ev(`(() => {
    const items = [...document.querySelectorAll('.proj-chats .chat-item')];
    const cur = document.querySelector('#chatList .chat-item.active');
    const cand = items.find((x) => x !== cur);
    if (!cand) return null;
    cand.scrollIntoView({ block: 'center' });
    return { id: cand.dataset.id };
  })()`);
  const rowSel = rowInfo && rowInfo.id;
  const rowClick = rowSel
    ? await clickAt(`#chatList .chat-item[data-id="${rowSel}"]`, { settle: 300 })
    : { ok: false, why: 'görünür satır yok' };
  const nowActive = await ev(`(() => { const a = document.querySelector('#chatList .chat-item.active'); return a ? a.dataset.id : ''; })()`);
  rowSel && rowClick.ok && nowActive === rowSel
    ? ok('koşu sürerken kenar çubuğu satırı seçiliyor')
    : bad('kenar çubuğu satırı yük altında seçilmiyor',
      `tıklama: ${rowClick.ok ? 'ok' : rowClick.why} · beklenen: ${rowSel} · olan: ${nowActive}`);

  // D) Proje katlaması: "Daha fazla göster" gerçek tıklamayla açılmalı.
  await phase('D-proje-katlamasi');
  const moreState = () => ev(`(() => {
    const b = [...document.querySelectorAll('.proj-more')].map((x) => x.textContent.trim()).join('|');
    return { btns: b, rows: document.querySelectorAll('.proj-chats .chat-item').length };
  })()`);
  const d0 = await moreState();
  // Kurulum listeyi açmış olabilir: önce gerçek tıklamayla KAPAT, sonra aç —
  // ölçülen şey düğmenin yük altında ÇALIŞMASI, açık durumda olması değil.
  // Etiket DİLE bağlıdır (arayüz dili İngilizceyken "Show less"): iddia
  // düğmenin ÇALIŞMASIyla ilgili, metnin Türkçe olmasıyla değil.
  const lessLabel = /Daha az|Show less/;
  if (lessLabel.test(String(d0 && d0.btns))) {
    await clickAt('.proj-more', { settle: 300 });
  }
  const collapsed = await moreState();
  const moreClick = await clickAt('.proj-more', { settle: 400 });
  const after = await moreState();
  const totalRows = AGENTS + 1;   // + alt ajan ana görevi (aynı projede)
  moreClick.ok && lessLabel.test(String(after && after.btns)) && Number(after && after.rows) === totalRows
    ? ok('koşu sürerken "Daha fazla göster" açılıyor', `kapalıyken ${collapsed && collapsed.rows} satır → açıkken ${after.rows}`)
    : bad('proje katlaması yük altında açılmıyor',
      `tıklama: ${moreClick.ok ? 'ok' : moreClick.why} · düğmeler: ${after && after.btns} · satır: ${after && after.rows} (beklenen ${totalRows})`);

  // E) KUYRUK ŞERİDİ: koşu sürerken şerit çizilir ve düğmeleri GERÇEK
  // tıklamayla çalışmalı. Şerit her akış karesinde yeniden kurulursa bas ile
  // bırak aynı düğüme düşmez ve click hiç doğmaz.
  // Kayıt modülün kendi API'siyle konur: Enter yolu (steer) yerel koşuda HER
  // ZAMAN başarılı olur (gateway /v1/agent/steer'i kendi karşılar), bu yüzden
  // kuyruk o yoldan dolmaz — burada ölçülen şey şeridin KENDİSİ.
  await phase('E-kuyruk');
  const qChatId = await ev(`(() => { const a = document.querySelector('#chatList .chat-item.active'); return a ? a.dataset.id : ''; })()`);
  const qAdd = await ev(`(() => {
    const Q = window.RemonaQueue;
    if (!Q || !Q.add) return 'kuyruk modülü yok';
    Q.add(${JSON.stringify(qChatId)}, 'Kuyruk kaydı A');
    Q.add(${JSON.stringify(qChatId)}, 'Kuyruk kaydı B');
    // Şerit normalde akış karesinde çizilir (updateSendButton). Pencere örtülü
    // ya da kare gelmiyorsa beklemek yanıltır: modülün kendi çizimini çağır.
    if (Q.render) Q.render();
    return 'ok';
  })()`).catch((e) => String(e && e.message));
  // Şerit bir sonraki karede de çizilir (akış sürerken updateSendButton).
  await sleep(500);
  const qState = () => ev(`(() => {
    const strip = document.querySelector('#queueStrip');
    const rows = strip ? [...strip.querySelectorAll('.queue-item')] : [];
    return {
      hidden: strip ? strip.hidden : true,
      rows: rows.length,
      ids: rows.map((r) => r.dataset.qid).join(','),
      held: rows.filter((r) => r.classList.contains('q-held')).length,
      pauseLabels: rows.map((r) => { const b = r.querySelector('[data-q-pause]'); return b ? b.textContent.trim() : ''; }).join('|'),
    };
  })()`);
  const qBefore = await qState();
  const qFirstId = qBefore && qBefore.ids ? qBefore.ids.split(',')[0] : '';
  if (qFirstId) {
    const qClick = await clickAt(`#queueStrip .queue-item[data-qid="${qFirstId}"] [data-q-pause]`, { settle: 500 });
    const qAfter = await qState();
    qClick.ok && qAfter && qAfter.held === 1 && /Çöz/.test(String(qAfter.pauseLabels))
      ? ok('kuyruk şeridi düğmesi koşu sürerken tıklanıyor (dondur)')
      : bad('kuyruk şeridi düğmesi yük altında tıklanmıyor',
        `tıklama: ${qClick.ok ? 'ok' : qClick.why} · satır ${qBefore.rows}→${qAfter && qAfter.rows} · dondurulmuş ${qAfter && qAfter.held} · düğmeler: ${qAfter && qAfter.pauseLabels}`);
  } else {
    bad('kuyruk kaydı oluşturulamadı (şerit görünmedi)',
      `ekleme: ${qAdd} · sohbet: ${qChatId} · şerit gizli: ${qBefore && qBefore.hidden} · satır: ${qBefore && qBefore.rows}`);
  }
  await shot('03-kuyruk');

  // E2) ALT AJAN KARTLARI — "çok fazla ajan" senaryosunun kalbi. Kart, akan alt
  // ajanın her metin parçasında yeniden kuruluyorsa (imza önizleme uzunluğunu
  // taşır) kart üstündeki Durdur düğmesi ve talimat kutusu kullanılamaz:
  // bas ile bırak farklı düğümlere düşer → click doğmaz, yazılan metin silinir.
  await phase('E2-alt-ajan');
  // Alt ajan devrini BURADA tetikle: alt ajanların ilk saniyeleri ölçülecek
  // (kart imzası önizleme 700 karakterde doyana kadar her parçada değişir).
  const subChat = { id: 'csub1', title: 'Alt ajan ana görevi' };
  const parentSent = await startRun(subChat, 'SUBPARENT alt ajan kullan: görevi üç parçaya böl', 'SUBPARENT');
  parentSent
    ? ok('alt ajan devri tetiklendi (ana görev uca ulaştı)')
    : bad('alt ajan ana görevi gönderilemedi', `uçta SUBPARENT koşusu yok · ${runSum}`);
  const cardCount = await waitFor(
    `document.querySelectorAll('#messages .sub-card').length >= 2 ? document.querySelectorAll('#messages .sub-card').length : 0`,
    40000, 'alt ajan kartları',
  ).catch(() => 0);
  cardCount
    ? ok('alt ajanlar doğdu (kartlar çizildi)', `${cardCount} kart · uçta ${openRuns} koşu`)
    : bad('alt ajanlar doğmadı', `kart: ${cardCount} · uçta ${openRuns} · ${runSum}`);

  if (cardCount) {
    // Kart düğümü akış boyunca YERİNDE kalmalı: bas→bırak aynı düğüme düşsün.
    // Ölçüm kartın İLK saniyelerinde yapılır ve canlı metnin gerçekten büyüdüğü
    // de doğrulanır (büyümüyorsa "sabit düğüm" ölçümü bir şey kanıtlamaz).
    const probe = () => ev(`(() => {
      const card = document.querySelector('#messages .sub-card.running') || document.querySelector('#messages .sub-card');
      if (!card) return null;
      card.setAttribute('data-al-probe', '1');   // işaret canlı düğümde kalır
      window.__alCard = card;
      const live = card.querySelector('.sub-live') || card.querySelector('.sub-mini');
      window.__alSeq = [];
      window.__alSig0 = null;
      window.__alSampler = setInterval(() => {
        try {
          const c = window.__alCard;
          const alive = !!(c && c.isConnected);
          const l = alive ? (c.querySelector('.sub-live') || c.querySelector('.sub-mini')) : null;
          const ch = alive ? c.querySelector('.sub-chips') : null;
          // Görünür imza: canlı özet + çipler + kök sınıf. Bu imza DEĞİŞİYORSA
          // kart yerinde güncelleniyor demektir (yeniden kurulmadan).
          const sig = (l ? l.textContent : '') + '|' + (ch ? ch.textContent : '') + '|' + (alive ? c.className : '');
          if (window.__alSig0 === null) window.__alSig0 = sig;
          window.__alSeq.push({
            t: 'p1-' + window.__alSeq.length,
            alive,
            marked: !!(alive && c.getAttribute('data-al-probe') === '1'),
            live: l ? l.textContent.length : -1,
            run: !!(alive && c.classList.contains('running')),
            changed: sig !== window.__alSig0,
            cards: [...document.querySelectorAll('#messages .sub-card')].slice(0, 12).map((x) => {
              const m = x.closest('.msg');
              return (m ? m.dataset.idx : '!!') + ':' + String(x.dataset.subPart || '').split(':').pop() + (x.isConnected ? '' : '?');
            }),
          });
        } catch (e) { /* yoksay */ }
      }, 250);
      return { id: card.dataset.subPart, live: live ? live.textContent.length : -1 };
    })()`);
    const p0 = await probe();
    // Kart yerinde güncellenene kadar bekle (en çok ~6 sn). "Canlı metin
    // büyüdü mü" ÖLÇÜT DEĞİLDİR: kapalı kartın tek satırlık canlı özeti araç
    // ETİKETİDİR ("→ grep" = 6 karakter), uzayan bir metin değil — bu yüzden
    // karakter sayısı sabit kalır ve akış sürerken sahte kırmızı üretiyordu.
    // Kanıt: görünür imzanın (özet + çipler + kök sınıf) YERİNDE değişmesi ve
    // yakalanan düğüm kimliğinin (işaret) bozulmaması.
    let sigMoved = false;
    for (let i = 0; i < 12 && !sigMoved; i++) {
      await sleep(500);
      sigMoved = await ev(`(() => (window.__alSeq || []).some((s, k) => k > 0 && s.changed))()`).catch(() => false);
    }
    const p1 = await ev(`(() => {
      const card = window.__alCard;
      const live = card && card.isConnected ? (card.querySelector('.sub-live') || card.querySelector('.sub-mini')) : null;
      const act = document.querySelector('#chatList .chat-item.active');
      const msgOf = (c) => c && c.closest('.msg') ? c.closest('.msg').dataset.idx : '';
      return {
        connected: !!(card && card.isConnected),
        marked: !!(card && card.isConnected && card.getAttribute('data-al-probe') === '1'),
        id: card ? card.dataset.subPart : '',
        live: live ? live.textContent.length : -1,
        activeChat: act ? act.dataset.id : '',
        msgCount: document.querySelectorAll('#messages .msg').length,
        cardMsg: msgOf(card),
        // Ölçüm geçerliliği: pencere ARKADA kalırsa Chromium çizimi ve
        // zamanlayıcıları kısar; akış ilerlemez ve "kart yeniden kuruldu"
        // sanılır. Odak bilgisi hükmü buna göre yumuşatır.
        focus: document.hasFocus(),
        seq: (() => { try { clearInterval(window.__alSampler); return window.__alSeq; } catch { return []; } })(),
      };
    })()`);
    // Ölçüt: YAKALANAN düğüm hâlâ DOM'da ve işareti üzerinde (yeniden kurulmadı).
    // "İlk koşan kart" kimliği doğal olarak değişir (kartlar bitip yenileri
    // başlar) — o karşılaştırma ölçüm hatasıydı.
    const seq = (p1 && p1.seq) || [];
    const seqAlive = seq.length > 0 && seq.every((s) => s.alive && s.marked);
    const inPlace = seq.some((s, k) => k > 0 && s.changed);          // yerinde tazelendi
    const runChanged = seq.length > 1 && seq.some((s) => s.run !== seq[0].run); // durum geçişi yerinde
    // Düğüm kimliği hükmün ASLI: akış sırasında kart yeniden kurulsaydı yakalanan
    // düğüm kopar, işaret kaybolurdu (`outerHTML` değişimi tam olarak bunu yapar).
    // Yerinde güncelleme/durum geçişi, pencerenin gerçekten akış içerdiğini
    // gösterir; pencere odağı yoksa ölçüm geçersiz sayılamaz, odağa bakılmaz.
    p0 && p1 && p1.connected && p1.marked && seqAlive && (inPlace || runChanged || !p1.focus)
      ? ok('alt ajan kartı akış boyunca yerinde kalıyor (düğüm sabit)',
        `kart ${p1.id} · ${seq.length} örnek boyunca hayatta · yerinde tazelendi: ${inPlace} · durum geçişi: ${runChanged}`
        + (inPlace || runChanged ? '' : ' (pencere hareketsiz: kanıt düğüm kimliği)'))
      : bad('alt ajan kartı akış sırasında yeniden kuruluyor (tıklama/yazı kaybolur)',
        `yakalanan kart ${p0 && p0.id} · bağlı mı: ${p1 && p1.connected} · işaret: ${p1 && p1.marked} · yerinde tazelendi: ${inPlace} · durum geçişi: ${runChanged} · canlı metin ${p0 && p0.live}→${p1 && p1.live} · odak: ${p1 && p1.focus} · aktif: ${p1 && p1.activeChat} · msg ${p1 && p1.msgCount} · taşıyıcı mesaj: ${p1 && p1.cardMsg} · örnekler: ${seq.map((s) => '[' + (s.alive ? 'canlı' : 'KOPTU') + (s.marked ? '' : '!') + ' ' + s.live + ']').join(' ')}`);

    // E3) ALT AJAN ŞERİDİ: alt ajan sohbeti açıkken üstte "Ana sohbete dön"
    // şeridi çizilir. renderChat bu bloğu akışta her karede koşulsuz innerHTML
    // ile yeniden kurarsa düğüm her karede değişir: düğme tıklanamaz, şerit
    // yanıp söner. Ölçüm gerçek yoldan yapılır: karttan "Tam kaydı aç" ile alt
    // ajan sohbetine gir, dönüş düğümünü işaretle, akış kareleri akarken bekle,
    // işaret korunuyor mu bak, sonra gerçek tıklamayla ana sohbete dön.
    const openSubChat = await (async () => {
      const trace = [];
      for (let i = 0; i < 8; i++) {
        const t = await ev(`(() => {
          const c = document.querySelector('#messages .sub-card.running') || document.querySelector('#messages .sub-card');
          if (!c) return { step: 'none' };
          const msg = c.closest('.msg');
          if (msg && !msg.classList.contains('run-open')) {
            const head = msg.querySelector('[data-run-head]');
            if (head) head.setAttribute('data-al-rh', '1');
            return { step: 'run' };
          }
          if (!c.querySelector('.sub-body')) {
            const ti = c.querySelector('.sub-title');
            if (ti) ti.setAttribute('data-al-open', '1');
            return { step: 'card' };
          }
          const b = c.querySelector('[data-sub-open]');
          if (!b) return { step: 'dead', id: c.dataset.subPart };
          b.setAttribute('data-al-sopen', '1');
          return { step: 'btn', id: c.dataset.subPart };
        })()`);
        if (!t || t.step === 'none') return 'kart yok · ' + trace.join(' | ');
        if (t.step === 'dead') return 'kayıt düğmesi yok (' + t.id + ') · ' + trace.join(' | ');
        const mark = t.step === 'run' ? 'data-al-rh' : 'data-al-open';
        if (t.step === 'btn') {
          const r = await clickAt('[data-al-sopen="1"]', { settle: 800 });
          trace.push('kayıt ' + (r.ok ? 'ok' : r.why));
          return r.ok ? 'ok' : 'kayıt düğmesi: ' + r.why + ' · ' + trace.join(' | ');
        }
        const r = await clickAt('[' + mark + '="1"]', { settle: 500 });
        trace.push(t.step + ' ' + (r.ok ? 'ok' : r.why));
        await ev(`(() => { const n = document.querySelector('[${mark}="1"]'); if (n) n.removeAttribute('${mark}'); return 1; })()`);
        if (!r.ok) return t.step + ': ' + r.why + ' · ' + trace.join(' | ');
      }
      return 'kart/katman açılamadı · ' + trace.join(' | ');
    })();
    const bState = openSubChat === 'ok'
      ? await ev(`(() => {
        const bar = document.querySelector('#subBanner');
        const b = document.querySelector('#subBackBtn');
        const act = document.querySelector('#chatList .chat-item.active');
        if (!b) return { btn: 0, bar: !!bar, hidden: bar ? bar.hidden : null, active: act ? act.dataset.id : '' };
        b.setAttribute('data-al-back', '1');
        window.__alBack = b;
        return { btn: 1, bar: !!bar, hidden: bar ? bar.hidden : null, active: act ? act.dataset.id : '' };
      })()`)
      : null;
    if (bState && bState.btn) {
      await sleep(900);   // akış kareleri bu sürede şeridi yeniden kurmaya çalışır
      const bAlive = await ev(`(() => {
        const b = window.__alBack;
        const bar = document.querySelector('#subBanner');
        const act = document.querySelector('.chat-item.active');
        return {
          alive: !!(b && b.isConnected),
          marked: !!(b && b.isConnected && b.getAttribute('data-al-back') === '1'),
          open: bar && !bar.hidden ? 1 : 0,
          active: act ? act.dataset.id : '',
        };
      })()`);
      const backClick = await clickAt('#subBackBtn', { settle: 800 });
      const backTo = await ev(`(() => { const a = document.querySelector('.chat-item.active'); return a ? a.dataset.id : ''; })()`);
      bAlive && bAlive.alive && bAlive.marked && backClick.ok && backTo === 'csub1'
        ? ok('alt ajan şeridi akış boyunca kararlı ("Ana sohbete dön" tıklanıyor)',
          `düğüm canlı · işaret korundu · dönüş: ${backTo} · alt ajan sohbeti: ${bState.active}`)
        : bad('alt ajan şeridi akış sırasında yeniden kuruluyor (dönüş düğmesi kaybolur)',
          `giriş: ${openSubChat} · etkin: ${bState.active} → ${bAlive && bAlive.active} · şerit açık: ${bAlive && bAlive.open}`
          + ` · düğüm canlı: ${bAlive && bAlive.alive ? 1 : 0} · işaret: ${bAlive && bAlive.marked ? 1 : 0}`
          + ` · tıklama: ${backClick.ok ? 'ok' : backClick.why} · dönüş: ${backTo}`);
    } else {
      bad('alt ajan şeridi açılamadı (tam kayıt görünümü)',
        `giriş: ${openSubChat} · durum: ${JSON.stringify(bState)}`);
    }

    // Durdur düğmesi: KOŞAN kartı hedefle. "…sub-card.running, …sub-card" gibi
    // bir SEÇİCİ LİSTESİNDE querySelector belge sırasına göre ilk eşleşeni
    // döndürür — yani çoğu zaman zaten DURMUŞ bir kart seçiliyordu; Durdur
    // düğmesi ise yalnız AÇIK ve KOŞAN kartta çizilir (subagents.js:640) ve
    // kapalı koşu katmanında (run-body display:none) hit-test'ten geçmez.
    // Bu yüzden: (1) koşan kartı bul, (2) koşu katmanı kapalıysa başlığını
    // gerçek fareyle aç, (3) kart kapalıysa başlığını aç, (4) düğmeye bas.
    // Kaynak düğümler her turda tazelenir; hedef data-sub-part ile izlenir.
    const pickStopTarget = `(() => {
      document.querySelectorAll('[data-al-runhead]').forEach((n) => n.removeAttribute('data-al-runhead'));
      const all = [...document.querySelectorAll('#messages .sub-card')];
      const running = all.filter((c) => c.classList.contains('running') || c.classList.contains('queued'));
      // İzin bekleyen kartta Durdur yerine "Onay kartını aç" vardır: onu da ele.
      const pool = running.filter((c) => !c.querySelector('.sub-chips .warn'));
      if (!pool.length) {
        // Teşhis: kart sınıfı ile UYGULAMA DURUMU ayrışıyor mu? countRunning
        // sohbet kayıtlarındaki sub.status'u okur; DOM'daki sınıf ondan farklıysa
        // sorun çizimde, aynıysa alt ajanlar gerçekten bitmiş demektir.
        const dump = all.map((c) => {
          const m = c.closest('.msg');
          return (c.dataset.subPart || '?') + '{' + String(c.className).replace('sub-card', '').trim() + '}'
            + '@' + (m ? m.dataset.idx : '?') + (m && m.classList.contains('run-open') ? '(açık)' : '(kapalı)');
        }).join(' ');
        const stateN = (window.RemonaSubagents && window.RemonaSubagents.countRunning)
          ? window.RemonaSubagents.countRunning() : 'n/a';
        const act = document.querySelector('#chatList .chat-item.active');
        return {
          why: running.length ? 'koşan kartların hepsi izin bekliyor' : 'koşan/kuyruktaki kart yok',
          total: all.length, dump, stateN, active: act ? act.dataset.id : '?',
        };
      }
      // Canlı kartı öncele: metni ilerlemeyen kart bir zombidir (state'te
      // "running" ama arkasında akış yok) — onu Durdur hedefi yapmak "abort
      // çalışmıyor" yanılsaması üretir. Ön ölçüm 1,5 sn önce alınır.
      const lenOf = (c) => {
        const l = c.querySelector('.sub-live') || c.querySelector('.sub-mini');
        return l ? l.textContent.length : -1;
      };
      const pre = window.__alPre || {};
      const moved = pool.filter((c) => pre[c.dataset.subPart] !== undefined && pre[c.dataset.subPart] !== lenOf(c));
      const card = (moved.length ? moved : pool)[0];
      card.scrollIntoView({ block: 'center' });
      const msg = card.closest('.msg');
      const collapsedRun = !!(msg && !msg.classList.contains('run-open'));
      if (collapsedRun) {
        const head = msg.querySelector('[data-run-head]');
        if (head) head.setAttribute('data-al-runhead', '1');
      }
      return {
        id: card.dataset.subPart,
        collapsedRun,
        cardOpen: !!card.querySelector('.sub-body'),
        total: all.length,
        running: running.length,
        movedPool: moved.length,
        openCount: all.filter((c) => c.querySelector('.sub-body')).length,
        cls: String(card.className).replace('sub-card', '').trim(),
      };
    })()`;
    const stopped = await (async () => {
      const trace = [];
      // Ön ölçüm: koşan kartların canlı metin uzunlukları (zombi ayıklaması
      // pickStopTarget'ta karşılaştırılır).
      await ev(`(() => {
        const out = {};
        document.querySelectorAll('#messages .sub-card').forEach((c) => {
          const l = c.querySelector('.sub-live') || c.querySelector('.sub-mini');
          out[c.dataset.subPart] = l ? l.textContent.length : -1;
        });
        window.__alPre = out;
        return 1;
      })()`);
      await sleep(1500);
      for (let i = 0; i < 10; i++) {
        const t = await ev(pickStopTarget);
        if (!t || !t.id) {
          return `Durdur hedefi yok (${t ? t.why : 'seçici hatası'}; kart ${t ? t.total : '?'}`
            + (t ? ` · durumda koşan: ${t.stateN} · aktif sohbet: ${t.active} · kartlar: ${t.dump}` : '') + ')';
        }
        const sel = '#messages .sub-card[data-sub-part="' + t.id + '"]';
        if (t.collapsedRun) {
          // Tıklama gerçekten işliyor mu? Sayaç 0 ise olay düğüme ULAŞMIYOR
          // (üstte bir katman/yer değişimi var); 1 ise işleyici çalışıyor ama
          // sınıf uygulanmıyor (durum her karede tazeleniyor demektir).
          await ev(`(() => {
            const h = document.querySelector('[data-al-runhead="1"]');
            if (!h) return 0;
            window.__alRH = { hits: 0 };
            h.addEventListener('click', () => { window.__alRH.hits++; }, true);
            return 1;
          })()`);
          const r = await clickAt('[data-al-runhead="1"]', { settle: 500 });
          const st = await ev(`(() => {
            const h = document.querySelector('[data-al-runhead="1"]');
            const box = h ? h.closest('.msg') : null;
            return {
              hits: window.__alRH ? window.__alRH.hits : -1,
              same: !!h,
              aria: h ? String(h.getAttribute('aria-expanded')) : '',
              cls: box ? String(box.className).split(' ').filter((x) => x.indexOf('run-') === 0).join(',') : '',
              body: box ? !!box.querySelector('.run-body') : null,
            };
          })()`).catch(() => null);
          trace.push(`[${t.id} ${t.cls} katman kapalı] tıkla ${r.ok ? 'ok' : r.why}`
            + (st ? ` → tık ${st.hits} · düğüm ${st.same ? 'aynı' : 'değişti'} · aria ${st.aria} · sınıf ${st.cls || 'yok'} · gövde ${st.body}` : ''));
          if (!r.ok) return 'koşu katmanı açılamadı: ' + r.why + ' · ' + trace.join(' | ');
          await sleep(250);
          continue;
        }
        if (!t.cardOpen) {
          const r = await clickAt(sel + ' .sub-title', { settle: 500 });
          trace.push(`[${t.id} ${t.cls} kart kapalı, açık kart ${t.openCount}] başlık ${r.ok ? 'ok' : r.why}`);
          if (!r.ok) return 'kart açılamadı: ' + r.why + ' · ' + trace.join(' | ');
          await sleep(250);
          continue;
        }
        // Teşhis izleyicisi: "Durdur çalışmıyor" iki farklı hatadan gelebilir ve
        // ikisi ayrı düzeltme ister — (a) click düğmeye HİÇ ulaşmıyor (akış
        // sırasında düğüm değişiyor: bas→bırak arasında DOM yenilenirse Chromium
        // click üretmez) ya da (b) click ulaşıyor ama requestStop akışı
        // kesmiyor. İzleyici düğümün KİMLİĞİNİ ve click sayısını ölçer.
        const has = await ev(`(() => {
          const b = document.querySelector(${JSON.stringify(sel + ' [data-sub-stop]')});
          if (!b) return null;
          window.__alStop = { hits: 0, bubbled: 0, node: b, id: b.dataset.subStop };
          b.addEventListener('click', () => { window.__alStop.hits++; }, true);
          b.addEventListener('click', () => { window.__alStop.bubbled++; }, false);
          return { id: b.dataset.subStop };
        })()`);
        trace.push('kart açık, düğme ' + (has ? 'var(' + has.id + ')' : 'YOK'));
        if (!has) { await sleep(300); continue; }
        const c = await clickAt(sel + ' [data-sub-stop]', { settle: 900 });
        if (!c.ok) return 'tıklama: ' + c.why + ' · ' + trace.join(' | ');
        const hit = await ev(`(() => {
          const s = window.__alStop || {};
          return {
            hits: s.hits || 0,
            bubbled: s.bubbled || 0,
            alive: !!(s.node && document.contains(s.node)),
            id: s.id || '',
            stateRunning: (window.RemonaSubagents && window.RemonaSubagents.countRunning)
              ? window.RemonaSubagents.countRunning() : 'n/a',
          };
        })()`);
        trace.push('click capture: ' + hit.hits + ' · bubble: ' + hit.bubbled
          + ' · düğüm canlı: ' + (hit.alive ? 1 : 0) + ' · durumda koşan: ' + hit.stateRunning);
        // Kartın durum çipini izle: durduysa "durduruldu" metni gelir.
        const waitStop = async (rounds) => {
          let s = null;
          const first = await ev(`(() => {
            const el = document.querySelector(${JSON.stringify(sel)});
            return el ? el.textContent.replace(/\\s+/g, ' ').slice(0, 120) : '';
          })()`);
          for (let k = 0; k < rounds; k++) {
            s = await ev(`(() => {
              const el = document.querySelector(${JSON.stringify(sel)});
              return el
                ? { cls: String(el.className).replace('sub-card', '').trim(), txt: el.textContent.replace(/\\s+/g, ' ').slice(0, 120) }
                : { gone: 1, nearby: document.querySelectorAll('#messages .sub-card').length };
            })()`);
            if (s && /durduruldu/.test(String(s.txt))) return 'ok';
            await sleep(400);
          }
          if (s && s.txt) s.moved = String(s.txt) !== first;
          return s;
        };
        let seen = await waitStop(15);
        if (seen === 'ok') return 'ok';
        // İlk tıklama durdurmadı: ikinci tıklama AYIRIR — click üretilip
        // tüketiliyor mu (ilk temas kayıp), yoksa requestStop mu etkisiz.
        const c2 = await clickAt(sel + ' [data-sub-stop]', { settle: 900 });
        trace.push('ikinci tıklama ' + (c2.ok ? 'ok' : c2.why));
        if (c2.ok) {
          seen = await waitStop(15);
          if (seen === 'ok') return `ikinci tıklamada durdu · ` + trace.join(' | ');
        }
        return `durum "durduruldu"ya geçmedi · click: ${JSON.stringify(hit)} · son kart: ${JSON.stringify(seen)} · ` + trace.join(' | ');
      }
      return 'kart/katman açılamadı (10 tur) · ' + trace.join(' | ');
    })();
    stopped === 'ok'
      ? ok('alt ajan kartındaki Durdur düğmesi yük altında çalışıyor')
      : bad('alt ajan Durdur düğmesi tıklanamadı', String(stopped));
  }
  await shot('04-alt-ajan');

  // F) Ana iş parçacığı: KARAR uzun görevlerden verilir (tarayıcının kendi
  // ölçümü: ana iş parçacığı X ms boyunca bloke edildi). Kare aralığı yalnız
  // pencere GÖRÜNÜR **ve ÖNDE** iken anlamlıdır: Chromium arka planda/örtülü
  // pencerede çizimi ve zamanlayıcıları kısar, o durumda boşluk "donma" değil
  // "çizim yok" demektir (visibilityState "visible" kalsa bile).
  const load = await ev(`(() => ({
    vis: document.visibilityState,
    focus: document.hasFocus(),
    frames: window.__alLoad.n,
    frameAvg: Math.round(window.__alLoad.sum / Math.max(1, window.__alLoad.n)),
    frameMax: Math.round(window.__alLoad.max),
    frameLong: window.__alLoad.long.slice(0, 5),
    longTasks: (window.__alLong || []).slice(),
    timerTicks: window.__alTimer.ticks,
    timerMax: Math.round(window.__alTimer.max),
  }))()`);
  const stillRunning = openRuns;
  const worst = load && load.longTasks && load.longTasks.length
    ? Math.max(...load.longTasks.map((l) => l.ms)) : 0;
  const lt = load && load.longTasks && load.longTasks.length
    ? 'uzun görevler: ' + load.longTasks.slice(0, 5).map((l) => l.ms + 'ms@' + l.ph).join(', ')
    : 'uzun görev yok';
  const visible = !load || (load.vis === 'visible' && load.focus);
  // Kare boşluğu TEK BAŞINA kilitlenme kanıtı değildir: pencere başka
  // pencerelerin arkasında kaldığında (Chromium "occluded" sayar, oysa
  // document.visibilityState 'visible' ve focus true kalır) çizim duraklatılır
  // — rAF ateşlenmez ama ana iş parçacığı SERBESTTİR. Ayırt edici ölçüt:
  // ana iş parçacığı gerçekten bloklanırsa ZAMANLAYICILAR da gecikir. Bu yüzden
  // kare boşluğu ancak zamanlayıcı gecikmesi onu doğruluyorsa ihlal sayılır
  // (uzun görev kaydı varsa o zaten `worst` ile hükmü verir).
  const frameStall = !!(load && load.frameMax > 500);
  // Zamanlayıcı 50 ms'de bir tikler; ölçülen değer bir tikin ne kadar geciktiğidir.
  // Gerçek bir ana iş parçacığı bloklanması bu gecikmeyi de AYNI mertebeye
  // çıkarır (8 sn kilitlenme → ~8 sn timer sapması). Kare boşluğu büyük, timer
  // sapması küçükse render/kompozit kısıtlanmıştır ama iş parçacığı çalışıyordur.
  const timerConfirms = !!(load && load.timerMax >= Math.max(200, load.frameMax * 0.5));
  const cadenceOk = !visible || (load.frameAvg <= 60 && (!frameStall || !timerConfirms));
  load && worst <= 500 && cadenceOk
    ? ok('yük altında ana iş parçacığı akıcı kalıyor',
      `${lt} · kare ort. ${load.frameAvg} ms · en uzun kare ${load.frameMax} ms · timer en çok ${load.timerMax} ms`
      + (frameStall && !timerConfirms
        ? ` (kare boşluğu ${load.frameMax} ms ama zamanlayıcı akıyor: çizim kısıtlandı, ana iş parçacığı serbest)`
        : '')
      + (visible ? '' : ' (pencere önde değil: kare/timer ölçümü bilgi, hüküm uzun görevlere dayanır)'))
    : bad('yük altında ana iş parçacığı kilitleniyor', JSON.stringify(load));

  // G) Ölçüm penceresi boyunca YÜK VAR MIYDI? Hüküm pencerenin TEPESİNE
  // dayanır; sondaki anlık sayım bilgi olarak raporlanır (test kendi içinde
  // koşu durduruyor, devir koşuları tasarım gereği bitiyor).
  clearInterval(loadTimer);
  const endedLoad = runs.filter((r) => r.ended && /SUSTREAM/.test(String(r.full || '')));
  const endedByServer = endedLoad.filter((r) => !r.clientGone).length;
  loadTrack.peak >= minLive
    ? ok('ölçüm penceresinde yük ayakta kaldı',
      `açık koşu: en çok ${loadTrack.peak} · en az ${loadTrack.min} · pencerenin sonunda ${stillRunning}`
      + ` · biten yük koşusu ${endedLoad.length} (sunucu kapadı ${endedByServer} / istemci kesti ${endedLoad.length - endedByServer})`)
    : bad('yük ölçüm penceresinde kurulamadı',
      `açık koşu: en çok ${loadTrack.peak} · en az ${loadTrack.min} · istek ${runs.length}`);
  const alive = await ev(`(() => !!document.querySelector('#messages') && !!window.remona)()`).catch(() => false);
  alive ? ok('uygulama yük altında canlı (arayüz yanıt veriyor)') : bad('arayüz yanıt vermiyor');
  pageErrors.length
    ? bad('renderer istisnası oluştu', pageErrors.slice(0, 3).join(' / '))
    : ok('renderer istisnası yok');

  await shot('04-son');
} catch (e) {
  bad('betik koşusu', String((e && e.stack) || e).slice(0, 400));
} finally {
  try { ws && ws.close(); } catch { /* yoksay */ }
  try { child.kill(); } catch { /* yoksay */ }
  try { up.close(); } catch { /* yoksay */ }
}

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'ok    ' : 'FAIL  ') + r.name + (r.extra ? '  — ' + r.extra : ''));
console.log(`\n${results.length - failed.length}/${results.length} geçti` + (failed.length ? ` · ${failed.length} kırmızı` : ''));
if (failed.length && appLog) console.log('\nuygulama günlüğü (kuyruk):\n' + appLog.slice(-1200));
process.exit(failed.length ? 1 : 0);
