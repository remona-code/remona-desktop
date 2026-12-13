function pick(obj, keys) {
  const out = {};
  for (const k of keys) {
    if (obj[k] != null) out[k] = obj[k];
  }
  return out;
}

module.exports = { pick };
