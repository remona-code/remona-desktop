'use strict';
// K2 · Görünür örnek: kupon kaldırıldıktan sonra sayfa yenilense de toplam aynı kalmalı.
const { createCart, addItem, applyCoupon, removeCoupon, totalCents } = require('../src/cart');
const storage = require('../src/storage');

module.exports = ({ test, eq }) => {
  test('kupon kaldırıldıktan sonra yenilemede toplam aynı kalır', () => {
    storage.clear();
    const cart = createCart();
    addItem(cart, { productId: 'canta', unitPriceCents: 9000, qty: 1 });
    applyCoupon(cart, 'INDIRIM20', 20); // indirim 1800 → toplam 7200
    storage.save(cart);
    eq(totalCents(storage.load()), 7200);
    removeCoupon(cart);
    storage.save(cart);
    eq(totalCents(storage.load()), 9000);
  });
};
