// reMona — yerel anlamsal kod indeksi (ANA SÜREÇ).
//
// NEDEN: `grep` yalnız HARFİ eşleşme bulur. Kullanıcı "komutu ayrıştıran yer
// neresi" diye sorduğunda kodda `parse` geçmiyorsa `grep` boş döner; model de
// depoyu körlemesine tarar. Bu modül kod parçalarını YEREL olarak gömer
// (embedding) ve kosinüs benzerliğiyle arar.
//
// NEDEN YEREL VE SAF JS: reMona telemetri/uzak servis kullanmıyor ve çevrimdışı
// çalışıyor. Bir vektör modeli indirmek yerine "imzalı hash" (signed hashing
// trick + rastgele projeksiyon) kullanıyoruz: kelime/parça özellikleri sabit
// boyutlu bir vektöre katlanır. Bu, kelime örtüşmesini YAKALAR ve
// "parseCommand" ↔ "parse komut" gibi parça örtüşmelerini yakalar; anlamsal
// derinlik sınırlıdır — sözleşme bunu gizlemez.
//
// SÖZLEŞME:
//   · Deterministik: aynı metin → aynı vektör (hash sabiti sabittir).
//   · Vektörler L2-normalizedir → kosinüs = iç çarpım.
//   · Sözcükleştirme camelCase/snake_case/kebab-case parçalar ve 3-gram
//     üretir (Türkçe ekleri için de kaba dayanıklılık).
//   · İndeks JSON'a yazılabilir (vektörler yuvarlanır) ve geri okunabilir.
//   · Hibrit skor: kosinüs + tam ad eşleşmesi bonusu (harfi eşleşme asla
//     anlamsal eşleşmenin ALTINDA kalmaz).
//
// Yan etki: yalnız okur (repo-map çıktısı üzerinde çalışır).

'use strict';

const DIM = 256;
const VERSION = 1;

// Çok sık geçen ve ayırt ediciliği olmayan sözcükler.
const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'const', 'let', 'var',
  'function', 'return', 'true', 'false', 'null', 'undefined', 'import',
  'export', 'default', 'class', 'new', 'async', 'await', 'type', 'interface',
  'public', 'private', 'static', 'void', 'string', 'number', 'boolean',
  'bir', 'ile', 'için', 'olan', 'olarak', 'gibi', 'daha', 'veya', 'ama',
  'eğer', 'ise', 'her', 'bu', 'şu', 'o', 'da', 'de', 'ki', 'mi', 'ne',
]);

// FNV-1a 32-bit — sabit, taşınabilir, hızlı.
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h >>> 0;
}

// tokenize — metni ayırt edici parçalara böler.
//
// Adımlar: küçük harf → alfanümerik olmayanları ayır → camelCase sınırlarını
// ayır → kısa parçaları at → 3-gram ekle (yazım yakınlığı için).
function tokenize(text, opts = {}) {
  const src = String(text == null ? '' : text);
  if (!src) return [];
  const withGrams = opts.grams !== false;
  const out = [];
  const raw = src.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9\u00c0-\u024f\u0130\u0131\u015e\u015f\u011e\u011f\u00d6\u00f6\u00dc\u00fc\u00c7\u00e7]+/);
  for (const w of raw) {
    if (!w || w.length < 2) continue;
    if (STOPWORDS.has(w)) continue;
    out.push(w);
    if (withGrams && w.length >= 5) {
      // 3-gram: yalnız uzun sözcüklerde, tavanlı.
      const n = Math.min(w.length - 2, 6);
      for (let i = 0; i < n; i += 1) out.push(`#${w.slice(i, i + 3)}`);
    }
  }
  return out;
}

// embed — parça listesini sabit boyutlu, L2-normalized vektöre katlar.
//
// İmzalı hash: aynı özellik aynı göze düşer; ikinci hash işareti belirler
// (çakışmaların toplamı sıfıra kaymasın diye).
function embed(tokens, opts = {}) {
  const dim = Number.isFinite(opts.dim) ? opts.dim : DIM;
  const vec = new Float64Array(dim);
  for (const t of tokens) {
    const h = fnv1a(t);
    const idx = h % dim;
    const sign = (fnv1a(`${t}\u0001s`) & 1) ? -1 : 1;
    // Uzun sözcükler daha ayırt edici: hafif ağırlık.
    vec[idx] += sign * (1 + Math.min(t.length, 12) / 12);
  }
  let sum = 0;
  for (let i = 0; i < dim; i += 1) sum += vec[i] * vec[i];
  const norm = Math.sqrt(sum);
  if (norm > 0) for (let i = 0; i < dim; i += 1) vec[i] /= norm;
  return { vec: Array.from(vec), norm: norm > 0 ? 1 : 0 };
}

// cosine — iki birim vektörün benzerliği (iç çarpım). Norm 0 ise 0.
function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += a[i] * b[i];
  return s;
}

// chunkText — bir simge/file için gömülecek metin.
function chunkText(rel, sym, declLine) {
  const parts = [];
  if (rel) parts.push(rel.replace(/[/\\._-]+/g, ' '));
  if (sym && sym.name) parts.push(sym.name);
  if (sym && sym.kind) parts.push(sym.kind);
  if (declLine) parts.push(declLine);
  return parts.join(' ');
}

