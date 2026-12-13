#!/usr/bin/env node
// reMona — macOS TAŞINABİLİRLİK denetimi (Electron'suz, AĞSIZ, HEPSİ platformda koşar).
//
// Bu denetim WINDOWS'ta da koşar. mac'e özgü hiçbir yol KALICI olarak
// değiştirilmez: ya dosya/bağımlılık enjeksiyonu kullanılır (paths.js deseni)
// ya da mac'te çalışan kodun VAR OLIP OLMADIĞI kaynaktan okunur. "Burada mac
// yolu yazılı" demek, "mac'te çalışır" demek değildir — buradaki maddeler
// yalnız kodu ve sözleşmeyi doğrular, gerçek mac koşumu CI'da (bkz.
// .github/workflows/build-macos.yml) yapılır.
//
// Kapsam:
//   A) paketleme: dmg+zip hedefleri, ikon (.icns türetilebilir mi), kategori,
//      hardenedRuntime + yetki dosyası (JIT izni olmadan mac'ta AÇILMAZ),
//      dmg içeriğinde /Applications bağı, ürün kimliği
//   B) mac paketlemesi ASLA .md/.md yok: mac.css uygulama paketine giriyor mu
//   C) ana süreç: pencere kromu, menü kurulumu (mac'ta menü YOKSA ⌘Q/⌘C/⌘V
//      çalışmaz), dock activate, platform rozeti
//   D) preload → <html data-os="darwin"> → renderer/mac.css zinciri
//   E) terminal kabuk çözümü (mac: SHELL yoksa zsh; fish reddedilir; Linux)
//   F) güncelleyici kapısı (mac'ta Windows .exe indirilmez)
//   G) Cmd tuşu eşitliği (yalnız değiştirdiğimiz yüzeyler)
//   I) modele giden POSIX kabuk sözleşmesi (mac'te bu metin kullanılır;
//      $VAR kaybolursa model "variables are ." görür) ve paketlenme sırası
//
// Kullanım: node tools/mac-check.mjs        (bitince PASS/FAIL)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const check = (name, cond, extra = '') => (cond ? ok : bad)(name, extra);
// `note` yalnız bilgilendirir ve sayıya girmez (ör. git kökü bulunamadı).
const note = (msg) => console.log('  · ' + msg);

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));
const mainSrc = read('main.js');
const preloadSrc = read('preload.js');
const htmlSrc = read(path.join('renderer', 'index.html'));
const macCss = read(path.join('renderer', 'mac.css'));
const termSrc = read(path.join('providers', 'terminal.js'));
const sideSrc = read(path.join('renderer', 'sidedock.js'));
const updaterSrc = read('updater.js');

const mac = pkg.build && pkg.build.mac;

