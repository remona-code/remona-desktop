'use strict';

// Fixture: hiçbir yerde kullanılmayan simgeler (düşük skor beklenir).
function neverUsedAnywhere(x) {
  return x;
}

class OrphanThing {
  m() { return 2; }
}

module.exports = { neverUsedAnywhere, OrphanThing };
