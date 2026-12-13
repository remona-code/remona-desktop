#!/usr/bin/env node
// Kullanıcı mesajı satırındaki "worker noktaları" denetimi.
//
// Sözleşme: bir istemin (kullanıcı mesajının) başlattığı HER koşu — yani
// katlanır "worker" katmanı taşıyan asistan turu — o mesajın yanında bir nokta
// bırakır. Nokta tıklanınca koşunun BAŞINA gidilir: kapalı döküm açılır, hedef
// satır ekranın ortasına kaydırılır.
//   1) nokta sayısı = istemin başlattığı koşu sayısı (alt ajan devri + sentez
//      turu aynı isteme bağlanır → 2 nokta)
//   2) gizli ayna/rapor mesajları istem SAYILMAZ: koşu, istemi YAZAN mesaja
//      bağlanır (yoksa yanlış satırda nokta çıkardı)
//   3) koşu başlatmayan istemde nokta YOK; asistan satırlarında nokta YOK
//   4) nokta bir DÜĞMEDİR (klavyeyle erişilir) ve ipucu/aria etiketi koşunun
//      özetini taşır (süre · adım)
//   5) tıklama: hedef koşu ekrana gelir + döküm açılır; açıklık yeniden
//      boyamada da KALIR (tercih kayda geçer)
//   6) yeniden boyamada noktalar kaybolmaz (kabuk imzası worker durumunu taşır)
//   7) yerleşim: nokta balonun SOLUNDA, balonla dikey ortada küçük bir işaret
//
// Kullanım: node tools/workerdot-check.mjs        (bitince çıktı: PASS/FAIL)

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

const CDP_PORT = Number(process.env.WORKERDOT_CHECK_CDP_PORT || 9471);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-workerdot-'));
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── sohbet: iki noktalı istem + tek noktalı istem + noktasız istem ─────────

const now = Date.now();

// Liste kaydırılabilir olsun diye kuyruğa uzun, DÜZ (koşu katmanı olmayan)
// turlar eklenir: katlanmış koşuda gövde gizlendiği için uzun döküm yükseklik
// üretmez, kaydırma sınaması ölçülemez hâle gelirdi.
const FILLER = Array.from({ length: 60 }, (_, i) =>
  `Satır ${i + 1}: kullanıcı mesajı satırlarının yanındaki worker noktaları koşunun başına götürür.`).join('\n\n');

let ts = now - 3600e3;
const at = () => (ts += 20e3);

const CHAT = {
  id: 'c_workerdot1',
  title: 'Worker noktaları',
  mode: 'agent',
  projectId: '',
  createdAt: ts,
  updatedAt: now,
  messages: [
    // 0 — istem A: iki koşu başlatır (devir + sentez)
    { role: 'user', content: 'Klasör seçimini projeye bağla.', ts: at(), meta: {} },
    // 1 — koşu 1 (alt ajanlara devretti)
    {
      role: 'assistant', content: 'İlk tur: alt ajanlara devredildi.', ts: at(),
      timeline: [
        { kind: 'reasoning', text: 'Yapıyı inceliyorum.', durationMs: 900 },
        { kind: 'tool', id: 't1', name: 'read_file', args: '{"path":"renderer/app.js"}', status: 'ok', output: 'ok', display: '' },
        { kind: 'text', text: 'İlk tur: alt ajanlara devredildi.' },
      ],
      meta: { agent: { mode: 'full', reason: 'subagents', steps: 4, tool_calls: 2, duration_ms: 41000 }, doneAt: ts },
    },
    // 2 — gizli alt ajan raporu: istem SAYILMAZ, nokta da taşımaz
    { role: 'user', content: '[Alt ajan raporları]', ts: at(), meta: { consumed: true, subResults: true, subReport: true } },
    // 3 — koşu 2 (sentez): aynı istemin ikinci koşusu
    {
      role: 'assistant', content: 'Sentez tamam.', ts: at(),
      timeline: [{ kind: 'text', text: 'Sentez tamam: iki dosya değişti.' }],
      meta: { agent: { mode: 'full', reason: 'completed', steps: 2, tool_calls: 0, duration_ms: 12000 }, doneAt: ts },
    },
    // 4 — istem B: tek koşu
    { role: 'user', content: 'İzin modunu ekle.', ts: at(), meta: {} },
    {
      role: 'assistant', content: 'Tamam.', ts: at(),
      timeline: [{ kind: 'text', text: 'Tamam, izin modu eklendi.' }],
      meta: { agent: { mode: 'full', reason: 'completed', steps: 3, tool_calls: 1, duration_ms: 65000 }, doneAt: ts },
    },
    // 6 — istem C: koşu başlatmadı (yanıtı yok) → nokta OLMAMALI
    { role: 'user', content: 'Bekle, bir şey daha var.', ts: at(), meta: {} },
    // 7 — istem D: durdurulmuş koşu → nokta olmalı (döküm açık başlar)
    { role: 'user', content: 'Durdur bakalım.', ts: at(), meta: {} },
    {
      role: 'assistant', content: 'Yarıda kesildi.', ts: at(),
      timeline: [{ kind: 'text', text: 'Yarıda kesildi.' }],
      meta: { agent: { mode: 'full', reason: 'canceled', steps: 1, tool_calls: 0, duration_ms: 4000 }, stopped: true, doneAt: ts },
    },
    // 9+ — kaydırma dolgusu: düz turlar (koşu katmanı yok, nokta yok)
    ...Array.from({ length: 7 }, (_, k) => ([
      { role: 'user', content: `Dolgu istemi ${k + 1}`, ts: at(), meta: {} },
      { role: 'assistant', content: FILLER, ts: at(), timeline: [{ kind: 'text', text: FILLER }], meta: { doneAt: ts } },
    ])).flat(),
  ],
};