// ── A. paketleme ─────────────────────────────────────────────────────────────
check('build.mac tanımlı', !!mac);
if (mac) {
  const targets = (mac.target || []).map((t) => (typeof t === 'string' ? t : t.target));
  check('mac hedefleri: dmg + zip', targets.includes('dmg') && targets.includes('zip'), targets.join(', '));
  for (const t of targets) {
    const spec = (mac.target || []).find((x) => (typeof x === 'string' ? x : x.target) === t);
    const arch = Array.isArray(spec && spec.arch) ? spec.arch : [];
    check(`mac/${t}: arm64 + x64 (Apple Silicon ve Intel)`, arch.includes('arm64') && arch.includes('x64'), arch.join(', '));
  }
  check('mac kategorisi tanımlı', !!mac.category, mac.category || '—');

  // .icns yoksa electron-builder ikonu png'den ÜRETİR; bunun için png en az
  // 512×512 olmalı (assets/icon.png 1024×1024).
  const iconRel = mac.icon || 'build/icon.png';
  const iconAbs = path.join(ROOT, iconRel);
  check('mac ikon dosyası var', fs.existsSync(iconAbs), iconRel);
  if (fs.existsSync(iconAbs) && /\.png$/i.test(iconRel)) {
    const b = fs.readFileSync(iconAbs);
    const w = b.readUInt32BE(16);
    const h = b.readUInt32BE(20);
    check('mac ikonu .icns türetilebilir (png ≥ 512×512)', w >= 512 && h >= 512, `${w}×${h}`);
  }

  // Sertleştirilmiş çalışma zamanı: V8 JIT'i imzasız çalıştırılabilir bellek
  // kullanır; allow-jit yoksa uygulama mac'ta İLK AÇILIŞTA ÇÖKER.
  check('mac: hardenedRuntime açık', mac.hardenedRuntime === true);
  for (const key of ['entitlements', 'entitlementsInherit']) {
    const rel = mac[key];
    check(`mac: ${key} tanımlı ve dosya var`, !!rel && fs.existsSync(path.join(ROOT, rel)), rel || '—');
  }
  const ent = mac.entitlements && fs.existsSync(path.join(ROOT, mac.entitlements))
    ? read(mac.entitlements) : '';
  check('yetkiler: V8 JIT izni (allow-jit) VAR',
    /com\.apple\.security\.cs\.allow-jit/.test(ent) && /<true\s*\/>/.test(ent));
  check('yetkiler: imzasız çalıştırılabilir bellek izni VAR',
    /com\.apple\.security\.cs\.allow-unsigned-executable-memory/.test(ent));
  check('yetkiler: yerel ağ geçidi için network.server VAR',
    /com\.apple\.security\.network\.server/.test(ent));
  check('yetkiler: sağlayıcı çağrıları için network.client VAR',
    /com\.apple\.security\.network\.client/.test(ent));
  check('mac: artifactName sürüm + mimari taşır', /\$\{version\}/.test(mac.artifactName || '') && /\$\{arch\}/.test(mac.artifactName || ''), mac.artifactName || '—');
}

// dmg kurulum görünümü: kullanıcı uygulamayı Applications klasörüne SÜRÜKLER.
const dmg = (pkg.build && pkg.build.dmg) || {};
const apps = (dmg.contents || []).some((c) => c.type === 'link' && /Applications/.test(String(c.path || '')));
check('dmg: /Applications bağı var (sürükle-bırak kurulum)', apps);
check('dmg görünümü boyutlandırılmış', !!(dmg.window && dmg.window.width), JSON.stringify(dmg.window || {}));

check('mac: ürün kimliği tanımlı (bundle id)', !!(pkg.build && pkg.build.appId), (pkg.build && pkg.build.appId) || '—');

