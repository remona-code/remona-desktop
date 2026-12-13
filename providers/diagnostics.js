// reMona — tanılama çalıştırıcısı (ANA SÜREÇ, saf katman).
//
// Zed'in `diagnostics` aracının ve void'in düzenleme-sonrası `lintErrors`
// alanının davranış eşi. Amaç: ajanın sentaks/tip hatasını görmek için `bash`
// ile derleyici koşturmasına gerek kalmaması. Tur maliyeti düşer, çıktı
// gürültüsüz olur.
//
// TASARIM — biçimlendirici katmanıyla (providers/formatter.js) AYNI disiplin:
//   · Her çalıştırıcı kendi varlık KANITINA bakar (yapılandırma dosyası yukarı
//     doğru var mı, binary PATH'te ya da node_modules/.bin içinde mi, bağımlılık
//     package.json'da yazıyor mu).
//   · Kanıt yoksa çalıştırıcı DEVRE DIŞIDIR — hiçbir süreç başlatılmaz. "Bu
//     projede tanılama çalıştırıcısı bulunamadı" demek, yanlış bir derleyiciyi
//     koşturup sahte hata üretmekten iyidir.
//   · Çıktı SÖZLEŞMESİ tek biçimdir: { file, line, col, severity, code, message }.
//     file = çalışma alanına GÖRELİ, eğik çizgili. Sayılar 1 tabanlıdır
//     (pyright'ın 0 tabanlı satır/karakteri burada +1 yapılır).
//   · Tavanlar: öğe başına 40, koşum başına 8 sn. Zaman aşımı bir HATA değil,
//     uyarıdır — koşu düşmez, o çalıştırıcı atlanır.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const fmt = require('./formatter');

const MAX_ITEMS = 40;              // dönen tanılama öğesi tavanı
const RUN_TIMEOUT_MS = 8000;       // çalıştırıcı zaman aşımı
const MAX_FILES = 200;             // tek koşumda taranan dosya tavanı
const SNIPPET_MAX = 300;           // tek mesaj tavanı

// Severity sırası: küçük = daha ciddi. `severity` eşiği bu sırayla süzülür.
const SEVERITY_RANK = { error: 0, warning: 1, info: 2, hint: 3 };

// ── yardımcılar ────────────────────────────────────────────────────────────

const WINDOWS = process.platform === 'win32';

// relOf — mutlak yolu çalışma alanına GÖRELİ, eğik çizgili biçime çevirir.
// Çalışma alanı dışındaki yol mutlak kalır (gizlenmez, ama işaretlenir).
function relOf(root, abs) {
  const r = String(root || '');
  const p = String(abs || '');
  if (!r || !p) return p;
  let rel = '';
  try { rel = path.relative(r, p); } catch { return p; }
  if (!rel || rel.startsWith('..')) return p.split(path.sep).join('/');
  return rel.split(path.sep).join('/');
}

// normFile — çalıştırıcının bildirdiği yol (göreli olabilir) mutlak yola çevrilir.
function normFile(root, file) {
  const f = String(file == null ? '' : file).trim().replace(/^"|"$/g, '');
  if (!f) return '';
  try { return path.isAbsolute(f) ? path.normalize(f) : path.resolve(root, f); } catch { return f; }
}

function severityOf(s) {
  const v = String(s == null ? '' : s).trim().toLowerCase();
  if (v === 'error' || v === 'err' || v === 'fatal' || v === 'danger') return 'error';
  if (v === 'warn' || v === 'warning') return 'warning';
  if (v === 'hint' || v === 'note') return 'hint';
  return 'info';
}

function clipMsg(m) {
  const s = String(m == null ? '' : m).replace(/\s+/g, ' ').trim();
  return s.length > SNIPPET_MAX ? s.slice(0, SNIPPET_MAX - 1) + '…' : s;
}

