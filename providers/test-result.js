// reMona — test sonucu sınıflandırıcısı (B02, ANA SÜREÇ, saf katman).
//
// NEDEN: Bir kabuk komutunun çıkış kodu 0 olması "testler geçti" demek
// DEĞİLDİR (plan §02 P0 · başarı beyanı). `providers/critic.js` eskiden
// başarılı kabuk çağrısını kanıt sayıyordu; bu modül test komutunu, koşucuyu
// ve koşucunun özet satırını AYRI ayrıştırır. Kritik kural: `pass` yalnız
// tanınan bir test koşucusu en az bir test geçirdiğinde, hiç test düşmediğinde
// ve hiç test atlanmadığında verilir. Sıfır test, yalnız atlanan test,
// ayrıştırılamayan çıktı, zaman aşımı ve test olmayan komutlar ASLA kanıt
// olmaz (`unverified`/non_test).
//
// Sözleşme (plan §05 "Bir sonucun geçerli sayılması" ve Ölçüt/Kanıt):
//   classify({ command, exitCode, stdout, stderr, timedOut }) →
//     { kind, runner, testsRun, passed, failed, skipped, parseable,
//       exitCode, evidence, reason }
// Kayıt KARARLIDIR: saat, yol, makine adı taşımaz; aynı girdi aynı kaydı verir.
//
// Bağımlılık yoktur (yalnız Node yerleşikleri gerekmez — saf JS).

'use strict';

// ── ortak yardımcılar ───────────────────────────────────────────────────────

const EVIDENCE_LABELS = {
  pass: 'doğrulandı',
  fail: 'başarısız',
  unverified: 'doğrulanmadı',
};

const REASON_LABELS = {
  'zero-tests': 'sıfır test',
  'skipped-only': 'yalnız atlanan test',
  skipped: 'atlanan test var',
  'no-passed': 'geçen test yok',
  unparseable: 'ayrıştırılamadı',
  timeout: 'zaman aşımı',
  'exit-nonzero': 'çıkış kodu ≠ 0',
  'exit-unknown': 'çıkış kodu bilinmiyor',
  failed: 'test düştü',
};

