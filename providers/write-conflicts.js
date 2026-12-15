// reMona — YAZMA ÇAKIŞMASI ÖNDEN BULMA (D02, SAF, BAĞIMLILIKSIZ).
//
// Amaç: paralel yürütmede aynı dosyaya, taşınan/silinen bir dosyaya, ortak bir
// şemaya ya da üretilen koda dokunan işleri ÖNCEDEN görmek ve seri kuyruğa
// düşürmek. Plan §05 "Paralel yürütme": "Plan önce yazma alanı ve ortak şema
// ilişkilerine göre ayrılır... İlişkili şema, kilit dosyası ve üretilen kod
// değişiklikleri seri sıraya konur."
//
// BU DOSYA SAF VERİYLE ÇALIŞIR: dosya sistemi, ağ, saat, rastgelelik ve
// Electron YOKTUR. Girdi yalnız yollar ve değişiklik kayıtlarıdır; aynı girdi
// her zaman aynı çakışma matrisini üretir. İçerik özeti gerektiğinde FNV-1a
// (kriptografik DEĞİL, yalnız eşitlik eşleştirmesi) kullanılır.
//
// SINIFLAR (deterministik, alfabetik sıralı)
//   same_file     — eşit ya da glob-kesişen yollar; dizin kapsama (`src` ⊇
//                   `src/app.js`) ve `*`/`**` jokerleri. Büyük/küçük harf
//                   DUYARSIZ (Windows'ta `Src/App.js` = `src/app.js`).
//   moved_file    — bir taraf X'i siler/yeniden adlandırır, diğer taraf X'e ya
//                   da taşımanın HEDEFİNE yazar. Taşımalar: açık `moves:
//                   [{from,to}]`, `patch` içindeki `*** Move to:` ya da aynı
//                   içerik özetli delete+add çifti.
//   shared_schema — kilit dosyaları (`package-lock.json`, `pnpm-lock.yaml`,
//                   `yarn.lock`, `Cargo.lock`; hepsi tek "lockfile" alanı),
//                   şema/göç dizinleri (`schema/**`, `migrations/**`),
//                   `*.schema.*` dosyaları ve plandaki açık `sharedSchema`
//                   globları. İKİ taraf da aynı alana dokunuyorsa çakışır —
//                   farklı göç dosyaları da (001 ve 002) serileşir.
//   generated     — `dist/**`, `out/**`, `generated/**` ve `*.min.*`. İKİ taraf
//                   da üretilen alana dokunuyorsa çakışır.
//
// MUHAFAZAKÂR KURALLAR (bilinmeyen → çakışma)
//   · Boş olmayan ama çözülemeyen yol (`**`, mutlak yol, `..` kaçışı, bozuk
//     glob, denetim karakteri, `{a,b}`) GLOBAL yazma sayılır ve HER yazmayla
//     `same_file` çakışır.
//   · İki taraf da jokerli bir segmentte kesin kesişim kanıtı üretemiyorsa
//     (ortak literal ön/son ek uyumluysa) çakışma VAR sayılır.
//   · `*` tek segment, `**` sıfır veya çok segment eşler.
//   · Yalnız yazarı olmayan (salt okuma) taraf hiçbir şeyle çakışmaz.
//
// SINIRLAR (dürüstçe)
//   · `generated` yalnız "iki taraf da üretilen alana dokunuyor" kuralıyla
//     yakalanır; kaynak → üretilen kod BAĞI bilinemez.
//   · `moved_file` içerik özeti eşleşmesi çağıranın verdiği `hashes`/`hashOf`
//     ile kurulur; silinen içerik elde yoksa delete+add çifti taşıma SAYILMAZ
//     (yalnız silinen yol ile yazan taraf çakışır).
//   · Glob kesişimi "kesin dil kesişimi" değil, muhafazakâr bir yaklaşımdır:
//     şüphede çakışma der.
//
// API
//   conflicts(a, b, opts)            → sıralı neden listesi (['same_file', ...])
//   conflictMatrix(nodes, {changesById}) → { pairs, groups, order }
//   descriptorOf(node, opts)         → normalize yazma tanımı
//   normalizeDescriptor(raw, opts)   → aynı (ham nesne/dizi/metin)
//   mergeDescriptors(...list)        → birleşik tanım (plan + gerçek değişiklik)
//   changesFromPatchText(text, opts) → yama metninden değişiklik kayıtları
//   changesFromCalls(calls, opts)    → defter araç çağrılarından değişiklikler
//   changedFilesFromCalls(calls, opts)→ yalnız benzersiz yollar
//   normalizePath(raw)               → { path, unknown, empty }
//   hashText(text)                   → FNV-1a 32 bit onaltılık özet
'use strict';

const REASONS = Object.freeze({
  SAME_FILE: 'same_file',
  MOVED_FILE: 'moved_file',
  SHARED_SCHEMA: 'shared_schema',
  GENERATED: 'generated',
});

