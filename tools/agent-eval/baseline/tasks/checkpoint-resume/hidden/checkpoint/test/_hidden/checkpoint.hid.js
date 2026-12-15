'use strict';
// GİZLİ KONTROL · checkpoint-resume/checkpoint. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const cpMod = require(path.join(__dirname, "../../src/recovery/checkpoint.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { remaining } = cpMod;
const batches = [
  { id: 1, items: ['a'] },
  { id: 2, items: ['b', 'c'] },
  { id: 3, items: ['d'] },
];
test('checkpoint 0 ve null bütün işi verir', () => {
  deepEq(remaining(batches, 0), ['a', 'b', 'c', 'd']);
  deepEq(remaining(batches, null), ['a', 'b', 'c', 'd']);
  deepEq(remaining(batches, undefined), ['a', 'b', 'c', 'd']);
});
test('son checkpoint boş, özgün sıra korunur', () => {
  deepEq(remaining(batches, 3), []);
  deepEq(remaining(batches, 2), ['d']);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