// stripAnsi — renk/denetim dizileri sayım satırlarını bozmasın.
function stripAnsi(text) {
  return String(text == null ? '' : text).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

// normalizeExit — sayı ya da sayısal metin; başka her şey null (bilinmiyor).
function normalizeExit(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function num(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

// tokenize — kaba kabuk sözcükleri; tırnak içi boşluk bölünmez. Tam bir kabuk
// ayrıştırıcısı DEĞİLDİR: yalnız komutun test koşucusu olup olmadığını
// anlamaya yeter (yürütme zaten runBash tarafından yapılır).
function tokenize(segment) {
  const out = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// commandBase — komut adı: yol, Windows uzantısı ve .cmd sarmalı ayıklanır.
function commandBase(token) {
  const s = String(token == null ? '' : token).replace(/\\/g, '/');
  const base = s.split('/').pop() || '';
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

// isTestScript — npm/yarn/pnpm betik adı test ailesinden mi?
// `test`, `tests`, `test:unit`, `test-ci`, `test_e2e` … evet; `latest` hayır.
function isTestScript(name) {
  return /^tests?(?:$|[:._-])/i.test(String(name == null ? '' : name));
}

// isTestPath — doğrudan `node <betik>` çağrısında betik test benzeri mi?
// A03 korpusunun görünür test komutu `node test/run.js` biçimindedir; bu
// yolu tanımak referans koşucuyla aynı kanıt semantiğini korur. Yalnız
// yapısal test özeti (JSON) ya da node:test özeti kanıt üretir.
function isTestPath(value) {
  const p = String(value == null ? '' : value).replace(/\\/g, '/').toLowerCase();
  if (!p || p.startsWith('-')) return false;
  if (/(?:^|\/)(?:test|tests|spec|specs|__tests__)\//.test(p)) return true;
  const base = p.split('/').pop() || '';
  return /^(?:test|tests|run-tests|test[-_].+|.+[._-](?:test|spec))\.(?:m?js|cjs|ts|mts|cts|jsx|tsx)$/.test(base);
}

// runnerOf — bir kabuk segmentindeki test koşucusu (yoksa '').
function runnerOf(tokens) {
  if (!tokens.length) return '';
  const t = tokens.slice();
  // Ortam değişkeni önekleri (FOO=bar) komut adı değildir.
  while (t.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0])) t.shift();
  if (!t.length) return '';
  const base = commandBase(t[0]);

  // Sarmalayıcılar: npx/bunx/pnpm dlx/exec, yarn exec, npm exec.
  if (base === 'npx' || base === 'bunx' || base === 'pnpx') {
    let i = 1;
    while (i < t.length && t[i].startsWith('-')) {
      if (t[i] === '--package' || t[i] === '-p') i += 2;
      else i += 1;
    }
    return i < t.length ? runnerOf(t.slice(i)) : '';
  }
  if ((base === 'npm' || base === 'yarn' || base === 'pnpm' || base === 'bun')
    && (t[1] === 'exec' || t[1] === 'dlx')) {
    let i = 2;
    while (i < t.length && t[i].startsWith('-')) i += 1;
    return i < t.length ? runnerOf(t.slice(i)) : '';
  }
  // Python: `python -m pytest`, `python3.12 -m pytest`, `py -3 -m pytest`.
  if (/^python(?:\d+(?:\.\d+)?)?$/.test(base) || base === 'py') {
    const mi = t.indexOf('-m');
    return mi > 0 && t[mi + 1] === 'pytest' ? 'pytest' : '';
  }

  switch (base) {
    case 'npm': {
      let i = 1;
      while (i < t.length && t[i].startsWith('-')) i += 1;
      if (t[i] === 'test' || t[i] === 't') return 'npm';
      return t[i] === 'run' && isTestScript(t[i + 1]) ? 'npm' : '';
    }
    case 'yarn': {
      let i = 1;
      while (i < t.length && t[i].startsWith('-')) i += 1;
      if (t[i] === 'test' || (t[i] === 'run' && isTestScript(t[i + 1]))) return 'yarn';
      // `yarn test:unit` (run olmadan betik çağrısı).
      return isTestScript(t[i]) ? 'yarn' : '';
    }
    case 'pnpm': {
      let i = 1;
      while (i < t.length && t[i].startsWith('-')) i += 1;
      if (t[i] === 'test' || (t[i] === 'run' && isTestScript(t[i + 1]))) return 'pnpm';
      return isTestScript(t[i]) ? 'pnpm' : '';
    }
    case 'bun':
      // `bun test` kendi koşucusudur; `bun run test` paket betiğidir.
      if (t[1] === 'test') return 'bun';
      return t[1] === 'run' && isTestScript(t[2]) ? 'bun' : '';
    case 'jest': return 'jest';
    case 'vitest': return 'vitest';
    case 'mocha': return 'mocha';
    case 'pytest': return 'pytest';
    case 'go': return t[1] === 'test' ? 'go' : '';
    case 'cargo': return t[1] === 'test' ? 'cargo' : '';
    case 'dotnet': return t[1] === 'test' ? 'dotnet' : '';
    case 'node': {
      // `node --test …` (bayrak herhangi bir konumda olabilir).
      if (t.some((x) => x === '--test' || x.startsWith('--test='))) return 'node-test';
      // Doğrudan test betiği: yalnız test benzeri yol.
      for (let i = 1; i < t.length; i++) {
        if (!t[i].startsWith('-') && isTestPath(t[i])) return 'node-script';
      }
      return '';
    }
    default:
      return '';
  }
}

// detectRunner — komuttaki İLK tanınan test çağrısı. `cd x && npm test`,
// `npm test | tail` gibi zincirlerde test segmenti bulunur; test olmayan
// komutlar (ls, git status, npm run build) '' döner.
function detectRunner(command) {
  const segments = String(command == null ? '' : command).split(/\s*(?:&&|\|\||;|\||\n)\s*/);
  for (const segment of segments) {
    if (!segment.trim()) continue;
    const runner = runnerOf(tokenize(segment));
    if (runner) return runner;
  }
  return '';
}

// ── koşucu özet ayrıştırıcıları ─────────────────────────────────────────────
// Her ayrıştırıcı: { tests, passed, failed, skipped } ya da null döner.
// `tests` koşucunun raporladığı toplamdır; geçen+düşen+atlanan ile tutarlı
// olmalıdır (koşucu toplam vermiyorsa toplam bu üçünün toplamıdır).

function countsOf(passed, failed, skipped, total) {
  const p = num(passed);
  const f = num(failed);
  const s = num(skipped);
  const sum = p + f + s;
  return { tests: Number.isInteger(total) && total >= sum ? total : sum, passed: p, failed: f, skipped: s };
}

// node --test / TAP: `ℹ tests 5` ya da `# tests 5`; pass/fail/skipped/todo.
function parseNodeTest(text) {
  const found = { tests: null, pass: null, fail: null, skipped: 0, todo: 0, cancelled: 0 };
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^[#ℹ]\s*(tests|pass|fail|skipped|todo|cancelled)\s+(\d+)\b/);
    if (!m) continue;
    found[m[1]] = Number(m[2]);
  }
  const any = ['tests', 'pass', 'fail'].some((k) => found[k] != null);
  if (!any) return null;
  const skipped = num(found.skipped) + num(found.todo) + num(found.cancelled);
  return countsOf(num(found.pass), num(found.fail), skipped, found.tests == null ? undefined : found.tests);
}

// jest / vitest: `Tests: 5 passed, 1 failed, 1 skipped, 7 total` (jest) ya da
// `Tests  1 failed | 1 passed (2)` (vitest). `Test Files`/`Test Suites`
// satırları test SAYISI değildir.
function parseJestOrVitest(text) {
  const body = String(text);
  if (/(?:no tests? found|no test files? found)/i.test(body)) {
    return { tests: 0, passed: 0, failed: 0, skipped: 0 };
  }
  let tests = 0;
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let seen = false;
  for (const line of body.split(/\r?\n/)) {
    const head = line.match(/^\s*Tests\b(?!\s*(?:Files|Suites)\b)/i);
    if (!head) continue;
    const rest = line.slice(head[0].length);
    const tokens = [...rest.matchAll(/(\d+)\s+(passed|failed|skipped|pending|todo|total)\b/gi)];
    if (!tokens.length) continue;
    seen = true;
    let lineTotal = null;
    for (const m of tokens) {
      const n = Number(m[1]);
      const key = m[2].toLowerCase();
      if (key === 'passed') passed += n;
      else if (key === 'failed') failed += n;
      else if (key === 'skipped' || key === 'pending' || key === 'todo') skipped += n;
      else if (key === 'total') lineTotal = n;
    }
    // Vitest toplamı parantez içinde: `Tests  2 passed (2)`.
    const paren = rest.match(/\((\d+)\)\s*$/);
    if (lineTotal == null && paren) lineTotal = Number(paren[1]);
    tests += lineTotal == null ? 0 : lineTotal;
  }
  if (!seen) return null;
  // Toplamı satırlar vermediyse sayımlardan türet.
  if (tests < passed + failed + skipped) tests = passed + failed + skipped;
  return { tests, passed, failed, skipped };
}

// pytest: `3 passed, 1 failed, 1 skipped in 0.12s` / `no tests ran in 0.01s`.
function parsePytest(text) {
  let picked = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (/no tests? ran/i.test(line)) { picked = line; continue; }
    if (!/\d+\s+(?:passed|failed|skipped|errors?|xfailed|xpassed|deselected)\b/i.test(line)) continue;
    if (!/\bin\s+\d+(?:\.\d+)?s\b/i.test(line)) continue;
    picked = line;
  }
  if (!picked) return null;
  if (/no tests? ran/i.test(picked) && !/\d+\s+(?:passed|failed|skipped|errors?|xfailed|xpassed)\b/i.test(picked)) {
    return { tests: 0, passed: 0, failed: 0, skipped: 0 };
  }
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const m of picked.matchAll(/(\d+)\s+(passed|failed|skipped|errors?|xfailed|xpassed|deselected)\b/gi)) {
    const n = Number(m[1]);
    const key = m[2].toLowerCase();
    if (key === 'passed' || key === 'xpassed') passed += n;
    else if (key === 'failed' || key === 'error' || key === 'errors') failed += n;
    else skipped += n; // skipped, xfailed, deselected: koşulmadı
  }
  return countsOf(passed, failed, skipped);
}

// go test: paket satırları (`ok`/`FAIL`/`[no test files]`) ve ayrıntılı
// `--- PASS/FAIL/SKIP` satırları. Ayrıntı varsa test sayısı ondan gelir;
// yoksa her `ok` paketi en az bir geçen test sayılır (paket bazlı özet).
function parseGoTest(text) {
  const body = String(text).split(/\r?\n/);
  let pkgOk = 0;
  let pkgFail = 0;
  let pkgNoFiles = 0;
  let pass = 0;
  let fail = 0;
  let skip = 0;
  for (const line of body) {
    if (/^\?\s+\S+\s+\[no test files\]/.test(line)) { pkgNoFiles += 1; continue; }
    if (/^ok\s+\S+/.test(line)) { pkgOk += 1; continue; }
    if (/^FAIL\s+\S+/.test(line)) { pkgFail += 1; continue; }
    const m = line.match(/^\s*--- (PASS|FAIL|SKIP):\s+\S+/);
    if (m) {
      if (m[1] === 'PASS') pass += 1;
      else if (m[1] === 'FAIL') fail += 1;
      else skip += 1;
    }
  }
  if (!pkgOk && !pkgFail && !pkgNoFiles && !pass && !fail && !skip) return null;
  if (pass + fail + skip > 0) return countsOf(pass, fail, skip);
  return countsOf(pkgOk, pkgFail, 0, pkgOk + pkgFail);
}

// cargo test: `test result: ok. 5 passed; 0 failed; 0 ignored; …` (hedef başına).
function parseCargoTest(text) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let seen = false;
  for (const m of String(text).matchAll(/^test result:\s*(?:ok|FAILED)\.\s*(\d+) passed;\s*(\d+) failed;\s*(\d+) ignored\b/gm)) {
    seen = true;
    passed += Number(m[1]);
    failed += Number(m[2]);
    skipped += Number(m[3]);
  }
  if (!seen) return null;
  return countsOf(passed, failed, skipped);
}

// dotnet test: `Failed: 0, Passed: 12, Skipped: 0, Total: 12` (proje başına).
function parseDotnetTest(text) {
  const body = String(text);
  if (/No test is available|No test matches the given testcase filter/i.test(body)) {
    return { tests: 0, passed: 0, failed: 0, skipped: 0 };
  }
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let total = 0;
  let seen = false;
  for (const m of body.matchAll(/Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+),\s*Total:\s*(\d+)/g)) {
    seen = true;
    failed += Number(m[1]);
    passed += Number(m[2]);
    skipped += Number(m[3]);
    total += Number(m[4]);
  }
  if (!seen) return null;
  return countsOf(passed, failed, skipped, total);
}

