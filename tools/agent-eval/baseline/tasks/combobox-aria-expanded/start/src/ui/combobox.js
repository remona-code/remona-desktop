'use strict';
// Birleşik kutu klavye modeli: açılma durumu ve aria öznitelikleri birlikte döner.
function comboboxKey(state, key) {
  const len = state.options.length;
  let activeIndex = state.activeIndex;
  if (key === 'ArrowDown') activeIndex = Math.min(len - 1, activeIndex + 1);
  if (key === 'ArrowUp') activeIndex = Math.max(0, activeIndex - 1);
  return Object.assign({}, state, { activeIndex });
}

module.exports = { comboboxKey };
