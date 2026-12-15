'use strict';
const { arrange } = require('../src/list');

module.exports = ({ test, eq }) => {
  test('en çok üç öğe döner', () => {
    eq(arrange([{ id: 1, name: 'a' }, { id: 2, name: 'b' }, { id: 3, name: 'c' }, { id: 4, name: 'd' }]).length, 3);
  });
};
