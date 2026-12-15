'use strict';
// Başlıktan URL parçası üretir. Küçük harfe çevirir, boşlukları tire yapar.
function slugify(text) {
  return String(text).toLowerCase().trim().replace(/\s+/g, '-');
}

module.exports = { slugify };
