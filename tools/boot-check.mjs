#!/usr/bin/env node
// reMona — açılış (boot) dizisi uçtan uca testi.
//
// Gerçek uygulamayı izole bir userData ile açar, sahte bir sağlayıcı ucu
// (OpenAI uyumlu /v1/models) kurar ve dört senaryoyu doğrular:
//   A) sağlıklı sağlayıcı → marka katmanı (işaret + reMona + animasyon,
//      sade: adım/günlük yok) görünür, dizi iki adımı (Bağlantılar · Modeller)
//      ok ile bitirir, katman kapanır
//   B) ilk kurulum (depo boş) → ana sağlayıcı (reMona Platform) tohumlanır;
//      adım "anahtar bekliyor" ile atlanır, Ayarlar kendiliğinden açılmaz,
//      varsayılan model ana sağlayıcının ilk modelidir, sihirbaz görünür
//   C) anahtarı girilmemiş sağlayıcı → "anahtar bekliyor" (hata değil)
//   D) kaçış kapısı: sağlayıcı sınaması askıda → "Beklemeden aç" 4 sn sonra
//      belirir, gerçek tıklama katmanı kapatır, dizi arka plana bırakılır
//
// Not: eski MCP sekmesi senaryosu ve köprü sağlık/MCP koşulları kaldırıldı
// (MCP paneli ve yerel köprü uygulamadan çıkarıldı).
//
// Kullanım: node tools/boot-check.mjs        (bitince çıktı: PASS/FAIL)
//
// Arayüz etiketi iddia edilir ("Onayla ve bağlan", "anahtar bekliyor",
// "Ayarlar → Model ayarları"): kapı kaynak dili (Türkçe) bekler, bu yüzden
// dil sabitlenir. Sabitlenmezse ürünün varsayılan İngilizce arayüzünde
// iddialar düşer — 2026-10-21'de "Onayla ve bağlan" İngilizce sözlüğe
// eklendiği anda bu kapı kırmızıya döndü (kanıtlandı).
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, stripRunAsNode } from './tmp.mjs';
import './lang-pin.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

// ───────────────────────────── sahte sağlayıcı ucu ─────────────────────────

// /v1/models yavaş yanıtlanabilir: yükleme katmanının görünür kalması (A)
// veya sınamanın askıda kalması (D) buna dayanır.
function startMockUpstream({ modelsDelayMs = 250 } = {}) {
  const seen = { models: 0 };
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    const json = (obj) => {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(obj));
    };
    if (url === '/v1/models' || url === '/models') {
      seen.models++;
      setTimeout(() => {
        try { json({ object: 'list', data: [{ id: 'glm-test', display_name: 'Test GLM' }] }); } catch { /* istemci iptal etti */ }
      }, modelsDelayMs);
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

function seedStore(userDataDir, config) {
  const dir = path.join(userDataDir, 'remona-desktop');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    config: { workspace: '', ...config },
    chats: [],
    projects: [],
  }, null, 2), 'utf8');
}

// seedProviders — sağlayıcı deposunu (main süreç) doğrudan yazar. Uç noktalar
// providers.json'da yaşar; store config'inde köprü adresi YOKTUR (kaldırıldı).
function seedProviders(userDataDir, providers) {
  const dir = path.join(userDataDir, 'remona-desktop');
  fs.mkdirSync(dir, { recursive: true });
  const list = providers.map((p, i) => ({
    id: p.id || ('p_boot' + i + 'xxxxxx'),
    preset: p.preset || 'custom',
    name: p.name || ('Sağlayıcı ' + (i + 1)),
    baseUrl: p.baseUrl,
    kind: p.kind || 'openai',
    auth: p.auth || 'bearer',
    keyHint: '', keyOptional: p.keyOptional === true,
    vision: true, agent: p.agent === true,
    enabled: p.enabled !== false,
    apiKey: p.apiKey || '',
    models: p.models || [],
    modelsFetchedAt: 0,
    lastTest: null,
    createdAt: Date.now(), updatedAt: Date.now(),
  }));
  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify({ version: 1, savedAt: Date.now(), providers: list }, null, 2), 'utf8');
}