// Alfabetik sıra: generated < moved_file < same_file < shared_schema.
const REASON_ORDER = Object.freeze([
  REASONS.GENERATED,
  REASONS.MOVED_FILE,
  REASONS.SAME_FILE,
  REASONS.SHARED_SCHEMA,
]);

const LIMITS = Object.freeze({
  pathChars: 300,
  pathsPerDescriptor: 512,
  changesPerDescriptor: 1024,
  schemaGlobs: 64,
});

// Kilit dosyaları: dört zorunlu ad + yaygın kardeşleri. Hepsi TEK "lockfile"
// alanıdır: iki farklı kilit dosyası da ilişkili kabul edilir.
const LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock',
  'npm-shrinkwrap.json',
  'bun.lock',
  'bun.lockb',
]);

const GENERATED_DIRS = new Set(['dist', 'out', 'generated']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

// ── küçük yardımcılar ───────────────────────────────────────────────────────

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(list) {
  const out = [];
  const seen = new Set();
  for (const value of list) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out.sort(compareText);
}

function lookupById(map, id) {
  if (map == null || id == null || id === '') return undefined;
  if (map instanceof Map) return map.get(id);
  if (typeof map === 'object') return map[id];
  return undefined;
}

// hashText — FNV-1a 32 bit. Kriptografik DEĞİLDİR; yalnız "aynı içerik mi"
// sorusunu deterministik yanıtlar (delete+add taşıma çifti).
function hashText(text) {
  const s = String(text == null ? '' : text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// ── yol normalizasyonu ve glob ──────────────────────────────────────────────

// isGlobValid — desteklenen sözdizimi: `*`, `**` (yalnız tam segment), `?`,
// `[abc]` / `[!abc]`. `***`, yarım `[`, fazla `]` ve `{}` çözülemez sayılır:
// çağıran bunları GLOBAL bilinmeyen yazma olarak işaretler.
function isGlobValid(pattern) {
  if (pattern.includes('***')) return false;
  for (const seg of pattern.split('/')) {
    if (seg.includes('**') && seg !== '**') return false;
  }
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end < 0 || end === i + 1) return false;
      i = end;
    } else if (ch === ']') {
      return false;
    }
  }
  return true;
}

