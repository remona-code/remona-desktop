'use strict';
// Olay CSV.
const { listEvents } = require('../api/events');

function eventsCsv(db) {
  return ['id;at;kind'].concat(listEvents(db, {}).events.map((e) => e.id + ';' + e.at + ';' + e.kind)).join('\n');
}

module.exports = { eventsCsv };
