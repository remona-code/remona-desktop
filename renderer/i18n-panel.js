// reMona — Ayarlar → Dil: arayüz dili seçici.
//
// NEDEN AYRI MODÜL: app.js ~13 bin satırdır ve eşzamanlı başka işler orada
// sürüyor; dil seçici tek bir sorumluluk taşıdığı için kendi bölümünü KENDİSİ
// enjekte eder. Ayarlar ekranının gezinmesi `data-spanel` sözleşmesiyle çalışır
// (app.js selectSettingsTab): buraya `data-spanel="dil"` düğmesi + paneli
// eklemek yeterlidir, app.js'te tek satır değişmez.
//
// ZAMANLAMA: enjeksiyon app.js'in init'i BİTTİKTEN sonra yapılır (load + bir
// tik). Aynı DOMContentLoaded turunda Ayarlar DOM'una düğüm eklemek sohbet
// akışındaki iç panel kaydırma kaydını bozuyordu — ölçüldü: check:toolrow
// "yukarı kaydırılan panel akışta yerinde kalıyor" iddiası düşüyordu.
'use strict';

(function () {
  const I18N = window.RemonaI18N;
  if (!I18N) return;

  const PANEL = 'dil';
  const STYLE_ID = 'i18nPanelStyle';

  // ── Stil ──────────────────────────────────────────────────────────────────
  // Panel kendi stilini taşır: styles.css'e dokunmadan da doğru görünür.
  // Değişkenler mevcut temadan gelir (koyu/açık tema uyumu bedava).
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = `
      .i18n-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px;margin-top:8px}
      .i18n-card{display:flex;flex-direction:column;align-items:flex-start;gap:2px;text-align:left;
        padding:10px 12px;border-radius:8px;cursor:pointer;font:inherit;color:inherit;
        border:1px solid var(--border,#2c2c2c);background:var(--panel2,rgba(255,255,255,.03))}
      .i18n-card:hover{border-color:var(--border-strong,#454545)}
      .i18n-card[aria-pressed="true"]{border-color:var(--accent,#7c5cff);box-shadow:inset 0 0 0 1px var(--accent,#7c5cff)}
      .i18n-native{font-weight:600;font-size:13px}
      .i18n-name{font-size:11px;opacity:.62}
      .i18n-meta{font-size:11px;opacity:.5;margin-top:2px}
      .i18n-bar{height:3px;border-radius:2px;background:var(--border,#2c2c2c);width:100%;margin-top:6px;overflow:hidden}
      .i18n-bar i{display:block;height:100%;background:var(--accent,#7c5cff)}
    `;
    document.head.appendChild(st);
  }

  // ── Çeviri kapsamı ────────────────────────────────────────────────────────
  // Kapsam = sözlükteki metin sayısı. Yüzde, kataloğa (tüm arayüz metinleri)
  // göre DEĞİL, İngilizce sözlüğe göre ölçülür: İngilizce ana dildir, yani
  // "tam kapsam" onun anahtar sayısıdır.
  function coverage(code) {
    const total = Math.max(1, I18N.coverage('en'));
    if (code === 'tr') return 100;
    const n = I18N.coverage(code);
    return Math.max(0, Math.min(100, Math.round((n / total) * 100)));
  }

  function countOf(code) {
    return code === 'tr' ? I18N.coverage('en') : I18N.coverage(code);
  }

  // ── Çizim ─────────────────────────────────────────────────────────────────
  function renderList(host) {
    host.textContent = '';
    const active = I18N.lang;
    for (const l of I18N.LANGS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'i18n-card';
      btn.dataset.i18nLang = l.code;
      btn.setAttribute('aria-pressed', l.code === active ? 'true' : 'false');
      btn.title = l.name;

      const nat = document.createElement('span');
      nat.className = 'i18n-native';
      nat.textContent = l.native;
      // Dil ADLARI çevrilmez: her dil kendi adıyla listelenir (Türkçe, Русский…).
      nat.setAttribute('data-i18n-skip', '');

      const en = document.createElement('span');
      en.className = 'i18n-name';
      en.textContent = l.source ? l.name + ' · ' + I18N.t('kaynak dil') : l.name;
      en.setAttribute('data-i18n-skip', '');

      const meta = document.createElement('span');
      meta.className = 'i18n-meta';
      // t() ile çevrilir (DOM çevirisi değil): liste her dil değişiminde yeniden
      // çizildiği için sunucu tarafı metin doğru dilde doğar.
      meta.textContent = l.source ? I18N.t('kaynak dil') : countOf(l.code) + ' ' + I18N.t('metin');
      meta.setAttribute('data-i18n-skip', '');

      const bar = document.createElement('span');
      bar.className = 'i18n-bar';
      const fill = document.createElement('i');
      fill.style.width = coverage(l.code) + '%';
      bar.appendChild(fill);
      bar.setAttribute('data-i18n-skip', '');

      btn.append(nat, en, meta, bar);
      btn.onclick = () => {
        if (I18N.lang === l.code) return;
        I18N.setLang(l.code);
        renderList(host);
      };
      host.appendChild(btn);
    }
  }

  // ── Enjeksiyon ────────────────────────────────────────────────────────────
  function build() {
    const screen = document.getElementById('settingsScreen');
    if (!screen) return false;
    const scroll = screen.querySelector('.set-nav-scroll');
    const body = screen.querySelector('.set-body');
    if (!scroll || !body) return false;
    if (screen.querySelector('#i18nLangList')) return true;

    ensureStyle();

    // Gezinme: "Uygulama" grubunun hemen ÖNÜNE kendi grubunu koyar (dil bir
    // uygulama tercihidir; veri/istatistik grubuna karışmaz).
    const group = document.createElement('div');
    group.className = 'set-group';
    group.textContent = 'Dil ve bölge';

    const navBtn = document.createElement('button');
    navBtn.className = 'set-item';
    navBtn.type = 'button';
    navBtn.dataset.spanel = PANEL;
    const navLabel = document.createElement('span');
    navLabel.className = 'set-item-label';
    navLabel.textContent = 'Dil';
    navBtn.appendChild(navLabel);

    const appGroup = [...scroll.querySelectorAll('.set-group')]
      .find((g) => ['Uygulama', 'Application'].includes((g.textContent || '').trim()));
    if (appGroup) {
      scroll.insertBefore(group, appGroup);
      scroll.insertBefore(navBtn, appGroup);
    } else {
      scroll.append(group, navBtn);
    }

    // Panel
    const panel = document.createElement('section');
    panel.className = 'set-panel';
    panel.dataset.spanel = PANEL;
    panel.hidden = true;

    const head = document.createElement('header');
    head.className = 'set-head';
    const headText = document.createElement('div');
    headText.className = 'set-head-text';
    const h1 = document.createElement('h1');
    h1.textContent = 'Dil';
    const intro = document.createElement('p');
    intro.textContent = 'Arayüz dilini seçin. Kaynak dil Türkçe; çevrilmemiş metinler İngilizceye, o da yoksa Türkçeye döner. Seçim anında uygulanır ve bu cihazda saklanır.';
    headText.append(h1, intro);
    head.appendChild(headText);

    const sec = document.createElement('section');
    sec.className = 'msec';
    const h3 = document.createElement('h3');
    h3.textContent = 'Arayüz dili';
    const list = document.createElement('div');
    list.id = 'i18nLangList';
    list.className = 'i18n-grid';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Arayüz dili');
    const note = document.createElement('p');
    note.className = 'note note-tight';
    note.textContent = 'Varsayılan dil İngilizcedir. Yeni bir dil eklemek için shared/locales altına sözlük dosyası koymak yeterlidir; kod değişmez.';

    sec.append(h3, list, note);
    panel.append(head, sec);
    body.appendChild(panel);

    renderList(list);
    // Dil değişince liste tazelenir (başka bir yerden de değiştirilebilir).
    I18N.onChange(() => renderList(list));
    return true;
  }

  // app.js ayarlar gezinmesini ve sohbet akışını kurduktan sonra:
  const late = () => { setTimeout(() => { build(); }, 0); };
  if (document.readyState === 'complete') late();
  else window.addEventListener('load', late, { once: true });
})();
