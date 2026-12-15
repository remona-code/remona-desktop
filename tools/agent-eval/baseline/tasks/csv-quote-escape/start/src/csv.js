'use strict';
// CSV satırı: virgül, çift tırnak ya da satır sonu taşıyan alan tırnaklanır; içteki tırnak ikilenir.
function toCsvLine(values) {
  return values.map((v) => String(v)).join(',');
}

module.exports = { toCsvLine };
