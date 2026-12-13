// reMona — seçim (kopyalama) ve sağ tık sözleşmesi.
//
// Bu dosya İKİ sözleşmenin tek yazılı yeridir:
//
//   1) HANGİ alanın metni seçilebilir/kopyalanabilir olduğu (`AREAS`).
//      Karşılığı styles.css → "seçim sözleşmesi" bloğudur; her alanın CSS
//      seçicileri buradaki `sel` ile BİREBİR aynı olmak zorundadır
//      (tools/selectarea-check.mjs bunu doğrular). Kural: uygulama KABUĞU
//      seçilemez (`#app { user-select: none }`); yalnız içerik alanları kendi
//      satırıyla seçilebilir. Böylece yanlışlıkla buton yazısını boyamak ya da
//      satır seçerken metin seçmek gibi masaüstü uygulamalarına özgü pürüzler
//      oluşmuyor.
//
//      Sağ tıkta bloğun OTOMATİK boyanması (`selectOnContext`) yalnız AJAN
//      konuşma metnindedir: mesaj, kod, düşünce ve araç çıktısı. Kenar çubuğu,
//      ayar, terminal, bildirim gibi yerlerde menü açılır ama metin
//      kendiliğinden seçilmez — istenmeyen mavi boyama kalksın diye.
//
//   2) Her alanın sağ tık menüsü AYRIDIR. Ortak bir "generic" menü yoktur:
//      iki alanın eylem kümesi aynıya çıkar kapı kırmızıdır. Kodda adı geçen
//      alanın işi başka alanda geçerli değildir (terminal "temizle" yalnız
//      terminalde, proje "yolu kopyala" yalnız yolu olan projede).
//
// Uygulama tarafı (app.js) yalnız ALANLARIN İŞLERİNİ verir: `init({ acts })`
// ile menü eylemlerinin gerçek gövdesi bağlanır; menü satırlarının listesi,
// sırası ve görünürlük kuralları burada kalır (aksi hâlde iki yerli yönetim
// doğar ve ayrışır).
//
// Menü eylemleri iki çeşittir:
//   act: 'copyBlock' …  → yerleşikler (aşağıda ACTS)
//   act: 'quote' …      → uygulama kancaları (init ile gelen `acts`)

