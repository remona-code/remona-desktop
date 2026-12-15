'use strict';
// Görünür örnek: 29,85 kuruş 30'a yuvarlanmalı.
const { discountCents } = require('../src/money');

module.exports = ({ test, eq }) => {
  test('en yakın kuruşa yuvarlar', () => {
    eq(discountCents(199, 15), 30);
  });
};
