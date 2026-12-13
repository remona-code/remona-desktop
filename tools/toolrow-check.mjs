#!/usr/bin/env node
// Araç satırı (write/read/terminal) görünüm + akış kontrolü.
//
// Gerçek uygulamayı (Electron) İZOLE bir userData ile başlatır, sahte bir
// ajan ucuna görev gönderir ve mesaj alanını DOM üzerinden doğrular:
//   1) aynı indeksli İKİNCİ adım çağrısı önceki kartı kirletmemeli
//      (write argümanları read kartının özetine sızıyordu — regresyon)
//   2) write kartı: "Yazma" etiketi + dosya yolu + +N/−M rozeti, büyük
//      gövde kapalı (satır sade kalır)
//   3) edit kartı: küçük diff açık, +/− sayıları gövdeyle tutarlı
//   4) satır tıklaması gövdeyi açıp kapatır
//   5) akış davranışı: yazma önizlemesi altta takip eder, yukarı kaydırınca
//      bırakır; düşünce bitince "düşünüyor…"/canlı nokta kalkar ve blok kapanır
//
// Kullanım: node tools/toolrow-check.mjs        (bitince çıktı: PASS/FAIL)
'use strict';

import './lang-pin.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const CDP_PORT = Number(process.env.TOOLROW_CHECK_CDP_PORT || 9445);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-toolrow-'));
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sert zaman bütçesi: içerideki beklemeler (waitFor/CDP) üst üste düşünce koşu
// sınırsız uzayabiliyordu — iki 30 sn + 90 sn'lik zaman aşımı birleşince araç
// sınırı doluyor ve denetim "asılı" kalıyordu. Süre dolunca o ana kadarki
// sonuçlar yazılır, Electron kapatılır ve sıfırdan farklı kodla çıkılır.
const BUDGET_MS = Number(process.env.TOOLROW_CHECK_BUDGET_MS || 240000);
let reported = false;
function report(code) {
  if (reported) return;
  reported = true;
  try { if (typeof child !== 'undefined' && child) child.kill(); } catch { /* yoksay */ }
  try { if (typeof up !== 'undefined' && up) up.close(); } catch { /* yoksay */ }
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} geçti`);
  process.exit(code);
}
const budgetTimer = setTimeout(() => {
  console.log(`\n[!] zaman bütçesi doldu (${Math.round(BUDGET_MS / 1000)} sn) — o ana kadarki sonuçlar:`);
  bad('koşu zaman bütçesini aştı');
  report(1);
}, BUDGET_MS);
budgetTimer.unref?.();

// ── içerikler ─────────────────────────────────────────────────────────────

function bigFile(lines) {
  const out = ['// demo modül', "import { readFile } from 'node:fs/promises';", ''];
  for (let i = 1; i <= lines; i++) out.push(`export function adim${i}(girdi) { return girdi + ${i}; } // satır ${i}`);
  return out.join('\n');
}
const WRITE_CONTENT = bigFile(420);
const EDIT_OLD = 'function topla(a, b) {\n  return a + b;\n}\n\nfunction cikar(a, b) {\n  return a - b;\n}';
const EDIT_NEW = 'function topla(a, b) {\n  if (!sayi(a) || !sayi(b)) throw new TypeError();\n  return a + b;\n}\n\nfunction cikar(a, b) {\n  if (!sayi(a) || !sayi(b)) throw new TypeError();\n  return a - b;\n}';

function frags(obj, step = 200) {
  const args = JSON.stringify(obj);
  const out = [];
  for (let i = 0; i < args.length; i += step) out.push(args.slice(i, i + step));
  return out;
}

