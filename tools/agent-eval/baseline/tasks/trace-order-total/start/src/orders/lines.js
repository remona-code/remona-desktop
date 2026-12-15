'use strict';
// Satır hesapları: satır tutarı = birim fiyat × adet − satır iskontosu.
function lineCents(line) {
  return line.unitPriceCents * line.qty - line.discountCents;
}

function linesSubtotal(order) {
  return order.lines.reduce((sum, line) => sum + lineCents(line), 0);
}

module.exports = { lineCents, linesSubtotal };