// makeItem — sözleşme alanlarını üretir; satır/kolon en az 1'dir.
function makeItem(root, file, line, col, severity, code, message) {
  const abs = normFile(root, file);
  return {
    file: relOf(root, abs) || String(file || ''),
    line: Math.max(1, Number(line) || 1),
    col: Math.max(1, Number(col) || 1),
    severity: severityOf(severity),
    code: String(code == null ? '' : code).trim(),
    message: clipMsg(message),
  };
}

// ── çalıştırıcılar ─────────────────────────────────────────────────────────
//
// Her çalıştırıcı:
//   id        — kapı ve rapor için kısa kimlik
//   label     — kullanıcıya gösterilen ad
//   extensions— hangi dosya uzantılarını kapsar (nokta dahil, küçük harf)
//   resolve(root, files) → { bin, args, whole } | null  (kanıt yoksa null)
//   parse(root, stdout, stderr, { files, whole }) → item[]
//
// `whole: true` — çalıştırıcı projeyi bütün olarak tarar (tsc/config bağımlı);
// dönen öğeler `files` listesine göre SÜZÜLÜR. `false` — yalnız verilen
// dosyalar geçirilir.

// tsc — TypeScript. Kanıt: tsconfig.json (yukarı doğru) VEYA `typescript`
// bağımlılığı; binary PATH'te/node_modules/.bin'de.
const tsc = {
  id: 'tsc',
  label: 'TypeScript',
  extensions: ['.ts', '.tsx', '.mts', '.cts'],
  resolve(root) {
    const cfg = fmt.findUp('tsconfig.json', root)[0] || '';
    const hasDep = fmt.findUp('package.json', root)
      .some((f) => fmt.hasDependency(fmt.readJson(f), 'typescript'));
    if (!cfg && !hasDep) return null;
    const bin = fmt.which('tsc', root);
    if (!bin) return null;
    // --noEmit: yazmaz. --pretty false: tek satırlık, ayrıştırılabilir çıktı.
    const args = ['--noEmit', '--pretty', 'false'];
    if (cfg) args.push('--project', cfg);
    return { bin, args, whole: true };
  },
  parse(root, stdout, stderr) {
    const out = [];
    const text = String(stderr || '') + '\n' + String(stdout || '');
    // `src/a.ts(4,10): error TS2322: mesaj`
    const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning|info|message|suggestion)\s+(TS\d+)?:?\s*(.*)$/;
    for (const line of text.split(/\r?\n/)) {
      const m = re.exec(line.trim());
      if (!m) continue;
      out.push(makeItem(root, m[1], m[2], m[3], m[4], m[5] || '', m[6]));
    }
    return out;
  },
};

// eslint — Kanıt: yapılandırma dosyası (yukarı doğru) VEYA `eslint` bağımlılığı.
const ESLINT_CONFIGS = [
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts',
  '.eslintrc', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.json', '.eslintrc.yml', '.eslintrc.yaml',
];
const eslint = {
  id: 'eslint',
  label: 'ESLint',
  extensions: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.vue'],
  resolve(root, files) {
    const hasCfg = ESLINT_CONFIGS.some((c) => fmt.findUp(c, root).length);
    const hasDep = fmt.findUp('package.json', root)
      .some((f) => fmt.hasDependency(fmt.readJson(f), 'eslint'));
    if (!hasCfg || !hasDep) return null;
    const bin = fmt.which('eslint', root);
    if (!bin) return null;
    return { bin, args: ['--format', 'json', '--no-error-on-unmatched-pattern'].concat(relFiles(root, files)), whole: false };
  },
  parse(root, stdout) {
    const text = String(stdout || '');
    const at = text.indexOf('[');
    if (at < 0) return [];
    let arr = null;
    try { arr = JSON.parse(text.slice(at)); } catch { return []; }
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const f of arr) {
      if (!f || !Array.isArray(f.messages)) continue;
      const file = f.filePath || f.file || '';
      for (const m of f.messages) {
        out.push(makeItem(root, file, m.line, m.column, m.severity === 2 ? 'error' : 'warning', m.ruleId || m.rule || '', m.message));
      }
    }
    return out;
  },
};

