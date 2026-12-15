#!/usr/bin/env node
// browserlink-check — AJANIN TARAYICI KANALININ uçtan uca kanıtı.
//
// Ne sınar: `main.js` → `preload.js` → `renderer/app.js` → `RemonaBrowser.exec`
// zinciri. Bu zincirin ORTASI (ana süreç ← renderer istek/yanıt) daha önce
// ÖLÜ KODDU (`onBrowserCmd` ne preload'da ne main'de vardı); ajan bu yüzden
// tarayıcıya hiç ulaşamıyordu. Test, ajanın kullandığı YÖNÜ (renderer→main→
// renderer) `window.remona.browserCall` üzerinden sürer ve sonucun gerçekten
// panelde yansıdığını kanıtlar.
//
// Neden ayrı bir dosya: `ide-check` uzun ve bu ortamda zaten kararsız; bu
// kapı tek bir sözleşmeyi hedefler, hızlıdır ve kararsızlığın kaynağı değildir.
//
// Kullanım: node tools/browserlink-check.mjs
//          BROWSERLINK_CDP_PORT=9444  (çakışma olursa)
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';
// Arayüz etiketleri iddia edilir ("Çerez"): ürünün varsayılan dili İngilizce
// olduğu için kaynak dil sabitlenir (bkz. tools/lang-pin.mjs, docs/I18N.md).
import './lang-pin.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const electronPath = require('electron');

const CDP_PORT = Number(process.env.BROWSERLINK_CDP_PORT || 9444);
const tmp = mkdtemp('remona-browserlink-');
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sahte site: "Merhaba" yazan bir giriş + buton. Kanıt zincirinin hedefi.
const SITE_HTML = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Tarayıcı Testi</title></head>
<body><h1 id="baslik">Merhaba Dunya</h1>
<button id="dugme" onclick="document.getElementById('cikti').textContent='tiklandi'">Tıkla</button>
<div id="cikti">bekliyor</div>
<input id="ad" placeholder="ad"></body></html>`;

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(SITE_HTML);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const siteUrl = `http://127.0.0.1:${site.address().port}/`;

// Mağaza: tek bir "custom" sağlayıcı (kullanıcı girişi olmadan geçsin).
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  config: {
    permMode: 'full', activeScreen: 'agent', workspace: workspaceDir,
    subagents: { auto: false, max: 3 },
    browser: { width: 460, url: siteUrl },
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats: [], projects: [],
}, null, 2), 'utf8');

const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
child.stdout.on('data', (d) => { appLog += String(d); });
child.stderr.on('data', (d) => { appLog += String(d); });