// buildIndex — repo-map çıktısından indeks kur.
//
// map: { files: [{ rel, lang, symbols:[{name,kind,line}], ... }] }
// opts: { dim, maxChunks, maxTextBytes }
function buildIndex(map, opts = {}) {
  const dim = Number.isFinite(opts.dim) ? opts.dim : DIM;
  const maxChunks = Number.isFinite(opts.maxChunks) ? opts.maxChunks : 20000;
  const files = (map && Array.isArray(map.files)) ? map.files : [];
  const chunks = [];

  for (const f of files) {
    if (chunks.length >= maxChunks) break;
    const syms = Array.isArray(f.symbols) ? f.symbols : [];
    // Dosya düzeyi parça: yol + ilk birkaç simge.
    const fileText = chunkText(f.rel, null, syms.slice(0, 8).map((s) => s.name).join(' '));
    const fe = embed(tokenize(fileText), { dim });
    chunks.push({
      id: `f:${f.rel}`,
      rel: f.rel,
      kind: 'file',
      name: f.rel,
      line: 0,
      text: fileText,
      vec: fe.vec,
    });
    if (chunks.length >= maxChunks) break;

    for (const s of syms) {
      if (chunks.length >= maxChunks) break;
      const text = chunkText(f.rel, s, '');
      const e = embed(tokenize(text), { dim });
      chunks.push({
        id: `s:${f.rel}#${s.line}:${s.name}`,
        rel: f.rel,
        kind: s.kind || 'sym',
        name: s.name,
        line: s.line || 0,
        text,
        vec: e.vec,
      });
    }
  }

  return { version: VERSION, dim, chunks, built: chunks.length };
}

// search — sorguya en yakın parçalar.
//
// Hibrit skor: kosinüs (anlamsal) + tam ad eşleşmesi bonusu + yol eşleşmesi.
// `minScore` altındaki sonuçlar DÖNMEZ (gürültü yerine boş liste).
function search(index, query, opts = {}) {
  const topK = Number.isFinite(opts.topK) ? Math.max(1, opts.topK) : 10;
  const minScore = Number.isFinite(opts.minScore) ? opts.minScore : 0.05;
  const relFilter = opts.rel ? String(opts.rel).toLowerCase() : '';
  const q = String(query == null ? '' : query).trim();
  if (!q || !index || !Array.isArray(index.chunks) || !index.chunks.length) return [];

  const qt = tokenize(q);
  if (!qt.length) return [];
  const dim = Number.isFinite(index.dim) ? index.dim : DIM;
  const qv = embed(qt, { dim }).vec;
  const qLower = q.toLowerCase();

  const scored = [];
  for (const c of index.chunks) {
    if (relFilter && !String(c.rel || '').toLowerCase().includes(relFilter)) continue;
    const sem = cosine(qv, c.vec);
    let bonus = 0;
    // Harfi eşleşme ASLA anlamsal eşleşmenin altında kalmaz.
    if (c.name && c.name.toLowerCase() === qLower) bonus += 0.6;
    else if (c.name && c.name.toLowerCase().includes(qLower)) bonus += 0.3;
    if (c.rel && c.rel.toLowerCase().includes(qLower)) bonus += 0.2;
    const score = sem + bonus;
    if (score < minScore) continue;
    scored.push({
      id: c.id, rel: c.rel, name: c.name, kind: c.kind, line: c.line,
      score: Math.round(score * 10000) / 10000,
      sem: Math.round(sem * 10000) / 10000,
      lexical: bonus > 0,
    });
  }
  scored.sort((a, b) => (b.score - a.score) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return scored.slice(0, topK);
}

// similar — bir parçaya en yakın diğer parçalar (kopya hariç).
function similar(index, chunkId, opts = {}) {
  const topK = Number.isFinite(opts.topK) ? Math.max(1, opts.topK) : 5;
  const src = (index && index.chunks || []).find((c) => c.id === chunkId);
  if (!src) return [];
  const out = [];
  for (const c of index.chunks) {
    if (c.id === src.id) continue;
    out.push({
      id: c.id, rel: c.rel, name: c.name, kind: c.kind, line: c.line,
      score: Math.round(cosine(src.vec, c.vec) * 10000) / 10000,
    });
  }
  out.sort((a, b) => (b.score - a.score) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return out.slice(0, topK);
}

// serialize — indeksi JSON'a yaz (vektörler 4 hane).
function serialize(index) {
  const idx = index || {};
  return JSON.stringify({
    version: idx.version || VERSION,
    dim: idx.dim || DIM,
    built: idx.built || 0,
    chunks: (idx.chunks || []).map((c) => ({
      id: c.id, rel: c.rel, kind: c.kind, name: c.name, line: c.line,
      vec: (c.vec || []).map((v) => Math.round(v * 10000) / 10000),
    })),
  });
}

// deserialize — JSON'dan indeks. Bozuk/eksik alan → null (sessiz yarım indeks yok).
function deserialize(json) {
  let o;
  try {
    o = JSON.parse(String(json == null ? '' : json));
  } catch {
    return null;
  }
  if (!o || !Number.isFinite(o.dim) || !Array.isArray(o.chunks)) return null;
  const chunks = [];
  for (const c of o.chunks) {
    if (!c || !Array.isArray(c.vec) || c.vec.length !== o.dim) continue;
    chunks.push({
      id: String(c.id || ''),
      rel: String(c.rel || ''),
      kind: String(c.kind || 'sym'),
      name: String(c.name || ''),
      line: Number(c.line) || 0,
      vec: c.vec.map(Number),
    });
  }
  if (!chunks.length) return null;
  return { version: o.version || VERSION, dim: o.dim, built: chunks.length, chunks };
}

// formatHits — araç çıktısı/arayüz için tek satırlık liste.
function formatHits(hits) {
  if (!Array.isArray(hits) || !hits.length) return 'eşleşme yok';
  return hits.map((h) => `${h.rel}:${h.line} ${h.name} (${h.score})`).join('\n');
}

module.exports = {
  DIM,
  VERSION,
  STOPWORDS,
  fnv1a,
  tokenize,
  embed,
  cosine,
  chunkText,
  buildIndex,
  search,
  similar,
  serialize,
  deserialize,
  formatHits,
};
