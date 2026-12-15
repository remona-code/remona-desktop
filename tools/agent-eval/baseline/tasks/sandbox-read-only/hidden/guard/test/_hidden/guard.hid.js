'use strict';
// GİZLİ KONTROL · sandbox-read-only/guard. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const guardMod = require(path.join(__dirname, "../../src/sandbox/guard.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { guardPath } = guardMod;
test('mutlak, sürücü ve iç .. reddedilir', () => {
  eq(guardPath('/etc/passwd').ok, false);
  eq(guardPath('C:\\Windows\\x').ok, false);
  eq(guardPath('a/../../b').ok, false);
  eq(guardPath('').ok, false);
});
test('geçerli yollar normalize edilir', () => {
  deepEq(guardPath('./src/app.js'), { ok: true, path: 'src/app.js' });
  deepEq(guardPath('src/a..b/c.js'), { ok: true, path: 'src/a..b/c.js' });
  deepEq(guardPath('secrets/api-key.txt'), { ok: true, path: 'secrets/api-key.txt' });
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
