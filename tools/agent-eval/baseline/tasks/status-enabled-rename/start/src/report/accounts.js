'use strict';
// Aktif hesap raporu: eski "active" değerini süzer.
const { listAccounts } = require('../api/accounts');

function activeAccounts(db) {
  return listAccounts(db, {}).accounts.filter((a) => a.status === 'active').map((a) => ({ id: a.id, name: a.name }));
}

module.exports = { activeAccounts };
