// reMona — arama sonuçlarını birleştirme ve sıralama (RRF).
//
// Neden ayrı dosya: `search.js` bugüne kadar yalnız TEK sorgunun TEK arka uçtan
// gelen listesini döndürüyordu (`dedupeResults` + `interleave`). Çok sorgulu
// yola (S3 planı → `searchMany`) geçildiğinde aynı sayfa birden çok grupta
// çıkar ve "hangi sonuç önce" sorusu ölçülebilir bir kurala bağlanmak zorundadır.
// GPT Researcher ve Perplexica bunu kaynak başına puanla yapar; burada aynı iş
// **Reciprocal Rank Fusion** ile yapılır.
//
// RRF: `score = Σ 1/(k + rank)`, k = 60 (literatürdeki olağan değer). Sebep:
// farklı arka uçların ham puanları karşılaştırılamaz (harici arama 0..1, SearXNG 0..10),
// ama SIRALAMALARI karşılaştırılabilir. RRF yalnız sırayı kullanır, bu yüzden
// ölçek uyumsuzluğu sorun olmaz.
//
// Bağımlılık yok; saf fonksiyonlar. Ağa çıkmaz, Electron'a dokunmaz.

'use strict';

const crypto = require('crypto');

const RRF_K = 60;
// Uzlaşma bonusu: iki BAĞIMSIZ grup aynı sayfayı bulduysa bu, tek grubun
// bulmasından güçlü bir sinyaldir (bağımsız doğrulama). S8'in "kaç bağımsız
// host" ölçüsü de bu alanın ham verisini kullanır.
const AGREEMENT_BONUS = 0.12;
// Host çeşitliliği: aynı alan adından 4+ sonuç modele yeni bilgi katmaz,
// bağlam bütçesini yer. Çıktı (modele giden liste) içinde alan adı başına en
// çok bu kadar sonuç. Plan "ilk 10 içinde" diyor; çıktının kendisi zaten
// `limit` (8..20) kadardır, yani tavan doğrudan görünen pencereye uygulanır.
// Fazlası düşürülür: kuyruğa atmak onu yine modele göstermek olurdu.
// Tam listeyi isteyen çağıran `perHost` yükseltir.
const HOST_CAP = 3;
const DEFAULT_LIMIT = 20;

// İzleme parametreleri: aynı sayfanın farklı "URL"lerle iki kez gelmesinin en
// sık sebebi. Sıralama/dedupe için bunlar sayfa kimliğinin parçası DEĞİLDİR.
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'ref', 'ref_src', 'referrer', 'source', 'fbclid', 'gclid', 'msclkid', 'yclid',
  'mc_cid', 'mc_eid', 'igshid', 'spm', '_ga', '_gl', 'wt_mc', 'at_medium', 'at_campaign',
]);

/**
 * normalizeUrl — dedupe anahtarı. Sondaki eğik çizgi, `#fragment` ve izleme
 * parametreleri atılır; alan adı `www.` olmadan ve küçük harfle yazılır.
 *
 * Not: tüm URL küçük harfe çevrilir. Yol büyük/küçük harfe duyarlı olabilir,
 * ama bugünkü `dedupeResults` da böyle davranıyor ve amaç kimlik karşılaştırması;
 * iki gerçekten farklı sayfanın yalnız harf farkıyla ayrışması çok nadir bir durum.
 */
function normalizeUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { return s.toLowerCase(); }
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) u.searchParams.delete(key);
  }
  u.hostname = u.hostname.replace(/^www\./, '').toLowerCase();
  return u.href.replace(/\/+$/, '').toLowerCase();
}

/**
 * snippetFp — özet parmak izi (sha1, ilk 200 karakter). Aynı içeriğin farklı
 * alan adlarında (ayna/çeviri siteleri) görünmesini yakalar. Çok kısa özetler
 * kanıt sayılmaz: 40 karakterin altındaki ortak bir cümle iki ayrı sayfayı
 * yanlışlıkla birleştirebilir.
 */
function snippetFp(snippet) {
  const t = String(snippet == null ? '' : snippet).replace(/\s+/g, ' ').trim().slice(0, 200).toLowerCase();
  if (t.length < 40) return '';
  return crypto.createHash('sha1').update(t).digest('hex');
}

/** Hafif kaynak ağırlığı: birincil kaynakları (doküman/resmî/kod) hafifçe öne alır. */
function weightOf(host, tech) {
  const h = String(host == null ? '' : host).toLowerCase();
  let w = 0;
  if (/^docs\./.test(h) || /\.gov$/.test(h) || /\.edu$/.test(h) || h === 'github.com' || h.endsWith('.github.io')) w += 0.1;
  if (tech && (h === 'stackoverflow.com' || h.endsWith('.stackexchange.com'))) w += 0.1;
  return w;
}

