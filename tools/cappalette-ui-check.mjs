#!/usr/bin/env node
// cappalette-ui-check — yetenek paletinin GERÇEK uygulamada (Electron) denetimi.
//
// Kanıt kaynağı: ZCode 3.16.2 app.asar → out/renderer/assets/styles-n-UNIiNg.js
// (SGt · KK · XUt). Bu kapı aynı sözleşmenin reMona karşılığını uçtan uca sürer:
//
//   A) "+" paleti açılır; EKLE · EKLENTİLER · GÖREVLER bölümleri görünür,
//      kurulumla gelen eklentiler satır olarak gelir (ikon + ad + açıklama).
//   B) Alt şerit üç görünüm anahtarı (@ · / · $) taşır; arama yazılınca
//      anahtarlar gizlenir (ZCode footer davranışı).
//   C) Eklenti satırı seçilince besteciye ÇİP düşer (chat.caps) ve satır ✓ alır.
//   D) "$" tetiği paleti BECERİLER görünümünde açar; beceri satırları listelenir.
//   E) Dosya araması çalışma alanını listeler; seçmek besteciye @yol yazar.
//   F) Çipin × düğmesi seçimi kaldırır.
//
// Kullanım: node tools/cappalette-ui-check.mjs   (bitince PASS/FAIL özeti)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import './lang-pin.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const CDP_PORT = Number(process.env.CAPPALETTE_CDP_PORT || (9471 + (process.pid % 200)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cappalette-'));
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(path.join(userDataDir, 'remona-desktop'), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'demo.txt'), 'merhaba yetenek paleti\n', 'utf8');
fs.writeFileSync(path.join(workspaceDir, 'src', 'app.js'), 'export const a = 1;\n', 'utf8');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BUDGET_MS = Number(process.env.CAPPALETTE_BUDGET_MS || 200000);
let reported = false;
let child = null;
let appLogFn = null;
function report(code) {
  if (reported) return;
  reported = true;
  try { if (child) child.kill(); } catch { /* yoksay */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} geçti`);
  process.exit(code);
}
const timer = setTimeout(() => {
  bad('koşu zaman bütçesini aştı');
  report(1);
}, BUDGET_MS);
timer.unref?.();

async function launch() {
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    config: { workspace: workspaceDir, permMode: 'full', onboarded: true },
    chats: [],
    projects: [],
  }, null, 2), 'utf8');
  child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  child.stdout.on('data', (d) => { appLog += String(d); });
  child.stderr.on('data', (d) => { appLog += String(d); });
  return () => appLog;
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
    }, 45000);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || '?';
    throw new Error('eval hatası: ' + String(desc).split(String.fromCharCode(10))[0]);
  }
  return r.result && r.result.value;
}
async function waitFor(expr, { timeout = 20000, label = expr, every = 250 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* sayfa geçişi */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('bekleme zaman aşımı: ' + label);
    await sleep(every);
  }
}

async function main() {
  appLogFn = await launch();
  let page = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !page) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      page = list.find((t) => t.type === 'page' && String(t.url || '').includes('index.html'));
    } catch { /* henüz */ }
    if (!page) await sleep(600);
  }
  if (!page) throw new Error('CDP sayfası açılmadı');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP bağlantısı kurulamadı'));
  });
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    }
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await waitFor(`document.querySelector('#composer') ? 1 : 0`, { timeout: 40000, label: 'uygulama kabuğu' });

  // ── A) palet açılır, eklentiler gelir ──────────────────────────────────
  // app.js bağlanmadan tıklamak hiçbir şey yapmaz: onclick'in gerçekten
  // atanmasını bekle (boot-check de aynı kapıyı kullanır).
  await waitFor(`document.querySelector('#btnNewChat') && document.querySelector('#btnNewChat').onclick ? 1 : 0`,
    { timeout: 45000, label: 'arayüz hazır' }).catch(() => 0);
  await ev(`document.querySelector('#btnNewChat').click(); 1`);
  await sleep(800);
  const composerShown = await ev(`document.querySelector('#composer') && !document.querySelector('#composer').hidden ? 1 : 0`);
  if (!composerShown) {
    await ev(`(() => { const c = document.querySelector('.empty-card[data-mode="chat"]'); if (c) c.click(); return 1; })()`);
  }
  await waitFor(`document.querySelector('#composer') && !document.querySelector('#composer').hidden ? 1 : 0`, { timeout: 12000, label: 'besteci' });
  await ev(`document.querySelector('#btnAttach').click(); 1`);
  const open = await waitFor(`document.querySelector('#attMenu').hidden ? 0 : 1`, { timeout: 8000, label: 'palet açık' }).catch(() => 0);
  open ? ok('A: palet açıldı') : bad('A: palet açılmadı');

  const pluginRows = await waitFor(
    `document.querySelectorAll('#capPlugList .cap-row[data-cap="plugin"]').length`,
    { timeout: 25000, label: 'eklenti satırları' }).catch(() => 0);
  pluginRows > 0
    ? ok('A: kurulumla gelen eklentiler listelendi', String(pluginRows) + ' satır')
    : bad('A: eklenti satırı yok');

  const secs = await ev(`[...document.querySelectorAll('#attMenu .att-sec')].filter((s) => !s.hidden).map((s) => s.textContent.trim()).join('|')`);
  /EKLE/.test(String(secs)) && /EKLENTİLER/.test(String(secs)) && /GÖREVLER/.test(String(secs))
    ? ok('A: bölümler (EKLE · EKLENTİLER · GÖREVLER)', String(secs))
    : bad('A: bölüm başlıkları beklenmedik', String(secs));

  const rowShape = await ev(`(() => {
    const r = document.querySelector('#capPlugList .cap-row[data-cap="plugin"]');
    if (!r) return null;
    return {
      logo: !!r.querySelector('.cap-logo svg'),
      name: (r.querySelector('.cap-name') || {}).textContent || '',
      desc: (r.querySelector('.cap-desc') || {}).textContent || '',
      h: Math.round(r.getBoundingClientRect().height),
    };
  })()`);
  rowShape && rowShape.logo && rowShape.name && rowShape.desc && rowShape.h >= 30 && rowShape.h <= 40
    ? ok('A: satır düzeni (ikon · ad · açıklama, 34px)', JSON.stringify(rowShape))
    : bad('A: satır düzeni beklenmedik', JSON.stringify(rowShape));

  // Görsel kanıt (isteğe bağlı): CAPPALETTE_SHOT=yol.png
  if (process.env.CAPPALETTE_SHOT) {
    try {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.resolve(process.env.CAPPALETTE_SHOT), Buffer.from(shot.data, 'base64'));
    } catch { /* kanıt kapıyı düşürmez */ }
  }

  // ── B) alt şerit + arama davranışı ─────────────────────────────────────
  const modes = await ev(`[...document.querySelectorAll('#attMenu .cap-mode')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim())`);
  modes.length === 3 && /Bağlam/.test(modes[0]) && /Yetenekler/.test(modes[1]) && /Beceriler/.test(modes[2])
    ? ok('B: alt şerit (@ · / · $)', modes.join(' | '))
    : bad('B: alt şerit beklenmedik', JSON.stringify(modes));

  await ev(`(() => { const s = document.querySelector('#attSearch'); s.value = 'github'; s.dispatchEvent(new Event('input')); return 1; })()`);
  await sleep(250);
  const searchState = await ev(`(() => {
    const menu = document.querySelector('#attMenu');
    const vis = [...document.querySelectorAll('#capPlugList .cap-row')].filter((r) => !r.hidden);
    const foot = getComputedStyle(document.querySelector('#attMenu .cap-mode')).display;
    return { cls: menu.classList.contains('is-search'), visible: vis.length, foot };
  })()`);
  searchState.cls && searchState.foot === 'none'
    ? ok('B: arama yazılınca anahtar ipuçları gizlenir', JSON.stringify(searchState))
    : bad('B: arama davranışı beklenmedik', JSON.stringify(searchState));
  searchState.visible > 0
    ? ok('B: arama eklenti satırlarını süzer', String(searchState.visible) + ' satır')
    : bad('B: arama sonucu boş');

  // ── C) eklenti seçimi → çip ───────────────────────────────────────────
  const picked = await ev(`(() => {
    const rows = [...document.querySelectorAll('#capPlugList .cap-row')].filter((r) => !r.hidden);
    const r = rows[0];
    if (!r) return '';
    const name = (r.querySelector('.cap-name') || {}).textContent || '';
    r.click();
    return name;
  })()`);
  await sleep(300);
  const chip = await ev(`(() => {
    const s = document.querySelector('#capStrip');
    return s && !s.hidden ? (s.querySelector('.cap-chip b') || {}).textContent || '' : '';
  })()`);
  chip && String(chip).toLowerCase() === String(picked).toLowerCase()
    ? ok('C: seçilen yetenek besteciye çip olarak eklendi', String(chip))
    : bad('C: çip oluşmadı', JSON.stringify({ picked, chip }));
  const checked = await ev(`!!document.querySelector('#capPlugList .cap-row.is-on')`);
  checked ? ok('C: seçili satır ✓ durumuna geçti') : bad('C: satır seçili görünmüyor');

  // ── D) $ tetiği → beceri görünümü ─────────────────────────────────────
  await ev(`(() => {
    const s = document.querySelector('#attSearch'); s.value = ''; s.dispatchEvent(new Event('input'));
    document.querySelector('#attMenu').hidden = true;
    const i = document.querySelector('#input');
    i.value = ''; i.focus();
    i.dispatchEvent(new KeyboardEvent('keydown', { key: '$', bubbles: true, cancelable: true }));
    return 1;
  })()`);
  await sleep(400);
  const skillState = await ev(`(() => {
    const menu = document.querySelector('#attMenu');
    const btn = document.querySelector('[data-capmode="skills"]');
    const rows = document.querySelectorAll('#capSkillList .cap-row').length;
    const secVisible = !document.querySelector('[data-sec="skills"]').hidden;
    return { open: !menu.hidden, pressed: btn && btn.getAttribute('aria-pressed'), rows, secVisible };
  })()`);
  skillState.open && skillState.pressed === 'true'
    ? ok('D: $ paleti beceri görünümünde açtı', JSON.stringify(skillState))
    : bad('D: $ tetiği beklenmedik', JSON.stringify(skillState));
  skillState.secVisible
    ? ok('D: beceri bölümü görünür', String(skillState.rows) + ' satır')
    : bad('D: beceri bölümü görünmüyor');

  // ── E) dosya araması → @yol ───────────────────────────────────────────
  await ev(`(() => {
    const b = document.querySelector('[data-capmode="context"]');
    if (b) b.click();
    const s = document.querySelector('#attSearch');
    s.value = 'demo.txt'; s.dispatchEvent(new Event('input'));
    return 1;
  })()`);
  const fileRow = await waitFor(
    `(() => { const r = document.querySelector('#capFileList .cap-row[data-file]'); return r ? r.dataset.file : ''; })()`,
    { timeout: 15000, label: 'dosya satırı' }).catch(() => '');
  fileRow
    ? ok('E: çalışma alanı dosyası listelendi', String(fileRow))
    : bad('E: dosya satırı gelmedi');
  if (fileRow) {
    await ev(`document.querySelector('#capFileList .cap-row[data-file="${String(fileRow).replace(/"/g, '\\"')}"]').click(); 1`);
    await sleep(250);
    const val = await ev(`document.querySelector('#input').value`);
    String(val).includes('@' + fileRow)
      ? ok('E: dosya seçimi besteciye @yol yazdı', String(val).slice(0, 80))
      : bad('E: besteciye @yol yazılmadı', String(val));
  }

  // ── F) çip kaldırma ───────────────────────────────────────────────────
  const removed = await ev(`(() => {
    const rm = document.querySelector('#capStrip [data-cap-rm]');
    if (!rm) return 'yok';
    rm.click();
    return 'tik';
  })()`);
  await sleep(250);
  const stripGone = await ev(`document.querySelector('#capStrip').hidden`);
  removed === 'tik' && stripGone
    ? ok('F: çipin × düğmesi seçimi kaldırdı')
    : bad('F: çip kaldırılamadı', JSON.stringify({ removed, stripGone }));

  report(0);
}

main().catch((e) => {
  const tail = appLogFn ? String(appLogFn()).slice(-1200).replace(/\s+/g, ' ').trim() : '';
  bad('koşu hatası', String((e && e.message) || e) + (tail ? ' | uygulama günlüğü: ' + tail : ''));
  report(1);
});
