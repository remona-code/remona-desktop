#!/usr/bin/env node
// check:packaged-update — PAKETLİ uygulamada kurulum devri + yeniden başlama.
//
// Gerçek `dist/win-unpacked/reMona.exe` izole profille açılır; yerel manifest
// sahte bir NSIS kurulumu sunar. Sahte kurulum işaret dosyası yazar ve paketli
// uygulamayı yeniden başlatır. Böylece "indir → kur → çık → yeniden aç"
// zinciri gerçek paket üzerinde sınanır (uygulama dosyaları değişmez).
//
// Kullanım: node tools/packaged-update-check.mjs [--quiet] [--keep]
'use strict';

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');
const KEEP = process.argv.includes('--keep');
const PORT = 9519;
const HTTP_PORT = 9520;
const NEXT = '9.9.9';
const APP = path.join(ROOT, 'dist', 'win-unpacked', 'reMona.exe');
const MAKENSIS = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', 'nsis', 'nsis-3.0.4.1', 'Bin', 'makensis.exe');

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
async function pageList() {
  try { return await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { return []; }
}
async function waitPage(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const list = await pageList();
    const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
    if (page) return page;
    await sleep(700);
  }
  return null;
}
function killTree(pid) {
  try { spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* yok */ }
}

function killPort(port) {
  try {
    const out = spawnSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", windowsHide: true }).stdout || "";
    const pids = new Set();
    for (const line of out.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      // Yalnız DİNLEYEN yerel soket: istemci bağlantısının PID'i (gate'in kendisi) öldürülmesin.
      if (!parts[1] || !parts[1].endsWith(":" + port)) continue;
      if (String(parts[3] || "").toUpperCase() !== "LISTENING") continue;
      const pid = Number(parts[parts.length - 1]);
      if (Number.isInteger(pid) && pid > 0) pids.add(pid);
    }
    for (const pid of pids) killTree(pid);
  } catch { /* yok */ }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-pkg-upd-'));
const marker = path.join(tmp, 'installed.marker');
const setup = path.join(tmp, 'fake-update.exe');
const userData = path.join(tmp, 'userdata');
const storeDir = path.join(userData, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
const now = Date.now();
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  config: { onboarded: true, theme: 'dark', activeScreen: 'chat', workspace: '' },
  chats: [], projects: [],
}), 'utf8');

// ── sahte NSIS kurulumu: işaret yaz + paketli uygulamayı yeniden başlat ──
const script = path.join(tmp, 'fake.nsi');
const nsi = [
  'Unicode true',
  `OutFile "${setup}"`,
  'InstallDir "$TEMP\\remona-fake-update"',
  'RequestExecutionLevel user',
  'SilentInstall silent',
  'Section',
  '  Sleep 3500',
  `  FileOpen $0 "${marker}" w`,
  '  FileWrite $0 "installed"',
  '  FileClose $0',
  `  Exec '"${APP}" --remote-debugging-port=${PORT}'`,
  'SectionEnd',
].join('\r\n');
fs.writeFileSync(script, nsi, 'utf8');
ok('NSIS derleyici var', fs.existsSync(MAKENSIS), MAKENSIS);
if (!fs.existsSync(MAKENSIS)) throw new Error('makensis yok');
const mk = spawnSync(MAKENSIS, ['/V2', script], { cwd: tmp, encoding: 'utf8', timeout: 120000 });
ok('sahte kurulum derlendi', mk.status === 0 && fs.existsSync(setup), String(mk.stderr || mk.stdout).slice(-300));

const payload = fs.readFileSync(setup);
const sha = crypto.createHash('sha256').update(payload).digest('hex');
let hits = { manifest: 0, file: 0 };
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/latest')) {
    hits.manifest += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      ok: true, version: NEXT, sha256: sha, size: payload.length,
      url: `http://127.0.0.1:${HTTP_PORT}/update-test.exe`,
      notes: 'paketli güncelleme testi', mandatory: false,
    }));
    return;
  }
  if (req.url.startsWith('/update-test.exe')) {
    hits.file += 1;
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(payload.length) });
    res.end(payload);
    return;
  }
  res.writeHead(404).end();
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(HTTP_PORT, '127.0.0.1', resolve); });

