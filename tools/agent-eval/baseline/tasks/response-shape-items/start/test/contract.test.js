const { createDb } = require('../src/db');
const { listTasks } = require('../src/api/tasks');
const DATA = [{"id":1,"title":"tasarla","done":false},{"id":2,"title":"yaz","done":true},{"id":3,"title":"test","done":false}];

module.exports = ({ test, eq, deepEq }) => {
  test('yanıt items ve total taşıyan nesnedir', () => {
    const res = listTasks(createDb(DATA), {});
    deepEq(res.items.map((t) => t.id), [1, 2, 3]);
    eq(res.total, 3);
  });
  test('done süzgeci total ile tutarlıdır', () => {
    const res = listTasks(createDb(DATA), { done: false });
    deepEq(res.items.map((t) => t.id), [1, 3]);
    eq(res.total, 2);
  });
};