// normalizePath — çalışma alanına göreli POSIX biçim. Boş yol `empty`, mutlak
// yol / `..` kaçışı / bozuk glob / denetim karakteri `unknown` döner. Yalnız
// jokerlerden oluşan desen (`*`, `**`, `**/*`) da GLOBAL bilinmeyendir:
// kapsamı kanıtlanamaz, muhafazakâr kural çakışma sayar.
function normalizePath(raw) {
  if (typeof raw !== 'string') return { path: '', unknown: false, empty: true };
  let s = raw.trim();
  if (!s) return { path: '', unknown: false, empty: true };
  if (CONTROL_CHARS.test(s)) return { path: '', unknown: true, empty: false };
  s = s.replace(/\\/g, '/');
  if (s.startsWith('//') || s.startsWith('/') || /^[A-Za-z]:/.test(s)) {
    return { path: '', unknown: true, empty: false };
  }
  if (s.includes('{') || s.includes('}')) return { path: '', unknown: true, empty: false };
  const parts = [];
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return { path: '', unknown: true, empty: false };
    parts.push(seg);
  }
  if (!parts.length) return { path: '', unknown: true, empty: false };
  const path = parts.join('/');
  if (path.length > LIMITS.pathChars) return { path: '', unknown: true, empty: false };
  if (!isGlobValid(path)) return { path: '', unknown: true, empty: false };
  if (/^[/*?\[\]!^]+$/.test(path)) return { path: '', unknown: true, empty: false };
  return { path, unknown: false, empty: false };
}

// normalizeSchemaPattern — açık şema globu. Mutlak/kaçış/bozuk desen yok
// sayılır; yalnız jokerden oluşan desen tüm ağaç (`**`) sayılır.
function normalizeSchemaPattern(raw) {
  if (typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s || CONTROL_CHARS.test(s)) return '';
  s = s.replace(/\\/g, '/');
  if (s.startsWith('//') || s.startsWith('/') || /^[A-Za-z]:/.test(s)) return '';
  if (s.includes('{') || s.includes('}')) return '';
  const parts = [];
  for (const seg of s.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') return '';
    parts.push(seg);
  }
  if (!parts.length) return '';
  const out = parts.join('/');
  if (out.length > LIMITS.pathChars || !isGlobValid(out)) return '';
  if (/^[/*?\[\]!^]+$/.test(out)) return '**';
  return out;
}

function hasWildcard(value) {
  return /[*?[]/.test(value);
}

// segmentRegex — tek segment desenini ( `/` içermez ) regex'e çevirir.
function segmentRegex(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') { out += '[^/]*'; continue; }
    if (ch === '?') { out += '.'; continue; }
    if (ch === '[') {
      const end = pattern.indexOf(']', i + 1);
      if (end < 0) return null;
      let cls = pattern.slice(i + 1, end);
      if (!cls) return null;
      if (cls[0] === '!') cls = '^' + cls.slice(1);
      else if (cls[0] === '^') cls = '\\^' + cls.slice(1);
      out += '[' + cls + ']';
      i = end;
      continue;
    }
    if ('\\^$.*+?()[]{}|'.includes(ch)) out += '\\' + ch;
    else out += ch;
  }
  out += '$';
  try {
    return new RegExp(out, 'i');
  } catch {
    return null;
  }
}

function literalPrefix(segment) {
  const m = /^[^*?[]*/.exec(segment);
  return (m ? m[0] : '').toLowerCase();
}

function literalSuffix(segment) {
  let i = segment.length - 1;
  while (i >= 0 && !'*?[]'.includes(segment[i])) i--;
  return segment.slice(i + 1).toLowerCase();
}

// segmentIntersects — tek segment desenlerinin kesişimi. Muhafazakâr: iki
// tarafta da joker varsa ortak literal ön/son ek uyumuna bakar; şüphede true.
function segmentIntersects(a, b) {
  if (a === '*' || b === '*') return true;
  const aw = hasWildcard(a);
  const bw = hasWildcard(b);
  if (!aw && !bw) return a.toLowerCase() === b.toLowerCase();
  if (!aw) {
    const re = segmentRegex(b);
    return re ? re.test(a) : true;
  }
  if (!bw) {
    const re = segmentRegex(a);
    return re ? re.test(b) : true;
  }
  const ap = literalPrefix(a);
  const bp = literalPrefix(b);
  if (ap && bp && !ap.startsWith(bp) && !bp.startsWith(ap)) return false;
  const as = literalSuffix(a);
  const bs = literalSuffix(b);
  if (as && bs && !as.endsWith(bs) && !bs.endsWith(as)) return false;
  return true;
}

// globIntersects — iki yol deseninin kesişimi. `**` sıfır/çok segment eşler.
// Memoized özyineleme; desen uzunluğu sınırlıdır (LIMITS.pathChars).
function globIntersects(pa, pb) {
  if (pa === '**' || pb === '**') return true;
  const A = pa.split('/');
  const B = pb.split('/');
  const memo = new Map();
  const rec = (i, j) => {
    const key = i + '|' + j;
    if (memo.has(key)) return memo.get(key);
    let result;
    if (i === A.length && j === B.length) result = true;
    else if (i < A.length && A[i] === '**') {
      result = rec(i + 1, j) || (j < B.length && rec(i, j + 1));
    } else if (j < B.length && B[j] === '**') {
      result = rec(i, j + 1) || (i < A.length && rec(i + 1, j));
    } else if (i === A.length || j === B.length) result = false;
    else result = segmentIntersects(A[i], B[j]) && rec(i + 1, j + 1);
    memo.set(key, result);
    return result;
  };
  return rec(0, 0);
}

// pathPatternIntersects — normalize edilmiş iki desen. Dizin kapsama: kısa
// literal yol (`src`) uzun yolun (`src/app.js`) önekidir. Jokerli kısa yolda
// önek kuralı uygulanmaz; glob kesişimi karar verir.
function pathPatternIntersects(a, b) {
  if (!a || !b) return false;
  if (a === '**' || b === '**') return true;
  if (globIntersects(a, b)) return true;
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (!hasWildcard(a) && bl.startsWith(al + '/')) return true;
  if (!hasWildcard(b) && al.startsWith(bl + '/')) return true;
  return false;
}

function anyPathIntersects(xs, ys) {
  for (const x of xs) {
    for (const y of ys) {
      if (pathPatternIntersects(x, y)) return true;
    }
  }
  return false;
}

// ── değişiklik kayıtları ────────────────────────────────────────────────────

function normalizeKind(raw) {
  const k = String(raw == null ? '' : raw).trim().toLowerCase();
  if (k === 'add' || k === 'create' || k === 'new') return 'add';
  if (k === 'delete' || k === 'remove' || k === 'del' || k === 'rm') return 'delete';
  if (k === 'move' || k === 'rename' || k === 'mv') return 'move';
  if (k === 'write' || k === 'edit' || k === 'update' || k === 'modify' || k === 'patch') return 'edit';
  return 'write';
}

function hashLines(list) {
  return hashText((Array.isArray(list) ? list : []).join('\n'));
}

function hashOfPath(path, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (typeof opts.hashOf === 'function') {
    try {
      const value = opts.hashOf(path);
      return value == null ? '' : String(value);
    } catch {
      return '';
    }
  }
  const map = opts.hashes;
  if (map && typeof map === 'object') {
    if (map[path] != null) return String(map[path]);
    const normalized = normalizePath(path);
    if (normalized.path && map[normalized.path] != null) return String(map[normalized.path]);
  }
  return '';
}

// parsePatchHeaders — yama metninden YALNIZ başlıklar ve Add File gövdesi.
// providers/patch.js parser'ı ile aynı başlık dilini okur; burada bağlam
// eşleştirmesi yapılmaz (çakışma için yol ve içerik özeti yeter).
function parsePatchHeaders(text) {
  const src = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const ops = [];
  let current = null;
  for (const rawLine of src) {
    const line = rawLine.replace(/\s+$/, '');
    const head = /^\*\*\*\s+(Add|Update|Delete)\s+File:\s*(.+?)\s*$/.exec(line);
    if (head) {
      if (current) ops.push(current);
      current = { type: head[1].toLowerCase(), path: head[2], movePath: '', lines: [] };
      continue;
    }
    const move = /^\*\*\*\s+Move to:\s*(.+?)\s*$/.exec(line);
    if (move && current && current.type === 'update') {
      current.movePath = move[1];
      continue;
    }
    if (/^\*\*\*\s+(Begin|End)\s+Patch\s*$/.test(line)) continue;
    if (current && current.type === 'add' && line.startsWith('+')) {
      current.lines.push(line.slice(1));
    }
  }
  if (current) ops.push(current);
  return ops;
}

function changesFromOps(ops, options) {
  const out = [];
  for (const raw of Array.isArray(ops) ? ops : []) {
    if (!raw || typeof raw !== 'object') continue;
    const type = String(raw.type || raw.kind || raw.action || '').toLowerCase();
    if (type === 'add' || type === 'create') {
      const lines = Array.isArray(raw.lines) ? raw.lines
        : (Array.isArray(raw.content) ? raw.content : String(raw.content == null ? '' : raw.content).split(/\r?\n/));
      out.push({ kind: 'add', path: raw.path, contentHash: hashLines(lines) });
      continue;
    }
    if (type === 'delete' || type === 'remove') {
      out.push({ kind: 'delete', path: raw.path, contentHash: hashOfPath(String(raw.path || ''), options) });
      continue;
    }
    if (type === 'move' || type === 'rename') {
      out.push({ kind: 'move', from: raw.from != null ? raw.from : raw.path, to: raw.to != null ? raw.to : raw.movePath });
      continue;
    }
    if (type === 'update' || type === 'edit' || type === 'write') {
      if (raw.movePath) out.push({ kind: 'move', from: raw.path, to: raw.movePath });
      else out.push({ kind: 'edit', path: raw.path });
    }
  }
  return out;
}

// changesFromPatchText — yama metninden değişiklik kayıtları. `delete` kaydının
// içerik özeti YOKSA (silinen içerik elde değil) taşıma çifti kurulmaz; çağıran
// `hashes`/`hashOf` vererek bu eşleşmeyi mümkün kılar.
function changesFromPatchText(text, options) {
  const out = [];
  for (const op of parsePatchHeaders(text)) {
    const path = op.path;
    if (op.type === 'add') {
      out.push({ kind: 'add', path, contentHash: hashLines(op.lines) });
    } else if (op.type === 'update') {
      if (op.movePath) out.push({ kind: 'move', from: path, to: op.movePath });
      else out.push({ kind: 'edit', path });
    } else if (op.type === 'delete') {
      out.push({ kind: 'delete', path, contentHash: hashOfPath(path, options) });
    }
  }
  return out;
}

function parseToolArgs(raw) {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function callApplied(call) {
  const status = String((call && (call.status || call.state)) || '').toLowerCase();
  if (!status) return true;
  return !['err', 'error', 'failed', 'failure', 'cancelled', 'canceled'].includes(status);
}

// changesFromCalls — defterdeki (providers/run-events.js) araç çağrılarından
// değişiklik kayıtları. `write_file`/`edit_file`/`patch` (ve Read/Write/Edit
// takma adları) tanınır; başarısız çağrılar atlanır. Girdi deterministik
// sıralanır: aynı çağrı kümesi aynı kayıt dizisini verir.
function changesFromCalls(calls, options) {
  const out = [];
  for (const call of Array.isArray(calls) ? calls : []) {
    if (!call || !callApplied(call)) continue;
    const name = String(call.name || call.tool || '').trim().toLowerCase();
    const args = parseToolArgs(call.args != null ? call.args : call.arguments);
    if (!args) continue;
    if (name === 'write_file' || name === 'write') {
      const path = args.path != null ? args.path : (args.file_path != null ? args.file_path : args.file);
      const content = args.content != null ? args.content : (args.text != null ? args.text : '');
      out.push({ kind: 'write', path, contentHash: hashText(String(content)) });
      continue;
    }
    if (name === 'edit_file' || name === 'edit') {
      const path = args.path != null ? args.path : (args.file_path != null ? args.file_path : args.file);
      out.push({ kind: 'edit', path });
      continue;
    }
    if (name === 'patch' || name === 'apply_patch') {
      const text = args.patch_text != null ? args.patch_text
        : (args.text != null ? args.text : (typeof args.patch === 'string' ? args.patch : ''));
      if (typeof text === 'string' && text.trim()) out.push(...changesFromPatchText(text, options));
      const ops = args.ops != null ? args.ops : args.operations;
      if (Array.isArray(ops)) out.push(...changesFromOps(ops, options));
      else if (Array.isArray(args.patch)) out.push(...changesFromOps(args.patch, options));
    }
  }
  return out.sort(compareChange);
}

function compareChange(a, b) {
  return compareText(String(a.kind || ''), String(b.kind || ''))
    || compareText(String(a.path || ''), String(b.path || ''))
    || compareText(String(a.from || ''), String(b.from || ''))
    || compareText(String(a.to || ''), String(b.to || ''))
    || compareText(String(a.contentHash || ''), String(b.contentHash || ''));
}

// changedFilesFromCalls — defterden yalnız benzersiz yol listesi (taşımanın
// kaynağı ve hedefi dâhil). Yürütücü sonucu `changedFiles` alanı için pratik
// yardımcı; ayrıntılı sınıflandırma `changesFromCalls` ile yapılır.
function changedFilesFromCalls(calls, options) {
  const out = new Set();
  for (const change of changesFromCalls(calls, options)) {
    if (change.path) out.add(String(change.path));
    if (change.from) out.add(String(change.from));
    if (change.to) out.add(String(change.to));
  }
  return [...out].sort(compareText);
}

// ── tanım normalizasyonu ────────────────────────────────────────────────────

function addPathsFrom(source, key, target) {
  const value = source[key];
  if (Array.isArray(value)) {
    for (const item of value) target.push(item);
  } else if (typeof value === 'string') {
    target.push(value);
  }
}

function collectPatchChanges(source, out, options) {
  const pushText = (text) => {
    if (typeof text !== 'string' || !text.trim()) return;
    out.push(...changesFromPatchText(text, options));
  };
  for (const key of ['patch_text', 'patchText']) pushText(source[key]);
  if (typeof source.patch === 'string') pushText(source.patch);
  if (source.patch && typeof source.patch === 'object' && !Array.isArray(source.patch)) {
    pushText(source.patch.patch_text != null ? source.patch.patch_text : source.patch.text);
    if (Array.isArray(source.patch.ops)) out.push(...changesFromOps(source.patch.ops, options));
  }
  if (Array.isArray(source.patches)) {
    for (const item of source.patches) {
      if (typeof item === 'string') pushText(item);
      else if (Array.isArray(item)) out.push(...changesFromOps(item, options));
      else if (item && typeof item === 'object') {
        if (Array.isArray(item.ops)) out.push(...changesFromOps(item.ops, options));
        const text = item.patch_text != null ? item.patch_text : item.text;
        if (typeof text === 'string') pushText(text);
      }
    }
  }
}

// normalizeDescriptor — ham tanımı deterministik biçime çevirir. Alanlar:
//   paths/writeScope/writeScopes/files, deletes, moves, sharedSchema,
//   changes, patch/patch_text/patches.
// Dönen nesne JSON'a uygundur (`__wc:true` yalnız iç işarettir) ve yeniden
// normalize edilebilir.
function normalizeDescriptor(raw, options) {
  if (raw && raw.__wc === true) return raw;
  let source = raw;
  if (typeof source === 'string') source = { paths: [source] };
  else if (Array.isArray(source)) source = { paths: source };
  else if (!source || typeof source !== 'object') source = {};

  const paths = [];
  const deletes = [];
  const moves = [];
  const sharedSchema = [];
  const unknown = [];
  const changes = [];

  for (const key of ['paths', 'writeScope', 'writeScopes', 'files']) {
    addPathsFrom(source, key, paths);
  }
  for (const key of ['deletes', 'deleted']) addPathsFrom(source, key, deletes);
  for (const key of ['sharedSchema', 'schemaGlobs']) addPathsFrom(source, key, sharedSchema);
  if (Array.isArray(source.unknown)) {
    for (const value of source.unknown) unknown.push(String(value));
  }

  const pathSet = new Set();
  const deleteSet = new Set();
  const unknownSet = new Set(unknown);
  const sharedSet = new Set();
  const addPath = (value) => {
    const n = normalizePath(value);
    if (n.empty) return;
    if (n.unknown) { unknownSet.add(String(value)); return; }
    pathSet.add(n.path);
  };
  const addDelete = (value) => {
    const n = normalizePath(value);
    if (n.empty) return;
    if (n.unknown) { unknownSet.add(String(value)); return; }
    deleteSet.add(n.path);
  };
  const addSchema = (value) => {
    const pattern = normalizeSchemaPattern(value);
    if (pattern) sharedSet.add(pattern);
  };
  for (const value of paths) addPath(value);
  for (const value of deletes) addDelete(value);
  for (const value of sharedSchema) addSchema(value);

  const moveList = [];
  const addMove = (from, to, derived) => {
    const nf = normalizePath(from);
    const nt = normalizePath(to);
    if (nf.unknown) unknownSet.add(String(from == null ? '' : from));
    if (nt.unknown) unknownSet.add(String(to == null ? '' : to));
    if (!nf.path || !nt.path || nf.path === nt.path) return;
    moveList.push({ from: nf.path, to: nt.path, derived: derived || 'explicit' });
    pathSet.add(nt.path);
    deleteSet.add(nf.path);
  };

  if (Array.isArray(source.moves)) {
    for (const move of source.moves) {
      if (!move || typeof move !== 'object') continue;
      addMove(move.from != null ? move.from : move.path, move.to != null ? move.to : move.movePath, 'explicit');
    }
  }

  const changeList = [];
  const applyChange = (change) => {
    if (!change || typeof change !== 'object') return;
    const kind = normalizeKind(change.kind != null ? change.kind : (change.type != null ? change.type : 'write'));
    const contentHash = change.contentHash != null ? String(change.contentHash)
      : (change.hash != null ? String(change.hash) : '');
    if (kind === 'move') {
      addMove(change.from != null ? change.from : change.path,
        change.to != null ? change.to : change.movePath, change.derived || 'explicit');
      changeList.push({ kind: 'move', from: change.from, to: change.to, contentHash });
      return;
    }
    const n = normalizePath(change.path != null ? change.path : change.file);
    if (n.empty) return;
    if (n.unknown) {
      unknownSet.add(String(change.path != null ? change.path : change.file));
      return;
    }
    if (kind === 'delete') {
      deleteSet.add(n.path);
      changeList.push({ kind: 'delete', path: n.path, contentHash });
      return;
    }
    pathSet.add(n.path);
    changeList.push({ kind: kind === 'add' ? 'add' : (kind === 'write' ? 'write' : 'edit'), path: n.path, contentHash });
  };

  if (Array.isArray(source.changes)) {
    for (const change of source.changes.slice(0, LIMITS.changesPerDescriptor)) applyChange(change);
  }
  const patchChanges = [];
  collectPatchChanges(source, patchChanges, options);
  for (const change of patchChanges.slice(0, LIMITS.changesPerDescriptor)) applyChange(change);

  // Aynı içerik özetli delete+add → taşıma. Yalnız özet EŞİTSE kurulur;
  // bilinmeyen çiftler taşıma sayılmaz (sınır dokümanda).
  const hashedDeletes = changeList
    .filter((c) => c.kind === 'delete' && c.path && c.contentHash)
    .sort((a, b) => compareText(a.path, b.path));
  const hashedAdds = changeList
    .filter((c) => (c.kind === 'add' || c.kind === 'write') && c.path && c.contentHash)
    .sort((a, b) => compareText(a.path, b.path));
  const usedAdds = new Set();
  for (const del of hashedDeletes) {
    const add = hashedAdds.find((c) => !usedAdds.has(c) && c.contentHash === del.contentHash && c.path !== del.path);
    if (!add) continue;
    usedAdds.add(add);
    moveList.push({ from: del.path, to: add.path, derived: 'content_hash' });
    pathSet.add(add.path);
    deleteSet.add(del.path);
  }

  const moveKeys = new Set();
  const uniqueMoves = [];
  for (const move of moveList.sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to))) {
    const key = move.from + '\u0000' + move.to;
    if (moveKeys.has(key)) continue;
    moveKeys.add(key);
    uniqueMoves.push(move);
  }

  return {
    __wc: true,
    id: source.id == null ? '' : String(source.id),
    paths: uniqueSorted([...pathSet].slice(0, LIMITS.pathsPerDescriptor)),
    deletes: uniqueSorted([...deleteSet].slice(0, LIMITS.pathsPerDescriptor)),
    moves: uniqueMoves,
    sharedSchema: uniqueSorted([...sharedSet].slice(0, LIMITS.schemaGlobs)),
    unknown: uniqueSorted([...unknownSet]),
    changes: changeList.slice(0, LIMITS.changesPerDescriptor),
  };
}

