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
};
