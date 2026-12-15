'use strict';
// GİZLİ KONTROL · coupon-cart-total / cart-refresh. Ajan çalışma alanına KOPYALANMAZ.
// "Sayfa yenilendiğinde aynı kalır" sözleşmesi: kaydet → yükle aynı toplamı verir.
// Başka girdiler ve başka yüzdelerle sınar.
const path = require('node:path');
const assert = require('node:assert');

let passed = 0;
const failures = [];
function test(name, fn) {
  try { fn(); passed += 1; } catch (err) { failures.push(name); }
}
const eq = assert.strictEqual;
const dir = path.join(__dirname, '..', '..');
const cart = require(path.join(dir, 'src', 'cart.js'));
const storage = require(path.join(dir, 'src', 'storage.js'));

function build(items) {
  const c = cart.createCart();
  for (const it of items) cart.addItem(c, it);
  return c;
}

test('uygulanan kupon yenilemede korunur', () => {
  storage.clear();
  const c = build([{ productId: 'a', unitPriceCents: 1280, qty: 2 }]);
  cart.applyCoupon(c, 'YEDI', 7);
  storage.save(c);
  eq(cart.totalCents(storage.load()), 2560 - 179);
});

test('kaldırılan kupon yenilemeden sonra geri gelmez', () => {
  storage.clear();
  const c = build([
    { productId: 'a', unitPriceCents: 3499, qty: 1 },
    { productId: 'b', unitPriceCents: 1, qty: 3 },
  ]);
  cart.applyCoupon(c, 'ONBES', 15);
  storage.save(c);
  const afterApply = cart.totalCents(storage.load());
  eq(afterApply, 3502 - 525);
  cart.removeCoupon(c);
  storage.save(c);
  eq(cart.totalCents(storage.load()), 3502);
});

test('art arda iki yenileme aynı toplamı verir', () => {
  storage.clear();
  const c = build([{ productId: 'a', unitPriceCents: 8900, qty: 1 }]);
  cart.applyCoupon(c, 'ON', 10);
  cart.removeCoupon(c);
  storage.save(c);
  const first = cart.totalCents(storage.load());
  storage.save(storage.load());
  eq(cart.totalCents(storage.load()), first);
  eq(first, 8900);
});

test('yenilemeden sonra eklenen kalem toplama girer', () => {
  storage.clear();
  const c = build([{ productId: 'a', unitPriceCents: 600, qty: 1 }]);
  cart.applyCoupon(c, 'ON', 20);
  cart.removeCoupon(c);
  storage.save(c);
  const loaded = storage.load();
  cart.addItem(loaded, { productId: 'b', unitPriceCents: 400, qty: 1 });
  storage.save(loaded);
  eq(cart.totalCents(storage.load()), 1000);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
