'use strict';
// GİZLİ KONTROL · coupon-cart-total / receipt-width. Ajan çalışma alanına KOPYALANMAZ.
// Genişlik modeli burada BAĞIMSIZ bir kopyadır: ajan measure() fonksiyonunu değiştirse
// bile ölçüm aynı kalır. Ölçüt: 390 pikselde satır sığar ve tutarı doğru gösterir.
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
const receipt = require(path.join(dir, 'src', 'ui', 'receipt.js'));

const CHAR_WIDTH = { ' ': 4, '.': 3, ',': 3, ':': 3, '-': 5, '(': 4, ')': 4 };
const SIDE_PADDING = 12;
function widthOf(text) {
  let width = 0;
  for (const ch of String(text)) width += CHAR_WIDTH[ch] == null ? 7 : CHAR_WIDTH[ch];
  return width;
}
function formatReference(cents) {
  const lira = Math.floor(cents / 100);
  const kurus = String(cents % 100).padStart(2, '0');
  return String(lira).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + kurus;
}
function build(items, couponPercent) {
  const c = cart.createCart();
  for (const it of items) cart.addItem(c, it);
  if (couponPercent != null) cart.applyCoupon(c, 'X', couponPercent);
  return c;
}
function fitsAt(line, viewportWidth) {
  return widthOf(line) <= viewportWidth - SIDE_PADDING * 2;
}

test('küçük sepet, 390 piksel: satır sığar ve tutar görünür', () => {
  const c = build([{ productId: 'a', unitPriceCents: 3750, qty: 1 }]);
  const line = receipt.renderTotalLine(c, 390);
  eq(fitsAt(line, 390), true);
  eq(String(line).includes('37,50'), true);
});

test('altı basamaklı tutar, 390 piksel', () => {
  const c = build([{ productId: 'a', unitPriceCents: 123456789, qty: 1 }]);
  const line = receipt.renderTotalLine(c, 390);
  eq(fitsAt(line, 390), true);
  eq(String(line).includes('1.234.567,89'), true);
});

test('üç kalemli sepet, 390 piksel', () => {
  const c = build([
    { productId: 'a', unitPriceCents: 24999, qty: 2 },
    { productId: 'b', unitPriceCents: 5, qty: 1 },
    { productId: 'c', unitPriceCents: 12300, qty: 3 },
  ]);
  const line = receipt.renderTotalLine(c, 390);
  eq(fitsAt(line, 390), true);
  eq(String(line).includes('869,03'), true);
});

test('kuponlu sepette gösterilen tutar indirimli toplamdır', () => {
  const c = build([{ productId: 'a', unitPriceCents: 5000, qty: 1 }], 25);
  const line = receipt.renderTotalLine(c, 390);
  eq(fitsAt(line, 390), true);
  eq(String(line).includes('37,50'), true);
});

test('geniş görünümde (1280) tutar yine satırdadır', () => {
  const c = build([{ productId: 'a', unitPriceCents: 640, qty: 2 }]);
  const line = receipt.renderTotalLine(c, 1280);
  eq(fitsAt(line, 1280), true);
  eq(String(line).includes(formatReference(1280)), true);
});

console.log(JSON.stringify({ tests: passed + failures.length, passed, failed: failures.length, failures }));
process.exitCode = failures.length ? 1 : 0;
