'use strict';
// Görünür örnek: Home ilk sekmeye gider.
const { tabsKey } = require('../src/ui/tabs');

module.exports = ({ test, eq }) => {
  test('Home ilk sekmeyi seçer', () => {
    const r = tabsKey({ tabs: ['a', 'b', 'c'], selected: 2 }, 'Home');
    eq(r.selected, 0);
  });
};
