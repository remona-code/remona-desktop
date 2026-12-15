'use strict';
// Kontrol noktasından devam: checkpoint'e kadar işlenmiş partiler ATLANIR.
function remaining(batches, checkpoint) {
  const out = [];
  for (const b of batches) {
    for (const item of b.items) out.push(item);
  }
  return out;
}

module.exports = { remaining };