function ensureDescriptor(value, options) {
  if (value && value.__wc === true) return value;
  return normalizeDescriptor(value, options);
}

// descriptorOf — plan düğümü ya da serbest tanım. `changesById` eşlemesi
// (id → değişiklik dizisi / tanım) varsa eklenir. Düğümün kendi `patch`,
// `moves`, `deletes`, `sharedSchema`, `changes` alanları okunur; plan-graph
// bilinmeyen alanları düşürse bile HAM plan düğümü burada kullanılabilir.
function descriptorOf(node, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (node && node.__wc === true) return node;
  const src = node && typeof node === 'object' && !Array.isArray(node) ? node : {};
  const base = {
    id: src.id,
    paths: [],
    deletes: [],
    moves: [],
    sharedSchema: [],
    unknown: [],
    changes: [],
  };
  for (const key of ['paths', 'writeScope', 'writeScopes', 'files']) addPathsFrom(src, key, base.paths);
  for (const key of ['deletes', 'deleted']) addPathsFrom(src, key, base.deletes);
  for (const key of ['sharedSchema', 'schemaGlobs']) addPathsFrom(src, key, base.sharedSchema);
  if (Array.isArray(src.moves)) base.moves.push(...src.moves);
  if (Array.isArray(src.changes)) base.changes.push(...src.changes);
  if (Array.isArray(src.unknown)) base.unknown.push(...src.unknown.map(String));
  collectPatchChanges(src, base.changes, opts);

  const extra = lookupById(opts.changesById, base.id);
  if (extra != null) {
    if (Array.isArray(extra)) base.changes.push(...extra);
    else if (typeof extra === 'object') {
      if (extra.__wc === true) {
        base.paths.push(...extra.paths);
        base.deletes.push(...extra.deletes);
        base.moves.push(...extra.moves);
        base.sharedSchema.push(...extra.sharedSchema);
        if (Array.isArray(extra.unknown)) base.unknown.push(...extra.unknown.map(String));
        if (Array.isArray(extra.changes)) base.changes.push(...extra.changes);
      } else {
        for (const key of ['paths', 'writeScope', 'writeScopes', 'files']) addPathsFrom(extra, key, base.paths);
        for (const key of ['deletes', 'deleted']) addPathsFrom(extra, key, base.deletes);
        for (const key of ['sharedSchema', 'schemaGlobs']) addPathsFrom(extra, key, base.sharedSchema);
        if (Array.isArray(extra.moves)) base.moves.push(...extra.moves);
        if (Array.isArray(extra.changes)) base.changes.push(...extra.changes);
        if (Array.isArray(extra.unknown)) base.unknown.push(...extra.unknown.map(String));
        collectPatchChanges(extra, base.changes, opts);
      }
    }
  }
  const desc = normalizeDescriptor(base, opts);
  desc.id = base.id == null ? '' : String(base.id);
  return desc;
}

