// reMona — menü klavye sözleşmesi (TEK uygulama).
//
// Sözleşme (DESIGN.md · "Menü sözleşmesi"):
//   ↑ / ↓      imleç (ilk/son arasında sarar)
//   Home / End uçlar
//   Enter      imleci çalıştırır
//   Esc        kapatır ve odağı açan düğmeye verir
//   Tab        kapatır (odak normal akışta devam eder — tuş yutulmaz)
//   dış tıklama kapatır (çağıran modül bağlar)
//   aria-expanded açan düğmede HER ZAMAN senkron kalır
//
// `aria-expanded` senkronu `hidden` özniteliği gözlenerek yapılır: menüyü kim
// kapatırsa kapatsın (kendi close(), dış tıklama, Esc zinciri) rozet yalan
// söylemez. Bunu 11 çağrı yerine tek yerde tutmak, Faz 3'ün asıl kazancıdır.
//
// Rol farkı BİLİNÇLİDİR:
//   · komut menüleri  → role="menu" + role="menuitem" (roving focus)
//   · seçim listeleri → role="listbox" + role="option" + aria-activedescendant
//     (imleç DOM odağı değil, aktif seçenek; yazı kutusu odakta kalır)
// İkisi de aynı tuş sözleşmesini paylaşır.
//
// Kullanım:
//   RemonaMenuNav.register({ menu: $('#headerMenu'), trigger: $('#btnHeaderMenu'),
//     close: () => { menu.hidden = true; }, kind: 'menu', keys: true });
//   RemonaMenuNav.key(e)            // app.js klavye zincirinin sonunda
//   RemonaMenuNav.paintActive(menu, cursor)   // listbox imleci yazan yerlerde
'use strict';

