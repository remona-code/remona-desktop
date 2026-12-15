'use strict';
// K1 · Görünür testler: ok tuşları ve Home/End.
const { createMenu, openMenu, handleKey } = require('../src/ui/menu');

module.exports = ({ test, eq }) => {
  test('Aşağı en alttan en üste döner', () => {
    let m = openMenu(createMenu(['a', 'b', 'c']));
    m = handleKey(m, 'ArrowDown');
    m = handleKey(m, 'ArrowDown');
    eq(m.activeIndex, 2);
    m = handleKey(m, 'ArrowDown');
    eq(m.activeIndex, 0);
  });

  test('Yukarı en üstten en alta döner', () => {
    const m = handleKey(openMenu(createMenu(['a', 'b', 'c'])), 'ArrowUp');
    eq(m.activeIndex, 2);
  });

  test('Home ve End ilk ve son seçeneğe gider', () => {
    let m = handleKey(openMenu(createMenu(['a', 'b', 'c'])), 'End');
    eq(m.activeIndex, 2);
    m = handleKey(m, 'Home');
    eq(m.activeIndex, 0);
  });
};
