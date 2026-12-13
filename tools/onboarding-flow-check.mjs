#!/usr/bin/env node
// check:onboarding-flow — reMona klasik ilk kurulum sihirbazı uçtan uca.
//
// Neden kapı: sihirbaz üç sayfa, tema ve "Daha sonra" akışı; bitince
// onboarded kalıcı olmalı ve yeniden açılışta bir daha görünmemeli. Kapı
// gerçek pencerede sayfaları geçer, store'u ve ikinci açılışı doğrular.
//
// Kullanım: node tools/onboarding-flow-check.mjs [--quiet] [--keep]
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
const KEEP = process.argv.includes('--keep');
const PORT = 9509;

const fails = [];
const passes = [];
function ok(label, cond, detail) {
  if (cond) passes.push(label);
  else fails.push({ label, detail: detail === undefined ? '' : String(detail) });
  if (!quiet) console.log(`  ${cond ? '✓' : '✗'} ${label}${!cond && detail !== undefined ? ' — ' + String(detail).slice(0, 220) : ''}`);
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
async function waitEval(expr, timeoutMs) {
  const end = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < end) {
    const r = cdp(['eval', expr]);
    if (r.status === 0) { last = r.out; if (last === 'true' || last === 'ok') return last; }
    await sleep(700);
  }
  return last;
}
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-onboard-'));
const env = {
  ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
  REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'tr',
};
delete env.ELECTRON_RUN_AS_NODE;
function launch() {
  const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });
  return { child, stderr: () => stderr };
}

