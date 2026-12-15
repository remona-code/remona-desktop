'use strict';
// Görünür örnek: kapalıyken ArrowDown açar ve aria-expanded true olur.
const { comboboxKey } = require('../src/ui/combobox');

module.exports = ({ test, eq }) => {
  test('ArrowDown açar ve ilk seçeneği etkinleştirir', () => {
    const r = comboboxKey({ open: false, activeIndex: -1, options: ['a', 'b', 'c'] }, 'ArrowDown');
    eq(r.open, true);
    eq(r.activeIndex, 0);
    eq(r.ariaExpanded, true);
    eq(r.ariaActivedescendant, 'opt-0');
  });
};
