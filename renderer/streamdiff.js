// Kalıcı diff bloğu (masaüstü istemcisi).
//
// NEDEN: düzenleyen araç çağrısının diff'i bugün yalnız araç KARTININ içinde,
// katlanır gövdede duruyor. Kullanıcı akışı okurken "ne değişti" sorusunun
// cevabı kartı açmadan görünmüyor; sohbet yeniden açıldığında kart kapalıysa
// değişiklik tamamen görünmez oluyor.
//
// Bu modül, tamamlanmış düzenleme çağrılarından MESAJ BALONUNDA kalıcı bir
// diff bloğu üretir: dosya yolu, +/- sayıları ve ilk satırlardan oluşan kısa
// bir gövde; "tümünü göster" ile tamamı.
//
// Saf katman: DOM yok, IPC yok. Aynı dosya Node tarafında `require` edilir
// (denetim kapısı), tarayıcıda `window.RemonaStreamDiff` olur.

(function (root) {
  'use strict';

  // Satır sınırları: çok büyük yamalarda LCS maliyeti patlar; eşiğin üstünde
  // diff hesaplanmaz, "çok büyük" bloğu gösterilir (veri kaybı yok).
  const LCS_CELL_BUDGET = 250000;
  // Kalıcı blokta varsayılan görünen satır sayısı (kısa tutulur: mesaj akışı).
  const PREVIEW_ROWS = 12;
  // Bir blokta en fazla gösterilen satır (tamamı açıldığında da tavan var).
  const MAX_ROWS = 400;

  function splitLines(text) {
    const s = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    if (s === '') return [];
    const lines = s.split('\n');
    // Sondaki satır sonu bir SATIR DEĞİLDİR: "z\n" tek satırdır (git/wc eşi).
    // Araç satırındaki rozet, kalıcı diff bloğu ve koşu alt bilgisi aynı kuralı
    // kullanmalı — yoksa aynı yazma için üç yerde üç sayı çıkar.
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  // diffOps — satır LCS'i; çıktı sıralı op listesi: { t:' '|'-'|'+', lines:[] }.
  function diffOps(oldLines, newLines) {
    const a = Array.isArray(oldLines) ? oldLines : [];
    const b = Array.isArray(newLines) ? newLines : [];
    if (!a.length) return b.length ? [{ t: '+', lines: b.slice() }] : [];
    if (!b.length) return a.length ? [{ t: '-', lines: a.slice() }] : [];
    if (a.length * b.length > LCS_CELL_BUDGET) return null;

    // Klasik LCS tablosu (küçük yamalar için yeterli ve öngörülebilir).
    const n = a.length;
    const m = b.length;
    const table = new Array(n + 1);
    for (let i = 0; i <= n; i++) table[i] = new Uint32Array(m + 1);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i][j] = a[i] === b[j]
          ? table[i + 1][j + 1] + 1
          : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }

    const ops = [];
    const push = (t, line) => {
      const last = ops[ops.length - 1];
      if (last && last.t === t) last.lines.push(line);
      else ops.push({ t, lines: [line] });
    };
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { push(' ', a[i]); i++; j++; continue; }
      if (table[i + 1][j] >= table[i][j + 1]) { push('-', a[i]); i++; continue; }
      push('+', b[j]); j++;
    }
    while (i < n) { push('-', a[i]); i++; }
    while (j < m) { push('+', b[j]); j++; }
    return ops;
  }

  // toHunks — op listesini bağlam satırlı bölütlere çevirir.
  //
  // Kural (standart unified diff): değişmeyen satırlar düzleştirilir; birbirine
  // `2*context` satırdan yakın değişiklikler AYNI bölütte kalır, uzaktakiler
  // yeni bölüt açar. Her bölüt iki yanından `context` satır alır; `gapBefore`
  // araya giren (gösterilmeyen) satırlar olduğunu bildirir.
  function toHunks(ops, context) {
    const ctx = Math.max(0, Number.isFinite(context) ? context : 3);
    const list = Array.isArray(ops) ? ops : [];

    const flat = [];
    for (const op of list) for (const ln of op.lines) flat.push({ t: op.t, text: ln });

    const changes = [];
    for (let i = 0; i < flat.length; i++) if (flat[i].t !== ' ') changes.push(i);
    // Değişiklik yoksa bölüt de yok: "diff" göstermenin anlamı kalmaz.
    if (!changes.length) return [];

    const groups = [];
    let start = changes[0];
    let end = changes[0];
    for (let k = 1; k < changes.length; k++) {
      const i = changes[k];
      if (i - end > ctx * 2) { groups.push([start, end]); start = i; }
      end = i;
    }
    groups.push([start, end]);

    return groups.map(([s, e], gi) => {
      const from = Math.max(0, s - ctx);
      const to = Math.min(flat.length - 1, e + ctx);
      return { gapBefore: gi > 0 || from > 0, lines: flat.slice(from, to + 1) };
    });
  }

  // summarize — hunks üzerinden +/- sayıları ve kırpma bilgisi.
  function summarize(hunks) {
    let adds = 0;
    let dels = 0;
    let rows = 0;
    for (const h of hunks || []) {
      for (const line of h.lines) {
        rows++;
        if (line.t === '+') adds++;
        else if (line.t === '-') dels++;
      }
    }
    return { adds, dels, rows, hunks: (hunks || []).length };
  }

  // blockForTool — düzenleyen bir araç çağrısından diff bloğu üretir.
  // Desteklenen: edit_file (old_string/new_string), write_file (content),
  // patch (patch_text → her dosya ayrı blok).
  // Döner: blok dizisi (patch'te birden fazla) ya da boş dizi.
  function blockForTool(name, args) {
    const a = args && typeof args === 'object' ? args : {};
    const tool = String(name || '');
    if (tool === 'edit_file') {
      if (typeof a.old_string !== 'string' || typeof a.new_string !== 'string') return [];
      const oldLines = splitLines(a.old_string);
      const newLines = splitLines(a.new_string);
      const ops = diffOps(oldLines, newLines);
      if (!ops) return [{ path: String(a.path || ''), tooBig: true, hunks: [], adds: 0, dels: 0, rows: 0 }];
      const hunks = toHunks(ops, 3);
      const sum = summarize(hunks);
      // NOT: `sum.hunks` bir SAYIDIR — açık `hunks` alanı ondan SONRA gelmeli,
      // yoksa dizi sayıyla ezilir (render sessizce boşalır).
      return [{ path: String(a.path || ''), tooBig: false, ...sum, hunks }];
    }
    if (tool === 'write_file') {
      if (typeof a.content !== 'string') return [];
      const lines = splitLines(a.content);
      const hunks = toHunks([{ t: '+', lines }], 3);
      const sum = summarize(hunks);
      return [{ path: String(a.path || ''), tooBig: false, ...sum, hunks }];
    }
    if (tool === 'patch') {
      return blocksFromPatch(String(a.patch_text || ''));
    }
    return [];
  }

  // blocksFromPatch — yama metnini dosya başına bloğa çevirir. Yama dili
  // `*** Add File:` / `*** Update File:` / `*** Delete File:` başlıklarıyla
  // ayrılır; +/- satırları doğrudan okunur (eşleştirme yapılmaz — bu bir
  // ÖNİZLEME, uygulama değil).
  function blocksFromPatch(text) {
    const blocks = [];
    let cur = null;
    const flush = () => {
      if (!cur) return;
      const sum = summarize([{ lines: cur.lines }]);
      // `sum.hunks` sayıdır; dizi alanı sonra gelir (ezilme olmasın).
      blocks.push({ ...sum, path: cur.path, kind: cur.kind, tooBig: false, hunks: [{ lines: cur.lines }] });
      cur = null;
    };
    for (const raw of splitLines(text)) {
      const line = raw;
      const head = /^\*\*\*\s+(Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line);
      if (head) {
        flush();
        cur = {
          path: head[2],
          kind: head[1].toLowerCase(),
          lines: head[1] === 'Add' ? [] : [],
        };
        continue;
      }
      if (/^\*\*\*\s+(Begin|End) Patch\s*$/.test(line)) { flush(); continue; }
      if (!cur) continue;
      if (line.startsWith('@@') || line.startsWith('*** Move to:')) continue;
      if (line.startsWith('-')) cur.lines.push({ t: '-', text: line.slice(1) });
      else if (line.startsWith('+')) cur.lines.push({ t: '+', text: line.slice(1) });
      else if (line.startsWith(' ')) cur.lines.push({ t: ' ', text: line.slice(1) });
      else if (line === '') cur.lines.push({ t: ' ', text: '' });
    }
    flush();
    return blocks;
  }

  // collectForMessage — mesajın timeline'ından kalıcı diff blokları çıkarır.
  // Yalnız TAMAMLANMIŞ ve BAŞARILI düzenleme çağrıları girer: yarım kalan ya
  // da reddedilen çağrı diff'i "yapıldı" izlenimi vermemeli.
  function collectForMessage(items) {
    const out = [];
    for (const it of items || []) {
      if (!it || (it.kind && it.kind !== 'ready')) continue;
      if (it.status !== 'ok' && it.status !== 'done') continue;
      const name = it.name;
      if (name !== 'edit_file' && name !== 'write_file' && name !== 'patch') continue;
      let args = it.args;
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { continue; }
      }
      for (const block of blockForTool(name, args)) {
        if (block.rows > 0 || block.tooBig) out.push(block);
      }
    }
    return out;
  }

  // lineRows — bloğun gösterilecek satırları; `open` değilse PREVIEW_ROWS ile
  // kırpılır. Döner: { rows, hidden }.
  function lineRows(block, open) {
    const all = [];
    for (const h of block.hunks || []) {
      if (h.gapBefore && all.length) all.push({ t: '…', text: '' });
      for (const line of h.lines) all.push(line);
    }
    const limit = open ? MAX_ROWS : PREVIEW_ROWS;
    return { rows: all.slice(0, limit), hidden: Math.max(0, all.length - limit), total: all.length };
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // toHTML — tek blok. `idx` tıklama tutamacının anahtarıdır.
  function toHTML(block, idx, open) {
    const b = block || {};
    const { rows, hidden, total } = lineRows(b, !!open);
    const head = [];
    head.push(`<span class="mdiff-path">${esc(b.path || 'dosya')}</span>`);
    if (b.adds) head.push(`<span class="mdiff-add">+${b.adds}</span>`);
    if (b.dels) head.push(`<span class="mdiff-del">-${b.dels}</span>`);
    if (b.tooBig) head.push('<span class="mdiff-note">çok büyük — diff hesaplanmadı</span>');
    const body = rows.map((line) => {
      const cls = line.t === '+' ? 'add' : line.t === '-' ? 'del' : line.t === '…' ? 'gap' : 'ctx';
      const sign = line.t === '…' ? '⋯' : (line.t === ' ' ? '' : line.t);
      return `<div class="mdl ${cls}"><span class="mdl-s">${esc(sign)}</span><span class="mdl-t">${esc(line.text)}</span></div>`;
    }).join('');
    const more = hidden
      ? `<button class="mdiff-more" data-mdiff-more="${idx}" type="button">${open ? 'Daralt' : `${hidden} satır daha`}</button>`
      : '';
    const count = total > 0 ? `<span class="mdiff-count">${total} satır</span>` : '';
    return `<div class="msg-diff" data-mdiff="${idx}">`
      + `<div class="mdiff-head">${head.join('')}${count}</div>`
      + `<div class="mdiff-body">${body || '<div class="mdl gap"><span class="mdl-s">⋯</span><span class="mdl-t">değişiklik yok</span></div>'}</div>`
      + (more ? `<div class="mdiff-foot">${more}</div>` : '')
      + '</div>';
  }

  // toHTMLAll — mesajın tüm blokları. Boşsa ''.
  function toHTMLAll(blocks, isOpen) {
    const list = Array.isArray(blocks) ? blocks : [];
    if (!list.length) return '';
    const open = typeof isOpen === 'function' ? isOpen : () => false;
    return list.map((b, i) => toHTML(b, i, !!open(i))).join('');
  }

  const api = {
    LCS_CELL_BUDGET,
    PREVIEW_ROWS,
    MAX_ROWS,
    splitLines,
    diffOps,
    toHunks,
    summarize,
    blockForTool,
    blocksFromPatch,
    collectForMessage,
    lineRows,
    toHTML,
    toHTMLAll,
  };
  if (root) root.RemonaStreamDiff = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