let app = launch();
try {
  console.log('onboarding-flow · ilk açılış');
  const page = await waitPage(120_000);
  ok('klasik pencere açıldı', !!page, app.stderr().slice(-300));
  ok('sihirbaz göründü', await waitEval("String(!document.querySelector('#modalOnboard').classList.contains('hidden'))", 90_000) === 'true');

  const focusInside = () => cdp(['eval', "String(!!(document.activeElement && document.querySelector('#modalOnboard').contains(document.activeElement)))"]).out === 'true';
  await sleep(400);
  ok('odak sihirbazın içinde başladı', focusInside(), cdp(['eval', 'String(document.activeElement && document.activeElement.innerText)']).out.slice(0, 60));
  cdp(['key', 'Tab']);
  await sleep(200);
  ok('Tab odağı sihirbazda tutuyor', focusInside(), cdp(['eval', 'String(document.activeElement && document.activeElement.innerText)']).out.slice(0, 60));
  cdp(['key', 'shift+Tab']);
  await sleep(200);
  ok('Shift+Tab sihirbazda kalıyor', focusInside(), cdp(['eval', 'String(document.activeElement && document.activeElement.tagName)']).out);
  cdp(['key', 'Escape']);
  await sleep(250);
  ok('Esc sihirbazı kapatmıyor', cdp(['eval', "String(!document.querySelector('#modalOnboard').classList.contains('hidden'))"]).out === 'true');
  let body = cdp(['eval', 'document.body.innerText']).out.replace(/\s+/g, ' ');
  ok('Türkçe karşılama başlığı', /reMona'ya hoş geldiniz/i.test(body), body.slice(0, 160));
  ok('birinci sayfa: iş sorusu', /Ne iş yapıyorsunuz/i.test(body), body.slice(0, 200));
  ok('ipucu "iş" (tema değil)', /(^|\s)iş(\s|$)/i.test(cdp(['eval', "document.querySelector('#obHint').innerText"]).out), cdp(['eval', "document.querySelector('#obHint').innerText"]).out);

  cdp(['eval', "(() => { const b=document.querySelector('.ob-job[data-objob=\"software\"]'); if(b) b.click(); const n=document.querySelector('#obNext'); if(n) n.click(); return 'ok'; })()"]);
  await sleep(800);
  body = cdp(['eval', 'document.body.innerText']).out.replace(/\s+/g, ' ');
  ok('ikinci sayfa: arayüz modu + tema', /Arayüz modu/i.test(body) && /Koyu tema/.test(body), body.slice(0, 200));
  ok('ipucu "tema"', /tema/i.test(cdp(['eval', "document.querySelector('#obHint').innerText"]).out), cdp(['eval', "document.querySelector('#obHint').innerText"]).out);

  cdp(['eval', "(() => { const b=document.querySelector('.ob-theme[data-obtheme=\"dark\"]'); if(b) b.click(); const n=document.querySelector('#obNext'); if(n) n.click(); return 'ok'; })()"]);
  await sleep(800);
  body = cdp(['eval', 'document.body.innerText']).out.replace(/\s+/g, ' ');
  ok('üçüncü sayfa: çalışma alanı + bağlantı', /Coder çalışma alanı/i.test(body) && /Daha sonra/.test(body), body.slice(0, 200));
  const theme = cdp(['eval', "String(document.documentElement.dataset.theme || document.body.dataset.theme || '')"]).out;
  ok('koyu tema uygulandı', /dark/i.test(theme), theme);
  const shot1 = path.join('artifacts', 'remona-onboarding.png');
  cdp(['shot', shot1]);
  ok('karşılama ekran görüntüsü', fs.existsSync(path.join(ROOT, shot1)));

  // "Daha sonra" sihirbazı bitirir (eski hata: sayfada kalıyordu).
  cdp(['eval', "(() => { const b=document.querySelector('#obSkipProviders'); if(b) b.click(); return 'ok'; })()"]);
  await sleep(1200);
  ok('Daha sonra sihirbazı kapattı', cdp(['eval', "String(document.querySelector('#modalOnboard').classList.contains('hidden'))"]).out === 'true');
  body = cdp(['eval', 'document.body.innerText']).out.replace(/\s+/g, ' ');
  ok('ana arayüz açıldı', /Yeni sohbet|Yeni coder görevi/i.test(body), body.slice(0, 180));
  const composer = cdp(['eval', "(() => { const i=document.querySelector('#input'); return i && i.offsetParent !== null ? 'true' : 'false'; })()"]).out;
  ok('besteci açıldı ve odaklanabilir', composer === 'true', composer);
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(userData, 'remona-desktop', 'store.json'), 'utf8')); } catch { saved = {}; }
  ok('onboarded kalıcı yazıldı', (saved.config || {}).onboarded === true, JSON.stringify((saved.config || {}).onboarded));
  ok('tema kalıcı yazıldı', String((saved.config || {}).theme || '') === 'dark', String((saved.config || {}).theme));
  // Örnek görev çipi besteciyi doldurur (ilk görev akışı).
  const sampleInfo = cdp(['eval', `(() => { const c=document.querySelector('#emptyState .chip.sample'); if(!c) return ''; return JSON.stringify({ text: c.dataset.text || '', mode: c.dataset.mode || '' }); })()`]).out;
  let sample = {}; try { sample = JSON.parse(sampleInfo); } catch { sample = {}; }
  ok('örnek görev çipi var', !!sample.text, sampleInfo);
  cdp(['eval', `(() => { const c=document.querySelector('#emptyState .chip.sample'); if(c) c.click(); return 'ok'; })()`]);
  await sleep(500);
  const inputVal = cdp(['eval', `(() => { const i=document.querySelector('#input'); return i ? String(i.value || '') : ''; })()`]).out;
  ok('örnek görev besteciye yazıldı', !!sample.text && inputVal.length > 0, inputVal.slice(0, 80));
  const shot2 = path.join('artifacts', 'remona-first-chat.png');
  cdp(['shot', shot2]);
  ok('ana arayüz ekran görüntüsü', fs.existsSync(path.join(ROOT, shot2)));

  // İkinci açılış: sihirbaz bir daha görünmez.
  killTree(app.child.pid);
  await sleep(1500);
  app = launch();
  console.log('onboarding-flow · ikinci açılış');
  const page2 = await waitPage(90_000);
  ok('ikinci pencere açıldı', !!page2, app.stderr().slice(-300));
  await sleep(1500);
  body = cdp(['eval', 'document.body.innerText']).out.replace(/\s+/g, ' ');
  ok('ikinci açılışta sihirbaz YOK', cdp(['eval', "String(document.querySelector('#modalOnboard').classList.contains('hidden'))"]).out === 'true', body.slice(0, 160));
  ok('ikinci açılışta sohbet ekranı', /Yeni sohbet|Yeni coder görevi/i.test(body), body.slice(0, 160));
} finally {
  killTree(app.child.pid);
  await sleep(1200);
  if (!KEEP) { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ } }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\nonboarding-flow: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nonboarding-flow: PASS · ${total}/${total} iddia · 3 sayfa + tema + Daha sonra + kalıcılık`);
}
