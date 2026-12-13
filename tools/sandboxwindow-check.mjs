#!/usr/bin/env node
// sandboxwindow-check — ana pencere kum havuzu + yüzey başına preload kapısı.
//
// Kabul kapısı. Neyi ölçer:
//   1. ÜRETİM TAZELİĞİ: preload.js, shared/remona-api.js'ten üretilen
//      gömülü tabloyla BİREBİR aynı (bayat kopya yok).
//   2. KUM HAVUZU: ana pencere `sandbox:true`, `contextIsolation:true`,
//      `nodeIntegration:false`; preload yalnız `electron` çekirdeğini ister
//      (yerel require yok — sandbox'ta çalışmaz).
//   3. YÜZEY AYRIMI: yalnız ana pencerede preload vardır; PDF ve tasarım
//      önizleme pencereleri kendi preload'unu GETİRMEZ (sıfır kanal).
//   4. KONUK KAPISI: `will-attach-webview` preload'u siler, sandbox'ı zorlar,
//      http(s)/about dışını ve kalıp dışı partition'ı reddeder.
//   5. ÇALIŞMA ZAMANI: gerçek Electron'da sandbox'lı pencere preload'u yükler,
//      `window.remona` beklenen yöntem sayısıyla açılır; renderer'da Node yok.
//      Ayrıca REMONA_TEST_PICK_DIRS kancası YALNIZ açıkça verilince görünür.
//
// Kullanım: node tools/sandboxwindow-check.mjs   (çıkış: PASS/FAIL)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, stripRunAsNode } from './tmp.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');
const read = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra: String(extra || '') });

