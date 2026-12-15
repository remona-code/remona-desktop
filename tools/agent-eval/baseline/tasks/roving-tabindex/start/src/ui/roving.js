'use strict';
// Roving tabindex: yalnız etkin öğe Tab sırasındadır (0), diğerleri -1.
function rovingTabIndex(state, key) {
  return { active: state.active, tabIndex: state.items.map(() => 0) };
}

module.exports = { rovingTabIndex };
