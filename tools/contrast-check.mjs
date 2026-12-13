#!/usr/bin/env node
// check:contrast — karanlık temada okunabilirlik (WCAG AA) kapısı.
//
// Neden kapı: renk paleti değişince "soluk" metin sessizce okunamaz hâle
// gelebilir. Kapı gerçek pencerede hesaplanmış renkleri okur, arka planı
// ebeveynlerden çözer ve kontrast oranını WCAG formülüyle ölçer.
//
// Kullanım: node tools/contrast-check.mjs [--quiet]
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
const PORT = 9511;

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
    await sleep(800);
  }
  return null;
}
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-contrast-ws-'));
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-contrast-'));
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { activeScreen: 'agent', theme: 'dark', workspace: ws, onboarded: true },
  chats: [
    { id: 'c1', mode: 'agent', title: 'Okunabilirlik görevi', workspace: ws, messages: [], createdAt: now - 5000, updatedAt: now - 1000 },
  ],
  projects: [],
}), 'utf8');

const env = {
  ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
  REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'tr',
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });

try {
  console.log('contrast · karanlık tema');
  const page = await waitPage(120_000);
  ok('pencere açıldı', !!page, stderr.slice(-300));
  await sleep(2500);

  const expr = `(() => {
    const parse = (c) => {
      const m = String(c || '').match(/rgba?\\(([^)]+)\\)/);
      if (!m) return null;
      const p = m[1].split(',').map((x) => parseFloat(x.trim()));
      return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
    };
    const bgOf = (el) => {
      let n = el;
      while (n && n !== document.documentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c.a > 0.55) return c;
        n = n.parentElement;
      }
      return { r: 15, g: 17, b: 21, a: 1 };
    };
    const lum = (c) => {
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const cases = [
      ['#chatList .cl-section span', 'bölüm başlığı'],
      ['#chatList .chat-item .ci-title', 'sohbet başlığı'],
      ['#chatList .chat-item .ci-time, #chatList .chat-item .ci-sub span', 'sohbet alt bilgisi'],
      ['.side-link-label', 'kenar bağlantısı'],
      ['.dim', 'soluk metin'],
      ['#hintKey', 'ipucu'],
      ['#input', 'besteci metni'],
    ];
    const out = [];
    for (const [sel, name] of cases) {
      const el = document.querySelector(sel);
      if (!el) { out.push({ name, sel, missing: true }); continue; }
      const cs = getComputedStyle(el);
      const fg = parse(cs.color);
      const bg = bgOf(el);
      const size = parseFloat(cs.fontSize) || 14;
      const weight = parseInt(cs.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      out.push({ name, sel, fg, bg, size, weight, large, ratio: fg ? ratio(fg, bg) : 0, text: String(el.innerText || el.value || '').slice(0, 40) });
    }
    // Placeholder ayrı: ::placeholder rengi okunur.
    const inp = document.querySelector('#input');
    if (inp) {
      const ph = getComputedStyle(inp, '::placeholder');
      const fg = parse(ph.color);
      const bg = bgOf(inp);
      out.push({ name: 'besteci placeholder', sel: '#input::placeholder', fg, bg, size: 14, large: false, ratio: fg ? ratio(fg, bg) : 0, text: '' });
    }
    return JSON.stringify({ theme: document.documentElement.dataset.theme || document.body.dataset.theme || '', cases: out });
  })()`;

  const raw = cdp(['eval', expr]).out;
  let data = {};
  try { data = JSON.parse(raw); } catch { data = {}; }
  ok('tema koyu', /dark/i.test(String(data.theme || '')), String(data.theme));
  const cases = data.cases || [];
  ok('ölçüm örnekleri bulundu', cases.length >= 6, JSON.stringify(cases.map((x) => x.name)));

  for (const c of cases) {
    if (c.missing) { ok(`${c.name}: öğe var`, false, c.sel); continue; }
    const min = c.large ? 3 : 4.5;
    ok(`${c.name}: ${c.ratio.toFixed(2)}:1 (≥${min})`, c.ratio >= min, JSON.stringify({ fg: c.fg, bg: c.bg, size: c.size, text: c.text }));
  }
  // Açık tema da aynı eşiklerle ölçülür.
  const toggled = cdp(['eval', `(() => { const sel=document.querySelector("#inTheme"); if(!sel) return "yok"; sel.value="light"; sel.dispatchEvent(new Event("change",{bubbles:true})); return "ok"; })()`]).out;
  await sleep(900);
  const rawLight = cdp(['eval', expr]).out;
  let light = {};
  try { light = JSON.parse(rawLight); } catch { light = {}; }
  ok("açık temaya geçildi", /light/i.test(String(light.theme || "")), String(light.theme) + " / " + toggled);
  for (const c of (light.cases || [])) {
    if (c.missing) { ok(`açık tema ${c.name}: öğe var`, false, c.sel); continue; }
    const min = c.large ? 3 : 4.5;
    ok(`açık tema ${c.name}: ${c.ratio.toFixed(2)}:1 (≥${min})`, c.ratio >= min, JSON.stringify({ fg: c.fg, bg: c.bg, text: c.text }));
  }
} finally {
  killTree(child.pid);
  await sleep(1000);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ }
  try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* kilitli */ }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\ncontrast: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\ncontrast: PASS · ${total}/${total} iddia · karanlık tema WCAG AA`);
}
