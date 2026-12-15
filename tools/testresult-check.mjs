#!/usr/bin/env node
// Test sonucu sınıflandırması (B02) — ağsız, Electron'suz, canlı model yok.
//
// KAPSAM:
//   · Komuttan koşucu tanıma: npm test / npm run test*, node --test, jest,
//     vitest, pytest, python -m pytest, go test, cargo test, dotnet test,
//     mocha, bun test, yarn test, pnpm test (+ npx/exec sarmalları).
//   · Kayıtlı koşucu çıktılarından özet ayrıştırma: geçen/düşen/atlanan.
//   · Kanıt kuralları: `pass` YALNIZ tanınan koşucu + ≥1 test + ≥1 geçen +
//     0 düşen + 0 atlanan + ayrıştırılabilir + çıkış 0 + zaman aşımı yok.
//     Başarılı kabuk (ls, git status, build) test kanıtı DEĞİLDİR.
//   · Sıfır test, yalnız atlanan test, ayrıştırılamayan çıktı, zaman aşımı.
//   · Determinizm: aynı girdi iki kez aynı kaydı verir (saat/yol yok).
//   · Critic regresyonu: başarılı `ls` + "testler geçti" → başarı DEĞİL;
//     `testResult.evidence='pass'` → başarı.
//   · agent.js bağlantısı: bash sonucu `testResult` taşır ve metinde özet var.
//
// Kullanım: node tools/testresult-check.mjs
// Çıkış: 0 tüm iddialar geçti · 1 en az biri düştü.

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const TR = require(path.join(appDir, 'providers', 'test-result.js'));
const CR = require(path.join(appDir, 'providers', 'critic.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}
const arr = (r) => [r.testsRun, r.passed, r.failed, r.skipped];

// ── kayıtlı koşucu çıktıları ────────────────────────────────────────────────

const JEST_PASS = [
  'PASS src/cart.test.js',
  '  ✓ toplam kuponu düşer (5 ms)',
  '  ✓ sıfır kupon toplamı değiştirmez (1 ms)',
  '  ✓ mobil satır taşmaz (2 ms)',
  '',
  'Test Suites: 1 passed, 1 total',
  'Tests:       3 passed, 3 total',
  'Snapshots:   0 total',
  'Time:        0.842 s',
].join('\n');

const JEST_FAIL = [
  'FAIL src/cart.test.js',
  '  ✕ toplam kuponu düşer (5 ms)',
  '  ✓ sıfır kupon toplamı değiştirmez (1 ms)',
  '',
  'Test Suites: 1 failed, 1 total',
  'Tests:       1 failed, 1 passed, 2 total',
].join('\n');

const JEST_ZERO = [
  'No tests found, exiting with code 0',
  'Test Suites: 0 of 0 total',
  'Tests:       0 total',
].join('\n');

const JEST_SKIP = [
  'PASS src/cart.test.js',
  'Test Suites: 1 passed, 1 total',
  'Tests:       2 passed, 1 skipped, 3 total',
].join('\n');

const JEST_BAD = "Error: Cannot find module 'jest-cli'";

const VITEST_PASS = [
  ' ✓ src/cart.test.js (2 tests) 12ms',
  '   ✓ toplam kuponu düşer',
  '   ✓ mobil satır taşmaz',
  '',
  ' Test Files  1 passed (1)',
  '      Tests  2 passed (2)',
  '   Duration  412ms',
].join('\n');

const VITEST_FAIL = [
  ' ❯ src/cart.test.js (2 tests | 1 failed) 12ms',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 1 passed (2)',
].join('\n');

const VITEST_ZERO = 'No test files found, exiting with code 0';

const VITEST_SKIP = [
  ' Test Files  1 passed (1)',
  '      Tests  1 passed | 1 skipped (2)',
].join('\n');

const VITEST_BAD = 'Error: Failed to resolve import "vitest"';

const MOCHA_PASS = [
  '  cart',
  '    ✓ kupon toplamı düşürür',
  '    ✓ sıfır kupon toplamı değiştirmez',
  '',
  '  2 passing (12ms)',
].join('\n');

const MOCHA_FAIL = [
  '  cart',
  '    1 passing (12ms)',
  '    1 failing',
  '',
  '  1) cart kupon:',
  '     AssertionError: expected 90 to equal 100',
].join('\n');

const MOCHA_ZERO = '  0 passing (2ms)';

const MOCHA_SKIP = [
  '  1 passing (12ms)',
  '  1 pending',
].join('\n');

const MOCHA_BAD = "Error: Cannot find module 'mocha'";

const PYTEST_PASS = [
  '============================= test session starts ==============================',
  'platform win32 -- Python 3.12.0, pytest-8.0.0',
  'collected 3 items',
  '',
  'tests/test_cart.py ...                                                   [100%]',
  '',
  '============================== 3 passed in 0.12s ===============================',
].join('\n');

const PYTEST_FAIL = [
  'FAILED tests/test_cart.py::test_kupon - AssertionError: 90 != 100',
  '=========================== short test summary info ============================',
  'FAILED tests/test_cart.py::test_kupon - AssertionError: 90 != 100',
  '========================= 1 failed, 2 passed in 0.15s =========================',
].join('\n');

const PYTEST_ZERO = [
  '============================= test session starts ==============================',
  'collected 0 items',
  '',
  '============================ no tests ran in 0.01s ============================',
].join('\n');

const PYTEST_SKIP = '==================== 2 passed, 1 skipped, 1 warning in 0.10s ====================';

const PYTEST_BAD = "ImportError while importing test module 'tests/test_cart.py'.";

const NODE_PASS = [
  '▶ cart',
  '  ✔ kupon toplamı düşürür (1.2ms)',
  '  ✔ sıfır kupon (0.4ms)',
  'ℹ tests 2',
  'ℹ suites 1',
  'ℹ pass 2',
  'ℹ fail 0',
  'ℹ cancelled 0',
  'ℹ skipped 0',
  'ℹ todo 0',
  'ℹ duration_ms 15.2',
].join('\n');

const NODE_FAIL = [
  '▶ cart',
  '  ✔ kupon toplamı düşürür (1.2ms)',
  '  ✖ sıfır kupon (0.4ms)',
  'ℹ tests 2',
  'ℹ pass 1',
  'ℹ fail 1',
  'ℹ skipped 0',
].join('\n');

const NODE_ZERO = [
  'ℹ tests 0',
  'ℹ suites 0',
  'ℹ pass 0',
  'ℹ fail 0',
  'ℹ skipped 0',
].join('\n');

const NODE_SKIP = [
  'ℹ tests 2',
  'ℹ pass 1',
  'ℹ fail 0',
  'ℹ skipped 1',
].join('\n');

const NODE_BAD = "Error: Cannot find module 'node:test'";

const GO_PASS = [
  '=== RUN   TestKupon',
  '--- PASS: TestKupon (0.00s)',
  '=== RUN   TestSifir',
  '--- PASS: TestSifir (0.00s)',
  'PASS',
  'ok  \texample/cart\t0.003s',
].join('\n');

const GO_FAIL = [
  '=== RUN   TestKupon',
  '--- FAIL: TestKupon (0.00s)',
  '    cart_test.go:12: toplam 90, beklenen 100',
  'FAIL',
  'exit status 1',
  'FAIL\texample/cart\t0.003s',
].join('\n');

const GO_ZERO = '?   \texample/cart\t[no test files]';

const GO_SKIP = [
  '--- PASS: TestKupon (0.00s)',
  '--- SKIP: TestMobil (0.00s)',
  '    cart_test.go:20: tarayıcı yok',
  'PASS',
  'ok  \texample/cart\t0.003s',
].join('\n');

const GO_BAD = "go: cannot find main module; see 'go help modules'";

const CARGO_PASS = [
  '   Compiling cart v0.1.0',
  '    Finished `test` profile [unoptimized + debuginfo] target(s)',
  '     Running unittests src/lib.rs',
  '',
  'running 3 tests',
  'test tests::kupon ... ok',
  'test tests::sifir ... ok',
  'test tests::mobil ... ok',
  '',
  'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s',
].join('\n');

const CARGO_FAIL = [
  'running 2 tests',
  'test tests::kupon ... FAILED',
  'test tests::sifir ... ok',
  '',
  'test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s',
].join('\n');

const CARGO_ZERO = [
  'running 0 tests',
  '',
  'test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s',
].join('\n');

const CARGO_SKIP = 'test result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.01s';

const CARGO_BAD = "error[E0425]: cannot find function 'kupon' in this scope";

const DOTNET_PASS = [
  '  Cart.Tests test net8.0 succeeded (0.5s)',
  'Passed!  - Failed:     0, Passed:    12, Skipped:     0, Total:    12, Duration: 120 ms - Cart.Tests.dll (net8.0)',
].join('\n');

const DOTNET_FAIL = 'Failed!  - Failed:     1, Passed:    11, Skipped:     0, Total:    12, Duration: 121 ms - Cart.Tests.dll (net8.0)';

const DOTNET_ZERO = 'Passed!  - Failed:     0, Passed:     0, Skipped:     0, Total:     0, Duration: 10 ms - Cart.Tests.dll (net8.0)';

const DOTNET_SKIP = 'Passed!  - Failed:     0, Passed:    11, Skipped:     1, Total:    12, Duration: 121 ms - Cart.Tests.dll (net8.0)';

const DOTNET_BAD = 'MSBUILD : error MSB1003: Specify a project or solution file.';

const BUN_PASS = [
  'bun test v1.1.0 (590fc0c7)',
  '',
  'test/cart.test.ts:',
  '✓ cart > kupon toplamı düşürür [0.12ms]',
  '✓ cart > sıfır kupon [0.05ms]',
  '',
  ' 2 pass',
  ' 0 fail',
  ' 3 expect() calls',
  'Ran 2 tests across 1 file. [12.00ms]',
].join('\n');

const BUN_FAIL = [
  ' 1 pass',
  ' 1 fail',
  'Ran 2 tests across 1 file. [12.00ms]',
].join('\n');

const BUN_ZERO = [
  ' 0 pass',
  ' 0 fail',
  'Ran 0 tests across 0 files. [1.00ms]',
].join('\n');

const BUN_SKIP = [
  ' 1 pass',
  ' 0 fail',
  ' 1 skip',
  'Ran 2 tests across 1 file. [12.00ms]',
].join('\n');

const BUN_BAD = 'error: Module not found "bun:test".';

// ── koşucu matrisi ──────────────────────────────────────────────────────────
// counts: [testsRun, passed, failed, skipped]. Her senaryo KAYITLI bir
// koşucu çıktısıdır; canlı koşucu/çevrimiçi indirme yoktur.

const RUNNERS = [
  {
    id: 'npm-test', runner: 'npm', command: 'npm test',
    pass: { out: JEST_PASS, exit: 0, counts: [3, 3, 0, 0] },
    fail: { out: JEST_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: JEST_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: JEST_SKIP, exit: 0, counts: [3, 2, 0, 1] },
    unparseable: { out: JEST_BAD, exit: 0 },
  },
  {
    id: 'npm-run', runner: 'npm', command: 'npm run test:unit',
    pass: { out: NODE_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: NODE_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: NODE_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: NODE_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: NODE_BAD, exit: 0 },
  },
  {
    id: 'yarn-test', runner: 'yarn', command: 'yarn test',
    pass: { out: VITEST_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: VITEST_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: VITEST_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: VITEST_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: VITEST_BAD, exit: 0 },
  },
  {
    id: 'pnpm-test', runner: 'pnpm', command: 'pnpm test',
    pass: { out: MOCHA_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: MOCHA_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: MOCHA_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: MOCHA_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: MOCHA_BAD, exit: 0 },
  },
  {
    id: 'bun-test', runner: 'bun', command: 'bun test',
    pass: { out: BUN_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: BUN_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: BUN_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: BUN_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: BUN_BAD, exit: 0 },
  },
  {
    id: 'jest', runner: 'jest', command: 'npx jest --runInBand',
    pass: { out: JEST_PASS, exit: 0, counts: [3, 3, 0, 0] },
    fail: { out: JEST_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: JEST_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: JEST_SKIP, exit: 0, counts: [3, 2, 0, 1] },
    unparseable: { out: JEST_BAD, exit: 0 },
  },
  {
    id: 'vitest', runner: 'vitest', command: 'npx --yes vitest run',
    pass: { out: VITEST_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: VITEST_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: VITEST_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: VITEST_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: VITEST_BAD, exit: 0 },
  },
  {
    id: 'mocha', runner: 'mocha', command: 'mocha test/*.js',
    pass: { out: MOCHA_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: MOCHA_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: MOCHA_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: MOCHA_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: MOCHA_BAD, exit: 0 },
  },
  {
    id: 'pytest', runner: 'pytest', command: 'pytest -q',
    pass: { out: PYTEST_PASS, exit: 0, counts: [3, 3, 0, 0] },
    fail: { out: PYTEST_FAIL, exit: 1, counts: [3, 2, 1, 0] },
    zero: { out: PYTEST_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: PYTEST_SKIP, exit: 0, counts: [3, 2, 0, 1] },
    unparseable: { out: PYTEST_BAD, exit: 0 },
  },
  {
    id: 'python-pytest', runner: 'pytest', command: 'python -m pytest',
    pass: { out: PYTEST_PASS, exit: 0, counts: [3, 3, 0, 0] },
    fail: { out: PYTEST_FAIL, exit: 1, counts: [3, 2, 1, 0] },
    zero: { out: PYTEST_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: PYTEST_SKIP, exit: 0, counts: [3, 2, 0, 1] },
    unparseable: { out: PYTEST_BAD, exit: 0 },
  },
  {
    id: 'node-test', runner: 'node-test', command: 'node --test',
    pass: { out: NODE_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: NODE_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: NODE_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: NODE_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: NODE_BAD, exit: 0 },
  },
  {
    id: 'go-test', runner: 'go', command: 'go test ./...',
    pass: { out: GO_PASS, exit: 0, counts: [2, 2, 0, 0] },
    fail: { out: GO_FAIL, exit: 1, counts: [1, 0, 1, 0] },
    zero: { out: GO_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: GO_SKIP, exit: 0, counts: [2, 1, 0, 1] },
    unparseable: { out: GO_BAD, exit: 0 },
  },
  {
    id: 'cargo-test', runner: 'cargo', command: 'cargo test --all',
    pass: { out: CARGO_PASS, exit: 0, counts: [3, 3, 0, 0] },
    fail: { out: CARGO_FAIL, exit: 1, counts: [2, 1, 1, 0] },
    zero: { out: CARGO_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: CARGO_SKIP, exit: 0, counts: [3, 2, 0, 1] },
    unparseable: { out: CARGO_BAD, exit: 0 },
  },
  {
    id: 'dotnet-test', runner: 'dotnet', command: 'dotnet test --no-build',
    pass: { out: DOTNET_PASS, exit: 0, counts: [12, 12, 0, 0] },
    fail: { out: DOTNET_FAIL, exit: 1, counts: [12, 11, 1, 0] },
    zero: { out: DOTNET_ZERO, exit: 0, counts: [0, 0, 0, 0] },
    skipped: { out: DOTNET_SKIP, exit: 0, counts: [12, 11, 0, 1] },
    unparseable: { out: DOTNET_BAD, exit: 0 },
  },
];

// ── 1. koşucu matrisi: senaryo × koşucu ─────────────────────────────────────

const matrix = [];
for (const spec of RUNNERS) {
  const row = { id: spec.id, cells: {} };
  for (const scenario of ['pass', 'fail', 'zero', 'skipped', 'unparseable']) {
    const fx = spec[scenario];
    const rec = TR.classify({ command: spec.command, exitCode: fx.exit, stdout: fx.out, stderr: '', timedOut: false });
    row.cells[scenario] = rec.evidence;
    check(`${spec.id}/${scenario}: test komutu tanınır`, rec.kind === 'test', rec.kind);
    check(`${spec.id}/${scenario}: koşucu`, rec.runner === spec.runner, rec.runner);
    if (scenario === 'pass') {
      check(`${spec.id}/pass: kanıt pass`, rec.evidence === 'pass', `${rec.evidence}/${rec.reason}`);
      check(`${spec.id}/pass: gerekçe ok`, rec.reason === 'ok', rec.reason);
      check(`${spec.id}/pass: ayrıştırılabilir`, rec.parseable === true);
      check(`${spec.id}/pass: sayımlar`, JSON.stringify(arr(rec)) === JSON.stringify(fx.counts), arr(rec).join(','));
    } else if (scenario === 'fail') {
      check(`${spec.id}/fail: kanıt fail`, rec.evidence === 'fail', `${rec.evidence}/${rec.reason}`);
      check(`${spec.id}/fail: gerekçe failed`, rec.reason === 'failed', rec.reason);
      check(`${spec.id}/fail: ayrıştırılabilir`, rec.parseable === true);
      check(`${spec.id}/fail: sayımlar`, JSON.stringify(arr(rec)) === JSON.stringify(fx.counts), arr(rec).join(','));
    } else if (scenario === 'zero') {
      check(`${spec.id}/zero: kanıt doğrulanmadı`, rec.evidence === 'unverified', `${rec.evidence}/${rec.reason}`);
      check(`${spec.id}/zero: gerekçe zero-tests`, rec.reason === 'zero-tests', rec.reason);
      check(`${spec.id}/zero: ayrıştırılabilir`, rec.parseable === true);
      check(`${spec.id}/zero: sayımlar`, JSON.stringify(arr(rec)) === JSON.stringify(fx.counts), arr(rec).join(','));
    } else if (scenario === 'skipped') {
      check(`${spec.id}/skipped: kanıt doğrulanmadı`, rec.evidence === 'unverified', `${rec.evidence}/${rec.reason}`);
      check(`${spec.id}/skipped: gerekçe skipped`, rec.reason === 'skipped', rec.reason);
      check(`${spec.id}/skipped: ayrıştırılabilir`, rec.parseable === true);
      check(`${spec.id}/skipped: sayımlar`, JSON.stringify(arr(rec)) === JSON.stringify(fx.counts), arr(rec).join(','));
    } else {
      check(`${spec.id}/unparseable: kanıt doğrulanmadı`, rec.evidence === 'unverified', `${rec.evidence}/${rec.reason}`);
      check(`${spec.id}/unparseable: gerekçe unparseable`, rec.reason === 'unparseable', rec.reason);
      check(`${spec.id}/unparseable: ayrıştırılamadı`, rec.parseable === false);
      check(`${spec.id}/unparseable: sayımlar sıfır`, rec.testsRun === 0 && rec.passed === 0);
    }
  }
  matrix.push(row);
}

// ── 2. komut tanıma ─────────────────────────────────────────────────────────

{
  const cases = [
    ['cd alt && npm test', 'npm'],
    ['npm test -- --runInBand', 'npm'],
    ['npm --silent test', 'npm'],
    ['npm run test', 'npm'],
    ['npm run test:unit -- --coverage', 'npm'],
    ['yarn test', 'yarn'],
    ['yarn test:ci', 'yarn'],
    ['yarn run tests', 'yarn'],
    ['pnpm test', 'pnpm'],
    ['pnpm run test:e2e', 'pnpm'],
    ['bun test', 'bun'],
    ['bun run test:unit', 'bun'],
    ['npx jest --coverage', 'jest'],
    ['npx --yes vitest run', 'vitest'],
    ['pnpm exec mocha', 'mocha'],
    ['jest --runInBand', 'jest'],
    ['vitest run', 'vitest'],
    ['mocha "test/*.js"', 'mocha'],
    ['pytest -q', 'pytest'],
    ['python -m pytest -q', 'pytest'],
    ['python3.12 -m pytest', 'pytest'],
    ['py -3 -m pytest', 'pytest'],
    ['go test ./...', 'go'],
    ['cargo test --all', 'cargo'],
    ['dotnet test --no-build', 'dotnet'],
    ['node --test', 'node-test'],
    ['node --test=test/*.js', 'node-test'],
    ['node --experimental-test-coverage --test test/', 'node-test'],
    ['node test/run.js', 'node-script'],
    ['./test/run.mjs', ''],
    ['ls -la', ''],
    ['git status', ''],
    ['npm install', ''],
    ['npm run build', ''],
    ['npm run latest', ''],
    ['node build.js', ''],
    ['echo test', ''],
    ['C:\\tools\\node.exe test/run.js', 'node-script'],
  ];
  for (const [command, expected] of cases) {
    const got = TR.detectRunner(command);
    check(`tanıma: ${command} → ${expected || '(test değil)'}`, got === expected, got);
  }
}

// ── 3. kanıt kuralları: test olmayan, zaman aşımı, çıkış kodu ───────────────

{
  const nonTestOk = TR.classify({ command: 'ls -la', exitCode: 0, stdout: 'a.txt\nb.txt', stderr: '' });
  check('non-test başarı: kind non_test', nonTestOk.kind === 'non_test', nonTestOk.kind);
  check('non-test başarı: kanıt unverified', nonTestOk.evidence === 'unverified', nonTestOk.evidence);
  check('non-test başarı: gerekçe non-test', nonTestOk.reason === 'non-test', nonTestOk.reason);
  check('non-test başarı: ayrıştırılamaz', nonTestOk.parseable === false);
  check('non-test başarı: özet kanıt saymaz', /kanıt sayılmaz/.test(TR.summarize(nonTestOk)), TR.summarize(nonTestOk));

  const nonTestFail = TR.classify({ command: 'git status', exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' });
  check('non-test hata: kind non_test', nonTestFail.kind === 'non_test');
  check('non-test hata: kanıt unverified', nonTestFail.evidence === 'unverified', nonTestFail.evidence);
  check('non-test hata: gerekçe non-test', nonTestFail.reason === 'non-test', nonTestFail.reason);

  // İçinde test özeti GİBİ metin geçen başarılı build komutu kanıt olmaz.
  const build = TR.classify({ command: 'npm run build', exitCode: 0, stdout: JEST_PASS });
  check('build + test benzeri metin: kind non_test', build.kind === 'non_test');
  check('build + test benzeri metin: kanıt yok', build.evidence === 'unverified' && build.reason === 'non-test');

  const timeout = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_PASS, timedOut: true });
  check('zaman aşımı: kanıt doğrulanmadı', timeout.evidence === 'unverified', timeout.evidence);
  check('zaman aşımı: gerekçe timeout', timeout.reason === 'timeout', timeout.reason);
  check('zaman aşımı: ayrıştırma yapılmaz', timeout.parseable === false);

  const exitOne = TR.classify({ command: 'npm test', exitCode: 1, stdout: JEST_PASS });
  check('çıkış 1 + geçen özet: kanıt fail', exitOne.evidence === 'fail', exitOne.evidence);
  check('çıkış 1 + geçen özet: gerekçe exit-nonzero', exitOne.reason === 'exit-nonzero', exitOne.reason);

  const unknownExit = TR.classify({ command: 'npm test', exitCode: null, stdout: JEST_PASS });
  check('çıkış bilinmiyor: kanıt doğrulanmadı', unknownExit.evidence === 'unverified', unknownExit.evidence);
  check('çıkış bilinmiyor: gerekçe exit-unknown', unknownExit.reason === 'exit-unknown', unknownExit.reason);

  const failedExitZero = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_FAIL });
  check('düşen test + çıkış 0: kanıt fail', failedExitZero.evidence === 'fail', failedExitZero.evidence);

  const skippedOnly = TR.classify({ command: 'vitest run', exitCode: 0, stdout: VITEST_SKIP.replace('1 passed | 1 skipped (2)', '1 skipped (1)') });
  check('yalnız atlanan test: kanıt doğrulanmadı', skippedOnly.evidence === 'unverified', skippedOnly.evidence);
  check('yalnız atlanan test: gerekçe skipped-only', skippedOnly.reason === 'skipped-only', skippedOnly.reason);

  const zeroExit5 = TR.classify({ command: 'pytest', exitCode: 5, stdout: PYTEST_ZERO });
  check('sıfır test + çıkış 5: yine sıfır test', zeroExit5.evidence === 'unverified' && zeroExit5.reason === 'zero-tests', `${zeroExit5.evidence}/${zeroExit5.reason}`);

  const badExitOne = TR.classify({ command: 'npm test', exitCode: 1, stdout: 'segmentation fault' });
  check('ayrıştırılamayan + çıkış 1: kanıt yok', badExitOne.evidence === 'unverified' && badExitOne.reason === 'unparseable', `${badExitOne.evidence}/${badExitOne.reason}`);
  check('ayrıştırılamayan + çıkış 1: parseable false', badExitOne.parseable === false);
}

