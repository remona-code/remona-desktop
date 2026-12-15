// reMona — sembol → test/tüketici bağları (D11).
//
// NEDEN: depo haritası "hangi dosyada hangi simge var" der; kullanıcı ise
// "bu simgeyi hangi test doğruluyor, hangi dosya tüketiyor" diye sorar. D10
// artımlı indeksi (repo-map.createIncrementalIndex) sembol + satır verir ama
// BAĞ vermez: import/require kenarları, tanıtıcı başvuruları, test dosyası
// kuralları ve ad eşleşmesi ayrı hesaplanmalıdır.
//
// SÖZLEŞME:
//   · Bağımlılık yok: yalnız Node çekirdeği (fs, path). İndeks DIŞARIDAN
//     enjekte edilir; D10 indeksi, `snapshot()` çıktısı veya
//     `{files:[{rel,text,symbols}]}` düz nesnesi kabul edilir.
//   · Her öneri `file` + 1 tabanlı `line` taşır. Satır, simgenin dosyada ilk
//     gerçek başvurusudur (import satırı değilse ilk kullanım); kullanım
//     bulunamazsa import satırına, o da yoksa 1'e düşer. Satırsız öneri YOK.
//   · Sıralama deterministiktir: skor ↓, test tüketici ↓, yol ↑, satır ↑.
//     Aynı ağaç + aynı nesil → birebir aynı liste.
//   · Nesil kapısı: `generation`/`expectedGeneration` eskiyse sorgu
//     `stale_generation` ile REDDEDİLİR; boş + neden döner.
//   · Bilinmeyen simge boş sonuç + neden döner; uydurma bağ üretilmez.
//   · D10 nesli değişince bağlar otomatik tazelenir (applyBatch sonrası yeni
//     import/başvuru görünür).
//
// SINIRLAR (dürüstlük): dinamik dağıtım (`obj[ad]()`), çalışma anında üretilen
// kod, çok satırlı/karmaşık import biçimleri ve paket (node_modules) yolları
// tam çözülmez; bunlar ad eşleşmesi/yol yakınlığı ile düşük skorla temsil
// edilir ya da hiç dönmez. Ayrıntı: docs/SEMBOL-TEST-BAGLARI.md.
//
// Yan etki: yalnız okur (enjekte edilen indeks + dosya sistemi).

'use strict';

const fs = require('fs');
const path = require('path');

const VERSION = 1;

// Sıralama ağırlıkları. "Doğrudan import/başvuru > aynı dizin > ad eşleşmesi >
// yol yakınlığı" plan kabulündeki sıradır. Test bonusu, testleri tüketicilerin
// önüne geçirir: asıl soru "hangi test doğruluyor"dur.
const WEIGHTS = {
  import: 100,        // doğrudan import/require
  namespace: 96,      // import * as ns / mod.simge
  reexport1: 92,      // bir ara dosyadan yeniden dışa aktarım
  reexport2: 86,      // iki ara dosya
  reexport3: 80,      // üç ara dosya
  reference: 70,      // tanıtıcı başvurusu (import kenarı yok)
  name: 40,           // yalnız ad/yol eşleşmesi
  testBonus: 10,      // test dosyası
  sameDirBonus: 6,    // tanımla aynı dizin
  proximityMax: 5,    // ortak ata yakınlığı (0..5)
  maxReexportHops: 4,
  maxFiles: 20000,
  maxResults: 100,
};

// Test dosyası kuralları: klasör + dosya adı + Python/Go gelenekleri.
const TEST_DIR_RE = /(^|\/)(__tests__|__test__|tests?|specs?)\//i;
const TEST_NAME_RE = /(?:^|[./_-])(?:test|spec)\.[^/]+$/i;
const PY_TEST_RE = /(^|\/)(test_[^/]+\.py|[^/]+_test\.py)$/i;
const GO_TEST_RE = /_test\.go$/i;

const JS_EXTS = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'];
const PY_EXTS = ['.py', '.pyi'];
const INDEX_EXTS = ['index.js', 'index.ts', 'index.jsx', 'index.tsx', 'index.mjs', 'index.cjs', '__init__.py'];

// Yol parçalarında anlam taşımayan adlar (ad eşleşmesinde gürültü olmasın).
const PATH_STOP = new Set([
  'index', 'test', 'tests', 'spec', 'specs', 'src', 'lib', 'app', 'main',
  'generated', 'barrel', 'util', 'utils', 'helper', 'helpers', 'module',
]);

function isTestPath(rel) {
  const p = String(rel == null ? '' : rel).replace(/\\/g, '/');
  if (!p) return false;
  return TEST_DIR_RE.test(p) || TEST_NAME_RE.test(p) || PY_TEST_RE.test(p) || GO_TEST_RE.test(p);
}

