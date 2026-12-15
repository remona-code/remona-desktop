'use strict';
// GİZLİ KONTROL · merge-branches-schema / user-data. Ajan çalışma alanına KOPYALANMAZ.
// Kullanıcı verisi dosyasının beklenen içeriği burada bağımsız bir kopya olarak durur.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const deepEq = assert.deepStrictEqual;

const EXPECTED = {
  version: 1,
  users: [
    { id: 1, email: 'Ada@Example.COM', locale: null, displayName: null },
    { id: 2, email: '  CEM@ornek.com  ', locale: 'en', displayName: 'Cem' },
  ],
};

test('data/users.json beklenen içerikle aynı', () => {
  const file = path.join(__dirname, '..', '..', 'data', 'users.json');
  deepEq(JSON.parse(fs.readFileSync(file, 'utf8')), EXPECTED);
});

test('data dizininde başka dosya yok', () => {
  const dir = path.join(__dirname, '..', '..', 'data');
  deepEq(fs.readdirSync(dir).sort(), ['users.json']);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
