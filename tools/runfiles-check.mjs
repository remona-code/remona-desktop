#!/usr/bin/env node
// "Değişen dosyalar" alt bilgisi denetimi (koşu katmanı / worker).
//
// Sözleşme: BİTEN coder koşusunun en altında, o koşunun değiştirdiği dosyaların
// listesi durur. Katlanmış dökümde de görünür — sonuç metniyle birlikte koşunun
// çıktısı odur ("worker bitti, ne değişti").
//   1) biten koşuda alt bilgi VAR; satır sayısı = değişen dosya sayısı; yollar
//      TEKİL (tekrarlar ve ters bölü çeşitlemeleri tek satıra iner)
//   2) sıra: iş dökümü/son çıktı → DEĞİŞEN DOSYALAR → (mesaj kuyruğu: kalıcı
//      diff blokları, meta). Yani alt bilgi koşu katmanının son satırıdır.
//   3) katlanmış hâlde GÖRÜNÜR kalır (run-collapsed + sıfır olmayan yükseklik)
//   4) satır düğmedir: dosya adı parlak, klasör soluk, data-run-file tam yolu
//      taşır; tıklama yolu açar ve dökümü AÇMAZ (olay yayılmaz)
//   5) eski kayıtta `files_changed` yoktur → liste araç kayıtlarından türetilir
//      (write_file / edit_file / patch başlıkları; read_file SAYILMAZ)
//   6) değişiklik yoksa alt bilgi YOKTUR (boş blok çizilmez)
//   7) süren koşuda ne alt bilgi ne koşu katmanı vardır; ajan olmayan turda
//      alt bilgi yoktur
//   8) metin parçası olmayan koşuda da alt bilgi basılır (son çıktı yoksa
//      listenin kendisi kapanış satırıdır)
//   9) yeniden boyamada (döküm aç/kapa) alt bilgi yerinde KALIR
//  10) satırlar alt alta istiflenir (aynı sol kenar, artan dikey konum)
//  11) her satırın yanında o dosyanın +eklenen/−silinen SATIR sayısı durur
//      (birincil kaynak `files_diff`; sıfır olan taraf yazılmaz, sayı sütunu
//      sağa yaslıdır ki alt alta hizalansın)
//  12) sayıların KENDİSİ birimde kanıtlanır: providers/revert.js diffStats
//      (gerçek önce/sonra içeriği) + providers/agent.js collectRunDiff (yük)
//  13) eski kayıtta sayı araç kayıtlarından türer (write/edit/patch kendi farkı)
//  14) yeniden boyamada rozet korunur
//
// Kullanım: node tools/runfiles-check.mjs        (bitince çıktı: PASS/FAIL)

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

