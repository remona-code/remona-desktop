'use strict';
// alpha dalı: ada göre sırala.
function arrange(items) {
  return items.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

module.exports = { arrange };