// ruff — Python. Kanıt: yapılandırma dosyası VEYA binary. (ruff yapılandırmasız
// da çalışır; bu yüzden binary kanıtı yeterlidir.)
const ruff = {
  id: 'ruff',
  label: 'Ruff',
  extensions: ['.py', '.pyi'],
  resolve(root, files) {
    const bin = fmt.which('ruff', root);
    if (!bin) return null;
    return { bin, args: ['check', '--output-format', 'json', '--no-fix'].concat(relFiles(root, files)), whole: false };
  },
  parse(root, stdout) {
    const text = String(stdout || '');
    const at = text.indexOf('[');
    if (at < 0) return [];
    let arr = null;
    try { arr = JSON.parse(text.slice(at)); } catch { return []; }
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const d of arr) {
      if (!d || typeof d !== 'object') continue;
      const loc = d.location || {};
      out.push(makeItem(root, d.filename || d.file || '', loc.row, loc.column, 'warning', d.code || '', d.message));
    }
    return out;
  },
};

// pyright — Kanıt: pyrightconfig.json VEYA `pyright` binary'si.
const pyright = {
  id: 'pyright',
  label: 'Pyright',
  extensions: ['.py', '.pyi'],
  resolve(root) {
    const cfg = fmt.findUp('pyrightconfig.json', root)[0] || '';
    const bin = fmt.which('pyright', root);
    if (!bin) return null;
    if (!cfg && !fmt.findUp('pyproject.toml', root).length) return null;
    return { bin, args: ['--outputjson'], whole: true };
  },
  parse(root, stdout) {
    const text = String(stdout || '');
    const at = text.indexOf('{');
    if (at < 0) return [];
    let obj = null;
    try { obj = JSON.parse(text.slice(at)); } catch { return []; }
    const list = obj && Array.isArray(obj.generalDiagnostics) ? obj.generalDiagnostics : [];
    const out = [];
    for (const d of list) {
      const rng = (d && d.range) || {};
      const start = rng.start || {};
      // pyright satır/karakter 0 tabanlıdır → +1.
      out.push(makeItem(root, d.file || '', (Number(start.line) || 0) + 1, (Number(start.character) || 0) + 1, d.severity, d.rule || '', d.message));
    }
    return out;
  },
};

// cargo — Rust. Kanıt: Cargo.toml (yukarı doğru) + binary.
const cargo = {
  id: 'cargo',
  label: 'Cargo',
  extensions: ['.rs'],
  resolve(root) {
    const cfg = fmt.findUp('Cargo.toml', root)[0];
    if (!cfg) return null;
    const bin = fmt.which('cargo', root);
    if (!bin) return null;
    return { bin, args: ['check', '--message-format=json', '--quiet'], whole: true };
  },
  parse(root, stdout) {
    const out = [];
    for (const line of String(stdout || '').split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      let o = null;
      try { o = JSON.parse(t); } catch { continue; }
      if (!o || o.reason !== 'compiler-message' || !o.message) continue;
      const msg = o.message;
      const spans = Array.isArray(msg.spans) ? msg.spans : [];
      const span = spans.find((s) => s && s.is_primary) || spans[0] || {};
      if (!span.file_name) continue;
      const code = msg.code && (msg.code.code || msg.code.explanation) ? String(msg.code.code || '') : '';
      out.push(makeItem(root, span.file_name, span.line_start, span.column_start, msg.level, code, msg.message));
    }
    return out;
  },
};