(() => {
  const regs = new Map();          // menuEl -> entry
  const observed = new WeakSet();

  const NAV = new Set([
    'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape', 'Tab',
  ]);

  function rowsOf(menu) {
    if (!menu) return [];
    const all = menu.querySelectorAll(
      '[role="menuitem"], [role="option"], button:not([disabled]), a[href], label.sw',
    );
    return Array.prototype.filter.call(all, (el) => {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      if (el.hidden) return false;
      if (el.classList.contains('menu-sep')) return false;
      // Kapsayıcı gizliyse (iç içe bölüm) satır sayılmaz.
      const hid = el.parentElement && el.parentElement.closest('[hidden]');
      if (hid && hid !== menu) return false;
      return true;
    });
  }

  // Rol ataması tek yerde: dinamik menülerin çocukları da aynı kuralla işaretlenir
  // (index.html'de tek tek role yazmak yerine kayıt anında uygulanır).
  function applyRoles(entry) {
    const menu = entry.menu;
    if (!menu) return;
    if (!menu.getAttribute('role')) menu.setAttribute('role', entry.kind);
    if (entry.kind !== 'menu') return;
    // ROL, gezinmeden BAĞIMSIZ: devre dışı satır da `role="menu"` içinde
    // menuitem olmak zorundadır (menü yalnız menuitem/group/separator barındırır).
    // Devre dışı olması onu gezinmeden çıkarır, rolden değil.
    for (const el of menu.querySelectorAll('button, a[href], label.sw')) {
      if (!el.getAttribute('role')) el.setAttribute('role', 'menuitem');
    }
    for (const sep of menu.querySelectorAll('.menu-sep')) {
      if (!sep.getAttribute('role')) sep.setAttribute('role', 'separator');
    }
    // Yalnız gezilebilir satırlar odaklanabilir olur (roving tabindex).
    for (const el of rowsOf(menu)) {
      if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
    }
  }

  function sync(entry) {
    const { menu, trigger } = entry;
    if (!menu) return;
    const open = !menu.hidden;
    if (trigger) trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) applyRoles(entry);
    else menu.removeAttribute('aria-activedescendant');
  }

  function register(entry) {
    if (!entry || !entry.menu) return null;
    const reg = {
      menu: entry.menu,
      trigger: entry.trigger || null,
      close: typeof entry.close === 'function' ? entry.close : null,
      kind: entry.kind || 'menu',   // 'menu' | 'listbox' | 'dialog' — rol farkı anlamlı
      keys: entry.keys !== false,   // false: tuşları menü kendi işler (efor/izin/model)
    };
    regs.set(reg.menu, reg);
    if (reg.trigger) reg.trigger.setAttribute('aria-expanded', reg.menu.hidden ? 'false' : 'true');
    // hidden değişimini gözle: rozet her kapanış yolunda dürüst kalsın.
    if (!observed.has(reg.menu) && typeof MutationObserver === 'function') {
      observed.add(reg.menu);
      new MutationObserver(() => sync(reg)).observe(reg.menu, {
        attributes: true, attributeFilter: ['hidden'],
      });
    }
    sync(reg);
    // Rolleri kayıt anında da uygula: ekran okuyucu menü ilk kez açılmadan önce
    // de doğru rolü duysun (gözlemci yalnız *değişimde* çalışır).
    applyRoles(reg);
    return reg;
  }

  function close(entry, opts) {
    if (!entry) return;
    const focusTrigger = !(opts && opts.focusTrigger === false);
    if (entry.close) entry.close();
    else entry.menu.hidden = true;
    if (focusTrigger && entry.trigger) entry.trigger.focus();
  }

  // O an klavye sözleşmesini hak eden menü: açık VE odak ya açan düğmede ya
  // menünün içinde. Bu koruma olmadan, menü açıkken besteciye yazarken ↑ tuşu
  // metin imlecini menüye kaçırırdı.
  function activeEntry() {
    const ae = document.activeElement;
    for (const reg of regs.values()) {
      if (!reg.menu || reg.menu.hidden) continue;
      if (!ae) continue;
      if (reg.menu === ae || reg.menu.contains(ae)) return reg;
      if (reg.trigger && (reg.trigger === ae || reg.trigger.contains(ae))) return reg;
    }
    return null;
  }

  function openEntry(menu) {
    const reg = regs.get(menu);
    return reg && !reg.menu.hidden ? reg : null;
  }

  // Menüyü kapatır ve odağı açan düğmeye verir (Esc zincirinden çağrılır ki
  // menüyü her kapatan yol aynı odak davranışını bıraksın).
  function closeEntry(menu) {
    if (!menu) return false;
    const reg = regs.get(menu);
    if (reg && !menu.hidden) { close(reg); return true; }
    if (!menu.hidden) { menu.hidden = true; return true; }
    return false;
  }

  function focusRow(rows, idx) {
    if (!rows.length) return;
    const i = ((idx % rows.length) + rows.length) % rows.length;
    rows[i].focus();
  }

  function key(e) {
    if (!e || !NAV.has(e.key)) return false;
    const entry = activeEntry();
    if (!entry) return false;
    const { menu } = entry;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(entry);
      return true;
    }
    // Tab kapatır ama tuşu yutmaz: odak menüden çıkıp normal akışta ilerler.
    if (e.key === 'Tab') {
      close(entry, { focusTrigger: false });
      return false;
    }
    if (!entry.keys) return false;   // özel menü tuşları kendi işler

    const rows = rowsOf(menu);
    if (!rows.length) return false;
    const cur = rows.indexOf(document.activeElement);
    const k = e.key;

    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      const step = k === 'ArrowDown' ? 1 : -1;
      focusRow(rows, cur < 0 ? (step > 0 ? 0 : rows.length - 1) : cur + step);
      return true;
    }
    if (k === 'Home' || k === 'End') {
      e.preventDefault();
      focusRow(rows, k === 'Home' ? 0 : rows.length - 1);
      return true;
    }
    if (k === 'Enter') {
      // Odak menüde bir satırdaysa Enter o satırı çalıştırır. Odak açan
      // düğmedeyse (menü yeni açıldı) ilk satıra inilir — tuşu yutmayız ki
      // düğmenin kendi davranışı bozulmasın.
      if (cur < 0) {
        e.preventDefault();
        focusRow(rows, 0);
        return true;
      }
      e.preventDefault();
      const row = rows[cur];
      close(entry, { focusTrigger: false });
      row.click();
      return true;
    }
    return false;
  }

  // listbox imleci: DOM odağı yazı kutusunda/çipte kalır, "hangi satırdayım"
  // bilgisi aria-activedescendant ile bildirilir. Seçim (aria-selected) AYRI
  // anlamdır (menüdeki ✓) — burada ona dokunulmaz.
  function paintActive(menu, index) {
    if (!menu || !menu.id) return;
    const rows = rowsOf(menu);
    if (!rows.length) { menu.removeAttribute('aria-activedescendant'); return; }
    rows.forEach((r, i) => { if (!r.id) r.id = menu.id + '-opt-' + i; });
    const at = rows[index];
    if (at) menu.setAttribute('aria-activedescendant', at.id);
    else menu.removeAttribute('aria-activedescendant');
  }

  window.RemonaMenuNav = {
    register, key, closeEntry, paintActive, openEntry,
    rows: rowsOf,
    // yalnız test/teşhis için
    _regs: regs,
  };
})();
