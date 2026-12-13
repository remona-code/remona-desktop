#!/usr/bin/env node
// check:perf — büyük sohbet listesiyle etkileşim gecikmesi.
//
// 600 sohbet / 30 çalışma alanı ile açılır; menü, seçici, sohbet değiştirme ve
// arama süreleri ölçülür. Eşikler kullanıcı algısına göre geniştir (yavaş
// makinede yanlış kırmızı vermesin) ama regresyonu yakalar.
//
// Kullanım: node tools/perf-check.mjs [--quiet]
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = require('electron');
const quiet = process.argv.includes('--quiet');
const PORT = 9523;
const CHATS = 600;
const WORKSPACES = 30;

const fails = [];
const passes = [];
function ok(label, cond, detail) {
  if (cond) passes.push(label);
  else fails.push({ label, detail: detail === undefined ? '' : String(detail) });
  if (!quiet) console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? ' — ' + String(detail).slice(0, 260) : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function cdp(args) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'cdp.mjs'), ...args], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, CDP_PORT: String(PORT) }, timeout: 30000,
  });
  return { status: r.status, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
}
async function waitPage(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
      if (page) return page;
    } catch { /* henüz */ }
    await sleep(700);
  }
  return null;
}
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-perf-'));
const userData = path.join(root, 'userData');
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const dirs = [];
for (let i = 0; i < WORKSPACES; i += 1) {
  const d = path.join(root, 'ws-' + i);
  fs.mkdirSync(d, { recursive: true });
  dirs.push(d);
}
const now = Date.now();
const chats = [];
for (let i = 0; i < CHATS; i += 1) {
  const d = dirs[i % WORKSPACES];
  chats.push({
    id: 'c' + i, mode: 'agent', title: 'sohbet ' + i, workspace: d,
    messages: [], createdAt: now - (CHATS - i) * 1000, updatedAt: now - i * 1000,
  });
}
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { activeScreen: 'agent', theme: 'dark', workspace: dirs[0], onboarded: true },
  chats, projects: [],
}), 'utf8');

const env = {
  ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
  REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'tr',
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });

const t0 = Date.now();
try {
  console.log(`perf · ${CHATS} sohbet / ${WORKSPACES} çalışma alanı`);
  const page = await waitPage(120_000);
  ok('pencere açıldı', !!page, stderr.slice(-300));
  const bootEnd = Date.now() + 60_000;
  let count = 0;
  while (Date.now() < bootEnd) {
    count = Number(cdp(['eval', `document.querySelectorAll('#chatList .chat-item').length`]).out) || 0;
    if (count >= CHATS) break;
    await sleep(500);
  }
  const bootMs = Date.now() - t0;
  ok('tüm sohbetler listelendi', count === CHATS, String(count));
  ok(`açılış < 20s (${bootMs} ms)`, bootMs < 20_000, String(bootMs));

  // Menü açılışı — sayfa içi performans (CDP yoklama gecikmesi hariç).
  const menuRaw = cdp(['eval', `(async () => {
    const t = performance.now();
    const b = document.querySelector('[data-act="wsMenu"]'); if (!b) return JSON.stringify({ ok: false });
    b.click();
    const end = t + 5000;
    while (performance.now() < end) { const m = document.querySelector('#modalPick'); if (m && !m.classList.contains('hidden')) break; await new Promise((r) => setTimeout(r, 10)); }
    const m = document.querySelector('#modalPick');
    return JSON.stringify({ ok: !!(m && !m.classList.contains('hidden')), ms: Math.round(performance.now() - t) });
  })()`]).out;
  let menu = {}; try { menu = JSON.parse(menuRaw); } catch { menu = {}; }
  ok(`çalışma alanı menüsü < 800 ms (${menu.ms} ms)`, menu.ok === true && menu.ms < 800, menuRaw.slice(0, 160));
  cdp(['key', 'Escape']);
  await sleep(250);
  // Sohbet değiştirme — id ile seç, sayfa içi süre.
  const swRaw = cdp(['eval', `(async () => {
    const el = document.querySelector('[data-id="c300"]'); if (!el) return JSON.stringify({ ok: false, why: 'yok' });
    const t = performance.now(); el.click();
    const end = t + 5000; let title = '';
    while (performance.now() < end) { const b = document.querySelector('#btnTitle'); title = b ? b.innerText : ''; if (title.includes('sohbet 300')) break; await new Promise((r) => setTimeout(r, 10)); }
    return JSON.stringify({ ok: title.includes('sohbet 300'), ms: Math.round(performance.now() - t), title });
  })()`]).out;
  let sw = {}; try { sw = JSON.parse(swRaw); } catch { sw = {}; }
  ok(`sohbet değiştirme < 800 ms (${sw.ms} ms)`, sw.ok === true && sw.ms < 800, swRaw.slice(0, 200));
  // Arama — sayfa içi süre (debounce + çizim).
  const seRaw = cdp(['eval', `(async () => {
    const s = document.querySelector('#searchInput'); if (!s) return JSON.stringify({ ok: false, why: 'yok' });
    const t = performance.now(); s.value = 'sohbet 599'; s.dispatchEvent(new Event('input', { bubbles: true }));
    const end = t + 5000; let n = 0;
    while (performance.now() < end) { n = document.querySelectorAll('#chatList .chat-item').length; if (n === 1) break; await new Promise((r) => setTimeout(r, 10)); }
    return JSON.stringify({ ok: n === 1, ms: Math.round(performance.now() - t), n });
  })()`]).out;
  let se = {}; try { se = JSON.parse(seRaw); } catch { se = {}; }
  ok(`arama < 800 ms (${se.ms} ms)`, se.ok === true && se.ms < 800, seRaw.slice(0, 160));
  // Bellek/DOM ölçeği
  const dom = cdp(['eval', `JSON.stringify({ nodes: document.getElementsByTagName('*').length, items: document.querySelectorAll('#chatList .chat-item').length })`]).out;
  let dm = {}; try { dm = JSON.parse(dom); } catch { dm = {}; }
  ok('DOM düğümü makul', Number(dm.nodes) < 20000, dom);
  cdp(['eval', `(() => { const s=document.querySelector('#searchInput'); if(s){ s.value=''; s.dispatchEvent(new Event('input',{bubbles:true})); } return 1; })()`]);
  await sleep(500);
  cdp(['shot', path.join('artifacts', 'perf-list.png')]);
  ok('ekran görüntüsü', fs.existsSync(path.join(ROOT, 'artifacts', 'perf-list.png')));
} finally {
  killTree(child.pid);
  await sleep(800);
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* kilitli */ }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\nperf: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nperf: PASS · ${total}/${total} iddia · 600 sohbet etkileşim eşikleri`);
}
