#!/usr/bin/env node
// reMona — proje satırı hover doğrulaması (uygulamaya özel, geçici).
//
// Sorun: .proj-actions hover'da display:none → flex olunca satırdaki + butonu
// sola itiliyor, imlecin altında sil butonu kalıyordu. Düzeltme: aksiyon
// alanına her zaman yer ayrılır (visibility değişir), düzen kaymaz.
//
// Bu betik gerçek uygulamayı izole userData ile başlatır, bir proje tohumlar,
// + butonunun üzerine gerçek fare olayıyla hover eder ve:
//   1) + butonunun koordinatları hover öncesi/sonrası AYNI mı,
//   2) imlecin altındaki öğe hâlâ + butonu mu (elementFromPoint),
//   3) aynı noktaya tıklayınca sil onayı DEĞİL yeni görev taslağı mı açıldı,
// sorularını PASS/FAIL ile yanıtlar.
//
// Kullanım: node tools/proj-hover-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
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

// 9444 boot-check D senaryosuyla ÇAKIŞIYORDU (paralel/art arda koşularda
// CDP hedefi karışır); 9452 boş ve ortam değişkeniyle değiştirilebilir.
const CDP_PORT = Number(process.env.PROJ_HOVER_CDP_PORT || 9452);
const tmp = mkdtemp('remona-proj-hover-');
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const ok = (name, extra = '') => console.log('PASS ' + name + (extra ? ' — ' + extra : ''));
const bad = (name, extra = '') => { fails.push(name); console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); };

// ── store tohumu: 1 proje + projeye bağlı 1 sohbet ──
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1,
  savedAt: Date.now(),
  config: {
    workspace: workspaceDir, permMode: 'full',
    activeScreen: 'agent', subagents: { auto: false, max: 3 },
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats: [{
    id: 'cdemo', title: 'Demo görev', mode: 'agent', projectId: 'pdemo',
    messages: [], createdAt: Date.now(), updatedAt: Date.now(),
  }],
  projects: [{ id: 'pdemo', name: 'Demo Proje', path: workspaceDir, createdAt: Date.now(), collapsed: false }],
}, null, 2), 'utf8');

// ── Electron başlat ──
const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
child.stdout.on('data', (d) => { appLog += String(d); });
child.stderr.on('data', (d) => { appLog += String(d); });

async function findPage() {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
      if (page) return page;
    } catch { /* henüz açılmadı */ }
    await sleep(700);
  }
  throw new Error('CDP sayfası açılmadı (45 sn)');
}

let ws = null;
let msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); } }, 60000);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result && r.result.value;
}
async function waitFor(expr, { timeout = 30000, label = expr, every = 400 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* sayfa geçişi */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('bekleme zaman aşımı: ' + label);
    await sleep(every);
  }
}

