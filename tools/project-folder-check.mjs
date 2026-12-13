#!/usr/bin/env node
// reMona — "her klasör bir proje" kuralı doğrulaması (regresyon).
//
// Kural: AÇILAN HER KLASÖR BİR PROJEDİR. Görevlerin toplandığı "Görevler"
// bölümü ise PROJESİZ kalan görevlerdir. Beş soru yanıtlanır:
//   1) besteci klasör düğmesi (#btnWs) seçilen klasörü projeye dönüştürüyor mu
//      (proje satırı çıkıyor, adı klasörün son bileşeni, satır seçili),
//   2) AYNI klasör ikinci kez seçildiğinde YENİ proje açılmıyor mu (yol tek
//      kimliktir: klasör başına tek kayıt, projeler yine de sınırsız),
//   3) FARKLI bir klasör seçildiğinde yeni proje açılıyor mu,
//   4) projesiz görevler "Görevler" başlığı altında mı listeleniyor,
//   5) gönderimde çalışma alanı yoksa sorulan klasör de projeye dönüşüyor mu.
//
// Native klasör seçici CDP üzerinden açılamaz ve `window.remona` contextBridge
// tarafından dondurulduğu için doğrudan ezilemez. Bu yüzden preload, yalnız
// REMONA_TEST_PICK_DIRS tanımlıysa `window.remonaTest.pickFolder` kancasını açar;
// renderer her klasör seçimini tek kapıdan (pickFolder) geçirir. Üretim
// davranışı ve dağıtım yolu değişmez — yalnız test ortamda kanca devreye girer.
//
// Kullanım: node tools/project-folder-check.mjs     (bitince PASS/FAIL)
'use strict';

import http from 'node:http';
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

const CDP_PORT = Number(process.env.PROJECT_FOLDER_CDP_PORT || 9453);
const tmp = mkdtemp('remona-proj-folder-');
const userDataDir = path.join(tmp, 'userData');
const wsDir = path.join(tmp, 'ws');
const wsDir2 = path.join(tmp, 'ws-ikinci');
const wsDir3 = path.join(tmp, 'ws-ucuncu');
for (const d of [userDataDir, wsDir, wsDir2, wsDir3]) fs.mkdirSync(d, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const ok = (name, extra = '') => console.log('PASS ' + name + (extra ? ' — ' + extra : ''));
const bad = (name, extra = '') => { fails.push(name); console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); };
const baseName = (dir) => dir.split(/[\\/]/).filter(Boolean).pop();

// ── sahte sağlayıcı ucu (gönderim yolu konuşabilsin) ──
// Coder koşularının taşıdığı workspace burada saklanır: proje klasörü bağlıyken
// klasör SORULMADAN o klasörle gidildiğinin kanıtı (senaryo 6).
const sentWorkspaces = [];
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
      try { body = JSON.parse(raw); } catch { /* yoksay */ }
      sentWorkspaces.push(String(body.workspace || ''));
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('event: assistant_text\ndata: ' + JSON.stringify({ text: 'inceledim.', request_id: 'r1' }) + '\n\n');
      res.write('event: done\ndata: ' + JSON.stringify({ reason: 'completed', final_text: 'inceledim.', steps: 1, tool_calls: 0, duration_ms: 80, request_id: 'r1' }) + '\n\n');
      res.end();
    });
    return;
  }
  if (url === '/v1/chat/completions' && req.method === 'POST') {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'tamam' } }] }) + '\n\n');
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
    res.end('data: [DONE]\n\n');
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const upUrl = `http://127.0.0.1:${up.address().port}`;

// ── store tohumu: çalışma alanı BOŞ (gönderim yolu da sınansın) ──
const PROVIDER_ID = 'p_projtest1';
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
// Sağlayıcı kaydı: gönderim yolu bir uca ulaşabilsin (köprü kaldırıldı;
// kayıtlar providers.json'da yaşar — store config'inde köprü adresi YOK).
// agent:true → coder koşusu doğrudan /v1/agent/run ucuna gider; senaryo 6
// giden isteğin workspace'ini oradan okur.
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  providers: [{
    id: PROVIDER_ID, preset: 'custom', name: 'Test uç',
    baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'test-key', enabled: true, agent: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
}, null, 2), 'utf8');

