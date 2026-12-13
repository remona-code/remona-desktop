// reMona — video yolları (TEK kaynak; Electron bilmez).
//
// Neden ayrı modül: aynı çözüm dört yerde gerekiyor — ana süreç servisi,
// worker (kendi bundle'ını bulmak için), paketleme betiği ve denetim.
// Yol mantığı kopyalandığında ilk kırılan şey sessiz olur: Chrome bulunamaz,
// Remotion hata vermez, kendi kopyasını İNDİRİR. "Paketledim ama ilk render'da
// internet istiyor" arızasının tek sebebi budur. Bu yüzden yol tek yerde
// hesaplanır ve `check:vidrender` bunun şeklini doğrular.
//
// Tüm fonksiyonlar `opts` ile platform/arch/kök enjekte edilebilir: denetim
// üç platformu makine değiştirmeden sınar.
'use strict';

const fs = require('fs');
const path = require('path');

const basePaths = require('../paths');

// Proje kimliği DOSYA ADI olur; bu yüzden katı. `..`, `/`, sürücü harfi ve
// boşluk kabul edilmez — kimlik bir yol bileşeni değil, bir addır.
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function isValidId(value) {
  return typeof value === 'string' && ID_RE.test(value);
}

// ─────────────────────────────────────────────────── platform düzeni ----
// Compositor (Rust+FFmpeg) ile tarayıcı AYRI adlandırılır ve karıştırılmamalı:
// compositor `win32-x64-msvc`, tarayıcı `win64`. İkisini tek sabite indirmek
// Linux/macOS paketinde yanlış dizin üretir.
function platformLayout(opts) {
  const o = opts || {};
  const platform = o.platform || process.platform;
  const arch = o.arch || process.arch;

  if (platform === 'win32' && arch === 'x64') {
    return { platformDir: 'win64', executableName: 'chrome-headless-shell.exe', compositorTag: 'win32-x64-msvc' };
  }
  if (platform === 'win32' && arch === 'arm64') {
    return { platformDir: 'win64', executableName: 'chrome-headless-shell.exe', compositorTag: 'win32-arm64-msvc' };
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return { platformDir: 'mac-arm64', executableName: 'chrome-headless-shell', compositorTag: 'darwin-arm64' };
  }
  if (platform === 'darwin' && arch === 'x64') {
    return { platformDir: 'mac-x64', executableName: 'chrome-headless-shell', compositorTag: 'darwin-x64' };
  }
  if (platform === 'linux' && arch === 'arm64') {
    return { platformDir: 'linux-arm64', executableName: 'headless_shell', compositorTag: 'linux-arm64-gnu' };
  }
  if (platform === 'linux' && arch === 'x64') {
    // glibc/musl ayrımı PAKETLEME kararıdır; çalışma anında seçilmez.
    return { platformDir: 'linux64', executableName: 'chrome-headless-shell', compositorTag: 'linux-x64-gnu' };
  }
  return null;
}

// ─────────────────────────────────────────────────────── veri dizini ----
// Çıktılar ve önbellek userData altında: proje klasörünü şişirmez, yedekleme
// kapsamına istemeden girmez. Projeler ise çalışma alanında (kullanıcı onları
// görür, sürümler, paylaşır).
function videoRoot(opts) {
  return path.join(basePaths.dataDir(opts), 'video');
}

function dirs(opts) {
  const root = videoRoot(opts);
  return {
    root,
    out: path.join(root, 'out'),
    stills: path.join(root, 'stills'),
    cache: path.join(root, 'cache'),
  };
}

function ensureDirs(opts) {
  const d = dirs(opts);
  for (const key of ['root', 'out', 'stills', 'cache']) {
    fs.mkdirSync(d[key], { recursive: true });
  }
  return d;
}

// ─────────────────────────────────────────────────────────── projeler ----
function projectsRoot(workspaceRoot) {
  return path.join(workspaceRoot, '.remona', 'video');
}

function projectDir(workspaceRoot, id) {
  if (!isValidId(id)) throw new Error(`geçersiz proje kimliği: ${id}`);
  return path.join(projectsRoot(workspaceRoot), id);
}

function projectFile(workspaceRoot, id) {
  return path.join(projectDir(workspaceRoot, id), 'project.json');
}

function assetsDir(workspaceRoot, id) {
  return path.join(projectDir(workspaceRoot, id), 'assets');
}

// Proje yolunun kökün ALTINDA kaldığını doğrular. Kimlik zaten katı; bu kapı
// ikinci savunma (ileride başka alanlardan yol gelebilir).
function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ───────────────────────────────────────────────────── paket yolları ----
// Geliştirmede bundle depoda (`video/bundle`), pakette `resources/video-bundle`.
function bundleDir(opts) {
  const o = opts || {};
  if (o.isPackaged) {
    const resources = o.resourcesPath || process.resourcesPath;
    return path.join(resources, 'video-bundle');
  }
  return path.join(o.repoRoot || path.join(__dirname, '..', '..'), 'video', 'bundle');
}

