// reMona — sağ yan panel (dock): çalışma + tarayıcı + dosyalar + ajanlar + git
// sekmeleri.
//
// Dock, tarayıcı panelini, dosya önizlemesini ve ajan defterini TEK sağ
// kenarda sekmeli tutar (rail: #spTabs). Görünürlüğün TEK sahibi bu modüldür:
// browser.js panel açarken/kapatırken `enter('browser')`/`leave('browser')`
// çağırır, doğrudan `hidden` yazmaz. Paneller gizliyken de yaşar — webview'ler
// ve dosya sekmeleri arka planda korunur, yalnız ekran alanı değişir.
//
// KAPSAM (oturum sandbox'ı): dock durumu SOHBET başına yaşar. Kapsam kimliği
// sohbet kimliğidir (app.js browserScopeKey; alt ajanlar ana sohbetinkini
// taşır) ve tarayıcı + terminal ile AYNIdır: sohbet değişince app.js
// `setScope` çağırır, üç modül aynı anda o oturumun durumuna döner.
//
// GÖRÜNÜRLÜK BELLEKTE, İÇERİK DİSKTE (K4):
//   · dosya sekmesi YOLLARI sohbete yazılır (hooks.saveScope) → uygulama
//     yeniden açıldığında sekmeler geri gelir (içerik tembel okunur);
//   · "panel açık mı / hangisi önde" yalnız çalışma zamanı belleğindedir →
//     uygulama açılışta panelsiz başlar, başka sohbetin paneli miras alınmaz.
//
// API (browser.js + ide-check sözleşmesi):
//   enter(kind)        panel türünü aç + öne al
//                      ('workbench' | 'browser' | 'files' | 'agents' | 'git')
//   leave(kind)        panel türünü kapat; hiç panel kalmazsa dock gizlenir
//   isActive(kind)     panel türü gerçekten ekranda mı (görünür + aktif)
//   open()             dock'u boş durumla aç ("Panel sekmesi aç" kartları)
//   openFile(path)     dosyayı dosyalar panelinde sekme olarak açar (Promise)
//   refresh()          rail'i tazele (tarayıcı sekme başlığı/rozet değişti)
//   workspaceRoot()    aktif sohbetin çalışma alanı (göreli yolların kökü)
//   setScope(key)      görünen oturum değişti (app.js: sohbet seçimi)
//   dropScope(key)     oturum silindi (sohbet silindi): görünüm düşer
//   state()            teşhis/kontrol (tools/dockscope-check.mjs)
//
// "Çalışma" (workbench) sekmesinin İÇERİĞİ renderer/tree.js'tedir: bu modül
// yalnız türü, görünürlüğü ve kapsamı yönetir; veriyi tree.js ana süreçten
// okur. Kapsam değişimini tree.js'e buradan duyururuz (tek sahip kuralı).
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (id) => document.getElementById(id);
  // Simge üreticisi: icons.js global API'si. Eski `window.ICON` kontrolü hiç
  // tanımlanmadığı için dock'taki TÜM dinamik ikonlar (sekme, +, arama) boş
  // çiziliyordu; tek kaynak RemonaIcons.svg'dir.
  const icon = (name, size) => (window.RemonaIcons ? window.RemonaIcons.svg(name, size) : '');

  const WRAP_KEY = 'remona.spWrap';
  const MAX_FILES = 20;          // oturum başına dosya sekmesi tavanı (bellek)

  const EMPTY_FILES = 'Açık dosya yok. Araç kartlarındaki büyüteç ya da metin ekleri buraya sekme açar.';

  const views = new Map();       // kapsam kimliği (sohbet) -> görünüm
  let scope = 'default';
  let hooks = {};                // { loadScope(key), saveScope(key, patch) }
  const hydrating = new Set();   // içeriği diskten okunmakta olan yollar

  const KINDS = ['workbench', 'browser', 'files', 'agents', 'git'];
  KINDS.splice(3, 0, 'artifacts');
  const KIND_LABEL = { workbench: 'Çalışma', browser: 'Tarayıcı', files: 'Dosyalar', artifacts: 'Çıktılar', agents: 'Ajanlar', git: 'Git' };
  const KIND_TITLE = {
    workbench: 'Çalışma tezgâhı',
    browser: 'Tarayıcı paneli',
    files: 'Dosyalar paneli',
    artifacts: 'Çıktılar paneli',
    agents: 'Ajanlar paneli',
    git: 'Git paneli',
  };
  // Sekme simgeleri (metin etiketli sekmede simge kimlik taşır: hangi panel
  // olduğu bir bakışta görünür — bkz. DESIGN.md simge kuralı).
  const TAB_ICON = { workbench: 'folder', browser: 'globe', files: 'file', artifacts: 'artifact', agents: 'nodes', git: 'branch' };

  const CHUNK_LINES = 600;
  const LARGE_FILE_BYTES = 100 * 1024;
  const EMPTY_ARTIFACTS = 'Açık çıktı yok. Ajanın ürettiği planlar, raporlar ve etkileşimli bileşenler burada açılır.';

  function newView(key) {
    return {
      key,
      visible: false,        // dock ekranda mı (oturumluk; diske YAZILMAZ)
      open: { workbench: false, browser: false, files: false, artifacts: false, agents: false, git: false },
      active: null,          // öne alınmış panel türü; null → boş durum kartları
      files: [],             // { path, name, text|null, size, chunkLines, lineRange }
      activeFile: '',        // öne alınmış dosyanın tam yolu
      artifacts: [],         // { path, name, content, summary, userFacing, requestFeedback, isHtml, isSidecar }
      scratchFiles: [],      // { path, name, summary }
      activeArtifact: '',    // öne alınmış çıktının tam yolu
      scratchOpen: false,
      loaded: false,         // kalıcı panel durumu okundu mu (tembel)
      // reMona "Recently closed tabs": sekme kapanınca etiketi buraya düşer;
      // panel içi "Sekme ara" listesinden geri açılır. Yalnız oturum belleği.
      recentClosed: [],
      // Sekme sırası (reMona dnd-kit eşi): kullanıcı sekmeleri sürükleyip
      // sıralar; sıra oturum belleğinde tutulur, KINDS ölçüt değildir.
      order: KINDS.slice(),
    };
  }

  // view — kapsamın görünümü (tembel kurulur ve kalıcı durumdan doldurulur).
  function view(key) {
    const k = String(key || scope || 'default').trim() || 'default';
    let v = views.get(k);
    if (!v) { v = newView(k); views.set(k, v); loadInto(v); }
    return v;
  }

  function cur() { return view(scope); }

  // loadInto — sohbete yazılmış panel içeriği geri gelir (dosya YOLLARI).
  // İçerik (metin) burada okunmaz: panel öne alındığında tembel tazelenir.
  function loadInto(v) {
    if (v.loaded) return;
    v.loaded = true;
    let saved = null;
    try { saved = (hooks.loadScope && hooks.loadScope(v.key)) || null; } catch { saved = null; }
    const fs = (saved && saved.files) || null;
    if (fs && Array.isArray(fs.tabs)) {
      v.files = fs.tabs
        .map((p) => String(p || '').trim())
        .filter(Boolean)
        .slice(0, MAX_FILES)
        .map((p) => ({ path: p, name: p.split(/[\\/]/).pop() || p, text: null, size: 0, chunkLines: CHUNK_LINES, lineRange: '' }));
      v.activeFile = v.files.some((f) => f.path === fs.active)
        ? String(fs.active)
        : (v.files[0] ? v.files[0].path : '');
      if (v.files.length) { v.open.files = true; v.active = 'files'; }
    }
    const arts = (saved && saved.artifacts) || null;
    if (arts && Array.isArray(arts.tabs)) {
      v.artifacts = arts.tabs
        .filter((a) => a && a.path)
        .slice(0, MAX_FILES)
        .map((a) => ({
          path: String(a.path),
          name: String(a.name || String(a.path).split(/[\\/]/).pop() || a.path),
          content: typeof a.content === 'string' ? a.content : null,
          summary: String(a.summary || ''),
          userFacing: a.userFacing !== false,
          requestFeedback: !!a.requestFeedback,
          isHtml: /\.html?$/i.test(String(a.path)),
          isSidecar: !!a.isSidecar,
        }));
      v.activeArtifact = v.artifacts.some((a) => a.path === arts.active)
        ? String(arts.active)
        : (v.artifacts[0] ? v.artifacts[0].path : '');
      if (v.artifacts.length) { v.open.artifacts = true; if (!v.active) v.active = 'artifacts'; }
    }
  }

  function savePanel() {
    if (!hooks.saveScope) return;
    const v = cur();
    try {
      hooks.saveScope(v.key, {
        files: { tabs: v.files.map((f) => f.path), active: v.activeFile || '' },
        artifacts: {
          tabs: v.artifacts.map((a) => ({
            path: a.path,
            name: a.name,
            summary: a.summary,
            userFacing: a.userFacing,
            requestFeedback: a.requestFeedback,
            isSidecar: a.isSidecar,
          })),
          active: v.activeArtifact || '',
        },
      });
    } catch { /* kayıt başarısız: oturum bellekte yaşamaya devam eder */ }
  }

  // ── görünürlük (oturum başına) ─────────────────────────────────────────

  function applyVisible(v) {
    const d = el('sideDock');
    const s = el('browserSplit');
    if (d) d.hidden = !v.visible;
    if (s) s.hidden = !v.visible;
    render();
    if (v.visible && isActive('browser')) syncBrowserPane();
    if (v.visible && isActive('workbench')) syncWorkbench();
  }

  function show() {
    const v = cur();
    v.visible = true;
    applyVisible(v);
  }

  function hide() {
    const v = cur();
    v.visible = false;
    applyVisible(v);
  }

  // ── panel türü yaşam döngüsü ───────────────────────────────────────────

  function enter(kind) {
    if (!KINDS.includes(kind)) return;
    const v = cur();
    v.open[kind] = true;
    v.active = kind;
    show();
    if (kind === 'browser' && window.RemonaBrowser
      && typeof window.RemonaBrowser.isOpen === 'function' && !window.RemonaBrowser.isOpen()) {
      try { window.RemonaBrowser.open(); } catch { /* panel kurulamadı */ }
    }
    if (kind === 'agents' && window.RemonaAgents) window.RemonaAgents.onEnter();
    if (kind === 'git' && window.RemonaGit) window.RemonaGit.onEnter();
    if (kind === 'workbench') syncWorkbench();
    if (kind === 'files') hydrateActive();
    if (kind === 'artifacts') renderArtifacts();
  }

  // syncWorkbench — "Çalışma" sekmesinin İÇERİĞİNİ tazele. Sahiplik: bu
  // modül yalnız çağrıyı yapar; çizim ve veri okuma renderer/tree.js'tedir.
  function syncWorkbench() {
    if (!window.RemonaTree || typeof window.RemonaTree.onEnter !== 'function') return;
    try { window.RemonaTree.onEnter(); } catch { /* panel henüz hazır değil */ }
  }

  function syncBrowserPane() {
    if (isActive('browser') && window.RemonaBrowser && typeof window.RemonaBrowser.refreshPane === 'function') {
      try { window.RemonaBrowser.refreshPane(); } catch { /* panel henüz hazır değil */ }
    }
  }

  function leave(kind) {
    if (!KINDS.includes(kind)) return;
    const v = cur();
    v.open[kind] = false;
    if (kind === 'agents' && window.RemonaAgents) window.RemonaAgents.onLeave();
    if (kind === 'git' && window.RemonaGit) window.RemonaGit.onLeave();
    if (kind === 'workbench' && window.RemonaTree && typeof window.RemonaTree.onLeave === 'function') {
      try { window.RemonaTree.onLeave(); } catch { /* içerik bellekte kalır */ }
    }
    if (v.active === kind) {
      v.active = KINDS.find((k) => k !== kind && v.open[k]) || null;
    }
    if (!v.active) hide();
    else render();
    if (kind === 'files' || kind === 'artifacts') savePanel();
  }

  function isActive(kind) {
    const v = cur();
    return v.visible && v.open[kind] === true && v.active === kind;
  }

  // ── rail (#spTabs) ─────────────────────────────────────────────────────

  // browserLabel — AKTİF SAYFANIN kimliği (başlık, yoksa host).
  // Rail'de DEĞİL, "sekme ara" listesinde ve son kapatılanlar kaydında kullanılır:
  // rail artık panel TÜRÜNÜ taşır (bkz. entries), sayfa kimliği sayfa şeridinde
  // (#bpTabs) yaşar. İki katman aynı metni yazınca aynı sekme iki kez çizilmiş
  // gibi okunuyordu.
  function browserLabel() {
    const zb = window.RemonaBrowser;
    if (!zb || typeof zb.tabs !== 'function') return 'Tarayıcı';
    const tabs = zb.tabs() || [];
    const curTab = tabs.find((t) => t.active) || tabs[0];
    if (!curTab) return 'Tarayıcı';
    const title = String(curTab.title || '').trim();
    if (title) return title;
    try { return new URL(curTab.url || '').host || 'Tarayıcı'; } catch { return 'Tarayıcı'; }
  }

  // Panel türü → içeriğini taşıyan element kimliği (aria-controls).
  const PANE_ID = {
    workbench: 'workbenchPane',
    browser: 'browserPanel',
    files: 'filePane',
    artifacts: 'artifactsPane',
    agents: 'agentsPane',
    git: 'gitPane',
  };

  // Sekme = odaklanabilir role="tab" düğmesi; kapatma AYRI bir düğmedir.
  // Kapat düğmesi sekmenin İÇİNE konmaz: iç içe düğme geçersiz işaretlemedir ve
  // role="tab" içindeki odaklanabilir öğe ekran okuyucuda okunmaz. Ayrı düğme
  // 24×24 hedefle sekmenin sağ üstüne oturur (WCAG 2.5.8), tabindex="-1" ile
  // sekme sırasına girmez: şerit tek durakta gezinilir, kapatma Delete'tir.
  // spTabHTML — 1. DÜZEY sekme: HANGİ panel açık. Kimliği türdür (ikon + tür
  // adı), içeriği değil. İçerik kimliği (sayfa başlığı, dosya adı) panelin
  // KENDİ şeridinde yaşar; iki düzey aynı metni taşırsa hiyerarşi okunmaz.
  function spTabHTML(kind, label, count, minCount, focusable) {
    const on = isActive(kind);
    const badge = count >= (minCount || 2) ? `<span class="sp-tab-count">${count}</span>` : '';
    const title = KIND_TITLE[kind] || label;
    const ico = icon(TAB_ICON[kind] || 'file', 13);
    return `<span class="sp-tab-wrap${on ? ' on' : ''}" draggable="true" data-sp-wrap="${kind}">
      <button class="sp-tab${on ? ' on' : ''}" data-sp-kind="${kind}" role="tab" type="button"
              aria-selected="${on ? 'true' : 'false'}" aria-controls="${PANE_ID[kind] || ''}"
              tabindex="${focusable ? '0' : '-1'}" title="${esc(title)}">
        ${ico}
        <span class="sp-tab-label">${esc(label)}</span>
        ${badge}
      </button>
      <button class="sp-tab-x" data-sp-x="${kind}" type="button" tabindex="-1"
              aria-label="${esc(title + 'nı kapat')}" title="${esc(title + 'nı kapat')}">${icon('x', 11)}</button>
    </span>`;
  }

  function artifactsLabel() {
    const v = cur();
    const a = v.artifacts.find((x) => x.path === v.activeArtifact) || v.artifacts[0];
    return a ? a.name : 'Çıktılar';
  }

  // entries — rail'in TEK üreticisi: [kind, label, count, minCount].
  // Etiket PANEL TÜRÜDÜR (Tarayıcı · Dosyalar · …): rail "hangi panel" sorusunu
  // yanıtlar, "hangi sayfa/dosya" sorusunu panelin kendi şeridi yanıtlar.
  // Tarayıcı rozeti sayfa sayısını verir: panel arkada olsa da kaç sayfa açık
  // olduğu görünür (reMona tab strip sayaç rozeti karşılığı).
  function entries() {
    const v = cur();
    const zb = window.RemonaBrowser;
    const tabCount = zb && typeof zb.tabs === 'function' ? (zb.tabs() || []).length : 0;
    const liveAgents = window.RemonaAgents && typeof window.RemonaAgents.liveCount === 'function' ? window.RemonaAgents.liveCount() : 0;
    const list = [];
    if (v.open.workbench) {
      const n = window.RemonaTree && typeof window.RemonaTree.badge === 'function' ? window.RemonaTree.badge() : 0;
      list.push(['workbench', KIND_LABEL.workbench, n, 1]);
    }
    if (v.open.browser) list.push(['browser', KIND_LABEL.browser, tabCount, 2]);
    if (v.open.files) list.push(['files', KIND_LABEL.files, v.files.length, 2]);
    if (v.open.artifacts) list.push(['artifacts', KIND_LABEL.artifacts, v.artifacts.length, 1]);
    if (v.open.agents) list.push(['agents', KIND_LABEL.agents, liveAgents, 2]);
    if (v.open.git) {
      const n = window.RemonaGit && typeof window.RemonaGit.badge === 'function' ? window.RemonaGit.badge() : 0;
      list.push(['git', KIND_LABEL.git, n, 1]);
    }
    // Kullanıcı sırası: bilinmeyen tür (ileri sürüm) sona düşer.
    const order = Array.isArray(v.order) && v.order.length ? v.order : KINDS;
    return list.sort((a, b) => {
      const ia = order.indexOf(a[0]);
      const ib = order.indexOf(b[0]);
      return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    });
  }

  function render() {
    const tabsBox = el('spTabs');
    const empty = el('spEmpty');
    const workbenchPane = el('workbenchPane');
    const browser = el('browserPanel');
    const files = el('filePane');
    const artifactsPane = el('artifactsPane');
    const agentsPane = el('agentsPane');
    const gitPane = el('gitPane');
    if (!tabsBox) return;
    const v = cur();
    const list = entries();
    // Sayfa şeridi (#bpTabRow) YALNIZ tarayıcı paneli görünürken zaten ekranda:
    // panel `hidden` iken şerit de gizlidir. Bu yüzden ayrıca gizleme yok —
    // tek sayfada da görünür (sayfa kimliği + kapat + yeni sayfa oradan yönetilir;
    // ikinci sekme açılınca satır belirip kaymaz).
    // Roving tabindex: şerit TEK duraktır. Öndeki sekme 0, diğerleri -1;
    // önde sekme yoksa (boş durum) ilk sekme durağı taşır.
    const stop = v.active && list.some((e) => e[0] === v.active) ? v.active : (list[0] ? list[0][0] : '');
    tabsBox.innerHTML = list
      .map(([k, label, count, min]) => spTabHTML(k, label, count, min, k === stop))
      .join('');
    // Şerit taştıysa kenar solmaları (reMona tab strip ile aynı davranış).
    syncTabFades(tabsBox);
    const maxBtn = el('spMax');
    if (maxBtn) {
      const on = document.body.classList.contains('side-dock-max');
      maxBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      maxBtn.title = on ? 'Paneli geri al' : 'Paneli genişlet';
      maxBtn.setAttribute('aria-label', on ? 'Paneli geri al' : 'Paneli genişlet');
      maxBtn.innerHTML = icon(on ? 'panel' : 'body', 14);
    }
    const overviewBtn = el('spOverview');
    if (overviewBtn) overviewBtn.setAttribute('aria-expanded', el('spOverviewPop') && !el('spOverviewPop').hidden ? 'true' : 'false');

    const browserOn = isActive('browser');
    const filesOn = isActive('files');
    const artifactsOn = isActive('artifacts');
    const agentsOn = isActive('agents');
    const gitOn = isActive('git');
    const workbenchOn = isActive('workbench');
    if (workbenchPane) workbenchPane.hidden = !workbenchOn;
    if (browser) browser.hidden = !browserOn;
    if (files) files.hidden = !filesOn;
    if (artifactsPane) artifactsPane.hidden = !artifactsOn;
    if (agentsPane) agentsPane.hidden = !agentsOn;
    if (gitPane) gitPane.hidden = !gitOn;
    const wasEmptyHidden = empty ? empty.hidden : true;
    if (empty) {
      empty.hidden = !(v.visible && !v.active);
      if (wasEmptyHidden && !empty.hidden && window.RemonaMotion) {
        window.RemonaMotion.replay(empty, 'anim-in', 340);
      }
    }

    const menu = el('spMenu');
    if (menu && !menu.hidden) closeMenu();
  }

  function filesLabel() {
    const v = cur();
    const f = v.files.find((x) => x.path === v.activeFile) || v.files[0];
    return f ? f.name : 'Dosyalar';
  }

  function refresh() {
    if (cur().visible) {
      render();
      const pop = el('spOverviewPop');
      if (pop && !pop.hidden) renderOverview();
    }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function closeMenu() {
    const menu = el('spMenu');
    const add = el('spAdd');
    if (menu) menu.hidden = true;
    if (add) add.setAttribute('aria-expanded', 'false');
  }

  // ── reMona tab strip yardımcıları ───────────────────────────────────────
  //
  // · kenar solmaları: şerit taşınca ilk/son sekme yarım görünmesin
  // · sağ tık menüsü: kapat · diğerlerini kapat · tümünü kapat
  // · sekme ara: açık sekmeler + son kapatılanlar (reMona "Tab overview")
  // · genişlet/geri al: panel geçici olarak genişler, ölçü korunur

  function syncTabFades(box) {
    if (!box) return;
    const max = box.scrollWidth - box.clientWidth;
    box.classList.toggle('fade-left', box.scrollLeft > 2);
    box.classList.toggle('fade-right', max > 2 && box.scrollLeft < max - 2);
  }

  let tabMenuKind = '';
  let maxPrev = '';

  function labelFor(kind) {
    if (kind === 'browser') return browserLabel();
    if (kind === 'files') return filesLabel();
    if (kind === 'artifacts') return artifactsLabel();
    return KIND_LABEL[kind] || kind;
  }

  function recordClosed(kind, label) {
    const v = cur();
    v.recentClosed = v.recentClosed.filter((x) => x.kind !== kind);
    v.recentClosed.unshift({ kind, label: String(label || labelFor(kind)), at: Date.now() });
    if (v.recentClosed.length > 8) v.recentClosed.length = 8;
  }

  function closeKind(kind, record) {
    if (!KINDS.includes(kind)) return;
    if (record !== false) recordClosed(kind, labelFor(kind));
    if (kind === 'browser') {
      if (window.RemonaBrowser) window.RemonaBrowser.close();
      else leave('browser');
    } else {
      leave(kind);
    }
  }

  function closeOthers(keep) {
    const snapshot = entries().map((e) => e[0]).filter((k) => k !== keep);
    for (const k of snapshot) closeKind(k, false);
    if (KINDS.includes(keep) && cur().open[keep]) enter(keep);
  }

  function closeAll() {
    const snapshot = entries().map((e) => e[0]);
    for (const k of snapshot) closeKind(k, false);
  }

  // reorderKind — sürükle-bırak sırası (reMona tab strip dnd-kit eşi).
  // Sıra SOHBET görünümünde tutulur; panel yeniden açıldığında korunur.
  function reorderKind(kind, target, after) {
    if (!kind || !target || kind === target) return;
    const v = cur();
    const order = (Array.isArray(v.order) && v.order.length ? v.order.slice() : KINDS.slice());
    const i = order.indexOf(kind);
    if (i >= 0) order.splice(i, 1);
    let j = order.indexOf(target);
    if (j < 0) j = order.length;
    else if (after) j += 1;
    order.splice(j, 0, kind);
    v.order = order;
    render();
  }

  function openTabMenu(kind, x, y) {
    const menu = el('spTabMenu');
    if (!menu) return;
    tabMenuKind = kind;
    menu.hidden = false;
    // Görünür olduktan sonra ölçülür: menü ekranın sağından/altından taşmaz.
    const w = menu.offsetWidth || 184;
    const h = menu.offsetHeight || 120;
    menu.style.left = Math.max(8, Math.min(Math.round(x), window.innerWidth - w - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(Math.round(y), window.innerHeight - h - 8)) + 'px';
    const first = menu.querySelector('[role="menuitem"]');
    if (first) first.focus();
  }

  function closeTabMenu() {
    const menu = el('spTabMenu');
    if (menu && !menu.hidden) menu.hidden = true;
    tabMenuKind = '';
  }

  function toggleOverview(force) {
    const pop = el('spOverviewPop');
    const btn = el('spOverview');
    if (!pop) return;
    const open = force === undefined ? pop.hidden : !!force;
    pop.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      const inp = el('spOverviewSearch');
      if (inp) { inp.value = ''; }
      renderOverview();
      if (inp) inp.focus();
    }
  }

  function renderOverview() {
    const list = el('spOverviewList');
    const recent = el('spOverviewRecent');
    const recentWrap = el('spOverviewRecentWrap');
    if (!list) return;
    const q = String((el('spOverviewSearch') || {}).value || '').trim().toLowerCase();
    const match = (s) => !q || String(s || '').toLowerCase().includes(q);
    const rows = entries().filter(([, label]) => match(label));
    list.innerHTML = rows.length
      ? rows.map(([kind, label]) => `<button type="button" class="sp-ov-row" data-sp-ov-kind="${esc(kind)}" role="menuitem">
          <span class="sp-ov-ico">${icon(TAB_ICON[kind] || 'file', 14)}</span>
          <span class="sp-ov-name">${esc(label)}</span>
          <span class="sp-ov-type">${esc(KIND_LABEL[kind] || '')}</span>
        </button>`).join('')
      : '<div class="sp-ov-empty">Sekme bulunamadı.</div>';
    const v = cur();
    const closed = v.recentClosed.filter((x) => match(x.label));
    if (recentWrap) recentWrap.hidden = closed.length === 0;
    if (recent) {
      recent.innerHTML = closed.map((x) => `<button type="button" class="sp-ov-row" data-sp-ov-recent="${esc(x.kind)}" role="menuitem">
          <span class="sp-ov-ico">${icon('clock', 13)}</span>
          <span class="sp-ov-name">${esc(x.label)}</span>
          <span class="sp-ov-type">${esc(KIND_LABEL[x.kind] || '')}</span>
        </button>`).join('');
    }
  }

  function reopenRecent(kind) {
    const v = cur();
    v.recentClosed = v.recentClosed.filter((x) => x.kind !== kind);
    if (KINDS.includes(kind)) enter(kind);
    renderOverview();
  }

  function toggleMax() {
    const dock = el('sideDock');
    if (!dock) return;
    const on = !document.body.classList.contains('side-dock-max');
    document.body.classList.toggle('side-dock-max', on);
    if (on) {
      maxPrev = dock.style.flexBasis || '';
      const w = Math.max(420, Math.min(Math.round(window.innerWidth * 0.62), window.innerWidth - 360));
      dock.style.flexBasis = w + 'px';
    } else {
      dock.style.flexBasis = maxPrev;
      maxPrev = '';
    }
    render();
    if (isActive('browser')) syncBrowserPane();
  }

  // ── Generative UI (<agent-embed>) sarmalayıcı ─────────────────────────

  function buildWidgetSrcdoc(rawHtml, srcKey) {
    const rootStyle = getComputedStyle(document.documentElement);
    const vars = [
      '--bg', '--bg-2', '--bg-3', '--bg-4',
      '--text', '--muted', '--dim',
      '--border', '--border-2', '--hairline',
      '--accent', '--accent-fg', '--accent-soft',
      '--ok', '--warn', '--danger', '--danger-fg',
      '--sans', '--mono', '--r-1', '--r-2', '--r-3',
    ]
      .map((k) => `${k}:${rootStyle.getPropertyValue(k) || ''};`)
      .join('') + '--bg-elev:var(--bg-2);--bg-soft:var(--bg-3);--font:var(--sans);';
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    // Gömülü (iframe) HTML'e eklenen shim: tema değişkenleri + üst pencereyle
    // postMessage köprüsü (embed-prompt / embed-height). Adı köprü kalıntısı
    // sanılmasın diye shim'dir.
    const embedShim = `<style>:root{color-scheme:${isLight ? 'light' : 'dark'};${vars}}body{margin:0;padding:12px;font-family:var(--sans,system-ui,sans-serif);color:var(--text,#ececec);background:transparent;}</style>` +
      `<script>(function(){` +
      `window.sendPrompt=function(text){parent.postMessage({type:'remona:embed-prompt',text:String(text||'')},'*');};` +
      `function postH(){var h=Math.min(500,Math.max(120,document.documentElement.scrollHeight||200));parent.postMessage({type:'remona:embed-height',src:${JSON.stringify(String(srcKey || ''))},height:h},'*');}` +
      `window.addEventListener('load',postH);if(typeof ResizeObserver==='function'){new ResizeObserver(postH).observe(document.documentElement);}` +
      `})();<\/script>`;
    const str = String(rawHtml || '');
    if (/<head[^>]*>/i.test(str)) return str.replace(/<head[^>]*>/i, (m) => m + embedShim);
    return `<!doctype html><html><head><meta charset="utf-8">${embedShim}</head><body>${str}</body></html>`;
  }

  function hydrateEmbeds(root = document) {
    const frames = root.querySelectorAll('iframe.agent-embed-frame[data-embed-src]:not([data-hydrated])');
    frames.forEach((frame) => {
      const src = frame.getAttribute('data-embed-src') || '';
      if (!src) return;
      frame.setAttribute('data-hydrated', '1');
      const v = cur();
      const art = v.artifacts.find((a) => a.path === src || a.name === src);
      if (art && typeof art.content === 'string') {
        frame.srcdoc = buildWidgetSrcdoc(art.content, src);
        return;
      }
      const api = window.remona;
      if (api && typeof api.fileRead === 'function') {
        api.fileRead(src).then((r) => {
          if (r && r.ok) frame.srcdoc = buildWidgetSrcdoc(r.text || '', src);
        }).catch(() => {});
      }
    });
  }

  // ── çıktılar (artifacts + sidecar) paneli ──────────────────────────────

  function activeArtifact() {
    const v = cur();
    return v.artifacts.find((x) => x.path === v.activeArtifact) || null;
  }

  function hydrateArtifact(a) {
    if (!a || a.content !== null || a.isSidecar) return;
    if (hydrating.has('art:' + a.path)) return;
    const api = window.remona;
    if (!api || typeof api.fileRead !== 'function') { a.content = ''; return; }
    hydrating.add('art:' + a.path);
    api.fileRead(a.path).then((r) => {
      a.content = (r && r.ok) ? String(r.text || '') : '';
    }).catch(() => { a.content = ''; }).finally(() => {
      hydrating.delete('art:' + a.path);
      if (isActive('artifacts') && cur().activeArtifact === a.path) renderArtifacts();
    });
  }

  function renderArtifacts() {
    const tabsBox = el('artTabs');
    const body = el('artBody');
    const info = el('artInfo');
    const fbBar = el('artFeedbackBar');
    const scratchBtn = el('artScratchToggle');
    const scratchList = el('artScratchList');
    if (!tabsBox || !body) return;
    const v = cur();

    v.artifacts.forEach(hydrateArtifact);
    tabsBox.innerHTML = v.artifacts.map((a) => {
      const on = a.path === v.activeArtifact ? ' active' : '';
      return `<button class="fp-tab${on}" data-art-tab="${esc(a.path)}" type="button" title="${esc(a.summary || a.path)}">
        ${icon(a.isSidecar ? 'panel' : 'artifact', 12)}<span class="fp-tab-label">${esc(a.name)}</span>
        <span class="fp-tab-x" data-art-x="${esc(a.path)}" title="Sekmeyi kapat">${icon('x', 10)}</span>
      </button>`;
    }).join('');

    if (scratchBtn) {
      const scCount = v.scratchFiles.length;
      scratchBtn.hidden = scCount === 0;
      scratchBtn.textContent = `Geçici dosyalar (${scCount})`;
    }
    if (scratchList) {
      scratchList.hidden = !(v.scratchOpen && v.scratchFiles.length > 0);
      if (!scratchList.hidden) {
        scratchList.innerHTML = v.scratchFiles.map((sf) =>
          `<button type="button" class="art-scratch-item" data-open-file="${esc(sf.path)}">${icon('file', 12)}<span>${esc(sf.name)}</span></button>`
        ).join('');
      }
    }

    const a = activeArtifact();
    if (fbBar) fbBar.hidden = !(a && a.requestFeedback);

    if (!a) {
      body.innerHTML = `<div class="fp-empty">${esc(EMPTY_ARTIFACTS)}</div>`;
    } else if (a.content === null) {
      body.innerHTML = '<div class="fp-empty">Çıktı okunuyor…</div>';
    } else if (a.isHtml || a.isSidecar) {
      body.innerHTML = `<iframe class="agent-embed-frame full" sandbox="allow-scripts" title="${esc(a.name)}"></iframe>`;
      const iframe = body.querySelector('iframe');
      if (iframe) iframe.srcdoc = buildWidgetSrcdoc(a.content, a.path);
    } else {
      const mdHtml = window.RemonaMarkdown && typeof window.RemonaMarkdown.render === 'function'
        ? window.RemonaMarkdown.render(a.content)
        : `<pre class="file-view">${esc(a.content)}</pre>`;
      body.innerHTML = `<div class="art-md msg-body">${mdHtml}</div>`;
      hydrateEmbeds(body);
    }

    if (info) {
      info.textContent = a ? `${a.name}${a.summary ? ' — ' + a.summary : ''}` : '';
    }
    for (const id of ['artPdf', 'artCopy']) {
      const b = el(id);
      if (b) b.disabled = !a || a.content === null;
    }
  }

  function openArtifact(spec = {}) {
    const rawPath = String(spec.path || spec.name || '').trim();
    if (!rawPath) return { ok: false, error: 'yol yok' };
    const name = String(spec.name || rawPath.split(/[\\/]/).pop() || rawPath);
    const isScratch = spec.userFacing === false || /[\\/]scratch[\\/]/i.test(rawPath);
    const v = cur();
    if (isScratch) {
      if (!v.scratchFiles.some((x) => x.path === rawPath)) {
        v.scratchFiles.push({ path: rawPath, name, summary: String(spec.summary || '') });
      }
      if (isActive('artifacts')) renderArtifacts();
      return { ok: true, scratch: true, scope: v.key };
    }
    let a = v.artifacts.find((x) => x.path === rawPath);
    const isHtml = Boolean(spec.isHtml || /\.html?$/i.test(rawPath));
    if (!a) {
      a = {
        path: rawPath,
        name,
        content: typeof spec.content === 'string' ? spec.content : null,
        summary: String(spec.summary || ''),
        userFacing: spec.userFacing !== false,
        requestFeedback: Boolean(spec.requestFeedback),
        isHtml,
        isSidecar: Boolean(spec.isSidecar),
      };
      v.artifacts.push(a);
    } else {
      if (typeof spec.content === 'string') a.content = spec.content;
      if (spec.summary !== undefined) a.summary = String(spec.summary || '');
      if (spec.requestFeedback !== undefined) a.requestFeedback = Boolean(spec.requestFeedback);
      a.isHtml = isHtml;
    }
    v.activeArtifact = a.path;
    enter('artifacts');
    renderArtifacts();
    savePanel();
    return { ok: true, scope: v.key };
  }

  function openSidecar(target, opts = {}) {
    const id = String(target || '').replace(/^sidecar:\/\//i, '').trim();
    if (!id) return { ok: false, error: 'sidecar hedefi yok' };
    const title = String(opts.title || id.split('/').pop() || id);
    const html = opts.html || `<div style="padding:14px"><h3>${esc(title)}</h3><p style="opacity:.75">Yan panel eklentisi etkin: <code>${esc(id)}</code></p><button onclick="sendPrompt('Yan panel eklentisi (${esc(id)}) durumunu kontrol et')">Ajanla Etkileşime Geç</button></div>`;
    return openArtifact({
      path: 'sidecar://' + id,
      name: title,
      content: html,
      summary: 'UI Eklenti Paneli (' + id + ')',
      userFacing: true,
      isHtml: true,
      isSidecar: true,
    });
  }

  function closeArtifactTab(p) {
    const v = cur();
    const i = v.artifacts.findIndex((x) => x.path === p);
    if (i < 0) return;
    v.artifacts.splice(i, 1);
    if (v.activeArtifact === p) {
      const next = v.artifacts[i] || v.artifacts[i - 1];
      v.activeArtifact = next ? next.path : '';
    }
    if (!v.artifacts.length) leave('artifacts');
    else renderArtifacts();
    savePanel();
  }

  // ── dosyalar paneli (100 KB+ sanallaştırılmış dilimli görünüm dahil) ─────

  function activeFile() {
    const v = cur();
    return v.files.find((x) => x.path === v.activeFile) || null;
  }

  function hydrate(f) {
    if (!f || f.text !== null) return;
    if (hydrating.has(f.path)) return;
    const api = window.remona;
    if (!api || typeof api.fileRead !== 'function') { f.text = ''; return; }
    hydrating.add(f.path);
    api.fileRead(f.path).then((r) => {
      f.text = (r && r.ok) ? String(r.text || '') : '';
      f.size = (r && r.size) || f.size;
    }).catch(() => { f.text = ''; }).finally(() => {
      hydrating.delete(f.path);
      if (isActive('files') && cur().activeFile === f.path) renderFiles();
    });
  }

  function hydrateActive() { hydrate(activeFile()); }

  function renderFiles() {
    const tabsBox = el('fpTabs');
    const body = el('fpBody');
    const info = el('fpInfo');
    if (!tabsBox || !body) return;
    const v = cur();

    v.files.forEach(hydrate);
    tabsBox.innerHTML = v.files.map((f) => {
      const on = f.path === v.activeFile ? ' active' : '';
      return `<button class="fp-tab${on}" data-fp-tab="${esc(f.path)}" type="button" title="${esc(f.path)}">
        ${icon('file', 12)}<span class="fp-tab-label">${esc(f.name)}</span>
        <span class="fp-tab-x" data-fp-x="${esc(f.path)}" title="Sekmeyi kapat">${icon('x', 10)}</span>
      </button>`;
    }).join('');

    const f = activeFile();
    const text = f && f.text !== null ? String(f.text) : null;
    if (!f) {
      body.innerHTML = `<div class="fp-empty">${esc(EMPTY_FILES)}</div>`;
    } else if (text === null) {
      body.innerHTML = '<div class="fp-empty">Dosya okunuyor…</div>';
    } else {
      const allLines = text.split('\n');
      const isLarge = text.length > LARGE_FILE_BYTES || allLines.length > CHUNK_LINES * 2;
      const limit = isLarge ? (f.chunkLines || CHUNK_LINES) : allLines.length;
      const sliceText = isLarge && limit < allLines.length
        ? allLines.slice(0, limit).join('\n')
        : text;
      const moreHtml = isLarge && limit < allLines.length
        ? `<div class="fp-chunk-bar"><span class="dim">${limit} / ${allLines.length} satır gösteriliyor (büyük dosya koruması)</span>` +
          `<button type="button" class="btn-ghost bp-mini" data-fp-more="${esc(f.path)}">+${CHUNK_LINES} satır daha yükle</button></div>`
        : '';
      body.innerHTML = `<pre class="file-view">${esc(sliceText)}</pre>${moreHtml}`;
    }

    if (info) {
      info.textContent = f
        ? (text === null
          ? f.path
          : `${f.path}${f.lineRange ? ' (L' + f.lineRange + ')' : ''} · ${text.split('\n').length} satır · ${f.size ? Math.max(1, Math.round(f.size / 1024)) + ' KB' : ''}`)
        : '';
    }

    const has = !!f && text !== null;
    for (const id of ['fpCopy', 'fpExternal']) {
      const b = el(id);
      if (b) b.disabled = !has;
    }
  }

  async function openFile(p, opts = {}) {
    const raw = String(p || '').trim();
    if (!raw) return { ok: false, error: 'yol yok' };
    const hashIdx = raw.indexOf('#');
    const cleanPath = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
    const lineRange = String(opts.line || (hashIdx >= 0 ? raw.slice(hashIdx + 1).replace(/^L/i, '') : '') || '');
    const api = window.remona;
    // Göreli yol çalışma alanına göre çözülür: file:read göreli yolu ana
    // sürecin cwd'sine göre çözer ve cwd çalışma alanı DEĞİLDİR.
    const target = typeof hooks.resolvePath === 'function' ? hooks.resolvePath(cleanPath) : cleanPath;
    if (!api || typeof api.fileRead !== 'function') return { ok: false, error: 'file:read yok' };
    let r;
    try { r = await api.fileRead(target); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'okunamadı' };
    const v = cur();
    let f = v.files.find((x) => x.path === r.path);
    const startLine = parseInt(lineRange, 10) || 0;
    const neededChunk = startLine > CHUNK_LINES ? Math.ceil(startLine / CHUNK_LINES) * CHUNK_LINES : CHUNK_LINES;
    if (!f) {
      f = {
        path: r.path,
        name: r.name || r.path.split(/[\\/]/).pop(),
        text: String(r.text || ''),
        size: r.size || 0,
        chunkLines: neededChunk,
        lineRange,
      };
      v.files.push(f);
      if (v.files.length > MAX_FILES) {
        const dropped = v.files.splice(0, v.files.length - MAX_FILES);
        if (dropped.some((x) => x.path === v.activeFile) && v.files[0]) v.activeFile = v.files[0].path;
      }
    } else {
      f.text = String(r.text || '');
      f.size = r.size || f.size;
      f.lineRange = lineRange;
      if (neededChunk > (f.chunkLines || CHUNK_LINES)) f.chunkLines = neededChunk;
    }
    v.activeFile = f.path;
    enter('files');
    renderFiles();
    savePanel();
    return { ok: true, scope: v.key, lineRange };
  }

  function closeFileTab(path) {
    const v = cur();
    const i = v.files.findIndex((x) => x.path === path);
    if (i < 0) return;
    v.files.splice(i, 1);
    if (v.activeFile === path) {
      const next = v.files[i] || v.files[i - 1];
      v.activeFile = next ? next.path : '';
    }
    if (!v.files.length) leave('files');
    else renderFiles();
    savePanel();
  }

  // ── kapsam ─────────────────────────────────────────────────────────────

  function setScope(key) {
    const next = String(key || '').trim() || 'default';
    scope = next;
    const v = view(next);
    // "Çalışma" içeriği de kapsam başına yaşar: kök (aktif sohbetin çalışma
    // alanı) ve açılmış dizinler hedef oturumunkidir. Görünürlük sahipliği
    // değişmez; yalnız içerik modülüne kapsam DUYURULUR.
    if (window.RemonaTree && typeof window.RemonaTree.setScope === 'function') {
      try { window.RemonaTree.setScope(v.key); } catch { /* içerik kapsamı kurulamadı */ }
    }
    applyVisible(v);
    return { ok: true, scope: v.key, visible: v.visible, open: { ...v.open }, active: v.active };
  }

  function dropScope(key) {
    const k = String(key || '').trim();
    if (!k) return { ok: true, dropped: false };
    const had = views.delete(k);
    if (window.RemonaTree && typeof window.RemonaTree.dropScope === 'function') {
      try { window.RemonaTree.dropScope(k); } catch { /* içerik kapsamı zaten düşer */ }
    }
    if (scope === k) {
      scope = 'default';
      const v = view(scope);
      v.visible = false;
      applyVisible(v);
    }
    return { ok: true, dropped: had };
  }

  function scopeKey() { return scope; }

  // workspaceRoot — aktif sohbetin çalışma alanı kökü (mutlak) ya da ''.
  // Kaynak app.js'in `resolvePath` kancasıdır: göreli yolu AKTİF çalışma
  // alanına çözer, dolayısıyla '.' çözümü kökü verir. Çalışma alanının sahibi
  // bu modül DEĞİL; yalnız kancayı içerik modüllerine tek yerden sunar.
  function workspaceRoot() {
    try {
      const raw = typeof hooks.resolvePath === 'function' ? hooks.resolvePath('.') : '';
      const s = String(raw || '')
        .replace(/[\\/]+\.$/, '')   // "<ws>/." → "<ws>"
        .replace(/[\\/]+$/, '');    // sondaki ayraç
      return /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(s) ? s : '';
    } catch { return ''; }
  }

  function state(key) {
    const v = key ? (views.get(String(key).trim()) || newView(String(key).trim())) : cur();
    return {
      scope: v.key,
      visible: v.visible,
      open: { ...v.open },
      active: v.active,
      activeFile: v.activeFile,
      activeArtifact: v.activeArtifact,
      files: v.files.map((f) => ({
        path: f.path,
        name: f.name,
        loaded: f.text !== null,
        lines: f.text ? String(f.text).split('\n').length : 0,
      })),
      artifacts: v.artifacts.map((a) => ({
        path: a.path,
        name: a.name,
        requestFeedback: a.requestFeedback,
        isSidecar: a.isSidecar,
      })),
      scratchCount: v.scratchFiles.length,
      scopes: Array.from(views.keys()),
    };
  }

  // ── init ───────────────────────────────────────────────────────────────

  function bind() {
    // Statik rail ikonlarını hemen doldur: app.js'in global mount'ı init
    // sonunda çalışır; panel o andan önce açılırsa düğmeler boş görünürdü.
    if (window.RemonaIcons) {
      try { window.RemonaIcons.mount(document.querySelector('.sp-rail')); } catch { /* yoksay */ }
    }
    const add = el('spAdd');
    const menu = el('spMenu');
    if (add && menu) {
      add.addEventListener('click', () => {
        const willOpen = menu.hidden;
        menu.hidden = !willOpen;
        add.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
      menu.addEventListener('click', (e) => {
        const act = e.target.closest('[data-sp-action]');
        if (act) {
          const a = act.getAttribute('data-sp-action');
          closeMenu();
          if (a === 'terminal') {
            if (window.RemonaTerminal && window.RemonaTerminal.open) window.RemonaTerminal.open();
          } else if (a === 'devtools') {
            enter('browser');
            setTimeout(() => {
              const b = el('bpDevTools');
              if (b) b.click();
            }, 140);
          }
          return;
        }
        const b = e.target.closest('[data-sp-open]');
        if (!b) return;
        enter(b.getAttribute('data-sp-open'));
      });
      document.addEventListener('mousedown', (e) => {
        if (menu.hidden) return;
        if (menu.contains(e.target) || add.contains(e.target)) return;
        closeMenu();
      });
      // Klavye sözleşmesi (menunav.js): ↑/↓ · Home/End · Enter · Esc · Tab.
      if (window.RemonaMenuNav) {
        window.RemonaMenuNav.register({ menu: el('spMenu'), trigger: el('spAdd'), close: closeMenu });
      }
    }

    const tabsBox = el('spTabs');
    if (tabsBox) {
      const focusTab = (kind) => {
        const again = tabsBox.querySelector(`[data-sp-kind="${kind}"]`);
        if (again) again.focus();
      };
      tabsBox.addEventListener('click', (e) => {
        const x = e.target.closest('[data-sp-x]');
        if (x) { closeKind(x.getAttribute('data-sp-x')); return; }
        const tab = e.target.closest('[data-sp-kind]');
        if (tab) enter(tab.getAttribute('data-sp-kind'));
      });
      // Orta tık: sekmeyi kapat (tarayıcı sekmelerinin evrensel sözleşmesi).
      tabsBox.addEventListener('auxclick', (e) => {
        if (e.button !== 1) return;
        const tab = e.target.closest('[data-sp-kind]');
        if (!tab) return;
        e.preventDefault();
        closeKind(tab.getAttribute('data-sp-kind'));
      });
      // Sağ tık: kapat · diğerlerini kapat · tümünü kapat.
      tabsBox.addEventListener('contextmenu', (e) => {
        const tab = e.target.closest('[data-sp-kind]');
        if (!tab) return;
        e.preventDefault();
        openTabMenu(tab.getAttribute('data-sp-kind'), e.clientX, e.clientY);
      });
      tabsBox.addEventListener('scroll', () => syncTabFades(tabsBox), { passive: true });
      // Sürükle-bırak sıralama: sekme yarısının soluna bırak → önüne,
      // sağına bırak → arkasına. Sıra `v.order`ta tutulur.
      let dragKind = '';
      tabsBox.addEventListener('dragstart', (e) => {
        const wrap = e.target.closest('[data-sp-wrap]');
        if (!wrap) return;
        dragKind = wrap.getAttribute('data-sp-wrap');
        wrap.classList.add('dragging');
        try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragKind); } catch { /* yoksay */ }
      });
      tabsBox.addEventListener('dragend', () => {
        dragKind = '';
        tabsBox.querySelectorAll('.sp-tab-wrap.dragging').forEach((w) => w.classList.remove('dragging'));
      });
      tabsBox.addEventListener('dragover', (e) => {
        if (!dragKind) return;
        const wrap = e.target.closest('[data-sp-wrap]');
        if (!wrap) return;
        e.preventDefault();
        try { e.dataTransfer.dropEffect = 'move'; } catch { /* yoksay */ }
      });
      tabsBox.addEventListener('drop', (e) => {
        if (!dragKind) return;
        const wrap = e.target.closest('[data-sp-wrap]');
        if (!wrap) return;
        e.preventDefault();
        const target = wrap.getAttribute('data-sp-wrap');
        const r = wrap.getBoundingClientRect();
        const after = (e.clientX - r.left) > r.width / 2;
        reorderKind(dragKind, target, after);
        dragKind = '';
      });
      // Klavye sözleşmesi (role="tablist"): ←/→ · Home/End · Delete kapatır.
      // render() şeridi yeniden çizdiği için odak YENİ düğmeye taşınır.
      tabsBox.addEventListener('keydown', (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const tab = e.target && e.target.closest ? e.target.closest('[data-sp-kind]') : null;
        if (!tab) return;
        const list = Array.from(tabsBox.querySelectorAll('[data-sp-kind]'));
        const i = list.indexOf(tab);
        if (i < 0) return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          const after = list[i + 1] || list[i - 1] || null;
          const before = tab.getAttribute('data-sp-kind');
          closeKind(before);
          if (after) focusTab(after.getAttribute('data-sp-kind'));
          return;
        }
        let next = null;
        if (e.key === 'ArrowRight') next = list[(i + 1) % list.length];
        else if (e.key === 'ArrowLeft') next = list[(i - 1 + list.length) % list.length];
        else if (e.key === 'Home') next = list[0];
        else if (e.key === 'End') next = list[list.length - 1];
        if (!next) return;
        e.preventDefault();
        const nk = next.getAttribute('data-sp-kind');
        enter(nk);
        focusTab(nk);
      });
      window.addEventListener('resize', () => syncTabFades(tabsBox));
    }

    // Sağ tık menüsü eylemleri.
    const tabMenu = el('spTabMenu');
    if (tabMenu) {
      // Sağ tık menüsünün tetiği yoktur; klavye sözleşmesi (↑↓ · Home/End ·
      // Enter · Esc) yine de kayıtlıdır — menü odak alınca çalışır.
      if (window.RemonaMenuNav) {
        window.RemonaMenuNav.register({ menu: el('spTabMenu'), close: closeTabMenu });
      }
      tabMenu.addEventListener('click', (e) => {
        const b = e.target.closest('[data-sp-tabmenu]');
        if (!b) return;
        const act = b.getAttribute('data-sp-tabmenu');
        const kind = tabMenuKind;
        closeTabMenu();
        if (!kind) return;
        if (act === 'close') closeKind(kind);
        else if (act === 'others') closeOthers(kind);
        else if (act === 'all') closeAll();
      });
    }

    // Sekme ara (reMona "Tab overview"): açık sekmeler + son kapatılanlar.
    const overviewBtn = el('spOverview');
    if (overviewBtn) overviewBtn.addEventListener('click', () => toggleOverview());
    const overviewPop = el('spOverviewPop');
    if (overviewPop) {
      overviewPop.addEventListener('click', (e) => {
        const live = e.target.closest('[data-sp-ov-kind]');
        if (live) {
          toggleOverview(false);
          enter(live.getAttribute('data-sp-ov-kind'));
          return;
        }
        const rec = e.target.closest('[data-sp-ov-recent]');
        if (rec) {
          reopenRecent(rec.getAttribute('data-sp-ov-recent'));
        }
      });
    }
    const overviewSearch = el('spOverviewSearch');
    if (overviewSearch) {
      overviewSearch.addEventListener('input', renderOverview);
      overviewSearch.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); toggleOverview(false); }
      });
    }

    // Genişlet / geri al.
    const maxBtn = el('spMax');
    if (maxBtn) maxBtn.addEventListener('click', toggleMax);

    // Dışarı tıklama / Esc: açık popover'ları kapat.
    document.addEventListener('mousedown', (e) => {
      const pop = el('spOverviewPop');
      const btn = el('spOverview');
      if (pop && !pop.hidden && !pop.contains(e.target) && !(btn && btn.contains(e.target))) toggleOverview(false);
      const menu = el('spTabMenu');
      if (menu && !menu.hidden && !menu.contains(e.target)) closeTabMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const pop = el('spOverviewPop');
      if (pop && !pop.hidden) { e.preventDefault(); toggleOverview(false); return; }
      const menu = el('spTabMenu');
      if (menu && !menu.hidden) { e.preventDefault(); closeTabMenu(); }
    });

    const hideBtn = el('spHide');
    if (hideBtn) hideBtn.addEventListener('click', hide);

    const empty = el('spEmpty');
    if (empty) {
      empty.addEventListener('click', (e) => {
        const card = e.target.closest('[data-sp-open]');
        if (card) enter(card.getAttribute('data-sp-open'));
      });
    }

    document.addEventListener('keydown', (e) => {
      // Cmd ⌥ B: macOS'ta kenar paneline ⌘ modifiyesi gelir (Ctrl+Alt değil) —
      // app.js'in geri kalan kısayolları da `(ctrlKey || metaKey)` kabul eder.
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.altKey && (e.code === 'KeyB' || String(e.key || '').toLowerCase() === 'b')) {
        e.preventDefault();
        if (cur().visible) hide();
        else show();
      }
    });

    // Dosyalar paneli araçları.
    const fpTabs = el('fpTabs');
    if (fpTabs) {
      fpTabs.addEventListener('click', (e) => {
        const x = e.target.closest('[data-fp-x]');
        if (x) { closeFileTab(x.getAttribute('data-fp-x')); return; }
        const tab = e.target.closest('[data-fp-tab]');
        if (tab) {
          cur().activeFile = tab.getAttribute('data-fp-tab');
          renderFiles();
          hydrateActive();
          savePanel();
        }
      });
    }
    const fpBody = el('fpBody');
    if (fpBody) {
      fpBody.addEventListener('click', (e) => {
        const more = e.target.closest('[data-fp-more]');
        if (more) {
          const p = more.getAttribute('data-fp-more');
          const f = cur().files.find((x) => x.path === p);
          if (f) {
            f.chunkLines = (f.chunkLines || CHUNK_LINES) + CHUNK_LINES;
            renderFiles();
          }
        }
      });
    }
    const fpCopy = el('fpCopy');
    if (fpCopy) {
      fpCopy.addEventListener('click', () => {
        const f = activeFile();
        if (f && f.text !== null && navigator.clipboard) navigator.clipboard.writeText(String(f.text)).catch(() => {});
      });
    }
    const fpExternal = el('fpExternal');
    if (fpExternal) {
      fpExternal.addEventListener('click', () => {
        const f = activeFile();
        if (f && window.remona && typeof window.remona.openPath === 'function') {
          window.remona.openPath(f.path).catch(() => {});
        }
      });
    }
    const fpCloseAll = el('fpCloseAll');
    if (fpCloseAll) {
      fpCloseAll.addEventListener('click', () => {
        const v = cur();
        v.files = [];
        v.activeFile = '';
        leave('files');
        savePanel();
      });
    }
    const fpClose = el('fpClose');
    if (fpClose) fpClose.addEventListener('click', () => leave('files'));
    const fpWrap = el('fpWrap');
    if (fpWrap) {
      fpWrap.addEventListener('click', () => {
        const on = !document.documentElement.classList.contains('code-wrap');
        document.documentElement.classList.toggle('code-wrap', on);
        try { localStorage.setItem(WRAP_KEY, on ? '1' : '0'); } catch { /* yoksay */ }
      });
    }

    // Çıktılar (Artifacts) paneli araçları.
    const artTabs = el('artTabs');
    if (artTabs) {
      artTabs.addEventListener('click', (e) => {
        const x = e.target.closest('[data-art-x]');
        if (x) { closeArtifactTab(x.getAttribute('data-art-x')); return; }
        const tab = e.target.closest('[data-art-tab]');
        if (tab) {
          cur().activeArtifact = tab.getAttribute('data-art-tab');
          renderArtifacts();
          savePanel();
        }
      });
    }
    const artClose = el('artClose');
    if (artClose) artClose.addEventListener('click', () => leave('artifacts'));
    const artCopy = el('artCopy');
    if (artCopy) {
      artCopy.addEventListener('click', () => {
        const a = activeArtifact();
        if (a && a.content !== null && navigator.clipboard) navigator.clipboard.writeText(String(a.content)).catch(() => {});
      });
    }
    const artPdf = el('artPdf');
    if (artPdf) {
      artPdf.addEventListener('click', () => {
        const a = activeArtifact();
        const body = el('artBody');
        if (!a || !body) return;
        if (window.remona && typeof window.remona.exportPdf === 'function') {
          window.remona.exportPdf({ title: a.name, html: body.innerHTML }).catch(() => {});
        } else {
          window.print();
        }
      });
    }
    const artProceedBtn = el('artProceedBtn');
    if (artProceedBtn) {
      artProceedBtn.addEventListener('click', () => {
        const a = activeArtifact();
        if (!a) return;
        a.requestFeedback = false;
        renderArtifacts();
        if (typeof hooks.onArtifactProceed === 'function') {
          hooks.onArtifactProceed(a);
        } else {
          const inp = el('input');
          if (inp) {
            inp.value = `Planı onaylıyorum (${a.name}), uygulamaya geç.`;
            inp.focus();
          }
        }
      });
    }
    const artScratchToggle = el('artScratchToggle');
    if (artScratchToggle) {
      artScratchToggle.addEventListener('click', () => {
        const v = cur();
        v.scratchOpen = !v.scratchOpen;
        renderArtifacts();
      });
    }

    // Küresel tıklama delegasyonu: carousel, file:// bağlantıları, sidecar:// hapları ve <agent-embed>
    document.addEventListener('click', (e) => {
      const carBtn = e.target.closest('[data-car-prev], [data-car-next], [data-car-dot]');
      if (carBtn) {
        const box = carBtn.closest('[data-carousel]');
        if (!box) return;
        const slides = Array.from(box.querySelectorAll('[data-slide]'));
        if (!slides.length) return;
        let idx = Number(box.getAttribute('data-idx')) || 0;
        if (carBtn.hasAttribute('data-car-dot')) {
          idx = Math.max(0, Math.min(slides.length - 1, Number(carBtn.getAttribute('data-car-dot')) || 0));
        } else {
          idx = carBtn.hasAttribute('data-car-next')
            ? (idx + 1) % slides.length
            : (idx - 1 + slides.length) % slides.length;
        }
        box.setAttribute('data-idx', String(idx));
        slides.forEach((s, i) => {
          const active = i === idx;
          s.classList.toggle('active', active);
          s.hidden = !active;
          if (active && window.RemonaMotion) {
            window.RemonaMotion.replay(s, 'anim-in', 260);
          }
        });
        box.querySelectorAll('[data-car-dot]').forEach((d, i) => {
          d.classList.toggle('active', i === idx);
        });
        const ind = box.querySelector('[data-car-ind]');
        if (ind) ind.textContent = `${idx + 1} / ${slides.length}`;
        return;
      }
      const fileLink = e.target.closest('[data-open-file]');
      if (fileLink) {
        e.preventDefault();
        openFile(fileLink.getAttribute('data-open-file'), { line: fileLink.getAttribute('data-line') || '' });
        return;
      }
      const sidecarBtn = e.target.closest('[data-open-sidecar]');
      if (sidecarBtn) {
        e.preventDefault();
        openSidecar(sidecarBtn.getAttribute('data-open-sidecar'));
        return;
      }
      const embedOpen = e.target.closest('[data-embed-open]');
      if (embedOpen) {
        e.preventDefault();
        const src = embedOpen.getAttribute('data-embed-open');
        openArtifact({ path: src, isHtml: true });
      }
    });

    // <agent-embed> iframe postMessage köprüsü (sendPrompt + otomatik yükseklik)
    window.addEventListener('message', (e) => {
      const d = e && e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'remona:embed-prompt' && typeof d.text === 'string' && d.text.trim()) {
        const inp = el('input');
        if (inp) {
          inp.value = d.text.trim();
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.focus();
        }
      } else if (d.type === 'remona:embed-height' && d.src) {
        const h = Math.min(500, Math.max(120, Number(d.height) || 220));
        document.querySelectorAll('iframe.agent-embed-frame[data-embed-src]').forEach((f) => {
          if (f.getAttribute('data-embed-src') === d.src) f.style.height = h + 'px';
        });
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind, { once: true });
  } else {
    bind();
  }

  try {
    const wrap = localStorage.getItem(WRAP_KEY);
    if (wrap === '1') {
      document.documentElement.classList.add('code-wrap');
    }
  } catch { /* yoksay */ }

  window.RemonaSideDock = {
    init(options = {}) { hooks = { ...hooks, ...options }; },
    enter,
    leave,
    isActive,
    open: show,
    hide,
    openFile,
    openArtifact,
    openSidecar,
    hydrateEmbeds,
    refresh,
    workspaceRoot,
    setScope,
    dropScope,
    scopeKey,
    scopes: () => Array.from(views.keys()),
    state,
  };
})();