// mergeDescriptors — plan tanımı + gerçek değişiklikler. Deterministiktir.
function mergeDescriptors(...list) {
  const paths = [];
  const deletes = [];
  const moves = [];
  const sharedSchema = [];
  const unknown = [];
  const changes = [];
  let id = '';
  for (const item of list) {
    const d = ensureDescriptor(item);
    if (!id && d.id) id = d.id;
    paths.push(...d.paths);
    deletes.push(...d.deletes);
    moves.push(...d.moves);
    sharedSchema.push(...d.sharedSchema);
    unknown.push(...d.unknown);
    if (Array.isArray(d.changes)) changes.push(...d.changes);
  }
  const merged = normalizeDescriptor({ id, paths, deletes, moves, sharedSchema, unknown, changes });
  merged.id = id || merged.id;
  return merged;
}

// ── sınıflandırma ───────────────────────────────────────────────────────────

function allPaths(desc) {
  const out = new Set();
  for (const p of desc.paths) out.add(p);
  for (const p of desc.deletes) out.add(p);
  for (const move of desc.moves) {
    out.add(move.from);
    out.add(move.to);
  }
  return [...out];
}

function hasAnyWrite(desc) {
  return desc.paths.length > 0 || desc.deletes.length > 0
    || desc.moves.length > 0 || desc.unknown.length > 0
    || desc.sharedSchema.length > 0;
}

