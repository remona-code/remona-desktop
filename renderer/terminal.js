// reMona — tümleşik terminal paneli: SOHBET BAŞINA kalıcı kabuk.
//
// Üst çubuktaki terminal düğmesi (Ctrl+J) bu paneli açar; panel sohbetin
// ALTINDA durur ve kabuk proje klasöründe açılır. Oturum sohbete özeldir:
// sohbet değişince o sohbetin kabuğu görünür, öteki arka planda yaşar
// (süreç ana süreçte — providers/terminal.js). Görünürlüğün ve oturum
// ömrünün TEK sahibi bu modüldür; app.js yalnız setScope/dropScope/toggle
// çağırır, doğrudan `hidden` yazmaz (sidedock.js ile aynı sözleşme).
//
// NEDEN KENDİ VT KATMANI VAR: xterm.js gibi bir paket bağımlılığı
// eklenmiyor. Kabuk artık GERÇEK bir PTY'de koşuyor (providers/terminal.js,
// node-pty/ConPTY); terminalin ihtiyaç duyduğu VT alt kümesi burada yazılı —
// SGR renkleri (16/256/truecolor), imleç hareketleri, satır/ekran silme,
// \r · \b · \t, alternatif ekran ve cols'ta otomatik sarma.
//
// GİRDİ MODELİ: PTY modunda tuşlar HAM olarak kabuğa gider (Enter = CR,
// Backspace = DEL, oklar = CSI); yankıyı, geçmişi ve tamamlamayı kabuk
// yapar. Aşağıdaki yerel satır düzenleyici eski/borulu oturumlar için
// yedek olarak durur; yeni oturumlarda `v.pty` bayrağı ham yolu seçer.
'use strict';

