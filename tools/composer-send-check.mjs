#!/usr/bin/env node
// check:composer-send — boş ekranda doğrudan yaz → Gönder.
//
// Kullanıcı ilk açılışta örnek çipe tıklamadan besteciye yazabilir. Taslak
// yokken gönderimin sessizce yutulmaması gerekir: bu kapı gerçek pencerede
// boş ekrandan mesaj gönderir ve sahte uçtan yanıt bekler.
//
// Kullanım: node tools/composer-send-check.mjs [--quiet]
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = require('electron');
const quiet = process.argv.includes('--quiet');
const PORT = 9522;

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

let hits = 0;
let auth = '';
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/v1/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-1', name: 'Mock 1' }] }));
    return;
  }
  if (req.url.startsWith('/v1/chat/completions')) {
    hits += 1;
    auth = String(req.headers.authorization || '');
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'dogrudan gonderim yaniti' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n');
      res.end('data: [DONE]\n\n');
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const base = `http://127.0.0.1:${server.address().port}`;

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-composer-send-'));
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { activeScreen: 'chat', theme: 'dark', workspace: '', onboarded: true, defaultModel: 'mock-1' },
  chats: [], projects: [],
}), 'utf8');
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: now,
  providers: [{
    id: 'p_mock', preset: 'custom', name: 'Yerel Test', baseUrl: base + '/v1',
    kind: 'openai', auth: 'bearer', keyHint: 'test', keyOptional: false,
    vision: false, agent: false, platform: false, oauth: null, hidden: false, enabled: true,
    apiKey: 'test-key', models: [{ id: 'mock-1', name: 'Mock 1' }], modelsFetchedAt: now,
    lastTest: null, createdAt: now, updatedAt: now,
  }, {
    id: 'p_platform', preset: 'remona-platform', name: 'reMona Platform (mağaza)',
    baseUrl: 'http://127.0.0.1:9/v1', kind: 'openai', auth: 'bearer',
    keyHint: '', keyOptional: false, vision: true, agent: false, platform: true,
    oauth: null, hidden: false, enabled: true, apiKey: '',
    models: [{ id: 'platform-model-1', name: 'Platform Model' }], modelsFetchedAt: 0,
    lastTest: null, createdAt: now, updatedAt: now,
  }],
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
  console.log('composer-send · boş ekrandan gönder');
  const page = await waitPage(120_000);
  ok('pencere açıldı', !!page, stderr.slice(-300));
  await sleep(1800);
  const empty = cdp(['eval', `String(!document.querySelector('#emptyState').hidden)`]).out;
  ok('boş durum görünür', empty === 'true', empty);
  const typed = cdp(['eval', `(() => { const i=document.querySelector('#input'); if(!i) return 'yok'; i.focus(); i.value='dogrudan ilk mesaj'; i.dispatchEvent(new Event('input',{bubbles:true})); return 'ok'; })()`]).out;
  ok('besteciye yazıldı', typed === 'ok', typed);
  cdp(['eval', `document.querySelector('#btnSend').click(); 1`]);
  let replied = 'false';
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    replied = cdp(['eval', `/dogrudan gonderim yaniti/.test((document.querySelector('#messages')||{}).textContent||'') ? 'true' : 'false'`]).out;
    if (replied === 'true') break;
    await sleep(500);
  }
  ok('yanıt arayüzde göründü', replied === 'true', String(cdp(['eval', `(() => { const e=document.querySelector('#messages'); return e ? e.innerText.slice(0,240) : 'yok'; })()`]).out));
  ok('uç isteği aldı', hits >= 1, String(hits));
  ok('anahtar uca ulaştı', /Bearer test-key/.test(auth), auth);
  // İkinci yol: boş ekran/dayeni taslakta Enter ile gönder.
  cdp(['eval', `document.querySelector('#btnNewChat').click(); 1`]);
  await sleep(500);
  cdp(['eval', `(() => { const i=document.querySelector('#input'); i.focus(); i.value='enter ile gonder'; i.dispatchEvent(new Event('input',{bubbles:true})); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return 'ok'; })()`]);
  let enterReplied = 'false';
  const enterEnd = Date.now() + 20_000;
  while (Date.now() < enterEnd) {
    enterReplied = cdp(['eval', `/dogrudan gonderim yaniti/.test((document.querySelector('#messages')||{}).textContent||'') ? 'true' : 'false'`]).out;
    if (enterReplied === 'true') break;
    await sleep(500);
  }
  ok('Enter ile gönderim yanıtlandı', enterReplied === 'true', enterReplied);
  ok('ikinci istek uca ulaştı', hits >= 2, String(hits));
  cdp(['shot', path.join('artifacts', 'composer-direct-send.png')]);
  ok('ekran görüntüsü', fs.existsSync(path.join(ROOT, 'artifacts', 'composer-direct-send.png')));
} finally {
  killTree(child.pid);
  try { server.close(); } catch { /* yok */ }
  await sleep(800);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\ncomposer-send: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\ncomposer-send: PASS · ${total}/${total} iddia · boş ekran → ilk mesaj`);
}
