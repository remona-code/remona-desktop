// reMona — dosya biçimlendirici (ajan döngüsü `core/formatter.ts` +
// `core/formatter/builtins.ts` eşi).
//
// Yazma/düzenleme/yama sonrası dosyayı projenin KENDİ biçimlendiricisiyle
// biçimlendirir: prettier, biome, ruff, gofmt, rustfmt, clang-format…
// Yanlış biçimlendirici çalıştırmak kod bozar; bu yüzden her biçimlendirici
// kendi varlık KANITINA bakar (binary PATH'te mi, yapılandırma dosyası var
// mı, bağımlılık `package.json`'da yazıyor mu) ve kanıt yoksa DEVRE DIŞI
// kalır.
//
// ajan döngüsü ile aynı çalışma kuralı:
//   · uzantı eşleşen biçimlendiriciler SIRAYLA denenir,
//   · ilk `exitCode === 0` dönen biçimlendirici KAZANIR ve döngü BİTER,
//   · hata/çıkış kodu ≠ 0 → sonraki biçimlendiriciye geçilir (kod bozulmaz).
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const MAX_DEPTH = 40;              // findUp yukarı doğru en fazla bu kadar
const RUN_TIMEOUT_MS = 15000;      // biçimlendirici zaman aşımı
const MAX_FILE_BYTES = 16 * 1024 * 1024;

// ── dosya sistemi yardımcıları (ajan döngüsü `util/which.ts` + FSUtil eşi) ────

// findUp — `name` dosyasını verilen dizinden yukarı doğru ara; bulunanların
// TAM yollarını EN YAKINDAN uzağa doğru sırayla döner. Yapılandırma keşfi
// için bu sıra doğrudur: proje kökündeki config, üstteki config'ten önce gelir.
function findUp(name, fromDir, stopAt) {
  const out = [];
  let dir = path.resolve(fromDir || '.');
  const stop = stopAt ? path.resolve(stopAt) : null;
  for (let i = 0; i < MAX_DEPTH; i++) {
    const candidate = path.join(dir, name);
    try { if (fs.statSync(candidate).isFile()) out.push(candidate); } catch { /* yok */ }
    if (stop && dir === stop) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return out;
}

// which — binary'yi PATH'te ve yerel `node_modules/.bin` içinde ara.
// ajan döngüsü `util/which.ts` + `Npm.which` eşi: proje bağımlılıkları ÖNCE
// gelir, çünkü kullanıcının global sürümünden eski olabilir.
function which(name, fromDir) {
  const raw = String(name == null ? '' : name).trim();
  if (!raw) return '';
  const isWin = process.platform === 'win32';
  const exts = isWin ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
  const tries = isWin ? [raw, ...exts.map((e) => raw + e.toLowerCase()), ...exts.map((e) => raw + e)] : [raw];

  // 1) Yerel node_modules/.bin (yukarı doğru)
  for (const bin of findDirs(fromDir)) {
    const full = path.join(bin, 'node_modules', '.bin');
    for (const t of tries) {
      try { if (fs.statSync(path.join(full, t)).isFile()) return path.join(full, t); } catch { /* yok */ }
    }
  }
  // 2) PATH
  const entries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const e of entries) {
    for (const t of tries) {
      try { if (fs.statSync(path.join(e, t)).isFile()) return path.join(e, t); } catch { /* yok */ }
    }
  }
  return '';
}

function findDirs(fromDir) {
  const out = [];
  let dir = path.resolve(fromDir || '.');
  for (let i = 0; i < MAX_DEPTH; i++) {
    out.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return out;
}

// readJson — okunamazsa null (biçimlendirici devre dışı kalır, hata değil).
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function hasDependency(json, name) {
  if (!json || typeof json !== 'object') return false;
  for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const block = json[field];
    if (block && typeof block === 'object' && Object.prototype.hasOwnProperty.call(block, name)) return true;
  }
  return false;
}

function hasRecordKey(json, section, name) {
  const block = json && json[section];
  return !!(block && typeof block === 'object' && Object.prototype.hasOwnProperty.call(block, name));
}

// ── biçimlendirici kataloğu ────────────────────────────────────────────────