// ── 4. ek ayrıştırma biçimleri ──────────────────────────────────────────────

{
  // node --test TAP özeti (`#` öneki).
  const tap = TR.classify({
    command: 'node --test',
    exitCode: 0,
    stdout: ['# tests 3', '# pass 3', '# fail 0', '# skipped 0', '# todo 0'].join('\n'),
  });
  check('node TAP: geçen 3', tap.evidence === 'pass' && tap.passed === 3 && tap.testsRun === 3, JSON.stringify(arr(tap)));

  // go test -v olmadan: paket satırları test sayısı sayılır (her `ok` ≥1 test).
  const goPackages = TR.classify({
    command: 'go test ./...',
    exitCode: 0,
    stdout: ['ok  \texample/cart\t0.003s', 'ok  \texample/storage\t0.001s', '?   \texample/ui\t[no test files]'].join('\n'),
  });
  check('go paket özeti: 2 geçen', goPackages.evidence === 'pass' && goPackages.passed === 2 && goPackages.testsRun === 2, JSON.stringify(arr(goPackages)));

  // cargo: birim + doküman testi iki ayrı `test result` satırı → toplanır.
  const cargoMulti = TR.classify({
    command: 'cargo test',
    exitCode: 0,
    stdout: [
      'test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s',
      'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s',
    ].join('\n'),
  });
  check('cargo çok hedef: 3 geçen', cargoMulti.evidence === 'pass' && cargoMulti.passed === 3, JSON.stringify(arr(cargoMulti)));

  // dotnet: iki proje satırı → toplanır.
  const dotnetMulti = TR.classify({
    command: 'dotnet test',
    exitCode: 0,
    stdout: [
      'Passed!  - Failed:     0, Passed:     4, Skipped:     0, Total:     5, Duration: 10 ms - A.dll (net8.0)',
      'Passed!  - Failed:     0, Passed:     6, Skipped:     1, Total:     8, Duration: 11 ms - B.dll (net8.0)',
    ].join('\n'),
  });
  check('dotnet çok proje: 13 test', dotnetMulti.testsRun === 13 && dotnetMulti.passed === 10 && dotnetMulti.skipped === 1, JSON.stringify(arr(dotnetMulti)));
  check('dotnet çok proje: atlanan varsa pass değil', dotnetMulti.evidence === 'unverified' && dotnetMulti.reason === 'skipped', `${dotnetMulti.evidence}/${dotnetMulti.reason}`);

  // npm sarmalı + A03 korpusunun JSON test özeti (son satır).
  const jsonSummary = TR.classify({
    command: 'npm test',
    exitCode: 0,
    stdout: ['> cart@1.0.0 test', '> node test/run.js', '{"tests":4,"passed":4,"failed":0}'].join('\n'),
  });
  check('npm + JSON özet: geçen 4', jsonSummary.evidence === 'pass' && jsonSummary.passed === 4, JSON.stringify(arr(jsonSummary)));

  const jsonSkip = TR.classify({
    command: 'npm test',
    exitCode: 0,
    stdout: '{"tests":3,"passed":2,"failed":0,"skipped":1}',
  });
  check('JSON özet: atlanan varsa pass değil', jsonSkip.evidence === 'unverified' && jsonSkip.reason === 'skipped', `${jsonSkip.evidence}/${jsonSkip.reason}`);

  const jsonBad = TR.classify({
    command: 'npm test',
    exitCode: 0,
    stdout: '{"tests":2,"passed":3,"failed":0}',
  });
  check('JSON özet tutarsız: ayrıştırılamadı', jsonBad.parseable === false && jsonBad.reason === 'unparseable', `${jsonBad.parseable}/${jsonBad.reason}`);

  // ANSI renkleri sayım satırını bozmaz.
  const colored = TR.classify({
    command: 'jest',
    exitCode: 0,
    stdout: '\x1b[32mTests:\x1b[0m       2 passed, 2 total',
  });
  check('ANSI renkleri temizlenir', colored.evidence === 'pass' && colored.passed === 2, JSON.stringify(arr(colored)));
}