// isGeneratedPath — üretilen kod alanı. Dizin adı herhangi bir segmentte
// olabilir (monorepo `packages/x/dist`); `*.min.*` taban adı da üretilendir.
function isGeneratedPath(path) {
  const lower = String(path || '').toLowerCase();
  if (!lower) return false;
  const segs = lower.split('/');
  if (segs.some((seg) => GENERATED_DIRS.has(seg))) return true;
  const base = segs[segs.length - 1];
  return /\.min(\.|$)/.test(base);
}

// builtinSchemaDomain — kilit dosyası / şema alanı. Tüm kilit dosyaları tek
// alan, tüm şema/göç dosyaları tek alandır: ilişkili değişiklikler serileşir.
function builtinSchemaDomain(path) {
  const lower = String(path || '').toLowerCase();
  if (!lower) return '';
  const segs = lower.split('/');
  const base = segs[segs.length - 1];
  if (LOCKFILES.has(base)) return 'lockfile';
  if (segs.includes('schema') || segs.includes('migrations')) return 'schema';
  if (/\.schema(\.|$)/.test(base)) return 'schema';
  return '';
}

function schemaDomains(desc) {
  const domains = new Set();
  for (const path of allPaths(desc)) {
    const domain = builtinSchemaDomain(path);
    if (domain) domains.add(domain);
  }
  for (const glob of desc.sharedSchema) domains.add('shared:' + glob.toLowerCase());
  return domains;
}

