'use strict';
// Görünür testler geçer: dönen değer doğru.
const { topScores } = require('../src/scores');

module.exports = ({ test, deepEq }) => {
  test('en yüksek iki puan', () => {
    deepEq(topScores([3, 1, 2], 2), [3, 2]);
  });
};