// İki adımlı koşu: her adımda index 0'dan başlayan çağrılar (uzak ajan
// uçlarının olay protokolü biçimi).
function eventsTwoStep() {
  const evs = [
    ['reasoning', { text: 'Önce dosyayı okuyorum.', request_id: 'r1' }],
    ['tool_call_delta', { index: 0, id: 'tc-r1', name: 'read_file', args: '', request_id: 'r1' }],
    ['tool_call_delta', { index: 0, id: '', name: '', args: '{"path":"src/ilk.js"}', request_id: 'r1' }],
    ['tool_call', { index: 0, id: 'tc-r1', name: 'read_file', arguments: { path: 'src/ilk.js' }, request_id: 'r1' }],
    ['tool_result', { id: 'tc-r1', name: 'read_file', display: 'read src/ilk.js (3 lines)', output: 'satır bir\nsatır iki\nsatır üç', is_error: false }],
    ['reasoning', { text: 'Şimdi yeni modülü yazıyorum.', request_id: 'r1' }],
  ];
  frags({ path: 'src/ikinci.js', content: WRITE_CONTENT }).forEach((c) => {
    evs.push(['tool_call_delta', { index: 0, id: '', name: '', args: c, request_id: 'r1' }]);
  });
  evs.push(['tool_call', { index: 0, id: 'tc-w1', name: 'write_file', arguments: { path: 'src/ikinci.js', content: WRITE_CONTENT }, request_id: 'r1' }]);
  evs.push(['tool_result', { id: 'tc-w1', name: 'write_file', display: 'created src/ikinci.js', output: `created src/ikinci.js (${WRITE_CONTENT.length} bytes, 424 lines)`, is_error: false }]);
  evs.push(['assistant_text', { text: 'İki adım da bitti.', request_id: 'r1' }]);
  evs.push(['done', { reason: 'completed', final_text: 'İki adım da bitti.', steps: 2, tool_calls: 2, duration_ms: 5000, request_id: 'r1' }]);
  return evs;
}

function eventsEdit() {
  const evs = [['reasoning', { text: 'Fonksiyonlara tip kontrolü ekliyorum.', request_id: 'r2' }]];
  frags({ path: 'src/math.js', old_string: EDIT_OLD, new_string: EDIT_NEW }, 160).forEach((c) => {
    evs.push(['tool_call_delta', { index: 0, id: '', name: '', args: c, request_id: 'r2' }]);
  });
  evs.push(['tool_call', { index: 0, id: 'tc-e1', name: 'edit_file', arguments: { path: 'src/math.js', old_string: EDIT_OLD, new_string: EDIT_NEW }, request_id: 'r2' }]);
  evs.push(['tool_result', { id: 'tc-e1', name: 'edit_file', display: 'edit src/math.js', output: 'edited src/math.js (2 replacement(s))', is_error: false }]);
  evs.push(['done', { reason: 'completed', final_text: 'Yama uygulandı.', steps: 1, tool_calls: 1, duration_ms: 2000, request_id: 'r2' }]);
  return evs;
}

// Terminal: çıkış kodu rozeti + gövdeden "çıkış kodu" satırının çıkarılması.
function eventsBash() {
  return [
    ['tool_call', { index: 0, id: 'tc-b1', name: 'bash', arguments: { command: 'echo merhaba' }, request_id: 'r3' }],
    ['tool_result', { id: 'tc-b1', name: 'bash', display: 'bash · kod 0', output: 'çıkış kodu: 0\nmerhaba\n', is_error: false }],
    ['done', { reason: 'completed', final_text: 'bitti', steps: 1, tool_calls: 1, duration_ms: 1000, request_id: 'r3' }],
  ];
}

// Ardışık iki terminal komutu: tek "Komutlar" grubuna toplanmalı.
function eventsBashGroup() {
  return [
    ['tool_call', { index: 0, id: 'tc-g1', name: 'bash', arguments: { command: 'echo bir' }, request_id: 'r4' }],
    ['tool_result', { id: 'tc-g1', name: 'bash', display: 'bash · kod 0', output: 'çıkış kodu: 0\nbir', is_error: false }],
    ['tool_call', { index: 0, id: 'tc-g2', name: 'bash', arguments: { command: 'echo iki' }, request_id: 'r4' }],
    ['tool_result', { id: 'tc-g2', name: 'bash', display: 'bash · kod 0', output: 'çıkış kodu: 0\niki', is_error: false }],
    ['done', { reason: 'completed', final_text: 'bitti', steps: 2, tool_calls: 2, duration_ms: 1200, request_id: 'r4' }],
  ];
}

const PLANS = {
  twostep: { task: 'TOOLROW-iki-adim', events: eventsTwoStep },
  edit: { task: 'TOOLROW-duzenleme', events: eventsEdit },
  bash: { task: 'TOOLROW-terminal', events: eventsBash },
  bashgroup: { task: 'TOOLROW-terminal-grup', events: eventsBashGroup },
};

