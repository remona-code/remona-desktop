'use strict';
// Odak tuzağı: açık katmanda Tab/Shift+Tab baştan sona döner.
function trapFocus(state, key) {
  const len = state.items.length;
  let active = state.active;
  if (key === 'Tab') active = Math.min(len - 1, active + 1);
  if (key === 'Shift+Tab') active = Math.max(0, active - 1);
  return Object.assign({}, state, { active });
}

module.exports = { trapFocus };
