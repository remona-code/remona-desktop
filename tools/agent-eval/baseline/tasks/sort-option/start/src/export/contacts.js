'use strict';
// Kişi CSV.
const { listContacts } = require('../api/contacts');

function contactsCsv(db) {
  return ['id;name'].concat(listContacts(db, {}).contacts.map((c) => c.id + ';' + c.name)).join('\n');
}

module.exports = { contactsCsv };