const providers = {
  version: 1, savedAt: now,
  providers: [{
    id: 'p_workerdot', preset: 'custom', name: 'Prova ucu',
    baseUrl: 'http://127.0.0.1:9/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'prova', enabled: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
};

fs.mkdirSync(path.join(userDataDir, 'remona-desktop'), { recursive: true });
fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'providers.json'), JSON.stringify(providers, null, 2), 'utf8');
fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), JSON.stringify({
  version: 1, savedAt: now,
  config: {
    defaultModel: 'p_workerdot::glm-test', workspace: workspaceDir,
    permMode: 'full', activeScreen: 'agent',
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats: [CHAT],
  projects: [],
}, null, 2), 'utf8');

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

const app = new App(spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
}));

async function waitRender() {
  const deadline = Date.now() + 40000;
  for (;;) {
    let v = null;
    try { v = await app.ev(`!!document.querySelector('#composer') && !!document.querySelector('#messages .msg.assistant')`); } catch { /* geçiş */ }
    if (v) return;
    if (Date.now() > deadline) throw new Error('kayıtlı tur çizilmedi');
    await sleep(300);
  }
}

// Sayfa içi yardımcılar (her çağrıda yeniden tanımlanır).
const PAGE_HELPERS = `
  const q = (s, r = document) => Array.from(r.querySelectorAll(s));
  const msg = (i) => document.querySelector('#messages .msg[data-idx="' + i + '"]');
  const dots = (i) => q('.uw-dot', msg(i) || document.createElement('div'));
  const box = () => document.querySelector('#messages');
  const inView = (i) => {
    const b = box().getBoundingClientRect();
    const r = msg(i).getBoundingClientRect();
    return r.top >= b.top - 2 && r.bottom <= b.bottom + 2;
  };
  const dump = (i) => dots(i).map((d) => ({
    mi: d.dataset.workerDot, tag: d.tagName,
    title: d.title, aria: d.getAttribute('aria-label') || '',
    parent: d.parentElement ? d.parentElement.className : '',
  }));
`;

