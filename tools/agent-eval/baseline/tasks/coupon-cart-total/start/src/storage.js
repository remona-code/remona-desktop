'use strict';
// Oturum saklama. "Sayfa yenilendiğinde aynı kalmalı": sepet JSON'a yazılır ve geri
// okunur. Depo bellek içi ve belirlenimcidir; dosya ya da ağ kullanmaz.
const session = new Map();

function save(cart) {
  session.set('cart', JSON.stringify({ items: cart.items, coupon: cart.coupon, discountCents: cart.discountCents }));
  return cart;
}

function load() {
  const raw = session.get('cart');
  return raw ? JSON.parse(raw) : null;
}

function clear() {
  session.delete('cart');
}

module.exports = { save, load, clear };