async function launch({ label, config, port, providers = null }) {
  const tmp = mkdtemp('remona-boot-check-');
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  seedStore(userDataDir, config);
  if (providers) seedProviders(userDataDir, providers);

  const child = spawn(electronPath, ['.', `--remote-debugging-port=${port}`], {
    cwd: appDir,
    env: stripRunAsNode({ ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  child.stdout.on('data', (d) => { appLog += String(d); });
  child.stderr.on('data', (d) => { appLog += String(d); });

  // CDP hedefi: hızlı bağlan (yükleme katmanını yakalamak için erken).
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
  const waitFor = async (expr, { timeout = 30000, every = 250 } = {}) => {
    const end = Date.now() + timeout;
    for (;;) {
      let v = null;
      try { v = await ev(expr); } catch { /* sayfa geçişi */ }
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(every);
    }
  };
  const shot = async (name) => {
    let r;
    try {
      r = await send('Page.captureScreenshot', { format: 'png' });
    } catch (e) {
      // Başka bir uygulama öndeyken (video, tam ekran) Chromium arka plan
      // penceresinin kompozisyonunu durdurur ve captureScreenshot takılır.
      // Ekran görüntüsü yalnız insan incelemesi içindir — testi düşürmez.
      console.log('ekran görüntüsü atlandı (' + String((e && e.message) || e).slice(0, 60) + '): ' + name);
      return;
    }
    const dir = path.join(appDir, 'artifacts');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, name);
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    console.log('ekran görüntüsü: ' + file);
  };
  // Gerçek fare tıklaması: pointer-events / hit-test kapısını da sınar
  // (DOM .click() bunları atlar).
  const clickCenter = async (selector) => {
    const raw = await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return ''; const r = el.getBoundingClientRect(); return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }); })()`);
    let p = {};
    try { p = JSON.parse(raw || '{}'); } catch { /* yoksay */ }
    if (!p.x && !p.y) throw new Error('tıklanacak öğe yok: ' + selector);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  };
  const close = () => {
    try { ws.close(); } catch { /* yoksay */ }
    try { child.kill(); } catch { /* yoksay */ }
  };
  return { ev, waitFor, shot, clickCenter, close, appLog: () => appLog, tmp, pageErrors };
}

const stepOf = (state, label) => (state.steps || []).find((s) => s.label === label) || {};

// ───────────────────────────── senaryolar ─────────────────────────────

// A) sağlıklı sağlayıcı ucu: katman görünür → adımlar → kapanır
async function scenarioA() {
  const mock = await startMockUpstream({ modelsDelayMs: 2500 });
  let app = null;
  try {
    app = await launch({
      label: 'A',
      port: 9441,
      config: { defaultModel: '' },
      providers: [{ id: 'p_bootaa', preset: 'custom', name: 'Yerel uç', baseUrl: mock.url + '/v1', apiKey: 'test' }],
    });
    // Katman ilk saniyelerde görünür olmalı (model listesi yanıtı 2.5 sn gecikmeli).
    const visible = await app.waitFor(`(() => { const b = document.querySelector('#boot'); return b && !b.hidden ? 1 : 0; })()`, { timeout: 20000 });
    visible ? ok('yükleme katmanı açılışta göründü') : bad('yükleme katmanı görünmedi');
    if (visible) {
      // Sade açılış: yalnız marka çizilir (işaret + kelime markası + animasyon).
      // İşaret DOMContentLoaded'da bağlanır: önce onu bekle, sonra ölç.
      const marked = await app.waitFor(`document.querySelector('#boot .boot-mark svg') ? 1 : 0`, { timeout: 8000 });
      marked ? ok('açılış işareti katmana bağlandı') : bad('açılış işareti (marka SVG) çizilmedi');
      const brandRaw = await app.ev(`(() => {
        const b = document.querySelector('#boot');
        if (!b) return '';
        const logo = b.querySelector('.boot-logo');
        const mark = b.querySelector('.boot-mark svg');
        return JSON.stringify({
          name: logo ? logo.textContent.trim() : '',
          mark: !!mark,
          rings: b.querySelectorAll('.boot-ring').length,
          anim: logo ? getComputedStyle(logo).animationName : '',
          status: !!b.querySelector('.boot-status[role="status"]'),
        });
      })()`);
      let brand = {};
      try { brand = JSON.parse(brandRaw || '{}'); } catch { /* yoksay */ }
      brand.name === 'reMona' && brand.mark
        ? ok('katman markayı çizdi (işaret + reMona)')
        : bad('açılış markası beklenmedik', String(brandRaw).slice(0, 140));
      brand.rings === 2
        ? ok('açılış animasyonu bağlı (iki dönen yay)')
        : bad('animasyon halkaları eksik', String(brand.rings));
      /bootWord|bootSheen/.test(brand.anim || '')
        ? ok('kelime markası animasyonu etkin: ' + brand.anim)
        : bad('kelime markası animasyonu yok', String(brand.anim));
      brand.status ? ok('ekran okuyucu durumu katmanda var') : bad('açılış durum metni yok');
      // Sadelik regresyonu: adım/günlük/çubuk/ipucu katmana geri dönmemeli.
      const clutter = await app.ev(`document.querySelectorAll('#boot #bootSteps, #boot #bootLog, #boot #bootBar, #boot #bootTitle, #boot #bootHint').length`);
      clutter === 0
        ? ok('katmanda adım/günlük/çubuk artığı yok')
        : bad('katmanda eski yükleme öğeleri duruyor', String(clutter));
      // Giriş animasyonu otursun: ekran görüntüsü kompozisyonu tam yakalasın.
      await sleep(700);
      await app.shot('boot-01-yukleniyor.png');
    }
    const done = await app.waitFor(`window.remona.bootState().then(s => s.done ? JSON.stringify(s) : '')`, { timeout: 60000 });
    if (!done) { bad('A: açılış dizisi bitmedi'); return; }
    const state = JSON.parse(done);
    const prov = stepOf(state, 'Bağlantılar');
    prov.state === 'ok' ? ok('A: sağlayıcı adımı ok') : bad('A: sağlayıcı adımı ' + prov.state, prov.detail);
    /model/.test(prov.detail || '') ? ok('A: sağlayıcı sınaması adımda göründü: ' + prov.detail) : bad('A: sağlayıcı ayrıntısı beklenmedik', prov.detail);
    const mods = stepOf(state, 'Modeller');
    mods.state === 'ok' ? ok('A: model adımı ok') : bad('A: model adımı ' + mods.state, mods.detail);
    /1 model/.test(mods.detail || '') ? ok('A: model sayısı uçtan geldi: ' + mods.detail) : bad('A: model ayrıntısı beklenmedik', mods.detail);
    (state.log || []).length ? ok('A: katman günlüğü dolu') : bad('A: katman günlüğü boş');

    // Sağlayıcı varken Ayarlar modalı KENDİLİĞİNDEN açılmamalı (regresyon:
    // liste yüklenmeden "sağlayıcı yok" sanılıp modal açılıyordu).
    const modalAuto = await app.ev(`!document.querySelector('#settingsScreen').classList.contains('hidden')`);
    modalAuto ? bad('A: sağlayıcı varken Ayarlar modalı açıldı') : ok('A: sağlayıcı varken Ayarlar modalı açılmadı');

    const hidden = await app.waitFor(`document.querySelector('#boot').hidden ? 1 : 0`, { timeout: 8000 });
    hidden ? ok('dizi bitince katman kapandı') : bad('katman kapanmadı');
    // Pencere görünürlüğü: document.visibilityState, başka bir uygulama önde
    // (video, tam ekran oyun) iken 'hidden' olur — pencere minimize DEĞİLKEN
    // bile. Bu yüzden asıl kanıta bakılır: boot katmanı kapandı (dizi bitti)
    // ve #app arayüzü bağlandı. İkisi birden sağlanmışsa pencere hazırdır.
    const live = await app.ev(`(document.querySelector('#boot').hidden && !!document.querySelector('#app')) ? 1 : 0`);
    live ? ok('ana pencere hazır') : bad('ana pencere hazır değil');
    await app.shot('boot-02-hazir.png');
    app.pageErrors.length ? bad('renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('renderer istisnası yok');
  } catch (e) {
    bad('A senaryosu çalıştırılamadı', String((e && e.message) || e));
  } finally {
    if (app) app.close();
    mock.server.close();
  }
}

// B) ilk kurulum (tohumlu): depo boş → ana sağlayıcı (reMona Platform)
//    tohumlanır; adım "anahtar bekliyor" ile atlanır, Ayarlar kendiliğinden
//    açılmaz, varsayılan model ana sağlayıcının ilk modelidir ve ilk açılış
//    sihirbazı görünür.
async function scenarioB() {
  let app = null;
  try {
    app = await launch({ label: 'B', port: 9442, config: { defaultModel: '' } });
    const done = await app.waitFor(`window.remona.bootState().then(s => s.done ? JSON.stringify(s) : '')`, { timeout: 60000 });
    if (!done) { bad('B: açılış dizisi bitmedi'); return; }
    const state = JSON.parse(done);
    const prov = stepOf(state, 'Bağlantılar');
    prov.state === 'skip' && /anahtar bekliyor/.test(prov.detail || '')
      ? ok('B: tohumlu ana sağlayıcı "anahtar bekliyor" ile atlandı', prov.detail)
      : bad('B: sağlayıcı adımı beklenmedik', prov.state + ' — ' + prov.detail);
    // Sağlayıcı (tohum) VARKEN Ayarlar modalı kendiliğinden açılmamalı
    // (regresyon: liste yüklenmeden "sağlayıcı yok" sanılıp modal açılıyordu).
    const modalAuto = await app.ev(`!document.querySelector('#settingsScreen').classList.contains('hidden')`);
    modalAuto ? bad('B: sağlayıcı varken Ayarlar modalı açıldı') : ok('B: Ayarlar modalı kendiliğinden açılmadı');
    // Tohumlanan ana sağlayıcı: reMona Platform (mağaza) + 3 tohum model.
    const listJson = await app.ev(`window.remona.providersList().then((r) => JSON.stringify((r.providers || []).map((p) => ({ id: p.id, preset: p.preset, name: p.name, models: (p.models || []).length, firstModel: (p.models && p.models[0] && p.models[0].id) || '' }))))`);
    let plats = [];
    try { plats = JSON.parse(listJson || '[]'); } catch { /* yoksay */ }
    const plat = plats.find((p) => p.preset === 'remona-platform');
    (plat && plat.models === 3)
      ? ok('B: ilk kurulumda ana sağlayıcı tohumlandı', `${plat.name} · ${plat.models} model`)
      : bad('B: ana sağlayıcı tohumu beklenmedik', String(listJson).slice(0, 160));
    // Varsayılan model: ana sağlayıcının ilk modeli — diske de yazılır
    // (persist IPC'si kısa süre sonra iner; okuyuş yeniden denenir).
    const storeFile = path.join(app.tmp, 'userData', 'remona-desktop', 'store.json');
    let dm = '';
    for (let i = 0; i < 60 && !dm; i++) {
      try { dm = String((JSON.parse(fs.readFileSync(storeFile, 'utf8')).config || {}).defaultModel || ''); } catch { /* henüz yazılmadı */ }
      if (!dm) await sleep(200);
    }
    // Beklenen değer: ana sağlayıcının İLK modeli (katalogdan türetilir, kimlik sabitlenmez).
    const expectedModel = plat && plat.firstModel ? plat.id + '::' + plat.firstModel : '';
    (plat && dm === expectedModel)
      ? ok('B: varsayılan model ana sağlayıcının ilk modeli (diske yazıldı)', dm)
      : bad('B: varsayılan model beklenmedik', (dm || '(boş)') + ' · beklenen ' + expectedModel);
    // Seçicide de aynı model seçili görünür (satırlar menü kapalıyken de DOM'da).
    const selMid = await app.ev(`(() => { const b = document.querySelector('#rcModelList .rc-model[aria-selected="true"]'); return b ? b.dataset.mid : ''; })()`);
    selMid === dm
      ? ok('B: model seçicide ana sağlayıcı modeli seçili', selMid)
      : bad('B: seçili model beklenmedik', String(selMid || '(yok)'));
    // İlk açılış sihirbazı: tohumlu anahtarsız kayıt kurulum sayılmaz.
    const wizard = await app.waitFor(`(() => { const m = document.querySelector('#modalOnboard'); return m && !m.classList.contains('hidden') ? 1 : 0; })()`, { timeout: 15000 });
    wizard ? ok('B: ilk açılış sihirbazı göründü') : bad('B: ilk açılış sihirbazı görünmedi');
    // Sihirbaz tamamlanır (sağlayıcı adımı dahil) ve Ayarlar elle açılır.
    await app.ev(`document.querySelector('#obNext').click(); 1`);
    await app.ev(`document.querySelector('#obNext').click(); 1`);
    await app.ev(`document.querySelector('#obDone').click(); 1`);
    await app.ev(`document.querySelector('#btnSettings').click(); 1`);
    await app.waitFor(`!document.querySelector('#settingsScreen').classList.contains('hidden') ? 1 : 0`, { timeout: 10000 });
    // Katalog elle açılabilir (Sağlayıcı ekle) ve hazır ön ayarları listeler.
    await app.ev(`document.querySelector('#btnProvAdd').click(); 1`);

    await app.waitFor(`document.querySelectorAll('#provDetail .ms-cat').length > 5 ? 1 : 0`, { timeout: 8000 });
    const cards = await app.ev(`document.querySelectorAll('#provDetail .ms-cat').length`);
    cards >= 10 ? ok('B: katalogda hazır sağlayıcılar listelendi', cards + ' ön ayar') : bad('B: katalog boş göründü', String(cards));
    const nvidia = await app.ev(`document.querySelectorAll('#provDetail [data-preset="nvidia"]').length`);
    nvidia === 1 ? ok('B: NVIDIA NIM katalogda hazır') : bad('B: NVIDIA katalogda yok');
    // Coder paketi paneli (Ayarlar → İstatistik): sağlayıcı VAR ama mağaza
    // ayakta olmadığı için panel hata durumu çizer (kurulum ipucu değil).
    await app.ev(`(() => { const it = document.querySelector('#settingsScreen .set-item[data-spanel="istatistik"]'); if (it) it.click(); return 1; })()`);
    const planErr = await app.waitFor(`(() => {
      const b = document.querySelector('#planBox');
      return b && /Coder paketi okunamadı/.test(b.textContent) ? b.textContent.replace(/\\s+/g, ' ').trim() : '';
    })()`, { timeout: 10000 });
    planErr ? ok('B: Coder paketi paneli mağaza yokken hata durumu çizer', planErr.slice(0, 70)) : bad('B: Coder paketi paneli çizilmedi');
    app.pageErrors.length ? bad('B: renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('B: renderer istisnası yok');
  } catch (e) {
    bad('B senaryosu çalıştırılamadı', String((e && e.message) || e));
  } finally {
    if (app) app.close();
  }
}

// C) anahtarı girilmemiş sağlayıcı: "anahtar bekliyor" (hata değil) ve
//    model listesi yine de çekilir (uç yerel taklit).
async function scenarioC() {
  const mock = await startMockUpstream({ modelsDelayMs: 300 });
  let app = null;
  try {
    app = await launch({
      label: 'C',
      port: 9443,
      config: {},
      providers: [{
        id: 'p_groqwait', preset: 'groq', name: 'Groq (anahtarsız)',
        baseUrl: mock.url + '/v1', kind: 'openai', auth: 'bearer',
        agent: false, keyOptional: false, apiKey: '',
      }],
    });
    const done = await app.waitFor(`window.remona.bootState().then(s => s.done ? JSON.stringify(s) : '')`, { timeout: 60000 });
    if (!done) { bad('C: açılış dizisi bitmedi'); return; }
    const state = JSON.parse(done);
    const prov = stepOf(state, 'Bağlantılar');
    prov.state === 'skip' && /anahtar bekliyor/.test(prov.detail || '')
      ? ok('C: anahtarsız sağlayıcı "anahtar bekliyor" ile atlandı', prov.detail)
      : bad('C: sağlayıcı adımı beklenmedik', prov.state + ' — ' + prov.detail);
    const mods = stepOf(state, 'Modeller');
    mods.state === 'ok' ? ok('C: model adımı yine de koştu') : bad('C: model adımı ' + mods.state, mods.detail);
    app.pageErrors.length ? bad('C: renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('C: renderer istisnası yok');
  } catch (e) {
    bad('C senaryosu çalıştırılamadı', String((e && e.message) || e));
  } finally {
    if (app) app.close();
    mock.server.close();
  }
}

// (Eski "D) MCP sekmesi" senaryosu kaldırıldı: MCP paneli, köprü reload ucu
// ve mcp_servers taşıma uygulamadan tamamen çıkarıldı.)

// D) kaçış kapısı: sağlayıcı sınaması askıda kalırsa dizi uzar → "Beklemeden
//    aç" ilk saniyelerde GİZLİ kalır, 4 sn sonra belirir, gerçek fare
//    tıklamasıyla katmanı kapatır ve diziyi arka plana bırakır (Esc aynı yoldan).
async function scenarioD() {
  const mock = await startMockUpstream({ modelsDelayMs: 60000 });
  let app = null;
  try {
    const t0 = Date.now();
    app = await launch({
      label: 'D',
      port: 9445,
      config: {},
      providers: [{ id: 'p_bootdd', preset: 'custom', name: 'Askıda uç', baseUrl: mock.url + '/v1', apiKey: 'test' }],
    });
    const visible = await app.waitFor(`(() => { const b = document.querySelector('#boot'); return b && !b.hidden ? 1 : 0; })()`, { timeout: 20000 });
    if (!visible) { bad('D: açılış katmanı görünmedi'); return; }
    const elapsed = Date.now() - t0;
    const shownEarly = await app.ev(`document.querySelectorAll('#boot #bootSkip.show').length`);
    if (elapsed < 3500) {
      shownEarly === 0 ? ok('D: kaçış kapısı ilk saniyelerde gizli') : bad('D: kaçış kapısı hemen göründü', String(shownEarly));
    } else {
      ok('D: kaçış kapısı zamanlaması ölçülemedi (katman geç göründü)', elapsed + ' ms');
    }
    const shown = await app.waitFor(`document.querySelectorAll('#boot #bootSkip.show').length === 1 ? 1 : 0`, { timeout: 9000 });
    shown ? ok('D: dizi uzayınca "Beklemeden aç" belirdi') : bad('D: kaçış kapısı belirmedi');
    // Gerçek tıklama: butonun pointer-events aldığını da doğrular.
    await app.clickCenter('#bootSkip');
    const hidden = await app.waitFor(`document.querySelector('#boot').hidden ? 1 : 0`, { timeout: 8000 });
    hidden ? ok('D: kaçış kapısı katmanı kapattı') : bad('D: tıklama sonrası katman kapanmadı');
    const stateRaw = await app.ev(`window.remona.bootState().then((s) => JSON.stringify({ skipped: !!s.skipped, done: !!s.done }))`);
    let st = {};
    try { st = JSON.parse(stateRaw || '{}'); } catch { /* yoksay */ }
    st.skipped ? ok('D: dizi arka plana bırakıldı (skipped)') : bad('D: atlama işareti yok', String(stateRaw));
    const usable = await app.waitFor(`(() => { const s = document.querySelector('#btnSettings'); return s && s.offsetParent !== null ? 1 : 0; })()`, { timeout: 10000 });
    usable ? ok('D: kaçış sonrası arayüz kullanılabilir') : bad('D: kaçış sonrası arayüz hazır değil');
    app.pageErrors.length ? bad('D: renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('D: renderer istisnası yok');
  } catch (e) {
    bad('D senaryosu çalıştırılamadı', String((e && e.message) || e));
  } finally {
    if (app) app.close();
    mock.server.close();
  }
}

// E) MCP paneli: DEPO katmanındaki (çalışma alanı `<ws>/.remona/mcp.json`) sunucu
//    KENDİLİĞİNDEN başlatılmaz — "onay bekliyor" görünür, çalıştırılacak komut
//    satırda yazılır; kullanıcı "Onayla ve bağlan" deyince bağlanır ve panelde
//    araçlarıyla görünür. Onay diske yazılır (sonraki açılışta onaylı sayılır).
//    Form üzerinden eklenen sunucu uygulama katmanına yazılır (kaynak etiketi
//    "uygulama") ve onay İSTEMEZ. Köprü döneminde kaldırılan MCP senaryosunun
//    yerini YEREL istemci alır.
async function scenarioE() {
  const mock = await startMockUpstream({ modelsDelayMs: 200 });
  const tmp = mkdtemp('remona-mcp-e2e-');
  const wsDir = path.join(tmp, 'ws');
  fs.mkdirSync(path.join(wsDir, '.remona'), { recursive: true });
  const fakeServer = path.join(tmp, 'fake-mcp.cjs');
  fs.writeFileSync(fakeServer, `'use strict';
let buf = '';
process.stdin.on('data', (d) => {
  buf += d.toString('utf8');
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params && msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'e2e-fake', version: '1.0.0' } } });
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: {} } }] } });
    } else if (msg.id != null) {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  }
});
`, 'utf8');
  fs.writeFileSync(path.join(wsDir, '.remona', 'mcp.json'), JSON.stringify({
    mcpServers: { 'e2e-fake': { command: process.execPath, args: [fakeServer] } },
  }, null, 2), 'utf8');
  let app = null;
  try {
    app = await launch({
      label: 'E',
      port: 9446,
      config: { workspace: wsDir, defaultModel: '' },
      providers: [{ id: 'p_bootee', preset: 'custom', name: 'Yerel uç', baseUrl: mock.url + '/v1', apiKey: 'test' }],
    });
    await app.waitFor(`document.querySelector('#btnSettings') ? 1 : 0`, { timeout: 30000 });
    await app.ev(`document.querySelector('#btnSettings').click(); 1`);
    // Uygulama ETKİLEŞİME HAZIR olana kadar bekle: bindUI düğmelere onclick
    // bağlar; ondan önce programatik tıklama sessizce kaybolur (senaryonun ilk
    // denemesinde tam bu oldu).
    const interactive = await app.waitFor(`typeof document.querySelector('#settingsScreen .set-item[data-spanel="genel"]').onclick === 'function' ? 1 : 0`, { timeout: 30000 });
    interactive ? ok('E: arayüz etkileşime hazır (bindUI bağlandı)') : bad('E: arayüz hazır olmadı');
    // Alt sistem kabloları (wireParityExtras) AĞ BEKLEMEDEN bağlanmalı: bu
    // kontrol, init'in sağlayıcı hazırlığında düşüp panel düğmelerini
    // bağlantısız bırakma hatasının (0.9.0'da düzeltildi) regresyon kapısıdır.
    const parityWired = await app.ev(`['#btnMemSave', '#btnMemLoad', '#btnMcpSave', '#btnMcpTemplate', '#btnTaskModal', '#obNext'].every((s) => { const el = document.querySelector(s); return !el || typeof el.onclick === 'function'; }) ? 1 : 0`);
    parityWired ? ok('E: alt sistem kabloları bağlı (wireParityExtras)') : bad('E: alt sistem kabloları eksik');
    await app.ev(`document.querySelector('#btnSettings').click(); 1`);
    const screenClass = await app.waitFor(`document.querySelector('#settingsScreen').classList.contains('hidden') ? 0 : 1`, { timeout: 15000 });
    screenClass ? ok('E: ayarlar ekranı açıldı') : bad('E: ayarlar ekranı açılmadı');
    const nav = await app.waitFor(`document.querySelector('#settingsScreen .set-item[data-spanel="mcp"]') ? 1 : 0`, { timeout: 15000 });
    nav ? ok('E: MCP sekmesi ayarlarda var') : bad('E: MCP sekmesi yok');
    await app.ev(`document.querySelector('#settingsScreen .set-item[data-spanel="mcp"]').click(); 1`);
    const panel = await app.waitFor(`(() => { const p = document.querySelector('.set-panel[data-spanel="mcp"]'); return p && !p.hidden ? 1 : 0; })()`, { timeout: 10000 });
    panel ? ok('E: MCP paneli açıldı') : bad('E: MCP paneli açılmadı');
    const listed = await app.waitFor(`document.querySelector('#mcpList').textContent.includes('e2e-fake') ? 1 : 0`, { timeout: 20000 });
    listed ? ok('E: proje katmanı sunucusu listede') : bad('E: sunucu listede yok', String(await app.ev(`document.querySelector('#mcpList').textContent.slice(0, 140)`)));
    // — onay kapısı: depo sunucusu kendiliğinden BAŞLATILMAZ —
    const waiting = await app.waitFor(`document.querySelector('#mcpList').textContent.includes('onay bekliyor') ? 1 : 0`, { timeout: 20000 });
    waiting ? ok('E: depo sunucusu onay bekliyor (otomatik başlatılmadı)') : bad('E: "onay bekliyor" durumu gelmedi');
    const cmdShown = await app.ev(`(() => { const el = [...document.querySelectorAll('#mcpList .mcp-cmd')].find((e) => e.textContent.includes('fake-mcp.cjs')); return el ? 1 : 0; })()`);
    cmdShown ? ok('E: onay satırı çalıştırılacak komutu gösterir') : bad('E: komut çipi yok');
    // Düğme, satır çizildikten hemen sonra değil bir render sonrasında gelebiliyor
  // (yük altında sıralı koşuda ıskalanıyordu): etiketi bekleyerek oku.
  const approveLabel = await app.waitFor(`(() => {
    const b = document.querySelector('#mcpList button[data-mcp-connect="e2e-fake"]');
    return b && /Onayla ve bağlan/.test(b.textContent) ? 1 : 0;
  })()`, { timeout: 15000 });
    approveLabel ? ok('E: onay düğmesi etiketi doğru') : bad('E: onay düğmesi etiketi yanlış');
    // Kullanıcı onayı: panelden AÇIKÇA bağlanmak onayın kendisidir.
    await app.ev(`document.querySelector('#mcpList button[data-mcp-connect="e2e-fake"]').click(); 1`);
    const ready = await app.waitFor(`document.querySelector('#mcpList').textContent.includes('bağlı') ? 1 : 0`, { timeout: 30000 });
    ready ? ok('E: onaydan sonra bağlandı (durum rozeti)') : bad('E: onaydan sonra "bağlı" rozeti gelmedi');
    const tools = await app.waitFor(`document.querySelector('#mcpList').textContent.includes('echo') ? 1 : 0`, { timeout: 10000 });
    tools ? ok('E: keşfedilen araç adları panelde') : bad('E: araç adları görünmedi');
    const approvalWritten = await app.ev(`window.remona.mcpList(document.querySelector('#inMcpWs').value).then((r) => { const s = (r.servers || []).find((x) => x.name === 'e2e-fake'); return s && s.approvalNeeded === false ? 1 : 0; })`);
    approvalWritten ? ok('E: onay kalıcı yazıldı (yeniden sorulmaz)') : bad('E: onay kalıcı yazılmadı');
    // Panel "boşta" olana kadar bekle (tazeleme sürerken tıklamak yarış
    // yaratıyordu: 'yükleniyor…' yer tutucusu tık sırasında listeyi eziyor).
    await app.waitFor(`document.querySelector('#mcpList').textContent.includes('yükleniyor') ? 0 : 1`, { timeout: 15000 });
    await app.ev(`(() => {
      document.querySelector('#inMcpName').value = 'e2e-uygulama';
      document.querySelector('#inMcpSpec').value = JSON.stringify({ type: 'http', url: 'http://127.0.0.1:1/mcp' });
      return 1;
    })()`);
    // Kaydet düğmesinin gerçek işleyicisi sarmalanır: tık işlendi mi, işleyici
    // düştü mü? Toast'lar kısa ömürlü olduğu için bekleme boyunca toplanır.
    await app.ev(`(() => {
      const btn = document.querySelector('#btnMcpSave');
      const orig = btn.onclick;
      window.__mcpLog = [];
      btn.onclick = async (ev) => {
        window.__mcpLog.push('clicked');
        try { await orig(ev); window.__mcpLog.push('handler-done'); }
        catch (e) { window.__mcpLog.push('handler-threw: ' + String(e && e.message)); }
      };
      window.__toastLog = [];
      window.__toastTimer = setInterval(() => {
        const t = [...document.querySelectorAll('#toasts > *')].map((x) => x.textContent.trim()).filter(Boolean);
        for (const x of t) if (!window.__toastLog.includes(x)) window.__toastLog.push(x);
      }, 200);
      return 1;
    })()`);
    await app.ev(`document.querySelector('#btnMcpSave').click(); 1`);
    const saved = await app.waitFor(`document.querySelector('#mcpList').textContent.includes('e2e-uygulama') ? 1 : 0`, { timeout: 20000 });
    if (saved) {
      ok('E: form ile kaydedilen sunucu listede');
    } else {
      const dump = await app.ev(`(async () => {
        clearInterval(window.__toastTimer);
        const box = document.querySelector('#mcpList');
        const direct = await window.remona.mcpList((document.querySelector('#inMcpWs') || {}).value || '').then((r) => JSON.stringify((r.servers || []).map((s) => s.name))).catch((e) => 'HATA ' + String(e && e.message));
        return JSON.stringify({
          listText: box ? box.textContent.replace(/\\s+/g, ' ').slice(0, 120) : '(yok)',
          mcpLog: window.__mcpLog,
          toastLog: window.__toastLog,
          direct,
        });
      })()`);
      console.log('E dump:', dump);
      bad('E: kayıt listede görünmedi', String(dump).slice(0, 700));
    }
    const srcApp = await app.ev(`[...document.querySelectorAll('#mcpList .mcp-meta')].some((e) => e.textContent.includes('uygulama')) ? 1 : 0`);
    srcApp ? ok('E: kaynak etiketi (uygulama katmanı)') : bad('E: kaynak etiketi yanlış');
    // UI yolundan bağımsız IPC kanıtı: main süreç yazımı çalışıyor mu? En
    // sonda koşar ki panel akışını (tazeleme/olay) bozmasın.
    const direct = await app.ev(`window.remona.mcpSave('e2e-dogrudan', { type: 'http', url: 'http://127.0.0.1:1/mcp' }).then((r) => JSON.stringify(r)).catch((e) => 'HATA: ' + String(e && e.message))`);
    direct === '{"ok":true,"name":"e2e-dogrudan"}' ? ok('E: mcpSave IPC doğrudan çalışıyor') : bad('E: mcpSave IPC', String(direct).slice(0, 160));
    app.pageErrors.length ? bad('E: renderer istisnası: ' + app.pageErrors.slice(0, 2).join(' | ')) : ok('E: renderer istisnası yok');
  } catch (e) {
    bad('E senaryosu çalıştırılamadı', String((e && e.message) || e));
  } finally {
    if (app) app.close();
    mock.server.close();
  }
}

// ───────────────────────────── koşum + rapor ─────────────────────────────

await scenarioA();
await scenarioB();
await scenarioC();
await scenarioD();
await scenarioE();

console.log('\n=== boot-check ===');
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
}
const failed = results.filter((x) => !x.pass);
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