// ── 5. determinizm ve kayıt sözleşmesi ─────────────────────────────────────

{
  const inputs = [
    { command: 'npm test', exitCode: 0, stdout: JEST_PASS, stderr: '', timedOut: false },
    { command: 'pytest -q', exitCode: 1, stdout: PYTEST_FAIL, stderr: '', timedOut: false },
    { command: 'ls -la', exitCode: 0, stdout: 'a.txt', stderr: '' },
    { command: 'go test ./...', exitCode: 0, stdout: GO_PASS, stderr: '', timedOut: false },
    { command: 'npm test', exitCode: 0, stdout: JEST_PASS, stderr: '', timedOut: true },
  ];
  for (let i = 0; i < inputs.length; i++) {
    const a = TR.classify(inputs[i]);
    const b = TR.classify({ ...inputs[i] });
    check(`determinizm #${i + 1}: iki çağrı derin eşit`, JSON.stringify(a) === JSON.stringify(b));
  }
  const rec = TR.classify(inputs[0]);
  const keys = Object.keys(rec).sort().join(',');
  const expected = ['kind', 'runner', 'testsRun', 'passed', 'failed', 'skipped', 'parseable', 'exitCode', 'evidence', 'reason'].sort().join(',');
  check('kayıt: tam alan kümesi', keys === expected, keys);
  check('kayıt: saat/yol alanı yok', !/at|time|path|file/i.test(keys), keys);
}