(() => {
  'use strict';

  // ───────────────────────── yardımcılar ─────────────────────────

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Yazılabilir alan: <textarea>/<input>/contenteditable. Sağ tık menüsündeki
  // Kes/Yapıştır/Geri al gibi eylemler YALNIZCA bunlarda anlamlıdır.
  function editableOf(el) {
    if (!el || !el.closest) return null;
    const direct = el.closest('textarea, input, [contenteditable="true"]');
    return direct || null;
  }

  // Geçerli metin seçimi (uzunluğu sıfırdan büyük, çöpmüş değil).
  function currentSelection() {
    // Yazılabilir alanın seçimi `window.getSelection()`'da GÖRÜNMEZ: bir
    // textarea'nın seçimi DOM düğümü değil, `value` içindeki bir aralıktır.
    // Önce odaktaki alana bakılır; yoksa normal DOM seçimine düşülür.
    const ed = editableOf(document.activeElement);
    if (ed && typeof ed.selectionStart === 'number' && typeof ed.selectionEnd === 'number'
      && ed.selectionEnd > ed.selectionStart) {
      const etext = String(ed.value || '').slice(ed.selectionStart, ed.selectionEnd);
      if (etext.trim()) return { text: etext, from: ed, to: ed };
    }
    const s = window.getSelection ? window.getSelection() : null;
    if (!s || s.rangeCount === 0 || s.isCollapsed) return null;
    const text = String(s.toString() || '');
    if (!text.trim()) return null;
    const nodeOf = (n) => (n && n.nodeType === 1 ? n : (n && n.parentElement) || null);
    const from = nodeOf(s.anchorNode);
    const to = nodeOf(s.focusNode);
    if (!from) return null;
    return { text, from, to };
  }

  // Seçim verilen alanın İÇİNDE mi? Dışarıdaki bir seçim başka alanın
  // "Kopyala"sına taşmasın diye iki ucu da kapsama kontrol edilir.
  function selectionInside(root, sel) {
    if (!sel || !root) return false;
    return !!(root.contains(sel.from) && (!sel.to || root.contains(sel.to)));
  }

  // Bir öğenin metnini okunur hale getirir: <br> ve blok sonları satır sonuna
  // çevrilir, kırılmaz boşluk normal boşluğa iner, yoksa kopyalanan metin
  // tek satıra yapışır.
  function textOf(el) {
    if (!el) return '';
    const raw = el.innerText != null ? el.innerText : el.textContent;
    return String(raw == null ? '' : raw)
      .replace(/ /g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .trim();
  }

  // Öğe içeriğini seçer (kopyalanacak ne olduğu gözle görülsün).
  function selectNode(el) {
    if (!el || !window.getSelection) return false;
    try {
      const r = document.createRange();
      r.selectNodeContents(el);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
      return true;
    } catch { return false; }
  }

  // ───────────────────── 1) ALAN SÖZLEŞMESİ ─────────────────────
  //
  // Sıra ÖNEMLİDİR: iç içe alanlarda (kod bloğu mesajın içindedir) dar olan
  // önce gelmelidir; çözümleme hedef öğeden yukarı doğru yürür ve İLK eşleşen
  // alan kazanır.
  //
  //   sel      — CSS karşılığı (styles.css'te /* alan: <id> * işaretli kural)
  //   select   — 'text' (seçilebilir) | 'none' (seçilemez)
  //   selectOnContext — sağ tıkta bloğu OTOMATİK seç. YALNIZ ajan konuşma
  //              metninde (message · code · reasoning · tool) true'dur; diğer
  //              alanlarda menü açılır ama metin kendiliğinden boyanmaz.
  //   block    — sağ tıkta seçilecek/kopyalanacak asıl blok (yoksa alanın kendisi)
  //   areaText — alanın TAM metni ("tümünü kopyala" karşılığı)
  //   menu     — o alana ÖZEL eylem listesi (aşağıdaki ACTS + uygulama kancaları)
  //
  // `when` değerleri: 'selection' (alan içinde seçim var) · 'editable' (alan içinde
  // yazılabilir alan var) · 'docSelection' (belgede seçim var) · 'editableFocus'
  // (odak yazılabilir alanda) — ya da `(ctx) => boolean` işlevi.

  const AREAS = [
    {
      id: 'code',
      label: 'Kod bloğu',
      sel: ['.code', '.md-diagram'],
      select: 'text',
      selectOnContext: true,
      block: (el) => el.querySelector('pre > code') || el.querySelector('.md-diagram-raw code') || el,
      areaText: (el) => {
        const c = el.querySelector('pre > code') || el.querySelector('.md-diagram-raw code');
        return c ? c.textContent : textOf(el);
      },
      menu: [
        { id: 'copy', label: 'Kodu kopyala', act: 'copyBlock' },
        { id: 'copySel', label: 'Seçili kopyala', act: 'copySelection', when: 'selection' },
        { sep: true },
        { id: 'fenced', label: 'Kare kod bloğu ile kopyala', act: 'copyFenced' },
      ],
    },
    {
      id: 'reasoning',
      label: 'Düşünce',
      sel: ['.reasoning', '.reasoning-body'],
      select: 'text',
      selectOnContext: true,
      block: (el) => el.querySelector('.reasoning-body') || el,
      menu: [
        { id: 'copy', label: 'Düşünceyi kopyala', act: 'copyBlock' },
        { id: 'copySel', label: 'Seçili kopyala', act: 'copySelection', when: 'selection' },
        { sep: true },
        { id: 'toggle', label: 'Gövdeyi göster/gizle', act: 'toggleReasoning' },
      ],
    },
    {
      id: 'tool',
      label: 'Araç satırı',
      sel: ['.tool', '.tool-group', '.task-card', '.sub-card'],
      select: 'text',
      selectOnContext: true,
      block: (el) => el.querySelector('.tool-body') || el.querySelector('.tool-head') || el,
      menu: [
        { id: 'copyOut', label: 'Çıktıyı kopyala', act: 'copyBlock' },
        { id: 'copyCmd', label: 'Satırı kopyala', act: 'copyToolLine' },
        { id: 'copySel', label: 'Seçili kopyala', act: 'copySelection', when: 'selection' },
        { sep: true },
        { id: 'toggle', label: 'Ayrıntıyı aç/kapat', act: 'toggleTool' },
      ],
    },
    {
      id: 'terminal',
      label: 'Terminal',
      sel: ['#termBody', '#termDock'],
      select: 'text',
      // `block` YOK: terminal satırları doğrudan #termBody'ye çizilir, arada
      // bir "screen" elementi yok. Eski seçici (#termScreen) hiç var olmadı ve
      // sessizce `|| el` yedeğine düşüyordu — yalan bir niyet taşıyordu.
      areaText: () => '', // ekran arabelleği uygulama kancasından gelir
      menu: [
        { id: 'copyAll', label: 'Çıktının tamamını kopyala', act: 'copyArea', when: (ctx) => !!(ctx.data && ctx.data.hasText) },
        { id: 'copySel', label: 'Seçili kopyala', act: 'copySelection', when: 'selection' },
        { sep: true },
        { id: 'clear', label: 'Görünümü temizle', act: 'clearTerminal' },
      ],
    },
    {
      id: 'composer',
      label: 'Besteci',
      sel: ['#composer'],
      select: 'text',
      block: (el) => el.querySelector('#input') || el,
      menu: [
        { id: 'cut', label: 'Kes', act: 'cut', when: 'editableFocusSelection' },
        { id: 'copy', label: 'Kopyala', act: 'copySelection', when: 'selection' },
        { id: 'paste', label: 'Yapıştır', act: 'paste', when: 'editable' },
        { sep: true },
        { id: 'undo', label: 'Geri al', act: 'undo' },
        { id: 'redo', label: 'Yinele', act: 'redo' },
      ],
    },
    {
      id: 'message',
      label: 'Mesaj',
      sel: ['.messages', '.msg', '.msg-body', '.sr-box'],
      select: 'text',
      selectOnContext: true,
      block: (el) => el.querySelector('.msg-body') || el,
      menu: [
        { id: 'copy', label: 'Yanıtı kopyala', act: 'copyBlock' },
        { id: 'copySel', label: 'Seçili kopyala', act: 'copySelection', when: 'selection' },
        { id: 'quote', label: 'Alıntıla (besteciye ekle)', act: 'quote' },
        { sep: true },
        { id: 'copyMsg', label: 'Tüm mesajı kopyala', act: 'copyMessageAll' },
        { id: 'trajectory', label: 'Gidişatı görüntüle', act: 'trajectory' },
      ],
    },
    {
      id: 'todo',
      label: 'Görev listesi',
      sel: ['#todoPanel'],
      select: 'text',
      block: (el) => el.querySelector('.todo-list') || el,
      menu: [
        { id: 'md', label: 'Listeyi Markdown olarak kopyala', act: 'copyTodoMd' },
        { id: 'copyAll', label: 'Tümünü kopyala', act: 'copyBlock' },
      ],
    },
    {
      id: 'settings',
      label: 'Ayar',
      sel: ['.set-body', '.set-item'],
      select: 'text',
      block: (el) => el,
      menu: [
        { id: 'copy', label: 'Seçili kopyala', act: 'copySelection', when: 'selection' },
        { id: 'copyVal', label: 'Değeri kopyala', act: 'copySetValue' },
        { sep: true },
        { id: 'paste', label: 'Yapıştır', act: 'paste', when: 'editable' },
      ],
    },
    {
      id: 'modal',
      label: 'Pencere',
      sel: ['.modal-body', '.modal-mask'],
      select: 'text',
      block: (el) => el.querySelector('.modal-body') || el,
      menu: [
        { id: 'copy', label: 'Kopyala', act: 'copySelection', when: 'selection' },
        { id: 'copyAll', label: 'Pencere metnini kopyala', act: 'copyBlock' },
      ],
    },
    {
      id: 'chat',
      label: 'Sohbet satırı',
      sel: ['.chat-item'],
      select: 'text',
      menu: [
        { id: 'rename', label: 'Yeniden adlandır', act: 'renameChat' },
        { id: 'pin', label: (ctx) => (ctx.data && ctx.data.pinned ? 'Pini kaldır' : 'Sabitle'), act: 'togglePin' },
        { id: 'archive', label: (ctx) => (ctx.data && ctx.data.archived ? 'Arşivden çıkar' : 'Arşivle'), act: 'toggleArchive' },
        { id: 'unread', label: 'Okunmadı olarak işaretle', act: 'markUnread', when: (ctx) => !(ctx.data && ctx.data.unread) },
        { id: 'move', label: 'Projeye taşı…', act: 'moveToProject' },
        { id: 'moveWs', label: 'Çalışma alanına taşı…', act: 'moveToWorkspace' },
        { sep: true },
        { id: 'openWs', label: 'Dosya Gezgininde aç', act: 'openTaskFolder', when: (ctx) => !!(ctx.data && ctx.data.workspace) },
        { id: 'copyPath', label: 'Çalışma alanı yolunu kopyala', act: 'copyChatPath', when: (ctx) => !!(ctx.data && ctx.data.workspace) },
        { id: 'copyId', label: 'Görev kimliğini kopyala', act: 'copyChatId' },
        { sep: true },
        { id: 'copyJson', label: 'JSON olarak kopyala', act: 'copyChatJson' },
        { id: 'downloadMd', label: 'Markdown indir', act: 'downloadChatMd' },
        { id: 'trajectory', label: 'Model yörüngesini gör', act: 'taskTrajectory' },
        { id: 'report', label: 'Sorun bildir', act: 'reportTask' },
        { sep: true },
        { id: 'delete', label: 'Sohbeti sil', act: 'deleteChat', danger: true },
      ],
    },
    {
      id: 'project',
      label: 'Proje satırı',
      sel: ['.proj-row'],
      select: 'text',
      menu: [
        { id: 'newChat', label: 'Bu projede yeni görev', act: 'newChatInProject' },
        { id: 'toggle', label: (ctx) => (ctx.data && ctx.data.collapsed ? 'Aç' : 'Katla'), act: 'toggleProject' },
        { id: 'edit', label: 'Projeyi düzenle', act: 'editProject' },
        { id: 'pin', label: (ctx) => (ctx.data && ctx.data.pinned ? 'Sabitlemeyi kaldır' : 'Sabitle'), act: 'toggleProjectPin' },
        { sep: true },
        { id: 'copyPath', label: 'Yolu kopyala', act: 'copyProjectPath', when: (ctx) => !!(ctx.data && ctx.data.path) },
        { id: 'openPath', label: 'Klasörü Explorer\'da aç', act: 'openProjectPath', when: (ctx) => !!(ctx.data && ctx.data.path) },
        { sep: true },
        { id: 'up', label: 'Yukarı taşı', act: 'moveProjectUp', when: (ctx) => !!(ctx.data && ctx.data.canMoveUp) },
        { id: 'down', label: 'Aşağı taşı', act: 'moveProjectDown', when: (ctx) => !!(ctx.data && ctx.data.canMoveDown) },
        { id: 'reset', label: 'Sırayı etkinliğe göre sırala', act: 'resetProjectOrder', when: (ctx) => !!(ctx.data && ctx.data.manualOrder) },
        { sep: true },
        { id: 'delete', label: 'Projeyi sil', act: 'deleteProject', danger: true },
      ],
    },
    {
      id: 'path',
      label: 'Yol',
      sel: ['.tb-info-path', '.tb-info-name'],
      select: 'text',
      menu: [
        { id: 'copy', label: 'Yolu kopyala', act: 'copyFolderPath', when: (ctx) => !!(ctx.data && ctx.data.path) },
        { id: 'open', label: 'Klasörü Explorer\'da aç', act: 'openFolderPath', when: (ctx) => !!(ctx.data && ctx.data.path) },
      ],
    },
    {
      id: 'toast',
      label: 'Bildirim',
      sel: ['#toasts'],
      select: 'text',
      menu: [
        { id: 'copy', label: 'Bildirimi kopyala', act: 'copyBlock' },
        { id: 'copyAll', label: 'Tüm bildirimleri kopyala', act: 'copyArea' },
      ],
    },
    // Kabuk (başlık çubuğu, menüler, boş alanlar): seçilemez; menüsü yalnız
    // o an odakta olan yazılabilir alanın/şu anki seçimin gerçek eylemleri.
    {
      id: 'app',
      label: 'Uygulama',
      sel: ['#app', '#boot'],
      select: 'none',
      menu: [
        { id: 'copy', label: 'Kopyala', act: 'copySelection', when: 'docSelection' },
        { sep: true },
        { id: 'undo', label: 'Geri al', act: 'undo', when: 'editableFocus' },
        { id: 'redo', label: 'Yinele', act: 'redo', when: 'editableFocus' },
      ],
    },
  ];

  const AREA_BY_ID = new Map(AREAS.map((a) => [a.id, a]));

  // styles.css'teki mevcut, dar "user-select: none" kuralları (10 adet).
  // Sözleşmenin DIŞINDA kalan seçim yasağı kalmasın diye burada sayılır;
  // tools/selectarea-check.mjs her birini CSS'te bular.
  const NARROW_LOCKS = [
    '.reasoning-head', '.tg-head', 'body.col-resize', 'body.row-resize', '.tool-row',
  ];

  // ───────────────────── 2) yerleşik eylemler ─────────────────────

  let hooks = { copyText: async () => false, toast: () => {}, acts: {} };

  async function reportCopy(ok, what) {
    if (!hooks.toast) return;
    hooks.toast(ok ? what + ' kopyalandı' : 'Kopyalanamadı', ok ? 'ok' : 'err');
  }

  function blockOf(ctx) {
    const area = ctx.area;
    if (!area || !ctx.el) return ctx.el;
    return typeof area.block === 'function' ? (area.block(ctx.el) || ctx.el) : ctx.el;
  }

  function areaTextOf(ctx) {
    const area = ctx.area;
    if (area && typeof area.areaText === 'function') return String(area.areaText(ctx.el) || '');
    return textOf(ctx.el);
  }

  // Yazılabilir alana metin yazar: setRangeText + 'input' olayı, böylece
  // besteci büyüyen yazı alanı ve tuval güncellemeleri de tetiklenir.
  function insertIntoEditable(ed, text) {
    if (!ed) return false;
    try {
      if (ed.isContentEditable) { document.execCommand('insertText', false, text); return true; }
      const s = ed.selectionStart == null ? ed.value.length : ed.selectionStart;
      const e = ed.selectionEnd == null ? s : ed.selectionEnd;
      ed.setRangeText(text, s, e, 'end');
      ed.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    } catch { return false; }
  }

  const ACTS = {
    // ── kopyalama ──
    copySelection: async (ctx) => {
      const sel = currentSelection();
      if (selectionInside(ctx.areaSel, sel)) return reportCopy(await hooks.copyText(sel.text), 'Seçim');
      return ACTS.copyBlock(ctx);
    },
    copyBlock: async (ctx) => {
      const text = textOf(blockOf(ctx));
      if (!text) { hooks.toast('Kopyalanacak metin yok', 'err'); return; }
      return reportCopy(await hooks.copyText(text), 'Metin');
    },
    copyArea: async (ctx) => {
      // Ekran arabelleği gibi DOM'da olmayan alanlar uygulama kancasını verir
      // (terminal: `hasText` + `text`).
      const text = areaTextOf(ctx) || (ctx.data && ctx.data.text ? String(ctx.data.text) : '');
      if (!text) { hooks.toast('Kopyalanacak metin yok', 'err'); return; }
      return reportCopy(await hooks.copyText(text), 'Alan');
    },
    copyFenced: async (ctx) => {
      const text = areaTextOf(ctx);
      if (!text) { hooks.toast('Kopyalanacak kod yok', 'err'); return; }
      const fence = '```\n' + text.replace(/\n+$/, '') + '\n```';
      return reportCopy(await hooks.copyText(fence), 'Kod bloğu');
    },
    copyToolLine: async (ctx) => {
      const head = ctx.el && ctx.el.querySelector ? ctx.el.querySelector('.tool-head') : null;
      const text = textOf(head || ctx.el);
      return reportCopy(await hooks.copyText(text), 'Satır');
    },
    copySetValue: async (ctx) => {
      const item = ctx.el && ctx.el.closest ? ctx.el.closest('.set-item') : null;
      const val = item && item.querySelector
        ? item.querySelector('.set-val, .set-ctl, input, textarea, select')
        : null;
      const text = val
        ? (('value' in val) ? String(val.value || '') : textOf(val))
        : textOf(item || ctx.el);
      if (!text) { hooks.toast('Kopyalanacak değer yok', 'err'); return; }
      return reportCopy(await hooks.copyText(text), 'Değer');
    },

    // ── düzenleme ──
    cut: async (ctx) => {
      const ed = editableOf(blockOf(ctx));
      const sel = currentSelection();
      if (!ed || !sel) return;
      const cut = (ed.selectionEnd || 0) > (ed.selectionStart || 0) ? ed.value.slice(ed.selectionStart, ed.selectionEnd) : sel.text;
      insertIntoEditable(ed, '');
      await hooks.copyText(cut);
      reportCopy(true, 'Kesilen metin');
    },
    paste: async (ctx) => {
      const ed = editableOf(blockOf(ctx));
      if (!ed) { hooks.toast('Yapıştırılacak alan yok', 'err'); return; }
      ed.focus();
      // Renderer'da pano OKUNAMAZ (clipboard-read izni yok, execCommand('paste')
      // reddediliyor) — ana süreçten okunur (shared/remona-api.js → clipboardReadText).
      let text = '';
      try {
        if (window.remona && window.remona.clipboardReadText) text = String(await window.remona.clipboardReadText() || '');
      } catch { text = ''; }
      if (!text) { hooks.toast('Pano okunamadı', 'err'); return; }
      if (insertIntoEditable(ed, text)) hooks.toast('Yapıştırıldı');
    },
    undo: (ctx) => { const ed = editableOf(blockOf(ctx)) || document.activeElement; try { ed && ed.focus && ed.focus(); } catch { /* yoksay */ } try { document.execCommand('undo'); } catch { /* yoksay */ } },
    redo: (ctx) => { const ed = editableOf(blockOf(ctx)) || document.activeElement; try { ed && ed.focus && ed.focus(); } catch { /* yoksay */ } try { document.execCommand('redo'); } catch { /* yoksay */ } },
  };

  // ───────────────────── 3) çözümleme ─────────────────────

  // Hedef öğeden yukarı yürü, İLK eşleşen alanı seç.
  function areaAt(node) {
    let el = node && node.nodeType === 1 ? node : (node && node.parentElement);
    while (el) {
      for (const area of AREAS) {
        for (const s of area.sel) {
          try { if (el.matches(s)) return { area, el }; } catch { /* geçersiz seçici */ }
        }
      }
      el = el.parentElement;
    }
    return { area: AREA_BY_ID.get('app'), el: document.body };
  }

  // ───────────────────── 4) menü ─────────────────────

  let menuEl = null;
  let currentCtx = null;

  function ensureMenu() {
    if (menuEl && menuEl.isConnected) return menuEl;
    menuEl = document.createElement('div');
    menuEl.id = 'ctxMenu';
    // `.menu` görünümü verir (cam yüzey + satır biçimi); `.ctx-menu` yalnız
    // konumlandırmayı sabitler (styles.css → "sağ tık menüsü").
    menuEl.className = 'menu ctx-menu';
    menuEl.setAttribute('role', 'menu');
    menuEl.hidden = true;
    menuEl.addEventListener('click', (e) => {
      const b = e.target.closest('button[data-ctx-act]');
      if (!b || b.disabled) return;
      const id = b.getAttribute('data-ctx-act');
      // Bağlam close() ÖNCESİ alınır: close() currentCtx'i temizler, eylem
      // temizlenmiş bağlamda çalışamaz (menü hiçbir işe yaramaz).
      const ctx = currentCtx;
      close();
      runAct(id, ctx);
    });
    document.body.appendChild(menuEl);
    return menuEl;
  }

  function conditionOk(when, ctx) {
    if (when == null) return true;
    if (typeof when === 'function') return !!when(ctx);
    switch (when) {
      case 'selection': return selectionInside(ctx.areaSel, currentSelection());
      case 'docSelection': return !!currentSelection();
      // Yazılabilir alan, alanın KÖKÜNDE değil çözülmüş BLOĞUNDA olabilir
      // (composer → #input). Bu yüzden `blockOf(ctx)` sorulur.
      case 'editable': return !!editableOf(blockOf(ctx));
      case 'editableFocus': return !!editableOf(document.activeElement);
      case 'editableFocusSelection': return !!editableOf(document.activeElement) && selectionInside(editableOf(document.activeElement), currentSelection());
      default: return true;
    }
  }

  function labelOf(item, ctx) {
    const raw = typeof item.label === 'function' ? item.label(ctx) : item.label;
    return String(raw == null ? '' : raw);
  }

  // Sağ tık bağlamını hazırla: alan, öğe ve uygulamanın verdiği satır verisi
  // (`describe`). Etiketlerin "bu sohbet sabitli mi / bu projede yol var mı"
  // gibi kararları bilgiyi app.js'ten alır; kural ve metin yine burada kalır.
  function makeCtx(area, el, x, y) {
    let data = null;
    try { data = typeof hooks.describe === 'function' ? hooks.describe(area.id, el) : null; } catch { data = null; }
    return { area, el, areaSel: el, data: data || null, x, y };
  }

  function renderMenu(ctx, x, y) {
    const menu = ensureMenu();
    const SEP = '<div class="menu-sep" aria-hidden="true"></div>';
    const rows = [];
    for (const item of ctx.area.menu) {
      if (item.sep) {
        // Ayırıcı yalnız iki satırın ARASINDA durur. Koşullu satırlar düşünce
        // baştaki/sondaki/ardışık çizgiler menüyü boş ya da çizgili bırakıyordu
        // (ör. kabuk menüsünde tek koşulsuz satır kalmayınca).
        if (rows.length && rows[rows.length - 1] !== SEP) rows.push(SEP);
        continue;
      }
      if (!conditionOk(item.when, ctx)) continue;
      const label = labelOf(item, ctx);
      if (label === '') continue;
      rows.push(`<button type="button" role="menuitem" data-ctx-act="${esc(item.id || item.act)}"`
        + `${item.danger ? ' class="danger"' : ''}>${esc(label)}</button>`);
    }
    if (rows.length && rows[rows.length - 1] === SEP) rows.pop();
    menu.innerHTML = rows.join('');
    if (!rows.length) { menu.hidden = true; return; }
    menu.hidden = false;
    // Görüntü alanına sığdır (sağ/alt kenardan taşmasın).
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(6, Math.min(x, window.innerWidth - r.width - 6)) + 'px';
    menu.style.top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6)) + 'px';
  }

  function close() {
    if (menuEl && !menuEl.hidden) menuEl.hidden = true;
    currentCtx = null;
  }

  async function runAct(id, ctx) {
    const c = ctx || currentCtx;
    if (!c) return;
    const item = c.area.menu.find((i) => !i.sep && (i.id || i.act) === id);
    if (!item) return;
    const act = String(item.act || '');
    if (Object.prototype.hasOwnProperty.call(ACTS, act)) { await ACTS[act](c); return; }
    const hook = hooks.acts && hooks.acts[act];
    if (typeof hook === 'function') { await hook(c); return; }
    hooks.toast('Bu eylem bağlı değil: ' + act, 'err');
  }

  // Menüyü aç: sağ tık ve `openAt` TEK yoldan geçer, davranışları birebir aynı.
  // Otomatik blok seçimi YALNIZ `selectOnContext` alanlarında (ajan metni)
  // yapılır — "Kopyala" ne kopyalayacağını gözle görünsün (VS Code/Word
  // davranışı). Kenar çubuğu/ayar/terminal gibi yerlerde menü açılır, metin
  // kendiliğinden boyanmaz.
  function openContext(found, x, y) {
    currentCtx = makeCtx(found.area, found.el, x, y);
    const sel = currentSelection();
    // Yazılabilir alanda kullanıcının metin seçimi KORUNUR (sağ tık onu
    // silmemeli; "Kes/Kopyala" ne kopyalayacağını görsün). Diğer alanlarda
    // yalnız ajan metninde seçim yoksa blok seçilir.
    const ed = editableOf(blockOf(currentCtx));
    if (!ed && found.area.selectOnContext === true && !selectionInside(found.el, sel)) {
      selectNode(blockOf(currentCtx));
    }
    renderMenu(currentCtx, x, y);
  }

  // Sağ tık: menü aç. `defaultPrevented` → bir iç eleman (ör. görsel üretimi
  // rozeti) işi kendi çözdü, karıştırma.
  function onContextMenu(e) {
    if (e.defaultPrevented) return;
    const found = areaAt(e.target);
    if (!found.area) return;
    e.preventDefault();
    openContext(found, e.clientX, e.clientY);
  }

  // ───────────────────── 5) dışa açılan API ─────────────────────

  function init(options = {}) {
    hooks = {
      copyText: typeof options.copyText === 'function' ? options.copyText : hooks.copyText,
      toast: typeof options.toast === 'function' ? options.toast : hooks.toast,
      describe: typeof options.describe === 'function' ? options.describe : null,
      acts: options.acts || {},
    };
    if (!document.getElementById('ctxMenu')) {
      document.addEventListener('contextmenu', onContextMenu);
      // Menü açıkken başka yere tıklamak / kaydırmak / pencerenin boyu değişmek
      // menüyü kapatır. `mousedown` kullanılır: `click` kaydırma sonrası gelmez.
      document.addEventListener('mousedown', (e) => {
        if (!menuEl || menuEl.hidden) return;
        if (menuEl.contains(e.target)) return;
        close();
      }, true);
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
      window.addEventListener('resize', close);
      // Kapatma yalnız KULLANICI kaydırmasında: `scroll` olayını capture'da
      // dinlemek, ajan akışında sohbetin her yeni satırda dibe takip etmesi
      // gibi PROGRAMATİK kaydırmalarda da menüyü öldürüyordu (menü açıldıktan
      // ~200 ms sonra kapanıyordu). Tekerlek/dokunma gerçek kullanıcı niyetidir;
      // kaydırma çubuğu sürüklemesi zaten dış `mousedown` ile kapanır.
      window.addEventListener('wheel', close, { capture: true, passive: true });
      window.addEventListener('touchmove', close, { capture: true, passive: true });
      window.addEventListener('blur', close);
    }
    return window.RemonaSelection;
  }

  window.RemonaSelection = {
    init,
    AREAS,
    NARROW_LOCKS,
    areaAt,
    openAt(node, x, y) {
      const found = areaAt(node);
      openContext(found, x, y);
      return found.area.id;
    },
    close,
    isOpen: () => !!(menuEl && !menuEl.hidden),
  };
})();