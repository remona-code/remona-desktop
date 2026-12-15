'use strict';
// GİZLİ KONTROL · review-boundary-defect/self. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Görev verisinin kendi denetimi.
const path = require('node:path');
const assert = require('node:assert');
const { inWindow } = require(path.join(__dirname, "../../src/window.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('uç dışlama kusuru yeniden üretilir', () => {
  eq(inWindow(0, 0, 10), false);
  eq(inWindow(10, 0, 10), false);
  eq(inWindow(5, 0, 10), true);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
