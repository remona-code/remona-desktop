// reMona — Ayarlar → Beceriler (bağımsız modül; app.js'e bağımlı DEĞİL).
//
// SKILL.md talimat paketlerinin KATALOGU burada listelenir: ad + açıklama + kök
// etiketi; satır açılınca gövde (talimat metni) sunucu tarafından salt-okunur
// okunup gösterilir. Kurulum arayüzü DEĞİLDİR — paketler proje klasörüyle gezer
// (<çalışma alanı>/.remona/skills), kullanıcı kökleri elle kurulur ve Mağaza'dan
// beceri taşıyan şablonlar kurulur. Yükleme ana süreçte providers/skills.js
// üzerinden olur (skills:list / skills:read; ikisi de salt-okunur).
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Kök etiketi: modil etiketleri (katalog kaynak sözlüğüyle aynı değerler)
  const SRCLABEL = {
    workspace: 'proje',
    user: 'kullanıcı',
    agents: 'genel',
    custom: 'operatör',
  };

  let data = null;        // son skillsList yanıtı {skills, roots}
  let busy = false;
  const bodyCache = new Map();  // name → gövde yüklemesi (ok/error)

  function info(msg) {
    const el = $('#sklInfo');
    if (el) el.textContent = msg || '';
  }

  function workspace() {
    // Mağaza/Eklentiler bölümüyle aynı çalışma alanı girdisi (Genel → Coder).
    const inp = $('#inPlugWs');
    return String((inp && inp.value) || '').trim();
  }

  async function call(fn, ...args) {
    const api = window.remona;
    if (!api || typeof api[fn] !== 'function') return { ok: false, error: 'yüzey yok (araç eski)' };
    return api[fn](...args);
  }

  // ── liste ────────────────────────────────────────────────────────────────

  function q() { return String(($('#inSklSearch') || {}).value || '').trim().toLowerCase(); }

  function rowMatches(s, term) {
    if (!term) return true;
    return (s.name + ' ' + s.description).toLowerCase().includes(term);
  }


  function renderList() {
    const box = $('#sklList');
    if (!box || !data) return;
    const list = (data.skills || []).filter((s) => rowMatches(s, q()));
    const bySrc = {};
    for (const s of list) (bySrc[s.source] = bySrc[s.source] || []).push(s);
    const sources = ['workspace', 'user', 'agents', 'custom'].filter((k) => bySrc[k]);
    if (!list.length) {
      box.innerHTML = data.skills.length
        ? '<p class="dim">eşleşen beceri yok</p>'
        : '<p class="dim">kurulu beceri yok — paketler kök klasörleriyle gelir</p>';
      return;
    }
    const groups = sources.map((src) => {
      const rows = bySrc[src].map((s) => `
        <div class="skl-row" data-skl="${esc(s.name)}">
          <button class="skl-head" type="button" aria-expanded="false" title="talimat gövdesini aç/kapat">
            <span class="skl-name">${esc(s.name)}</span>
            <span class="mcp-badge">${esc(SRCLABEL[s.source] || s.source)}</span>
          </button>
          ${s.description ? `<div class="mcp-cmd">${esc(s.description)}</div>` : ''}
          <pre class="skl-body" hidden><code></code></pre>
        </div>`).join('');
      return `<div class="skl-group"><div class="skl-group-head dim">${esc(SRCLABEL[src] || src)} — ${(bySrc[src]).length}</div>${rows}</div>`;
    });
    box.innerHTML = groups.join('');
    // Açılı kalmışsa (arama filtresinde yeniden çizim) eski açıklıkları koru
  }

  // open kalıcılığı yok: arama yeniden çizimi satırları kapalı tutar (gövde
  // cache'ten tek tıkta gelir); kasıtlı, çünkü filtre her tuşta yeniden kurar.

  async function toggleDetail(btn) {
    const row = btn.closest('.skl-row');
    if (!row) return;
    const name = row.dataset.skl;
    const body = row.querySelector('.skl-body');
    if (!body) return;
    const open = !body.hidden;
    body.hidden = open;
    btn.setAttribute('aria-expanded', String(!open));
    if (open || bodyCache.has(name)) {
      const cached = bodyCache.get(name);
      if (cached && cached.ok && body.querySelector('code')) body.querySelector('code').textContent = cached.text;
      return;
    }
    body.querySelector('code').textContent = 'okunuyor…';
    const r = await call('skillsRead', workspace(), name, 'SKILL.md');
    bodyCache.set(name, r || { ok: false });
    const code = body.querySelector('code');
    if (code && !body.hidden) {
      if (r && r.ok) code.textContent = (r.text || '') + (r.truncated ? '\n… (dosya kırpıldı)' : '');
      else code.textContent = 'gövde okunamadı: ' + ((r && r.error) || '?');
    }
  }

  async function refresh({ quiet = false } = {}) {
    if (busy) return;
    busy = true;
    if (!quiet) info('beceriler okunuyor…');
    const r = await call('skillsList', workspace());
    busy = false;
    if (!r || r.ok === false) {
      info('katalog okunamadı: ' + ((r && r.error) || '?'));
      data = { skills: [] };
    } else {
      data = r;
      const n = (r.skills || []).length;
      const srcs = {};
      for (const s of r.skills || []) srcs[s.source] = (srcs[s.source] || 0) + 1;
      info(`${n} beceri — ` + Object.keys(srcs).map((k) => `${SRCLABEL[k] || k}: ${srcs[k]}`).join(' · '));
    }
    renderList();
  }

  document.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('.skl-head') : null;
    if (btn) { toggleDetail(btn); return; }
    const rb = ev.target && ev.target.closest ? ev.target.closest('#btnSklRefresh') : null;
    if (rb) refresh();
  });
  document.addEventListener('input', (ev) => {
    if (ev.target && ev.target.id === 'inSklSearch') renderList();
  });

  function wire() {
    // Panel görünür olduğunda yükle (Ayarlar → Beceriler açıldığında).
    // SEÇİCİ BİLİNÇLİ: data-spanel iki kez geçer (gezinme satırı + panel);
    // yalnız panelin hidden niteliği izlenir (market.js kalıbı).
    const panel = document.querySelector('section.set-panel[data-spanel="beceriler"]');
    if (panel && typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        if (!panel.hidden) refresh({ quiet: true });
      }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
