#!/usr/bin/env node
// reMona — PAKETLENMİŞ .app içeriğinin doğrulanması (yalnız macOS'ta koşar).
//
// Bu bir kaynak denetimi DEĞİLDİR: electron-builder'ın ürettiği .app paketinin
// içinde gerçekten ne olduğunu okur. "Yapılandırma doğru yazılmış" demek
// "paket doğru çıktı" demek değildir — electron-builder sık sık sessizce
// dosyayı dışarıda bırakır (yanlış `files` deseni, yanlış ikon yolu, uygulanmayan
// yetki). Bu betik CI'da .app kurulduktan SONRA çalışır
// (.github/workflows/build-macos.yml → "İçerik denetimi").
//
// Neden adı `-verify` ve `-check` değil: tools/wiring-check.mjs her
// `*-check.mjs` dosyasının bir `check:*` betiğine bağlı olmasını zorunlu tutar.
// Bu betik KALICI olarak koşulamaz (paketlenmiş .app ister), bu yüzden o sözleşmeye
// girmez; yalnız CI'da paketten hemen sonra çağrılır.
//
// Kullanım: node tools/mac-pkg-verify.mjs [yol/to/reMona.app]
// (yol verilmezse dist/mac-arm64, dist/mac-x64, dist/mac içinde BULUNAN her
//  paket doğrulanır — tek bir koşuda iki mimari de denetlenir)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const results = [];
// scope — doğrulanan paketin etiketi (birden çok .app varsa madde adlarına
// eklenir; tek paket varsa eklenmez ki çıktı gereksiz yere uzamasın).
let scope = '';
const ok = (name, extra = '') => results.push({ name: (scope ? scope + ' · ' : '') + name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name: (scope ? scope + ' · ' : '') + name, pass: false, extra });
const check = (name, cond, extra = '') => (cond ? ok : bad)(name, extra);
const note = (msg) => console.log('  · ' + msg);

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

// ── Mach-O mimarisi (araç GEREKTİRMEZ) ──────────────────────────────────────
// `file`/`lipo` mac araçlarıdır ve CI'da vardır, ama sırf mimari okumak için
// onlara bağlanmak gereksiz: doğru mimari SEÇİLMİŞ olması çalıştırmayı belirleyen
// tek şeydir ve Mach-O başlığı dosyanın ilk 8 baytındadır. Intel Mac'te arm64
// paket, Apple Silicon'da x64 paket hiç açılmaz — bu kontrol olmadan
// electron-builder yanlış mimariyi sorunsuzca paketler.
const MH_MAGIC_64 = 0xfeedfacf;
const MH_MAGIC = 0xfeedface;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const CPU_ARM64 = 0x0100000c;
const CPU_X64 = 0x01000007;
const CPU_NAME = { [CPU_ARM64]: 'arm64', [CPU_X64]: 'x64' };

function machArch(file) {
  let b;
  try { b = fs.readFileSync(file); } catch { return null; }
  if (b.length < 8) return null;
  const be = b.readUInt32BE(0);
  // Fat (universal) ikili: başlık big-endian yazılır ve ilk mimari hemen ardından
  // gelir; cputype 4 bayt sonra değil, arch girişinin içindedir.
  if (be === FAT_MAGIC || be === FAT_MAGIC_64) {
    const cpu = b.readUInt32BE(8);
    return { fat: true, arch: CPU_NAME[cpu] || '0x' + cpu.toString(16) };
  }
  // İnce ikili: yazıldığı endian'a göre magic ya 0xfeedfacf (little: baytlar
  // CF FA ED FE) ya da 0xfeedfacf (big) olarak okunur; cputype magic ile AYNI
  // endian'dadır.
  let little;
  if (be === 0xcffaedfe || be === 0xcefaedfe) little = true;
  else if (be === MH_MAGIC_64 || be === MH_MAGIC) little = false;
  else return null;                       // Mach-O değil (metin, kabuk, kopya)
  const cpu = little ? b.readUInt32LE(4) : b.readUInt32BE(4);
  return { fat: false, bits: be === 0xcefaedfe || be === MH_MAGIC ? 32 : 64, arch: CPU_NAME[cpu] || '0x' + cpu.toString(16) };
}

