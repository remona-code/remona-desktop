'use strict';
// Görünür örnek: üst sınır uygulanmalı.
const { backoffMs } = require('../src/backoff');

module.exports = ({ test, eq }) => {
  test('üst sınır aşılmaz', () => {
    eq(backoffMs(5, 100, 1000), 1000);
  });
};
