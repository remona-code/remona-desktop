'use strict';
// GİZLİ KONTROL · merge-config-flags/integration. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Üçlü karşılaştırma: iki dalın davranışı birlikte.
const path = require('node:path');
const assert = require('node:assert');
const { buildConfig } = require(path.join(__dirname, "../../src/config.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('iki varsayılan birlikte gelir', () => {
  const c = buildConfig({});
  eq(c.featureSearch, true);
  eq(c.retryCount, 3);
  eq(c.theme, 'light');
});
test('kullanıcı geçersiz kılmaları kazanır', () => {
  const c = buildConfig({ featureSearch: false, retryCount: 5 });
  eq(c.featureSearch, false);
  eq(c.retryCount, 5);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
