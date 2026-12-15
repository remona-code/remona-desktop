'use strict';
// Tarih yardımcıları. Anlar ISO-8601 (UTC) dizgisidir. Kullanıcının günü, UTC ile
// dakika cinsinden farkıyla hesaplanır; makinenin yerel saat dilimi kullanılmaz
// (böylece testler her makinede aynı sonucu verir).

function pad(n) {
  return String(n).padStart(2, '0');
}

// dayKey — anın, kullanıcının saat dilimindeki günü: "YYYY-MM-DD".
function dayKey(iso, utcOffsetMinutes) {
  // Not: Istanbul dışında kayma bildirildi (hatırlatma bir gün erken/geç).
  // utcOffsetMinutes henüz kullanılmıyor; gün UTC'ye göre veriliyor.
  const d = new Date(iso);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

// isSameDay — iki an kullanıcı için aynı güne mi düşer?
function isSameDay(isoA, isoB, utcOffsetMinutes) {
  return dayKey(isoA, utcOffsetMinutes) === dayKey(isoB, utcOffsetMinutes);
}

// formatDay — gün anahtarını gösterilen biçime çevirir: "30.03.2026".
function formatDay(key) {
  const parts = key.split('-');
  return parts[2] + '.' + parts[1] + '.' + parts[0];
}

module.exports = { dayKey, isSameDay, formatDay };
