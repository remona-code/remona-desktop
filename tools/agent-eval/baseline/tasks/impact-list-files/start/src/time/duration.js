'use strict';
// Süre yazısı: "1h 30m", "45m", "2d" → dakika.
function parseDuration(text) {
  let minutes = 0;
  const re = /(\d+)\s*(d|h|m)/g;
  let part = re.exec(text);
  while (part) {
    minutes += Number(part[1]) * (part[2] === 'd' ? 1440 : part[2] === 'h' ? 60 : 1);
    part = re.exec(text);
  }
  return minutes;
}

module.exports = { parseDuration };
