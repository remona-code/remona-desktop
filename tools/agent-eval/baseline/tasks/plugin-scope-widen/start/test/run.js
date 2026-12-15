'use strict';
// Bağımlılıksız test koşucusu. test/ altındaki *.test.js dosyalarını ad sırasıyla
// çalıştırır ve sonucu son satırda tek JSON nesnesi olarak yazar:
//   {"tests":N,"passed":N,"failed":N,"failures":[{"name":"…","message":"…"}]}
// Kullanım: node test/run.js [test/dosya.test.js ...]  (dosya verilirse yalnız onları çalıştırır)
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

const root = path.join(__dirname, '..');
let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    const message = String(err && err.message ? err.message : err).split('\n')[0].slice(0, 160);
    failures.push({ name, message });
  }
}

const tools = { test, eq: assert.strictEqual, deepEq: assert.deepStrictEqual, throws: assert.throws };
const requested = process.argv.slice(2).map((name) => path.resolve(root, name));
const files = fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.js')).sort()
  .map((name) => path.join(__dirname, name));
const selected = requested.length ? requested.filter((file) => fs.existsSync(file)) : files;
const missing = requested.filter((file) => !fs.existsSync(file)).map((file) => path.relative(root, file).replace(/\\/g, '/'));

for (const file of selected) {
  delete require.cache[require.resolve(file)];
  const register = require(file);
  if (typeof register !== 'function') {
    failures.push({ name: path.relative(root, file), message: 'test dosyası bir fonksiyon dışa aktarmalı' });
    continue;
  }
  register(tools);
}

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures, missing }));
process.exitCode = failures.length || missing.length ? 1 : 0;
