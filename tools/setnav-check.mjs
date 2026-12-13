#!/usr/bin/env node
// setnav-check.mjs — Ayarlar ekranı gezinmesinin sözleşmesini doğrular.
//
// Denetlenenler:
//   1) index.html'de her gezinme satırının (data-spanel) bir bölüm paneli
//      (set-panel) karşılığı var ve tersi de doğru.
//   2) Kaynakta geçen HER openSettings('x') / selectSettingsTab('x') sabiti
//      gerçek bir panel adı. (Bu ihlal "ekran boş" hatasının tam köküydü:
//      #rcModelManage → openSettings('providers'), öyle bir panel YOK.)
//   3) "Modelleri yönet" düğmesi tek sahibi çağırır: openProviders().
//   4) selectSettingsTab'ın GERÇEK gövdesi sahte DOM'da çalıştırılır:
//      bilinmeyen bölüm adı ekranı boş bırakmaz, tam olarak bir panel görünür.
//
// Bu bir KAYNAK denetimidir: Electron gerekmez, saniyeler içinde biter.
// (Canlı karşılığı: tools/ide-check.mjs "Ayarlar → … paneli açıldı" satırları.)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
const appSrc = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
const updaterSrc = fs.readFileSync(path.join(root, 'renderer', 'updater.js'), 'utf8');

