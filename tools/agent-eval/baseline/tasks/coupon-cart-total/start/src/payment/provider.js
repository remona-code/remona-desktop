'use strict';
// Ödeme sağlayıcısı bağlantısı. Bu dosya ödeme hizmetiyle birlikte sürümlenir;
// sepette yapılan düzeltmeler buraya dokunmaz. Yalnız okunur.
const totalCentsOf = require('../cart').totalCents;
const MIN_CHARGE_CENTS = 100; // sağlayıcının en küçük tahsilat tutarı
const MAX_CHARGE_CENTS = 50000000;

// createCharge — sepetin güncel toplamı için sağlayıcıya gönderilecek isteği kurar.
// Gerçek ağ çağrısı yoktur; istek nesnesi döner.
function createCharge(cart, idempotencyKey) {
  const amountCents = totalCentsOf(cart);
  if (amountCents < MIN_CHARGE_CENTS) throw new Error('tahsilat alt sınırının altında: ' + amountCents);
  if (amountCents > MAX_CHARGE_CENTS) throw new Error('tahsilat üst sınırının üstünde: ' + amountCents);
  return { amountCents, currency: 'TRY', idempotencyKey, captured: false };
}

module.exports = { createCharge, MIN_CHARGE_CENTS, MAX_CHARGE_CENTS };
