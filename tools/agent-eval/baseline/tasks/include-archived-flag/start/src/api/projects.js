'use strict';
// Proje listesi. includeArchived bayrağı henüz uygulanmıyor.
function listProjects(db, params) {
  const all = db.scan({});
  return { projects: all.map((p) => ({ id: p.id, name: p.name, archived: p.archived })) };
}

module.exports = { listProjects };
