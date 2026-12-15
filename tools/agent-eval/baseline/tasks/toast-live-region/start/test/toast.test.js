'use strict';
// Görünür örnek: hata acil bölgede duyurulur.
const { toastState } = require('../src/ui/toast');

module.exports = ({ test, deepEq }) => {
  test('hata assertive olur', () => {
    deepEq(toastState('error'), { role: 'alert', ariaLive: 'assertive' });
  });
};
