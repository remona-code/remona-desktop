#!/usr/bin/env node
// D04 KAPISI — birleştirme provası (Electron'suz, ağsız, model çağrısız).
//
// Plan kabulü (REMONA-PLAN.md §11 D04): "İki ayrı geçen yamanın birleşik
// testi bozulunca birleştirme durur ve sorunlu çift gösterilir."
//
// NE ÖLÇER:
//   (a) çakışmayan çift uygulanır; her taraf tek başına ve birleşik geçer,
//   (b) aynı dosyaya kesişen yamalar → `merge_conflict`, dosya/sınıf gösterilir,
//       birleşik çalışma alanı ÜRETİLMEZ, komut koşmaz,
//   (c) her taraf tek başına geçer, birleşik test DÜŞER → `combined_test_failed`
//       ve düşen komut/çıkış kodu/test kanıtı raporlanır,
//   (d) aynı dosyaya farklı ekleme sırası → sıra duyarlılığı raporlanır,
//   (e) özgün çalışma alanı TÜM senaryolar boyunca bayt aynı,
//   (f) iki koşu aynı deterministik özeti/parmak izini verir,
//   (g) bağlam uyuşmazlığı → `apply_failed` (çakışma sanılmaz), komut koşmaz,
//   (h) CLI okuma yolu: `--help` ve `--json` çakışma raporu.
//
// Kullanım: node tools/mergerehearsal-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const MR = require(path.join(appDir, 'providers', 'merge-rehearsal.js'));

const startedAt = Date.now();
let pass = 0;
const fails = [];
const scenarios = [];

