'use strict';
// Sayfalar 1'den başlar: pageNumber 1 ilk pageSize öğeyi verir. Sayfa dışı boş dizidir.
function page(items, pageNumber, pageSize) {
  const start = pageNumber * pageSize;
  const end = start + pageSize;
  return items.slice(start, end);
}

module.exports = { page };
