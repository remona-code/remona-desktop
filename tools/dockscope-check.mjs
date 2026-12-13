#!/usr/bin/env node
// dockscope-check — OTURUM (sohbet) SANDBOX'I: yan panel + tarayıcının kapsam
// sözleşmesi.
//
// Ne sınar (kapsam kuralları K1-K4):
//   K1 içerik   : bir oturumda açılan sekmeler/cihaz/dosya sekmeleri YALNIZ o
//                 oturumda yaşar; kapatılan sekme yığını da kapsam içidir.
//   K2 geçiş    : sohbet değişince görünen her şey HEDEF oturumun kendi durumu.
//                 Panel hiç açılmamışsa KAPALI gelir (başka sohbetin paneli
//                 miras alınmaz); geri dönünce kendi durumu aynen gelir.
//   K3 yalıtım  : `chat:A` ile hedeflenen komut başka oturumu değiştirmez ve
//                 arka plan kapsamı için pencere/odak ÇALINMAZ.
//   K4 kalıcılık: sekme adresleri + dosya yolu sohbete yazılır (yeniden açılışta
//                 geri gelir); GÖRÜNÜRLÜK yalnız bellektir — uygulama açılışta
//                 panelsiz başlar.
//
// Kullanım: node tools/dockscope-check.mjs
//          DOCKSC_CDP_PORT=9455  (çakışma olursa)
'use strict';

import fs from 'node:fs';
import http from 'node:http';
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

const CDP_PORT = Number(process.env.DOCKSC_CDP_PORT || 9455);
const tmp = mkdtemp('remona-dockscope-');
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(storeDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'a.txt'), 'merhaba kapsam\n', 'utf8');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────── sahte site ─────────────────────────────
const site = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Kapsam Sayfası</title></head>
<body><h1>${req.url}</h1><a id="blank" href="?yeni=1" target="_blank">yeni sekme</a></body></html>`);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const siteUrl = `http://127.0.0.1:${site.address().port}/`;
const MARK_A = siteUrl + '?kapsam=A';

// ───────────────────────────── mağaza tohumu ─────────────────────────────
const CHAT_A = 'cdocksA';
const CHAT_B = 'cdocksB';
const seed = () => fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  config: {
    permMode: 'full', activeScreen: 'chat', workspace: workspaceDir,
    subagents: { auto: false, max: 3 },
    browser: { width: 460, url: siteUrl },
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats: [
    { id: CHAT_A, title: 'Kapsam A', mode: 'chat', messages: [], createdAt: Date.now(), updatedAt: Date.now() },
    { id: CHAT_B, title: 'Kapsam B', mode: 'chat', messages: [], createdAt: Date.now() - 1000, updatedAt: Date.now() - 1000 },
  ],
  projects: [],
}, null, 2), 'utf8');
seed();
let appLog = '';

// ───────────────────────────── CDP ─────────────────────────────
let child = null;
let ws = null;
let msgId = 0;
const pending = new Map();
const pageErrors = [];

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
    }, 45000);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result && r.result.value;
}
async function waitFor(expr, { timeout = 30000, label = 'bekleme' } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* sayfa geçişi */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('zaman aşımı: ' + label);
    await sleep(400);
  }
}
// call — AJANIN KULLANDIGI YÖN (renderer → main → renderer → exec).
const call = (cmd, params) => ev(
  `window.remona.browserCall(${JSON.stringify(cmd)}, ${JSON.stringify(params || {})}).then((r) => JSON.stringify(r))`
).then((raw) => { try { return JSON.parse(String(raw)); } catch { return { ok: false, error: 'geçersiz yanıt' }; } });
const dockState = (key) => ev(`JSON.stringify(window.RemonaSideDock.state(${key ? JSON.stringify(key) : ''}))`)
  .then((s) => { try { return JSON.parse(s); } catch { return {}; } });
