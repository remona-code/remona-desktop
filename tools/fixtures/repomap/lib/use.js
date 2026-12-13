'use strict';

const { usedSymbol, SharedStore } = require('../app.js');

// Bu dosya `usedSymbol` ve `SharedStore` adlarını geçirir → referans sayısı 2.
function run() {
  const s = new SharedStore();
  return usedSymbol(s.get());
}

module.exports = { run };