// Player kabuğunun derlenmiş dizini. DİKKAT: `videoRoot` VERİ dizinidir
// (userData altında çıktı/still/önbellek); panel kökü ise UYGULAMA dizinidir.
// İkisini karıştırmak sunucuyu `<userData>/…/video/player-dist` içinde dosya
// arattırır ve önizleme hiç açılmaz (canlı kapı bu karışmayı yakaladı).
function playerDistDir(opts) {
  const o = opts || {};
  if (o.isPackaged) {
    const resources = o.resourcesPath || process.resourcesPath;
    return path.join(resources, 'video', 'player-dist');
  }
  return path.join(o.repoRoot || path.join(__dirname, '..', '..'), 'video', 'player-dist');
}

// İç içe düzen (Remotion `template-electron/src/packaged-browser.ts:100-107`):
//   <resources>/remotion-browser/<platformDir>/chrome-headless-shell-<platformDir>/<exe>
// DÜZ yol vermek sessiz yeniden indirmeye yol açar; bu yüzden tek yardımcı.
function browserExecutable(opts) {
  const o = opts || {};
  if (!o.isPackaged) return undefined;
  const layout = platformLayout(o);
  if (!layout) return undefined;
  const resources = o.resourcesPath || process.resourcesPath;
  const exe = path.join(
    resources, 'remotion-browser', layout.platformDir,
    `chrome-headless-shell-${layout.platformDir}`, layout.executableName,
  );
  return fs.existsSync(exe) ? exe : undefined;
}

// Runtime dizini: pakette `resources/video` (extraResources ile taşınır),
// geliştirmede depodaki `video/`.
//
// Neden `app.asar.unpacked` DEĞİL: electron-builder `node_modules`'ı `files`
// desenleriyle taşımaz (kendi yönetir) — oraya koymak sessizce kayboluyordu,
// ölçüldü. Ayrıca asar içindeki bir binary çalıştırılamaz; extraResources
// gerçek dosya bırakır ve işçinin `node_modules` çözümlemesi de bu ağacı
// yukarı doğru bulur.
function runtimeDir(opts) {
  const o = opts || {};
  if (o.isPackaged) {
    const resources = o.resourcesPath || process.resourcesPath;
    return path.join(resources, 'video');
  }
  return path.join(o.repoRoot || path.join(__dirname, '..', '..'), 'video');
}

// Compositor (ffmpeg/ffprobe/remotion.exe) `runtimeDir/node_modules` altında.
// Kök `node_modules`'a bakan eski yol dosyayı bulamaz, Remotion da sessizce
// kendi binary'sini aramaya düşer. Adaylar sırayla denenir.
function binariesDirectory(opts) {
  const o = opts || {};
  if (!o.isPackaged) return null;
  const layout = platformLayout(o);
  if (!layout) return null;
  const resources = o.resourcesPath || process.resourcesPath;
  const pkg = `compositor-${layout.compositorTag}`;
  const candidates = [
    // Paket düzeni (extraResources → resources/video).
    path.join(runtimeDir(o), 'node_modules', '@remotion', pkg),
    // Eski asar-unpack düzeni (kullanılmıyor, geriye dönük).
    path.join(resources, 'app.asar.unpacked', 'video', 'node_modules', '@remotion', pkg),
    path.join(resources, 'app.asar.unpacked', 'node_modules', '@remotion', pkg),
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch { /* erişilemeyen aday atlanır */ }
  }
  return candidates[0];
}

// ─────────────────────────────────────────────────────── çıktı adı ----
// Çıktı adını ÇAĞIRAN seçmez: aksi hâlde model ya da arayüz `../` ile
// istediği yere yazdırabilirdi. Zaman damgası çakışmayı önler.
function stamp(date) {
  const d = date || new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function outputFile(outDir, projectId, ext, date) {
  const id = isValidId(projectId) ? projectId : 'proje';
  const e = String(ext || 'mp4').replace(/[^a-z0-9]/gi, '') || 'mp4';
  return path.join(outDir, `${id}-${stamp(date)}.${e}`);
}

module.exports = {
  ID_RE,
  isValidId,
  platformLayout,
  videoRoot,
  dirs,
  ensureDirs,
  projectsRoot,
  projectDir,
  projectFile,
  assetsDir,
  isInside,
  bundleDir,
  playerDistDir,
  runtimeDir,
  browserExecutable,
  binariesDirectory,
  outputFile,
  stamp,
};