const scopeKey = () => ev(`window.RemonaBrowser.scopeKey()`);
const tabUrls = (key) => call('tabs', key ? { chat: key } : {}).then((r) => (r && r.tabs ? r.tabs.map((t) => t.url) : []));
const openChat = async (id) => {
  const hit = await ev(`(() => { const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => x.getAttribute('data-id') === ${JSON.stringify(id)}); if (!it) return 0; it.click(); return 1; })()`);
  await sleep(900);
  return hit;
};
const dockHidden = () => ev(`(() => { const d = document.querySelector('#sideDock'); const p = document.querySelector('#browserPanel'); const f = document.querySelector('#filePane');
  return (!d.hidden ? 1 : 0) + '|' + (!p.hidden ? 1 : 0) + '|' + (!f.hidden ? 1 : 0); })()`);

async function boot() {
  child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { appLog += String(d); });
  child.stderr.on('data', (d) => { appLog += String(d); });
  const deadline = Date.now() + 60000;
  let page = null;
  while (Date.now() < deadline && !page) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
    } catch { /* henüz açılmadı */ }
    if (!page) await sleep(700);
  }
  if (!page) throw new Error('CDP sayfası açılmadı (60 sn)');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
  ws.addEventListener('message', (m) => {
    let msg; try { msg = JSON.parse(m.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      pageErrors.push(String((d.exception && (d.exception.description || d.exception.value)) || d.text || '').slice(0, 200));
    }
    const job = pending.get(msg.id);
    if (!job) return;
    pending.delete(msg.id);
    if (msg.error) job.reject(new Error(String((msg.error && msg.error.message) || msg.error)));
    else job.resolve(msg.result || {});
  });
  await send('Runtime.enable');
  await waitFor(`window.RemonaBrowser && window.RemonaSideDock && document.querySelector('#chatList .chat-item') ? 1 : 0`,
    { timeout: 45000, label: 'uygulama kabuğu' });
}

