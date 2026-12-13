// reMona — "Görevler" paneli: paylaşılan görev panosunun SALT-OKUR görünümü.
//
// Neden: D1 ile ajanlar arasında paylaşılan bir görev panosu doğdu
// (providers/team-board.js; model araçları team_task_*). Pano yalnız model
// araçlarıyla görünürken kullanıcı "kim neyi yapıyor, ne bekliyor, hangi
// dosyalar çakışıyor" sorusunu yanıtlayamıyordu. Bu panel o soruyu tek bakışta
// yanıtlar.
//
// SINIRLAR (sözleşme):
//   · SALT-OKUR: pano üzerinde HİÇBİR yazma eylemi yoktur (claim/complete/edit
//     model araçlarının işidir). Panel yalnız `team:state` okur.
//   · TOKEN DİSİPLİNİ: periyodik tazeleme YOK. Veri panel görünüme gelince ve
//     kullanıcı "Yenile"ye basınca okunur; 3 sn içindeki tekrar açılış önbelleği
//     kullanır (sekme gidip gelirken gereksiz IPC olmasın).
//   · Görünürlük/kapsam sahibi sidedock.js + renderer/tree.js'tir: bu modül
//     `hidden` yazmaz; tree.js alt görünümü açtığında `onEnter()` çağırır.
//   · D1 dosyalarına DOKUNMAZ: panoyu yalnız `window.remona.teamState(ws)` ile
//     okur (kanal sahibi ana süreçtir).
//
// Saf türetim `window.RemonaTeamPanel.__test` altındadır:
// tools/workbench-check.mjs durum sıralaması, bağımlılık metni, uyarı türetimi
// ve boş durum iddialarını Electron'suz sınar.
'use strict';

