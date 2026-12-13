#!/usr/bin/env node
// Uçtan uca kontrol — arama yolu seçimi (otomatik / sağlayıcı / uygulama).
//
// Gerçek uygulamayı (Electron) İZOLE bir userData ile başlatır, sahte bir
// sağlayıcı ucuna sohbet istekleri gönderir ve UCA ULAŞAN gövdeyi doğrular.
// Yeni sözleşme (yerel arama döngüsü):
//   1) İstek HER ZAMAN localSearch:true taşır — arama bir "açık/kapalı"
//      anahtarı değil, yalnız KANAL seçimidir (otomatik varsayılan).
//   2) Kullanıcının seçimi `searchMode` ile gider: '' (otomatik) | 'native'
//      (sağlayıcının kendi kanalı) | 'local' (uygulamanın web_search araçları).
//   3) Ağ geçidi isteği YENİDEN KURAR (runLocalChatSearch): `localSearch` ve
//      `searchMode` uca HİÇ gitmez; kanal kararı ana süreçte verilir. Uçta
//      uygulama arama araçları (web_search/web_fetch) görünür — döngüyü ana
//      süreç koşturur (köprü passthrough'u kaldırıldı).
//   4) Kaynak listesi `delta.search_sources` kanalından gelir → kaynak paneli.
//   5) Model seçicinin KENDİ arama kutusu ("Model ara…"): menü açıkken de
//      listeyi daraltır, ilk isabeti imler (Enter seçer), Esc dolu filtreyi
//      temizler; arama KANALI notu seçimle birlikte tazelenir.
//
// Kullanım: node tools/search-check.mjs        (bitince çıktı: PASS/FAIL)
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';
// Arayüz metni iddiaları ("yerleşik arama" notu, menü etiketleri) KAYNAK dilde
// yazılmıştır; varsayılan arayüz dili İngilizce olduğundan sabitlenmeli.
import './lang-pin.mjs';

// Elektron PENCERE olarak başlamalı: IDE terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const CDP_PORT = Number(process.env.SEARCH_CHECK_CDP_PORT || 9459);
const tmp = mkdtemp('remona-search-');
const userDataDir = path.join(tmp, 'userData');
fs.mkdirSync(userDataDir, { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── sahte sağlayıcı ucu ───────────────────────────────────────────────────

const seen = { bodies: [], done: 0 };

// Arama yanıtı: uç, yerleşik arama atıflarını `delta.annotations`
// ile verir (yerel döngü bunları kaynak kanalına çevirir, gateway
// `search_sources` çerçevesiyle renderer'a taşır). Cevap metni yalnız düz
// metin + 【turn0searchN】 atıf işaretlerini taşır. Masatüstü bunları kaynak
// paneline ve tıklanır çiplere çevirmelidir.
const SOURCES = [
  { ref_id: 'turn0search0', index: 1, title: 'MGM İstanbul', url: 'https://www.mgm.gov.tr', text: 'özet', favicon: '', host_name: 'www.mgm.gov.tr' },
  { ref_id: 'turn0search1', index: 2, title: 'AccuWeather', url: 'https://www.accuweather.com', text: 'özet', favicon: '', host_name: 'www.accuweather.com' },
];

// Sahte uç: yerel arama döngüsünün kurduğu isteği yanıtlar. Kaynak kanalı
// yalnız istekte arama araçları (web_search) varsa üretilir — yani arama
// gerçekten açıkken.
function sseChat(res, withSources) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  const chunks = [
    { choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] },
  ];
  if (withSources) {
    chunks.push({ choices: [{ index: 0, delta: { annotations: SOURCES.map((s) => ({ type: 'url_citation', url_citation: { url: s.url, title: s.title } })) }, finish_reason: null }] });
    chunks.push({ choices: [{ index: 0, delta: { content: 'Hava açık【turn0search0】 ve 16°C【turn0search1】.' }, finish_reason: null }] });
  } else {
    chunks.push({ choices: [{ index: 0, delta: { content: 'yanıt' }, finish_reason: null }] });
  }
  chunks.push({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
  let i = 0;
  const timer = setInterval(() => {
    if (i < chunks.length) {
      res.write(`data: ${JSON.stringify(chunks[i++])}\n\n`);
      return;
    }
    clearInterval(timer);
    res.write('data: [DONE]\n\n');
    res.end();
    seen.done++;
  }, 25);
  res.on('close', () => clearInterval(timer));
}

const up = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const json = (obj) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  if (url === '/v1/models' || url === '/models') {
    return json({
      object: 'list',
      data: [
        { id: 'remona-alpha', display_name: 'reMona Alpha' },
        { id: 'remona-beta', display_name: 'reMona Beta' },
        { id: 'remona-gamma', display_name: 'reMona Gamma' },
      ],
    });
  }
  if (url === '/v1/chat/completions' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* yoksay */ }
      seen.bodies.push(body);
      const tools = (Array.isArray(body.tools) ? body.tools : []).map((t) => (t && t.function && t.function.name) || '');
      sseChat(res, tools.includes('web_search') || tools.includes('web_fetch'));
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const upUrl = `http://127.0.0.1:${up.address().port}`;

const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
// Sağlayıcı kaydı: koşular bu uca gitsin (köprü kaldırıldı; kayıtlar
// providers.json'da yaşar).
const PROVIDER_ID = 'p_searchtest';
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  providers: [{
    id: PROVIDER_ID, preset: 'custom', name: 'Test uç',
    baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'test-key', enabled: true,
    // Üç model: model seçicinin "Model ara…" filtresi bir listeyi DARALTABİLMELİ
    // (tek modelli listede filtre ölçülemez).
    models: [
      { id: 'remona-alpha', name: 'reMona Alpha', toolCall: true },
      { id: 'remona-beta', name: 'reMona Beta', toolCall: true },
      { id: 'remona-gamma', name: 'reMona Gamma', toolCall: true },
    ],
  }],
}, null, 2), 'utf8');
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1,
  savedAt: Date.now(),
  config: {
    defaultModel: PROVIDER_ID + '::remona-alpha', workspace: '',
    permMode: 'full', activeScreen: 'chat',
    subagents: { auto: false, max: 3 },
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats: [],
  projects: [],
}, null, 2), 'utf8');