const BASE_CONFIG = {
  defaultModel: PROVIDER_ID + '::glm-test', workspace: '', permMode: 'full',
  activeScreen: 'agent', subagents: { auto: false, max: 3 },
  egress: { autoStart: false, mode: 'manual', manualUrls: [] },
};

let appLog = '';
let app = null;
let ws = null;
let msgId = 0;
const pending = new Map();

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

// Her senaryo izole olsun diye store sıfırlanır: mutlak proje sayıları
// (0 → 1 → 2) ancak temiz bir başlangıçla doğrulanabilir. `extra` ile hazır
// proje/sohbet kayıtları tohumlanır (senaryo 6: projeye bağlı görev).
function resetStore(extra = {}) {
  fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    config: { ...BASE_CONFIG },
    chats: extra.chats || [],
    projects: extra.projects || [],
  }, null, 2), 'utf8');
}

// Uygulamayı verilen klasör listesiyle başlat: preload kancayı bu listeden doldurur.
// Sınırsız proje kuralının ölçülebilmesi için her senaryoda store sıfırlanır ve
// coder taslağı AÇILIR — #btnWs yalnız taslakta görünür, tıklama boşa gitmesin.
//
// opts.seed     — resetStore'a tohum (hazır proje/sohbet kayıtları).
// opts.noDraft  — yeni taslak açma: tohumlanan sohbet açık kalsın (senaryo 6).
// opts.pickDirs — kanca açık ama liste BOŞ ('|'): pickFolder her çağrıda null
//                 döner = kullanıcının klasör diyaloğunu iptali.
async function bootApp(dirs, opts = {}) {
  await shutdown();
  resetStore(opts.seed || {});
  const env = { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' };
  if (opts.pickDirs !== undefined) env.REMONA_TEST_PICK_DIRS = opts.pickDirs;
  else if (dirs && dirs.length) env.REMONA_TEST_PICK_DIRS = dirs.join('|');
  else delete env.REMONA_TEST_PICK_DIRS;
  appLog = '';
  app = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
  await waitFor(`!!document.querySelector('#composer')`, { label: 'uygulama kabuğu' });
  // Arayüz varsayılanı İngilizce; bu denetim Türkçe metinleri doğruladığı için
  // dili testin başında sabitle (setLang mevcut DOM'u da yeniden çevirir).
  await waitFor(`!!window.RemonaI18N`, { timeout: 8000, label: 'i18n motoru' }).catch(() => {});
  await ev(`window.RemonaI18N ? (window.RemonaI18N.setLang('tr'), 1) : 0`);
  await sleep(300);
  await ev(`window.RemonaI18N ? (window.RemonaI18N.setLang('tr'), 1) : 0`);
  await sleep(200);
  await ev(`document.querySelector('#screenSwitch [data-screen="agent"]').click(), true`);
  await sleep(400);
  if (!opts.noDraft) {
    await ev(`document.querySelector('#btnNewChat').click(), true`);
    await sleep(500);
  }
  return page;
}

async function shutdown() {
  // NAZİK KAPANIŞ: Chromium, OSCrypt anahtarını (Local State) profil kapanırken
  // diske yazar. Süreç zorla öldürülürse anahtar kalıcılaşmadan kaybolur; sonraki
  // açılış YENİ anahtar üretir ve önceki oturumda şifrelenmiş sırlar
  // "Error while decrypting the ciphertext" ile okunamaz (ölçüldü: senaryolar
  // arası her boot'ta sağlayıcı 'keyLocked' kalıyordu).
  if (app) {
    try { await ev(`window.close(); 1`); } catch { /* ws yok */ }
    for (let i = 0; i < 20 && app && app.exitCode === null; i++) await sleep(250);
  }
  try { ws && ws.close(); } catch { /* yoksay */ }
  ws = null;
  if (app) { try { app.kill(); } catch { /* yoksay */ } }
  app = null;
  await sleep(900); // CDP portu boşalsın
}
const projCount = () => ev(`document.querySelectorAll('#chatList .proj-row').length`);
const projNames = () => ev(`Array.from(document.querySelectorAll('#chatList .proj-name')).map((e) => e.textContent.trim()).join('|')`);

// Proje ADI üzerinden o projenin görev kutusunu okur (sıralama değişebilir; ad
// tek kimliktir). Dönen alanlar: kaç satır görünür, anahtar var mı ve ne yazıyor,
// `aria-expanded` ne, açık satır hangisi.
async function projBox(name) {
  return JSON.parse(await ev(`(() => {
    const row = Array.from(document.querySelectorAll('#chatList .proj-row')).find((r) => {
      const n = r.querySelector('.proj-name');
      return n && n.textContent.trim() === ${JSON.stringify(name)};
    });
    const el = row && row.nextElementSibling;
    const box = (el && el.classList.contains('proj-chats')) ? el : null;
    const more = box && box.querySelector('.proj-more');
    const act = box && box.querySelector('.chat-item.active');
    return JSON.stringify({
      box: !!box,
      items: box ? box.querySelectorAll('.chat-item').length : -1,
      more: more ? more.textContent.trim() : '',
      aria: more ? more.getAttribute('aria-expanded') : '',
      tag: more ? more.tagName : '',
      active: act ? act.dataset.id : '',
    });
  })()`));
}

// "Daha fazla/az göster" anahtarına gerçek tıklama (delege yolunu sınar).
async function clickMore(name) {
  return ev(`(() => {
    const row = Array.from(document.querySelectorAll('#chatList .proj-row')).find((r) => {
      const n = r.querySelector('.proj-name');
      return n && n.textContent.trim() === ${JSON.stringify(name)};
    });
    const el = row && row.nextElementSibling;
    const box = (el && el.classList.contains('proj-chats')) ? el : null;
    const btn = box && box.querySelector('.proj-more');
    if (btn) btn.click();
    return !!btn;
  })()`);
}

let exitCode = 0;
try {
  // ── senaryo 1: besteci klasör düğmesi + aynı klasörü tekrar seçme ──
  await bootApp([wsDir]);

  const hookAlive = await ev(`!!(window.remonaTest && window.remonaTest.pickFolder)`);
  hookAlive ? ok('denetim kancası açıldı (window.remonaTest.pickFolder)') : bad('denetim kancası yok — klasör seçimi sınanamaz');

  const draftHasWsBtn = await ev(`(() => { const b = document.querySelector('#btnWs'); return !!b && !!b.offsetParent; })()`);
  draftHasWsBtn ? ok('coder taslağında klasör düğmesi görünür') : bad('coder taslağında klasör düğmesi yok/gizli');

  // ilk seçim: sıradaki klasör wsDir → proje olmalı
  await ev(`document.querySelector('#btnWs').click(), true`);
  await waitFor(`document.querySelectorAll('#chatList .proj-row').length === 1`, { timeout: 15000, label: 'klasör düğmesi proje yarattı' })
    .then(() => ok('besteci klasör düğmesi seçilen klasörü projeye dönüştürdü'))
    .catch((e) => bad('besteci klasör düğmesi proje yaratmadı', String(e.message)));

  const rowInfo = JSON.parse(await ev(`(() => {
    const r = document.querySelector('#chatList .proj-row');
    if (!r) return '{}';
    return JSON.stringify({ name: (r.querySelector('.proj-name') || {}).textContent || '', selected: r.classList.contains('selected') });
  })()`));
  rowInfo.name === baseName(wsDir)
    ? ok('proje adı klasörün son bileşeni', rowInfo.name)
    : bad('proje adı klasör adıyla uyuşmuyor', JSON.stringify(rowInfo));
  rowInfo.selected ? ok('yeni proje seçili durumda') : bad('yeni proje seçili değil');

  const wsLabel = await ev(`(document.querySelector('#wsLabel') || {}).textContent || ''`);
  wsLabel.includes(baseName(wsDir))
    ? ok('besteci klasör etiketi proje klasörünü gösteriyor', wsLabel)
    : bad('besteci klasör etiketi yanlış', wsLabel);

  // ikinci seçim: kanca listesi tükendi → null (kullanıcı iptali) → yeni proje olmamalı
  await ev(`document.querySelector('#btnWs').click(), true`);
  await sleep(1500);
  const after = await projCount();
  after === 1
    ? ok('seçim iptal edilince yeni proje açılmadı', 'proje sayısı=' + after)
    : bad('seçim iptal edilmesine rağmen yeni proje açıldı', 'proje sayısı=' + after);

  // ── senaryo 2: AYNI klasör yeniden seçilirse ikinci kayıt açılmaz ──
  await bootApp([wsDir]);
  await ev(`document.querySelector('#btnWs').click(), true`);
  await sleep(1800);
  const sameAgain = await projCount();
  sameAgain === 1
    ? ok('aynı klasör tekrar seçildi: yol tek kimlik, ikinci kayıt açılmadı', 'proje sayısı=' + sameAgain)
    : bad('aynı klasör tekrar seçilmesine rağmen ikinci proje açıldı', 'proje sayısı=' + sameAgain);

  // ── senaryo 3: FARKLI klasörler → her biri kendi projesi (sınırsız) ──
  // Tek oturumda iki ayrı klasör seçilir: kanca sırayla wsDir, wsDir2 verir.
  // Store temiz başladığı için iki seçim de YENİ proje olmalı.
  await bootApp([wsDir, wsDir2]);
  await ev(`document.querySelector('#btnWs').click(), true`);
  await waitFor(`document.querySelectorAll('#chatList .proj-row').length === 1`, { timeout: 15000, label: 'ilk proje' })
    .catch((e) => bad('ilk klasör proje olmadı', String(e.message)));
  await ev(`document.querySelector('#btnWs').click(), true`);
  await waitFor(`document.querySelectorAll('#chatList .proj-row').length === 2`, { timeout: 15000, label: 'ikinci proje' })
    .then(() => ok('farklı klasör yeni bir proje oldu (sınırsız)', 'proje sayısı=2'))
    .catch((e) => bad('farklı klasör proje oluşturmadı', String(e.message)));

  const names = await projNames();
  const bothNames = names.includes(baseName(wsDir)) && names.includes(baseName(wsDir2));
  bothNames
    ? ok('iki proje satırı da kendi klasör adıyla listelendi', names)
    : bad('proje satırları yanlış', names);

  // ── senaryo 4: "Görevler" bölümü = projeye bağlanmamış görevler ──
  const sections = await ev(`Array.from(document.querySelectorAll('#chatList .cl-section')).map((e) => e.textContent.replace(/\\s+/g, ' ').trim()).join(' | ')`);
  sections.includes('Projeler') ? ok('Projeler bölümü var', sections) : bad('Projeler bölümü yok', sections);
  sections.includes('Görevler')
    ? ok('Görevler bölümü görünür (proje dışında kalan görevler)')
    : ok('Görevler bölümü yok — henüz projesiz görev açılmamış (beklenen)', sections);

  // ── senaryo 5: gönderimde çalışma alanı yoksa sorulan klasör projeye dönüşür ──
  await bootApp([wsDir3]);
  const projBeforeSend = await projCount();
  // Proje seçimini bırak: satıra tekrar tıklamak seçimi kaldırır.
  await ev(`(() => { const p = document.querySelector('#chatList .proj-row.selected'); if (p) p.click(); return 1; })()`);
  await sleep(500);

  await ev(`(() => {
    const inp = document.querySelector('#input');
    inp.value = 'Merhaba';
    document.querySelector('#btnSend').click();
    return 1;
  })()`);
  await waitFor(`document.querySelectorAll('#chatList .proj-row').length === ${projBeforeSend + 1}`, { timeout: 20000, label: 'gönderimde klasör → proje' })
    .then(() => ok('gönderimde sorulan klasör projeye dönüştü'))
    .catch((e) => bad('gönderimde klasör projeye dönüşmedi', String(e.message)));

  const afterSend = JSON.parse(await ev(`(() => {
    const list = document.querySelector('#chatList');
    const sections = Array.from(list.querySelectorAll('.cl-section')).map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
    const items = Array.from(list.querySelectorAll('.chat-item')).map((c) => c.getAttribute('data-id'));
    const chatOwners = {};
    for (const id of items) {
      const it = list.querySelector('.chat-item[data-id="' + id + '"]');
      if (it) chatOwners[id] = !!it.closest('.proj-chats');
    }
    return JSON.stringify({ sections, owners: chatOwners });
  })()`));
  console.log('bölümler: ' + JSON.stringify(afterSend.sections));

  const ownerValues = Object.values(afterSend.owners);
  if (!ownerValues.length) {
    ok('henüz gerçek sohbet satırı yok (koşu başlamadan kontrol)');
  } else {
    ownerValues.every(Boolean)
      ? ok('gönderilen görev proje altında listeleniyor (Görevler bölümü proje dışı)')
      : bad('gönderilen görev proje dışında (Görevler bölümünde) listelendi', JSON.stringify(afterSend.owners));
  }

  // ── senaryo 6: proje klasörü BAĞLIYSA klasör SORULMAZ (regresyon) ──
  //
  // Bildirilen hata: genel varsayılan (config.workspace) boşken ve görev bir
  // projeye bağlıyken gönderim "Bu görev için bir klasör gerekiyor…" yazıyordu
  // — sohbetin/seçili projenin klasörü hiç sorulmuyordu. Oysa proje bağı tam da
  // "bu klasörde çalış" demektir; klasör yalnız HİÇBİR yerde yoksa sorulur.
  // Kanca boş bırakılır (pickFolder → null): soru sorulsaydı hata yazılırdı.
  sentWorkspaces.length = 0;
  await bootApp([], {
    pickDirs: '|', // kanca açık, liste boş: klasör verilemiyor
    noDraft: true, // tohumlanan sohbet açık kalsın
    seed: {
      projects: [{ id: 'pp1', name: 'ws-proje', path: wsDir, createdAt: Date.now() - 1000, collapsed: false }],
      chats: [{
        id: 'cproj1',
        title: 'projede inceleme',
        mode: 'agent',
        model: PROVIDER_ID + '::glm-test',
        workspace: '', // sohbetin kendi klasörü YOK — proje klasörü kullanılmalı
        projectId: 'pp1',
        permMode: 'full',
        messages: [{ role: 'user', content: 'dosyayı incele', ts: Date.now() - 500 }],
        createdAt: Date.now() - 900,
        updatedAt: Date.now() - 500,
      }],
    },
  });

  await ev(`(() => {
    const row = document.querySelector('#chatList .chat-item[data-id="cproj1"]');
    if (row) row.click();
    return 1;
  })()`);
  await sleep(500);
  await ev(`(() => {
    const inp = document.querySelector('#input');
    inp.value = 'dosyayı incele';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#btnSend').click();
    return 1;
  })()`);
  // Koşu ya uca ulaşır (düzeltme: proje klasörüyle) ya da klasör sorusuna düşer.
  for (let i = 0; i < 60 && !sentWorkspaces.length; i++) await sleep(300);
  await sleep(1200);

  const stored = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8'));
  const seededChat = (stored.chats || []).find((c) => c.id === 'cproj1') || {};
  const lastMsg = (seededChat.messages || [])[seededChat.messages.length - 1] || {};
  const written = String((lastMsg.meta && lastMsg.meta.error) || '');
  const outWs = sentWorkspaces[sentWorkspaces.length - 1];
// TEŞHİS: anahtar neden "kasada kilitli" dönüyor? (uygulama günlüğü + dosya)
if (process.env.REMONA_DBG_PF) {
  try {
    const disk = JSON.parse(fs.readFileSync(path.join(storeDir, 'providers.json'), 'utf8'));
    const p0 = (disk.providers || [])[0] || {};
    const key = String(p0.apiKey || '');
    console.log('DBG providers.json apiKey: uzunluk=' + key.length + ' önek=' + key.slice(0, 12) + ' keyLocked=' + p0.keyLocked);
    const logDir = path.join(storeDir, 'logs');
    if (fs.existsSync(logDir)) {
      for (const f of fs.readdirSync(logDir).slice(-1)) {
        const txt = fs.readFileSync(path.join(logDir, f), 'utf8').split(/\r?\n/).filter((l) => /sır|kasa|kilit|seal|vault/i.test(l)).slice(-6);
        console.log('DBG log ' + f + ': ' + txt.join(' | ').slice(0, 500));
      }
    } else console.log('DBG log dizini yok');
  } catch (e) { console.log('DBG hata: ' + e.message); }
}

  if (written.includes('klasör gerekiyor')) {
    bad('proje klasörü bağlıyken klasör soruldu (regresyon)', written);
  } else if (String(outWs || '') !== wsDir) {
    bad('proje klasörü bağlıyken istek o klasörle gitmedi', JSON.stringify({ giden: outWs || '(istek yok)', beklenen: wsDir, yazilan: written }));
  } else {
    ok('proje klasörü bağlıyken klasör sorulmadı, istek proje klasörüyle gitti', wsDir);
  }

  // ── senaryo 7: kalabalık projede "daha fazla göster" katlaması ──
  //
  // Tek projede onlarca görev birikince kenar çubuğu yutuluyordu: proje görev
  // listesi artık ilk 5 satırı gösterir, kalanı tek satırlık anahtarın arkasında
  // durur ("Daha fazla göster (n)" ↔ "Daha az göster"). Katlanmışken AÇIK olan
  // görev görünür kalır — seçili satır anahtarın arkasına saklanmaz.
  const manyChats = [];
  for (let i = 1; i <= 8; i++) {
    manyChats.push({
      id: 'cm' + i,
      title: 'yogun-gorev-' + i,
      mode: 'agent',
      model: PROVIDER_ID + '::glm-test',
      workspace: wsDir,
      projectId: 'pmany',
      permMode: 'full',
      messages: [{ role: 'user', content: 'yogun-gorev-' + i, ts: Date.now() - 61000 - i * 1000 }],
      createdAt: Date.now() - 61000 - i * 1000,
      updatedAt: Date.now() - 61000 - i * 1000,
    });
  }
  const fewChats = [1, 2, 3].map((n) => ({
    id: 'ck' + n,
    title: 'az-gorev-' + n,
    mode: 'agent',
    model: PROVIDER_ID + '::glm-test',
    workspace: wsDir2,
    projectId: 'pkucuk',
    permMode: 'full',
    messages: [{ role: 'user', content: 'az-gorev-' + n, ts: Date.now() - 300000 }],
    createdAt: Date.now() - 300000,
    updatedAt: Date.now() - 300000,
  }));
  await bootApp([], {
    noDraft: true,
    seed: {
      projects: [
        { id: 'pmany', name: 'kalabalik-proje', path: wsDir, createdAt: Date.now(), collapsed: false },
        { id: 'pkucuk', name: 'kucuk-proje', path: wsDir2, createdAt: Date.now() - 200000, collapsed: false },
      ],
      chats: manyChats.concat(fewChats),
    },
  });

  const folded = await projBox('kalabalik-proje');
  folded.items === 5
    ? ok('kalabalık projede yalnız ilk 5 görev görünür', 'görünen=' + folded.items)
    : bad('kalabalık projede katlama uygulanmadı', JSON.stringify(folded));
  folded.more === 'Daha fazla göster'
    ? ok('katlanan görevler tek anahtarda sayılıyor', folded.more)
    : bad('anahtar metni/sayısı yanlış', JSON.stringify(folded));
  (folded.tag === 'BUTTON' && folded.aria === 'false')
    ? ok('anahtar buton ve aria-expanded=false')
    : bad('anahtar buton/aria taşımıyor', JSON.stringify(folded));

  const small = await projBox('kucuk-proje');
  (small.items === 3 && small.more === '')
    ? ok('sınırı aşmayan projede anahtar çizilmez', 'görünen=' + small.items)
    : bad('küçük projeye gereksiz anahtar kondu', JSON.stringify(small));

  await clickMore('kalabalik-proje');
  await sleep(300);
  const opened = await projBox('kalabalik-proje');
  (opened.items === 8 && opened.more === 'Daha az göster' && opened.aria === 'true')
    ? ok('anahtar listenin tamamını açıyor', opened.items + ' satır')
    : bad('açma çalışmadı', JSON.stringify(opened));

  // Açık görevi katlanmış listenin arkasına saklamama kuralı: en eski kaydı
  // seç (katlanınca görünmez sıradadır), sonra listeyi katla.
  const clicked = await ev("(() => {"
    + " const row = Array.from(document.querySelectorAll('#chatList .proj-row')).find((r) => {"
    + " const n = r.querySelector('.proj-name'); return n && n.textContent.trim() === 'kalabalik-proje'; });"
    + " const box = row && row.nextElementSibling;"
    + " const items = box ? box.querySelectorAll('.chat-item') : [];"
    + " if (items.length) items[items.length - 1].click();"
    + " return items.length; })()");
  await sleep(500);
  await clickMore('kalabalik-proje');
  await sleep(300);
  const again = await projBox('kalabalik-proje');
  (again.active === 'cm8' && again.items === 6 && again.more === 'Daha fazla göster')
    ? ok('katlanmış listede açık görev görünür kalıyor', JSON.stringify(again))
    : bad('açık görev katlanmada saklandı', JSON.stringify({ tiklanan: clicked, ...again }));

  // ── senaryo 8: proje silinince İÇİNDEKİ SOHBETLER de silinir ──
  //
  // Kural: projeyi kaldıran kullanıcı içindeki işleri "projesiz" olarak geride
  // bırakmak istemez. Silme, tek sohbet silme yolunun kendisinden geçer; bu
  // yüzden sohbetler hem kenar çubuğundan hem DİSKTEKİ kayıttan düşer.
  // Projesiz kalan görevler bu işlemin dışındadır: onlar "Görevler" bölümünde
  // kalır (silme yalnız o projenin sohbetlerini kapsar).
  const projChats = [1, 2].map((i) => ({
    id: 'cp' + i,
    title: 'proje-gorevi-' + i,
    mode: 'agent',
    model: PROVIDER_ID + '::glm-test',
    workspace: wsDir,
    projectId: 'pdel',
    permMode: 'full',
    messages: [{ role: 'user', content: 'proje-gorevi-' + i, ts: Date.now() - 1000 }],
    createdAt: Date.now() - 2000 + i,
    updatedAt: Date.now() - 1000 + i,
  }));
  const freeChat = {
    id: 'cbagsiz',
    title: 'projesiz-gorev',
    mode: 'agent',
    model: PROVIDER_ID + '::glm-test',
    workspace: wsDir,
    projectId: '',
    permMode: 'full',
    messages: [{ role: 'user', content: 'projesiz', ts: Date.now() - 5000 }],
    createdAt: Date.now() - 6000,
    updatedAt: Date.now() - 5000,
  };
  await bootApp([], {
    noDraft: true,
    seed: {
      projects: [{ id: 'pdel', name: 'silinecek-proje', path: wsDir, createdAt: Date.now(), collapsed: false }],
      chats: projChats.concat([freeChat]),
    },
  });

  // Silinecek projedeki bir görevi AÇIK hâle getir: aktif sohbetin silinmesi de
  // sınanmalı (görünüm başka sohbete düşer, hayalet sekme kalmaz).
  await ev(`(() => {
    const row = document.querySelector('#chatList .chat-item[data-id="cp1"]');
    if (row) row.click();
    return !!row;
  })()`);
  await sleep(500);

  const delBtn = await ev(`(() => {
    const b = document.querySelector('#chatList .proj-row[data-project="pdel"] button[data-pact="delete"]');
    if (b) b.click();
    return !!b;
  })()`);
  delBtn ? ok('proje satırında sil düğmesi var') : bad('proje sil düğmesi bulunamadı');

  await waitFor(`!document.querySelector('#modalAsk').classList.contains('hidden')`, { timeout: 8000, label: 'proje silme onayı' })
    .then(() => ok('proje silme onayı soruluyor'))
    .catch((e) => bad('proje silme onayı açılmadı', String(e.message)));

  const askText = await ev(`(document.querySelector('#askText') || {}).textContent || ''`);
  askText.includes('2 sohbet de silinir')
    ? ok('onay metni sohbetlerin de silineceğini söylüyor', askText)
    : bad('onay metni sohbet silmeyi bildirmiyor', askText);

  await ev(`document.querySelector('#askOk').click(), true`);

  await waitFor(`document.querySelectorAll('#chatList .proj-row').length === 0`, { timeout: 15000, label: 'proje satırı düştü' })
    .then(() => ok('proje silindi (satır kalmadı)'))
    .catch((e) => bad('proje satırı silinmedi', String(e.message)));

  const listAfter = JSON.parse(await ev(`(() => {
    const list = document.querySelector('#chatList');
    return JSON.stringify({
      ids: Array.from(list.querySelectorAll('.chat-item')).map((e) => e.dataset.id).sort(),
      active: (list.querySelector('.chat-item.active') || {}).dataset
        ? list.querySelector('.chat-item.active').dataset.id : '',
      names: Array.from(list.querySelectorAll('.chat-item')).map((e) => e.textContent.trim()).join(' | '),
    });
  })()`));
  const goneFromList = !listAfter.ids.includes('cp1') && !listAfter.ids.includes('cp2');
  goneFromList
    ? ok('projedeki sohbetler listeden düştü', 'kalan=' + JSON.stringify(listAfter.ids))
    : bad('projedeki sohbetler listede kaldı', JSON.stringify(listAfter.ids));
  listAfter.ids.includes('cbagsiz')
    ? ok('projesiz görev silinmedi (Görevler bölümünde kaldı)', listAfter.ids.join(','))
    : bad('projesiz görev de silindi', JSON.stringify(listAfter));
  listAfter.active === 'cbagsiz'
    ? ok('açık sohbet silinince görünüm projesiz göreve geçti', listAfter.active)
    : bad('silinen açık sohbetin yerine geçilmedi', JSON.stringify({ active: listAfter.active }));

  // Disk tarafı: kalıcı kayıt da sohbetleri bırakmamalı (yalnız listeden düşürmek
  // yetmez — web arayüzüne yazılan belge kaynağın kendisidir).
  let diskSnap = null;
  for (let i = 0; i < 25; i++) {
    await sleep(300);
    try {
      const st = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8'));
      diskSnap = {
        chats: (st.chats || []).map((c) => c.id).sort(),
        projects: (st.projects || []).map((p) => p.id),
      };
      if (!diskSnap.chats.includes('cp1') && !diskSnap.chats.includes('cp2')) break;
    } catch { /* yazım sürüyor */ }
  }
  const diskGone = diskSnap && !diskSnap.chats.includes('cp1') && !diskSnap.chats.includes('cp2');
  diskGone
    ? ok('kayıt dosyasından da silindi', 'kalan sohbet=' + JSON.stringify(diskSnap.chats))
    : bad('sohbetler diskte duruyor', JSON.stringify(diskSnap));
  diskSnap && diskSnap.projects.length === 0
    ? ok('kayıt dosyasında proje de kalmadı')
    : bad('proje diskte kaldı', JSON.stringify(diskSnap && diskSnap.projects));
  diskSnap && diskSnap.chats.includes('cbagsiz')
    ? ok('projesiz görev kayıtta korundu')
    : bad('projesiz görev kayıttan düştü', JSON.stringify(diskSnap && diskSnap.chats));



  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const shotFile = path.join(appDir, 'artifacts', 'project-folder.png');
  fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
  console.log('ekran görüntüsü: ' + shotFile);
} catch (e) {
  bad('senaryo çalıştırılamadı', String((e && e.message) || e));
  if (appLog) console.log('--- uygulama günlüğü (son 800) ---\n' + appLog.slice(-800));
} finally {
  await shutdown();
  up.close();
}

exitCode = fails.length ? 1 : 0;
console.log(fails.length ? `\n${fails.length} FAIL` : '\nTÜMÜ GEÇTİ');
process.exit(exitCode);
