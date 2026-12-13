#!/usr/bin/env node
// reMona — sol menüdeki "proje aç" yolunun doğrulaması (regresyon kapısı).
//
// Bildirilen hata: sol menüde proje açma düğmesi çalışmıyor. Ölçülen iki ayrı
// kusur var:
//   1) BOŞ KURULUM: hiç proje/sohbet yokken liste yalnız bir metin yazıyor;
//      "Projeler" bölümü ve + düğmesi hiç çizilmiyor → sol menüde proje açma
//      yolu YOK (kullanıcı yalnız besteci klasör düğmesine mahkûm).
//   2) PROJE VARKEN: "Projeler" başlığındaki + düğmesi diyaloğu açmıyor;
//      tıklama, düğmenin içinde durduğu başlığın KATLAMA tıklamasına dönüşüyor.
//      Sebep kod sırası: delege tıklama zincirinde `toggleProjectsSection`
//      kontrolü `newProject` kontrolünden ÖNCE gelir ve closest() düğmenin
//      ATASINI (başlığı) yakalar.
//
 // ZCode sözleşmesi (canlı ölçüm, Computer Use / kimi-cu a11y ağacı, 248px
 // kenar çubuğu): "Projects" başlığı ÜÇ parçadır — sıralama etiketi + AYRI
 // "Collapse all projects" düğmesi + AYRI "New project" düğmesi (ikisi de
 // 15x15 ve HOVER BEKLEMEDEN görünür). Proje satırı: ad + "More"/"Show files"/
 // "New task". "New project" → "Create project" diyaloğu: Project name +
 // Device combo + "Source folders" ("Choose folder") + Cancel/Create project.
 // Bu yüzden düğmeler katlama hedefinin KARDEŞİ olmalı; içinde kalırlarsa
 // işleyici sırası onları kurtarmak zorundadır (aşağıdaki iddialar ikisini de
 // ölçer: + diyaloğu açar · etiket ve BOŞ alan katlar).
 //
 // TUZAK: boş mağazada ilk açılış sihirbazı #modalOnboard açılır ve tüm sol
 // menünün üstünü kapatır; kenar çubuğunu ölçen her kapı önce onu geçmelidir,
 // yoksa "düğme farenin altında değil — modal-mask" gibi YANLIŞ kırmızı verir.
 // TUZAK 2: .cl-section flex + align-items:center olduğundan boş .grow
 // span'ının yüksekliği 0'dır; başlığın dikey ortasındaki elementFromPoint
 // .grow'u değil CONTAINER'ı verir — bu yüzden katlama eylemi container'da da
 // durur ve "boş alan" iddiası oraya tıklar.
 //
// Kapı gerçek uygulamayı izole userData ile başlatır; hover ve tıklama CDP'den
// gerçek fare olayıyla gönderilir (JS .click() delege yolunu atlar).
//
// Kullanım: node tools/proj-open-check.mjs     (bitince PASS/FAIL)
'use strict';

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

// project-folder-check 9453, proj-hover-check 9452 kullanır; 9454 boş.
const CDP_PORT = Number(process.env.PROJ_OPEN_CDP_PORT || 9454);
const tmp = mkdtemp('remona-proj-open-');
const userDataDir = path.join(tmp, 'userData');
const storeDir = path.join(userDataDir, 'remona-desktop');
const wsDir = path.join(tmp, 'ilk-proje');
const openDir = path.join(tmp, 'acilan-klasor');
const modalDir = path.join(tmp, 'diyalog-klasoru');
for (const d of [userDataDir, storeDir, wsDir, openDir, modalDir]) fs.mkdirSync(d, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const ok = (name, extra = '') => console.log('PASS ' + name + (extra ? ' — ' + extra : ''));
const bad = (name, extra = '') => { fails.push(name); console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); };
const baseName = (dir) => dir.split(/[\\/]/).filter(Boolean).pop();

const BASE_CONFIG = {
  workspace: wsDir, permMode: 'full',
  activeScreen: 'agent', subagents: { auto: false, max: 3 },
  egress: { autoStart: false, mode: 'manual', manualUrls: [] },
};

let app = null;
let ws = null;
let appLog = '';
let msgId = 0;
const pending = new Map();

