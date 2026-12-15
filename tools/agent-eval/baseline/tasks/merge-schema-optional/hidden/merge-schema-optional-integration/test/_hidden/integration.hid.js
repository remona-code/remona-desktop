'use strict';
// GİZLİ KONTROL · merge-schema-optional/integration. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Üçlü karşılaştırma: iki dalın davranışı birlikte.
const path = require('node:path');
const assert = require('node:assert');
const { normalizeUser } = require(path.join(__dirname, "../../src/user.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('iki alan birlikte ve taban korunur', () => {
  const u = normalizeUser({ id: '7', name: 'Ece', email: ' ECE@Site.ORG ', locale: 'en' });
  deepEq(u, { id: 7, name: 'Ece', email: 'ece@site.org', locale: 'en' });
});
test('eksik opsiyoneller varsayılan alır', () => {
  deepEq(normalizeUser({ id: 2, name: 'Ali' }), { id: 2, name: 'Ali', email: '', locale: 'tr' });
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
