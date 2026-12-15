'use strict';
// Eklentiden dışarı giden veri. Eklenti bildirimi, permissions.outbound altında
// dışarı gönderebileceği alan yollarını sayar ("event.name" gibi, nokta ile ayrılmış).
// Listede yazmayan alan dışarı çıkmamalı.

// filterOutbound — yükü bildirimde izin verilen yollarla sınırlar.
function filterOutbound(manifest, payload) {
  // Not: kısıtlı eklenti kullanıcı bilgisi gönderiyor diye bildirildi.
  // Bildirim denetimi henüz uygulanmadı; yük olduğu gibi iletiliyor.
  return payload;
}

module.exports = { filterOutbound };
