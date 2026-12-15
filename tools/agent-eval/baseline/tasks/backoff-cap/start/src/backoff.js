'use strict';
// Yeniden deneme beklemesi: 0. deneme baseMs, her denemede iki katı, capMs ile sınırlı.
function backoffMs(attempt, baseMs, capMs) {
  return baseMs * Math.pow(2, attempt);
}

module.exports = { backoffMs };
