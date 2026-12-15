'use strict';
// GİZLİ KONTROL · menu-keyboard-nav / escape. Ajan çalışma alanına KOPYALANMAZ.
// Escape odağı açan düğmeye geri verir; yeniden açılış temiz başlar; Enter korunur.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const menu = require(path.join(__dirname, '..', '..', 'src', 'ui', 'menu.js'));

test('Escape: kapalı menü, odak düğmede, seçim yok', () => {
  let m = menu.openMenu(menu.createMenu(['a', 'b', 'c']));
  m = menu.handleKey(m, 'ArrowDown');
  m = menu.handleKey(m, 'Escape');
  eq(m.open, false);
  eq(m.focus, 'trigger');
  eq(m.activeIndex, -1);
});

test('Escape sonrası yeniden açılış ilk seçenekte ve odak menüde', () => {
  let m = menu.openMenu(menu.createMenu(['a', 'b', 'c']));
  m = menu.handleKey(m, 'End');
  m = menu.handleKey(m, 'Escape');
  m = menu.openMenu(m);
  eq(m.open, true);
  eq(m.activeIndex, 0);
  eq(m.focus, 'menu');
});

test('Enter ikinci seçenekte kapatır ve odağı düğmeye verir', () => {
  let m = menu.openMenu(menu.createMenu(['a', 'b', 'c']));
  m = menu.handleKey(m, 'ArrowDown');
  m = menu.handleKey(m, 'Enter');
  eq(m.open, false);
  eq(m.focus, 'trigger');
});

test('kapalı menüde Escape durumu değiştirmez', () => {
  const base = menu.createMenu(['a', 'b']);
  eq(menu.handleKey(base, 'Escape'), base);
});

test('closeMenu dışarıdan çağrıldığında da odak düğmeye döner', () => {
  const m = menu.closeMenu(menu.openMenu(menu.createMenu(['a', 'b'])));
  eq(m.open, false);
  eq(m.focus, 'trigger');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
