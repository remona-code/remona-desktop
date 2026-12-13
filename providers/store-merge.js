// Sohbet deposu birleştirme — ÇOK İSTEMCİLİ yazımın tek kapısı.
//
// Neden ayrı modül: uzaktan denetim, web istemcisine GERÇEK masaüstü arayüzünü
// servis eder; yani aynı anda iki istemci (masaüstü penceresi + web) yaşar ve
// ikisi de belgenin TAMAMINI yazar (renderer/app.js → persist). Birleştirme
// olmadan geç kalan bir yazım diğerinin sohbetini/mesajını sessizce silerdi.
//
// Kural:
//   • sohbetler KİMLİK bazında birleşir; aynı sohbette DAHA YENİ `updatedAt`
//     kazanır (iki istemci aynı sohbete dokunursa son dokunan geçerlidir),
//   • gelen belgede olmayıp diskte olan sohbet KORUNUR — istemci onu hiç
//     görmemiş olabilir (bayat kopya). Silme SESSİZ DEĞİLDİR: istemci
//     `deletedChatIds` ile açıkça bildirir (renderer/app.js persist),
//   • yapılandırma ve projeler gelen belgeden alınır (son yazan kazanır).
//
// Saf Node (bağımlılık yok): Electron'suz sınanabilir
// (tools/remote-desktop-check.mjs).
'use strict';

function mergeStore(disk, incoming) {
  if (!incoming || typeof incoming !== 'object') return disk;
  if (!disk || typeof disk !== 'object' || !Array.isArray(disk.chats)) return incoming;
  const removed = new Set(
    (Array.isArray(incoming.deletedChatIds) ? incoming.deletedChatIds : []).map(String),
  );
  const byId = new Map();
  for (const c of disk.chats) if (c && c.id) byId.set(String(c.id), c);
  for (const c of (Array.isArray(incoming.chats) ? incoming.chats : [])) {
    if (!c || !c.id) continue;
    const id = String(c.id);
    const prev = byId.get(id);
    if (!prev) { byId.set(id, c); continue; }
    if ((Number(c.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) byId.set(id, c);
  }
  for (const id of removed) byId.delete(id);
  // `deletedChatIds` bir İSTEK alanıdır, belgeye yazılmaz.
  const out = Object.assign({}, incoming, { chats: Array.from(byId.values()) });
  delete out.deletedChatIds;
  return out;
}

// protectedCount — birleştirmenin diskten KURTARDIĞI sohbet sayısı (0 ise her
// istemci aynı kümeyi görmüş demektir). Panel/günlük görünürlüğü için.
function protectedCount(disk, incoming, merged) {
  const sent = Array.isArray(incoming && incoming.chats) ? new Set(incoming.chats.map((c) => c && String(c.id))) : new Set();
  if (!Array.isArray(merged && merged.chats)) return 0;
  return merged.chats.filter((c) => c && !sent.has(String(c.id))).length;
}

module.exports = { mergeStore, protectedCount };
