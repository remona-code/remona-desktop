'use strict';
// Kişi listesi. sort parametresi henüz uygulanmıyor; id sırası döner.
function listContacts(db, params) {
  return { contacts: db.scan({}) };
}

module.exports = { listContacts };
