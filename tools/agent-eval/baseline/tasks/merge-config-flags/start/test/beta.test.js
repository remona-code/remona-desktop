'use strict';
const { buildConfig } = require('../src/config');

module.exports = ({ test, eq }) => {
  test('yeniden deneme varsayılanı', () => {
    eq(buildConfig({}).retryCount, 3);
  });
};
