'use strict';
// Görünür örnek: sağ ok etkin öğeyi ilerletir ve tabindex güncellenir.
const { rovingTabIndex } = require('../src/ui/roving');

module.exports = ({ test, eq, deepEq }) => {
  test('sağ ok ve tabindex', () => {
    const s = rovingTabIndex({ items: ['a', 'b', 'c'], active: 0 }, 'ArrowRight');
    eq(s.active, 1);
    deepEq(s.tabIndex, [-1, 0, -1]);
  });
};
