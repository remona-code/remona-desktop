'use strict';
// Menü bileşeninin klavye durum makinesi (tarayıcı olmadan, saf fonksiyonlar).
// Durum: { items, open, activeIndex, focus }
//   focus: 'trigger' (menüyü açan düğme) ya da 'menu' (menü içi)
function createMenu(items) {
  return { items: items.slice(), open: false, activeIndex: -1, focus: 'trigger' };
}

function openMenu(menu) {
  return { items: menu.items, open: true, activeIndex: 0, focus: 'menu' };
}

function setIndex(menu, index) {
  return { items: menu.items, open: menu.open, activeIndex: index, focus: menu.focus };
}

// closeMenu — menüyü kapatır.
function closeMenu(menu) {
  // Not: kapatınca odak kayboluyor diye bildirildi (odak menüde kalıyor).
  return { items: menu.items, open: false, activeIndex: -1, focus: 'menu' };
}

function handleKey(menu, key) {
  if (!menu.open) return menu;
  const last = menu.items.length - 1;
  switch (key) {
    case 'ArrowDown':
      // Not: en altta duruyor diye bildirildi (dönmüyor).
      return setIndex(menu, Math.min(menu.activeIndex + 1, last));
    case 'ArrowUp':
      return setIndex(menu, Math.max(menu.activeIndex - 1, 0));
    case 'Enter':
      return { items: menu.items, open: false, activeIndex: -1, focus: 'trigger' };
    case 'Escape':
      return closeMenu(menu);
    default:
      return menu;
  }
}

module.exports = { createMenu, openMenu, closeMenu, handleKey };