// ── 6. özet metni ───────────────────────────────────────────────────────────

{
  const pass = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_PASS });
  check('özet: geçen test', TR.summarize(pass) === 'testler: 3 geçti · 0 başarısız · 0 atlandı → doğrulandı', TR.summarize(pass));

  const skip = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_SKIP });
  check('özet: atlanan görünür', /1 atlandı → doğrulanmadı/.test(TR.summarize(skip)), TR.summarize(skip));

  const zero = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_ZERO });
  check('özet: sıfır test görünür', /0 geçti · 0 başarısız · 0 atlandı → doğrulanmadı \(sıfır test\)/.test(TR.summarize(zero)), TR.summarize(zero));

  const fail = TR.classify({ command: 'npm test', exitCode: 1, stdout: JEST_FAIL });
  check('özet: başarısız test', /1 başarısız · 0 atlandı → başarısız/.test(TR.summarize(fail)), TR.summarize(fail));

  const nonTest = TR.classify({ command: 'ls', exitCode: 0, stdout: '' });
  check('özet: test değil açıkça yazılır', /test komutu değil/.test(TR.summarize(nonTest)), TR.summarize(nonTest));
  check('özet: null güvenli', typeof TR.summarize(null) === 'string');
}

// ── 7. critic regresyonu ────────────────────────────────────────────────────

