'use strict';
// beta dalı: ilk üç öğe.
function arrange(items) {
  return items.slice().slice(0, 3);
}

module.exports = { arrange };
