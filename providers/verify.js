// reMona — düzenleme sonrası doğrulama (ANA SÜREÇ, saf katman).
//
// aider'ın `base_coder.py` (lint + test döngüsü) ve `linter.py` davranışının
// reMona karşılığı; tanılama katmanının (providers/diagnostics.js) üstüne
// oturur. İki iş yapar:
//
//   1) LINT — düzenlenen dosyalar için kanıtlı bir tanılama çalıştırıcısı
//      varsa koşar ve modele KOMPAKT blok döner. Kanıt yoksa hiç dokunulmaz
//      (araç sonucu bugünküyle bit bit aynı kalır).
//
//   2) TEST — yalnız KULLANICI AÇTIYSA (ayar anahtarı) projenin kendi test
//      komutu koşar. Test her düzenlemede koşmak pahalıdır; bu yüzden
//      varsayılan KAPALI'dır ve komut projenin kendi manifestinden okunur
//      (uydurma komut çalıştırılmaz — formatter/diagnostics ile aynı kural).
//
// Hata hâlinde doğrulama KOŞUYU DÜŞÜRMEZ: neden çalışmadığı tek satır not
// olarak döner. Doğrulama, düzenlemenin kendisinden sonra ve ondan bağımsız
// bir sinyaldir.
'use strict';

const fs = require('fs');
const path = require('path');
const fmt = require('./formatter');
const diag = require('./diagnostics');

const LINT_TIMEOUT_MS = 20000;      // lint koşum tavanı (diagnostics'ten geniş)
const TEST_TIMEOUT_MS = 120000;     // test koşum tavanı
const MAX_BLOCK_LINES = 10;         // araç sonucuna eklenen azami satır

// ── test komutu kanıtı ─────────────────────────────────────────────────────