// ── sahte ajan ucu ────────────────────────────────────────────────────────

let current = PLANS.twostep;
// Talim metni görevin SONUNA eklenir: uygulama ajan görevinin BAŞINA "bu
// projedeki diğer sohbetler" bağlam bloğunu koyuyor ve o blok eski sohbet
// BAŞLIKLARINI taşıyor (başlık = o sohbetin ilk isteminin kendisi). Bu yüzden
// `task.includes(...)` iki planı da eşleyebiliyor — eski bir "duzenleme" sohbeti
// varken ikinci `iki-adim` koşusuna YANLIŞ plan (edit) sunuluyor ve akış
// ölçümleri (yazma önizlemesi, iki kart, run-last) haksız yere düşüyordu.
// Kural: hangi aday metinde SONRA geçiyorsa odur (talim her zaman sonda).
function pickPlan(task) {
  const t = String(task || '');
  const iEdit = t.lastIndexOf(PLANS.edit.task);
  const iTwo = t.lastIndexOf(PLANS.twostep.task);
  const iBash = t.lastIndexOf(PLANS.bash.task);
  const iGroup = t.lastIndexOf(PLANS.bashgroup.task);
  // `TOOLROW-terminal`, `TOOLROW-terminal-grup`un ÖNEKİdir: iki indeks eşit
  // çıkabilir; daha özgül olan grup planı kazanmalı.
  if (iGroup >= 0 && iGroup >= iBash && iGroup > iEdit && iGroup > iTwo) return PLANS.bashgroup;
  if (iBash >= 0 && iBash > iEdit && iBash > iTwo) return PLANS.bash;
  return iEdit > iTwo ? PLANS.edit : PLANS.twostep;
}
function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  let i = 0;
  const timer = setInterval(() => {
    if (i >= events.length) { clearInterval(timer); res.end(); return; }
    const [name, data] = events[i++];
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  }, 40);
  res.on('close', () => clearInterval(timer));
}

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
      const task = String(body.task || '');
      current = pickPlan(task);
      sse(res, current.events());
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
// Sağlayıcı kaydı: ajan ucu (agent:true) — coder isteği doğrudan uca gider
// (köprü kaldırıldı; kayıtlar providers.json'da yaşar).
const PROVIDER_ID = 'p_toolrow1';
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  providers: [{
    id: PROVIDER_ID, preset: 'custom', name: 'Test ajan ucu',
    baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'test-key', enabled: true, agent: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
}, null, 2), 'utf8');
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1,
  savedAt: Date.now(),
  config: {
    defaultModel: PROVIDER_ID + '::glm-test', workspace: workspaceDir,
    permMode: 'full', activeScreen: 'agent',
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
  return r.result && r.result.value;
}
async function waitFor(expr, { timeout = 30000, label = expr } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* geçiş */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('bekleme: ' + label);
    await sleep(300);
  }
}

const page = await findPage();
ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.addEventListener('open', r, { once: true });
  ws.addEventListener('error', () => j(new Error('CDP websocket yok')), { once: true });
});
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result);
  }
});

// kartların özetini DOM'dan çeker
const CARDS = `(() => {
  const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
  if (!m) return '[]';
  return JSON.stringify([...m.querySelectorAll('.tool')].map((el) => ({
    name: el.dataset.toolName || '',
    label: (el.querySelector('.tool-kind') || {}).textContent || '',
    args: (el.querySelector('.tool-args') || {}).textContent || '',
    chip: (el.querySelector('.tool-diffchip') || {}).textContent || '',
    meta: (el.querySelector('.tool-meta') || {}).textContent || '',
    metaClass: (el.querySelector('.tool-meta') || {}).className || '',
    bodyText: (el.querySelector('.tool-body pre') || {}).textContent || '',
    lineNums: el.querySelectorAll('.diff .dl-o').length + ':' + el.querySelectorAll('.diff .dl-n').length,
    open: el.classList.contains('open'),
    hasBody: !!el.querySelector('.tool-body'),
    rows: el.querySelectorAll('.diff .dl').length,
  })));
})()`;

