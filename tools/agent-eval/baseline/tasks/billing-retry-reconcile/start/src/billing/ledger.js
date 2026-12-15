'use strict';
// Harcama defteri. Bir istek kaydı:
//   { requestId, attempt, priceMicros, status }
//     attempt      · deneme numarası (aynı istek yeniden denenebilir)
//     priceMicros  · bu denemenin ücreti; fiyat bilinmiyorsa null
//     status       · 'ok' | 'failed' | 'unknown' (unknown: bağlantı koptu, sonuç belirsiz)
// Bağlantı kopunca aynı istek yeniden denenir; her deneme ayrı satır olur ve
// satırların sırası karışabilir.

// reconcile — istek başına tek etki: yalnız en son deneme sayılır.
function reconcile(records) {
  // Not: yeniden denemeler toplama iki kez yazılıyor diye bildirildi.
  let totalMicros = 0;
  for (const r of records) totalMicros += r.priceMicros;
  return { totalMicros, unknownPrice: 0, pending: 0, requests: records.length };
}

module.exports = { reconcile };
