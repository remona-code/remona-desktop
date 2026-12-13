// live-harness — gerçek Chromium'da algı (perception) ölçümü için Electron ana süreci.
//
// NEDEN VAR: tools/browser-bench.mjs statik ayrıştırma yapar ve script ile
// üretilen içeriği (gölge kök, çerçeve, 5K liste, takvim ızgarası) ölçemez —
// orada dürüstçe `skipped` yazar. Bu harness o boşluğu kapatır: fixture'ları
// GERÇEK bir BrowserWindow'a yükler ve ÜRÜNÜN KENDİ anlık görüntü ifadesini
// (renderer/browser.js::SNAPSHOT_SRC) sayfada çalıştırır. Ölçülen şey taklit
// değil, ürün kodunun ta kendisidir.
//
// Sözleşme: ifade metni --expr dosyasından gelir (sürücü onu gerçek kaynaktan
// kurar), sonuç --out dosyasına JSON yazılır. stdout'a yalnız makine okur
// satırlar basılır; hata durumunda exit kodu 0 dışıdır.
//
// TEK PENCERE KURALI (ölçülerek bulundu, keyfî değil): fixture başına pencere
// açıp yok etmek bu ortamda ikinci pencereyi `ERR_FAILED (-2)` ile düşürüyor
// ve süreç exit=-36861 ile ölüyordu. Tek pencereyi yeniden kullanmak hem
// çalışıyor hem ürünün kendi davranışına daha yakın: panel de sekme başına
// yeni pencere açmaz, aynı görünümü yeniden yükler.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};

const exprFile = argOf('--expr');
// MUTLAK yol şart: BrowserWindow.loadFile göreli yolu uygulamanın KENDİ
// dizinine göre çözer, bu yüzden çağıranın cwd'sine göreli bir dizin
// "tools/fixtures/browser/tools/fixtures/browser/..." gibi iki kez eklenir.
const dir = argOf('--dir') ? path.resolve(argOf('--dir')) : null;
const outFile = argOf('--out') ? path.resolve(argOf('--out')) : null;
const width = Number(argOf('--width') || 1440);
const height = Number(argOf('--height') || 900);

if (!exprFile || !dir || !outFile) {
  console.error('kullanım: electron live-harness.cjs --expr <js> --dir <fixture dizini> --out <json> [--width N --height N]');
  process.exit(2);
}

const expr = fs.readFileSync(exprFile, 'utf8');
const fixtures = fs.readdirSync(dir)
  .filter((f) => f.endsWith('.html'))
  .map((f) => f.replace(/\.html$/, ''))
  .sort();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SNAPSHOT_SRC bir IIFE'dir ve senkron döner; ama gölge kök/çerçeve kurulumu
// fixture'ın <script>'inde olur, o yüzden yüklemeden sonra bir tık beklenir.
async function measure(win, name) {
  const file = path.join(dir, name + '.html');
  const started = Date.now();
  try {
    await win.loadFile(file);
    await sleep(250);
    const snap = await win.webContents.executeJavaScript(expr, true);
    const ms = Date.now() - started;
    const nodes = Array.isArray(snap && snap.nodes) ? snap.nodes : [];
    return {
      fixture: name,
      status: 'measured',
      ms,
      roots: snap && snap.roots,
      unreadable: (snap && snap.unreadable) || [],
      nodes: nodes.length,
      interactive: nodes.filter((n) => n.interactive).length,
      maxDepth: nodes.reduce((a, n) => Math.max(a, n.depth || 0), 0),
      elements: Array.isArray(snap && snap.elements) ? snap.elements.length : 0,
      treeChars: String((snap && snap.tree) || '').length,
      shadowNodes: nodes.filter((n) => n.flags && n.flags.shadow).length,
      frameNodes: nodes.filter((n) => n.flags && n.flags.frame).length,
      tree: String((snap && snap.tree) || ''),
      names: nodes.filter((n) => n.interactive).map((n) => ({
        ref: n.ref, tag: n.tag, role: n.role, name: n.name, depth: n.depth,
        parent: n.parent, shadow: n.flags && n.flags.shadow, frame: n.flags && n.flags.frame,
      })),
    };
  } catch (e) {
    return { fixture: name, status: 'error', ms: Date.now() - started, error: String((e && e.message) || e).slice(0, 400) };
  }
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    webPreferences: { offscreen: false, backgroundThrottling: false },
  });
  // Renderer ölürse `ERR_FAILED` gibi dolaylı bir belirti yerine doğrudan
  // nedenini raporlayabilelim.
  const gone = [];
  win.webContents.on('render-process-gone', (_e, d) => { gone.push(String(d.reason) + ':' + d.exitCode); });

  const out = [];
  console.log('HARNESS_FIXTURES ' + fixtures.join(','));
  for (const f of fixtures) {
    const r = await measure(win, f);
    out.push(r);
    console.log('HARNESS_MEASURED ' + f + ' ' + r.status + ' ' + (r.ms || 0) + 'ms' + (r.error ? ' err=' + r.error : ''));
  }
  if (!win.isDestroyed()) win.destroy();

  if (gone.length) console.log('HARNESS_RENDERER_GONE ' + gone.join(' | '));

  try {
    fs.writeFileSync(outFile, JSON.stringify({ generatedAt: new Date().toISOString(), fixtures: out }, null, 2), 'utf8');
    console.log('LIVE_HARNESS_OK ' + outFile);
  } catch (e) {
    console.error('LIVE_HARNESS_WRITE_FAIL ' + String((e && e.message) || e));
    process.exitCode = 3;
  }
  app.quit();
}).catch((e) => {
  console.error('LIVE_HARNESS_FAIL ' + String((e && e.stack) || e).slice(0, 800));
  process.exit(1);
});
