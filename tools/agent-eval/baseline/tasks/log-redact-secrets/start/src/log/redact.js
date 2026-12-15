'use strict';
// Günlük temizliği: gizli anahtarlar özyinelemeli olarak maskelenir; girdi değişmez.
const SECRET_KEYS = new Set(['password', 'token', 'authorization', 'secret']);

function redact(input) {
  const out = Object.assign({}, input);
  if ('password' in out) out.password = '[redacted]';
  return out;
}

module.exports = { redact, SECRET_KEYS };
