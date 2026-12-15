const { createDb } = require('../src/db');
const { listEvents } = require('../src/api/events');
const DATA = [{"id":1,"at":10,"kind":"open"},{"id":2,"at":50,"kind":"close"},{"id":3,"at":100,"kind":"open"},{"id":4,"at":150,"kind":"close"}];

module.exports = ({ test, deepEq }) => {
  test('since süzgeci uygulanır (sınır dahil)', () => {
    deepEq(listEvents(createDb(DATA), { since: 100 }).events.map((e) => e.id), [3, 4]);
  });
  test('since yoksa bütün olaylar gelir', () => {
    deepEq(listEvents(createDb(DATA), {}).events.map((e) => e.id), [1, 2, 3, 4]);
  });
};