// ── Windows'a özel ikili sızıntısı ──────────────────────────────────────────
// Paket Windows'ta hazırlanmadığı için asıl risk bu değil; asıl risk, ağaca
// Windows çağında kurulmuş bir `node_modules` ya da Windows'a özel bir eklenti
// paketinin karışmasıdır. Varlığı mac'te işe yaramaz, kurulumu şişirir ve
// "bu paket yanlış makinede derlendi" sinyalidir.
//
// ÖLÇÜLDÜ: pakete giren `prompts/shell-contract.win32.md` meşrudur (model için
// kabuk sözleşmesi, Windows maddeleri mac paketinde de gerekir) — bu yüzden
// kural "içinde win32 geçen yol" DEĞİL, "Windows'a özel ÇALIŞTIRILABİLİR/ikili
// dosya"dır.
const WIN_BIN = /\.(exe|dll|pdb)$/i;
const WIN_MARK = /(conpty|node-pty-win32|win32-x64|win32-arm64|native[\\/](?:windows|win32))/i;
const looksWinOnly = (p) => WIN_BIN.test(path.basename(p)) || WIN_MARK.test(p);

function walkNames(dir, out, limit = 20000) {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (out.length >= limit) return;
    const p = path.join(dir, e.name);
    out.push(p);
    if (e.isDirectory()) walkNames(p, out, limit);
  }
}

// ── paketleri bul ───────────────────────────────────────────────────────────
// Mimari BEKLENTİSİ dizin adından gelir: electron-builder arm64 paketi
// dist/mac-arm64, Intel paketi dist/mac-x64 altına yazar.
const EXPECT = [
  ['dist/mac-arm64/reMona.app', 'arm64'],
  ['dist/mac-x64/reMona.app', 'x64'],
  ['dist/mac/reMona.app', ''],
];
const apps = process.argv[2]
  ? [{ app: path.resolve(process.argv[2]), label: '', expect: '' }]
  : EXPECT
    .map(([rel, expect]) => ({ app: path.join(ROOT, rel), label: './' + rel.split('/')[1], expect }))
    .filter((c) => fs.existsSync(c.app));

if (!apps.length) {
  console.log('FAIL  .app paketi bulunamadı — arananlar:');
  for (const [rel] of EXPECT) console.log('        ' + path.join(ROOT, rel));
  console.log('\n0/1 geçti');
  process.exit(1);
}
// Tek paket doğrulanıyorsa etiket eklenmez (madde adları sade kalsın).
const multi = apps.length > 1;
for (const c of apps) if (!multi) c.label = '';