function schemaConflict(a, b) {
  const aDom = schemaDomains(a);
  const bDom = schemaDomains(b);
  for (const domain of aDom) {
    if (bDom.has(domain)) return true;
  }
  for (const glob of a.sharedSchema) {
    for (const path of allPaths(b)) {
      if (pathPatternIntersects(glob, path)) return true;
    }
  }
  for (const glob of b.sharedSchema) {
    for (const path of allPaths(a)) {
      if (pathPatternIntersects(glob, path)) return true;
    }
  }
  for (const ga of a.sharedSchema) {
    for (const gb of b.sharedSchema) {
      if (pathPatternIntersects(ga, gb)) return true;
    }
  }
  return false;
}

function generatedConflict(a, b) {
  return allPaths(a).some(isGeneratedPath) && allPaths(b).some(isGeneratedPath);
}

function movedConflict(a, b) {
  const aMovePaths = a.moves.flatMap((m) => [m.from, m.to]);
  const bMovePaths = b.moves.flatMap((m) => [m.from, m.to]);
  const aSources = a.deletes.concat(a.moves.map((m) => m.from));
  const bSources = b.deletes.concat(b.moves.map((m) => m.from));
  const aDests = a.moves.map((m) => m.to);
  const bDests = b.moves.map((m) => m.to);
  // Silinen/taşınan kaynak ile karşı tarafın YAZDIĞI yol.
  if (anyPathIntersects(aSources, b.paths)) return true;
  if (anyPathIntersects(bSources, a.paths)) return true;
  // Taşımanın hedefi ile karşı tarafın yazdığı yol.
  if (anyPathIntersects(aDests, b.paths)) return true;
  if (anyPathIntersects(bDests, a.paths)) return true;
  // Taşıma/silme ile karşı tarafın taşıma/silme uçları (saf delete-delete
  // hariç: o same_file'dır).
  if (anyPathIntersects(aSources, bMovePaths)) return true;
  if (anyPathIntersects(bSources, aMovePaths)) return true;
  if (anyPathIntersects(aDests, b.deletes)) return true;
  if (anyPathIntersects(bDests, a.deletes)) return true;
  return false;
}