// ── B. uygulama paketine giden dosyalar ──────────────────────────────────────
const files = pkg.build && pkg.build.files;
check('paketleme: renderer/**/* listede (mac.css de gider)', Array.isArray(files) && files.includes('renderer/**/*'));
check('paketleme: preload.js listede', Array.isArray(files) && files.includes('preload.js'));
check('paketleme: ana giriş main.js listede', Array.isArray(files) && files.includes('main.js'));
// build/ yalnız DERLEME zamanı dosyasıdır (yetkiler); uygulama paketine girmemeli.
check('paketleme: yetki dosyası uygulama paketine SIZMAZ', !(Array.isArray(files) && files.some((f) => /^build\//.test(String(f)))));

// ── C. ana süreç: pencere kromu, menü, dock ─────────────────────────────────
check('main: IS_MAC platform sabiti tanımlı', /const IS_MAC = process\.platform === 'darwin';/.test(mainSrc));
check('main: pencere başlığı mac için hiddenInset, gerisi hidden',
  /titleBarStyle:\s*IS_MAC\s*\?\s*'hiddenInset'\s*:\s*'hidden'/.test(mainSrc));
check('main: titleBarOverlay yalnız mac DIŞINDA uygulanır',
  /\.\.\.\(IS_MAC \? \{\} : \{ titleBarOverlay:/.test(mainSrc));
check('main: pencereye platform rozeti argümanı verilir',
  /additionalArguments:\s*\['--remona-os=' \+ process\.platform\]/.test(mainSrc));

check('main: installPlatformMenu kurallı', /function installPlatformMenu\(\)/.test(mainSrc));
// Menü sıfırlaması merkezî olmalı: `whenReady` doğrudan
// setApplicationMenu(null) çağırmamalı, tek doğruluk kaynağı installPlatformMenu.
check('main: açılışta menü kurulumu merkezî (installPlatformMenu çağrılır)',
  /^\s*(?:if\s*\(IS_MAC\)\s*)?installPlatformMenu\(\);/m.test(mainSrc));
check('main: menü sıfırlama TEK yerde (platform dalı içinde)',
  (mainSrc.match(/Menu\.setApplicationMenu\(null\)/g) || []).length === 1,
  `${(mainSrc.match(/Menu\.setApplicationMenu\(null\)/g) || []).length} çağrı`);
check('main: mac dışında menü yine yok', /if \(!IS_MAC\) \{\s*Menu\.setApplicationMenu\(null\);/.test(mainSrc));
check('main: mac menüsü Düzenle: kes/kopyala/yapıştır/tümünü seç',
  /role: 'cut'/.test(mainSrc) && /role: 'copy'/.test(mainSrc)
  && /role: 'paste'/.test(mainSrc) && /role: 'selectAll'/.test(mainSrc));
check('main: mac menüsü uygulama menüsü (kapat/quit + gizle)',
  /role: 'quit'/.test(mainSrc) && /role: 'hide'/.test(mainSrc));
check('main: pencere menüsü kapatabiliyor (⌘W)', /role: 'close'/.test(mainSrc));
// ⌘M sesli dikte, ⌘P palet, ⌘J terminal, ⌘N yeni sohbet, ⌘K arama, ⌘, ayarlar.
// Menü hızlandırıcısı bir tuşu yutarsa renderer onu bir daha görmez.
check('main: mac menüsünde minimize (⌘M) YOK — sesli dikte ile çakışırdı',
  !/role: 'minimize'/.test(mainSrc));
check('main: menüde uygulama kısayolu (accelerator) tanımlanmamış',
  !/accelerator:/.test(mainSrc));
check('main: Hakkında paneli ürün adı/sürümüyle', /setAboutPanelOptions\(\{\s*applicationName: N/.test(mainSrc));

check('main: dock activate ile pencere geri gelir', /app\.on\('activate'/.test(mainSrc));
check('main: pencere kapanınca mac\'ta uygulama yaşar',
  /app\.on\('window-all-closed'[\s\S]{0,120}process\.platform !== 'darwin'\) app\.quit\(\);/.test(mainSrc));

// ── D. preload → data-os → mac.css zinciri ──────────────────────────────────
check('preload: --remona-os argümanını okur', /--remona-os=/.test(preloadSrc));
check('preload: <html data-os> yazar', /setAttribute\('data-os'/.test(preloadSrc));
check('index.html: mac.css bağlı', /href="mac\.css"/.test(htmlSrc));
check('mac.css: yalnız mac için dallanır', /html\[data-os="darwin"\]/.test(macCss));
check('mac.css: trafik ışıkları için başlık çubuğu sola ötelenir',
  /html\[data-os="darwin"\] #titlebar[\s\S]{0,120}padding-left/.test(macCss));
check('mac.css: Windows\'ın sağ boşluğu (tb-spacer) mac\'te kaldırılır',
  /html\[data-os="darwin"\] \.tb-spacer[\s\S]{0,80}display: none/.test(macCss));

// ── E. terminal kabuk çözümü (mac yolu enjekte edilerek) ────────────────────
const term = require(path.join(ROOT, 'providers', 'terminal.js'));
const REAL = new Set(['/bin/zsh', '/bin/bash', '/bin/sh']);
const mk = (platform, env, extra = []) => ({ platform, env, exists: (p) => REAL.has(p) || extra.includes(p) });

const macAuto = term.shellFor('auto', mk('darwin', {}));
check('mac: SHELL yokken zsh seçilir (macOS varsayılanı, bash 3.2 değil)',
  macAuto.file === '/bin/zsh' && macAuto.label === 'zsh', `${macAuto.file} (${macAuto.label})`);
check('mac: geçerli SHELL korunur', term.shellFor('auto', mk('darwin', { SHELL: '/bin/bash' })).file === '/bin/bash');
check('mac: POSIX dışı kabuk reddedilir (fish sözdizimi bu sözleşmenin dışında)',
  term.shellFor('auto', mk('darwin', { SHELL: '/opt/homebrew/bin/fish' })).file === '/bin/zsh');
check('mac: diskte olmayan SHELL sessizce hata vermez, geçerli kabağa düşer',
  term.shellFor('auto', mk('darwin', { SHELL: '/eski/yol/zsh' })).file === '/bin/zsh');
check('mac: yalnız /bin/sh varsa çalışan kabuk seçilir',
  term.shellFor('auto', { platform: 'darwin', env: {}, exists: (p) => p === '/bin/sh' }).file === '/bin/sh');
const macCmd = term.shellFor('cmd', mk('darwin', {}));
check('mac: cmd/powershell isteği gerçek kabuğa düşer ve sebebi bildirilir',
  macCmd.key === 'sh' && macCmd.fallbackFrom === 'cmd', `${macCmd.key}/${macCmd.fallbackFrom}`);
check('linux: SHELL yokken bash', term.shellFor('auto', mk('linux', {})).file === '/bin/bash');
check('mac: kabuk listesi dışa açıldı (denetim için)', Array.isArray(term.POSIX_SHELL_NAMES) && term.POSIX_SHELL_NAMES.includes('zsh'));

// Windows yolu DEĞİŞMEMELİ: bu denetim mac için, cmd için değil.
// PTY'ye geçişte `auto` resmî ZCode sırasını izler: pwsh → powershell →
// ComSpec → cmd. Bu makinede Windows PowerShell kurulu olduğu için auto
// powershell'e çözülür; cmd AÇIKÇA istendiğinde yol ve UTF-8 bayrağı korunur.
const winShell = term.shellFor('auto', { platform: 'win32', env: process.env });
check('win32: auto resmî sırayı izliyor (powershell → cmd)',
  ['powershell', 'cmd'].includes(winShell.key) && /\.exe$/i.test(winShell.file), `${winShell.key}:${winShell.file}`);
const winCmd = term.shellFor('cmd', { platform: 'win32', env: process.env });
check('win32: cmd yolu olduğu gibi duruyor', winCmd.key === 'cmd' && /\.exe$/i.test(winCmd.file), winCmd.file);
check('win32: cmd UTF-8 kod sayfasını başlatıyor',
  Array.isArray(winCmd.args) && winCmd.args.join(' ').includes('chcp 65001'), JSON.stringify(winCmd.args));
check('win32: komut satırı terminal.js içinde korunuyor', /chcp 65001>nul/.test(termSrc));

// ── F. güncelleyici kapısı ──────────────────────────────────────────────────
check('updater: platform kabiliyeti sözleşmede', /const supported = deps\.supported/.test(updaterSrc));
check('updater: desteklenmeyen platformda ağa çıkılmaz (check içinde kapı)',
  /if \(!supported\) \{[\s\S]{0,400}state\.updateAvailable = false;/.test(updaterSrc));
check('updater: indirme ve kurulum kapıdan geçer',
  /async function download\(\)[\s\S]{0,160}if \(!supported\)/.test(updaterSrc)
  && /async function install\(\)[\s\S]{0,160}if \(!supported\)/.test(updaterSrc));
{
  // İşlevsel: darwin'de akış kapalı, hiçbir ağ isteği ve kurulum dosyası yok.
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-mac-check-'));
  try {
    const { createUpdater } = require(path.join(ROOT, 'updater.js'));
    let requests = 0;
    const updater = createUpdater({
      dir,
      current: '0.9.0',
      packaged: true,
      platform: 'darwin',
      fetchImpl: async () => { requests++; throw new Error('ağa çıkılmamalıydı'); },
      log: () => {},
    });
    updater.load();
    const s = await updater.check({ force: true });
    check('mac: otomatik güncelleme kapalı', s.supported === false && s.updateAvailable === false && s.status === 'idle', `${s.status}/${s.supported}`);
    check('mac: denetim ağa çıkmadı', requests === 0, `${requests} istek`);
    const d = await updater.download();
    const i = await updater.install();
    check('mac: .exe indirilmez, kurulum başlatılmaz', d.ok === false && i.ok === false, String(d.error));
    check('mac: diskte kurulum dosyası yok',
      !fs.existsSync(path.join(dir, 'updates')) || fs.readdirSync(path.join(dir, 'updates')).length === 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── G. Cmd tuşu eşitliği ────────────────────────────────────────────────────
check('sidedock: Cmd (metaKey) kenar paneli kısayolunu da kabul eder',
  /const mod = e\.ctrlKey \|\| e\.metaKey;[\s\S]{0,160}mod && e\.altKey/.test(sideSrc));

// ── H. CI iş akışı ──────────────────────────────────────────────────────────
// Bağımsız remona-desktop deposu kendi `.github/workflows/build-macos.yml`
// iş akışını kökünde taşır.
const wfPath = path.join(ROOT, '.github', 'workflows', 'build-macos.yml');
check('CI: macOS derleme iş akışı var', fs.existsSync(wfPath),
  path.relative(ROOT, wfPath) || path.basename(wfPath));
if (fs.existsSync(wfPath)) {
  const wf = fs.readFileSync(wfPath, 'utf8');
  // Koşucu etiketi ya doğrudan yazılır ya da mimari matrisinden gelir (her
  // mimari kendi ana makinesinde derlenir). Matris yolunda etiketler aşağıda
  // ayrıca denetlenir; burada aranan tek şey "iş bir macOS koşucusuna gidiyor".
  check('CI: macOS koşucusunda çalışır (etiket doğrudan ya da matristen)',
    /runs-on:\s*macos-/.test(wf) || /runs-on:\s*\$\{\{\s*matrix\./.test(wf));
  check('CI: dmg + zip üretir', /build:mac/.test(wf));
  check('CI: dmg çıktısı artefakt olarak yüklenir', /upload-artifact/.test(wf) && /\.dmg/.test(wf));
  // İş akışının ÇAĞIRDIĞI her tools/*.mjs gerçekten var olmalı. Burada gerçek bir
  // hata vardı: iş akışı `tools/mac-pkg-check.mjs` çağırıyordu, dosya ise
  // `tools/mac-pkg-verify.mjs` idi — mac paketlemesi "İçerik denetimi" adımında
  // çöküyordu ve hiçbir denetim bunu yakalamıyordu (yol adı denetimi, wiring
  // denetimi ve doğrulayıcının kendisi package.json'a bağlı değil).
  const wfTools = [...wf.matchAll(/tools\/[\w.-]+\.mjs/g)].map(m => m[0]);
  const wfMissing = [...new Set(wfTools)].filter(t => !fs.existsSync(path.join(ROOT, t)));
  check(`CI: çağırdığı ${new Set(wfTools).size} betiğin tümü diskte var`,
    wfTools.length > 0 && wfMissing.length === 0,
    wfMissing.length ? 'eksik: ' + wfMissing.join(', ') : [...new Set(wfTools)].join(', '));

  // ── iş akışı gerçekten koşabilir mi? ───────────────────────────────────────
  // Buraya kadar olan maddeler dosyanın VAR OLMASI'nı ve birkaç metni
  // denetliyordu. Oysa macOS iş akışını çalıştıran tek şey koşucu + doğru
  // dizindir; ikisi de "dosya doğru yazılmış" olmakla ilgisi yok.
  check('CI: uygulama dizini çalışma anında çözülüyor (kökte ya da alt dizinde)',
    /APP_DIR=/.test(wf) && /env\.APP_DIR/.test(wf),
    'reMona kökte de desktop/ altında da çalışabilmeli');

  // YAML ayrıştırma: ayrıştırılamayan bir iş akışı GitHub'da hiç görünmez —
  // "dosya var" denetimi bunu kaçırır.
  let doc = null;
  try {
    const yaml = require('js-yaml');
    doc = yaml.load(wf);
    const jobs = (doc && doc.jobs) || {};
    check('CI: iş akışı geçerli YAML ve macOS işi tanımlı',
      !!jobs.macos && !!jobs.macos.steps, Object.keys(jobs).join(', ') || 'iş yok');
  } catch (e) {
    bad('CI: iş akışı geçerli YAML', String(e.message).split('\n')[0]);
  }

  if (doc && doc.jobs && doc.jobs.macos && Array.isArray(doc.jobs.macos.steps)) {
    const steps = doc.jobs.macos.steps;
    // Uygulamanın içinde çalışan adımlar working-directory taşımalı. Bu satır
    // atlanırsa iş akışı uygulamanın kökte olduğu varsayar; bu monorepoda
    // uygulama desktop/ altında olduğu için "npm ci" kökte çalışır ve
    // ELECTRON-BUILDER'I TÜM EKLENTİLERİYLE BİRLİKTE PAKETLER (sessiz felaket).
    //
    // Desen KOMUT KONUMUNU arar (satır başı ya da boşluktan sonra), düz metni
    // değil: "Uygulama dizinini çöz" adımı kökte koşmak ZORUNDADIR ve içinde
    // `grep -q '"electron-builder"'` geçer — düz metin araması onu yanlışlıkla
    // "dizinsiz derleme adımı" sayardı.
    const inApp = steps.filter((s) => typeof s.run === 'string'
      && /(^|\s)(npm ci|npm run |npx |electron-builder|node tools\/)/m.test(s.run));
    const stray = inApp.filter((s) => !s['working-directory']);
    check('CI: uygulama içinde çalışan her adım working-directory taşıyor',
      inApp.length > 0 && stray.length === 0,
      stray.length
        ? `dizinsiz: ${stray.map((s) => s.name || '(adsız)').join(', ')}`
        : `${inApp.length} adım`);
    check('CI: çıktı toplama adımı uygulama dizinini hesaba katıyor',
      /\$APP_DIR\/dist/.test(wf), '$APP_DIR/dist');
    const upload = steps.find((s) => String(s.uses || '').includes('upload-artifact'));
    // Konu yalnız DEĞER'dir ("path:" öneki YAML'da ayrı bir anahtardır), bu
    // yüzden önek değil tam eşleşme aranır.
    check('CI: artefakt yolu depo köküne göre sabit (out-mac/)',
      !!upload && /^out-mac\/$/.test(String((upload.with || {})['path'] || '')),
      upload ? String((upload.with || {})['path'] || '(yok)') : 'upload-artifact adımı yok');

    // ── mimari matrisi ve koşucu etiketleri ──────────────────────────────────
    // Mac paketi mimariye bağlıdır: yanlış mimarideki .app karşı Mac'ta hiç
    // açılmaz. Bu yüzden her mimari KENDİ ana makinesinde derlenmeli (tek
    // koşucuda iki mimari üretmek, pakete bir gün yerel ikili girerse yanlış
    // mimariyi sessizce paketler) ve koşucu etiketi GEÇERLİ olmalıdır.
    // `macos-13` 12.2025'te emekliye ayrıldı ve işleri düşürdü; etiket tazeliği
    // bu yüzden denetlenir — emekli bir etiket yoksa iş akışı hiç koşmaz.
    const matrix = (doc.jobs.macos.strategy || {}).matrix || {};
    const inc = Array.isArray(matrix.include) ? matrix.include : [];
    const labelOk = /^(macos-15|macos-26|macos-15-intel|macos-26-intel|macos-latest)$/;
    const runners = inc.map((x) => String(x.runner || ''));
    check('CI: her mimari kendi koşucusunda derleniyor (arm64 + x64)',
      inc.some((x) => x.arch === 'arm64') && inc.some((x) => x.arch === 'x64'),
      inc.map((x) => `${x.arch}@${x.runner}`).join(' · ') || 'matris yok');
    check('CI: koşucu etiketleri geçerli (macos-13 emekli, macos-14 emeklilikte)',
      runners.length > 0 && runners.every((r) => labelOk.test(r)), runners.join(', ') || 'etiket yok');
    const archScripts = inc.map((x) => String(x.script || ''));
    const missingScript = archScripts.filter((s) => s && !pkg.scripts[s]);
    check('CI: mimari başına ayrı derleme betiği var (çapraz derleme yok)',
      archScripts.every(Boolean) && missingScript.length === 0,
      missingScript.length ? "package.json'da yok: " + missingScript.join(', ') : archScripts.join(', '));
  }
}

// Bağımsız uygulama kökünde `.github/workflows/build-macos.yml` yer almalı.
{
  const wfRel = path.join('.github', 'workflows', 'build-macos.yml');
  check('CI: iş akışı uygulama kökünde (.github/workflows/build-macos.yml)',
    fs.existsSync(path.join(ROOT, wfRel)), wfRel);
}

// ── I. modele giden kabuk sözleşmesi ────────────────────────────────────────
// macOS'ta ajanın terminali zsh'tir ve modele giden sözleşme POSIX dosyasından
// gelir. Bu dosya SEVK EDİLMEDİĞİ sürece sözleşme boş kalır ve satır içi yedek
// metne sessizce düşer.
const contractPath = path.join(ROOT, 'prompts', 'shell-contract.posix.md');
check('mac: POSIX kabuk sözleşmesi dosyası var', fs.existsSync(contractPath), 'prompts/shell-contract.posix.md');
if (fs.existsSync(contractPath)) {
  const posixContract = fs.readFileSync(contractPath, 'utf8');
  // $VAR burada GERÇEKTEN kaybolmuştu: dosyada "variables are ." yazıyordu.
  // Windows bunu fark etmez (win32 sözleşmesini kullanır) ama mac/Linux'da
  // model değişken sözlüğünü boş görür ve tools/agentprompt-check.mjs kırmızı olur.
  check('sözleşme: $VAR tanımı yerinde (mac\'te model boş sözlük görmemeli)',
    /[Vv]ariables are \$VAR/.test(posixContract));
  check('sözleşme: /bin/sh son çare olarak anılıyor', posixContract.includes('/bin/sh'));
  check('sözleşme: macOS varsayılanı zsh olarak anılıyor (terminal de öyle açılır)',
    /macOS: zsh/.test(posixContract) && posixContract.includes('/bin/zsh'));
  check('sözleşme: Homebrew\'ın iki yolu (Apple Silicon / Intel) anılıyor',
    posixContract.includes('/opt/homebrew') && posixContract.includes('/usr/local'));
  check('sözleşme: BSD userland tuzakları anılıyor (cp -a / sed -i / date -d yok)',
    /cp -a/.test(posixContract) && /sed -i/.test(posixContract) && /date -d/.test(posixContract));
  check('sözleşme: büyük/küçük harf DUYARSIZ dosya sistemi anılıyor (APFS)',
    /case-INSENSITIVE/.test(posixContract));
  check('sözleşme: Windows sözlüğü açıkça yasaklanıyor (cmd/PowerShell yok)',
    /no cmd\.exe and no PowerShell/i.test(posixContract));
}
// Sözleşme uygulama paketine GİRMELİ. `files` içinde önce "!**/*.md" tüm
// .md'leri eliyor, sonra "prompts/**/*.md" geri alıyor; electron-builder'da
// SONRAKİ kural kazanır, ama bu sıra tersine dönerse sözleşme sessizce düşer
// (paketlenmiş .app asar'ı ölçülerek doğrulandı: iki sözleşme de içeride).
const filesList = pkg.build && pkg.build.files;
const mdExclude = Array.isArray(filesList) ? filesList.indexOf('!**/*.md') : -1;
const mdInclude = Array.isArray(filesList) ? filesList.indexOf('prompts/**/*.md') : -1;
check('paketleme: prompts/*.md, "!**/*.md" SONRASINDA yeniden dahil (sözleşme düşmesin)',
  mdExclude >= 0 && mdInclude > mdExclude, `eleme@${mdExclude} dahil@${mdInclude}`);
// Ortam satırı gerçek kabuğu söylemeli: mac'te "sh" demek yanlıştı (süreç zsh).
const agentSrc = read(path.join('providers', 'agent.js'));
check('sözleşme: shellEnv() darwin\'de zsh diyor, "sh" değil',
  /process\.platform === 'darwin'\) return 'zsh/.test(agentSrc));
check('sözleşme: bash aracı açıklaması mac için zsh diyor',
  /zsh on macOS/.test(agentSrc));

// ── temizlik + özet ─────────────────────────────────────────────────────────
for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} geçti`);
process.exit(passed === results.length ? 0 : 1);