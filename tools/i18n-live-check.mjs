#!/usr/bin/env node
// reMona — arayüz dili CANLI doğrulaması (Electron + CDP, izole userData).
//
// Neden: tools/i18n-check.mjs motoru DOM taklidiyle sınar. Bu betik GERÇEK
// uygulamayı açar ve şunları kanıtlar:
//   1) varsayılan arayüz İNGİLİZCE (kayıtlı tercih yokken)
//   2) dil değişimi ANINDA uygulanır (yeniden yükleme yok)
//   3) Ayarlar → Dil bölümü gezinmede görünür ve tıklama yolu çalışır
//   4) dil kartına tıklamak dili değiştirir (panel yolu, JS API değil)
//   5) kaynak dil (tr) geri döner ve ekran Türkçeye döner
//
// Çıktı: artifacts/i18n-*.png + PASS/FAIL satırları. FAIL varsa çıkış kodu 1.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { stripRunAsNode } from './tmp.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const CDP_PORT = 9471;
const VW = 1280;
const VH = 880;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-i18n-'));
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
    // Sihirbaz atlanır: ekran görüntüleri GERÇEK arayüzü göstersin.
    onboarded: true,
  },
  chats: [], projects: [],
}, null, 2), 'utf8');

let pass = 0;
let fail = 0;
const ok = (m) => { pass += 1; console.log('PASS ' + m); };
const bad = (m, d) => { fail += 1; console.log('FAIL ' + m + (d ? ' — ' + d : '')); };
const check = (m, cond, d) => (cond ? ok(m) : bad(m, d));

const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
  cwd: appDir,
  // REMONA_UI_LANG VERİLMEZ: varsayılan dilin gerçekten İngilizce olduğu ölçülür.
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
  if (r.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails));
  return r.result && r.result.value;
}

async function waitFor(expr, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { if (await ev(expr)) return true; } catch { /* sayfa hazır değil */ }
    await sleep(250);
  }
  return false;
}

