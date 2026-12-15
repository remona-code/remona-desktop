'use strict';
const { buildConfig } = require('../src/config');

module.exports = ({ test, eq }) => {
  test('arama bayrağı varsayılanı', () => {
    eq(buildConfig({}).featureSearch, true);
  });
};
