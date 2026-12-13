// reMona — composer bağlam sağlayıcıları (ANA SÜREÇ).
//
// NEDEN: kullanıcı istem yazarken bağlamı ELİYLE ekliyor ("@dosya", "@diff",
// "@terminal"). Bu ekleme bugün dağınık: her yer kendi okumasını yapıyor,
// hiçbiri bütçe bilmiyor ve hiçbiri "neden eklenmedi" demiyor.
//
// SÖZLEŞME:
//   · Her sağlayıcı SAF bir `resolve(ref, ctx)` sunar; dosya sistemi
//     `ctx.readFile` üzerinden gelir (test edilebilirlik).
//   · YOL HAPSI: ref yolu çalışma alanı kökünün DIŞINA çıkamaz (`..`, mutlak
//     yol). Kaçış denemesi sessizce yutulmaz — `errors` içinde döner.
//   · İkili içerik (NUL) REDDEDİLİR: bağlama çöp girmesin.
//   · Tekrarlı içerik BİR kez girer (içerik hash'i ile).
//   · Bütçe: her öğe token tahminiyle sayılır; sığmayan `dropped` listesine
//     NEDENİYLE yazılır — sessiz kırpma yok.
//   · Öncelik: yüksek öncelikli öğe (açık seçim > dosya > diff > terminal)
//     bütçe darsa önce girer.
//
// Yan etki: yalnız okur (ctx.readFile).

'use strict';

const path = require('path');

// Varsayılan tavanlar.
const LIMITS = {
  maxItemBytes: 64 * 1024,
  maxBudgetTokens: 6000,
  maxTerminalLines: 200,
  maxDiffBytes: 48 * 1024,
  maxSelectionBytes: 16 * 1024,
};

// Sağlayıcı öncelikleri — bütçe darsa yüksek olan kazanır.
const PRIORITY = {
  selection: 100,
  file: 80,
  symbol: 70,
  diff: 60,
  terminal: 40,
};

// estimateTokens — 4 karakter ≈ 1 token.
function estimateTokens(text) {
  if (!text) return 0;
  return Math.ceil(String(text).length / 4);
}

// hashText — içerik tekrarını yakalamak için küçük ve hızlı hash.
function hashText(text) {
  const s = String(text == null ? '' : text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h >>> 0;
}

// insideRoot — yol kökün İÇİNDE mi? (kaçış kapısı)
//
// `..` ile veya mutlak yolla kök dışına çıkmak REDDEDİLİR.
function resolveInside(root, rel) {
  const base = path.resolve(String(root || '.'));
  const raw = String(rel == null ? '' : rel).trim();
  if (!raw) return { ok: false, reason: 'boş yol' };
  if (path.isAbsolute(raw)) {
    // Mutlak yol: yalnız kökün altındaysa kabul.
    const abs = path.resolve(raw);
    if (abs !== base && !abs.startsWith(base + path.sep)) {
      return { ok: false, reason: 'mutlak yol çalışma alanı dışında' };
    }
    return { ok: true, abs, rel: path.relative(base, abs).split(path.sep).join('/') };
  }
  const abs = path.resolve(base, raw);
  if (abs !== base && !abs.startsWith(base + path.sep)) {
    return { ok: false, reason: "yol kökün dışına çıkıyor ('..')" };
  }
  return { ok: true, abs, rel: path.relative(base, abs).split(path.sep).join('/') };
}

// sliceLines — satır aralığı (1 tabanlı, kapsayıcı). Sağlayıcıya satır no ekler.
function sliceLines(text, startLine, endLine) {
  const lines = String(text || '').split(/\r?\n/);
  const from = Math.max(1, Number(startLine) || 1);
  const to = Math.min(lines.length, Number(endLine) || lines.length);
  if (to < from) return { text: '', from, to: from - 1, count: 0 };
  const out = [];
  for (let i = from; i <= to; i += 1) out.push(`${i}\t${lines[i - 1]}`);
  return { text: out.join('\n'), from, to, count: to - from + 1 };
}

// tailLines — son N satır (terminal için).
function tailLines(text, n) {
  const lines = String(text || '').split(/\r?\n/);
  const count = Math.max(1, Number(n) || LIMITS.maxTerminalLines);
  const start = Math.max(0, lines.length - count);
  return lines.slice(start).join('\n');
}

// capBytes — bayt tavanı; kesilirse `truncated` true.
function capBytes(text, maxBytes) {
  const s = String(text == null ? '' : text);
  const bytes = Buffer.byteLength(s, 'utf8');
  if (bytes <= maxBytes) return { text: s, truncated: false, bytes };
  // Bayt sınırında kes (UTF-8 ortasını bölmemek için karakter karakter).
  let acc = 0;
  let out = '';
  for (const ch of s) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (acc + b > maxBytes) break;
    acc += b;
    out += ch;
  }
  return { text: out, truncated: true, bytes: acc };
}

