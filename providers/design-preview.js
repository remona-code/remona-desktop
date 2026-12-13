// reMona — `design_preview` aracı: üretilen arayüzü GERÇEKTEN render eder ve
// kareyi modele görüntü olarak geri verir.
//
// Neden gerekli: ajan kendi yazdığı HTML'i göremezse "oldu" der, olmamış olur.
// screenshot-to-code'un kalitesi prompt'undan değil, tam olarak bu geri
// beslemeden geliyor: model kendi çıktısını görüntü olarak görür, beğenmezse
// düzenler, yeniden render eder. Döngü tek yön değil.
//
// Neden AYRI MODÜL (main.js'te IPC değil): bu yeteneği yalnız AJAN çağırır,
// hiçbir renderer düğmesine bağlı değildir. main.js'e IPC eklemek
// shared/remona-api.js yüzeyini büyütür ve aynı tablo LAN uzaktan denetim
// taşıyıcısını (providers/remote-ui.js) da ürettiği için yeteneği istemciye
// sızdırırdı. Araç ana süreçte çalıştığı için doğrudan pencere açabilir.
//
// Pencere deseni main.js:1338 (pdfWin) ile BİREBİR aynıdır: show:false,
// sandbox:true, contextIsolation:true, nodeIntegration:false ve `finally`de
// destroy. Fark yalnız çıktıda: printToPDF yerine webContents.capturePage().
//
// Tarayıcı panelinin `file:` yasağı (renderer/browser.js:257, main.js
// will-attach-webview) bu işi ENGELLEMEZ: o kapı güvenilmeyen konuk
// <webview> içindir. Kendi yazdığımız HTML'i ana süreçte açmak o kapıya tabi
// değildir — pdfWin bunu zaten yapıyor.
//
// CLI/denetim tarafı: bu modül node'da da yüklenir; orada `require('electron')`
// modül DEĞİL yol dizesi verir (bkz. attachments.js:128) → desktopAvailable()
// false → araç anlaşılır hata döner, çökmez.
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

// s2c'nin iki varsayılanı: masaüstü + mobil. Tek görünüme bakmak, taşmayı
// (mobilde kırılan başlık, masaüstünde boşalan kolon) sistematik olarak
// gözden kaçırır — bu yüzden ikisi birlikte varsayılan.
const DEFAULT_VIEWPORTS = Object.freeze([
  Object.freeze({ name: 'masaustu', width: 1440, height: 900 }),
  Object.freeze({ name: 'mobil', width: 390, height: 844 }),
]);

const MAX_SHOTS = 4;
const MIN_VP = Object.freeze({ width: 240, height: 240 });
const MAX_VP = Object.freeze({ width: 3840, height: 8000 });
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const RENDER_TIMEOUT_MS = 25000;
const SETTLE_MS = 200;
const SETTLE_CAP_MS = 3000;
// Önizlemeler VARLIK DEĞİLDİR ("for seeing, not keeping"): projeye yazılmaz,
// userData altında tutulur ve döner temizlenir. Yine de son N kare hata ayıklama
// için bırakılır — sınırsız bırakmak diski sessizce şişirir.
const KEEP_PREVIEWS = 40;

// ---------------------------------------------------------------- electron ----
// Tembel ve tek noktadan: `require('electron')` çağrısı modül yüklenirken
// YAPILMAZ, yoksa CLI/denetim betiği bu dosyayı okuyamazdı.
let cachedElectron;
function electronModules() {
  if (cachedElectron !== undefined) return cachedElectron;
  cachedElectron = null;
  try {
    // eslint-disable-next-line global-require
    const e = require('electron');
    if (e && typeof e === 'object' && e.BrowserWindow && e.app) cachedElectron = e;
  } catch { /* masaüstü yok: aşağıdaki kapı anlaşılır hata üretir */ }
  return cachedElectron;
}

function desktopAvailable() {
  return electronModules() !== null;
}

