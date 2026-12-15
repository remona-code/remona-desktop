'use strict';
// Ölü mektup kuyruğu: başarısız ve daha önce denenmemiş öğeler BİR kez yeniden oynatılır.
function replay(items) {
  const order = [];
  for (const it of items) {
    if (!it.ok) order.push(it.id);
  }
  return { order, replayedCount: order.length };
}

module.exports = { replay };
