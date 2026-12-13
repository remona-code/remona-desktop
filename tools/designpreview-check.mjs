// reMona — design_preview kapısı (TASARIM-GELISTIRME-PLANI.md · Dal A).
//
// Neden iki katmanlı: `design_preview` gerçek bir pencere açar ve kare alır;
// bunu node altında sınamak imkânsız (node'da `require('electron')` modül değil
// YOL DİZESİ verir — bkz. providers/attachments.js:128). Bu yüzden:
//
//   Katman 1 (bu süreç, node)  → modül Electron YOKKEN de yükleniyor mu, çökmeden
//                                anlaşılır hata dönüyor mu, saf mantık doğru mu?
//   Katman 2 (ayrı süreç)      → tools/fixtures/designpreview/harness.cjs gerçek
//                                render + capturePage + PNG imzası + pencere sızıntısı.
//
// İkinci katman ayrı süreçte koşar çünkü Electron uygulaması ana süreçte
// başlatılamaz: bu betik `node` ile çalışıyor, Electron modülü burada yalnız
// ikili dosyanın YOLUNU veriyor.
//
// Koşu: node tools/designpreview-check.mjs  (npm run check:designpreview)
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const here = path.dirname(url.fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const HARNESS = path.join(here, 'fixtures', 'designpreview', 'harness.cjs');

let pass = 0;
let fail = 0;
const failures = [];

function ok(claim) {
  pass++;
  console.log('PASS ' + claim);
}

function bad(claim, detail) {
  fail++;
  failures.push(claim + (detail ? ' — ' + detail : ''));
  console.log('FAIL ' + claim + (detail ? ' — ' + detail : ''));
}

function expect(cond, claim, detail) {
  if (cond) ok(claim); else bad(claim, detail);
}

// `fırlatmadı` iddiası: bir söz çağrısının hata FIRLATMAK yerine sonuç
// döndürdüğünü ölçer. Araç katmanı modelin karşısında çökmemeli.
async function safeCall(fn) {
  try {
    return { value: await fn(), threw: null };
  } catch (e) {
    return { value: null, threw: e };
  }
}

async function layerOne() {
  console.log('— katman 1: node (Electron yok) —');

  const load = await safeCall(async () => (await import('../providers/design-preview.js')).default);
  expect(!load.threw, 'modül node altında yükleniyor', load.threw && String(load.threw.message));
  const dp = load.value;
  if (!dp) return null;

  expect(dp.desktopAvailable() === false, 'Electron yokken desktopAvailable() false');

  // Electron yoksa araç ÇÖKMEZ: açıklayıcı hata döner (CLI aynı modülü kullanır).
  const noDesktop = await safeCall(() => dp.renderPreviews({ html: '<h1>x</h1>', root: here }));
  expect(!noDesktop.threw, 'Electron yokken renderPreviews fırlatmıyor', noDesktop.threw && String(noDesktop.threw.message));
  expect(noDesktop.value && noDesktop.value.ok === false && /masaüstü uygulamasında/.test(String(noDesktop.value.error)),
    'Electron yokken anlaşılır hata dönüyor', noDesktop.value && String(noDesktop.value.error));

  // Görünüm normalizasyonu — sınır ve tekillik.
  const two = dp.normalizeViewports(null);
  expect(Array.isArray(two) && two.length === 2 && two[0].width === 1440 && two[1].width === 390,
    'varsayılan görünümler masaüstü 1440 + mobil 390', JSON.stringify(two));

  const clamps = dp.normalizeViewports([{ width: 1, height: 999999 }, { width: -5, height: 0 }]);
  expect(clamps[0].width === 240 && clamps[0].height === 8000 && clamps[1].width === 240,
    'aşırı ölçüler güvenli aralığa kırpılıyor', JSON.stringify(clamps));

  const capped = dp.normalizeViewports([1, 2, 3, 4, 5, 6].map((i) => ({ name: 'v' + i, width: 800, height: 600 })));
  expect(capped.length === dp.MAX_SHOTS, 'görünüm sayısı MAX_SHOTS ile sınırlı', String(capped.length));

  const dup = dp.normalizeViewports([{ name: 'a', width: 800, height: 600 }, { name: 'a', width: 800, height: 600 }]);
  expect(dup[0].name !== dup[1].name, 'yinelenen görünüm adı benzersizleştiriliyor', JSON.stringify(dup.map((v) => v.name)));

  // withinRoot — sözlü + gerçek yol denetimi.
  expect(dp.withinRoot(root, path.join(root, 'package.json')) === true,
    'withinRoot: çalışma alanı içi kabul');
  expect(dp.withinRoot(root, path.join(root, '..', 'disarida.html')) === false,
    'withinRoot: `..` ile kaçış reddedilir');
  expect(dp.withinRoot(root, path.resolve(root, '..', 'disarida.html')) === false,
    'withinRoot: mutlak dış yol reddedilir');
  expect(dp.withinRoot(root, root) === true, 'withinRoot: kökün kendisi kabul');

  // resolveTarget — girdi seçimi ve olumsuz yollar.
  const noInput = await safeCall(() => dp.resolveTarget({ root }));
  expect(!!noInput.threw && /girdi yok/.test(String(noInput.threw.message)),
    'resolveTarget: girdi yoksa açıklayıcı hata', noInput.threw && String(noInput.threw.message));

  const noRoot = await safeCall(() => dp.resolveTarget({ file: 'index.html' }));
  expect(!!noRoot.threw && /kök/.test(String(noRoot.threw.message)),
    'resolveTarget: root yoksa yol sınırı kurulmaz (reddeder)', noRoot.threw && String(noRoot.threw.message));

  const escape = await safeCall(() => dp.resolveTarget({ file: '../../gizli.html', root }));
  expect(!!escape.threw && /dışına çıkıyor/.test(String(escape.threw.message)),
    'resolveTarget: göreli kaçış reddedilir', escape.threw && String(escape.threw.message));

  const missing = await safeCall(() => dp.resolveTarget({ file: 'boyle-bir-dosya-yok.html', root }));
  expect(!!missing.threw && /dosya yok/.test(String(missing.threw.message)),
    'resolveTarget: olmayan dosya reddedilir', missing.threw && String(missing.threw.message));

  const big = await safeCall(() => dp.resolveTarget({ html: 'x'.repeat(4 * 1024 * 1024 + 10), root }));
  expect(!!big.threw && /çok büyük/.test(String(big.threw.message)),
    'resolveTarget: 4 MB üstü ham HTML reddedilir', big.threw && String(big.threw.message));

  const asFile = await safeCall(() => dp.resolveTarget({ file: 'package.json', root }));
  expect(!asFile.threw && asFile.value && asFile.value.kind === 'file',
    'resolveTarget: gerçek dosya kabul edildi', asFile.threw && String(asFile.threw.message));

  const asHtml = await safeCall(() => dp.resolveTarget({ html: '<h1>x</h1>', root }));
  expect(!asHtml.threw && asHtml.value && asHtml.value.kind === 'html',
    'resolveTarget: ham HTML kabul edildi');

  // Çıktı klasörü Electron'suz da bir yol döndürmeli (CLI'da patik açmasın).
  const dir = dp.defaultOutDir();
  expect(typeof dir === 'string' && /design-previews$/.test(dir.replace(/\\/g, '/')),
    'defaultOutDir() Electron yokken de yol üretiyor', dir);

  // Kapı bir harness dosyasına bağlı: dosya yoksa katman 2 sessizce atlanmamalı.
  expect(fs.existsSync(HARNESS), 'Electron harness dosyası mevcut', HARNESS);

  return dp;
}

function runHarness(electronPath) {
  return new Promise((resolve) => {
    const child = spawn(electronPath, [HARNESS], {
      cwd: root,
      env: { ...process.env, ELECTRON_ENABLE_LOGGING: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      resolve({ code, out, err });
    };
    child.stdout.on('data', (d) => { out += String(d); });
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('error', (e) => { err += String(e && e.message); done(-1); });
    child.on('close', (code) => done(code));
    // Askıda kalmasın: harness kendi kendine çıkar, ama Electron penceresi
    // kapanmazsa check sonsuza kadar beklemesin.
    setTimeout(() => {
      if (settled) return;
      try { child.kill(); } catch { /* yoksay */ }
      err += '\n(zaman aşımı: harness 150 sn içinde bitmedi)';
      done(-1);
    }, 150000);
  });
}

async function layerTwo() {
  console.log('— katman 2: gerçek render (Electron) —');
  let electronPath = '';
  try {
    electronPath = require('electron');
  } catch { /* aşağıdaki iddia açıklar */ }

  if (typeof electronPath !== 'string' || !electronPath) {
    bad('Electron ikili dosyası bulundu (katman 2 koşabilsin)', 'require("electron") yol döndürmedi');
    return;
  }
  if (!fs.existsSync(electronPath)) {
    bad('Electron ikili dosyası diskte var', electronPath);
    return;
  }

  const run = await runHarness(electronPath);
  const line = run.out.split(/\r?\n/).find((l) => l.startsWith('__RESULT__'));
  if (!line) {
    bad('harness sonuç yayınladı', (run.err || run.out).slice(-400) || 'çıktı yok');
    return;
  }

  let parsed = null;
  try { parsed = JSON.parse(line.slice('__RESULT__'.length)); } catch { /* aşağıda raporlanır */ }
  if (!parsed || !Array.isArray(parsed.claims)) {
    bad('harness sonucu ayrıştırıldı', line.slice(0, 300));
    return;
  }

  for (const c of parsed.claims) {
    if (c.ok) ok(c.claim);
    else bad(c.claim, c.detail);
  }
}

async function main() {
  await layerOne();
  await layerTwo();

  console.log('');
  if (fail) {
    console.log('BAŞARISIZ — ' + fail + ' iddia düştü');
    for (const f of failures) console.log('   ' + f);
  }
  console.log(`design_preview: ${pass}/${pass + fail} iddia geçti`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.log('FAIL beklenmedik hata — ' + String((err && err.stack) || err));
  console.log(`design_preview: ${pass}/${pass + fail + 1} iddia geçti`);
  process.exit(1);
});
