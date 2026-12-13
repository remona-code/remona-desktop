#!/usr/bin/env node
// reMona — "otomasyonlar projeye ÖZEL" kuralının canlı doğrulaması.
//
// Kural (2026-10-14): zamanlanmış görev artık projeye bağlıdır. Görev, o an
// SEÇİLİ proje ne olursa olsun KENDİ projesinin klasöründe koşar ve açılan
// görev sohbeti o projenin altında listelenir. Eski davranış (görevin seçili
// projeyi miras alması) arka planda yanlış klasörde koşma hatasıydı.
//
// Üç soru yanıtlanır:
//   1) Görevler paneli projeye göre GRUPLANIR mı (grup başlığı + kartlar,
//      projesiz grup en sonda)?
//   2) Görev formu proje seçicisi taşır ve seçim kayda geçer mi?
//   3) KOŞU: başka bir proje SEÇİLİYKEN görev kendi projesinin klasörüyle
//      uca gider mi (ve görev sohbeti o projeye düşer mi)?
//
// Kullanım: node tools/automation-project-check.mjs     (bitince PASS/FAIL)
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';
// Arayüz metni iddiaları ("Projesiz" grubu, "Daha fazla göster") KAYNAK dilde
// yazılmıştır; varsayılan arayüz dili İngilizce olduğu için sabitlenmezse kapı
// kendi dil beklentisiyle çelişir (ölçüldü: grup "No project" adıyla çizildi).
import './lang-pin.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const CDP_PORT = Number(process.env.AUTOMATION_PROJECT_CDP_PORT || 9461);
const tmp = mkdtemp('remona-auto-proj-');
const userDataDir = path.join(tmp, 'userData');
const wsA = path.join(tmp, 'proje-a');
const wsB = path.join(tmp, 'proje-b');
for (const d of [userDataDir, wsA, wsB]) fs.mkdirSync(d, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const ok = (name, extra = '') => console.log('PASS ' + name + (extra ? ' — ' + extra : ''));
const bad = (name, extra = '') => { fails.push(name); console.log('FAIL ' + name + (extra ? ' — ' + extra : '')); };

// ── sahte uç: gönderilen workspace'i kaydeder (kural 3'ün kanıtı) ──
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
      res.write('event: assistant_text\ndata: ' + JSON.stringify({ text: 'tamam.', request_id: 'r1' }) + '\n\n');
      res.write('event: done\ndata: ' + JSON.stringify({ reason: 'completed', final_text: 'tamam.', steps: 1, tool_calls: 0, duration_ms: 60, request_id: 'r1' }) + '\n\n');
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

// ── store tohumu: iki proje + birine bağlı görev ──
const PROVIDER_ID = 'p_autoproj';
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  providers: [{
    id: PROVIDER_ID, preset: 'custom', name: 'Test uç',
    baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'test-key', enabled: true, agent: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
}, null, 2), 'utf8');

// Görev, proje A'ya bağlı ve VADESİ GELMİŞ (nextRunAt geçmiş) — "Şimdi
// çalıştır" düğmesi de aynı yolu kullanır ama due yolu kendiliğinden koşar.
const TASK_ID = 'task-a';
function seedStore() {
  fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    config: {
      defaultModel: PROVIDER_ID + '::glm-test', workspace: '', permMode: 'full',
      activeScreen: 'agent', subagents: { auto: false, max: 3 },
      egress: { autoStart: false, mode: 'manual', manualUrls: [] },
      automations: [{
        id: TASK_ID, name: 'Proje A raporu', prompt: 'A projesini özetle',
        mode: 'agent', model: '', projectId: 'projA',
        intervalMin: 30, enabled: true,
        createdAt: Date.now() - 60000, lastRunAt: 0, nextRunAt: 0, history: [],
      }],
    },
    chats: [],
    projects: [
      { id: 'projA', name: 'Proje A', path: wsA, createdAt: Date.now() - 5000, collapsed: false },
      { id: 'projB', name: 'Proje B', path: wsB, createdAt: Date.now(), collapsed: false },
    ],
  }, null, 2), 'utf8');
}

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

