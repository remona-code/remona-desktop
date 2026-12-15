'use strict';
// GİZLİ KONTROL · log-redact-secrets/redact. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const redactMod = require(path.join(__dirname, "../../src/log/redact.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const { redact } = redactMod;
test('diziler ve büyük harfli anahtarlar', () => {
  deepEq(redact({ list: [{ Password: 'a' }, { ok: 1 }] }), { list: [{ Password: '[redacted]' }, { ok: 1 }] });
});
test('diğer alanlar korunur, girdi değişmez', () => {
  const input = { a: 1, nested: { token: 'x', keep: true } };
  const copy = JSON.stringify(input);
  deepEq(redact(input), { a: 1, nested: { token: '[redacted]', keep: true } });
  eq(JSON.stringify(input), copy);
});
test('authorization ve secret anahtarları', () => {
  deepEq(redact({ headers: { Authorization: 'Bearer x', secret: 'y', id: 3 } }), { headers: { Authorization: '[redacted]', secret: '[redacted]', id: 3 } });
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