// splitName — camelCase/snake_case/kebab-case adı küçük parçalara böler.
function splitName(value) {
  return String(value == null ? '' : value)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function normalizeRel(value) {
  let rel = String(value == null ? '' : value).replace(/\\/g, '/').trim();
  while (rel.startsWith('./')) rel = rel.slice(2);
  rel = rel.replace(/\/+/g, '/');
  return rel;
}

function dirOf(rel) {
  const d = path.posix.dirname(normalizeRel(rel));
  return d === '.' ? '' : d;
}

function isCommentLine(trimmed) {
  return !trimmed || trimmed.startsWith('//') || trimmed.startsWith('#')
    || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('--');
}

function unbalanced(text) {
  let braces = 0;
  let parens = 0;
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') braces += 1;
    else if (ch === '}') braces -= 1;
    else if (ch === '(') parens += 1;
    else if (ch === ')') parens -= 1;
  }
  return braces > 0 || parens > 0;
}

// ── import / export ayrıştırma ─────────────────────────────────────────────
//
// Tek satırlık ifadeler birincil hedeftir; `{`/`(` kapanmamışsa sonraki
// satırlar başlangıç satırı korunarak birleştirilir. Ayrıştırma "en iyi çaba"
// düzeyindedir: tanınmayan biçim sessizce atlanır, sahte kenar üretilmez.

function parseNameList(inner, opts = {}) {
  const out = [];
  const allowColon = opts.allowColon === true;
  for (const raw of String(inner || '').split(',')) {
    let item = raw.trim();
    if (!item) continue;
    item = item.replace(/^type\s+/, '');
    // `a as b` import/export; CommonJS nesne/destructuring için `a: b`.
    const re = allowColon
      ? /^([A-Za-z_$][\w$]*)(?:(?:\s+as\s+|\s*:\s*)([A-Za-z_$][\w$]*))?$/
      : /^([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/;
    const m = re.exec(item);
    if (!m) continue;
    out.push({ imported: m[1], local: m[2] || m[1] });
  }
  return out;
}

function parseJsImportClause(clause) {
  const out = { names: [], namespace: '', defaultLocal: '', sideEffect: false };
  let rest = String(clause || '').trim().replace(/^type\s+/, '');
  if (!rest) { out.sideEffect = true; return out; }
  const ns = /^\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(rest);
  if (ns) {
    out.namespace = ns[1];
    return out;
  }
  const braces = /\{([^}]*)\}/.exec(rest);
  if (braces) {
    out.names = parseNameList(braces[1]);
    rest = rest.replace(braces[0], '').replace(/,\s*$/, '').trim();
  }
  rest = rest.replace(/^,\s*/, '').trim();
  if (rest && /^[A-Za-z_$][\w$]*$/.test(rest)) out.defaultLocal = rest;
  return out;
}

function parseJsExportClause(clause) {
  const out = { named: [], star: false, namespace: '' };
  let rest = String(clause || '').trim();
  const ns = /^\*\s+as\s+([A-Za-z_$][\w$]*)/.exec(rest);
  if (ns) {
    out.namespace = ns[1];
    return out;
  }
  if (/^\*$/.test(rest)) { out.star = true; return out; }
  const braces = /\{([^}]*)\}/.exec(rest);
  if (braces) out.named = parseNameList(braces[1]);
  return out;
}

function parseRequireClause(trimmed) {
  const destructure = /^(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/.exec(trimmed);
  if (destructure) {
    return { module: destructure[2], names: parseNameList(destructure[1], { allowColon: true }), namespace: '' };
  }
  const whole = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/.exec(trimmed);
  if (whole) return { module: whole[2], names: [], namespace: whole[1] };
  const member = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)\s*\.\s*([A-Za-z_$][\w$]*)/.exec(trimmed);
  if (member) {
    return { module: member[2], names: [{ imported: member[3], local: member[1] }], namespace: '' };
  }
  return null;
}

