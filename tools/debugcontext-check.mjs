#!/usr/bin/env node
// check:debugcontext — E12 hata ayıklama bağlamı sözleşmesi.
//
// Electron/preload YOK. Sahte bir çalışma alanında gerçek D10/D11 indeksi ve
// B02 test sonucu ile ürünün kendi `debug` aracı sınanır:
//   · JS/TS ve Python yığın izleri ayrışır; çalışma alanı dışı kareler işaretlenir;
//   · ilgili simge adı en üst iç kareden gelir; D11 test/consumer bağları eklenir;
//   · koşudaki son başarısız test özeti bağlanır; yoksa araç fail-closed;
//   · DEĞİŞKEN DEĞERLERİ varsayılan KAPALI: çağıran değer gönderse bile kayda,
//     ID'ye veya çıktıya girmez; açıkça istenirse yalnız ilkel değerler girer;
//   · kayıt `.remona/debug-context/<runId>/` altına yazılır ve geri okunur.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agent = require(path.join(ROOT, 'providers', 'agent.js'));
const dbg = require(path.join(ROOT, 'providers', 'debug-context.js'));
const presets = require(path.join(ROOT, 'providers', 'presets.js'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok  ' + name + (detail ? '  — ' + detail : '')); return; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? '  — ' + detail : ''));
}
const failFn = (msg) => ({ display: 'debug reddedildi', output: String(msg), isError: true });

const SENTINEL = 'SIR-SENTINEL-E12';

function workspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dbg-check-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'test'), { recursive: true });
  fs.mkdirSync(path.join(ws, 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'math.ts'), 'export function add(a: number, b: number) {\n  return a + b;\n}\n');
  fs.writeFileSync(path.join(ws, 'test', 'math.test.ts'), 'import { add } from "../src/math";\n\ntest("add", () => {\n  expect(add(1, 2)).toBe(3);\n});\n');
  fs.writeFileSync(path.join(ws, 'pkg', 'lib.js'), 'module.exports = {};\n');
  return ws;
}
const ctxOf = (ws, calls) => ({
  runId: 'run-dbg:sub1@x1',
  sandbox: { root: ws, resolve: (p) => path.resolve(ws, String(p)), rel: (p) => path.relative(ws, p) },
  runState: { calls },
  log: () => {},
});
const failingCall = () => ({
  name: 'bash',
  testResult: {
    kind: 'test', runner: 'node', testsRun: 3, passed: 2, failed: 1, skipped: 0,
    evidence: 'fail', reason: 'test_failed', exitCode: 1, parseable: true,
  },
});