// Her senaryo temiz bir kayıtla başlar: proje sayıları ancak o zaman anlamlı.
function resetStore(extra = {}) {
  fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
    version: 1, savedAt: Date.now(),
    config: { ...BASE_CONFIG },
    chats: extra.chats || [],
    projects: extra.projects || [],
  }, null, 2), 'utf8');
}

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

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); } }, 60000);
  });
}
// Desteklenmeyen CDP yöntemleri (Page.bringToFront gibi) denetimi düşürmesin.
function sendQuiet(method, params = {}) {
  return send(method, params).catch(() => null);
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
// Gerçek fare: mousePressed/mouseReleased delege tıklama dinleyicisinden geçer.
async function mouseClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await sleep(120);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(600);
}
// :hover durumu pencere önde değilken güncellenmeyebilir (CDP fare olayı
// gönderilse bile). Bu durumda düğmenin hover'da kazandığı pointer-events
// kuralları enjekte edilir; TIKLAMA yine gerçek fare olayıdır, yalnız görünürlük
// hazırlanır. Enjeksiyon kullanıldıysa rapora not düşülür (gizlenmez).
const HOVER_FORCE_ID = 'remona-check-hover-force';
async function forceHoverStyles(sel) {
  await ev(`(() => {
    if (document.getElementById(${JSON.stringify(HOVER_FORCE_ID)})) return 1;
    const st = document.createElement('style');
    st.id = ${JSON.stringify(HOVER_FORCE_ID)};
    st.textContent = ${JSON.stringify(sel)} + ' { opacity: 1 !important; pointer-events: auto !important; visibility: visible !important; }';
    document.head.appendChild(st);
    return 1;
  })()`);
  await sleep(150);
}
async function hitTest(sel, x, y) {
  return ev(`(() => {
    const el = document.elementFromPoint(${x}, ${y});
    if (!el) return 'none';
    const t = el.closest(${JSON.stringify(sel)});
    return t ? 'self' : String(el.className || el.tagName);
  })()`);
}
// Bir öğenin merkezini ölç ve gerçek fareyle tıkla; hit-test sonucunu da döndür.
async function clickSelector(sel, opts = {}) {
  const box = await ev(`(() => {
    const b = document.querySelector(${JSON.stringify(sel)});
    if (!b) return '';
    const r = b.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
      w: Math.round(r.width), h: Math.round(r.height) });
  })()`);
  if (!box) return null;
  const p = JSON.parse(box);
  let under = await hitTest(sel, p.x, p.y);
  let forced = false;
  if (under !== 'self' && opts.forceHover) {
    await forceHoverStyles(opts.forceHover);
    under = await hitTest(sel, p.x, p.y);
    forced = true;
    // Fare önce hedefin üzerine gider: gerçek kullanıcı da böyle yapar.
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none' });
    await sleep(200);
  }
  await mouseClick(p.x, p.y);
  return { ...p, under, forced };
}
const modalOpen = () => ev(`!document.querySelector('#modalProject').classList.contains('hidden') ? 1 : 0`);
const sectionOpen = () => ev(`(() => { const h = document.querySelector('#chatList .proj-head'); return h && h.classList.contains('open') ? 1 : 0; })()`);
const projCount = () => ev(`document.querySelectorAll('#chatList .proj-row').length`);

