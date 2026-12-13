#!/usr/bin/env node
// Sohbet kolonu genişliği kontrolü — büyük ekranda kolon ortada küçücük
// kalmamalı, ama satır uzunluğu da ölçüsüz büyümemeli.
//
// Gerçek uygulamayı (Electron) İZOLE bir userData ile açar, içine tek turluk
// bir sohbet koyar ve pencere genişliğini CDP ile değiştirerek ölçer:
//   1) kolon sohbet paneliyle BÜYÜR (1920'de panelin ≥%60'ı; eski sabit 720px
//      ölçüsü %43'te kalıyordu)
//   2) alt sınır korunur: dar pencerede kolon ~720px'in altına inmez
//   3) üst sınır: 2560'ta kolon 1200px'i aşmaz, ama geniş ekranı da boş bırakmaz
//   4) her genişlikte kenar boşluğu ≥16px, yatay taşma yok
//   5) besteci kutusu mesaj kolonuyla aynı hizada kalır (aynı taban)
//   6) Ayarlar → Görünüm "Sohbet genişliği": dar = sabit 720px · geniş = dahası
//   7) ayar kaydı işler: store.json'daki chatWidth kabuğa data-chatwidth olarak
//      yansır (geçersiz değer "dengeli"ye düşer)
//
// Kullanım: node tools/chatwidth-check.mjs        (bitince çıktı: PASS/FAIL)

'use strict';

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

const CDP_PORT = Number(process.env.CHATWIDTH_CHECK_CDP_PORT || 9461);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-chatwidth-'));
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── ölçütler: tasarım kararı burada tek yerde durur ───────────────────────

const COL_MIN = 720;   // okunur en dar kolon
const COL_MAX = 1200;  // çok geniş ekranda satır uzunluğu tavanı
const GUTTER = 16;     // kolon ile panel kenarı arasındaki asgari boşluk
const SIDEBAR = 248;   // --side-w: panelin genişliği (viewport → sohbet paneli)
const VIEWPORTS = [1280, 1600, 1920, 2560];
const WIDE = 2560;     // "büyük ekran" ölçüsü: kolon burada geniş olmalı
const NARROW = 1100;   // alt sınırın sınandığı dar pencere

// ── içerik ────────────────────────────────────────────────────────────────

const now = Date.now();
const FINAL_TEXT = `Kolon ölçüsü panel genişliğine bağlandı. Yapılanlar:

- \`renderer/styles.css\` — \`--col\` sabit 720px yerine alt/üst sınırlı akışkan ölçü.
- \`renderer/app.js\` — Görünüm ayarı \`chatWidth\` (dar · dengeli · geniş) kabuğa yazılır.

Besteci ve mesaj kolonu aynı tabanı paylaşır; geniş ekranda kenar boşlukları
ölçülü kalır, kod blokları ve tablolar daha az kaydırılır.`;

const CHAT = {
  id: 'c_chatwidth1',
  title: 'Sohbet kolonu genişliği',
  mode: 'agent',
  projectId: '',
  createdAt: now - 3600e3,
  updatedAt: now,
  messages: [
    { role: 'user', content: 'Geniş ekranda sohbet kolonu daha fazla yer kullansın.', ts: now - 3200e3, meta: {} },
    {
      role: 'assistant',
      content: FINAL_TEXT,
      timeline: [
        { kind: 'reasoning', text: 'Kolon ölçüsünü ve bestecinin hizasını ölçüyorum.', durationMs: 1200 },
        { kind: 'tool', id: 't1', name: 'read_file', args: JSON.stringify({ path: 'renderer/styles.css' }), status: 'ok', output: '--col: 720px (2410 lines)', display: '', open: false },
        { kind: 'text', text: FINAL_TEXT },
      ],
      ts: now - 3100e3,
      meta: { agent: { mode: 'full', steps: 3, tool_calls: 1, duration_ms: 42000, reason: 'completed' } },
    },
  ],
};

