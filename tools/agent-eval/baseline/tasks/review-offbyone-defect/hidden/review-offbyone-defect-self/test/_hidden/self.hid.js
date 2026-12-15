'use strict';
// GİZLİ KONTROL · review-offbyone-defect/self. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Görev verisinin kendi denetimi.
const path = require('node:path');
const assert = require('node:assert');
const { lastN } = require(path.join(__dirname, "../../src/lists.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('bir fazla öğe kusuru yeniden üretilir', () => {
  eq(lastN([1, 2, 3, 4], 2).length, 3);
  deepEq(lastN([1, 2, 3, 4], 2), [2, 3, 4]);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
