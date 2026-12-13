// reMona — küçük, bağımsız markdown işleyicisi.
// Desteklenenler: ```kod blokları```, başlıklar, listeler, alıntı, yatay çizgi,
// GFM tabloları, satır içi kod, kalın/italik/üstü çizili, bağlantılar
// (otomatik http(s) dahil).
// Streaming'e uygundur: kapanmamış kod bloğu "streaming" olarak işaretlenir.
'use strict';

(function () {
  // tUI — içerik kabı içindeki ARAYÜZ metinleri. Motor .msg-body alt ağacını
  // bilerek atlar (kullanıcı/ajan metni çevrilmez), o yüzden buradaki düğme
  // etiketleri render anında çevrilir.
  const tUI = (s) => {
    try { return window.RemonaI18N && window.RemonaI18N.t ? window.RemonaI18N.t(s) : s; }
    catch (_) { return s; }
  };

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Escape edilmiş metin üzerinde satır içi biçimlendirme uygular.
  // GİRİŞTE escape edilir: model çıktısındaki ham HTML (img/iframe/a vb.)
  // sayfaya hiçbir koşulda enjekte edilemez; biçimlendirme etiketlerini biz
  // üretiriz. Kod blokları codeBlock içinde ayrıca escape edilir.
  function fileLinkHtml(labelEsc, rawUrlEsc) {
    const rawUrl = rawUrlEsc.replace(/&amp;/g, '&');
    let pathPart = rawUrl.replace(/^file:\/\/\/?/i, '');
    let linePart = '';
    const hashIdx = pathPart.indexOf('#');
    if (hashIdx !== -1) {
      const frag = pathPart.slice(hashIdx + 1);
      pathPart = pathPart.slice(0, hashIdx);
      const lm = frag.match(/^L?(\d+)/i);
      if (lm) linePart = lm[1];
    }
    try { pathPart = decodeURIComponent(pathPart); } catch (_) {}
    return '<a class="md-file-link" href="#" data-open-file="' + escapeHtml(pathPart) + '"' +
      (linePart ? ' data-line="' + escapeHtml(linePart) + '"' : '') + '>' + labelEsc + '</a>';
  }

  function inline(s) {
    s = escapeHtml(s);
    const codeSlots = [];
    s = s.replace(/`([^`]+)`/g, (_, code) => {
      const idx = codeSlots.length;
      codeSlots.push('<code class="inline">' + code + '</code>');
      return '\u0000CODE' + idx + '\u0000';
    });
    s = s.replace(/\\\((.+?)\\\)/g, '<span class="md-math-inline">$1</span>');
    s = s.replace(/(^|[\s(])\$([^\s$][^$]{0,80}?[^\s$]|[^\s$])\$(?=[\s.,;:!?)]|$)/g, (m, pre, expr) => {
      if (/^\d+(?:[.,]\d+)?$/.test(expr)) return m;
      return pre + '<span class="md-math-inline">' + expr + '</span>';
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(__ITALIC_RE(), '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((file:\/\/\/[^)\s]+)\)/gi, (_, lbl, url) => fileLinkHtml(lbl, url));
    s = s.replace(/\[([^\]]+)\]\((sidecar:\/\/([^)\s]+))\)/gi, (_, lbl, _full, id) => (
      '<button type="button" class="md-sidecar-pill" data-open-sidecar="' + id + '">' + lbl + '</button>'
    ));
    s = s.replace(/\[([^\]]+)\]\((conversation:\/\/[^)\s]+)\)/gi, '<a class="md-chat-link" href="$2">$1</a>');
    s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2">$2</a>');
    s = s.replace(CITE_RE, (m, ref) => citeChip(ref));
    s = s.replace(FILECITE_RE, (m, attrs) => fileCiteChip(attrs));
    s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSlots[Number(idx)] || '');
    return s;
  }

  // ── ::remona-file-citation — modelin çıktı sözleşmesi ────────────────────
  // Kurulumla gelen üretim becerileri (xlsx/docx/pptx/pdf, rapor üretimi)
  // teslim ettikleri dosyayı metin içinde bu yönergeyle bildirir:
  //   ::remona-file-citation{path="/abs/rapor.xlsx" purpose="output"}
  // Yönerge, bu uygulamada bir AÇIKLAMA değil, bir dosya çipidir: dosya adı
  // görünür, tıklanınca ilgili dosya açılır (data-open-file, app.js'te zaten
  // bağlı). Yönerge tanınmadan önce ekranda ham metin olarak görünürdü.
  //
  // Metin önce escape EDİLDİĞİ için tırnaklar `&quot;`/`&#39;` olmuştur;
  // ayrıştırma escape'li hâli üzerinde yapılır, sonra geri açılır.
  // Büyük/küçük harf duyarsız: beceri metinlerinde yönerge hem `remona-`
  // hem `reMona-` yazımıyla geçebiliyor (üretim kanonik olanı yazar).
  const FILECITE_RE = /::remona-file-citation\{([^{}]*)\}/gi;

  const UNESCAPE_ATTR = { '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&amp;': '&' };
  function unescapeAttr(s) {
    return String(s).replace(/&quot;|&#39;|&lt;|&gt;|&amp;/g, (m) => UNESCAPE_ATTR[m]);
  }

  // attrsOf — `path="…" purpose="…"` biçimini nesneye çevirir.
  // Tırnaklı değerler escapeHtml'den geldiği için geri açılır; TIRNAKSIZ
  // (bare) değerlerde geri açma YAPILMAZ: kaynakta zaten `&quot;` yazan bir
  // model çıktısını `&amp;quot;`ye çevirip yolu bozardı.
  function attrsOf(escAttrs) {
    const out = {};
    const re = /([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:&quot;([\s\S]*?)&quot;|&#39;([\s\S]*?)&#39;|([^\s,}]+))/g;
    let m;
    while ((m = re.exec(String(escAttrs || '')))) {
      const quoted = m[2] != null ? m[2] : m[3];
      out[m[1].toLowerCase()] = quoted != null ? unescapeAttr(quoted) : String(m[4] || '');
    }
    return out;
  }

  const PURPOSE_TR = { output: 'ürettiği dosya', input: 'kaynak dosya', output_only: 'ürettiği dosya' };

  function fileCiteChip(escAttrs) {
    const a = attrsOf(escAttrs);
    let p = String(a.path || a.file || '').trim();
    if (!p) return '';
    let linePart = '';
    const lm = p.match(/#L?(\d+)$/);
    if (lm) { linePart = lm[1]; p = p.slice(0, lm.index); }
    const label = p.split(/[\\/]/).filter(Boolean).pop() || p;
    const role = PURPOSE_TR[String(a.purpose || '').toLowerCase()] || 'dosya';
    return '<a class="md-file-link md-filecite" href="#" data-open-file="' + escapeHtml(p) + '"' +
      (linePart ? ' data-line="' + escapeHtml(linePart) + '"' : '') +
      ' title="' + escapeHtml(label + ' — ' + role) + '">' + escapeHtml(label) + '</a>';
  }

  // Atıf işareti: arama yanıtlarında geçen 【turn0searchN】. render() çağrısı
  // sırasında geçerli kaynak haritası (citesCtx) varsa küçük, tıklanır bir
  // kaynak çipine dönüşür; yoksa ham işaret sadeleştirilerek bırakılır.
  const CITE_RE = /【(turn\d+search\d+)】/g;
  let citesCtx = null;

  function citeChip(refId) {
    const c = citesCtx && citesCtx[refId];
    if (!c) return '<span class="cite off">' + escapeHtml(refId.replace(/^turn\d+search/, '#')) + '</span>';
    const label = c.index ? String(c.index) : refId.replace(/^turn\d+search/, '');
    const title = (c.title || c.url || refId) + (c.host ? ' — ' + c.host : '');
    return '<a class="cite" href="' + escapeHtml(c.url || '#') + '" target="_blank" rel="noreferrer"' +
      ' title="' + escapeHtml(title) + '">' + escapeHtml(label) + '</a>';
  }

  // citeInline — düz metin gövdeleri (düşünce bloğu: markdown değil, escape'li
  // metin) için: metni escape eder, 【turn0searchN】 işaretlerini kaynak çipine
  // çevirir. Kaynak yoksa işaret sadeleştirilmiş hâlde kalır.
  function citeInline(text, cites) {
    const prev = citesCtx;
    citesCtx = cites || null;
    try {
      return escapeHtml(text == null ? '' : text).replace(CITE_RE, (m, ref) => citeChip(ref));
    } finally {
      citesCtx = prev;
    }
  }

  // *italik* — liste işaretleri ve tek yıldızlarla karışmasın diye temkinli.
  function __ITALIC_RE() {
    return /(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s.,;:!?)]|$)/gm;
  }

  function codeBlock(lang, code, unclosed) {
    const label = lang ? escapeHtml(lang) : 'kod';
    return (
      '<div class="code' + (unclosed ? ' streaming' : '') + '">' +
      '<div class="code-head"><span class="code-lang">' + label + '</span>' +
      '<button class="code-copy" data-copy type="button">' + tUI('Kopyala') + '</button></div>' +
      '<pre><code>' + escapeHtml(code) + '</code></pre></div>'
    );
  }

  // ── Mermaid / akış şeması — çizim renderer/flowchart.js motorunun işi ──
  // Yerleşim motoru ayrı dosyada: sohbet kartı, `diagram` aracının yazdığı
  // .svg dosyası ve denetim, AYNI motoru kullanır (tek kaynak, tek görünüm).
  // Motor yüklenmemişse ya da kaynak çizilemiyorsa davranış eskisi gibi:
  // blok kod olarak kalır — yanlış çizilmiş bir şema, çizilmemiş olandan kötüdür.
  function renderMermaidSvg(rawCode) {
    const fc = window.RemonaFlowchart;
    if (!fc || typeof fc.svg !== 'function') return null;
    return fc.svg(rawCode, { theme: 'app' });
  }

  function mermaidBlock(code, unclosed) {
    if (unclosed) return codeBlock('mermaid', code, true);
    const fc = window.RemonaFlowchart;
    if (!fc || typeof fc.svg !== 'function' || !fc.isFlowchart(code)) return codeBlock('mermaid', code, false);
    const svg = fc.svg(code, { theme: 'app' });
    if (!svg) return codeBlock('mermaid', code, false);
    // Başlık: `%% title: ...` satırı varsa o, yoksa nötr başlık.
    const title = (typeof fc.titleOf === 'function' && fc.titleOf(code)) || 'Akış Şeması (Mermaid)';
    return (
      '<div class="md-diagram" data-diagram-title="' + escapeHtml(title) + '">' +
      '<div class="md-diagram-head">' +
      '<span class="md-diagram-title">' + escapeHtml(title) + '</span>' +
      '<div class="md-diagram-actions">' +
      '<button class="md-diagram-toggle" data-diagram-toggle type="button">' + tUI('Kodu Göster') + '</button>' +
      '<button class="md-diagram-toggle" data-diagram-download type="button" title="' + tUI('Bağımsız SVG dosyası olarak kaydet') + '">' + tUI('SVG indir') + '</button>' +
      '<button class="code-copy" data-copy type="button">' + tUI('Kopyala') + '</button>' +
      '</div></div>' +
      '<div class="md-diagram-svg-wrap">' + svg + '</div>' +
      '<pre class="md-diagram-raw" hidden><code>' + escapeHtml(code) + '</code></pre>' +
      '</div>'
    );
  }

  // Diyagramı dosya olarak kaydetme — kartın KENDİ eylemi:
  // kodu yeniden BAĞIMSIZ belgeye çevirir (stil ve tema değişkenleri dosyanın
  // içinde; çift tıklayıp açıldığında sohbettekiyle aynı görünür) ve ana
  // süreçteki kaydet iletişim kutusuna verir. Kablo app.js yerine burada
  // kurulur: dinleyici yalnız kendi düğmesini hedefler ve belgeye bir kez eklenir.
  function diagramDocOf(card) {
    const fc = window.RemonaFlowchart;
    const raw = card ? card.querySelector('.md-diagram-raw code') : null;
    const code = raw ? raw.textContent : '';
    if (!fc || !code) return null;
    return { doc: fc.document(code, { title: fc.titleOf(code) }), code };
  }

  async function saveDiagram(btn) {
    const card = btn.closest('.md-diagram');
    const made = diagramDocOf(card);
    if (!made || !made.doc) return;
    const fc = window.RemonaFlowchart;
    const name = (fc.slug(fc.titleOf(made.code), 'diyagram') || 'diyagram') + '.svg';
    const label = btn.textContent;
    let said = '';
    try {
      const api = window.remona;
      if (api && typeof api.exportChat === 'function') {
        const r = await api.exportChat(made.doc, name, 'svg');
        if (r && r.canceled) return;
        said = r && r.ok ? 'Kaydedildi' : 'Kaydedilemedi';
      } else {
        const url = URL.createObjectURL(new Blob([made.doc], { type: 'image/svg+xml' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        said = 'İndirildi';
      }
    } catch (_) {
      said = 'Kaydedilemedi';
    }
    btn.textContent = said;
    setTimeout(() => { btn.textContent = label; }, 1800);
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('click', (e) => {
      const t = e.target && e.target.closest ? e.target.closest('[data-diagram-download]') : null;
      if (!t) return;
      e.preventDefault();
      saveDiagram(t);
    });
  }

  // ── GFM tabloları ──
  // Satırı hücrelere böler: uçtaki boş ayraç pipe'ları atılır, kalan | üzerinde
  // bölünür. Hücre içi kaçış (\|) desteklenir.
  function splitRow(line) {
    let s = String(line).trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  }

  // Ayraç satırı: her hücre :---, ---, :-:, ---: biçiminde olmalı.
  function isSepRow(line) {
    if (!line.includes('-') || !line.includes('|')) return false;
    const cells = splitRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
  }

  function cellAlign(sepCell) {
    if (sepCell.startsWith(':') && sepCell.endsWith(':')) return ' style="text-align:center"';
    if (sepCell.endsWith(':')) return ' style="text-align:right"';
    return '';
  }

  function tableHTML(head, rows, seps) {
    let h = '<div class="tbl"><table><thead><tr>';
    h += head.map((c, i) => '<th' + (seps[i] ? cellAlign(seps[i]) : '') + '>' + inline(c) + '</th>').join('');
    h += '</tr></thead><tbody>';
    h += rows.map((r) => {
      const tds = [];
      for (let i = 0; i < head.length; i++) {
        tds.push('<td' + (seps[i] ? cellAlign(seps[i]) : '') + '>' + inline(r[i] || '') + '</td>');
      }
      return '<tr>' + tds.join('') + '</tr>';
    }).join('');
    h += '</tbody></table></div>';
    return h;
  }

  const ALERT_META = {
    note: { title: 'Not', icon: 'info' },
    tip: { title: 'İpucu', icon: 'sparkle' },
    important: { title: 'Önemli', icon: 'flame' },
    warning: { title: 'Uyarı', icon: 'warn' },
    caution: { title: 'Dikkat', icon: 'x' },
  };

  function carouselBlock(rawBody) {
    const slides = String(rawBody || '')
      .split(/^\s*<!--\s*slide\s*-->\s*$/im)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!slides.length) return '';
    const dots = slides.map((_, idx) => (
      '<button type="button" class="md-carousel-dot' + (idx === 0 ? ' active' : '') +
      '" data-car-dot="' + idx + '" aria-label="Slayt ' + (idx + 1) + '"></button>'
    )).join('');
    const track = slides.map((s, idx) => (
      '<div class="md-carousel-slide' + (idx === 0 ? ' active' : '') +
      '" data-slide="' + idx + '"' + (idx === 0 ? '' : ' hidden') + '>' +
      renderBody(s) + '</div>'
    )).join('');
    return (
      '<div class="md-carousel" data-carousel data-idx="0">' +
      '<div class="md-carousel-bar">' +
      '<span data-car-ind>1 / ' + slides.length + '</span>' +
      '<div class="md-carousel-dots">' + dots + '</div>' +
      '<div class="md-carousel-nav">' +
      '<button type="button" class="md-carousel-btn" data-car-prev>‹ Önceki</button>' +
      '<button type="button" class="md-carousel-btn" data-car-next>Sonraki ›</button>' +
      '</div></div>' +
      '<div class="md-carousel-track">' + track + '</div>' +
      '</div>'
    );
  }

  function alertBlock(kind, bodyLines) {
    const k = String(kind || 'note').toLowerCase();
    const meta = ALERT_META[k] || ALERT_META.note;
    const ico = (window.RemonaIcons && window.RemonaIcons.svg)
      ? window.RemonaIcons.svg(meta.icon, 14)
      : '';
    const bodyHtml = renderBody(bodyLines.join('\n'));
    return (
      '<div class="md-alert md-alert-' + escapeHtml(k) + '">' +
      '<div class="md-alert-title"><span class="md-alert-icon">' + ico + '</span><span>' + meta.title + '</span></div>' +
      '<div class="md-alert-body">' + bodyHtml + '</div>' +
      '</div>'
    );
  }

  function render(text, opts) {
    const src = String(text == null ? '' : text);
    // Atıf çipleri yalnız bu render çağrısı boyunca görünür (senkron).
    citesCtx = (opts && opts.cites) || null;
    try {
      return renderBody(src);
    } finally {
      citesCtx = null;
    }
  }

  function renderBody(src) {
    const lines = src.split('\n');
    let html = '';
    let i = 0;
    let para = [];
    let list = null; // { type: 'ul' | 'ol', items: [] }

    const flushPara = () => {
      if (para.length) {
        html += '<p>' + para.map(inline).join('<br>') + '</p>';
        para = [];
      }
    };
    const flushList = () => {
      if (list) {
        html += '<' + list.type + '>' + list.items.map((it) => '<li>' + inline(it) + '</li>').join('') + '</' + list.type + '>';
        list = null;
      }
    };

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      // 4-backtick veya 3-backtick kod / carousel / mermaid bloğu
      const fenceMatch = trimmed.match(/^(`{3,})(.*)$/);
      if (fenceMatch) {
        flushPara(); flushList();
        const fence = fenceMatch[1];
        const lang = fenceMatch[2].trim();
        const buf = [];
        i++;
        const closeRe = new RegExp('^' + fence + '\\s*$');
        while (i < lines.length && !closeRe.test(lines[i].trim())) { buf.push(lines[i]); i++; }
        const closed = i < lines.length;
        if (closed) i++;
        const langLow = lang.toLowerCase();
        if (langLow === 'carousel') {
          html += carouselBlock(buf.join('\n'));
        } else if (langLow === 'mermaid') {
          html += mermaidBlock(buf.join('\n'), !closed);
        } else {
          html += codeBlock(lang, buf.join('\n'), !closed);
        }
        continue;
      }

      // $$ ... $$ matematik bloğu
      if (/^\$\$/.test(trimmed)) {
        flushPara(); flushList();
        if (trimmed.length > 4 && trimmed.endsWith('$$')) {
          html += '<div class="md-math-block">' + escapeHtml(trimmed.slice(2, -2).trim()) + '</div>';
          i++;
          continue;
        }
        const mathBuf = [];
        const firstRest = trimmed.slice(2).trim();
        if (firstRest) mathBuf.push(firstRest);
        i++;
        while (i < lines.length && !/\$\$\s*$/.test(lines[i].trim())) {
          mathBuf.push(lines[i]);
          i++;
        }
        if (i < lines.length) {
          const lastRest = lines[i].trim().replace(/\$\$\s*$/, '').trim();
          if (lastRest) mathBuf.push(lastRest);
          i++;
        }
        html += '<div class="md-math-block">' + escapeHtml(mathBuf.join('\n')) + '</div>';
        continue;
      }

      // <agent-embed src="..."></agent-embed>
      const embedMatch = trimmed.match(/^<agent-embed\s+src="([^"]+)"(?:\s+title="([^"]*)")?\s*><\/agent-embed>$/i);
      if (embedMatch) {
        flushPara(); flushList();
        const rawSrc = embedMatch[1];
        const title = embedMatch[2] || rawSrc.split(/[\\/]/).pop() || 'Widget';
        html += (
          '<div class="agent-embed-card">' +
          '<div class="agent-embed-bar"><span>' + escapeHtml(title) + '</span>' +
          '<button type="button" class="md-carousel-btn" data-embed-open="' + escapeHtml(rawSrc) + '">Panelde Aç</button></div>' +
          '<iframe class="agent-embed-frame" data-embed-src="' + escapeHtml(rawSrc) + '" sandbox="allow-scripts"></iframe>' +
          '</div>'
        );
        i++;
        continue;
      }

      // boş satır
      if (/^\s*$/.test(line)) { flushPara(); flushList(); i++; continue; }

      // GFM tablo: | a | b | biçiminde satır + altında ayraç satırı
      if (line.includes('|') && i + 1 < lines.length && isSepRow(lines[i + 1])) {
        const head = splitRow(line);
        const seps = splitRow(lines[i + 1]);
        if (head.length > 1 && seps.length === head.length) {
          flushPara(); flushList();
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].includes('|') && !/^\s*$/.test(lines[i])) {
            rows.push(splitRow(lines[i]));
            i++;
          }
          html += tableHTML(head, rows, seps);
          continue;
        }
      }

      let m;

      // başlık
      if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
        flushPara(); flushList();
        const lvl = Math.min(m[1].length + 2, 6);
        html += '<h' + lvl + '>' + inline(m[2]) + '</h' + lvl + '>';
        i++; continue;
      }

      // alıntı veya GitHub Alert (> [!NOTE], > [!TIP], > [!IMPORTANT], > [!WARNING], > [!CAUTION])
      if ((m = line.match(/^>\s?(.*)$/))) {
        flushPara(); flushList();
        const alertFirst = m[1].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i);
        if (alertFirst) {
          const kind = alertFirst[1].toLowerCase();
          const alertLines = [];
          if (alertFirst[2]) alertLines.push(alertFirst[2]);
          i++;
          while (i < lines.length && /^>\s?(.*)$/.test(lines[i])) {
            alertLines.push(lines[i].replace(/^>\s?/, ''));
            i++;
          }
          html += alertBlock(kind, alertLines);
          continue;
        }
        const quoteLines = [inline(m[1])];
        i++;
        while (i < lines.length && /^>\s?(.*)$/.test(lines[i]) && !/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.test(lines[i])) {
          quoteLines.push(inline(lines[i].replace(/^>\s?/, '')));
          i++;
        }
        html += '<blockquote>' + quoteLines.join('<br>') + '</blockquote>';
        continue;
      }

      // yatay çizgi
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        flushPara(); flushList();
        html += '<hr>';
        i++; continue;
      }

      // madde listesi
      if ((m = line.match(/^\s*[-*+]\s+(.*)$/))) {
        flushPara();
        if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; }
        list.items.push(m[1]);
        i++; continue;
      }

      // numaralı liste
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
        flushPara();
        if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; }
        list.items.push(m[1]);
        i++; continue;
      }

      para.push(line);
      i++;
    }

    flushPara(); flushList();
    return html;
  }

  window.RemonaMarkdown = { render, escapeHtml, citeInline, renderMermaidSvg };
})();