const providers = {
  version: 1, savedAt: now,
  providers: [{
    id: 'p_chatwidth', preset: 'custom', name: 'Prova ucu',
    baseUrl: 'http://127.0.0.1:9/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'prova', enabled: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
};

function writeStore(configPatch = {}) {
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'providers.json'), JSON.stringify(providers, null, 2), 'utf8');
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), JSON.stringify({
    version: 1, savedAt: now,
    config: {
      defaultModel: 'p_chatwidth::glm-test', workspace: workspaceDir,
      permMode: 'full', activeScreen: 'agent',
      egress: { autoStart: false, mode: 'manual', manualUrls: [] },
      ...configPatch,
    },
    chats: [CHAT],
    projects: [],
  }, null, 2), 'utf8');
}
fs.mkdirSync(path.join(userDataDir, 'remona-desktop'), { recursive: true });

// ── Electron + CDP ────────────────────────────────────────────────────────

class App {
  constructor(child) { this.child = child; }
  async connect() {
    const deadline = Date.now() + 45000;
    let page = null;
    while (Date.now() < deadline) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
        page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
        if (page) break;
      } catch { /* henüz açılmadı */ }
      await sleep(700);
    }
    if (!page) throw new Error('CDP sayfası açılmadı (45 sn)');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => {
      ws.addEventListener('open', r, { once: true });
      ws.addEventListener('error', () => j(new Error('CDP websocket yok')), { once: true });
    });
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result);
      }
    });
    await this.send('Page.enable');
    await this.send('Runtime.enable');
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
      }, 60000);
    });
  }
  async ev(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result && r.result.value;
  }
  close() { try { this.child.kill(); } catch { /* yoksay */ } }
}

function launch() {
  const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new App(child);
}

async function waitRender(app) {
  const deadline = Date.now() + 40000;
  for (;;) {
    let v = null;
    try { v = await app.ev(`!!document.querySelector('#composer') && !!document.querySelector('#messages .msg.assistant')`); } catch { /* geçiş */ }
    if (v) return;
    if (Date.now() > deadline) throw new Error('kayıtlı tur çizilmedi');
    await sleep(300);
  }
}

async function viewport(app, width, height = 900) {
  await app.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await sleep(320); // yerleşim + kaydırma çubuğu otursun
}

// Ölçüm: kolon = ilk asistan mesajı, kutu = besteci. Panel = #main.
async function measure(app) {
  return JSON.parse(await app.ev(`(() => {
    const rect = (el) => el ? el.getBoundingClientRect() : null;
    const pane = document.querySelector('#main');
    const col = document.querySelector('#messages .msg');
    const box = document.querySelector('#composer .composer-box');
    const msgs = document.querySelector('#messages');
    const rp = rect(pane), rc = rect(col), rb = rect(box);
    return JSON.stringify({
      pane: Math.round(rp.width),
      col: rc ? Math.round(rc.width) : 0,
      colLeft: rc ? Math.round(rc.left - rp.left) : 0,
      colRight: rc ? Math.round(rp.right - rc.right) : 0,
      box: rb ? Math.round(rb.width) : 0,
      boxLeft: rb ? Math.round(rb.left - rp.left) : 0,
      boxRight: rb ? Math.round(rp.right - rb.right) : 0,
      overflowX: msgs.scrollWidth - msgs.clientWidth,
      chatwidth: document.documentElement.dataset.chatwidth || '',
    });
  })()`));
}

const table = [];
function row(label, m, extra = '') {
  table.push(`  ${label.padEnd(34)} panel ${String(m.pane).padStart(5)} · kolon ${String(m.col).padStart(5)} · kenar ${m.colLeft}/${m.colRight} · besteci ${String(m.box).padStart(5)}${extra}`);
}