// executable(name, extensions, argv, {env}) — yalnız binary varsa çalışır
// (ajan döngüsü `executable(...)` eşi).
//
// DÖNÜŞ SÖZLEŞMESİ (ajan döngüsü `enabled: string[] | false` ile aynı): dizinin
// 0. elemanı ÇALIŞTIRILACAK BİNEDİR, kalanı argümandır. `$FILE` dosya
// yoluyla değiştirilir. Kanıt yoksa `false` → biçimlendirici devre dışı.
const executable = (name, extensions, argv, opts = {}) => ({
  name,
  binary: name,
  extensions,
  environment: opts.environment,
  // Kanıt: binary PATH'te ya da projenin node_modules/.bin içinde.
  resolve: (root) => {
    const bin = which(name, root);
    return bin ? [bin].concat(argv) : false;
  },
});

// configFormatter(name, extensions, argv, {configFiles, env}) — yapılandırma
// dosyası YUKARI doğru aranır, bulunursa binary gerekir.
const configFormatter = (name, extensions, argv, configs, opts = {}) => ({
  name,
  binary: opts.binary || name,
  extensions,
  environment: opts.environment,
  resolve: (root) => {
    if (!configs.some((c) => findUp(c, root).length)) return false;
    const bin = which(opts.binary || name, root);
    return bin ? [bin].concat(argv) : false;
  },
});

const WEB_EXTS = ['.html', '.htm', '.css', '.scss', '.sass', '.less', '.vue', '.svelte'];
const DATA_EXTS = ['.json', '.jsonc', '.yaml', '.yml', '.toml', '.xml', '.md', '.mdx', '.graphql', '.gql'];
const JS_EXTS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts'];

// BUILTINS — ajan döngüsü `formatter/builtins.ts` sırası. SIRA ÖNEMLİDİR:
// ilk başarılı biçimlendirici kazanır. Projeye özgü olanlar (biome) genel
// olanlardan (prettier) ÖNCE gelir; ikisi de varsa biome kazanır.
const BUILTINS = [
  configFormatter('biome', [...JS_EXTS, ...WEB_EXTS, ...DATA_EXTS], ['format', '--write', '$FILE'], ['biome.json', 'biome.jsonc'], { binary: '@biomejs/biome', environment: { BUN_BE_BUN: '1' } }),
  {
    name: 'prettier',
    binary: 'prettier',
    extensions: [...JS_EXTS, ...WEB_EXTS, ...DATA_EXTS],
    environment: { BUN_BE_BUN: '1' },
    // Kanıt: yukarı doğru package.json'da `prettier` bağımlılığı + yerel binary.
    resolve: (root) => resolveNpmTool(root, 'prettier', ['--write', '$FILE']),
  },
  {
    name: 'oxfmt',
    binary: 'oxfmt',
    extensions: JS_EXTS,
    environment: { BUN_BE_BUN: '1' },
    resolve: (root) => resolveNpmTool(root, 'oxfmt', ['$FILE']),
  },
  configFormatter('ruff', ['.py', '.pyi'], ['format', '$FILE'], ['pyproject.toml', 'ruff.toml', '.ruff.toml'], { binary: 'ruff' }),
  executable('gofmt', ['.go'], ['-w', '$FILE']),
  configFormatter('clang-format', ['.c', '.cc', '.cpp', '.cxx', '.c++', '.h', '.hh', '.hpp', '.hxx', '.h++', '.ino', '.C', '.H'], ['-i', '$FILE'], ['.clang-format'], { binary: 'clang-format' }),
  executable('ktlint', ['.kt', '.kts'], ['-F', '$FILE']),
  executable('uv', ['.py', '.pyi'], ['format', '--', '$FILE']),
  executable('rustfmt', ['.rs'], ['$FILE']),
  executable('dart', ['.dart'], ['format', '$FILE']),
  executable('terraform', ['.tf', '.tfvars'], ['fmt', '$FILE']),
  executable('shfmt', ['.sh', '.bash'], ['-w', '$FILE']),
  executable('zig', ['.zig', '.zon'], ['fmt', '$FILE']),
  executable('mix', ['.ex', '.exs', '.eex', '.heex', '.leex', '.neex', '.sface'], ['format', '$FILE']),
  executable('rubocop', ['.rb', '.rake', '.gemspec', '.ru'], ['--autocorrect', '$FILE']),
  executable('standardrb', ['.rb', '.rake', '.gemspec', '.ru'], ['--fix', '$FILE']),
  executable('gleam', ['.gleam'], ['format', '$FILE']),
  executable('nixfmt', ['.nix'], ['$FILE']),
  executable('ocamlformat', ['.ml', '.mli'], ['-i', '$FILE']),
  executable('latexindent', ['.tex'], ['-w', '-s', '$FILE']),
  executable('ormolu', ['.hs'], ['-i', '$FILE']),
  executable('cljfmt', ['.clj', '.cljs', '.cljc', '.edn'], ['fix', '--quiet', '$FILE']),
  executable('dfmt', ['.d'], ['-i', '$FILE']),
  executable('htmlbeautifier', ['.erb', '.html.erb'], ['$FILE']),
];

