'use strict';
// Yapılandırma çözümleyici.
function parseConfig(text) {
  return JSON.parse(text);
}

module.exports = { parseConfig };
