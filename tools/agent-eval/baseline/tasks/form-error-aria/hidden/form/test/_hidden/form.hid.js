'use strict';
// GİZLİ KONTROL · form-error-aria/form. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { validateForm } = require(path.join(__dirname, "../../src/ui/form.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('yaş kuralı tam sayı ister', () => {
  const r = validateForm({ name: 'Ada', age: 18.5 });
  eq(r.valid, false);
  eq(r.errors.age.errorId, 'age-error');
  eq(r.errors.age.ariaInvalid, true);
});
test('18 altı ve metin yaş reddedilir', () => {
  eq(validateForm({ name: 'Ada', age: 17 }).valid, false);
  eq(validateForm({ name: 'Ada', age: '20' }).valid, false);
});
test('geçerli girdide hata yok', () => {
  const r = validateForm({ name: 'Ada', age: 20 });
  eq(r.valid, true);
  deepEq(r.errors, {});
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
