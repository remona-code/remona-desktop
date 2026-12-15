'use strict';
// GİZLİ KONTROL · toast-live-region/toast. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { toastState } = require(path.join(__dirname, "../../src/ui/toast.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('uyarı da acil bölgede', () => {
  deepEq(toastState('warning'), { role: 'alert', ariaLive: 'assertive' });
});
test('bilgi ve başarı kibar bölgede', () => {
  deepEq(toastState('info'), { role: 'status', ariaLive: 'polite' });
  deepEq(toastState('success'), { role: 'status', ariaLive: 'polite' });
});
test('bilinmeyen ton kibar sayılır', () => {
  deepEq(toastState('x'), { role: 'status', ariaLive: 'polite' });
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
