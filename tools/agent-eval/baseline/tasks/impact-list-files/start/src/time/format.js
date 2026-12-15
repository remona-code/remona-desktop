'use strict';
// Dakikayı insan okur biçime çevirir. Not: ters yön ayrı bir fonksiyondur
// (time/duration.js); bu dosya onu çağırmaz.
function formatDuration(minutes) {
  if (minutes >= 1440) return Math.floor(minutes / 1440) + 'g ' + Math.floor((minutes % 1440) / 60) + 's';
  if (minutes >= 60) return Math.floor(minutes / 60) + 's ' + (minutes % 60) + 'd';
  return minutes + 'd';
}

module.exports = { formatDuration };