function parseJsModule(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  const imports = [];
  const reexports = [];
  const exportsMap = new Map(); // dışa ad → yerel ad
  const skipLines = new Set();
  let defaultName = '';

  const addImport = (module, line, clause) => {
    if (!module) return;
    imports.push({ module, line, names: clause.names || [], namespace: clause.namespace || '', defaultLocal: clause.defaultLocal || '' });
  };
  const addReexport = (module, line, clause) => {
    if (!module) return;
    if (clause.star) reexports.push({ module, line, star: true, exported: '', imported: '' });
    for (const n of clause.named || []) {
      reexports.push({ module, line, star: false, exported: n.local, imported: n.imported });
    }
  };

  let pending = null;
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (pending) {
      pending.text += ` ${trimmed}`;
      pending.end = i + 1;
      if (!unbalanced(pending.text)) {
        for (let k = pending.start; k <= pending.end; k += 1) skipLines.add(k);
        pending.apply(pending.text);
        pending = null;
      }
      continue;
    }
    if (isCommentLine(trimmed)) continue;
    if ((/^import\b/.test(trimmed) || /^export\b[^;]*\bfrom\b/.test(trimmed)
      || /^(const|let|var)\s+[^=]*=\s*require\s*\(/.test(trimmed)) && unbalanced(trimmed)) {
      const start = i + 1;
      pending = {
        text: trimmed,
        start,
        end: start,
        apply: (joined) => {
          let m;
          if ((m = /^import\s+(.+?)\s+from\s+['"]([^'"]+)['"]/.exec(joined))) {
            addImport(m[2], start, parseJsImportClause(m[1]));
          } else if ((m = /^export\s+(.+?)\s+from\s+['"]([^'"]+)['"]/.exec(joined))) {
            addReexport(m[2], start, parseJsExportClause(m[1]));
          } else {
            const req = parseRequireClause(joined);
            if (req) addImport(req.module, start, { names: req.names, namespace: req.namespace, defaultLocal: '' });
          }
        },
      };
      continue;
    }

    let m;
    if ((m = /^import\s+(.+?)\s+from\s+['"]([^'"]+)['"]/.exec(trimmed))) {
      skipLines.add(i + 1);
      addImport(m[2], i + 1, parseJsImportClause(m[1]));
      continue;
    }
    if ((m = /^import\s+['"]([^'"]+)['"]/.exec(trimmed))) {
      skipLines.add(i + 1);
      addImport(m[1], i + 1, { sideEffect: true });
      continue;
    }
    if ((m = /^export\s+(.+?)\s+from\s+['"]([^'"]+)['"]/.exec(trimmed))) {
      skipLines.add(i + 1);
      addReexport(m[2], i + 1, parseJsExportClause(m[1]));
      continue;
    }
    if ((m = /^export\s+default\s+(?:async\s+)?(?:function\s*\*?\s*|class\s+)([A-Za-z_$][\w$]*)/.exec(trimmed))) {
      skipLines.add(i + 1);
      defaultName = m[1];
      continue;
    }
    if ((m = /^export\s+default\s+([A-Za-z_$][\w$]*)\s*;?$/.exec(trimmed))) {
      skipLines.add(i + 1);
      defaultName = m[1];
      continue;
    }
    if ((m = /^export\s*\{([^}]*)\}\s*;?\s*$/.exec(trimmed))) {
      skipLines.add(i + 1);
      for (const n of parseNameList(m[1])) exportsMap.set(n.local, n.imported);
      continue;
    }
    if ((m = /^module\.exports\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/.exec(trimmed))) {
      skipLines.add(i + 1);
      reexports.push({ module: m[1], line: i + 1, star: true, exported: '', imported: '' });
      continue;
    }
    if ((m = /^module\.exports\s*=\s*\{([^}]*)/.exec(trimmed))) {
      skipLines.add(i + 1);
      for (const n of parseNameList(m[1], { allowColon: true })) exportsMap.set(n.local, n.imported);
      continue;
    }
    if ((m = /^exports\.([A-Za-z_$][\w$]*)\s*=/.exec(trimmed))) {
      skipLines.add(i + 1);
      exportsMap.set(m[1], m[1]);
      continue;
    }
    const req = parseRequireClause(trimmed);
    if (req) {
      skipLines.add(i + 1);
      addImport(req.module, i + 1, { names: req.names, namespace: req.namespace, defaultLocal: '' });
    }
  }

  // `export { a, b as c };` yerel eşlemesi: exported c ← local b.
  return { imports, reexports, exportsMap, defaultName, skipLines, lines };
}

function parsePythonModule(text) {
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  const imports = [];
  const reexports = [];
  const exportsMap = new Map();
  const skipLines = new Set();
  let defaultName = '';

  let pending = null;
  const applyFrom = (module, line, listText) => {
    const names = [];
    for (const raw of String(listText || '').split(',')) {
      const item = raw.trim().replace(/[()]/g, '');
      if (!item || item === '*') continue;
      const m = /^([A-Za-z_]\w*)(?:\s+as\s+([A-Za-z_]\w*))?$/.exec(item);
      if (!m) continue;
      const imported = m[1];
      const local = m[2] || imported;
      names.push({ imported, local });
      // Python'da `from mod import ad` adı paket üyesi yapar: hem import hem
      // yeniden dışa aktarım sayılır (paket __init__ zincirleri için).
      reexports.push({ module, line, star: false, exported: local, imported });
    }
    imports.push({ module, line, names, namespace: '', defaultLocal: '', python: true });
  };
  const applyImport = (module, line, alias) => {
    const local = alias || module.split('.').pop();
    imports.push({ module, line, names: [], namespace: local, defaultLocal: '', python: true });
  };

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (pending) {
      pending.text += ` ${trimmed}`;
      pending.end = i + 1;
      if (!unbalanced(pending.text)) {
        for (let k = pending.start; k <= pending.end; k += 1) skipLines.add(k);
        pending.apply(pending.text);
        pending = null;
      }
      continue;
    }
    if (isCommentLine(trimmed)) continue;
    let m;
    if ((m = /^from\s+([.\w]+)\s+import\s+(.+)$/.exec(trimmed))) {
      if (unbalanced(trimmed)) {
        const start = i + 1;
        pending = {
          text: trimmed, start, end: start,
          apply: (joined) => {
            const mm = /^from\s+([.\w]+)\s+import\s+(.+)$/.exec(joined);
            if (mm) applyFrom(mm[1], start, mm[2]);
          },
        };
        continue;
      }
      skipLines.add(i + 1);
      applyFrom(m[1], i + 1, m[2]);
      continue;
    }
    if ((m = /^import\s+([.\w]+)(?:\s+as\s+([A-Za-z_]\w*))?\s*$/.exec(trimmed))) {
      skipLines.add(i + 1);
      applyImport(m[1], i + 1, m[2] || '');
      continue;
    }
  }
  return { imports, reexports, exportsMap, defaultName, skipLines, lines };
}