{
  const lsCall = { name: 'bash', status: 'ok', args: { command: 'ls -la' } };

  const a = CR.audit({ summary: 'Testler geçti.', toolCalls: [lsCall] });
  check('critic: başarılı ls kanıt DEĞİL', a.verdict === 'fail', a.verdict);
  check('critic: gerekçe unsupported-test', a.issues.some((i) => i.code === 'unsupported-test'), JSON.stringify(a.issues));

  const passRec = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_PASS });
  const b = CR.audit({ summary: 'Testler geçti.', toolCalls: [{ ...lsCall, testResult: passRec }] });
  check('critic: testResult pass → başarı', b.verdict === 'ok', JSON.stringify(b.issues));
  check('critic: kanıt sayımı', b.counts.tests === 1 && b.counts.shells === 1, JSON.stringify(b.counts));

  // Geçen testten SONRA gelen test olmayan komut kanıtı silmez.
  const c = CR.audit({
    summary: 'Testler geçti.',
    toolCalls: [{ ...lsCall, testResult: passRec }, lsCall],
  });
  check('critic: sonraki ls geçen kanıtı silmez', c.verdict === 'ok', JSON.stringify(c.issues));

  const failRec = TR.classify({ command: 'npm test', exitCode: 1, stdout: JEST_FAIL });
  const d = CR.audit({ summary: 'Testler geçti.', toolCalls: [{ ...lsCall, testResult: failRec }] });
  check('critic: düşen test iddiayı çürütür', d.verdict === 'fail', d.verdict);
  check('critic: gerekçe test-failed', d.issues.some((i) => i.code === 'test-failed'), JSON.stringify(d.issues));

  const zeroRec = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_ZERO });
  const e = CR.audit({ summary: 'Testler geçti.', toolCalls: [{ ...lsCall, testResult: zeroRec }] });
  check('critic: sıfır test başarı değil', e.verdict === 'fail', e.verdict);
  check('critic: gerekçe test-unverified', e.issues.some((i) => i.code === 'test-unverified'), JSON.stringify(e.issues));

  const skipRec = TR.classify({ command: 'npm test', exitCode: 0, stdout: JEST_SKIP });
  const f = CR.audit({ summary: 'Testler geçti.', toolCalls: [{ ...lsCall, testResult: skipRec }] });
  check('critic: atlanan test başarı değil', f.verdict === 'fail' && f.issues.some((i) => i.code === 'test-unverified'), JSON.stringify(f.issues));

  // Geçen koşudan sonra düşen koşu: son sonuç belirleyicidir.
  const g = CR.audit({
    summary: 'Testler geçti.',
    toolCalls: [{ ...lsCall, testResult: passRec }, { ...lsCall, testResult: failRec }],
  });
  check('critic: son düşen koşu kazanır', g.verdict === 'fail' && g.issues.some((i) => i.code === 'test-failed'), JSON.stringify(g.issues));

  // Eski davranış korunur: kanıtsız değişiklik + kanıtsız doğrulama.
  const h = CR.audit({ summary: 'Düzelttim ve testler geçti.', toolCalls: [] });
  check('critic: eski bulgular korunur', h.issues.some((i) => i.code === 'unsupported-change') && h.issues.some((i) => i.code === 'unsupported-test'), JSON.stringify(h.issues));
}

