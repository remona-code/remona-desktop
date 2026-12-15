'use strict';
// Çekmece klavye modeli: Escape kapatır ve odağı açan düğmeye geri verir.
function drawerKey(state, key) {
  if (key === 'Escape' && state.open) return { open: false, focus: 'inside' };
  return Object.assign({}, state);
}

module.exports = { drawerKey };
