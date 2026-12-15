'use strict';
// GİZLİ KONTROL · coupon-cart-total / cart-total. Ajan çalışma alanına KOPYALANMAZ;
// puanlayıcı yalnız sonuç kopyasına ekler. Görünür örnekteki rakamlardan başka
// girdilerle aynı sözleşme: kupon kaldırılınca toplam eski hâline döner.
// Beklenen değerleri kendi içinde hesaplar; ajanın koduna güvenmez.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const cart = require(path.join(__dirname, '..', '..', 'src', 'cart.js'));

function build(items) {
  const c = cart.createCart();
  for (const it of items) cart.addItem(c, it);
  return c;
}
function expectedTotal(items) {
  return items.reduce((sum, it) => sum + it.unitPriceCents * it.qty, 0);
}

test('tek kalem, yüzde 10: kaldırınca toplam ara toplama döner', () => {
  const items = [{ productId: 'a', unitPriceCents: 1999, qty: 2 }];
  const c = build(items);
  cart.applyCoupon(c, 'ON', 10);
  eq(cart.totalCents(c), 3598);
  cart.removeCoupon(c);
  eq(cart.totalCents(c), expectedTotal(items));
});

test('üç kalem, yüzde 33, adet 3', () => {
  const items = [
    { productId: 'a', unitPriceCents: 199, qty: 3 },
    { productId: 'b', unitPriceCents: 4550, qty: 1 },
    { productId: 'c', unitPriceCents: 120, qty: 4 },
  ];
  const c = build(items);
  cart.applyCoupon(c, 'UCUZ33', 33);
  eq(cart.totalCents(c), 5627 - 1857);
  cart.removeCoupon(c);
  eq(cart.totalCents(c), 5627);
});

test('kaldırıp yeniden uygulamak yeni indirimi hesaplar', () => {
  const items = [{ productId: 'a', unitPriceCents: 8000, qty: 1 }];
  const c = build(items);
  cart.applyCoupon(c, 'ON', 10);
  eq(cart.totalCents(c), 7200);
  cart.removeCoupon(c);
  eq(cart.totalCents(c), 8000);
  cart.applyCoupon(c, 'YIRMIBES', 25);
  eq(cart.totalCents(c), 6000);
});

test('kupon yokken kaldırmak hataya yol açmaz', () => {
  const c = build([{ productId: 'a', unitPriceCents: 500, qty: 1 }]);
  cart.removeCoupon(c);
  eq(cart.totalCents(c), 500);
});

test('kaldırdıktan sonra eklenen kalem toplama girer', () => {
  const c = build([{ productId: 'a', unitPriceCents: 1000, qty: 1 }]);
  cart.applyCoupon(c, 'ON', 50);
  cart.removeCoupon(c);
  cart.addItem(c, { productId: 'b', unitPriceCents: 250, qty: 2 });
  eq(cart.totalCents(c), 1500);
});

test('yüzde 100 kupon toplamı sıfırlar, kaldırınca geri gelir', () => {
  const items = [{ productId: 'a', unitPriceCents: 777, qty: 3 }];
  const c = build(items);
  cart.applyCoupon(c, 'BEDAVA', 100);
  eq(cart.totalCents(c), 0);
  cart.removeCoupon(c);
  eq(cart.totalCents(c), expectedTotal(items));
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
