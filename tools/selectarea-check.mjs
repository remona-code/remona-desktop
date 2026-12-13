#!/usr/bin/env node
// selectarea-check — SEÇİM ve SAĞ TIK sözleşmesinin kapısı.
//
// İki yüzü vardır:
//
//   1) STATİK (hızlı, Electron'suz): sözleşmenin kendisi.
//      • selection.js AREAS ↔ styles.css "/* alan: <id> */" kuralları BİREBİR
//        aynı seçicileri taşımalı; ayrışırsa iki taraf birbirini tanımlamaz.
//      • Her alanın menüsü KENDİSİNE ait olmalı: iki alanın eylem kümesi
//        aynı çıkarsa kapı kırmızıdır ("her alan için sağ tık ayrı" kuralı).
//      • Kabuk seçilemez (#app/#boot), menü dışında yeni `user-select: text`
//        sızmaz, dar `none` kilitleri (satır başlığı, sürükleme kolu) korunur.
//      • Menüdeki HER eylemin bir gövdesi olmalı: ya selection.js'in yerleşik
//        eylemi ya da app.js'in acts tablosunda karşılığı (ölü satır olmasın).
//      • Proje sürükleme zinciri eksiksiz: pos → sıralama → sürükleme → CSS
//        göstergeleri → kaydırma koruması.
//      • Pano okuma yalnız MASAÜSTÜ yüzeyinde: API'de localOnly, ana süreçte
//        kanal, LAN köprüsünde filtre.
//      • selection.js, app.js'ten ÖNCE yüklenir (yoksa menü hiç bağlanmaz).
//
//   2) CANLI (Electron + CDP): sözleşmenin gerçekte çalıştığı.
//      • Coder ekranında proje satırları görünür,
//      • sağ tık GERÇEKTEN alanın menüsünü açar ve menüler alandan alana
//        değişir (ilk proje satırında "Yukarı taşı" görünmez),
//      • sağ tık otomatik blok seçimi YALNIZ ajan metninde olur; kenar
//        çubuğundaki sohbet satırı sağ tıkta boyanmaz,
//      • "Tümünü seç" hiçbir menüde yoktur (komple kaldırıldı),
//      • hesaplanan stiller sözleşmeyi birebir uygular (içerik alanları 'text',
//        kabuk 'none'),
//      • proje satırı fareyle SÜRÜKLENİP bırakılınca sıra değişir, `pos`
//        diske yazılır ve başka hiçbir şey yer değiştirmez,
//      • pano okuma (clipboardReadText) çalışır.
//
// Koşu: node tools/selectarea-check.mjs [--statik]
//   (--statik: Electron açmadan yalnız statik yüz)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const PORT = 9463;
const STATIC_ONLY = process.argv.includes('--statik');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
function check(name, pass, extra = '') { if (pass) ok(name, extra); else bad(name, extra); }

// Electron ana süreci öldürmek yetmiyor: Windows'ta GPU/renderer yardımcı
// süreçleri yetim kalıp sonraki koşuları yavaşlatıyordu (bir koşuda uygulama
// 40 sn'de açılmadı). Süreç AĞACINI kapat.
function killTree(child) {
  try {
    if (process.platform === 'win32' && child.pid) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill();
    }
  } catch { /* yoksay */ }
}

const read = (p) => fs.readFileSync(path.join(appDir, p), 'utf8');
const selectionSrc = read('renderer/selection.js');
const cssSrc = read('renderer/styles.css');
const htmlSrc = read('renderer/index.html');
const appSrc = read('renderer/app.js');
const apiSrc = read('shared/remona-api.js');
const mainSrc = read('main.js');
const remoteSrc = read('providers/remote-ui.js');

// ───────────────────────── AREAS'ı gerçek koddan oku ─────────────────────────
// selection.js tarayıcıda çalışır ama YÜKLENME anında DOM'a dokunmaz; bu yüzden
// sahte window/document ile çalıştırıp gerçek tabloyu alıyoruz. Tablo elle
// kopyalanmaz (kopyası zamanla ayrışır).
function loadAreas() {
  const win = { getSelection: () => null, addEventListener() {}, removeEventListener() {} };
  const doc = { addEventListener() {}, removeEventListener() {}, createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {} }) };
  // eslint-disable-next-line no-new-func
  const run = new Function('window', 'document', 'navigator', selectionSrc);
  run(win, doc, { clipboard: {} });
  return { areas: win.RemonaSelection.AREAS, narrowLocks: win.RemonaSelection.NARROW_LOCKS };
}

