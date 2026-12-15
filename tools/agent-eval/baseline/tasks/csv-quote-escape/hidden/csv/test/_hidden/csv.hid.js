'use strict';
// GİZLİ KONTROL · csv-quote-escape/csv. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const csvMod = require(path.join(__dirname, "../../src/csv.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { toCsvLine } = csvMod;
test('satır sonu taşıyan alan tırnaklanır', () => {
  eq(toCsvLine(['x\ny', 'z']), '"x\ny",z');
  eq(toCsvLine(['a\r\nb']), '"a\r\nb"');
});
test('yalın alanlar tırnaksız kalır', () => {
  eq(toCsvLine(['ada', 3, true]), 'ada,3,true');
  eq(toCsvLine(['']), '');
});
test('birden çok tırnak ve virgül birlikte', () => {
  eq(toCsvLine(['"a","b"']), '"""a"",""b"""');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
