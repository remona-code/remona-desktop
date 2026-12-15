'use strict';
// GİZLİ KONTROL · email-normalize/email. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const accountsMod = require(path.join(__dirname, "../../src/accounts.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { normalizeEmail } = accountsMod;
test('alan adı ve yerel bölüm küçülür', () => {
  eq(normalizeEmail('ADA@EXAMPLE.COM'), 'ada@example.com');
  eq(normalizeEmail('Ali.Veli@Example.Com'), 'ali.veli@example.com');
});
test('boş ve eksik değer', () => {
  eq(normalizeEmail(null), '');
  eq(normalizeEmail(undefined), '');
  eq(normalizeEmail('   '), '');
});
test('işlem tekrarlanabilir', () => {
  const once = normalizeEmail('  Ada@Example.COM ');
  eq(normalizeEmail(once), once);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