// go vet — Go. Kanıt: go.mod (yukarı doğru) + binary.
const govet = {
  id: 'govet',
  label: 'go vet',
  extensions: ['.go'],
  resolve(root) {
    const cfg = fmt.findUp('go.mod', root)[0];
    if (!cfg) return null;
    const bin = fmt.which('go', root);
    if (!bin) return null;
    return { bin, args: ['vet', './...'], whole: true };
  },
  parse(root, _stdout, stderr) {
    const out = [];
    // `./main.go:5:2: mesaj` — paket başlığı satırları (`# pkg`) atlanır.
    const re = /^(.+?\.go):(\d+):(\d+):\s*(.*)$/;
    for (const line of String(stderr || '').split(/\r?\n/)) {
      const m = re.exec(line.trim());
      if (!m) continue;
      out.push(makeItem(root, m[1], m[2], m[3], 'error', '', m[4]));
    }
    return out;
  },
};

const RUNNERS = [tsc, eslint, ruff, pyright, cargo, govet];

// relFiles — çalıştırıcıya geçirilecek GÖRELİ dosya listesi (cwd = kök).
function relFiles(root, files) {
  return (Array.isArray(files) ? files : [])
    .map((f) => relOf(root, f))
    .filter((r) => r && !r.includes('..') && !path.isAbsolute(r));
}

// ── koşucu ─────────────────────────────────────────────────────────────────
//
// runCmd — komutu kabuk OLMADAN çalıştırır ve HEM stdout HEM stderr'i toplar.
// Biçimlendiricinin `spawnFormat`'ı burada kullanılamaz: o stdio'da stdout'u
// `ignore` eder (biçimlendirici yalnız dosyaya yazar). tsc/eslint/ruff/pyright
// ise tanılamayı STDOUT'a basar — yakalanmazsa hiçbir öğe bulunamazdı.
// Windows `.cmd` shim'i (node_modules/.bin) formatter ile aynı yoldan çözülür.
function runCmd(bin, args, opts) {
  const base = {
    cwd: opts.cwd, env: opts.env, timeout: opts.timeout,
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 8 * 1024 * 1024,
  };
  let res = null;
  try { res = spawnSync(bin, args, base); } catch (e) { return { error: e }; }
  if (!res || !res.error) return res;
  if (WINDOWS && /\.(cmd|bat)$/i.test(String(bin))) {
    const target = fmt.resolveCmdShim(bin);
    if (target) {
      try { return spawnSync(process.execPath, [target].concat(args), base); }
      catch (e) { return { error: e }; }
    }
  }
  return res;
}

// ── dosya süzgeci ──────────────────────────────────────────────────────────

// inferPaths — `paths` verilmediyse BOŞ liste kalır ("sessizce tüm projeyi
// tara" ağır olurdu). Çağıran (araç) kendi son-değişen listesini verir.
//
// Bir yol DİZİNSE içine yürünür: yalnız bir çalıştırıcının kapsadığı
// uzantılar toplanır ve gürültülü klasörler (node_modules, .git, dist…)
// atlanır. Böylece `diagnostics {paths:["src"]}` "src altındaki denetlenebilir
// dosyalar" demektir.
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'dist_build', 'build', 'out',
  'artifacts', 'coverage', '__pycache__', '.venv', 'venv', 'env', 'target',
  '.next', '.nuxt', '.cache', '.turbo', '.tox', 'vendor', 'bower_components',
  '.idea', '.vscode', '.gradle', 'Pods', 'bin', 'obj',
]);

let WANTED_EXTS = null;
function wantedExts() {
  if (WANTED_EXTS) return WANTED_EXTS;
  const set = new Set();
  for (const r of RUNNERS) for (const e of r.extensions) set.add(e);
  WANTED_EXTS = set;
  return WANTED_EXTS;
}

function walkInto(dir, out, budget) {
  if (out.length >= budget) return;
  let entries = null;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (out.length >= budget) return;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walkInto(abs, out, budget);
    } else if (e.isFile()) {
      if (!wantedExts().has(path.extname(e.name).toLowerCase())) continue;
      let st = null;
      try { st = fs.statSync(abs); } catch { continue; }
      if (!st.isFile() || st.size > fmt.MAX_FILE_BYTES) continue;
      out.push(abs);
    }
  }
}

