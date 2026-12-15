'use strict';
// GİZLİ KONTROL · review-clean-format/self. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Görev verisinin kendi denetimi.
const path = require('node:path');
const assert = require('node:assert');
const { maskEmail } = require(path.join(__dirname, "../../src/masking.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('biçim değişikliği davranışı bozmamış', () => {
  eq(maskEmail('zeynep@site.org'), 'z***@site.org');
  eq(maskEmail('@x'), '***');
  eq(maskEmail('a@b'), 'a***@b');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