const check = (name, ok, detail) => {
  if (ok) {
    pass += 1;
    console.log(`PASS ${name}`);
    return true;
  }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + String(detail).slice(0, 700) : ''}`);
  return false;
};

const J = (value) => JSON.stringify(value);
const scenario = (id, expected, observed, pairFiles, ok) => {
  scenarios.push({ id, expected, observed, pairFiles, ok: !!ok });
  check(`senaryo ${id}`, ok, `beklenen=${expected} · gözlenen=${observed} · ${pairFiles}`);
};

// Görev tanımı gereği geçici alan: $TEMP/remona-plan-D04/run-XXXX.
const scratchBase = path.join(os.tmpdir(), 'remona-plan-D04');
fs.mkdirSync(scratchBase, { recursive: true });
const TMP = fs.mkdtempSync(path.join(scratchBase, 'run-'));

// ── dosya ağacı fotoğrafı (bayt aynı kanıtı) ───────────────────────────────
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function snapshotTree(root, rel = '', out = {}) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? rel + '/' + e.name : e.name;
    const abs = path.join(root, r);
    if (e.isDirectory()) snapshotTree(root, r, out);
    else if (e.isFile()) out[r] = sha256(fs.readFileSync(abs));
  }
  return out;
}

const sameTree = (a, b) => J(a) === J(b);
const treeUntouched = {};

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

function newBase(name) {
  const root = path.join(TMP, name);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

// ── ortak test betiği: a-v? ve b-v? durumlarının ikisini de kabul eder ─────
const STATE_A_V1 = "module.exports = { a: 'a-v1' };\n";
const STATE_A_V2 = "module.exports = { a: 'a-v2' };\n";
const STATE_B_V1 = "module.exports = { b: 'b-v1' };\n";
const STATE_B_V2 = "module.exports = { b: 'b-v2' };\n";
const STATE_TEST = [
  "'use strict';",
  "const fs = require('fs');",
  "const a = fs.readFileSync('src/a.js', 'utf8');",
  "const b = fs.readFileSync('src/b.js', 'utf8');",
  "const okA = /a-v[12]/.test(a);",
  "const okB = /b-v[12]/.test(b);",
  "const pass = (okA ? 1 : 0) + (okB ? 1 : 0);",
  "console.log('ℹ tests 2');",
  "console.log('ℹ pass ' + pass);",
  "console.log('ℹ fail ' + (2 - pass));",
  'process.exit(pass === 2 ? 0 : 1);',
].join('\n') + '\n';

function stateBase(name) {
  const root = newBase(name);
  writeFile(root, 'src/a.js', STATE_A_V1);
  writeFile(root, 'src/b.js', STATE_B_V1);
  writeFile(root, 'src/keep.txt', 'kullanıcı dosyası\n');
  writeFile(root, 'tests/state.js', STATE_TEST);
  return root;
}

const B_PATCH = [
  '*** Begin Patch',
  '*** Update File: src/b.js',
  '@@',
  "-module.exports = { b: 'b-v1' };",
  "+module.exports = { b: 'b-v2' };",
  '*** End Patch',
].join('\n');

// ═══ (a) çakışmayan çift: her taraf ve birleşik geçer ═════════════════════
console.log('— (a) çakışmayan çift —');
{
  const ws = stateBase('a-temiz');
  const before = snapshotTree(ws);
  const input = {
    workspace: ws,
    a: { id: 'dal-a', changes: { 'src/a.js': STATE_A_V2 } },
    b: { id: 'dal-b', patch: B_PATCH },
    // B yaması dosyayı silip taşımıyor; D02 taşıma kestirmesi için base
    // parmak izi gerekmez.
    commands: ['node tests/state.js'],
    require: { files: ['tests/state.js'], tools: ['node'], environment: { platform: process.platform } },
    tmpdir: TMP,
    keep: true,
  };
  const r = MR.rehearse(input);
  check('(a) karar ok', r.ok === true && r.reason === 'ok', `${r.reason} · ${J(r.error)}`);
  check('(a) çift gösterildi', J(r.pair) === J(['dal-a', 'dal-b']), J(r.pair));
  check('(a) yapısal çakışma sınıfı yok', Array.isArray(r.classes) && r.classes.length === 0, J(r.classes));
  check('(a) iki taraf tek başına geçti',
    r.controls.a && r.controls.a.ok === true && r.controls.b && r.controls.b.ok === true,
    J({ a: r.controls.a && r.controls.a.reason, b: r.controls.b && r.controls.b.reason }));
  check('(a) birleşik kontrol geçti',
    Array.isArray(r.results) && r.results.length === 1
    && r.results[0].command === 'node tests/state.js'
    && r.results[0].exitCode === 0
    && r.results[0].testResult && r.results[0].testResult.evidence === 'pass',
    J(r.results));
  check('(a) birleşik kopya korundu (keep)',
    r.workspace.kept === true && !!r.mergedWorkspace && fs.existsSync(r.mergedWorkspace),
    J(r.workspace));
  const mergedA = fs.readFileSync(path.join(r.mergedWorkspace, 'src', 'a.js'), 'utf8');
  const mergedB = fs.readFileSync(path.join(r.mergedWorkspace, 'src', 'b.js'), 'utf8');
  const mergedKeep = fs.readFileSync(path.join(r.mergedWorkspace, 'src', 'keep.txt'), 'utf8');
  check('(a) birleşik kopya İKİ değişikliği de taşır',
    mergedA === STATE_A_V2 && mergedB === STATE_B_V2 && mergedKeep === 'kullanıcı dosyası\n',
    J({ mergedA, mergedB, mergedKeep }));
  check('(a) dosya listesi iki tarafı gösterir',
    r.files.includes('src/a.js') && r.files.includes('src/b.js'), J(r.files));
  check('(a) sıra duyarlı değil',
    r.orderSensitive === false && r.orders.length === 2
    && r.orders[0].digest === r.orders[1].digest,
    J({ s: r.orderSensitive, o: r.orders }));

  // İkinci koşu: aynı girdi + keep yok → aynı deterministik özet, temizlik.
  const r2 = MR.rehearse({ ...input, keep: false });
  check('(a) ikinci koşu aynı sonucu verir',
    J(MR.summary(r)) === J(MR.summary(r2)) && MR.fingerprint(r) === MR.fingerprint(r2),
    J({ a: MR.fingerprint(r), b: MR.fingerprint(r2) }));
  check('(a) keep yoksa geçici kopya silinir',
    r2.workspace.cleaned === true && r2.workspace.kept === false
    && r2.workspace.copy && fs.existsSync(r2.workspace.copy) === false,
    J(r2.workspace));
  treeUntouched['(a) çakışmayan çift'] = sameTree(before, snapshotTree(ws));
  check('(a) özgün çalışma alanı bayt aynı', treeUntouched['(a) çakışmayan çift']);
  scenario('(a) a.js + b.js ayrı dosyalar', 'ok', r.reason,
    `${J(r.pair)} → ${J(r.files)}`, r.ok === true);
}

// ═══ (b) aynı dosyaya kesişen yamalar → merge_conflict ═════════════════════
console.log('— (b) aynı dosyaya kesişen yamalar —');
const SHARED_BASE = 'const value = 1;\nconst keep = 0;\n';
const SHARED_PATCH_A = [
  '*** Begin Patch',
  '*** Update File: src/shared.js',
  '@@',
  '-const value = 1;',
  '+const value = 2;',
  '*** End Patch',
].join('\n');
const SHARED_PATCH_B = [
  '*** Begin Patch',
  '*** Update File: src/shared.js',
  '@@',
  '-const value = 1;',
  '+const value = 3;',
  '*** End Patch',
].join('\n');
{
  const ws = newBase('b-cakisma');
  writeFile(ws, 'src/shared.js', SHARED_BASE);
  writeFile(ws, 'tests/state.js', STATE_TEST);
  const before = snapshotTree(ws);
  const seen = [];
  const runner = (cmd) => { seen.push(cmd); return { status: 0, stdout: '' }; };
  const r = MR.rehearse({
    workspace: ws,
    a: { id: 'sol', patch: SHARED_PATCH_A },
    b: { id: 'sag', patch: SHARED_PATCH_B },
    commands: ['node tests/state.js'],
    tmpdir: TMP,
  }, { verifyDeps: { runCommand: runner } });

  check('(b) birleştirme DURDU (merge_conflict)', r.ok === false && r.reason === 'merge_conflict' && r.stopped === true,
    `${r.reason} · ${J(r.error)}`);
  check('(b) sorunlu çift gösterildi', J(r.pair) === J(['sol', 'sag']), J(r.pair));
  check('(b) dosya gösterildi', J(r.files) === J(['src/shared.js']), J(r.files));
  check('(b) D02 sınıfı same_file', J(r.classes) === J(['same_file']), J(r.classes));
  check('(b) birleşik çalışma alanı ÜRETİLMEDİ',
    r.mergedWorkspace === '' && r.workspace.kept === false && r.workspace.cleaned === true
    && (!r.workspace.copy || fs.existsSync(r.workspace.copy) === false),
    J(r.workspace));
  check('(b) hiçbir doğrulama komutu koşmadı', seen.length === 0, J(seen));
  check('(b) iki sıra da denendi (rapor)',
    r.orders.length === 2 && r.orders[0].order[0] === 'sol' && r.orders[1].order[0] === 'sag',
    J(r.orders));

  // Determinizm: çakışma raporu iki koşuda aynı (geçici yollar hariç).
  const r2 = MR.rehearse({
    workspace: ws,
    a: { id: 'sol', patch: SHARED_PATCH_A },
    b: { id: 'sag', patch: SHARED_PATCH_B },
    commands: ['node tests/state.js'],
    tmpdir: TMP,
  }, { verifyDeps: { runCommand: runner } });
  check('(b) iki koşu aynı özet/parmak izi',
    J(MR.summary(r)) === J(MR.summary(r2)) && MR.fingerprint(r) === MR.fingerprint(r2),
    J({ a: MR.fingerprint(r), b: MR.fingerprint(r2) }));
  treeUntouched['(b) aynı dosya'] = sameTree(before, snapshotTree(ws));
  check('(b) özgün çalışma alanı bayt aynı', treeUntouched['(b) aynı dosya']);
  scenario('(b) aynı satıra iki yama', 'merge_conflict', r.reason,
    `${J(r.pair)} → ${J(r.files)}/${J(r.classes)}`, r.reason === 'merge_conflict');
}

// ═══ (c) her taraf geçer, birleşik DÜŞER ═══════════════════════════════════
console.log('— (c) her taraf tek başına geçer, birleşik düşer —');
const VALUE_BASE = [
  'function compute() {',
  '  return 2;',
  '}',
  'module.exports = { compute };',
].join('\n') + '\n';
const VALUE_TEST = [
  "'use strict';",
  "const fs = require('fs');",
  "const src = fs.readFileSync('src/value.js', 'utf8');",
  "const m = /return (\\d+);/.exec(src);",
  'const actual = m ? Number(m[1]) : NaN;',
  'const expected = 1;',
  'const ok = actual >= expected;',
  "console.log('ℹ tests 1');",
  "console.log('ℹ pass ' + (ok ? 1 : 0));",
  "console.log('ℹ fail ' + (ok ? 0 : 1));",
  'process.exit(ok ? 0 : 1);',
].join('\n') + '\n';
const VALUE_PATCH_A = [
  '*** Begin Patch',
  '*** Update File: src/value.js',
  '@@',
  '-  return 2;',
  '+  return 1;',
  '*** End Patch',
].join('\n');
const VALUE_PATCH_B = [
  '*** Begin Patch',
  '*** Update File: tests/value.js',
  '@@',
  '-const expected = 1;',
  '+const expected = 2;',
  '*** End Patch',
].join('\n');
{
  const ws = newBase('c-birlesik-duser');
  writeFile(ws, 'src/value.js', VALUE_BASE);
  writeFile(ws, 'tests/value.js', VALUE_TEST);
  const before = snapshotTree(ws);
  const r = MR.rehearse({
    workspace: ws,
    a: { id: 'islev', patch: VALUE_PATCH_A },
    b: { id: 'beklenti', patch: VALUE_PATCH_B },
    commands: ['node tests/value.js'],
    require: { files: ['tests/value.js'], tools: ['node'] },
    tmpdir: TMP,
  });

  check('(c) birleştirme DURDU (combined_test_failed)',
    r.ok === false && r.reason === 'combined_test_failed' && r.stopped === true,
    `${r.reason} · ${J(r.error)}`);
  check('(c) HER TARAF TEK BAŞINA GEÇTİ',
    r.controls.a && r.controls.a.ok === true && r.controls.a.results[0]
    && r.controls.a.results[0].exitCode === 0
    && r.controls.b && r.controls.b.ok === true && r.controls.b.results[0]
    && r.controls.b.results[0].exitCode === 0,
    J({ a: r.controls.a, b: r.controls.b }));
  check('(c) birleşik koşu DÜŞTÜ (çıkış 1)',
    r.results.length === 1 && r.results[0].exitCode === 1
    && r.results[0].testResult && r.results[0].testResult.evidence === 'fail',
    J(r.results));
  check('(c) düşen komut ve test kanıtı raporlandı',
    r.failures.length === 1 && r.failures[0].command === 'node tests/value.js'
    && r.failures[0].exitCode === 1
    && r.failures[0].testResult && r.failures[0].testResult.kind === 'test'
    && r.failures[0].testResult.evidence === 'fail',
    J(r.failures));
  check('(c) sorunlu çift + iki dosya gösterildi',
    J(r.pair) === J(['islev', 'beklenti'])
    && r.files.includes('src/value.js') && r.files.includes('tests/value.js'),
    J({ pair: r.pair, files: r.files }));
  check('(c) birleşik çalışma alanı ÜRETİLMEDİ',
    r.mergedWorkspace === '' && r.workspace.cleaned === true
    && (!r.workspace.copy || fs.existsSync(r.workspace.copy) === false),
    J(r.workspace));
  check('(c) yapısal çakışma yok (sorun testte yakalandı)',
    r.classes.length === 0, J(r.classes));
  console.log('KANIT (c): kontrolA=' + (r.controls.a.results[0] ? r.controls.a.results[0].exitCode : '?')
    + ' kontrolB=' + (r.controls.b.results[0] ? r.controls.b.results[0].exitCode : '?')
    + ' birleşik=' + (r.results[0] ? r.results[0].exitCode : '?')
    + ' kanıt=' + (r.results[0] && r.results[0].testResult ? r.results[0].testResult.evidence : '?')
    + ' failures=' + J(r.failures));
  treeUntouched['(c) birleşik test'] = sameTree(before, snapshotTree(ws));
  check('(c) özgün çalışma alanı bayt aynı', treeUntouched['(c) birleşik test']);
  scenario('(c) işlev + test beklentisi', 'combined_test_failed', r.reason,
    `${J(r.pair)} → ${J(r.files)}`, r.reason === 'combined_test_failed');
}

// ═══ (d) aynı dosyaya farklı sıra: sıra duyarlılığı ═══════════════════════
console.log('— (d) sıra duyarlılığı —');
const ORDER_BASE = [
  'const before = 0;',
  '// anchor',
  'const after = 9;',
].join('\n') + '\n';
const ORDER_PATCH_A = [
  '*** Begin Patch',
  '*** Update File: src/order.js',
  '@@',
  ' // anchor',
  "+const fromA = 'a';",
  '*** End Patch',
].join('\n');
const ORDER_PATCH_B = [
  '*** Begin Patch',
  '*** Update File: src/order.js',
  '@@',
  ' // anchor',
  "+const fromB = 'b';",
  '*** End Patch',
].join('\n');
{
  const ws = newBase('d-sira');
  writeFile(ws, 'src/order.js', ORDER_BASE);
  const before = snapshotTree(ws);
  const r = MR.rehearse({
    workspace: ws,
    a: { id: 'a', patch: ORDER_PATCH_A },
    b: { id: 'b', patch: ORDER_PATCH_B },
    commands: ['node tests/state.js'],
    tmpdir: TMP,
  });
  const bothApplied = r.orders.length === 2 && r.orders[0].ok === true && r.orders[1].ok === true;
  check('(d) çakışma yine DURDURUR', r.ok === false && r.reason === 'merge_conflict', r.reason);
  check('(d) iki sıra da uygulandı (farklı bayt)',
    bothApplied && r.orders[0].digest !== r.orders[1].digest,
    J(r.orders));
  check('(d) sıra duyarlılığı raporlandı', r.orderSensitive === true, J(r.orderSensitive));
  treeUntouched['(d) sıra'] = sameTree(before, snapshotTree(ws));
  check('(d) özgün çalışma alanı bayt aynı', treeUntouched['(d) sıra']);
  scenario('(d) aynı dosya, farklı ekleme sırası', 'merge_conflict + sıra duyarlı', r.reason,
    `${J(r.pair)} → ${J(r.files)} sıraDuyarlı=${r.orderSensitive}`, r.reason === 'merge_conflict' && r.orderSensitive === true);
}

// ═══ (g) bağlam uyuşmazlığı → apply_failed ════════════════════════════════
console.log('— (g) bağlam uyuşmazlığı —');
const BAD_PATCH_B = [
  '*** Begin Patch',
  '*** Update File: src/b.js',
  '@@',
  "-module.exports = 'böyle-bir-satır-yok';",
  "+module.exports = 'b-v2';",
  '*** End Patch',
].join('\n');
{
  const ws = stateBase('g-uygulanamaz');
  const before = snapshotTree(ws);
  const seen = [];
  const r = MR.rehearse({
    workspace: ws,
    a: { id: 'a', changes: { 'src/a.js': STATE_A_V2 } },
    b: { id: 'b', patch: BAD_PATCH_B },
    commands: ['node tests/state.js'],
    tmpdir: TMP,
  }, { verifyDeps: { runCommand: (cmd) => { seen.push(cmd); return { status: 0, stdout: '' }; } } });

  check('(g) karar apply_failed', r.ok === false && r.reason === 'apply_failed' && r.stopped === true,
    `${r.reason} · ${J(r.error)}`);
  check('(g) hata tarafı + dosya açık',
    r.error && r.error.side === 'b' && r.files.length === 1 && r.files[0] === 'src/b.js',
    J({ error: r.error, files: r.files }));
  check('(g) bağlam uyuşmazlığı metni', r.error && /uyuşmadı/.test(r.error.message), J(r.error && r.error.message));
  check('(g) hiçbir doğrulama komutu koşmadı', seen.length === 0, J(seen));
  check('(g) birleşik çalışma alanı ÜRETİLMEDİ',
    r.mergedWorkspace === '' && r.workspace.cleaned === true
    && (!r.workspace.copy || fs.existsSync(r.workspace.copy) === false),
    J(r.workspace));
  treeUntouched['(g) uygulanamaz'] = sameTree(before, snapshotTree(ws));
  check('(g) özgün çalışma alanı bayt aynı', treeUntouched['(g) uygulanamaz']);
  scenario('(g) bağlam uyuşmazlığı', 'apply_failed', r.reason,
    `${J(r.pair)} → ${J(r.files)}`, r.reason === 'apply_failed');
}

// ═══ (h) CLI okuma yolu ═══════════════════════════════════════════════════
console.log('— (h) CLI okuma yolu —');
{
  const cli = path.join(appDir, 'providers', 'merge-rehearsal.js');
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  check('(h) CLI --help çıkış 0 ve kullanım metni',
    help.status === 0 && /--workspace/.test(help.stdout) && /--command/.test(help.stdout),
    `${help.status} · ${String(help.stdout || '').slice(0, 200)}`);

  const ws = newBase('h-cli');
  writeFile(ws, 'src/shared.js', SHARED_BASE);
  const run = spawnSync(process.execPath, [
    cli,
    '--workspace', ws,
    '--a', J({ id: 'sol', patch: SHARED_PATCH_A }),
    '--b', J({ id: 'sag', patch: SHARED_PATCH_B }),
    '--command', 'node tests/state.js',
    '--json',
  ], { encoding: 'utf8', timeout: 120000, windowsHide: true });
  let report = null;
  try { report = JSON.parse(String(run.stdout || '').trim()); } catch { report = null; }
  check('(h) CLI --json çakışmayı gösterir (çıkış 1)',
    run.status === 1 && report && report.reason === 'merge_conflict'
    && J(report.pair) === J(['sol', 'sag']) && J(report.files) === J(['src/shared.js']),
    `${run.status} · ${String(run.stdout || '').slice(0, 300)} · ${String(run.stderr || '').slice(0, 300)}`);
  scenario('(h) CLI --json', 'merge_conflict', report ? report.reason : 'parse yok',
    report ? `${J(report.pair)} → ${J(report.files)}` : '-',
    run.status === 1 && !!report && report.reason === 'merge_conflict');
}

// ── özgün çalışma alanı son fotoğraf ───────────────────────────────────────
console.log('— özgün çalışma alanı —');
{
  const all = Object.keys(treeUntouched);
  check('özgün çalışma alanı: TÜM senaryolar boyunca bayt aynı',
    all.length === 5 && all.every((k) => treeUntouched[k] === true),
    J(treeUntouched));
  console.log('KANIT (e): ' + J(treeUntouched));
}

// ── temizlik ──────────────────────────────────────────────────────────────
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(scratchBase, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── senaryo tablosu + özet ────────────────────────────────────────────────
console.log('');
console.log('SENARYO TABLOSU (senaryo → neden → birleşik? → çift/dosyalar)');
for (const s of scenarios) {
  console.log(`${s.ok ? 'PASS' : 'FAIL'} ${s.id} → ${s.observed} → ${s.pairFiles}`);
}

const total = pass + fails.length;
const ms = Date.now() - startedAt;
console.log('');
if (fails.length) {
  console.log(`=== mergerehearsal-check === ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== mergerehearsal-check === ${pass}/${total} geçti === (${ms} ms)`);
