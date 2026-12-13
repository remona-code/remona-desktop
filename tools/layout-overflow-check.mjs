#!/usr/bin/env node
// check:layout-overflow — 12 dilde uzun metin taşması/kesilmesi.
//
// Her dil ayrı pencerede açılır; kenar çubuğu, çalışma alanı menüsü ve seçici
// metinlerinin kutusuna sığıp sığmadığı ölçülür (scrollWidth > clientWidth).
// Yatay sayfa taşması da hata sayılır.
//
// Kullanım: node tools/layout-overflow-check.mjs [--quiet]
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
const PORT = 9521;
const LOCALES = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'ar', 'zh-CN', 'ja', 'ko', 'hi', 'id'];

const fails = [];
const passes = [];
function ok(label, cond, detail) {
  if (cond) passes.push(label);
  else fails.push({ label, detail: detail === undefined ? '' : String(detail) });
  if (!quiet) console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? ' — ' + String(detail).slice(0, 300) : ''}`);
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
    await sleep(600);
  }
  return null;
}
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}
function killPort(port) {
  const out = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  for (const line of out.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (!parts[1] || !parts[1].endsWith(':' + port)) continue;
    if (String(parts[3] || '').toUpperCase() !== 'LISTENING') continue;
    const pid = Number(parts[parts.length - 1]);
    if (Number.isInteger(pid) && pid > 0) killTree(pid);
  }
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-overflow-ws-'));
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-overflow-data-'));
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { activeScreen: 'agent', theme: 'dark', workspace: ws, onboarded: true },
  chats: [{ id: 'c1', mode: 'agent', title: 'Task', workspace: ws, messages: [], createdAt: now - 3000, updatedAt: now - 1000 }],
  projects: [],
}), 'utf8');

const MEASURE = `(() => {
  const clip = [];
  const text = (el) => String(el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
  const check = (el, where) => {
    if (!el) return;
    const w = el.clientWidth, sw = el.scrollWidth;
    const cs = getComputedStyle(el);
    const ellipsis = cs.textOverflow === 'ellipsis' && /hidden|clip/.test(cs.overflow + ' ' + cs.overflowX);
    if (w > 0 && sw > w + 2 && !ellipsis) clip.push({ where, text: text(el), client: w, scroll: sw });
  };
  // Kenar çubuğu grup başlığı ve bölüm başlığı
  document.querySelectorAll('#chatList .ws-label, #chatList .proj-head > span, #chatList .chat-item .ci-title').forEach((el) => check(el, 'sidebar'));
  return JSON.stringify({
    lang: document.documentElement.getAttribute('lang'),
    dir: document.documentElement.getAttribute('dir'),
    docOverflow: document.documentElement.scrollWidth - window.innerWidth,
    clip,
  });
})()`;

try {
  for (const loc of LOCALES) {
    console.log(`layout-overflow · ${loc}`);
    killPort(PORT);
    const env = {
      ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
      REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: loc,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-1500); });
    const page = await waitPage(90_000);
    if (!page) { ok(`${loc}: pencere`, false, stderr.slice(-200)); killTree(child.pid); continue; }
    await sleep(1400);

    const baseRaw = cdp(['eval', MEASURE]).out;
    let base = {}; try { base = JSON.parse(baseRaw); } catch { base = {}; }
    ok(`${loc}: dil ve yön`, !!base.lang && (loc === 'ar' ? base.dir === 'rtl' : base.dir === 'ltr'), baseRaw.slice(0, 120));
    ok(`${loc}: kenar çubuğu taşması yok`, base.docOverflow <= 2 && (base.clip || []).length === 0, JSON.stringify(base.clip || []).slice(0, 220));

    // Menü: uzun eylem adları kesiliyor mu?
    cdp(['eval', `(() => { const b=document.querySelector('[data-act="wsMenu"]'); if(b) b.click(); return 'ok'; })()`]);
    await sleep(500);
    const menuRaw = cdp(['eval', `(() => {
      const m=document.querySelector('#modalPick');
      if(!m || m.classList.contains('hidden')) return JSON.stringify({ open:false });
      const clip=[];
      m.querySelectorAll('.pick-item .pick-main, .pick-item .pick-title, .pick-item span').forEach((el)=>{
        const w=el.clientWidth, sw=el.scrollWidth; const cs=getComputedStyle(el);
        const ellipsis=cs.textOverflow==='ellipsis' && /hidden|clip/.test(cs.overflow+' '+cs.overflowX);
        if(w>0 && sw>w+2 && !ellipsis) clip.push({ text:String(el.innerText||'').slice(0,50), w, sw });
      });
      return JSON.stringify({ open:true, clip, width: Math.round(m.getBoundingClientRect().width) });
    })()`]).out;
    let menu = {}; try { menu = JSON.parse(menuRaw); } catch { menu = {}; }
    ok(`${loc}: menü metinleri sığıyor`, menu.open === true && (menu.clip || []).length === 0, menuRaw.slice(0, 240));
    cdp(['key', 'Escape']);
    await sleep(300);

    // Seçici: uzun başlık/klasör adları
    cdp(['eval', `(() => { const b=document.querySelector('[data-act="pickWorkspace"]'); if(b) b.click(); return 'ok'; })()`]);
    await sleep(500);
    const pickRaw = cdp(['eval', `(() => {
      const m=document.querySelector('#modalPick');
      if(!m || m.classList.contains('hidden')) return JSON.stringify({ open:false });
      const clip=[];
      m.querySelectorAll('.pick-main, .pick-title, .pick-sub, .pick-hint').forEach((el)=>{
        const w=el.clientWidth, sw=el.scrollWidth; const cs=getComputedStyle(el);
        const ellipsis=cs.textOverflow==='ellipsis' && /hidden|clip/.test(cs.overflow+' '+cs.overflowX);
        if(w>0 && sw>w+2 && !ellipsis) clip.push({ text:String(el.innerText||'').slice(0,50), w, sw });
      });
      return JSON.stringify({ open:true, clip, overflow: m.scrollWidth - m.clientWidth });
    })()`]).out;
    let pick = {}; try { pick = JSON.parse(pickRaw); } catch { pick = {}; }
    ok(`${loc}: seçici metinleri sığıyor`, pick.open === true && (pick.clip || []).length === 0, pickRaw.slice(0, 280));
    cdp(['key', 'Escape']);
    await sleep(250);
    killTree(child.pid);
    killPort(PORT);
  }
} finally {
  killPort(PORT);
  await sleep(800);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ }
  try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* kilitli */ }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\nlayout-overflow: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 220) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nlayout-overflow: PASS · ${total}/${total} iddia · 12 dil taşma yok`);
}