async function bootApp() {
  await shutdown();
  seedStore();
  const env = { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' };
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
  await ev(`document.querySelector('#screenSwitch [data-screen="agent"]').click(), true`);
  await sleep(600);
}

async function shutdown() {
  try { ws && ws.close(); } catch { /* yoksay */ }
  ws = null;
  if (app) { try { app.kill(); } catch { /* yoksay */ } }
  app = null;
  await sleep(900);
}

// Görev panelini açar (Ayarlar → Görevler) ve listeyi çizer.
async function openTaskPanel() {
  return ev(`(() => {
    const b = document.querySelector('[data-spanel="gorevler"]');
    if (b) b.click();
    return !!b;
  })()`);
}

// Panelin çizili hâlini okur: grup başlıkları + her gruptaki kart sayısı.
async function panelShape() {
  return JSON.parse(await ev(`(() => {
    const box = document.querySelector('#taskList');
    if (!box) return JSON.stringify({ box: false });
    const groups = Array.from(box.querySelectorAll('.task-group')).map((g) => {
      const head = g.querySelector('.task-group-head b');
      return {
        id: g.dataset.tgroup || '',
        name: head ? head.textContent.trim() : '',
        cards: g.querySelectorAll('.task-card').length,
        sub: (g.querySelector('.task-group-sub') || {}).textContent || '',
      };
    });
    return JSON.stringify({
      box: true,
      groups,
      cards: box.querySelectorAll('.task-card').length,
      grouped: box.querySelectorAll('.task-group').length > 0,
    });
  })()`));
}

try {
  // ── senaryo 1: panel projeye göre gruplanır ──
  await bootApp();
  const opened = await openTaskPanel();
  opened ? ok('Görevler paneli açıldı') : bad('Görevler sekmesi bulunamadı');
  await sleep(700);

  const shape = await panelShape();
  if (!shape.box) {
    bad('görev listesi çizilmedi');
  } else {
    shape.cards === 1 ? ok('görev kartı çizildi', 'kart=' + shape.cards) : bad('kart sayısı beklenmedik', JSON.stringify(shape));
    shape.grouped ? ok('panel projeye göre gruplandı', shape.groups.map((g) => `${g.name}:${g.cards}`).join(' | '))
      : bad('panel gruplanmadı (tek düz liste)', JSON.stringify(shape));
    const g = shape.groups[0] || {};
    g.id === 'projA' ? ok('grup görevin projesine bağlı', g.id) : bad('grup kimliği yanlış', JSON.stringify(shape.groups));
    g.name === 'Proje A' ? ok('grup başlığı proje adını yazar', g.name) : bad('grup başlığı yanlış', g.name);
    String(g.sub).split('·').pop().trim() === wsA
      ? ok('grup alt satırı koşu klasörünü gösterir', g.sub)
      : bad('grup alt satırı klasörü göstermiyor',
        JSON.stringify({ sub: String(g.sub), sonParca: String(g.sub).split('·').pop().trim(), beklenen: wsA }));
    // Boş proje (Proje B) grup AÇMAZ — yalnız dolu gruplar çizilir.
    !shape.groups.some((x) => x.id === 'projB')
      ? ok('boş proje grubu çizilmez')
      : bad('boş proje grubu çizildi', JSON.stringify(shape.groups));
  }

  // ── senaryo 2: görev formu proje seçicisi + kalıcılık ──
  const modal = await ev(`(() => {
    document.querySelector('#btnTaskAdd').click();
    const m = document.querySelector('#modalTask');
    const sel = document.querySelector('#tProject');
    return JSON.stringify({
      open: !!m && !m.classList.contains('hidden'),
      hasSel: !!sel,
      options: sel ? Array.from(sel.options).map((o) => o.value + '=' + o.textContent.trim()).join(' ; ') : '',
      hint: (document.querySelector('#tProjectHint') || {}).textContent || '',
    });
  })()`);
  const md = JSON.parse(modal);
  md.open ? ok('görev formu açıldı') : bad('görev formu açılmadı');
  md.hasSel ? ok('formda proje seçici var', md.options) : bad('proje seçici yok');
  /Proje A/.test(md.options) && /Projesiz/.test(md.options)
    ? ok('seçenekler projeleri ve projesizliği listeler')
    : bad('seçenek listesi eksik', md.options);
  /klasör|çalışma alanı/.test(md.hint) ? ok('seçim ipucu klasörü anlatır', md.hint.slice(0, 70)) : bad('ipucu yok', md.hint);

  // Proje B seçip kaydet: görev B'ye bağlanmalı (kayıt yolu + kalıcılık).
  await ev(`(() => {
    document.querySelector('#tName').value = 'Proje B görevi';
    document.querySelector('#tPrompt').value = 'B projesini özetle';
    const sel = document.querySelector('#tProject');
    sel.value = 'projB';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#tSave').click();
    return 1;
  })()`);
  await sleep(900);
  const afterSave = await panelShape();
  const savedB = afterSave.groups.find((x) => x.id === 'projB');
  savedB && savedB.cards === 1
    ? ok('kaydedilen görev seçilen projenin grubuna düştü', `Proje B:${savedB.cards}`)
    : bad('kayıt projeye bağlanmadı', JSON.stringify(afterSave.groups));
  const persisted = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8'));
  const t2 = (persisted.config.automations || []).find((t) => t.name === 'Proje B görevi');
  t2 && t2.projectId === 'projB'
    ? ok('proje bağı diske yazıldı', t2.id)
    : bad('diske yazılan kayıt yanlış', JSON.stringify(t2));

  // ── senaryo 3: KOŞU görevin KENDİ projesinde (seçili proje başka olsa da) ──
  // Seçili proje Proje B yapılır; koşacak görev Proje A'ya bağlıdır. Eski
  // davranışta koşu B'nin klasörüne giderdi.
  await ev(`(() => {
    const rows = Array.from(document.querySelectorAll('#chatList .proj-row'));
    const b = rows.find((r) => { const n = r.querySelector('.proj-name'); return n && n.textContent.trim() === 'Proje B'; });
    if (b) b.click();
    return b ? 1 : 0;
  })()`);
  await sleep(600);
  const selNow = await ev(`(() => { const r = document.querySelector('#chatList .proj-row.selected .proj-name'); return r ? r.textContent.trim() : ''; })()`);
  selNow === 'Proje B' ? ok('seçili proje Proje B yapıldı (çapraz durum)', selNow)
    : bad('proje seçilemedi', JSON.stringify(selNow));

  // "Şimdi çalıştır" ile Proje A görevini koştur (zamanlayıcıyı beklememek için).
  sentWorkspaces.length = 0;
  const ran = await ev(`(() => {
    const card = document.querySelector('#taskList .task-card[data-task="${TASK_ID}"]');
    if (!card) return 0;
    const b = card.querySelector('[data-task-run]');
    if (b) b.click();
    return b ? 1 : 0;
  })()`);
  ran ? ok('görev "Şimdi çalıştır" ile tetiklendi') : bad('görev kartı/düğmesi bulunamadı');
  for (let i = 0; i < 80 && !sentWorkspaces.length; i++) await sleep(300);
  await sleep(1500);

  const outWs = sentWorkspaces[sentWorkspaces.length - 1];
  if (!sentWorkspaces.length) {
    bad('koşu uca ulaşmadı (istek yok)', appLog.slice(-400));
  } else if (String(outWs) === wsA) {
    ok('koşu görevin KENDİ projesinin klasörüyle gitti', outWs);
  } else {
    bad('koşu yanlış klasörle gitti (seçili projeyi miras aldı)',
      JSON.stringify({ giden: outWs, beklenen: wsA, seciliProje: wsB }));
  }

  // Açılan görev sohbeti Proje A'nın altında görünmeli.
  const listed = await ev(`(() => {
    const rows = Array.from(document.querySelectorAll('#chatList .proj-row'));
    const a = rows.find((r) => { const n = r.querySelector('.proj-name'); return n && n.textContent.trim() === 'Proje A'; });
    if (!a) return JSON.stringify({ found: false });
    const box = a.nextElementSibling;
    const items = box && box.classList.contains('proj-chats') ? box.querySelectorAll('.chat-item') : [];
    return JSON.stringify({ found: true, items: items.length,
      titles: Array.from(items).map((i) => (i.querySelector('.ci-title') || {}).textContent || '').join('|') });
  })()`);
  const li = JSON.parse(listed);
  li.found && li.items >= 1
    ? ok('koşunun açtığı görev projesinin altında listelendi', `Proje A: ${li.items} satır`)
    : bad('görev sohbeti projesinin altında görünmüyor', listed);

  // Geçmiş kaydı görevin kendi kartına yazıldı mı (koşu gerçekten o göreve ait).
  const hist = JSON.parse(await ev(`(() => {
    const card = document.querySelector('#taskList .task-card[data-task="${TASK_ID}"]');
    if (!card) return JSON.stringify({ card: false });
    const li = card.querySelector('.task-hist li');
    return JSON.stringify({ card: true, line: li ? li.textContent.trim() : '' });
  })()`));
  hist.card && hist.line
    ? ok('koşu görevin geçmişine yazıldı', hist.line.slice(0, 60))
    : bad('görev geçmişi güncellenmedi', JSON.stringify(hist));

  // ── senaryo 4: proje silinince görev projesiz kalır (silinmez) ──
  await ev(`(() => {
    const rows = Array.from(document.querySelectorAll('#chatList .proj-row'));
    const a = rows.find((r) => { const n = r.querySelector('.proj-name'); return n && n.textContent.trim() === 'Proje A'; });
    const del = a && a.querySelector('[data-pact="delete"]');
    if (del) del.click();
    return del ? 1 : 0;
  })()`);
  await sleep(700);
  // Onay diyaloğu: silme butonu.
  const confirmed = await ev(`(() => {
    const m = document.querySelector('#modalAsk');
    if (!m || m.classList.contains('hidden')) return 0;
    const okb = document.querySelector('#askOk');
    if (okb) okb.click();
    return 1;
  })()`);
  await sleep(900);
  const afterDel = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8'));
  const orphan = (afterDel.config.automations || []).find((t) => t.id === TASK_ID);
  if (!orphan) {
    bad('görev, projesiyle birlikte SİLİNDİ (silinmemeliydi)');
  } else if (orphan.projectId) {
    bad('proje silindikten sonra görev hâlâ silinmiş projeye bağlı', orphan.projectId);
  } else {
    ok('proje silinince görev projesiz kaldı (kayıt korundu)', confirmed ? 'onay diyaloğu görüldü' : 'onay diyaloğu görülmedi');
  }
  const shape2 = await panelShape();
  const loose = shape2.groups.find((x) => x.id === '');
  loose && loose.name === 'Projesiz'
    ? ok('projesiz görevler en sonda "Projesiz" grubunda', `kart=${loose.cards}`)
    : bad('projesiz grup oluşmadı', JSON.stringify(shape2.groups));

  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const shotFile = path.join(appDir, 'artifacts', 'automation-project.png');
  fs.mkdirSync(path.dirname(shotFile), { recursive: true });
  fs.writeFileSync(shotFile, Buffer.from(shot.data, 'base64'));
  console.log('ekran görüntüsü: ' + shotFile);
} catch (e) {
  bad('senaryo çalıştırılamadı', String((e && e.message) || e));
  if (appLog) console.log('--- uygulama günlüğü (son 800) ---\n' + appLog.slice(-800));
} finally {
  await shutdown();
  up.close();
}

console.log(fails.length ? `\nFAIL ${fails.length}` : '\nTÜMÜ GEÇTİ');
process.exit(fails.length ? 1 : 0);