async function findPage() {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
      if (page) return page;
    } catch { /* henüz açılmadı */ }
    await sleep(700);
  }
  throw new Error('CDP sayfası açılmadı (60 sn)');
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
    }, 45000);
  });
}
async function attach() {
  const page = await findPage();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
  ws.addEventListener('message', (e) => {
    let m = null;
    try { m = JSON.parse(e.data); } catch { return; }
    const job = pending.get(m.id);
    if (!job) return;
    pending.delete(m.id);
    if (m.error) job.reject(new Error(String((m.error && m.error.message) || m.error)));
    else job.resolve(m.result || {});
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

// call — AJANIN KULLANDIGI YÖN. Renderer → main → renderer.
const call = (cmd, params) => ev(
  `window.remona.browserCall(${JSON.stringify(cmd)}, ${JSON.stringify(params || {})}).then((r) => JSON.stringify(r))`
).then((raw) => {
  try { return JSON.parse(String(raw)); } catch { return { ok: false, error: 'geçersiz yanıt: ' + String(raw).slice(0, 200) }; }
});

try {
  await attach();
  // Panel hazır mı (renderer yüklenmesi + RemonaBrowser yüklenmesi).
  await waitFor(`window.RemonaBrowser ? 1 : 0`, { timeout: 40000, label: 'RemonaBrowser yüklendi' });
  ok('renderer tarayıcı panelini yükledi');

  // 1) Kanal açık mı: yardımcı komut (webview gerektirmez).
  const tabs0 = await call('tabs', {});
  tabs0 && tabs0.ok
    ? ok('kanal: `tabs` komutu ana süreç üzerinden yanıt döndü')
    : bad('kanal: `tabs` yanıt vermedi', JSON.stringify(tabs0).slice(0, 200));

  // 2) Panel açma (kullanıcı da görsün) + gezinme.
  const panel = await call('panel', { open: true });
  panel && panel.ok ? ok('kanal: panel açıldı') : bad('kanal: panel açılamadı', JSON.stringify(panel).slice(0, 200));

  const go = await call('goto', { url: siteUrl });
  go && go.ok
    ? ok('kanal: `goto` gerçek sayfayı yükledi')
    : bad('kanal: `goto` başarısız', JSON.stringify(go).slice(0, 300));

  const live = await waitFor(
    `(() => { const s = window.RemonaBrowser.status(); return (s.alive && s.ready && !s.loading && s.url === ${JSON.stringify(siteUrl)}) ? 1 : 0; })()`,
    { timeout: 40000, label: 'panelde canlı sayfa' }
  ).catch(() => 0);
  live ? ok('kanal: panel durumu canlı sayfayı gösteriyor') : bad('panelde sayfa canlı değil');

  // 3) Okuma: state gerçek DOM'dan öğe ref'leri döndürmeli.
  const state = await call('state', {});
  const elements = (state && state.elements) || [];
  const hasButton = elements.some((e) => /dugme|Tıkla/i.test(String(e.label || '') + String(e.ref || '')) || /button/i.test(String(e.tag || '')));
  state && state.ok
    ? ok('kanal: `state` gerçek DOM okuması döndü')
    : bad('kanal: `state` okunamadı', JSON.stringify(state).slice(0, 300));
  elements.length ? ok(`kanal: ${elements.length} etkileşimli öğe listelendi`) : bad('kanal: öğe listesi boş');
  hasButton ? ok('kanal: buton ref\'i listede') : bad('kanal: buton öğesi bulunamadı', JSON.stringify(elements.slice(0, 5)));

  // 4) Eylem: ref ile tıkla → DOM DEĞİŞMELİ (göz→eylem→göz).
  const btn = elements.find((e) => /button/i.test(String(e.tag || '')));
  if (btn && btn.ref) {
    const click = await call('click', { ref: btn.ref });
    click && click.ok ? ok('kanal: `click` (ref) çalıştı') : bad('kanal: `click` başarısız', JSON.stringify(click).slice(0, 200));
    const after = await waitFor(
      `window.RemonaBrowser.exec('eval', { js: "document.getElementById('cikti').textContent" }).then((r) => (r && r.value === 'tiklandi') ? 1 : 0)`,
      { timeout: 15000, label: 'tıklama sonrası DOM' }
    ).catch(() => 0);
    after ? ok('kanal: tıklama DOM\'u gerçekten değiştirdi') : bad('tıklama DOM\'u değiştirmedi');
  } else {
    bad('kanal: tıklanacak buton ref\'i bulunamadı');
  }

  // 5) Yazma: type gerçek input değerini yazmalı.
  const input = elements.find((e) => /input/i.test(String(e.tag || '')));
  if (input && input.ref) {
    await call('type', { ref: input.ref, text: 'reMona' });
    const val = await ev(`window.RemonaBrowser.exec('eval', { js: "document.getElementById('ad').value" }).then((r) => String((r && r.value) || ''))`).catch(() => '');
    val === 'reMona' ? ok('kanal: `type` input değerini yazdı') : bad('type değeri yazmadı', String(val).slice(0, 80));
  } else {
    bad('kanal: yazılacak input ref\'i bulunamadı');
  }

  // 6) Sekme yönetimi + kapsam.
  const opened = await call('tab_open', { url: siteUrl + '?sekme=2' });
  const tabCount = opened && Array.isArray(opened.tabs) ? opened.tabs.length : -1;
  tabCount >= 2 ? ok('kanal: `tab_open` ikinci sekmeyi açtı') : bad('tab_open çalışmadı', JSON.stringify(opened).slice(0, 200));
  const scoped = await call('tabs', { chat: 'kanal-testi' });
  scoped && scoped.ok && scoped.scope === 'kanal-testi'
    ? ok('kanal: `chat` ile kapsam (sohbet sandbox\'ı) seçilebiliyor')
    : bad('kapsam seçimi çalışmadı', JSON.stringify(scoped).slice(0, 200));

  // Kapsam izolasyonu: hedefli komut YALNIZ hedef kapsamı değiştirir.
  const devScope = await call('device', { device: 'iphone12', chat: 'kanal-testi' });
  const devHere = await call('tabs', {});
  (devScope && devScope.ok && devScope.device === 'iphone12' && devHere && devHere.device === 'desktop')
    ? ok('kanal: `device` yalnız hedef kapsamı değiştirir (kapsamlar karışmaz)')
    : bad('cihaz kapsamlar arası sızdı', JSON.stringify({ devScope, devHere }).slice(0, 300));
  // Arka plan kapsamı: görünen sohbetin paneli/pencere durumu değişmez.
  const bgPanel = await call('panel', { chat: 'kanal-testi', open: true });
  (bgPanel && bgPanel.ok && bgPanel.background === true && bgPanel.visible === false
    && (await call('tabs', {})).device === 'desktop')
    ? ok('kanal: arka plan kapsamı açılırken görünen kapsam değişmez')
    : bad('arka plan komutu görünen kapsamı bozdu', JSON.stringify(bgPanel).slice(0, 260));
  // Arka plan kapsamının karesi alınabilir (panel ekranda değilken yüzey ödünç alınır).
  const bgShot = await call('shot', { chat: 'kanal-testi', name: 'kanal-kapsam' });
  bgShot && bgShot.ok && bgShot.scope === 'kanal-testi'
    ? ok('kanal: arka plan kapsamından kare alındı')
    : bad('arka plan karesi alınamadı', JSON.stringify(bgShot).slice(0, 240));

  // 7) Bilinmeyen komut anlaşılır hata vermeli (sessiz sahte sonuç yok).
  const bogus = await call('bilinmeyen_komut', {});
  bogus && bogus.ok === false && String(bogus.error || '').length
    ? ok('kanal: bilinmeyen komut anlaşılır hata döndürdü')
    : bad('bilinmeyen komut sessizce geçti', JSON.stringify(bogus).slice(0, 200));
  // 8) Ekran görüntüsü: ajanın göreceği kare.
  const shot = await call('shot', { inline: true, name: 'kanal' });
  shot && shot.ok && String(shot.dataUrl || '').startsWith('data:image/')
    ? ok('kanal: `shot` modele gönderilecek kareyi döndürdü')
    : bad('shot karesi dönmedi', JSON.stringify(shot).slice(0, 200));

  // 9) Ref'li (annotated) kare: kareye çizilen kutular modele ref verir, model
  //    koordinat tahmin etmek yerine ref ile tıklar (browser-use yaklaşımı).
  const ann = await call('shot', { annotate: true, inline: true, name: 'kanal-annotate' });
  ann && ann.ok && ann.annotated === true && Array.isArray(ann.marks) && ann.marks.length > 0
    ? ok(`kanal: ref'li kare çizildi (${ann.marks.length} öğe)`)
    : bad('ref\'li kare çizilmedi', JSON.stringify(ann ? { ok: ann.ok, annotated: ann.annotated, marks: (ann.marks || []).length, error: ann.error } : ann).slice(0, 200));
  ann && String(ann.dataUrl || '').startsWith('data:image/png')
    ? ok("kanal: ref'li kare PNG olarak döndü")
    : bad("ref'li kare PNG değil", String(ann && ann.dataUrl).slice(0, 40));
  ann && Array.isArray(ann.marks) && ann.marks.every((m) => /^e\d+$/.test(String(m.ref || '')))
    ? ok("kanal: ref listesi e1/e2 biçiminde")
    : bad('ref listesi biçimi beklenmiyor');
  ann && Array.isArray(ann.marks) && ann.marks.length > 0 && ann.marks.every((m) => m.label !== undefined)
    ? ok("kanal: ref'li kare öğe etiketlerini taşıyor")
    : bad("ref'li kare etiket taşımıyor");

  // 9b) C09 — iki genişlikte canlı kanıt: 390/1280 PNG, önce/sonra; cihaz,
  // sekme ve görünüm durumu DEĞİŞMEZ (CDP emülasyonu temizlenir).
  const pngW = (u) => {
    const m = /^data:image\/png;base64,([\s\S]+)$/.exec(String(u || ''));
    if (!m) return 0;
    const b = Buffer.from(m[1], 'base64');
    return b.length >= 24 ? b.readUInt32BE(16) : 0;
  };
  const viewportsOf = (ev) => (Array.isArray(ev && ev.images) ? ev.images : [])
    .map((im) => pngW(im.dataUrl)).sort((a, b) => a - b).join(',');
  const preTabs = await call('tabs', {});
  const preState = await call('state', {});
  const preActive = preTabs && Array.isArray(preTabs.tabs) ? (preTabs.tabs.find((t) => t.active) || {}).id : '';
  const preDevice = preTabs && preTabs.device;
  const preViewport = preState && preState.viewport ? `${preState.viewport.w}x${preState.viewport.h}` : '';
  const evBefore = await call('evidence', { phase: 'before' });
  evBefore && evBefore.ok && Array.isArray(evBefore.images) && evBefore.images.length === 2
    ? ok('C09: `evidence` before iki kare döndürdü')
    : bad('C09: before iki kare dönmedi', JSON.stringify(evBefore).slice(0, 240));
  viewportsOf(evBefore) === '390,1280'
    ? ok('C09: before PNG gerçek genişlikleri 390/1280')
    : bad('C09: before PNG genişlikleri yanlış', viewportsOf(evBefore) + ' · inner=' + (evBefore && evBefore.images ? evBefore.images.map((i) => i.innerWidth).join('/') : ''));
  const preEls = Array.isArray(preState && preState.elements) ? preState.elements : [];
  const c09Btn = preEls.find((e) => /button/i.test(String(e.tag || ''))) || null;
  if (c09Btn && c09Btn.ref) await call('click', { ref: c09Btn.ref });
  const evAfter = await call('evidence', { phase: 'after' });
  evAfter && evAfter.ok && Array.isArray(evAfter.images) && evAfter.images.length === 2
    ? ok('C09: `evidence` after iki kare döndürdü')
    : bad('C09: after iki kare dönmedi', JSON.stringify(evAfter).slice(0, 240));
  viewportsOf(evAfter) === '390,1280'
    ? ok('C09: after PNG gerçek genişlikleri 390/1280')
    : bad('C09: after PNG genişlikleri yanlış', viewportsOf(evAfter) + ' · inner=' + (evAfter && evAfter.images ? evAfter.images.map((i) => i.innerWidth).join('/') : ''));
  const postTabs = await call('tabs', {});
  const postState = await call('state', {});
  const postActive = postTabs && Array.isArray(postTabs.tabs) ? (postTabs.tabs.find((t) => t.active) || {}).id : '';
  const postDevice = postTabs && postTabs.device;
  const postViewport = postState && postState.viewport ? `${postState.viewport.w}x${postState.viewport.h}` : '';
  postDevice === preDevice && postActive === preActive
    ? ok('C09: cihaz ve aktif sekme değişmedi')
    : bad('C09: cihaz/sekme değişti', JSON.stringify({ preDevice, postDevice, preActive, postActive }));
  postViewport === preViewport
    ? ok('C09: yakalama sonrası görünüm geri döndü')
    : bad('C09: görünüm değişik kaldı', JSON.stringify({ preViewport, postViewport }));

  // 9c) E13 — üç genişlikte görsel regresyon + erişilebilirlik ağacı.
  const visBefore = await call('visual', { phase: 'before' });
  visBefore && visBefore.ok && Array.isArray(visBefore.images) && visBefore.images.length === 3
    ? ok('E13: `visual` before üç kare döndürdü')
    : bad('E13: before üç kare dönmedi', JSON.stringify(visBefore).slice(0, 260));
  const visWidths = (ev) => (Array.isArray(ev && ev.images) ? ev.images : [])
    .map((im) => pngW(im.dataUrl)).sort((a, b) => a - b).join(',');
  visWidths(visBefore) === '390,768,1280'
    ? ok('E13: before PNG gerçek genişlikleri 390/768/1280')
    : bad('E13: before PNG genişlikleri yanlış', visWidths(visBefore));
  visBefore && Array.isArray(visBefore.a11y) && visBefore.a11y.length >= 1
    ? ok('E13: erişilebilirlik ağacı döndü (' + visBefore.a11y.length + ' düğüm)')
    : bad('E13: erişilebilirlik ağacı boş', JSON.stringify(visBefore && visBefore.a11y).slice(0, 120));
  const visAfter = await call('visual', { phase: 'after' });
  visAfter && visAfter.ok && visWidths(visAfter) === '390,768,1280'
    ? ok('E13: after üç genişlikte döndü')
    : bad('E13: after genişlikleri yanlış', JSON.stringify(visAfter).slice(0, 260));
  const visTabs = await call('tabs', {});
  const visState = await call('state', {});
  const visActive = visTabs && Array.isArray(visTabs.tabs) ? (visTabs.tabs.find((t) => t.active) || {}).id : '';
  const visViewport = visState && visState.viewport ? `${visState.viewport.w}x${visState.viewport.h}` : '';
  visTabs && visTabs.device === preDevice && visActive === preActive
    ? ok('E13: cihaz ve aktif sekme değişmedi')
    : bad('E13: cihaz/sekme değişti', JSON.stringify({ preDevice, device: visTabs && visTabs.device, preActive, visActive }));
  visViewport === preViewport
    ? ok('E13: görsel yakalama sonrası görünüm geri döndü')
    : bad('E13: görünüm değişik kaldı', JSON.stringify({ preViewport, visViewport }));

  // 10) Çerez çekmecesi: panelde dördüncü sekme (çerez gözlemi görünür olmalı).
  const ck = JSON.parse(await ev(`(() => {
    const box = document.querySelector('#bpConsoleBox');
    if (!box || box.hidden) { const b = document.querySelector('#bpConsoleBtn'); if (b) b.click(); }
    const t = document.querySelector('#bpTabCookie');
    const bd = document.querySelector('#bpCkBody');
    return JSON.stringify({ tab: !!t, body: !!bd, label: t ? t.textContent.trim() : '' });
  })()`));
  ck.tab ? ok("panel: çerez sekmesi doğdu") : bad('çerez sekmesi yok');
  ck.body ? ok('panel: çerez gövdesi doğdu') : bad('çerez gövdesi yok');
  /Çerez/.test(ck.label) ? ok('panel: çerez sekmesi etiketli') : bad('çerez sekmesi etiketsiz', ck.label);
} catch (e) {
  bad('test çalıştırılamadı', String((e && e.message) || e));
} finally {
  try { child.kill(); } catch { /* yoksay */ }
  try { site.close(); } catch { /* yoksay */ }
}

console.log('\n=== browserlink-check ===');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  - ' + r.extra : ''}`);
const failed = results.filter((x) => !x.pass);
if (failed.length) {
  console.log('\n--- uygulama günlüğü (son 2000) ---');
  console.log(appLog.slice(-2000));
  console.log('\ntemp dizin: ' + tmp);
}
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exitCode = failed.length ? 1 : 0;