// resolveNpmTool — yukarı doğru `package.json` içinde BAĞIMLILIK kanıtı arar
// ve projenin `node_modules/.bin` altındaki binary'yi kullanır (ajan döngüsü
// prettier/oxfmt eşi). Kanıt ya da binary yoksa `false`.
function resolveNpmTool(root, dep, argv) {
  for (const file of findUp('package.json', root)) {
    if (!hasDependency(readJson(file), dep)) continue;
    const bin = which(dep, root);
    if (bin) return [bin].concat(argv);
  }
  return false;
}

// ── komut önbelleği ────────────────────────────────────────────────────────
// ajan döngüsü komutu `Info` nesnesi üzerinde WeakMap ile saklar. reMona'da
// biçimlendiriciler kök (workspace) başına paylaşıldığı için anahtar
// "biçimlendirici + çalışma alanı" çiftidir. Yazma sırasında PATH taraması
// yapılmasın diye çözüm bir kez yapılıp saklanır.
const resolvedCache = new Map();

function cachedResolve(formatter, root) {
  const key = formatter.name + '\u0000' + root;
  if (resolvedCache.has(key)) return resolvedCache.get(key);
  let argv = false;
  try { argv = typeof formatter.resolve === 'function' ? formatter.resolve(root) : false; }
  catch { argv = false; }
  resolvedCache.set(key, argv);
  return argv;
}

function clearCache() { resolvedCache.clear(); }

// formattersFor — uzantıya uyan biçimlendiriciler (SIRA korunur).
function formattersFor(filepath) {
  const ext = path.extname(String(filepath || '')).toLowerCase();
  if (!ext) return [];
  return BUILTINS.filter((f) => f.extensions.some((e) => e.toLowerCase() === ext));
}

// resolveCmdShim — Windows'ta `.cmd`/`.bat` shim'inin ARKASINDAKİ gerçek
// betiği bulur (kabuk kullanmadan).
//
// Neden gerekiyor: Node, `spawnSync('x.CMD', args)` çağrısını Windows'ta
// EINVAL ile reddeder; tek yol `shell: true` olurdu — o da argümanları
// KAÇARMAZ (Node DEP0190) ve dosya adındaki `&`, `|`, `;` karakterleri
// komut enjeksiyonuna dönüşür. npm'nin ürettiği shim'ler ise sabit bir
// kalıptadır: sonunda `...js`/`.cjs`/`.mjs` uzantılı gerçek giriş noktası
// bulunur. Onu çözüp doğrudan `node <betik> <argümanlar>` çalıştırıyoruz —
// kabuk hiç devreye girmiyor, argümanlar olduğu gibi aktarılıyor.
function resolveCmdShim(shimPath) {
  let text = '';
  try { text = fs.readFileSync(shimPath, 'latin1'); } catch { return ''; }
  if (!text) return '';
  const dir = path.dirname(shimPath);
  const re = /"([^"]*\.(?:cjs|mjs|js))"/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    let target = m[1];
    // shim'ler `%~dp0`, `%dp0%`, `.\` gibi göreli kalıplar kullanır.
    target = target
      .replace(/%~dp0/gi, dir)
      .replace(/%dp0%/gi, dir)
      .replace(/%dp0/gi, dir)
      .replace(/"\s*%\*\s*"/g, '');
    if (target.startsWith('"') && target.endsWith('"')) target = target.slice(1, -1);
    let abs = path.isAbsolute(target) ? target : path.resolve(dir, target);
    // shim bazen `..\..\node_modules\x\bin\y.js` gibi birden çok `..` kullanır;
    // çözümleyemezsek normalize edilmiş yol denenir.
    if (!fs.existsSync(abs)) {
      const alt = path.normalize(path.join(dir, target));
      if (fs.existsSync(alt)) abs = alt;
      else continue;
    }
    return abs;
  }
  return '';
}