const env = {
  ...process.env, REMONA_USER_DATA: userData, REMONA_NO_UPDATE_CHECK: '1',
  REMONA_UI_SURFACE: 'classic', REMONA_UI_LANG: 'tr',
  REMONA_UPDATE_URL: `http://127.0.0.1:${HTTP_PORT}/latest`,
};
delete env.ELECTRON_RUN_AS_NODE;
let child = spawn(APP, [`--remote-debugging-port=${PORT}`], { cwd: path.dirname(APP), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-3000); });

try {
  console.log('packaged-update · paketli kur → çık → yeniden aç');
  ok('paketli uygulama var', fs.existsSync(APP), APP);
  const page = await waitPage(120_000);
  ok('paketli pencere açıldı', !!page, stderr.slice(-300));
  await sleep(1500);
  const stateRaw = cdp(['eval', `(async () => JSON.stringify(await window.remona.updaterState()))()`]).out;
  let st = {}; try { st = JSON.parse(stateRaw); } catch { st = {}; }
  ok('paketli mod etkin', st.packaged === true, stateRaw.slice(0, 160));

  cdp(['eval', "(window.remona.updaterCheck(), 'started')"]);
  const checkEnd = Date.now() + 20_000;
  while (Date.now() < checkEnd) {
    st = JSON.parse(cdp(['eval', `(async () => JSON.stringify(await window.remona.updaterState()))()`]).out || '{}');
    if (st.updateAvailable || st.error) break;
    await sleep(500);
  }
  ok('yeni sürüm bulundu', st.updateAvailable === true, JSON.stringify(st.latest || {}).slice(0, 180));

  cdp(['eval', "(window.remona.updaterDownload(), 'started')"]);
  const dlEnd = Date.now() + 30_000;
  while (Date.now() < dlEnd) {
    st = JSON.parse(cdp(['eval', `(async () => JSON.stringify(await window.remona.updaterState()))()`]).out || '{}');
    if (st.status === 'ready' || st.status === 'error') break;
    await sleep(600);
  }
  ok('indirme hazır', st.status === 'ready', JSON.stringify({ status: st.status, error: st.error }));

  // Kurulum: yanıt hızlı döner, 600 ms sonra uygulama kapanır.
  const installRaw = cdp(['eval', `(async () => JSON.stringify(await window.remona.updaterInstall()))()`]).out;
  let install = {}; try { install = JSON.parse(installRaw); } catch { install = {}; }
  ok('kurulum kabul edildi', install.ok === true, installRaw.slice(0, 160));

  const markerEnd = Date.now() + 25_000;
  while (Date.now() < markerEnd && !fs.existsSync(marker)) await sleep(500);
  ok('sahte NSIS kurulumu çalıştı', fs.existsSync(marker), marker);

  // Yeniden başlayan paketli pencere
  let reopened = null;
  const openEnd = Date.now() + 35_000;
  while (Date.now() < openEnd) {
    reopened = await waitPage(1000);
    if (reopened) break;
    await sleep(700);
  }
  ok('uygulama yeniden açıldı', !!reopened, reopened ? reopened.url : 'yok');
  if (reopened) {
    await sleep(1200);
    const body = cdp(['eval', 'document.body ? document.body.innerText.slice(0, 120) : ""']).out;
    ok('yeniden açılan pencere yüklendi', body.length > 0, body);
    cdp(['shot', path.join('artifacts', 'packaged-update.png')]);
    ok('paketli güncelleme ekran görüntüsü', fs.existsSync(path.join(ROOT, 'artifacts', 'packaged-update.png')));
  }
} finally {
  // Hem ilk hem yeniden açılan süreçleri kapat.
  killTree(child.pid);
  killPort(PORT);
  try { server.close(); } catch { /* yok */ }
  await sleep(1000);
  if (!KEEP) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kilitli */ } }
}

const total = passes.length + fails.length;
setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
if (fails.length) {
  console.log(`\npackaged-update: FAIL · ${passes.length}/${total} iddia geçti, ${fails.length} kırmızı`);
  for (const f of fails) console.log(`  ✗ ${f.label}${f.detail ? ' — ' + String(f.detail).slice(0, 200) : ''}`);
  process.exitCode = 1;
} else {
  console.log(`\npackaged-update: PASS · ${total}/${total} iddia · indir → kur → çık → yeniden aç`);
}
