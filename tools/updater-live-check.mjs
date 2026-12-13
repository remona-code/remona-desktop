#!/usr/bin/env node
// check:updater-live — güncelleyicinin GERÇEK akışı: manifesto → indirme → sha256.
//
// Yerel HTTPSiz test manifestosu (REMONA_UPDATE_URL) sunulur; updater IPC'si
// gerçek ağdan indirir, boyut/sha256 doğrular ve `ready` durumuna geçer.
// Kurulum denenmez (paketli değil; reddin nazik olduğu ayrıca doğrulanır).
//
// Kullanım: node tools/updater-live-check.mjs [--quiet]
'use strict';

import crypto from 'node:crypto';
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
const KEEP = process.argv.includes('--keep');
const PORT = 9512;
const HTTP_PORT = 9513;
const NEXT = '9.9.9';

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
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}

const payload = crypto.randomBytes(8192);
const sha = crypto.createHash('sha256').update(payload).digest('hex');
let hits = { manifest: 0, file: 0 };
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/latest')) {
    hits.manifest += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      ok: true, version: NEXT, sha256: sha, size: payload.length,
      url: `http://127.0.0.1:${HTTP_PORT}/reMona-Setup-${NEXT}.exe`,
      notes: 'canlı güncelleme testi', mandatory: false,
    }));
    return;
  }
  if (req.url.startsWith(`/reMona-Setup-${NEXT}.exe`)) {
    hits.file += 1;
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(payload.length) });
    res.end(payload);
    return;
  }
  res.writeHead(404).end();
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(HTTP_PORT, '127.0.0.1', resolve); });

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-updater-'));
const env = {
  ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
  REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'tr',
  REMONA_UPDATE_URL: `http://127.0.0.1:${HTTP_PORT}/latest`,
};
delete env.ELECTRON_RUN_AS_NODE;
// Sihirbaz kapanmış profil: güncelleme paneli önde görünsün.
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { onboarded: true, theme: 'dark', activeScreen: 'chat', workspace: '' },
  chats: [], projects: [],
}), 'utf8');
const child = spawn(ELECTRON, ['.', '--remote-debugging-port=' + PORT], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });

