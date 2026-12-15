'use strict';
// Görünür örnek: 1. sayfa baştan başlamalı.
const { page } = require('../src/paging');

module.exports = ({ test, deepEq }) => {
  test('ilk sayfa ilk iki öğeyi verir', () => {
    deepEq(page(['a', 'b', 'c', 'd'], 1, 2), ['a', 'b']);
  });
};