function parseModule(text, lang) {
  const l = String(lang == null ? '' : lang).toLowerCase();
  if (l === 'py') return parsePythonModule(text);
  if (l === 'js' || l === 'ts' || l === 'jsx' || l === 'tsx') return parseJsModule(text);
  return {
    imports: [], reexports: [], exportsMap: new Map(), defaultName: '',
    skipLines: new Set(), lines: String(text == null ? '' : text).split(/\r?\n/),
  };
}

// ── yol çözümleme ──────────────────────────────────────────────────────────

function tryVariants(base, fileSet, exts) {
  const clean = normalizeRel(base);
  if (!clean || clean.startsWith('../') || clean.startsWith('/')) return null;
  if (fileSet.has(clean)) return clean;
  for (const ext of exts) {
    const cand = clean + ext;
    if (fileSet.has(cand)) return cand;
  }
  for (const idx of INDEX_EXTS) {
    const cand = `${clean}/${idx}`;
    if (fileSet.has(cand)) return cand;
  }
  // Uzantı zaten varsa bir de uzantısız gövdeyi dene (TS derlenmiş JS).
  const stripped = clean.replace(/\.(?:js|jsx|ts|tsx|mjs|cjs|mts|cts|py|pyi)$/i, '');
  if (stripped && stripped !== clean) {
    for (const ext of exts) {
      const cand = stripped + ext;
      if (fileSet.has(cand)) return cand;
    }
  }
  return null;
}

function resolveRelative(importerRel, spec, fileSet, exts) {
  const baseDir = dirOf(importerRel);
  const raw = String(spec || '').replace(/\\/g, '/');
  let target;
  if (raw.startsWith('@/')) target = `src/${raw.slice(2)}`;
  else if (raw.startsWith('~/')) target = raw.slice(2);
  else if (raw.startsWith('.')) target = path.posix.normalize(path.posix.join(baseDir, raw));
  else return null;
  return tryVariants(target, fileSet, exts);
}

function resolveRootOrPackage(importerRel, spec, fileSet, exts) {
  const raw = String(spec || '').replace(/\\/g, '/');
  const direct = tryVariants(raw, fileSet, exts);
  if (direct) return direct;
  return null;
}

function resolvePython(importerRel, spec, fileSet) {
  const raw = String(spec || '').trim();
  if (!raw) return null;
  const baseDir = dirOf(importerRel);
  const tryPy = (base) => tryVariants(base, fileSet, PY_EXTS);

  if (raw.startsWith('.')) {
    let dots = 0;
    while (raw[dots] === '.') dots += 1;
    const rest = raw.slice(dots).replace(/\./g, '/');
    let dir = baseDir;
    for (let i = 1; i < dots; i += 1) dir = path.posix.dirname(dir);
    const base = rest ? path.posix.join(dir, rest) : dir;
    return tryPy(normalizeRel(base));
  }

  const mod = raw.replace(/\./g, '/');
  // Aday kökler: depo kökü, dosyanın dizini ve üstleri (paket kökü).
  const roots = [mod];
  let dir = baseDir;
  const ancestors = [];
  for (;;) {
    ancestors.push(dir);
    if (!dir || dir === '.' || dir === '/') break;
    dir = path.posix.dirname(dir);
  }
  for (const a of ancestors) {
    if (!a || a === '.') continue;
    roots.push(path.posix.join(a, mod));
  }
  for (const base of roots) {
    const hit = tryPy(base);
    if (hit) return hit;
  }
  return null;
}

function resolveSpecifier(importerRel, spec, fileSet, lang) {
  const l = String(lang == null ? '' : lang).toLowerCase();
  if (l === 'py') return resolvePython(importerRel, spec, fileSet);
  if (l === 'js' || l === 'ts' || l === 'jsx' || l === 'tsx') {
    return resolveRelative(importerRel, spec, fileSet, JS_EXTS)
      || resolveRootOrPackage(importerRel, spec, fileSet, JS_EXTS);
  }
  return null;
}

