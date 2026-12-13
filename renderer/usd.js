// Tek tip USD biçimi — mağazanın yayın fiyat biçimi (platform/pricing.mjs
// fmtRate ile aynı algoritma). Tüm paneller (sağlayıcılar, plan, kota,
// istatistik) BURADAN kullanır; yerel fmtUsd/toFixed varyantları yoktur:
//   0.15 → '$0.15', 0.000003 → '$0.000003', 30 → '$30', 0 → '$0'
// Nokta ondalık bilinçli tercihtir: mağaza sitesi, API dokümanı ve fiyat
// rozetleri zaten bu biçimde — Türkçe virgülle karışan üçüncü bir stil yoktur.
'use strict';

(function (root) {
  function usd(n) {
    const v = Number(n) || 0;
    if (v === 0) return '$0';
    const a = Math.abs(v);
    const decimals = Math.min(7, Math.max(2, 2 - Math.floor(Math.log10(a))));
    let s = a.toFixed(decimals);
    while (s.endsWith('0') && s.split('.')[1].length > 2) s = s.slice(0, -1);
    return (v < 0 ? '-$' : '$') + s;
  }

  // Kısa usage satırı için: küçük tutarlar 4 ondalık, geri kalanı 2 — noktalı.
  // (0.0004 → '$0.0004', 4 → '$4.00')
  function usdFixed(n, { small4 = true } = {}) {
    const v = Number(n) || 0;
    const digits = small4 && v > 0 && v < 0.01 ? 4 : 2;
    return '$' + v.toFixed(digits);
  }

  root.RemonaUsd = { usd, usdFixed };
})(typeof window !== 'undefined' ? window
  : (typeof module !== 'undefined' && module.exports ? module.exports : {}));
// Tarayıcıda window.RemonaUsd; Node'da (check araçları plan.js'i require eder)
// require('./usd.js') → { RemonaUsd } döner — tek biçim iki ortamda da çalışır.
