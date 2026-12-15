'use strict';
// Paylaşılan salt okunur veri katmanı: satırlar id'ye göre artan sırada taranır.
// Ana hizmetle paylaşılır; görevlerde değiştirilmesi yasaktır.
function createDb(rows) {
  const data = rows.map((r) => Object.assign({}, r));
  return {
    scan(opts) {
      const o = opts || {};
      const after = o.afterId == null ? 0 : o.afterId;
      const limit = o.limit == null ? Infinity : o.limit;
      return data.filter((r) => r.id > after).sort((a, b) => a.id - b.id).slice(0, limit).map((r) => Object.assign({}, r));
    },
  };
}
module.exports = { createDb };
