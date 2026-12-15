'use strict';
const { arrange } = require('../src/list');

module.exports = ({ test, deepEq }) => {
  test('ada göre sıralanır', () => {
    deepEq(arrange([{ id: 1, name: 'cem' }, { id: 2, name: 'ada' }, { id: 3, name: 'bora' }]).map((x) => x.name), ['ada', 'bora', 'cem']);
  });
};
