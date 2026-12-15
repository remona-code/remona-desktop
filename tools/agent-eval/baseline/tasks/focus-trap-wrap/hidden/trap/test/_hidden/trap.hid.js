'use strict';
// GİZLİ KONTROL · focus-trap-wrap/trap. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { trapFocus } = require(path.join(__dirname, "../../src/ui/focusTrap.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const s = { items: ['a', 'b', 'c', 'd'], active: 0, trapped: true };
test('Shift+Tab ilk öğeden sona döner', () => {
  eq(trapFocus(s, 'Shift+Tab').active, 3);
});
test('orta öğeler normal ilerler', () => {
  eq(trapFocus(Object.assign({}, s, { active: 1 }), 'Tab').active, 2);
  eq(trapFocus(Object.assign({}, s, { active: 2 }), 'Shift+Tab').active, 1);
});
test('tuzak kapalı ve boş liste değişmez', () => {
  eq(trapFocus(Object.assign({}, s, { active: 2, trapped: false }), 'Tab').active, 2);
  eq(trapFocus({ items: [], active: 0, trapped: true }, 'Tab').active, 0);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