// ── senaryo 1: varsayılan (dengeli) + varyantlar ──────────────────────────
writeStore();
const app = launch();
try {
  await app.connect();
  await waitRender(app);

  const seen = new Map();
  for (const w of VIEWPORTS) {
    await viewport(app, w);
    const m = await measure(app);
    seen.set(w, m);
    row(`${w}px viewport`, m, m.overflowX > 0 ? ` · TAŞMA +${m.overflowX}` : '');
  }

  // 1) kolon paneli kullanır (eski sabit 720px ölçüsü 1920'de %43'te kalıyordu)
  const at1920 = seen.get(1920);
  const share = at1920.col / at1920.pane;
  if (share >= 0.6 && at1920.col > COL_MIN + 40) ok('1920: kolon paneli kullanır', `kolon/panel ${(share * 100).toFixed(0)}%`);
  else bad('1920: kolon paneli kullanır', `kolon/panel ${(share * 100).toFixed(0)}% — kolon ${at1920.col}px, panel ${at1920.pane}px`);

  // 2) dar pencerede alt sınır korunur (eski okunur ölçü)
  await viewport(app, NARROW);
  const narrow = await measure(app);
  row(`${NARROW}px viewport (dar uç)`, narrow);
  const narrowExpect = Math.min(COL_MIN, narrow.pane - 32);
  if (Math.abs(narrow.col - Math.max(narrowExpect, COL_MIN * 0.9)) <= 40) ok('dar pencere: alt sınır korunur', `kolon ${narrow.col}px`);
  else bad('dar pencere: alt sınır korunur', `kolon ${narrow.col}px (beklenen ~${narrowExpect}px)`);

  // 3) üst sınır: büyük ekranda genişler ama ölçüsüz büyümez
  const atWide = seen.get(WIDE);
  if (atWide.col >= COL_MAX - 120 && atWide.col <= COL_MAX + 2) ok('2560: üst sınır ölçülü', `kolon ${atWide.col}px`);
  else bad('2560: üst sınır ölçülü', `kolon ${atWide.col}px (beklenen ${COL_MAX - 120}…${COL_MAX}px)`);

  // 4) her genişlikte kenar boşluğu + taşma yok
  const gutters = [...seen.values()].every((m) => m.colLeft >= GUTTER - 1 && m.colRight >= GUTTER - 1 && m.col <= m.pane - 2 * GUTTER + 2);
  if (gutters) ok('kenar boşluğu ≥16px (tüm genişlikler)', [...seen.keys()].join(', '));
  else bad('kenar boşluğu ≥16px', JSON.stringify([...seen.entries()].map(([w, m]) => [w, m.colLeft, m.colRight])));
  const overflow = [...seen.entries()].filter(([, m]) => m.overflowX > 1);
  if (!overflow.length) ok('yatay taşma yok', [...seen.keys()].join(', '));
  else bad('yatay taşma yok', overflow.map(([w, m]) => `${w}:+${m.overflowX}`).join(' '));

  // 5) besteci hizası: aynı taban, aynı kenarlar
  const misaligned = [...seen.entries()].filter(([, m]) => Math.abs(m.boxLeft - m.colLeft) > 8 || Math.abs(m.boxRight - m.colRight) > 8);
  if (!misaligned.length) ok('besteci mesaj kolonuyla hizalı', [...seen.keys()].join(', '));
  else bad('besteci mesaj kolonuyla hizalı', misaligned.map(([w, m]) => `${w}: kutu ${m.boxLeft}/${m.boxRight} · kolon ${m.colLeft}/${m.colRight}`).join(' '));

  // 6) varyantlar: dar = eski ölçü, geniş = daha fazlası
  await viewport(app, 1920);
  await app.ev(`(document.documentElement.dataset.chatwidth = 'dar', true)`);
  await sleep(220);
  const nar = await measure(app);
  row("1920px · dar", nar);
  if (Math.abs(nar.col - COL_MIN) <= 1) ok('dar ayarı: sabit 720px', `kolon ${nar.col}px`);
  else bad('dar ayarı: sabit 720px', `kolon ${nar.col}px`);

  await app.ev(`(document.documentElement.dataset.chatwidth = 'genis', true)`);
  await sleep(220);
  const gen = await measure(app);
  row('1920px · geniş', gen);
  if (gen.col > at1920.col + 100) ok('geniş ayarı: dengeliden ferah', `${gen.col}px > ${at1920.col}px`);
  else bad('geniş ayarı: dengeliden ferah', `${gen.col}px vs ${at1920.col}px`);
  if (gen.col <= gen.pane - 2 * GUTTER + 2) ok('geniş ayarı: pencere içinde kalır', `kolon ${gen.col}px · panel ${gen.pane}px`);
  else bad('geniş ayarı: pencere içinde kalır', `kolon ${gen.col}px · panel ${gen.pane}px`);

  // 7) arayüz kablosu: Ayarlar → Görünüm seçeneği kabuğu sürer ve kaydeder
  const wired = await app.ev(`(() => {
    const sel = document.querySelector('#inChatWidth');
    if (!sel) return 'seçenek yok';
    sel.value = 'dar';
    sel.dispatchEvent(new Event('change'));
    return document.documentElement.dataset.chatwidth;
  })()`);
  await sleep(220);
  const viaUi = await measure(app);
  row('1920px · arayüzden dar', viaUi);
  if (wired === 'dar' && Math.abs(viaUi.col - COL_MIN) <= 1) ok('arayüz seçeneği uygular', `dar → kolon ${viaUi.col}px`);
  else bad('arayüz seçeneği uygular', `data-chatwidth=${wired} · kolon ${viaUi.col}px`);

  await sleep(1500); // persist() yazımı otursun
  let saved = '';
  try { saved = String((JSON.parse(fs.readFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), 'utf8')).config || {}).chatWidth); } catch { /* yoksay */ }
  if (saved === 'dar') ok('arayüz seçimi kaydedilir', 'config.chatWidth=dar');
  else bad('arayüz seçimi kaydedilir', `config.chatWidth=${saved || 'yok'}`);
} catch (e) {
  bad('senaryo (dengeli/varyantlar)', e && e.message || String(e));
} finally {
  app.close();
  await sleep(700);
}

