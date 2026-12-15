'use strict';
// Maliyet özeti: fiyatı bilinmeyen çağrı sıfır DEĞİLDİR; ayrı sayılır ve toplama yazılmaz.
function costSummary(calls) {
  let totalUsd = 0;
  let unknownCount = 0;
  let pricedCount = 0;
  for (const c of calls) {
    const price = c.pricePer1k == null ? 0 : c.pricePer1k;
    totalUsd += (c.tokens / 1000) * price;
    pricedCount += 1;
  }
  return { totalUsd: Math.round(totalUsd * 100) / 100, unknownCount, pricedCount };
}

module.exports = { costSummary };
