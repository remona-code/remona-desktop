'use strict';
// Hesap listesi: durum değerleri ham gelir (active/suspended).
function listAccounts(db, params) {
  return { accounts: db.scan({}).map((a) => ({ id: a.id, name: a.name, status: a.status })) };
}

module.exports = { listAccounts };
