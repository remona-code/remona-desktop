// reMona — Ayarlar → Eklentiler → Eklenti Mağazası (bağımsız modül; app.js'e bağımlı DEĞİL).
//
// reMona tarzı pazar yüzeyi: marketplace.json kataloglarını KATEGORİ bölümlerinde
// listeler (kart ızgarası), kurulu eklentiler ikon şeridinde durur, Genel/Kişisel
// sekmeleri katalog ile çalışma alanının yerel eklentilerini ayırır. Kurma işini
// providers/market.js yapar: tek .js eklentisi, SKILL.md becerisi veya plugin.json'lu
// paket. Kurulum çalışma alanına KOD ekler, bu yüzden her yıkıcı eylem (Kur / Kaldır /
// Güncelleştir / kaynak kaldır) İKİ ADIMLI onay sorar: ilk tık düğmeyi silahlar,
// 4 sn içinde ikinci tık yürütür.
//
// Kararlılık notları:
//   · `window.RemonaIcons` yalnız AÇILIŞTA `[data-icon]` doldurur; bu modülün
//     sonradan ürettiği satırlar ikonu `svg()` ile kendisi gömer.
//   · Katalog okuma AĞA çıkar (GitHub/URL kaynakları). Yenileme sıra numarası:
//     eski bir yanıt yeni listeyi ezmesin (MCP panelindeki korumanın aynısı).
//   · npm kanalı (providers/market.js → providers/npm-registry.js): kaynak
//     satırı `npm:<paket>[@sürüm]` biçimindedir; kartta sürüm + güncelleme
//     rozeti, kurulum sırasında ilerleme/log satırı gösterilir. İlerleme YENİ
//     IPC kanalı gerektirmez: marketSources yanıtındaki `queue` alanı yoklanır.
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  // Kategori başına ilk görünen kart sayısı; fazlası "Daha fazla göster" ile açılır.
  const CAT_LIMIT = 6;
  // Bilinen kategoriler önce, "Diğer" en sonda (bkz. catSort).
  const CAT_ORDER = ['Geliştirici Araçları', 'Üretkenlik', 'Finans', 'Tasarım ve Medya',
    'Belgeler', 'Mobil', 'Araştırma'];
  // Katalog kategori YAYINLAMIYORSA kartı gruplamak için ad/açıklama/etiketten
  // yapılan SUNUM tahmini. Katalog `category` verdiğinde o değer aynen kullanılır.
  const CAT_RULES = [
    [/git(hub|lab)|repo|commit|pull request|merge|sürüm kontrol/i, 'Geliştirici Araçları'],
    [/mcp|sdk|plugin|cli\b|terminal|shell|derle|hata ayık|kod|code|lint|test|emulator|simulator/i, 'Geliştirici Araçları'],
    [/pdf|docx|word|belge|document|pptx|slayt|presentation|xlsx|tablo|spreadsheet/i, 'Belgeler'],
    [/blender|cad|3d|model|render|figma|tasarım|illüstrasyon|illustration|fotoğraf|photo|görsel|görüntü|video|ses|audio|sound/i, 'Tasarım ve Medya'],
    [/finans|finance|stock|hisse|fund|fon|muhasebe|accounting|vergi|bank|trading|borsa/i, 'Finans'],
    [/android|ios|mobil|mobile/i, 'Mobil'],
    [/takvim|calendar|toplantı|meeting|e-?posta|mail|lark|dingtalk|wecom|notebook|notlar|note|obsidian/i, 'Üretkenlik'],
    [/arama|search|browser|tarayıcı|scrape|crawl|web|araştır/i, 'Araştırma'],
  ];

  // İki adımlı onay metinleri.
  const GUARDED = {
    install: 'Emin misiniz? KOD eklenecek',
    uninstall: 'Emin misiniz? silinecek',
    up: 'Emin misiniz? üzerine yazılır',
    unsource: 'Kaynağı kaldır',
  };

  let data = null;      // son marketBrowse yanıtı { sources, entries }
  let local = null;     // son pluginsList yanıtı { plugins, errors, dir }
  let queue = null;     // son kurulum kuyruğu { active, pending, progress, log }
  let watching = false; // kurulum yoklaması sürüyor mu (çift döngü koruması)
  let busy = false;
  let seq = 0;          // yenileme sıra numarası (bayat yanıt koruması)

  const view = {
    q: '',
    tab: 'public',          // public: katalog · personal: çalışma alanındaki yerel eklentiler
    more: new Set(),        // "Daha fazla göster" ile açılmış kategoriler
  };

  function info(msg) {
    const el = $('#mktInfo');
    if (el) el.textContent = msg || '';
  }

  // İkon: açılışta doldurulan data-icon'lar BURADAN GEÇMEZ; dinamik şablonlar svg gömer.
  function ico(name, size) {
    const R = window.RemonaIcons;
    return R && typeof R.svg === 'function' ? R.svg(name, size) : '';
  }

  function call(fn, ...args) {
    const api = window.remona;
    if (!api || typeof api[fn] !== 'function') return Promise.resolve({ ok: false, error: 'yüzey yok (araç eski)' });
    return api[fn](...args);
  }

  // ── çalışma alanı ─────────────────────────────────────────────────────────

  // app.js paneli açarken #inPlugWs'yi doldurur (state.config.workspace). Mağaza
  // panelin ÜSTÜNDE olduğu için o doldurma ile yarışabilir: kısa süre beklenir.
  async function workspaceNow(waitMs) {
    const inp = $('#inPlugWs');
    const read = () => String((inp && inp.value) || '').trim();
    let ws = read();
    if (ws || !waitMs) return ws;
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 120));
      ws = read();
      if (ws) return ws;
    }
    return '';
  }

  // ── kategori + görsel kimlik ──────────────────────────────────────────────

  function catOf(e) {
    const declared = String(e.category || '').trim();
    if (declared) return declared;
    const hay = [e.name, e.description, (e.tags || []).join(' ')].join(' ');
    for (const [re, label] of CAT_RULES) if (re.test(hay)) return label;
    return 'Diğer';
  }

  function catSort(a, b) {
    const ia = CAT_ORDER.indexOf(a);
    const ib = CAT_ORDER.indexOf(b);
    if (a === 'Diğer') return 1;
    if (b === 'Diğer') return -1;
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b, 'tr');
  }

  // Baş harf rozeti: adın ilk iki kelimesinden; renk addan türetilir (ağdan ikon
  // çekilmez — katalog biçiminde ikon alanı yok).
  function tile(name) {
    const words = String(name || '?').split(/[\s._/-]+/).filter(Boolean);
    const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
    let h = 0;
    for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return `<span class="mkt-tile" style="--mkt-hue:${h}" aria-hidden="true"><span>${esc(initials)}</span></span>`;
  }

  function entryMatches(e, q) {
    if (!q) return true;
    const hay = [e.name, e.description, e.category, e.market, e.channel, (e.tags || []).join(' ')].join(' ').toLowerCase();
    return q.toLowerCase().split(/\s+/).every((t) => hay.includes(t));
  }

  // ── kurulu şeridi ─────────────────────────────────────────────────────────

  function installedKeys() {
    const keys = new Set();
    for (const e of (data && data.entries) || []) if (e.installed) keys.add(e.key);
    return keys;
  }

  // Yerel eklentinin DEFTER anahtarı dosya adıdır: market.json'a kurulan dosya
  // `<key>.js` olarak yazılır ve pasif listesi (providers/plugins.js) de dosya
  // adıyla süzülür. Eklentinin kendi `name` alanı farklı olabilir — anahtar
  // olarak KULLANILMAZ, yoksa aynı eklenti iki kez listelenir.
  function fileKey(p) {
    const base = String((p && p.file) || '').split(/[\\/]/).pop().replace(/\.js$/i, '');
    return base || String((p && p.name) || '');
  }

  // Pasif listesi market.json'dan gelir (browse → disabled). Pasif bir yerel
  // eklenti plugins.js tarafından YÜKLENMEZ, yani pluginsList'te hiç görünmez;
  // şerit ve Kişisel sekmesi bu adları "hayalet kart" olarak ekler ki kullanıcı
  // pasifleştirdiği eklentiyi geri açabilsin.
  function disabledSet() {
    return new Set(((data && data.disabled) || []).map(String));
  }

  function renderRail() {
    const box = $('#mktInstalled');
    const count = $('#mktInstCount');
    if (!box) return;
    const rows = ((data && data.entries) || []).filter((e) => e.installed);
    const keys = installedKeys();
    const localRows = ((local && local.plugins) || []).filter((p) => !keys.has(fileKey(p)));
    const ghosts = ghostKeys(keys, localRows);
    const total = rows.length + localRows.length + ghosts.length;
    if (count) count.textContent = total ? ` ${total}` : '';
    if (!total) {
      box.innerHTML = '<p class="dim">kurulu eklenti yok — katalogdan kurun ya da yerel <code>.js</code> dosyası koyun</p>';
      return;
    }
    const tiles = rows.map((e) => `
      <button class="mkt-tile-btn${e.disabled ? ' is-off' : ''}" type="button" role="listitem" data-mktrail="${esc(e.name)}"
        title="${esc(e.name)}${e.disabled ? ' · pasif' : ` · kurulu ${esc(e.installed.version || '')}`}">
        ${tile(e.name)}<span class="mkt-tile-name">${esc(e.name)}</span>
      </button>`);
    for (const p of localRows) {
      const off = disabledSet().has(fileKey(p));
      tiles.push(`
        <button class="mkt-tile-btn${off ? ' is-off' : ''}" type="button" role="listitem" data-mktrail="${esc(p.name)}"
          title="${esc(p.name)} · yerel eklenti${off ? ' · pasif' : ''}">
          ${tile(p.name)}<span class="mkt-tile-name">${esc(p.name)}</span>
        </button>`);
    }
    for (const key of ghosts) {
      tiles.push(`
        <button class="mkt-tile-btn is-off" type="button" role="listitem" data-mktrail="${esc(key)}"
          title="${esc(key)} · pasif">
          ${tile(key)}<span class="mkt-tile-name">${esc(key)}</span>
        </button>`);
    }
    box.innerHTML = tiles.join('');
  }

  // Katalogda da yerel listede de bulunmayan pasif adlar (dosyası kaldırılmış
  // ya da eklentinin kendi `name` alanı dosya adından farklı).
  function ghostKeys(keys, localRows) {
    const seen = new Set(keys);
    for (const p of localRows) seen.add(fileKey(p));
    for (const e of (data && data.entries) || []) seen.add(e.key);
    return [...disabledSet()].filter((k) => k && !seen.has(k)).sort((a, b) => a.localeCompare(b, 'tr'));
  }

  // ── kartlar ───────────────────────────────────────────────────────────────

  // Sürüm + güncelleme rozeti. `update` alanı providers/market.js'ten gelir
  // (kurulu sürüm ↔ kaynağın sunduğu sürüm); alan yoksa eski davranış korunur.
  function updateOf(e) {
    const to = String((e.update && e.update.to) || e.version || '');
    const from = String((e.installed && e.installed.version) || (e.update && e.update.from) || '');
    const available = e.update ? !!e.update.available : !!(e.installed && to && from && to !== from);
    return { available, from, to };
  }

  function badges(e) {
    const out = [];
    if (e.channel === 'npm') out.push('<span class="mkt-badge npm">npm</span>');
    if (e.installed) {
      out.push(`<span class="mkt-badge ok">${esc('kurulu' + (e.installed.version ? ' ' + e.installed.version : ''))}</span>`);
      const up = updateOf(e);
      if (up.available) out.push(`<span class="mkt-badge warn">${esc('güncelleme ' + up.to)}</span>`);
    } else if (e.version) {
      out.push(`<span class="mkt-badge">${esc(String(e.version))}</span>`);
    }
    if (e.disabled) out.push('<span class="mkt-badge warn">pasif</span>');
    return out.join('');
  }

  function card(e) {
    const up = updateOf(e);
    const menu = e.installed ? `<div class="mkt-pop" role="menu" hidden>${[
      up.available
        ? `<button class="mkt-menu-item" type="button" role="menuitem" data-mkt="install" data-kind="up" data-key="${esc(e.key)}" data-sid="${esc(e.sourceId)}">Güncelleştir (${esc(up.to)})</button>`
        : '',
      `<button class="mkt-menu-item" type="button" role="menuitem" data-mkt="toggle" data-key="${esc(e.key)}" data-on="${e.disabled ? 1 : 0}">${e.disabled ? 'Etkinleştir' : 'Pasifleştir'}</button>`,
      `<button class="mkt-menu-item danger" type="button" role="menuitem" data-mkt="uninstall" data-key="${esc(e.key)}">Kaldır</button>`,
    ].join('')}</div>` : '';
    // Kurulu kartta satır içi eylem YOK: reMonaki gibi tek taşma menüsü
    // (Güncelleştir · Etkinleştir/Pasifleştir · Kaldır) ad ve açıklamaya yer bırakır.
    const act = e.installed
      ? `<button class="icon-btn mkt-more-btn" type="button" data-mktpop="1" aria-haspopup="menu" aria-expanded="false"
          title="Diğer işlemler" aria-label="Diğer işlemler">${ico('more', 15)}</button>`
      : `<button class="btn-secondary mkt-btn" type="button" data-mkt="install" data-key="${esc(e.key)}" data-sid="${esc(e.sourceId)}">Kur</button>`;
    return `
      <article class="mkt-card ${e.installed ? 'is-on' : ''}">
        ${tile(e.name)}
        <div class="mkt-card-main">
          <div class="mkt-card-name"><b>${esc(e.name)}</b>${badges(e)}</div>
          <p class="mkt-card-desc">${esc(e.description || 'açıklama yok')}</p>
          <div class="mkt-card-meta">${esc(e.market || '')}${e.category ? ' · ' + esc(e.category) : ''}${(e.tags || []).length ? ' · ' + esc(e.tags.join(' · ')) : ''}</div>
        </div>
        <div class="mkt-card-act">${act}${menu}</div>
      </article>`;
  }

  function catSection(cat, items) {
    const open = view.more.has(cat) || items.length <= CAT_LIMIT;
    const shown = open ? items : items.slice(0, CAT_LIMIT);
    const hidden = items.length - shown.length;
    return `
      <section class="mkt-cat">
        <header class="mkt-cat-head"><h4>${esc(cat)}</h4><span class="mkt-count">${items.length}</span></header>
        <div class="mkt-grid">${shown.map(card).join('')}</div>
        ${items.length > CAT_LIMIT ? `<button class="mkt-more" type="button" data-mktmore="${esc(cat)}">${open ? 'Daha az göster' : `Daha fazla göster (${hidden})`}</button>` : ''}
      </section>`;
  }

  // ── Kişisel sekme: çalışma alanındaki yerel eklentiler ─────────────────────

  function localCard(p, rec) {
    const tools = Array.isArray(p.tools) ? p.tools : [];
    const key = fileKey(p);
    const off = disabledSet().has(key);
    const path = String(p.file || '');
    const short = path.split(/[\\/]/).pop() || path;
    const menu = `<div class="mkt-pop" role="menu" hidden>${[
      `<button class="mkt-menu-item" type="button" role="menuitem" data-mkt="toggle" data-key="${esc(key)}" data-on="${off ? 0 : 1}">${off ? 'Etkinleştir' : 'Pasifleştir'}</button>`,
      rec ? `<button class="mkt-menu-item danger" type="button" role="menuitem" data-mkt="uninstall" data-key="${esc(key)}">Kaldır</button>` : '',
    ].join('')}</div>`;
    const meta = [
      `${tools.length} araç`,
      p.prompt ? 'istem katkısı' : '',
      off ? 'pasif' : 'etkin',
      rec ? 'mağazadan kuruldu' : 'yerel dosya',
    ].filter(Boolean).join(' · ');
    return `
      <article class="mkt-card ${off ? '' : 'is-on'}" title="${esc(path)}">
        ${tile(p.name)}
        <div class="mkt-card-main">
          <div class="mkt-card-name"><b>${esc(p.name)}</b><span class="mkt-badge ${off ? 'warn' : 'ok'}">${off ? 'pasif' : rec ? 'kurulu' : 'dosya'}</span></div>
          <p class="mkt-card-desc">${esc(tools.length ? tools.map((t) => t.name).join(', ') : 'araç yok')}</p>
          <div class="mkt-card-meta">${esc(short)} · ${esc(meta)}</div>
        </div>
        <div class="mkt-card-act">
          <button class="btn-ghost mkt-btn" type="button" data-mkt="openplug">Klasörü aç</button>
          <button class="icon-btn mkt-more-btn" type="button" data-mktpop="1" aria-haspopup="menu" aria-expanded="false"
            title="Diğer işlemler" aria-label="Diğer işlemler">${ico('more', 15)}</button>
          ${menu}
        </div>
      </article>`;
  }

  // Pasif ve dosyası yüklenmeyen yerel eklenti: yalnız adı bilinir (pluginsList
  // yüklemediği için dosya yolu/araç listesi yok). Kart, yeniden etkinleştirme
  // yolunu açık tutar.
  function ghostCard(key) {
    return `
      <article class="mkt-card">
        ${tile(key)}
        <div class="mkt-card-main">
          <div class="mkt-card-name"><b>${esc(key)}</b><span class="mkt-badge warn">pasif</span></div>
          <p class="mkt-card-desc">pasifleştirilmiş yerel eklenti — etkinleştirince araçları yeniden yüklenir</p>
          <div class="mkt-card-meta">${esc(key + '.js')} · yerel dosya</div>
        </div>
        <div class="mkt-card-act">
          <button class="btn-ghost mkt-btn" type="button" data-mkt="toggle" data-key="${esc(key)}" data-on="0">Etkinleştir</button>
        </div>
      </article>`;
  }

  function renderPersonal() {
    const active = ((local && local.plugins) || []).filter((p) => entryMatches({ name: p.name, description: p.file }, view.q));
    const ghosts = ghostKeys(installedKeys(), ((local && local.plugins) || []).filter((p) => !installedKeys().has(fileKey(p))))
      .filter((k) => entryMatches({ name: k }, view.q));
    if (!active.length && !ghosts.length) {
      return '<p class="dim">çalışma alanında eklenti dosyası yok — <b>Ekle</b> menüsünden “Örnek eklenti oluştur” ile başlayın.</p>';
    }
    const recs = new Map(((data && data.entries) || []).map((e) => [e.key, e]));
    return `<section class="mkt-cat">
        <header class="mkt-cat-head"><h4>Yerel eklentiler</h4><span class="mkt-count">${active.length + ghosts.length}</span></header>
        <div class="mkt-grid">${active.map((p) => localCard(p, recs.get(fileKey(p)))).join('')}${ghosts.map(ghostCard).join('')}</div>
      </section>`;
  }

  // ── liste + kaynaklar ─────────────────────────────────────────────────────

  function renderList() {
    const box = $('#mktList');
    if (!box) return;
    if (view.tab === 'personal') { box.innerHTML = renderPersonal(); return; }

    const bad = ((data && data.sources) || []).filter((s) => !s.ok);
    const warn = bad.length
      ? `<div class="mkt-warn">${bad.map((s) => `<div>${esc(s.name)}: ${esc(s.error || 'okunamadı')}</div>`).join('')}</div>`
      : '';

    const list = ((data && data.entries) || []).filter((e) => entryMatches(e, view.q));
    if (!data || !(data.sources || []).length) {
      box.innerHTML = '<p class="dim">katalog yok — <b>Ekle</b> menüsünden bir kaynak ekleyin (GitHub deposu, bağlantı, yerel klasör ya da npm paketi: <code>npm:paket@1.2.3</code>).</p>';
      return;
    }
    if (!list.length) {
      box.innerHTML = warn + `<p class="dim">${view.q ? 'eşleşen girdi yok' : 'katalogda girdi yok'}</p>`;
      return;
    }
    const groups = new Map();
    for (const e of list) {
      const c = catOf(e);
      if (!groups.has(c)) groups.set(c, []);
      groups.get(c).push(e);
    }
    box.innerHTML = warn + [...groups.keys()].sort(catSort).map((c) => catSection(c, groups.get(c))).join('');
  }

  // ── kaynak listesi + npm kanalı etiketi ───────────────────────────────────

  function sourceKindLabel(s) {
    if (s.kind === 'npm') return 'npm registry';
    if (s.kind === 'github') return 'GitHub';
    if (s.kind === 'git') return 'git';
    if (s.kind === 'dir') return 'klasör';
    if (s.kind === 'file') return 'JSON dosyası';
    if (s.kind === 'url') return 'bağlantı';
    return String(s.kind || '');
  }

  function renderSources() {
    const box = $('#mktSources');
    if (!box) return;
    const list = (data && Array.isArray(data.sources)) ? data.sources : [];
    if (!list.length) { box.innerHTML = '<p class="dim">kaynak yok — yukarıdaki Ekle menüsünden ekleyin</p>'; return; }
    box.innerHTML = list.map((s) => {
      const status = !s.ok
        ? `<span class="mcp-badge err">${esc(s.error || 'hata')}</span>`
        : `<span class="mcp-badge ok">${esc(String(s.count) + ' eklenti')}</span>`;
      const npmRange = s.kind === 'npm' && s.branch ? ` · ${s.branch}` : '';
      return `
        <div class="mcp-row">
          <div class="mcp-row-head">
            <span class="mcp-pick">${esc(s.name)}</span>
            ${status}
            <span class="mcp-meta dim">${esc(sourceKindLabel(s) + npmRange)}</span>
            <button class="btn-ghost" type="button" data-mkt="unsource" data-sid="${esc(s.id)}" title="${esc(s.ref)}">Kaldır</button>
          </div>
          <div class="mcp-cmd">${esc(s.ref || '')}</div>
        </div>`;
    }).join('');
  }

  // ── kurulum kuyruğu: ilerleme + log satırı ───────────────────────────────
  //
  // main.js IPC'sine yeni kanal EKLENMEDİ: providers/market.js kurulum
  // durumunu `marketSources`/`marketBrowse` yanıtındaki `queue` alanında verir.
  // Panel, kurulum sürerken bu ucu yoklar ve ilerleme/log satırını çizer.
  const PHASE_LABEL = {
    start: 'başlıyor', catalog: 'katalog', metadata: 'metadata', resolve: 'sürüm seçimi',
    download: 'indiriliyor', verify: 'bütünlük', extract: 'açılıyor', unpack: 'paket',
    install: 'kuruluyor', done: 'tamamlandı', error: 'hata',
  };

  function queueBox() {
    let box = document.querySelector('.mkt-qlog');
    if (box) return box;
    const anchor = $('#mktList');
    if (!anchor || !anchor.parentNode) return null;
    box = document.createElement('div');
    box.className = 'mkt-qlog';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    // styles.css bu modülün yazma sınırı dışında: görünüm satır içi, tema
    // değişkenleriyle verilir (koyu/açık temada aynı sözleşme).
    box.style.cssText = 'margin:8px 0;padding:8px 10px;border:1px solid var(--border,rgba(127,127,127,.35));'
      + 'border-radius:10px;background:var(--bg-2,rgba(127,127,127,.08));font-size:12px;line-height:1.55;';
    box.hidden = true;
    anchor.parentNode.insertBefore(box, anchor);
    return box;
  }

  function renderQueue() {
    const box = queueBox();
    if (!box) return;
    const q = queue;
    const live = !!(q && (q.active || Number(q.pending) > 0));
    const rows = (q && Array.isArray(q.log)) ? q.log.slice(-6) : [];
    if (!live && !rows.length) { box.hidden = true; box.innerHTML = ''; return; }
    const p = (q && q.progress) || {};
    const pct = Math.max(2, Math.min(100, Number(p.pct) || 0));
    const head = live
      ? `<div class="mkt-qhead" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          <span class="mkt-badge warn">${esc(PHASE_LABEL[p.phase] || p.phase || 'kuruluyor')}</span>
          <b>${esc(p.pkg || '')}</b>${p.version ? esc(' · ' + p.version) : ''}
          <span class="dim">${esc(String((p.pct == null ? 0 : p.pct)) + '%')}${Number(q.pending) > 1 ? esc(' · kuyrukta ' + q.pending) : ''}</span>
        </div>
        <div class="mkt-qbar" aria-hidden="true" style="height:4px;border-radius:999px;overflow:hidden;margin:4px 0 6px;background:var(--bg-3,rgba(127,127,127,.25))"><i style="display:block;height:100%;width:${pct}%;background:var(--accent,#4a9eff);transition:width .2s"></i></div>`
      : '';
    const lines = rows.map((r) => {
      const t = String(r.at || '').slice(11, 19);
      const label = `${r.pkg || ''}${r.version ? '@' + r.version : ''}`;
      const txt = `${t}${t ? ' · ' : ''}${label || r.phase || ''}${r.msg ? ' — ' + r.msg : (r.phase ? ' — ' + (PHASE_LABEL[r.phase] || r.phase) : '')}`;
      const color = r.level === 'error' ? ' style="color:var(--danger,#e5484d)"' : '';
      return `<div class="mkt-qlogline ${esc(r.level || 'info')}"${color}>${esc(txt)}</div>`;
    }).join('');
    box.innerHTML = head + lines;
    box.hidden = false;
  }

  // Kurulum sürerken marketSources ucunu kısa aralıkla yoklar. Sıra numarası
  // koruması: panel yenilemesi araya girse bile yalnız son durum çizilir.
  async function watchInstall(ws) {
    if (watching) return;
    watching = true;
    const deadline = Date.now() + 3 * 60 * 1000;
    try {
      while (Date.now() < deadline) {
        const r = await call('marketSources', ws, {});
        if (r && r.queue) {
          queue = r.queue;
          renderQueue();
          if (!queue.active && !(Number(queue.pending) > 0)) break;
        }
        await new Promise((res) => setTimeout(res, 400));
      }
    } finally {
      watching = false;
    }
  }

  function renderAll() {
    renderRail();
    renderList();
    renderSources();
    renderQueue();
  }

  // ── yenileme ──────────────────────────────────────────────────────────────

  async function refresh({ quiet = false, waitMs = 1200 } = {}) {
    if (busy) return;
    busy = true;
    const mine = ++seq;
    try {
      const ws = await workspaceNow(waitMs);
      if (!ws) {
        data = { sources: [], entries: [] };
        local = null;
        renderAll();
        info('çalışma alanı girilmedi — aşağıdaki “Kurulu eklentiler” bölümünden seçin');
        return;
      }
      if (!quiet) info('kataloglar okunuyor…');
      const [b, l] = await Promise.all([call('marketBrowse', ws), call('pluginsList', ws)]);
      if (mine !== seq) return; // daha yeni bir yenileme var: bu yanıtı yazma
      data = b && b.ok !== false ? b : { sources: [], entries: [], error: (b && b.error) || '?' };
      local = l && l.ok !== false ? l : null;
      if (b && b.queue) queue = b.queue;
      renderAll();
      if (b && b.ok === false) { info('katalog okunamadı: ' + ((b && b.error) || '?')); return; }
      const bad = (data.sources || []).filter((s) => !s.ok);
      const inst = installedKeys().size + (((local && local.plugins) || []).filter((p) => !installedKeys().has(p.name)).length);
      const errs = ((local && local.errors) || []).length;
      info(`${(data.entries || []).length} girdi · ${(data.sources || []).length} kaynak · ${inst} kurulu`
        + `${bad.length ? ` · ${bad.length} kaynak hatalı` : ''}${errs ? ` · ${errs} yerel hata` : ''}`);
    } finally {
      busy = false;
    }
  }

  async function addSource(v, { picked = false } = {}) {
    const raw = String(v || '').trim();
    if (!raw) { info(picked ? 'klasör seçilmedi' : 'kaynak satırı boş'); return; }
    const ws = await workspaceNow(600);
    if (!ws) { info('önce çalışma alanı girin'); return; }
    info('kaynak ekleniyor…');
    const r = await call('marketSources', ws, { add: raw });
    if (!r || r.ok === false) { info('eklenemedi: ' + ((r && r.error) || '?')); return; }
    const inp = $('#inMktSource');
    if (inp) inp.value = '';
    await refresh({ waitMs: 400 });
  }

  // ── açılır menüler (Ekle menüsü + kart taşma menüsü) ──────────────────────

  function closePopups(except) {
    for (const pop of document.querySelectorAll('.mkt-menu, .mkt-pop')) {
      if (pop === except) continue;
      if (pop.hidden) continue;
      pop.hidden = true;
      const btn = pop.parentElement && pop.parentElement.querySelector('[aria-haspopup="menu"]');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    }
  }

  function togglePopup(btn, pop) {
    const willOpen = pop.hidden;
    closePopups(willOpen ? pop : null);
    pop.hidden = !willOpen;
    btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) {
      const first = pop.querySelector('.mkt-menu-item');
      if (first) first.focus();
    }
  }

  function toggleSrcBox(force) {
    const box = $('#mktSrcBox');
    const btn = $('#btnMktSrc');
    if (!box) return;
    const open = typeof force === 'boolean' ? force : box.hidden;
    box.hidden = !open;
    if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      const inp = $('#inMktSource');
      if (inp) inp.focus();
    }
  }

  // ── eylemler ──────────────────────────────────────────────────────────────

  // İki adımlı onay: ilk tık silahlar, ikinci tık yürütür. Geri dönüş 4 sn.
  function arm(btn, label) {
    if (btn.dataset.armed === '1') return true;
    btn.dataset.armed = '1';
    btn.dataset.prev = btn.textContent;
    btn.textContent = label || 'Onayla: yine tıkla';
    setTimeout(() => {
      if (btn.isConnected) {
        btn.textContent = btn.dataset.prev || btn.textContent;
        delete btn.dataset.armed;
      }
    }, 4000);
    return false;
  }

  async function onAddMenu(act) {
    if (act === 'source') { toggleSrcBox(true); return; }
    if (act === 'folder') {
      const api = window.remona;
      if (!api || typeof api.pickFolder !== 'function') { info('klasör seçici bu sürümde yok'); return; }
      const dir = await api.pickFolder('Mağaza kaynağı olarak eklenecek klasör');
      if (!dir) { info('klasör seçilmedi'); return; }
      await addSource(dir, { picked: true });
      return;
    }
    if (act === 'sample') {
      const ws = await workspaceNow(600);
      if (!ws) { info('önce çalışma alanı girin'); return; }
      const r = await call('pluginsCreateSample', ws);
      if (!r || r.ok === false) { info('örnek oluşturulamadı: ' + ((r && r.error) || '?')); return; }
      info(r.exists ? 'örnek zaten var: ' + r.name : 'örnek eklenti oluşturuldu: ' + r.name);
      const rb = $('#btnPlugRefresh'); // app.js'in Kurulu eklentiler listesini tazele
      if (rb) rb.click();
      view.tab = 'personal';
      syncTabs();
      await refresh({ waitMs: 400 });
    }
  }

  function syncTabs() {
    for (const t of document.querySelectorAll('#mktTabs [data-mkttab]')) {
      const on = t.dataset.mkttab === view.tab;
      t.classList.toggle('is-on', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
    }
  }

  // Şerit klavye sözleşmesi: ok tuşları odağı sekmeler arasında gezdirir.
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End') return;
    const bar = ev.target && ev.target.closest ? ev.target.closest('#mktTabs') : null;
    if (!bar) return;
    const tabs = [...bar.querySelectorAll('[data-mkttab]')];
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    ev.preventDefault();
    const next = ev.key === 'Home' ? 0
      : ev.key === 'End' ? tabs.length - 1
        : ev.key === 'ArrowRight' ? (i + 1) % tabs.length
          : (i - 1 + tabs.length) % tabs.length;
    const btn = tabs[next];
    btn.focus();
    view.tab = btn.dataset.mkttab;
    syncTabs();
    renderList();
  });

  document.addEventListener('click', async (ev) => {
    const t = ev.target;
    if (!t || !t.closest) return;

    const addItem = t.closest('[data-mktadd]');
    if (addItem) { closePopups(); await onAddMenu(addItem.dataset.mktadd); return; }

    const tabBtn = t.closest('#mktTabs [data-mkttab]');
    if (tabBtn) { view.tab = tabBtn.dataset.mkttab; syncTabs(); renderList(); return; }

    const moreBtn = t.closest('[data-mktmore]');
    if (moreBtn) {
      const cat = moreBtn.dataset.mktmore;
      if (view.more.has(cat)) view.more.delete(cat); else view.more.add(cat);
      renderList();
      return;
    }

    const rail = t.closest('[data-mktrail]');
    if (rail) {
      const v = rail.dataset.mktrail;
      const inp = $('#inMktSearch');
      if (inp) inp.value = (inp.value === v) ? '' : v;
      view.q = inp ? inp.value : v;
      renderList();
      return;
    }

    const popBtn = t.closest('[data-mktpop]');
    if (popBtn) {
      const pop = popBtn.parentElement && popBtn.parentElement.querySelector('.mkt-pop');
      if (pop) togglePopup(popBtn, pop);
      return;
    }

    // Menü içindeki tık menüyü KAPATMAZ: iki adımlı onay ilk tıkta silahlanır,
    // ikinci tık menü açıkken gelir (eylem bitince refresh menüyü zaten kaldırır).
    const head = t.closest('.mkt-head');
    if (!head && !t.closest('.mkt-pop, .mkt-menu')) closePopups();

    const btn = t.closest('[data-mkt]');
    if (!btn) return;
    const act = btn.dataset.mkt;
    const ws = await workspaceNow(600);
    if (!ws) { info('önce çalışma alanı girin'); return; }

    if (act === 'unsource') {
      if (!arm(btn, GUARDED.unsource)) return;
      const r = await call('marketSources', ws, { removeSid: btn.dataset.sid || '' });
      if (!r || r.ok === false) { info('kaynak silinemedi: ' + ((r && r.error) || '?')); return; }
      await refresh({ waitMs: 400 });
      return;
    }

    if (act === 'openplug') {
      const d = window.remona.pluginsDir ? await window.remona.pluginsDir(ws) : null;
      const dir = d && d.ok !== false ? d.dir : '';
      if (!dir) { info('eklenti klasörü bulunamadı'); return; }
      const r = await window.remona.openPath(dir);
      info(r && r.ok === false ? 'klasör açılamadı: ' + (r.error || '?') : 'eklenti klasörü açıldı');
      return;
    }

    // Aç-kapat geri alınabilir: iki adımlı onay istemez (Kur/Kaldır/Güncelleştir ister).
    if (act === 'toggle') {
      const on = btn.dataset.on !== '1';
      const r = await call('marketEnabled', ws, btn.dataset.key, on);
      if (!r || r.ok === false) { info('değiştirilemedi: ' + ((r && r.error) || '?')); return; }
      info(`${r.key} ${on ? 'etkin' : 'pasif'}`);
      const rb0 = $('#btnPlugRefresh'); // app.js'in Kurulu eklentiler listesini tazele
      if (rb0) rb0.click();
      await refresh({ waitMs: 400 });
      return;
    }

    if (!GUARDED[act]) return;
    const label = act === 'install' && btn.dataset.kind === 'up' ? GUARDED.up : GUARDED[act];
    if (!arm(btn, label)) return;

    if (act === 'install') {
      const isUp = btn.dataset.kind === 'up';
      info(isUp ? 'güncelleniyor…' : 'kuruluyor…');
      // Kuyruk/ilerleme görünürlüğü: kurulum sürerken durum yoklanır; IPC'ye
      // yeni kanal eklenmez (marketSources yanıtındaki queue alanı okunur).
      const poll = watchInstall(ws);
      const r = await call('marketInstall', ws, btn.dataset.key, btn.dataset.sid);
      await poll;
      if (!r || r.ok === false) { info('kurulamadı: ' + ((r && r.error) || '?')); return; }
      const extra = (r.skills || []).length ? ` · beceri: ${r.skills.join(', ')}` : '';
      const ver = r.version ? ` ${r.version}` : '';
      info(`${isUp ? 'güncellendi' : 'kuruldu'}: ${r.key}${ver} (${r.kind})${extra}`);
    } else if (act === 'uninstall') {
      const r = await call('marketUninstall', ws, btn.dataset.key);
      if (!r || r.ok === false) { info('kaldırılamadı: ' + ((r && r.error) || '?')); return; }
      info(`kaldırıldı: ${r.key}`);
    }
    const rb = $('#btnPlugRefresh'); // app.js'in Kurulu eklentiler listesini tazele
    if (rb) rb.click();
    await refresh({ waitMs: 400 });
  });

  // Escape ÖNCE burada çalışır (yakalama fazı): açık bir mağaza menüsü varken
  // yayılımı durdurur, böylece Escape menüyü kapatır ve Ayarlar ekranı açık kalır
  // — ekranı kapatmak için ikinci Escape gerekir.
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    const openPop = document.querySelector('.mkt-menu:not([hidden]), .mkt-pop:not([hidden])');
    if (!openPop) return;
    const btn = openPop.parentElement && openPop.parentElement.querySelector('[aria-haspopup="menu"]');
    closePopups();
    ev.stopPropagation();
    if (btn) btn.focus();
  }, true);

  // ── bağlama ───────────────────────────────────────────────────────────────

  // ── npm kanalı etiketi (kaynak formu) ─────────────────────────────────────
  //
  // HTML'e yeni kimlik eklenmedi (kapı sözleşmesi: mevcut panel kimlikleri
  // korunur). Yer tutucu + kısa yardım satırı burada, JS ile kurulur.
  function installNpmHint() {
    const inp = $('#inMktSource');
    if (inp) inp.placeholder = 'örn. sahip/depo · https://örnek.com/marketplace.json · npm:paket@1.2.3 · C:\\pazar';
    const box = $('#mktSrcBox');
    if (!box || box.querySelector('.mkt-npm-hint')) return;
    const p = document.createElement('p');
    p.className = 'note note-flush mkt-npm-hint';
    p.innerHTML = '<b>npm kanalı:</b> <code>npm:paket@1.2.3</code> · <code>npm:@kapsam/paket@^2</code> — '
      + 'registry metadata’sı okunur, sürüm <code>engines</code> uyumuna göre seçilir, tarball <b>sha512</b> ile '
      + 'doğrulanır; uyumsuz/bozuk paket kurulmaz. Kurulum seri kuyrukta koşar, ilerleme ve log aşağıda görünür.';
    const anchor = $('#mktSources');
    if (anchor && anchor.parentNode === box) box.insertBefore(p, anchor);
    else box.appendChild(p);
  }

  function wire() {
    installNpmHint();
    if ($('#btnMktAdd')) $('#btnMktAdd').addEventListener('click', () => togglePopup($('#btnMktAdd'), $('#mktAdd')));
    // Klavye sözleşmesi (menunav.js): ↑/↓ · Home/End · Enter · Esc · Tab.
    if ($('#mktAdd') && window.RemonaMenuNav) {
      window.RemonaMenuNav.register({
        menu: $('#mktAdd'),
        trigger: $('#btnMktAdd'),
        close: () => { $('#mktAdd').hidden = true; },
      });
    }
    if ($('#btnMktAddSource')) $('#btnMktAddSource').addEventListener('click', () => addSource(($('#inMktSource') || {}).value));
    if ($('#inMktSource')) $('#inMktSource').addEventListener('keydown', (e) => { if (e.key === 'Enter') addSource($('#inMktSource').value); });
    if ($('#inMktSearch')) $('#inMktSearch').addEventListener('input', () => { view.q = $('#inMktSearch').value; renderList(); });
    if ($('#btnMktRefresh')) $('#btnMktRefresh').addEventListener('click', () => refresh());
    if ($('#btnMktSrc')) $('#btnMktSrc').addEventListener('click', () => toggleSrcBox());
    syncTabs();

    // Panel görünür olduğunda yükle (Ayarlar → Eklentiler açıldığında).
    // SEÇİCİ BİLİNÇLİ: data-spanel iki kez geçer (gezinme satırı + panel);
    // yalnız panelin hidden niteliği izlenir.
    const panel = document.querySelector('section.set-panel[data-spanel="eklentiler"]');
    if (panel && typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        if (!panel.hidden) { closePopups(); refresh({ quiet: false }); }
      }).observe(panel, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})();