// ── sağlayıcılar ────────────────────────────────────────────────────────────

// selection — kullanıcının açıkça seçtiği metin (dosya sistemi gerekmez).
const selectionProvider = {
  id: 'selection',
  kind: 'selection',
  label: 'Seçim',
  priority: PRIORITY.selection,
  resolve(ref, ctx = {}) {
    const text = String((ref && ref.text) != null ? ref.text : (ctx.selection || ''));
    if (!text.trim()) return { error: 'seçim boş' };
    const capped = capBytes(text, LIMITS.maxSelectionBytes);
    return {
      id: 'selection',
      kind: 'selection',
      title: (ref && ref.title) || 'Seçili metin',
      text: capped.text,
      truncated: capped.truncated,
      source: (ref && ref.path) || '',
      priority: this.priority,
    };
  },
};

// file — çalışma alanındaki dosya (isteğe bağlı satır aralığı).
const fileProvider = {
  id: 'file',
  kind: 'file',
  label: 'Dosya',
  priority: PRIORITY.file,
  resolve(ref, ctx = {}) {
    const rel = (ref && (ref.path || ref.rel)) || '';
    const where = resolveInside(ctx.root, rel);
    if (!where.ok) return { error: `dosya reddedildi: ${where.reason}` };
    let content;
    try {
      content = ctx.readFile ? ctx.readFile(where.abs) : require('fs').readFileSync(where.abs, 'utf8');
    } catch (e) {
      return { error: `dosya okunamadı: ${where.rel}` };
    }
    if (typeof content !== 'string') return { error: `dosya okunamadı: ${where.rel}` };
    if (content.indexOf('\u0000') !== -1) return { error: `ikili dosya reddedildi: ${where.rel}` };

    const hasRange = Number.isFinite(ref.startLine) || Number.isFinite(ref.endLine);
    let body;
    let from = 1;
    let to = content.split(/\r?\n/).length;
    if (hasRange) {
      const s = sliceLines(content, ref.startLine, ref.endLine);
      body = s.text;
      from = s.from;
      to = s.to;
    } else {
      const s = sliceLines(content, 1, Number.MAX_SAFE_INTEGER);
      body = s.text;
    }
    const capped = capBytes(body, LIMITS.maxItemBytes);
    const title = hasRange ? `${where.rel}:${from}-${to}` : where.rel;
    return {
      id: `file:${where.rel}:${from}-${to}`,
      kind: 'file',
      title,
      text: capped.text,
      truncated: capped.truncated,
      source: where.rel,
      priority: this.priority,
    };
  },
};

