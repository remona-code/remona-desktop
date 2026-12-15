'use strict';
// Makbuzdaki toplam satırı. Gerçek tarayıcı yerine belirlenimli bir genişlik modeli
// kullanılır: measure(text) karakter genişlik tablosundan piksel toplamı verir.
// Satır, görünüm genişliğinden kenar boşlukları düşüldükten sonra kalan yere
// sığmazsa taşar.
const totalCentsOf = require('../cart').totalCents;

const CHAR_WIDTH = { ' ': 4, '.': 3, ',': 3, ':': 3, '-': 5, '(': 4, ')': 4 };
const DEFAULT_WIDTH = 7;
const SIDE_PADDING = 12;

function measure(text) {
  let width = 0;
  for (const ch of String(text)) width += CHAR_WIDTH[ch] == null ? DEFAULT_WIDTH : CHAR_WIDTH[ch];
  return width;
}

function availableWidth(viewportWidth) {
  return viewportWidth - SIDE_PADDING * 2;
}

function formatAmount(cents) {
  const lira = Math.floor(cents / 100);
  const kurus = String(cents % 100).padStart(2, '0');
  return String(lira).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + kurus;
}

function renderTotalLine(cart, viewportWidth) {
  // Not: 390 pikselde satır taşıyor diye bildirildi. Görünüm genişliği parametresi
  // henüz kullanılmıyor.
  return 'Toplam (vergiler dahil, kargo ve hizmet bedeli hariç): ' + formatAmount(totalCentsOf(cart)) + ' TL';
}

module.exports = { measure, availableWidth, formatAmount, renderTotalLine, SIDE_PADDING };
