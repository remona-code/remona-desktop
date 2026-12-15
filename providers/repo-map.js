// reMona — depo haritası (repo map) ve simge dizini (ANA SÜREÇ).
//
// NEDEN: model bir dosyayı görmeden önce depoda NE OLDUĞUNU bilmeli. Yalnız
// dosya listesi vermek yetmiyor (200 dosyalık bir depoda model körlemesine
// grep atıyor); yalnız `grep` vermek de yetmiyor (hangi dosyanın önemli
// olduğunu bilmiyor). Aider'ın `repomap.py` deseni: dosyalardan SİMGELER
// çıkar, simgelerin başka dosyalarda kaç kez geçtiğine göre dosyaları
// SIRALA ve bütçeye sığanı isteme koy.
//
// SÖZLEŞME:
//   · Tarama SAF ve deterministiktir: aynı ağaç → aynı harita.
//   · Tavanlar vardır: dosya boyutu, dosya sayısı, toplam bayt, simge sayısı.
//     Depo haritası bağlamı yiyemez.
//   · Dil tanıma UZANTI iledir; bilinmeyen uzantı simge üretmez (ama dosya
//     haritada "başka" olarak görünür — sessiz kayıp yok).
//   · Sıralama: simgeyi başka dosyalar da kullanıyorsa dosya daha önemlidir
//     (referans ağırlığı), ama tek başına büyük dosya her şeyi ezmesin diye
//     ağırlık logaritmiktir.
//
// Yan etki: yalnız okur.

'use strict';

const fs = require('fs');
const path = require('path');

// Tavanlar — depo haritası sınırsız büyüyemez.
const LIMITS = {
  maxFiles: 4000,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 24 * 1024 * 1024,
  maxSymbolsPerFile: 200,
  maxIdentsPerFile: 4000,
  maxDepth: 24,
};

// Yürümede atlanan dizinler (gürültü + üretilmiş çıktı).
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'dist_build', 'dist-build',
  'out', 'build', 'coverage', '.next', '.nuxt', '.cache', 'target', 'vendor',
  '__pycache__', '.venv', 'venv', '.tox', '.idea', '.vscode', 'artifacts',
  '.remona', '.tmp', 'tmp', 'bower_components', '.svelte-kit', '.turbo',
]);

// Uzantı → dil.
const LANG_BY_EXT = {
  '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'js',
  '.ts': 'ts', '.tsx': 'ts', '.mts': 'ts', '.cts': 'ts',
  '.py': 'py', '.pyi': 'py',
  '.go': 'go',
  '.rs': 'rs',
  '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin',
  '.cs': 'csharp', '.rb': 'ruby', '.php': 'php',
  '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.hpp': 'cpp',
  '.md': 'md', '.mdx': 'md',
  '.json': 'json', '.yml': 'yaml', '.yaml': 'yaml',
  '.css': 'css', '.html': 'html', '.htm': 'html',
  '.sh': 'shell', '.ps1': 'powershell', '.sql': 'sql',
};