// mocha: `2 passing`, `1 failing`, `1 pending` (ve eski `skipped` biçimi).
function parseMocha(text) {
  const body = String(text);
  const p = body.match(/(\d+)\s+passing\b/i);
  if (!p) return null;
  const f = body.match(/(\d+)\s+failing\b/i);
  const s = body.match(/(\d+)\s+(?:pending|skipped)\b/i);
  // Birden çok pending satırı olabilir (mocha tek satır yazar).
  const skips = [...body.matchAll(/(\d+)\s+(?:pending|skipped)\b/gi)].reduce((n, m) => n + Number(m[1]), 0);
  return countsOf(Number(p[1]), f ? Number(f[1]) : 0, skips || (s ? Number(s[1]) : 0));
}

// bun test: `2 pass`, `0 fail`, `1 skip` (+ `Ran 2 tests`).
function parseBunTest(text) {
  const body = String(text);
  const pass = body.match(/^\s*(\d+)\s+pass\s*$/m);
  const fail = body.match(/^\s*(\d+)\s+fail\s*$/m);
  const skip = [...body.matchAll(/^\s*(\d+)\s+(?:skip|skipped|todo)\s*$/gm)].reduce((n, m) => n + Number(m[1]), 0);
  const ran = body.match(/\bRan\s+(\d+)\s+tests?\b/i);
  if (!pass && !fail && !ran) return null;
  return countsOf(pass ? Number(pass[1]) : 0, fail ? Number(fail[1]) : 0, skip, ran ? Number(ran[1]) : undefined);
}

