'use strict';
// Görünür örnek: Türkçe harfler ASCII karşılığına dönmeli.
const { slugify } = require('../src/slug');

module.exports = ({ test, eq }) => {
  test('Türkçe harfler ve noktalama', () => {
    eq(slugify('Kırmızı Kalem!'), 'kirmizi-kalem');
  });
};
