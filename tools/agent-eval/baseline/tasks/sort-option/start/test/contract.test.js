const { createDb } = require('../src/db');
const { listContacts } = require('../src/api/contacts');
const DATA = [{"id":1,"name":"Cem"},{"id":2,"name":"Ada"},{"id":3,"name":"Bora"}];

module.exports = ({ test, deepEq }) => {
  test('sort=name ada göre sıralar', () => {
    deepEq(listContacts(createDb(DATA), { sort: 'name' }).contacts.map((c) => c.name), ['Ada', 'Bora', 'Cem']);
  });
  test('varsayılan id sırasıdır', () => {
    deepEq(listContacts(createDb(DATA), {}).contacts.map((c) => c.id), [1, 2, 3]);
  });
};