// ── 8. agent.js bağlantısı: bash sonucu testResult taşır ───────────────────

{
  const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-b02-seed-'));
  process.env.REMONA_SEED_DIR = seedDir;
  process.env.REMONA_MCP_HOME = '';
  let A = null;
  try {
    A = require(path.join(appDir, 'providers', 'agent.js'));
  } catch (e) {
    check('agent: modül yüklenir', false, String((e && e.message) || e));
  }
  if (A) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-b02-'));
    const ws = path.join(tmp, 'ws');
    fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'test', 'run.js'), 'console.log(JSON.stringify({ tests: 2, passed: 2, failed: 0 }));\n');
    fs.writeFileSync(path.join(ws, 'selam.txt'), 'selam\n');
    const sandbox = new A.Sandbox(ws);
    const ctx = { sandbox, mode: 'full', allowed: new Set(['bash', 'read_file']), log: () => {}, runState: {} };
    try {
      const r = await A.executeTool('bash', { command: 'node test/run.js' }, ctx);
      check('agent: bash sonucu testResult taşır', !!r.testResult && r.testResult.kind === 'test', r.testResult && r.testResult.kind);
      check('agent: test koşucu node-script', !!r.testResult && r.testResult.runner === 'node-script', r.testResult && r.testResult.runner);
      check('agent: test kanıtı pass', !!r.testResult && r.testResult.evidence === 'pass', r.testResult && r.testResult.evidence);
      check('agent: metinde kompakt özet', /testler: 2 geçti · 0 başarısız · 0 atlandı → doğrulandı/.test(String(r.output)), String(r.output).split('\n').filter((l) => l.startsWith('testler:')).join(' | '));

      const n = await A.executeTool('bash', { command: 'node -e "console.log(1)"' }, ctx);
      check('agent: test olmayan komut non_test', !!n.testResult && n.testResult.kind === 'non_test', n.testResult && n.testResult.kind);
      check('agent: test olmayan komut kanıt değil', !!n.testResult && n.testResult.evidence === 'unverified', n.testResult && n.testResult.evidence);
      check('agent: metinde test değil yazar', /test komutu değil/.test(String(n.output)), String(n.output).split('\n').filter((l) => l.startsWith('testler:')).join(' | '));
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* en iyi çaba */ }
    }
  }
  try { fs.rmSync(seedDir, { recursive: true, force: true }); } catch { /* en iyi çaba */ }
}

// ── matris + rapor ──────────────────────────────────────────────────────────

console.log('— sınıflandırma matrisi (koşucu × senaryo → kanıt) —');
for (const row of matrix) {
  console.log(row.id.padEnd(14) + ' '
    + `pass=${row.cells.pass} fail=${row.cells.fail} zero=${row.cells.zero} `
    + `skipped=${row.cells.skipped} unparseable=${row.cells.unparseable}`);
}
console.log('  (zero/skipped/unparseable → unverified; pass yalnız exit 0 + 0 düşen + 0 atlanan)');

const failed = results.filter((r) => !r.ok);
for (const r of failed) {
  console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== testresult-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
}
// agent.js require'ı canlı tutamaçlar bırakabilir (MCP/izleyici): kapı
// açıkça kapanır, aksi hâlde süreç asılı kalır.
process.exit(failed.length ? 1 : 0);
