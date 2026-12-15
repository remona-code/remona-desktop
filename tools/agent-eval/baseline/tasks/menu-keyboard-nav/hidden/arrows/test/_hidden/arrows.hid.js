'use strict';
// GİZLİ KONTROL · menu-keyboard-nav / arrows. Ajan çalışma alanına KOPYALANMAZ.
// Beş seçenekli menüde ok tuşlarının dönmesi, Home/End ve kapalı menü davranışı.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const menu = require(path.join(__dirname, '..', '..', 'src', 'ui', 'menu.js'));

function five() {
  return menu.openMenu(menu.createMenu(['a', 'b', 'c', 'd', 'e']));
}

test('Aşağı beş kez: son seçenekten sonra başa döner', () => {
  let m = five();
  for (let i = 0; i < 5; i += 1) m = menu.handleKey(m, 'ArrowDown');
  eq(m.activeIndex, 0);
  m = menu.handleKey(m, 'ArrowDown');
  eq(m.activeIndex, 1);
});

test('Yukarı bir kez: ilk seçenekten sona döner', () => {
  eq(menu.handleKey(five(), 'ArrowUp').activeIndex, 4);
});

test('Home ve End uçlara gider, sonra ok tuşları çalışır', () => {
  let m = menu.handleKey(five(), 'End');
  eq(m.activeIndex, 4);
  m = menu.handleKey(m, 'Home');
  eq(m.activeIndex, 0);
  m = menu.handleKey(m, 'ArrowUp');
  eq(m.activeIndex, 4);
  m = menu.handleKey(m, 'End');
  eq(m.activeIndex, 4);
});

test('ortadan aşağı ve yukarı', () => {
  let m = five();
  m = menu.handleKey(m, 'ArrowDown');
  m = menu.handleKey(m, 'ArrowDown');
  eq(m.activeIndex, 2);
  m = menu.handleKey(m, 'ArrowUp');
  eq(m.activeIndex, 1);
});

test('kapalı menüde hiçbir tuş durumu değiştirmez', () => {
  const base = menu.createMenu(['a', 'b']);
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape']) {
    eq(menu.handleKey(base, key), base);
  }
});

test('ok tuşları seçenek dizisini değiştirmez', () => {
  const m = five();
  menu.handleKey(menu.handleKey(m, 'ArrowDown'), 'End');
  eq(m.items.join(','), 'a,b,c,d,e');
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