// symbol — repo-map simgesi + tanım çevresi.
const symbolProvider = {
  id: 'symbol',
  kind: 'symbol',
  label: 'Simge',
  priority: PRIORITY.symbol,
  resolve(ref, ctx = {}) {
    const name = String((ref && ref.name) || '').trim();
    if (!name) return { error: 'simge adı boş' };
    const hits = Array.isArray(ctx.symbols) ? ctx.symbols.filter((s) => s.name === name) : [];
    if (!hits.length) return { error: `simge bulunamadı: ${name}` };
    const hit = hits[0];
    const where = resolveInside(ctx.root, hit.rel);
    if (!where.ok) return { error: `simge yolu reddedildi: ${where.reason}` };
    let content;
    try {
      content = ctx.readFile ? ctx.readFile(where.abs) : require('fs').readFileSync(where.abs, 'utf8');
    } catch {
      return { error: `simge dosyası okunamadı: ${hit.rel}` };
    }
    if (typeof content !== 'string') return { error: `simge dosyası okunamadı: ${hit.rel}` };
    if (content.indexOf('\u0000') !== -1) return { error: `ikili dosya reddedildi: ${hit.rel}` };
    const span = Number.isFinite(ref.lines) ? ref.lines : 24;
    const s = sliceLines(content, hit.line, hit.line + span - 1);
    const capped = capBytes(s.text, LIMITS.maxItemBytes);
    return {
      id: `symbol:${name}:${hit.rel}:${hit.line}`,
      kind: 'symbol',
      title: `${name} (${hit.rel}:${hit.line})`,
      text: capped.text,
      truncated: capped.truncated,
      source: hit.rel,
      priority: this.priority,
    };
  },
};

// diff — çalışma ağacı değişikliği (ctx.diff veya ctx.gitDiff()).
const diffProvider = {
  id: 'diff',
  kind: 'diff',
  label: 'Değişiklikler',
  priority: PRIORITY.diff,
  resolve(ref, ctx = {}) {
    let text = '';
    try {
      if (typeof ctx.gitDiff === 'function') text = String(ctx.gitDiff() || '');
      else if (typeof ctx.diff === 'string') text = ctx.diff;
    } catch {
      text = '';
    }
    if (!String(text).trim()) return { error: 'değişiklik yok (diff boş)' };
    const capped = capBytes(text, LIMITS.maxDiffBytes);
    return {
      id: 'diff',
      kind: 'diff',
      title: 'Çalışma ağacı değişiklikleri',
      text: capped.text,
      truncated: capped.truncated,
      source: 'git',
      priority: this.priority,
    };
  },
};

// terminal — son komut çıktısı (ctx.terminal metni).
const terminalProvider = {
  id: 'terminal',
  kind: 'terminal',
  label: 'Terminal',
  priority: PRIORITY.terminal,
  resolve(ref, ctx = {}) {
    const raw = String((ctx && ctx.terminal) || (ref && ref.text) || '');
    if (!raw.trim()) return { error: 'terminal çıktısı yok' };
    const lines = Number.isFinite(ref && ref.lines) ? ref.lines : LIMITS.maxTerminalLines;
    const body = tailLines(raw, lines);
    const capped = capBytes(body, LIMITS.maxItemBytes);
    return {
      id: 'terminal',
      kind: 'terminal',
      title: `Terminal (son ${Math.min(lines, raw.split(/\r?\n/).length)} satır)`,
      text: capped.text,
      truncated: capped.truncated,
      source: 'terminal',
      priority: this.priority,
    };
  },
};

const DEFAULT_PROVIDERS = [selectionProvider, fileProvider, symbolProvider, diffProvider, terminalProvider];

// createRegistry — sağlayıcı kaydı. Aynı id ikinci kez eklenirse ÜZERİNE yazar
// (kullanıcı kendi sağlayıcısını yerleştirebilsin) ve bunu bildirir.
function createRegistry(providers) {
  const map = new Map();
  const replaced = [];
  const list = Array.isArray(providers) && providers.length ? providers : DEFAULT_PROVIDERS;
  for (const p of list) {
    if (!p || !p.id || typeof p.resolve !== 'function') continue;
    if (map.has(p.id)) replaced.push(p.id);
    map.set(p.id, p);
  }
  return {
    replaced,
    get: (id) => map.get(id) || null,
    ids: () => [...map.keys()],
    list: () => [...map.values()].map((p) => ({ id: p.id, kind: p.kind, label: p.label, priority: p.priority })),
  };
}

const defaultRegistry = createRegistry();

// kindOf — ref türünü çöz: açık `type`, yoksa alanlardan çıkar.
function kindOf(ref) {
  if (!ref || typeof ref !== 'object') return null;
  if (ref.type) return String(ref.type);
  if (ref.text && !ref.path) return 'selection';
  if (ref.path) return 'file';
  if (ref.name) return 'symbol';
  return null;
}