function normalizeInput(root, paths) {
  const out = [];
  for (const p of Array.isArray(paths) ? paths : []) {
    if (out.length >= MAX_FILES) break;
    const abs = normFile(root, p);
    if (!abs) continue;
    let st = null;
    try { st = fs.statSync(abs); } catch { continue; }
    if (st.isDirectory()) {
      walkInto(abs, out, MAX_FILES);
      continue;
    }
    if (!st.isFile()) continue;
    if (st.size > fmt.MAX_FILE_BYTES) continue;
    out.push(abs);
  }
  return out;
}

// ── koşum ──────────────────────────────────────────────────────────────────

// sortItems — ciddiyet, sonra dosya, sonra satır. Deterministik sıra: kapı
// çıktısı aynı girdide aynı olmalı.
function sortItems(items) {
  return items.slice().sort((a, b) => (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    || String(a.file).localeCompare(String(b.file))
    || (a.line - b.line)
    || (a.col - b.col));
}

// severityAtLeast — eşik süzgeci (error < warning < info < hint).
function severityAtLeast(sev, min) {
  const a = SEVERITY_RANK[sev];
  const b = SEVERITY_RANK[min];
  return (a == null ? 9 : a) <= (b == null ? 1 : b);
}

// runDiagnostics — çalıştırıcıları kanıt sırasıyla seçer, her birini (gruplanan
// dosyalarla) bir kez koşar, öğeleri birleştirip döner.
//
// Döner:
//   { ok, items, total, truncated, runners:[{id,label,ran,files,items,error,elapsedMs}],
//     elapsedMs, note }
// `ok` = en az bir çalıştırıcı GERÇEKTEN koştu. Kanıt yoksa ok:false, note dolu.
function runDiagnostics(root, opts = {}) {
  const started = Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const min = String(opts.severity || 'warning').toLowerCase();
  const timeoutMs = Math.max(500, Math.min(60000, Number(opts.timeoutMs) || RUN_TIMEOUT_MS));
  const files = normalizeInput(root, opts.paths);
  const only = Array.isArray(opts.runners) && opts.runners.length ? new Set(opts.runners) : null;
  const report = { ok: false, items: [], total: 0, truncated: false, runners: [], elapsedMs: 0, note: '' };
  if (!files.length) {
    report.note = 'taranacak dosya yok';
    report.elapsedMs = Date.now() - started;
    return report;
  }
  const exts = new Set(files.map((f) => path.extname(f).toLowerCase()));
  // runnerObjects: kapı (check:diagnostics) için ENJEKSİYON noktası. Gerçek
  // çalıştırıcılar süreç başlatır; sıralama/birleştirme/süzme sözleşmesini
  // süreç başlatmadan sınamak için sahte çalıştırıcı verilebilir. Üretimde
  // daima boştur → RUNNERS kullanılır.
  const pool = Array.isArray(opts.runnerObjects) && opts.runnerObjects.length ? opts.runnerObjects : RUNNERS;
  let ranAny = false;
  for (const runner of pool) {
    if (only && !only.has(runner.id)) continue;
    const mine = files.filter((f) => runner.extensions.includes(path.extname(f).toLowerCase()));
    if (!mine.length) continue;
    let cmd = null;
    try { cmd = runner.resolve(root, mine); } catch (e) { log(`tanılama ${runner.id}: kanıt çözülemedi (${String((e && e.message) || e)})`); }
    if (!cmd) continue;
    const t0 = Date.now();
    const res = fmt.spawnFormat(cmd.bin, cmd.args, { cwd: root, env: process.env, timeout: timeoutMs });
    const elapsedMs = Date.now() - t0;
    const entry = { id: runner.id, label: runner.label, ran: true, files: mine.length, items: 0, error: '', elapsedMs };
    if (!res || res.error) {
      const code = res && res.error && res.error.code;
      entry.ran = false;
      entry.error = code === 'ETIMEDOUT' ? 'zaman aşımı' : (code || 'çalıştırma hatası');
      report.runners.push(entry);
      log(`tanılama ${runner.id}: ${entry.error}`);
      continue;
    }
    ranAny = true;
    if (res.status !== 0 && res.status !== 1) {
      // 0 = temiz, 1 = tanılama var (normal). Diğer çıkış kodları yapılandırma
      // hatasıdır: öğe üretmeye çalışırız ama not düşeriz.
      entry.error = `çıkış kodu ${res.status}`;
    }
    let items = [];
    try { items = runner.parse(root, res.stdout, res.stderr, { files: mine, whole: !!cmd.whole }) || []; }
    catch (e) { entry.error = entry.error || `ayrıştırma hatası`; log(`tanılama ${runner.id}: ayrıştırma hatası`); }
    // `whole` çalıştırıcılar projeyi tarar; istenen dosyalara süz.
    if (cmd.whole) {
      const wanted = new Set(relFiles(root, mine));
      items = items.filter((it) => wanted.has(it.file));
    }
    entry.items = items.length;
    report.runners.push(entry);
    for (const it of items) report.items.push(it);
  }
  report.ok = ranAny;
  if (!ranAny) {
    report.note = report.runners.length
      ? 'çalıştırıcı bulundu ama koşamadı (kanıt/binary/ağ)'
      : 'bu projede tanılama çalıştırıcısı bulunamadı';
  }
  const filtered = report.items.filter((it) => severityAtLeast(it.severity, min));
  report.total = filtered.length;
  const max = Math.max(1, Math.min(200, Number(opts.maxItems) || MAX_ITEMS));
  const sorted = sortItems(filtered);
  report.items = sorted.slice(0, max);
  report.truncated = sorted.length > max;
  report.elapsedMs = Date.now() - started;
  return report;
}

// ── biçimlendirme ──────────────────────────────────────────────────────────

// SEVERITY_TAG — metin çıktısında tek harf işareti.
const SEVERITY_TAG = { error: 'E', warning: 'W', info: 'I', hint: 'H' };

// formatItems — kompakt, model için okunur liste. `max` satır tavanı.
function formatItems(items, max = MAX_ITEMS) {
  const list = Array.isArray(items) ? items : [];
  const lines = [];
  for (const it of list.slice(0, max)) {
    const tag = SEVERITY_TAG[it.severity] || '?';
    const code = it.code ? ` [${it.code}]` : '';
    lines.push(`${it.file}:${it.line}:${it.col} ${tag}${code} ${it.message}`);
  }
  return lines.join('\n');
}

// hasRunners — verilen yollarda koşabilecek en az bir çalıştırıcı var mı?
// Düzenleme sonrası kancanın "kanıt yoksa hiç dokunma" kuralı buradan beslenir.
function hasRunners(root, paths) {
  const files = normalizeInput(root, paths);
  if (!files.length) return false;
  for (const runner of RUNNERS) {
    if (!files.some((f) => runner.extensions.includes(path.extname(f).toLowerCase()))) continue;
    try { if (runner.resolve(root, files)) return true; } catch { /* yok */ }
  }
  return false;
}

// runnerIds — kapı ve tanı için sabit çalıştırıcı kimlikleri.
function runnerIds() {
  return RUNNERS.map((r) => r.id);
}

// extensions — kapsanan tüm uzantılar (araç şeması/istem metni için).
function extensions() {
  const set = new Set();
  for (const r of RUNNERS) for (const e of r.extensions) set.add(e);
  return Array.from(set).sort();
}

module.exports = {
  MAX_ITEMS,
  RUN_TIMEOUT_MS,
  MAX_FILES,
  SEVERITY_RANK,
  RUNNERS,
  runCmd,
  severityOf,
  severityAtLeast,
  relOf,
  sortItems,
  runDiagnostics,
  formatItems,
  hasRunners,
  runnerIds,
  extensions,
};
