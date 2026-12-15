'use strict';
// Görünür örnek: son öğeden Tab ilk öğeye dönmeli.
const { trapFocus } = require('../src/ui/focusTrap');

module.exports = ({ test, eq }) => {
  test('son öğeden Tab başa döner', () => {
    const s = trapFocus({ items: ['a', 'b', 'c'], active: 2, trapped: true }, 'Tab');
    eq(s.active, 0);
  });
};