// ── Electron + CDP ────────────────────────────────────────────────────────

const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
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
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
    }, 60000);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
}

// Yeni sohbet + arama yolu seç + mesaj gönder; istek uca ulaşana dek bekle.
// Seçici bir <select> (yeni şema): seçeneği seçip change olayı tetikle.
async function sendWithSearch(tag, mode) {
  const want = seen.bodies.length + 1;
  await ev(`(async () => {
    document.querySelector('#btnNewChat').click();
    const sel = document.querySelector('#inSearch');
    if (!sel) throw new Error('arama seçicisi yok');
    sel.value = ${JSON.stringify(mode)};
    if (sel.value !== ${JSON.stringify(mode)}) throw new Error('seçenek yok: ' + ${JSON.stringify(mode)} + ' (değer=' + sel.value + ')');
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    const inp = document.querySelector('#input');
    inp.value = ${JSON.stringify('SEARCH-CHECK-' + tag)};
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (seen.bodies.length >= want && seen.done >= want) {
      await sleep(500); // akan oturum kapanışı (finally) otursun
      return seen.bodies[want - 1];
    }
    await sleep(250);
  }
  const diag = await ev(`(() => {
    const sel = document.querySelector('#inSearch');
    const inp = document.querySelector('#input');
    const btn = document.querySelector('#btnSend');
    const last = [...document.querySelectorAll('.msg')].pop();
    return JSON.stringify({
      sel: !!sel, selValue: sel && sel.value,
      opts: sel ? [...sel.options].map((o) => o.value) : [],
      inp: !!inp, btn: !!btn, btnDisabled: btn && btn.disabled,
      lastMsg: last ? (last.className + ' :: ' + (last.innerText || '').slice(0, 160)) : null,
      bodies: ${seen.bodies.length},
    });
  })()`).catch((e) => 'teşhis hatası: ' + e.message);
  throw new Error('istek uca ulaşmadı: ' + tag + ' — ' + diag);
}

// Yeni akış: istek ana süreçte YEREL arama döngüsüne girer
// (providers/gateway.js → runLocalChatSearch). Ağ geçidi gövdeyi YENİDEN
// kurar; `searchMode`/`localSearch` uçta ASLA görünmez. Uygulama arama
// araçları (web_search/web_fetch) ise döngüyü koşturan uçta görünür.
function checkBody(name, body, { mode }) {
  // Seçim yalnız kanal tercihidir; uca taşınmaz (karar ana süreçte verilir).
  const leaked = body.searchMode !== undefined || body.localSearch !== undefined;
  if (leaked) bad(name + ' (kanal alanları)', `searchMode=${JSON.stringify(body.searchMode)} localSearch=${JSON.stringify(body.localSearch)} uca sızdı`);
  else ok(name + ' (searchMode/localSearch uca gitmedi)', 'seçim=' + JSON.stringify(mode || 'otomatik'));

  const tools = (Array.isArray(body.tools) ? body.tools : []).map((t) => (t && t.function && t.function.name) || '');
  if (tools.includes('web_search') && tools.includes('web_fetch')) ok(name + ' (uygulama arama araçları istekte)');
  else bad(name + ' (arama araçları)', 'tools = ' + JSON.stringify(tools));
}

let exitCode = 0;
try {
  const page = await findPage();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
    }
  });
  await send('Runtime.enable');
  await sleep(1200); // ilk render + model listesi

  // 1) sağlayıcı araması: yol seçimi yerelde kalır, arama her hâlükârda açıktır
  const b1 = await sendWithSearch('A', 'native');
  checkBody('sağlayıcı araması', b1, { mode: 'native' });

  // 2) son seçim yeni sohbetin varsayılanı olur
  const carried = await ev(`(() => {
    document.querySelector('#btnNewChat').click();
    const sel = document.querySelector('#inSearch');
    return sel ? sel.value : null;
  })()`);
  if (carried === 'native') ok('son seçim yeni sohbetin varsayılanı');
  else bad('son seçim yeni sohbetin varsayılanı', `#inSearch = ${JSON.stringify(carried)}`);

  const b2 = await sendWithSearch('B', 'local');
  checkBody('uygulama araması', b2, { mode: 'local' });

  // 2b) web araması yanıtı sohbette OKUNUR olmalı: kaynak listesi ayrı
  // kanaldan (delta.search_sources) gelir → kaynak paneli + tıklanır atıf
  // çipleri; ham 【turn0searchN】 / [ref_id=...] metni sohbete DÜŞMEZ.
  const domState = await ev(`(() => {
    const last = [...document.querySelectorAll('.msg.assistant')].pop();
    if (!last) return JSON.stringify({ missing: true });
    const panel = last.querySelector('.msg-sources');
    const items = panel ? [...panel.querySelectorAll('.src-item')] : [];
    const cites = [...last.querySelectorAll('a.cite')];
    const raw = last.innerText || '';
    return JSON.stringify({
      items: items.length,
      hosts: items.map((a) => (a.querySelector('.src-host') || {}).textContent),
      cites: cites.map((a) => a.textContent),
      citeHref: cites.length ? cites[0].getAttribute('href') : '',
      rawMarks: (raw.match(/【turn0search/g) || []).length,
      rawRefId: (raw.match(/\\[ref_id=/g) || []).length,
    });
  })()`);
  const ds = JSON.parse(domState);
  if (ds.items === SOURCES.length) ok('arama yanıtı → kaynak paneli (' + ds.items + ' kaynak)');
  else bad('arama yanıtı → kaynak paneli', `panel öğesi = ${JSON.stringify(ds.items)} (hosts: ${JSON.stringify(ds.hosts)})`);
  if (ds.cites && ds.cites.length === SOURCES.length && /^https?:/.test(ds.citeHref || '')) {
    ok('metindeki 【turn0searchN】 → tıklanır atıf çipi (' + ds.cites.join(',') + ')');
  } else {
    bad('metindeki 【turn0searchN】 → tıklanır atıf çipi', `çipler = ${JSON.stringify(ds.cites)}, href = ${JSON.stringify(ds.citeHref)}`);
  }
  if (!ds.rawMarks && !ds.rawRefId) ok('sohbette ham arama artefaktı yok');
  else bad('sohbette ham arama artefaktı yok', `ham işaret = ${ds.rawMarks}, [ref_id = ${ds.rawRefId}`);

  // 3) otomatik: seçim boş — ana süreç yalnız model yeteneğine/seçime bakar
  const b3 = await sendWithSearch('C', '');
  checkBody('otomatik (seçim yok)', b3, { mode: '' });

  // 3b) model seçici süzgeci. Seçicide ayrı arama kutusu yok: menü
  // açıkken yazılan harfler süzgece eklenir, süzgeç "Modeller" başlığındaki
  // çipte görünür. Menü AÇIKKEN liste her akış karesinde yeniden kurulmaz
  // (anti-flicker), ama KULLANICI kaynaklı kurulumlar (süzgeç yazımı, menü
  // açılışı) listenin gerçekten yeniden doğmasını gerektirir. Ölçülen sözleşme:
  // süzgeç listeyi daraltır · ilk isabet imlenir (Enter onu seçer) · Esc dolu
  // süzgeci temizler (menü açık kalır) · arama kanalı notu seçimle tazelenir.
  const VIS = "[...document.querySelectorAll('#rcModelList .rc-model[data-idx]')]";
  // Menü açıkken odak açan düğmede kalır; süzme belge klavye zincirinden gelir.
  const typeText = (text) => ev(`(() => {
    for (const ch of ${JSON.stringify(text)}) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true }));
    }
    return true;
  })()`);
  const pressKey = (key) => ev(`document.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true }))`);
  await ev("document.querySelector('#btnRunCfg').click()");
  await sleep(400);
  const before = JSON.parse(await ev(`(() => {
    return JSON.stringify({
      hidden: document.querySelector('#runCfgMenu').hidden,
      dom: document.querySelectorAll('#rcModelList .rc-model[data-mid]').length,
      betaVisible: ${VIS}.filter((r) => /beta/i.test(r.dataset.mid)).length,
      head: (document.querySelector('#rcProvName') || {}).textContent || '',
      fly: document.querySelectorAll('#rcProvFly .rc-prov').length,
    });
  })()`));
  // Menü açılır ve AKTİF sağlayıcının TÜM modellerini listeler (süzgeç yokken
  // daraltma yok).
  if (!before.hidden && before.dom >= 3) ok('model menüsü açılıyor (' + before.dom + ' model, süzgeç yok)');
  else bad('model menüsü açılıyor', JSON.stringify(before));
  if (before.head && before.fly >= 1) ok('başlık aktif sağlayıcıyı yazar, sağa açılan menü sağlayıcı satırlarını taşır (' + before.head.trim() + ' · ' + before.fly + ' satır)');
  else bad('başlık + sağlayıcı menüsü', JSON.stringify(before));

  await typeText('beta');
  await sleep(400);
  const filt = JSON.parse(await ev(`(() => {
    const rows = ${VIS};
    const cur = document.querySelector('#rcModelList .rc-model.cursor');
    const chip = document.querySelector('#rcFilterClear');
    return JSON.stringify({ n: rows.length, mids: rows.map((r) => r.dataset.mid), cur: cur && cur.dataset.mid,
      chip: chip ? (chip.hidden ? '' : chip.textContent) : null });
  })()`));
  if (filt.n === 1 && /beta/i.test(filt.mids[0] || '')) ok('yazarak süzme menü açıkken de listeyi daraltır (' + filt.mids.join(', ') + ')');
  else bad('yazarak süzme menü açıkken de listeyi daraltır', 'görünür satır = ' + filt.n + ' [' + filt.mids.join(', ') + ']');
  if (/beta/.test(filt.chip || '')) ok('süzgeç çipte görünür ("' + String(filt.chip).trim() + '")');
  else bad('süzgeç çipte görünür', JSON.stringify(filt.chip));

  await pressKey('Enter');
  await sleep(500);
  const picked = JSON.parse(await ev(`JSON.stringify({
    hidden: document.querySelector('#runCfgMenu').hidden,
    chip: (document.querySelector('#runCfgLabel') || {}).textContent || '',
  })`));
  if (picked.hidden && /beta/i.test(picked.chip)) ok('Enter süzgecin ilk sonucunu seçer (' + picked.chip.trim() + ')');
  else bad('Enter süzgecin ilk sonucunu seçer', JSON.stringify(picked));

  await ev("document.querySelector('#btnRunCfg').click()");
  await sleep(400);
  await typeText('zzzz');
  await sleep(350);
  const none = JSON.parse(await ev(`JSON.stringify({
    empty: !!document.querySelector('#rcModelList .rc-empty'),
    rows: ${VIS}.length,
  })`));
  if (none.rows === 0 && none.empty) ok('eşleşme yokken boş bilgi satırı basılır');
  else bad('eşleşme yokken boş bilgi satırı basılır', JSON.stringify(none));

  await pressKey('Escape');
  await sleep(350);
  const esc = JSON.parse(await ev(`JSON.stringify({
    hidden: document.querySelector('#runCfgMenu').hidden,
    chip: (document.querySelector('#rcFilterClear') || {}).hidden === true,
    vis: ${VIS}.length,
    provs: document.querySelectorAll('#rcProvFly .rc-prov').length,
  })`));
  if (!esc.hidden && esc.chip === true && esc.vis >= 1 && esc.provs >= 1) {
    ok('Esc dolu süzgeci temizler, menü açık kalır (liste baştan kurulur)');
  } else {
    bad('Esc dolu süzgeci temizler, menü açık kalır (liste baştan kurulur)', JSON.stringify(esc));
  }

  // Arama KANALI seçicisi menünün içinde: seçim değişince altındaki açıklama
  // ("yerleşik" / "uygulama araması") aynı turda tazelenmelidir — eskiden menü
  // yeniden kurulana kadar ESKİ yolu anlatıyordu.
  await ev(`(() => {
    const sel = document.querySelector('#inSearch');
    sel.value = 'native';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(300);
  const noteNative = await ev(`(document.querySelector('#inSearchNote') || {}).textContent || ''`);
  if (/yerleşik/.test(noteNative)) ok('arama kanalı notu seçimle tazelenir ("yerleşik arama")');
  else bad('arama kanalı notu seçimle tazelenir ("yerleşik arama")', JSON.stringify(noteNative));

  await ev(`(() => {
    const sel = document.querySelector('#inSearch');
    sel.value = 'local';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(300);
  const noteLocal = await ev(`(document.querySelector('#inSearchNote') || {}).textContent || ''`);
  if (/web_search/.test(noteLocal)) ok('arama kanalı notu "uygulama araması" yolunu anlatır');
  else bad('arama kanalı notu "uygulama araması" yolunu anlatır', JSON.stringify(noteLocal));

  // Menüyü kapat ve seçimi otomatiğe döndür (sonraki adımlar etkilenmesin).
  await ev(`(() => {
    const sel = document.querySelector('#inSearch');
    sel.value = '';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#btnRunCfg').click();
    return true;
  })()`);
  await sleep(400);
  const closed = await ev("document.querySelector('#runCfgMenu').hidden === true");
  if (closed === true) ok('model menüsü kapanır (geri açılışta filtre temiz başlar)');
  else bad('model menüsü kapanır', 'hidden = ' + JSON.stringify(closed));

  // Süzgeç yaz → menüyü kapat → yeniden aç: süzgeç BOŞ ve tam liste dönmeli.
  // (Kapanışta süzgeç sıfırlanmazsa menü, kullanıcının unuttuğu aramayla
  // daraltılmış hâlde açılıyor ve "modellerim kayboldu" gibi görünüyordu.)
  await ev("document.querySelector('#btnRunCfg').click()");
  await sleep(350);
  await typeText('beta');
  await sleep(300);
  await ev("document.querySelector('#btnRunCfg').click()"); // kapat
  await sleep(350);
  await ev("document.querySelector('#btnRunCfg').click()"); // yeniden aç
  await sleep(400);
  const reopened = JSON.parse(await ev(`JSON.stringify({
    chip: (document.querySelector('#rcFilterClear') || {}).hidden === true,
    provs: document.querySelectorAll('#rcProvFly .rc-prov').length,
    rows: ${VIS}.length,
  })`));
  if (reopened.chip === true && reopened.provs >= 1 && reopened.rows >= 1) {
    ok('kapanışta süzgeç sıfırlanır: yeniden açılışta tam liste gelir');
  } else {
    bad('kapanışta süzgeç sıfırlanır: yeniden açılışta tam liste gelir', JSON.stringify(reopened));
  }
  await ev("document.querySelector('#btnRunCfg').click()"); // temiz kapat
  await sleep(300);

  // 4) coder ekranında seçici pasif (gerçek yol: ekranı değiştir + yeni görev)
  await ev(`(async () => {
    const btn = document.querySelector('.ss-btn[data-screen="agent"]');
    if (btn) btn.click();
    return true;
  })()`);
  await sleep(500);
  await ev(`document.querySelector('#btnNewChat').click()`);
  await sleep(800);
  const coderState = await ev(`(() => {
    const sel = document.querySelector('#inSearch');
    return JSON.stringify({ disabled: !!sel && sel.disabled === true, mode: (document.querySelector('#modeBadge') || {}).textContent });
  })()`);
  const cs = JSON.parse(coderState);
  if (cs.disabled === true) ok('coder ekranında arama seçici pasif');
  else bad('coder ekranında arama seçici pasif', `disabled = ${JSON.stringify(cs.disabled)} (rozet: ${cs.mode})`);
} catch (e) {
  bad('kontrol koşusu', String(e && e.message || e));
} finally {
  try { child.kill(); } catch { /* yoksay */ }
  try { up.close(); } catch { /* yoksay */ }
}

// ── rapor ─────────────────────────────────────────────────────────────────

let failed = 0;
for (const r of results) {
  if (!r.pass) failed++;
  console.log(`${r.pass ? 'ok  ' : 'FAIL'} ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
}
console.log(failed ? `\nFAIL (${failed}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
if (failed && appLog) console.log('\n--- uygulama günlüğü (son 2000) ---\n' + appLog.slice(-2000));
process.exit(failed ? 1 : 0);
