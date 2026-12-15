const { formatAmount } = require('../src/format/money');

module.exports = ({ test, eq, throws }) => {
  test('para birimi simgesi uygulanır', () => {
    eq(formatAmount(1234, 'USD'), '$12.34');
    eq(formatAmount(950, 'EUR'), '€9.50');
    eq(formatAmount(5000, 'TRY'), '₺50.00');
  });
  test('eksik para birimi TRY sayılır, bilinmeyen reddedilir', () => {
    eq(formatAmount(100, undefined), '₺1.00');
    throws(() => formatAmount(100, 'GBP'));
  });
};