// ───────────────────────────────── statik yüz ─────────────────────────────────
function staticPhase() {
  const { areas, narrowLocks } = loadAreas();

  // 1) Alanların kendisi
  const ids = areas.map((a) => a.id);
  check('alanlar tanımlı', areas.length >= 10, areas.length + ' alan: ' + ids.join(', '));
  check('alan kimlikleri benzersiz', new Set(ids).size === ids.length);

  for (const a of areas) {
    const items = a.menu.filter((m) => !m.sep);
    check('menüsü var: ' + a.id, items.length >= 2, items.length + ' eylem');
    const iid = items.map((i) => i.id || i.act);
    check('menü satırı kimlikleri benzersiz: ' + a.id, new Set(iid).size === iid.length);
    check('seçim politikası yazılı: ' + a.id, a.select === 'text' || a.select === 'none', a.select);
    check('alan seçicileri yazılı: ' + a.id, Array.isArray(a.sel) && a.sel.length > 0);
  }

  // 1b) Sağ tıkta OTOMATİK blok seçimi yalnız ajan konuşma metninde olmalı.
  // Kenar çubuğu/ayar/terminal gibi yerlerde menü açılır ama metin boyanmaz.
  const contextSelect = areas.filter((a) => a.selectOnContext === true).map((a) => a.id).sort();
  check('sağ tık otomatik seçimi yalnız ajan metninde',
    contextSelect.join(',') === 'code,message,reasoning,tool',
    contextSelect.join(', ') || 'hiçbir alanda yok');
  check('otomatik seçim bayrağa bağlı', /found\.area\.selectOnContext/.test(selectionSrc));

  // 1c) "Tümünü seç" KOMPLE kaldırıldı: hiçbir menüde satırı, hiçbir yerde
  // eylemi kalmamalı. Tüm belgeyi seçen komut yoktur (kullanıcı isteği).
  const selectAllRows = [];
  for (const a of areas) {
    for (const it of a.menu) {
      if (it.sep) continue;
      const act = String(it.act || '');
      const label = typeof it.label === 'string' ? it.label : '';
      if (/^select(Block|Area|Editable|Document)$/.test(act) || /Tümünü seç/.test(label)) {
        selectAllRows.push(a.id + ':' + (it.id || act));
      }
    }
  }
  check('hiçbir menüde "Tümünü seç" satırı yok', selectAllRows.length === 0,
    selectAllRows.join(', ') || 'yok');
  check('select-all eylemleri kaldırıldı',
    !/\bselect(Block|Area|Editable|Document)\s*:/.test(selectionSrc)
    && !/execCommand\('selectAll'\)/.test(selectionSrc));

  // 2) Menüler alandan alana AYRI olmalı
  const sig = (a) => a.menu.filter((m) => !m.sep).map((m) => m.act).sort().join('|');
  const sigs = new Map();
  for (const a of areas) {
    const s = sig(a);
    if (sigs.has(s)) bad('menüler ayrı: ' + a.id, 'aynı eylem kümesi: ' + sigs.get(s));
    else sigs.set(s, a.id);
  }
  if (sigs.size === areas.length) ok('her alanın menüsü kendine özel', areas.length + ' farklı küme');

  // 3) CSS sözleşmesi ↔ JS tablosu
  const blockStart = cssSrc.indexOf('SEÇİM SÖZLEŞMESİ');
  const blockEnd = cssSrc.indexOf('.grow { flex: 1; }');
  check('CSS sözleşme bloğu var', blockStart > -1 && blockEnd > blockStart);

  const norm = (list) => list.map((s) => s.trim()).filter(Boolean).sort();
  for (const a of areas) {
    const m = new RegExp('/\\* alan: ' + a.id + ' \\*/\\s*([^}]*)\\}').exec(cssSrc);
    check('CSS kuralı var: alan ' + a.id, !!m, m ? m[1].trim() : 'kural bulunamadı');
    if (!m) continue;
    const cssSel = norm(m[1].split('{')[0].split(','));
    const jsSel = norm(a.sel);
    check('seçiciler birebir: ' + a.id, cssSel.join(',') === jsSel.join(','),
      cssSel.join(', ') + '  ↔  ' + jsSel.join(', '));
  }

  // Kabuk seçilemez (satır içinde tanımlı olmalı)
  check('kabuk seçilemez (#app, #boot)',
    /#app,\s*#boot\s*\{\s*user-select:\s*none/.test(cssSrc));

  // Sözleşme DIŞINDA yeni serbest seçim sızmamalı (yalnız dar `none` kilitler)
  const outside = cssSrc.slice(0, blockStart) + cssSrc.slice(blockEnd);
  const strayText = [...outside.matchAll(/user-select:\s*text/g)];
  check('sözleşme dışında yeni "seçilebilir" kuralı yok', strayText.length === 0, strayText.length + ' adet');
  const narrowNone = [...outside.matchAll(/user-select:\s*none/g)];
  check('dar seçim kilitleri korundu', narrowNone.length >= 5,
    narrowNone.length + ' adet user-select:none (sözleşme dışı)');

  // 4) Menü eylemlerinin GÖVDESİ olmalı (ölü satır olmasın)
  const actsBlock = /const ACTS = \{([\s\S]*?)\n  \};\n/.exec(selectionSrc);
  const builtin = new Set(actsBlock
    ? [...actsBlock[1].matchAll(/^\s{4}(\w+):/gm)].map((x) => x[1])
    : []);
  check('yerleşik eylem tablosu okundu', builtin.size >= 10, builtin.size + ' yerleşik eylem');
  const appActs = new Set(
    // Hem `foo: (ctx) =>` hem de kısa metot `foo(ctx) {` biçimini kabul et.
    [...appSrc.matchAll(/^\s{10}(\w+)\s*(?::|\()/gm)].map((x) => x[1]),
  );
  const missing = [];
  for (const a of areas) {
    for (const it of a.menu) {
      if (it.sep) continue;
      if (builtin.has(it.act) || appActs.has(it.act)) continue;
      missing.push(a.id + ':' + (it.id || it.act) + ' → ' + it.act);
    }
  }
  check('her menü eyleminin gövdesi var', missing.length === 0, missing.join(', ') || 'hepsi bağlı');

  // 5) Alan kökleri gerçekten arayüzde var (ölü alan olmasın). Kaynak havuzu tüm
  // renderer dosyaları: öğe `<div class="modal-body">` olarak yazıldığı için
  // seçicinin BAŞINDAKİ `#`/`.` düşülür.
  const pool = ['renderer/index.html', 'renderer/app.js', 'renderer/markdown.js',
    'renderer/selection.js', 'renderer/terminal.js', 'renderer/browser.js',
    'renderer/icons.js', 'renderer/updater.js'].map(read).join('\n');
  const deadRoots = [];
  for (const a of areas) {
    const root = a.sel.find((s) => s.startsWith('#') || s.startsWith('.')) || '';
    if (!root) continue;
    if (!pool.includes(root.replace(/^[#.]/, ''))) deadRoots.push(a.id + ' → ' + root);
  }
  check('alan kökleri kaynakta geçiyor', deadRoots.length === 0, deadRoots.join(', ') || 'hepsi geçiyor');

  // 6) Proje sürükleme zinciri
  check('proje sırası kalıcı (pos)', /p\.pos\s*=/.test(appSrc) && /withProjectOrder/.test(appSrc));
  // sortedProjects gövdesi elle okunur: "etkinlik" sırası elle sıra YOKSA
  // çalışır; varsa `pos` üstün gelir. Kırılgan satır-pencere regex'i yerine.
  const sortedBody = (/function sortedProjects\(\)\s*\{([\s\S]*?)\n {2}\}/.exec(appSrc) || [])[1] || '';
  const guardAt = sortedBody.indexOf('hasManualProjectOrder');
  const activityAt = sortedBody.indexOf('lastAt(b)');
  check('sıralama pos\'u üstün tutar',
    guardAt > -1 && activityAt > guardAt && /projectPos/.test(sortedBody),
    guardAt > -1 && activityAt > guardAt ? 'guard → pos, yoksa etkinlik' : 'guard/pos bulunamadı');
  check('sürükleme bağlı (bindProjectDrag)', /function bindProjectDrag/.test(appSrc));
  check('sürükleme tıklamaya dönüşmez', /suppressProjClick/.test(appSrc));
  check('sürükleme DOM\'u değiştirmiyor (yalnız sınıf)',
    /classList\.add\('dragging'\)/.test(appSrc) && /drop-before/.test(appSrc));
  check('liste kaydırması korunuyor', /list\.scrollTop = top/.test(appSrc));
  check('CSS sürükleme göstergeleri',
    /\.proj-row\.dragging/.test(cssSrc) && /\.proj-row\.drop-before/.test(cssSrc)
    && /\.proj-row\.drop-after/.test(cssSrc) && /body\.proj-dragging/.test(cssSrc));

  // 7) Sağ tık menüsü yüzeyi
  check('sağ tık menüsü yüzeyi (.ctx-menu)', /\.ctx-menu\s*\{/.test(cssSrc));
  check('menü tek öğe olarak yeniden kullanılıyor', /getElementById\('ctxMenu'\)/.test(selectionSrc));
  check('Chromium varsayılan menüsü bastırılıyor', /e\.preventDefault\(\)/.test(selectionSrc));

  // 8) Pano okuma: masaüstüye özel
  check('API: clipboardReadText', /clipboardReadText:\s*\{[^}]*localOnly:\s*true/.test(apiSrc));
  check('ana süreç kanalı kayıtlı', /ipcMain\.handle\('clipboard:readText'/.test(mainSrc));
  check('LAN köprüsü localOnly\'lı yöntemi gömmüyor',
    /\.filter\(\(\[, s\]\)\s*=>\s*!s\.localOnly\)/.test(remoteSrc));

  // 9) Yükleme sırası
  const iSel = htmlSrc.indexOf('selection.js');
  const iApp = htmlSrc.indexOf('src="app.js"');
  check('selection.js app.js\'ten önce yükleniyor', iSel > -1 && iSel < iApp);

  // 10) Kayan notlar (NARROW_LOCKS gerçekten CSS'te var mı)
  const missingLocks = narrowLocks.filter((s) => !cssSrc.includes(s));
  check('dar kilit seçicileri CSS\'te', missingLocks.length === 0, missingLocks.join(', ') || `${narrowLocks.length}/${narrowLocks.length}`);
}

// ──────────────────────────────── canlı yüz ──────────────────────────────────
function seedStore(userDataDir, workspace) {
  const dir = path.join(userDataDir, 'remona-desktop');
  fs.mkdirSync(dir, { recursive: true });
  const now = Date.now();
  const projects = [
    { id: 'pA', name: 'Proje-Alfa', path: path.join(workspace, 'alfa'), createdAt: now - 3000, collapsed: false },
    { id: 'pB', name: 'Proje-Beta', path: path.join(workspace, 'beta'), createdAt: now - 2000, collapsed: false },
    { id: 'pC', name: 'Proje-Gamma', path: path.join(workspace, 'gamma'), createdAt: now - 1000, collapsed: false },
  ];
  const chats = [];
  projects.forEach((p, i) => {
    for (let k = 0; k < 2; k++) {
      chats.push({
        id: p.id + '-c' + k,
        title: p.name + ' görev ' + (k + 1),
        mode: 'agent',
        projectId: p.id,
        workspace: p.path,
        permMode: 'full',
        model: '',
        effort: '',
        messages: [
          { role: 'user', content: p.name + ' soru ' + k, ts: now - 10000 },
          { role: 'assistant', content: p.name + ' yanıt ' + k, ts: now - 9000, meta: { doneAt: now - 9000 } },
        ],
        createdAt: now - 20000 + i,
        updatedAt: now - 9000 + i * 100,
      });
    }
  });
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({
    version: 1, savedAt: Date.now(),
    config: { workspace, activeScreen: 'agent', defaultModel: '' },
    chats, projects,
  }, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify({
    version: 1, savedAt: Date.now(), providers: [],
  }, null, 2), 'utf8');
}

async function launch() {
  const electronPath = require('electron');
  const tmp = mkdtemp('remona-selectarea-check-');
  const userDataDir = path.join(tmp, 'userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const workspace = path.join(tmp, 'ws');
  fs.mkdirSync(workspace, { recursive: true });
  seedStore(userDataDir, workspace);

  const child = spawn(electronPath, ['.', `--remote-debugging-port=${PORT}`], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });

  let page = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !page) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      page = list.find((t) => t.type === 'page' && String(t.url || '').includes('index.html'))
        || list.find((t) => t.type === 'page');
    } catch { /* henüz açılmadı */ }
    if (!page) await new Promise((r) => setTimeout(r, 200));
  }
  if (!page) {
    bad('uygulama açılmadı', log.slice(-400));
    killTree(child); // açılmayan uygulama arkada kalmasın
    return { close() {} };
  }

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
  let id = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (m) => {
    let msg; try { msg = JSON.parse(m.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      pageErrors.push(String((d.exception && (d.exception.description || d.exception.value)) || d.text || '').slice(0, 200));
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, { resolve, reject });
    ws.send(JSON.stringify({ id: n, method, params }));
    setTimeout(() => { if (pending.has(n)) { pending.delete(n); reject(new Error('zaman aşımı ' + method)); } }, 45000);
  });
  await send('Runtime.enable');
  const ev = async (expr) => {
    // Takılma ayıklaması: SELECTAREA_TRACE=1 iken her değerlendirme ve sonucu
    // stderr'e düşer (hangi ifadenin asıldığı görünsün).
    if (process.env.SELECTAREA_TRACE) {
      console.error('ev> ' + String(expr).replace(/\s+/g, ' ').slice(0, 110));
    }
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 240));
    if (process.env.SELECTAREA_TRACE) {
      console.error('ev< ' + JSON.stringify(r.result && r.result.value).slice(0, 110));
    }
    return r.result && r.result.value;
  };
  const waitFor = async (expr, { timeout = 30000, every = 200 } = {}) => {
    const end = Date.now() + timeout;
    for (;;) {
      let v = null;
      try { v = await ev(expr); } catch { /* geçiş */ }
      if (v) return v;
      if (Date.now() > end) return null;
      await new Promise((r) => setTimeout(r, every));
    }
  };
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1, ...extra,
  });
  return {
    ev, waitFor, mouse, pageErrors,
    close() {
      try { ws.close(); } catch { /* yoksay */ }
      killTree(child);
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
    },
  };
}

async function livePhase() {
  const app = await launch();
  try {
    // Ortam hazırlığı. Sağlam koşullar: (1) boot perdesi kalksın, (2) Ayarlar
    // ekranı kapansın (ilk çalıştırmada sağlayıcı ister ve YAN PANELİ kapatır),
    // (3) Coder ekranı seçilsin. Aksi halde gerçek fare, DOM'da var olan proje
    // satırlarının ÜSTÜNDEKİ başka bir öğeye gider ve her ölçüm yanlış hedefi vurur.
    await app.waitFor(`(() => {
      const b = document.querySelector('.boot');
      if (!b) return 1;
      const cs = getComputedStyle(b);
      return (b.hidden || cs.display === 'none' || cs.opacity === '0') ? 1 : 0;
    })()`, { timeout: 45000 });
    await app.ev(`(() => {
      const s = document.querySelector('#settingsScreen');
      if (s && !s.classList.contains('hidden')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
      return 1;
    })()`);
    await app.ev(`(() => {
      const b = document.querySelector('#screenSwitch .ss-btn[data-screen="agent"]');
      if (b) b.click();
      return 1;
    })()`);
    await new Promise((r) => setTimeout(r, 800));

    const ready = await app.waitFor(`(() => {
      const rows = document.querySelectorAll('#chatList .proj-row');
      return rows.length >= 3 ? rows.length : 0;
    })()`, { timeout: 60000 });
    check('Coder ekranında üç proje satırı çizildi', !!ready, ready ? ready + ' satır' : 'proje satırı gelmedi');

    // Satır gerçekten fare hedefi mi (görünür ve üstte engel yok)?
    const reachable = await app.ev(`(() => {
      const row = document.querySelector('#chatList .proj-row');
      if (!row) return 'proje satiri yok';
      const r = row.getBoundingClientRect();
      const hit = document.elementFromPoint(Math.round(r.left + 30), Math.round(r.top + r.height / 2));
      if (hit && hit.closest && hit.closest('.proj-row')) return 'ok';
      return 'engel: ' + (hit ? hit.tagName + '.' + hit.className : 'null');
    })()`);
    check('proje satırı fare hedefi (üstü engelli değil)', reachable === 'ok', reachable);

    // Alan kökleri CANLI DOM'da gerçekten var mı (statik havuz yetmez).
    // Yalnız YAPISAL alanlar: içerik bağımlı alanların (kod bloğu, düşünce, araç
    // satırı) kökü bu senaryoda hiç oluşmuyor; onların sözleşmesi yukarıdaki
    // "seçiciler birebir" eşitliğiyle ölçülür.
    const liveRoots = await app.ev(`(() => {
      const structural = ['chat', 'project', 'composer', 'settings', 'modal',
        'path', 'terminal', 'toast', 'app', 'message', 'todo'];
      const missing = [];
      for (const a of window.RemonaSelection.AREAS) {
        if (!structural.includes(a.id)) continue;
        const root = a.sel.find((s) => s.startsWith('#') || s.startsWith('.'));
        if (root && !document.querySelector(root)) missing.push(a.id + ' → ' + root);
      }
      return missing;
    })()`);
    check('alan kökleri canlı DOM\'da var', liveRoots.length === 0, liveRoots.join(', ') || 'hepsi eşleşti');

    // ── hesaplanan stiller: sözleşme gerçekten uygulanıyor mu ──
    const sel = await app.ev(`(() => {
      const pick = (s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).userSelect : null; };
      return {
        projRow: pick('#chatList .proj-row'),
        chatItem: pick('#chatList .chat-item'),
        sidebarLink: pick('.side-link'),
        brand: pick('.brand-name'),
        input: pick('#input'),
        messages: pick('#messages'),
        composer: pick('#composer'),
      };
    })()`);
    check('proje satırı seçilebilir', sel.projRow === 'text', sel.projRow);
    check('sohbet satırı seçilebilir', sel.chatItem === 'text', sel.chatItem);
    check('besteci alanı seçilebilir', sel.composer === 'text' && sel.input === 'text',
      sel.composer + ' / ' + sel.input);
    check('mesaj alanı seçilebilir', sel.messages === 'text', sel.messages);
    check('kenar çubuğu bağlantısı SEÇİLEMEZ', sel.sidebarLink === 'none', sel.sidebarLink);
    check('marka yazısı SEÇİLEMEZ', sel.brand === 'none', sel.brand);

    // ── sağ tık: GERÇEK sağ tık olayı menüyü açmalı ──
    // Liste asenkron yeniden çizilebilir; ölçümden önce satırın yerinde
    // olduğunu doğrula (null satır tüm canlı fazı çökertiyordu).
    await app.waitFor(`document.querySelector('#chatList .proj-row') ? 1 : 0`, { timeout: 15000 });
    const box = await app.ev(`(() => {
      const row = document.querySelector('#chatList .proj-row');
      if (!row) return null;
      const r = row.getBoundingClientRect();
      return { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) };
    })()`);
    await app.mouse('mousePressed', box.x, box.y, { button: 'right', buttons: 2, clickCount: 1 });
    await app.mouse('mouseReleased', box.x, box.y, { button: 'right', buttons: 0, clickCount: 1 });
    const opened = await app.waitFor(`(() => {
      const m = document.querySelector('#ctxMenu');
      return m && !m.hidden ? Array.from(m.querySelectorAll('button')).map((b) => b.textContent.trim()) : 0;
    })()`, { timeout: 8000 });
    check('sağ tık proje menüsünü açtı', Array.isArray(opened) && opened.length >= 5,
      Array.isArray(opened) ? opened.join(' · ') : 'menü açılmadı');

    // İlk satırda "Yukarı taşı" görünmemeli (sıralamada zaten en üstte).
    const firstRow = Array.isArray(opened) && !opened.some((t) => /Yukarı taşı/.test(t));
    check('ilk proje satırında "Yukarı taşı" yok', firstRow, (opened || []).join(' · '));
    // Menü gerçekten imlecin ALTINDA ve görünür alanda.
    const placed = await app.ev(`(() => {
      const m = document.querySelector('#ctxMenu');
      if (!m || m.hidden) return null;
      const r = m.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 };
    })()`);
    check('menü imlecin altında, ekran içinde', !!placed && placed.inView, JSON.stringify(placed));

    // ── menüler alandan alana değişiyor mu ──
    const menus = await app.ev(`(() => {
      const S = window.RemonaSelection;
      const grab = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const id = S.openAt(el, 400, 300);
        const m = document.querySelector('#ctxMenu');
        const rows = m && !m.hidden ? Array.from(m.querySelectorAll('button')).map((b) => b.textContent.trim()) : [];
        S.close();
        return { area: id, rows };
      };
      return {
        chat: grab('#chatList .chat-item'),
        composer: grab('#composer'),
        terminal: grab('#termDock'),
        path: grab('.tb-info-path'),
        app: grab('.brand-name'),
      };
    })()`);
    const sets = Object.entries(menus).filter(([, v]) => v);
    check('her alan kendi menüsünü açar', sets.length >= 4,
      sets.map(([k, v]) => k + '→' + v.area).join(', '));
    const uniq = new Set(sets.map(([, v]) => v.rows.join('|')));
    check('menüler alandan alana FARKLI', uniq.size === sets.length,
      sets.map(([k, v]) => k + ': ' + v.rows.join('/')).join('  ·  '));
    const chatRows = (menus.chat && menus.chat.rows) || [];
    check('sohbet menüsü sohbet eylemleri', chatRows.some((t) => /Yeniden adlandır/.test(t)) && chatRows.some((t) => /Sabitle|Pini kaldır/.test(t)),
      chatRows.join(' · '));
    const compRows = (menus.composer && menus.composer.rows) || [];
    check('besteci menüsü düzenleme eylemleri',
      compRows.includes('Yapıştır') && compRows.includes('Geri al')
      && !compRows.some((t) => /Tümünü seç|Select all/i.test(t)),
      compRows.join(' · '));

    // "Tümünü seç" HİÇBİR menüde görünmemeli (açılan tüm menüler tarandı;
    // etiket çeviriye uğrayabileceği için İngilizce karşılığı da sayılır).
    const allRows = Object.values(menus).filter(Boolean).flatMap((v) => v.rows)
      .concat(Array.isArray(opened) ? opened : []);
    const selectAllSeen = allRows.filter((t) => /Tümünü seç|Select all/i.test(t));
    check('hiçbir menüde "Tümünü seç" satırı yok', selectAllSeen.length === 0,
      selectAllSeen.join(' · ') || 'yok');

    // ── sağ tık otomatik seçimi YALNIZ ajan metninde ──
    // Kenar çubuğu satırı boyanmamalı; ajan yanıtı boyanmalı.
    const quiet = await app.ev(`(() => {
      const S = window.RemonaSelection;
      const el = document.querySelector('#chatList .chat-item');
      getSelection().removeAllRanges();
      S.openAt(el, 400, 300);
      const selText = String(getSelection());
      S.close();
      return selText;
    })()`);
    check('kenar çubuğunda sağ tık metni SEÇMEZ',
      String(quiet).length === 0, JSON.stringify(quiet).slice(0, 80));

    // Ajan sohbetini aç: mesaj gövdesine sağ tık bloğu seçmeli.
    await app.ev(`(() => {
      const it = document.querySelector('#chatList .chat-item');
      if (it) it.click();
      return 1;
    })()`);
    const msgReady = await app.waitFor(`document.querySelector('#messages .msg-body') ? 1 : 0`, { timeout: 15000 });
    const picked = await app.ev(`(() => {
      const S = window.RemonaSelection;
      const body = document.querySelector('#messages .msg-body');
      if (!body) return null;
      getSelection().removeAllRanges();
      S.openAt(body, 400, 300);
      const selText = String(getSelection());
      S.close();
      return selText;
    })()`);
    check('ajan metninde sağ tık bloğu SEÇER',
      msgReady === 1 && picked != null && String(picked).length > 0,
      picked == null ? 'mesaj gövdesi yok' : JSON.stringify(picked).slice(0, 80));

    // ── proje satırı SÜRÜKLEME ──
    const before = await app.ev(`(() => {
      const list = document.querySelector('#chatList');
      const rows = Array.from(list.querySelectorAll('.proj-row'));
      return {
        order: rows.map((r) => r.dataset.project),
        rects: rows.map((r) => { const b = r.getBoundingClientRect(); return { top: Math.round(b.top), h: Math.round(b.height) }; }),
        sidebarW: Math.round(document.querySelector('#sidebar').getBoundingClientRect().width),
        scrollTop: Math.round(list.scrollTop),
      };
    })()`);
    check('sürükleme öncesi sıra', Array.isArray(before.order) && before.order.length === 3, (before.order || []).join(' → '));

    // Alfa'yı (ilk satır) Gamma'nın (son satır) ALTINA sürükle.
    const src = before.rects[0];
    const dst = before.rects[2];
    await app.mouse('mousePressed', box.x, src.top + src.h / 2);
    await app.mouse('mouseMoved', box.x, src.top + src.h / 2 + 12);
    const dragging = await app.ev(`(() => {
      const row = document.querySelector('#chatList .proj-row.dragging');
      const body = document.body.classList.contains('proj-dragging');
      const marks = document.querySelectorAll('#chatList .proj-row.drop-before, #chatList .proj-row.drop-after');
      return { dragging: !!row, body, marks: marks.length, ghost: !!document.querySelector('#chatList .proj-row[data-project]:not(.dragging)') ? 1 : 0 };
    })()`);
    check('sürükleme başladı (satır + gövde sınıfı)', dragging.dragging && dragging.body,
      JSON.stringify(dragging));
    check('sürükleme sırasında yalnız hedef işaretli', dragging.marks <= 1, dragging.marks + ' işaret');
    // Hedefin ALTINA bırakmak için son satırın alt yarısına git.
    await app.mouse('mouseMoved', box.x, dst.top + dst.h - 3);
    await app.mouse('mouseReleased', box.x, dst.top + dst.h - 3);

    const after = await app.waitFor(`(() => {
      const rows = Array.from(document.querySelectorAll('#chatList .proj-row'));
      return rows.length === 3 ? {
        order: rows.map((r) => r.dataset.project),
        sidebarW: Math.round(document.querySelector('#sidebar').getBoundingClientRect().width),
        scrollTop: Math.round(document.querySelector('#chatList').scrollTop),
        marks: document.querySelectorAll('#chatList .drop-before, #chatList .drop-after').length,
        dragging: document.querySelectorAll('#chatList .dragging').length,
      } : null;
    })()`, { timeout: 8000 });
    check('bırakma sonrası sıra değişti', !!after && after.order.join(',') !== before.order.join(','),
      after ? before.order.join(' → ') + '  ⇒  ' + after.order.join(' → ') : 'bırakma sonrası satır yok');
    check('ilk proje sonuncu oldu', !!after && after.order[2] === before.order[0],
      after ? after.order.join(',') : '-');
    check('sürükleme dışı hiçbir konum değişmedi', !!after && after.sidebarW === before.sidebarW && after.scrollTop === before.scrollTop,
      after ? `kenar çubuğu ${before.sidebarW}→${after.sidebarW} · kaydırma ${before.scrollTop}→${after.scrollTop}` : '-');
    check('sürükleme izleri temizlendi', !!after && after.marks === 0 && after.dragging === 0);

    // Sıra diske yazıldı mı (pos) — uygulama yeniden açılsa da korunmalı.
    const saved = await app.waitFor(`(async () => {
      const st = await window.remona.storeLoad();
      const ps = (st && st.projects) || [];
      const pos = ps.map((p) => [p.id, p.pos]);
      return ps.length === 3 && ps.every((p) => Number.isFinite(p.pos)) ? pos : 0;
    })()`, { timeout: 10000, every: 400 });
    check('sıra diske yazıldı (pos)', Array.isArray(saved) && saved.length === 3,
      Array.isArray(saved) ? saved.map(([id, pos]) => id + '=' + pos).join(' ') : 'pos yok');

    // Menüden geri alınabilsin (sürüklemeyi görmeyen yol).
    const restored = await app.ev(`(async () => {
      const S = window.RemonaSelection;
      const rows = Array.from(document.querySelectorAll('#chatList .proj-row'));
      const last = rows[rows.length - 1];
      const before = rows.map((r) => r.dataset.project);
      S.openAt(last, 400, 300);
      const btn = Array.from(document.querySelectorAll('#ctxMenu button')).find((b) => /Yukarı taşı/.test(b.textContent));
      if (!btn) return { err: 'yukarı taşı satırı yok' };
      btn.click();
      await new Promise((r) => setTimeout(r, 400));
      const after = Array.from(document.querySelectorAll('#chatList .proj-row')).map((r) => r.dataset.project);
      return { before, after };
    })()`);
    // `saved` mağazadaki kimlik sırasıdır, GÖRÜNEN sıra değil — karşılaştırma
    // aynı ekrandan alınan önce/sonra ile yapılır.
    const moved = !!(restored && !restored.err && Array.isArray(restored.after)
      && restored.after.join(',') !== restored.before.join(','));
    check('menüden "Yukarı taşı" sırayı değiştirir',
      moved,
      restored ? (restored.err || ((restored.before || []).join(' → ') + '  ⇒  ' + (restored.after || []).join(' → '))) : '-');

    // Etkinlik sırası (varsayılan) menüden geri alınabilsin.
    const reset = await app.ev(`(async () => {
      const S = window.RemonaSelection;
      const row = document.querySelector('#chatList .proj-row');
      S.openAt(row, 400, 300);
      const btn = Array.from(document.querySelectorAll('#ctxMenu button')).find((b) => /etkinliğe göre sırala/.test(b.textContent));
      if (!btn) return 'sıfırla satırı yok';
      btn.click();
      return 'tıklandı';
    })()`);
    // Yazma gecikmeli (debounce) olabilir: sabit uyku yerine diske yazılmasını bekle.
    const cleared = reset === 'tıklandı'
      && await app.waitFor(`(async () => {
        const st = await window.remona.storeLoad();
        return (st.projects || []).every((p) => !Number.isFinite(p.pos)) ? 1 : 0;
      })()`, { timeout: 12000, every: 400 });
    check('menüden "etkinliğe göre sırala" elle sırayı siler', cleared === 1,
      reset === 'tıklandı' ? (cleared === 1 ? 'pos temizlendi' : 'pos hâlâ diskte') : String(reset));

    // ── pano okuma (masaüstü yüzeyi) ──
    const clip = await app.ev(`(async () => {
      try { return typeof await window.remona.clipboardReadText(); } catch (e) { return 'hata: ' + e.message; }
    })()`);
    check('pano okuma kanalı çalışıyor', clip === 'string', String(clip));

    // ── menü eylemi GERÇEKTEN çalışıyor mu (menü → bağlam → eylem zinciri) ──
    // Ölçüt "satır var" değil: alan DEĞİŞMELİ. "Kes" panoya yazmadan önce
    // metni alandan siler; pano bu ortamda boş olsa da sonuç bellidir.
    const cut = await app.ev(`(async () => {
      const inp = document.querySelector('#input');
      inp.focus();
      inp.value = 'SORGU SATIRI';
      inp.setSelectionRange(0, inp.value.length);
      const S = window.RemonaSelection;
      S.openAt(inp, 300, 300);
      const btn = Array.from(document.querySelectorAll('#ctxMenu button')).find((b) => /Kes/.test(b.textContent));
      if (!btn) return { err: 'kes satırı yok' };
      btn.click();
      await new Promise((r) => setTimeout(r, 600));
      return { sonra: inp.value };
    })()`);
    check('menü eylemi çalışıyor ("Kes" metni alandan sildi)',
      !!cut && !cut.err && cut.sonra === '', cut ? (cut.err || 'değer: ' + JSON.stringify(cut.sonra)) : '-');

    // "Yapıştır" satırı besteci alanında görünmeli (koşul: alan yazılabilir).
    const pasteRow = await app.ev(`(() => {
      const S = window.RemonaSelection;
      S.openAt(document.querySelector('#input'), 300, 300);
      const r = Array.from(document.querySelectorAll('#ctxMenu button')).map((b) => b.textContent.trim());
      S.close();
      return r;
    })()`);
    check('besteci menüsünde "Yapıştır" var',
      Array.isArray(pasteRow) && pasteRow.includes('Yapıştır'), (pasteRow || []).join(' · '));

    check('sayfada yakalanmış hata yok', app.pageErrors.length === 0, app.pageErrors.slice(0, 2).join(' | '));
  } finally {
    app.close();
  }
}

staticPhase();
if (!STATIC_ONLY) await livePhase();

for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
}
const failed = results.filter((x) => !x.pass);
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);