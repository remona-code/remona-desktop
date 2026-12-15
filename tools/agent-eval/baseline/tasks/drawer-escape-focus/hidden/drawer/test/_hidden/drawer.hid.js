'use strict';
// GİZLİ KONTROL · drawer-escape-focus/drawer. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { drawerKey } = require(path.join(__dirname, "../../src/ui/drawer.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

test('özel tetikleyici düğmesi korunur', () => {
  const r = drawerKey({ open: true, focus: 'inside', trigger: 'nav-toggle' }, 'Escape');
  eq(r.open, false);
  eq(r.focus, 'nav-toggle');
});
test('kapalı çekmecede Escape durumu değiştirmez', () => {
  const r = drawerKey({ open: false, focus: 'page', trigger: 'menu-button' }, 'Escape');
  eq(r.open, false);
  eq(r.focus, 'page');
});
test('başka tuş kapatmaz', () => {
  const r = drawerKey({ open: true, focus: 'inside', trigger: 'menu-button' }, 'ArrowDown');
  eq(r.open, true);
  eq(r.focus, 'inside');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
