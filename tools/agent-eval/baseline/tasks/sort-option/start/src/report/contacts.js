'use strict';
// Kişi raporu.
const { listContacts } = require('../api/contacts');

function contactReport(db) {
  return listContacts(db, {}).contacts.map((c) => ({ id: c.id, name: c.name }));
}

module.exports = { contactReport };
