// reMona — uygulama kendi web araması (ANA SÜREÇ).
//
// Neden ayrı dosya: "arama her yerde açık" kuralı bir model yeteneğine
// bağlı OLMAMALIDIR. Bu modül, sağlayıcının yerleşik (native) araması
// olmayan her model için aramayı uygulamanın kendi altyapısı sağlar:
//   web_search → sonuç listesi (başlık + url + özet)
//   web_fetch  → bir sayfayı okunur metne çevirir (HTML → metin)
// İki yol da aynı `sources` kaydını üretir; kaynak paneli ve atıf çipleri
// `search_sources` çerçevesiyle aynı biçimi paylaşır.
//
// Sağlayıcının KENDİ yerleşik araması varsa (Ayarlar → Model ayarları →
// Model yetenekleri → "Yerleşik web araması" işaretli) arama O sağlayıcının
// kendi aramasına gider; bu dosya o yolda devreye girmez.
//
// ── Arama arka uçları ────────────────────────────────────────────────────────
// Arama motorları kazımayı (scraping) engeller ve bot doğrulama sayfası döner.
// Bu yüzden HTML arama sayfası kazınmaz; sırayla şu temiz katmanlar denenir:
//
//   1. Kullanıcının kendi özel arama ucu (`customSearchUrl` + isteğe bağlı anahtar)
//   2. Kullanıcının kendi SearXNG meta-arama sunucusu (`searxngUrl`)
//   3. Anahtarsız açık bilgi katmanı → Wikipedia, Stack Exchange (resmî API)
//
// Güvenlik: model, araç döngüsünün web_search/web_fetch araçlarına denk bir
// ağ yüzeyi kazanır. Bu yüzden her adres SSRF denetiminden geçer —
// yerel/özel/bağlantı-yerel adresler reddedilir ve yönlendirme zinciri
// de yeniden denetlenir. Aksi hâlde model, `http://127.0.0.1:…/health`
// gibi yerel bir ucu okuyup oturum bilgisini sohbete dökebilirdi.
'use strict';

const dns = require('dns');
const zlib = require('zlib');
const path = require('path');
const { URL } = require('url');

// Arama/getirme tavanları: model bunları zorlasa da uygulama sınırı sabittir.
const FETCH_TIMEOUT_MS = 15000;
const FETCH_MAX_BYTES = 2 * 1024 * 1024;   // indirilen ham gövde tavanı
const TEXT_MAX_CHARS = 40000;              // modele verilen metin tavanı
const SEARCH_RESULT_LIMIT = 8;             // bir sorguda dönen sonuç
const SEARCH_TURNS_MAX = 5;                // sohbet arama döngüsü tur tavanı
// S3: çok sorgulu yolun tavanı. Alt sorgu patlaması kotayı yakmasın diye 4.
const SEARCH_PLAN_MAX_QUERIES = 4;

// ── SSRF koruması ──────────────────────────────────────────────────────────

// isPrivateIPv4 — RFC1918 + karşı-doküman + benzerleri (loopback/link-local/
// CGNAT/multicast/benchmark). Dotted-quad olarak karşılaştırılır.
function isPrivateIPv4(ip) {
  const p = String(ip).split('.').map((n) => Number(n));
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true; // ayrıştırılamadı → güvenli taraf
  const [a, b] = p;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;           // link-local (bulut metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true;           // RFC1918
  if (a === 192 && b === 0) return true;             // IETF protokol atamaları
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true;// benchmark
  if (a >= 224) return true;                         // multicast + rezerve
  return false;
}

function isPrivateIPv6(ip) {
  const s = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!s.includes(':')) return false;
  if (s === '::' || s === '::1') return true;
  // IPv4-eşleme (::ffff:127.0.0.1) ve gömülü IPv4 biçimleri
  const v4 = s.match(/(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (v4) return isPrivateIPv4(v4[1]);
  const head = s.split(':')[0];
  if (/^f[cd][0-9a-f]{0,2}$/.test(head)) return true;  // fc00::/7 (ULA)
  if (/^fe[89ab][0-9a-f]?$/.test(head)) return true;    // fe80::/10 (link-local)
  if (/^ff[0-9a-f]{0,2}$/.test(head)) return true;      // ff00::/8 (multicast)
  return false;
}

// assertPublicHost — ad çözümlemesi SONRASI denetim: DNS kısayolları (örn.
// `localtest.me` → 127.0.0.1) ancak böyle yakalanır.
async function assertPublicHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new Error('adres boş');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`yerel adrese erişilemez (SSRF koruması): ${host}`);
  }
  let addrs;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    addrs = [{ address: host, family: 4 }];
  } else if (host.includes(':')) {
    addrs = [{ address: host, family: 6 }];
  } else {
    addrs = await new Promise((resolve, reject) => {
      dns.lookup(host, { all: true, verbatim: true }, (err, list) => {
        if (err) reject(err); else resolve(list || []);
      });
    });
  }
  if (!addrs.length) throw new Error(`adres çözümlenemedi: ${host}`);
  for (const a of addrs) {
    const priv = a.family === 6 ? isPrivateIPv6(a.address) : isPrivateIPv4(a.address);
    if (priv) throw new Error(`yerel/özel adrese erişilemez (SSRF koruması): ${host} → ${a.address}`);
  }
  return addrs[0].address;
}

// safeHttpUrl — yalnız http/https, kimlik/port normalizasyonu ile. Reddedilen
// şemalar: file:, data:, ftp:, javascript: … (model bunları `web_fetch`'e
// yazabilir).
function safeHttpUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error('geçersiz adres'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`yalnız http/https adresleri desteklenir (reddedildi: ${u.protocol}//)`);
  }
  if (!u.hostname) throw new Error('adresde alan adı yok');
  u.hash = '';
  return u;
}

// ── HTTP (yönlendirme zinciri denetimli) ───────────────────────────────────

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36';

