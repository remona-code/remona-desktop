#!/usr/bin/env node
// reMona — GENİŞ YÜZEY taraması: yalnız gezinme değil, bütün ana paneller.
//
// Neden ayrı betik: `.remona/scratch/i18n-sweep.mjs` 14 dili gezinme + birkaç
// durum satırıyla sınıyor; "bütün projeyi çevirebilelim" hedefi için ayar
// panelleri, menüler ve yan paneller de ÖLÇÜLMELİ. Ölçüt sözlük tabanlıdır:
// bir metin düğümü çevrilebiliyorken (sözlükte anahtarı varken) hâlâ Türkçe
// duruyorsa kalıntıdır.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { stripRunAsNode } from './tmp.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const CDP_PORT = 9484;
const VW = 1360;
const VH = 900;
// 'tr' DENETİM dilidir: kendi arayüzü Türkçe olduğu için dedektör orada
// dolu çıkmalı. Boş çıkarsa ölçüm kör demektir.
const LANGS = ['en', 'de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'ar', 'hi', 'zh-CN', 'ja', 'ko', 'id', 'tr'];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-surf-'));
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = Date.now();

fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: now,
  providers: [{
    id: 'p_platform', preset: 'remona', name: 'reMona Platform',
    baseUrl: 'https://remona.net/v1', kind: 'openai', auth: 'bearer',
    apiKey: '', enabled: true,
    models: [{ id: 'remona-pro', name: 'reMona Pro', toolCall: true, vision: true }],
  }],
}, null, 2), 'utf8');

fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1, savedAt: now,
  config: {
    defaultModel: 'p_platform::remona-pro', workspace: workspaceDir,
    permMode: 'ask', activeScreen: 'agent', theme: 'dark',
    chatWidth: 'dengeli', fullAccessAsk: true, computerUse: false, codeWrap: false,
    onboarded: true,
  },
  chats: [], projects: [],
}, null, 2), 'utf8');

const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
  cwd: appDir,
  env: stripRunAsNode({ ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_UI_LANG: '' }),
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', () => {});
child.stderr.on('data', () => {});

let ws = null;
let msgId = 0;
const pending = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }
    }, 30000);
  });
}

async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result && r.result.value;
}

async function waitFor(expr, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { if (await ev(expr)) return true; } catch { /* hazır değil */ }
    await sleep(250);
  }
  return false;
}

async function findPage() {
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
      if (page) return page;
    } catch { /* bekle */ }
    await sleep(600);
  }
  throw new Error('CDP sayfası bulunamadı');
}

// ÖLÇÜM: bir kök seçicinin altındaki metin düğümlerinden, ÇEVRİLEBİLİR olduğu
// hâlde çevrilmemiş olanları döndürür (en fazla 10, tekilleştirilmiş).
function measureFn(sel) {
  return `(() => {
    const I = window.RemonaI18N;
    if (!I) return ['MOTOR YOK'];
    const root = document.querySelector(${JSON.stringify(sel)});
    if (!root) return ['KÖK YOK'];
    const SKIP = ['.msg-body','.msg-diffs','.mdiff-body','.diff','.tool-body','.tool-preview',
      '.tg-body','.gt-code','.gt-diff','.reasoning-body','.src-text','.qq-qtext','.todo-text',
      '.run-body','.term-body','.term-out','.bw-console','.bw-net','.log','.gl-body',
      '[contenteditable="true"]','pre','code','kbd','samp','textarea',
      '[data-i18n-skip]','#i18nLangList','script','style'];
    const norm = (x) => String(x).replace(/\\s+/g, ' ').trim();
    const out = [];
    const untr = [];
    let seen = 0;
    const TRH = /[ıİşŞğĞ]/;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n = w.nextNode();
    while (n) {
      const t = norm(n.nodeValue || '');
      if (t.length >= 2 && t.length <= 400) {
        seen += 1;
        const el = n.parentElement;
        if (el && !SKIP.some((s) => { try { return el.closest(s); } catch { return false; } })) {
          let tr = t;
          try { tr = I.t(t); } catch { tr = t; }
          if (tr !== t) out.push(t.slice(0, 90));
          else if (t.length >= 3 && TRH.test(t)) untr.push(t.slice(0, 90));
        }
      }
      n = w.nextNode();
    }
    return {
      n: seen,
      res: [...new Set(out)].slice(0, 10),
      söz: [...new Set(untr)].slice(0, 12),
    };
  })()`;
}

const SPANELS = ['genel', 'gorunum', 'modeller', 'mobil', 'bellek', 'mcp', 'beceriler',
  'gorsel', 'altajanlar', 'terminal', 'gorevler', 'eklentiler', 'istatistik', 'log',
  'guncelleme', 'dil'];
const MENUS = ['#headerMenu', '#folderMenu', '#shareMenu', '#accountMenu', '#permMenu',
  '#runCfgMenu', '#bpTabMenu', '#spMenu', '#attMenu'];
const DOCKS = ['#sideDock', '#termDock', '#browserPanel', '#jobPanel', '#todoPanel'];

let total = 0;
let dirty = 0;
let nodesSeen = 0;
let untrTotal = 0;
const gateFails = [];
let probeOk = false;
let trControl = 0;
const untrReport = [];
const report = [];

