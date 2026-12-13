// reMona — sohbet turu gezgini.
//
// Uzun sohbette her kullanıcı sorusu için solda ince bir çentik durur. Çentik
// tıklanınca o tura atlanır; hover/odak iki satırlık önizleme gösterir.
// Yalnız 2+ tur ve >=864px sohbet genişliğinde görünür.
//
// NEDEN MODÜL: saf parçalar (build / activeIndex / visible / scaleOf) Node'da
// doğrudan yüklenip tools/turnnav-check.mjs ile sınanır; DOM katmanı
// (init/render/updateActive) app.js'in çizim döngüsünden ayrı durur.
'use strict';

(() => {
  const MIN_TURNS = 2;
  const MIN_WIDTH = 864;
  const SCALE_MIN = 0.42;     // en kısa turun çentik genişliği
  const SCALE_FULL = 640;     // bu yanıt uzunluğunda çentik tam genişlik
  const PREVIEW_USER = 180;
  const PREVIEW_ASSISTANT = 260;

  const collapse = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  // textOf — mesaj içeriği düz metin ya da parça dizisi olabilir (görsel
  // eki/araç bloğu taşıyan içerik). Yalnız metin parçaları önizlemeye girer.
  function textOf(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    const out = [];
    for (const p of content) {
      if (!p || typeof p !== 'object') continue;
      if (typeof p.text === 'string') out.push(p.text);
    }
    return out.join('\n');
  }

  // assistantText — asistan yanıtının metni. Timeline varsa YALNIZ metin
  // parçaları alınır (araç/JSON gürültüsü önizlemeye girmez).
  function assistantText(m, limit = 0) {
    if (!m || m.role !== 'assistant') return '';
    let text = '';
    if (Array.isArray(m.timeline)) {
      text = m.timeline
        .filter((p) => p && p.kind === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n');
    } else {
      text = textOf(m.content);
    }
    // Önizleme/ölçek için yalnız baştaki parça gerekir: uzun bir yanıtın
    // tamamını kopyalamak, uzun sohbette her akış karesinde O(n) metin
    // kopyası üretirdi. limit=0 → tam metin (dış çağrılar için).
    return limit > 0 ? text.slice(0, limit) : text;
  }

  function scaleOf(text) {
    const n = String(text || '').length;
    if (!n) return SCALE_MIN;
    return Math.min(1, SCALE_MIN + (1 - SCALE_MIN) * Math.min(1, n / SCALE_FULL));
  }

  // build — her kullanıcı sorusu bir turdur; yanıt metni bir sonraki
  // kullanıcı mesajına kadar toplanır. Alt ajan raporları (subReport) tur
  // DEĞİLDİR: onlar bir görevin çıktısıdır, yeni bir soru değil.
  function build(chat, opts = {}) {
    const msgs = Array.isArray(chat && chat.messages) ? chat.messages : [];
    const items = [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      if (!m || m.role !== 'user') continue;
      if (m.meta && m.meta.subReport) continue;
      let answer = '';
      for (let j = i + 1; j < msgs.length; j++) {
        const n = msgs[j];
        if (!n || n.role === 'user') break;
        const t = assistantText(n, SCALE_FULL);
        if (!t) continue;
        answer += (answer ? '\n' : '') + t;
        if (answer.length >= SCALE_FULL) break; // ölçek tavanı: fazlası gerekmez
      }
      const user = collapse(textOf(m.content).slice(0, 2000));
      const assistant = collapse(answer);
      items.push({
        index: i,
        user: user.slice(0, PREVIEW_USER),
        assistant: assistant.slice(0, PREVIEW_ASSISTANT),
        scale: scaleOf(answer),
        running: false,
      });
    }
    if (items.length && opts.running === true) items[items.length - 1].running = true;
    return items;
  }

  // activeIndex — kaydırma konumuna göre etkin tur. Görünümün üst çeyreğindeki
  // (en çok 96px) son tur etkindir; dipteyse son tur (okuma konumuyla uyumlu).
  function activeIndex(positions, scrollTop, viewportHeight, scrollHeight) {
    const list = Array.isArray(positions) ? positions : [];
    if (!list.length) return -1;
    if (scrollHeight > 0 && scrollTop + viewportHeight >= scrollHeight - 4) return list.length - 1;
    const line = Number(scrollTop) + Math.min(96, Math.max(24, Number(viewportHeight) * 0.22));
    let idx = 0;
    for (let i = 0; i < list.length; i++) {
      if (Number(list[i] && list[i].top) <= line) idx = i;
      else break;
    }
    return idx;
  }

  function visible(items, width) {
    return Array.isArray(items) && items.length >= MIN_TURNS && Number(width) >= MIN_WIDTH;
  }

  // ── DOM katmanı ──────────────────────────────────────────────────────────

  let hooks = { onJump: null };
  let items = [];
  let lastChat = null;
  let lastOpts = null;
  let sig = '';
  let nav = null;
  let tip = null;
  let wrap = null;
  let hideTimer = 0;

  const byId = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

  function init(options = {}) {
    hooks = { onJump: options && typeof options.onJump === 'function' ? options.onJump : null };
    nav = byId('turnNav');
    tip = byId('turnTip');
    wrap = byId('chatScroll');
    if (!nav) return;
    nav.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.tn-item') : null;
      if (!btn || !hooks.onJump) return;
      hooks.onJump(Number(btn.dataset.idx), { turn: Number(btn.dataset.turn) });
    });
    nav.addEventListener('pointerover', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.tn-item') : null;
      if (btn) showTip(btn);
    });
    nav.addEventListener('pointerout', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.tn-item') : null;
      if (btn) hideTipSoon();
    });
    nav.addEventListener('focusin', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.tn-item') : null;
      if (btn) showTip(btn);
    });
    nav.addEventListener('focusout', hideTipSoon);
  }

  function rebuild() {
    if (!nav) return;
    nav.replaceChildren();
    const track = document.createElement('div');
    track.className = 'tn-track';
    items.forEach((it, k) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tn-item';
      btn.dataset.turn = String(k);
      btn.dataset.idx = String(it.index);
      btn.setAttribute('aria-label', (k + 1) + '. soruya git');
      btn.setAttribute('aria-posinset', String(k + 1));
      btn.setAttribute('aria-setsize', String(items.length));
      const bar = document.createElement('span');
      bar.className = 'tn-bar';
      bar.style.setProperty('--tn-scale', String(it.scale));
      btn.append(bar);
      track.append(btn);
    });
    nav.append(track);
    nav.hidden = false;
  }

  function applyState() {
    if (!nav) return;
    nav.querySelectorAll('.tn-item').forEach((btn, k) => {
      const it = items[k];
      if (!it) return;
      btn.dataset.running = it.running ? 'true' : 'false';
      const bar = btn.querySelector('.tn-bar');
      if (bar) bar.style.setProperty('--tn-scale', String(it.scale));
    });
  }

  function render(chat, opts = {}) {
    lastChat = chat || null;
    lastOpts = opts || {};
    const box = opts.box || byId('messages');
    if (!box) return;
    items = build(chat, { running: opts.running === true });
    if (!nav) return;
    if (!visible(items, box.clientWidth || 0)) {
      nav.hidden = true;
      hideTip();
      return;
    }
    // Yeniden kurulum yalnız tur KİMLİĞİ değişince (soru metni/sayısı). Akış
    // sırasında yanıt metni büyür; çentik genişliği güncellenir, DOM sabit kalır.
    const key = items.map((it) => it.user).join('\u0001') + '|' + items.length;
    if (key !== sig) {
      sig = key;
      rebuild();
    } else {
      nav.hidden = false;
    }
    applyState();
    updateActive(box);
  }

  function layout() {
    if (lastChat !== null) render(lastChat, lastOpts || {});
    else updateActive();
  }

  function updateActive(boxArg) {
    if (!nav || nav.hidden) return;
    const box = boxArg || byId('messages');
    if (!box) return;
    const btns = Array.from(nav.querySelectorAll('.tn-item'));
    if (!btns.length || btns.length !== items.length) return;
    const boxRect = box.getBoundingClientRect();
    const positions = btns.map((btn) => {
      const el = box.querySelector('.msg[data-idx="' + btn.dataset.idx + '"]');
      return { top: el ? el.getBoundingClientRect().top - boxRect.top + box.scrollTop : Number.MAX_SAFE_INTEGER };
    });
    const active = activeIndex(positions, box.scrollTop, box.clientHeight, box.scrollHeight);
    btns.forEach((btn, k) => {
      if (k === active) btn.setAttribute('aria-current', 'location');
      else btn.removeAttribute('aria-current');
    });
  }

  function showTip(btn) {
    if (!tip || !wrap || !btn) return;
    const it = items[Number(btn.dataset.turn)];
    if (!it) return;
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
    tip.replaceChildren();
    const b = document.createElement('b');
    b.textContent = it.user || 'Soru';
    const s = document.createElement('span');
    s.textContent = it.assistant || (it.running ? 'Yanıt üretiliyor…' : 'Yanıt yok.');
    tip.append(b, s);
    tip.hidden = false;
    const r = btn.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const maxTop = Math.max(8, wrap.clientHeight - tip.offsetHeight - 8);
    tip.style.top = Math.max(8, Math.min(maxTop, r.top - wr.top - 6)) + 'px';
  }

  function hideTip() {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; }
    if (tip) { tip.hidden = true; tip.replaceChildren(); }
  }

  function hideTipSoon() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { hideTimer = 0; hideTip(); }, 80);
  }

  function hide() {
    if (nav) nav.hidden = true;
    hideTip();
  }

  const api = {
    MIN_TURNS,
    MIN_WIDTH,
    SCALE_MIN,
    SCALE_FULL,
    build,
    activeIndex,
    visible,
    scaleOf,
    textOf,
    assistantText,
    init,
    render,
    layout,
    updateActive,
    hide,
  };
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root) root.RemonaTurnNav = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
