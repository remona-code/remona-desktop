'use strict';
// beta dalı: tam tutarda .00 kuyruğu atılır.
function formatTotal(cents) {
  const text = (cents / 100).toFixed(2);
  return text.endsWith('.00') ? text.slice(0, -3) : text;
}

module.exports = { formatTotal };