// ── senaryo 2: ayar kaydı kabuğa yansır (kalıcı davranış) ─────────────────

async function bootWith(configPatch, label, assert) {
  const inst = launch();
  try {
    await inst.connect();
    await waitRender(inst);
    await viewport(inst, 1920);
    const m = await measure(inst);
    row(label, m);
    assert(m);
  } catch (e) {
    bad(label, e && e.message || String(e));
  } finally {
    inst.close();
    await sleep(700);
  }
}

writeStore({ chatWidth: 'genis' });
await bootWith({ chatWidth: 'genis' }, 'kayıt: chatWidth=genis', (m) => {
  if (m.chatwidth === 'genis') ok('ayar kaydı işler (genis)', `data-chatwidth=${m.chatwidth}`);
  else bad('ayar kaydı işler (genis)', `data-chatwidth=${m.chatwidth || 'yok'}`);
  if (m.col > COL_MIN + 100) ok('kayıtlı geniş ayarı 1920de uygulanır', `kolon ${m.col}px`);
  else bad('kayıtlı geniş ayarı 1920de uygulanır', `kolon ${m.col}px`);
});

writeStore({ chatWidth: 'saçma' });
await bootWith({ chatWidth: 'saçma' }, 'kayıt: chatWidth=saçma', (m) => {
  if (m.chatwidth === 'dengeli') ok('geçersiz değer dengeliye düşer', `data-chatwidth=${m.chatwidth}`);
  else bad('geçersiz değer dengeliye düşer', `data-chatwidth=${m.chatwidth || 'yok'}`);
});

// ── rapor ─────────────────────────────────────────────────────────────────

console.log('\nölçümler:');
table.forEach((l) => console.log(l));
console.log('');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${results.length - failed}/${results.length} kontrol geçti`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
process.exit(failed ? 1 : 0);