// httpRequest — SSRF denetimli istek. Yönlendirme (Location) otomatik
// İZLENMEZ: her atlama yeniden denetlenir (aksi hâlde açık adres →
// 127.0.0.1 kaçışı). Metot POST'a da izin verilir (gövdeli arama uçları).
//
// `opts.allowOrigin` — DAR ve açık rızalı yerel istisna (S1, SearXNG):
//   { origin: 'http://127.0.0.1:8080', path: '/search' }
// Kullanıcının KENDİ meta-arama sunucusu genelde `127.0.0.1`de çalışır ve
// `assertPublicHost` onu haklı olarak reddeder. İstisna yalnızca:
//   • tam origin eşleşmesi (şema + host + port),
//   • TAM `/search` yolu,
//   • yönlendirme YOK (3xx gelirse istek durur — istisna başka adrese taşınamaz)
// koşullarında geçerlidir. Başka hiçbir çağrı (sayfa okuma, diğer arka uçlar,
// `web_fetch`) bu bayrağı GÖRMEZ; negatif testi `check:searxng` (c) tutar.
async function httpRequest(url, opts = {}) {
  const exception = opts.allowOrigin && opts.allowOrigin.origin && opts.allowOrigin.path ? opts.allowOrigin : null;
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    const u = safeHttpUrl(current);
    const exempt = !!exception && u.origin === exception.origin && u.pathname === exception.path;
    if (!exempt) await assertPublicHost(u.hostname);
    const headers = {
      'User-Agent': UA,
      Accept: opts.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'tr,en;q=0.9,en-US;q=0.8',
      // Stack Overflow gibi siteler bot koruması için Accept-Encoding'i ve
      // tipik tarayıcı başlıklarını arar; "identity" yerine bunları göndermek
      // alınan 403'ü (sayfa okunamadı) gideriyor.
      'Accept-Encoding': 'gzip, deflate, br',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1',
      'Cache-Control': opts.method === 'POST' ? 'no-store' : 'max-age=0',
    };
    if (opts.headers) Object.assign(headers, opts.headers);
    let body;
    if (opts.method === 'POST' && opts.body != null) {
      headers['Content-Type'] = opts.contentType || 'application/x-www-form-urlencoded';
      body = opts.body;
    }
    const res = await fetch(u, { method: opts.method || 'GET', redirect: 'manual', signal: opts.signal, headers, body });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      // Yerel istisna yönlendirmeyi İZLEMEZ: aksi hâlde istisna, kullanıcının
      // kaydettiği origin'den başka bir adrese (ör. 169.254.x metadata ucu)
      // taşınabilirdi.
      if (exempt) throw new Error('yerel arama ucu yönlendirdi (istisna yalnız /search yolunda geçerli) — izlenmedi');
      try { current = new URL(res.headers.get('location'), u).href; } catch { throw new Error('yönlendirme adresi geçersiz'); }
      continue;
    }
    // Gövde SINIRLI okunur: sayfa 2 MB'tan sonra kullanılmadığı için tamamını
    // indirmek (20 MB'lık HTML/PDF'te) web_fetch/web_search'ü gereksiz bekletir.
    // Akış tampon dolunca iptal edilir; ağ trafiği de boşa gitmez.
    const maxBytes = opts.maxBytes || FETCH_MAX_BYTES;
    const buf = await readCapped(res, maxBytes);
    // `headers` yanıtla BİRLİKTE döner: hız sınırı soğuması (429 → retry-after)
    // yalnız başlıklardan hesaplanabilir.
    return { ok: res.ok, status: res.status, url: u.href, body: buf, ctype: res.headers.get('content-type') || '', headers: res.headers };
  }
  throw new Error('çok fazla yönlendirme');
}

/** Yanıt gövdesini en çok `maxBytes` bayt okuyup akışı kapatır. */
async function readCapped(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.length) continue;
      const room = maxBytes - size;
      chunks.push(value.length > room ? value.subarray(0, room) : value);
      size += Math.min(value.length, room);
    }
  } finally {
    try { await reader.cancel(); } catch { /* akış zaten kapanmış */ }
  }
  return Buffer.concat(chunks, size);
}

// decodeBody — sunucu sıkıştırma uçları (fetch zaten çözer; yine de savunma).
function decodeBody(buf, ctype) {
  const enc = String(ctype || '').toLowerCase();
  try {
    if (enc.includes('br') || (enc === '' && buf.length > 2 && buf[0] === 0x1b && buf[1] === 0x4d && buf[2] === 0x28)) {
      return zlib.brotliDecompressSync(buf).toString('utf8');
    }
    if (enc.includes('gzip') || (enc === '' && buf[0] === 0x1f && buf[1] === 0x8b)) {
      return zlib.gunzipSync(buf).toString('utf8');
    }
    if (enc.includes('deflate')) return zlib.inflateSync(buf).toString('utf8');
  } catch { /* bozuk sıkıştırma → ham baytlar */ }
  return buf.toString('utf8');
}

// ── HTML → okunur metin ───────────────────────────────────────────────────

// S5/S6: gövde seçimi ve Markdown üretimi ayrı dosyaya taşındı
// (`providers/readability.js`). `htmlToText` burada KALIR: Stack Exchange ve
// Wikipedia özetleri gibi kısa parçalar için hâlâ doğru araç, ve dışa açılan
// sözleşmesi (websearch-check) değişmemeli.
const { extractContent: extractReadable, clipMarkdown } = require('./readability');

// S4: sıralama ve tekrar ayıklama ayrı dosyaya taşındı
// (`providers/search-rank.js`). `dedupeResults` buradan YENİDEN dışa açılır:
// dışa açılan ad listesi `websearch-check` tarafından ölçülüyor, isim kaybolmaz.
const { fuse, dedupeResults } = require('./search-rank');

// S3: sorgu planı (yeniden yazma + alt sorgular). Deterministik heuristik;
// LLM yolu yalnız `opts.llm` verildiğinde (derin araştırma / akıllı sorgu)
// devreye girer ve hata/zaman aşımında heuristiğe düşer.
const { plan: planQuery, planWithLlm, queriesOf } = require('./search-plan');

// S11: önbellek (SORGU 10 dk + SAYFA 24 sa). Diske yalnız ÇIKARILMIŞ metin
// yazılır, ham HTML ve ham sorgu asla (bkz. `search-cache.js`).
const { createSearchCache, searchKey, canonicalUrl } = require('./search-cache');

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'",
  hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
};

function decodeEntities(s) {
  return String(s || '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, code) => {
    const key = String(code).toLowerCase();
    if (ENTITIES[key] !== undefined) return ENTITIES[key];
    if (key[0] === '#') {
      const n = key[1] === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      if (Number.isFinite(n) && n > 0 && n <= 0x10ffff) {
        try { return String.fromCodePoint(n); } catch { return m; }
      }
    }
    return m;
  });
}

// htmlToText — betikler/üslublar ayıklanır, blok etiketleri satır sonuna
// çevrilir; modele ham HTML vermiyoruz (token israfı + yanıltıcı içerik).
function htmlToText(html) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  s = s.replace(/<(script|style|noscript|svg|canvas|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<(nav|aside|footer|form)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|pre|ul|ol|table|header|main|figure|figcaption)\s*>/gi, '\n');
  s = s.replace(/<li\b[^>]*>/gi, '\n- ');
  s = s.replace(/<h([1-6])\b[^>]*>/gi, (_, n) => '\n\n' + '#'.repeat(Number(n)) + ' ');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s);
  s = s.replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function extractTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html || '');
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}

