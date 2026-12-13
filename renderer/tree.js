// reMona — "Çalışma" tezgâhı: DOSYA AĞACI + DEĞİŞİKLİKLER + GÖREVLER.
//
// Neden: dock'ta tarayıcı/dosya önizlemesi/ajan/git sekmeleri vardı ama
// kullanıcı çalışma alanının AĞACINI göremiyordu; değişiklikler yalnız git
// panelinin içinde yaşıyordu; ajanların paylaştığı görev panosu (D1) yalnız
// model araçlarıyla görünürdü. "Çalışma" tezgâhı bu üç iş akışını tek sekmede
// toplar (kavram: kabuk better-sidebar sütunu — kod portu DEĞİL). Görevler alt
// görünümünün çizimi ayrı modüldedir (renderer/team-panel.js).
//
// SAHİPLİK SINIRI (sidedock.js sözleşmesi):
//   · Görünürlüğün ve sohbet kapsamının TEK sahibi `renderer/sidedock.js`tir.
//     Bu modül `hidden` yazmaz, dock'u açıp kapatmaz; yalnız İÇERİĞİ çizer.
//   · Kapsam değişince sidedock `setScope`, sohbet silinince `dropScope`
//     çağırır; burada her kapsamın kendi görünümü (alt görünüm + açılmış
//     dizinler + son okunan değişiklikler) ayrı yaşar.
//   · Çalışma alanı kökü UYDURULMAZ: sidedock'un `workspaceRoot()` değeri
//     app.js'in `resolvePath` kancasından gelir (aktif sohbetin çalışma alanı).
//
// VERİ YOLU: ağaç ANA SÜREÇTEN okunur (`tree:list` → providers/workspace-tree.js;
// yol güvenliği + bütçeler orada). Değişiklik listesi MEVCUT `git:status` ve
// `git:stats` uçlarından türetilir. Renderer git komutu üretmez, dosya sistemi
// çağırmaz; yalnız çizer.
//
// SAF YARDIMCILAR `window.RemonaTree.__test` altındadır: tools/workbench-check.mjs
// Electron olmadan bunları sınar (değişiklik türetimi, ağaç düzleştirme, yol
// normalizasyonu, git kodu eşlemesi).
'use strict';