(function (root) {
  const doc = typeof document !== 'undefined' ? document : null;

  // ── saf yardımcılar ───────────────────────────────────────────────────────

  const $test = {};

  // GÖRÜNÜM sırası: süren iş en üstte, sonra bekleyenler, en sonda bitenler.
  // (Pano şemasındaki durum listesinden AYRIDIR; bu bir sıralama tercihidir.)
  const STATUS_ORDER = ['in_progress', 'pending', 'completed'];
  const STATUS_LABEL = { pending: 'bekliyor', in_progress: 'sürüyor', completed: 'bitti' };
  const STATUS_CLASS = { pending: 'wait', in_progress: 'run', completed: 'done' };

  // statusRank — durum sırası: süren iş listenin BAŞINDA (kullanıcı önce onu
  // görür), sonra bekleyenler, en sonda bitenler. Bilinmeyen durum sona düşer
  // (ileri sürüm uyumluluğu: çökmez, görünür kalır).
  $test.statusRank = function statusRank(status) {
    const i = STATUS_ORDER.indexOf(String(status || ''));
    return i < 0 ? STATUS_ORDER.length : i;
  };
  $test.statusLabel = (status) => STATUS_LABEL[String(status || '')] || 'bilinmiyor';
  $test.statusClass = (status) => STATUS_CLASS[String(status || '')] || 'unknown';

  // taskNumber — `task-<n>` kimliğinin sayısı (sıralama için; biçimsizde 0).
  $test.taskNumber = function taskNumber(id) {
    const m = /^task-([0-9]+)$/.exec(String(id == null ? '' : id));
    return m ? Number(m[1]) : 0;
  };

  // sortTasks — durum sırası, eşitlikte id numarası (kararlı liste). Girdiyi
  // DEĞİŞTİRMEZ. Tombstone'lar listeye hiç girmemeli (çağıran süzer).
  $test.sortTasks = function sortTasks(tasks) {
    const list = Array.isArray(tasks) ? tasks.slice() : [];
    list.sort((a, b) => {
      const ra = $test.statusRank(a && a.status);
      const rb = $test.statusRank(b && b.status);
      if (ra !== rb) return ra - rb;
      return $test.taskNumber(a && a.id) - $test.taskNumber(b && b.id);
    });
    return list;
  };

  // dependencyText — bağımlılıkların okunur metni: "task-1 (bitti), task-2
  // (sürüyor)". Pano dışında kalan (silinmiş/bilinmeyen) bağımlılık "(yok)"
  // diye AÇIKÇA yazılır — sessizce yutulmaz. Boşsa ''.
  $test.dependencyText = function dependencyText(task, byId) {
    const deps = task && Array.isArray(task.dependsOn) ? task.dependsOn : [];
    if (!deps.length) return '';
    const map = byId instanceof Map ? byId : new Map();
    return deps.map((id) => {
      const dep = map.get(String(id));
      return dep ? id + ' (' + $test.statusLabel(dep.status) + ')' : id + ' (yok)';
    }).join(', ');
  };

  // blockedReason — `pending` görevin neden BAŞLAYAMADIĞI (bitti değilse
  // bağımlılık bekliyor). Sürüyor/bitti görevde ''.
  $test.blockedReason = function blockedReason(task, byId) {
    if (!task || task.status !== 'pending') return '';
    const deps = Array.isArray(task.dependsOn) ? task.dependsOn : [];
    if (!deps.length) return '';
    const map = byId instanceof Map ? byId : new Map();
    const waiting = deps.filter((id) => {
      const dep = map.get(String(id));
      return !dep || dep.status !== 'completed';
    });
    if (!waiting.length) return '';
    return 'bağımlılık bekliyor: ' + waiting.map((id) => {
      const dep = map.get(String(id));
      return dep ? id + ' (' + $test.statusLabel(dep.status) + ')' : id + ' (yok)';
    }).join(', ');
  };

  // warningText — write-scope çakışması uyarısının tek satırlık metni.
  // UYARI ASLA ENGEL DEĞİLDİR; metin bunu açıkça söyler.
  $test.warningText = function warningText(w) {
    if (!w) return '';
    const a = String(w.a || '?');
    const b = String(w.b || '?');
    const pa = String(w.pathA || '');
    const pb = String(w.pathB || '');
    const scope = pa && pb ? ' (' + pa + ' ↔ ' + pb + ')' : '';
    return a + ' ↔ ' + b + ': yazma kapsamı çakışıyor' + scope + ' — uyarı, engel değil.';
  };

  // whenText — "son güncelleme" kısa metni (saf; `now` dışarıdan verilir).
  $test.whenText = function whenText(ts, now) {
    const at = Number(ts) || 0;
    if (!at) return '';
    const diff = Math.max(0, (Number(now) || Date.now()) - at);
    if (diff < 60000) return 'az önce';
    if (diff < 3600000) return Math.floor(diff / 60000) + ' dk önce';
    if (diff < 86400000) return Math.floor(diff / 3600000) + ' sa önce';
    return Math.floor(diff / 86400000) + ' gün önce';
  };

  // deriveBoard — `team:state` yanıtını SAF görünüm modeline çevirir:
  //   { ok, error, message, workspace, rows:[row], warnings:[{…, text}],
  //     counts:{total, pending, inProgress, completed}, limits, empty, updatedAt }
  // Tomstone (deleted:true) satırları GİZLENİR (pano tarih tutar, panel aktif
  // işi gösterir). Satır: {id, subject, status, statusLabel, statusClass, owner,
  // ownerText, revision, revisionText, depText, blocked, writeScopes, updatedAt,
  // whenText}
  $test.deriveBoard = function deriveBoard(res, now) {
    const base = {
      ok: true, error: '', message: '', workspace: '',
      rows: [], warnings: [], counts: { total: 0, pending: 0, inProgress: 0, completed: 0 },
      limits: null, empty: true, updatedAt: 0,
    };
    if (!res || typeof res !== 'object') {
      return { ...base, ok: false, error: 'nodata', message: 'Görev panosu okunamadı', empty: true };
    }
    if (res.ok === false) {
      return { ...base, ok: false, error: String(res.error || 'fail'), message: String(res.message || 'Görev panosu okunamadı') };
    }
    const all = Array.isArray(res.tasks) ? res.tasks : [];
    const tasks = all.filter((t) => t && !t.deleted && typeof t === 'object');
    const byId = new Map();
    for (const t of tasks) if (t.id) byId.set(String(t.id), t);
    const counts = { total: tasks.length, pending: 0, inProgress: 0, completed: 0 };
    const rows = $test.sortTasks(tasks).map((t) => {
      const status = String(t.status || 'pending');
      if (status === 'pending') counts.pending += 1;
      else if (status === 'in_progress') counts.inProgress += 1;
      else if (status === 'completed') counts.completed += 1;
      const owner = t.owner == null ? '' : String(t.owner);
      const revision = Number(t.revision) || 1;
      return {
        id: String(t.id || ''),
        subject: String(t.subject || '(konusuz görev)'),
        status,
        statusLabel: $test.statusLabel(status),
        statusClass: $test.statusClass(status),
        owner,
        ownerText: owner ? 'sahip: ' + owner : 'sahipsiz',
        revision,
        revisionText: 'rev ' + revision,
        depText: $test.dependencyText(t, byId),
        blocked: $test.blockedReason(t, byId),
        writeScopes: Array.isArray(t.writeScopes) ? t.writeScopes.map(String) : [],
        updatedAt: Number(t.updatedAt) || 0,
        whenText: $test.whenText(t.updatedAt, now),
      };
    });
    const warnings = (Array.isArray(res.warnings) ? res.warnings : [])
      .filter((w) => w && typeof w === 'object')
      .map((w) => ({ ...w, text: $test.warningText(w) }));
    return {
      ...base,
      workspace: String(res.workspace || ''),
      rows,
      warnings,
      counts,
      limits: res.limits && typeof res.limits === 'object' ? res.limits : null,
      empty: rows.length === 0,
      updatedAt: now || Date.now(),
    };
  };

  // limitsText — alt çubuk tavan metni ("256 görev · subject ≤200 …").
  $test.limitsText = function limitsText(limits) {
    if (!limits || typeof limits !== 'object') return '';
    const parts = [];
    if (Number(limits.maxTasks)) parts.push(Number(limits.maxTasks) + ' görev');
    if (Number(limits.subjectChars)) parts.push('subject ≤' + Number(limits.subjectChars));
    if (Number(limits.dependsOnMax)) parts.push('bağımlılık ≤' + Number(limits.dependsOnMax));
    if (!parts.length) return '';
    return 'tavan: ' + parts.join(' · ');
  };

  const __test = $test;

  // ── DOM ───────────────────────────────────────────────────────────────────

  const REFRESH_MS = 3000;      // sekme gidip gelirken tekrar IPC olmasın
  const EMPTY_TEXT = 'Panoda görev yok. Ajanlar `team_task_create` ile görev açtığında burada görünür; bu panel salt-okurdur.';

  let mounted = false;
  let scopeKey = 'default';
  let lastFetchAt = 0;
  let loading = false;
  let data = null;              // deriveBoard çıktısı
  let error = '';
  let fetchedScope = '';

  function el(id) { return doc ? doc.getElementById(id) : null; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  const icon = (name, size) => (root.RemonaIcons ? root.RemonaIcons.svg(name, size) : '');

  function workspaceRoot() {
    const sd = root.RemonaSideDock;
    if (!sd || typeof sd.workspaceRoot !== 'function') return '';
    try { return String(sd.workspaceRoot() || ''); } catch { return ''; }
  }

  function fetchState(force) {
    if (loading) return Promise.resolve();
    const ws = workspaceRoot();
    const box = el('wbTasksBody');
    if (!ws) {
      error = 'Çalışma alanı seçilmedi. Üst çubuktaki klasör düğmesinden bir çalışma alanı açın.';
      data = null;
      paint();
      return Promise.resolve();
    }
    if (!force && data && fetchedScope === scopeKey && Date.now() - lastFetchAt < REFRESH_MS) {
      paint();
      return Promise.resolve();
    }
    const api = root.remona;
    if (!api || typeof api.teamState !== 'function') {
      error = 'Bu sürümde görev panosu desteklenmiyor.';
      data = null;
      paint();
      return Promise.resolve();
    }
    loading = true;
    error = '';
    if (box && !data) paint();
    return Promise.resolve(api.teamState(ws)).then((res) => {
      loading = false;
      lastFetchAt = Date.now();
      fetchedScope = scopeKey;
      data = $test.deriveBoard(res, Date.now());
      if (data && data.ok === false && !data.message) error = String(data.error || '');
      paint();
    }).catch((e) => {
      loading = false;
      error = String((e && e.message) || e);
      paint();
    });
  }

  function statusChip(row) {
    return `<span class="tp-status tp-s-${esc(row.statusClass)}">${esc(row.statusLabel)}</span>`;
  }

  function paint() {
    const box = el('wbTasksBody');
    if (!box) return;
    if (loading && !data) {
      box.innerHTML = '<div class="tp-empty">Görev panosu okunuyor…</div>';
      return;
    }
    if (error && !data) {
      box.innerHTML = `<div class="tp-empty tp-err">${esc(error)}</div>`;
      return;
    }
    if (!data) {
      box.innerHTML = '<div class="tp-empty">Henüz okunmadı.</div>';
      return;
    }
    if (data.ok === false) {
      box.innerHTML = `<div class="tp-empty tp-err">${esc(data.message || data.error || 'Pano okunamadı')}</div>`;
      return;
    }

    const c = data.counts || {};
    const head = `<div class="tp-head">
      <span class="tp-title">${icon('nodes', 13)}<b>Görev panosu</b></span>
      <span class="grow"></span>
      <span class="tp-count" title="Süren görev">süren ${c.inProgress || 0}</span>
      <span class="tp-count" title="Bekleyen görev">bekleyen ${c.pending || 0}</span>
      <span class="tp-count" title="Bitmiş görev">bitti ${c.completed || 0}</span>
      <button type="button" class="btn-ghost tp-mini" data-tp-refresh>Yenile</button>
    </div>`;

    const warn = data.warnings.length
      ? `<div class="tp-warns">${data.warnings.map((w) => `<div class="tp-warn" title="${esc(w.text)}">${icon('warn', 12)}<span>${esc(w.text)}</span></div>`).join('')}</div>`
      : '';

    const rows = data.empty
      ? `<div class="tp-empty">${esc(EMPTY_TEXT)}</div>`
      : data.rows.map((row) => {
        const deps = row.depText ? `<span class="tp-dep">bağımlı: ${esc(row.depText)}</span>` : '';
        const blocked = row.blocked ? `<div class="tp-blocked">${esc(row.blocked)}</div>` : '';
        const scopes = row.writeScopes.length
          ? `<div class="tp-scopes">${row.writeScopes.map((s) => `<code>${esc(s)}</code>`).join('')}</div>`
          : '';
        return `<div class="tp-task" data-tp-id="${esc(row.id)}">
          <div class="tp-task-head">
            ${statusChip(row)}
            <b class="tp-subject">${esc(row.subject)}</b>
            <span class="grow"></span>
            <span class="tp-rev" title="Revizyon (son değişiklik numarası)">${esc(row.revisionText)}</span>
          </div>
          <div class="tp-meta">
            <span class="tp-owner">${esc(row.ownerText)}</span>
            ${deps}
            <span class="grow"></span>
            <span class="tp-when">${esc(row.id)}${row.whenText ? ' · ' + esc(row.whenText) : ''}</span>
          </div>
          ${scopes}${blocked}
        </div>`;
      }).join('');

    const limits = $test.limitsText(data.limits);
    const foot = `<div class="tp-foot"><span>${esc(limits)}</span><span class="grow"></span><span class="tp-salt">salt-okur</span></div>`;
    box.innerHTML = head + warn + `<div class="tp-list">${rows}</div>` + foot;
  }

  function bind() {
    if (mounted || !doc) return;
    mounted = true;
    const box = el('wbTasksBody');
    if (box) {
      box.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('[data-tp-refresh]') : null;
        if (btn) { e.preventDefault(); fetchState(true); }
      });
    }
  }

  // onEnter — tree.js "Görevler" alt görünümünü öne aldı: veri tazele
  // (periyodik yok; panel açılışı + elle yenile tek yol).
  function onEnter() {
    bind();
    fetchState(false);
  }

  function refresh(force) { bind(); return fetchState(force !== false); }

  function setScope(key) {
    scopeKey = String(key || 'default').trim() || 'default';
    // Kapsam değişti: eski panonun verisi başka oturumun olabilir — bırak.
    data = null;
    error = '';
    fetchedScope = '';
  }

  function dropScope(key) {
    if (String(key || '').trim() === scopeKey) { data = null; fetchedScope = ''; }
  }

  function state() {
    return {
      scope: scopeKey,
      mounted,
      loading,
      error,
      fresh: !!data,
      rows: data ? data.rows.length : 0,
      warnings: data ? data.warnings.length : 0,
      counts: data ? data.counts : null,
    };
  }

  const api = { onEnter, refresh, setScope, dropScope, state, __test };
  root.RemonaTeamPanel = api;
  if (typeof module === 'object' && module && module.exports) module.exports = __test;

  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bind, { once: true });
    else bind();
  }
})(typeof window !== 'undefined' ? window : globalThis);
