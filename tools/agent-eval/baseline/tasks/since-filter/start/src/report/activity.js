'use strict';
// Aktivite raporu.
const { listEvents } = require('../api/events');

function activityReport(db) {
  const events = listEvents(db, {}).events;
  return { open: events.filter((e) => e.kind === 'open').length, close: events.filter((e) => e.kind === 'close').length };
}

module.exports = { activityReport };