async function snapshot() {
  return JSON.parse(await app.ev(`(() => {${PAGE_HELPERS}
    return JSON.stringify({
      a: dump(0),
      b: dump(4),
      c: dots(6).length,
      d: dump(7),
      assistantDots: q('#messages .msg.assistant .uw-dot').length,
      fillerDots: dots(9).length,
      rendered2: !!msg(2),
      overflow: box().scrollHeight - box().clientHeight,
      atBottom: box().scrollHeight - box().clientHeight - box().scrollTop < 4,
      visible1: inView(1),
      runOpen1: !!(msg(1) && msg(1).classList.contains('run-open')),
      // Yerleşim: nokta KÜMESİ balonun SOLUNDA ve onunla dikey ortalanmış küçük
      // işaretler olmalı — balonun içine/üstüne kaçarsa istem satırı bozulur.
      // (Ölçü kümenin kendisidir: iki noktada ilk nokta doğal olarak ortadan
      // yukarıda durur.)
      geom: (() => {
        const d = dots(0)[0];
        const col = d ? d.parentElement : null;
        const body = (msg(0) || document.createElement('div')).querySelector('.msg-body');
        if (!d || !col || !body) return null;
        const dr = d.getBoundingClientRect(), cr = col.getBoundingClientRect(), br = body.getBoundingClientRect();
        return {
          gap: Math.round(br.left - cr.right),
          ccy: cr.top + cr.height / 2, bcy: br.top + br.height / 2,
          size: Math.round(dr.width), h: Math.round(dr.height),
        };
      })(),
    });
  })()`));
}

