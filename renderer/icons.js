// reMona — tek ikon sistemi (inline SVG).
//
// Kullanım:
//   HTML:  <i data-icon="trash" data-icon-size="14"></i>   → DOMContentLoaded'da doldurulur
//   JS:    window.RemonaIcons.svg('trash', 14)             → string şablonlarda
//          window.RemonaIcons.mark(18)                     → marka işareti (renkli)
//
// Emoji de metin simgesi de (✗ ✓ ≈) yok: durum işaretleri dâhil her simge bu
// dosyadan gelir, tek çizgi kalınlığında (currentColor) çizilir.
//
// Boyut REM'dir: verilen sayı 16 px kökteki karşılığıdır (15 → 0.9375rem).
// Kök yazı boyutu büyürse ikon ve simgeler birlikte büyür (bkz. DESIGN.md).
'use strict';

(() => {
  // 24×24 ızgara, çizgi (stroke) ikonlar. Değer gövde dizesi ya da ikon başına
  // çizgi kalınlığı taşıyan { body, sw } nesnesidir.
  const P = {
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    bolt: '<path d="M13 2 3 14h7l-1 8 11-14h-7l0-6z"/>',
    // reMona görev satırı: dört uçlu parıltı (büyük + küçük yıldız)
    sparkle: '<path d="M11 3.5 12.8 9l5.5 1.8-5.5 1.8L11 18l-1.8-5.4L3.7 10.8 9.2 9z"/><path d="m18.2 15.2.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8z"/>',
    // yan panel: ana alan + sağ kenar çubuğu
    panel: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M14 3v18"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6M14 11v6"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.3-6.4 3.8-9z"/>',
    download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    clipboard: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
    // tam sayfa: dört dışa açılan köşe — "görünür alanın tamamı" demek.
    // `image` (tek kare) ve `file` (belge) ile karışmaz.
    body: '<path d="M4 9V4h5"/><path d="M20 9V4h-5"/><path d="M4 15v5h5"/><path d="M20 15v5h-5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/>',
    grep: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><circle cx="11.5" cy="14.5" r="2.5"/><path d="m13.5 16.5 2.2 2.2"/>',
    terminal: '<path d="m4 17 6-5-6-5"/><path d="M12 19h8"/>',
    brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    warn: '<path d="M10.3 3.6 1.9 18a2 2 0 0 0 1.7 3h16.8a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    check: '<path d="m4.5 12.5 5 5L20 6.5"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    pin: '<path d="M12 17v5"/><path d="M9 3h6l1 7 2 3H6l2-3z"/>',
    archive: '<rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>',
    chart: '<path d="M3 3v18h18"/><path d="M8 17v-5M13 17V7M18 17v-8"/>',
    command: '<path d="M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3z"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    // bilgisayar kullanımı: monitör + ayak
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    // beceri (skill): kitap
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    // görev listesi (todo)
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>',
    // alt ajanlar: bir kök düğümden çıkan üç dal (paralel iş)
    nodes: '<circle cx="12" cy="4.5" r="2.2"/><circle cx="5" cy="19" r="2.2"/><circle cx="12" cy="19" r="2.2"/><circle cx="19" cy="19" r="2.2"/><path d="M12 6.7v3.8M5 16.8v-2.3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v2.3"/>',
    // git: iki düğüm ve birleşen dal — yan panelin Git sekmesi
    branch: '<circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="8" r="2.4"/><path d="M6 8.4v7.2"/><path d="M18 10.6c0 2.7-2.4 4.6-5.6 4.6H9"/>',
    // ayarlar gezinmesi: geri dönüş oku
    'arrow-left': '<path d="M19 12H5"/><path d="m11 18-6-6 6-6"/>',
    // MCP: fiş
    plug: '<path d="M9 3v6M15 3v6"/><path d="M6 9h12v3a6 6 0 0 1-12 0z"/><path d="M12 18v3"/>',
    // yenile
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
    // Oturum geri alması: eğri geri/ileri oklar. "refresh" DEĞİL — yenileme
    // anlamı taşıyan dairesel ok geri almayı yanlış anlatıyordu; geri alma
    // geriye bakan bir oktur (ajan döngüsü undo/redo simge dilinin eşi).
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H10"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H14"/>',
    // anahtar görünürlüğü
    eye: '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>',
    'eye-off': '<path d="M4 4l16 16"/><path d="M9.9 5.7A10.6 10.6 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-3.3 3.9M6.2 7.9A17 17 0 0 0 2 12s3.6 6.5 10 6.5c1.2 0 2.3-.2 3.3-.5"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/>',
    // satır eylem menüsü
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    // yardım ipucu (?) — alan etiketlerinin yanında
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2.1-2.5 3.6"/><path d="M12 17h.01"/>',
    // kilit: kapatılamayan alan (metin girdisi)
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
    // besteci: gönder (uçan kâğıt)
    send: '<path d="m22 2-7 20-4-9-9-4 20-7z"/><path d="M22 2 11 13"/>',
    // besteci: koşuyu durdur (çift çubuk) — çizgi ikondan kalın çizilir
    stop: { body: '<path d="M9.4 5.5v13M14.6 5.5v13"/>', sw: 3.1 },
    wrap: '<path d="M3 5h18"/><path d="M3 12h13a3 3 0 1 1 0 6h-3"/><path d="m15 15.5 3 2.5-3 2.5"/><path d="M3 19h5"/>',
    // izin modları (reMona "Switch mode" menüsü): ampul / el / kalkan-kalem /
    // kalkan-onay — dördü de aynı çizgi dilinde.
    bulb: '<path d="M9.5 18h5"/><path d="M10.5 21h3"/><path d="M12 3a6 6 0 0 1 3.6 10.8c-.6.5-.9 1.2-.9 1.9v.3h-5.4v-.3c0-.7-.3-1.4-.9-1.9A6 6 0 0 1 12 3z"/>',
    hand: '<path d="M18 11.5V6.5a1.5 1.5 0 0 0-3 0v5"/><path d="M15 11V5a1.5 1.5 0 0 0-3 0v6"/><path d="M12 11V6a1.5 1.5 0 0 0-3 0v7"/><path d="M9 13V9.5a1.5 1.5 0 0 0-3 0V14a7 7 0 0 0 7 7h1a7 7 0 0 0 7-7v-3.5"/>',
    'shield-edit': '<path d="M12 3 4.5 6v6c0 4.4 3.2 7.6 7.5 9 4.3-1.4 7.5-4.6 7.5-9V6z"/><path d="m12.7 8.5 1.8 1.8-3.5 3.5-2.2.4.4-2.2z"/>',
    'shield-check': '<path d="M12 3 4.5 6v6c0 4.4 3.2 7.6 7.5 9 4.3-1.4 7.5-4.6 7.5-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    shield: '<path d="M12 3 4.5 6v6c0 4.4 3.2 7.6 7.5 9 4.3-1.4 7.5-4.6 7.5-9V6z"/><path d="M12 7.5v5.5"/><path d="M12 16h.01"/>',
    // hedef (goal): nişangâh
    target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>',
    // iş akışı (workflow): sıralı üç adım
    flow: '<rect x="3" y="4" width="7" height="5" rx="1.5"/><rect x="14" y="15" width="7" height="5" rx="1.5"/><path d="M6.5 9v5.5a2 2 0 0 0 2 2H14"/>',
    // paylaş / dışa aktar: tepsiden çıkan yukarı ok
    upload: '<path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M4 14v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
    // kuyruk sırası: yukari / asagi tasi (ince chevron — kuyruk satirinda
    // 13px'lik ikon olarak durur, "sira degistir" eyleminin kendisi)
    'chev-up': '<path d="m6 14 6-6 6 6"/>',
    'chev-down': '<path d="m6 10 6 6 6-6"/>',
    // sesli dikte (mikrofon): /voice ve besteci düğmesi
    mic: '<rect x="9" y="2" width="6" height="11" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v4"/><path d="M8 21h8"/>',
    // artifact / çıktı belgesi
    artifact: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>',
    // bilgi uyarısı ([!NOTE])
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    // yüksek risk uyarısı ([!CAUTION])
    flame: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
    // oynat / şimdi çalıştır
    play: '<polygon points="6 4 20 12 6 20 6 4"/>',
    // ışıltı / AI özelliği (/btw, ipucu)
    sparkle: '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
    // ── yetenek paleti: eklenti/beceri satırlarının marka yakın simgeleri ──
    // (tek çizgi sistemi korunur; renk satırın --cap-hue değerinden gelir.)
    plugin: '<path d="M19 13v5a2 2 0 0 1-2 2h-5v-2a2 2 0 1 0-4 0v2H4a2 2 0 0 1-2-2v-5h2a2 2 0 1 0 0-4H2V4a2 2 0 0 1 2-2h5v2a2 2 0 1 0 4 0V2h5a2 2 0 0 1 2 2v5h-2a2 2 0 1 0 0 4z"/>',
    github: '<circle cx="12" cy="12" r="9"/><path d="M9 19c0-1.5.5-2.5 1.5-3.5-3-.5-4.5-1.8-4.5-5a4.8 4.8 0 0 1 1.3-3.3 4.4 4.4 0 0 1 .1-3.2s1.2-.4 4 1.5a10 10 0 0 1 5 0c2.8-1.9 4-1.5 4-1.5a4.4 4.4 0 0 1 .1 3.2A4.8 4.8 0 0 1 21 10.5c0 3.2-1.5 4.5-4.5 5 1 1 1.5 2 1.5 3.5"/>',
    gitlab: '<path d="M12 21 3 13l2.5-9L9 12h6l3.5-8L21 13z"/>',
    cloud: '<path d="M17.5 19a4.5 4.5 0 0 0 .4-8.98A6.5 6.5 0 0 0 5.6 11.2 4 4 0 0 0 6.5 19z"/>',
    cube: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12 20 7.5M12 12 4 7.5M12 12v9"/>',
    notebook: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 3v18"/><path d="M13 8h3M13 12h3"/>',
    gamepad: '<rect x="2" y="7" width="20" height="10" rx="5"/><path d="M7 10v4M5 12h4"/><path d="M16 11h.01M18 13h.01"/>',
  };

  // px-karşılığı → rem (15 → 0.9375rem). Hazır rem dizesi olduğu gibi geçer.
  function rem(v) {
    if (typeof v === 'string') return v;
    const n = Number(v);
    if (!isFinite(n) || n <= 0) return '0.9375rem';
    return String(n / 16).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') + 'rem';
  }

  // Bilinmeyen ad bir kez uyarır. Yedek (`|| P.tool`) KALIR: eksik bir ikon
  // yüzünden boş kutu çizmek daha kötü. Ama artık sessiz değil — `check:icons`
  // kapısı aynı sözleşmeyi derleme öncesinde zorlar, bu uyarı çalışma zamanında
  // ikinci ağdır (kapının kapsamadığı dinamik adlar için).
  const warned = new Set();
  function svg(name, size = 15, sw) {
    const def = P[name];
    if (!def && name !== 'mark' && !warned.has(name)) {
      warned.add(name);
      // eslint-disable-next-line no-console
      console.warn('[icons] bilinmeyen ikon adı: "' + name + '" — "tool" çiziliyor');
    }
    const body = (def && def.body) || (typeof def === 'string' ? def : '') || P.tool;
    const width = sw || (def && def.sw) || 1.9;
    return `<svg class="ico" viewBox="0 0 24 24" width="${rem(size)}" height="${rem(size)}" fill="none" ` +
      `stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  // ── marka işareti ────────────────────────────────────────────────────────
  // assets/icon.svg ile AYNI geometri: squircle + --accent-grad fırçası (135°
  // #7dd3fc → #6366f1) + beyaz "M" + üst ışık + iç derinlik. Fırça markanın
  // sabitidir, tema değişse de aynı kalır; bu yüzden token yerine değer taşır.
  let markSeq = 0;
  function mark(size = 18) {
    const g = 'rm-mark-' + (++markSeq);
    const sh = g + '-sheen';
    const inn = g + '-inner';
    return `<svg class="ico ico-mark" viewBox="0 0 512 512" width="${rem(size)}" height="${rem(size)}" aria-hidden="true">` +
      `<defs><linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1">` +
      '<stop offset="0" stop-color="#7dd3fc"/><stop offset="1" stop-color="#6366f1"/></linearGradient>' +
      `<linearGradient id="${sh}" x1="0" y1="0" x2="0" y2="1">` +
      '<stop offset="0" stop-color="#ffffff" stop-opacity="0.22"/>' +
      '<stop offset="0.55" stop-color="#ffffff" stop-opacity="0"/></linearGradient>' +
      `<linearGradient id="${inn}" x1="0" y1="0" x2="0" y2="1">` +
      '<stop offset="0" stop-color="#ffffff" stop-opacity="0"/>' +
      '<stop offset="1" stop-color="#000000" stop-opacity="0.10"/></linearGradient></defs>' +
      `<rect width="512" height="512" rx="112" fill="url(#${g})"/>` +
      `<rect width="512" height="512" rx="112" fill="url(#${sh})"/>` +
      '<path d="M150 384V140l106 134 106-134v244" fill="none" stroke="#fff" stroke-width="78" ' +
      'stroke-linecap="round" stroke-linejoin="round"/>' +
      '<rect x="2" y="2" width="508" height="508" rx="110" fill="none" stroke="#ffffff" ' +
      'stroke-opacity="0.14" stroke-width="4"/>' +
      `<rect width="512" height="512" rx="112" fill="url(#${inn})"/></svg>`;
  }

  // [data-icon] yer tutucularını doldurur (statik HTML için).
  function mount(root = document) {
    root.querySelectorAll('[data-icon]').forEach((el) => {
      const name = el.getAttribute('data-icon');
      const size = Number(el.getAttribute('data-icon-size')) || 15;
      el.innerHTML = name === 'mark' ? mark(size) : svg(name, size);
    });
  }

  window.RemonaIcons = { svg, mark, mount, names: Object.keys(P).concat('mark') };
})();
