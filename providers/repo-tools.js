// reMona — kod tabanı araç köprüsü (ANA SÜREÇ).
//
// NEDEN: `repo-map.js` ve `codeindex.js` tek başına kütüphaneydi; MODEL onlara
// erişemiyordu. Sonuç: model 200 dosyalık depoda körlemesine `grep` atıyor,
// "komutu ayrıştıran yer neresi" sorusunda `parse` geçmediği için hiçbir şey
// bulamıyordu. Bu köprü ikisini TEK bir `codebase` aracının üç eylemine bağlar
// ve tarama maliyetini önbelleğe alır.
//
// SÖZLEŞME:
//   · Tarama TALEP ÜZERİNE yapılır ve `ttlMs` boyunca saklanır: her araç
//     çağrısında depoyu yeniden taramak maliyeti patlatırdı.
//   · Önbellek anahtarı KÖK'tür; farklı çalışma alanı farklı tarama.
//   · `refresh: true` önbelleği atlar (kullanıcı "yeniden tara" dediğinde).
//   · Bütçe/`topK` tavanları vardır: araç çıktısı bağlamı yiyemez.
//   · Hata durumunda ÇÖKME YOK: `{ ok: false, error }` döner.
//   · Hiçbir eylem yazmaz — bu araç salt-okunurdur (plan modunda da çalışır).
//
// Yan etki: çalışma alanını okur; süreç içi önbellek tutar.

'use strict';

const RM = require('./repo-map');
const CI = require('./codeindex');

const DEFAULT_TTL_MS = 30 * 1000;

// SUNUM TAVANLARI — araç çıktısı bağlamı ezmesin.
const LIMITS = {
  mapTokens: 1200,
  mapTokensMax: 4000,
  topK: 8,
  topKMax: 40,
  symbols: 40,
};

const cache = new Map(); // root → { at, map, index }

function now() { return Date.now(); }

// bundle — kök için harita + indeks; taze değilse yeniden kurar.
function bundle(root, opts) {
  const o = opts || {};
  const ttl = Number.isFinite(o.ttlMs) ? o.ttlMs : DEFAULT_TTL_MS;
  const key = String(root || '');
  const hit = cache.get(key);
  if (!o.refresh && hit && now() - hit.at < ttl) return hit;
  const map = RM.scan(key, o.scan || {});
  const index = CI.buildIndex(map, o.index || {});
  const entry = { at: now(), map, index };
  cache.set(key, entry);
  return entry;
}

// invalidate — bir kökün önbelleğini düşürür (düzenleme sonrası tazeleme).
function invalidate(root) {
  if (root == null) { cache.clear(); return true; }
  return cache.delete(String(root));
}

function clampInt(v, lo, hi, dflt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(lo, Math.min(hi, Math.trunc(n)));
}

// map — sıralanmış depo haritası metni (bütçeye sığan).
function map(root, args) {
  const a = args || {};
  const b = bundle(root, a);
  const budget = clampInt(a.budget_tokens, 120, LIMITS.mapTokensMax, LIMITS.mapTokens);
  const body = RM.render(b.map, { budget });
  return {
    ok: true,
    action: 'map',
    root: String(root || ''),
    files: b.index ? b.map.files.length : b.map.files.length,
    symbols: b.map.files.reduce((n, f) => n + f.symbols.length, 0),
    truncated: !!(body && body.truncated),
    text: (body && body.text) || '',
    tokens: (body && body.tokens) || 0,
  };
}