// ------------------------------------------------------------------ yardımcı ----
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const r = Math.round(n);
  if (r < min) return min;
  if (r > max) return max;
  return r;
}

function safeName(value) {
  return String(value == null ? '' : value)
    .trim()
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const guard = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

// withinRoot — hedefin çalışma alanı içinde kaldığını SÖZLÜ ve GERÇEK yoldan
// doğrular. İkisi de gerekli: symlink sözlü denetimi atlatır, `..` de gerçek
// yolu çözmeden kaçış gibi görünür. Sandbox sınıfı (agent.js:743) zaten aynı
// işi yapar; buradaki kopya DEFENSE-IN-DEPTH'tir — çağıran katman yolu
// çözmeden geçirse bile modül kendi başına sınırı korur.
function withinRoot(root, abs) {
  const eq = (a, b) => (process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase()
    : a === b);
  const below = (a, b) => (process.platform === 'win32'
    ? a.toLowerCase().startsWith(String(b).toLowerCase() + path.sep)
    : a.startsWith(String(b) + path.sep));

  let realRoot = root;
  try { realRoot = fs.realpathSync(root); } catch { /* kök yoksa sözlü denetim kalır */ }

  // Hedef henüz yoksa en derin var olan atasını çöz — asıl kaçış orada oluşur.
  let probe = abs;
  for (;;) {
    if (fs.existsSync(probe)) break;
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  let realProbe = probe;
  try { realProbe = fs.realpathSync(probe); } catch { /* çözülemiyorsa sözlü kalır */ }

  const lexical = eq(abs, root) || below(abs, root);
  const real = eq(realProbe, realRoot) || below(realProbe, realRoot);
  return lexical && real;
}

// normalizeViewports — modelden gelen ölçüleri güvenli aralığa çeker ve
// adları BENZERSİZ yapar; aynı ad iki kez gelirse ikinci kare dosyayı ezer.
function normalizeViewports(input) {
  const raw = Array.isArray(input) && input.length ? input : DEFAULT_VIEWPORTS;
  const out = [];
  for (const item of raw.slice(0, MAX_SHOTS)) {
    const o = item && typeof item === 'object' ? item : {};
    const width = clampInt(o.width, MIN_VP.width, MAX_VP.width, 1440);
    const height = clampInt(o.height, MIN_VP.height, MAX_VP.height, 900);
    out.push({ name: safeName(o.name) || `${width}x${height}`, width, height });
  }
  const used = new Map();
  for (const vp of out) {
    const n = used.get(vp.name) || 0;
    used.set(vp.name, n + 1);
    if (n) vp.name = `${vp.name}-${n + 1}`;
  }
  return out;
}

// resolveTarget — neyin render edileceğini TEK yerde kararlaştırır.
// Dosya yolu tercih edilir (plan A7/b): gerçek CSS, JS ve görseller çalışır.
// Ham HTML güvenli ama göreli `src` çalışmaz; yine de desteklenir.
function resolveTarget(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const rawPath = String(o.abs_path || o.file || '').trim();
  const html = typeof o.html === 'string' ? o.html : '';
  const root = String(o.root || '').trim();

  if (rawPath) {
    if (!root) throw new Error('çalışma alanı kökü (root) verilmedi — yol sınırlaması yapılamaz.');
    const abs = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(root, rawPath);
    if (!withinRoot(root, abs)) throw new Error(`yol çalışma alanının dışına çıkıyor: ${abs}`);
    let st = null;
    try { st = fs.statSync(abs); } catch { throw new Error(`dosya yok: ${abs}`); }
    if (!st.isFile()) throw new Error(`dosya değil (klasör ya da aygıt): ${abs}`);
    return { kind: 'file', value: abs, label: path.basename(abs) };
  }

  if (html.trim()) {
    const bytes = Buffer.byteLength(html, 'utf8');
    if (bytes > MAX_HTML_BYTES) {
      throw new Error(`html çok büyük (${Math.round(bytes / 1024)} KB > ${Math.round(MAX_HTML_BYTES / 1024 / 1024)} MB) — dosya olarak verin.`);
    }
    return { kind: 'html', value: html, label: 'html' };
  }

  throw new Error('girdi yok: `file` (çalışma alanına göreli yol) ya da `html` verin.');
}

function defaultOutDir() {
  const e = electronModules();
  let base = '';
  try { base = e && e.app ? e.app.getPath('userData') : ''; } catch { /* app hazır değil */ }
  if (!base) base = path.join(os.tmpdir(), 'remona');
  return path.join(base, 'design-previews');
}

async function prunePreviews(dir, keep = KEEP_PREVIEWS) {
  try {
    const names = await fsp.readdir(dir);
    const files = [];
    for (const name of names) {
      if (!/\.png$/i.test(name)) continue;
      const abs = path.join(dir, name);
      try { files.push({ abs, mtime: (await fsp.stat(abs)).mtimeMs }); } catch { /* yarış: silinmiş */ }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    for (const f of files.slice(Math.max(0, keep))) {
      try { await fsp.unlink(f.abs); } catch { /* kilitliyse bırakılır */ }
    }
  } catch { /* klasör yoksa yapacak iş yok */ }
}

// -------------------------------------------------------------------- render ----
function loadInto(win, target) {
  if (target.kind === 'file') return win.loadFile(target.value);
  return win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(target.value));
}

// settle — yazı tipleri ve görseller gelmeden kare almak, "boş beyaz sayfa"
// şikâyetinin tek kaynağıdır. Ölçüm başarısız olsa bile sabit bir bekleme kalır.
async function settle(win) {
  try {
    await win.webContents.executeJavaScript(
      `Promise.race([
         Promise.all([
           (document.fonts && document.fonts.ready) ? document.fonts.ready.then(function () { return 1; }) : 1,
           Promise.all(Array.prototype.map.call(document.images, function (img) {
             if (img.complete) return 1;
             return new Promise(function (done) {
               img.addEventListener('load', function () { done(1); }, { once: true });
               img.addEventListener('error', function () { done(1); }, { once: true });
             });
           }))
         ]).then(function () { return 1; }),
         new Promise(function (done) { setTimeout(function () { done(0); }, ${SETTLE_CAP_MS}); })
       ])`,
      true,
    );
  } catch { /* JS kapalı/bozuk sayfa: sabit bekleme yeter */ }
  await delay(SETTLE_MS);
}

async function measureHeight(win, fallback) {
  try {
    const h = await win.webContents.executeJavaScript(
      'Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0)',
      true,
    );
    const n = Math.round(Number(h) || 0);
    return n > 0 ? Math.min(n, MAX_VP.height) : fallback;
  } catch {
    return fallback;
  }
}

async function captureOne(electron, target, vp, opts) {
  const { BrowserWindow } = electron;
  let win = null;
  try {
    win = new BrowserWindow({
      show: false,
      width: vp.width,
      height: vp.height,
      frame: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Gizli pencere arka planda kısılır; kısılmış sayfada kare eski kalır.
        backgroundThrottling: false,
      },
    });
    try { win.setContentSize(vp.width, vp.height); } catch { /* ilk boyut zaten bu */ }

    await withTimeout(loadInto(win, target), RENDER_TIMEOUT_MS, `sayfa yüklenemedi (${RENDER_TIMEOUT_MS / 1000} sn zaman aşımı)`);
    await settle(win);

    let height = vp.height;
    if (opts.fullPage) {
      const measured = await measureHeight(win, vp.height);
      height = Math.max(vp.height, measured);
      if (height !== vp.height) {
        win.setContentSize(vp.width, height);
        await settle(win);
      }
    }

    const captured = await withTimeout(win.webContents.capturePage(), RENDER_TIMEOUT_MS, 'kare alınamadı (zaman aşımı)');
    if (!captured || (typeof captured.isEmpty === 'function' && captured.isEmpty())) {
      return { ok: false, error: 'kare boş döndü (sayfa hiç boyanmadı)' };
    }
    // capturePage() kareyi CSS pikseliyle DEĞİL, ekranın ölçek çarpanıyla verir
    // (1440 CSS px, %125 DPI'da 1800 px gelir). Ham hâliyle bırakmak, aynı kodun
    // Retina bir makinede 4 KAT bayt üretmesi demek — bağlam bütçesi ve kapı
    // iddiaları makineye göre değişirdi. Bu yüzden çıktı CSS pikseline sabitlenir:
    // `scale: 1` her makinede tam olarak 1440 px demektir.
    const native = captured.getSize();
    const cssWidth = vp.width;
    const cssHeight = height;
    const targetW = Math.max(1, Math.round(cssWidth * opts.scale));
    const targetH = Math.max(1, Math.round(cssHeight * opts.scale));
    const offW = Math.abs(native.width - targetW) > 1;
    const offH = Math.abs(native.height - targetH) > 1;
    const scaled = (offW || offH)
      ? captured.resize({ width: targetW, height: targetH, quality: 'best' })
      : captured;
    const png = scaled.toPNG();
    if (!png || !png.length) return { ok: false, error: 'PNG üretilemedi' };

    const size = scaled.getSize();
    const file = path.join(opts.outDir, `${opts.stamp}-${vp.name}.png`);
    await fsp.writeFile(file, png);
    return {
      ok: true,
      shot: {
        name: vp.name,
        width: size.width,
        height: size.height,
        // Ekranın kendi çarpanı — 1 değilse kare yeniden ölçeklendi. Alan
        // görünür olsun diye tutulur: "neden 1440 beklerken 1800 geldi"
        // sorusunun cevabı sonuçta yazılı olmalı.
        dpr: cssWidth ? Math.round((native.width / cssWidth) * 100) / 100 : 1,
        bytes: png.length,
        path: file,
        mime: 'image/png',
        dataUrl: opts.inline ? 'data:image/png;base64,' + png.toString('base64') : '',
      },
    };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    if (win && !win.isDestroyed()) {
      try { win.destroy(); } catch { /* yoksay */ }
    }
  }
}

// renderPreviews — aracın tüm işi. Tek görünüm hatası tüm çağrıyı düşürür
// (kısmi sonuç "başarılı" sayılırsa ajan eksik karneye güvenip yanlış karar verir).
async function renderPreviews(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const electron = electronModules();
  if (!electron) {
    return {
      ok: false,
      error: 'önizleme yalnız masaüstü uygulamasında çalışır: bu ortamda Electron yok (CLI/denetim).',
    };
  }

  let target;
  try {
    target = resolveTarget(o);
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }

  const viewports = normalizeViewports(o.viewports);
  const scale = Math.max(0.5, Math.min(3, Number(o.scale) || 1));
  const fullPage = o.full_page === true || o.fullPage === true;
  const inline = o.inline !== false;
  const outDir = String(o.out_dir || '').trim() || defaultOutDir();
  try { await fsp.mkdir(outDir, { recursive: true }); } catch { /* çağrı yine dener */ }

  const stamp = 'dp-' + new Date().toISOString().replace(/[:.]/g, '-');
  const shots = [];
  for (const vp of viewports) {
    const r = await captureOne(electron, target, vp, { fullPage, scale, inline, outDir, stamp });
    if (!r.ok) {
      return { ok: false, error: `${vp.name} (${vp.width}x${vp.height}): ${r.error}`, shots, target: { kind: target.kind, label: target.label } };
    }
    shots.push(r.shot);
  }

  await prunePreviews(outDir, KEEP_PREVIEWS);
  return {
    ok: true,
    target: { kind: target.kind, label: target.label },
    fullPage,
    scale,
    shots,
  };
}

module.exports = {
  DEFAULT_VIEWPORTS,
  KEEP_PREVIEWS,
  MAX_SHOTS,
  desktopAvailable,
  normalizeViewports,
  resolveTarget,
  withinRoot,
  defaultOutDir,
  prunePreviews,
  renderPreviews,
};
