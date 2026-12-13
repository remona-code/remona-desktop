// reMona — güncelleme paneli ve kenar çubuğu rozeti (renderer).
//
// Karar VERMEZ: sürüm karşılaştırması, indirme, sha256 doğrulaması ve kurulum
// ana süreçtedir (updater.js). Buradaki modül yalnız durumu çizer, düğmeleri
// ana sürece bağlar ve kısa geri bildirim verir (toast). Panel, Ayarlar →
// Güncelleme (data-spanel="guncelleme") içindedir; kenar çubuğu satırı ise
// yalnız bir güncelleme varken görünür ve tıklanınca aynı paneli açar.
//
// app.js bağımlılığı dışarıdan enjekte edilir (terminal.js ile aynı desen):
//   window.RemonaUpdater.init({ toast, openSettings })
window.RemonaUpdater = (() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  let deps = { toast: () => {}, openSettings: () => {} };
  let state = null;
  let lastRendered = '';

  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  }

  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(Number(ts));
    const two = (x) => String(x).padStart(2, '0');
    return `${two(d.getDate())}.${two(d.getMonth() + 1)}.${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`;
  }

  // İndirme sayfası adresi: manifestodaki dosya adresinden türetilir; yoksa
  // sabit kalıcı adres kullanılır (remona.net/download/latest).
  function pageUrl() {
    try {
      if (state && state.latest && state.latest.url) {
        const u = new URL(state.latest.url);
        return u.origin + '/download/latest';
      }
    } catch { /* varsayılana düşer */ }
    return 'https://remona.net/download/latest';
  }

  function notesBlock(latest) {
    const bits = [];
    if (latest && latest.notes) bits.push(`<div class="upd-notes">${escapeHtml(latest.notes)}</div>`);
    if (latest && latest.publishedAt) {
      const d = new Date(latest.publishedAt);
      if (!Number.isNaN(d.getTime())) bits.push(`<span class="upd-meta">yayın: ${fmtTime(d.getTime())}</span>`);
    }
    return bits.join('');
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function buttons(list) {
    return `<div class="row upd-actions">${list.join('')}</div>`;
  }

  // Durum işareti (İlke 3): ham ✓ metni yerine icons.js’ten check simgesi;
  // .upd-ok yeşil rengi SVG’ye currentColor’dan geçer.
  function updOkIcon() {
    const I = window.RemonaIcons;
    return I && I.svg ? I.svg('check', 14) : '';
  }

  function btn(act, label, kind = 'btn-secondary') {
    return `<button class="${kind}" type="button" data-upd="${act}">${label}</button>`;
  }

  // ── durum çizimi ─────────────────────────────────────────────────────────
  function statusHTML(s) {
    const current = `reMona v${escapeHtml(s.current)}`;
    if (s.status === 'checking') {
      return `<div class="upd-line"><span class="spinner" aria-hidden="true"></span>
        <span>Yeni sürüm denetleniyor…</span></div>
        <span class="upd-meta">kurulu: ${current}</span>`;
    }
    if (s.status === 'downloading' && s.progress) {
      const p = s.progress;
      return `<div class="upd-line"><span>Güncelleme indiriliyor… %${p.percent}</span></div>
        <div class="upd-bar"><i style="width:${p.percent}%"></i></div>
        <span class="upd-meta">${fmtSize(p.received)} / ${fmtSize(p.total || (s.latest && s.latest.size))}</span>
        ${buttons([btn('cancel', 'Vazgeç', 'btn-ghost')])}`;
    }
    if (s.status === 'ready' && s.latest) {
      return `<div class="upd-line"><span class="upd-ok">${updOkIcon()}</span>
        <span>v${escapeHtml(s.latest.version)} indirildi ve doğrulandı (sha256).</span></div>
        <span class="upd-meta">kurulu: ${current} · dosya: ${fmtSize(s.latest.size)}</span>
        ${notesBlock(s.latest)}
        ${buttons([btn('install', 'Kur ve yeniden başlat', 'btn-primary')])}
        <div class="ms-note">Kurulum sessiz çalışır (yerinde güncelleme), uygulama kapanır ve yeni sürümle
          yeniden açılır. Sohbetleriniz ve ayarlarınız korunur.</div>`;
    }
    if (s.status === 'installing') {
      return `<div class="upd-line"><span>Kurulum başladı — uygulama birazdan yeniden başlayacak…</span></div>`;
    }
    if (s.status === 'available' && s.latest) {
      const badge = s.mandatory
        ? '<span class="upd-badge danger">zorunlu</span>'
        : (s.skipped ? '<span class="upd-badge">atlandı</span>' : '<span class="upd-badge ok">yeni</span>');
      return `<div class="upd-line"><span>Yeni sürüm hazır: <b>v${escapeHtml(s.latest.version)}</b></span>${badge}</div>
        <span class="upd-meta">kurulu: ${current} · indirilecek: ${fmtSize(s.latest.size)}</span>
        ${s.mandatory ? '<div class="upd-notes">Bu güncelleme en düşük desteklenen sürümün altındasınız — kurulum önerilir.</div>' : ''}
        ${notesBlock(s.latest)}
        ${buttons([
          btn('download', 'İndir', 'btn-primary'),
          ...(s.packaged && !s.mandatory ? [btn('skip', 'Bu sürümü atla', 'btn-ghost')] : []),
          btn('page', 'İndirme sayfası', 'btn-ghost'),
        ])}`;
    }
    // idle / error: güncel ya da denetlenemedi — ikisi de sakince gösterilir.
    const err = s.error ? `<span class="upd-meta">son denetim: ${escapeHtml(s.error)}</span>` : '';
    return `<div class="upd-line"><span class="upd-ok">${updOkIcon()}</span>
      <span>Güncel — yeni sürüm yok.</span></div>
      <span class="upd-meta">kurulu: ${current} · son denetim: ${fmtTime(s.lastCheckAt)}${s.notice ? ' · ' + escapeHtml(s.notice) : ''}</span>
      ${err}
      ${buttons([btn('page', 'İndirme sayfası', 'btn-ghost')])}`;
  }

  function rowHTML(s) {
    if (!s || !s.updateAvailable) return null;
    if (s.status === 'downloading' && s.progress) {
      return { title: `Güncelleme indiriliyor… %${s.progress.percent}`, sub: `v${s.current} → v${s.latest.version}` };
    }
    if (s.status === 'ready') return { title: `Güncelleme hazır — kur`, sub: `v${s.latest.version} doğrulandı` };
    if (s.status === 'installing') return { title: 'Kuruluyor…', sub: 'uygulama yeniden başlayacak' };
    if (s.status === 'available') return { title: `Yeni sürüm: v${s.latest.version}`, sub: s.mandatory ? 'zorunlu güncelleme' : 'indirmek için tıklayın' };
    return null;
  }

  function render() {
    if (!state) return;
    const key = JSON.stringify([state.status, state.current, state.error, state.notice, state.mandatory, state.skipped,
      state.progress && state.progress.percent, state.progress && state.progress.received,
      state.latest && state.latest.version, state.lastCheckAt, state.packaged]);
    const box = $('#updStatus');
    if (box && key !== lastRendered) {
      lastRendered = key;
      box.innerHTML = statusHTML(state);
    }
    // Kenar çubuğu satırı: yalnız güncelleme varken görünür.
    const row = $('#updRow');
    if (row) {
      const info = rowHTML(state);
      row.hidden = !info;
      if (info) {
        const t = $('#updRowTitle');
        const sub = $('#updRowSub');
        if (t) t.textContent = info.title;
        if (sub) sub.textContent = info.sub;
        row.classList.toggle('busy', state.status === 'downloading' || state.status === 'installing');
      }
    }
    // Otomatik denetim anahtarı: durumdan bağımsız (kullanıcı tercihi).
    const auto = $('#updAuto');
    if (auto && document.activeElement !== auto) auto.checked = state.auto !== false;
  }

  // ── eylemler ─────────────────────────────────────────────────────────────
  async function actDownload() {
    const r = await window.remona.updaterDownload();
    if (r && r.ok === false) deps.toast('Güncelleme indirilemedi: ' + (r.error || '?'), 'err');
    else deps.toast(r && r.cached ? 'Güncelleme zaten indirilmiş' : 'Güncelleme indirildi ve doğrulandı', 'ok');
  }

  async function actInstall() {
    const r = await window.remona.updaterInstall();
    if (r && r.ok === false) { deps.toast('Kurulum başlatılamadı: ' + (r.error || '?'), 'err'); return; }
    deps.toast('Kurulum başladı — uygulama yeniden başlayacak', 'ok');
  }

  async function actCheck() {
    deps.toast('Güncelleme denetleniyor…');
    const s = await window.remona.updaterCheck();
    if (!s) return;
    if (s.error) deps.toast('Denetlenemedi: ' + s.error, 'err');
    else if (s.updateAvailable) deps.toast(`Yeni sürüm: v${s.latest.version}${s.mandatory ? ' (zorunlu)' : ''}`, 'ok');
    else deps.toast('Güncel — yeni sürüm yok', 'ok');
  }

  async function onClick(ev) {
    const b = ev.target.closest('[data-upd]');
    if (!b) return;
    const act = b.dataset.upd;
    if (act === 'check') return actCheck();
    if (act === 'download') return actDownload();
    if (act === 'install') return actInstall();
    if (act === 'cancel') {
      const r = await window.remona.updaterCancel();
      if (r && r.ok === false) deps.toast('İptal edilemedi: ' + (r.error || '?'), 'err');
      return;
    }
    if (act === 'skip') {
      const s = await window.remona.updaterSkip(state && state.latest ? state.latest.version : '');
      deps.toast(s && s.latest ? `v${s.latest.version} atlandı — bir sonraki sürümde yeniden sorulur` : 'Sürüm atlandı');
      return;
    }
    if (act === 'page') {
      try { await window.remona.openExternal(pageUrl()); } catch { /* yoksay */ }
    }
  }

  function wire() {
    const box = $('#updStatus');
    if (box) box.addEventListener('click', (ev) => { onClick(ev).catch(() => {}); });
    const checkBtn = $('#btnUpdCheck');
    if (checkBtn) checkBtn.addEventListener('click', () => { actCheck().catch(() => {}); });
    const auto = $('#updAuto');
    if (auto) {
      auto.addEventListener('change', () => {
        window.remona.updaterAuto(auto.checked).then((s) => {
          if (s) { state = s; render(); }
        }).catch(() => {});
      });
    }
    const row = $('#updRow');
    if (row) {
      row.addEventListener('click', () => {
        try { deps.openSettings('guncelleme'); } catch { /* yoksay */ }
      });
    }
  }

  async function boot() {
    // Eski/eksik köprüde (ör. tarayıcıda açılmış sayfa) sessizce kapalı kalır.
    if (!window.remona || typeof window.remona.updaterState !== 'function') return;
    wire();
    if (typeof window.remona.onUpdaterState === 'function') {
      window.remona.onUpdaterState((s) => { state = s; render(); });
    }
    try {
      state = await window.remona.updaterState();
      render();
    } catch { /* durum alınamadı: panel boş kalır */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { boot().catch(() => {}); });
  else boot().catch(() => {});
  return {
    // app.js bağlar: toast (bildirim) ve openSettings (kenar çubuğu satırı).
    init(options = {}) {
      deps = { ...deps, ...options };
      render();
    },
    refresh() {
      if (!window.remona || typeof window.remona.updaterState !== 'function') return;
      window.remona.updaterState().then((s) => { state = s; render(); }).catch(() => {});
    },
    state: () => state,
  };
})();
