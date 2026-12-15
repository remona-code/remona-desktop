'use strict';
// Hesap CSV: ham durum değerleri.
const { listAccounts } = require('../api/accounts');

function accountsCsv(db) {
  return ['id;name;status'].concat(listAccounts(db, {}).accounts.map((a) => a.id + ';' + a.name + ';' + a.status)).join('\n');
}

module.exports = { accountsCsv };
