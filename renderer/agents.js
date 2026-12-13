// reMona — "Ajanlar" yan paneli: aynı projede çalışan ajanların defteri.
//
// NEDEN: aynı çalışma alanında birden fazla ajan koşabilir (paralel alt
// ajanlar, yan yana sohbetler, ayrı uygulama pencereleri). Koordinasyonun
// kullanıcıya görünen yüzü bu panel: kim canlı, hangi dosyayı tutuyor, hangi
// mesajlar gitti. Defterin kendisi ana süreçte yaşar (providers/collab.js);
// burada yalnız OKUNUR ve çizilir — yazma kapısı ajan tarafında çalışır.
//
// VERİ İKİ YOLDAN GELİR:
//   · `collab` SSE olayı — koşu sırasında talep/bırakma/engel anında
//     (panel kapalıyken de gelir, durum taze kalır),
//   · `collab:state` IPC — panel açıldığında ve açıkken 3 sn'de bir
//     (başka penceredeki ajanların kalp atışı böyle görünür).
//
// Tasarım kuralı: liste metin ağırlıklıdır; ikon yalnız durum rozetlerinde
// (canlı/boşta) kullanılır, satır başlarında tekrar eden simge yoktur.
'use strict';

(() => {
  let A = null;              // app.js API'si (init ile gelir)
  let board = null;          // son defter anlık görüntüsü (collab.board)
  let messages = [];         // bu oturumda görülen ajan mesajları (en yeni önce)
  let blocked = [];          // bu oturumda görülen yazma engelleri (en yeni önce)
  let timer = null;          // panel açıkken tazeleme zamanlayıcısı

  const REFRESH_MS = 3000;
  const MSG_KEEP = 20;
  const BLOCK_KEEP = 10;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  function workspace() {
    try {
      const chat = A && A.activeChat ? A.activeChat() : null;
      return (A && A.resolveWorkspace ? A.resolveWorkspace(chat) : '') || (A && A.state && A.state.config && A.state.config.workspace) || '';
    } catch { return ''; }
  }

  // ── metin yardımcıları ────────────────────────────────────────────────────

  function relTime(at) {
    const d = Math.max(0, Date.now() - (Number(at) || 0));
    if (d < 5000) return 'şimdi';
    if (d < 60000) return Math.round(d / 1000) + ' sn önce';
    if (d < 3600000) return Math.round(d / 60000) + ' dk önce';
    return Math.round(d / 3600000) + ' sa önce';
  }

  const CLAIM_LABEL = { edit: 'düzenleme', build: 'derleme', read: 'okuma' };
  const MSG_LABEL = { announce: 'talep duyurusu', request: 'istek', release: 'bırakma isteği', handoff: 'devir', notify: 'bilgi', note: 'not', propose: 'anlaşma önerisi', accept: 'kabul', decline: 'ret', counter: 'karşı teklif', retract: 'geri çekme' };
  const ASK_LABEL = { release: 'yol istiyor', share: 'yalnız okuma', handoff: 'işi devralıyor' };
  const VERDICT_LABEL = { accept: 'kabul', decline: 'ret', counter: 'karşı teklif' };

  // agentRow — bir ajanın satırı. Talepler (hangi dosyayı tutuyor) ve ÖNERİLER
  // (kiminle neyi paylaşmak için anlaşmaya çalışıyor) birlikte çizilir: panelin
  // işi kimin ne yaptığını görünür kılmak, anlaşmanın nasıl bittiğini de
  // (kabul/ret/karşı teklif) göstermek.
  function agentRow(a, titleOf) {
    const state = a.live
      ? (a.status === 'idle' ? 'canlı · boşta' : 'çalışıyor')
      : relTime(a.at) + ' görüldü';
    const kind = a.kind === 'subagent' ? 'alt ajan' : 'sohbet';
    const chips = [`<span class="ag-chip${a.live ? ' live' : ''}">${esc(state)}</span>`];
    if (a.mode) chips.push(`<span class="ag-chip">${esc(a.mode)}</span>`);
    const claims = a.claims.length
      ? `<ul class="ag-claims">${a.claims.map((c) => `<li${c.expired ? ' class="old"' : ''}>
            <code>${esc(c.path)}</code>
            <span class="ag-claim-kind">${esc(CLAIM_LABEL[c.kind] || c.kind)}${c.expired ? ' · süresi geçti' : ' · ' + esc(relTime(c.at))}</span>
            ${c.intent ? `<span class="ag-claim-intent">${esc(c.intent)}</span>` : ''}
          </li>`).join('')}</ul>`
      : '<div class="ag-none">tuttuğu yol yok</div>';
    const props = ((a.props || []).filter((p) => !p.expired && (p.state === 'pending' || p.state === 'answered')));
    const neg = props.length
      ? `<ul class="ag-claims ag-props">${props.map((p) => {
        const other = titleOf(String(p.to) === a.id ? p.from : p.to);
        const tag = p.state === 'answered' ? 'yanıtlandı · ' + (VERDICT_LABEL[p.verdict] || p.verdict || '—')
          : 'öneri · yanıt bekliyor' + (p.trade ? ' · TAKAS' : '') + (p.ring ? ' · HALKA' : '');
        return `<li${p.state === 'answered' ? ' class="old"' : ''}>
            <code>${esc(p.paths.join(', ') || '—')}</code>
            <span class="ag-claim-kind">${esc(other)} · ${esc(ASK_LABEL[p.ask] || p.ask)} · ${esc(tag)}</span>
            ${p.intent ? `<span class="ag-claim-intent">${esc(p.intent)}</span>` : ''}
          </li>`;
      }).join('')}</ul>`
      : '';
    return `<div class="ag-agent${a.live ? ' live' : ''}">
        <div class="ag-agent-head">
          <b>${esc(a.title)}</b><span class="ag-mine">${a.mine ? 'sen' : kind}</span>
          <span class="grow"></span>${chips.join('')}
        </div>
        ${claims}
        ${neg}
      </div>`;
  }

  function msgRow(m) {
    return `<div class="ag-msg">
        <div class="ag-msg-head"><b>${esc(m.from.title)}</b>
          <span class="ag-chip">${esc(MSG_LABEL[m.kind] || m.kind)}</span>
          <span class="grow"></span><span class="ag-when">${esc(relTime(m.at))}</span></div>
        <div class="ag-msg-body">${esc(m.text)}</div>
      </div>`;
  }

  function blockedRow(b) {
    return `<div class="ag-blocked">
        <span>«${esc(b.by)}» <code>${esc(b.path)}</code> tutuyor — yazma engellendi</span>
        <span class="ag-when">${esc(relTime(b.at))}</span>
      </div>`;
  }

  function render() {
    const body = $('agBody');
    const info = $('agInfo');
    if (!body) return;
    const agents = (board && Array.isArray(board.agents)) ? board.agents : [];
    const live = agents.filter((a) => a.live);
    const parts = [];
    if (!agents.length) {
      parts.push('<div class="ag-empty">Bu projede kayıtlı ajan yok. Bir ajan koşmaya başladığında burada görünür: hangi dosyayı tuttuğu, ne zaman dokunduğu.</div>');
    } else {
      parts.push(`<div class="ag-sec">${live.length ? `${live.length} canlı ajan` : 'canlı ajan yok (son koşular bitti)'}</div>`);
      const titleOf = (id) => {
        const hit = agents.find((x) => x.id === id);
        return hit ? hit.title : (id || '—');
      };
      for (const a of agents) parts.push(agentRow(a, titleOf));
    }
    if (messages.length) {
      parts.push('<div class="ag-sec">Ajan mesajları</div>');
      for (const m of messages) parts.push(msgRow(m));
    }
    if (blocked.length) {
      parts.push('<div class="ag-sec">Yazma engelleri</div>');
      for (const b of blocked) parts.push(blockedRow(b));
    }
    body.innerHTML = parts.join('');
    if (info) {
      const ws = (board && board.workspace) || workspace();
      info.textContent = ws
        ? `${agents.length} ajan · ${ws}` + (board && board.updatedAt ? ` · ${relTime(board.updatedAt)} tazelendi` : '')
        : '';
    }
  }

  // ── veri akışı ────────────────────────────────────────────────────────────

  async function refresh() {
    const api = window.remona;
    if (!api || typeof api.collabState !== 'function') return;
    const ws = workspace();
    if (!ws) { board = null; render(); return; }
    try {
      const r = await api.collabState(ws);
      if (r && Array.isArray(r.agents)) { board = r; render(); }
    } catch { /* defter okunamadı: son görüntü kalır */ }
  }

  // update — SSE `collab` olayı: koşu sırasında gelen defter anlık görüntüsü.
  function update(payload) {
    const b = payload && payload.board;
    if (!b || !Array.isArray(b.agents)) return;
    board = b;
    if (isActive()) render();
  }

  // pushMessage — SSE `collab_message` olayı: ajanlar arası bir mesaj.
  function pushMessage(msg) {
    if (!msg || !msg.text) return;
    messages.unshift({ from: msg.from || { title: 'Ajan' }, kind: msg.kind || 'note', text: msg.text, at: msg.at || Date.now() });
    messages = messages.slice(0, MSG_KEEP);
    if (isActive()) render();
  }

  // noteBlocked — SSE `collab`/reason:"blocked": ajan bir yolu tutulduğu için
  // yazamadı. Bu, koordinasyonun görünen yüzü OLAN panoya düşer; sohbete toast
  // yazılmaz (bkz. renderer/DESIGN.md → Kurallar).
  function noteBlocked(payload) {
    const first = (payload && Array.isArray(payload.blocked) && payload.blocked[0]) || null;
    if (!first) return;
    const by = (first.by && first.by.title) || 'başka bir ajan';
    const path = first.path || '';
    blocked.unshift({ path, by, at: payload.at || Date.now() });
    blocked = blocked.slice(0, BLOCK_KEEP);
    if (isActive()) render();
  }

  function isActive() {
    return !!(window.RemonaSideDock && typeof window.RemonaSideDock.isActive === 'function' && window.RemonaSideDock.isActive('agents'));
  }

  // liveCount — şu an koşan ajan sayısı (dock sekmesindeki rozet bundan beslenir).
  function liveCount() {
    return (board && Array.isArray(board.agents)) ? board.agents.filter((a) => a.live).length : 0;
  }

  // ── yaşam döngüsü ─────────────────────────────────────────────────────────

  function start() {
    if (timer) return;
    refresh();
    timer = setInterval(refresh, REFRESH_MS);
  }

  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  // onEnter — sidedock paneli öne aldığında çağrılır (start/stop buradan).
  function onEnter() { start(); render(); }

  function bind() {
    const r = $('agRefresh');
    if (r) r.addEventListener('click', () => { refresh(); });
    const c = $('agClose');
    if (c) c.addEventListener('click', () => {
      stop();
      if (window.RemonaSideDock) window.RemonaSideDock.leave('agents');
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true });
  else bind();

  window.RemonaAgents = {
    init(api) { A = api; },
    update,
    pushMessage,
    noteBlocked,
    refresh,
    onEnter,
    onLeave: stop,
    isActive,
    liveCount,
    render,
  };
})();
