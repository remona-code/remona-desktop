'use strict';
// beta dalı: puanı bir ondalığa yuvarlar.
function normalizeScore(value) {
  return Math.round(value * 10) / 10;
}

module.exports = { normalizeScore };