// resolveTestCommand — projenin KENDİ test komutunu manifestten bulur.
// Uydurma komut yoktur: `package.json` `scripts.test`, `Cargo.toml`, `go.mod`
// kanıttır. "no test specified" gibi npm'nin varsayılanı YOK sayılır.
function resolveTestCommand(root) {
  for (const f of fmt.findUp('package.json', root)) {
    const j = fmt.readJson(f);
    const t = j && j.scripts && j.scripts.test;
    if (typeof t === 'string' && t.trim() && !/no test specified/i.test(t)) {
      return {
        id: 'npm',
        bin: fmt.which('npm', root) || (process.platform === 'win32' ? 'npm.cmd' : 'npm'),
        args: ['test', '--silent'],
        cwd: path.dirname(f),
        label: 'npm test',
      };
    }
  }
  if (fmt.findUp('Cargo.toml', root).length) {
    const bin = fmt.which('cargo', root);
    if (bin) return { id: 'cargo', bin, args: ['test', '--quiet'], cwd: root, label: 'cargo test' };
  }
  if (fmt.findUp('go.mod', root).length) {
    const bin = fmt.which('go', root);
    if (bin) return { id: 'go', bin, args: ['test', './...'], cwd: root, label: 'go test' };
  }
  // pytest: pyproject.toml [tool.pytest] ya da pytest.ini + binary
  const py = fmt.findUp('pytest.ini', root).length
    || fmt.findUp('pyproject.toml', root).some((f) => /\[tool\.pytest/.test(readText(f)));
  if (py) {
    const bin = fmt.which('pytest', root);
    if (bin) return { id: 'pytest', bin, args: ['-q'], cwd: root, label: 'pytest' };
  }
  return null;
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

// ── lint ───────────────────────────────────────────────────────────────────

// runLint — düzenlenen dosyalar için tanılama. Kanıt yoksa `ran:false`.
function runLint(root, absPaths, opts = {}) {
  const files = (Array.isArray(absPaths) ? absPaths : []).filter(Boolean);
  if (!files.length) return { ran: false, note: 'dosya yok', report: null };
  if (!diag.hasRunners(root, files)) return { ran: false, note: 'çalıştırıcı kanıtı yok', report: null };
  const report = diag.runDiagnostics(root, {
    paths: files,
    severity: opts.severity || 'warning',
    timeoutMs: opts.timeoutMs || LINT_TIMEOUT_MS,
    log: opts.log,
  });
  if (!report.ok) return { ran: false, note: report.note || 'koşamadı', report };
  return { ran: true, note: '', report };
}

// ── test ───────────────────────────────────────────────────────────────────

// runTest — projenin test komutunu koşar. `command` verilmezse manifestten
// çözülür; çözülemezse `ran:false`.
function runTest(root, opts = {}) {
  const cmd = opts.command && opts.command.bin ? opts.command : resolveTestCommand(root);
  if (!cmd) return { ran: false, note: 'test komutu bulunamadı', exitCode: null, output: '' };
  const timeoutMs = Math.max(1000, Math.min(600000, Number(opts.timeoutMs) || TEST_TIMEOUT_MS));
  const t0 = Date.now();
  const res = diag.runCmd(cmd.bin, cmd.args, {
    cwd: cmd.cwd || root,
    env: Object.assign({}, process.env, { CI: '1', NO_COLOR: '1' }),
    timeout: timeoutMs,
  });
  const elapsedMs = Date.now() - t0;
  if (!res || res.error) {
    const code = res && res.error && res.error.code;
    return {
      ran: false,
      note: code === 'ETIMEDOUT' ? 'zaman aşımı' : String(code || 'çalıştırma hatası'),
      exitCode: null,
      output: '',
      elapsedMs,
      label: cmd.label,
    };
  }
  const out = [String(res.stdout || ''), String(res.stderr || '')].join('\n').trim();
  return {
    ran: true,
    note: '',
    exitCode: res.status,
    output: clipOutput(out),
    elapsedMs,
    label: cmd.label,
  };
}

// clipOutput — test çıktısı tavanı (sondan; hata genelde sonda görünür).
function clipOutput(text, max = 4000) {
  const s = String(text || '');
  if (s.length <= max) return s;
  return '…\n' + s.slice(s.length - max);
}

// ── birleşik rapor ─────────────────────────────────────────────────────────

// summarize — lint raporunu tek satırlık özete çevirir.
function summarize(report) {
  const items = (report && Array.isArray(report.items)) ? report.items : [];
  const errors = items.filter((i) => i.severity === 'error').length;
  const warnings = items.filter((i) => i.severity === 'warning').length;
  const parts = [];
  if (errors) parts.push(`${errors} hata`);
  if (warnings) parts.push(`${warnings} uyarı`);
  return parts.length ? parts.join(', ') : 'temiz';
}

// verifyAfterEdit — düzenleme sonrası birleşik doğrulama.
//
// Döner: { lint: {...}, test: {...}|null, lines: string[], hasLint, hasTest }
//   · lint.ran=false ise `lines` BOŞ kalır (kanıt yoksa hiçbir şey eklenmez).
//   · test yalnız `opts.test === true` iken koşar.
function verifyAfterEdit(root, absPaths, opts = {}) {
  const lint = runLint(root, absPaths, opts);
  const test = opts.test === true ? runTest(root, opts) : null;
  const lines = buildLines(lint, test);
  return { lint, test, lines, hasLint: lint.ran && !!(lint.report && lint.report.total), hasTest: !!(test && test.ran) };
}

// buildLines — modele eklenecek kompakt satırlar (en çok MAX_BLOCK_LINES).
function buildLines(lint, test) {
  const lines = [];
  if (lint && lint.ran && lint.report) {
    const r = lint.report;
    if (r.total) {
      lines.push(`Tanılama: ${summarize(r)}${r.total > r.items.length ? ` (ilk ${r.items.length})` : ''}`);
      for (const line of diag.formatItems(r.items, MAX_BLOCK_LINES - lines.length - 1).split('\n')) {
        if (line) lines.push(line);
      }
      if (r.truncated) lines.push(`… (${r.total - r.items.length} tanılama daha var)`);
    } else {
      lines.push('Tanılama: temiz');
    }
  }
  if (test && test.ran) {
    lines.push(test.exitCode === 0 ? `Test (${test.label}): geçti` : `Test (${test.label}): BAŞARISIZ (çıkış ${test.exitCode})`);
    if (test.exitCode !== 0 && test.output) {
      const tail = test.output.split('\n').slice(-(MAX_BLOCK_LINES - 1));
      for (const t of tail) if (t.trim()) lines.push(t);
    }
  } else if (test && !test.ran) {
    lines.push(`Test: koşulamadı (${test.note})`);
  }
  return lines.slice(0, MAX_BLOCK_LINES);
}

module.exports = {
  LINT_TIMEOUT_MS,
  TEST_TIMEOUT_MS,
  MAX_BLOCK_LINES,
  resolveTestCommand,
  runLint,
  runTest,
  summarize,
  verifyAfterEdit,
  buildLines,
  clipOutput,
};