// search — yerel anlamsal arama (hash-vektör + kosinüs).
function search(root, args) {
  const a = args || {};
  const q = String(a.query == null ? '' : a.query).trim();
  if (!q) return { ok: false, action: 'search', error: 'query boş — ne aranacağını yazın.' };
  const b = bundle(root, a);
  const topK = clampInt(a.top_k, 1, LIMITS.topKMax, LIMITS.topK);
  const opts = { topK, rel: a.path_prefix ? String(a.path_prefix) : undefined };
  // min_score YALNIZ çağıran verdiyse geçirilir; verilmezse codeindex'in kendi
  // eşiği korunur.
  if (Number.isFinite(Number(a.min_score))) opts.minScore = Number(a.min_score);
  const raw = CI.search(b.index, q, opts).filter((h) => Number(h.score) > 0);
  // ALAKA EŞİĞİ: imzalı hash vektörünün bir TABAN GÜRÜLTÜSÜ var — alakasız bir
  // sorgu bile 0.1–0.25 skorla onlarca parça döndürüyordu ve "12 sonuç bulundu"
  // demek modeli yanıltıyordu. Ölçüm (fixture): gerçek sorgularda en iyi skor
  // 0.80+, ikinci 0.45+; anlamsız sorgularda en iyi 0.28'in altı. Kural:
  // en iyinin yarısından düşük olan VEYA 0.35'in altında kalan parça gösterilmez.
  // Zayıf ama gerçek bir sorgu (0.30–0.35) tamamen kaybolmasın diye en iyi üç
  // parça yine gösterilir.
  const ABS_MIN = 0.35;
  const REL_MIN = 0.5;
  const best = raw.length ? Number(raw[0].score) || 0 : 0;
  let hits = raw.filter((h) => Number(h.score) >= Math.max(ABS_MIN, best * REL_MIN));
  if (!hits.length && best >= 0.3) hits = raw.slice(0, 3);
  return {
    ok: true,
    action: 'search',
    query: q,
    count: hits.length,
    hits: hits.map((h) => ({
      file: h.rel || h.file || '',
      name: h.name || '',
      kind: h.kind || '',
      line: h.line || 0,
      score: Math.round((h.score || 0) * 1000) / 1000,
      text: String(h.text || '').split('\n').slice(0, 6).join('\n'),
    })),
  };
}

// symbols — ada göre simge arama (haritadan).
function symbols(root, args) {
  const a = args || {};
  const q = String(a.name == null ? '' : a.name).trim();
  if (!q) return { ok: false, action: 'symbols', error: 'name boş — simge adı yazın.' };
  const b = bundle(root, a);
  const found = RM.findSymbol(b.map, q, { limit: clampInt(a.limit, 1, LIMITS.symbols, LIMITS.symbols) });
  return {
    ok: true,
    action: 'symbols',
    query: q,
    count: found.length,
    hits: found.map((s) => ({ file: s.rel || s.file || '', name: s.name, kind: s.kind, line: s.line })),
  };
}

// run — `codebase` aracının tek giriş noktası.
function run(root, args) {
  const a = args || {};
  const action = String(a.action == null ? 'map' : a.action).trim().toLowerCase();
  try {
    if (action === 'map') return map(root, a);
    if (action === 'search') return search(root, a);
    if (action === 'symbols') return symbols(root, a);
    return { ok: false, error: `bilinmeyen eylem: ${action} (map | search | symbols)` };
  } catch (e) {
    return { ok: false, action, error: String((e && e.message) || e) };
  }
}

// format — araç çıktısını modelin okuyacağı metne çevirir.
function format(res) {
  if (!res || res.ok === false) return `codebase: ${(res && res.error) || 'başarısız'}`;
  if (res.action === 'map') {
    const head = `depo haritası · ${res.files} dosya · ${res.symbols} simge · ~${res.tokens} token${res.truncated ? ' (bütçe kırptı)' : ''}`;
    return res.text ? `${head}\n\n${res.text}` : `${head}\n\n(simge bulunamadı)`;
  }
  if (res.action === 'search') {
    if (!res.count) return `"${res.query}" için kod parçası bulunamadı — farklı sözcükler deneyin ya da codebase action:"symbols".`;
    return [
      `"${res.query}" için ${res.count} sonuç (anlamsal):`,
      ...res.hits.map((h) => `  ${h.file}:${h.line} · ${h.kind || '?'} ${h.name || ''} · ${h.score}`),
    ].join('\n');
  }
  if (res.action === 'symbols') {
    if (!res.count) return `"${res.query}" adında simge yok.`;
    return [
      `"${res.query}" için ${res.count} simge:`,
      ...res.hits.map((h) => `  ${h.name} (${h.kind}) — ${h.file}:${h.line}`),
    ].join('\n');
  }
  return JSON.stringify(res);
}

module.exports = {
  run,
  format,
  map,
  search,
  symbols,
  invalidate,
  bundle,
  LIMITS,
  DEFAULT_TTL_MS,
};
