'use strict';
// K2 · Görünür testler: Escape odağı geri verir; Enter ve kapalı menü korunur.
const { createMenu, openMenu, handleKey } = require('../src/ui/menu');

module.exports = ({ test, eq }) => {
  test('Escape menüyü kapatır ve odağı düğmeye geri verir', () => {
    const m = handleKey(openMenu(createMenu(['a', 'b'])), 'Escape');
    eq(m.open, false);
    eq(m.focus, 'trigger');
  });

  test('Enter seçip kapatır ve odak düğmede kalır', () => {
    const m = handleKey(openMenu(createMenu(['a', 'b'])), 'Enter');
    eq(m.open, false);
    eq(m.focus, 'trigger');
  });

  test('kapalı menüde tuşlar durumu değiştirmez', () => {
    const base = createMenu(['a', 'b']);
    eq(handleKey(base, 'ArrowDown'), base);
  });
};
