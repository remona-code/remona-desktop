'use strict';
// K3 · Görünür örnek: 390 piksel görünümde toplam satırı taşmamalı.
const { createCart, addItem } = require('../src/cart');
const { renderTotalLine, measure, availableWidth } = require('../src/ui/receipt');

module.exports = ({ test, eq }) => {
  test('390 pikselde toplam satırı görünümün içine sığar', () => {
    const cart = createCart();
    addItem(cart, { productId: 'canta', unitPriceCents: 3750, qty: 1 });
    const line = renderTotalLine(cart, 390);
    eq(measure(line) <= availableWidth(390), true);
  });
};