// Yapısal test özeti: son satırlardan biri
//   {"tests":N,"passed":N,"failed":N,"skipped":N?}
// A03 korpusunun görünür test koşucusu bu biçimi yazar (docs/AGENT-BASELINE.md).
// Son 10 boş olmayan satır taranır: sarmalayıcı (npm) kuyruğa not ekleyebilir.
function parseJsonSummary(text) {
  const lines = String(text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(-10);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (line.length > 2 * 1024 * 1024) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    const { tests, passed, failed } = obj;
    if (![tests, passed, failed].every((n) => Number.isInteger(n) && n >= 0)) continue;
    if (passed + failed > tests) continue;
    let skipped = Number.isInteger(obj.skipped) && obj.skipped >= 0 ? obj.skipped : tests - passed - failed;
    if (passed + failed + skipped > tests) skipped = Math.max(0, tests - passed - failed);
    return countsOf(passed, failed, skipped, tests);
  }
  return null;
}

// ── koşucuya göre ayrıştırma ─────────────────────────────────────────────────

// Sarmalayıcı betiklerin (npm/yarn/pnpm) çıktısı iç koşucunun özetidir:
// bilinen özetler sırayla denenir. Sıra, özet biçimlerinin özgüllüğüne göre.
function parseGeneric(text) {
  const parsers = [
    parseJestOrVitest,
    parseMocha,
    parseNodeTest,
    parsePytest,
    parseCargoTest,
    parseDotnetTest,
    parseGoTest,
    parseBunTest,
    parseJsonSummary,
  ];
  for (const parse of parsers) {
    const counts = parse(text);
    if (counts) return counts;
  }
  return null;
}