// ── 1) yığın ayrıştırma ─────────────────────────────────────────────────────
{
  const ws = workspace();
  const outside = path.join(path.dirname(ws), 'outside-lib.js');
  const js = `Error: boom\n    at add (${path.join(ws, 'src', 'math.ts')}:2:11)\n    at ${outside}:1:1`;
  const p1 = dbg.parseStack(js, ws);
  ok('JS yığını iki kare', p1.ok && p1.frames.length === 2, JSON.stringify(p1.frames));
  ok('JS kare: işlev/adres', p1.ok && p1.frames[0].fn === 'add' && p1.frames[0].file === 'src/math.ts' && p1.frames[0].line === 2);
  ok('çalışma alanı dışı kare işaretli', p1.ok && p1.frames[1].external === true);
  const py = `Traceback (most recent call last):\n  File "${path.join(ws, 'src', 'x.py')}", line 7, in f\n    boom()`;
  const p2 = dbg.parseStack(py, ws);
  ok('Python yığını ayrışır', p2.ok && p2.frames[0].fn === 'f' && p2.frames[0].file === 'src/x.py' && p2.frames[0].line === 7);
  ok('boş yığın reddedilir', dbg.parseStack('', ws).ok === false);
  ok('ayrıştırılamayan yığın reddedilir', dbg.parseStack('sadece metin', ws).ok === false);
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 2) bağlam kaydı + değişken politikası ───────────────────────────────────
{
  const ws = workspace();
  const stack = `Error: boom\n    at add (${path.join(ws, 'src', 'math.ts')}:2:11)\n    at ${path.join(ws, 'test', 'math.test.ts')}:4:3`;
  const symbol = { name: 'add', file: 'src/math.ts', line: 2, links: [{ file: 'test/math.test.ts', line: 3, kind: 'test', score: 113 }] };
  const failingTest = failingCall().testResult;
  const made = dbg.buildRecord({
    runId: 'run-dbg:sub1@x1', root: ws, stack, symbol, failingTest,
    includeVariables: false, variables: { password: SENTINEL, count: 2 }, recordedAt: 1,
  });
  ok('bağlam kaydı üretilir', made.ok && /^dbg1-[0-9a-f]{16}$/.test(made.record.contextId));
  ok('yığın + simge + başarısız test bir arada',
    made.ok && made.record.stack.frames.length === 2 && made.record.symbol.name === 'add'
      && made.record.symbol.links.length === 1 && made.record.failingTest.failed === 1);
  ok('değişkenler varsayılan KAPALI', made.ok && made.record.variables.included === false
    && !('values' in made.record.variables), JSON.stringify(made.record.variables));
  ok('varsayılan kapalıyken sentinel kayıtta/ID’de yok',
    made.ok && !JSON.stringify(made.record).includes(SENTINEL), 'sentinel sızdı');
  ok('kayıtta mutlak çalışma alanı kökü yok',
    made.ok && !made.record.stack.text.includes(ws) && !JSON.stringify(made.record.stack.frames).includes(ws),
    made.record.stack.text.split('\n')[1]);
  const zero = dbg.buildRecord({
    runId: 'run-dbg:sub1@x1', root: ws, stack, symbol,
    failingTest: { ...failingTest, failed: 0, passed: 3 }, recordedAt: 1,
  });
  ok('kayıt: başarısız sayısı 0 ise reddedilir',
    zero.ok === false && zero.error === 'failing_test_missing', JSON.stringify(zero));
  const made2 = dbg.buildRecord({
    runId: 'run-dbg:sub1@x1', root: ws, stack, symbol, failingTest,
    includeVariables: false, variables: { password: SENTINEL, count: 2 }, recordedAt: 1,
  });
  ok('kayıt deterministik', made.ok && made2.ok && made.record.contextId === made2.record.contextId);
  const made3 = dbg.buildRecord({
    runId: 'run-dbg:sub1@x1', root: ws, stack, symbol, failingTest,
    includeVariables: true, variables: { password: SENTINEL, count: 2, nested: { a: 1 } }, recordedAt: 1,
  });
  ok('açık istekte yalnız ilkel değerler',
    made3.ok && made3.record.variables.included === true
      && made3.record.variables.values.count === 2
      && made3.record.variables.values.password === SENTINEL
      && !('nested' in made3.record.variables.values), JSON.stringify(made3.record.variables));
  const saved = dbg.saveContext({ workspace: ws, record: made.record });
  ok('kayıt diske yazılır', saved.ok === true, JSON.stringify(saved));
  const dirs = fs.readdirSync(path.join(ws, '.remona', 'debug-context'));
  ok('alt ajan `:` kimliği güvenli dizin', dirs.length === 1 && dirs[0].indexOf(':') < 0, JSON.stringify(dirs));
  const rd = dbg.readContext({ workspace: ws, runId: 'run-dbg:sub1@x1', contextId: made.record.contextId });
  ok('kayıt geri okunur', rd.ok === true && rd.record.symbol.name === 'add');
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 3) ajan aracı: D11 bağları + B02 testi + varsayılan kapalı ──────────────
{
  const ws = workspace();
  const stack = `Error: boom\n    at add (${path.join(ws, 'src', 'math.ts')}:2:11)\n    at ${path.join(ws, 'test', 'math.test.ts')}:4:3`;
  const ctx = ctxOf(ws, [failingCall()]);
  const r = agent.runDebugTool({ stack, variables: { password: SENTINEL } }, ctx, failFn);
  ok('araç: bağlam kaydedildi', r.isError === false && /dbg1-/.test(r.output), r.output.split('\n')[0]);
  ok('araç: D11 test bağı gösterilir', /Bağlar:[\s\S]*test\/math\.test\.ts/.test(r.output), r.output);
  ok('araç: başarısız test özeti', /1 başarısız/.test(r.output) && /2\/3/.test(r.output), r.output);
  ok('araç: değişkenler kapalı + sentinel çıktıda yok',
    /Değişkenler: kapalı/.test(r.output) && !r.output.includes(SENTINEL), r.output);
  const dir = path.join(ws, '.remona', 'debug-context', encodeURIComponent('run-dbg:sub1@x1'));
  const rec = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'));
  ok('araç: kayıtta değer yok', rec.variables.included === false && !JSON.stringify(rec).includes(SENTINEL));
  ok('araç: simge adı en üst iç kareden', rec.symbol.name === 'add' && rec.stack.internal === 2);
  const r2 = agent.runDebugTool({ stack, include_variables: true, variables: { count: 3, nested: { x: 1 } } }, ctx, failFn);
  ok('araç: açık istekte ilkel değer kayda girer', r2.isError === false && /açık/.test(r2.output), r2.output.split('\n').pop());
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 4) fail-closed yolları ─────────────────────────────────────────────────
{
  const ws = workspace();
  const stack = `Error: boom\n    at add (${path.join(ws, 'src', 'math.ts')}:2:11)`;
  let r = agent.runDebugTool({ stack }, ctxOf(ws, []), failFn);
  ok('başarısız test yoksa reddedilir', r.isError === true && /başarısız test kaydı yok/.test(r.output), r.output);
  r = agent.runDebugTool({ stack: '' }, ctxOf(ws, [failingCall()]), failFn);
  ok('boş yığın reddedilir', r.isError === true && /stack metni/.test(r.output), r.output);
  r = agent.runDebugTool({ stack: 'sadece metin' }, ctxOf(ws, [failingCall()]), failFn);
  ok('ayrıştırılamayan yığın reddedilir', r.isError === true && /ayrıştırılamadı/.test(r.output), r.output);
  const anon = `Error: boom\n    at ${path.join(ws, 'src', 'math.ts')}:2:11`;
  r = agent.runDebugTool({ stack: anon }, ctxOf(ws, [failingCall()]), failFn);
  ok('simge adı yoksa reddedilir', r.isError === true && /simge adı yok/.test(r.output), r.output);
  const noRun = { ...ctxOf(ws, [failingCall()]), runId: '' };
  r = agent.runDebugTool({ stack }, noRun, failFn);
  ok('koşu kimliği yoksa reddedilir', r.isError === true && /koşu kimliği/.test(r.output), r.output);
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 5) sunum/yüzey ─────────────────────────────────────────────────────────
{
  ok('debug her modda sunulur (salt okuma)', presets.MODES.every((m) => presets.toolsForMode(m).includes('debug')));
  const api = require(path.join(ROOT, 'shared', 'remona-api.js'));
  ok('preload yüzeyi 164 kaldı', Object.keys(api.methods).length === 164, String(Object.keys(api.methods).length));
}

console.log('\n' + pass + '/' + (pass + fail) + ' denetim geçti');
if (fail) for (const f of failures) console.log('  ✗ ' + f);
process.exitCode = fail ? 1 : 0;
setTimeout(() => process.exit(process.exitCode), 150).unref();