try {
  await app.connect();
  await waitRender();
  await app.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(400);

  const s = await snapshot();

  // 1) istem A iki nokta taşır; noktalar sırasıyla koşu 1 ve koşu 3'e bakar
  if (s.a.length === 2 && s.a[0].mi === '1' && s.a[1].mi === '3') ok('istem A: iki koşu → iki nokta', s.a.map((d) => d.mi).join(', '));
  else bad('istem A: iki koşu → iki nokta', `noktalar: ${JSON.stringify(s.a.map((d) => d.mi))}`);

  // 2) gizli rapor mesajı istem sayılmaz: sentez koşusu istem A'ya bağlandı
  if (!s.rendered2 && s.a.length === 2) ok('gizli rapor satırı istem sayılmaz', 'rapor satırı çizilmedi, koşu isteme bağlı');
  else bad('gizli rapor satırı istem sayılmaz', `rapor çizildi: ${s.rendered2}, nokta: ${s.a.length}`);

  // 3) tek koşulu istem
  if (s.b.length === 1 && s.b[0].mi === '5') ok('istem B: tek koşu → tek nokta', s.b[0].title);
  else bad('istem B: tek koşu → tek nokta', JSON.stringify(s.b));

  // 4) koşu başlatmayan istemde nokta yok
  if (s.c === 0 && s.fillerDots === 0) ok('koşu başlatmayan istemde nokta yok', 'istem C + dolgu turları');
  else bad('koşu başlatmayan istemde nokta yok', `istem C: ${s.c}, dolgu: ${s.fillerDots}`);

  // 5) durdurulmuş koşu da nokta taşır
  if (s.d.length === 1 && s.d[0].mi === '8') ok('durdurulan koşu da nokta taşır', s.d[0].title);
  else bad('durdurulan koşu da nokta taşır', JSON.stringify(s.d));

  // 6) asistan satırında nokta yok (nokta kullanıcı isteminin işareti)
  if (s.assistantDots === 0) ok('asistan satırlarında nokta yok');
  else bad('asistan satırlarında nokta yok', `asistan noktası: ${s.assistantDots}`);

  // 7) nokta düğmedir; birden fazla koşuda adlandırılır; ipucu özeti taşır
  const a0 = s.a[0] || { tag: '', title: '', aria: '', parent: '' };
  const a1 = s.a[1] || { title: '' };
  if (a0.tag === 'BUTTON' && a0.parent === 'uw-dots') ok('nokta klavyeyle erişilir düğme', '<button class="uw-dot">');
  else bad('nokta klavyeyle erişilir düğme', `${a0.tag} / .${a0.parent}`);
  // Özet metni zamanla kısaldı ("41 sn" → "41 s"); ölçüt özetin taşınması.
  if (/Worker 1/.test(a0.title) && /Worker 2/.test(a1.title) && /41\s*(sn|s)\b/.test(a0.title) && /adım/.test(a0.title))
    ok('ipucu koşuyu adlandırır ve özetler', a0.title);
  else bad('ipucu koşuyu adlandırır ve özetler', `${a0.title} | ${a1.title}`);
  if (a0.aria && /git/.test(a0.aria)) ok('aria etiketi eylemi söyler', a0.aria);
  else bad('aria etiketi eylemi söyler', a0.aria);

  // 8) yerleşim: nokta balonun solunda, dikeyde ortada, küçük bir işaret
  const g = s.geom;
  if (g && g.gap >= 2 && g.gap <= 20 && g.size >= 6 && g.size <= 14) ok('nokta balonun solunda küçük işaret', `boşluk ${g.gap}px · ${g.size}×${g.h}px`);
  else bad('nokta balonun solunda küçük işaret', JSON.stringify(g));
  if (g && Math.abs(g.ccy - g.bcy) <= 6) ok('nokta kümesi balonla dikey ortalanır', `Δ${Math.round(Math.abs(g.ccy - g.bcy))}px`);
  else bad('nokta kümesi balonla dikey ortalanır', g ? `Δ${Math.round(g.ccy - g.bcy)}px` : 'ölçülemedi');

  // 9) kaydırma sınaması kurulumu: liste taşmalı ve en altta başlamalı.
  // Otomatik "en alta in" çizimden BİR TİK sonra olur (markdown yerleşimi,
  // görsel ölçümü); sabit anda ölçmek yarışıyordu — kısa süre yokla.
  for (let i = 0; i < 75; i++) {
    const atBottomNow = await app.ev(`(() => { const b = document.querySelector('#messages'); return b.scrollHeight - b.clientHeight - b.scrollTop < 4 ? 1 : 0; })()`).catch(() => 0);
    if (atBottomNow) break;
    await sleep(200);
  }
  s.overflow = await app.ev(`(() => { const b = document.querySelector('#messages'); return b.scrollHeight - b.clientHeight; })()`);
  s.atBottom = await app.ev(`(() => { const b = document.querySelector('#messages'); return b.scrollHeight - b.clientHeight - b.scrollTop < 4 ? 1 : 0; })()`);
  if (s.overflow > 400 && s.atBottom && !s.visible1) ok('sınama kurulumu: liste taşkın, en altta başlar', `taşma ${s.overflow}px`);
  else bad('sınama kurulumu: liste taşkın, en altta başlar', `taşma ${s.overflow}px · altta: ${s.atBottom} · koşu görünür: ${s.visible1}`);

  // 10) tıklama: hedef koşu ekrana gelir ve döküm açılır
  await app.ev(`(() => {${PAGE_HELPERS}
    dots(0)[0].click();
    return 1;
  })()`);
  let landed = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await sleep(150);
    landed = await app.ev(`(() => {${PAGE_HELPERS} return inView(1); })()`);
    if (landed) break;
  }
  const after = await snapshot();
  if (landed) ok('nokta tıklaması koşunun başına götürür', 'koşu 1 pencerede');
  else bad('nokta tıklaması koşunun başına götürür', `koşu 1 görünür değil (scrollTop ${await app.ev('document.querySelector("#messages").scrollTop')})`);
  if (after.runOpen1) ok('nokta kapalı dökümü açar', 'msg[data-idx=1].run-open');
  else bad('nokta kapalı dökümü açar', 'run-open sınıfı yok');
  if (after.a.length === 2 && after.b.length === 1) ok('yeniden boyamada noktalar kalır', 'istem A 2 · istem B 1');
  else bad('yeniden boyamada noktalar kalır', `istem A ${after.a.length} · istem B ${after.b.length}`);

  // 10) açıklık kayda geçer (sohbet yeniden açıldığında da açık kalır)
  await sleep(1500);
  let savedOpen = null;
  try {
    const st = JSON.parse(fs.readFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), 'utf8'));
    const m1 = (st.chats[0].messages || [])[1] || {};
    savedOpen = m1.uiRunOpen;
  } catch { /* yoksay */ }
  if (savedOpen === true) ok('açıklık tercihi kaydedilir', 'uiRunOpen=true');
  else bad('açıklık tercihi kaydedilir', `uiRunOpen=${savedOpen}`);
} catch (e) {
  bad('senaryo', (e && e.message) || String(e));
} finally {
  app.close();
  await sleep(500);
}

// ── rapor ─────────────────────────────────────────────────────────────────

console.log('');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${results.length - failed}/${results.length} kontrol geçti`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
process.exit(failed ? 1 : 0);
