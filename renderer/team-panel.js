// reMona — "Görevler" paneli: paylaşılan görev panosunun SALT-OKUR görünümü.
//
// Neden: D1 ile ajanlar arasında paylaşılan bir görev panosu doğdu
// (providers/team-board.js; model araçları team_task_*). Pano yalnız model
// araçlarıyla görünürken kullanıcı "kim neyi yapıyor, ne bekliyor, hangi
// dosyalar çakışıyor" sorusunu yanıtlayamıyordu. Bu panel o soruyu tek bakışta
// yanıtlar. D05 ile satır modeli onay/karar, engel, süre ve sorumluyu taşır;
// bekleyen karar 20 görev içinde klavyeyle bulunur (Alt+B → Enter → Esc).
//
// SINIRLAR (sözleşme):
//   · SALT-OKUR: pano üzerinde HİÇBİR yazma eylemi yoktur (claim/complete/edit
//     model araçlarının işidir). Panel yalnız `team:state` okur.
//   · TOKEN DİSİPLİNİ: periyodik tazeleme YOK. Veri panel görünüme gelince ve
//     kullanıcı "Yenile"ye basınca okunur; 3 sn içindeki tekrar açılış önbelleği
//     kullanır (sekme gidip gelirken gereksiz IPC olmasın).
//   · CANLI GÜNCELLEME (D05): D01/D03 yürütücü olayları (node_waited,
//     node_blocked, node_finished, node_started, node_serialized,
//     write_conflict_observed) `RemonaTeamPanel.event(ev)` ile iletilir; panel
//     YALNIZ eşleşen satırın DOM parçasını yamalar (tam yeniden çizim yok).
//     Taşıyıcı sözleşmesi: olay kimliği pano görev kimliğiyle aynıdır
//     (`task-<n>`) ya da `ev.taskId` taşır. Yeni bir kalıcı depo kurulmaz;
//     satır modeli panelin mevcut `data` durumunda güncellenir.
//   · Görünürlük/kapsam sahibi sidedock.js + renderer/tree.js'tir: bu modül
//     `hidden` yazmaz; tree.js alt görünümü açtığında `onEnter()` çağırır.
//   · D1 dosyalarına DOKUNMAZ: panoyu yalnız `window.remona.teamState(ws)` ile
//     okur (kanal sahibi ana süreçtir).
//
// Saf türetim `window.RemonaTeamPanel.__test` altındadır:
// tools/workbench-check.mjs durum sıralaması, bağımlılık metni, uyarı türetimi
// ve boş durum iddialarını Electron'suz sınar. tools/boardui-check.mjs ise D05
// satır modelini, engel etiketlerini, bekleyen-karar grubunu, klavye adımını ve
// canlı olay yamasını aynı saf yüzey üzerinden sınar.
'use strict';