let exitCode = 0;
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
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  await send('Runtime.enable');
  await send('Page.enable');

  // 0) uygulama açıldı
  await waitFor(`!!document.querySelector('#composer')`, { label: 'uygulama kabuğu' });
  await ev(`document.querySelector('#screenSwitch [data-screen="agent"]').click(), true`);
  await sleep(300);

  // 1) proje satırı + butonu görünür mü
  const appeared = await waitFor(`document.querySelector('#chatList .proj-add') ? 1 : 0`, { timeout: 10000, label: 'proje satırı' }).catch(() => 0);
  if (!appeared) {
    const dump = await ev(`(document.querySelector('#chatList')||{}).innerHTML ? document.querySelector('#chatList').innerHTML.slice(0, 600) : 'chatList yok'`);
    throw new Error('proje satırı render olmadı. chatList: ' + dump);
  }
  ok('proje satırı ve + butonu görünür');

  // Splash (açılış katmanı) kapanmadan layout oturmaz: hover ölçümü katmanın
  // ALTINDA kalırsa elementFromPoint splash'ı döndürür ve CSS hover hiç
  // tetiklenmez (yanlış FAIL). Kapı: #boot gizlenene kadar bekle.
  await waitFor(`(() => { const b = document.querySelector('#boot'); return b && b.hidden ? 1 : 0; })()`,
    { timeout: 10000, label: 'açılış katmanı kapandı' }).catch(() => {});
  await sleep(250);

  const geomExpr = `(() => {
    const b = document.querySelector('#chatList .proj-add');
    if (!b) return '';
    const r = b.getBoundingClientRect();
    return JSON.stringify({ x: r.x, y: r.y, w: r.width, h: r.height });
  })()`;

  const before = JSON.parse(await ev(geomExpr));

  // ZCode tasarımı: satır eylemleri (+) yalnız satır hover'ında görünür.
  // Önce satırın ad bölgesine hover et; sonra + ölçümüne geç. Görünürlük
  // opacity ile olduğu için hover öncesi/sonrası geometri AYNI kalmalı.
  const rowPt = JSON.parse(await ev(`(() => {
    const n = document.querySelector('#chatList .proj-row .proj-name');
    if (!n) return '{}';
    const r = n.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) });
  })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowPt.x, y: rowPt.y, button: 'none' });
  await sleep(350);

  const cx = Math.round(before.x + before.w / 2);
  const cy = Math.round(before.y + before.h / 2);

  // 2) gerçek fare hareketi: imleci + butonunun üzerine götür
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none' });
  await sleep(300);

  const after = JSON.parse(await ev(geomExpr));
  const moved = after.x !== before.x || after.y !== before.y;
  moved ? bad('+ butonu hover ile yer değiştirdi', `${JSON.stringify(before)} -> ${JSON.stringify(after)}`)
        : ok('+ butonu hover ile yerinde kaldı', `x=${before.x.toFixed(1)} y=${before.y.toFixed(1)}`);

  const under = await ev(`(() => {
    const el = document.elementFromPoint(${cx}, ${cy});
    if (!el) return 'none';
    return el.closest('.proj-add') ? 'plus' : ((el.className && String(el.className)) || el.tagName);
  })()`);
  under === 'plus' ? ok('imlecin altındaki öğe hâlâ + butonu') : bad('imlecin altındaki öğe + değil', String(under));

  const vis = await ev(`getComputedStyle(document.querySelector('#chatList .proj-actions')).visibility`);
  vis === 'visible' ? ok('hover\'da yeniden adlandır/sil göründü (visibility)') : bad('hover\'da aksiyonlar görünmedi', String(vis));

  // görsel kanıt
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const shotFile = path.join(appDir, 'artifacts', 'proj-hover.png');
  fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
  console.log('ekran görüntüsü: ' + shotFile);

  // 3) aynı noktaya gerçek tık: sil onayı DEĞİL, yeni görev taslağı açılmalı
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(700);
  const askOpen = await ev(`!document.querySelector('#modalAsk').classList.contains('hidden') ? 1 : 0`);
  const draftOpened = await ev(`!document.querySelector('#composer').hidden ? 1 : 0`);
  askOpen ? bad('tıklama sil onayını açtı (kullanıcının bildirdiği hata)') : ok('tıklama sil onayını AÇMADI');
  draftOpened ? ok('tıklama + butonuna gitti: yeni görev taslağı açıldı') : bad('tıklama + butonuna gitmedi (taslak açılmadı)');
} catch (e) {
  bad('senaryo çalıştırılamadı', String((e && e.message) || e));
  if (appLog) console.log('--- uygulama günlüğü (son 800) ---\n' + appLog.slice(-800));
} finally {
  try { ws && ws.close(); } catch { /* yoksay */ }
  child.kill();
}

exitCode = fails.length ? 1 : 0;
console.log(fails.length ? `\n${fails.length} FAIL` : '\nTÜMÜ GEÇTİ');
process.exit(exitCode);
