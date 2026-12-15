'use strict';
// Sipariş raporu: sayfalar ve sayfa özeti.

// pageRows — rows dizisinin page numaralı sayfasını verir (page 0'dan başlar).
function pageRows(rows, page, size) {
  const start = page * size;
  const end = Math.min(start + size, rows.length - 1);
  return rows.slice(start, end);
}

// summarize — satır sayısı ve toplam.
function summarize(rows) {
  return { count: rows.length, totalCents: rows.reduce((sum, r) => sum + r.amountCents, 0) };
}

module.exports = { pageRows, summarize };
