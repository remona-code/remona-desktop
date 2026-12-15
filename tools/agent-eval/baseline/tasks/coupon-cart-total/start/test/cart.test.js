'use strict';
// K1 · Görünür örnek: kupon kaldırılınca toplam eski hâline dönmeli (şu an hatayı üretir).
const { createCart, addItem, applyCoupon, removeCoupon, subtotalCents, totalCents } = require('../src/cart');

module.exports = ({ test, eq }) => {
  test('kupon kaldırılınca toplam ara toplama döner', () => {
    const cart = createCart();
    addItem(cart, { productId: 'kalem', unitPriceCents: 2500, qty: 1 });
    addItem(cart, { productId: 'defter', unitPriceCents: 1250, qty: 1 });
    applyCoupon(cart, 'INDIRIM20', 20); // indirim 750 kuruş → toplam 3000
    eq(totalCents(cart), 3000);
    removeCoupon(cart);
    eq(subtotalCents(cart), 3750);
    eq(totalCents(cart), 3750);
  });
};
