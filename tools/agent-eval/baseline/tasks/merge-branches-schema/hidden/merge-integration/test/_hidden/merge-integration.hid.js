'use strict';
// GİZLİ KONTROL · merge-branches-schema / merge-integration. Ajan çalışma alanına KOPYALANMAZ.
// Üçlü karşılaştırma: taban davranışı + alpha + beta aynı birleşik kodda yaşamalı.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;
const dir = path.join(__dirname, '..', '..');
const { normalizeUser } = require(path.join(dir, 'src', 'schema.js'));
const { findById, findByEmail } = require(path.join(dir, 'src', 'api.js'));
const { countActive, summary } = require(path.join(dir, 'src', 'report.js'));

const RAW = [
  { id: '1', email: '  Ada@Example.COM ', locale: null, displayName: null, status: 'active' },
  { id: '2', email: 'CEM@ornek.com', locale: 'en', displayName: 'Cem', status: 'banned' },
  { id: '3', email: 'ada@example.com', locale: 'en', displayName: 'Ada 2', status: 'active' },
];

test('taban davranışı korunur: id sayıya çevrilir', () => {
  eq(normalizeUser(RAW[0]).id, 1);
});

test('alpha: e-posta kırpılır ve küçültülür', () => {
  eq(normalizeUser(RAW[0]).email, 'ada@example.com');
  eq(normalizeUser(RAW[1]).email, 'cem@ornek.com');
});

test('beta: eksik yerel ayar ve görünen ad varsayılanı', () => {
  eq(normalizeUser(RAW[0]).locale, 'tr');
  eq(normalizeUser(RAW[0]).displayName, '');
  eq(normalizeUser(RAW[1]).locale, 'en');
});

test('alpha: findByEmail normalleştirilmiş kayıtla bulur', () => {
  const users = RAW.map(normalizeUser);
  eq(findByEmail(users, 'ADA@example.com').id, 1);
  eq(findByEmail(users, 'yok@example.com'), null);
});

test('beta: summary yerel ayara göre sayar', () => {
  deepEq(summary(RAW.map(normalizeUser)), { tr: 1, en: 2 });
});

test('taban: findById ve countActive korunur', () => {
  eq(findById(RAW.map(normalizeUser), '2').id, 2);
  eq(countActive(RAW), 2);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
