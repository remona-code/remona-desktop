'use strict';
// Son N öğeyi döndürür.
function lastN(items, n) {
  return items.slice(-n - 1);
}

module.exports = { lastN };
