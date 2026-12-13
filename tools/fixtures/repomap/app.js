'use strict';

// Fixture: başka dosyada KULLANILAN simgeler (yüksek skor beklenir).
function usedSymbol(a) {
  return a + 1;
}

class SharedStore {
  get() { return 1; }
}

const LOCAL_ONLY = 42;

module.exports = { usedSymbol, SharedStore, LOCAL_ONLY };