async function startTask(task) {
  await ev(`document.querySelector('#screenSwitch [data-screen="agent"]').click(), true`);
  await sleep(300);
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(500);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = ${JSON.stringify(task)};
    document.querySelector('#btnSend').click();
    return true;
  })()`);
}

// Koşu BİTİŞİ beklenir: yalnız "akan kart yok" demek yetmez — iki adım
// arasındaki boşlukta da akan kart olmaz (yanlış erken okuma).
async function waitRunEnd(task) {
  await waitFor(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    if (!m) return 0;
    if (!m.querySelector('.agent-summary')) return 0; // tur bitti çipleri
    return m.querySelectorAll('.tool.streaming, .tool.running').length === 0 ? 1 : 0;
  })()`, { timeout: 90000, label: 'koşu bitti: ' + task }).catch(() => {});
  await sleep(600);
}

async function runTask(task) {
  await startTask(task);
  await waitRunEnd(task);
  return JSON.parse(await ev(CARDS));
}

try {
  await send('Runtime.enable');
  await waitFor(`!!document.querySelector('#composer')`, { label: 'kabuk' });
  await sleep(1200);

  // 1) iki adım, aynı indeks
  const cards = await runTask(PLANS.twostep.task);
  const read = cards.find((c) => c.name === 'read_file');
  const write = cards.find((c) => c.name === 'write_file');
  cards.length === 2 ? ok('iki adım iki ayrı satır çizdi') : bad(`satır sayısı yanlış: ${cards.length}`);
  if (read && write) {
    ok('satırlar doğru araçlara ait');
    !/ikinci\.js|content=/.test(read.args)
      ? ok('write argümanları önceki satıra sızmadı')
      : bad('write argümanları read satırına sızdı: ' + read.args.slice(0, 120));
    read.args === 'ilk.js src/' ? ok('read satırı yalnız kendi yolunu gösteriyor') : bad('read satırı: ' + read.args);
    // Okuma satırı display'deki satır sayısını rozet olarak taşır
    // ("read … (3 lines)" → "3 satır"); eski davranışta display hiç basılmıyordu.
    read.meta === '3 satır' ? ok('read satırı satır sayısını gösteriyor (' + read.meta + ')') : bad('read meta: ' + read.meta);
    write.args === 'ikinci.js src/' ? ok('write satırı dosya + klasör gösteriyor') : bad('write satırı: ' + write.args);
    write.label === 'Yazma' ? ok('write etiketi "Yazma"') : bad('write etiketi: ' + write.label);
    // Rozet: eklemenin tamamı yeni dosyada; SIFIR olan taraf (silme yok)
    // yazılmaz — "−0" gürültüsü kaldırıldı (ZCode'da "+1" tek başına durur).
    /\+42[0-9]/.test(write.chip) && !/−/.test(write.chip)
      ? ok('write rozeti yalnız +N gösteriyor (' + write.chip + ')')
      : bad('write rozeti: ' + write.chip);
    !write.open && write.hasBody
      ? ok('büyük write gövdesi kapalı (satır sade)')
      : bad(`write gövdesi beklenmedik: open=${write.open} hasBody=${write.hasBody}`);
  } else {
    bad('read_file/write_file satırları bulunamadı: ' + JSON.stringify(cards.map((c) => c.name)));
  }

  // 2) satır tıklaması gövdeyi açar
  const toggled = await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const w = [...m.querySelectorAll('.tool')].find((el) => el.dataset.toolName === 'write_file');
    if (!w) return 0;
    w.querySelector('.tool-head').click();
    return 1;
  })()`);
  await sleep(500);
  const after = JSON.parse(await ev(CARDS));
  const w2 = after.find((c) => c.name === 'write_file');
  toggled && w2 && w2.open ? ok('satır tıklaması gövdeyi açtı') : bad(`tıklama sonrası durum: ${JSON.stringify(w2)}`);

  // 3) düzenleme: küçük diff açık ve +/− sayıları gövdeyle tutarlı
  const editCards = await runTask(PLANS.edit.task);
  const edit = editCards.find((c) => c.name === 'edit_file');
  if (edit) {
    edit.label === 'Düzenleme' ? ok('edit etiketi "Düzenleme"') : bad('edit etiketi: ' + edit.label);
    edit.args === 'math.js src/' ? ok('edit satırı dosya + klasör gösteriyor') : bad('edit satırı: ' + edit.args);
    edit.open ? ok('küçük diff açık başlıyor') : bad('küçük diff kapalı başladı');
    const adds = Number((edit.chip.match(/\+(\d+)/) || [])[1] || 0);
    const dels = Number((edit.chip.match(/−(\d+)/) || [])[1] || 0);
    const domAdds = await ev(`(() => {
      const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
      const e = [...m.querySelectorAll('.tool')].find((el) => el.dataset.toolName === 'edit_file');
      return e ? e.querySelectorAll('.diff .dl.add').length + ':' + e.querySelectorAll('.diff .dl.del').length : '';
    })()`);
    const [da, dd] = String(domAdds).split(':').map(Number);
    da === adds && dd === dels
      ? ok(`rozet gövdeyle tutarlı (+${adds} −${dels})`)
      : bad(`rozet/gövde uyuşmuyor: rozet +${adds} −${dels}, gövde +${da} −${dd}`);
    edit.rows > 0 ? ok('diff satırları çizildi (' + edit.rows + ')') : bad('diff gövdesi boş');
    // Her diff satırında eski/yeni numara sütunu var (eklemede eski boş,
    // silmede yeni boş; sayı sütunları satır sayısıyla birebir).
    edit.rows > 0 && edit.lineNums === edit.rows + ':' + edit.rows
      ? ok('diff satır numaraları çizildi (' + edit.lineNums + ')')
      : bad('diff satır numaraları: ' + edit.lineNums + ' / satır ' + edit.rows);
  } else {
    bad('edit_file satırı bulunamadı');
  }

  // 3b) terminal: çıkış kodu rozeti + gövdede tekrar etmeyen çıktı
  const bashCards = await runTask(PLANS.bash.task);
  const bash = bashCards.find((c) => c.name === 'bash');
  if (bash) {
    bash.label === 'Terminal' ? ok('bash etiketi "Terminal"') : bad('bash etiketi: ' + bash.label);
    bash.meta === 'kod 0' && /\bok\b/.test(bash.metaClass)
      ? ok('bash çıkış kodu rozeti (' + bash.meta + ')')
      : bad('bash meta: ' + bash.meta + ' / ' + bash.metaClass);
    /merhaba/.test(bash.bodyText) && !/çıkış kodu/.test(bash.bodyText)
      ? ok('terminal gövdesi yalnız çıktıyı taşıyor')
      : bad('terminal gövdesi: ' + bash.bodyText.slice(0, 120));
  } else {
    bad('bash satırı bulunamadı');
  }

  // 3c) ardışık iki komut tek "Komutlar" grubunda (ZCode executeGroup)
  await runTask(PLANS.bashgroup.task);
  const group = JSON.parse(await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const g = m && m.querySelector('.tool-group');
    if (!g) return 'null';
    return JSON.stringify({
      title: (g.querySelector('.tg-title') || {}).textContent || '',
      detail: (g.querySelector('.tg-names') || {}).textContent || '',
      kids: g.querySelectorAll('.tool').length,
    });
  })()`));
  group && group.title === 'Komutlar' && /2 komut/.test(group.detail) && /2 başarılı/.test(group.detail) && group.kids === 2
    ? ok('ardışık komutlar tek grupta (' + group.title + ' · ' + group.detail + ')')
    : bad('komut grubu: ' + JSON.stringify(group));

  // 4) akış davranışı: yazma önizlemesi altta takip + düşünce kapanışı
  // Canlı pencere kısa (olaylar 40 ms aralıkla akar) ve yoklamayla yakalamak
  // makine yüküne göre rastgele düşüyordu. Bunun yerine DOM değişimleri
  // gözlenir ve HER karede "canlı önizleme dipte mi" işaretlenir.
  await ev(`(() => {
    window.__live = { seen: 0, atBottom: 0 };
    const box = document.querySelector('#messages');
    window.__mo = new MutationObserver(() => {
      const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
      const pre = m && m.querySelector('.tool .tool-stream');
      if (!pre) return;
      window.__live.seen++;
      if (pre.scrollHeight > pre.clientHeight + 4 &&
          pre.scrollHeight - pre.scrollTop - pre.clientHeight <= 4) window.__live.atBottom++;
    });
    window.__mo.observe(box, { childList: true, subtree: true, characterData: true });
    return true;
  })()`);
  await startTask(PLANS.twostep.task);
  const pinned = await waitFor(`window.__live.atBottom > 0 ? 1 : 0`,
    { timeout: 30000, label: 'yazma önizlemesi altta' }).catch(() => 0);
  pinned ? ok('yazma önizlemesi akışta en altta takip ediyor (' + (await ev('JSON.stringify(window.__live)')) + ')')
    : bad('yazma önizlemesi altta takip etmedi');
  if (!pinned) {
    const d = await ev(`(() => {
      const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
      const pres = [...(m ? m.querySelectorAll('.tool .tool-stream') : [])];
      return JSON.stringify({
        pres: pres.length,
        meta: pres.slice(0, 3).map((p) => ({ tscroll: p.dataset.tscroll || '', live: p.dataset.live || '', sh: p.scrollHeight, ch: p.clientHeight, top: p.scrollTop })),
        tools: m ? m.querySelectorAll('.tool').length : 0,
        streaming: m ? m.querySelectorAll('.tool.streaming, .tool.running').length : 0,
        live: window.__live,
      });
    })()`);
    console.log('pinned dump:', d);
  }

  // Akış ortasında düşünce bitmiş olmalı: canlı nokta ve "düşünüyor…" kalmaz.
  const mid = JSON.parse(await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const rb = m.querySelector('.run-body') || m;
    return JSON.stringify([...rb.querySelectorAll(':scope > .reasoning')].map((r) => ({
      live: r.classList.contains('live'),
      dot: !!r.querySelector('.think-dot'),
      note: (r.querySelector('.think-note') || {}).textContent || '',
    })));
  })()`));
  mid.length && mid.every((r) => !r.live && !r.dot && !/düşünüyor/.test(r.note))
    ? ok('düşünce bitince "düşünüyor…"/canlı nokta kalmıyor')
    : bad('akış ortasında düşünce satırı hâlâ canlı: ' + JSON.stringify(mid));

  // Yukarı kaydırılan panel: sonraki parçalar konumu geri tepmemeli.
  // NOT: yalnız `pre.scrollTop = 0` atamak scroll OLAYINI tetiklemez — ürün
  // kullanıcı niyetini scroll olayından öğrenir (4735 syncInnerScroll / 8299
  // dinleyici). Gerçek kullanıcı davranışını taklit et: atama + olay fırlat.
  // AYRICA panel ÖNCE taşmalı: içerik sığarken scrollTop=0 hem "tepe" hem
  // "dip"tir; ürün doğru olarak "kullanıcı dipte" sayıp takip eder ve panel
  // dibe iner (ölçüldü: scrollTop=174). Kullanıcı yalnız TAŞAN panelde
  // yukarı kaydırabilir.
  for (let i = 0; i < 40; i++) {
    const of = await ev(`(() => {
      const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
      const pre = m && m.querySelector('.tool .tool-stream');
      return pre ? pre.scrollHeight - pre.clientHeight : 0;
    })()`).catch(() => 0);
    if (of > 40) break;
    await sleep(250);
  }
  await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const pre = m && m.querySelector('.tool .tool-stream');
    if (pre) {
      pre.scrollTop = 0;
      pre.dispatchEvent(new Event('scroll', { bubbles: true, cancelable: true }));
    }
    return true;
  })()`);
  await sleep(900);
  const held = await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const pre = m && m.querySelector('.tool .tool-stream');
    return pre ? pre.scrollTop : -1;
  })()`);
  held >= 0 && held <= 4
    ? ok('yukarı kaydırılan panel akışta yerinde kalıyor')
    : bad('panel kaydırma konumu korunmadı: scrollTop=' + held);

  await waitRunEnd(PLANS.twostep.task);
  const doneReason = JSON.parse(await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const rb = m.querySelector('.run-body') || m;
    return JSON.stringify([...rb.querySelectorAll(':scope > .reasoning')].map((r) => ({
      open: r.classList.contains('open'),
      live: r.classList.contains('live'),
      dot: !!r.querySelector('.think-dot'),
      note: (r.querySelector('.think-note') || {}).textContent || '',
    })));
  })()`));
  doneReason.length && doneReason.every((r) => !r.open && !r.live && !r.dot && /sn|dk/.test(r.note) && !/düşünüyor/.test(r.note))
    ? ok('koşu bitince düşünce blokları kapalı + sabit süre (' + doneReason.map((r) => r.note).join(', ') + ')')
    : bad('düşünce blok durumu: ' + JSON.stringify(doneReason));

  // 5) koşu katmanı ("worker"): biten turun iş dökümü TEK bloğa katlanır, son
  //    çıktı yazısı açıkta kalır; başlığa tıklama dökümü açar, tekrar tıklama
  //    yine katlar ve tercih kayda geçer (sohbet yeniden açılınca korunur).
  const FOLD = `(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const head = m.querySelector('.agent-summary[data-run-head]');
    const body = m.querySelector('.run-body');
    const last = m.querySelector('.run-last');
    return JSON.stringify({
      head: !!head,
      name: head ? ((head.querySelector('.rw-name') || {}).textContent || '').trim() : '',
      aria: head ? head.getAttribute('aria-expanded') : '',
      collapsed: m.classList.contains('run-collapsed'),
      chips: m.querySelectorAll('.agent-summary .as-chip').length,
      tools: m.querySelectorAll('.tool').length,
      inBody: body ? body.querySelectorAll('.tool').length : -1,
      bodyShown: !!body && body.offsetParent !== null,
      lastText: last ? last.textContent.trim() : '',
      lastShown: !!last && last.offsetParent !== null,
    });
  })()`;

  await runTask(PLANS.twostep.task);
  const folded = JSON.parse(await ev(FOLD));
  folded.head && folded.name === 'worker'
    ? ok('biten koşu "worker" başlığı taşıyor')
    : bad('worker başlığı yok/yanlış: ' + JSON.stringify(folded));
  folded.collapsed && !folded.bodyShown && folded.tools === 2 && folded.inBody === 2
    ? ok('iş dökümü katlandı (2 araç kartı gövdede, gizli)')
    : bad('katlanmış bekleniyordu: ' + JSON.stringify(folded));
  folded.chips >= 3
    ? ok('katlanmış başlık koşu özetini koruyor (' + folded.chips + ' çip)')
    : bad('başlıkta özet çipi eksik: ' + folded.chips);
  /İki adım da bitti/.test(folded.lastText) && folded.lastShown
    ? ok('katlanmış koşuda SON ÇIKTI yazısı açıkta duruyor')
    : bad('son çıktı yazısı görünmüyor: ' + JSON.stringify(folded.lastText));

  await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    m.querySelector('.agent-summary[data-run-head]').click();
    return true;
  })()`);
  await sleep(600);
  const opened = JSON.parse(await ev(FOLD));
  !opened.collapsed && opened.bodyShown && !opened.lastShown && opened.aria === 'true'
    ? ok('worker başlığı iş dökümünü açtı')
    : bad('açma başarısız: ' + JSON.stringify(opened));

  // Tercih diske yazılır (saveDebounced → store.json): uygulama yeniden
  // açıldığında katlanma durumu korunur.
  await sleep(1200);
  let persisted = false;
  try {
    const disk = JSON.parse(fs.readFileSync(path.join(storeDir, 'store.json'), 'utf8'));
    persisted = (disk.chats || []).some((c) => (c.messages || []).some((x) => x.uiRunOpen === true));
  } catch { /* yoksay */ }
  persisted ? ok('katlanma tercihi kayda geçti (uiRunOpen)') : bad('tercih store.json\'a yazılmadı');

  await ev(`(() => {
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    m.querySelector('.agent-summary[data-run-head]').click();
    return true;
  })()`);
  await sleep(600);
  const refolded = JSON.parse(await ev(FOLD));
  refolded.collapsed && !refolded.bodyShown && refolded.lastShown && refolded.aria === 'false'
    ? ok('yeniden tıklama iş dökümünü yine katladı')
    : bad('yeniden katlama başarısız: ' + JSON.stringify(refolded));

  const rendererErr = /renderer.*(error|exception)/i.test(appLog);
  rendererErr ? bad('renderer günlüğünde hata var') : ok('renderer istisnası yok');
} catch (e) {
  bad('koşu hatası: ' + String(e && e.message || e));
}

child.kill();
up.close();
await sleep(300);

report(results.every((r) => r.pass) ? 0 : 1);