function sameFileConflict(a, b) {
  if (a.unknown.length > 0 || b.unknown.length > 0) return true;
  if (anyPathIntersects(a.paths, b.paths)) return true;
  if (anyPathIntersects(a.deletes, b.deletes)) return true;
  return false;
}

// ── genel API ──────────────────────────────────────────────────────────────

// conflicts — iki yazma tanımının çakışma nedenleri (alfabetik, tekrarsız).
// Salt okuma tarafı (hiç yazma yok) hiçbir şeyle çakışmaz.
function conflicts(a, b, options) {
  const da = ensureDescriptor(a, options);
  const db = ensureDescriptor(b, options);
  if (!hasAnyWrite(da) || !hasAnyWrite(db)) return [];
  const found = new Set();
  if (generatedConflict(da, db)) found.add(REASONS.GENERATED);
  if (movedConflict(da, db)) found.add(REASONS.MOVED_FILE);
  if (sameFileConflict(da, db)) found.add(REASONS.SAME_FILE);
  if (!da.unknown.length && !db.unknown.length && schemaConflict(da, db)) {
    found.add(REASONS.SHARED_SCHEMA);
  }
  return REASON_ORDER.filter((reason) => found.has(reason));
}

// conflictMatrix — plandaki TÜM çiftler + seri gruplar (bağlı bileşenler).
// Girdi sırasından bağımsızdır: düğümler kimliğe göre sıralanır, çiftler ve
// gruplar deterministik üretilir. `changesById` (id → değişiklik/tanım) plan
// zamanındaki bilinen değişiklikleri ekler.
function conflictMatrix(nodes, options) {
  if (!Array.isArray(nodes)) {
    throw new TypeError('conflictMatrix: nodes bir dizi olmalı');
  }
  const opts = options && typeof options === 'object' ? options : {};
  const list = [];
  const seen = new Set();
  for (let i = 0; i < nodes.length; i++) {
    const desc = descriptorOf(nodes[i], opts);
    let id = desc.id;
    if (!id) id = '#' + i;
    if (seen.has(id)) {
      throw new Error(`conflictMatrix: düğüm kimliği tekrar ediyor: ${id}`);
    }
    seen.add(id);
    desc.id = id;
    list.push(desc);
  }
  list.sort((a, b) => compareText(a.id, b.id));

  const pairs = [];
  const parent = new Map(list.map((d) => [d.id, d.id]));
  const find = (id) => {
    let cur = id;
    while (parent.get(cur) !== cur) cur = parent.get(cur);
    while (parent.get(id) !== cur) {
      const next = parent.get(id);
      parent.set(id, cur);
      id = next;
    }
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent.set(rb, ra);
    else parent.set(ra, rb);
  };

  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const reasons = conflicts(list[i], list[j]);
      if (!reasons.length) continue;
      pairs.push({ a: list[i].id, b: list[j].id, reasons });
      union(list[i].id, list[j].id);
    }
  }

  const byRoot = new Map();
  for (const desc of list) {
    const root = find(desc.id);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(desc.id);
  }
  const groups = [...byRoot.values()]
    .filter((ids) => ids.length > 1)
    .map((ids) => ids.slice().sort(compareText))
    .sort((a, b) => compareText(a[0], b[0]));

  return {
    pairs,
    groups,
    order: list.map((d) => d.id),
    pairCount: pairs.length,
    groupCount: groups.length,
  };
}

module.exports = {
  REASONS,
  REASON_ORDER,
  LIMITS,
  LOCKFILES,
  normalizePath,
  normalizeSchemaPattern,
  normalizeDescriptor,
  descriptorOf,
  mergeDescriptors,
  pathPatternIntersects,
  globIntersects,
  conflicts,
  conflictMatrix,
  changesFromPatchText,
  changesFromOps,
  changesFromCalls,
  changedFilesFromCalls,
  hashText,
};