// assemble — ref listesini bütçeye sığan bağlam öğelerine çevirir.
//
// Döner: { items, dropped, errors, tokens, budget, truncated }
//   items   — önceliğe göre sıralı, tekrarsız, bütçeye sığan
//   dropped — sığmayan/tekrar eden, NEDENİYLE
//   errors  — çözülemeyen ref'ler, NEDENİYLE
function assemble(refs, ctx = {}, opts = {}) {
  const budget = Number.isFinite(opts.budget) ? opts.budget : LIMITS.maxBudgetTokens;
  const registry = opts.registry || defaultRegistry;
  const list = Array.isArray(refs) ? refs : [];

  const resolved = [];
  const errors = [];
  const dropped = [];

  for (const ref of list) {
    const kind = kindOf(ref);
    if (!kind) { errors.push({ ref: String(ref), reason: 'tür belirlenemedi (path/name/text yok)' }); continue; }
    const p = registry.get(kind);
    if (!p) { errors.push({ ref: String(ref), reason: `sağlayıcı yok: ${kind}` }); continue; }
    let out;
    try {
      out = p.resolve(ref, ctx);
    } catch (e) {
      errors.push({ ref: String(ref), reason: `sağlayıcı hatası: ${(e && e.message) || e}` });
      continue;
    }
    if (!out) { errors.push({ ref: String(ref), reason: 'sağlayıcı boş sonuç' }); continue; }
    if (out.error) { errors.push({ ref: String(ref), reason: out.error }); continue; }
    resolved.push(out);
  }

  // Öncelik ↓, sonra başlık ↑ (deterministik).
  resolved.sort((a, b) => (b.priority - a.priority) || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));

  const seen = new Map();
  const items = [];
  let used = 0;
  for (const it of resolved) {
    const h = hashText(it.text);
    if (seen.has(h)) {
      dropped.push({ id: it.id, title: it.title, reason: `tekrar (${seen.get(h)} ile aynı içerik)` });
      continue;
    }
    const cost = estimateTokens(it.text) + 2;
    if (used + cost > budget) {
      dropped.push({ id: it.id, title: it.title, reason: `bütçe doldu (${used}/${budget} token)` });
      continue;
    }
    seen.set(h, it.id);
    used += cost;
    items.push({ ...it, tokens: cost });
  }

  return {
    items,
    dropped,
    errors,
    tokens: used,
    budget,
    truncated: dropped.length > 0 || items.some((i) => i.truncated),
  };
}

// toPromptBlock — bağlam öğelerini isteme girecek metne çevirir.
function toPromptBlock(items) {
  const arr = Array.isArray(items) ? items : [];
  if (!arr.length) return '';
  const lines = ['## Ekli bağlam', ''];
  for (const it of arr) {
    lines.push(`### ${it.title}`);
    if (it.truncated) lines.push('NOT: içerik tavana takıldı, kısaltıldı.');
    lines.push('');
    lines.push(it.text);
    lines.push('');
  }
  return lines.join('\n');
}

// summary — arayüz için tek satır: kaç eklendi, kaç düştü, kaç hata.
function summary(result) {
  const r = result || {};
  const items = Array.isArray(r.items) ? r.items.length : 0;
  const dropped = Array.isArray(r.dropped) ? r.dropped.length : 0;
  const errors = Array.isArray(r.errors) ? r.errors.length : 0;
  return `${items} bağlam eklendi${dropped ? `, ${dropped} düştü` : ''}${errors ? `, ${errors} hata` : ''} (${r.tokens || 0}/${r.budget || 0} token)`;
}

module.exports = {
  LIMITS,
  PRIORITY,
  estimateTokens,
  hashText,
  resolveInside,
  sliceLines,
  tailLines,
  capBytes,
  selectionProvider,
  fileProvider,
  symbolProvider,
  diffProvider,
  terminalProvider,
  DEFAULT_PROVIDERS,
  createRegistry,
  defaultRegistry,
  kindOf,
  assemble,
  toPromptBlock,
  summary,
};