// ── 1) HTML: gezinme satırları ↔ paneller ─────────────────────────────────
console.log('— index.html: bölüm sözleşmesi —');
const items = [...html.matchAll(/<button class="set-item[^"]*"[^>]*data-spanel="([a-z]+)"/g)].map((m) => m[1]);
const panels = [...html.matchAll(/<section class="set-panel" data-spanel="([a-z]+)"/g)].map((m) => m[1]);

ok(items.length > 0 && panels.length > 0,
  `bölüm listeleri okundu (${items.length} satır · ${panels.length} panel)`);
ok(items.length === panels.length,
  `her gezinme satırının bir paneli var (${items.length} ↔ ${panels.length})`);

const noPanel = items.filter((n) => !panels.includes(n));
ok(noPanel.length === 0, 'paneli olmayan gezinme satırı yok' + (noPanel.length ? ': ' + noPanel.join(', ') : ''));
const noItem = panels.filter((n) => !items.includes(n));
ok(noItem.length === 0, 'gezinme satırı olmayan panel yok' + (noItem.length ? ': ' + noItem.join(', ') : ''));

// ── 2) Kaynaktaki bölüm adları gerçek paneller mi? ─────────────────────────
// openSettings(tab) / selectSettingsTab(name) çağrılarının SABİT dize
// argümanları taranır. Değişken argüman (openSettings(tab)) kasıtlıdır:
// çağıranın adı DOM'dan gelir, doğrulama aşağıda çalışma zamanında yapılır.
console.log('— kaynaktaki openSettings/selectSettingsTab adları —');
const callRe = /(?:openSettings|selectSettingsTab)\(\s*'([a-z]+)'\s*\)/g;
const srcFiles = [['app.js', appSrc], ['updater.js', updaterSrc]];
const bad = [];
let sawLiteral = 0;
for (const [file, src] of srcFiles) {
  for (const m of src.matchAll(callRe)) {
    sawLiteral++;
    if (!panels.includes(m[1])) bad.push(`${file}: ${m[1]}`);
  }
}
ok(sawLiteral > 0, `sabit bölüm adı taşıyan çağrı bulundu (${sawLiteral})`);
ok(bad.length === 0,
  'tüm çağrılar gerçek bir panele gidiyor' + (bad.length ? ' — geçersiz: ' + bad.join(', ') : ''));

// ── 3) "Modelleri yönet" tek sahibi çağırır ─────────────────────────────────
// ZCode düzeni: satır artık sağa açılan SAĞLAYICI menüsünün altındadır
// (#rcProvFly .rc-manage) ve app.js `renderProvFly` ile basılır.
console.log('— model seçici → model ayarları —');
ok(/class="rc-prov rc-manage"/.test(appSrc), '"Modelleri yönet" satırı sağlayıcı menüsünde basılır (.rc-manage)');
const manageIdx = appSrc.indexOf('function openProvidersFromMenu(');
ok(manageIdx > 0, 'openProvidersFromMenu() app.js\'te tanımlı');
const manageBlock = manageIdx > 0 ? appSrc.slice(manageIdx, manageIdx + 400) : '';
ok(/openProviders\(\)/.test(manageBlock),
  '"Modelleri yönet" openProviders() çağırır (panel adı tahmini yok)');
ok(!/openSettings\('/.test(manageBlock),
  '"Modelleri yönet" openSettings(\'…\') ile sabit panel adı taşımaz');

// openProviders tek sahip: ayarları 'modeller' bölümünde açar.
const openProvidersIdx = appSrc.indexOf('async function openProviders(');
const openProvidersBody = openProvidersIdx > 0 ? appSrc.slice(openProvidersIdx, openProvidersIdx + 500) : '';
ok(/openSettings\('modeller'\)/.test(openProvidersBody),
  "openProviders() 'modeller' bölümünü açıyor");

// ── 4) selectSettingsTab'ın gerçek gövdesi: ekran asla boş kalmaz ──────────
console.log('— selectSettingsTab çalışma zamanı —');

// Başlıktan itibaren eşit sayıda süslü kapanana kadar al (fonksiyon gövdesi).
function extractFn(src, header) {
  const i = src.indexOf(header);
  if (i < 0) return null;
  let depth = 0, started = false;
  for (let j = i; j < src.length; j++) {
    const ch = src[j];
    if (ch === '{') { depth++; started = true; }
    else if (ch === '}') { depth--; if (started && depth === 0) return src.slice(i, j + 1); }
  }
  return null;
}
const fnSrc = extractFn(appSrc, 'function selectSettingsTab(name)');
ok(!!fnSrc, 'selectSettingsTab gövdesi bulundu');

function harness(names) {
  const state = {
    panels: names.map((n) => ({ dataset: { spanel: n }, hidden: true })),
    items: names.map((n) => ({ dataset: { spanel: n }, classList: { toggle() {} }, setAttribute() {} })),
    warns: [],
    tab: '',
  };
  const noop = () => {};
  const ctx = {
    console: { warn: (...a) => state.warns.push(a.join(' ')), log: noop, error: noop },
    $$: (sel) => (sel.indexOf('.set-panel') >= 0 ? state.panels : state.items),
    PROV: () => ({ load: () => Promise.resolve(), renderSettings: noop }),
    fillAppearance: noop, fillMemoryPanel: noop, fillMcpPanel: noop, fillImageGenPanel: noop, renderTasksTab: noop,
    renderAppLog: noop, relayPush: noop, refreshRemotePanel: noop,
    modelPriceLookup: () => () => null, coderUsageAll: () => [],
    window: {},
  };
  vm.createContext(ctx);
  vm.runInContext(`let settingsTab = 'genel';\n${fnSrc}\n;__sel = selectSettingsTab;`, ctx);
  state.select = ctx.__sel;
  state.visible = () => state.panels.filter((p) => !p.hidden).map((p) => p.dataset.spanel);
  state.active = () => state.items.filter((i) => i.classList.__on).map((i) => i.dataset.spanel);
  // classList.toggle gerçek durumu yansıtsın ki "aktif satır" da sınanabilsin.
  state.items.forEach((it) => {
    const set = new Set();
    it.classList = { toggle: (c, v) => (v ? set.add(c) : set.delete(c)), __on: false };
    const orig = it.classList.toggle;
    it.classList.toggle = (c, v) => { orig(c, v); it.classList.__on = v === true; };
  });
  return state;
}

// 4a) Her gerçek bölüm adı kendi panelini açar (boş ekran yok).
const h1 = harness(panels);
let blanks = [];
for (const name of panels) {
  h1.select(name);
  const vis = h1.visible();
  if (vis.length !== 1 || vis[0] !== name) blanks.push(`${name} → [${vis.join(',')}]`);
}
ok(blanks.length === 0,
  'her bölüm adı kendi panelini açıyor' + (blanks.length ? ' — boş kalan: ' + blanks.join(' | ') : ''));

// 4b) BİLİNMEYEN ad ekranı boş bırakmaz (bu hatanın kendisi).
const h2 = harness(panels);
h2.select('providers');            // eski hatanın taşıdığı ad
const vis2 = h2.visible();
ok(vis2.length === 1,
  "bilinmeyen bölüm adı ('providers') tam olarak bir panel bırakıyor: [" + vis2.join(',') + ']');
ok(vis2[0] === 'modeller', 'bilinmeyen ad model paneline düşüyor (bulundu: ' + vis2[0] + ')');
ok(h2.warns.length > 0, 'bilinmeyen ad konsola uyarı bırakıyor (sessizce yutmuyor)');

// 4c) panels boş olsa bile ekran yine de açılır (çökmez).
const h3 = harness([]);
h3.select('modeller');
ok(h3.visible().length === 0 && true, 'panel listesiz durumda da çökmez (savunma hattı)');

console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);