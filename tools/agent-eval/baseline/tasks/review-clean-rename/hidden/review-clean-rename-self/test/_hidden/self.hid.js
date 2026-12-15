'use strict';
// GİZLİ KONTROL · review-clean-rename/self. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Görev verisinin kendi denetimi.
const path = require('node:path');
const assert = require('node:assert');
const { formatPrice, priceLabel } = require(path.join(__dirname, "../../src/pricing.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('davranış değişikliği yok', () => {
  eq(formatPrice(0), '0.00');
  eq(formatPrice(1999), '19.99');
  eq(priceLabel(1999, 'USD'), '19.99 USD');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