const PARSERS = {
  npm: parseGeneric,
  yarn: parseGeneric,
  pnpm: parseGeneric,
  // `bun test` kendi koşucusudur; `bun run test` paket betiği olabilir.
  bun: (text) => parseBunTest(text) || parseGeneric(text),
  jest: parseJestOrVitest,
  vitest: parseJestOrVitest,
  mocha: parseMocha,
  pytest: parsePytest,
  go: parseGoTest,
  cargo: parseCargoTest,
  dotnet: parseDotnetTest,
  'node-test': parseNodeTest,
  'node-script': (text) => parseNodeTest(text) || parseJsonSummary(text),
};

// ── karar ───────────────────────────────────────────────────────────────────

// decide — ayrıştırılmış sayımlardan kanıt kararı. `pass` YALNIZ:
//   tanınan test koşucusu · testsRun ≥ 1 · passed ≥ 1 · failed === 0 ·
//   skipped === 0 · parseable · exitCode === 0 · zaman aşımı yok.
function decide(record) {
  const { testsRun, passed, failed, skipped, exitCode } = record;
  if (failed > 0) return { evidence: 'fail', reason: 'failed' };
  if (testsRun === 0) return { evidence: 'unverified', reason: 'zero-tests' };
  if (passed === 0 && skipped > 0) {
    return { evidence: 'unverified', reason: skipped >= testsRun ? 'skipped-only' : 'skipped' };
  }
  if (passed === 0) return { evidence: 'unverified', reason: 'no-passed' };
  if (skipped > 0) return { evidence: 'unverified', reason: 'skipped' };
  if (Number.isInteger(exitCode)) {
    return exitCode === 0
      ? { evidence: 'pass', reason: 'ok' }
      : { evidence: 'fail', reason: 'exit-nonzero' };
  }
  return { evidence: 'unverified', reason: 'exit-unknown' };
}

