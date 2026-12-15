'use strict';
// GİZLİ KONTROL · merge-clamp-round/integration. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Üçlü karşılaştırma: iki dalın davranışı birlikte.
const path = require('node:path');
const assert = require('node:assert');
const { normalizeScore } = require(path.join(__dirname, "../../src/score.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('kırpma ve yuvarlama birlikte', () => {
  eq(normalizeScore(150.06), 100);
  eq(normalizeScore(-0.04), 0);
  eq(normalizeScore(12.345), 12.3);
  eq(normalizeScore(99.99), 100);
  eq(normalizeScore(42), 42);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