function store() {
  try { return JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8')); } catch { return null; }
}
const storeChat = (id) => {
  const s = store();
  return (s && Array.isArray(s.chats) ? s.chats : []).find((c) => c.id === id) || {};
};

try {
  // ═══════════════ 1. AÇILIŞ: oturum A'nın sandbox'ı ═══════════════
  await boot();
  ok('uygulama açıldı (renderer + dock + sohbet listesi)');

  await openChat(CHAT_A);
  (await scopeKey()) === CHAT_A
    ? ok('A sohbeti kendi kapsamını açtı (' + CHAT_A + ')')
    : bad('kapsam sohbetle eşleşmedi', await scopeKey());

  const st0 = await dockState();
  (st0 && st0.visible === false && st0.open && st0.open.browser === false)
    ? ok('A açılışta panel KAPALI (K4: görünürlük bellektir)')
    : bad('A açılışta panel açık geldi', JSON.stringify(st0));

  const pA = await call('panel', { chat: CHAT_A, open: true });
  (pA && pA.ok && pA.open === true && pA.scope === CHAT_A && pA.background === false)
    ? ok('A: panel açıldı (kendi kapsamında, arka plan değil)')
    : bad('A: panel açılamadı', JSON.stringify(pA).slice(0, 240));

  const goA = await call('goto', { url: siteUrl, chat: CHAT_A });
  goA && goA.ok ? ok('A: sayfa yüklendi') : bad('A: goto başarısız', JSON.stringify(goA).slice(0, 200));

  const tabA = await call('tab_open', { url: MARK_A, chat: CHAT_A });
  (tabA && tabA.ok && Array.isArray(tabA.tabs) && tabA.tabs.length === 2)
    ? ok('A: ikinci sekme açıldı (kapsam işaretli)')
    : bad('A: ikinci sekme açılamadı', JSON.stringify(tabA).slice(0, 240));

  const devA = await call('device', { chat: CHAT_A, device: 'iphone12' });
  (devA && devA.ok && devA.device === 'iphone12')
    ? ok('A: cihaz iPhone 12')
    : bad('A: cihaz değişmedi', JSON.stringify(devA).slice(0, 200));

  const fileA = await ev(`window.RemonaSideDock.openFile(${JSON.stringify(path.join(workspaceDir, 'a.txt'))}).then((r) => JSON.stringify({ ok: !!(r && r.ok), scope: (r && r.scope) || '' }))`);
  let fa = {}; try { fa = JSON.parse(String(fileA)); } catch { fa = {}; }
  fa.ok ? ok('A: dosya sekmesi açıldı') : bad('A: dosya sekmesi açılamadı', String(fileA).slice(0, 200));
  const stA1 = await dockState(CHAT_A);
  (stA1.files && stA1.files.length === 1 && stA1.active === 'files')
    ? ok('A: dock dosya sekmesini öne aldı')
    : bad('A: dock dosya durumu yanlış', JSON.stringify(stA1).slice(0, 240));

  // Kapatılan sekme yığını kapsam içidir (K1).
  const closedA = await call('tab_close', { chat: CHAT_A, tab: 2 });
  closedA && closedA.ok ? ok('A: sekme kapatıldı') : bad('A: sekme kapatılamadı', JSON.stringify(closedA).slice(0, 200));
  const ccA = await ev(`window.RemonaBrowser.closedCount()`);
  ccA === 1 ? ok('A: kapatılan sekme yığını kapsam içinde (1)') : bad('A: kapalı sekme yığını yanlış', String(ccA));
  // Kapsam işaretli sekme A'nın kalıcı durumunda kalsın (geri yükleme kanıtı).
  const tabA2 = await call('tab_open', { url: MARK_A, chat: CHAT_A });
  (tabA2 && tabA2.ok && (tabA2.tabs || []).length === 2)
    ? ok('A: işaretli sekme yeniden açıldı (2 sekme)')
    : bad('A: işaretli sekme açılamadı', JSON.stringify(tabA2).slice(0, 200));

  // ═══════════════ 2. GEÇİŞ: B kendi durumuyla gelir (K1/K2) ═══════════════
  await openChat(CHAT_B);
  (await scopeKey()) === CHAT_B
    ? ok('B: geçişte tarayıcı kapsamı B oldu')
    : bad('B: kapsam değişmedi', await scopeKey());
  const hiddenB = await dockHidden();
  hiddenB === '0|0|0'
    ? ok('B: yan panel KAPALI geldi (K2: A panelini miras almadı)')
    : bad('B: A panelini miras aldı', String(hiddenB));
  const stB = await dockState();
  (stB.visible === false && stB.open.browser === false && stB.open.files === false && (!stB.files || stB.files.length === 0))
    ? ok('B: dock durumu boş (dosya sekmesi sızmadı)')
    : bad('B: dock durumu A’dan sızdı', JSON.stringify(stB).slice(0, 240));
  const urlsB = await tabUrls(CHAT_B);
  (urlsB.length === 1 && !urlsB.some((u) => u.indexOf('kapsam=A') >= 0))
    ? ok('B: kendi tek sekmesi var (A sekmeleri sızmadı)')
    : bad('B: sekme kapsamı karıştı', JSON.stringify(urlsB).slice(0, 240));
  const tabsBq = await call('tabs', { chat: CHAT_B });
  tabsBq && tabsBq.device === 'desktop'
    ? ok('B: cihaz masaüstü (A’nın iPhone’u sızmadı)')
    : bad('B: cihaz A’dan sızdı', JSON.stringify(tabsBq).slice(0, 200));
  const ccB = await ev(`window.RemonaBrowser.closedCount()`);
  ccB === 0 ? ok('B: kapalı sekme yığını boş (A’nınki sızmadı)') : bad('B: kapalı sekme yığını A’dan sızdı', String(ccB));

  // ═══════════════ 3. A hedefli komutlar A’yı değiştirir, B’ye dokunmaz (K3) ═══════════════
  const tabsAq = await call('tabs', { chat: CHAT_A });
  const urlsA2 = (tabsAq.tabs || []).map((t) => t.url);
  (tabsAq.device === 'iphone12' && urlsA2.length === 2 && urlsA2.some((u) => u.indexOf('kapsam=A') >= 0))
    ? ok('A: hedefli okuma A’nın KENDİ durumunu gösteriyor')
    : bad('A: hedefli okuma yanlış', JSON.stringify(tabsAq).slice(0, 240));
  const dev = await call('device', { chat: CHAT_A, device: 'ipad' });
  dev && dev.ok ? ok('A: hedefli cihaz değişimi çalıştı') : bad('A: hedefli cihaz değişimi başarısız', JSON.stringify(dev).slice(0, 200));
  const tabsBq2 = await call('tabs', { chat: CHAT_B });
  tabsBq2 && tabsBq2.device === 'desktop'
    ? ok('A’daki cihaz komutu B’ye DOKUNMADI (K3)')
    : bad('A’daki komut B’yi değiştirdi', JSON.stringify(tabsBq2).slice(0, 200));

  // Arka plan kapsamı için pencere/odak çalınmaz.
  const bgPanel = await call('panel', { chat: CHAT_A, open: true });
  (bgPanel && bgPanel.ok && bgPanel.background === true && bgPanel.visible === false)
    ? ok('A paneli arka planda açıldı (background:true, odak çalınmadı)')
    : bad('arka plan panel açılışı yanlış', JSON.stringify(bgPanel).slice(0, 240));
  const hiddenB2 = await dockHidden();
  hiddenB2 === '0|0|0'
    ? ok('B’nin ekranı değişmedi (A arka planda açıldı)')
    : bad('arka plan komutu B’nin ekranını değiştirdi', String(hiddenB2));

  // target=_blank: yeni sekme KAYNAK sohbetin kapsamına düşer (K3).
  const beforeA = ((await call('tabs', { chat: CHAT_A })).tabs || []).length;
  const clickA = await call('click', { chat: CHAT_A, ref: '#blank' });
  clickA && clickA.ok ? ok('A: target=_blank bağlantısına tıklandı') : bad('A: bağlantı tıklanamadı', JSON.stringify(clickA).slice(0, 200));
  await sleep(900);
  const afterA = await call('tabs', { chat: CHAT_A });
  ((afterA.tabs || []).length === beforeA + 1 && (afterA.tabs || []).some((t) => t.url.indexOf('yeni=1') >= 0))
    ? ok('target=_blank sekmesi A’nın kapsamında açıldı')
    : bad('target=_blank sekmesi yanlış kapsama düştü', JSON.stringify(afterA).slice(0, 260));
  ((await dockHidden()) === '0|0|0' && (await scopeKey()) === CHAT_B)
    ? ok('arka plandaki tıklama B’nin panelini/kapsamını değiştirmedi (K3)')
    : bad('arka plan tıklaması görünen oturumu bozdu', String(await dockHidden()));

  // ═══════════════ 4. A’ya dönüş: kendi durumu aynen geri gelir (K2) ═══════════════
  await openChat(CHAT_A);
  (await scopeKey()) === CHAT_A
    ? ok('A’ya dönüldü (kapsam A)')
    : bad('A’ya dönüşte kapsam yanlış', await scopeKey());
  const stA2 = await dockState();
  (stA2.visible === true && stA2.active === 'files' && stA2.files && stA2.files.length === 1)
    ? ok('A: dock kendi durumuna döndü (dosya sekmesi önde)')
    : bad('A: dock durumu geri gelmedi', JSON.stringify(stA2).slice(0, 260));
  const tabsA3 = await call('tabs', { chat: CHAT_A });
  (tabsA3 && tabsA3.device === 'ipad' && (tabsA3.tabs || []).some((t) => t.url.indexOf('kapsam=A') >= 0))
    ? ok('A: sekmeler + cihaz aynen geri geldi')
    : bad('A: sekme/cihaz geri gelmedi', JSON.stringify(tabsA3).slice(0, 240));

  // Arka plandaki A için kare alınabilir (yüzey ödünç alınır) ve B durumu bozulmaz.
  await openChat(CHAT_B);
  const shotA = await call('shot', { chat: CHAT_A, name: 'kapsam-a' });
  shotA && shotA.ok && shotA.scope === CHAT_A
    ? ok('B görünürken A’nın karesi alındı (yüzey ödünç)')
    : bad('arka plan karesi alınamadı', JSON.stringify(shotA).slice(0, 240));
  const hiddenB3 = await dockHidden();
  hiddenB3 === '0|0|0' ? ok('kare alma B’nin panelini açık bırakmadı') : bad('kare alma B panelini açtı', String(hiddenB3));

  // ═══════════════ 5. Kalıcılık (K4): disk ═══════════════
  await sleep(600); // debounce'lı yazma otursun
  const diskA = storeChat(CHAT_A);
  const diskB = storeChat(CHAT_B);
  const aTabs = (diskA.browser && diskA.browser.tabs) || [];
  aTabs.some((u) => String(u).indexOf('kapsam=A') >= 0)
    ? ok('diske: A’nın sekme adresleri sohbete yazıldı')
    : bad('diske: A’nın sekmeleri yazılmadı', JSON.stringify(aTabs).slice(0, 200));
  (diskA.panel && diskA.panel.files && Array.isArray(diskA.panel.files.tabs) && diskA.panel.files.tabs.length === 1)
    ? ok('diske: A’nın dosya sekmesi yolu sohbete yazıldı')
    : bad('diske: A’nın dosya sekmesi yazılmadı', JSON.stringify(diskA.panel || {}).slice(0, 200));
  (!diskA.panel || !('visible' in diskA.panel))
    ? ok('diske: GÖRÜNÜRLÜK yazılmadı (K4: bellek)')
    : bad('diske: görünürlük yazıldı', JSON.stringify(diskA.panel));
  const bTabs = (diskB.browser && diskB.browser.tabs) || [];
  !bTabs.some((u) => String(u).indexOf('kapsam=A') >= 0)
    ? ok('diske: B’ye A’nın sekmeleri yazılmadı')
    : bad('diske: B’ye A sekmeleri yazıldı', JSON.stringify(bTabs).slice(0, 200));
  (diskA.browser && /^persist:remona-chat-/.test(String(diskA.browser.partition || '')))
    ? ok('diske: A’nın kalıcı profili sohbete yazıldı')
    : bad('diske: A profili yazılmadı', JSON.stringify(diskA.browser || {}).slice(0, 200));

  // ═══════════════ 6. Yeniden açılış (K4): panelsiz başlar, içerik geri gelir ═══════════════
  try { child.kill(); } catch { /* yoksay */ }
  await sleep(1500);
  pending.clear();
  await boot();
  const stFresh = await dockState();
  (stFresh.visible === false)
    ? ok('yeniden açılış: uygulama PANELSİZ başladı (K4)')
    : bad('yeniden açılışta panel açık geldi', JSON.stringify(stFresh).slice(0, 200));
  await openChat(CHAT_A);
  (await scopeKey()) === CHAT_A
    ? ok('yeniden açılış: A kapsamı kuruldu')
    : bad('yeniden açılış: A kapsamı kurulmadı', await scopeKey());
  const reP = await call('panel', { chat: CHAT_A, open: true });
  reP && reP.ok ? ok('yeniden açılış: A paneli açıldı') : bad('yeniden açılış: panel açılamadı', JSON.stringify(reP).slice(0, 200));
  const reTabs = await call('tabs', { chat: CHAT_A });
  (reTabs && reTabs.device === 'ipad' && (reTabs.tabs || []).some((t) => t.url.indexOf('kapsam=A') >= 0))
    ? ok('yeniden açılış: A’nın sekmeleri + cihazı geri geldi')
    : bad('yeniden açılış: sekme/cihaz geri gelmedi', JSON.stringify(reTabs).slice(0, 260));
  const reDock = await dockState(CHAT_A);
  (reDock.files && reDock.files.length === 1 && reDock.files[0].path.indexOf('a.txt') > 0)
    ? ok('yeniden açılış: A’nın dosya sekmesi yolu geri geldi')
    : bad('yeniden açılış: dosya sekmesi geri gelmedi', JSON.stringify(reDock).slice(0, 260));

  pageErrors.length ? bad('renderer istisnası: ' + pageErrors.slice(0, 3).join(' | ')) : ok('renderer istisnası yok');
} catch (e) {
  bad('test çalıştırılamadı', String((e && e.message) || e));
} finally {
  try { child.kill(); } catch { /* yoksay */ }
  try { site.close(); } catch { /* yoksay */ }
}

console.log('\n=== dockscope-check ===');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  - ' + r.extra : ''}`);
const failed = results.filter((x) => !x.pass);
if (failed.length) {
  console.log('\n--- uygulama günlüğü (son 2000) ---');
  console.log(appLog.slice(-2000));
  console.log('\ntemp dizin: ' + tmp);
}
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exitCode = failed.length ? 1 : 0;