(function (root) {
  const doc = typeof document !== 'undefined' ? document : null;

  // ── saf yardımcılar ───────────────────────────────────────────────────────

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  const EMPTY_TEXT = 'Panoda görev yok. Ajanlar `team_task_create` ile görev açtığında burada görünür; bu panel salt-okurdur.';
  const FILTER_EMPTY_TEXT = 'Bekleyen karar yok.';

  const $test = {};

  // GÖRÜNÜM sırası: süren iş en üstte, sonra bekleyenler, en sonda bitenler.
  // (Pano şemasındaki durum listesinden AYRIDIR; bu bir sıralama tercihidir.)
  // D01/D03 durumları da kendi aralarında sıralanır; bilinmeyen durum sona
  // düşer (ileri sürüm uyumluluğu: çökmez, görünür kalır).
  const STATUS_ORDER = ['in_progress', 'running', 'waiting', 'blocked', 'pending', 'failed', 'cancelled', 'completed'];
  const STATUS_LABEL = {
    pending: 'bekliyor',
    in_progress: 'sürüyor',
    running: 'sürüyor',
    completed: 'bitti',
    waiting: 'kaynak bekliyor',
    blocked: 'engellendi',
    failed: 'başarısız',
    cancelled: 'durduruldu',
    awaiting_plan_approval: 'onay bekliyor',
  };
  const STATUS_CLASS = {
    pending: 'wait', in_progress: 'run', running: 'run', completed: 'done',
    waiting: 'wait', blocked: 'block', failed: 'fail', cancelled: 'stop',
    awaiting_plan_approval: 'decide',
  };

  // Grup sırası: BEKLEYEN KARAR her zaman ilk gruptur (D05 kabulü: 20 görev
  // içinde karar ilk ekranda; klavyeyle tek adımda bulunur). Sonra süren,
  // kaynak bekleyen, engellenen, durdurulan, başlamamış, biten.
  const GROUP_ORDER = ['decision', 'running', 'waiting', 'blocked', 'stopped', 'queued', 'done'];
  const GROUP_LABEL = {
    decision: 'bekleyen karar',
    running: 'sürüyor',
    waiting: 'kaynak bekliyor',
    blocked: 'engellendi',
    stopped: 'durduruldu',
    queued: 'başlamadı',
    done: 'bitti',
  };

  // statusRank — durum sırası: süren iş listenin BAŞINDA (kullanıcı önce onu
  // görür), sonra bekleyenler, en sonda bitenler.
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

  // durationText — geçen/süren sürenin kısa metni (saf). 0 → '<1 sn';
  // bilinmeyen (null) → 'süre kaydı yok'.
  $test.durationText = function durationText(ms) {
    if (ms == null || !Number.isFinite(Number(ms))) return 'süre kaydı yok';
    const n = Math.max(0, Number(ms));
    if (n < 1000) return '<1 sn';
    const s = Math.floor(n / 1000);
    if (s < 60) return s + ' sn';
    const m = Math.floor(s / 60);
    const r = s % 60;
    if (m < 60) return r ? m + ' dk ' + r + ' sn' : m + ' dk';
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return rm ? h + ' sa ' + rm + ' dk' : h + ' sa';
  };

  // ── D05: karar, engel, süre, sorumlu ─────────────────────────────────────

  function numOrNull(v) {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  // decisionOf — görevin KULLANICI KARARI bekleyip beklemediği. Pano şeması
  // onay alanını henüz KALICI tutmaz; uyarlayıcı (D01 yürütücüsü / pano
  // köprüsü) aşağıdaki alanlardan birini taşıdığında satır "onay bekliyor"
  // olur. Hiçbiri yoksa false — uydurma karar üretilmez.
  $test.decisionOf = function decisionOf(task) {
    if (!task || typeof task !== 'object') return { required: false, text: '' };
    const d = task.decision && typeof task.decision === 'object' ? task.decision : {};
    const required = task.pendingDecision === true
      || task.awaitingApproval === true
      || task.awaitingDecision === true
      || task.approval === 'pending'
      || task.approval === 'awaiting'
      || task.approval === 'required'
      || task.status === 'awaiting_plan_approval'
      || task.state === 'awaiting_plan_approval'
      || d.required === true
      || d.pending === true;
    if (!required) return { required: false, text: '' };
    const text = String(task.decisionText || d.text || d.label || d.prompt || task.approvalText || 'onay bekliyor').trim() || 'onay bekliyor';
    return { required: true, text };
  };

  // waitOf — D03 kaynak kapısı beklemesi (`resourceWait` yürütücü kaydı ya da
  // düz `waitReason/waitValue/waitLimit` alanları). Bilinmiyorsa null.
  $test.waitOf = function waitOf(task) {
    if (!task || typeof task !== 'object') return null;
    const w = task.resourceWait && typeof task.resourceWait === 'object' ? task.resourceWait
      : task.gateWait && typeof task.gateWait === 'object' ? task.gateWait
        : task.wait && typeof task.wait === 'object' ? task.wait : null;
    const reason = String(task.waitReason || (w && w.reason) || '').trim();
    const value = numOrNull(task.waitValue != null ? task.waitValue : (w && w.value));
    const limit = numOrNull(task.waitLimit != null ? task.waitLimit : (w && w.limit));
    if (!reason && value == null && limit == null) return null;
    return { reason: reason || 'parallel', value, limit };
  };

  // conflictOf — D02 yazma çakışması nedenleri. Uyarı niteliğindedir; burada
  // yalnız GÖRÜNÜR etiket üretilir (claim engeli değildir).
  $test.conflictOf = function conflictOf(task) {
    if (!task || typeof task !== 'object') return [];
    const raw = Array.isArray(task.conflictReasons) ? task.conflictReasons
      : Array.isArray(task.writeConflict) ? task.writeConflict
        : task.writeConflict && Array.isArray(task.writeConflict.reasons) ? task.writeConflict.reasons
          : task.conflict && Array.isArray(task.conflict.reasons) ? task.conflict.reasons : [];
    const out = [];
    for (const r of raw) {
      const s = String(r || '').trim();
      if (s && out.indexOf(s) < 0) out.push(s);
    }
    return out;
  };

  // reasonLabel — engel nedeninin İNSAN OKUR Türkçe etiketi. Renk tek başına
  // anlam taşımaz; her neden yazıyla da söylenir.
  $test.reasonLabel = function reasonLabel(kind, reason) {
    const k = String(kind || '');
    const r = String(reason || '');
    if (k === 'dependency') return 'bağımlılık bekliyor';
    if (k === 'conflict') {
      return { same_file: 'aynı dosya', moved_file: 'taşınan dosya', shared_schema: 'ortak şema', generated: 'üretilen dosya' }[r] || 'yazma çakışması';
    }
    if (k === 'resource') {
      return { parallel: 'paralel iş sınırı', memory: 'bellek sınırı', calls: 'çağrı penceresi' }[r] || 'kaynak sınırı';
    }
    if (k === 'budget') return 'para bütçesi';
    return 'bilinmeyen engel';
  };

  // waitText — D03 bekleyişinin tek satırlık metni: neden + değer/tavan.
  $test.waitText = function waitText(wait) {
    if (!wait || !wait.reason) return '';
    const isBudget = String(wait.reason) === 'budget';
    const label = $test.reasonLabel(isBudget ? 'budget' : 'resource', wait.reason);
    const parts = [];
    if (wait.value != null) parts.push('değer ' + String(wait.value));
    if (wait.limit != null) parts.push('tavan ' + String(wait.limit));
    return (isBudget ? 'bütçe bekliyor: ' : 'kaynak bekliyor: ') + label
      + (parts.length ? ' · ' + parts.join(' · ') : '');
  };

  // conflictText — D02 nedenlerinin tek satırlık metni; serialized düğümde
  // "X bitmeden başlamaz" sırası da yazılır.
  $test.conflictText = function conflictText(reasons, after) {
    const list = Array.isArray(reasons) ? reasons : [];
    if (!list.length && !after) return '';
    const labels = list.map((r) => $test.reasonLabel('conflict', r)).join(', ');
    return 'yazma çakışması: ' + (labels || 'eşzamanlı yazma')
      + (after ? ' — ' + String(after) + ' bitmeden başlamaz' : '');
  };

  // blockerOf — satırın engelini TEK yerden türetir: {kind, reason}. Sıra:
  // kaynak beklemesi → yazma çakışması → bağımlılık (D01 blockedBy) → pano
  // bağımlılığı → genel waiting/blocked. Engel yoksa kind/reason ''.
  $test.blockerOf = function blockerOf(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    if (c.wait && c.wait.reason) {
      const kind = String(c.wait.reason) === 'budget' ? 'budget' : 'resource';
      return { kind, reason: $test.waitText(c.wait) };
    }
    if (Array.isArray(c.conflictReasons) && c.conflictReasons.length) {
      return { kind: 'conflict', reason: $test.conflictText(c.conflictReasons, c.after) };
    }
    if (c.blockedBy) {
      const state = c.blockedState ? ' (' + $test.statusLabel(c.blockedState) + ')' : '';
      return {
        kind: 'dependency',
        reason: 'engel: ' + String(c.blockedBy) + state + (c.blockReason ? ' — ' + String(c.blockReason) : ''),
      };
    }
    if (c.boardBlocked) return { kind: 'dependency', reason: String(c.boardBlocked) };
    if (c.status === 'waiting') return { kind: 'resource', reason: 'kaynak bekliyor' };
    if (c.status === 'blocked') return { kind: 'dependency', reason: 'engel: bağımlı iş bitmedi' };
    return { kind: '', reason: '' };
  };

  // durationOf — süre (ms) ve metni. `startedAt` yoksa `createdAt` başlangıç
  // sayılır (pano kaydı); terminal durumda `endedAt || updatedAt || now`,
  // süren durumda `now`. Başlamamış görevde süre UYDURULMAZ (null).
  $test.durationOf = function durationOf(task, status, now) {
    const t = task && typeof task === 'object' ? task : {};
    if (Number.isFinite(Number(t.durationMs))) {
      const explicit = Math.max(0, Number(t.durationMs));
      return { ms: explicit, text: $test.durationText(explicit) };
    }
    const st = String(status || t.status || '');
    const terminal = st === 'completed' || st === 'failed' || st === 'cancelled';
    const started = numOrNull(t.startedAt) || numOrNull(t.createdAt);
    if (!started) return { ms: null, text: 'süre kaydı yok' };
    if (!terminal && st !== 'in_progress' && st !== 'running' && st !== 'waiting' && st !== 'blocked') {
      return { ms: null, text: 'başlamadı' };
    }
    const ended = terminal
      ? (numOrNull(t.endedAt) || numOrNull(t.finishedAt) || numOrNull(t.updatedAt) || Number(now) || Date.now())
      : (Number(now) || Date.now());
    const ms = Math.max(0, ended - started);
    const prefix = terminal ? 'süre ' : 'geçen ';
    return { ms, text: prefix + $test.durationText(ms) };
  };

  // groupOf — satırın görünüm grubu. Bekleyen karar HER ZAMAN ilk grupta.
  $test.groupOf = function groupOf(row) {
    if (!row) return 'queued';
    if (row.pendingDecision) return 'decision';
    const st = String(row.status || '');
    if (st === 'in_progress' || st === 'running') return 'running';
    if (st === 'waiting') return 'waiting';
    if (st === 'blocked' || st === 'failed') return 'blocked';
    if (st === 'cancelled') return 'stopped';
    if (st === 'completed') return 'done';
    return 'queued';
  };
  $test.groupLabel = (key) => GROUP_LABEL[String(key || '')] || 'bilinmeyen';
  $test.groupOrderIndex = (key) => {
    const i = GROUP_ORDER.indexOf(String(key || ''));
    return i < 0 ? GROUP_ORDER.length : i;
  };

  // groupRows — satırları gruba böler; grup sırası SABİTTİR (bekleyen karar
  // ilk). Girdi sırası grup içinde korunur (kararlı liste). Boş grup yoktur.
  $test.groupRows = function groupRows(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const buckets = new Map();
    for (const row of list) {
      const key = $test.groupOf(row);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(row);
    }
    return GROUP_ORDER.filter((key) => buckets.has(key)).map((key) => ({
      key,
      label: $test.groupLabel(key),
      rows: buckets.get(key),
    }));
  };

  // filterRows — 'pending' süzgeci YALNIZ bekleyen kararları bırakır; grup
  // anahtarı verilirse o grup; boş/bilinmeyen süzgeç tüm satırlar.
  $test.filterRows = function filterRows(rows, filter) {
    const list = Array.isArray(rows) ? rows : [];
    const f = String(filter || '');
    if (!f || f === 'all') return list.slice();
    if (f === 'pending') return list.filter((r) => r && r.pendingDecision);
    if (GROUP_ORDER.indexOf(f) >= 0) return list.filter((r) => r && $test.groupOf(r) === f);
    return list.slice();
  };

  // ── D05: satır HTML (saf; DOM'suz sınanır) ───────────────────────────────

  function statusChipHTML(row) {
    return `<span class="tp-status tp-s-${esc(row.statusClass)}">${esc(row.statusLabel)}</span>`;
  }
  $test.statusChipHTML = statusChipHTML;

  function rowDetailId(id) {
    return 'tp-detail-' + String(id == null ? '' : id).replace(/[^A-Za-z0-9_-]/g, '_');
  }
  $test.rowDetailId = rowDetailId;

  // rowHTML — TEK satır: <button> (native Tab/Enter/Space) + ayrıntı paneli.
  // Satırda onay/karar, engel, süre ve sorumlu YAZIYLA görünür; renk tek
  // başına anlam taşımaz. Ayrıntı paneli aria-controls ile eşleşir.
  $test.rowHTML = function rowHTML(row, open) {
    const r = row || {};
    const id = String(r.id || '');
    const detailId = rowDetailId(id);
    const isOpen = !!open;
    const scopes = Array.isArray(r.writeScopes) && r.writeScopes.length
      ? `<div class="tp-detail-line"><b>kapsam</b><span class="tp-scopes">${r.writeScopes.map((s) => `<code>${esc(s)}</code>`).join('')}</span></div>`
      : '';
    const dep = r.depText
      ? `<div class="tp-detail-line"><b>bağımlı</b><span>${esc(r.depText)}</span></div>`
      : '';
    const decisionLine = r.pendingDecision
      ? `<div class="tp-detail-line tp-detail-decision" aria-label="karar ayrıntısı"><b>karar</b><span>${esc(r.decisionText || 'onay bekliyor')}</span><span class="tp-detail-note">karar bu panelden verilmez; model araçlarıyla verilir.</span></div>`
      : '';
    const inlineDecision = r.pendingDecision && String(r.decisionText || '') !== 'onay bekliyor'
      ? `<span class="tp-decision-inline">karar: ${esc(r.decisionText)}</span>`
      : '';
    const blockerLine = r.blocker && r.blocker.reason
      ? `<span class="tp-blocked">${esc(r.blocker.reason)}</span>`
      : '';
    return `<div class="tp-taskwrap" data-tp-wrap="${esc(id)}">
      <button type="button" class="tp-task${r.pendingDecision ? ' tp-decide' : ''}" data-tp-id="${esc(id)}" data-tp-decision="${r.pendingDecision ? '1' : '0'}" aria-expanded="${isOpen ? 'true' : 'false'}" aria-controls="${detailId}">
        <span class="tp-task-head">
          ${statusChipHTML(r)}
          <b class="tp-subject">${esc(r.subject)}</b>
          <span class="grow"></span>
          <span class="tp-rev" title="Revizyon (son değişiklik numarası)">${esc(r.revisionText)}</span>
        </span>
        <span class="tp-meta">
          <span class="tp-owner">${esc(r.ownerText)}</span>
          <span class="tp-dur" title="süre">${esc(r.durationText)}</span>
          ${r.depText ? `<span class="tp-dep">bağımlı: ${esc(r.depText)}</span>` : ''}
          <span class="grow"></span>
          <span class="tp-when">${esc(id)}${r.whenText ? ' · ' + esc(r.whenText) : ''}</span>
        </span>
        ${blockerLine}${inlineDecision}
      </button>
      <div class="tp-detail" id="${detailId}"${isOpen ? '' : ' hidden'}>
        <div class="tp-detail-line"><b>durum</b><span>${esc(r.statusLabel)}</span></div>
        <div class="tp-detail-line"><b>engel</b><span>${esc(r.blocker && r.blocker.reason ? r.blocker.reason : 'engel yok')}</span></div>
        <div class="tp-detail-line"><b>süre</b><span>${esc(r.durationText)}</span></div>
        <div class="tp-detail-line"><b>sorumlu</b><span>${esc(r.ownerText)}</span></div>
        ${decisionLine}${dep}${scopes}
        <span class="tp-detail-hint">kapat (Esc)</span>
      </div>
    </div>`;
  };

  // groupsHTML — grup listesi; bekleyen karar grubu HTML'de de İLK sırada.
  $test.groupsHTML = function groupsHTML(rows, opts) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const list = $test.filterRows(rows, o.filter);
    if (!list.length) {
      return `<div class="tp-empty">${esc(o.filter ? FILTER_EMPTY_TEXT : EMPTY_TEXT)}</div>`;
    }
    return $test.groupRows(list).map((g) => `<div class="tp-group" data-tp-group="${g.key}">
      <div class="tp-group-head"><span class="tp-group-label">${esc(g.label)}</span><span class="tp-group-count">${g.rows.length}</span></div>
      ${g.rows.map((r) => $test.rowHTML(r, o.openId === r.id)).join('')}
    </div>`).join('');
  };

  // ── D05: klavye sözleşmesi (saf; panel keydown'u AYNI kararı kullanır) ──
  //
  // Belgelenen dizi: Tab ile panele/karar düğmesine gir → Alt+B (bekleyen
  // karar süzgeci + ilk karara odak) → Enter (kararı aç) → Esc (kapat; ikinci
  // Esc süzgeci temizler). Satırlar native <button>'dır: Tab/Enter/Space
  // tarayıcıdan gelir; burada yalnız eylem kararı verilir.
  $test.keyAction = function keyAction(key, ctx) {
    const k = String(key == null ? '' : key);
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    if (k === 'Escape' || k === 'Esc') {
      if (c.openId) return 'close';
      if (c.filter) return 'clear';
      return 'none';
    }
    if (k === 'Enter' || k === ' ' || k === 'Spacebar') {
      return c.focusId ? 'open' : 'none';
    }
    if ((k === 'b' || k === 'B') && c.altKey === true) return 'togglePending';
    if (k === 'ArrowDown') return c.focusId ? 'next' : 'first';
    if (k === 'ArrowUp') return c.focusId ? 'prev' : 'last';
    return 'none';
  };

  // keyboardSim — 20 görev fixture'ında panel keydown mantığının SAF
  // simülasyonu: her tuşta keyAction çalışır, süzgeç/odak/açık karar durumu
  // güncellenir. Dönen adım izi kanıt olarak yazdırılır (iddia değil, iz).
  $test.keyboardSim = function keyboardSim(rows, keys) {
    const state = { filter: '', focusId: '', openId: '', steps: [] };
    const list = () => $test.filterRows(rows, state.filter);
    for (const item of Array.isArray(keys) ? keys : []) {
      const spec = typeof item === 'string' ? { key: item } : (item || {});
      const action = $test.keyAction(spec.key, {
        altKey: spec.altKey === true,
        filter: state.filter,
        openId: state.openId,
        focusId: state.focusId,
      });
      if (action === 'togglePending') {
        state.filter = state.filter === 'pending' ? '' : 'pending';
        state.openId = '';
        const first = list()[0];
        state.focusId = first ? String(first.id) : '';
      } else if (action === 'open') {
        state.openId = state.focusId || '';
      } else if (action === 'close') {
        state.openId = '';
      } else if (action === 'clear') {
        state.filter = '';
        state.openId = '';
      } else if (action === 'first' || action === 'last' || action === 'next' || action === 'prev') {
        const visible = list();
        if (visible.length) {
          let i = visible.findIndex((r) => String(r.id) === state.focusId);
          if (action === 'first') i = 0;
          else if (action === 'last') i = visible.length - 1;
          else if (action === 'next') i = i < 0 ? 0 : Math.min(visible.length - 1, i + 1);
          else i = i <= 0 ? 0 : i - 1;
          state.focusId = String(visible[i].id);
        }
      }
      state.steps.push({
        key: spec.altKey === true && /^b$/i.test(String(spec.key || '')) ? 'Alt+B' : spec.key,
        action,
        filter: state.filter,
        focusId: state.focusId,
        openId: state.openId,
      });
    }
    return state;
  };

  // ── D05: canlı olay yaması (D01/D02/D03) ─────────────────────────────────
  //
  // eventPatch — yürütücü olayını satır alanlarına çevirir. Yeni depo yok:
  // dönen yama panelin mevcut satır nesnesine uygulanır.
  $test.eventPatch = function eventPatch(ev, now) {
    const e = ev && typeof ev === 'object' ? ev : {};
    const type = String(e.type || '');
    const id = e.id != null ? String(e.id) : (e.taskId != null ? String(e.taskId) : '');
    const ids = id ? [id] : [];
    const at = numOrNull(e.at) || numOrNull(e.time) || Number(now) || Date.now();
    if (type === 'node_waited') {
      return {
        ids,
        patch: {
          status: 'waiting',
          wait: { reason: String(e.reason || 'parallel'), value: numOrNull(e.value), limit: numOrNull(e.limit) },
          blockedBy: '', blockedState: '', blockReason: '', conflictReasons: [], after: '',
          updatedAt: at,
        },
      };
    }
    if (type === 'node_blocked') {
      return {
        ids,
        patch: {
          status: 'blocked',
          wait: null,
          blockedBy: String(e.blockedBy || ''),
          blockedState: String(e.blockedState || ''),
          blockReason: String(e.reason || ''),
          conflictReasons: [], after: '',
          updatedAt: at,
        },
      };
    }
    if (type === 'node_finished') {
      const state = String(e.state || 'completed');
      const patch = {
        status: state,
        endedAt: at,
        wait: null,
        blockedBy: '', blockedState: '', blockReason: '', conflictReasons: [], after: '',
        pendingDecision: false,
        updatedAt: at,
      };
      if (Number.isFinite(Number(e.durationMs))) patch.durationMs = Math.max(0, Number(e.durationMs));
      return { ids, patch };
    }
    if (type === 'node_started') {
      return {
        ids,
        patch: {
          status: 'running',
          startedAt: at,
          endedAt: null,
          wait: null,
          blockedBy: '', blockedState: '', blockReason: '', conflictReasons: [], after: '',
          pendingDecision: false, updatedAt: at,
        },
      };
    }
    if (type === 'node_serialized') {
      return {
        ids,
        patch: {
          status: 'waiting',
          wait: null,
          conflictReasons: Array.isArray(e.reasons) ? e.reasons.map(String) : [],
          after: String(e.after || ''),
          blockedBy: '', blockedState: '', blockReason: '',
          updatedAt: at,
        },
      };
    }
    if (type === 'write_conflict_observed') {
      const a = e.a != null ? String(e.a) : '';
      const b = e.b != null ? String(e.b) : '';
      return {
        ids: [a, b].filter(Boolean),
        patch: {
          conflictReasons: Array.isArray(e.reasons) ? e.reasons.map(String) : [],
          after: b,
          updatedAt: at,
        },
      };
    }
    return { ids: [], patch: {} };
  };

  // applyPatch — yamayı satıra uygular ve TÜRETİLMİŞ alanları (etiket, engel,
  // süre, grup) yeniden hesaplar. Yalnız hedef satır dokunulur.
  $test.applyPatch = function applyPatch(row, patch, now) {
    if (!row || !patch) return row;
    for (const key of Object.keys(patch)) row[key] = patch[key];
    row.statusLabel = row.pendingDecision ? 'onay bekliyor' : $test.statusLabel(row.status);
    row.statusClass = row.pendingDecision ? 'decide' : $test.statusClass(row.status);
    row.blocker = $test.blockerOf({
      status: row.status,
      pendingDecision: row.pendingDecision,
      wait: row.wait,
      conflictReasons: row.conflictReasons,
      after: row.after,
      blockedBy: row.blockedBy,
      blockedState: row.blockedState,
      blockReason: row.blockReason,
      depText: row.depText,
      boardBlocked: row.boardBlocked,
    });
    row.blocked = row.blocker.reason;
    const dur = $test.durationOf(row, row.status, Number(now) || Date.now());
    row.durationMs = dur.ms;
    row.durationText = dur.text;
    row.group = $test.groupOf(row);
    row.groupLabel = $test.groupLabel(row.group);
    row.whenText = $test.whenText(row.updatedAt, now);
    return row;
  };

  // recount — sayaçları satırlardan yeniden türetir (ucuz; tam çizim değil).
  $test.recount = function recount(data) {
    if (!data || !Array.isArray(data.rows)) return data;
    const counts = { total: data.rows.length, pending: 0, inProgress: 0, completed: 0, pendingDecision: 0 };
    for (const row of data.rows) {
      const st = String(row.boardStatus || row.status || 'pending');
      if (st === 'pending') counts.pending += 1;
      else if (st === 'in_progress' || st === 'running') counts.inProgress += 1;
      else if (st === 'completed') counts.completed += 1;
      if (row.pendingDecision) counts.pendingDecision += 1;
    }
    data.counts = counts;
    return data;
  };

  // applyEvent — olayı satır modeline uygular; DEĞİŞEN kimlikleri döndürür.
  // Yalnız eşleşen satırlar değişir; diğer satır NESNELERİ aynı kalır (tam
  // yeniden kurulum yok).
  $test.applyEvent = function applyEvent(data, ev, now) {
    const out = [];
    if (!data || !Array.isArray(data.rows)) return { changed: [] };
    const res = $test.eventPatch(ev, now);
    if (!res.ids.length) return { changed: [] };
    for (const id of res.ids) {
      const row = data.rows.find((r) => r && r.id === String(id));
      if (!row) continue;
      $test.applyPatch(row, res.patch, now);
      out.push(row.id);
    }
    if (out.length) {
      $test.recount(data);
      data.groups = $test.groupRows(data.rows);
      data.updatedAt = Number(now) || Date.now();
    }
    return { changed: out };
  };

  // deriveRow — pano görevinden D05 satır modeli. Sözleşme alanları:
  // status, pendingDecision, blocker:{kind,reason}, durationMs, owner
  // (+ statusLabel/statusClass, durationText, decisionText, group, depText,
  // writeScopes, revision, updatedAt, whenText).
  $test.deriveRow = function deriveRow(task, byId, now) {
    const t = task && typeof task === 'object' ? task : {};
    const boardStatus = String(t.status || 'pending');
    const nodeState = String(t.state || t.runnerState || t.nodeState || '');
    const status = nodeState || boardStatus;
    const decision = $test.decisionOf(t);
    const wait = $test.waitOf(t);
    const conflictReasons = $test.conflictOf(t);
    const blockedBy = t.blockedBy != null ? String(t.blockedBy) : '';
    const blockedState = String(t.blockedState || t.ancestorState || '');
    const blockReason = String(t.blockReason || '');
    const after = String(t.after || t.afterId || '');
    const depText = $test.dependencyText(t, byId);
    const boardBlocked = $test.blockedReason(t, byId);
    const pendingDecision = decision.required;
    const owner = t.owner == null ? '' : String(t.owner);
    const revision = Number(t.revision) || 1;
    const dur = $test.durationOf(t, status, now);
    const row = {
      id: String(t.id || ''),
      subject: String(t.subject || '(konusuz görev)'),
      boardStatus,
      status,
      statusLabel: pendingDecision ? 'onay bekliyor' : $test.statusLabel(status),
      statusClass: pendingDecision ? 'decide' : $test.statusClass(status),
      pendingDecision,
      decisionText: decision.text,
      owner,
      ownerText: owner ? 'sahip: ' + owner : 'sahipsiz',
      revision,
      revisionText: 'rev ' + revision,
      depText,
      boardBlocked,
      blocked: '',
      wait,
      conflictReasons,
      blockedBy,
      blockedState,
      blockReason,
      after,
      startedAt: numOrNull(t.startedAt),
      endedAt: numOrNull(t.endedAt) || numOrNull(t.finishedAt),
      createdAt: numOrNull(t.createdAt),
      durationMs: dur.ms,
      durationText: dur.text,
      writeScopes: Array.isArray(t.writeScopes) ? t.writeScopes.map(String) : [],
      updatedAt: Number(t.updatedAt) || 0,
      whenText: $test.whenText(t.updatedAt, now),
    };
    row.blocker = $test.blockerOf({
      status,
      pendingDecision,
      wait,
      conflictReasons,
      after,
      blockedBy,
      blockedState,
      blockReason,
      depText,
      boardBlocked,
    });
    row.blocked = row.blocker.reason;
    row.group = $test.groupOf(row);
    row.groupLabel = $test.groupLabel(row.group);
    return row;
  };

  // deriveBoard — `team:state` yanıtını SAF görünüm modeline çevirir:
  //   { ok, error, message, workspace, rows:[row], groups:[{key,label,rows}],
  //     warnings:[{…, text}], counts:{total,pending,inProgress,completed,
  //     pendingDecision}, limits, empty, updatedAt }
  // Tomstone (deleted:true) satırları GİZLENİR (pano tarih tutar, panel aktif
  // işi gösterir). Satır: deriveRow çıktısı (yukarı bak).
  $test.deriveBoard = function deriveBoard(res, now) {
    const base = {
      ok: true, error: '', message: '', workspace: '',
      rows: [], groups: [], warnings: [],
      counts: { total: 0, pending: 0, inProgress: 0, completed: 0, pendingDecision: 0 },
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
    const rows = $test.sortTasks(tasks).map((t) => $test.deriveRow(t, byId, now));
    const data = {
      ...base,
      workspace: String(res.workspace || ''),
      rows,
      warnings: (Array.isArray(res.warnings) ? res.warnings : [])
        .filter((w) => w && typeof w === 'object')
        .map((w) => ({ ...w, text: $test.warningText(w) })),
      limits: res.limits && typeof res.limits === 'object' ? res.limits : null,
      empty: rows.length === 0,
      updatedAt: now || Date.now(),
    };
    $test.recount(data);
    data.groups = $test.groupRows(rows);
    return data;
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

  let mounted = false;
  let scopeKey = 'default';
  let lastFetchAt = 0;
  let loading = false;
  let data = null;              // deriveBoard çıktısı
  let error = '';
  let fetchedScope = '';
  let pendingOnly = false;      // "bekleyen karar" süzgeci (Alt+B)
  let openId = '';              // açık satır ayrıntısı (Enter; Esc kapatır)

  function el(id) { return doc ? doc.getElementById(id) : null; }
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

  function countText(key, label) {
    const c = data && data.counts ? data.counts : {};
    return label + ' ' + (c[key] || 0);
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
    const hasDecision = Number(c.pendingDecision) > 0;
    const head = `<div class="tp-head">
      <span class="tp-title">${icon('nodes', 13)}<b>Görev panosu</b></span>
      <span class="grow"></span>
      <span class="tp-count" data-tp-count="inProgress" title="Süren görev">süren ${c.inProgress || 0}</span>
      <span class="tp-count" data-tp-count="pending" title="Bekleyen görev">bekleyen ${c.pending || 0}</span>
      <span class="tp-count" data-tp-count="completed" title="Bitmiş görev">bitti ${c.completed || 0}</span>
      <button type="button" class="tp-mini tp-pending-toggle" data-tp-pending aria-pressed="${pendingOnly ? 'true' : 'false'}" aria-keyshortcuts="Alt+B" title="Bekleyen karara git (Alt+B)"${hasDecision ? '' : ' disabled'}><span data-tp-pending-label>${countText('pendingDecision', 'bekleyen karar')}</span><span class="tp-kbd" aria-hidden="true">Alt+B</span></button>
      <button type="button" class="btn-ghost tp-mini" data-tp-refresh>Yenile</button>
    </div>`;

    const warn = data.warnings.length
      ? `<div class="tp-warns">${data.warnings.map((w) => `<div class="tp-warn" title="${esc(w.text)}">${icon('warn', 12)}<span>${esc(w.text)}</span></div>`).join('')}</div>`
      : '';
    const note = pendingOnly
      ? '<div class="tp-filter-note">süzgeç: bekleyen karar — Esc temizler</div>'
      : '';
    const rows = $test.groupsHTML(data.rows, { filter: pendingOnly ? 'pending' : '', openId });
    const limits = $test.limitsText(data.limits);
    const foot = `<div class="tp-foot"><span>${esc(limits)}</span><span class="grow"></span><span class="tp-salt">salt-okur</span></div>`;
    box.innerHTML = head + warn + note + `<div class="tp-list" aria-label="tüm görevler">${rows}</div>` + foot;
  }

  // updateChrome — canlı yama sonrası YALNIZ sayaç/rozet metinlerini tazeler
  // (tam yeniden çizim değil).
  function updateChrome() {
    const box = el('wbTasksBody');
    if (!box || !data) return;
    const c = data.counts || {};
    for (const [key, label] of [['inProgress', 'süren'], ['pending', 'bekleyen'], ['completed', 'bitti']]) {
      const node = box.querySelector(`[data-tp-count="${key}"]`);
      if (node) node.textContent = label + ' ' + (c[key] || 0);
    }
    const toggle = box.querySelector('[data-tp-pending]');
    if (toggle) {
      const label = toggle.querySelector('[data-tp-pending-label]');
      if (label) label.textContent = countText('pendingDecision', 'bekleyen karar');
      toggle.disabled = !(Number(c.pendingDecision) > 0);
      toggle.setAttribute('aria-pressed', pendingOnly ? 'true' : 'false');
    }
    for (const group of Array.from(box.querySelectorAll('.tp-group'))) {
      const n = group.querySelectorAll('.tp-taskwrap').length;
      const cnt = group.querySelector('.tp-group-count');
      if (cnt) cnt.textContent = String(n);
      if (!n) group.remove();
    }
  }

  function findWrap(id) {
    const box = el('wbTasksBody');
    if (!box) return null;
    for (const wrap of Array.from(box.querySelectorAll('[data-tp-wrap]'))) {
      if (wrap.getAttribute('data-tp-wrap') === String(id)) return wrap;
    }
    return null;
  }

  function ensureGroup(key) {
    const box = el('wbTasksBody');
    if (!box) return null;
    const list = box.querySelector('.tp-list');
    if (!list) return null;
    let group = list.querySelector(`.tp-group[data-tp-group="${key}"]`);
    if (group) return group;
    group = doc.createElement('div');
    group.className = 'tp-group';
    group.setAttribute('data-tp-group', key);
    group.innerHTML = `<div class="tp-group-head"><span class="tp-group-label">${esc($test.groupLabel(key))}</span><span class="tp-group-count">0</span></div>`;
    const order = $test.groupOrderIndex(key);
    let before = null;
    for (const el2 of Array.from(list.querySelectorAll('.tp-group'))) {
      if ($test.groupOrderIndex(el2.getAttribute('data-tp-group')) > order) { before = el2; break; }
    }
    list.insertBefore(group, before);
    return group;
  }

  // patchRow — tek satırın DOM parçasını değiştirir; grup değiştiyse satırı
  // doğru gruba taşır. TAM listeyi yeniden çizmez (D05 canlı güncelleme).
  function patchRow(id) {
    if (!doc || !data) return false;
    const box = el('wbTasksBody');
    if (!box) return false;
    const row = (data.rows || []).find((r) => r && r.id === String(id));
    if (!row) return false;
    const list = box.querySelector('.tp-list');
    if (!list) { paint(); return true; }
    const oldWrap = findWrap(id);
    const wasFocused = !!(oldWrap && doc.activeElement && oldWrap.contains(doc.activeElement));
    const holder = doc.createElement('div');
    holder.innerHTML = $test.rowHTML(row, openId === row.id);
    const newWrap = holder.firstElementChild;
    if (!newWrap) return false;
    if (pendingOnly && !row.pendingDecision) {
      if (oldWrap) oldWrap.remove();
      updateChrome();
      if (wasFocused) {
        const toggle = box.querySelector('[data-tp-pending]');
        if (toggle && !toggle.disabled) toggle.focus();
      }
      return true;
    }
    if (oldWrap) {
      const oldGroup = oldWrap.parentElement;
      oldWrap.replaceWith(newWrap);
      if (!oldGroup || oldGroup.getAttribute('data-tp-group') !== row.group) {
        const target = ensureGroup(row.group);
        if (target) target.appendChild(newWrap);
      }
    } else if (pendingOnly && row.pendingDecision) {
      const target = ensureGroup('decision');
      if (!target) return false;
      target.appendChild(newWrap);
    } else {
      return false;
    }
    updateChrome();
    if (wasFocused) {
      const btn = newWrap.querySelector('[data-tp-id]');
      if (btn) btn.focus();
    }
    return true;
  }

  // event — D01/D03 yürütücü olayını YALNIZ hedef satıra uygular. Yeni depo
  // yok; panelin mevcut `data` modeli güncellenir ve DOM parçası yamalanır.
  function event(ev) {
    if (!data || !Array.isArray(data.rows)) return false;
    const res = $test.applyEvent(data, ev, Date.now());
    if (!res.changed.length) return false;
    for (const id of res.changed) patchRow(id);
    return true;
  }

  function focusRowId() {
    if (!doc) return '';
    const box = el('wbTasksBody');
    const active = doc.activeElement;
    if (!box || !active || !box.contains(active)) return '';
    const id = active.getAttribute ? active.getAttribute('data-tp-id') : '';
    return id ? String(id) : '';
  }

  function focusFirstPending() {
    const box = el('wbTasksBody');
    if (!box) return false;
    const btn = box.querySelector('[data-tp-id][data-tp-decision="1"]');
    if (!btn) return false;
    btn.focus();
    return true;
  }

  function togglePending() {
    if (!data) return;
    if (!pendingOnly && !(data.counts && Number(data.counts.pendingDecision) > 0)) return;
    pendingOnly = !pendingOnly;
    openId = '';
    paint();
    if (pendingOnly) focusFirstPending();
  }

  function clearPending() {
    pendingOnly = false;
    openId = '';
    paint();
    const box = el('wbTasksBody');
    const toggle = box ? box.querySelector('[data-tp-pending]') : null;
    if (toggle && !toggle.disabled) toggle.focus();
    else if (box) {
      const refresh = box.querySelector('[data-tp-refresh]');
      if (refresh) refresh.focus();
    }
  }

  function openRow(id) {
    if (!doc) return false;
    const box = el('wbTasksBody');
    if (!box) return false;
    if (!id) return false;
    const wrap = findWrap(id);
    if (!wrap) return false;
    if (openId && openId !== id) closeDetail(false);
    const btn = wrap.querySelector('[data-tp-id]');
    const detail = wrap.querySelector('.tp-detail');
    if (!btn || !detail) return false;
    openId = String(id);
    detail.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    btn.focus();
    return true;
  }

  function closeDetail(focus) {
    if (!openId) return false;
    const id = openId;
    openId = '';
    const wrap = findWrap(id);
    if (!wrap) return true;
    const btn = wrap.querySelector('[data-tp-id]');
    const detail = wrap.querySelector('.tp-detail');
    if (detail) detail.hidden = true;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      if (focus) btn.focus();
    }
    return true;
  }

  function focusSibling(action) {
    const box = el('wbTasksBody');
    if (!box) return;
    const buttons = Array.from(box.querySelectorAll('[data-tp-id]'));
    if (!buttons.length) return;
    const focused = focusRowId();
    let i = buttons.findIndex((b) => b.getAttribute('data-tp-id') === focused);
    if (action === 'first') i = 0;
    else if (action === 'last') i = buttons.length - 1;
    else if (action === 'next') i = i < 0 ? 0 : Math.min(buttons.length - 1, i + 1);
    else i = i <= 0 ? 0 : i - 1;
    buttons[i].focus();
  }

  function bind() {
    if (mounted || !doc) return;
    mounted = true;
    const box = el('wbTasksBody');
    if (box) {
      box.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;
        const refresh = t.closest('[data-tp-refresh]');
        if (refresh) { e.preventDefault(); fetchState(true); return; }
        const pend = t.closest('[data-tp-pending]');
        if (pend) { e.preventDefault(); togglePending(); return; }
        const rowBtn = t.closest('[data-tp-id]');
        if (rowBtn) {
          e.preventDefault();
          const id = rowBtn.getAttribute('data-tp-id');
          if (openId === String(id)) closeDetail(true);
          else openRow(id);
        }
      });
      // Klavye: satırlar native <button> (Tab/Enter/Space). Burada yalnız
      // D05 kısayolları karara bağlanır: Alt+B, Enter, Esc, ok tuşları.
      box.addEventListener('keydown', (e) => {
        const action = $test.keyAction(e.key, {
          altKey: e.altKey === true,
          filter: pendingOnly ? 'pending' : '',
          openId,
          focusId: focusRowId(),
        });
        if (action === 'none') return;
        if (action === 'togglePending') { e.preventDefault(); togglePending(); return; }
        if (action === 'open') { e.preventDefault(); openRow(focusRowId()); return; }
        if (action === 'close') { e.preventDefault(); e.stopPropagation(); closeDetail(true); return; }
        if (action === 'clear') { e.preventDefault(); e.stopPropagation(); clearPending(); return; }
        if (action === 'first' || action === 'last' || action === 'next' || action === 'prev') {
          e.preventDefault();
          focusSibling(action);
        }
      });
    }
    // Olay taşıyıcısı: yürütücü olay akışının sahibi (D01 bağlaması) aynı
    // pencerede CustomEvent yayınlayabilir; panel yalnız dinler, depo kurmaz.
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('remona:runner-event', (e) => {
        if (e && e.detail && typeof e.detail === 'object') event(e.detail);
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
    pendingOnly = false;
    openId = '';
  }

  function dropScope(key) {
    if (String(key || '').trim() === scopeKey) {
      data = null;
      fetchedScope = '';
      pendingOnly = false;
      openId = '';
    }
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
      filter: pendingOnly ? 'pending' : 'all',
      openId,
    };
  }

  const api = { onEnter, refresh, setScope, dropScope, state, event, __test };
  root.RemonaTeamPanel = api;
  if (typeof module === 'object' && module && module.exports) module.exports = __test;

  if (doc) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', bind, { once: true });
    else bind();
  }
})(typeof window !== 'undefined' ? window : globalThis);
