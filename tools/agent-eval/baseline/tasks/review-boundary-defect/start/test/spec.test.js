'use strict';
// Görünür testler yalnız orta noktayı sınar.
const { inWindow } = require('../src/window');

module.exports = ({ test, eq }) => {
  test('aralık ortası kapsanır', () => {
    eq(inWindow(5, 0, 10), true);
  });
};