try {
  console.log('updater-live · gerçek indirme');
  const page = await waitPage(120_000);
  ok('klasik pencere açıldı', !!page, stderr.slice(-300));
  await sleep(1200);

  const call = (fn) => cdp(['eval', `(async () => JSON.stringify(await window.remona.${fn}()))()`]).out;
  const stateOf = () => {
    const raw = call('updaterState');
    try { return JSON.parse(raw); } catch { return {}; }
  };

  // NOT: updaterCheck promise'ini CDP ile AWAIT etmek, parent süreçteki test
  // HTTP sunucusunu spawnSync boyunca kilitler → fetch zaman aşımına düşer.
  // Bu yüzden tetikle, sonra state'i ayrı çağrılarla yokla.
  // Önce ÜRÜN UI: Ayarlar → Güncelleme → denetle → indir.
  cdp(['eval', "(() => { const b=document.querySelector('#btnSettings'); if(b) b.click(); return 'ok'; })()"]);
  await sleep(700);
  cdp(['eval', "(() => { const b=document.querySelector('.set-item[data-spanel=guncelleme]'); if(b) b.click(); return 'ok'; })()"]);
  await sleep(600);
  const panelText = cdp(['eval', "String((document.querySelector('#updStatus')||{}).innerText||'')"]).out;
  ok('güncelleme paneli açıldı', /Güncelleme|kurulu/i.test(panelText + ' ' + cdp(['eval', "document.body.innerText"]).out), panelText.slice(0, 120));
  cdp(['eval', "(() => { const b=document.querySelector('#btnUpdCheck'); if(b) b.click(); return 'ok'; })()"]);
  let checked = {};
  const checkEnd = Date.now() + 20_000;
  while (Date.now() < checkEnd) {
    checked = stateOf();
    const st = cdp(['eval', "String((document.querySelector('#updStatus')||{}).innerText||'')"]).out;
    if ((checked.updateAvailable === true && /9\.9\.9/.test(st)) || checked.error) break;
    await sleep(500);
  }
  const checkRaw = JSON.stringify(checked);
  ok('manifesto alındı', hits.manifest >= 1, JSON.stringify({ hits: hits.manifest, checked }));
  ok('yeni sürüm görüldü', checked.updateAvailable === true && String((checked.latest || {}).version) === NEXT, checkRaw.slice(0, 240));
  const uiAvail = cdp(['eval', "String((document.querySelector('#updStatus')||{}).innerText||'')"]).out;
  ok('UI yeni sürümü ve İndir düğmesini gösterdi', /9\.9\.9/.test(uiAvail) && /İndir/.test(uiAvail), uiAvail.slice(0, 200));
  const dlBtn = cdp(['eval', "String(!!document.querySelector('[data-upd=\"download\"]'))"]).out;
  ok('UI İndir düğmesi bağlı', dlBtn === 'true', dlBtn);

  cdp(['eval', "(() => { const b=document.querySelector('[data-upd=\"download\"]'); if(b) b.click(); return 'ok'; })()"]);
  let ready = {};
  const end = Date.now() + 30_000;
  while (Date.now() < end) {
    ready = stateOf();
    const st = cdp(['eval', "String((document.querySelector('#updStatus')||{}).innerText||'')"]).out;
    if ((ready.status === 'ready' && /doğrulandı|Kur ve yeniden başlat/.test(st)) || ready.status === 'error') break;
    await sleep(700);
  }
  ok('indirme tamamlandı', ready.status === 'ready', JSON.stringify({ status: ready.status, error: ready.error, progress: ready.progress }));
  ok('sha/boyut doğrulandı (readyFile)', String(ready.readyFile || '').endsWith(`reMona-Setup-${NEXT}.exe`), String(ready.readyFile));
  ok('indirme sayacı', hits.file === 1, String(hits.file));
  const uiReady = cdp(['eval', "String((document.querySelector('#updStatus')||{}).innerText||'')"]).out;
  ok('UI indirildi + Kur düğmesi', /doğrulandı/.test(uiReady) && /Kur ve yeniden başlat/.test(uiReady), uiReady.slice(0, 200));
  const installBtn = cdp(['eval', "String(!!document.querySelector('[data-upd=\"install\"]'))"]).out;
  ok('UI Kur düğmesi bağlı', installBtn === 'true', installBtn);
  const uiShot = path.join('artifacts', 'updater-ui.png');
  cdp(['shot', uiShot]);
  ok('güncelleme UI ekran görüntüsü', fs.existsSync(path.join(ROOT, uiShot)));

  const file = path.join(userData, 'remona-desktop', 'updates', `reMona-Setup-${NEXT}.exe`);
  ok('dosya diskte', fs.existsSync(file), file);
  if (fs.existsSync(file)) {
    const disk = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    ok('disk sha256 manifestoyla aynı', disk === sha, disk.slice(0, 16) + '…');
  }

  const installRaw = call('updaterInstall');
  let install = {};
  try { install = JSON.parse(installRaw); } catch { install = {}; }
  ok('paketsiz kurulum nazikçe reddedildi', install.ok === false && /paketlen/i.test(String(install.error || '')), installRaw.slice(0, 160));
  ok('red sonrası durum bozulmadı', stateOf().status === 'ready', JSON.stringify(stateOf().status));
} finally {
  killTree(child.pid);
  try { server.close(); } catch { /* yok */ }
  await sleep(1000);
  if (!KEEP) { try { fs.rmSync(userData, { recursive: true, force: true }); } catch { /* kilitli */ } }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\nupdater-live: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\nupdater-live: PASS · ${total}/${total} iddia · manifest → indirme → sha256 → ready`);
}