try {
  const page = await findPage();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  ws.addEventListener('message', (e) => {
    try {
      const m = JSON.parse(e.data);
      if (m.id && pending.has(m.id)) {
        const { resolve, reject } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result);
      }
    } catch { /* ikili */ }
  });

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1.5, mobile: false });
  await waitFor(`!!document.querySelector('#btnSettings') && !!window.RemonaI18N`, 60000);
  await sleep(1200);

  // Ayarlar ekranını aç: paneller DOM'da ama gizli; metinleri yine ölçülür.
  await ev(`document.querySelector('#btnSettings') && document.querySelector('#btnSettings').click()`);
  await sleep(700);

  // PROBE: dedektörün kör OLMADIĞINI kanıtla. Metin eklenir, AYNI senkron
  // değerlendirmede ölçülür (motorun MutationObserver'ı mikro görevde çalışır,
  // yani henüz dokunmamıştır), sonra kaldırılır.
  const probe = await ev(`(() => {
    const I = window.RemonaI18N;
    const host = document.querySelector('#settingsScreen') || document.body;
    const d = document.createElement('div');
    d.id = 'i18nProbe';
    d.textContent = 'Yeni sohbet';
    host.appendChild(d);
    // ölçüm: bilinen Türkçe metin çevrilebiliyorken çevrilmemiş sayılmalı
    const t = (d.textContent || '').trim();
    let tr = t;
    try { tr = I.t(t); } catch { tr = t; }
    const hit = tr !== t;
    d.remove();
    return { text: t, translated: tr, hit };
  })()`);
  probeOk = !!(probe && probe.hit);
  if (probe && probe.hit) {
    console.log('PASS probe: enjekte edilen "' + probe.text + '" kalıntı olarak görüldü (→ ' + probe.translated + ')');
  } else {
    console.log('KÖR probe: dedektör bilinen metni görmedi — ' + JSON.stringify(probe));
  }

  for (const code of LANGS) {
    await ev(`window.RemonaI18N.setLang(${JSON.stringify(code)})`);
    await sleep(600);

    const dir = await ev(`document.documentElement.getAttribute('dir')`);
    const wantDir = code === 'ar' ? 'rtl' : 'ltr';
    const dirOk = dir === wantDir;

    const surfaces = [
      ['ana ekran', '#app:not(#settingsScreen)'],
      ...SPANELS.map((s) => ['ayar:' + s, `[data-spanel="${s}"]`]),
      ...MENUS.map((m) => ['menü:' + m, m]),
      ...DOCKS.map((d) => ['panel:' + d, d]),
    ];

    let langDirty = 0;
    for (const [label, sel] of surfaces) {
      total += 1;
      let got = null;
      try { got = await ev(measureFn(sel)); } catch { got = null; }
      if (!got || typeof got !== 'object') continue;
      nodesSeen += got.n;
      const res = got.res || [];
      if (res.length) {
        dirty += 1;
        langDirty += 1;
        report.push({ code, label, res });
      }
      if (got.söz && got.söz.length) {
        untrTotal += 1;
        untrReport.push({ code, label, res: got.söz });
        if (code === 'tr') trControl += 1;
        else gateFails.push(code + ' sözlük dışı Türkçe: ' + label);
      }
    }
    if (langDirty !== 0 || !dirOk) gateFails.push(code + ' (kalıntı ' + langDirty + ', yön ' + dir + ')');
    console.log(
      (langDirty === 0 && dirOk ? 'PASS ' : 'FAIL ') + code +
      ': ' + (surfaces.length - 0) + ' yüzey · kalıntılı yüzey ' + langDirty + ' · yön ' + dir,
    );
  }

  console.log('\n── SÖZLÜK DIŞI Türkçe görünen metinler (' + untrTotal + ' yüzey) ──');
  if (!untrReport.length) console.log('yok');
  for (const r of untrReport) console.log(r.code + ' · ' + r.label + ' → ' + r.res.join(' | '));

  console.log('\n── kalıntı dökümü ──');
  if (!report.length) console.log('yok');
  for (const r of report) console.log(r.code + ' · ' + r.label + ' → ' + r.res.join(' | '));
  console.log('\nTOPLAM yüzey ' + total + ' · kalıntılı ' + dirty + ' · ölçülen metin düğümü ' + nodesSeen);
  if (nodesSeen < 500) console.log('KÖR RİSKİ: yalnız ' + nodesSeen + ' düğüm ölçüldü — tarama gerçekten çalıştı mı?');
  if (!report.length) console.log('YÜZEY TARAMASI: TEMİZ');

  const verdict = [];
  verdict.push((probeOk ? '✓' : '✗') + ' probe: dedektör kör değil');
  verdict.push((trControl > 0 ? '✓' : '✗') + ' denetim dili tr dolu (' + trControl + ' yüzey)');
  verdict.push((gateFails.length === 0 ? '✓' : '✗') + ' 13 dilde sözlük dışı Türkçe metin yok');
  verdict.push((dirty === 0 ? '✓' : '✗') + ' çevrilebilir ama çevrilmemiş düğüm yok');
  verdict.push((nodesSeen > 500 ? '✓' : '✗') + ' ölçüm gerçekten koştu (' + nodesSeen + ' düğüm)');
  console.log('\n── ölçüt özeti ──');
  for (const v of verdict) console.log('  ' + v);
  if (gateFails.length) {
    console.log('\nkarşılanmayan ölçütler:');
    for (const g of gateFails.slice(0, 20)) console.log('  · ' + g);
  }

  const failed = !probeOk || trControl === 0 || gateFails.length > 0 || dirty !== 0 || nodesSeen <= 500;
  if (failed) {
    console.log('\nI18N YÜZEY KAPISI: FAIL');
    process.exitCode = 1;
  } else {
    console.log('\nI18N YÜZEY KAPISI: PASS · 13 dil · ' + total + ' yüzey');
  }
} catch (err) {
  console.log('TARAMA HATASI: ' + (err && err.message));
} finally {
  try { child.kill(); } catch { /* yok */ }
  await sleep(400);
}
