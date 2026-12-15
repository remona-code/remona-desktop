const { createDb } = require('../src/db');
const { portfolio } = require('../src/report/portfolio');
const { projectsCsv } = require('../src/export/projects');
const DATA = [{"id":1,"name":"alfa","archived":false},{"id":2,"name":"beta","archived":true},{"id":3,"name":"gama","archived":false}];

module.exports = ({ test, eq, deepEq }) => {
  test('portföy açık ve arşivli sayılarını verir', () => {
    deepEq(portfolio(createDb(DATA)), { open: 2, archived: 1 });
  });
  test('CSV arşivlileri de yazar', () => {
    eq(projectsCsv(createDb(DATA)), 'id;name;archived\n1;alfa;false\n2;beta;true\n3;gama;false');
  });
};
