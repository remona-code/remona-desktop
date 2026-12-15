'use strict';
// Görünür örnek: iç içe belirteç maskelenmeli.
const { redact } = require('../src/log/redact');

module.exports = ({ test, deepEq }) => {
  test('iç içe belirteç maskelenir', () => {
    deepEq(redact({ user: { token: 'gizli' }, page: 2 }), { user: { token: '[redacted]' }, page: 2 });
  });
};
