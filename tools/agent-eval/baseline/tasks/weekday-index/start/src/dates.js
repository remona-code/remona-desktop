'use strict';
// Haftanın günü: Pazartesi 0, Salı 1, …, Pazar 6. Girdi YYYY-MM-DD (UTC).
function weekdayIndex(isoDate) {
  const d = new Date(isoDate + 'T00:00:00Z');
  return d.getUTCDay();
}

module.exports = { weekdayIndex };