(function () {
  if (!window.remona || !window.remona.termOpen) return; // eski preload: yüzey açılmaz

  const $ = (sel, root = document) => root.querySelector(sel);
  const el = (id) => document.getElementById(id);

  const MAX_LINES = 3000;      // model tavanı (scrollback)
  const HISTORY_MAX = 100;     // oturum başına komut geçmişi
  const DEFAULT_HEIGHT = 280;
  const MIN_HEIGHT = 120;
  const MAX_HEIGHT_SHARE = 0.72; // ana panelin en fazla bu kadarı terminale gider
  // Kabuk istemi bekleme penceresi. Bu süre dolmadan gelen çıktı "istem"
  // sayılır; dolmazsa kapı kendiliğinden açılır ve bekleyen satır gider.
  const PROMPT_WAIT_MS = 1500;

  // ANSI 16 renk tema tokenlarından gelir (açık tema ayrı override yazar);
  // 256/truecolor değerleri veridir, hesaplanır.
  const ANSI_VARS = [
    '--ansi-0', '--ansi-1', '--ansi-2', '--ansi-3',
    '--ansi-4', '--ansi-5', '--ansi-6', '--ansi-7',
    '--ansi-8', '--ansi-9', '--ansi-10', '--ansi-11',
    '--ansi-12', '--ansi-13', '--ansi-14', '--ansi-15',
  ];
  const CTRL = /[\x00-\x1f\x7f]/;
  let measureCtx = null;   // canvas: hücre genişliği ölçümü
  let sizeTimer = null;    // boyut bildirimini birleştiren zamanlayıcı

  function xterm256(n) {
    if (n < 16) return 'var(' + ANSI_VARS[n] + ')';
    if (n < 232) {
      const i = n - 16;
      const lv = (v) => (v === 0 ? 0 : 55 + v * 40);
      return `rgb(${lv(Math.floor(i / 36))},${lv(Math.floor((i % 36) / 6))},${lv(i % 6)})`;
    }
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }

  const styleCache = new Map();
  function styleCss(key) {
    if (!key) return '';
    let css = styleCache.get(key);
    if (css !== undefined) return css;
    const p = String(key).split('|');
    const fg = p[0] ? colorOf(p[0]) : '';
    const bg = p[1] ? colorOf(p[1]) : '';
    const bold = p[2] === '1', dim = p[3] === '1', ital = p[4] === '1';
    const und = p[5] === '1', str = p[6] === '1', inv = p[7] === '1';
    let out = '';
    if (inv) {
      // Ters video: ön/arka plan yer değiştirir (filtre yerine gerçek takas).
      out += 'color:' + (bg || 'var(--term-bg)') + ';background:' + (fg || 'var(--term-fg)') + ';';
    } else {
      if (fg) out += 'color:' + fg + ';';
      if (bg) out += 'background:' + bg + ';';
    }
    if (bold) out += 'font-weight:600;';
    if (dim) out += 'opacity:.72;';
    if (ital) out += 'font-style:italic;';
    if (und && str) out += 'text-decoration:underline line-through;';
    else if (und) out += 'text-decoration:underline;';
    else if (str) out += 'text-decoration:line-through;';
    styleCache.set(key, out);
    return out;
  }

  function colorOf(spec) {
    const f = String(spec).split(',').map(Number);
    if (f[0] === 0) return 'var(' + ANSI_VARS[f[1]] + ')';
    if (f[0] === 1) return xterm256(f[1]);
    return `rgb(${f[1]},${f[2]},${f[3]})`;
  }

  // ────────────────────────────── ekran modeli ──────────────────────────────
  //
  // Satırlar "run" listesidir: { t: metin, s: stil anahtarı }. Stil anahtarı
  // SGR durumundan türetilir ve yalnız DEĞİŞTİĞİNDE yeni run açılır —
  // böylece renkli çıktı (npm, git) hücre hücre nesne üretmez.

  function createScreen(maxLines) {
    let lines = [{ runs: [] }];
    let row = 0;
    let col = 0;
    let trimmed = 0;
    let dirtyFrom = 0;
    let generation = 0;
    let alt = null;
    let escBuf = '';
    let cursorVisible = true;
    let savedCursor = null;
    // PTY sütun sayısı: 0 = sarma yok (borulu eski mod). PTY modunda renderer
    // satırı cols'ta sarar; sarma işini kabuğa bırakmak imleç konumlarını
    // kaydırırdı (ConPTY satır sonunda imleci kendi taşır).
    let cols = 0;
    const st = { fg: '', bg: '', bold: 0, dim: 0, ital: 0, und: 0, str: 0, inv: 0 };

    function lineAt(i) {
      while (lines.length <= i) lines.push({ runs: [] });
      return lines[i];
    }
    function touch(i) { if (i < dirtyFrom) dirtyFrom = i; }
    function lineLen(line) {
      let n = 0;
      for (const r of line.runs) n += r.t.length;
      return n;
    }
    function mergeRuns(line) {
      const out = [];
      for (const r of line.runs) {
        if (!r.t) continue;
        const last = out[out.length - 1];
        if (last && last.s === r.s) last.t += r.t;
        else out.push({ t: r.t, s: r.s });
      }
      line.runs = out;
    }
    function insertAt(i, at, text, style) {
      if (!text) return;
      const line = lineAt(i);
      let pos = 0;
      for (let k = 0; k < line.runs.length; k++) {
        const r = line.runs[k];
        if (at <= pos + r.t.length) {
          const off = at - pos;
          const head = r.t.slice(0, off);
          const tail = r.t.slice(off);
          const repl = [];
          if (head) repl.push({ t: head, s: r.s });
          repl.push({ t: text, s: style });
          if (tail) repl.push({ t: tail, s: r.s });
          line.runs.splice(k, 1, ...repl);
          mergeRuns(line);
          touch(i);
          return;
        }
        pos += r.t.length;
      }
      line.runs.push({ t: text, s: style });
      mergeRuns(line);
      touch(i);
    }
    function deleteAt(i, from, count) {
      if (count <= 0) return;
      const line = lineAt(i);
      const out = [];
      let pos = 0;
      for (const r of line.runs) {
        const start = pos;
        const end = pos + r.t.length;
        pos = end;
        const a = Math.max(start, from);
        const b = Math.min(end, from + count);
        if (b <= a) { out.push(r); continue; }
        const head = r.t.slice(0, a - start);
        const tail = r.t.slice(b - start);
        if (head) out.push({ t: head, s: r.s });
        if (tail) out.push({ t: tail, s: r.s });
      }
      line.runs = out;
      mergeRuns(line);
      touch(i);
    }
    // overwriteAt — bölgeyi silip yerine yazar (yerel yankı: uzunluk korunur).
    function overwriteAt(i, at, text, style) {
      const line = lineAt(i);
      const len = lineLen(line);
      if (at > len) insertAt(i, len, ' '.repeat(at - len), '');
      const count = Math.min(text.length, Math.max(0, lineLen(line) - at));
      if (count > 0) deleteAt(i, at, count);
      insertAt(i, at, text, style);
    }

    // writeText — imleçten yaz ve cols'a gelince satırı sar. Sarma KARAKTER
    // bazında yapılır: geniş metin tek seferde gelse bile satır sınırı
    // aşılmaz; comctl/ConPTY'nin beklediği "imleç son sütunda, sonraki
    // karakter yeni satırda" modeli korunur.
    function writeText(text, style) {
      if (!text) return;
      if (!cols) {
        insertAt(row, col, text, style);
        col += text.length;
        return;
      }
      let off = 0;
      while (off < text.length) {
        if (col >= cols) newline();
        const room = cols - col;
        const part = text.slice(off, off + room);
        insertAt(row, col, part, style);
        col += part.length;
        off += part.length;
      }
    }

    function styleKey() {
      return [st.fg, st.bg, st.bold, st.dim, st.ital, st.und, st.str, st.inv].join('|');
    }

    function newline() {
      row++;
      col = 0;
      lineAt(row);
      touch(row);
    }

    function trim() {
      if (lines.length <= maxLines) return;
      const drop = lines.length - maxLines;
      lines.splice(0, drop);
      trimmed += drop;
      row = Math.max(0, row - drop);
      dirtyFrom = 0;
    }

    function sgr(nums) {
      for (let i = 0; i < nums.length; i++) {
        const p = nums[i];
        if (p === 0) {
          st.fg = ''; st.bg = ''; st.bold = 0; st.dim = 0;
          st.ital = 0; st.und = 0; st.str = 0; st.inv = 0;
        } else if (p === 1) st.bold = 1;
        else if (p === 2) st.dim = 1;
        else if (p === 3) st.ital = 1;
        else if (p === 4) st.und = 1;
        else if (p === 7) st.inv = 1;
        else if (p === 9) st.str = 1;
        else if (p === 21 || p === 22) { st.bold = 0; st.dim = 0; }
        else if (p === 23) st.ital = 0;
        else if (p === 24) st.und = 0;
        else if (p === 27) st.inv = 0;
        else if (p === 29) st.str = 0;
        else if (p >= 30 && p <= 37) st.fg = '0,' + (p - 30);
        else if (p === 39) st.fg = '';
        else if (p >= 40 && p <= 47) st.bg = '0,' + (p - 40);
        else if (p === 49) st.bg = '';
        else if (p >= 90 && p <= 97) st.fg = '0,' + (p - 90 + 8);
        else if (p >= 100 && p <= 107) st.bg = '0,' + (p - 100 + 8);
        else if (p === 38 || p === 48) {
          const kind = nums[i + 1];
          if (kind === 5) {
            const spec = '1,' + (nums[i + 2] || 0);
            if (p === 38) st.fg = spec; else st.bg = spec;
            i += 2;
          } else if (kind === 2) {
            const spec = '2,' + (nums[i + 2] || 0) + ',' + (nums[i + 3] || 0) + ',' + (nums[i + 4] || 0);
            if (p === 38) st.fg = spec; else st.bg = spec;
            i += 4;
          }
        }
      }
    }

    function eraseLine(mode) {
      const line = lineAt(row);
      const len = lineLen(line);
      if (mode === 2) line.runs = [];
      else if (mode === 1) deleteAt(row, 0, Math.min(col, len));
      else deleteAt(row, col, Math.max(0, len - col));
      touch(row);
    }

    function eraseDisplay(mode) {
      const line = lineAt(row);
      const len = lineLen(line);
      // 3 = kaydırma geçmişini sil. Görünür ekranı korur; bizde ayrı bir
      // kaydırma geçmişi katmanı yok, bu yüzden yoksayılır.
      if (mode === 3) return;
      if (mode === 2) {
        lines = [{ runs: [] }];
        row = 0; col = 0; trimmed = 0; dirtyFrom = 0; generation++;
        return;
      }
      if (mode === 1) {
        for (let i = 0; i < row; i++) lines[i].runs = [];
        deleteAt(row, 0, Math.min(col, len));
        touch(0);
        return;
      }
      deleteAt(row, col, Math.max(0, len - col));
      lines.length = Math.max(1, row + 1);
      touch(row);
    }

    function enterAlt() {
      if (alt) return;
      alt = { lines, row, col, trimmed };
      lines = [{ runs: [] }];
      row = 0; col = 0; trimmed = 0; dirtyFrom = 0; generation++;
    }
    function exitAlt() {
      if (!alt) return;
      lines = alt.lines; row = alt.row; col = alt.col; trimmed = alt.trimmed;
      alt = null; dirtyFrom = 0; generation++;
    }

    function csi(raw, final) {
      const priv = raw[0] === '?' || raw[0] === '>' || raw[0] === '<' || raw[0] === '=';
      const body = priv ? raw.slice(1) : raw;
      const nums = body.split(';').map((x) => (x === '' ? 0 : parseInt(x, 10) || 0));
      const n = nums[0] || 1;
      switch (final) {
        case 'm': sgr(nums); break;
        case 'A': row = Math.max(0, row - n); break;
        case 'B': row = Math.min(lines.length, row + n); lineAt(row); break;
        case 'C': col = Math.min(cols ? cols - 1 : Number.MAX_SAFE_INTEGER, col + n); break;
        case 'D': col = Math.max(0, col - n); break;
        case 'E': row = Math.min(lines.length, row + n); lineAt(row); col = 0; break;
        case 'F': row = Math.max(0, row - n); col = 0; break;
        case 'G': col = Math.min(Math.max(0, n - 1), cols ? cols - 1 : Number.MAX_SAFE_INTEGER); break;
        case 'd': row = Math.max(0, n - 1); lineAt(row); break;
        case 'H': case 'f': {
          row = Math.max(0, (nums[0] || 1) - 1);
          col = Math.min(Math.max(0, (nums[1] || 1) - 1), cols ? cols - 1 : Number.MAX_SAFE_INTEGER);
          lineAt(row);
          break;
        }
        case 'J': eraseDisplay(nums[0] || 0); break;
        case 'K': eraseLine(nums[0] || 0); break;
        case 'P': deleteAt(row, col, cols ? Math.min(n, Math.max(0, cols - col)) : n); break;
        case 'X': overwriteAt(row, col, ' '.repeat(cols ? Math.min(n, Math.max(0, cols - col)) : n), ''); break;
        case '@': insertAt(row, col, ' '.repeat(cols ? Math.min(n, Math.max(0, cols - col)) : n), styleKey()); break;
        case 'L': {
          const blank = [];
          for (let i = 0; i < n; i++) blank.push({ runs: [] });
          lines.splice(row, 0, ...blank);
          touch(row);
          break;
        }
        case 'M': {
          lines.splice(row, n);
          if (!lines.length) lines.push({ runs: [] });
          lineAt(row);
          touch(row);
          break;
        }
        case 'S': lines.splice(0, n); lines.push(...Array.from({ length: n }, () => ({ runs: [] }))); dirtyFrom = 0; break;
        case 'T': lines.splice(lines.length - n, n); lines.unshift(...Array.from({ length: n }, () => ({ runs: [] }))); dirtyFrom = 0; break;
        case 's': savedCursor = { row, col }; break;
        case 'u': if (savedCursor) { row = savedCursor.row; col = savedCursor.col; lineAt(row); } break;
        case 'h': case 'l': {
          if (priv && raw[0] === '?') {
            const on = final === 'h';
            for (const v of nums) {
              if (v === 25) cursorVisible = on;
              else if (v === 1049) { if (on) enterAlt(); else exitAlt(); }
              // 2004 (bracketed paste) · 1000/1002/1006 (fare) · 7 (autowrap):
              // borulu terminalde karşılığı yok — yoksayılır.
            }
          }
          break;
        }
        default: break; // r · n · t · c …: desteklenmiyor, sessizce atlanır
      }
      // İmleç satır sınırlarında kalır (kayan içerik modelde tutulmaz).
      if (row < 0) row = 0;
      lineAt(row);
    }

    // parseEscape — i dizinindeki ESC dizisini işler; biten diziden SONRAKİ
    // dizini döner. Dizi parça sınırında bölünmüşse -1 (çağıran bekletir).
    function parseEscape(s, i) {
      const c1 = s[i + 1];
      if (c1 === undefined) return -1;
      if (c1 === '[') {
        let k = i + 2;
        while (k < s.length && !/[@-~]/.test(s[k])) k++;
        if (k >= s.length) return s.length - i > 256 ? i + 2 : -1; // bozuk/uzun: ESC'yi at
        csi(s.slice(i + 2, k), s[k]);
        return k + 1;
      }
      if (c1 === ']' || c1 === 'P' || c1 === '^' || c1 === '_') {
        let k = i + 2;
        while (k < s.length) {
          if (s[k] === '\x07') return k + 1;
          if (s[k] === '\x1b') {
            if (s[k + 1] === undefined) return -1;
            if (s[k + 1] === '\\') return k + 2;
          }
          k++;
        }
        return s.length - i > 2048 ? i + 2 : -1;
      }
      if (c1 === '(' || c1 === ')' || c1 === '*' || c1 === '+' || c1 === '#' || c1 === '%') {
        return s[i + 2] === undefined ? -1 : i + 3;
      }
      return i + 2;
    }

    function feed(chunk) {
      const s = escBuf + chunk;
      escBuf = '';
      let i = 0;
      while (i < s.length) {
        const c = s[i];
        if (c === '\x1b') {
          const next = parseEscape(s, i);
          if (next < 0) { escBuf = s.slice(i); break; }
          i = next;
          continue;
        }
        if (c === '\r') { col = 0; i++; continue; }
        if (c === '\n' || c === '\x0b' || c === '\x0c') { newline(); i++; continue; }
        if (c === '\b') { col = Math.max(0, col - 1); i++; continue; }
        if (c === '\t') {
          const adv = 8 - (col % 8);
          writeText(' '.repeat(adv), styleKey());
          i++;
          continue;
        }
        if (c === '\x07') { i++; continue; } // zil: ses yok
        let j = i;
        while (j < s.length && !CTRL.test(s[j])) j++;
        if (j === i) { i++; continue; } // tek başına desteklenmeyen kontrol karakteri
        writeText(s.slice(i, j), styleKey());
        i = j;
      }
      trim();
    }

    return {
      feed,
      get lines() { return lines; },
      get cursor() { return { row, col }; },
      get cursorVisible() { return cursorVisible; },
      get trimmed() { return trimmed; },
      get generation() { return generation; },
      get dirtyFrom() { return dirtyFrom; },
      markRendered() { dirtyFrom = lines.length; },
      styleKey,
      setCursor(r, c) { row = Math.max(0, r); col = Math.max(0, c); lineAt(row); },
      setCols(n) {
        cols = Math.max(0, Number(n) || 0);
        if (cols && col > cols - 1) col = cols - 1;
      },
      write(text, style) {
        insertAt(row, col, text, style == null ? styleKey() : style);
        col += String(text).length;
      },
      lineBreak() { newline(); },
      overwriteAt,
      lineLenAt(r) { return lineLen(lineAt(r)); },
      clear() {
        lines = [{ runs: [] }];
        row = 0; col = 0; trimmed = 0; dirtyFrom = 0; generation++; alt = null;
      },
      text() {
        const out = lines.map((l) => l.runs.map((r) => r.t).join(''));
        while (out.length && !out[out.length - 1]) out.pop();
        return out.join('\n');
      },
    };
  }

  // ─────────────────────────────── durum ───────────────────────────────

  const views = new Map();   // kapsam kimliği (sohbet) -> görünüm
  let scope = '';
  let height = DEFAULT_HEIGHT;
  let deps = { config: () => ({}) };
  let queue = null;          // rAF/zamanlayıcı kuyruğu ({raf, timer})

  function cfg() {
    const c = (deps.config && deps.config()) || {};
    return {
      shell: ['auto', 'cmd', 'powershell', 'bash', 'wsl'].includes(c.shell) ? c.shell : 'auto',
      font: String(c.font || '').trim(),
      inherit: c.inherit !== false,
      height: Math.max(MIN_HEIGHT, Number(c.height) || DEFAULT_HEIGHT),
    };
  }

  function newView(cwd, label) {
    return {
      screen: createScreen(MAX_LINES),
      cwd: cwd || '',
      label: label || '',
      visible: false,     // panel bu oturumda açık mı (oturumluk; diske yazılmaz)
      pty: false,         // oturum gerçek PTY mi (yeni oturumlarda daima true)
      cols: 0,            // PTY sütun sayısı (panel ölçüsünden)
      rows: 0,            // PTY satır sayısı
      shell: '',
      shellLabel: '',
      alive: false,
      started: false,
      exitCode: null,
      signal: '',
      error: '',
      cwdFallback: false,
      hist: [],
      histIdx: 0,
      draft: '',
      caret: 0,
      anchor: null,       // yerel yankının başladığı { row, col }
      echoStyle: '',
      inputMax: 0,
      skipLead: 0,        // Enter sonrası kabuğun ilk satır sonu düşürülür
      // İstem bekleme: kabuk açıldıktan sonra istemini basana kadar yazılan
      // metin YANKILANMAZ (yoksa istem sonradan geldiğinde komut istemin
      // ÜSTÜNDE kalırdı — ölçüldü). İstem gelince biriken metin istemin
      // ardına yankılanır; kabuk hiç istem basmazsa süre dolunca normal akış.
      prompted: false,
      promptDeadline: 0,
      promptTimer: null,    // istem beklemesinin KENDİ KENDİ çözülmesi için
      pendingSend: false,
      // Replay bariyeri: termTail yanıtı gelene kadar canlı `term:data`
      // parçaları tamponlanır. Aksi hâlde PTY'nin hemen bastığı istem hem
      // canlı akıştan hem replay'den ekrana iki kez düşebilirdi.
      replaying: false,
      replayBuf: '',
      cursor: 0,            // mutlak çıktı ofseti (imleçli replay için)
      stick: true,
      nodes: [],          // satır DOM düğümleri (dirty çizim için)
      rendered: 0,        // çizilmiş satır sayısı
      trimmedSeen: 0,     // modelden düşen satırların DOM karşılığı
      generation: -1,
      caretEl: null,
    };
  }

  function view() {
    if (!scope) return null;
    let v = views.get(scope);
    if (!v) { v = newView('', ''); v.key = scope; views.set(scope, v); }
    return v;
  }

  // Görünürlük OTURUM başına: kabuk zaten sohbet başına yaşar (views), paneli
  // de öyle olmalı. Sohbet değişince app.js setScope çağırır ve hedef oturumun
  // kendi görünürlüğü uygulanır — başka sohbette açık panel miras alınmaz.
  function isVisible() {
    const v = view();
    return !!(v && v.visible === true);
  }

  // ─────────────────────────────── çizim ───────────────────────────────

  function scheduleRender() {
    if (queue) return;
    // rAF + zamanlayıcı yedeği: örtülü/arka plandaki pencerede rAF askıya
    // alındığı için yalnız rAF'a bağlı kalmak terminal çıktısını donduruyordu.
    const flush = () => {
      if (!queue) return;
      if (queue.raf) cancelAnimationFrame(queue.raf);
      if (queue.timer) clearTimeout(queue.timer);
      queue = null;
      renderNow();
    };
    queue = { raf: requestAnimationFrame(flush), timer: setTimeout(flush, 120) };
  }

  function makeLineNode(line, caretCol) {
    const node = document.createElement('div');
    node.className = 'tl';
    if (caretCol == null) {
      for (const r of line.runs) {
        const css = styleCss(r.s);
        if (!css) node.appendChild(document.createTextNode(r.t));
        else {
          const sp = document.createElement('span');
          sp.setAttribute('style', css);
          sp.textContent = r.t;
          node.appendChild(sp);
        }
      }
      return node;
    }
    // İmleç satırı: run, imleç sütununda bölünür ve araya blok imleç girer.
    let pos = 0;
    const caret = document.createElement('span');
    caret.className = 'term-caret';
    let placed = false;
    for (const r of line.runs) {
      const start = pos;
      pos += r.t.length;
      const cut = Math.max(0, Math.min(r.t.length, caretCol - start));
      const head = r.t.slice(0, cut);
      const tail = r.t.slice(cut);
      const put = (text) => {
        const css = styleCss(r.s);
        if (!css) node.appendChild(document.createTextNode(text));
        else {
          const sp = document.createElement('span');
          sp.setAttribute('style', css);
          sp.textContent = text;
          node.appendChild(sp);
        }
      };
      if (head) put(head);
      if (!placed && caretCol <= pos) { node.appendChild(caret); placed = true; }
      if (tail) put(tail);
    }
    if (!placed) node.appendChild(caret);
    return node;
  }

  function renderNow() {
    const v = view();
    const body = el('termBody');
    if (!v || !body || !v.visible) return;
    syncPtyClass(v);
    const s = v.screen;
    const stick = v.stick;

    // Modelden düşen satırların DOM karşılıkları da düşer (kayan pencere).
    const drop = s.trimmed - v.trimmedSeen;
    if (drop > 0) {
      for (let i = 0; i < drop && v.nodes.length; i++) {
        const n = v.nodes.shift();
        if (n && n.parentNode) n.parentNode.removeChild(n);
      }
      v.trimmedSeen = s.trimmed;
      v.rendered = Math.max(0, v.rendered - drop);
    }
    if (v.generation !== s.generation) {
      body.textContent = '';
      v.nodes = [];
      v.rendered = 0;
      v.trimmedSeen = s.trimmed;
      v.generation = s.generation;
      v.caretEl = null;
    }

    const lines = s.lines;
    const cur = s.cursor;
    const caretRow = s.cursorVisible ? cur.row : -1;
    const caretCol = cur.col;

    // Kuyruktaki fazla düğümleri at (satır sayısı azalmışsa).
    while (v.nodes.length > lines.length - v.trimmedSeen) {
      const n = v.nodes.pop();
      if (n && n.parentNode) n.parentNode.removeChild(n);
    }
    // Kirli satır MUTLAK dizindir; DOM düğümü ise kırpılmış pencerede yaşar.
    const dirtyNode = Math.max(0, Math.min(s.dirtyFrom, lines.length) - v.trimmedSeen);
    if (dirtyNode < v.rendered) {
      for (let i = dirtyNode; i < v.nodes.length; i++) {
        const n = v.nodes[i];
        if (n && n.parentNode) n.parentNode.removeChild(n);
      }
      v.nodes.length = dirtyNode;
      v.rendered = dirtyNode;
    }
    for (let i = v.rendered; i < lines.length; i++) {
      const row0 = i + v.trimmedSeen;
      const node = makeLineNode(lines[i], row0 === caretRow ? caretCol : null);
      body.appendChild(node);
      v.nodes.push(node);
    }
    v.rendered = lines.length;
    s.markRendered();

    if (stick) body.scrollTop = body.scrollHeight;
    syncJump();
  }

  function syncJump() {
    const body = el('termBody');
    const jump = el('termJump');
    if (!body || !jump) return;
    const away = body.scrollHeight - body.scrollTop - body.clientHeight > 24;
    jump.hidden = !away;
  }

  // ───────────────────────────── kabuk oturumu ─────────────────────────────

  // ensureSession — kabuk oturumunu garanti eder (idempotent: ana süreçte
  // oturum varsa onu döndürür). İki durumda halka arabellekten REPLAY yapılır:
  // oturum zaten varken (panel kapalıyken akan çıktı kaybolmasın) ve renderer
  // yenilendikten sonra (görünüm belleği sıfırlanır, çıktı main'de durur).
  async function ensureSession(v, opts = {}) {
    if (v.starting) return v;
    const c = cfg();
    // Çalışan oturumun KABUĞU ayarınkiyle aynı mı? Aynı değilse yeniden
    // kur. Önceden burada yalnız "alive mi" diye bakılıyordu; ayar değişimi
    // panel kapalıyken ya da renderer'ın canlılık inancı yanlışken (ör.
    // dışarıdan yeniden başlatıldıysa) eski kabuk sessizce çalışmaya
    // devam ediyordu: kullanıcı ayarı değiştirdi, hiçbir şey olmadı.
    const shellChanged = v.started && v.reqShell && v.reqShell !== c.shell;
    if (v.started && v.alive && !shellChanged) return v;
    v.starting = true;
    const dims = measureDims();
    let res;
    try {
      // Farklı kabuk istendiğinde termOpen YALNIZ var olanı döndürür
      // (idempotent); yeniden kurmak için açıkça restart gerekir.
      // cols/rows PTY'ye AÇILIŞTA verilir: kabuk ilk istemini bu genişlikte
      // çizer; sonradan düzeltmek ilk satırların kaymasına yol açardı.
      res = await window.remona[shellChanged ? 'termRestart' : 'termOpen'](scope, {
        cwd: v.cwd,
        shell: c.shell,
        cols: dims.cols,
        rows: dims.rows,
      });
    } catch (e) {
      res = { ok: false, error: String((e && e.message) || e) };
    }
    v.starting = false;
    if (!res || res.ok === false) {
      v.alive = false;
      v.started = true;
      v.error = (res && res.error) || 'kabuk açılamadı';
      writeLocal(v, '\n[kabuk açılamadı: ' + v.error + ']\n');
      syncHead();
      scheduleRender();
      return v;
    }
    const sess = res.session || {};
    v.alive = !!sess.alive;
    v.started = true;
    v.error = '';
    v.exitCode = sess.exitCode == null ? null : sess.exitCode;
    v.shell = sess.shell || '';
    v.shellLabel = sess.label || '';
    v.sandboxed = !!sess.sandboxed;
    v.reqShell = c.shell;
    v.cwdFallback = !!sess.cwdFallback;
    // PTY modu: kabuk kendi istemini basar ve tuşları kendisi yankılar.
    // Görünür metin yankısını kapatan bu bayrak, girdi işleyicisini de
    // satır düzenleyiciden ham tuş gönderimine geçirir.
    v.pty = sess.pty !== false;
    v.cols = Number(sess.cols) || dims.cols;
    v.rows = Number(sess.rows) || dims.rows;
    v.screen.setCols(v.cols);
    syncPtyClass(v);
    if (sess.cwd) v.cwd = sess.cwd;
    const empty = v.screen.lines.length <= 1 && !v.screen.lines[0].runs.length;
    let replayed = false;
    if (!v.replayed && empty) {
      v.replayed = true;
      v.replaying = true;
      v.replayBuf = '';
      let tailText = '';
      try {
        // İMLEÇLİ REPLAY (ajan döngüsü `Pty.attach` eşi): "nereye kadar gördüm"
        // ofseti gönderilir, dönen parça O OFSETTEN bugüne kadarki KESİN
        // veridir. Eskiden halka arabelleğin kuyruğu basılıyordu: renderer
        // yenilendiğinde (Ctrl+R) ya çıktı TEKRARLANDI ya da başı düştü ve
        // ekran kabuk istemiyle uyuşmuyordu — kullanıcı "terminal dondu"
        // diye düşünüyordu.
        const t = await window.remona.termTail(v.key || scope, { cursor: v.cursor, max: 200000 });
        if (t && t.ok) {
          tailText = String(t.text || '');
          if (tailText) { feedReplay(v, tailText); replayed = true; }
          // İmleç SUNUCUDAN gelir; yerel ekleme yapılmaz (çift sayım olurdu).
          if (typeof t.cursor === 'number') v.cursor = t.cursor;
          else v.cursor += tailText.length;
        }
      } catch { /* replay alınamadı: boş ekranla devam */ }
      finally {
        // Bariyeri aç ve bu sırada biriken canlı parçaları replay'in ÜSTÜNE
        // yalnızca kalan kısmıyla ekle. İki akış da aynı ofsetten başladığı
        // için biri diğerinin önekidir; kısa olan atılır.
        v.replaying = false;
        const buffered = v.replayBuf || '';
        v.replayBuf = '';
        if (buffered) {
          let rest = '';
          if (tailText && buffered.startsWith(tailText)) rest = buffered.slice(tailText.length);
          else if (tailText && tailText.startsWith(buffered)) rest = '';
          else if (!tailText) rest = buffered;
          else {
            let cut = 0;
            for (let k = Math.min(tailText.length, buffered.length); k > 0; k--) {
              if (tailText.endsWith(buffered.slice(0, k))) { cut = k; break; }
            }
            rest = buffered.slice(cut);
          }
          if (rest) { v.screen.feed(rest); v.cursor += rest.length; }
          openGate(v);
        }
      }
    }
    if (opts.marker) writeLocal(v, '\n— ' + (opts.marker) + ' —\n');
    // Geçmiş basıldıysa istem zaten ekranda (oturum bekliyor) → bekleme yok;
    // taze oturumda istem basılana kadar yankı bekler (yukarı bkz.).
    // PTY'de yankıyı kabuk yapar; yerel istem kapısı hiç kullanılmaz.
    if (v.pty) v.prompted = true;
    else if (!replayed) waitPrompt(v);
    syncSize(v, true);
    syncHead();
    scheduleRender();
    return v;
  }

  // writeLocal — renderer'ın kendi yazdığı satırlar (kabuk değişimi notu,
  // hata bandı). Kabuk çıktısıyla aynı ekranda ama stil anahtarı yok.
  function writeLocal(v, text) {
    const parts = String(text).split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]) v.screen.write(parts[i], '');
      if (i < parts.length - 1) v.screen.lineBreak();
    }
  }

  // feedReplay — oturum zaten varken (panel kapalıyken akan çıktı, renderer
  // yenilenmesi) halka arabellekten gelen geçmiş ekrana basılır. Baştaki
  // satır sonu düşürülür: cmd oturumu chcp'nin bıraktığı CRLF ile başlar.
  function feedReplay(v, text) {
    let t = String(text || '');
    const m = /^(\r\n|\n|\r)/.exec(t);
    if (m) t = t.slice(m[0].length);
    if (!t) return;
    v.screen.feed(t);
    // İmleç, replay yanıtındaki MUTLAK `cursor` değerinden atanır; burada
    // eklemek çift sayıma yol açardı.
    // Geçmiş basıldı: son satır zaten kabuğun istemidir (oturum bekliyor),
    // yani yazı hemen yankılanabilir — istem bekleme kapısı açılır.
    openGate(v);
  }

  // fixPowerShellColors — resmî reMona terminalinin PowerShell renk düzeltmesi.
  // PSReadLine bazı satır içi yeniden çizimlerde 37 (ön plan) + 40 (siyah
  // arka plan) çiftini gönderiyor; xterm'de bu siyah blok olarak görünür.
  // Yalnız imleç konumlandırması içeren, satır sonu olmayan parçalarda 40 → 49
  // (varsayılan arka plan) çevrilir; diğer çıktıya dokunulmaz.
  const SGR_ANY = /\x1b\[([0-9;]*)m/g;
  const CUP_ANY = /\x1b\[\d+;\d+H/;
  const PS_FG_BG = /\x1b\[(?:[0-9;]*;)?37(?:;[0-9;]*)?m[\s\S]*\x1b\[(?:[0-9;]*;)?40(?:;[0-9;]*)?m/;
  function fixPowerShellColors(text, shell) {
    if (shell !== 'powershell') return text;
    if (!text.includes('\x1b') || text.includes('\n')) return text;
    if (!CUP_ANY.test(text) || !PS_FG_BG.test(text)) return text;
    return text.replace(SGR_ANY, (whole, body) => {
      if (!body) return whole;
      let changed = false;
      const parts = body.split(';').map((p) => {
        if (p === '40') { changed = true; return '49'; }
        return p;
      });
      return changed ? '\x1b[' + parts.join(';') + 'm' : whole;
    });
  }

  function feedScope(key, chunk) {
    const v = views.get(key);
    if (!v || !chunk) return;
    // Replay yanıtı beklenirken canlı parçalar tampona gider; replay
    // uygulandıktan sonra yalnız ofsetin ötesindeki kısım eklenir.
    if (v.replaying) {
      v.replayBuf = (v.replayBuf || '') + String(chunk);
      return;
    }
    let text = fixPowerShellColors(String(chunk), v.shell);
    if (v.skipLead) {
      if (text[0] === '\r') { v.skipLead = 2; text = text.slice(1); }
      else if (text[0] === '\n') { v.skipLead = 0; text = text.slice(1); }
      else if (text) v.skipLead = 0;
      if (v.skipLead === 2) {
        if (text[0] === '\n') { v.skipLead = 0; text = text.slice(1); }
        else if (text) v.skipLead = 0;
      }
    }
    v.screen.feed(text);
    // Çıktı geldikçe imleç ilerler: bir sonraki replay nereden devam edecek.
    if (typeof v.cursor === 'number') v.cursor += String(chunk).length;
    // İstem geldi: bekleyen yazı istemin ARDINA yankılanır, bekleyen satır
    // gönderilir. Sıra önemli — yankı önce, çünkü Enter yankılanan satırı kapatır.
    openGate(v);
    if (key === scope) scheduleRender();
  }

  // openGate — "kabuk istemini bastı" kapısını açar ve biriken işi BOŞALTIR.
  // Tek giriş noktası olması şart: geçmişte kapıyı yalnız `feedScope` açıyordu,
  // `inputReady` içindeki süre dolumu kontrolü yalnız O ZAMAN çalışıyordu.
  // Yani kabuk istemi basmadan (borulu sh, `chcp` çıktısı, sessiz kabuk) veya
  // istem panel AÇILDIKTAN SONRA basıldıysa, kullanıcının 1,5 sn içinde yazıp
  // Enter'a bastığı satır `pendingSend`e düşüyor ve KİMSE onu göndermiyordu:
  // "Enter'a bastım, hiçbir şey olmadı" — terminalde takılma hissi tam olarak
  // buydu. Zamanlayıcı bu kapıyı kendiliğinden açar ve bekleyen satırı yollar.
  function openGate(v) {
    if (v.prompted) return;
    v.prompted = true;
    v.promptDeadline = 0;
    if (v.promptTimer) { clearTimeout(v.promptTimer); v.promptTimer = null; }
    if (v.draft) { beginEcho(v); redrawInput(v); }
    if (v.pendingSend) { v.pendingSend = false; sendLine(v); }
  }

  // ───────────────────────────── yerel girdi ─────────────────────────────

  function beginEcho(v) {
    if (v.anchor) return;
    const cur = v.screen.cursor;
    v.anchor = { row: cur.row, col: cur.col };
    v.echoStyle = v.screen.styleKey();
    v.inputMax = 0;
  }

  // inputReady — kabuk istemini bastı mı (ya da bekleme süresi doldu mu)?
  // İstem gelmeden yankılamak komutu istemin üstüne yazardı; kabuk hiç istem
  // basmıyorsa (borulu sh) süre dolunca normal akışa dönülür ki yazı ölü kalmasın.
  function inputReady(v) {
    if (v.prompted) return true;
    // Çalışan oturum yok (henüz açılmadı ya da bitti): beklemenin anlamı yok —
    // yazı normal yankılanır; Enter gerekirse yeni kabuk açar (sendLine).
    if (!v.started || !v.alive) { v.prompted = true; return true; }
    if (v.promptDeadline && Date.now() > v.promptDeadline) {
      v.prompted = true;
      if (v.draft) { beginEcho(v); redrawInput(v); }
      return true;
    }
    return false;
  }

  // waitPrompt — oturum açıldı/yeniden başladı: istem beklenir.
  // Bekleme KENDİ KENDİ çözülür: `PROMPT_WAIT_MS` sonunda kapı açılır ve
  // bekleyen satır gönderilir. Eskiden bu yalnız kullanıcı ikinci kez Enter
  // bastığında fark ediliyordu.
  function waitPrompt(v) {
    v.prompted = false;
    v.promptDeadline = Date.now() + PROMPT_WAIT_MS;
    if (v.promptTimer) clearTimeout(v.promptTimer);
    v.promptTimer = setTimeout(() => {
      v.promptTimer = null;
      openGate(v);
      if (v.key === scope) scheduleRender();
    }, PROMPT_WAIT_MS + 30);
  }

  function redrawInput(v) {
    if (!v.anchor) return;
    const { row, col } = v.anchor;
    const width = Math.max(v.inputMax, v.draft.length);
    v.screen.overwriteAt(row, col, v.draft, v.echoStyle);
    if (width > v.draft.length) {
      v.screen.overwriteAt(row, col + v.draft.length, ' '.repeat(width - v.draft.length), v.echoStyle);
    }
    v.inputMax = v.draft.length;
    v.screen.setCursor(row, col + v.caret);
  }

  function insertText(v, text) {
    v.draft = v.draft.slice(0, v.caret) + text + v.draft.slice(v.caret);
    v.caret += text.length;
    if (!inputReady(v)) return; // istem gelmeden yankı yok (biriken metin sonra yankılanır)
    beginEcho(v);
    redrawInput(v);
    scheduleRender();
  }

  async function sendLine(v) {
    // İstem beklemede: satır KUYRUĞA alınır, istem gelince gönderilir (yankı
    // da o zaman istemin ardına düşer — bkz. feedScope).
    if (!inputReady(v)) { v.pendingSend = true; return; }
    // Ölü oturumda Enter: yeni kabuk açılır ve satır ona gider (kullanıcı
    // `exit` sonrası aynı yerde yazmaya devam eder).
    if (!v.alive) {
      await ensureSession(v, { marker: 'yeni kabuk' });
      if (!v.alive) return;
    }
    const line = v.draft;
    if (v.anchor) {
      // Satırı kapat: imleç girişin sonuna, sonra yerel satır sonu. Kabuğun
      // komut sonrası yazdığı İLK satır sonu düşürülür (skipLead) — yoksa
      // cmd'nin istem öncesi CRLF'i boş satır bırakırdı.
      v.screen.setCursor(v.anchor.row, v.anchor.col + line.length);
      v.screen.lineBreak();
      v.skipLead = 1;
    }
    if (line.trim()) {
      v.hist.push(line);
      if (v.hist.length > HISTORY_MAX) v.hist.shift();
    }
    v.histIdx = v.hist.length;
    v.draft = '';
    v.caret = 0;
    v.anchor = null;
    v.inputMax = 0;
    const nl = v.shell === 'sh' || v.shell === 'bash' ? '\n' : '\r\n';
    try { await window.remona.termInput(scope, line + nl); } catch { /* kabuk kapandı */ }
    scheduleRender();
  }

  function clearView(v) {
    v.screen.clear();
    v.anchor = null;
    v.draft = '';
    v.caret = 0;
    v.inputMax = 0;
    v.generation = -1; // DOM baştan kurulur
    scheduleRender();
  }

  function historyMove(v, dir) {
    if (!v.hist.length) return;
    v.histIdx = Math.max(0, Math.min(v.hist.length, v.histIdx + dir));
    const next = v.histIdx >= v.hist.length ? '' : v.hist[v.histIdx];
    v.draft = next;
    v.caret = next.length;
    if (!inputReady(v)) return;
    if (!v.anchor && next) beginEcho(v);
    redrawInput(v);
    scheduleRender();
  }

  function pasteText(v, text) {
    const parts = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    if (parts.length === 1) { insertText(v, parts[0]); return; }
    // Çok satırlı yapıştırma: satırlar sırayla koşar, son parça düzenlemede kalır.
    (async () => {
      for (let i = 0; i < parts.length - 1; i++) {
        insertText(v, parts[i]);
        await sendLine(v);
      }
      if (parts[parts.length - 1]) insertText(v, parts[parts.length - 1]);
    })();
  }

  // ─────────────────────────── ham PTY girdisi ───────────────────────────
  //
  // PTY modunda satır düzenlemesi KABUĞUN işidir: her tuş anında gönderilir,
  // yankıyı kabuk basar. Böylece geçmiş (↑), tamamlama (Tab), Ctrl+C sinyali
  // ve PSReadLine'ın satır içi düzenlemesi gerçek terminaldeki gibi çalışır.
  function keyToSequence(e) {
    const k = e.key;
    if (e.metaKey) return null;                 // Cmd kısayolları uygulamanın
    if (e.ctrlKey && !e.altKey) {
      const low = String(k).toLowerCase();
      if (low === 'v' || low === 'r') return null; // yapıştır / yenile uygulamada
      if (low === 'shift') return null;
      if (low === 'c') return '\x03';
      if (low === 'd') return '\x04';
      if (low === 'l') return '\x0c';
      if (low === 'z') return '\x1a';
      if (low === 'a') return '\x01';
      if (low === 'e') return '\x05';
      if (low === 'u') return '\x15';
      if (low === 'k') return '\x0b';
      if (low === 'w') return '\x17';
      if (low === 'j') return '\n';             // panel kısayolu ayrıca yukarıda
      // Diğer Ctrl+harf: kontrol kodu (Ctrl+J = LF, Ctrl+M = CR…).
      if (k.length === 1 && /[a-z]/i.test(k)) {
        return String.fromCharCode(k.toUpperCase().charCodeAt(0) & 0x1f);
      }
      return null;
    }
    if (e.altKey && !e.ctrlKey) {
      if (k.length === 1) return '\x1b' + k;    // Meta = ESC öneki
      return null;
    }
    if (k === 'Shift') return null;
    if (e.shiftKey && k === 'Tab') return '\x1b[Z';
    switch (k) {
      case 'Enter': return '\r';
      case 'Backspace': return '\x7f';
      case 'Tab': return '\t';
      case 'Escape': return '\x1b';
      case 'Delete': return '\x1b[3~';
      case 'Insert': return '\x1b[2~';
      case 'Home': return '\x1b[H';
      case 'End': return '\x1b[F';
      case 'PageUp': return '\x1b[5~';
      case 'PageDown': return '\x1b[6~';
      case 'ArrowUp': return '\x1b[A';
      case 'ArrowDown': return '\x1b[B';
      case 'ArrowRight': return '\x1b[C';
      case 'ArrowLeft': return '\x1b[D';
      default: break;
    }
    if (k.length === 1) return k;              // yazdırılabilir karakter
    return null;
  }

  async function sendRaw(v, text) {
    if (!text) return;
    const chatId = v.key || scope;
    if (!chatId) return;
    if (!v.alive) {
      await ensureSession(v);
      if (!v.alive) return;
    }
    try { await window.remona.termInput(chatId, text); } catch { /* kabuk kapandı */ }
  }

  // ───────────────────────────── panel ─────────────────────────────

  function applyHeight() {
    const dock = el('termDock');
    const main = el('main');
    if (!dock) return;
    const avail = main && main.clientHeight ? main.clientHeight : window.innerHeight;
    const h = Math.max(MIN_HEIGHT, Math.min(Math.round(avail * MAX_HEIGHT_SHARE), height));
    dock.style.height = h + 'px';
    // Panel yüksekliği değişti: satır sayısı yeniden ölçülür.
    queueSize();
  }

  function applyFont() {
    const dock = el('termDock');
    const c = cfg();
    if (!dock) return;
    if (c.inherit || !c.font) dock.style.removeProperty('--term-font');
    else dock.style.setProperty('--term-font', '"' + c.font.replace(/"/g, '') + '", ui-monospace, Consolas, monospace');
    queueSize();
  }

  // ─────────────────────── PTY boyutu (sütun / satır) ───────────────────────
  //
  // PTY'ye yanlış sütun sayısı vermek, kabuğun satırı yanlış yerde sarması ve
  // imleç konumlarının kayması demektir. Ölçü GERÇEK fontla (canvas) alınır:
  // sabit bir "12.5px × 0.6" varsayımı özel terminal fontunda kayardı.
  function measureDims() {
    const body = el('termBody');
    if (!body) return { cols: 80, rows: 24 };
    const cs = getComputedStyle(body);
    const font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    let ch = 0;
    try {
      if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
      if (measureCtx) {
        measureCtx.font = font;
        ch = measureCtx.measureText('M').width;
      }
    } catch { /* ölçüm yoksa aşağıdaki tahmin */ }
    if (!ch || !Number.isFinite(ch)) ch = (parseFloat(cs.fontSize) || 12.5) * 0.6;
    let lineH = parseFloat(cs.lineHeight);
    if (!lineH || !Number.isFinite(lineH)) lineH = (parseFloat(cs.fontSize) || 12.5) * 1.5;
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const width = Math.max(0, body.clientWidth - padX);
    const height = Math.max(0, body.clientHeight - padY);
    return {
      cols: Math.max(20, Math.floor(width / Math.max(1, ch))),
      rows: Math.max(5, Math.floor(height / Math.max(1, lineH))),
    };
  }

  // syncSize — ekran modeline sütun sayısını verir (sarma için) ve çalışan
  // PTY'ye yeni ölçüyü bildirir. force: aynı ölçüde bile gönder (oturum
  // yeni açıldığında ilk bildirim).
  function syncSize(v0, force) {
    const v = v0 || view();
    if (!v || !v.visible) return;
    const d = measureDims();
    if (!force && v.cols === d.cols && v.rows === d.rows) return;
    v.cols = d.cols;
    v.rows = d.rows;
    v.screen.setCols(d.cols);
    if (v.alive) {
      // Ayrı bir resize kanalı yok: idempotent termOpen, canlı oturumda
      // yalnız ölçüyü günceller (ana süreç ptysini yeniden boyutlandırır).
      try { window.remona.termOpen(v.key || scope, { cols: d.cols, rows: d.rows, resizeOnly: true }); } catch { /* kabuk kapandı */ }
    }
  }

  function queueSize() {
    if (sizeTimer) return;
    sizeTimer = setTimeout(() => { sizeTimer = null; syncSize(); }, 40);
  }

  // syncPtyClass — PTY modunda CSS sarmayı kapatır: satırlar cols'ta bizim
  // tarafımızdan sarılır, tarayıcının kelime sarması sütunları bozar.
  function syncPtyClass(v) {
    const body = el('termBody');
    if (body) body.classList.toggle('pty', !!(v && v.pty));
  }

  function syncHead() {
    const v = view();
    const scopeEl = el('termScope');
    const statusEl = el('termStatus');
    if (!v) return;
    if (scopeEl) {
      const base = String(v.cwd || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '—';
      scopeEl.textContent = base + (v.cwdFallback ? ' (klasör yok)' : '');
      scopeEl.title = v.cwd || '';
    }
    const shieldEl = el('termSandboxShield');
    if (shieldEl) {
      shieldEl.hidden = !(v && (v.sandboxed || (v.shellLabel && v.shellLabel.includes('WSL'))));
    }
    if (statusEl) {
      let text = '';
      let kind = '';
      if (!v.started) { text = 'hazır'; }
      else if (v.alive) { text = 'çalışıyor · ' + (v.shellLabel || 'kabuk'); }
      else if (v.error) { text = 'başlatılamadı'; kind = 'err'; }
      else {
        text = 'bitti' + (v.exitCode == null ? '' : ' (kod ' + v.exitCode + ')');
        kind = v.exitCode ? 'err' : '';
      }
      statusEl.textContent = text;
      statusEl.className = 'term-status' + (kind ? ' ' + kind : '');
      statusEl.title = v.error || (v.alive
        ? 'Kabuk ana süreçte yaşar: panel kapansa da komutlar sürer.'
        : 'Süreç bitti — yazıp Enter\'a basmak yeni kabuk açar.');
    }
    const restart = el('termRestart');
    const stop = el('termStop');
    if (restart) restart.title = v.alive ? 'Kabuğu yeniden başlat' : 'Kabuğu başlat';
    if (stop) stop.disabled = !v.alive;
    const btn = el('btnTerm');
    if (btn) btn.setAttribute('aria-pressed', v.visible ? 'true' : 'false');
  }

  function show() {
    const v0 = view();
    if (v0) v0.visible = true;
    const dock = el('termDock');
    const split = el('termSplit');
    if (dock) dock.hidden = false;
    if (split) split.hidden = false;
    applyHeight();
    applyFont();
    syncHead();
    syncPtyClass(view());
    queueSize();
    // Odak HEMEN alınır: kabuk açılırken yazılan ilk tuşlar kaybolmasın
    // (oturum arkada kurulurken yankı yerel, satır gönderimi kuyruklanır).
    focus();
    const v = view();
    if (v && !v.started) ensureSession(v).then(() => renderNow());
    else if (v) renderNow();
  }

  function hide() {
    const v0 = view();
    if (v0) v0.visible = false;
    const dock = el('termDock');
    const split = el('termSplit');
    if (dock) dock.hidden = true;
    if (split) split.hidden = true;
    syncHead();
  }

  function focus() {
    const body = el('termBody');
    if (body && isVisible()) body.focus();
  }

  // ─────────────────────────── olay bağlama ───────────────────────────

  function bind() {
    const body = el('termBody');
    const dock = el('termDock');
    const split = el('termSplit');
    if (!body || !dock || !split) return;

    body.addEventListener('scroll', () => {
      const v = view();
      if (!v) return;
      v.stick = body.scrollHeight - body.scrollTop - body.clientHeight <= 24;
      syncJump();
    }, { passive: true });

    body.addEventListener('mousedown', () => { setTimeout(() => body.focus(), 0); });

    body.addEventListener('paste', (e) => {
      const v = view();
      if (!v) return;
      const text = (e.clipboardData || window.clipboardData).getData('text');
      e.preventDefault();
      if (!text) return;
      // PTY: yapıştırılan metin olduğu gibi kabuğa gider; satır sonları CR'ye
      // çevrilir (Enter = CR). Kabuk kendi yankısını ve satır işlemesini yapar.
      if (v.pty) { sendRaw(v, text.replace(/\r\n?/g, '\r')); return; }
      pasteText(v, text);
    });

    // IME: kompozisyon sırasında keydown gönderilmez (metin henüz oluşmadı).
    // Kompozisyon bitince oluşan metin tek parça hâlinde kabuğa gider.
    body.addEventListener('compositionend', (e) => {
      const v = view();
      if (!v || !v.pty || !e.data) return;
      sendRaw(v, e.data);
    });

    body.addEventListener('keydown', (e) => {
      const v = view();
      if (!v) return;
      if (e.isComposing) return;
      const k = e.key;
      // Kısayol sızıntısı: global kısayollar (Ctrl+J paneli açıp kapatır)
      // terminalde yazarken tetiklenmemeli. Yalnız pencere/tarayıcı düzeyi
      // kısayollar (Ctrl+R yenile, Ctrl+V yapıştır, F1-F12) yukarı geçer.
      const pass = (e.ctrlKey || e.metaKey) && ['r', 'v'].includes(k.toLowerCase());
      if (!pass && !/^F\d+$/.test(k)) e.stopPropagation();

      // Ctrl+Shift+C / Ctrl+Insert: seçimi kopyala (terminal sözleşmesi).
      if ((e.ctrlKey && e.shiftKey && k.toLowerCase() === 'c') || (e.ctrlKey && k === 'Insert')) {
        const sel = String(window.getSelection ? window.getSelection().toString() : '');
        if (sel) { copyText(sel); e.preventDefault(); }
        return;
      }
      // PTY: tuşu doğrudan kabuğa gönder. Yerel satır düzenleyici (geçmiş,
      // imleç, yankı) devre dışı — bunları kabuk ve PSReadLine yapar.
      if (v.pty) {
        const seq = keyToSequence(e);
        if (seq != null) {
          e.preventDefault();
          sendRaw(v, seq);
          return;
        }
      }
      if (e.ctrlKey && !e.altKey && !e.shiftKey) {
        const low = k.toLowerCase();
        if (low === 'c') {
          const sel = String(window.getSelection ? window.getSelection().toString() : '');
          if (sel) { copyText(sel); return; } // seçim varsa kopyala, yoksa ^C
          e.preventDefault();
          v.draft = ''; v.caret = 0;
          if (v.anchor) redrawInput(v);
          writeLocal(v, '^C\n');
          scheduleRender();
          return;
        }
        if (low === 'l') { e.preventDefault(); clearView(v); return; }
        if (low === 'a') { e.preventDefault(); v.caret = 0; redrawInput(v); scheduleRender(); return; }
        if (low === 'e') { e.preventDefault(); v.caret = v.draft.length; redrawInput(v); scheduleRender(); return; }
        if (low === 'u') { e.preventDefault(); v.draft = v.draft.slice(v.caret); v.caret = 0; if (v.anchor) redrawInput(v); scheduleRender(); return; }
        if (low === 'k') { e.preventDefault(); v.draft = v.draft.slice(0, v.caret); if (v.anchor) redrawInput(v); scheduleRender(); return; }
        if (low === 'w') {
          e.preventDefault();
          const head = v.draft.slice(0, v.caret).replace(/\S+\s*$/, '');
          v.draft = head + v.draft.slice(v.caret);
          v.caret = head.length;
          if (v.anchor) redrawInput(v);
          scheduleRender();
          return;
        }
        if (low === 'd') {
          e.preventDefault();
          if (!v.draft) return; // borulu kabukta EOF gönderilmez (oturum kapanırdı)
          v.draft = v.draft.slice(0, v.caret) + v.draft.slice(v.caret + 1);
          if (v.anchor) redrawInput(v);
          scheduleRender();
          return;
        }
        if (low === 'v' || low === 'j') return; // v: paste olayı · j: aşağıda Enter
      }
      if (k === 'Enter' || (e.ctrlKey && k.toLowerCase() === 'j')) {
        e.preventDefault();
        sendLine(v);
        return;
      }
      if (k === 'Backspace') {
        e.preventDefault();
        if (v.caret > 0) {
          v.draft = v.draft.slice(0, v.caret - 1) + v.draft.slice(v.caret);
          v.caret--;
          if (v.anchor) redrawInput(v);
          scheduleRender();
        }
        return;
      }
      if (k === 'Delete') {
        e.preventDefault();
        v.draft = v.draft.slice(0, v.caret) + v.draft.slice(v.caret + 1);
        if (v.anchor) redrawInput(v);
        scheduleRender();
        return;
      }
      if (k === 'ArrowLeft') { e.preventDefault(); v.caret = Math.max(0, v.caret - 1); if (v.anchor) redrawInput(v); scheduleRender(); return; }
      if (k === 'ArrowRight') { e.preventDefault(); v.caret = Math.min(v.draft.length, v.caret + 1); if (v.anchor) redrawInput(v); scheduleRender(); return; }
      if (k === 'Home') { e.preventDefault(); v.caret = 0; if (v.anchor) redrawInput(v); scheduleRender(); return; }
      if (k === 'End') { e.preventDefault(); v.caret = v.draft.length; if (v.anchor) redrawInput(v); scheduleRender(); return; }
      if (k === 'ArrowUp') { e.preventDefault(); historyMove(v, -1); return; }
      if (k === 'ArrowDown') { e.preventDefault(); historyMove(v, 1); return; }
      if (k === 'PageUp' || k === 'PageDown') {
        body.scrollTop += (k === 'PageUp' ? -1 : 1) * Math.max(60, body.clientHeight - 40);
        return;
      }
      if (k === 'Tab') {
        // Borulu kabukta satır içi tamamlama yok: sekme, komut satırına
        // kontrol karakteri göndermek yerine boşluğa çevrilir.
        e.preventDefault();
        insertText(v, '    ');
        return;
      }
      if (k === 'Escape') { e.preventDefault(); body.blur(); return; }
      if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        insertText(v, k);
      }
    });

    // ── araç çubuğu ──
    el('termClose').onclick = () => { hide(); syncTitlebar(); };
    el('termClear').onclick = () => {
      const v = view();
      if (v && v.pty) sendRaw(v, '\x0c'); // kabuk ekranı kendisi temizler
      if (v) clearView(v);
      focus();
    };
    el('termCopy').onclick = () => {
      const v = view();
      if (!v) return;
      copyText(v.screen.text());
      toast('Terminal çıktısı kopyalandı');
    };
    el('termRestart').onclick = async () => {
      const v = view();
      if (!v) return;
      const c = cfg();
      const dims = measureDims();
      try {
        const res = await window.remona.termRestart(scope, {
          cwd: v.cwd, shell: c.shell, cols: dims.cols, rows: dims.rows,
        });
        const sess = (res && res.session) || {};
        v.alive = !!sess.alive;
        v.started = true;
        v.error = res && res.ok === false ? String(res.error || '') : '';
        v.exitCode = sess.exitCode == null ? null : sess.exitCode;
        v.shell = sess.shell || v.shell;
        v.shellLabel = sess.label || v.shellLabel;
        v.pty = sess.pty !== false;
        v.cols = Number(sess.cols) || dims.cols;
        v.rows = Number(sess.rows) || dims.rows;
        v.screen.setCols(v.cols);
        syncPtyClass(v);
        if (sess.cwd) v.cwd = sess.cwd;
        v.cwdFallback = !!sess.cwdFallback;
        v.anchor = null; v.draft = ''; v.caret = 0; v.inputMax = 0; v.skipLead = 0;
        v.pendingSend = false;
        if (v.pty) v.prompted = true;
        else waitPrompt(v); // yeni kabuğun istemi beklenir (yankı istemin ardına)
        syncSize(v, true);
        writeLocal(v, '\n— kabuk yeniden başlatıldı: ' + (v.shellLabel || 'kabuk') + ' —\n');
      } catch (e) {
        toast('Yeniden başlatılamadı: ' + String((e && e.message) || e), 'err');
      }
      syncHead();
      scheduleRender();
      focus();
    };
    el('termStop').onclick = async () => {
      const v = view();
      if (!v) return;
      try { await window.remona.termKill(scope); } catch { /* yoksay */ }
      v.alive = false;
      v.anchor = null; v.draft = ''; v.caret = 0; v.inputMax = 0;
      writeLocal(v, '\n— kabuk durduruldu (süreç ağacı kapatıldı) —\n');
      syncHead();
      scheduleRender();
      focus();
    };
    el('termJump').onclick = () => {
      const v = view();
      if (!v) return;
      v.stick = true;
      body.scrollTop = body.scrollHeight;
      syncJump();
      focus();
    };

    // ── yükseklik sürgüsü ──
    let dragging = false;
    split.addEventListener('pointerdown', (e) => {
      dragging = true;
      try { split.setPointerCapture(e.pointerId); } catch { /* yoksay */ }
      document.body.classList.add('row-resize');
    });
    split.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const main = el('main');
      const top = main ? main.getBoundingClientRect().top : 0;
      const avail = main && main.clientHeight ? main.clientHeight : window.innerHeight;
      const h = Math.round(avail - (e.clientY - top));
      height = Math.max(MIN_HEIGHT, Math.min(Math.round(avail * MAX_HEIGHT_SHARE), h));
      applyHeight();
    });
    const stopDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove('row-resize');
      try { split.releasePointerCapture(e.pointerId); } catch { /* yoksay */ }
      if (deps.saveHeight) deps.saveHeight(height);
    };
    split.addEventListener('pointerup', stopDrag);
    split.addEventListener('pointercancel', stopDrag);
    window.addEventListener('resize', () => { if (isVisible()) applyHeight(); });

    // ── ana süreçten gelen akış ──
    window.remona.onTermData((ev) => {
      if (!ev || !ev.chatId) return;
      feedScope(String(ev.chatId), String(ev.chunk || ''));
    });
    window.remona.onTermExit((ev) => {
      if (!ev || !ev.chatId) return;
      const v = views.get(String(ev.chatId));
      if (!v) return;
      v.alive = false;
      v.exitCode = ev.exitCode == null ? null : ev.exitCode;
      v.signal = ev.signal || '';
      v.error = ev.error || '';
      if (String(ev.chatId) === scope) { syncHead(); scheduleRender(); }
    });
  }

  function syncTitlebar() {
    const btn = el('btnTerm');
    if (btn) btn.setAttribute('aria-pressed', isVisible() ? 'true' : 'false');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch { /* düşerse fallback */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let okk = false;
    try { okk = document.execCommand('copy'); } catch { okk = false; }
    ta.remove();
    return okk;
  }

  let toastFn = () => {};
  function toast(msg, kind) { toastFn(msg, kind); }

  // ─────────────────────────────── API ───────────────────────────────

  window.RemonaTerminal = {
    // init — app.js bağlar: config okuma (kabuk/yazı tipi/yükseklik),
    // yükseklik kaydı ve toast. Modül app.js'e bağımlı olmasın diye dışarıdan.
    init(options = {}) {
      deps = { ...deps, ...options };
      if (typeof options.toast === 'function') toastFn = options.toast;
      height = cfg().height;
      bind();
      applyFont();
      syncHead();
    },

    // setScope — aktif sohbet değişti: o sohbetin kabuğu görünür. Panel
    // açıkken oturum yoksa başlatılır (kapalıyken süreç doğurulmaz). GÖRÜNÜRLÜK
    // de oturumun kendisindendir: hedef sohbette terminal kapalıysa panel
    // kapanır (başka sohbetin açık paneli miras alınmaz).
    setScope(key, ctx = {}) {
      const next = String(key || 'default');
      let v = views.get(next);
      if (!v) { v = newView(ctx.cwd || '', ctx.label || ''); views.set(next, v); }
      if (ctx.cwd && ctx.cwd !== v.cwd && !v.started) v.cwd = ctx.cwd;
      if (ctx.label) v.label = ctx.label;
      const changed = next !== scope;
      scope = next;
      const dock = el('termDock');
      const split = el('termSplit');
      if (dock) dock.hidden = !v.visible;
      if (split) split.hidden = !v.visible;
      if (v.visible) {
        if (!v.started) ensureSession(v).then(() => { renderNow(); });
        else { renderNow(); }
        // Panel boyutu aynı kalsa da PTY bu oturumun son ölçüsünü taşıyor
        // olabilir (başka sohbetteyken panel yeniden boyutlandırıldı).
        queueSize();
      }
      if (changed || !v.visible) syncHead();
      return { scope, started: v.started, alive: v.alive, visible: v.visible };
    },

    // dropScope — sohbet silindi: kabuk kapatılır, görünüm düşer (sızıntı yok).
    dropScope(key) {
      const k = String(key || '');
      if (!k) return;
      const v = views.get(k);
      views.delete(k);
      if (v && v.started) { try { window.remona.termClose(k); } catch { /* yoksay */ } }
      if (scope === k) {
        scope = '';
        const body = el('termBody');
        if (body) body.textContent = '';
        const dock = el('termDock');
        const split = el('termSplit');
        if (dock) dock.hidden = true;
        if (split) split.hidden = true;
        syncHead();
      }
    },

    // applySettings — kabuk/yazı tipi ayarı değişti. Yazı tipi hemen uygulanır;
    // KABUK değişikliği çalışan oturumun altında değişemez, bu yüzden oturum
    // yeniden başlatılır (kullanıcı sonucu hemen görür).
    applySettings() {
      const c = cfg();
      height = c.height;
      applyHeight();
      applyFont();
      const v = view();
      if (!v || !v.visible || !v.started) { syncHead(); return; }
      // Kabuk isteği oturum açılırken sabitlenir (v.reqShell); ayar ondan
      // farklıysa çalışan kabuğun altında değişemez → oturum yeniden kurulur.
      // Koşulluğa `v.alive` DAHİL EDİLMEZ: renderer'ın canlılık inancı
      // yanlışsa (dışarıdan yeniden başlatıldı, çıkış gecikti bildirildi)
      // ayar sessizce hiç uygulanmıyordu. Yeniden kurmak pahalı değildir ve
      // termOpen idempotent olduğu için gereksiz oturum açmaz.
      if (v.reqShell && v.reqShell !== c.shell) {
        const btn = el('termRestart');
        if (btn) btn.click();
      } else {
        syncHead();
      }
    },

    toggle() {
      if (isVisible()) { hide(); syncTitlebar(); }
      else { show(); syncTitlebar(); }
      return isVisible();
    },
    open() { if (!isVisible()) { show(); syncTitlebar(); } return isVisible(); },
    close() { if (isVisible()) { hide(); syncTitlebar(); } return isVisible(); },
    isOpen: () => isVisible(),
    focus,
    // state — teşhis/kontroller (tools/terminal-check.mjs): kapsam, görünürlük
    // ve oturum başına durum tek bakışta okunur.
    state() {
      const out = { scope, visible: isVisible(), height, sessions: [] };
      for (const [k, v] of views) {
        out.sessions.push({
          scope: k,
          started: v.started,
          alive: v.alive,
          pty: v.pty,
          cols: v.cols,
          rows: v.rows,
          shell: v.shell,
          cwd: v.cwd,
          exitCode: v.exitCode,
          lines: v.screen.lines.length,
          text: v.screen.text(),
        });
      }
      return out;
    },
    // sendLine — kontrol/test için: yazılan satırı gerçek girdi yolundan geçirir.
    async sendLine(text) {
      const v = view();
      if (!v) return { ok: false, error: 'kapsam yok' };
      if (text) insertText(v, String(text));
      await sendLine(v);
      return { ok: true };
    },
  };
})();