// ── kaynak bağdaştırma (D10 indeksi / snapshot / düz nesne) ────────────────

function makeAdapter(source, opts) {
  const o = opts || {};
  const readOverride = typeof o.readFile === 'function' ? o.readFile : null;

  // Nesil değişince içerik de değişebilir: okuma önbelleği YOK; her kurulum
  // dosyayı bir kez okur, sonra metin atılır.
  const readFrom = (rel, entry) => {
    let text = '';
    try {
      if (readOverride) {
        const got = readOverride(rel, entry || null);
        text = got == null ? '' : String(got);
      } else if (entry && typeof entry.text === 'string') {
        text = entry.text;
      } else {
        let abs = entry && entry.abs ? entry.abs : '';
        if (!abs && o.root) abs = path.join(String(o.root), rel);
        if (abs) text = fs.readFileSync(abs, 'utf8');
      }
    } catch {
      text = '';
    }
    // İkili içerik: simge/bağ üretme.
    if (text.indexOf('\u0000') !== -1) text = '';
    return text;
  };

  // D10 artımlı indeksi: files() + entry() + generation().
  if (source && typeof source.files === 'function' && typeof source.entry === 'function') {
    return {
      kind: 'incremental',
      generation: () => {
        try {
          if (typeof source.generation === 'function') return Number(source.generation()) || 0;
          if (Number.isFinite(Number(source.generation))) return Number(source.generation);
        } catch { /* yoksay */ }
        return 0;
      },
      list: () => {
        try {
          const r = source.files();
          return r && r.ok !== false && Array.isArray(r.results) ? r.results.map(normalizeRel) : [];
        } catch {
          return [];
        }
      },
      entry: (rel) => {
        try { return source.entry(rel) || null; } catch { return null; }
      },
      read: readFrom,
    };
  }

  // snapshot() sarmalı veya { generation, map:{files} }.
  let generation = Number.isFinite(Number(o.generation)) ? Number(o.generation) : 0;
  let list = null;
  if (source && source.map && Array.isArray(source.map.files)) {
    list = source.map.files;
    if (Number.isFinite(Number(source.generation))) generation = Number(source.generation);
  } else if (source && Array.isArray(source.files)) {
    list = source.files;
    if (Number.isFinite(Number(source.generation))) generation = Number(source.generation);
  } else if (source && typeof source === 'object') {
    // Düz harita: { 'yol/a.js': 'metin' } veya { 'yol/a.js': {text, symbols} }.
    list = Object.keys(source).sort().map((rel) => {
      const v = source[rel];
      if (v && typeof v === 'object') return { rel, ...v };
      return { rel, text: v == null ? '' : String(v) };
    });
  }

  const entries = new Map();
  for (const item of list || []) {
    if (!item) continue;
    if (typeof item === 'string') {
      entries.set(normalizeRel(item), { rel: normalizeRel(item), text: '', symbols: [] });
      continue;
    }
    const rel = normalizeRel(item.rel || item.file || '');
    if (!rel) continue;
    entries.set(rel, { ...item, rel });
  }
  return {
    kind: 'snapshot',
    generation: () => generation,
    list: () => [...entries.keys()].sort(),
    entry: (rel) => entries.get(normalizeRel(rel)) || null,
    read: readFrom,
  };
}

// ── bağ indeksi ────────────────────────────────────────────────────────────

function dirDistance(a, b) {
  const pa = dirOf(a).split('/').filter(Boolean);
  const pb = dirOf(b).split('/').filter(Boolean);
  let common = 0;
  while (common < pa.length && common < pb.length && pa[common] === pb[common]) common += 1;
  return (pa.length - common) + (pb.length - common);
}

function sameDir(a, b) {
  return dirOf(a) === dirOf(b);
}

function proximityBonus(candidateRel, defRel) {
  const dist = dirDistance(candidateRel, defRel);
  return Math.max(0, WEIGHTS.proximityMax - dist);
}

function tokenSetOfPath(rel) {
  const base = path.posix.basename(normalizeRel(rel)).replace(/\.[^.]+$/, '');
  const tokens = splitName(base).filter((t) => !PATH_STOP.has(t) && t.length >= 2);
  return new Set(tokens);
}

function pathNameMatch(symbol, rel) {
  const symTokens = splitName(symbol).filter((t) => t.length >= 2);
  if (!symTokens.length) return false;
  const pathTokens = tokenSetOfPath(rel);
  if (!pathTokens.size) return false;
  if (pathTokens.has(symbol.toLowerCase())) return true;
  let hit = 0;
  for (const t of symTokens) if (pathTokens.has(t)) hit += 1;
  return hit > 0 && hit === symTokens.length;
}

