'use strict';
// Görev listesi: dizi döndürür.
function listTasks(db, params) {
  const p = params || {};
  return db.scan({}).filter((t) => (p.done == null ? true : t.done === p.done));
}

module.exports = { listTasks };