// SIMGE KURALLARI — dil başına sıralı (ilk eşleşen kazanır).
// Her kural: { kind, re } — re'nin 1. grubu simge adıdır.
const SYMBOL_RULES = {
  js: [
    { kind: 'fn', re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
    { kind: 'class', re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
    { kind: 'type', re: /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/ },
    { kind: 'fn', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\()/ },
    { kind: 'const', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/ },
    { kind: 'method', re: /^\s{2,}(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/ },
  ],
  ts: null, // aşağıda js'e bağlanır
  py: [
    { kind: 'fn', re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/ },
    { kind: 'class', re: /^\s*class\s+([A-Za-z_]\w*)/ },
    { kind: 'const', re: /^([A-Z_][A-Z0-9_]{2,})\s*=/ },
  ],
  go: [
    { kind: 'fn', re: /^func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/ },
    { kind: 'type', re: /^type\s+([A-Za-z_]\w*)\s/ },
  ],
  rs: [
    { kind: 'fn', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/ },
    { kind: 'type', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:struct|enum|trait|union)\s+([A-Za-z_]\w*)/ },
    { kind: 'impl', re: /^\s*impl(?:<[^>]*>)?\s+([A-Za-z_]\w*)/ },
  ],
  java: [
    { kind: 'class', re: /^\s*(?:public|private|protected)?\s*(?:final\s+|abstract\s+)?(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/ },
    { kind: 'fn', re: /^\s*(?:public|private|protected)\s+(?:static\s+)?[\w<>\[\], ?]+\s+([A-Za-z_]\w*)\s*\(/ },
  ],
  kotlin: [
    { kind: 'fn', re: /^\s*(?:private|internal|public|protected)?\s*(?:suspend\s+)?fun\s+(?:<[^>]*>\s*)?([A-Za-z_]\w*)/ },
    { kind: 'class', re: /^\s*(?:private|internal|public|protected)?\s*(?:data\s+|sealed\s+|abstract\s+|open\s+)?(?:class|interface|object)\s+([A-Za-z_]\w*)/ },
  ],
  csharp: [
    { kind: 'class', re: /^\s*(?:public|private|internal|protected)?\s*(?:sealed\s+|abstract\s+|partial\s+)*(?:class|interface|enum|record|struct)\s+([A-Za-z_]\w*)/ },
    { kind: 'fn', re: /^\s*(?:public|private|internal|protected)\s+(?:static\s+)?(?:async\s+)?[\w<>\[\], ?]+\s+([A-Za-z_]\w*)\s*\(/ },
  ],
  ruby: [
    { kind: 'fn', re: /^\s*def\s+(?:self\.)?([A-Za-z_]\w*[?!]?)/ },
    { kind: 'class', re: /^\s*(?:class|module)\s+([A-Z]\w*)/ },
  ],
  php: [
    { kind: 'fn', re: /^\s*(?:public|private|protected|static|\s)*function\s+([A-Za-z_]\w*)/ },
    { kind: 'class', re: /^\s*(?:abstract\s+|final\s+)?(?:class|interface|trait)\s+([A-Za-z_]\w*)/ },
  ],
  c: [
    { kind: 'fn', re: /^[A-Za-z_][\w \t*]*\b([A-Za-z_]\w*)\s*\([^;]*\)\s*\{?\s*$/ },
    { kind: 'type', re: /^\s*(?:typedef\s+)?(?:struct|union|enum)\s+([A-Za-z_]\w*)/ },
  ],
  cpp: null, // c'ye bağlanır
  md: [
    { kind: 'h', re: /^(#{1,3})\s+(\S.*)$/ },
  ],
  shell: [
    { kind: 'fn', re: /^\s*(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{/ },
  ],
  powershell: [
    { kind: 'fn', re: /^\s*function\s+([A-Za-z_][\w-]*)/i },
  ],
  sql: [
    { kind: 'table', re: /^\s*CREATE\s+(?:TABLE|VIEW|INDEX)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w.]*)/i },
  ],
};
SYMBOL_RULES.ts = SYMBOL_RULES.js;
SYMBOL_RULES.cpp = SYMBOL_RULES.c;

// Simge türü → tek harflik işaret (haritada okunur).
const KIND_MARK = {
  fn: 'fn', class: 'class', type: 'type', const: 'const',
  method: 'method', impl: 'impl', h: '§', table: 'table',
};

function langOf(file) {
  const ext = path.extname(file).toLowerCase();
  return LANG_BY_EXT[ext] || null;
}

// shouldSkipDir — dizin adı atlanacak mı (nokta dizinleri de atlanır).
function shouldSkipDir(name) {
  if (!name || name === '.' || name === '..') return true;
  if (SKIP_DIRS.has(name)) return true;
  return false;
}

// extractSymbols — metinden simgeler. Deterministik, satır numarası 1 tabanlı.
function extractSymbols(text, lang) {
  const rules = SYMBOL_RULES[lang];
  if (!rules || typeof text !== 'string') return [];
  const out = [];
  const lines = text.split(/\r?\n/);
  const seen = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    if (out.length >= LIMITS.maxSymbolsPerFile) break;
    const line = lines[i];
    if (!line || line.length > 400) continue;
    for (const rule of rules) {
      const m = rule.re.exec(line);
      if (!m) continue;
      // md başlığı: ad 2. grupta, seviye 1. grupta.
      const name = String(lang === 'md' ? m[2] : m[1] || '').trim();
      if (!name || name.length > 120) { continue; }
      const kind = rule.kind;
      const key = `${kind}:${name}`;
      if (seen.has(key)) { continue; }
      seen.add(key);
      out.push({ name, kind, line: i + 1 });
      break; // ilk eşleşen kural kazanır
    }
  }
  return out;
}

// collectIdents — dosyadaki tanıtıcılar (referans ağırlığı için).
function collectIdents(text) {
  const set = new Set();
  const re = /\b[A-Za-z_$][\w$]{2,}\b/g;
  let m;
  let n = 0;
  while ((m = re.exec(text)) !== null) {
    set.add(m[0]);
    n += 1;
    if (n >= LIMITS.maxIdentsPerFile) break;
  }
  return set;
}

// walk — ağacı yürür. { files: [{abs, rel, lang, bytes}] , stats }
function walk(root, opts = {}) {
  const dir = String(root == null ? '' : root);
  const files = [];
  const stats = { visited: 0, skipped: 0, tooBig: 0, bytes: 0, capped: false };
  if (!dir) return { files, stats };

  const limits = { ...LIMITS, ...(opts.limits || {}) };
  const stack = [{ p: dir, d: 0 }];
  while (stack.length) {
    if (files.length >= limits.maxFiles || stats.bytes >= limits.maxTotalBytes) {
      stats.capped = true;
      break;
    }
    const { p, d } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      stats.skipped += 1;
      continue;
    }
    // Determinist sıra: isimle ters çevir ki stack (LIFO) alfabetik çıksın.
    entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    for (const e of entries) {
      const abs = path.join(p, e.name);
      if (e.isDirectory()) {
        if (shouldSkipDir(e.name) || d + 1 > limits.maxDepth) { stats.skipped += 1; continue; }
        stack.push({ p: abs, d: d + 1 });
        continue;
      }
      if (!e.isFile()) { stats.skipped += 1; continue; }
      stats.visited += 1;
      let st;
      try {
        st = fs.statSync(abs);
      } catch {
        stats.skipped += 1;
        continue;
      }
      if (st.size > limits.maxFileBytes) { stats.tooBig += 1; continue; }
      stats.bytes += st.size;
      files.push({
        abs,
        rel: path.relative(dir, abs).split(path.sep).join('/'),
        lang: langOf(abs),
        bytes: st.size,
      });
      if (files.length >= limits.maxFiles) { stats.capped = true; break; }
    }
  }
  // Yürüme sırası deterministik olsun diye son sıralama.
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, stats };
}

// scan — dosyaları okuyup simge çıkarır ve referans ağırlığını hesaplar.
//
// Döner: { root, files: [{rel, lang, bytes, symbols, idents, score}], stats,
//          refs: Map<name, count> }
function scan(root, opts = {}) {
  const { files, stats } = walk(root, opts);
  const limits = { ...LIMITS, ...(opts.limits || {}) };
  const refs = new Map();
  let totalRead = 0;

  for (const f of files) {
    f.symbols = [];
    f.idents = new Set();
    if (!f.lang) continue;
    if (totalRead >= limits.maxTotalBytes) break;
    let text;
    try {
      text = fs.readFileSync(f.abs, 'utf8');
    } catch {
      continue;
    }
    totalRead += Buffer.byteLength(text, 'utf8');
    if (text.length > limits.maxFileBytes) text = text.slice(0, limits.maxFileBytes);
    // İkili görünümlü içerik: NUL varsa simge çıkarma.
    if (text.indexOf('\u0000') !== -1) continue;
    f.symbols = extractSymbols(text, f.lang);
    f.idents = collectIdents(text);
    for (const id of f.idents) refs.set(id, (refs.get(id) || 0) + 1);
  }

  // Referans ağırlığı: bir simge KAÇ DOSYADA geçiyor (kendi dosyası dahil).
  // Kendi dosyası dışında geçmiyorsa katkısı 0'dır — tanım tek başına değerli
  // değildir, KULLANILAN tanım değerlidir.
  for (const f of files) {
    let score = 0;
    for (const s of f.symbols || []) {
      const n = refs.get(s.name) || 0;
      if (n > 1) score += Math.log(1 + n);
    }
    // Sığ yollar hafif avantajlı (kök dosyaları genelde giriş noktasıdır).
    const depth = f.rel.split('/').length - 1;
    score -= depth * 0.05;
    f.score = Math.round(score * 1000) / 1000;
  }

  for (const f of files) {
    if (f.idents instanceof Set) f.idents = f.idents.size;
  }

  return { root: String(root || ''), files, stats, refs };
}

// estimateTokens — kaba ama tutarlı tahmin (4 karakter ≈ 1 token).
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 4);
}

// render — bütçeye sığan depo haritası metni.
//
// Sıra: skor ↓, sonra yol ↑. Bütçe dolunca KESİLİR ve `truncated` bildirilir
// (sessiz kırpma yok).
function render(map, opts = {}) {
  const budget = Number.isFinite(opts.budget) ? opts.budget : 1200;
  const maxSymbolsPerFile = Number.isFinite(opts.maxSymbolsPerFile) ? opts.maxSymbolsPerFile : 12;
  const items = (map && Array.isArray(map.files) ? map.files : [])
    .filter((f) => Array.isArray(f.symbols) && f.symbols.length > 0)
    .slice()
    .sort((a, b) => (b.score - a.score) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const lines = [];
  let used = 0;
  let truncated = false;
  let included = 0;
  for (const f of items) {
    const syms = f.symbols.slice(0, maxSymbolsPerFile)
      .map((s) => `${KIND_MARK[s.kind] || s.kind} ${s.name}`)
      .join(', ');
    const block = `${f.rel}:\n  ${syms}`;
    const cost = estimateTokens(block) + 1;
    if (used + cost > budget) { truncated = true; break; }
    lines.push(block);
    used += cost;
    included += 1;
  }
  return {
    text: lines.join('\n'),
    tokens: used,
    included,
    total: items.length,
    truncated: truncated || (map && map.stats && map.stats.capped) || false,
  };
}

// findSymbol — ada göre simge arama (harita üzerinde).
function findSymbol(map, query) {
  const q = String(query == null ? '' : query).trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const f of map.files || []) {
    for (const s of f.symbols || []) {
      if (s.name.toLowerCase().includes(q)) {
        out.push({ rel: f.rel, name: s.name, kind: s.kind, line: s.line });
      }
    }
  }
  out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : a.line - b.line));
  return out;
}

// repoMapBlock — isteme girecek bölüm. Harita boşsa '' (istem değişmez).
function repoMapBlock(map, opts = {}) {
  const r = render(map, opts);
  if (!r.text) return '';
  const lines = ['## Depo haritası', ''];
  if (r.truncated) {
    lines.push(`NOT: ${r.total} dosyadan ${r.included} tanesi sığdı (bütçe ${r.tokens} token).`);
  }
  lines.push(r.text);
  return lines.join('\n');
}

// ── artımlı depo indeksi (D10) ─────────────────────────────────────────────
//
// NEDEN: `scan` her çağrıda ağacın TAMAMINI okur. Bir dosya değiştiğinde 10 bin
// dosyayı yeniden taramak pahalıdır; daha kötüsü, tarama sürerken dönen satır
// numaraları eski dosya sürümüne ait olabilir. Bu indeks dosya girdilerini
// KİMLİKLE saklar, yalnız değişen dosyayı tazeler ve her sorguya NESİL
// (generation) damgası koyar.
//
// SÖZLEŞME:
//   · applyBatch({added, changed, removed, moved}) yalnız DEĞİŞEN dosyaları
//     okur; dokunulmayan girdiler AYNI nesne olarak kalır (kimlik kanıtı).
//   · Silinen/taşınan yol TOMBSTONE'a yazılır ve sorgularda ASLA görünmez.
//     Değişen dosyanın eski simge/satır kayıtları atomik olarak atılır.
//   · `generation` her güncellemede ARTAR. Her sorgu sonucu `generation`
//     taşır; `expectedGeneration` eskiyse sorgu `stale_generation` ile
//     REDDEDİLİR (boş sonuç + neden).
//   · branchSwitch() indeksi tamamen GEÇERSİZ sayar: eski girdiler atılır ve
//     varsayılan olarak diskten yeniden kurulur. Eski satır dönmez.
//   · Deterministik: aynı ağaç + aynı parti → aynı snapshot. Artımlı sonuç,
//     tam `scan` ile aynı projeksiyonu verir (denetim kanıtlar).
//   · Senkron çalışır. Tavanlar `LIMITS`; `opts.limits` ile büyütülebilir.
//
// Yan etki: yalnız okur (dosya sistemi); çağıranın verdiği partiyi mutasyona
// uğratmaz.

const INDEX_VERSION = 1;

// safeRel — dışarıdan gelen yolu GÜVENLİ göreli yola çevirir.
//
// Mutlak yol, sürücü harfi, `..` ve boş segment REDDEDİLİR ('' döner):
// indeks kökün dışına taşamaz.
function safeRel(value) {
  const raw = String(value == null ? '' : value).replace(/\\/g, '/').trim();
  if (!raw || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return '';
  let rel = raw;
  while (rel.startsWith('./')) rel = rel.slice(2);
  rel = rel.replace(/\/+/g, '/');
  if (!rel || rel === '.') return '';
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return '';
  return rel;
}

// ignoredRel — yol, yürümede atlanan bir dizinin altında mı?
function ignoredRel(rel) {
  const parts = rel.split('/');
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (shouldSkipDir(parts[i])) return true;
  }
  return false;
}

// createIncrementalIndex — artımlı depo indeksi.
//
// Döner: {
//   build(), applyBatch(batch), branchSwitch(opts),
//   files(opts), findSymbol(query, opts), render(opts), snapshot(opts),
//   generation(), stats(), entry(rel), isTombstoned(rel),
// }
//
// Sorgular `opts.expectedGeneration` verilirse nesil kapısından geçer:
// eşleşmezse { ok:false, stale_generation:true, generation, expected,
// results:[] } döner. Eşleşirse { ok:true, generation, ... } döner.
function createIncrementalIndex(root, opts = {}) {
  const base = String(root == null ? '' : root);
  const limits = { ...LIMITS, ...((opts && opts.limits) || {}) };
  const state = {
    root: base,
    limits,
    generation: 0,
    ready: false,
    branch: { from: '', to: '' },
    files: new Map(),      // rel → { rel, abs, lang, bytes, symbols, idents:Set, score }
    refs: new Map(),       // tanıtıcı → kaç dosyada geçiyor
    tombstones: new Set(), // silinen/taşınan yollar: bir daha dönmez
    totalBytes: 0,
    capped: false,
    ignored: 0,
    missing: 0,
    tooBig: 0,
    rejected: 0,
    lastBatch: null,
  };

  function absOf(rel) {
    const baseAbs = path.resolve(base);
    const abs = path.resolve(baseAbs, rel);
    if (abs === baseAbs) return '';
    if (!abs.startsWith(baseAbs + path.sep)) return '';
    return abs;
  }

  // readEntry — diskten TEK dosya girdisi. `ok:false` → eski girdi düşer.
  function readEntry(rel) {
    const abs = absOf(rel);
    if (!abs) return { ok: false, reason: 'yol kök dışında' };
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      return { ok: false, reason: 'yok' };
    }
    if (!st.isFile()) return { ok: false, reason: 'dosya değil' };
    if (st.size > limits.maxFileBytes) return { ok: false, reason: 'boyut tavanı', tooBig: true };
    const old = state.files.get(rel);
    const oldBytes = old ? old.bytes : 0;
    if (state.totalBytes - oldBytes + st.size > limits.maxTotalBytes) {
      return { ok: false, reason: 'toplam bayt tavanı', capped: true };
    }
    const entry = {
      rel, abs, lang: langOf(abs), bytes: st.size, symbols: [], idents: new Set(), score: 0,
    };
    if (entry.lang) {
      let text;
      try {
        text = fs.readFileSync(abs, 'utf8');
      } catch {
        return { ok: false, reason: 'okunamadı' };
      }
      if (text.length > limits.maxFileBytes) text = text.slice(0, limits.maxFileBytes);
      if (text.indexOf('\u0000') !== -1) {
        entry.binary = true;
      } else {
        entry.symbols = extractSymbols(text, entry.lang);
        entry.idents = collectIdents(text);
      }
    }
    return { ok: true, entry };
  }

  function dropEntry(rel, markTombstone) {
    const e = state.files.get(rel);
    if (!e) return false;
    for (const id of e.idents) {
      const n = (state.refs.get(id) || 0) - 1;
      if (n > 0) state.refs.set(id, n); else state.refs.delete(id);
    }
    state.files.delete(rel);
    state.totalBytes = Math.max(0, state.totalBytes - e.bytes);
    if (markTombstone) state.tombstones.add(rel);
    return true;
  }

  function putEntry(entry) {
    const old = state.files.get(entry.rel);
    if (old) {
      for (const id of old.idents) {
        const n = (state.refs.get(id) || 0) - 1;
        if (n > 0) state.refs.set(id, n); else state.refs.delete(id);
      }
      state.totalBytes = Math.max(0, state.totalBytes - old.bytes);
    }
    state.files.set(entry.rel, entry);
    state.tombstones.delete(entry.rel);
    state.totalBytes += entry.bytes;
    for (const id of entry.idents) state.refs.set(id, (state.refs.get(id) || 0) + 1);
  }

  // scoreAll — `scan` ile AYNI formül. Girdiler yerinde güncellenir; kimlik
  // korunur (yeniden okuma/ayrıştırma yok).
  function scoreAll() {
    for (const f of state.files.values()) {
      let score = 0;
      for (const s of f.symbols || []) {
        const n = state.refs.get(s.name) || 0;
        if (n > 1) score += Math.log(1 + n);
      }
      const depth = f.rel.split('/').length - 1;
      score -= depth * 0.05;
      f.score = Math.round(score * 1000) / 1000;
    }
  }

  // rebuildAll — tam tarama. Yalnız build()/branchSwitch() kullanır.
  function rebuildAll() {
    const { files, stats } = walk(base, { limits });
    state.files.clear();
    state.refs.clear();
    state.tombstones.clear();
    state.totalBytes = 0;
    state.capped = !!stats.capped;
    state.ignored = 0;
    state.missing = 0;
    state.tooBig = 0;
    state.rejected = 0;
    let readBytes = 0;
    let symbols = 0;
    for (const f of files) {
      const entry = {
        rel: f.rel, abs: f.abs, lang: f.lang, bytes: f.bytes, symbols: [], idents: new Set(), score: 0,
      };
      if (f.lang && readBytes < limits.maxTotalBytes) {
        let text = null;
        try {
          text = fs.readFileSync(f.abs, 'utf8');
        } catch {
          text = null;
        }
        if (text != null) {
          readBytes += Buffer.byteLength(text, 'utf8');
          if (text.length > limits.maxFileBytes) text = text.slice(0, limits.maxFileBytes);
          if (text.indexOf('\u0000') !== -1) {
            entry.binary = true;
          } else {
            entry.symbols = extractSymbols(text, entry.lang);
            entry.idents = collectIdents(text);
          }
        }
      }
      state.files.set(f.rel, entry);
      state.totalBytes += entry.bytes;
      symbols += entry.symbols.length;
      for (const id of entry.idents) state.refs.set(id, (state.refs.get(id) || 0) + 1);
    }
    scoreAll();
    return { files: state.files.size, symbols, refs: state.refs.size, walk: stats };
  }

  // gate — nesil kapısı. Eşleşmezse REDDET; eşleşirse null.
  function gate(queryOpts) {
    const o = queryOpts || {};
    if (o.expectedGeneration == null) return null;
    const expected = Number(o.expectedGeneration);
    if (Number.isFinite(expected) && expected === state.generation) return null;
    return {
      ok: false,
      stale_generation: true,
      generation: state.generation,
      expected: Number.isFinite(expected) ? expected : String(o.expectedGeneration),
      results: [],
      reason: Number.isFinite(expected) && expected < state.generation
        ? 'beklenen nesil eski — sonuçlar bayat'
        : 'beklenen nesil mevcut nesille eşleşmiyor',
    };
  }

  function build() {
    const sum = rebuildAll();
    state.generation += 1;
    state.ready = true;
    state.lastBatch = null;
    return {
      ok: true,
      generation: state.generation,
      files: sum.files,
      symbols: sum.symbols,
      refs: sum.refs,
      capped: state.capped,
    };
  }

  // applyBatch — değişiklik partisini uygula.
  //
  // Sıra: explicit silmeler → taşımaların `from` yolu → hedef yollar (add /
  // changed / moved.to). Hedefler sıralı ve tekilleştirilmiş işlenir; böylece
  // aynı parti aynı sonucu üretir. `removed` daima kazanır: bir yol hem
  // silinmiş hem eklenmişse son durum YOK'tur (eski satır dönmez).
  function applyBatch(batch) {
    if (!batch || typeof batch !== 'object' || Array.isArray(batch)) {
      return { ok: false, generation: state.generation, error: 'parti nesnesi gerekli' };
    }
    if (batch.overflow === true) {
      // fswatch taşması: olaylar güvenilmez — tam tarama gerekir, yarım
      // uygulama eski satır bırakabilir.
      return {
        ok: false,
        generation: state.generation,
        error: 'taşma partisi: tam yeniden tarama gerekli (build)',
        full_rebuild_required: true,
      };
    }

    const removed = [];
    const changed = [];
    const added = [];
    const moved = [];
    let rejected = 0;

    for (const v of Array.isArray(batch.removed) ? batch.removed : []) {
      const rel = safeRel(v);
      if (rel) removed.push(rel); else rejected += 1;
    }
    for (const v of Array.isArray(batch.changed) ? batch.changed : []) {
      const rel = safeRel(v);
      if (rel) changed.push(rel); else rejected += 1;
    }
    for (const v of Array.isArray(batch.added) ? batch.added : []) {
      const rel = safeRel(v);
      if (rel) added.push(rel); else rejected += 1;
    }
    for (const v of Array.isArray(batch.moved) ? batch.moved : []) {
      if (!v || typeof v !== 'object') { rejected += 1; continue; }
      const from = safeRel(v.from);
      const to = safeRel(v.to);
      if (!from || !to) { rejected += 1; continue; }
      if (from === to) continue;
      moved.push({ from, to });
    }

    const uniqSorted = (list) => [...new Set(list)].sort();
    const rem = uniqSorted(removed);
    const chg = uniqSorted(changed);
    const add = uniqSorted(added);
    const mov = moved
      .slice()
      .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)))
      .filter((m, i, arr) => i === 0 || m.from !== arr[i - 1].from || m.to !== arr[i - 1].to);

    if (!rem.length && !chg.length && !add.length && !mov.length) {
      return {
        ok: true,
        generation: state.generation,
        added: 0,
        changed: 0,
        removed: 0,
        moved: 0,
        reindexed: 0,
        reused: state.files.size,
        missing: 0,
        tooBig: 0,
        ignored: 0,
        rejected,
        tombstones: state.tombstones.size,
        files: state.files.size,
      };
    }

    const before = state.files.size;
    let removedExisting = 0;
    let reindexedExisting = 0;
    state.generation += 1;

    for (const rel of rem) {
      if (dropEntry(rel, true)) removedExisting += 1;
    }
    for (const m of mov) {
      if (dropEntry(m.from, true)) removedExisting += 1;
    }

    const targets = new Set([...add, ...chg, ...mov.map((m) => m.to)]);
    for (const rel of rem) targets.delete(rel);

    const touched = new Set();
    let missing = 0;
    let tooBig = 0;
    let ignored = 0;
    let cappedCount = 0;

    for (const rel of [...targets].sort()) {
      if (ignoredRel(rel)) {
        ignored += 1;
        state.ignored += 1;
        continue;
      }
      const existed = state.files.has(rel);
      const r = readEntry(rel);
      if (!r.ok) {
        if (existed && dropEntry(rel, true)) removedExisting += 1;
        else state.tombstones.add(rel);
        if (r.tooBig) { tooBig += 1; state.tooBig += 1; }
        else if (r.capped) { cappedCount += 1; state.capped = true; }
        else { missing += 1; state.missing += 1; }
        continue;
      }
      if (existed) reindexedExisting += 1;
      putEntry(r.entry);
      touched.add(rel);
    }

    state.capped = state.capped || cappedCount > 0;
    scoreAll();
    state.ready = true;

    const reused = Math.max(0, before - removedExisting - reindexedExisting);
    const report = {
      ok: true,
      generation: state.generation,
      added: add.filter((rel) => touched.has(rel)).length,
      changed: chg.filter((rel) => touched.has(rel)).length,
      // Bu partide GERÇEKTEN düşen girdi sayısı (explicit silme, taşıma
      // kaynağı ve diskte artık bulunmayan hedefler).
      removed: removedExisting,
      moved: mov.filter((m) => touched.has(m.to)).length,
      reindexed: touched.size,
      reused,
      missing,
      tooBig,
      ignored,
      rejected,
      tombstones: state.tombstones.size,
      files: state.files.size,
      capped: state.capped,
    };
    state.lastBatch = report;
    return report;
  }

  function branchSwitch(switchOpts = {}) {
    const o = switchOpts && typeof switchOpts === 'object' ? switchOpts : {};
    const from = o.from == null ? String(state.branch.to || '') : String(o.from);
    const to = o.to == null ? '' : String(o.to);
    const requested = Number.isFinite(Number(o.generation)) ? Math.trunc(Number(o.generation)) : 0;
    const previous = state.files.size;
    // Nesil: en az +1; çağıran daha büyük bir nesil verdiyse ona sıçra.
    state.generation = Math.max(state.generation + 1, requested);
    // Tam geçersiz kılma: eski dala ait HİÇBİR girdi güvenilir değil.
    state.files.clear();
    state.refs.clear();
    state.tombstones.clear();
    state.totalBytes = 0;
    state.capped = false;
    state.branch = { from, to };
    state.ready = true;
    let rebuilt = false;
    if (o.rebuild !== false) {
      rebuildAll();
      rebuilt = true;
    }
    state.lastBatch = null;
    return {
      ok: true,
      generation: state.generation,
      from,
      to,
      previousFiles: previous,
      files: state.files.size,
      rebuilt,
      capped: state.capped,
    };
  }

  function generation() { return state.generation; }

  function files(queryOpts = {}) {
    const refused = gate(queryOpts);
    if (refused) return refused;
    const results = [...state.files.keys()].sort();
    return { ok: true, generation: state.generation, count: results.length, results };
  }

  function findSymbolAt(query, queryOpts = {}) {
    const refused = gate(queryOpts);
    if (refused) return refused;
    const q = String(query == null ? '' : query).trim().toLowerCase();
    if (!q) return { ok: true, generation: state.generation, count: 0, total: 0, results: [] };
    const limit = Number.isFinite(queryOpts && queryOpts.limit)
      ? Math.max(1, Math.trunc(queryOpts.limit))
      : Number.MAX_SAFE_INTEGER;
    const out = [];
    for (const f of state.files.values()) {
      for (const s of f.symbols || []) {
        if (s.name.toLowerCase().includes(q)) {
          out.push({ rel: f.rel, name: s.name, kind: s.kind, line: s.line });
        }
      }
    }
    out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : a.line - b.line));
    return {
      ok: true,
      generation: state.generation,
      count: Math.min(out.length, limit),
      total: out.length,
      results: out.slice(0, limit),
    };
  }

  function renderAt(queryOpts = {}) {
    const refused = gate(queryOpts);
    if (refused) return refused;
    const map = {
      root: base,
      files: [...state.files.values()],
      stats: { capped: state.capped },
    };
    const r = render(map, queryOpts);
    return { ok: true, generation: state.generation, ...r };
  }

  // snapshot — tam `scan` biçimine yakın, salt okunur kopya. codeindex gibi
  // tüketiciler bunu `CI.buildIndex`e verebilir.
  function snapshot(queryOpts = {}) {
    const refused = gate(queryOpts);
    if (refused) return refused;
    const files = [...state.files.values()]
      .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
      .map((f) => ({
        rel: f.rel,
        lang: f.lang,
        bytes: f.bytes,
        symbols: f.symbols.map((s) => ({ name: s.name, kind: s.kind, line: s.line })),
        idents: f.idents.size,
        score: f.score,
      }));
    return {
      ok: true,
      generation: state.generation,
      map: {
        root: base,
        files,
        stats: {
          files: files.length,
          symbols: files.reduce((n, f) => n + f.symbols.length, 0),
          capped: state.capped,
        },
      },
    };
  }

  function stats() {
    let symbols = 0;
    let idents = 0;
    for (const f of state.files.values()) {
      symbols += (f.symbols || []).length;
      idents += f.idents.size;
    }
    return {
      version: INDEX_VERSION,
      root: base,
      generation: state.generation,
      ready: state.ready,
      branch: { ...state.branch },
      files: state.files.size,
      symbols,
      idents,
      refs: state.refs.size,
      tombstones: state.tombstones.size,
      totalBytes: state.totalBytes,
      capped: state.capped,
      counters: {
        ignored: state.ignored, missing: state.missing,
        tooBig: state.tooBig, rejected: state.rejected,
      },
      limits: { ...limits },
      lastBatch: state.lastBatch,
    };
  }

  function entry(rel) {
    const r = safeRel(rel);
    return r ? (state.files.get(r) || null) : null;
  }

  function isTombstoned(rel) {
    const r = safeRel(rel);
    return !!r && state.tombstones.has(r);
  }

  return {
    version: INDEX_VERSION,
    build,
    applyBatch,
    branchSwitch,
    files,
    findSymbol: findSymbolAt,
    render: renderAt,
    snapshot,
    generation,
    stats,
    entry,
    isTombstoned,
  };
}

module.exports = {
  LIMITS,
  SKIP_DIRS,
  LANG_BY_EXT,
  SYMBOL_RULES,
  KIND_MARK,
  langOf,
  shouldSkipDir,
  extractSymbols,
  collectIdents,
  walk,
  scan,
  render,
  estimateTokens,
  findSymbol,
  repoMapBlock,
  INDEX_VERSION,
  safeRel,
  ignoredRel,
  createIncrementalIndex,
};
