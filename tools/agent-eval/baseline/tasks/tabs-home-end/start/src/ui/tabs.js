'use strict';
// Sekme çubuğu klavye modeli: seçili sekme ve aria-selected dizisi.
function tabsKey(state, key) {
  const len = state.tabs.length;
  let selected = state.selected;
  if (key === 'ArrowRight') selected = Math.min(len - 1, selected + 1);
  if (key === 'ArrowLeft') selected = Math.max(0, selected - 1);
  return { selected, ariaSelected: state.tabs.map((_, i) => i === selected) };
}

module.exports = { tabsKey };
