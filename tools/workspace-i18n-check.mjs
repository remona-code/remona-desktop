#!/usr/bin/env node
// check:workspace-i18n — çalışma alanı arayüzü İngilizceye tam çevriliyor mu?
//
// Yeni eklenen çalışma alanı metinleri Türkçe kaynaklı; İngilizce arayüzde
// Türkçe sızıntı olmamalı. Kapı gerçek pencere + menü + seçici metinlerini
// İngilizce profilde doğrular.
//
// Kullanım: node tools/workspace-i18n-check.mjs [--quiet]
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
const PORT = 9517;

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

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-en-'));
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-ws-en-data-'));
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { activeScreen: 'agent', theme: 'dark', workspace: ws, onboarded: true },
  chats: [
    { id: 'c1', mode: 'agent', title: 'Alpha task', workspace: ws, messages: [], createdAt: now - 3000, updatedAt: now - 1000 },
  ],
  projects: [],
}), 'utf8');

const env = {
  ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
  REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'en',
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });

try {
  // Statik: 12 dilde çalışma alanı anahtarları eksiksiz ve çevrilmiş.
  const REQUIRED = [
    'Çalışma alanları', 'Arşivlenen çalışma alanları', 'Çalışma alanı seç / ekle', 'Çalışma alanı işlemleri',
    'Çalışma alanı seç…', 'Çalışma alanı seç', 'Yeni klasör…', 'Klasör ekle…', 'yeni çalışma alanı',
    'Bu çalışma alanında yeni görev', 'Yeni görev', 'Çalışma alanına taşı…', 'Sabitlemeyi kaldır',
    'Arşivden geri getir', 'Klasörü yeniden bağla', 'Klasör bulunamadı', 'Klasör bulunamadı — yeniden bağlayın',
    'Grubu aç', 'Grubu kapat', 'Çalışma alanları bölümünü aç', 'Çalışma alanları bölümünü kapat',
    'Çalışma alanını yeniden adlandır',
  ];
  const LOCALES = ['de', 'fr', 'es', 'it', 'pt-BR', 'ru', 'ar', 'zh-CN', 'ja', 'ko', 'hi', 'id'];
  const missing = [];
  const untranslated = [];
  for (const loc of LOCALES) {
    const dict = fs.readFileSync(path.join(ROOT, 'shared', 'locales', loc + '.js'), 'utf8');
    const lines = dict.split('\n').map((l) => l.trim());
    for (const key of REQUIRED) {
      const prefix = JSON.stringify(key) + ':';
      const line = lines.find((l) => l.startsWith(prefix));
      if (!line) { missing.push(loc + ':' + key); continue; }
      const val = line.slice(prefix.length).trim().replace(/,$/, '');
      if (val === JSON.stringify(key)) untranslated.push(loc + ':' + key);
    }
  }
  ok('12 dilde çalışma alanı anahtarları var', missing.length === 0, missing.slice(0, 6).join(' | '));
  ok('12 dilde çeviri kaynağa eşit değil', untranslated.length === 0, untranslated.slice(0, 6).join(' | '));
  console.log('workspace-i18n · İngilizce');
  const page = await waitPage(120_000);
  ok('pencere açıldı', !!page, stderr.slice(-300));
  const body = (await waitBody('Workspaces', 90_000)).replace(/\s+/g, ' ');
  ok('bölüm başlığı İngilizce', /Workspaces/i.test(body), body.slice(0, 200));
  ok('Türkçe bölüm başlığı yok', !/Çalışma alanları/i.test(body), body.slice(0, 120));

  const labels = cdp(['eval', `(() => JSON.stringify({
    menu: (document.querySelector('[data-act="wsMenu"]') || {}).getAttribute ? document.querySelector('[data-act="wsMenu"]').getAttribute('aria-label') : '',
    add: (document.querySelector('[data-act="newWsTask"]') || {}).getAttribute ? document.querySelector('[data-act="newWsTask"]').getAttribute('aria-label') : '',
    pick: (document.querySelector('[data-act="pickWorkspace"]') || {}).getAttribute ? document.querySelector('[data-act="pickWorkspace"]').getAttribute('aria-label') : '',
  }))()`]).out;
  let lab = {}; try { lab = JSON.parse(labels); } catch { lab = {}; }
  ok('menü etiketi İngilizce', lab.menu === 'Workspace actions', labels);
  ok('yeni görev etiketi İngilizce', /^New task/.test(String(lab.add || '')), labels);
  ok('seçici etiketi İngilizce', lab.pick === 'Select / add workspace', labels);

  // Menü içeriği
  cdp(['eval', `(() => { const b=document.querySelector('[data-act="wsMenu"]'); if(b) b.click(); return 'ok'; })()`]);
  await sleep(500);
  const menuText = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); return m && !m.classList.contains('hidden') ? m.innerText.replace(/\\n/g,' | ') : ''; })()`]).out;
  ok('menü İngilizce', /Rename/.test(menuText) && /Archive/.test(menuText) && !/Arşivle|Yeniden adlandır/.test(menuText), menuText.slice(0, 200));
  cdp(['key', 'Escape']);
  await sleep(300);

  // Seçici başlığı
  cdp(['eval', `(() => { const b=document.querySelector('[data-act="pickWorkspace"]'); if(b) b.click(); return 'ok'; })()`]);
  await sleep(600);
  const pickText = cdp(['eval', `(() => { const m=document.querySelector('#modalPick'); return m && !m.classList.contains('hidden') ? m.innerText.replace(/\\n/g,' | ') : ''; })()`]).out;
  ok('seçici İngilizce', /Select workspace/i.test(pickText) && /Add folder/i.test(pickText) && !/Çalışma alanı seç|Yeni klasör/.test(pickText), pickText.slice(0, 220));
  const shot = path.join('artifacts', 'workspace-en.png');
  cdp(['shot', shot]);
  ok('İngilizce ekran görüntüsü', fs.existsSync(path.join(ROOT, shot)));
} finally {
  killTree(child.pid);
  await sleep(1000);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ }
  try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* kilitli */ }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\nworkspace-i18n: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nworkspace-i18n: PASS · ${total}/${total} iddia · İngilizce çalışma alanı arayüzü`);
}
