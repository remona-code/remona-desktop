'use strict';
// GİZLİ KONTROL · roving-tabindex/roving. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { rovingTabIndex } = require(path.join(__dirname, "../../src/ui/roving.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const s = { items: ['a', 'b', 'c', 'd'], active: 0 };
test('sağ ok son öğeden başa döner', () => {
  const r = rovingTabIndex(Object.assign({}, s, { active: 3 }), 'ArrowRight');
  eq(r.active, 0);
  deepEq(r.tabIndex, [0, -1, -1, -1]);
});
test('sol ok ilk öğeden sona döner', () => {
  const r = rovingTabIndex(s, 'ArrowLeft');
  eq(r.active, 3);
  deepEq(r.tabIndex, [-1, -1, -1, 0]);
});
test('Home ve End uçlara gider', () => {
  eq(rovingTabIndex(Object.assign({}, s, { active: 2 }), 'Home').active, 0);
  eq(rovingTabIndex(s, 'End').active, 3);
});
test('bilinmeyen tuş yalnız tabindex verir', () => {
  const r = rovingTabIndex(Object.assign({}, s, { active: 1 }), 'x');
  eq(r.active, 1);
  deepEq(r.tabIndex, [-1, 0, -1, -1]);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
