#!/usr/bin/env node
// Eklenti panosu denetimi: Ayarlar → Eklentiler paneli, kenar çubuğundaki
// "Automations" ve "Plugin Marketplace" bağlantıları ve üç IPC kanalının
// üç taraf (shared/remona-api.js ↔ main.js ↔ renderer) ittifakı.
//
// Saf metin denetimi + providers/plugins.js ile geçici dizinde gerçek akış
// (örnek şablon oluştur → listele → aracı çalıştır): Elektron'suz, ağsız.
//
// Kullanım: node tools/plugui-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(appDir, p), 'utf8');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const apiSrc = read('shared/remona-api.js');
const mainSrc = read('main.js');
const appSrc = read('renderer/app.js');
const htmlSrc = read('renderer/index.html');

// ── yüzey (shared/remona-api.js): yöntem → kanal ──
for (const [name, ch] of [
  ['pluginsList', 'plugins:list'],
  ['pluginsDir', 'plugins:dir'],
  ['pluginsCreateSample', 'plugins:createSample'],
]) {
  check(`yüzey ${name} → ${ch}`,
    new RegExp(`${name}:\\s*\\{[^}]*channel:\\s*'${ch}'`).test(apiSrc));
}

// ── main.js: işleyiciler kayıtlı ve modül bağlı ──
for (const ch of ['plugins:list', 'plugins:dir', 'plugins:createSample']) {
  check(`main.js işleyici kayıtlı: ${ch}`, mainSrc.includes(`ipcMain.handle('${ch}'`));
}
check('main.js providers/plugins modülünü çağırıyor',
  /require\('\.\/providers\/plugins'\)/.test(mainSrc));

// ── renderer: yüzey çağrıları ──
check('renderer pluginsList çağırır', /window\.remona\.pluginsList/.test(appSrc));
check('renderer pluginsDir çağırır', /window\.remona\.pluginsDir/.test(appSrc));
check('renderer pluginsCreateSample çağırır', /window\.remona\.pluginsCreateSample/.test(appSrc));

// ── HTML kimlikleri ↔ renderer seçicileri ──
for (const id of ['plugList', 'plugInfo', 'inPlugWs', 'btnPlugOpen', 'btnPlugNew',
  'btnPlugRefresh', 'btnAutomations', 'btnMarketplace']) {
  check(`HTML'de #${id} var`, htmlSrc.includes(`id="${id}"`));
  check(`renderer #${id} seçicini kullanıyor`, appSrc.includes(`#${id}`));
}

// ── Ayarlar sekmesi + paneli (tam 2 kayıt: satır + panel) ──
check('Ayarlar sekmesi: eklentiler', /data-spanel="eklentiler"/.test(htmlSrc));
check('eklentiler satır + panel tam olarak 2 yerde',
  (htmlSrc.match(/data-spanel="eklentiler"/g) || []).length === 2);
check('Ayar sekmesi yanıt listesinde gözükür', /data-spanel="eklentiler"/.test(htmlSrc));

// ── kenar çubuğu bağlayıcıları ──
check('btnAutomations bağlandı', /const btnAuto = \$\('#btnAutomations'\);/.test(appSrc));
check("btnAutomations onclick → openSettings('gorevler')",
  /if \(btnAuto\) btnAuto\.onclick = \(\) => openSettings\('gorevler'\);/.test(appSrc));
check('btnMarketplace bağlandı', /const btnMkt = \$\('#btnMarketplace'\);/.test(appSrc));
check("btnMarketplace onclick → openSettings('eklentiler')",
  /if \(btnMkt\) btnMkt\.onclick = \(\) => openSettings\('eklentiler'\);/.test(appSrc));
check('openSettings görevler çağrısı', /openSettings\('gorevler'\)/.test(appSrc));
check('openSettings eklentiler çağrısı', /openSettings\('eklentiler'\)/.test(appSrc));

// ── komut paleti girişleri ──
check("palet: 'automations' girdisi", /push\('automations'/.test(appSrc));
check("palet: 'plugins' girdisi", /push\('plugins'/.test(appSrc));

// ── sekme geçişte yükleme (selectSettingsTab) ──
check("sekmeye geçişte fillPlugPanel çağrılır",
  /settingsTab === 'eklentiler' && typeof fillPlugPanel === 'function'\) fillPlugPanel\(\)/.test(appSrc));
check('fillPlugPanel tanımlı', /async function fillPlugPanel\(\)/.test(appSrc));
check('wirePlugPanel bağlanıyor', /wirePlugPanel\(\);/.test(appSrc));

// ── gerçek akış: örnek oluştur → listele → aracı çalıştır ──
const P = require(path.join(appDir, 'providers', 'plugins.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-plugui-'));
try {
  const empty = P.loadPlugins(path.join(tmp, 'yok'));
  check('eklentisiz alan: boş kayıt', empty.plugins.length === 0 && empty.errors.length === 0);

  // main.js'teki `plugins:createSample` işleyicisinin ürettiği metnin aynısı:
  // renderer bu metni ana süreçten istiyor, kopyası burada doğrulanıyor.
  const dir = path.join(tmp, P.PLUGIN_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const sampleFile = path.join(dir, 'ornek.js');
  const sample = [
    'module.exports = {',
    "  name: 'ornek',",
    '  tools: [{',
    "    name: 'ornek_sec',",
    "    description: 'Ornek arac: verilen metnin uzunlugunu doner.',",
    "    parameters: { type: 'object', properties: { metin: { type: 'string' } } },",
    "    execute: async (args) => `uzunluk: ${String((args && args.metin) || '').length}`,",
    '  }],',
    '};',
    '',
  ].join('\n');
  fs.writeFileSync(sampleFile, sample, 'utf8');

  const r = P.loadPlugins(tmp);
  check('örnek oluştuktan sonra 1 eklenti', r.plugins.length === 1);
  check('eklenti adı: ornek', r.plugins[0] && r.plugins[0].name === 'ornek');
  check('1 araç', r.plugins[0] && r.plugins[0].schemas.length === 1);
  check('araç adı: ornek_sec',
    r.plugins[0] && r.plugins[0].schemas[0] && r.plugins[0].schemas[0].name === 'ornek_sec');
  check('pakete aracın çalıştırıcısı kayıtlı',
    r.bundle && r.bundle.toolsByName.has('ornek_sec'));

  // Araç gerçekten çalışıyor mu (model uçları değil, doğrudan execute).
  const entry = r.bundle && r.bundle.toolsByName.get('ornek_sec');
  let out = '';
  try { out = String(await entry.execute({ metin: 'merhaba' }, { workspace: tmp, mode: '' })); }
  catch (e) { out = 'HATA: ' + e.message; }
  check('ornek_sec doğru sonucu verir', out === 'uzunluk: 7', out);

  // Bozuk eklenti koşuyu düşürmez; uyarı errors listesine gider.
  fs.writeFileSync(path.join(dir, 'bozuk.js'), 'module.exports = { tools: "dizi degil" };', 'utf8');
  const r2 = P.loadPlugins(tmp);
  check('bozuk eklenti errors listesine düşer', r2.errors.length >= 1);
  check('bozuk eklentide iyi eklenti araçları ezilmez',
    r2.plugins.some((p) => p.name === 'ornek' && p.schemas.length === 1));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── özet ──
let pass = 0;
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : '  ' + (r.extra || '')}`);
  if (r.pass) pass++;
}
console.log(`\n${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