// ── 1) üretim tazeliği + preload çekirdek yüzeyi ───────────────────────────
{
  const gen = spawnSync(process.execPath, [path.join(appDir, 'tools', 'build-preload.mjs'), '--check'], {
    cwd: appDir, encoding: 'utf8', timeout: 30000,
  });
  check('preload.js shared/remona-api.js ile birebir (bayat değil)',
    gen.status === 0, `${(gen.stdout || '').trim()} ${(gen.stderr || '').trim()}`.trim());

  const pre = read('preload.js');
  const requires = [...pre.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  check('preload yalnız `electron` çekirdeğini ister (sandbox uyumlu)',
    requires.length > 0 && requires.every((m) => m === 'electron'), requires.join(',') || 'require yok');
  check('preload yerel dosya istemez (sandbox\'ta require yolu kapalı)',
    !requires.some((m) => m.startsWith('.') || m.startsWith('/')), requires.join(','));
  check('preload tehlikeli çekirdekleri istemez',
    !requires.some((m) => ['fs', 'path', 'os', 'child_process', 'net', 'http', 'https', 'vm', 'worker_threads'].includes(m)),
    requires.join(','));
  check('preload process.binding/mainModule kullanmaz',
    !/process\.(binding|mainModule|dlopen)\s*\(/.test(pre));
  check('preload yalnız `remona` yüzeyini koşulsuz açar',
    (pre.match(/exposeInMainWorld\(\s*['"]remona['"]/g) || []).length === 1
    && (pre.match(/exposeInMainWorld\(/g) || []).length === 3,
    `${(pre.match(/exposeInMainWorld\(/g) || []).length} expose çağrısı`);
  check('preload dil ipucu ve test kancası koşullu',
    /if\s*\(langHint\)\s*contextBridge\.exposeInMainWorld\(\s*['"]__remonaLangHint['"]/.test(pre)
    && /if\s*\(process\.env\.REMONA_TEST_PICK_DIRS\)\s*\{/.test(pre));

  // KÖPRÜ KAPSAMI: renderer'ın çağırdığı her `window.remona.X` tabloda olmalı.
  // Ölçüldü: `fsIsDirectory` yalnız app.js'te vardı; kanal main.js'te kayıtlıydı
  // ama TABLODA yoktu → preload köprüyü üretmedi → "klasör bulunamadı" rozeti
  // hiç çizilmedi. Sessiz arıza: ne hata ne kırmızı kapı.
  {
    const apiSrc = read(path.join('shared', 'remona-api.js'));
    const tableNames = new Set([...apiSrc.matchAll(/^\s{2}([A-Za-z0-9_]+):\s*\{/gm)].map((m) => m[1]));
    const rd = path.join(appDir, 'renderer');
    const used = new Set();
    for (const f of fs.readdirSync(rd).filter((x) => x.endsWith('.js'))) {
      const s = fs.readFileSync(path.join(rd, f), 'utf8');
      for (const m of s.matchAll(/window\.remona\.([A-Za-z0-9_]+)/g)) used.add(m[1]);
    }
    const missingBridges = [...used].filter((n) => !tableNames.has(n));
    check('renderer’ın çağırdığı her köprü shared/remona-api.js tablosunda',
      missingBridges.length === 0, missingBridges.join(','));

    // Ters yön: tablodaki her kanalın ana süreçte bir işleyicisi olmalı
    // (yazım hatası = sessizce yanıtsız köprü).
    const mainSrc2 = read('main.js');
    const handlerChannels = new Set([...mainSrc2.matchAll(/ipcMain\.(?:handle|on)\(\s*'([^']+)'/g)].map((m) => m[1]));
    const orphan = [...tableNames]
      .map((name) => ({ name, ch: (new RegExp('^\\s{2}' + name + ':\\s*\\{\\s*channel:\\s*\'([^\']+)\'').exec(apiSrc) || [])[1] || '' }))
      .filter((x) => x.ch && !handlerChannels.has(x.ch));
    check('tablodaki her kanalın ana süreç işleyicisi var',
      orphan.length === 0, orphan.map((x) => x.name + '→' + x.ch).join(','));
  }
}

// ── 2) ana pencere webPreferences ──────────────────────────────────────────
const mainSrc = read('main.js');
const designSrc = read(path.join('providers', 'design-preview.js'));

function block(src, startRe, endRe) {
  const s = src.search(startRe);
  if (s < 0) return '';
  const rest = src.slice(s);
  const e = rest.search(endRe);
  return e < 0 ? rest : rest.slice(0, e);
}

{
  const win = block(mainSrc, /function createMainWindow\(\) \{/, /mainWindow\.loadFile\(/);
  check('ana pencere: createMainWindow bloğu bulundu', win.length > 0);
  check('ana pencere: sandbox AÇIK', /sandbox:\s*true/.test(win));
  check('ana pencere: contextIsolation AÇIK', /contextIsolation:\s*true/.test(win));
  check('ana pencere: nodeIntegration KAPALI', /nodeIntegration:\s*false/.test(win));
  check('ana pencere: webviewTag AÇIK (panel için)', /webviewTag:\s*true/.test(win));
  // Tek onaylı preload: preload.js.
  check('ana pencere: preload yolu tek ve doğru',
    /preload:\s*path\.join\(__dirname,\s*['"]preload\.js['"]\)/.test(win),
    (win.match(/preload:[^\n]*/) || ['yok'])[0]);
  check('ana pencere: additionalArguments sır/rol taşımaz',
    !/additionalArguments:\s*\[[^\]]*(token|secret|key|role|password)/i.test(win)
    && /additionalArguments:\s*\[\s*['"]--remona-os='\s*\+\s*process\.platform\s*\]/.test(win),
    (win.match(/additionalArguments:[^\n]*/) || ['yok'])[0]);
}

// main.js içinde TEK preload bağlanır: yardımcı pencereler sıfır kanal.
{
  const preloadRefs = [...mainSrc.matchAll(/preload:\s*path\.join/g)].length;
  check('main.js: yalnız ANA pencerede preload var', preloadRefs === 1, preloadRefs + ' referans');
  const pdf = block(mainSrc, /pdfWin = new BrowserWindow\(\{/, /pdfWin\.loadURL\(/);
  check('PDF penceresi: sandbox/contextIsolation açık, node kapalı',
    /sandbox:\s*true/.test(pdf) && /contextIsolation:\s*true/.test(pdf) && /nodeIntegration:\s*false/.test(pdf));
  check('PDF penceresi: preload YOK (sıfır kanal)', !/\bpreload\s*:/.test(pdf));
  const dw = block(designSrc, /win = new BrowserWindow\(\{/, /try \{ win\.setContentSize/);
  check('tasarım önizleme: sandbox/contextIsolation açık, node kapalı',
    /sandbox:\s*true/.test(dw) && /contextIsolation:\s*true/.test(dw) && /nodeIntegration:\s*false/.test(dw));
  check('tasarım önizleme: preload YOK (sıfır kanal)', dw.length > 0 && !/\bpreload\s*:/.test(dw));
  check('hiçbir pencerede `sandbox: false` yok',
    !/sandbox:\s*false/.test(mainSrc) && !/sandbox:\s*false/.test(designSrc));
}

// ── 3) konuk <webview> kapısı ──────────────────────────────────────────────
{
  const wv = block(mainSrc, /'will-attach-webview'/, /'did-attach-webview'/);
  check('webview kapısı: preload silinir', /delete webPreferences\.preload/.test(wv) || /delete webPreferences\[['"]preload['"]\]/.test(wv));
  check('webview kapısı: sandbox zorlanır', /webPreferences\.sandbox\s*=\s*true/.test(wv));
  check('webview kapısı: contextIsolation + nodeIntegration zorlanır',
    /webPreferences\.contextIsolation\s*=\s*true/.test(wv) && /webPreferences\.nodeIntegration\s*=\s*false/.test(wv));
  check('webview kapısı: file:/data: reddedilir', /\^\(https\?\|about\)/.test(wv) && /event\.preventDefault\(\)/.test(wv));
  check('webview kapısı: partition kalıbı doğrulanır', /security\.browserPartitionOk\(part\)/.test(wv));
  check('ana pencere hardenWebContents ile sertleştirilir', /hardenWebContents\(mainWindow\.webContents\)/.test(mainSrc));
}

// ── 4) yüzey sayısı: tablo ile preload aynı, aşırı büyüme yok ──────────────
const api = require(path.join(appDir, 'shared', 'remona-api.js'));
const expectedMethods = Object.keys(api.methods).length;
const expectedEvents = Object.keys(api.events).length;
{
  // Tavan 159. Tarihçe (her yükseltme ADIYLA kayıtlı olmalı):
  //   151 → ZCode Ayarlar → Subagents eşi TEK `subagentsAdmin` yöntemiyle (+1).
  //   155 → Faz 1-A kullanıcı kural katmanı `modelRulesGet/Set/Reload` (+3) ve
  //         Faz 4 MCP Apps yüzeyi `mcpApp` (+1).
  //   156 → kayıtsız artış (Codex parite fazları; tavan o turda güncellenmedi).
  //   157 → `workspaceFiles` (Ekle paletinin DOSYALAR kaynağı): app.js bu adı
  //         çağırıyordu ama yüzeyde yoktu — paletin dosya bölümü sessizce boş
  //         kalıyordu. Yeni özellik DEĞİL, var olan çağrının yüzeyi.
  //   158 → D4a Çalışma tezgâhı `treeList` (`tree:list`): sağ panelin dosya
  //         ağacı için SALT-OKUR dizin listesi; aynı kanal yazma yapmaz.
  //   159 → D4b Görevler paneli `teamState` (`team:state`): takım panosunun
  //         SALT-OKUR görünümü (`providers/team-board.js`), yazma model araçlarında.
  //   161 → D2 görüntü köprüsü ayar yüzeyi: `visionBridgeInfo` + `visionBridgeSet`
  //         (`vision:info`/`vision:set`). İkisi de yalnız yerel depodaki
  //         `config.visionBridge` alanını okur/yazar; API anahtarı taşımaz.
  // Kural: yeni özellik ayrı metotlar yerine tek kanal + `action` kullanmalı;
  // tavan yükseltmesi bilinçli ve yorumlanmış olmalı. D4a/D4b istisnası bilinçli:
  // iki okuma farklı kapsamlara (dosya sistemi ↔ koordinasyon defteri) bakar ve
  // ikisi de yazma yetkisi taşımaz; tek kanala sıkıştırmak yetkiyi karıştırırdı.
  //   164 → köprü kapsamı onarımı: `fsIsDirectory` (`fs:is-directory`),
  //         `browserSavePdf` (`browser:savePdf`), `browserReveal`
  //         (`browser:reveal`). Üçü de main.js'te kayıtlıydı ama TABLODA
  //         yoktu; preload köprüyü üretmediği için ilgili arayüz sessizce
  //         ölüydü (klasör rozeti, PDF indir, klasörde göster).
  check('yüzey: yöntem sayısı plan tavanında (≤164)', expectedMethods <= 164, expectedMethods + ' yöntem');
  check('yüzey: olay sayısı makul (≤32)', expectedEvents <= 32, expectedEvents + ' olay');
}

// ── 5) çalışma zamanı: gerçek Electron, sandbox'lı preload ────────────────
function runtimeProbe({ testHook }) {
  const dir = mkdtemp('remona-sandbox-');
  const out = path.join(dir, 'probe.json');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: 'remona-sandbox-probe', version: '0.0.0', main: 'main.js',
  }, null, 2));
  fs.writeFileSync(path.join(dir, 'main.js'), `
'use strict';
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const OUT = process.env.REMONA_PROBE_OUT;
const PRELOAD = process.env.REMONA_PRELOAD;
let done = false;
function finish(obj) {
  if (done) return;
  done = true;
  try { fs.writeFileSync(OUT, JSON.stringify(obj)); } catch { /* kapı okurken görür */ }
  app.quit();
}
app.setPath('userData', path.join(__dirname, 'userData'));
app.whenReady().then(() => {
  const win = new BrowserWindow({
    show: false,
    width: 420,
    height: 320,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: ['--remona-os=probe'],
    },
  });
  win.webContents.once('did-finish-load', async () => {
    try {
      const r = await win.webContents.executeJavaScript(\`(() => ({
        remona: typeof window.remona,
        methods: window.remona ? Object.keys(window.remona).length : -1,
        storeLoad: window.remona ? typeof window.remona.storeLoad : 'yok',
        onBootUpdate: window.remona ? typeof window.remona.onBootUpdate : 'yok',
        os: document.documentElement.getAttribute('data-os'),
        testHook: typeof window.remonaTest,
        langHint: typeof window.__remonaLangHint,
        nodeRequire: typeof window.require,
        nodeProcess: typeof window.process,
        nodeModule: typeof window.module,
      }))()\`);
      finish(Object.assign({ ok: true }, r));
    } catch (e) {
      finish({ ok: false, error: String((e && e.message) || e) });
    }
  });
  win.loadURL('data:text/html;charset=utf-8,<html><body>sandbox-probe</body></html>');
  setTimeout(() => finish({ ok: false, error: 'zaman aşımı' }), 20000).unref();
});
`, 'utf8');

  const env = stripRunAsNode({ ...process.env, REMONA_PRELOAD: path.join(appDir, 'preload.js'), REMONA_PROBE_OUT: out });
  delete env.REMONA_UI_LANG;
  if (testHook) env.REMONA_TEST_PICK_DIRS = dir;
  else delete env.REMONA_TEST_PICK_DIRS;

  const run = spawnSync(electronPath, [dir], { cwd: appDir, env, encoding: 'utf8', timeout: 45000 });
  let data = null;
  try { data = JSON.parse(fs.readFileSync(out, 'utf8')); } catch { /* aşağıda raporlanır */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* kilitli kalsın */ }
  return { data, status: run.status, stderr: run.stderr, stdout: run.stdout };
}

{
  const probe = runtimeProbe({ testHook: false });
  const d = probe.data || {};
  check('çalışma: gerçek Electron sandbox penceresi açıldı', d.ok === true,
    d.error || `çıkış ${probe.status} ${String(probe.stderr || '').slice(-180)}`);
  check('çalışma: window.remona açıldı', d.remona === 'object', d.remona);
  check('çalışma: yüzeyin tamamı taşındı (yöntem + olay)', d.methods === expectedMethods + expectedEvents,
    `${d.methods} / beklenen ${expectedMethods + expectedEvents}`);
  check('çalışma: invoke yöntemi fonksiyon', d.storeLoad === 'function', d.storeLoad);
  check('çalışma: olay kaydı fonksiyon', d.onBootUpdate === 'function', d.onBootUpdate);
  check('çalışma: platform rozeti yazıldı', d.os === 'probe', d.os);
  check('çalışma: üretimde test kancası YOK', d.testHook === 'undefined', d.testHook);
  check('çalışma: renderer\'da require YOK', d.nodeRequire === 'undefined', d.nodeRequire);
  check('çalışma: renderer\'da process YOK', d.nodeProcess === 'undefined', d.nodeProcess);
  check('çalışma: renderer\'da module YOK', d.nodeModule === 'undefined', d.nodeModule);
}

{
  const probe = runtimeProbe({ testHook: true });
  const d = probe.data || {};
  check('çalışma: test kancası yalnız açıkça verilince açılır',
    d.ok === true && d.testHook === 'object', d.testHook || d.error);
}

// ── rapor ──────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
console.log(`— sandbox penceresi kapısı — ${results.length - failed.length}/${results.length} geçti`);
for (const r of results) {
  if (!r.pass) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + r.extra : ''));
}
if (failed.length) process.exit(1);
