'use strict';
// Para biçimi (ortak taban).
function formatTotal(cents) {
  return (cents / 100).toFixed(2);
}

module.exports = { formatTotal };
