'use strict';
// Olay listesi. since süzgeci henüz uygulanmıyor.
function listEvents(db, params) {
  return { events: db.scan({}) };
}

module.exports = { listEvents };