// spawnFormat — biçimlendirici komutunu çalıştırır. Kabuk KULLANMAZ;
// Windows'taki `.cmd` shim sorunu yukarıda çözülür.
function spawnFormat(bin, args, opts) {
  const base = {
    cwd: opts.cwd, env: opts.env, timeout: opts.timeout,
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  };
  let res = null;
  try { res = spawnSync(bin, args, base); } catch (e) { return { error: e }; }
  if (!res || !res.error) return res;
  // EINVAL → muhtemelen Windows .cmd shim'i: gerçek betiğe çöz ve tekrarla.
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    const target = resolveCmdShim(bin);
    if (target) {
      try { return spawnSync(process.execPath, [target].concat(args), base); }
      catch (e) { return { error: e }; }
    }
  }
  return res;
}

// formatFile — dosyayı biçimlendirir. Döner:
//   { ok: true,  formatter, argv }  → biçimlendirildi
//   { ok: false, reason }           → neden yapılmadı
// HİÇBİR HALÜKARDA dosya bozulmaz: biçimlendirici sıfırdan farklı çıkarsa
// yazılmaz (ajan döngüsü yalnız exitCode'a bakar; biz ayrıca içeriği de koruruz).
function formatFile(root, filepath, { log = () => {}, env = null, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  const at = String(filepath || '');
  let st = null;
  try { st = fs.statSync(at); } catch { return { ok: false, file: at, reason: 'dosya yok' }; }
  if (!st.isFile()) return { ok: false, file: at, reason: 'dosya değil' };
  if (st.size > MAX_FILE_BYTES) return { ok: false, file: at, reason: 'dosya çok büyük' };

  const matching = formattersFor(at);
  if (!matching.length) return { ok: false, file: at, reason: 'biçimlendirici yok' };

  let before = null;
  try { before = fs.readFileSync(at); } catch { return { ok: false, file: at, reason: 'okunamadı' }; }

  for (const formatter of matching) {
    const argv = cachedResolve(formatter, root);
    if (!argv || !argv.length) continue;
    const bin = which(argv[0], root) || argv[0];
    const args = argv.slice(1).map((a) => (a === '$FILE' ? at : String(a).split('$FILE').join(at)));
    const runEnv = Object.assign({}, process.env, formatter.environment || {}, env || {});
    const res = spawnFormat(bin, args, { cwd: root, env: runEnv, timeout: timeoutMs });
    if (!res || res.error || res.status !== 0) {
      log(`biçimlendirici ${formatter.name} başarısız (${(res && (res.status === null ? res.error && res.error.code : res.status)) || 'bilinmiyor'})`);
      continue;
    }
    // Başarılı: içerik DEĞİŞTİYSE kaydet. Değişmediyse de başarılı sayılır
    // (biçimlendirilmiş hali zaten uyduğu anlamına gelir).
    let after = null;
    try { after = fs.readFileSync(at); } catch { after = null; }
    const changed = !!(after && !after.equals(before));
    if (changed) {
      try { fs.writeFileSync(at, after); } catch (e) {
        log(`biçimlendirilmiş içerik yazılamadı: ${String((e && e.message) || e).slice(0, 120)}`);
        return { ok: false, file: at, reason: 'yazılamadı', formatter: formatter.name };
      }
    }
    return {
      ok: true,
      file: at,
      formatter: formatter.name,
      argv: [bin].concat(args),
      changed,
    };
  }
  return { ok: false, file: at, reason: 'çalışan biçimlendirici yok' };
}

// formatMany — birden çok dosya (yama sonrası). Tek tek denenir; biri hata
// verse diğerleri yine işlenir. Döner: {formatted:[...], skipped:[...]}.
function formatMany(root, filepaths, opts = {}) {
  const formatted = [];
  const skipped = [];
  for (const f of Array.isArray(filepaths) ? filepaths : []) {
    const r = formatFile(root, f, opts);
    if (r.ok) formatted.push(r);
    else skipped.push({ file: f, reason: r.reason });
  }
  return { formatted, skipped };
}

module.exports = {
  BUILTINS,
  which,
  findUp,
  readJson,
  hasDependency,
  hasRecordKey,
  formattersFor,
  formatFile,
  formatMany,
  clearCache,
  resolveCmdShim,
  spawnFormat,
  MAX_FILE_BYTES,
  RUN_TIMEOUT_MS,
};
