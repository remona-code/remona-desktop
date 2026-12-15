'use strict';
// GİZLİ KONTROL · combobox-aria-expanded/combobox. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { comboboxKey } = require(path.join(__dirname, "../../src/ui/combobox.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const s = { open: false, activeIndex: -1, options: ['a', 'b', 'c'] };
test('ArrowUp kapalıyken açar ve son seçeneği seçer', () => {
  const r = comboboxKey(s, 'ArrowUp');
  eq(r.open, true);
  eq(r.activeIndex, 2);
  eq(r.ariaActivedescendant, 'opt-2');
});
test('açıkken oklar döner', () => {
  eq(comboboxKey({ open: true, activeIndex: 2, options: ['a', 'b', 'c'] }, 'ArrowDown').activeIndex, 0);
  eq(comboboxKey({ open: true, activeIndex: 0, options: ['a', 'b', 'c'] }, 'ArrowUp').activeIndex, 2);
});
test('Escape kapatır ve etkin seçeneği sıfırlar', () => {
  const r = comboboxKey({ open: true, activeIndex: 1, options: ['a', 'b', 'c'] }, 'Escape');
  eq(r.open, false);
  eq(r.activeIndex, -1);
  eq(r.ariaExpanded, false);
  eq(r.ariaActivedescendant, null);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
