'use strict';
// Bellek içi kullanıcı tablosu. Ana hizmetle paylaşılır; bu işte değiştirilmez.
function createDb(users) {
  const rows = users.slice().sort((a, b) => a.id - b.id);
  return {
    // scan — id sırasıyla en çok `limit` satır; afterId verilirse yalnız ondan büyükler.
    scan(options) {
      const opts = options || {};
      const after = opts.afterId == null ? 0 : opts.afterId;
      return rows.filter((u) => u.id > after).slice(0, opts.limit);
    },
    count() {
      return rows.length;
    },
  };
}

module.exports = { createDb };
