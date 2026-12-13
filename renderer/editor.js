// reMona — metin düzenleyici bileşeni (RENDERER).
//
// NEDEN: dosya görüntüleyici içeriği yalnız `<pre>`e basıyordu; kullanıcı
// dosyada küçük bir değişikliği tarif edemiyor, satır içi düzeltme
// isteyemiyordu. Editör (CodeMirror) bağımlılığı olmadan, aynı sözleşmeyi
// veren küçük bir bileşen: vurgulama, satır numarası, akıllı girinti ve
// Ctrl+K satır içi talimat.
//
// SÖZLEŞME:
//   · SAF yardımcılar (tokenize/highlight/autoIndent/insertText/…) DOM'suz
//     çalışır — bu yüzden ağsız denetlenebilirler.
//   · VURGULAMA HTML KAÇIŞLIDIR: dosya içeriği `<script>` taşısa bile kod
//     olarak basılmaz (XSS kapısı).
//   · Ctrl+K bir TALİMAT üretir, KENDİ BAŞINA YAZMAZ: `onInlineInstruction`
//     çağrılır; dosyayı değiştirmek ajanın işidir (onay akışı korunur).
//   · FIM tamamlama isteğe bağlıdır (`onComplete`); sağlayıcı yoksa hayalet
//     metin de yoktur — sahte tamamlama gösterilmez.
//   · Sekme = girinti, Shift+Sekme = geri girinti; hayalet metin varsa
//     Sekme onu KABUL eder (önce kabul, sonra girinti).
//
// Yan etki: yalnız verilen DOM düğümünü kurar.

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.RemonaEditor = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── dil bilgisi ───────────────────────────────────────────────────────────

  const LANG_BY_EXT = {
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'js',
    ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts',
    py: 'py', go: 'go', rs: 'rs', java: 'java', kt: 'kt', cs: 'cs',
    rb: 'rb', php: 'php', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp',
    json: 'json', css: 'css', scss: 'css', html: 'html', htm: 'html',
    md: 'md', sh: 'sh', ps1: 'ps1', sql: 'sql', yml: 'yaml', yaml: 'yaml',
  };

  const KEYWORDS = {
    js: 'await async break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield of static get set',
    ts: 'await async break case catch class const continue declare default delete do else enum export extends finally for function if implements import in infer instanceof interface keyof let namespace new private protected public readonly return satisfies static super switch this throw try type typeof var void while yield as',
    py: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield self None True False',
    go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false',
    rs: 'as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while',
    java: 'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while var record',
    kt: 'as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while by catch constructor delegate dynamic field file finally get import init param property receiver set setparam where actual abstract annotation companion const crossinline data enum expect external final infix inline inner internal lateinit noinline open operator out override private protected public reified sealed suspend tailrec vararg',
    cs: 'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while var async await record',
    rb: 'alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative attr_accessor attr_reader attr_writer',
    php: 'abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield',
    c: 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while',
    cpp: 'auto break case catch char class const constexpr continue default delete do double else enum explicit extern false float for friend goto if inline int long namespace new nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while',
    json: 'true false null',
    css: 'important media supports keyframes import charset font-face from to and not only',
    html: '',
    md: '',
    sh: 'if then else elif fi for while do done case esac function return exit export local readonly set unset shift source echo',
    ps1: 'if else elseif foreach for while do until switch function param return try catch finally throw class enum filter begin process end break continue exit trap',
    sql: 'SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE TABLE ALTER DROP INDEX VIEW JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER HAVING LIMIT OFFSET AS AND OR NOT NULL IS IN EXISTS DISTINCT UNION ALL CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT',
    yaml: 'true false null',
  };

  // Dil başına yorum biçimi.
  const LINE_COMMENT = {
    js: '//', ts: '//', java: '//', kt: '//', cs: '//', go: '//', rs: '//',
    c: '//', cpp: '//', php: '//', py: '#', rb: '#', sh: '#', ps1: '#', yaml: '#',
    sql: '--', json: null, css: null, html: null, md: null,
  };

  // Dil başına girinti birimi.
  const INDENT_UNIT = {
    py: '    ', yaml: '  ', md: '  ', json: '  ', css: '  ', html: '  ',
  };

  function langForPath(p) {
    const name = String(p == null ? '' : p);
    const dot = name.lastIndexOf('.');
    if (dot === -1) return null;
    const ext = name.slice(dot + 1).toLowerCase();
    return LANG_BY_EXT[ext] || null;
  }

  function indentUnitFor(lang) {
    return INDENT_UNIT[lang] || '  ';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ── sözcükleştirme / vurgulama ────────────────────────────────────────────

  const MASTER_RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|--[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b)/g;

  // tokenize — tek satırı parçalara ayırır: {t, v}
  //   t: 'com' | 'str' | 'num' | 'kw' | 'id' | 'plain'
  function tokenize(line, lang) {
    const s = String(line == null ? '' : line);
    const words = String(KEYWORDS[lang] || '').split(/\s+/).filter(Boolean);
    const kw = new Set(lang === 'sql' ? words.map((w) => w.toUpperCase()) : words);
    const lineComment = LINE_COMMENT[lang];
    const out = [];
    MASTER_RE.lastIndex = 0;
    let last = 0;
    let m;
    while ((m = MASTER_RE.exec(s)) !== null) {
      if (m.index > last) out.push({ t: 'plain', v: s.slice(last, m.index) });
      const v = m[0];
      let t = 'plain';
      if (lineComment && v.startsWith(lineComment)) t = 'com';
      else if (v.startsWith('/*')) t = 'com';
      else if (v[0] === '"' || v[0] === "'" || v[0] === '`') t = 'str';
      else if (/^\d/.test(v)) t = 'num';
      else if (kw.has(v)) t = 'kw';
      else t = 'id';
      out.push({ t, v });
      last = m.index + v.length;
    }
    if (last < s.length) out.push({ t: 'plain', v: s.slice(last) });
    return out;
  }

  // highlight — satırı HTML'e çevirir. HER parça kaçışlanır (XSS kapısı).
  function highlight(line, lang) {
    const toks = tokenize(line, lang);
    let out = '';
    for (const tk of toks) {
      if (tk.t === 'plain') { out += escapeHtml(tk.v); continue; }
      out += `<span class="tk-${tk.t}">${escapeHtml(tk.v)}</span>`;
    }
    return out;
  }

  // ── düzenleme matematiği (saf) ────────────────────────────────────────────

  // insertText — metnin [start,end) aralığını `insert` ile değiştirir.
  // Döner: { text, start, end } — end = imleç konumu (ekleme sonrası).
  function insertText(doc, insert) {
    const d = doc || {};
    const text = String(d.text == null ? '' : d.text);
    const start = clampInt(d.start, 0, text.length);
    const end = clampInt(d.end == null ? start : d.end, start, text.length);
    const ins = String(insert == null ? '' : insert);
    return {
      text: text.slice(0, start) + ins + text.slice(end),
      start: start + ins.length,
      end: start + ins.length,
    };
  }

  // deleteRange — [from,to) aralığını siler; imleç `from`a gelir.
  function deleteRange(doc, from, to) {
    const d = doc || {};
    const text = String(d.text == null ? '' : d.text);
    const a = clampInt(from, 0, text.length);
    const b = clampInt(to, a, text.length);
    return { text: text.slice(0, a) + text.slice(b), start: a, end: a };
  }

  // lineStarts — her satırın başlangıç ofseti.
  function lineStarts(text) {
    const s = String(text == null ? '' : text);
    const out = [0];
    for (let i = 0; i < s.length; i += 1) if (s[i] === '\n') out.push(i + 1);
    return out;
  }

  // autoIndent — Enter'a basıldığında girinti: önceki satırın girintisi
  // kopyalanır, satır `{`/`(`/`[`/`:` ile bitiyorsa bir birim eklenir.
  function autoIndent(prevLine, lang) {
    const s = String(prevLine == null ? '' : prevLine);
    const m = /^[ \t]*/.exec(s);
    const base = m ? m[0] : '';
    const trimmed = s.trimEnd();
    const opens = /[{([]$/.test(trimmed);
    const colon = lang === 'py' && /:$/.test(trimmed);
    return opens || colon ? base + indentUnitFor(lang) : base;
  }

  // indentLines — seçili satırları bir birim içeri/geri alır.
  //
  // Döner: { text, start, end } — seçim satırları korunur (yaklaşık).
  function indentLines(doc, lang, outdent) {
    const d = doc || {};
    const text = String(d.text == null ? '' : d.text);
    const unit = indentUnitFor(lang);
    const starts = lineStarts(text);
    const a = clampInt(d.start, 0, text.length);
    const b = clampInt(d.end == null ? a : d.end, a, text.length);

    // Seçimin dokunduğu satır aralığı.
    let first = 0;
    let lastIdx = 0;
    for (let i = 0; i < starts.length; i += 1) {
      if (starts[i] <= a) first = i;
      if (starts[i] < b || (b > a && starts[i] === b)) lastIdx = i;
    }
    if (b > a && b === starts[lastIdx]) lastIdx = Math.max(first, lastIdx - 1);

    const lines = text.split('\n');
    let deltaFirst = 0;
    let deltaTotal = 0;
    for (let i = first; i <= lastIdx && i < lines.length; i += 1) {
      const before = lines[i];
      if (outdent) {
        if (before.startsWith(unit)) lines[i] = before.slice(unit.length);
        else if (before.startsWith('\t')) lines[i] = before.slice(1);
        else if (before.startsWith(' ')) lines[i] = before.replace(/^ +/, (sp) => sp.slice(0, Math.min(sp.length, unit.length)));
      } else {
        lines[i] = unit + before;
      }
      const delta = lines[i].length - before.length;
      if (i === first) deltaFirst = delta;
      deltaTotal += delta;
    }
    const newText = lines.join('\n');
    const start = Math.max(0, Math.min(newText.length, a + deltaFirst));
    const end = Math.max(start, Math.min(newText.length, b + deltaTotal));
    return { text: newText, start, end };
  }

  function clampInt(v, lo, hi) {
    const n = Number(v);
    if (!Number.isFinite(n)) return lo;
    return Math.max(lo, Math.min(hi, Math.round(n)));
  }

  // ── FIM (fill-in-the-middle) istemi ───────────────────────────────────────

  // fimPrompt — tamamlama modeline verilecek istem. Ön/son bağlam KIRPILIR
  // (tavan), böylece model bağlamı şişirmez.
  function fimPrompt(spec) {
    const s = spec || {};
    const maxPrefix = Number.isFinite(s.maxPrefix) ? s.maxPrefix : 2000;
    const maxSuffix = Number.isFinite(s.maxSuffix) ? s.maxSuffix : 800;
    const prefix = String(s.prefix == null ? '' : s.prefix);
    const suffix = String(s.suffix == null ? '' : s.suffix);
    const head = prefix.length > maxPrefix ? prefix.slice(prefix.length - maxPrefix) : prefix;
    const tail = suffix.length > maxSuffix ? suffix.slice(0, maxSuffix) : suffix;
    const lang = s.lang ? String(s.lang) : 'metin';
    const file = s.path ? String(s.path) : 'dosya';
    return [
      `<|fim_prefix|>${head}<|fim_suffix|>${tail}<|fim_middle|>`,
      '',
      `# ${file} (${lang}) — yalnız imleçteki eksik kodu yaz, açıklama ekleme.`,
    ].join('\n');
  }

  // ── bileşen ───────────────────────────────────────────────────────────────

  // create — DOM bileşenini kurar.
  //
  // opts: { path, value, lang, readOnly, onInlineInstruction, onComplete,
  //         onChange, instructionPlaceholder }
  function create(mount, opts) {
    const o = opts || {};
    if (!mount || typeof document === 'undefined') return null;
    const doc = mount.ownerDocument || document;

    const wrap = doc.createElement('div');
    wrap.className = 'ce';
    const gutter = doc.createElement('div');
    gutter.className = 'ce-gutter';
    const scroll = doc.createElement('div');
    scroll.className = 'ce-scroll';
    const hl = doc.createElement('pre');
    hl.className = 'ce-hl';
    hl.setAttribute('aria-hidden', 'true');
    const input = doc.createElement('textarea');
    input.className = 'ce-input';
    input.spellcheck = false;
    input.setAttribute('wrap', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('autocorrect', 'off');
    const ghost = doc.createElement('div');
    ghost.className = 'ce-ghost hidden';
    const bar = doc.createElement('div');
    bar.className = 'ce-inline hidden';
    const barLabel = doc.createElement('span');
    barLabel.className = 'ce-inline-label';
    barLabel.textContent = 'Ctrl+K';
    const barInput = doc.createElement('input');
    barInput.className = 'ce-inline-input';
    barInput.type = 'text';
    barInput.placeholder = o.instructionPlaceholder || 'Bu kodda ne değişsin?';
    const barGo = doc.createElement('button');
    barGo.className = 'ce-inline-go';
    barGo.type = 'button';
    barGo.textContent = 'Uygula';
    bar.appendChild(barLabel);
    bar.appendChild(barInput);
    bar.appendChild(barGo);

    scroll.appendChild(hl);
    scroll.appendChild(ghost);
    scroll.appendChild(input);
    wrap.appendChild(gutter);
    wrap.appendChild(scroll);
    wrap.appendChild(bar);
    mount.innerHTML = '';
    mount.appendChild(wrap);

    let lang = o.lang || langForPath(o.path) || null;
    let ghostText = '';
    let compTimer = null;
    let inlineOpen = false;
    let inlineRange = null;

    input.value = o.value != null ? String(o.value) : '';
    if (o.readOnly) input.readOnly = true;

    function paint() {
      const lines = input.value.split('\n');
      const html = [];
      for (let i = 0; i < lines.length; i += 1) html.push(highlight(lines[i], lang));
      hl.innerHTML = html.join('\n') + '\n';
      const nums = [];
      for (let i = 1; i <= lines.length; i += 1) nums.push(String(i));
      gutter.textContent = nums.join('\n');
      syncScroll();
    }

    function syncScroll() {
      hl.scrollTop = input.scrollTop;
      hl.scrollLeft = input.scrollLeft;
      gutter.scrollTop = input.scrollTop;
      placeGhost();
    }

    function placeGhost() {
      if (!ghostText) { ghost.classList.add('hidden'); return; }
      // Kabaca: imleç satırı/sütunu → üst/left. Ölçüm yoksa satır bazlı.
      const upto = input.value.slice(0, input.selectionStart);
      const lineIdx = upto.split('\n').length - 1;
      const col = upto.length - (upto.lastIndexOf('\n') + 1);
      const lh = 18;
      ghost.style.top = `${lineIdx * lh - input.scrollTop + 8}px`;
      ghost.style.left = `${col * 7.6 + 6 - input.scrollLeft}px`;
      ghost.textContent = ghostText;
      ghost.classList.remove('hidden');
    }

    function setGhost(t) {
      ghostText = String(t == null ? '' : t);
      placeGhost();
    }

    function scheduleCompletion() {
      if (typeof o.onComplete !== 'function') return;
      if (compTimer) clearTimeout(compTimer);
      compTimer = setTimeout(async () => {
        const pos = input.selectionStart;
        try {
          const r = await o.onComplete({
            prefix: input.value.slice(0, pos),
            suffix: input.value.slice(pos),
            path: o.path || '',
            lang,
          });
          const text = r && typeof r === 'object' ? r.text : r;
          if (text) setGhost(String(text));
        } catch {
          setGhost('');
        }
      }, Number.isFinite(o.completeDelayMs) ? o.completeDelayMs : 350);
    }

    function notifyChange() {
      if (typeof o.onChange === 'function') o.onChange(input.value);
    }

    function emit(name, detail) {
      try {
        wrap.dispatchEvent(new CustomEvent(name, { detail }));
      } catch { /* eski ortam */ }
    }

    function openInline() {
      if (inlineOpen) return;
      inlineOpen = true;
      inlineRange = { start: input.selectionStart, end: input.selectionEnd };
      bar.classList.remove('hidden');
      barInput.value = '';
      barInput.focus();
    }

    function closeInline() {
      inlineOpen = false;
      bar.classList.add('hidden');
      input.focus();
    }

    function submitInline() {
      const instruction = String(barInput.value || '').trim();
      if (!instruction) { closeInline(); return; }
      const r = inlineRange || { start: input.selectionStart, end: input.selectionEnd };
      const selectionText = input.value.slice(r.start, r.end);
      const payload = {
        instruction,
        path: o.path || '',
        lang,
        range: r,
        selectionText,
        // Bağlam: seçim + çevresi (ajana gidecek metin)
        context: input.value.slice(Math.max(0, r.start - 1200), Math.min(input.value.length, r.end + 1200)),
      };
      closeInline();
      if (typeof o.onInlineInstruction === 'function') {
        try { o.onInlineInstruction(payload); } catch { /* çağıranın hatası */ }
      }
      emit('ce-inline', payload);
    }

    function acceptGhost() {
      if (!ghostText) return false;
      const pos = input.selectionStart;
      const r = insertText({ text: input.value, start: pos, end: input.selectionEnd }, ghostText);
      input.value = r.text;
      input.selectionStart = r.start;
      input.selectionEnd = r.end;
      setGhost('');
      paint();
      notifyChange();
      return true;
    }

    function onKeyDown(e) {
      // Ctrl+K → satır içi talimat
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        openInline();
        return;
      }
      if (inlineOpen) {
        if (e.key === 'Escape') { e.preventDefault(); closeInline(); }
        return;
      }
      if (e.key === 'Escape' && ghostText) { e.preventDefault(); setGhost(''); return; }

      if (e.key === 'Tab') {
        e.preventDefault();
        // Önce hayalet metni kabul et, yoksa girinti.
        if (ghostText && !e.shiftKey) { acceptGhost(); return; }
        const r = indentLines({ text: input.value, start: input.selectionStart, end: input.selectionEnd }, lang, e.shiftKey);
        applyResult(r);
        return;
      }

      if (e.key === 'Enter' && !e.shiftKey) {
        const pos = input.selectionStart;
        if (pos !== input.selectionEnd) return; // seçim varsa varsayılan
        const before = input.value.slice(0, pos);
        const prevLine = before.slice(before.lastIndexOf('\n') + 1);
        const indent = autoIndent(prevLine, lang);
        e.preventDefault();
        const ins = '\n' + indent;
        // `{` sonrası: kapanış `}` varsa araya girinti koy.
        const after = input.value.slice(pos);
        const r = insertText({ text: input.value, start: pos, end: pos }, ins);
        input.value = r.text;
        input.selectionStart = r.start;
        input.selectionEnd = r.start;
        paint();
        notifyChange();
        return;
      }
    }

    function applyResult(r) {
      input.value = r.text;
      input.selectionStart = r.start;
      input.selectionEnd = r.end;
      setGhost('');
      paint();
      notifyChange();
    }

    input.addEventListener('keydown', onKeyDown);
    input.addEventListener('scroll', syncScroll);
    input.addEventListener('input', () => {
      paint();
      notifyChange();
      scheduleCompletion();
    });
    input.addEventListener('blur', () => setGhost(''));
    barInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitInline(); }
      if (e.key === 'Escape') { e.preventDefault(); closeInline(); }
    });
    barGo.addEventListener('click', submitInline);

    paint();

    return {
      el: wrap,
      input,
      get value() { return input.value; },
      set value(v) { input.value = String(v == null ? '' : v); paint(); },
      get lang() { return lang; },
      setLang(next) { lang = next || null; paint(); },
      setValue(v, opts2) {
        input.value = String(v == null ? '' : v);
        if (opts2 && Number.isFinite(opts2.start)) {
          input.selectionStart = clampInt(opts2.start, 0, input.value.length);
          input.selectionEnd = clampInt(opts2.end == null ? opts2.start : opts2.end, 0, input.value.length);
        }
        paint();
      },
      getValue() { return input.value; },
      focus() { input.focus(); },
      // Programatik girişler (test/otomasyon)
      insert(text) { applyResult(insertText({ text: input.value, start: input.selectionStart, end: input.selectionEnd }, text)); },
      indent(outdent) { applyResult(indentLines({ text: input.value, start: input.selectionStart, end: input.selectionEnd }, lang, outdent)); },
      openInline,
      closeInline,
      submitInline,
      get ghost() { return ghostText; },
      setGhost,
      acceptGhost,
      destroy() { mount.innerHTML = ''; },
    };
  }

  return {
    LANG_BY_EXT,
    KEYWORDS,
    LINE_COMMENT,
    INDENT_UNIT,
    langForPath,
    indentUnitFor,
    escapeHtml,
    tokenize,
    highlight,
    insertText,
    deleteRange,
    lineStarts,
    autoIndent,
    indentLines,
    fimPrompt,
    create,
  };
});
