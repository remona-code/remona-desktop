// reMona — KABUL MADDESİNDEN KODA/TESTE HEDEF (C04, SAF ÇEKİRDEK).
//
// Plan §11 C04 kabulü:
//   "Kabul maddesinden ilgili satıra ve teste iki etkileşimde ulaşılır.
//    Silinmiş satırda eski sürüm açılır."
//
// Bu modül KARARI vermez: yalnız bir kabul maddesi için GERÇEK hedefleri
// çözer. Girdi C01 raporu (`providers/criteria.js`), koşu kaydı (defter
// olayları / zaman çizelgesi / araç çağrıları) ve çalışma alanıdır. Çıktı her
// madde için:
//
//   { criterionId, source: {file, line, snippet, deleted?} | null,
//     test: {file, line, snippet?} | null,
//     oldVersion: {file, content, line} | null, missing: [neden…] }
//
// SÖZLEŞME
//   1. TAHMİN YOK: eşleme belirsizse (aynı ölçütle iki dosya eşleşiyorsa,
//      hunk dosyada bulunamıyorsa, test dosyası yoksa) hedef `null` döner ve
//      `missing` nedeni yazılır. Satır UYDURULMAZ.
//   2. SİLİNEN SATIR: değişiklik yalnız satır siliyorsa `source.line` silme
//      hunk'ının ESKİ dosyadaki satırıdır; `oldVersion.content` koşu ÖNCESİ
//      anlık görüntüden gelir (`.remona/snapshots/<chat>/<run>.json`).
//   3. KAYNAK: koşunun write_file/edit_file/patch çağrıları + C02 kanıt
//      kapsamı (`criteria_scope.sourcePaths/patchPaths`). Ölçüt metninde yol
//      geçiyorsa o dosya; değilse test dosyaları dışında TEK değişen dosya
//      seçilir. Birden çok aday → `source:ambiguous`.
//   4. TEST: `testRef` biçimleri: `dosya::ad`, `dosya#ad`, `dosya:satır`,
//      düz yol (satır 1), glob (tek eşleşme) ve yol içermeyen ad (test
//      kapsamındaki dosyalarda aranır). Bulunamazsa `null` + neden.
//   5. SAF ÇEKİRDEK: DOM/Electron/ağ yoktur. Node'da `workspace` verilirse
//      dosyalar `fs` ile okunur; renderer'da `files` haritası (yol→içerik)
//      verilir. `targetsFor` aynı girdi için aynı sonucu üretir.
//
// İki yükleyici, tek dosya (criteria.js/evidence.js kalıbı): ana süreçte
// `require`, renderer'da app.js'in enjekte ettiği `<script>`.
(function (root) {
  'use strict';

  const SCHEMA = 1;
  const SNIPPET_MAX = 200;
  const MAX_FILES = 400;
  const MAX_OLD_BYTES = 2 * 1024 * 1024;
  const SAFE_ID = /^[A-Za-z0-9_.-]{1,128}$/;

  // ── yol / metin yardımcıları ──────────────────────────────────────────────

  // normPath — ayırıcı `/`, baştaki `./` atılır. `..` ÇÖZÜLMEZ: kapsam dışı
  // yol çağıranın hatasıdır, sessizce başka dosyaya çevrilmez.
  function normPath(v) {
    let p = String(v == null ? '' : v).trim().replace(/\\/g, '/');
    while (p.startsWith('./')) p = p.slice(2);
    return p;
  }

  function isAbsolutePath(p) {
    return /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(String(p || ''));
  }

  function normWorkspace(ws) {
    return normPath(ws).replace(/\/+$/, '');
  }

  // relToWorkspace — mutlak yolu çalışma alanına göre GÖRELİ yola çevirir.
  // Çalışma alanı dışındaki mutlak yol ve `..` ile kaçan yol '' döner:
  // çözümleyici çalışma alanı dışından dosya okumaz.
  function relToWorkspace(p, ws) {
    const raw = normPath(p);
    if (!raw) return '';
    if (raw.split('/').indexOf('..') >= 0) return '';
    const root = normWorkspace(ws);
    if (!root) return raw;
    if (!isAbsolutePath(raw)) return raw;
    if (raw === root) return '';
    if (raw.toLowerCase().indexOf(root.toLowerCase() + '/') === 0) return raw.slice(root.length + 1);
    return '';
  }

  function toLF(v) {
    return String(v == null ? '' : v).replace(/\r\n?/g, '\n');
  }

  // splitLines — SON satır sonunu atar; iç boş satırlar KORUNUR (yamada
  // bağlam satırı boş olabilir).
  function splitLines(text) {
    const s = toLF(text);
    if (!s) return [];
    const out = s.split('\n');
    if (out.length > 1 && out[out.length - 1] === '') out.pop();
    return out;
  }

  function trimRightLine(s) {
    return String(s == null ? '' : s).replace(/\s+$/, '');
  }

  function safeSnippet(lines) {
    const list = Array.isArray(lines) ? lines : [];
    for (const raw of list) {
      const s = String(raw == null ? '' : raw).trim();
      if (s) return s.length > SNIPPET_MAX ? s.slice(0, SNIPPET_MAX) + '…' : s;
    }
    const first = list.length ? String(list[0] == null ? '' : list[0]).trim() : '';
    return first.length > SNIPPET_MAX ? first.slice(0, SNIPPET_MAX) + '…' : first;
  }

  function commonPrefix(a, b) {
    const lim = Math.min(a.length, b.length);
    let i = 0;
    while (i < lim && a[i] === b[i]) i += 1;
    return i;
  }

  function findUniqueSequence(hay, needle) {
    const h = Array.isArray(hay) ? hay : [];
    const n = Array.isArray(needle) ? needle : [];
    if (!n.length || n.length > h.length) return { index: -1, count: 0 };
    let first = -1;
    let count = 0;
    for (let i = 0; i <= h.length - n.length; i += 1) {
      let same = true;
      for (let k = 0; k < n.length; k += 1) {
        if (h[i + k] !== n[k]) { same = false; break; }
      }
      if (!same) continue;
      if (first < 0) first = i;
      count += 1;
      if (count > 1) return { index: first, count };
    }
    return { index: first, count };
  }

  // normalizeForMatch — yama uygulaması akıllı tırnak/tire ve satır sonu
  // boşluğunu tolere eder; hedef çözümü de aynı toleransla arar. Eşleşme
  // YİNE TEK olmak zorundadır.
  const SMART_MAP = [
    [/[‘’‚‛]/g, "'"],
    [/[“”„‟]/g, '"'],
    [/[‐‑‒–—―−]/g, '-'],
    [/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' '],
  ];
  function normLine(s) {
    let out = trimRightLine(String(s == null ? '' : s));
    for (const [re, to] of SMART_MAP) out = out.replace(re, to);
    return out;
  }

  function findUniqueNormalized(hay, needle) {
    const h = Array.isArray(hay) ? hay.map(normLine) : [];
    const n = Array.isArray(needle) ? needle.map(normLine) : [];
    return findUniqueSequence(h, n);
  }

  // firstChange — iki metnin İLK değişen satırı. Ortak baş/son atılır; kalan
  // bloklar döner. `deletedOnly` = yalnız satır silinmiş (eklenen yok).
  function firstChange(before, after) {
    const a = splitLines(before);
    const b = splitLines(after);
    const min = Math.min(a.length, b.length);
    let head = 0;
    while (head < min && a[head] === b[head]) head += 1;
    let tail = 0;
    while (tail < min - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    const oldChanged = a.slice(head, a.length - tail);
    const newChanged = b.slice(head, b.length - tail);
    return {
      oldStart: head + 1,
      newStart: head + 1,
      oldChanged,
      newChanged,
      deletedOnly: oldChanged.length > 0 && newChanged.length === 0,
    };
  }

  // ── glob ──────────────────────────────────────────────────────────────────
  // Yalnız `*`, `**`, `?` desteklenir (testRef biçimi bundan fazlasını
  // gerektirmez). Desen derlenemezse null: çağıran bunu "eşleşme yok" sayar.
  function globToRegExp(glob) {
    const g = String(glob == null ? '' : glob);
    if (!g || g.length > 300) return null;
    let re = '^';
    for (let i = 0; i < g.length; i += 1) {
      const c = g[i];
      if (c === '*') {
        if (g[i + 1] === '*') { re += '.*'; i += 1; } else re += '[^/]*';
      } else if (c === '?') re += '[^/]';
      else if ('\\^$+.|()[]{}'.indexOf(c) >= 0) re += '\\' + c;
      else re += c;
    }
    try { return new RegExp(re + '$'); } catch { return null; }
  }

  function isGlob(s) {
    return /[*?]/.test(String(s == null ? '' : s));
  }

  // ── yama ayrıştırıcı (patch aracı biçimi) ─────────────────────────────────
  // `providers/patch.js` uygulama katmanıdır; buradaki kopya YALNIZ hedef
  // çözümü içindir ve aynı biçimi okur: `*** Add/Update/Delete File:`,
  // `*** Move to:`, `@@ ipucu`, `+`/`-`/` ` satırları.
  function parsePatch(text) {
    const src = splitLines(text).map((l) => trimRightLine(l));
    const start = src.findIndex((l) => l.trim() === '*** Begin Patch');
    const end = src.findIndex((l, i) => i > start && l.trim() === '*** End Patch');
    const body = start >= 0 ? src.slice(start + 1, end >= 0 ? end : src.length) : src;
    const ops = [];
    let i = 0;
    while (i < body.length) {
      const head = /^\*\*\*\s+(Add|Update|Delete)\s+File:\s*(.+?)\s*$/.exec(body[i]);
      if (!head) { i += 1; continue; }
      const type = head[1].toLowerCase();
      const path = normPath(head[2]);
      i += 1;
      if (type === 'add') {
        const lines = [];
        while (i < body.length && !/^\*\*\*\s+(Add|Update|Delete)\s+File:/.test(body[i])) {
          if (/^\*\*\*\s*(?:Begin|End)\s+Patch/.test(body[i])) { i += 1; continue; }
          const l = body[i];
          if (l.startsWith('+')) lines.push(l.slice(1));
          else if (!l.trim()) lines.push('');
          i += 1;
        }
        ops.push({ type, path, lines, hunks: [] });
        continue;
      }
      if (type === 'delete') {
        ops.push({ type, path, lines: [], hunks: [] });
        continue;
      }
      let movePath = '';
      if (i < body.length && /^\*\*\*\s+Move to:\s*(.+?)\s*$/.test(body[i])) {
        movePath = normPath(/^\*\*\*\s+Move to:\s*(.+?)\s*$/.exec(body[i])[1]);
        i += 1;
      }
      const hunks = [];
      let hint = '';
      let oldBuf = [];
      let newBuf = [];
      const flush = () => {
        if (oldBuf.length || newBuf.length) hunks.push({ hint, old: oldBuf, new: newBuf });
        oldBuf = [];
        newBuf = [];
        hint = '';
      };
      for (; i < body.length; i += 1) {
        const l = body[i];
        if (/^\*\*\*\s+(Add|Update|Delete)\s+File:/.test(l) || /^\*\*\*\s+Move to:/.test(l)) break;
        if (/^\*\*\*\s*(?:Begin|End)\s+Patch/.test(l)) break;
        if (l.startsWith('@@')) { flush(); hint = l.slice(2).trim(); continue; }
        if (l.startsWith('+')) { newBuf.push(l.slice(1)); continue; }
        if (l.startsWith('-')) { oldBuf.push(l.slice(1)); continue; }
        if (l.startsWith(' ')) { oldBuf.push(l.slice(1)); newBuf.push(l.slice(1)); continue; }
        if (!l.trim()) { oldBuf.push(''); newBuf.push(''); continue; }
        oldBuf.push(l);
        newBuf.push(l);
      }
      flush();
      ops.push({ type, path, movePath: movePath || undefined, lines: [], hunks });
    }
    return ops;
  }

  // trimEdges — baştaki/sondaki boş bağlam satırlarını at; `skip` satır
  // numarasını düzeltir.
  function trimEdges(lines) {
    const list = Array.isArray(lines) ? lines : [];
    let a = 0;
    let b = list.length;
    while (a < b && !String(list[a]).trim()) a += 1;
    while (b > a && !String(list[b - 1]).trim()) b -= 1;
    return { lines: list.slice(a, b), skip: a };
  }

  // locateSequence — önce birebir, sonra normalize edilmiş eşleşme. Yalnız TEK
  // eşleşme kabul edilir: iki yerde geçen bağlam satırı satır numarası vermez.
  function locateSequence(hay, needle) {
    const exact = findUniqueSequence(hay, needle);
    if (exact.count === 1) return { index: exact.index, how: 'exact' };
    if (exact.count > 1) return { index: -1, count: exact.count, how: 'ambiguous' };
    const norm = findUniqueNormalized(hay, needle);
    if (norm.count === 1) return { index: norm.index, how: 'normalized' };
    return { index: -1, count: norm.count, how: norm.count > 1 ? 'ambiguous' : 'missing' };
  }

  // ── araç çağrıları / değişiklikler ────────────────────────────────────────

  function parseArgs(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try {
      const got = JSON.parse(raw);
      return got && typeof got === 'object' && !Array.isArray(got) ? got : null;
    } catch { return null; }
  }

  function normStatus(raw) {
    return String(raw == null ? '' : raw).toLowerCase();
  }

  // Yalnız BAŞARILI/bitmiş çağrı değişiklik sayılır: hata, yarım ve akan
  // çağrılar "değişti" izlenimi üretmez.
  function appliedStatus(status) {
    return ['err', 'error', 'failed', 'running', 'streaming', 'pending', 'timeout'].indexOf(normStatus(status)) < 0;
  }

  function pushCall(out, id, name, args, status) {
    const a = parseArgs(args);
    const tool = String(name == null ? '' : name);
    if (!a || !tool) return null;
    const call = { id: String(id == null ? '' : id), name: tool, args: a, status: normStatus(status) };
    out.push(call);
    return call;
  }

  // toolCallsOf — dört girdi biçimi: açık `toolCalls`, renderer `timeline`,
  // projeksiyon `parts`, defter `events`. Öncelik sırası: çağıranın verdiği en
  // SOMUT biçim. Defterde `tool_result` durumu çağrıya bağlanır.
  function toolCallsOf(run) {
    const r = run && typeof run === 'object' && !Array.isArray(run) ? run : {};
    const out = [];
    if (Array.isArray(r.toolCalls)) {
      for (const c of r.toolCalls) {
        if (!c) continue;
        pushCall(out, c.id, c.name || c.tool, c.args || c.arguments, c.status);
      }
      return out;
    }
    const parts = Array.isArray(r.timeline) ? r.timeline : (Array.isArray(r.parts) ? r.parts : null);
    if (parts) {
      for (const p of parts) {
        if (!p || (p.kind && p.kind !== 'tool')) continue;
        pushCall(out, p.id, p.name, p.args, p.status);
      }
      return out;
    }
    const events = Array.isArray(r.events) ? r.events : [];
    const byId = new Map();
    for (const ev of events) {
      if (!ev) continue;
      const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
      if (ev.type === 'tool_call') {
        const id = String(p.id || '');
        const call = pushCall(out, id, p.name, p.arguments, '');
        if (call && id) byId.set(id, call);
      } else if (ev.type === 'tool_result') {
        const id = String(p.id || '');
        const call = id ? byId.get(id) : null;
        if (call) call.status = p.is_error ? 'err' : 'ok';
      }
    }
    return out;
  }

  // changesOf — başarılı araç çağrılarını dosya değişikliklerine çevirir.
  // Sıra KOŞU SIRASIDIR: "ilk değişen hunk" ilk kayıttan gelir.
  function changesOf(calls) {
    const out = [];
    for (const call of Array.isArray(calls) ? calls : []) {
      if (!appliedStatus(call.status)) continue;
      const name = call.name;
      const a = call.args || {};
      if (name === 'write_file' || name === 'Write') {
        const file = normPath(a.path != null ? a.path : (a.file_path != null ? a.file_path : a.file));
        if (!file) continue;
        out.push({ tool: 'write_file', kind: 'write', file, content: String(a.content == null ? '' : a.content) });
        continue;
      }
      if (name === 'edit_file' || name === 'Edit') {
        const file = normPath(a.path != null ? a.path : (a.file_path != null ? a.file_path : a.file));
        if (!file) continue;
        out.push({
          tool: 'edit_file', kind: 'edit', file,
          oldText: String(a.old_string == null ? '' : a.old_string),
          newText: String(a.new_string == null ? '' : a.new_string),
          replaceAll: a.replace_all === true,
        });
        continue;
      }
      if (name === 'patch' || name === 'apply_patch') {
        const text = String(a.patch_text == null ? (a.text == null ? '' : a.text) : a.patch_text);
        if (!text.trim()) continue;
        const ops = parsePatch(text);
        for (const op of ops) {
          if (!op.path) continue;
          out.push({ tool: 'patch', kind: op.type, file: op.path, movePath: op.movePath || '', hunks: op.hunks || [], lines: op.lines || [] });
          // Taşıma: hedef dosya da değişmiştir (yeni yol).
          if (op.movePath) out.push({ tool: 'patch', kind: 'move', file: op.movePath, from: op.path, hunks: [], lines: [] });
        }
      }
    }
    return out.slice(0, MAX_FILES * 4);
  }

  // ── dosya okuyucu ─────────────────────────────────────────────────────────
  // İki yol: `files` haritası (renderer testleri/UI) ya da Node'da `workspace`
  // + `fs`. Haritadaki `null` değer "dosya yok" demektir; anahtarın yokluğu
  // "bu çözümleyiciye verilmedi"dir ve fs varsa oradan okunur.
  let nodeDeps = null;
  function deps() {
    if (nodeDeps) return nodeDeps;
    if (typeof require !== 'function') return null;
    try {
      nodeDeps = { fs: require('node:fs'), path: require('node:path') };
    } catch { nodeDeps = null; }
    return nodeDeps;
  }

  function readFileMap(input) {
    const map = new Map();
    const raw = input && input.files;
    if (raw == null) return map;
    if (Array.isArray(raw)) {
      for (const e of raw) {
        if (!e || typeof e !== 'object') continue;
        const p = normPath(e.path != null ? e.path : e.file);
        if (!p) continue;
        const c = e.content !== undefined ? e.content : (e.text !== undefined ? e.text : null);
        map.set(p, c === null ? null : String(c));
      }
      return map;
    }
    if (typeof raw === 'object') {
      for (const k of Object.keys(raw)) {
        const p = normPath(k);
        if (!p) continue;
        const v = raw[k];
        map.set(p, v === null ? null : String(v));
      }
    }
    return map;
  }

  function readerOf(input) {
    const i = input && typeof input === 'object' ? input : {};
    const ws = normWorkspace(i.workspace);
    const map = readFileMap(i);
    const readFile = typeof i.readFile === 'function' ? i.readFile : null;
    const d = deps();

    function get(path) {
      const rel = relToWorkspace(path, ws);
      if (!rel) return rel === '' && normPath(path) ? { exists: false, content: '', reason: 'outside' } : null;
      if (map.has(rel)) {
        const v = map.get(rel);
        return v === null ? { exists: false, content: '' } : { exists: true, content: v };
      }
      // Mutlak istek, haritada göreli anahtar: iki yön de denenir.
      const n = normPath(path);
      if (map.has(n)) {
        const v = map.get(n);
        return v === null ? { exists: false, content: '' } : { exists: true, content: v };
      }
      if (readFile) {
        try {
          const got = readFile(rel);
          if (got === null || got === undefined) return { exists: false, content: '' };
          return { exists: true, content: String(got) };
        } catch { return { exists: false, content: '' }; }
      }
      if (d && ws) {
        try {
          const abs = d.path.resolve(ws, rel);
          const root = d.path.resolve(ws);
          if (abs !== root && !abs.startsWith(root + d.path.sep)) return { exists: false, content: '', reason: 'outside' };
          return { exists: true, content: d.fs.readFileSync(abs, 'utf8') };
        } catch (e) {
          if (e && e.code === 'ENOENT') return { exists: false, content: '' };
          return { exists: false, content: '', reason: 'unreadable' };
        }
      }
      return null;
    }

    function keys() {
      return Array.from(map.keys());
    }

    return { get, keys, workspace: ws };
  }

  // ── anlık görüntü ─────────────────────────────────────────────────────────
  function snapshotPathOf(workspace, chatId, runId) {
    const ws = normWorkspace(workspace);
    const cid = String(chatId == null ? '' : chatId).trim();
    const rid = String(runId == null ? '' : runId).trim();
    if (!ws || !SAFE_ID.test(cid) || !SAFE_ID.test(rid)) return '';
    return ws + '/.remona/snapshots/' + cid + '/' + rid + '.json';
  }

  function normalizeSnapshotFiles(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const src = raw.files && typeof raw.files === 'object' ? raw.files : raw;
    const map = new Map();
    for (const k of Object.keys(src)) {
      const p = normPath(k);
      if (!p) continue;
      const v = src[k];
      map.set(p, v === null ? null : String(v));
    }
    return map.size ? map : null;
  }

  // snapshotOf — üç kaynak: doğrudan nesne (`snapshot`/`run.snapshot`), açık
  // yol, ya da `.remona/snapshots/<chat>/<run>.json` türetimi. Okunamazsa
  // `available:false`: silinen satırın eski sürümü YOKTUR (uydurulmaz).
  function snapshotOf(input) {
    const i = input && typeof input === 'object' ? input : {};
    const r = i.run && typeof i.run === 'object' ? i.run : {};
    const direct = i.snapshot || r.snapshot || r.snapshotFiles || null;
    let map = normalizeSnapshotFiles(direct);
    if (map) return { available: true, files: map, file: '' };
    const ws = normWorkspace(i.workspace);
    const path = normPath(i.snapshotPath || r.snapshotPath
      || snapshotPathOf(ws, i.chatId || r.chatId, i.runId || r.runId || r.turnId || r.snapshotId));
    if (!path) return { available: false, files: null, file: '' };
    const rel = relToWorkspace(path, ws);
    if (!rel) return { available: false, files: null, file: path };
    let text = '';
    if (typeof i.readFile === 'function') {
      try { text = String(i.readFile(rel) || ''); } catch { text = ''; }
    } else {
      const d = deps();
      if (d && ws) {
        try {
          const abs = d.path.resolve(ws, rel);
          const root = d.path.resolve(ws);
          if (abs === root || abs.startsWith(root + d.path.sep)) text = d.fs.readFileSync(abs, 'utf8');
        } catch { text = ''; }
      }
    }
    if (!text) return { available: false, files: null, file: path };
    if (typeof Buffer !== 'undefined' && Buffer.byteLength(text, 'utf8') > MAX_OLD_BYTES) {
      return { available: false, files: null, file: path };
    }
    try {
      map = normalizeSnapshotFiles(JSON.parse(text));
    } catch { map = null; }
    if (!map) return { available: false, files: null, file: path };
    return { available: true, files: map, file: path };
  }

  // ── ölçüt listesi ─────────────────────────────────────────────────────────
  function criteriaOf(report) {
    if (Array.isArray(report)) return report.filter((c) => c && typeof c === 'object');
    if (!report || typeof report !== 'object') return [];
    if (Array.isArray(report.items)) return report.items.filter((c) => c && typeof c === 'object');
    if (Array.isArray(report.criteria)) {
      const base = report.criteria.filter((c) => c && typeof c === 'object');
      const rep = report.report && typeof report.report === 'object' && Array.isArray(report.report.items)
        ? report.report.items : null;
      if (!rep) return base;
      const byId = new Map(rep.filter((x) => x && x.criterionId).map((x) => [String(x.criterionId), x]));
      return base.map((c) => Object.assign({}, c, byId.get(String(c.criterionId)) || {}));
    }
    if (report.set && typeof report.set === 'object' && Array.isArray(report.set.criteria)) return report.set.criteria;
    return [];
  }

  function evidenceByIdOf(run) {
    const map = new Map();
    const list = run && Array.isArray(run.criteriaEvidence) ? run.criteriaEvidence : [];
    for (const e of list) {
      if (!e || typeof e !== 'object') continue;
      const id = String(e.criterionId == null ? '' : e.criterionId);
      if (id) map.set(id, e);
    }
    return map;
  }

  function scopeOf(run) {
    const r = run && typeof run === 'object' ? run : {};
    const s = r.criteriaScope && typeof r.criteriaScope === 'object' ? r.criteriaScope
      : (r.scope && typeof r.scope === 'object' ? r.scope : {});
    const list = (v) => Array.isArray(v) ? v.map(normPath).filter(Boolean).slice(0, MAX_FILES) : [];
    return {
      sourcePaths: list(s.sourcePaths || s.source),
      patchPaths: list(s.patchPaths || s.patch),
      testPaths: list(s.testPaths || s.tests),
    };
  }

  // ── test hedefi ───────────────────────────────────────────────────────────
  function testRefInfo(raw) {
    const ref = String(raw == null ? '' : raw).trim();
    if (!ref) return { kind: 'none' };
    const dbl = ref.indexOf('::');
    if (dbl > 0 && dbl < ref.length - 2) {
      return { kind: 'file-name', path: normPath(ref.slice(0, dbl)), name: ref.slice(dbl + 2).trim() };
    }
    const hash = ref.lastIndexOf('#');
    if (hash > 0 && hash < ref.length - 1) {
      return { kind: 'file-name', path: normPath(ref.slice(0, hash)), name: ref.slice(hash + 1).trim() };
    }
    const line = /^(.+?):(\d{1,7})$/.exec(ref);
    if (line) return { kind: 'file-line', path: normPath(line[1]), line: Number(line[2]) };
    if (isGlob(ref)) return { kind: 'glob', pattern: ref };
    if (/[\\/]/.test(ref) || /^[^/\s]+\.[A-Za-z0-9]{1,10}$/.test(ref)) {
      return { kind: 'path', path: normPath(ref) };
    }
    return { kind: 'name', name: ref };
  }

  function lineSnippet(text, line) {
    const lines = splitLines(text);
    if (!lines.length) return '';
    const at = Math.max(1, line || 1) - 1;
    return safeSnippet([lines[Math.min(at, lines.length - 1)]]);
  }

  function searchNameInFile(content, name) {
    const needle = String(name || '').trim();
    if (!needle) return { line: -1, count: 0 };
    const lines = splitLines(content);
    const hits = [];
    const word = new RegExp('(^|[^A-Za-z0-9_$])' + needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^A-Za-z0-9_$]|$)');
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].indexOf(needle) >= 0) hits.push({ i, word: word.test(lines[i]) });
    }
    if (!hits.length) return { line: -1, count: 0 };
    const wordHits = hits.filter((h) => h.word);
    const use = wordHits.length ? wordHits : hits;
    if (use.length > 1) return { line: -1, count: use.length };
    return { line: use[0].i + 1, count: 1 };
  }

  // resolveTest — gerçek dosya/satır. Yol yoksa test kapsamındaki dosyalar
  // aranır; ad bir dosyada birden çok geçerse satır UYDURULMAZ.
  function resolveTest(criterion, reader, ctx) {
    const info = testRefInfo(criterion.testRef);
    if (info.kind === 'none') return { ok: false, reason: 'test:none' };
    const scopeTests = ctx.scope.testPaths;
    const testish = (p) => /(^|\/)(__tests__|tests?|spec)\//i.test(p) || /\.(?:test|spec)\.[^./]+$/i.test(p);
    const known = new Set(reader.keys().concat(scopeTests).concat(ctx.changedFiles)
      .map(normPath).filter(Boolean));
    const candidateFiles = Array.from(known).filter((p) => testish(p) || scopeTests.indexOf(p) >= 0);

    if (info.kind === 'glob') {
      const re = globToRegExp(info.pattern);
      if (!re) return { ok: false, reason: 'test:unresolved' };
      const hits = Array.from(known).filter((p) => re.test(p));
      if (!hits.length) return { ok: false, reason: 'test:file-missing' };
      if (hits.length > 1) return { ok: false, reason: 'test:ambiguous' };
      const file = hits[0];
      const got = reader.get(file);
      if (!got || !got.exists) return { ok: false, reason: 'test:file-missing' };
      return { ok: true, target: { file, line: 1, snippet: lineSnippet(got.content, 1) } };
    }

    if (info.kind === 'name') {
      const hits = [];
      for (const file of candidateFiles) {
        const got = reader.get(file);
        if (!got || !got.exists) continue;
        const found = searchNameInFile(got.content, info.name);
        if (found.count === 1) hits.push({ file, line: found.line });
        else if (found.count > 1) hits.push({ file, line: -1 });
      }
      if (!hits.length) return { ok: false, reason: candidateFiles.length ? 'test:name-not-found' : 'test:file-missing' };
      const good = hits.filter((h) => h.line > 0);
      if (good.length === 1 && hits.length === 1) {
        const got = reader.get(good[0].file);
        return {
          ok: true,
          target: { file: good[0].file, line: good[0].line, snippet: lineSnippet(got ? got.content : '', good[0].line) },
        };
      }
      return { ok: false, reason: 'test:ambiguous' };
    }

    const file = info.path;
    if (!file) return { ok: false, reason: 'test:unresolved' };
    const got = reader.get(file);
    if (!got || !got.exists) return { ok: false, reason: 'test:file-missing' };
    if (info.kind === 'file-line') {
      const line = Math.max(1, Number(info.line) || 1);
      return { ok: true, target: { file, line, snippet: lineSnippet(got.content, line) } };
    }
    if (info.kind === 'file-name') {
      const found = searchNameInFile(got.content, info.name);
      if (found.count === 1) return { ok: true, target: { file, line: found.line, snippet: lineSnippet(got.content, found.line) } };
      if (found.count > 1) return { ok: false, reason: 'test:ambiguous' };
      return { ok: false, reason: 'test:name-not-found' };
    }
    // Düz yol: sözleşme satır 1.
    return { ok: true, target: { file, line: 1, snippet: lineSnippet(got.content, 1) } };
  }

  // ── kaynak hedefi ─────────────────────────────────────────────────────────
  function oldVersionOf(file, content, line) {
    if (content == null) return null;
    return { file, content: String(content), line: Math.max(1, Number(line) || 1) };
  }

  function mapWrite(change, reader, snapshot) {
    const got = reader.get(change.file);
    const before = snapshot.available && snapshot.files && snapshot.files.has(change.file)
      ? snapshot.files.get(change.file) : undefined;
    const current = got && got.exists ? got.content : null;
    if (current == null) {
      if (before != null) {
        const d = firstChange(before, '');
        return {
          source: { file: change.file, line: d.oldStart, snippet: safeSnippet(d.oldChanged), deleted: true },
          oldVersion: oldVersionOf(change.file, before, d.oldStart),
          missing: [],
        };
      }
      // Dosya ARTIK YOK ve eski içerik de yok: var olmayan dosyaya satır
      // hedefi üretilmez (satır uydurma yasağı).
      return { source: null, missing: ['source:file-missing'] };
    }
    if (before !== undefined && before !== null) {
      const d = firstChange(before, current);
      if (!d.oldChanged.length && !d.newChanged.length) return { source: null, missing: ['source:unchanged'] };
      if (d.deletedOnly) {
        return {
          source: { file: change.file, line: d.oldStart, snippet: safeSnippet(d.oldChanged), deleted: true },
          oldVersion: oldVersionOf(change.file, before, d.oldStart),
          missing: [],
        };
      }
      return { source: { file: change.file, line: d.newStart, snippet: safeSnippet(d.newChanged) }, missing: [] };
    }
    const lines = splitLines(current);
    if (!lines.length) return { source: null, missing: ['source:unmapped'] };
    return { source: { file: change.file, line: 1, snippet: safeSnippet(lines), wholeFile: true }, missing: [] };
  }

  function mapEdit(change, reader, snapshot) {
    const got = reader.get(change.file);
    const before = snapshot.available && snapshot.files && snapshot.files.has(change.file)
      ? snapshot.files.get(change.file) : undefined;
    const current = got && got.exists ? got.content : null;
    const oldLines = splitLines(change.oldText);
    const newLines = splitLines(change.newText);
    const cp = commonPrefix(oldLines, newLines);
    const oldChanged = oldLines.slice(cp);
    const newChanged = newLines.slice(cp);

    // Yalnız silme: satır ESKİ dosyada aranır; anlık görüntü yoksa hedef YOK.
    if (!newChanged.length) {
      if (before != null) {
        const located = locateSequence(splitLines(before), oldLines);
        if (located.index >= 0) {
          const line = located.index + cp + 1;
          return {
            source: { file: change.file, line, snippet: safeSnippet(oldChanged), deleted: true },
            oldVersion: oldVersionOf(change.file, before, line),
            missing: [],
          };
        }
        return { source: null, missing: [located.count > 1 ? 'source:ambiguous' : 'source:unmapped'] };
      }
      // Dosya koşudan sonra silinmişse eski içerik anlık görüntüdedir; yoksa
      // silinen satırın konumu bilinemez.
      if (current == null) return { source: null, missing: ['source:deleted-no-snapshot'] };
      return { source: null, missing: ['source:deleted-no-snapshot'] };
    }

    if (current != null) {
      const hay = splitLines(current);
      const located = locateSequence(hay, newLines);
      if (located.index >= 0) {
        return {
          source: { file: change.file, line: located.index + cp + 1, snippet: safeSnippet(newChanged || [newLines[cp]]) },
          missing: [],
        };
      }
      // Blok eşleşmediyse ilk DEĞİŞEN satır tek başına denenir (biçimlendirme
      // bağlamı kaydırmış olabilir). Yine tek eşleşme şart.
      const needle = newChanged.find((l) => String(l).trim());
      if (needle) {
        const one = locateSequence(hay, [needle]);
        if (one.index >= 0) {
          return { source: { file: change.file, line: one.index + 1, snippet: safeSnippet([needle]) }, missing: [] };
        }
      }
      return { source: null, missing: [located.count > 1 ? 'source:ambiguous' : 'source:unmapped'] };
    }

    // Dosya yok: değişiklik dosyayı silmiş olabilir; eski içerikten konum.
    if (before != null) {
      const located = locateSequence(splitLines(before), oldLines);
      if (located.index >= 0) {
        const line = located.index + cp + 1;
        return {
          source: { file: change.file, line, snippet: safeSnippet(oldChanged), deleted: true },
          oldVersion: oldVersionOf(change.file, before, line),
          missing: [],
        };
      }
    }
    return { source: null, missing: ['source:file-missing'] };
  }

  // changeWindow — iki satır dizisinin ilk değişen penceresi: ortak baş ve
  // ORTAK SON atılır. Yalnız silme, `newChanged` boşaldığında anlaşılır
  // (değişiklik ortada olsa bile sondaki bağlam satırları ortaktır).
  function changeWindow(oldRaw, newRaw) {
    const min = Math.min(oldRaw.length, newRaw.length);
    let head = 0;
    while (head < min && oldRaw[head] === newRaw[head]) head += 1;
    let tail = 0;
    while (tail < min - head && oldRaw[oldRaw.length - 1 - tail] === newRaw[newRaw.length - 1 - tail]) tail += 1;
    const oldChanged = oldRaw.slice(head, oldRaw.length - tail);
    const newChanged = newRaw.slice(head, newRaw.length - tail);
    return {
      head,
      oldChanged,
      newChanged,
      deletedOnly: oldChanged.length > 0 && newChanged.length === 0,
    };
  }

  // locateRaw — hunk dizisini önce TAM hâliyle, olmazsa baştaki/sondaki boş
  // bağlam atılmış hâliyle arar. `adj`, bulunan indeksi hunk başlangıcına
  // çevirir (trim atlanan satır sayısı kadar geri kaydırır). Böylece hunk
  // başındaki boş bağlam satırı satır numarasını KAYDIRMAZ.
  function locateRaw(hay, raw, trim) {
    const full = locateSequence(hay, raw);
    if (full.index >= 0) return { index: full.index, adj: 0, count: 1 };
    if (full.count > 1) return { index: -1, adj: 0, count: full.count };
    if (trim && trim.lines.length) {
      const cut = locateSequence(hay, trim.lines);
      if (cut.index >= 0) return { index: cut.index, adj: -trim.skip, count: 1 };
      if (cut.count > 1) return { index: -1, adj: 0, count: cut.count };
    }
    return { index: -1, adj: 0, count: 0 };
  }

  function mapPatchHunk(change, hunk, reader, snapshot) {
    const oldRaw = Array.isArray(hunk.old) ? hunk.old : [];
    const newRaw = Array.isArray(hunk.new) ? hunk.new : [];
    const oldTrim = trimEdges(oldRaw);
    const newTrim = trimEdges(newRaw);
    const win = changeWindow(oldRaw, newRaw);
    const cp = win.head;
    const oldChanged = win.oldChanged;
    const newChanged = win.newChanged;
    if (!oldChanged.length && !newChanged.length) return null;

    const before = snapshot.available && snapshot.files && snapshot.files.has(change.file)
      ? snapshot.files.get(change.file) : undefined;
    if (before != null && oldRaw.length) {
      const located = locateRaw(splitLines(before), oldRaw, oldTrim);
      if (located.index >= 0) {
        const line = located.index + located.adj + cp + 1;
        if (!newChanged.length) {
          return {
            source: { file: change.file, line, snippet: safeSnippet(oldChanged), deleted: true },
            oldVersion: oldVersionOf(change.file, before, line),
            missing: [],
          };
        }
        return { source: { file: change.file, line, snippet: safeSnippet(newChanged) }, missing: [] };
      }
      if (located.count > 1) return { source: null, missing: ['source:ambiguous'] };
    }

    const got = reader.get(change.file);
    const current = got && got.exists ? got.content : null;
    if (current != null) {
      const located = locateRaw(splitLines(current), newRaw, newTrim);
      if (located.index >= 0) {
        const line = located.index + located.adj + cp + 1;
        if (!newChanged.length) {
          return {
            source: { file: change.file, line, snippet: safeSnippet(oldChanged), deleted: true },
            oldVersion: null,
            missing: ['old:missing-snapshot'],
          };
        }
        return { source: { file: change.file, line, snippet: safeSnippet(newChanged) }, missing: [] };
      }
      return { source: null, missing: [located.count > 1 ? 'source:ambiguous' : 'source:unmapped'] };
    }
    if (before === null) return { source: null, missing: ['source:file-missing'] };
    return { source: null, missing: ['source:unmapped'] };
  }

  function mapChange(change, reader, snapshot) {
    if (!change || !change.file) return { source: null, missing: ['source:none'] };
    if (change.kind === 'write') return mapWrite(change, reader, snapshot);
    if (change.kind === 'edit') return mapEdit(change, reader, snapshot);
    if (change.kind === 'add') {
      const got = reader.get(change.file);
      const lines = got && got.exists ? splitLines(got.content) : (change.lines || []);
      if (!lines.length) return { source: null, missing: ['source:unmapped'] };
      return { source: { file: change.file, line: 1, snippet: safeSnippet(lines), wholeFile: true }, missing: [] };
    }
    if (change.kind === 'delete') {
      const before = snapshot.available && snapshot.files && snapshot.files.has(change.file)
        ? snapshot.files.get(change.file) : undefined;
      if (before != null) {
        return {
          source: { file: change.file, line: 1, snippet: safeSnippet(splitLines(before)), deleted: true },
          oldVersion: oldVersionOf(change.file, before, 1),
          missing: [],
        };
      }
      return {
        source: { file: change.file, line: 1, snippet: '', deleted: true },
        missing: ['old:missing-snapshot'],
      };
    }
    if (change.kind === 'move') {
      const got = reader.get(change.file);
      if (!got || !got.exists) return { source: null, missing: ['source:file-missing'] };
      return { source: { file: change.file, line: 1, snippet: lineSnippet(got.content, 1) }, missing: [] };
    }
    if (change.kind === 'update') {
      const hunks = Array.isArray(change.hunks) ? change.hunks : [];
      const reasons = [];
      for (const hunk of hunks) {
        const got = mapPatchHunk(change, hunk, reader, snapshot);
        if (got && got.source) return got;
        if (got && got.missing) reasons.push.apply(reasons, got.missing);
      }
      return { source: null, missing: reasons.length ? reasons : ['source:unmapped'] };
    }
    return { source: null, missing: ['source:unmapped'] };
  }

  // pickFile — aday dosyalar arasından ÖLÇÜT KAPSAMINI seçer. Kural sırası
  // (hepsi tek eşleşme ister):
  //   1) ölçüt metninde dosya yolu geçiyorsa,
  //   2) forbidden-path glob'una uyan tek aday,
  //   3) C02 sourcePaths kesişiminde tek aday,
  //   4) test olmayan tek aday,
  //   5) toplamda tek aday.
  function pickFile(candidateFiles, criterion, scope, testFile, changeByFile) {
    const uniq = [];
    const seen = new Set();
    for (const raw of candidateFiles) {
      const p = normPath(raw);
      if (!p || seen.has(p)) continue;
      seen.add(p);
      uniq.push(p);
    }
    const withChanges = uniq.filter((p) => changeByFile.has(p));
    if (!withChanges.length) {
      return { file: '', reason: uniq.length ? 'source:no-change-record' : 'source:none', candidates: uniq };
    }
    const text = String(criterion.text == null ? '' : criterion.text);
    const tokens = [];
    const re = /[A-Za-z0-9_.\/\\-]+\.[A-Za-z0-9]{1,10}/g;
    let m;
    while ((m = re.exec(text)) !== null) tokens.push(normPath(m[0]));
    if (tokens.length) {
      const hits = withChanges.filter((p) => tokens.some((t) => t === p || p.endsWith('/' + t) || t.endsWith('/' + p.split('/').pop())));
      if (hits.length === 1) return { file: hits[0], reason: '', candidates: withChanges };
      if (hits.length > 1) return { file: '', reason: 'source:ambiguous', candidates: withChanges };
    }
    const info = testRefInfo(criterion.testRef);
    if (String(criterion.kind) === 'forbidden-path' && info.kind === 'glob') {
      const gre = globToRegExp(info.pattern);
      const hits = gre ? withChanges.filter((p) => gre.test(p)) : [];
      if (hits.length === 1) return { file: hits[0], reason: '', candidates: withChanges };
      if (hits.length > 1) return { file: '', reason: 'source:ambiguous', candidates: withChanges };
    }
    const sourceScope = scope.sourcePaths.concat(scope.patchPaths);
    if (sourceScope.length) {
      const hits = withChanges.filter((p) => sourceScope.indexOf(p) >= 0);
      if (hits.length === 1) return { file: hits[0], reason: '', candidates: withChanges };
    }
    const testish = (p) => /(^|\/)(__tests__|tests?|spec)\//i.test(p) || /\.(?:test|spec)\.[^./]+$/i.test(p);
    const tests = new Set(scope.testPaths);
    if (testFile) tests.add(testFile);
    const nonTest = withChanges.filter((p) => !tests.has(p) && !testish(p));
    if (nonTest.length === 1) return { file: nonTest[0], reason: '', candidates: withChanges };
    if (nonTest.length > 1) return { file: '', reason: 'source:ambiguous', candidates: withChanges };
    if (withChanges.length === 1) return { file: withChanges[0], reason: '', candidates: withChanges };
    return { file: '', reason: 'source:ambiguous', candidates: withChanges };
  }

  function uniqStrings(list) {
    const out = [];
    for (const v of Array.isArray(list) ? list : []) {
      const s = String(v || '');
      if (s && out.indexOf(s) < 0) out.push(s);
    }
    return out;
  }

  // ── ana çözümleyici ───────────────────────────────────────────────────────
  function targetsFor(input) {
    const i = input && typeof input === 'object' ? input : {};
    const criteria = criteriaOf(i.report);
    if (!criteria.length) {
      return { ok: true, schema: SCHEMA, criteria: [], counts: { criteria: 0, source: 0, test: 0, oldVersion: 0, missing: 0 } };
    }
    const run = i.run && typeof i.run === 'object' && !Array.isArray(i.run) ? i.run : {};
    const reader = readerOf(i);
    const snapshot = snapshotOf(i);
    const scope = scopeOf(run);
    const evidence = evidenceByIdOf(run);
    const calls = toolCallsOf(run);
    const changes = changesOf(calls);
    const changeByFile = new Map();
    for (const ch of changes) {
      // Araç argümanı MUTLAK yol taşıyabilir: değişiklik kaydı çalışma alanına
      // göre göreli anahtara çevrilir; eşleme tek yol uzayında yapılır.
      ch.file = relToWorkspace(ch.file, reader.workspace) || normPath(ch.file);
      if (!changeByFile.has(ch.file)) changeByFile.set(ch.file, []);
      changeByFile.get(ch.file).push(ch);
    }
    // Aday havuzu: araç değişiklikleri + koşunun bildirdiği dosyalar + C02
    // kapsamı. Yalnız değişiklik kaydı olan dosya satıra eşlenebilir.
    const rawCandidates = [];
    for (const p of changeByFile.keys()) rawCandidates.push(p);
    if (Array.isArray(run.filesChanged)) rawCandidates.push.apply(rawCandidates, run.filesChanged);
    rawCandidates.push.apply(rawCandidates, scope.sourcePaths);
    rawCandidates.push.apply(rawCandidates, scope.patchPaths);
    const changedFiles = uniqStrings(rawCandidates.map((p) => relToWorkspace(p, reader.workspace) || normPath(p))).slice(0, MAX_FILES);
    const ctx = { scope, changedFiles };

    const items = [];
    for (const c of criteria) {
      const criterion = {
        criterionId: String(c.criterionId == null ? '' : c.criterionId),
        required: c.required === true,
        kind: String(c.kind == null ? '' : c.kind),
        testRef: String(c.testRef == null ? '' : c.testRef),
        reviewer: String(c.reviewer == null ? '' : c.reviewer),
        version: Number(c.version) || 0,
        text: String(c.text == null ? '' : c.text),
      };
      if (!criterion.criterionId) continue;
      const ev = evidence.get(criterion.criterionId) || (c.evidence && typeof c.evidence === 'object' ? c.evidence : null);
      const missing = [];
      let testTarget = null;
      const test = resolveTest(criterion, reader, ctx);
      if (test.ok) testTarget = test.target;
      else missing.push(test.reason || 'test:unresolved');

      const picked = pickFile(changedFiles, criterion, scope, testTarget ? testTarget.file : '', changeByFile);
      let source = null;
      let oldVersion = null;
      if (picked.file) {
        const records = changeByFile.get(picked.file) || [];
        const reasons = [];
        for (const rec of records) {
          const mapped = mapChange(rec, reader, snapshot);
          if (mapped && mapped.source) {
            source = mapped.source;
            if (mapped.oldVersion) oldVersion = mapped.oldVersion;
            if (mapped.missing) reasons.push.apply(reasons, mapped.missing);
            break;
          }
          if (mapped && mapped.missing) reasons.push.apply(reasons, mapped.missing);
        }
        if (!source) {
          missing.push.apply(missing, reasons.length ? reasons : ['source:unmapped']);
        } else if (source.deleted && !oldVersion) {
          missing.push(snapshot.available ? 'old:missing-snapshot' : 'snapshot:missing');
        }
      } else {
        missing.push(picked.reason || 'source:none');
      }
      // C02 kanıt kaydı varsa ve kaynak dosya adı taşıyorsa yalnız DOĞRULAMA
      // için kullanılmaz; eşleme yine araç kayıtlarındandır.
      if (!source && ev && Array.isArray(ev.sourcePaths)) {
        const hits = ev.sourcePaths.map(normPath).filter((p) => changeByFile.has(p));
        if (hits.length === 1) {
          const mapped = mapChange(changeByFile.get(hits[0])[0], reader, snapshot);
          if (mapped && mapped.source) {
            source = mapped.source;
            if (mapped.oldVersion) oldVersion = mapped.oldVersion;
          }
        }
      }
      // Aynı neden iki kez yazılmaz.
      const uniqMissing = uniqStrings(missing);
      items.push({
        criterionId: criterion.criterionId,
        testRef: criterion.testRef,
        kind: criterion.kind,
        source,
        test: testTarget,
        oldVersion,
        missing: uniqMissing,
        evidenceId: ev && ev.evidenceId ? String(ev.evidenceId) : '',
      });
    }
    const counts = { criteria: items.length, source: 0, test: 0, oldVersion: 0, missing: 0 };
    for (const it of items) {
      if (it.source) counts.source += 1;
      if (it.test) counts.test += 1;
      if (it.oldVersion) counts.oldVersion += 1;
      if (it.missing.length) counts.missing += 1;
    }
    return { ok: true, schema: SCHEMA, criteria: items, counts };
  }

  // filesNeeded — UI'ın önceden OKUMASI gereken dosyalar: değişen dosyalar,
  // testRef yolları/kapsam test dosyaları ve anlık görüntü. Yalnız yol döner;
  // içerik çağıranda kalır (renderer fsPreview ile okur).
  function filesNeeded(input) {
    const i = input && typeof input === 'object' ? input : {};
    const run = i.run && typeof i.run === 'object' ? i.run : {};
    const criteria = criteriaOf(i.report);
    const scope = scopeOf(run);
    const set = new Set();
    const add = (p) => {
      const rel = relToWorkspace(p, i.workspace);
      if (rel) set.add(rel);
    };
    // TEST DOSYALARI ÖNCE: UI okuma listesini sınırlarsa bile hedef test
    // dosyası içeride kalsın (asıl kabul "teste iki etkileşimde ulaşılır").
    for (const c of criteria) {
      const info = testRefInfo(c.testRef);
      if (info.kind === 'path' || info.kind === 'file-name' || info.kind === 'file-line') add(info.path);
      else if (info.kind === 'glob' || info.kind === 'name') addAll(scope.testPaths, add);
    }
    addAll(scope.testPaths, add);
    const changes = changesOf(toolCallsOf(run));
    for (const ch of changes) add(ch.file);
    addAll(run.filesChanged, add);
    addAll(scope.sourcePaths, add);
    addAll(scope.patchPaths, add);
    const snapshotPath = normPath(i.snapshotPath || run.snapshotPath
      || snapshotPathOf(i.workspace, i.chatId || run.chatId, i.runId || run.runId || run.turnId || run.snapshotId));
    return { files: Array.from(set).slice(0, MAX_FILES), snapshot: snapshotPath };
  }

  function addAll(list, fn) {
    for (const p of Array.isArray(list) ? list : []) if (p) fn(p);
  }

  const api = {
    SCHEMA,
    SNIPPET_MAX,
    targetsFor,
    filesNeeded,
    // Denetimler için dışa açık saf yardımcılar.
    testRefInfo,
    globToRegExp,
    parsePatch,
    firstChange,
    changesOf,
    toolCallsOf,
    snapshotPathOf,
    normPath,
    splitLines,
  };

  if (root) root.RemonaCriterionTargets = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : null);
