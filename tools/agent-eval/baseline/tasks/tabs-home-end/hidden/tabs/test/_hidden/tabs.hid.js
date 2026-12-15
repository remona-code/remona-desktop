'use strict';
// GİZLİ KONTROL · tabs-home-end/tabs. Ajan çalışma alanına KOPYALANMAZ; puanlayıcı yalnız
// sonuç kopyasına ekler. 
const path = require('node:path');
const assert = require('node:assert');
const { tabsKey } = require(path.join(__dirname, "../../src/ui/tabs.js"));
let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const deepEq = assert.deepStrictEqual;

const s = { tabs: ['a', 'b', 'c', 'd'], selected: 0 };
test('End son sekmeyi seçer', () => {
  eq(tabsKey(s, 'End').selected, 3);
});
test('oklar iki uçta döner', () => {
  eq(tabsKey(Object.assign({}, s, { selected: 3 }), 'ArrowRight').selected, 0);
  eq(tabsKey(s, 'ArrowLeft').selected, 3);
});
test('ariaSelected yalnız seçili sekmede true', () => {
  const r = tabsKey(Object.assign({}, s, { selected: 2 }), 'x');
  deepEq(r.ariaSelected, [false, false, true, false]);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