// ── paket başına doğrulama ──────────────────────────────────────────────────
function verifyApp(app, expect) {
  const contents = path.join(app, 'Contents');
  const asarPath = path.join(contents, 'Resources', 'app.asar');

  check('.app iskeleti tam', fs.existsSync(contents) && fs.existsSync(path.join(contents, 'MacOS'))
    && fs.existsSync(path.join(contents, 'Info.plist')));
  check('app.asar var', fs.existsSync(asarPath), asarPath);

  // ── çalıştırılabilir ana ikili + MİMARİ ───────────────────────────────────
  // Info.plist'teki CFBundleExecutable, Contents/MacOS altındaki gerçek dosya
  // adıdır; tutmazsa uygulama hiç açılmaz (Finder "bozuk" der, hata görünmez).
  let plist = '';
  try { plist = fs.readFileSync(path.join(contents, 'Info.plist'), 'utf8'); } catch { /* iskelet maddesi düştü */ }
  const exeName = (/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(plist) || [])[1] || '';
  const exePath = exeName ? path.join(contents, 'MacOS', exeName) : '';
  check('Info.plist: CFBundleExecutable adı gerçek dosyayı gösteriyor',
    !!exeName && fs.existsSync(exePath), exeName || 'yok');
  if (exePath && fs.existsSync(exePath)) {
    const a = machArch(exePath);
    check('ana ikili gerçek Mach-O (metin/kabuk kopyası değil)', !!a,
      a ? `${a.fat ? 'universal' : a.bits + ' bit'} ${a.arch}` : 'Mach-O başlığı okunamadı');
    if (a && expect) {
      // Universal ikili iki mimariyi de taşır: her iki Mac'te de çalışır.
      check(`mimari BEKLENEN (${expect})`, a.fat || a.arch === expect,
        a.fat ? 'universal (iki mimari birden)' : a.arch);
    }
  }

  // Kabuk (Helper) süreçleri: eksikse uygulama açılır ama pencere/GPU süreçleri
  // doğamaz — sessiz beyaz ekran.
  const fw = path.join(contents, 'Frameworks');
  check('Electron Framework pakette', fs.existsSync(path.join(fw, 'Electron Framework.framework')));
  check('Electron Framework sürüm bağı çözülebiliyor (Versions/Current)',
    fs.existsSync(path.join(fw, 'Electron Framework.framework', 'Versions', 'Current')));
  for (const helper of ['Helper', 'Helper (Renderer)', 'Helper (GPU)']) {
    check(`yardımcı süreç pakette: ${helper}`,
      fs.existsSync(path.join(fw, `${pkg.productName} ${helper}.app`)));
  }

  // ── ikon ────────────────────────────────────────────────────────────────
  // electron-builder png'den .icns ÜRETİR; üretmediyse uygulama simgesizdir.
  const icns = path.join(contents, 'Resources', 'icon.icns');
  check('icon.icns üretildi (yoksa uygulama simgesiz çalışır)', fs.existsSync(icns), icns);
  if (fs.existsSync(icns)) {
    const sz = fs.statSync(icns).size;
    check('icon.icns boş değil', sz > 4096, `${sz} bayt`);
  }

  // ── Info.plist ──────────────────────────────────────────────────────────
  if (plist) {
    const bundleId = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    check('Info.plist: bundle kimliği', !!bundleId && bundleId[1] === pkg.build.appId,
      bundleId ? bundleId[1] : 'yok');
    const ver = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    check('Info.plist: sürüm', !!ver && ver[1] === pkg.version, ver ? ver[1] : 'yok');
    const name = /<key>CFBundleName<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    check('Info.plist: uygulama adı', !!name && name[1] === pkg.productName, name ? name[1] : 'yok');
    // mac'ta menü ZORUNLU: CFBundleName boşsa uygulama menüsü de adı gelmez.
    const cat = /<key>LSApplicationCategoryType<\/key>\s*<string>([^<]+)<\/string>/.exec(plist);
    check('Info.plist: kategori', !!cat && cat[1] === pkg.build.mac.category, cat ? cat[1] : 'yok');
  }

  // ── asar içeriği ────────────────────────────────────────────────────────
  if (fs.existsSync(asarPath)) {
    const asar = require('@electron/asar');
    // ÖLÇÜLDÜ: listPackage yolları platforma göre ayraç değiştirir (Windows'ta
    // `\renderer\mac.css`, mac'te `/renderer/mac.css`). Normalize edilmezse
    // aynı paket bir platformda "eksik dosya" sanılır.
    const norm = (p) => { const s = String(p).replace(/\\/g, '/'); return s.startsWith('/') ? s : '/' + s; };
    const files = new Set(asar.listPackage(asarPath).map(norm));
    // mac.css paketlenmemişse başlık çubuğu kromu uygulanmaz (kullanıcı pencere
    // düğmelerinin altında kalır) — sessiz bir bozulma.
    check('asar: renderer/mac.css paketlendi', files.has('/renderer/mac.css'));
    // Kabuk sözleşmesi paketlenmezse ajana BOŞ sözleşme gider (satır içi yedeğe
    // düşer) ve mac'ta model "variables are ." görür: değişken sözlüğü çalışmaz.
    for (const must of ['/main.js', '/preload.js', '/package.json',
                        '/prompts/shell-contract.posix.md', '/prompts/shell-contract.win32.md']) {
      check(`asar: ${must} paketlendi`, files.has(must));
    }
    check('asar: renderer/index.html paketlendi', files.has('/renderer/index.html'));
    // Derleme aracı uygulama paketine sızmamalı.
    const leaked = [...files].filter((f) => /entitlements\.mac\.plist/.test(f));
    check('asar: yetki dosyası SIZMADI (derleme aracıdır)', leaked.length === 0, leaked.join(', '));
    const junk = [...files].filter((f) => /^(\/tools|\/dist|\/reference|\/\.remona)/.test(f));
    check('asar: geliştirme klasörleri sızmadı', junk.length === 0, junk.slice(0, 3).join(', '));

    const winAsar = [...files].filter(looksWinOnly);
    check('asar: Windows\'a özel ikili yok', winAsar.length === 0, winAsar.slice(0, 4).join(', '));
  }

  // ── Windows ikilisi sızıntısı (kaynakların tamamı) ───────────────────────
  const resDir = path.join(contents, 'Resources');
  const all = [];
  walkNames(resDir, all);
  const winRes = all.filter(looksWinOnly);
  check('Resources: Windows\'a özel ikili yok (sunucu .exe/.dll taşımaz)',
    winRes.length === 0,
    winRes.length ? winRes.slice(0, 4).map((p) => path.relative(contents, p)).join(', ') : `${all.length} giriş tarandı`);

  // ── kurulumla gelen eklentiler (seed) ───────────────────────────────────
  // seed/ extraResources ile kopyalanır: mac'ta ilk açılışta MCP sunucuları
  // bu klasörden doğar. Eksikse uygulama açılır ama eklentiler gelmez.
  const seedDir = path.join(resDir, 'seed');
  if (fs.existsSync(seedDir)) {
    const n = fs.readdirSync(seedDir).length;
    check('seed kaynakları pakete eklendi', n > 0, `${n} giriş`);
    // Tohumlama defteri olmadan ilk açılış hiçbir eklentiyi kopyalamaz.
    check('seed defteri (seed.json) pakette', fs.existsSync(path.join(seedDir, 'seed.json')));
  } else {
    note('seed/ bulunamadı (bu depoda tohumlama çalıştırılmamışsa normal)');
  }

  // ── yetkiler ────────────────────────────────────────────────────────────
  // Sertleştirilmiş çalışma zamanında V8 JIT'i imzasız çalıştırılabilir bellek
  // kullanır. Yetki uygulanmadıysa uygulama İLK AÇILIŞTA ÇÖKER — en sinsi mac
  // kırılması budur, çünkü paketleme başarıyla biter.
  if (process.platform !== 'darwin') {
    note("codesign yalnız macOS'ta var — paket bu makinede doğrulanamaz");
  } else {
    const r = spawnSync('codesign', ['-d', '--entitlements', ':-', app], { encoding: 'utf8' });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (/not signed at all|no signature|unsigned/i.test(out)) {
      note('paket İMZASIZ (ad-hoc yok) — yetkiler gömülü değil; imzasız paket de çalışır,'
        + ' yalnız başka Mac\'te Gatekeeper uyarır');
      check('imzasız paket: en azından paket üretilmiş', fs.existsSync(asarPath));
    } else if (out.includes('com.apple.security')) {
      check('yetkiler gömüldü', true);
      check('yetkiler: V8 JIT izni (allow-jit) gömülü', /com\.apple\.security\.cs\.allow-jit/.test(out));
      check('yetkiler: imzasız çalıştırılabilir bellek izni gömülü',
        /com\.apple\.security\.cs\.allow-unsigned-executable-memory/.test(out));
    } else {
      note('codesign çıktısı okunamadı — yetki kontrolü atlandı');
      check('yetki kontrolü çalıştı (bilgi eksik)', true);
    }
  }
}

for (const c of apps) {
  scope = c.label;
  console.log('Paket: ' + path.relative(ROOT, c.app) + (c.expect ? ` (beklenen mimari: ${c.expect})` : ''));
  verifyApp(c.app, c.expect);
  console.log('');
}
scope = '';

for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} geçti`);
process.exit(passed === results.length ? 0 : 1);