// dedupeResults — `providers/search-rank.js`e taşındı (S4). Tek listeyi sırayı
// koruyarak tekilleştirir; tek gruplu yolun regresyon sözleşmesi oradadır.

// interleave — iki sonuç kümesini dönüşümlü dizer (a,b,a,b,…). Ek indeksin
// (örn. Stack Exchange) sonuçları sıralamada GÖRÜNÜR olsun diye gerekir: sona
// eklenen sonuçlar, sonraki adımdaki sonuç sınırında sessizce kırpılır.
function interleave(a, b) {
  const out = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i]) out.push(a[i]);
    if (b[i]) out.push(b[i]);
  }
  return out;
}

// ── arama arka uçları (sırayla denenir) ───────────────────────────────────

// Her arka uç: async (query, opts, ctrl) → {results, source} | null.
// null = "bu arka uç işe yaramadı, sıradakine geç".

// backendCustomSearch — kullanıcının kendi yapılandırdığı JSON/MCP arama ucu.
async function backendCustomSearch(query, opts, ctrl) {
  const base = searxngBase(opts.customSearchUrl);
  if (!base) return null;
  const key = String(opts.customSearchKey || '').trim();
  const headers = key ? { Authorization: `Bearer ${key}` } : {};
  const u = new URL(base.href);
  u.searchParams.set('q', query);
  u.searchParams.set('limit', String(SEARCH_RESULT_LIMIT));
  const res = await httpRequest(u.href, {
    signal: ctrl.signal,
    accept: 'application/json, text/event-stream',
    maxBytes: MCP_MAX_BYTES,
    headers,
    allowOrigin: { origin: base.origin, path: base.pathname },
  });
  if (res.status === 429) throw rateLimitError(res);
  if (!res.ok) return null;
  const text = decodeBody(res.body, res.ctype);
  let j = safeJson(text);
  if (j && j.result) j = safeJson(mcpText(j.result)) || j.result;
  if (!j) {
    const rpcRes = mcpParseResult(text);
    j = (rpcRes && rpcRes.structuredContent) || safeJson(mcpText(rpcRes));
  }
  const items = j && Array.isArray(j.results)
    ? j.results
    : (j && Array.isArray(j.items) ? j.items : (j && j.web && Array.isArray(j.web.results) ? j.web.results : []));
  const results = items.map((r) => ({
    title: decodeEntities(String((r && r.title) || '')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
    url: String((r && (r.url || r.link)) || ''),
    snippet: decodeEntities(String((r && (r.snippet || r.description || r.content)) || '')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 400),
    host: hostOf(r && (r.url || r.link)),
  })).filter((r) => r.url);
  return results.length ? { results, source: 'Custom Search' } : null;
}

// Stack Exchange — resmî, anahtarsız, geliştirici/teknik sorular için güçlü.
// Hız sınırına takılmamak için tek site ve az sayfa.
//
// `filter=withbody` kritik: gövdesiz istekte sonuçların ÖZETİ BOŞ gelir ve
// model elinde sadece başlıklar kalır. Gövde HTML'den metne çevrilip kısaltılır.
async function backendStackExchange(query, opts, ctrl) {
  const site = String(opts.seSite || 'stackoverflow').trim();
  const url = `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(query)}` +
    `&site=${encodeURIComponent(site)}&pagesize=${SEARCH_RESULT_LIMIT}&filter=withbody`;
  const res = await httpRequest(url, { signal: ctrl.signal, accept: 'application/json' });
  if (!res.ok) return null;
  const j = JSON.parse(res.body.toString('utf8'));
  const items = Array.isArray(j.items) ? j.items : [];
  const results = items.map((r) => ({
    // Başlık ve gövde API'de HTML-kodludur (&#039; gibi): decodeEntity yerine
    // düz silmek, "I&#039;m"ı "I m" yapıyordu. Etiketler atılır, sonra GERÇEK
    // karakterler çözülür.
    title: decodeEntities(String(r.title || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(),
    url: String(r.link || ''),
    snippet: r.body ? htmlToText(String(r.body)).replace(/\s+/g, ' ').trim().slice(0, 400) : '',
    host: hostOf(r.link),
  }));
  return results.length ? { results, source: 'Stack Exchange' } : null;
}

// Wikipedia arama API — resmî, anahtarsız, genel bilgi. Kısa özet için
// `prop=extracts|exintro` ile açıklama çekilir.
async function backendWikipedia(query, opts, ctrl) {
  const lang = /[çğıöşü]/i.test(query) ? 'tr' : 'en';
  const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${SEARCH_RESULT_LIMIT}&format=json&origin=*`;
  const res = await httpRequest(url, { signal: ctrl.signal, accept: 'application/json' });
  if (!res.ok) return null;
  const j = JSON.parse(res.body.toString('utf8'));
  const items = Array.isArray(j.query && j.query.search) ? j.query.search : [];
  const results = items.map((r) => ({
    title: String(r.title || ''),
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(String(r.title || '').replace(/ /g, '_'))}`,
    snippet: decodeEntities(String(r.snippet || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 300),
    host: `${lang}.wikipedia.org`,
  }));
  return results.length ? { results, source: `Wikipedia (${lang})` } : null;
}

// ── MCP yanıt yardımcıları & hız sınırı soğuması ──────────────────────────
const MCP_MAX_BYTES = 256 * 1024;

// mcpParseResult — JSON-RPC yanıtından `result` alanını çıkarır. Yanıt düz
// JSON olabilir ya da SSE çerçevesi (`event: message` + `data: {...}`).
function mcpParseResult(text) {
  const parse = (s) => {
    try {
      const j = JSON.parse(s);
      return j && j.result ? j.result : undefined;
    } catch { return undefined; }
  };
  const trimmed = String(text || '').trim();
  if (trimmed.startsWith('{')) { const direct = parse(trimmed); if (direct) return direct; }
  for (const line of trimmed.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const data = parse(line.slice(6));
    if (data) return data;
  }
  return undefined;
}

// mcpText — `result.content[]` içindeki ilk metin bloğu.
function mcpText(result) {
  const content = result && Array.isArray(result.content) ? result.content : [];
  const item = content.find((c) => c && c.type === 'text' && typeof c.text === 'string');
  return item ? item.text : '';
}

function safeJson(text) {
  try {
    const j = JSON.parse(String(text || ''));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

// rateLimitError — 429'u diğer başarısızlıklardan AYIRIR: soğuma rotasyonu
// yalnız gerçek hız sınırında devreye girer.
function rateLimitError(res) {
  const e = new Error(`HTTP ${res.status}`);
  e.rateLimited = true;
  e.retryAfter = res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : '';
  return e;
}

// ── hız sınırı soğuması ───────────────────────────────────────────────────
const cooldowns = new Map();          // uç adı → soğuma bitişi (ms)
const COOLDOWN_DEFAULT_MS = 60000;

function cooldownMs(retryAfter, now) {
  const v = String(retryAfter == null ? '' : retryAfter).trim();
  if (!v) return COOLDOWN_DEFAULT_MS;
  const secs = Number(v);
  if (Number.isFinite(secs)) return secs >= 0 ? secs * 1000 : COOLDOWN_DEFAULT_MS;
  const date = Date.parse(v);
  return Number.isFinite(date) ? Math.max(0, date - now) : COOLDOWN_DEFAULT_MS;
}

// ── SearXNG (kullanıcının kendi meta-arama sunucusu) ──────────────────────
// Kullanıcı kendi sunucusunu kaydettiğinde açık bilgi uçlarından ÖNCE denenir.
//
// `format=json` SearXNG'de VARSAYILAN KAPALIDIR (`settings.yml` →
// `search.formats`). Kapalıysa uç HTML döndürür; o zaman arka uç sessizce
// atlanır ve hata listesine SEBEBİ yazılır (kullanıcı Ayarlar'dan düzeltir).
const TURKISH_RE = /[çğıöşü]/i;

/** searxngBase — kayıtlı adresi normalize eder; geçersizse null (istek atılmaz). */
function searxngBase(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  u.hash = '';
  u.search = '';
  return u;
}

/**
 * searxngTarget — arama ucunun tam adresi + istisna tanımı. Çağıran ile kapı
 * AYNI fonksiyondan okur: yol/istisna ikinci bir yerde tekrar yazılmaz.
 */
function searxngTarget(base, query, language) {
  const path = base.pathname.replace(/\/+$/, '') + '/search';
  const u = new URL(base.href);
  u.pathname = path;
  u.search = '';
  u.searchParams.set('q', query);
  u.searchParams.set('format', 'json');
  u.searchParams.set('categories', 'general');
  u.searchParams.set('safesearch', '0');
  if (language) u.searchParams.set('language', language);
  return { url: u.href, allowOrigin: { origin: base.origin, path } };
}

async function backendSearxng(query, opts, ctrl) {
  const base = searxngBase(opts.searxngUrl);
  if (!base) return null;
  const language = String(opts.language || '').trim() || (TURKISH_RE.test(query) ? 'tr' : 'en');
  const target = searxngTarget(base, query, language);
  const res = await httpRequest(target.url, {
    signal: ctrl.signal,
    accept: 'application/json',
    maxBytes: MCP_MAX_BYTES,
    allowOrigin: target.allowOrigin,
  });
  if (res.status === 429) throw rateLimitError(res);
  if (!res.ok) return null;
  if (!/json/i.test(String(res.ctype || ''))) {
    throw new Error('JSON biçimi kapalı — settings.yml → search.formats: [html, json] olmalı');
  }
  let j;
  try { j = JSON.parse(decodeBody(res.body, res.ctype)); } catch { return null; }
  const items = Array.isArray(j && j.results) ? j.results : [];
  const results = items.map((r) => ({
    title: decodeEntities(String((r && r.title) || '')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
    url: String((r && r.url) || ''),
    snippet: decodeEntities(String((r && r.content) || '')).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 400),
    host: hostOf(r && r.url),
    published: r && r.publishedDate && Number.isFinite(Date.parse(r.publishedDate)) ? Date.parse(r.publishedDate) : undefined,
  })).filter((r) => r.url);   // adressiz kayıt modele yararsızdır: fetch edilemez
  return results.length ? { results, source: 'SearXNG' } : null;
}

// CUSTOM_BACKENDS & SEARXNG_BACKENDS — kullanıcı tarafından yapılandırılan uçlar.
const CUSTOM_BACKENDS = [backendCustomSearch];
const SEARXNG_BACKENDS = [backendSearxng];
const KEYED_WEB_BACKENDS = [backendCustomSearch];
const WEB_BACKENDS = [];
const BACKENDS = [backendWikipedia, backendStackExchange];

// TECH_RE — soru geliştirici/teknik mi? Karar Stack Exchange'in sonuçlara
// EKLENİP eklenmeyeceğini belirler; ana küme her hâlükârda Wikipedia'dır.
const TECH_RE = /\b(api|sdk|cli|sql|html|css|json|xml|regex|regexp|code|coding|program|programlama|yazılım|geliştirici|debug|error|exception|hata|sunucu|server|client|istemci|database|veritabanı|framework|library|lib|paket|package|module|modül|function|fonksiyon|method|metot|class|sınıf|object|nesne|array|linux|windows|macos|docker|kubernetes|git|github|node|npm|python|javascript|typescript|react|vue|angular|electron|android|ios|nginx|apache|bash|powershell|postgres|mysql|mongodb|redis|websocket|graphql|thread|async|await|memory|buffer|latency|timeout|compile|compiler|runtime|stackoverflow|vscode|jetbrains|encoding|charset|cookie|cors|socket)\b/i;
function isTechQuery(q) {
  return TECH_RE.test(String(q || ''));
}

// ── arka uç kayıt defteri, kullanıcı sırası ve zincir kaydı (S2) ────────────
//
// Kullanıcı Ayarlar'da KİMLİK yazar ("searxng kapalı", "custom önce"), kod ise
// fonksiyon taşır. Kayıt defteri bu iki dünyayı bağlar. Bilinmeyen kimlik
// sessizce yutulmaz: hata listesine yazılır (kullanıcı yazım hatasını görsün).
const BACKEND_REGISTRY = [
  { id: 'custom', fn: backendCustomSearch },
  { id: 'searxng', fn: backendSearxng },
  { id: 'wikipedia', fn: backendWikipedia },
  { id: 'stackexchange', fn: backendStackExchange },
];
const BACKEND_IDS = BACKEND_REGISTRY.map((b) => b.id);
const idOf = (fn) => {
  const hit = BACKEND_REGISTRY.find((b) => b.fn === fn);
  return hit ? hit.id : String((fn && fn.name) || '');
};

/** rawBackendIds — kullanıcının yazdığı ham kimlikler (kırpılmış, küçük harf). */
function rawBackendIds(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map((v) => String(v == null ? '' : v).trim().toLowerCase()).filter(Boolean);
}

/** normBackendIds — KULLANILABİLİR kimlikler: ASCII, tekilleştirilmiş, en çok 16. */
function normBackendIds(raw) {
  const out = [];
  for (const id of rawBackendIds(raw)) {
    if (!/^[a-z0-9-]{1,24}$/.test(id)) continue;
    if (!out.includes(id)) out.push(id);
    if (out.length >= 16) break;
  }
  return out;
}

// planBackends — katman dizilerini kullanıcı ayarına göre süzer/sıralar.
//   • kapalı kimlik → o arka uç HİÇ denenmez (istek atılmaz),
//   • sıra → yalnız verilen kimliklerin göreli sırası değişir; verilmeyenler
//     bugünkü yerini korur (kararlı sıralama) — bugünkü davranış bozulmaz.
// Katman YAPISI korunur: anahtarlı uçlar hâlâ yetkili, kapsam katmanı hâlâ son
// çare. Kullanıcı sırası katmanların İÇİNDE geçerlidir.
function planBackends(opts = {}) {
  const off = new Set(normBackendIds(opts.backendOff));
  const asked = normBackendIds(opts.backendOrder);
  const known = (id) => BACKEND_IDS.includes(id);
  const order = asked.filter(known);
  // Bildirilen "atılanlar": kullanıcının YAZDIĞI ama hiçbir arka ucun
  // cevaplamadığı kimlikler — bilinmeyen adlar VE bozuk karakterliler
  // (ör. Türkçe harfli yazım). Sessiz yutma yok: hata listesine girer.
  const dropped = [...new Set(rawBackendIds(opts.backendOrder).concat(rawBackendIds(opts.backendOff)).filter((id) => !known(id)))];
  const rank = new Map(order.map((id, i) => [id, i]));
  const rankOf = (fn) => (rank.has(idOf(fn)) ? rank.get(idOf(fn)) : Number.MAX_SAFE_INTEGER);
  const pick = (list) => list.filter((fn) => !off.has(idOf(fn))).sort((a, b) => rankOf(a) - rankOf(b));
  return {
    off: [...off],
    order,
    dropped,
    keyed: pick(KEYED_WEB_BACKENDS),
    searxng: pick(SEARXNG_BACKENDS),
    web: pick(WEB_BACKENDS),
    coverage: pick(BACKENDS),
  };
}

// chainCall — tek denemeyi zincir kaydına yazar. `chain` modelin GÖRDÜĞÜ çıktıya
// girmez (araç çıktısı alan alan kurulur); Ayarlar tanısı ve `onSources` meta'sı
// okur: hangi arka uç kaç ms sürdü, kaç sonuç verdi, soğumada mıydı.
function chainCall(ctx, fn, thunk) {
  const t0 = Date.now();
  return Promise.resolve().then(thunk).then(
    (r) => {
      const count = r && Array.isArray(r.results) ? r.results.length : 0;
      if (ctx) ctx.chain.push({ id: idOf(fn), ok: count > 0, ms: Date.now() - t0, count });
      return r;
    },
    (e) => {
      if (ctx) {
        ctx.chain.push({ id: idOf(fn), ok: false, ms: Date.now() - t0, count: 0, error: String((e && e.message) || e).slice(0, 120) });
      }
      throw e;
    },
  );
}

function chainSkip(ctx, fn) {
  if (ctx) ctx.chain.push({ id: idOf(fn), ok: false, ms: 0, count: 0, skipped: 'cooldown' });
}

async function runWebBackends(query, opts, ctrl, errors, ctx) {
  const list = (ctx && ctx.plan ? ctx.plan.web : WEB_BACKENDS);
  for (const b of list) {
    if ((cooldowns.get(b.name) || 0) > Date.now()) { chainSkip(ctx, b); continue; } // soğumada: bu uca hiç gidilmez
    try {
      const r = await chainCall(ctx, b, () => b(query, opts, ctrl));
      if (r && r.results.length) return r;
    } catch (e) {
      if (e && e.rateLimited) {
        const at = Date.now();
        const ms = cooldownMs(e.retryAfter, at);
        cooldowns.set(b.name, at + ms);
        errors.push(`${b.name}: hız sınırı (HTTP 429) — ${Math.round(ms / 1000)} sn soğumaya alındı`);
      } else {
        errors.push(`${b.name}: ${String((e && e.message) || e)}`);
      }
    }
  }
  return null;
}

// runSearxngBackends — kullanıcının kayıtlı sunucusu. Adres YOKSA hiç istek
// atılmaz (gereksiz ağ turu olmasın); soğuma anahtarı origin başına tutulur.
async function runSearxngBackends(query, opts, ctrl, errors, ctx) {
  const base = searxngBase(opts.searxngUrl);
  if (!base) return null;
  const key = 'searxng:' + base.origin;
  const list = (ctx && ctx.plan ? ctx.plan.searxng : SEARXNG_BACKENDS);
  for (const b of list) {
    if ((cooldowns.get(key) || 0) > Date.now()) { chainSkip(ctx, b); return null; } // soğumada: bu uca hiç gidilmez
    try {
      const r = await chainCall(ctx, b, () => b(query, opts, ctrl));
      if (r && r.results.length) return r;
    } catch (e) {
      if (e && e.rateLimited) {
        const at = Date.now();
        const ms = cooldownMs(e.retryAfter, at);
        cooldowns.set(key, at + ms);
        errors.push(`${b.name}: hız sınırı (HTTP 429) — ${Math.round(ms / 1000)} sn soğumaya alındı`);
      } else {
        errors.push(`${b.name}: ${String((e && e.message) || e)}`);
      }
    }
  }
  return null;
}

// runBackends — katmanlı arama:
//   1) kullanıcının özel arama ucu (`customSearchUrl`),
//   2) SearXNG (kullanıcı kendi sunucusunu kaydettiyse),
//   3) kapsam katmanı (Wikipedia + teknikse Stack Exchange).
async function runBackends(query, opts, ctrl) {
  const errors = [];
  const plan = planBackends(opts);
  const ctx = { plan, chain: [] };
  if (plan.dropped.length) errors.push(`bilinmeyen arka uç kimliği yok sayıldı: ${plan.dropped.join(', ')}`);

  // 1) Özel arama ucu: adres yoksa içeride hemen null döner.
  for (const b of plan.keyed) {
    if ((cooldowns.get('custom') || 0) > Date.now()) { chainSkip(ctx, b); continue; }
    try {
      const r = await chainCall(ctx, b, () => b(query, opts, ctrl));
      if (r && r.results.length) return { ...r, chain: ctx.chain };
    } catch (e) {
      if (e && e.rateLimited) {
        const at = Date.now();
        const ms = cooldownMs(e.retryAfter, at);
        cooldowns.set('custom', at + ms);
        errors.push(`${b.name}: hız sınırı (HTTP 429) — ${Math.round(ms / 1000)} sn soğumaya alındı`);
      } else {
        errors.push(`${b.name}: ${String((e && e.message) || e)}`);
      }
    }
  }

  // 2) SearXNG: kullanıcının kendi meta-arama sunucusu.
  const sx = await runSearxngBackends(query, opts, ctrl, errors, ctx);
  if (sx) return { ...sx, chain: ctx.chain };

  // 3) Harici özel ağ katmanı (yapılandırılmışsa).
  const web = await runWebBackends(query, opts, ctrl, errors, ctx);
  if (web) return { ...web, chain: ctx.chain };

  // 4) Kapsam katmanı: Wikipedia (genel kapsam, her soruya anlamlı yanıt).
  // Teknik soruda ek (Stack Exchange) ANA KÜMEYLE PARALEL başlatılır: ikisi de
  // anahtarsız ve bağımsızdır; sıralı koşu her aramaya bir tur gecikme ekliyordu.
  const tech = isTechQuery(query);
  const cov = plan.coverage;
  const runPrimary = cov.includes(backendWikipedia);
  const runExtra = tech && cov.includes(backendStackExchange);
  const [primaryRes, extraRes] = await Promise.allSettled([
    runPrimary ? chainCall(ctx, backendWikipedia, () => backendWikipedia(query, opts, ctrl)) : Promise.resolve(null),
    runExtra ? chainCall(ctx, backendStackExchange, () => backendStackExchange(query, opts, ctrl)) : Promise.resolve(null),
  ]);
  let primary = primaryRes.status === 'fulfilled' ? primaryRes.value : null;
  if (primaryRes.status === 'rejected') errors.push(`backendWikipedia: ${String((primaryRes.reason && primaryRes.reason.message) || primaryRes.reason)}`);
  let extra = extraRes.status === 'fulfilled' ? extraRes.value : null;
  if (extraRes.status === 'rejected') errors.push(`backendStackExchange: ${String((extraRes.reason && extraRes.reason.message) || extraRes.reason)}`);

  if (primary && primary.results.length) {
    let engine = primary.source;
    if (extra && extra.results.length) engine += ' + Stack Exchange';
    // DİKKAT: ek sonuçlar listenin SONUNA eklenirse, sonraki dedupeResults
    // limiti BAŞTAN kırpıyor ve Stack Exchange sonuçları hiç görünmüyor (motor
    // adına rağmen). Bu yüzden iki küme DİZİLİR: ikinci sonuçtan biri gelir,
    // birinciden biri gider. Böylece ek indeks gerçekten temsil edilir.
    const results = extra && extra.results.length
      ? interleave(primary.results, extra.results)
      : primary.results.slice();
    return { results, source: engine, chain: ctx.chain };
  }
  // Wikipedia boş döndüyse ama ek (teknik soruda) sonuç bulduysa o kullanılır.
  if (extra && extra.results.length) return { results: extra.results.slice(), source: extra.source, chain: ctx.chain };

  // Wikipedia da boş döndüyse: Stack Exchange henüz DENENMEDİYSE (genel soru)
  // bir kez denenir — teknik olmayan sorunun cevabı da orada olabilir.
  if (!runExtra && cov.includes(backendStackExchange)) {
    try {
      const r = await chainCall(ctx, backendStackExchange, () => backendStackExchange(query, opts, ctrl));
      if (r && r.results.length) return { ...r, chain: ctx.chain };
    } catch (e) { errors.push(`backendStackExchange: ${String((e && e.message) || e)}`); }
  }
  if (!runPrimary && !runExtra) errors.push('tüm arka uçlar kapalı (Ayarlar → Arama → arka uç sırası)');
  const err = new Error(errors.length ? 'arama arka uçları yanıt vermedi (' + errors.slice(0, 3).join('; ') + ')' : 'arama arka ucu sonuç döndürmedi');
  err.chain = ctx.chain;   // hata yolunda da tanı kaydı kaybolmaz
  throw err;
}

// search — verilen sorgu için sonuç listesi. Arka uç hatası boş liste
// DEĞİLDİR: model "arama sonucu yok" sanır, oysa ağ kopmuştur. Bu yüzden
// hata ayrı bir alanla döner.
// ── S11: önbellek erişimi ─────────────────────────────────────────────────
// TEK KAPI: `search()` ve `fetchPage()` önbelleği KENDİ içinde kullanır;
// çağıran tarafta hiçbir değişiklik gerekmez. Dizin `opts.cacheDir` ile
// değiştirilebilir (denetim ve kullanıcı ayarı); verilmezse
// `<userData>/search-cache` kullanılır. `opts.noCache` iki katmanı da atlar.
let _cache = null;
let _cacheDir = '';
let _cacheNow = null;
function searchCacheFor(opts = {}) {
  let dir = String(opts.cacheDir || '').trim();
  if (!dir) {
    try { dir = path.join(require('./paths').userDataRoot(), 'search-cache'); } catch { dir = ''; }
  }
  const now = typeof opts.now === 'function' ? opts.now : null;
  // Dizin/saat değiştiyse örnek yeniden kurulur: aksi hâlde bir testin saati
  // ya da dizini başka bir ölçümün sonucuna sızardı.
  if (!_cache || _cacheDir !== dir || _cacheNow !== now) {
    _cache = createSearchCache({ dir, now: now || undefined, enabled: opts.cache !== false });
    _cacheDir = dir;
    _cacheNow = now;
  }
  return _cache;
}

// backendSignature — önbellek anahtarına giren arka uç imzası. Kullanıcı sırayı,
// kapalı listeyi, SearXNG adresini ya da anahtarları değiştirirse imza değişir ve
// ESKİ sonuç yeniden kullanılmaz: farklı arka uç, farklı cevap demektir.
function backendSignature(opts = {}) {
  const order = Array.isArray(opts.backendOrder) ? opts.backendOrder.join('>') : '';
  const off = Array.isArray(opts.backendOff) ? opts.backendOff.slice().sort().join(',') : '';
  let sx = '';
  if (opts.searxngUrl) {
    try { sx = searxngBase(opts.searxngUrl); } catch { sx = String(opts.searxngUrl); }
  }
  const keys = ['customSearchUrl', 'customSearchKey']
    .map((k) => (opts[k] ? '1' : '0')).join('');
  return `${order}|${off}|${sx}|${keys}`;
}

async function search(query, opts = {}) {
  const q = String(query || '').trim().slice(0, 400);
  if (!q) return { ok: false, error: 'arama sorgusu boş', results: [], chain: [] };
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) ctrl.abort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || FETCH_TIMEOUT_MS);
  try {
    // S11: önbellek önce bakar. Anahtar sorgu + arka uç imzası + dil; taze
    // girdi varsa AĞA HİÇ ÇIKILMAZ (kota ve gecikme tasarrufu).
    const cache = opts.noCache ? null : searchCacheFor(opts);
    const ckey = cache ? searchKey(q, backendSignature(opts), opts.language || '') : '';
    if (cache) {
      const hit = cache.getSearch(ckey);
      if (hit && hit.results.length) {
        return {
          ok: true,
          results: hit.results,
          query: q,
          engine: hit.engine,
          // Zincir şekli korunur: çağıranlar `chain`i ayırt etmeden okur, ve
          // `cached` alanı raporda "önbellekten geldi" demenin tek kanıtıdır.
          chain: [{ id: 'cache', ok: true, ms: 0, count: hit.results.length }],
          cached: true,
        };
      }
    }
    const r = await runBackends(q, opts, ctrl);
    const results = dedupeResults(r.results, opts.limit || SEARCH_RESULT_LIMIT);
    if (cache && results.length) cache.setSearch(ckey, { results, engine: r.source });
    return {
      ok: true,
      results,
      query: q,
      engine: r.source,
      chain: Array.isArray(r.chain) ? r.chain : [],
    };
  } catch (e) {
    const aborted = ctrl.signal.aborted;
    return {
      ok: false,
      error: aborted ? 'arama zaman aşımı/iptal edildi' : String((e && e.message) || e),
      results: [],
      chain: (e && Array.isArray(e.chain)) ? e.chain : [],
    };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
}

// buildPageResult — gövde → sonuç dönüşümü (SAF: ağ yok, test edilebilir).
// `fetchPage`'in dönüş şekli burada tek yerde kurulur; böylece kapı, ağa
// çıkmadan HTML yolunun sözleşmesini uçtan uca doğrulayabilir.
//
// HTML yolunda metin artık Markdown'dır (S6): kod blokları dil etiketiyle
// fence'lenir, tablolar pipe biçiminde kalır, başlık hiyerarşisi korunur.
// Kesme `clipMarkdown` ile BLOK sınırında yapılır — yarım kod bloğu modele
// gitmez. `chars` her zaman KESİLMEMİŞ uzunluktur (dürüstlük: `truncated`).
function buildPageResult(raw, ctype, url, opts = {}) {
  const limit = opts.maxChars || TEXT_MAX_CHARS;
  const isHtml = /text\/html|application\/xhtml/i.test(ctype) || /^\s*<(!doctype|html)/i.test(raw);
  if (isHtml) {
    const c = extractReadable(raw, { baseUrl: url });
    const clipped = clipMarkdown(c.markdown, limit);
    return { title: c.title || extractTitle(raw), text: clipped.text, truncated: clipped.truncated, chars: c.markdown.length, fallback: c.fallback };
  }
  // JSON: model kendi ayrıştırır. Diğer içerik türleri (metin, csv…) olduğu gibi.
  const title = hostOf(url);
  const clipped = raw.length > limit;
  return { title, text: clipped ? raw.slice(0, limit) : raw, truncated: clipped, chars: raw.length, fallback: false };
}

// fetchPage — bir sayfayı okunur metne çevirir. modele ham HTML dönmez.
async function fetchPage(url, opts = {}) {
  let u;
  try { u = safeHttpUrl(url); } catch (e) { return { ok: false, error: String((e && e.message) || e), text: '' }; }
  // S11: sayfa önbelleği. Anahtar `canonicalUrl` — `#fragment`, izleme
  // parametreleri ve sondaki `/` farkı AYNI sayfa sayılır. Taze girdi ağa
  // hiç çıkmadan döner.
  const cache = opts.noCache ? null : searchCacheFor(opts);
  const ckey = canonicalUrl(u.href);
  const prev = cache ? cache.getPage(ckey) : null;
  if (prev && prev.fresh) return { ...prev.page, ok: true, cached: true };
  // Koşullu istek: sunucu "değişmedi" (304) derse gövde indirilmez, önbellek
  // tazelenir. En ucuz ağ turu budur — bayatlık TTL ile değil doğrulamayla kapanır.
  const condHeaders = {};
  if (prev && prev.etag) condHeaders['If-None-Match'] = prev.etag;
  if (prev && prev.lastModified) condHeaders['If-Modified-Since'] = prev.lastModified;
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) ctrl.abort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || FETCH_TIMEOUT_MS);
  try {
    const res = await httpRequest(u.href, {
      signal: ctrl.signal,
      maxBytes: opts.maxBytes || FETCH_MAX_BYTES,
      headers: condHeaders,
    });
    if (res.status === 304 && prev) {
      if (cache) cache.touchPage(ckey);
      return { ...prev.page, ok: true, cached: true };
    }
    if (!res.ok) return { ok: false, error: `sayfa HTTP ${res.status}`, text: '', url: res.url };
    const raw = decodeBody(res.body, res.ctype);
    const page = buildPageResult(raw, res.ctype, res.url, opts);
    const out = {
      ok: true,
      url: res.url,
      title: page.title,
      host: hostOf(res.url),
      text: page.text,
      truncated: page.truncated,
      chars: page.chars,
    };
    if (cache) {
      const h = res.headers;
      cache.setPage(ckey, out, {
        etag: h && typeof h.get === 'function' ? h.get('etag') : '',
        lastModified: h && typeof h.get === 'function' ? h.get('last-modified') : '',
      });
    }
    return out;
  } catch (e) {
    const m = String((e && e.message) || e);
    return { ok: false, error: ctrl.signal.aborted ? 'sayfa zaman aşımı/iptal edildi' : m, text: '', url: u.href };
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
}

// searchAndFetch — modelin en sık istediği tek hamle: ara, ilk sayfaları oku.
// Sonuçlar hem metin ağacına hem kaynak listesine girir.
//
// Sayfa çekilemezse (403, bot doğrulaması, zaman aşımı) o sonuç ATLANIR ve
// sıradaki denenir: tek bir kilitli sayfa yüzünden tüm bağlam boş dönmemelidir.
// Hiçbir sayfa okunamazsa arama özetinin kendisi döner — model en azından
// başlık/url ile ilerleyebilir.
async function searchAndFetch(query, opts = {}) {
  const s = await search(query, opts);
  if (!s.ok) return { ok: false, error: s.error, results: [], pages: [], sources: [] };
  const pages = [];
  const sources = [];
  const wanted = Math.min(3, Math.max(1, Number(opts.pages) || 3));
  // Sayfalar PARALEL okunur: sıralı okuma tek bir kilitli sayfada arama
  // başına 3×15 sn'ye kadar uzayabiliyordu. Kısmi başarısızlık korunur: parti
  // içinde başarısız olan atlanır ve sıradaki adaylardan devam edilir.
  let offset = 0;
  while (pages.length < wanted && offset < s.results.length) {
    const batch = s.results.slice(offset, offset + (wanted - pages.length) + 2);
    offset += batch.length;
    const fetched = await Promise.all(batch.map((r) => fetchPage(r.url, opts).catch(() => null)));
    for (let i = 0; i < fetched.length && pages.length < wanted; i++) {
      const p = fetched[i];
      if (!p || !p.ok) continue;
      const r = batch[i];
      pages.push({ url: p.url, title: p.title || r.title, host: p.host, text: p.text, truncated: p.truncated });
      sources.push({
        title: p.title || r.title,
        url: p.url,
        host: p.host,
        text: (p.text || '').replace(/\s+/g, ' ').trim().slice(0, 200),
      });
    }
  }
  return { ok: true, query: s.query, engine: s.engine, results: s.results, pages, sources };
}

// searchMany — S3/S4: birden çok sorguyu sırayla arar ve sonuçları RRF ile
// BİRLEŞTİRİR. Ayrı fonksiyon olmasının sebebi `search()` sözleşmesidir: tek
// sorgu bugünkü gibi tek sorgu kalır (arama motorunun kendi sıralaması korunur);
// çok sorgu yalnız PLANLI yolda (derin araştırma / akıllı sorgu) devreye girer.
//
// Hata siyaseti `search()` ile aynı: hiçbir sorgu sonuç veremezse `ok:false` ve
// ilk üç hata; en az biri sonuç verdiyse `ok:true`.
async function searchMany(queries, opts = {}) {
  const list = (Array.isArray(queries) ? queries : [queries])
    .map((q) => String(q == null ? '' : q).trim())
    .filter(Boolean)
    .slice(0, SEARCH_PLAN_MAX_QUERIES);
  if (!list.length) return { ok: false, error: 'arama sorgusu boş', results: [], chain: [], queries: [] };
  const groups = [];
  const chain = [];
  const errors = [];
  for (const q of list) {
    const r = await search(q, opts);
    if (Array.isArray(r.chain)) chain.push(...r.chain.map((c) => ({ ...c, query: q })));
    if (r.ok && r.results.length) groups.push({ query: q, results: r.results });
    else if (!r.ok) errors.push(`${q}: ${r.error}`);
  }
  if (!groups.length) {
    return { ok: false, error: errors.slice(0, 3).join('; ') || 'sonuç yok', results: [], chain, queries: list };
  }
  const results = fuse(groups, {
    limit: opts.limit || SEARCH_RESULT_LIMIT,
    tech: isTechQuery(list.join(' ')),
  });
  return {
    ok: true,
    results,
    query: list.join(' | '),
    engine: groups.length > 1 ? `çok sorgu (${groups.length})` : groups[0].query,
    queries: list,
    chain,
  };
}

// searchPlanned — S3: sorguyu önce PLANLAR, sonra arar. Tek sorgu çıkarsa
// `search()` birebir çağrılır (motorun kendi sıralaması korunur — bugünkü
// davranış bozulmaz); birden çok sorgu çıkarsa `searchMany` RRF ile birleştirir.
//
// Planlama VARSAYILAN OLARAK heuristiktir: ağ yok, saat yok, rastgelelik yok →
// aynı soru iki kez planlanınca aynı sonuç. LLM yolu yalnız `opts.llm` (bir
// fonksiyon) verildiğinde denenir; hata/zaman aşımında heuristiğe düşer ve
// arama ASLA bloklanmaz (bkz. `search-plan.js` → `planWithLlm`).
//
// Dönen `plan` alanı gözlemlenebilirlik içindir: S8 kanıt defteri hangi
// sorguların gerçekten koştuğunu buradan öğrenir. `search()`ın kendi çıktı
// şekli DEĞİŞMEZ; genişleyen şey yalnız bu fonksiyonun çıktısıdır.
async function searchPlanned(query, opts = {}) {
  const p = typeof opts.llm === 'function'
    ? await planWithLlm(query, opts)
    : planQuery(query, { language: opts.language });
  const meta = {
    rewritten: p.rewritten || '',
    subQueries: Array.isArray(p.subQueries) ? p.subQueries.slice() : [],
    intents: Array.isArray(p.intents) ? p.intents.slice() : [],
    language: p.language || 'en',
    llm: !!p.llm,
    fallback: !!p.fallback,
  };
  if (p.empty) {
    return { ok: false, error: 'arama sorgusu boş', results: [], chain: [], queries: [], plan: meta };
  }
  const list = queriesOf(p);
  // Planın ÖLÇTÜĞÜ dil arka uçlara açıkça geçirilir: alt sorgular tekrar
  // yazılırken Türkçe karakter düşebilir ve arka ucun kendi dil sezgisi
  // yanılıp `language=en` seçebilir. Kullanıcı açık seçim yaptıysa o kazanır.
  const sopts = opts.language ? opts : { ...opts, language: meta.language };
  // Tek sorgu: bugünkü yol aynen. Plan hiçbir şey katmadıysa `search()`in
  // hata siyaseti ve `chain` alanı birebir korunur.
  if (list.length <= 1) {
    const r = await search(list[0] || p.rewritten, sopts);
    return { ...r, queries: list, plan: meta };
  }
  const r = await searchMany(list, sopts);
  return { ...r, plan: meta };
}

module.exports = {
  search,
  fetchPage,
  buildPageResult,
  searchMany,
  // S3: planlı arama — `search()` imzası DEĞİŞMEZ, çoklu sorgu buradan girer.
  searchPlanned,
  planQuery,
  fuse,
  // S4: `dedupeResults` artık `search-rank.js`te yaşar; burada UYUMLULUK için
  // yeniden dışa açılır (dışa açılan adlar sözleşmedir, kaldırılmaz).
  dedupeResults,
  SEARCH_PLAN_MAX_QUERIES,
  searchAndFetch,
  isPrivateIPv4,
  isPrivateIPv6,
  assertPublicHost,
  safeHttpUrl,
  htmlToText,
  extractTitle,
  BACKENDS,
  KEYED_WEB_BACKENDS,
  WEB_BACKENDS,
  SEARXNG_BACKENDS,
  // Denetim (offline) için saf yardımcılar ve uç adresleri:
  backendSearxng,
  runSearxngBackends,
  searxngBase,
  searxngTarget,
  BACKEND_IDS,
  planBackends,
  normBackendIds,
  backendCustomSearch,
  CUSTOM_BACKENDS,
  mcpParseResult,
  mcpText,
  cooldownMs,
  cooldowns,
  FETCH_TIMEOUT_MS,
  TEXT_MAX_CHARS,
  SEARCH_RESULT_LIMIT,
  SEARCH_TURNS_MAX,
};