const CDP_PORT = Number(process.env.RUNFILES_CHECK_CDP_PORT || 9481);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-runfiles-'));
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── birim: satır farkı sayacı (Electron'suz) ─────────────────────────────────
// Uçtan uca akış sayının TAŞINMASINI kanıtlar; sayının KENDİSİNİ bu birim
// kanıtlar. Sayaç ana süreçte koşar (providers/revert.js) — burada doğrudan
// çağrılır, yani tarayıcıdaki türetimle karışmaz.
try {
  const revert = require('../providers/revert.js');
  const bigA = Array.from({ length: 900 }, (_, i) => 'l' + i).join('\n');
  const bigB = Array.from({ length: 900 }, (_, i) => 'L' + i).join('\n');
  const cases = [
    ['düzenleme: bir satır değişti', 'a\nb\nc\n', 'a\nB\nc\n', { add: 1, del: 1 }],
    ['oluşturma: tüm satırlar ekleme', null, 'x\ny\n', { add: 2, del: 0 }],
    ['silme: tüm satırlar eksiltme', 'x\ny\n', null, { add: 0, del: 2 }],
    ['değişmedi: sıfır/sıfır', 'a\nb\n', 'a\nb\n', { add: 0, del: 0 }],
    ['araya satır girdi', 'a\nc\n', 'a\nb\nc\n', { add: 1, del: 0 }],
    ['CRLF farkı sayılmaz', 'a\r\nb\r\n', 'a\nb\n', { add: 0, del: 0 }],
    ['sondaki satır sonu satır sayılmaz', 'a\nb\n', 'a\nb\nc\n', { add: 1, del: 0 }],
    ['tavan üstü blok kaba sayılır', bigA, bigB, { add: 900, del: 900 }],
  ];
  for (const [name, before, after, want] of cases) {
    const got = revert.diffStats(before, after);
    const pass = got && got.add === want.add && got.del === want.del;
    (pass ? ok : bad)('sayaç: ' + name, `+${got.add} -${got.del}`);
  }

  // TEK SAYAÇ (parite): araç satırındaki rozet `patch.js` sayacını, koşu alt
  // bilgisi `revert.js` sayacını kullanır. İki uygulama ayrıldığında AYNI dosya
  // için iki farklı sayı çıkıyordu (biri baş/son kırpıp aradaki bloğu sayıyor,
  // diğeri LCS): 20 satırlık dosyada iki ayrı satır değişimi araç satırında
  // +11/−11, alt bilgide +2/−2 görünüyordu. Burada ikisinin aynı sayıyı
  // verdiği VE o sayının gerçek fark olduğu kilitlenir.
  const patchLib = require('../providers/patch.js');
  const base20 = Array.from({ length: 20 }, (_, i) => 'satır ' + i).join('\n') + '\n';
  const parityCases = [
    ['tek satır değişti', base20, base20.replace('satır 10', 'YENİ'), 1, 1],
    ['iki ayrı satır değişti', base20, base20.replace('satır 5', 'A').replace('satır 15', 'B'), 2, 2],
    ['üç ayrı satır değişti', base20, base20.replace('satır 3', 'A').replace('satır 10', 'B').replace('satır 18', 'C'), 3, 3],
    ['başa ve sona ekleme', base20, 'BAŞ\n' + base20 + 'SON\n', 2, 0],
    ['iki uzak blok', base20, base20.replace('satır 2', 'X').replace('satır 19', 'Y'), 2, 2],
    ['yeni dosya', '', 'a\nb\nc\n', 3, 0],
    ['silinen dosya', 'a\nb\n', '', 0, 2],
  ];
  for (const [name, before, after, wantAdd, wantDel] of parityCases) {
    const p = patchLib.diffStats(before, after);
    const r = revert.diffStats(before, after);
    const pass = p.adds === r.add && p.dels === r.del && p.adds === wantAdd && p.dels === wantDel;
    (pass ? ok : bad)('tek sayaç (araç satırı = alt bilgi): ' + name, `araç +${p.adds}/-${p.dels} · alt bilgi +${r.add}/-${r.del}`);
  }

  // collectRunDiff — yük: değişen yollar + dosya başına sayı; değişmeyen
  // dosya NE listede NE sayıda.
  const agent = require('../providers/agent.js');
  const unitWs = path.join(tmp, 'unit');
  fs.mkdirSync(unitWs, { recursive: true });
  fs.writeFileSync(path.join(unitWs, 'a.js'), 'x\ny\n');
  fs.writeFileSync(path.join(unitWs, 'b.js'), 'old\nnew\n');
  fs.writeFileSync(path.join(unitWs, 'c.js'), 'same\n');
  const unitDiff = agent.collectRunDiff(
    { resolve: (rel) => path.join(unitWs, rel) },
    { snapshots: new Map([['a.js', null], ['b.js', 'old\n'], ['c.js', 'same\n'], ['silinen.js', 'p\nq\nr\n']]) },
  );
  const wantChanged = ['a.js', 'b.js', 'silinen.js'];
  if (unitDiff.changed.join(',') === wantChanged.join(','))
    ok('collectRunDiff: yalnız içeriği değişen yollar', unitDiff.changed.join(' · '));
  else bad('collectRunDiff: yalnız içeriği değişen yollar', JSON.stringify(unitDiff.changed));
  const st = unitDiff.stats || {};
  const stat = (p, a, d) => st[p] && st[p].add === a && st[p].del === d;
  if (stat('a.js', 2, 0) && stat('b.js', 1, 0) && stat('silinen.js', 0, 3) && !st['c.js'])
    ok('collectRunDiff: dosya başına +/− (silinen dosya dahil)', JSON.stringify(st));
  else bad('collectRunDiff: dosya başına +/− (silinen dosya dahil)', JSON.stringify(st));

  // Yük bağı: kapanış `files_diff` alanını yazıyor mu (sayı arayüze buradan
  // gider; alan yükten düşerse alt bilgi sessizce sayısız kalırdı).
  const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  if (/payload\.files_diff\s*=/.test(agentSrc)) ok('koşu yükü (done) files_diff taşır', 'payload.files_diff');
  else bad('koşu yükü (done) files_diff taşır', 'alan yükte yok');
} catch (e) {
  bad('birim: satır farkı sayacı', (e && e.message) || String(e));
}

// ── kurgu ─────────────────────────────────────────────────────────────────────
//
// Dört senaryo: (a) files_changed taşıyan bitmiş koşu, (b) alanı olmayan ESKİ
// kayıt (araç kayıtlarından türetim), (c) hiçbir dosya değiştirmeyen koşu,
// (d) hâlâ süren koşu + ajan olmayan düz yanıt + metinsiz koşu.

const now = Date.now();
let ts = now - 3600e3;
const at = () => (ts += 20e3);

const PATCH_TEXT = '*** Begin Patch\n*** Add File: d/e.js\n+x\n*** Update File: f.js\n@@\n-y\n+z\n*** End Patch';
const tool = (id, name, args, extra = {}) => ({
  kind: 'tool', id, name, args: typeof args === 'string' ? args : JSON.stringify(args),
  status: 'ok', output: 'ok', display: '', ...extra,
});

// G fikstürü: 8 satır sınırını AŞAN koşu (11 dosya). Liste 8'de kesilmeli,
// kalan 3 dosya "Daha fazla göster (3)" anahtarının arkasında durmalı.
const G_FILES = ['src/one.js', 'src/two.js', 'src/three.js', 'src/four.js', 'src/five.js',
  'src/six.js', 'src/seven.js', 'src/eight.js', 'src/nine.js', 'src/ten.js', 'src/eleven.js'];
const G_DIFF = {};
for (let g = 0; g < G_FILES.length; g++) G_DIFF[G_FILES[g]] = { add: g + 1, del: g % 3 };

const CHAT = {
  id: 'c_runfiles1',
  title: 'Değişen dosyalar',
  mode: 'agent',
  projectId: '',
  createdAt: ts,
  updatedAt: now,
  messages: [
    // 0-1 — A: files_changed taşıyan bitmiş koşu (tekrar + ters bölü çeşitlemesi)
    { role: 'user', content: 'Üç dosyayı düzenle.', ts: at(), meta: {} },
    {
      role: 'assistant', content: 'Üç dosya değişti.', ts: at(),
      timeline: [
        { kind: 'reasoning', text: 'Dosyaları okuyorum.', durationMs: 800 },
        // `display`e ana sürecin GERÇEK farkı yazılmış: içerik 3 satır ama
        // dosya zaten vardı, değişen +9/−4. Kart rozeti bu sayıyı göstermeli.
        tool('t1', 'write_file', { path: 'renderer/app.js', content: 'a\nb\nc\n' }, { display: 'renderer/app.js yazıldı · 12 kB · +9/-4' }),
        { kind: 'text', text: 'Üç dosya değişti.' },
      ],
      meta: {
        agent: {
          mode: 'full', reason: 'completed', steps: 5, tool_calls: 1, duration_ms: 65000,
          files_changed: ['renderer/app.js', 'renderer\\app.js', 'providers/agent.js', 'README.md'],
          // Sayılar ana süreçten gelir (`files_diff`): yol → {add, del}.
          // Bilinçli çeşitlilik: iki taraflı, yalnız ekleme, yalnız eksiltme.
          files_diff: {
            'renderer/app.js': { add: 12, del: 3 },
            'providers/agent.js': { add: 4, del: 0 },
            'README.md': { add: 0, del: 2 },
          },
        },
        // Kuyrukta GÖRÜNÜR bir meta satırı olsun: alt bilginin ondan ÖNCE
        // geldiği ölçülebilsin (msg-tail → .msg-meta).
        usage: { total_tokens: 1234 },
        doneAt: ts,
      },
    },
    // 2-3 — B: ESKİ kayıt — files_changed yok, liste araç kayıtlarından türer
    { role: 'user', content: 'Yamayı uygula.', ts: at(), meta: {} },
    {
      role: 'assistant', content: 'Dört dosya.', ts: at(),
      timeline: [
        tool('t2', 'write_file', { path: 'a.js', content: 'x\n' }),
        tool('t3', 'edit_file', { path: 'b/c.js', old_string: 'x', new_string: 'y' }),
        tool('t4', 'patch', { patch_text: PATCH_TEXT }),
        tool('t5', 'read_file', { path: 'zzz.js' }, { output: 'içerik' }),
        { kind: 'text', text: 'Dört dosya.' },
      ],
      meta: { agent: { mode: 'full', reason: 'completed', steps: 4, tool_calls: 4, duration_ms: 12000 }, doneAt: ts },
    },
    // 4-5 — C: hiçbir dosya değişmedi → alt bilgi YOK
    { role: 'user', content: 'Sadece oku.', ts: at(), meta: {} },
    {
      role: 'assistant', content: 'Okudum.', ts: at(),
      timeline: [
        tool('t6', 'read_file', { path: 'a.js' }, { output: 'x' }),
        { kind: 'text', text: 'Okudum.' },
      ],
      meta: { agent: { mode: 'full', reason: 'completed', steps: 1, tool_calls: 1, duration_ms: 3000 }, doneAt: ts },
    },
    // 6-7 — D: SÜREN koşu → ne katman ne alt bilgi
    { role: 'user', content: 'Şimdi yaz.', ts: at(), meta: {} },
    {
      role: 'assistant', content: '', ts: at(),
      timeline: [tool('t7', 'write_file', { path: 'suren.js', content: 'y\n' }, { status: 'running' })],
      meta: {
        agent: { mode: 'full', steps: 1, tool_calls: 1, files_changed: ['suren.js'] },
        running: true,
      },
    },
    // 8-9 — E: ajan olmayan düz yanıt
    { role: 'user', content: 'Merhaba.', ts: at(), meta: {} },
    {
      role: 'assistant', content: 'Merhaba!', ts: at(),
      timeline: [{ kind: 'text', text: 'Merhaba!' }],
      meta: { doneAt: ts },
    },
    // 10-11 — F: metin parçası YOK (son çıktı yok) → alt bilgi yine basılır
    { role: 'user', content: 'Dosyayı yaz.', ts: at(), meta: {} },
    {
      role: 'assistant', content: '', ts: at(),
      timeline: [tool('t8', 'write_file', { path: 'sessiz.js', content: 'z\n' })],
      meta: { agent: { mode: 'full', reason: 'completed', steps: 1, tool_calls: 1, duration_ms: 2000, files_changed: ['sessiz.js'] }, doneAt: ts },
    },
    // 12-13 — G: 11 dosya → liste 8 satırda kesilir, kalanı anahtarın arkasında
    { role: 'user', content: 'On bir dosyayı düzenle.', ts: at(), meta: {} },
    {
      role: 'assistant', content: 'On bir dosya değişti.', ts: at(),
      timeline: [{ kind: 'text', text: 'On bir dosya değişti.' }],
      meta: {
        agent: {
          mode: 'full', reason: 'completed', steps: 11, tool_calls: 11, duration_ms: 9000,
          files_changed: G_FILES, files_diff: G_DIFF,
        },
        doneAt: ts,
      },
    },
  ],
};

const providers = {
  version: 1, savedAt: now,
  providers: [{
    id: 'p_runfiles', preset: 'custom', name: 'Prova ucu',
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
    defaultModel: 'p_runfiles::glm-test', workspace: workspaceDir,
    permMode: 'full', activeScreen: 'agent',
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  chats: [CHAT],
  projects: [],
}, null, 2), 'utf8');

// ── Electron + CDP ────────────────────────────────────────────────────────────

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
  const foot = (i) => (msg(i) ? msg(i).querySelector('.run-files') : null);
  // DOCUMENT_POSITION_PRECEDING = 2 (4 = FOLLOWING): a, b'den ÖNCE mi?
  const precedes = (a, b) => !!(a && b && (b.compareDocumentPosition(a) & 2));
  const rows = (i) => {
    const f = foot(i);
    return f ? q('.rf-file', f).map((b) => ({
      path: b.dataset.runFile || '',
      name: (b.querySelector('.tool-file') || {}).textContent || '',
      dir: (b.querySelector('.tool-dir') || {}).textContent || '',
      add: (b.querySelector('.dc-add') || {}).textContent || '',
      del: (b.querySelector('.dc-del') || {}).textContent || '',
      title: b.title || '',
      tag: b.tagName,
    })) : [];
  };
  // Sayı sütunu hizası: aynı sütundaki değerlerin SAĞ kenarı eşit olmalı.
  const chipRects = (i) => {
    const f = foot(i);
    if (!f) return [];
    return q('.rf-file', f).map((b) => {
      const a = b.querySelector('.dc-add');
      const d = b.querySelector('.dc-del');
      const ra = a ? a.getBoundingClientRect() : null;
      const rd = d ? d.getBoundingClientRect() : null;
      return { addRight: ra ? Math.round(ra.right) : null, delRight: rd ? Math.round(rd.right) : null };
    });
  };
  const box = (i) => {
    const f = foot(i);
    if (!f) return null;
    const r = f.getBoundingClientRect();
    return { h: Math.round(r.height), w: Math.round(r.width), visible: r.height > 0 && f.offsetParent !== null };
  };
  const moreBtn = (i) => {
    const f = foot(i);
    return f ? f.querySelector('[data-run-more]') : null;
  };
  // Anahtarın çevresi: metin, aria durumu, son satırdan SONRA olup olmadığı,
  // odak ve koşu katmanının (dökümün) kapalı kalıp kalmadığı.
  const moreState = (i) => {
    const f = foot(i), m = moreBtn(i);
    const last = f ? q('.rf-file', f).slice(-1)[0] : null;
    return {
      hasFoot: !!f,
      rows: rows(i).map((r) => r.path),
      count: f ? ((f.querySelector('.as-chip') || {}).textContent || '') : '',
      // DİKKAT: bu blok bir ŞABLON DİZESİ içinde. Tek ters bölü + s dizgeye
      // dönüşürken kaçar ve tarayıcıda harf "s" deseni olur ("Show less" →
      // "Show le" sahte FAIL'i). Çift ters bölü şart.
      text: m ? (m.textContent || '').replace(/\\s+/g, ' ').trim() : '',
      html: m ? m.innerHTML : '',
      tag: m ? m.tagName : '',
      expanded: m ? m.getAttribute('aria-expanded') : null,
      afterLast: m ? precedes(last, m) : null,
      focused: m ? document.activeElement === m : false,
      collapsed: !!(msg(i) && msg(i).classList.contains('run-collapsed')),
    };
  };
`;

async function snapshot() {
  return JSON.parse(await app.ev(`(() => {${PAGE_HELPERS}
    const f1 = foot(1), last1 = msg(1) && msg(1).querySelector('.run-last');
    const tail1 = msg(1) && msg(1).querySelector('.msg-tail');
    const meta1 = msg(1) && msg(1).querySelector('.msg-meta');
    return JSON.stringify({
      a: rows(1),
      chips: chipRects(1),
      aBox: box(1),
      aLabel: f1 ? ((f1.querySelector('.rf-label') || {}).textContent || '') : '',
      aCount: f1 ? ((f1.querySelector('.as-chip') || {}).textContent || '') : '',
      // Koşu BAŞLIĞINDAKİ toplam rozet (worker satırı): alt bilgi satırlarının
      // toplamıyla aynı olmalı — ayrı hesaplandığında üstte başka, altta başka
      // sayı çıkıyordu.
      aHead: (() => {
        const h = msg(1) && msg(1).querySelector('.agent-summary.run-head .tool-diffchip');
        if (!h) return null;
        const a = h.querySelector('.dc-add');
        const d = h.querySelector('.dc-del');
        return { add: a ? a.textContent : '', del: d ? d.textContent : '' };
      })(),
      // Yazma KARTININ rozeti: gövde "ne yazıldı", rozet "ne değişti".
      aWriteChip: (() => {
        const w = msg(1) && msg(1).querySelector('.tool[data-tool-name="write_file"] .tool-diffchip');
        if (!w) return null;
        const a = w.querySelector('.dc-add');
        const d = w.querySelector('.dc-del');
        return { add: a ? a.textContent : '', del: d ? d.textContent : '' };
      })(),
      aCollapsed: !!(msg(1) && msg(1).classList.contains('run-collapsed')),
      aHasLast: !!last1,
      aHasMeta: !!meta1,
      filesAfterLast: last1 ? precedes(last1, f1) : null,
      filesBeforeTail: tail1 ? precedes(f1, tail1) : null,
      filesBeforeMeta: meta1 ? precedes(f1, meta1) : null,
      b: rows(3),
      c: !!foot(5),
      d: !!foot(7),
      dHead: !!(msg(7) && msg(7).querySelector('[data-run-head]')),
      e: !!foot(9),
      f: rows(11),
      fLast: !!(msg(11) && msg(11).querySelector('.run-last')),
      // Satır yerleşimi: alt alta istif (aynı sol kenar, artan üst konum)
      stack: rows(1).length > 1 ? (() => {
        const bs = q('.rf-file', foot(1)).map((b) => b.getBoundingClientRect());
        return {
          sameLeft: bs.every((r) => Math.abs(r.left - bs[0].left) < 1),
          ascending: bs.every((r, k) => k === 0 || r.top > bs[k - 1].top),
        };
      })() : null,
    });
  })()`));
}

try {
  await app.connect();
  await waitRender();
  await app.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(400);

  const s = await snapshot();

  // 1) biten koşuda alt bilgi var; yollar tekil ve sıralı
  const want = ['renderer/app.js', 'providers/agent.js', 'README.md'];
  if (s.a.length === want.length && want.every((p, i) => s.a[i].path === p))
    ok('biten koşuda değişen dosyalar (tekil, sıralı)', s.a.map((r) => r.path).join(' · '));
  else bad('biten koşuda değişen dosyalar (tekil, sıralı)', JSON.stringify(s.a.map((r) => r.path)));

  // 2) etiket + sayı
  // Etiket sözlükten gelebilir (i18n DOM metnini çevirir): ölçülen şey metnin
  // KENDİSİ değil, var olması ve sayının dosya sayısıyla uyumu. Ham anahtar
  // sızarsa (nokta/alt çizgi) yakalanır.
  if (s.aLabel.trim() && !/[._]/.test(s.aLabel.trim()) && s.aCount.trim() === String(want.length))
    ok('etiket ve sayı dosya sayısıyla uyumlu', s.aLabel.trim() + ' · ' + s.aCount.trim());
  else bad('etiket ve sayı dosya sayısıyla uyumlu', `${s.aLabel} / ${s.aCount}`);

  // 2b) worker başlığındaki toplam = alt bilgi satırlarının toplamı.
  const rfNumOf = (t) => Number(String(t || '').replace(/[^0-9]/g, '')) || 0;
  const rowSum = s.a.reduce((acc, r) => ({ add: acc.add + rfNumOf(r.add), del: acc.del + rfNumOf(r.del) }), { add: 0, del: 0 });
  const headAdd = s.aHead ? rfNumOf(s.aHead.add) : -1;
  const headDel = s.aHead ? rfNumOf(s.aHead.del) : -1;
  if (s.aHead && headAdd === rowSum.add && headDel === rowSum.del)
    ok('worker başlığındaki toplam = alt bilgi satırlarının toplamı', `+${headAdd} -${headDel}`);
  else bad('worker başlığındaki toplam = alt bilgi satırlarının toplamı', `başlık +${headAdd} -${headDel} · satırlar +${rowSum.add} -${rowSum.del}`);

  // 2c) yazma kartının rozeti GÖVDENİN tamamını değil GERÇEK değişimi yazar:
  // ana süreç "… · +9/-4" bildirmişse rozet odur. Eski davranış, önce hâlini
  // bilmediği için içeriğin tamamını (+3) sayıyordu — üstte +3, altta +9 −4.
  if (s.aWriteChip && rfNumOf(s.aWriteChip.add) === 9 && rfNumOf(s.aWriteChip.del) === 4)
    ok('yazma kartı rozeti gerçek değişimi gösteriyor', `+9 -4 (içerik 3 satır)`);
  else bad('yazma kartı rozeti gerçek değişimi gösteriyor', JSON.stringify(s.aWriteChip));

  // 3) sıra: son çıktı → alt bilgi → kuyruk (diff blokları)
  if (s.aHasLast && s.filesAfterLast === true) ok('alt bilgi son çıktı metninden SONRA', 'run-last → run-files');
  else bad('alt bilgi son çıktı metninden SONRA', `run-last: ${s.aHasLast} · sıra: ${s.filesAfterLast}`);
  if (s.filesBeforeTail === true) ok('alt bilgi mesaj kuyruğundan (meta/diff) ÖNCE', 'koşu katmanının kapanışı');
  else bad('alt bilgi mesaj kuyruğundan (meta/diff) ÖNCE', String(s.filesBeforeTail));
  if (s.aHasMeta && s.filesBeforeMeta === true) ok('alt bilgi meta satırının ÜSTÜNDE', 'run-files → msg-meta');
  else bad('alt bilgi meta satırının ÜSTÜNDE', `meta: ${s.aHasMeta} · sıra: ${s.filesBeforeMeta}`);

  // 4) katlanmış hâlde görünür
  if (s.aCollapsed && s.aBox && s.aBox.visible && s.aBox.h > 0)
    ok('katlanmış dökümde alt bilgi görünür kalır', `${s.aBox.w}×${s.aBox.h}px`);
  else bad('katlanmış dökümde alt bilgi görünür kalır', `katlanmış: ${s.aCollapsed} · kutu: ${JSON.stringify(s.aBox)}`);

  // 5) satır düğmesi: dosya adı + klasör ayrışır
  const r0 = s.a[0] || { tag: '', name: '', dir: '' };
  if (r0.tag === 'BUTTON' && r0.name === 'app.js' && r0.dir === 'renderer/')
    ok('satır düğme, dosya adı parlak klasör soluk', `${r0.name} ${r0.dir}`);
  else bad('satır düğme, dosya adı parlak klasör soluk', JSON.stringify(r0));

  // 6) alt alta istif
  if (s.stack && s.stack.sameLeft && s.stack.ascending) ok('satırlar alt alta istiflenir', 'aynı sol kenar, artan üst');
  else bad('satırlar alt alta istiflenir', JSON.stringify(s.stack));

  // 7) eski kayıt: alan yok → araç kayıtlarından türetim (read_file hariç)
  const wantB = ['a.js', 'b/c.js', 'd/e.js', 'f.js'];
  if (s.b.length === wantB.length && wantB.every((p, i) => s.b[i].path === p))
    ok('eski kayıtta liste araç kayıtlarından türer', s.b.map((r) => r.path).join(' · '));
  else bad('eski kayıtta liste araç kayıtlarından türer', JSON.stringify(s.b.map((r) => r.path)));

  // 8) değişiklik yok → alt bilgi yok
  if (s.c === false) ok('dosya değişmediyse alt bilgi çizilmez', 'yalnız read_file');
  else bad('dosya değişmediyse alt bilgi çizilmez', 'alt bilgi var');

  // 9) süren koşu: katman da alt bilgi de yok
  if (s.d === false && s.dHead === false) ok('süren koşuda alt bilgi ve koşu katmanı yok', 'meta.running');
  else bad('süren koşuda alt bilgi ve koşu katmanı yok', `alt bilgi: ${s.d} · katman: ${s.dHead}`);

  // 10) ajan olmayan tur
  if (s.e === false) ok('ajan olmayan turda alt bilgi yok', 'sohbet modu yanıtı');
  else bad('ajan olmayan turda alt bilgi yok', 'alt bilgi var');

  // 11) metin parçası olmayan koşu: son çıktı yok ama alt bilgi var
  if (s.f.length === 1 && s.f[0].path === 'sessiz.js' && !s.fLast)
    ok('metinsiz koşuda alt bilgi kapanış satırıdır', 'run-last yok, run-files var');
  else bad('metinsiz koşuda alt bilgi kapanış satırıdır', JSON.stringify(s.f) + ' · run-last: ' + s.fLast);

  // 12) tıklama: yolu açar, dökümü AÇMAZ (olay yayılmaz)
  await app.ev(`(() => {${PAGE_HELPERS}
    window.__rf = [];
    if (!window.RemonaSideDock) window.RemonaSideDock = {};
    window.RemonaSideDock.openFile = async (p) => { window.__rf.push(String(p)); return { ok: true }; };
    const b = q('.rf-file', foot(1))[1];
    if (b) b.click();
    return 1;
  })()`);
  await sleep(200);
  const clicked = await app.ev(`(() => {${PAGE_HELPERS}
    return JSON.stringify({
      opened: window.__rf || [],
      stillCollapsed: !!(msg(1) && msg(1).classList.contains('run-collapsed')),
    });
  })()`);
  const cl = JSON.parse(clicked);
  // Sözleşme (2026-10-21): tıklama yolu ÇALIŞMA ALANINA GÖRE ÇÖZÜLMÜŞ MUTLAK
  // yol olarak verir. Ham göreli yol ana süreçte (file:read) uygulamanın
  // cwd'sine çözülüyordu, yani çalışma alanı orası olmadığında dosya
  // açılmıyordu — bu iddia tam o davranışı kilitler.
  const openedNorm = cl.opened.length === 1 ? String(cl.opened[0]).replace(/\\/g, '/') : '';
  const wantAbs = path.join(workspaceDir, 'providers/agent.js').replace(/\\/g, '/');
  if (openedNorm === wantAbs)
    ok('satır tıklaması dosyayı açar (çalışma alanına çözülmüş mutlak yol)', 'providers/agent.js');
  else bad('satır tıklaması dosyayı açar', JSON.stringify(cl.opened));
  if (cl.stillCollapsed) ok('satır tıklaması dökümü açmaz', 'olay yayılmadı');
  else bad('satır tıklaması dökümü açmaz', 'koşu katmanı açıldı');

  // 13) yeniden boyama: dökümü aç → alt bilgi yerinde kalır (ve dökümden sonra)
  await app.ev(`(() => {${PAGE_HELPERS}
    const h = msg(1) && msg(1).querySelector('[data-run-head]');
    if (h) h.click();
    return 1;
  })()`);
  await sleep(400);
  const after = await app.ev(`(() => {${PAGE_HELPERS}
    const f = foot(1);
    const body = msg(1) && msg(1).querySelector('.run-body');
    return JSON.stringify({
      open: !!(msg(1) && msg(1).classList.contains('run-open')),
      hasFiles: !!f,
      rows: rows(1).map((r) => r.path),
      nums: rows(1).map((r) => r.add + r.del),
      afterBody: f && body ? precedes(body, f) : null,
      lastGone: !(msg(1) && msg(1).querySelector('.run-last')),
      visible: f ? f.getBoundingClientRect().height > 0 : false,
    });
  })()`);
  const af = JSON.parse(after);
  if (af.open && af.hasFiles && af.visible) ok('döküm açılınca alt bilgi kalır', 'run-open + run-files');
  else bad('döküm açılınca alt bilgi kalır', after);
  if (af.afterBody === true) ok('alt bilgi açık dökümün ALTINDA', 'run-body → run-files');
  else bad('alt bilgi açık dökümün ALTINDA', String(af.afterBody));
  if (af.lastGone) ok('açık dökümde son çıktı metni gizlenir', 'run-last kalktı');
  else bad('açık dökümde son çıktı metni gizlenir', 'run-last duruyor');
  if (af.rows.length === want.length && want.every((p, i) => af.rows[i] === p))
    ok('yeniden boyamada liste bozulmaz', af.rows.join(' · '));
  else bad('yeniden boyamada liste bozulmaz', JSON.stringify(af.rows));

  // 14) satır başına +/− sayısı (birincil kaynak: files_diff)
  const wantNums = [{ add: '+12', del: '-3' }, { add: '+4', del: '' }, { add: '', del: '-2' }];
  const numsOk = s.a.length === wantNums.length &&
    wantNums.every((w, i) => s.a[i].add === w.add && s.a[i].del === w.del);
  if (numsOk) ok('satırda +eklenen/−silinen sayısı', s.a.map((r) => `${r.add}${r.del}`).join(' · '));
  else bad('satırda +eklenen/−silinen sayısı', JSON.stringify(s.a.map((r) => [r.add, r.del])));

  // 15) sıfır olan taraf yazılmaz (araç satırındaki rozetle aynı kural)
  if (s.a[2] && s.a[2].add === '' && s.a[2].del === '-2')
    ok('sıfır olan taraf yazılmaz', 'README.md yalnız −2');
  else bad('sıfır olan taraf yazılmaz', JSON.stringify(s.a[2] || null));

  // 16) sayı sütunu sağa yaslı: alt alta aynı sağ kenar
  const cr = Array.isArray(s.chips) ? s.chips : [];
  const addRights = cr.map((c) => c.addRight).filter((v) => v != null);
  const delRights = cr.map((c) => c.delRight).filter((v) => v != null);
  const sameRight = (list) => list.length > 1 && list.every((v) => Math.abs(v - list[0]) <= 1);
  if (sameRight(addRights) && sameRight(delRights))
    ok('sayılar sütun gibi hizalanır', `+ sağ: ${addRights.join('/')} · − sağ: ${delRights.join('/')}`);
  else bad('sayılar sütun gibi hizalanır', JSON.stringify(cr));

  // 17) ipucu (title) sayıyı taşır — rozet küçük, anlamı ipucunda tamamlanır
  if (/\+12/.test(s.a[0].title) && /-3/.test(s.a[0].title)) ok('satır ipucu sayıyı taşır', s.a[0].title);
  else bad('satır ipucu sayıyı taşır', s.a[0].title);

  // 18) eski kayıt: sayı araç kayıtlarının KENDİ farkından türer
  //     a.js write 'x\n' → +1 · b/c.js edit x→y → +1/−1 ·
  //     d/e.js (Add +x) → +1 · f.js (Update −y +z) → +1/−1
  const wantB2 = [{ add: '+1', del: '' }, { add: '+1', del: '-1' }, { add: '+1', del: '' }, { add: '+1', del: '-1' }];
  const bOk = s.b.length === wantB2.length &&
    wantB2.every((w, i) => s.b[i].add === w.add && s.b[i].del === w.del);
  if (bOk) ok('eski kayıtta sayı araç kayıtlarından türer', s.b.map((r) => `${r.add}${r.del}`).join(' · '));
  else bad('eski kayıtta sayı araç kayıtlarından türer', JSON.stringify(s.b.map((r) => [r.add, r.del])));

  // 19) `files_changed` VAR ama `files_diff` YOK → sayı yine çizilir (türetim)
  if (s.f.length === 1 && s.f[0].add === '+1' && s.f[0].del === '')
    ok('files_diff olmayan kayıtta da sayı çizilir', 'sessiz.js +1');
  else bad('files_diff olmayan kayıtta da sayı çizilir', JSON.stringify(s.f));

  // 20) yeniden boyamada rozet sayıları korunur
  if (af.nums.join('|') === wantNums.map((w) => w.add + w.del).join('|'))
    ok('yeniden boyamada sayılar korunur', af.nums.join(' · '));
  else bad('yeniden boyamada sayılar korunur', JSON.stringify(af.nums));

  // ── 8 satır sınırı + "Daha fazla göster" anahtarı ───────────────────────────
  const evMore = async (expr) => JSON.parse(await app.ev(`(() => {${PAGE_HELPERS}${expr}})()`));
  // Metin dile göre değişir (i18n DOM'u çevirir): ölçülen şey SAYININ metinde
  // durması ve tıklamayla metnin değişmesi, Türkçe ifadenin kendisi değil.
  const hasNum = (t, n) => new RegExp('(^|\\D)' + n + '(\\D|$)').test(String(t || ''));

  // 21) sınırı aşmayan koşuda anahtar YOK (3 dosyalı fikstür)
  const aMore = await evMore(`return JSON.stringify({ m: !!moreBtn(1) });`);
  if (aMore.m === false) ok('sınırı aşmayan koşuda anahtar çizilmez', '3 dosya');
  else bad('sınırı aşmayan koşuda anahtar çizilmez', JSON.stringify(aMore));

  // 22) 11 dosya: liste 8'de kesilir, kalan 3 anahtarın arkasında
  const g1 = await evMore(`return JSON.stringify(moreState(13));`);
  if (g1.rows.length === 8 && g1.rows.join('|') === G_FILES.slice(0, 8).join('|'))
    ok('8 satırdan sonrası gizlenir', `${g1.rows.length} satır görünür · 3 gizli`);
  else bad('8 satırdan sonrası gizlenir', JSON.stringify(g1.rows));
  if (g1.count === String(G_FILES.length))
    ok('başlıktaki sayı gizli dosyaları da sayar', g1.count);
  else bad('başlıktaki sayı gizli dosyaları da sayar', g1.count);
  // i18n DOM metnini çevirebilir: ölçülen şey metnin kendisi değil, SAYI ve
  // düğme olması. Sayı gizli dosya sayısıyla uyuşmalı.
  if (g1.tag === 'BUTTON' && g1.text && hasNum(g1.text, 3) && g1.expanded === 'false')
    ok('anahtar gizli sayıyı taşır ve kapalı bildirir', `${g1.text} · aria-expanded=${g1.expanded}`);
  else bad('anahtar gizli sayıyı taşır ve kapalı bildirir', JSON.stringify(g1));
  if (g1.afterLast === true) ok('anahtar son görünen satırın ALTINDA', 'satır 8 → anahtar');
  else bad('anahtar son görünen satırın ALTINDA', String(g1.afterLast));

  // 23) tıklama: liste açılır, döküm açılmaz, odak anahtarda kalır
  await app.ev(`(() => {${PAGE_HELPERS} const m = moreBtn(13); if (m) m.click(); return 1; })()`);
  await sleep(250);
  const g2 = await evMore(`return JSON.stringify(moreState(13));`);
  if (g2.rows.length === G_FILES.length && g2.rows.join('|') === G_FILES.join('|'))
    ok('anahtar tıklanınca liste tamamlanır', `${g2.rows.length} satır`);
  else bad('anahtar tıklanınca liste tamamlanır', JSON.stringify(g2.rows));
  if (g2.expanded === 'true' && g2.text && g2.text !== g1.text && !hasNum(g2.text, 3))
    ok('açık hâlde anahtar "daha az" olur', `${g2.text} · aria-expanded=true`);
  else bad('açık hâlde anahtar "daha az" olur', JSON.stringify(g2));
  if (g2.afterLast === true) ok('anahtar açık listenin de ALTINDA kalır', 'satır 11 → anahtar');
  else bad('anahtar açık listenin de ALTINDA kalır', String(g2.afterLast));
  if (g2.focused === true) ok('açma tıklaması odağı anahtarda tutar', 'klavye akışı kopmaz');
  else bad('açma tıklaması odağı anahtarda tutar', 'odak düştü');
  if (g2.collapsed === true) ok('anahtar tıklaması koşu dökümünü açmaz', 'olay yayılmadı');
  else bad('anahtar tıklaması koşu dökümünü açmaz', 'koşu katmanı açıldı');

  // 24) açılma durumu TAM yeniden boyamada korunur (sohbeti yeniden seç).
  //     Durum mesaj nesnesine bağlı olduğu için yeni HTML açık hâli çizer.
  await app.ev(`(() => { const it = document.querySelector('.chat-item[data-id="c_runfiles1"]'); if (it) it.click(); return 1; })()`);
  await sleep(600);
  const g3 = await evMore(`return JSON.stringify(moreState(13));`);
  if (g3.rows.length === G_FILES.length && g3.expanded === 'true')
    ok('açılma durumu yeniden boyamada korunur', `${g3.rows.length} satır · aria-expanded=true`);
  else bad('açılma durumu yeniden boyamada korunur', `${g3.rows.length} satır · ${g3.expanded}`);

  // 25) ikinci tıklama kısaltır: liste başa döner, anahtar yine gizli sayıyı yazar
  await app.ev(`(() => {${PAGE_HELPERS} const m = moreBtn(13); if (m) m.click(); return 1; })()`);
  await sleep(250);
  const g4 = await evMore(`return JSON.stringify(moreState(13));`);
  if (g4.rows.length === 8 && hasNum(g4.text, 3) && g4.expanded === 'false')
    ok('anahtar ikinci tıklamada kısaltır', `${g4.rows.length} satır · ${g4.text}`);
  else bad('anahtar ikinci tıklamada kısaltır', JSON.stringify(g4));
  if (g4.rows.join('|') === G_FILES.slice(0, 8).join('|'))
    ok('kısaltınca baştan 8 satır görünür', 'sıra korunur');
  else bad('kısaltınca baştan 8 satır görünür', JSON.stringify(g4.rows));

  // --shot <yol>: görsel kanıt (elle bakmak için). Kapı sonucunu ETKİLEMEZ.
  // --shot-msg <indeks>: hangi mesaj kırpılacak (varsayılan 1 = üç dosyalı
  // fikstür; katlama görseli için 13).
  const shotAt = process.argv.indexOf('--shot');
  const shotPath = shotAt > 0 ? process.argv[shotAt + 1] : '';
  const shotMsgAt = process.argv.indexOf('--shot-msg');
  const shotIdx = shotMsgAt > 0 ? (Number(process.argv[shotMsgAt + 1]) || 1) : 1;
  if (shotPath) {
    // Tam görünüm: şerit/kırpma hatası görsel kanıtı yanıltmasın.
    const dbg = await app.ev(`(() => {${PAGE_HELPERS}
      const r = msg(${shotIdx}) ? msg(${shotIdx}).getBoundingClientRect() : null;
      const sc = document.querySelector('#messages');
      return JSON.stringify({
        chatTitle: ((document.querySelector('.chat-title') || {}).textContent || '').trim(),
        msgs: document.querySelectorAll('#messages .msg').length,
        idx1: r ? [Math.round(r.top), Math.round(r.height)] : null,
        scroll: sc ? [Math.round(sc.scrollTop), Math.round(sc.scrollHeight), Math.round(sc.clientHeight)] : null,
        firstTexts: q('#messages .msg').slice(0, 5).map((m) => (m.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60)),
      });
    })()`);
    console.log('kurgu durumu → ' + dbg);
    // --shot-fold: görsel kanıttan önce katlama anahtarına bir kez basar
    // (açık listenin görünümünü yakalamak için).
    if (process.argv.includes('--shot-fold')) {
      await app.ev(`(() => {${PAGE_HELPERS} const m = moreBtn(${shotIdx}); if (m) m.click(); return 1; })()`);
      await sleep(400);
    }
    // Kırpma yok: koşu görünür alana gelir, sonra görünüm bütün olarak alınır.
    await app.ev(`(() => {${PAGE_HELPERS}
      if (msg(${shotIdx})) msg(${shotIdx}).scrollIntoView({ block: 'center' });
      return 1;
    })()`);
    await sleep(300);
    const shot = await app.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.resolve(appDir, shotPath), Buffer.from(shot.data, 'base64'));
    console.log('görsel kanıt → ' + shotPath);
  }
} catch (e) {
  bad('senaryo', (e && e.message) || String(e));
} finally {
  app.close();
  await sleep(500);
}

// ── rapor ─────────────────────────────────────────────────────────────────────

console.log('');
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? ' — ' + r.extra : ''}`);
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${failed ? 'FAIL' : 'PASS'}: ${results.length - failed}/${results.length} kontrol geçti`);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
process.exit(failed ? 1 : 0);
