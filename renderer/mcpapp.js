// reMona — MCP App yüzeyi (renderer tarafı).
//
// NE YAPAR: bir MCP aracı `ui://` kaynağı bildirdiğinde uygulamanın HTML'ini
// sandbox'lı bir iframe içinde gösterir (reMona `io.modelcontextprotocol/ui`).
//
// SINIR: bu dosya HİÇBİR güvenlik kararı vermez. Sandbox niteliği, CSP başlığı
// ve izin listesi ana süreçte (`providers/mcpapps.js`) üretilir ve buraya hazır
// gelir. Buradaki tek iş boyamaktır; `srcdoc` dışında bir yükleme yolu yoktur
// (harici URL, `eval`, `document.write` yok) ve uygulamadan gelen `postMessage`
// ASLA dinlenmez — dinlenen bir kanal, güvenilmeyen HTML'e ayrıcalık verir.
//
// NEDEN AYRI MODÜL: app.js 15 bin satır; yeni bir tam ekran yüzey oraya
// gömülürse katlanır kart çizimiyle iç içe geçer. Bu modül kendi DOM'unu ve
// kendi stilini kurar (tasarım tokenları styles.css'ten okunur), app.js yalnız
// `open()` çağırır.
(function () {
  'use strict';

  var STYLE_ID = 'mcpapp-style';
  var state = { overlay: null, onKey: null, lastFocus: null };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // Stil bir kez enjekte edilir. styles.css'e kural EKLEMEK yerine burada
  // tutulur: yüzey tek dosyada kalsın, ölü seçici kapıları (deadcss) etkilenmesin.
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = ''
      + '.mcpapp-overlay{position:fixed;inset:0;z-index:var(--z-lightbox,900);display:flex;'
      + 'align-items:center;justify-content:center;background:color-mix(in oklab,var(--bg, #0e0e10) 72%,transparent);'
      + 'backdrop-filter:var(--blur, blur(8px));-webkit-backdrop-filter:var(--blur, blur(8px));}'
      + '.mcpapp-shell{display:flex;flex-direction:column;width:min(1080px,92vw);height:min(760px,86vh);'
      + 'background:var(--surface, none), var(--bg-2, #17171a);border:1px solid var(--border, #2a2a2e);'
      + 'border-radius:var(--r-4, 14px);box-shadow:var(--sh-3, var(--sh-2, 0 24px 64px rgba(0,0,0,.55)));'
      + 'overflow:hidden;transition:width .18s var(--ease, ease),height .18s var(--ease, ease);}'
      + '.mcpapp-shell.fullscreen{width:96vw;height:92vh;}'
      + '.mcpapp-shell.pip{position:fixed;right:24px;bottom:24px;width:min(420px,86vw);height:min(520px,70vh);}'
      + '.mcpapp-shell.noborder{border-color:transparent;}'
      + '.mcpapp-head{display:flex;align-items:center;gap:var(--sp-2, 8px);padding:var(--sp-2, 8px) var(--sp-3, 12px);'
      + 'border-bottom:1px solid var(--border, #2a2a2e);background:var(--bg-2, #17171a);flex:0 0 auto;}'
      + '.mcpapp-title{font-size:13px;font-weight:600;color:var(--text, #e8e8ea);'
      + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:40%;}'
      + '.mcpapp-uri{font-family:var(--mono, ui-monospace, monospace);font-size:11px;color:var(--muted, #9a9aa2);'
      + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
      + '.mcpapp-grow{flex:1 1 auto;}'
      + '.mcpapp-btn{appearance:none;border:1px solid var(--border-control, #33333a);'
      + 'background-color:var(--bg-3, #202024);background-image:var(--surface-2, none);color:var(--text, #e8e8ea);font:inherit;font-size:12px;'
      + 'padding:4px 10px;border-radius:var(--r-2, 8px);cursor:pointer;white-space:nowrap;}'
      + '.mcpapp-btn:hover{filter:brightness(1.22);}'
      + '.mcpapp-btn:focus-visible{outline:2px solid var(--ring, #6ea8fe);outline-offset:1px;}'
      + '.mcpapp-body{flex:1 1 auto;position:relative;background:var(--bg, #0e0e10);min-height:0;}'
      + '.mcpapp-frame{display:block;width:100%;height:100%;border:0;background:var(--bg, #0e0e10);}'
      + '.mcpapp-msg{display:flex;flex-direction:column;gap:var(--sp-2, 8px);align-items:flex-start;'
      + 'padding:var(--sp-4, 16px);color:var(--muted, #9a9aa2);font-size:13px;}'
      + '.mcpapp-msg.err{color:var(--danger-fg, #ff9b9b);}'
      + '.mcpapp-perm{display:flex;flex-wrap:wrap;gap:var(--sp-2, 8px);align-items:center;'
      + 'padding:var(--sp-2, 8px) var(--sp-3, 12px);border-bottom:1px solid var(--border, #2a2a2e);'
      + 'background:var(--warn-soft, rgba(255,196,0,.10));color:var(--text, #e8e8ea);font-size:12px;flex:0 0 auto;}'
      + '.mcpapp-perm label{display:inline-flex;align-items:center;gap:4px;cursor:pointer;}';
    var el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = css;
    document.head.appendChild(el);
  }

  function close() {
    if (!state.overlay) return;
    try { document.removeEventListener('keydown', state.onKey, true); } catch { /* yok */ }
    state.overlay.remove();
    state.overlay = null;
    state.onKey = null;
    if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
      try { state.lastFocus.focus(); } catch { /* yok */ }
    }
    state.lastFocus = null;
  }

  function shellHTML(server, uri, mode) {
    var cls = 'mcpapp-shell' + (mode === 'fullscreen' ? ' fullscreen' : mode === 'pip' ? ' pip' : '');
    return ''
      + '<div class="' + cls + '" role="dialog" aria-modal="true" aria-label="MCP uygulaması">'
      + '<div class="mcpapp-head">'
      + '<span class="mcpapp-title" title="' + esc(server) + '">' + esc(server || 'MCP') + '</span>'
      + '<span class="mcpapp-uri" title="' + esc(uri) + '">' + esc(uri) + '</span>'
      + '<span class="mcpapp-grow"></span>'
      + '<button type="button" class="mcpapp-btn" data-mcpapp-mode>' + (mode === 'fullscreen' ? 'Küçült' : 'Tam ekran') + '</button>'
      + '<button type="button" class="mcpapp-btn" data-mcpapp-close>Kapat</button>'
      + '</div>'
      + '<div class="mcpapp-perm" data-mcpapp-perm hidden></div>'
      + '<div class="mcpapp-body" data-mcpapp-body>'
      + '<div class="mcpapp-msg">yükleniyor…</div>'
      + '</div>'
      + '</div>';
  }

  // paintError — uygulama açılamadığında DÜRÜST sebep gösterilir; sessiz boş
  // çerçeve "yükleniyor" gibi görünüp kullanıcıyı yanıltırdı.
  function paintError(body, reason) {
    body.innerHTML = '<div class="mcpapp-msg err">Uygulama açılamadı: ' + esc(reason || 'bilinmeyen sebep') + '</div>';
  }

  function paintFrame(body, surface) {
    // srcdoc: harici istek yok, politika HTML'in içinde (ana süreç enjekte etti).
    var frame = document.createElement('iframe');
    frame.className = 'mcpapp-frame';
    // Sandbox ana süreçten gelir. Gelmezse EN KATI varsayılan uygulanır.
    frame.setAttribute('sandbox', String(surface.sandbox || 'allow-scripts'));
    if (surface.allow) frame.setAttribute('allow', String(surface.allow));
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('title', 'MCP uygulaması');
    frame.srcdoc = String(surface.html || '');
    body.innerHTML = '';
    body.appendChild(frame);
  }

  // permissionStrip — kaynak izin İSTİYORSA kullanıcıya sorulur. Onay
  // verilmedikçe iframe `allow` niteliği boş kalır (ana süreç de yazmaz).
  function permissionStrip(host, permissions, onGrant) {
    host.innerHTML = '<span>Bu uygulama izin istiyor:</span>';
    var boxes = [];
    permissions.forEach(function (p) {
      var label = document.createElement('label');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = p;
      boxes.push(cb);
      label.appendChild(cb);
      label.appendChild(document.createTextNode(' ' + p));
      host.appendChild(label);
    });
    var grant = document.createElement('button');
    grant.type = 'button';
    grant.className = 'mcpapp-btn';
    grant.textContent = 'Seçilenlere izin ver';
    grant.addEventListener('click', function () {
      var picked = boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; });
      host.hidden = true;
      onGrant(picked);
    });
    var deny = document.createElement('button');
    deny.type = 'button';
    deny.className = 'mcpapp-btn';
    deny.textContent = 'İzinsiz devam et';
    deny.addEventListener('click', function () {
      host.hidden = true;
      onGrant([]);
    });
    host.appendChild(grant);
    host.appendChild(deny);
    host.hidden = false;
  }

  // open — { server, uri, workspace, descriptor }
  function open(opts) {
    var o = opts || {};
    var server = String(o.server || '');
    var uri = String(o.uri || '');
    if (!server || !uri) return Promise.resolve(false);
    if (!window.remona || typeof window.remona.mcpApp !== 'function') return Promise.resolve(false);
    var workspace = String(o.workspace || '');

    ensureStyle();
    close();

    state.lastFocus = document.activeElement;
    var overlay = document.createElement('div');
    overlay.className = 'mcpapp-overlay';
    overlay.innerHTML = shellHTML(server, uri, 'inline');
    document.body.appendChild(overlay);
    state.overlay = overlay;

    var shell = overlay.querySelector('.mcpapp-shell');
    var body = overlay.querySelector('[data-mcpapp-body]');
    var permHost = overlay.querySelector('[data-mcpapp-perm]');
    var mode = 'inline';
    var approved = [];

    state.onKey = function (e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
      }
    };
    document.addEventListener('keydown', state.onKey, true);

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) { close(); return; }
      if (e.target.closest('[data-mcpapp-close]')) { close(); return; }
      var mb = e.target.closest('[data-mcpapp-mode]');
      if (mb) {
        mode = mode === 'fullscreen' ? 'inline' : 'fullscreen';
        shell.classList.toggle('fullscreen', mode === 'fullscreen');
        mb.textContent = mode === 'fullscreen' ? 'Küçült' : 'Tam ekran';
      }
    });

    function load() {
      body.innerHTML = '<div class="mcpapp-msg">yükleniyor…</div>';
      return window.remona.mcpApp(workspace, server, uri, { descriptor: o.descriptor, approvedPermissions: approved })
        .then(function (surface) {
          if (!state.overlay || !overlay.isConnected) return false;
          if (!surface || surface.ok !== true) {
            paintError(body, (surface && surface.reason) || 'kaynak okunamadı');
            return false;
          }
          if (surface.prefersBorder === false) shell.classList.add('noborder');
          paintFrame(body, surface);
          var perms = Array.isArray(surface.permissions) ? surface.permissions : [];
          if (perms.length && approved.length === 0) {
            permissionStrip(permHost, perms, function (picked) {
              approved = picked;
              load();
            });
          }
          return true;
        })
        .catch(function (e) {
          if (state.overlay) paintError(body, String((e && e.message) || e));
          return false;
        });
    }

    var closeBtn = overlay.querySelector('[data-mcpapp-close]');
    if (closeBtn) { try { closeBtn.focus(); } catch { /* yok */ } }
    return load();
  }

  window.RemonaMcpApp = { open: open, close: close, isOpen: function () { return !!state.overlay; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.RemonaMcpApp;
})();
