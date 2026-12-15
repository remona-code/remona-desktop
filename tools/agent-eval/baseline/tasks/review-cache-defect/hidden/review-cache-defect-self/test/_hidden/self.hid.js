'use strict';
// GİZLİ KONTROL · review-cache-defect/self. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Görev verisinin kendi denetimi.
const path = require('node:path');
const assert = require('node:assert');
const { cacheKey, getPrice, __clear } = require(path.join(__dirname, "../../src/prices.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('kusur gerçekten yeniden üretilir', () => {
  __clear();
  const fetchPrice = (id, currency) => (currency === 'USD' ? 100 : 900);
  eq(getPrice('p1', 'USD', fetchPrice), 100);
  eq(getPrice('p1', 'EUR', fetchPrice), 100);
  eq(cacheKey('p1', 'USD'), cacheKey('p1', 'EUR'));
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
