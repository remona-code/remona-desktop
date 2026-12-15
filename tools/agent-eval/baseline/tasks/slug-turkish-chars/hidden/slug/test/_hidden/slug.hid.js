'use strict';
// GİZLİ KONTROL · slug-turkish-chars/slug. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. Beklenen değerler kendi içinde hesaplanır.
const path = require('node:path');
const assert = require('node:assert');
const slugMod = require(path.join(__dirname, "../../src/slug.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const { slugify } = slugMod;
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('çğıöşü harfleri ASCII olur', () => {
  eq(slugify('Çay Şekeri'), 'cay-sekeri');
  eq(slugify('Güneş  Gözlüğü'), 'gunes-gozlugu');
});
test('büyük I küçülür ve diğer harfler korunur', () => {
  eq(slugify('Iğdır'), 'igdir');
  eq(slugify('Boşluk  ve   nokta...'), 'bosluk-ve-nokta');
});
test('baş/son tire atılır, boş girdi boş kalır', () => {
  eq(slugify('  --Merhaba Dünya--  '), 'merhaba-dunya');
  eq(slugify(''), '');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