async function bootApp(pickDirs) {
  await shutdown();
  const env = { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' };
  // Native klasör seçici CDP'den açılamaz; preload yalnız bu ortam değişkeni
  // varken window.remonaTest.pickFolder kancasını açar (üretim yüzeyi aynı).
  if (pickDirs && pickDirs.length) env.REMONA_TEST_PICK_DIRS = pickDirs.join('|');
  else delete env.REMONA_TEST_PICK_DIRS;
  appLog = '';
  app = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout.on('data', (d) => { appLog += String(d); });
  app.stderr.on('data', (d) => { appLog += String(d); });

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
  // Hover (:hover) ve elementFromPoint ancak sayfa önde/odaktayken güncellenir.
  // Pencere başka bir uygulamanın arkasında açılırsa + düğmesi "farenin altında
  // değil" gibi YANLIŞ bir sonuç verir; ikisi de burada zorlanır.
  await sendQuiet('Page.bringToFront');
  await sendQuiet('Emulation.setFocusEmulationEnabled', { enabled: true });

  await waitFor(`!!document.querySelector('#composer')`, { label: 'uygulama kabuğu' });
  await waitFor(`!!window.RemonaI18N`, { timeout: 8000, label: 'i18n motoru' }).catch(() => {});
  await ev(`window.RemonaI18N ? (window.RemonaI18N.setLang('tr'), 1) : 0`);
  await sleep(250);
  await ev(`document.querySelector('#screenSwitch [data-screen="agent"]').click(), true`);
  await sleep(500);
  // Açılış katmanı kapanmadan hover/hit-test ölçümü yanıltıcı olur.
  await waitFor(`(() => { const b = document.querySelector('#boot'); return b && b.hidden ? 1 : 0; })()`,
    { timeout: 10000, label: 'açılış katmanı kapandı' }).catch(() => {});
  await sleep(300);
  await dismissOnboarding();
}

// Boş mağazada ilk açılış sihirbazı (#modalOnboard) tüm sol menünün üstünü
// kapatır: sihirbaz açıkken kenar çubuğundaki hiçbir hedef tıklanamaz. Gerçek
// kullanıcı da önce onu geçer, bu yüzden kapı da geçer — ama sonucu raporlar.
async function dismissOnboarding() {
  const open = await ev(`(() => { const m = document.querySelector('#modalOnboard');
    return m && !m.classList.contains('hidden') ? 1 : 0; })()`);
  if (!open) return 0;
  await ev(`(() => { const j = document.querySelector('#modalOnboard [data-objob]'); if (j) j.click(); return 1; })()`);
  for (let i = 0; i < 5; i++) {
    const step = await ev(`(() => {
      const d = document.querySelector('#obDone');
      if (d && !d.hidden) { d.click(); return 2; }
      const n = document.querySelector('#obNext');
      if (n && !n.hidden) { n.click(); return 1; }
      return 0; })()`);
    await sleep(450);
    if (!step || step === 2) break;
  }
  await sleep(700);
  const still = await ev(`(() => { const m = document.querySelector('#modalOnboard');
    return m && !m.classList.contains('hidden') ? 1 : 0; })()`);
  still
    ? bad('ilk açılış sihirbazı kapanmıyor — sol menü erişilemez kalıyor')
    : ok('ilk açılış sihirbazı geçilebiliyor (sol menü erişilebilir)');
  return 1;
}

async function shutdown() {
  try { ws && ws.close(); } catch { /* yoksay */ }
  ws = null;
  if (app) { try { app.kill(); } catch { /* yoksay */ } }
  app = null;
  await sleep(900); // CDP portu boşalsın
}

let exitCode = 0;
try {
  // ═══ senaryo 1: boş kurulum — sol menüde proje açma yolu var mı ═══
  resetStore();
  await bootApp([openDir]);

  const emptyList = await ev(`(() => {
    const l = document.querySelector('#chatList');
    return JSON.stringify({
      text: (l.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
      head: !!l.querySelector('.proj-head'),
      cta: !!l.querySelector('[data-act="newProject"],[data-act="newProjectQuick"]'),
    });
  })()`);
  const el = JSON.parse(emptyList);
  el.head ? ok('boş kurulumda "Projeler" başlığı çiziliyor') : bad('boş kurulumda "Projeler" başlığı YOK', el.text);
  el.cta ? ok('boş kurulumda sol menüde proje açma düğmesi var')
         : bad('boş kurulumda sol menüde proje açma yolu YOK (yalnız metin)', el.text);

  if (el.cta) {
    // Yeni kurulumda kullanıcının gördüğü ilk yol boş durumdaki "Proje aç"
    // satırıdır; başlıktaki + ikinci yol. Tıklamadan ÖNCE üstte açık bir
    // katman varsa adı rapora yazılır (yoksa "farenin altında değil" tanısız kalır).
    const mask = await ev(`(() => {
      const m = document.querySelector('.modal-mask:not(.hidden)');
      if (!m) return '';
      return String(m.className) + ' :: ' +
        ((m.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 90));
    })()`);
    const r = await clickSelector('#chatList .proj-more[data-act="newProject"]')
      || await clickSelector('#chatList .proj-head [data-act="newProject"]');
    r && r.under === 'self'
      ? ok('proje açma düğmesi farenin hedefi', r.w + 'x' + r.h)
      : bad('proje açma düğmesi farenin altında değil',
        (r ? String(r.under) : 'düğme yok') + (mask ? ' · üstte açık katman: ' + mask : ''));
    // Hızlı yol klasörü doğrudan projeye çevirir; diyalog yolu modal açar.
    // Tıklama, sihirbaz kapanırken gelen yeniden çizime denk gelirse yutulabilir
    // (ölçüldü: aynı kod bir koşuda geçti, bir koşuda düştü). Kullanıcı da bu
    // durumda yeniden tıklar; kapı bir kez yeniden dener, sonra karar verir.
    const settled = async () => (await waitFor(
      `(document.querySelectorAll('#chatList .proj-row').length >= 1
        || !document.querySelector('#modalProject').classList.contains('hidden')) ? 1 : 0`,
      { timeout: 6000, label: 'proje açıldı' }).catch(() => 0));
    let opened = await settled();
    let retried = false;
    if (!opened) { retried = true; await mouseClick(r.x, r.y); opened = await settled(); }
    const created = await ev(`document.querySelectorAll('#chatList .proj-row').length >= 1 ? 1 : 0`);
    opened
      ? ok('boş kurulumda proje açma düğmesi projeyi açtı',
        (created ? 'satır oluştu' : 'diyalog açıldı') + (retried ? ' (ikinci tıklamada)' : ''))
      : bad('boş kurulumda proje açma düğmesi hiçbir şey açmadı', 'ne proje satırı ne diyalog');
  }

  // ═══ senaryo 2: proje varken — başlıktaki + diyaloğu açmalı ═══
  resetStore({
    projects: [{ id: 'pdemo', name: 'Demo Proje', path: wsDir, createdAt: Date.now(), collapsed: false }],
    chats: [{
      id: 'cdemo', title: 'Demo görev', mode: 'agent', projectId: 'pdemo',
      workspace: wsDir, permMode: 'full',
      messages: [], createdAt: Date.now(), updatedAt: Date.now(),
    }],
  });
  await bootApp([modalDir]);
  await waitFor(`!!document.querySelector('#chatList .proj-head')`, { timeout: 12000, label: 'Projeler bölümü' });

  const addLabel = await ev(`(() => {
    const b = document.querySelector('#chatList .proj-head [data-act="newProject"]');
    return b ? (b.getAttribute('aria-label') || b.title || 'var') : '';
  })()`);
  addLabel ? ok('Projeler başlığında yeni proje (+) düğmesi var', addLabel)
           : bad('Projeler başlığında + düğmesi yok');

  // Düğme hover ile görünür: önce başlığın üzerine gel, sonra ölç.
  const headPt = JSON.parse(await ev(`(() => {
    const h = document.querySelector('#chatList .proj-head');
    const r = h.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + 24), y: Math.round(r.top + r.height / 2) });
  })()`));
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: headPt.x, y: headPt.y, button: 'none' });
  await sleep(350);

  const openBefore = await sectionOpen();
  const hit = await clickSelector('#chatList .proj-head [data-act="newProject"]',
    { forceHover: '#chatList .proj-head .cl-add' });
  if (!hit) throw new Error('+ düğmesi ölçülemedi');
  hit.under === 'self'
    ? ok('+ düğmesi gerçek farenin hedefi', hit.w + 'x' + hit.h + (hit.forced ? ' (hover durumu ortam için zorlandı)' : ''))
    : bad('+ düğmesi farenin altında değil', String(hit.under));

  const modalAfterPlus = await modalOpen();
  const openAfterPlus = await sectionOpen();
  modalAfterPlus
    ? ok('+ tıklaması proje diyaloğunu açtı')
    : bad('+ tıklaması proje diyaloğunu AÇMADI (bildirilen hata)',
      'bölüm open: ' + openBefore + ' → ' + openAfterPlus);
  openAfterPlus === openBefore
    ? ok('+ tıklaması Projeler bölümünü katlamadı')
    : bad('+ tıklaması bölüm katlamasına dönüştü', openBefore + ' → ' + openAfterPlus);

  // ── diyalogdan gerçek proje açılışı (uçtan uca) ──
  if (modalAfterPlus) {
    const title = await ev(`(document.querySelector('#projEditorTitle') || {}).textContent || ''`);
    title === 'Yeni proje' ? ok('diyalog başlığı "Yeni proje"') : bad('diyalog başlığı yanlış', title);

    await ev(`(() => { document.querySelector('#projEditorName').value = 'Açılan Proje'; return 1; })()`);
    const added = await ev(`(() => { const b = document.querySelector('#projEditorAdd'); if (!b) return 0; b.click(); return 1; })()`);
    added ? ok('"Klasör ekle" düğmesi var') : bad('"Klasör ekle" düğmesi yok');
    await waitFor(`document.querySelectorAll('#projEditorRoots .pm-root').length === 1`,
      { timeout: 12000, label: 'kaynak klasör listeye düştü' })
      .then(() => ok('seçilen klasör kaynak listesine eklendi', baseName(modalDir)))
      .catch((e) => bad('klasör kaynak listesine eklenmedi', String(e.message)));

    await ev(`document.querySelector('#projEditorSave').click(), true`);
    await sleep(900);
    const created = JSON.parse(await ev(`(() => {
      const rows = Array.from(document.querySelectorAll('#chatList .proj-row'));
      const hit = rows.find((r) => (r.querySelector('.proj-name') || {}).textContent.trim() === 'Açılan Proje');
      return JSON.stringify({ count: rows.length, hit: !!hit,
        hidden: document.querySelector('#modalProject').classList.contains('hidden') });
    })()`));
    (created.hit && created.hidden)
      ? ok('kaydet yeni proje satırını oluşturdu ve diyaloğu kapattı', 'proje sayısı=' + created.count)
      : bad('kaydet projeyi oluşturmadı / diyalog açık kaldı', JSON.stringify(created));
  }

  // ── Esc diyaloğu kapatıyor mu (kilitlenme yok) ──
  if (await modalOpen()) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(500);
    (await modalOpen()) ? bad('Esc proje diyaloğunu kapatmadı') : ok('Esc proje diyaloğunu kapatıyor');
  }

  // ── başlığın etiketi ve BOŞ orta alanı hâlâ katlıyor mu ──
  // (eylem düğmeleri katlama hedefinin içinde kaldığı için sıralama düzeltmesi
  //  bu iki yolu bozmamalı; boş alan = düğmeler dışında kalan her yer)
  const HEAD_LABEL = '#chatList .proj-head [role="button"][data-act="toggleProjectsSection"]';
  for (const [name, sel] of [['etiket', HEAD_LABEL], ['boş alan', '#chatList .proj-head .grow']]) {
    const before = await sectionOpen();
    // Boş şerit sıfır yükseklikte olabilir: tıklama noktası başlığın dikey
    // ortasından alınır (gerçek kullanıcı da oraya basar).
    const box = await ev(`(() => {
      const h = document.querySelector('#chatList .proj-head');
      const t = document.querySelector(${JSON.stringify(sel)});
      if (!h || !t) return '';
      const hr = h.getBoundingClientRect(), tr = t.getBoundingClientRect();
      const y = Math.round(hr.top + hr.height / 2);
      const x = Math.round(${JSON.stringify(sel.endsWith('.grow'))} && tr.width === 0
        ? tr.left + 4 : tr.left + tr.width / 2);
      return JSON.stringify({ x, y });
    })()`);
    if (!box) { bad('başlık ' + name + ' hedefi bulunamadı'); continue; }
    const pt = JSON.parse(box);
    const under = await hitTest('#chatList .proj-head', pt.x, pt.y);
    await mouseClick(pt.x, pt.y);
    const after = await sectionOpen();
    after !== before
      ? ok('başlık ' + name + ' tıklaması bölümü katlıyor', before + ' → ' + after)
      : bad('başlık ' + name + ' tıklaması bölümü katlamıyor', before + ' → ' + after + ' · hedef: ' + String(under));
    if (after !== before) await mouseClick(pt.x, pt.y); // eski duruma dön
  }

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const shotFile = path.join(appDir, 'artifacts', 'proj-open.png');
  fs.mkdirSync(path.dirname(shotFile), { recursive: true });
  fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
  console.log('ekran görüntüsü: ' + shotFile);
} catch (e) {
  bad('senaryo çalıştırılamadı', String((e && e.message) || e));
  if (appLog) console.log('--- uygulama günlüğü (son 800) ---\n' + appLog.slice(-800));
} finally {
  await shutdown();
}

exitCode = fails.length ? 1 : 0;
console.log(fails.length ? `\n${fails.length} FAIL` : '\nTÜMÜ GEÇTİ');
process.exit(exitCode);
