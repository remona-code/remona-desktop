'use strict';
// Aynı anahtarı taşıyan kayıtlarda SON kayıt geçerlidir (son durum kazanır).
function uniqueBy(list, key) {
  const seen = new Set();
  return list.filter((item) => {
    if (seen.has(item[key])) return false;
    seen.add(item[key]);
    return true;
  });
}

module.exports = { uniqueBy };