async function findPage() {
  const deadline = Date.now() + 30000;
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

const outDir = path.join(appDir, 'artifacts');
fs.mkdirSync(outDir, { recursive: true });

// İngilizce modda görünür arayüzde Türkçe kalan metinleri toplar. İçerik
// kapları (sohbet, kod, terminal) atlanır: orada Türkçe olması normaldir.
const LEFT_TURKCE = `(() => {
  const SKIP = ['.msg-body','.msg-diffs','.mdiff-body','.diff','.tool-body','.tool-preview',
    '.tg-body','.gt-code','.gt-diff','.reasoning-body','.src-text','.qq-qtext','.todo-text',
    '.run-body','.term-body','.term-out','.bw-console','.bw-net','.log','.gl-body',
    '[contenteditable="true"]','pre','code','kbd','samp','textarea',
    // Dil ADLARI kasıtlı olarak yerel yazılır (Türkçe, Français, 日本語):
    // motor bu düğümleri data-i18n-skip ile atlar — denetim de atlar.
    '[data-i18n-skip]'];
  const TR = /[çğıöşüÇĞİÖŞÜ]/;
  // ASCII Türkçe de yakalanır ("kaynak dil", "metin", "dosya"): özel harf
  // taşımadıkları için eski liste bunları kaçırıyordu.
  const WORDS = /\b(Eklentiler|Görev|Ayarlar|Kapat|Aç|Ekle|Seç|Kaydet|Sil|Yenile|Ara|Yok|için|ile|bir|olarak|daha|sonra|önce|kaynak|metin|dosya|yeniden|saniye|dakika|saat|adet|tamam|yalnız|değil|henüz|şimdi|başka|tüm|zaman)\b/;
  const seen = new Set();
  const out = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n = w.nextNode();
  while (n) {
    const t = (n.nodeValue || '').trim();
    if (t && t.length < 120) {
      const el = n.parentElement;
      if (el && !SKIP.some((sel) => el.closest(sel))) {
        if (TR.test(t) || WORDS.test(t)) {
          const key = t;
          if (!seen.has(key)) { seen.add(key); out.push(key); }
        }
      }
    }
    n = w.nextNode();
  }
  return out.slice(0, 60);
})()`;

async function auditLeftovers(where) {
  const left = await ev(LEFT_TURKCE);
  if (!Array.isArray(left) || !left.length) { console.log('  (' + where + '): Türkçe kalıntı yok'); return []; }
  console.log('  ' + where + ': ' + left.length + ' Türkçe kalıntı');
  for (const t of left) console.log('    · ' + t.replace(/\s+/g, ' ').slice(0, 90));
  return left;
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(r.data, 'base64'));
  console.log('  ekran: artifacts/' + name + '.png');
}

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
    } catch { /* ikili çerçeve */ }
  });

  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1.5, mobile: false });

  await waitFor(`!!document.querySelector('#btnSettings')`, 40000);
  await sleep(1200);

  // ── 1) Varsayılan dil İngilizce ─────────────────────────────────────────
  const lang0 = await ev(`window.RemonaI18N ? RemonaI18N.lang : '(motor yok)'`);
  check('motor yüklendi', lang0 !== '(motor yok)', String(lang0));
  check('varsayılan dil İngilizce', lang0 === 'en', String(lang0));

  const nav0 = await ev(`document.documentElement.getAttribute('data-lang')`);
  check('belge data-lang=en', nav0 === 'en', String(nav0));

  const txt0 = await ev(`(document.querySelector('#settingsScreen .set-nav-scroll') || document.body).innerText`);
  check('gezinme İngilizce (General)', /General/.test(txt0), String(txt0).slice(0, 120));
  check('gezinmede Türkçe etiket kalmadı', !/Genel|Görünüm|Ayarlar/.test(txt0), String(txt0).slice(0, 120));
  await auditLeftovers('ana ekran (İngilizce)');
  await shot('i18n-01-ingilizce');

  // ── 2) Ayarlar → Dil bölümü gezinmede var mı ────────────────────────────
  await ev(`document.querySelector('#btnSettings').click()`);
  await sleep(700);
  const navHas = await ev(`!!document.querySelector('#settingsScreen .set-item[data-spanel="dil"]')`);
  check('Ayarlar gezinmesinde "Dil" bölümü var', navHas === true);
  await ev(`document.querySelector('#settingsScreen .set-item[data-spanel="dil"]').click()`);
  await sleep(600);
  await auditLeftovers('Ayarlar · Dil (İngilizce)');
  await shot('i18n-02-dil-bolumu-ingilizce');

  // Model ayarları paneli: ekran görüntüsünde Türkçe kalan satırlar buradaydı.
  await ev(`document.querySelector('#settingsScreen .set-item[data-spanel="modeller"]').click()`);
  await sleep(900);
  await auditLeftovers('Ayarlar · Model ayarları (İngilizce)');
  await shot('i18n-02b-model-ayarlari-ingilizce');
  await ev(`document.querySelector('#settingsScreen .set-item[data-spanel="dil"]').click()`);
  await sleep(600);
  const cards = await ev(`document.querySelectorAll('#i18nLangList .i18n-card').length`);
  check('dil kartları çizildi', Number(cards) >= 12, String(cards));

  // ── 3) Karta tıklayarak dil değişimi (gerçek kullanıcı yolu) ────────────
  await ev(`document.querySelector('#i18nLangList .i18n-card[data-i18n-lang="de"]').click()`);
  await sleep(800);
  const langDe = await ev(`RemonaI18N.lang`);
  check('karta tıkla → dil değişti (de)', langDe === 'de', String(langDe));
  const navDe = await ev(`document.querySelector('#settingsScreen .set-nav-scroll').innerText`);
  check('gezinme Almanca (Allgemein)', /Allgemein/.test(navDe), String(navDe).slice(0, 120));
  check('dil paneli başlığı Almanca (Sprache)', /Sprache/.test(await ev(`document.querySelector('#settingsScreen .set-panel[data-spanel="dil"]').innerText`)));
  await shot('i18n-03-almanca');

  // ── 4) Asya dili (kart üzerinden) ───────────────────────────────────────
  await ev(`document.querySelector('#i18nLangList .i18n-card[data-i18n-lang="ja"]').click()`);
  await sleep(800);
  const navJa = await ev(`document.querySelector('#settingsScreen .set-nav-scroll').innerText`);
  check('Japonca gezinme (設定)', /設定/.test(navJa), String(navJa).slice(0, 80));
  await shot('i18n-04-japonca');

  // ── 5) Kaynak dil Türkçe + kalıcılık anahtarı ───────────────────────────
  await ev(`document.querySelector('#i18nLangList .i18n-card[data-i18n-lang="tr"]').click()`);
  await sleep(800);
  const navTr = await ev(`document.querySelector('#settingsScreen .set-nav-scroll').innerText`);
  check('Türkçe kaynak dil geri geldi (Genel)', /Genel/.test(navTr), String(navTr).slice(0, 80));
  const stored = await ev(`localStorage.getItem('remona.uiLang')`);
  check('seçim kalıcı depoya yazıldı', stored === 'tr', String(stored));
  await shot('i18n-05-turkce');

  // ── 6) Dil değişimi sohbet ekranına da işliyor mu ───────────────────────
  await ev(`document.querySelector('#i18nLangList .i18n-card[data-i18n-lang="en"]').click()`);
  await sleep(500);
  await ev(`document.querySelector('#btnSettings').click()`);
  await sleep(700);
  const composer = await ev(`(document.querySelector('#input') || {}).placeholder || ''`);
  check('yazı alanı ipucu İngilizce', !/bir şey sor/.test(composer) && /ask/i.test(composer), String(composer));
  await shot('i18n-06-sohbet-ingilizce');

  console.log(`\ni18n canlı: ${pass}/${pass + fail} geçti`);
  if (fail) process.exitCode = 1;
} catch (err) {
  console.error('HATA:', err && err.message ? err.message : err);
  process.exitCode = 1;
} finally {
  try { child.kill('SIGKILL'); } catch { /* süreç yok */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kilitli dizin */ }
}
