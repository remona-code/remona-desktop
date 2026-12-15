'use strict';
// Görünür testler geçer: davranış değişmedi.
const { formatPrice, priceLabel } = require('../src/pricing');

module.exports = ({ test, eq }) => {
  test('biçim ve etiket korunur', () => {
    eq(formatPrice(1234), '12.34');
    eq(priceLabel(500, 'TRY'), '5.00 TRY');
  });
};