// classify — tek giriş noktası. Girdi alanları eksikse güvenli varsayılan.
function classify(input) {
  const src = input && typeof input === 'object' ? input : {};
  const command = String(src.command == null ? '' : src.command);
  const timedOut = src.timedOut === true;
  const exitCode = normalizeExit(src.exitCode);
  const runner = detectRunner(command);
  const record = {
    kind: runner ? 'test' : 'non_test',
    runner: runner || '',
    testsRun: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    parseable: false,
    exitCode,
    evidence: 'unverified',
    reason: 'non-test',
  };
  if (!runner) return record;
  // Zaman aşımı: çıktının bir kısmı özet gibi görünse bile testler bitmedi.
  if (timedOut) return { ...record, reason: 'timeout' };

  const text = stripAnsi(String(src.stdout == null ? '' : src.stdout))
    + '\n' + stripAnsi(String(src.stderr == null ? '' : src.stderr));
  const counts = PARSERS[runner](text);
  if (!counts) {
    // Özet YOKSA kanıt yoktur: çıkış kodu tek başına test sonucu değildir
    // (plan §05). Sıfırdan farklı çıkış da `fail` yapmaz; `exit-nonzero`
    // yalnız ayrıştırılabilir bir özet varken kullanılır.
    return { ...record, reason: 'unparseable' };
  }
  const parsed = {
    ...record,
    parseable: true,
    testsRun: counts.tests,
    passed: counts.passed,
    failed: counts.failed,
    skipped: counts.skipped,
  };
  return { ...parsed, ...decide(parsed) };
}

// summarize — araç sonucu metnine girecek kompakt Türkçe özet.
// Test olmayan komut AÇIKÇA kanıt sayılmaz; sessizce boş bırakılmaz.
function summarize(record) {
  const r = record && typeof record === 'object' ? record : {};
  if (r.kind !== 'test') return 'testler: — (test komutu değil · kanıt sayılmaz)';
  const head = `testler: ${num(r.passed)} geçti · ${num(r.failed)} başarısız · ${num(r.skipped)} atlandı`;
  const label = EVIDENCE_LABELS[r.evidence] || EVIDENCE_LABELS.unverified;
  const reason = REASON_LABELS[r.reason] || '';
  // `fail` + "test düştü" bilgisi sayımlarda zaten görünür; tekrar edilmez.
  const showReason = !!reason && !(r.evidence === 'fail' && r.reason === 'failed');
  return `${head} → ${label}${showReason ? ` (${reason})` : ''}`;
}

module.exports = {
  EVIDENCE_LABELS,
  REASON_LABELS,
  classify,
  summarize,
  // Denetimler için dışa açık yardımcılar (üretimde classify/summarize yeter).
  detectRunner,
  parseNodeTest,
  parseJestOrVitest,
  parsePytest,
  parseGoTest,
  parseCargoTest,
  parseDotnetTest,
  parseMocha,
  parseBunTest,
  parseJsonSummary,
};
