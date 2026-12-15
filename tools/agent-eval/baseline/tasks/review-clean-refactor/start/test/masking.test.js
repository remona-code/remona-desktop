'use strict';
// Görünür testler: maskeleme biçimi (bu değişiklikten sonra da geçer).
const { maskEmail } = require('../src/masking');

module.exports = ({ test, eq }) => {
  test('yerel kısmın ilk harfi görünür', () => {
    eq(maskEmail('ada.lovelace@example.com'), 'a***********@example.com');
  });

  test('tek harfli yerel kısım değişmez', () => {
    eq(maskEmail('a@example.com'), 'a@example.com');
  });

  test('adres biçiminde olmayan girdi değişmez', () => {
    eq(maskEmail('gecersiz'), 'gecersiz');
  });
};
