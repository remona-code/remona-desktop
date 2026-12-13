#!/usr/bin/env node
// check:workspace-rtl — Arapça (RTL) çalışma alanı yerleşimi.
//
// Sağdan sola dillerde kenar çubuğu sağa geçer, metin yönü rtl olur ve
// yatay taşma olmamalı. Kapı gerçek pencere + seçici ile doğrular.
//
// Kullanım: node tools/workspace-rtl-check.mjs [--quiet]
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
const PORT = 9518;

const fails = [];
const passes = [];
function ok(label, cond, detail) {
  if (cond) passes.push(label);
  else fails.push({ label, detail: detail === undefined ? '' : String(detail) });
  if (!quiet) console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? ' — ' + String(detail).slice(0, 240) : ''}`);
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
    await sleep(800);
  }
  return null;
}
async function waitBody(needle, timeoutMs) {
  const end = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < end) {
    const r = cdp(['eval', 'document.body ? document.body.innerText : ""']);
    if (r.status === 0) { last = r.out; if (last.includes(needle)) return last; }
    await sleep(800);
  }
  return last;
}
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-ar-'));
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-ar-data-'));
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { activeScreen: 'agent', theme: 'dark', workspace: ws, onboarded: true },
  chats: [
    { id: 'c1', mode: 'agent', title: 'مهمة ألفا', workspace: ws, messages: [], createdAt: now - 3000, updatedAt: now - 1000 },
  ],
  projects: [],
}), 'utf8');

const env = {
  ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
  REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'ar',
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });

try {
  console.log('workspace-rtl · Arapça');
  const page = await waitPage(120_000);
  ok('pencere açıldı', !!page, stderr.slice(-300));
  const body = (await waitBody('مساحات العمل', 90_000)).replace(/\s+/g, ' ');
  ok('bölüm başlığı Arapça', /مساحات العمل/.test(body), body.slice(0, 160));

  const dirRaw = cdp(['eval', `(() => JSON.stringify({ dir: document.documentElement.getAttribute('dir'), data: document.documentElement.getAttribute('data-dir'), lang: document.documentElement.getAttribute('lang') }))()`]).out;
  let dir = {}; try { dir = JSON.parse(dirRaw); } catch { dir = {}; }
  ok('html dir=rtl', dir.dir === 'rtl' && dir.data === 'rtl', dirRaw);

  const geo = cdp(['eval', `(() => {
    const sb = document.querySelector('#sidebar');
    const r = sb ? sb.getBoundingClientRect() : null;
    const menu = document.querySelector('[data-act="wsMenu"]');
    return JSON.stringify({
      sidebarLeft: r ? Math.round(r.left) : -1,
      sidebarRight: r ? Math.round(r.right) : -1,
      width: window.innerWidth,
      menuLabel: menu ? menu.getAttribute('aria-label') : '',
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    });
  })()`]).out;
  let g = {}; try { g = JSON.parse(geo); } catch { g = {}; }
  ok('kenar çubuğu sağda', g.sidebarLeft > g.width / 2, geo);
  ok('çalışma alanı menüsü Arapça', /إجراءات مساحة العمل/.test(String(g.menuLabel || '')), String(g.menuLabel));
  ok('yatay taşma yok', Number(g.overflow) <= 2, String(g.overflow));

  // Seçici başlığı ve yönü
  cdp(['eval', `(() => { const b=document.querySelector('[data-act="pickWorkspace"]'); if(b) b.click(); return 'ok'; })()`]);
  await sleep(700);
  const pickRaw = cdp(['eval', `(() => {
    const m = document.querySelector('#modalPick');
    if (!m || m.classList.contains('hidden')) return '';
    const r = m.getBoundingClientRect();
    return JSON.stringify({ text: m.innerText.replace(/\\n/g,' | ').slice(0, 220), left: Math.round(r.left), right: Math.round(r.right), dir: getComputedStyle(m).direction });
  })()`]).out;
  let pick = {}; try { pick = JSON.parse(pickRaw); } catch { pick = {}; }
  ok('seçici Arapça', /تحديد مساحة العمل/.test(String(pick.text || '')) && /إضافة|جديد/.test(String(pick.text || '')), pickRaw.slice(0, 220));
  ok('seçici yönü rtl', pick.dir === 'rtl', String(pick.dir));
  const shot = path.join('artifacts', 'workspace-ar.png');
  cdp(['shot', shot]);
  ok('Arapça ekran görüntüsü', fs.existsSync(path.join(ROOT, shot)));
} finally {
  killTree(child.pid);
  await sleep(1000);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ }
  try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* kilitli */ }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\nworkspace-rtl: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nworkspace-rtl: PASS · ${total}/${total} iddia · Arapça RTL yerleşim`);
}