(function (root) {
  const doc = typeof document !== 'undefined' ? document : null;

  // ── saf yardımcılar (DOM'suz; gate doğrudan bunları sınar) ────────────────

  const $test = {};

  // normalizeTreeRel — istemcinin göndereceği göreli yolu denetler. Ana süreç
  // AYNI kuralı uygular (providers/workspace-tree.js); buradaki kopya arayüzün
  // yanlış yol GÖNDERMEMESİ içindir (iki katman aynı sözleşmeyi paylaşır).
  $test.normalizeTreeRel = function normalizeTreeRel(input) {
    const raw = String(input == null ? '' : input);
    if (raw.includes('\0')) return { ok: false, error: 'nul' };
    let s = raw.trim();
    if (!s) return { ok: true, rel: '' };
    if (/^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(s) || /^[A-Za-z]:/.test(s)) return { ok: false, error: 'abs' };
    s = s.replace(/\\/g, '/');
    if (s.startsWith('/')) return { ok: false, error: 'abs' };
    const clean = [];
    for (const part of s.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') return { ok: false, error: 'outside' };
      clean.push(part);
    }
    return { ok: true, rel: clean.join('/') };
  };

  // describeCode — porcelain kod çiftini tek gösterim koduna indirger.
  // (providers/workspace-tree.js ile aynı kural; ağaç verisi kodu hazır taşır,
  // değişiklik listesi aynı kodu yapısal git:status alanlarından üretir.)
  $test.describeCode = function describeCode(index, worktree) {
    const x = String(index || ' ');
    const y = String(worktree || ' ');
    if (x === '?' && y === '?') return '??';
    if (x === '!' && y === '!') return '!!';
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) return 'U';
    if (y !== ' ' && y !== '?') return y;
    if (x !== ' ' && x !== '?') return x;
    return '';
  };

  const CODE_CLASS = {
    M: 'mod', A: 'add', D: 'del', R: 'ren', C: 'ren', U: 'conflict', T: 'type', '??': 'untracked', '!!': 'ignored',
  };
  const CODE_LABEL = {
    M: 'değişti', A: 'eklendi', D: 'silindi', R: 'adı değişti', C: 'kopyalandı',
    U: 'çakışma', T: 'tür değişti', '??': 'izlenmeyen', '!!': 'yok sayılan',
  };

  // gitClass — kod → CSS renk sınıfı (ağaç noktası + değişiklik rozeti aynı).
  $test.gitClass = (code) => CODE_CLASS[String(code || '')] || '';
  $test.gitLabel = (code) => CODE_LABEL[String(code || '')] || 'değişti';

  // formatSize — insan okur boyut (bayt → B/KB/MB).
  $test.formatSize = function formatSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + ' KB';
    return (Math.round((n / (1024 * 1024)) * 10) / 10) + ' MB';
  };

  // baseName — yolun son parçası (ayraç iki yönlü).
  $test.baseName = function baseName(p) {
    const s = String(p == null ? '' : p).replace(/[\\/]+$/, '');
    return s.split(/[\\/]/).pop() || s;
  };

  // sortTreeEntries — dizinler önce, sonra Türkçe sıralama (ağaç okunur kalsın).
  // Girdiyi DEĞİŞTİRMEZ; yeni dizi döner.
  $test.sortTreeEntries = function sortTreeEntries(entries) {
    const list = Array.isArray(entries) ? entries.slice() : [];
    list.sort((a, b) => {
      const da = a && a.type === 'dir' ? 0 : 1;
      const db = b && b.type === 'dir' ? 0 : 1;
      if (da !== db) return da - db;
      return String((a && a.name) || '').localeCompare(String((b && b.name) || ''), 'tr');
    });
    return list;
  };

  // flattenRows — görünür ağaç satırları: kök girişler + açılmış dizinlerin
  // çocukları, derinlikleriyle. `children` Map ya da { yol: {entries} } olabilir;
  // yalnız AÇILMIŞ dizinlere inilir (tembel yükleme: yüklenmemiş dizin kapalıdır).
  $test.flattenRows = function flattenRows({ rootEntries, children, expanded }) {
    const kidsOf = (relPath) => {
      const box = children instanceof Map ? children.get(relPath) : (children && children[relPath]);
      if (!box) return null;
      return Array.isArray(box) ? box : (Array.isArray(box.entries) ? box.entries : null);
    };
    const isOpen = (relPath) => (expanded instanceof Set ? expanded.has(relPath) : !!(expanded && expanded[relPath]));
    const rows = [];
    const walk = (entries, depth) => {
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (!entry || !entry.path) continue;
        const isDir = entry.type === 'dir';
        const open = isDir && isOpen(entry.path);
        rows.push({ ...entry, depth, open });
        if (open) {
          const kids = kidsOf(entry.path);
          if (kids) walk(kids, depth + 1);
          else rows.push({ placeholder: 'loading', parent: entry.path, depth: depth + 1 });
        }
      }
    };
    walk($test.sortTreeEntries(rootEntries), 0);
    return rows;
  };

  // mergeNumstat — git:stats bölümünü (worktree|staged) path→{add,del,binary}
  // eşlemesine çevirir. Eksik/bozuk istatistik sessizce boş kalır (rozet yok).
  $test.mergeNumstat = function mergeNumstat(section) {
    const map = new Map();
    if (!section || section.ok === false || !Array.isArray(section.files)) return map;
    for (const f of section.files) {
      if (!f || !f.path) continue;
      const p = String(f.path).replace(/\\/g, '/');
      map.set(p, { add: Number(f.add) || 0, del: Number(f.del) || 0, binary: f.binary === true });
    }
    return map;
  };

  // deriveChanges — `git:status` + `git:stats` yanıtlarından SAF değişiklik
  // listesi türetir. Sözleşme:
  //   { ok, error, message, repo, branch, upstream, ahead, behind,
  //     counts:{staged,unstaged,untracked}, staged:[row], worktree:[row],
  //     total, clean }
  //   row = { path, name, code, label, add, del, binary }
  // Sahne listesi: `staged:true` olanlar; çalışma listesi: `unstaged` ya da
  // `untracked` olanlar (bir dosya İKİ listede de görünebilir — git paneliyle
  // aynı sözleşme). İzlenmeyen dosyanın numstat'ı olmaz: +0/-0 ve "yeni".
  $test.deriveChanges = function deriveChanges(status, stats) {
    const empty = {
      ok: true, error: '', message: '', repo: true, branch: '', upstream: '',
      ahead: 0, behind: 0, counts: { staged: 0, unstaged: 0, untracked: 0 },
      staged: [], worktree: [], total: 0, clean: true,
    };
    if (!status || typeof status !== 'object') {
      return { ...empty, ok: false, error: 'nodir', message: 'Çalışma alanı seçilmedi', repo: false, branch: '' };
    }
    if (status.ok === false) {
      return { ...empty, ok: false, error: String(status.error || 'fail'), message: String(status.message || 'Git durumu okunamadı'), repo: false };
    }
    const out = {
      ...empty,
      repo: status.repo !== false,
      branch: String(status.branch || ''),
      upstream: String(status.upstream || ''),
      ahead: Number(status.ahead) || 0,
      behind: Number(status.behind) || 0,
      counts: {
        staged: Number(status.counts && status.counts.staged) || 0,
        unstaged: Number(status.counts && status.counts.unstaged) || 0,
        untracked: Number(status.counts && status.counts.untracked) || 0,
      },
    };
    const files = Array.isArray(status.files) ? status.files : [];
    out.repo = status.repo !== false;
    // Depo değilse (ok:true, repo:false) liste boş ve "temiz" görünür; arayüz
    // repo:false görünce "git deposu değil" yazar.
    const stageStat = stats && stats.staged ? $test.mergeNumstat(stats.staged) : new Map();
    const workStat = stats && stats.worktree ? $test.mergeNumstat(stats.worktree) : new Map();
    const row = (f, code, statMap) => {
      const p = String(f.path || '');
      const pn = p.replace(/\\/g, '/');
      const st = statMap.get(pn) || { add: 0, del: 0, binary: false };
      return {
        path: p,
        name: $test.baseName(p),
        code,
        label: f.label ? String(f.label) : $test.gitLabel(code),
        add: st.add, del: st.del, binary: st.binary,
      };
    };
    for (const f of files) {
      if (!f || !f.path) continue;
      const code = f.untracked ? '??' : $test.describeCode(f.index, f.worktree);
      if (f.staged === true) out.staged.push(row(f, code, stageStat));
      if (f.untracked === true || f.unstaged === true) out.worktree.push(row(f, f.untracked ? '??' : code, workStat));
    }
    const byPath = (a, b) => String(a.path).localeCompare(String(b.path), 'tr');
    out.staged.sort(byPath);
    out.worktree.sort(byPath);
    out.total = out.staged.length + out.worktree.length;
    out.clean = files.length === 0;
    return out;
  };

  // countChanges — rozet sayısı: değişen dosya sayısı (ayrı sahneler sayılmaz).
  $test.countChanges = function countChanges(status) {
    if (!status || status.ok === false || !Array.isArray(status.files)) return 0;
    return status.files.length;
  };

  // branchLine — dal satırı metni (saf; arayüz ve test aynı metni görsün).
  $test.branchLine = function branchLine(ch) {
    if (!ch || ch.ok === false || ch.repo === false) return '';
    let s = ch.branch ? String(ch.branch) : 'HEAD';
    if (ch.ahead > 0) s += ' ↑' + ch.ahead;
    if (ch.behind > 0) s += ' ↓' + ch.behind;
    return s;
  };

  const __test = $test;

  // ── DOM tarafı ────────────────────────────────────────────────────────────

  const MAX_ROWS = 4000;          // çizim tavanı (ana süreç 4000 zaten sınırlar)
  const MAX_CHANGE_ROWS = 800;    // değişiklik listesinde tek seferde çizilen satır

  const views = new Map();        // kapsam kimliği → görünüm
  let scope = 'default';
  let bound = false;
  const hydrating = new Set();    // yüklenmekte olan dizinler ("scopeKey|rel")

  function el(id) { return doc ? doc.getElementById(id) : null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  const icon = (name, size) => (root.RemonaIcons ? root.RemonaIcons.svg(name, size) : '');

  function newView(key) {
    return {
      key,
      sub: 'files',            // 'files' | 'changes' | 'tasks'
      workspace: '',           // çözülen çalışma alanı kökü
      children: new Map(),     // göreli dizin yolu → { entries, truncated, warnings }
      expanded: new Set(),     // açılmış dizinler (göreli yollar)
      errors: new Map(),       // göreli dizin yolu → hata metni
      hidden: false,           // node_modules/.git gösterilsin mi
      status: null,            // son okunan git:status (rozet için)
      changes: null,           // türetilmiş değişiklik listesi
      changesError: '',
      changesLoading: false,
      filesLoading: false,
    };
  }

  function view(key) {
    const k = String(key || scope || 'default').trim() || 'default';
    let v = views.get(k);
    if (!v) { v = newView(k); views.set(k, v); }
    return v;
  }
  const cur = () => view(scope);

  // workspaceRoot — aktif sohbetin çalışma alanı. Kaynak sidedock'tur:
  // app.js `resolvePath` kancası göreli yolu aktif çalışma alanına çözer.
  function workspaceRoot() {
    const sd = root.RemonaSideDock;
    if (!sd || typeof sd.workspaceRoot !== 'function') return '';
    try { return String(sd.workspaceRoot() || ''); } catch { return ''; }
  }

  function sdCall(name, ...args) {
    const api = root.remona;
    if (!api || typeof api[name] !== 'function') {
      return Promise.resolve({ ok: false, error: 'unsupported', message: 'Bu sürümde desteklenmiyor' });
    }
    try { return Promise.resolve(api[name](...args)); } catch (e) {
      return Promise.resolve({ ok: false, error: 'fail', message: String((e && e.message) || e) });
    }
  }

  // ── çizim: dosyalar ───────────────────────────────────────────────────────

  function rowGit(entry) {
    const code = String((entry && entry.git) || '');
    if (!code) return '';
    return `<span class="wb-git wb-g-${esc($test.gitClass(code))}" title="${esc($test.gitLabel(code))}">${esc(code)}</span>`;
  }

  function paintFiles() {
    const v = cur();
    const box = el('wbTree');
    const rootBox = el('wbRoot');
    const info = el('wbInfo');
    if (!box) return;

    if (!v.workspace) {
      box.innerHTML = '<div class="wb-empty">Çalışma alanı seçilmedi. Üst çubuktaki klasör düğmesinden bir çalışma alanı açın.</div>';
      if (rootBox) { rootBox.textContent = ''; rootBox.title = ''; }
      if (info) info.textContent = '';
      return;
    }
    if (rootBox) {
      rootBox.textContent = $test.baseName(v.workspace);
      rootBox.title = v.workspace;
    }

    const rootBoxData = v.children.get('');
    if (!rootBoxData) {
      box.innerHTML = v.errors.get('')
        ? `<div class="wb-empty wb-err">${esc(v.errors.get(''))}</div>`
        : '<div class="wb-empty">Yükleniyor…</div>';
      if (info) info.textContent = '';
      return;
    }

    const rows = $test.flattenRows({
      rootEntries: rootBoxData.entries,
      children: v.children,
      expanded: v.expanded,
    }).slice(0, MAX_ROWS);

    const html = rows.map((row) => {
      if (row.placeholder === 'loading') {
        return `<div class="wb-row wb-loading" style="padding-left:${10 + row.depth * 14}px"><span class="wb-name wb-dim">Yükleniyor…</span></div>`;
      }
      const pad = 10 + row.depth * 14;
      const isDir = row.type === 'dir';
      const cls = 'wb-row' + (isDir ? ' wb-dir' : '') + (row.type === 'link' ? ' wb-link' : '');
      const label = isDir
        ? `<span class="wb-chev${row.open ? ' on' : ''}">${icon('chevron', 11)}</span>`
        : '';
      const attrs = isDir
        ? `data-wb-toggle="${esc(row.path)}" aria-expanded="${row.open ? 'true' : 'false'}"`
        : (row.type === 'link'
          ? `data-wb-link="${esc(row.path)}" aria-disabled="true" title="Sembolik bağ izlenmez"`
          : `data-wb-open="${esc(row.path)}"`);
      const tag = row.type === 'link' ? 'div' : 'button';
      const type = row.type === 'link' ? ' role="treeitem"' : ' type="button" role="treeitem"';
      const size = row.type === 'file' && row.size ? `<span class="wb-size">${esc($test.formatSize(row.size))}</span>` : '';
      return `<${tag} class="${cls}" style="padding-left:${pad}px" ${attrs}${type} title="${esc(row.path)}">
        ${label}<span class="wb-name">${esc(row.name)}</span>${size}${rowGit(row)}
      </${tag}>`;
    }).join('');

    const truncated = !!rootBoxData.truncated || rows.length >= MAX_ROWS;
    box.innerHTML = html || '<div class="wb-empty">Klasör boş.</div>';

    if (info) {
      const n = rootBoxData.entries.length;
      const warn = truncated ? ' · liste bütçesi doldu (ilk ' + n + ' giriş)' : '';
      const hid = v.hidden ? 'gizliler açık' : 'node_modules/.git gizli';
      info.textContent = `${n} giriş · ${hid}${warn}`;
    }
  }

  // ── çizim: değişiklikler ──────────────────────────────────────────────────

  function changeRowHTML(row) {
    const stat = row.binary
      ? '<span class="wb-binary">ikili</span>'
      : `<span class="wb-add">+${row.add}</span><span class="wb-del">−${row.del}</span>`;
    return `<button type="button" class="wb-chg" data-wb-open="${esc(row.path)}" title="${esc(row.path)}">
      <span class="wb-git wb-g-${esc($test.gitClass(row.code))}" title="${esc(row.label)}">${esc(row.code)}</span>
      <span class="wb-chg-path">${esc(row.name)}</span>
      <span class="wb-chg-dir">${esc(row.path.slice(0, Math.max(0, row.path.length - row.name.length)).replace(/[\\/]$/, ''))}</span>
      <span class="wb-grow"></span>${stat}
    </button>`;
  }

  function paintChanges() {
    const v = cur();
    const box = el('wbChangesBody');
    const info = el('wbInfo');
    if (!box) return;

    if (!v.workspace) {
      box.innerHTML = '<div class="wb-empty">Çalışma alanı seçilmedi. Üst çubuktaki klasör düğmesinden bir çalışma alanı açın.</div>';
      if (info) info.textContent = '';
      return;
    }
    if (v.changesLoading && !v.changes) {
      box.innerHTML = '<div class="wb-empty">Git durumu okunuyor…</div>';
      if (info) info.textContent = '';
      return;
    }
    const ch = v.changes;
    if (!ch) {
      box.innerHTML = v.changesError
        ? `<div class="wb-empty wb-err">${esc(v.changesError)}</div>`
        : '<div class="wb-empty">Henüz okunmadı.</div>';
      if (info) info.textContent = '';
      return;
    }
    if (ch.ok === false) {
      const msg = ch.message || ch.error || 'Git durumu okunamadı';
      box.innerHTML = `<div class="wb-empty wb-err">${esc(msg)}</div>`;
      if (info) info.textContent = '';
      return;
    }
    if (ch.repo === false) {
      box.innerHTML = '<div class="wb-empty">Bu çalışma alanı bir git deposu değil. Değişiklik listesi için depoyu başlatın.</div>';
      if (info) info.textContent = '';
      return;
    }

    const branch = $test.branchLine(ch);
    const head = `<div class="wb-chg-head">
      <span class="wb-branch" title="Geçerli dal">${icon('branch', 12)}<b>${esc(branch || 'HEAD')}</b></span>
      <span class="wb-grow"></span>
      <span class="wb-count" title="Sahnedeki dosya">sahne ${ch.staged.length}</span>
      <span class="wb-count" title="Çalışma ağacındaki dosya">çalışma ${ch.worktree.length}</span>
    </div>`;

    const section = (title, rows) => {
      if (!rows.length) {
        return `<div class="wb-sec"><div class="wb-sec-head">${esc(title)} <span class="wb-count">0</span></div>
          <div class="wb-sec-empty">Değişiklik yok.</div></div>`;
      }
      const shown = rows.slice(0, MAX_CHANGE_ROWS);
      const more = rows.length > shown.length
        ? `<div class="wb-sec-empty">+${rows.length - shown.length} dosya daha — liste bütçesi.</div>` : '';
      return `<div class="wb-sec"><div class="wb-sec-head">${esc(title)} <span class="wb-count">${rows.length}</span></div>
        ${shown.map(changeRowHTML).join('')}${more}</div>`;
    };

    box.innerHTML = head
      + (ch.clean
        ? '<div class="wb-empty">Çalışma ağacı temiz — değişiklik yok.</div>'
        : section('Sahne', ch.staged) + section('Çalışma ağacı', ch.worktree));

    if (info) {
      const c = ch.counts || {};
      info.textContent = `sahne ${c.staged || 0} · çalışma ${(c.unstaged || 0) + (c.untracked || 0)} · izlenmeyen ${c.untracked || 0}`;
    }
  }

  function paintTabs() {
    const v = cur();
    const SUBS = ['files', 'changes', 'tasks'];
    for (const sub of SUBS) {
      const id = sub === 'files' ? 'wbTabFiles' : (sub === 'changes' ? 'wbTabChanges' : 'wbTabTasks');
      const on = v.sub === sub;
      const b = el(id);
      if (!b) continue;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      // Roving tabindex (tab-contract kuralı): şerit TEK duraktır. Sekme
      // değişince odak durağı da yeni sekmeye taşınır; aksi hâlde Tab tuşu
      // şeritte her sekmede takılır ve ekran okuyucu seçili görünümü okuyamaz.
      b.setAttribute('tabindex', on ? '0' : '-1');
    }
    const box = { files: el('wbFiles'), changes: el('wbChanges'), tasks: el('wbTasks') };
    for (const [sub, pane] of Object.entries(box)) if (pane) pane.hidden = v.sub !== sub;
  }

  // paintTasks — Görevler alt görünümü. Çizim sahibi renderer/team-panel.js'tir
  // (salt-okur; veri team:state'ten). tree.js yalnız "görünüme girdi" der:
  // periyodik tazeleme yok, panel açılışı + elle "Yenile" var.
  function paintTasks() {
    const box = el('wbTasksBody');
    if (!box) return;
    const panel = root.RemonaTeamPanel;
    if (panel && typeof panel.onEnter === 'function') {
      try { panel.onEnter(); } catch { /* pano çizilemedi: boş kutu kalır */ }
    } else if (!box.innerHTML.trim()) {
      box.innerHTML = '<div class="tp-empty tp-err">Görev paneli yüklenmedi (team-panel.js).</div>';
    }
  }

  function paint() {
    paintTabs();
    const v = cur();
    if (v.sub === 'files') paintFiles();
    else if (v.sub === 'changes') paintChanges();
    else paintTasks();
  }

  // ── veri yükleme ──────────────────────────────────────────────────────────

  // loadDir — tek dizini (göreli yol) ana süreçten okur ve çocukları önbelleğe
  // alır. `force` önbelleği atlar; aynı dizin iki kez istenmez (hydrating).
  function loadDir(relPath, force) {
    const v = cur();
    const rel = String(relPath || '');
    if (!v.workspace) return Promise.resolve(false);
    const key = v.key + '|' + rel;
    if (hydrating.has(key)) return Promise.resolve(false);
    if (!force && v.children.has(rel)) return Promise.resolve(true);
    hydrating.add(key);
    if (rel === '') v.filesLoading = true;
    if (v.sub === 'files') paint();
    return sdCall('treeList', v.workspace, rel, { showHidden: v.hidden }).then((r) => {
      hydrating.delete(key);
      // Yanıt bu kapsama mı ait? (sohbet değiştiyse çizim başka kapsama düşerdi)
      const now = cur();
      if (now.key !== v.key) return false;
      if (rel === '') now.filesLoading = false;
      if (!r || r.ok !== true) {
        now.errors.set(rel, (r && (r.message || r.error)) || 'Liste alınamadı');
        now.children.delete(rel);
        if (scope === now.key) paint();
        return false;
      }
      now.errors.delete(rel);
      now.children.set(rel, {
        entries: Array.isArray(r.entries) ? r.entries : [],
        truncated: r.truncated === true,
        warnings: Array.isArray(r.warnings) ? r.warnings : [],
      });
      if (scope === now.key) paint();
      return true;
    }).catch((e) => {
      hydrating.delete(key);
      const now = cur();
      if (rel === '') now.filesLoading = false;
      now.errors.set(rel, String((e && e.message) || e));
      if (scope === now.key) paint();
      return false;
    });
  }

  // reloadVisible — kök + açılmış dizinleri tazeler (yenile düğmesi / panele
  // giriş). Açılmış dizinler KORUNUR: kullanıcı konumunu kaybetmez.
  function reloadVisible() {
    const v = cur();
    v.children.clear();
    v.errors.clear();
    const dirs = [''];
    for (const p of v.expanded) dirs.push(p);
    // Sıralı yükleme: aynı anda N IPC çağrısı ana süreci boğmasın.
    let chain = Promise.resolve();
    for (const d of dirs) chain = chain.then(() => loadDir(d, true));
    return chain;
  }

  function loadChanges() {
    const v = cur();
    v.changesLoading = true;
    if (scope === v.key) paint();
    const ws = v.workspace;
    return Promise.all([
      sdCall('gitStatus', ws),
      sdCall('gitStats', ws),
    ]).then(([status, stats]) => {
      const now = cur();
      if (now.key !== v.key) return;
      now.changesLoading = false;
      now.status = status && typeof status === 'object' ? status : null;
      now.changesError = '';
      now.changes = $test.deriveChanges(now.status, stats);
      if (now.changes && now.changes.ok === false && !now.changes.message) now.changesError = String(now.changes.error || '');
      if (root.RemonaSideDock && typeof root.RemonaSideDock.refresh === 'function') {
        try { root.RemonaSideDock.refresh(); } catch { /* rozet tazelenemedi */ }
      }
      if (scope === now.key) paint();
    }).catch((e) => {
      const now = cur();
      now.changesLoading = false;
      now.changesError = String((e && e.message) || e);
      if (scope === now.key) paint();
    });
  }

  // ── yaşam döngüsü ─────────────────────────────────────────────────────────

  function refresh(force) {
    const v = cur();
    v.workspace = workspaceRoot();
    if (!v.workspace) { paint(); return Promise.resolve(); }
    return v.sub === 'files' ? reloadVisible() : loadChanges();
    void force;
  }

  function setSub(sub) {
    const v = cur();
    v.sub = sub === 'changes' ? 'changes' : (sub === 'tasks' ? 'tasks' : 'files');
    paint();
    if (!v.workspace) v.workspace = workspaceRoot();
    if (v.sub === 'files') reloadVisible();
    else if (v.sub === 'changes') loadChanges();
    else {
      const panel = root.RemonaTeamPanel;
      if (panel && typeof panel.refresh === 'function') {
        try { panel.refresh(true); } catch { /* pano yok */ }
      }
    }
  }

  function toggleDir(relPath) {
    const v = cur();
    const dir = String(relPath || '');
    if (!dir) return;
    if (v.expanded.has(dir)) {
      v.expanded.delete(dir);
      paint();
      return;
    }
    v.expanded.add(dir);
    paint();
    if (!v.children.has(dir)) loadDir(dir, false);
  }

  function openEntry(relPath) {
    const p = String(relPath || '').trim();
    if (!p) return;
    const sd = root.RemonaSideDock;
    if (sd && typeof sd.openFile === 'function') {
      Promise.resolve(sd.openFile(p)).catch(() => {});
    }
  }

  // onEnter — dock "Çalışma" sekmesini öne aldı: içerik tazelenir.
  // Görünürlük/kapsam sahipliği sidedock'ta kalır; burada yalnız VERİ tazelenir.
  function onEnter() {
    bind();
    const v = cur();
    v.workspace = workspaceRoot();
    if (v.sub === 'files') reloadVisible();
    else if (v.sub === 'changes') loadChanges();
    else paintTasks();
  }

  function onLeave() { /* içerik bellekte yaşar: geri dönünce tazelenir */ }

  function setScope(key) {
    scope = String(key || 'default').trim() || 'default';
    const v = view(scope);
    // Görev panosu da kapsam başına yaşar: başka sohbetin panosu miras alınmaz.
    const team = root.RemonaTeamPanel;
    if (team && typeof team.setScope === 'function') {
      try { team.setScope(v.key); } catch { /* pano kapsamı kurulamadı */ }
    }
    paint();
    const sd = root.RemonaSideDock;
    if (sd && typeof sd.isActive === 'function') {
      let active = false;
      try { active = sd.isActive('workbench') === true; } catch { active = false; }
      if (!active) return;
      v.workspace = workspaceRoot();
      if (v.sub === 'files') reloadVisible();
      else if (v.sub === 'changes') loadChanges();
      else paintTasks();
    }
  }

  function dropScope(key) {
    const k = String(key || '').trim();
    if (!k) return;
    views.delete(k);
    const team = root.RemonaTeamPanel;
    if (team && typeof team.dropScope === 'function') {
      try { team.dropScope(k); } catch { /* pano zaten düşer */ }
    }
  }

  function badge() {
    const v = cur();
    if (!v.status) return 0;
    return $test.countChanges(v.status);
  }

  function state() {
    const v = cur();
    return {
      scope: v.key,
      sub: v.sub,
      workspace: v.workspace,
      expanded: Array.from(v.expanded),
      dirs: v.children.size,
      hidden: v.hidden,
      changes: v.changes
        ? { ok: v.changes.ok, repo: v.changes.repo, total: v.changes.total, branch: v.changes.branch }
        : null,
      badge: badge(),
    };
  }

  // ── bağlama ───────────────────────────────────────────────────────────────

  function bind() {
    if (bound || !doc) return;
    bound = true;

    // Alt görünüm sekmeleri (Dosyalar · Değişiklikler · Görevler): tıklama
    // seçili görünümü değiştirir. Üçüncü sekme (Görevler) D4b'de eklendi;
    // dinleyiciler TEK yerde kalsın diye kimlik → görünüm eşlemesi burada.
    const TAB_SUB = { wbTabFiles: 'files', wbTabChanges: 'changes', wbTabTasks: 'tasks' };
    for (const [id, sub] of Object.entries(TAB_SUB)) {
      const b = el(id);
      if (!b) continue;
      b.addEventListener('click', () => setSub(sub));
    }
    const refreshBtn = el('wbRefresh');
    if (refreshBtn) refreshBtn.addEventListener('click', () => refresh(true));
    const closeBtn = el('wbClose');
    if (closeBtn) closeBtn.addEventListener('click', () => {
      const sd = root.RemonaSideDock;
      if (sd && typeof sd.leave === 'function') sd.leave('workbench');
    });
    const hiddenBtn = el('wbHidden');
    if (hiddenBtn) {
      hiddenBtn.addEventListener('click', () => {
        const v = cur();
        v.hidden = !v.hidden;
        hiddenBtn.setAttribute('aria-pressed', v.hidden ? 'true' : 'false');
        hiddenBtn.classList.toggle('on', v.hidden);
        reloadVisible();
      });
    }

    // Alt görünüm şeridi (role="tablist") klavye sözleşmesi: ←/→ · Home/End ·
    // roving tabindex paintTabs'ta güncellenir (tab-contract kapısı).
    const seg = doc.querySelector('.wb-seg');
    if (seg) {
      const SUBS = ['files', 'changes', 'tasks'];
      seg.addEventListener('keydown', (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const i = SUBS.indexOf(cur().sub);
        let next = '';
        if (e.key === 'ArrowRight') next = SUBS[(i + 1 + SUBS.length) % SUBS.length];
        else if (e.key === 'ArrowLeft') next = SUBS[(i - 1 + SUBS.length) % SUBS.length];
        else if (e.key === 'Home') next = SUBS[0];
        else if (e.key === 'End') next = SUBS[SUBS.length - 1];
        if (!next) return;
        e.preventDefault();
        setSub(next);
        const btn = el(next === 'files' ? 'wbTabFiles' : (next === 'changes' ? 'wbTabChanges' : 'wbTabTasks'));
        if (btn) btn.focus();
      });
    }

    const tree = el('wbTree');
    if (tree) {
      tree.addEventListener('click', (e) => {
        const tog = e.target.closest && e.target.closest('[data-wb-toggle]');
        if (tog) { toggleDir(tog.getAttribute('data-wb-toggle')); return; }
        const open = e.target.closest && e.target.closest('[data-wb-open]');
        if (open) { openEntry(open.getAttribute('data-wb-open')); }
      });
      tree.addEventListener('keydown', (e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const row = e.target && e.target.closest ? e.target.closest('[data-wb-toggle]') : null;
        if (!row) return;
        const rel = row.getAttribute('data-wb-toggle');
        if (e.key === 'ArrowRight' && row.getAttribute('aria-expanded') !== 'true') { e.preventDefault(); toggleDir(rel); }
        else if (e.key === 'ArrowLeft' && row.getAttribute('aria-expanded') === 'true') { e.preventDefault(); toggleDir(rel); }
      });
    }

    const changes = el('wbChangesBody');
    if (changes) {
      changes.addEventListener('click', (e) => {
        const open = e.target.closest && e.target.closest('[data-wb-open]');
        if (open) openEntry(open.getAttribute('data-wb-open'));
      });
    }
  }

  const api = {
    onEnter,
    onLeave,
    setScope,
    dropScope,
    refresh: () => refresh(true),
    badge,
    state,
    __test,
  };
  root.RemonaTree = api;
  // Node'da (tools/workbench-check.mjs) saf yardımcılar doğrudan require edilir:
  // DOM katmanı hiç kurulmaz — kapı Electron'suz koşar.
  if (typeof module === 'object' && module && module.exports) module.exports = __test;

  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bind, { once: true });
    else bind();
  }
})(typeof window !== 'undefined' ? window : globalThis);
