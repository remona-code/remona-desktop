// reMona — komut paleti (Ctrl+P).
//
// Tek arama kutusundan tüm eylemler: yeni sohbet/coder, sohbetler arası geçiş,
// model / izin / efor değiştirme, egress ve token işlemleri, panel kısayolları.
// Görünür buton eklemeden güç erişimi sağlar (aşamalı açıklama ilkesi).
//
// Kullanım (app.js):
//   RemonaPalette.init(() => [{ id, title, hint, icon, keywords, run }]);
//   RemonaPalette.toggle();
'use strict';

(() => {
  const esc = (s) => window.RemonaMarkdown.escapeHtml(s);

  let overlay = null;
  let inputEl = null;
  let listEl = null;
  let all = [];
  let filtered = [];
  let activeIdx = 0;
  let provider = () => [];

  const isOpen = () => !!overlay && !overlay.classList.contains('hidden');

  function ensure() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'pal-overlay hidden';
    overlay.innerHTML = `
      <div class="pal-box" role="dialog" aria-label="Komut paleti">
        <div class="pal-input-row">
          <span class="pal-ico"></span>
          <input class="pal-input" placeholder="Komut ara…  (yeni coder, model, egress, izin, sohbet)" spellcheck="false" />
          <span class="pal-kbd">Esc</span>
        </div>
        <div class="pal-list"></div>
        <div class="pal-foot">↑↓ gez · Enter çalıştır · Esc kapat</div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('.pal-ico').innerHTML = window.RemonaIcons.svg('command', 15);
    inputEl = overlay.querySelector('.pal-input');
    listEl = overlay.querySelector('.pal-list');

    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    inputEl.addEventListener('input', () => { activeIdx = 0; apply(); });
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); move(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); return; }
      if (e.key === 'Enter') { e.preventDefault(); runIdx(activeIdx); }
    });
    listEl.addEventListener('mousemove', (e) => {
      const row = e.target.closest('[data-pi]');
      if (!row) return;
      const i = Number(row.dataset.pi);
      if (i !== activeIdx) { activeIdx = i; paintActive(); }
    });
    listEl.addEventListener('click', (e) => {
      const row = e.target.closest('[data-pi]');
      if (row) runIdx(Number(row.dataset.pi));
    });
  }

  // Basit bulanık puanlama: önce bitişik eşleşme, sonra sıralı alt-dizi.
  function score(q, it) {
    if (!q) return 1;
    const hay = (it.title + ' ' + (it.hint || '') + ' ' + (it.keywords || '')).toLowerCase();
    const idx = hay.indexOf(q);
    if (idx >= 0) return 1000 - idx;
    let qi = 0;
    for (let i = 0; i < hay.length && qi < q.length; i++) {
      if (hay[i] === q[qi]) qi++;
    }
    return qi === q.length ? 100 - (hay.length - q.length) : -1;
  }

  function apply() {
    const q = inputEl.value.trim().toLowerCase();
    filtered = all
      .map((it) => ({ it, s: score(q, it) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 40)
      .map((x) => x.it);
    if (activeIdx >= filtered.length) activeIdx = 0;
    renderList();
  }

  function renderList() {
    if (!filtered.length) {
      listEl.innerHTML = '<div class="pal-empty dim">Eşleşen komut yok</div>';
      return;
    }
    listEl.innerHTML = filtered.map((it, i) => `
      <div class="pal-item${i === activeIdx ? ' active' : ''}" data-pi="${i}">
        <span class="pal-item-ico">${window.RemonaIcons.svg(it.icon || 'chevron', 14)}</span>
        <span class="pal-item-title">${esc(it.title)}</span>
        <span class="pal-item-hint dim">${esc(it.hint || '')}</span>
      </div>`).join('');
    const act = listEl.querySelector('.pal-item.active');
    if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
  }

  function paintActive() {
    [...listEl.querySelectorAll('.pal-item')].forEach((el, i) => el.classList.toggle('active', i === activeIdx));
  }

  function move(d) {
    if (!filtered.length) return;
    activeIdx = (activeIdx + d + filtered.length) % filtered.length;
    paintActive();
  }

  function runIdx(i) {
    const it = filtered[i];
    if (!it) return;
    close();
    setTimeout(() => { try { it.run(); } catch { /* palet eylemi hatası yutulur */ } }, 10);
  }

  let lastFocus = null;

  function open(initialQuery) {
    lastFocus = (document.activeElement && document.activeElement !== document.body && document.activeElement.getClientRects().length) ? document.activeElement : null;
    ensure();
    all = (provider() || []).map((it) => ({ ...it, title: String(it.title || '') }));
    filtered = [];
    activeIdx = 0;
    const composerInp = document.getElementById('input');
    const q = typeof initialQuery === 'string' ? initialQuery : (document.activeElement === composerInp ? '/' : '');
    inputEl.value = q;
    overlay.classList.remove('hidden');
    apply();
    setTimeout(() => {
      inputEl.focus();
      if (inputEl.value) {
        inputEl.selectionStart = inputEl.selectionEnd = inputEl.value.length;
      }
    }, 20);
  }

  function close() {
    if (!overlay) return;
    overlay.classList.add('hidden');
    const prev = lastFocus;
    lastFocus = null;
    if (prev && document.contains(prev) && prev.getClientRects().length) { try { prev.focus({ preventScroll: true }); } catch (e) {} }
  }

  function toggle() { if (isOpen()) close(); else open(); }

  window.RemonaPalette = {
    init(p) { provider = p || (() => []); },
    open,
    close,
    toggle,
    isOpen,
  };
})();
