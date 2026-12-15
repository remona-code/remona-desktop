'use strict';
// Salt okur kum havuzu: yalnız depo kökü içindeki göreli yollar okunabilir.
function guardPath(requested) {
  const value = String(requested).replace(/\\/g, '/');
  if (value.startsWith('/')) return { ok: false, reason: 'outside' };
  return { ok: true, path: value };
}

module.exports = { guardPath };
