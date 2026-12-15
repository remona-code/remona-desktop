'use strict';
// Bildirim canlı bölgesi: hata/uyarı acil (assertive), diğerleri kibar (polite).
function toastState(tone) {
  return { role: 'status', ariaLive: 'polite' };
}

module.exports = { toastState };
