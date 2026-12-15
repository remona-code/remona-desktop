'use strict';
// Kalan harcama: limit - harcanan + iade, sıfırın altına inmez.
// Harcanan tutar bilinmiyorsa (null/undefined) sonuç da bilinmez: null.
function remainingBudget(limitCents, spentCents, refundCents) {
  return limitCents - spentCents + refundCents;
}

module.exports = { remainingBudget };