/**
 * dedupeResults — TEK listeyi sırayı koruyarak tekilleştirir. (S4'te
 * `search.js`ten buraya taşındı; `search.js` uyumluluk için yeniden dışa açar.)
 * Anahtar: alan adı + yol (sorgu dizesi HARİÇ) — bugünkü davranış korunur.
 */
function dedupeResults(list, limit = DEFAULT_LIMIT) {
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || !/^https?:/i.test(r.url || '')) continue;
    let key = '';
    try {
      const u = new URL(r.url);
      key = (u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, '')).toLowerCase();
    } catch { key = r.url; }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...r, host: r.host || hostOf(r.url) });
    if (out.length >= limit) break;
  }
  return out;
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

/**
 * fuse — grupları ([{query, source, results}]) tek sıralı listeye indirir.
 *
 * `opts`: { limit, tech, perHost, window }
 *
 * İki ayrı yol vardır ve bu bilinçlidir:
 *   • **Tek grup** (bugünkü tek sorgu akışı): arama motorunun kendi sıralaması
 *     AYNEN korunur. Ağırlık ve çeşitlilik kuralları uygulanmaz — çünkü tek bir
 *     motorun sıralaması zaten kendi doğruluk ölçüsüdür ve burada yeniden
 *     sıralamak regresyon olurdu (`check:searchrank` (e) iddiası bunu kilitler).
 *   • **Çok grup** (çok sorgu / çok arka uç): RRF + uzlaşma bonusu + ağırlıklar,
 *     ardından alan adı çeşitliliği tavanı.
 */
function fuse(groups, opts = {}) {
  const limit = Math.max(1, Number(opts.limit) || DEFAULT_LIMIT);
  const perHost = Math.max(1, Number(opts.perHost) || HOST_CAP);
  const tech = !!opts.tech;
  const usable = (Array.isArray(groups) ? groups : [])
    .map((g) => ({ query: String((g && g.query) || ''), results: Array.isArray(g && g.results) ? g.results.filter((r) => r && /^https?:/i.test(String(r.url || ''))) : [] }))
    .filter((g) => g.results.length);

  if (!usable.length) return [];
  if (usable.length === 1) {
    return dedupeResults(usable[0].results, limit).map((r, i) => ({
      ...r,
      score: Number((1 / (RRF_K + i + 1)).toFixed(4)),
      seenBy: 1,
    }));
  }

  const recs = new Map();
  const byFp = new Map();
  for (let gi = 0; gi < usable.length; gi++) {
    let rank = 0;
    for (const r of usable[gi].results) {
      rank++;
      const key = normalizeUrl(r.url);
      const fp = snippetFp(r.snippet);
      let rec = recs.get(key);
      if (!rec && fp && byFp.has(fp)) rec = byFp.get(fp);   // ayna sayfa: aynı içerik, başka adres
      if (!rec) {
        rec = { url: String(r.url), title: '', snippet: '', host: '', best: rank, score: 0, seen: new Set() };
        recs.set(key, rec);
        if (fp) byFp.set(fp, rec);
      }
      rec.seen.add(gi);
      rec.score += 1 / (RRF_K + rank);
      if (!rec.title && r.title) rec.title = String(r.title);
      if (!rec.snippet && r.snippet) rec.snippet = String(r.snippet);
      if (!rec.host) rec.host = String(r.host || hostOf(r.url));
      if (r.published && !rec.published) rec.published = r.published;
    }
  }

  const ranked = [...recs.values()];
  for (const r of ranked) {
    r.seenBy = r.seen.size;
    r.score += AGREEMENT_BONUS * Math.max(0, r.seenBy - 1) + weightOf(r.host, tech);
  }
  // Eşit puanda: önce ilk görüldüğü sıra, sonra URL — çıktı deterministik olsun.
  ranked.sort((a, b) => (b.score - a.score) || (a.best - b.best) || a.url.localeCompare(b.url));

  const out = [];
  const hostCount = new Map();
  for (const r of ranked) {
    if (out.length >= limit) break;
    const h = String(r.host || '').toLowerCase();
    const n = hostCount.get(h) || 0;
    if (n >= perHost) continue;
    hostCount.set(h, n + 1);
    out.push(r);
  }

  return out.slice(0, limit).map((r) => ({
    url: r.url,
    title: r.title,
    snippet: r.snippet,
    host: r.host,
    ...(r.published ? { published: r.published } : {}),
    score: Number(r.score.toFixed(4)),
    seenBy: r.seenBy,
  }));
}

module.exports = {
  fuse,
  dedupeResults,
  normalizeUrl,
  snippetFp,
  weightOf,
  RRF_K,
  HOST_CAP,
  TRACKING_PARAMS,
};
