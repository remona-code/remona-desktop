const { createDb } = require('../src/db');
const { invoiceReport } = require('../src/report/invoice');
const { invoiceCsv } = require('../src/export/invoice');
const DATA = [{"id":1,"amountCents":1250},{"id":2,"amountCents":750}];

module.exports = ({ test, eq }) => {
  test('fatura raporu para birimini taşır', () => {
    eq(invoiceReport(createDb(DATA), 'USD'), 'Toplam: $20.00');
    eq(invoiceReport(createDb(DATA), 'EUR'), 'Toplam: €20.00');
  });
  test('CSV para birimi sütunu yazar', () => {
    eq(invoiceCsv(createDb(DATA), 'USD'), 'id;amount\n1;$12.50\n2;$7.50');
  });
};