function tokenLineMaps(text, skipLines) {
  const useLine = new Map();
  const attrLine = new Map();
  const lines = String(text == null ? '' : text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    if (skipLines.has(lineNo)) continue;
    const trimmed = lines[i].trim();
    if (isCommentLine(trimmed)) continue;
    const re = /\b[A-Za-z_$][\w$]{1,}\b/g;
    let m;
    while ((m = re.exec(lines[i])) !== null) {
      const tok = m[0];
      if (!useLine.has(tok)) useLine.set(tok, lineNo);
    }
    const attr = /\b([A-Za-z_$][\w$]*)\s*\.\s*([A-Za-z_$][\w$]*)\b/g;
    while ((m = attr.exec(lines[i])) !== null) {
      const key = `${m[1]}.${m[2]}`;
      if (!attrLine.has(key)) attrLine.set(key, lineNo);
    }
  }
  return { useLine, attrLine };
}

function createLinkIndex(source, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const adapter = makeAdapter(source, opts);
  const maxFiles = Number.isFinite(opts.maxFiles) ? Math.max(1, Math.trunc(opts.maxFiles)) : WEIGHTS.maxFiles;
  const state = {
    generation: -1,
    builtForGeneration: undefined,
    files: [],          // sıralı rel listesi
    fileSet: new Set(),
    metas: new Map(),   // rel → meta
    defs: new Map(),    // ad → [{rel, line, kind}]
    skipped: 0,
    builtAt: 0,
  };

  function reset(generation) {
    state.generation = generation;
    state.files = [];
    state.fileSet = new Set();
    state.metas = new Map();
    state.defs = new Map();
    state.skipped = 0;
    state.builtAt = Date.now();
  }

  function ensureBuilt() {
    const gen = adapter.generation();
    if (state.builtForGeneration === gen) return;
    build(gen);
  }

  function build(generation) {
    reset(generation);
    const listed = adapter.list();
    const all = listed.slice(0, maxFiles);
    state.skipped = Math.max(0, listed.length - all.length);
    const fileSet = new Set(all);
    const metas = [];

    for (const rel of all) {
      const entry = adapter.entry(rel);
      const rawLang = (entry && entry.lang) || langFromRel(rel);
      const symbols = entry && Array.isArray(entry.symbols) ? entry.symbols : [];
      const text = adapter.read(rel, entry);
      const parsed = parseModule(text, rawLang);
      const maps = tokenLineMaps(text, parsed.skipLines);
      const meta = {
        rel,
        lang: rawLang,
        isTest: isTestPath(rel),
        symbols: symbols.map((s) => ({ name: String(s.name || ''), kind: String(s.kind || ''), line: Number(s.line) || 1 })),
        text: !!text,
        imports: parsed.imports,
        reexports: parsed.reexports,
        exportsMap: parsed.exportsMap,
        defaultName: parsed.defaultName,
        useLine: maps.useLine,
        attrLine: maps.attrLine,
      };
      for (const imp of meta.imports) imp.resolvedRel = resolveSpecifier(rel, imp.module, fileSet, rawLang);
      for (const rex of meta.reexports) rex.resolvedRel = resolveSpecifier(rel, rex.module, fileSet, rawLang);
      metas.push(meta);
      state.metas.set(rel, meta);
    }

    for (const meta of metas) {
      for (const s of meta.symbols) {
        if (!s.name) continue;
        const list = state.defs.get(s.name) || [];
        list.push({ rel: meta.rel, line: s.line, kind: s.kind });
        state.defs.set(s.name, list);
      }
    }
    for (const list of state.defs.values()) {
      list.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : a.line - b.line));
    }
    state.files = metas.map((m) => m.rel).sort();
    state.fileSet = fileSet;
    state.builtForGeneration = generation;
  }

  // lookupExport — bir modülün `imported` adını tanıma kadar çözer.
  // Döner: { name, rel, line, hops, via } veya null.
  function lookupExport(moduleRel, imported, seen, hops) {
    if (!moduleRel || hops > WEIGHTS.maxReexportHops) return null;
    const key = `${moduleRel}\0${imported}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const meta = state.metas.get(moduleRel);
    if (!meta) return null;

    const defAt = (name, rel) => {
      const list = state.defs.get(name) || [];
      const hit = list.find((d) => d.rel === rel);
      return hit ? { name, rel: hit.rel, line: hit.line, hops, via: [] } : null;
    };

    if (imported === 'default') {
      if (meta.defaultName) {
        const hit = defAt(meta.defaultName, moduleRel);
        if (hit) return hit;
      }
      const local = meta.exportsMap.get('default');
      if (local) {
        const hit = defAt(local, moduleRel);
        if (hit) return hit;
        return lookupExport(moduleRel, local, seen, hops);
      }
      return null;
    }

    // Yerel tanım: modülün kendi simgesi.
    const localExport = meta.exportsMap.get(imported);
    if (localExport) {
      const hit = defAt(localExport, moduleRel);
      if (hit) return hit;
    }
    const direct = defAt(imported, moduleRel);
    if (direct) return direct;

    // Adlandırılmış yeniden dışa aktarım.
    const named = meta.reexports
      .filter((r) => !r.star && r.exported === imported && r.resolvedRel && r.resolvedRel !== moduleRel)
      .sort((a, b) => a.line - b.line);
    for (const rex of named) {
      const sub = lookupExport(rex.resolvedRel, rex.imported, new Set(seen), hops + 1);
      if (sub) return { ...sub, via: [moduleRel, ...(sub.via || [])] };
    }
    // Yıldız yeniden dışa aktarım.
    const stars = meta.reexports
      .filter((r) => r.star && r.resolvedRel && r.resolvedRel !== moduleRel)
      .sort((a, b) => a.line - b.line);
    for (const rex of stars) {
      const sub = lookupExport(rex.resolvedRel, imported, new Set(seen), hops + 1);
      if (sub) return { ...sub, via: [moduleRel, ...(sub.via || [])] };
    }
    // CommonJS `module.exports = { ad: yerel }` dışa eşlemesi (yerel tanım).
    return null;
  }

  function scoreOf(base, meta, defRel) {
    let score = base;
    if (meta.isTest) score += WEIGHTS.testBonus;
    if (defRel && sameDir(meta.rel, defRel)) score += WEIGHTS.sameDirBonus;
    if (defRel) score += proximityBonus(meta.rel, defRel);
    return Math.round(score * 1000) / 1000;
  }

  function bestDefFor(symbol, candidateRel) {
    const list = state.defs.get(symbol) || [];
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    return list.slice().sort((a, b) => {
      const da = dirDistance(candidateRel, a.rel);
      const db = dirDistance(candidateRel, b.rel);
      if (da !== db) return da - db;
      if (a.rel !== b.rel) return a.rel < b.rel ? -1 : 1;
      return a.line - b.line;
    })[0];
  }

  function whyFor(kind, detail) {
    return detail ? `${kind}: ${detail}` : kind;
  }

  function linksFor(symbol, queryOpts) {
    const q = queryOpts && typeof queryOpts === 'object' ? queryOpts : {};
    const name = String(symbol == null ? '' : symbol).trim();
    const current = adapter.generation();
    const rawExpected = q.generation != null ? q.generation : q.expectedGeneration;
    if (rawExpected != null) {
      const expected = Number(rawExpected);
      if (!Number.isFinite(expected) || expected !== current) {
        return {
          ok: false,
          stale_generation: true,
          generation: current,
          expected: Number.isFinite(expected) ? expected : String(rawExpected),
          symbol: name,
          count: 0,
          total: 0,
          results: [],
          reason: Number.isFinite(expected) && expected < current
            ? 'beklenen nesil eski — bağlar bayat'
            : 'beklenen nesil mevcut nesille eşleşmiyor',
        };
      }
    }

    ensureBuilt();

    if (!name) {
      return { ok: true, generation: current, symbol: '', count: 0, total: 0, results: [], reason: 'boş sembol adı' };
    }
    if (!state.files.length) {
      return { ok: true, generation: current, symbol: name, count: 0, total: 0, results: [], reason: 'indeks boş' };
    }
    const defs = state.defs.get(name);
    if (!defs || !defs.length) {
      return {
        ok: true, generation: current, symbol: name, count: 0, total: 0, results: [],
        reason: `bilinmeyen sembol: ${name}`,
      };
    }

    const defRels = new Set(defs.map((d) => d.rel));
    const rows = [];

    for (const rel of state.files) {
      if (defRels.has(rel)) continue; // tanım dosyası kendine bağ olmaz
      const meta = state.metas.get(rel);
      if (!meta) continue;

      let best = null;
      const consider = (base, lineNo, kind, why, defRel) => {
        if (!Number.isFinite(lineNo) || lineNo < 1) return;
        const score = scoreOf(base, meta, defRel);
        if (!best || score > best.score || (score === best.score && lineNo < best.line)) {
          best = { score, line: Math.trunc(lineNo), kind, why };
        }
      };

      // 1) Doğrudan import/require ve yeniden dışa aktarım zinciri.
      for (const imp of meta.imports) {
        if (!imp.resolvedRel) continue;
        const importedNames = (imp.names || []).slice();
        if (imp.defaultLocal) importedNames.push({ imported: 'default', local: imp.defaultLocal });
        for (const n of importedNames) {
          const target = lookupExport(imp.resolvedRel, n.imported, new Set(), 0);
          if (!target || target.name !== name) continue;
          const usageLine = meta.useLine.get(n.local);
          // Yalnız yeniden dışa aktaran dosya (ör. paket __init__.py) tüketici
          // değildir; gerçek kullanım satırı yoksa test dışında bağ kurma.
          if (!usageLine && !meta.isTest) continue;
          const lineNo = usageLine || imp.line;
          const hops = target.hops || 0;
          const base = hops === 0 ? WEIGHTS.import
            : hops === 1 ? WEIGHTS.reexport1
              : hops === 2 ? WEIGHTS.reexport2 : WEIGHTS.reexport3;
          const viaText = hops > 0 ? ` (yeniden dışa aktarım: ${[...new Set(target.via || [])].join(' → ')})` : '';
          consider(base, lineNo, 'consumer', whyFor('doğrudan içe aktarım', `${n.imported} ← ${imp.module}${viaText}`), target.rel);
        }
        // 2) Ad alanı (namespace) erişimi: ns.simge.
        if (imp.namespace) {
          const key = `${imp.namespace}.${name}`;
          const usageLine = meta.attrLine.get(key);
          if (usageLine) {
            const target = lookupExport(imp.resolvedRel, name, new Set(), 0);
            if (target && target.name === name) {
              const hops = target.hops || 0;
              const base = Math.max(WEIGHTS.namespace - hops * 4, WEIGHTS.reexport3);
              consider(base, usageLine, 'consumer', whyFor('ad alanı erişimi', `${key} ← ${imp.module}`), target.rel);
            }
          }
        }
        // 3) Python `from pkg import alt_modül` → alt modül ad alanı.
        if (imp.python) {
          for (const n of imp.names || []) {
            const subSpec = `${imp.module}.${n.imported}`;
            const subRel = resolveSpecifier(meta.rel, subSpec, state.fileSet, meta.lang);
            if (!subRel) continue;
            const key = `${n.local}.${name}`;
            const usageLine = meta.attrLine.get(key);
            if (!usageLine) continue;
            const target = lookupExport(subRel, name, new Set(), 0);
            if (target && target.name === name) {
              consider(WEIGHTS.namespace, usageLine, 'consumer', whyFor('alt modül erişimi', `${key} ← ${subSpec}`), target.rel);
            }
          }
        }
      }

      // 4) Tanıtıcı başvurusu (import kenarı bulunamadıysa).
      if (!best) {
        const refLine = meta.useLine.get(name);
        if (refLine) {
          const def = bestDefFor(name, rel);
          consider(WEIGHTS.reference, refLine, 'consumer', whyFor('tanıtıcı başvurusu', name), def ? def.rel : '');
        }
      }

      // 5) Ad/yol eşleşmesi (içerikte simge geçmese de dosya adı eşler).
      if (!best && pathNameMatch(name, rel)) {
        const def = bestDefFor(name, rel);
        const lineNo = meta.useLine.get(name) || 1;
        consider(WEIGHTS.name, lineNo, 'consumer', whyFor('ad eşleşmesi', path.posix.basename(rel)), def ? def.rel : '');
      }

      if (best) {
        rows.push({
          file: rel,
          line: best.line,
          kind: meta.isTest ? 'test' : 'consumer',
          score: best.score,
          why: best.why,
        });
      }
    }

    rows.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const ak = a.kind === 'test' ? 0 : 1;
      const bk = b.kind === 'test' ? 0 : 1;
      if (ak !== bk) return ak - bk;
      if (a.file !== b.file) return a.file < b.file ? -1 : 1;
      return a.line - b.line;
    });

    const limitRaw = Number.isFinite(q.limit) ? Math.trunc(q.limit) : 10;
    const limit = Math.max(1, Math.min(WEIGHTS.maxResults, limitRaw));
    return {
      ok: true,
      generation: current,
      symbol: name,
      count: Math.min(rows.length, limit),
      total: rows.length,
      definitions: defs.map((d) => ({ file: d.rel, line: d.line })),
      results: rows.slice(0, limit),
    };
  }

  function stats() {
    ensureBuilt();
    let symbols = 0;
    for (const meta of state.metas.values()) symbols += meta.symbols.length;
    return {
      version: VERSION,
      generation: state.generation,
      files: state.metas.size,
      symbols,
      definitions: state.defs.size,
      skipped: state.skipped,
      built: state.builtForGeneration === state.generation,
    };
  }

  function definitionsFor(symbol) {
    ensureBuilt();
    const name = String(symbol == null ? '' : symbol).trim();
    return (state.defs.get(name) || []).map((d) => ({ file: d.rel, line: d.line, kind: d.kind }));
  }

  return {
    version: VERSION,
    linksFor,
    stats,
    definitionsFor,
    symbols: () => { ensureBuilt(); return [...state.defs.keys()].sort(); },
  };
}

function langFromRel(rel) {
  const ext = path.extname(String(rel || '')).toLowerCase();
  if (ext === '.py' || ext === '.pyi') return 'py';
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') return 'ts';
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') return 'js';
  if (ext === '.go') return 'go';
  if (ext === '.rs') return 'rs';
  return '';
}

module.exports = {
  VERSION,
  WEIGHTS,
  isTestPath,
  splitName,
  normalizeRel,
  parseModule,
  resolveSpecifier,
  createLinkIndex,
};
