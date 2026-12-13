// reMona — arama ve sayfa önbelleği (S11).
//
// Neden gerekli: sohbet döngüsü 5 turda aynı sayfayı birkaç kez çekebiliyor
// (farklı alt sorgular aynı URL'i döndürür) ve derin araştırma bunu tur sayısıyla
// çarpıyordu. Ağ turu = gecikme + kota. Önbellek burada tek noktada kapatılır.
//
// İki katman, iki farklı ömür:
//   • SORGU önbelleği  — `normalize(sorgu) + arka uç imzası + dil` → 10 dk.
//     Kısa tutulur: bayat sıralama, taze sonuçtan kötüdür.
//   • SAYFA önbelleği  — `canonicalUrl` → 24 sa. Sayfa metni yavaş değişir ve
//     ETag/Last-Modified ile koşullu istek yapılabildiği için bayatlık riski
//     "304 → önbellekten dön" ile kapanır.
//
// İki kural:
//   • HTML SAKLANMAZ. Diske yalnız ÇIKARILMIŞ metin yazılır (S5/S6 çıktısı):
//     ham HTML hem kat kat büyük hem de çerez/token taşıyabilir.
//   • Ham sorgu SAKLANMAZ. Anahtar sha1'dir; dosya adı da hash'tir. Kullanıcının
//     arama geçmişi diske yazılmaz (bkz. check:sensitive).
//
// Saf ve test edilebilir: saat `deps.now` ile enjekte edilir, dizin dışarıdan
// verilir. Bu modül ağ çağırmaz, yalnız dosya okur/yazar.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TTL_SEARCH_MS = 10 * 60 * 1000;        // 10 dk
const TTL_PAGE_MS = 24 * 60 * 60 * 1000;     // 24 sa
const MAX_ENTRIES = 200;                     // LRU tavanı (girdi)
const MAX_BYTES = 20 * 1024 * 1024;          // LRU tavanı (bayt)

// İzleme parametreleri: aynı sayfanın farklı URL'lerini tek sayfa yapar.
// `utm_*` bir ÖNEK ailesidir (`utm_source`, `utm_campaign`…), bu yüzden ayrı
// sınanır; kalanlar tam ad eşleşmesidir.
const TRACKING_RE = /^(gclid|fbclid|msclkid|yclid|mc_cid|mc_eid|igshid|ref|referrer|referer|source|spm|_ga|_gl|si)$/i;
const TRACKING_PREFIX_RE = /^utm_/i;

function sha1(s) {
  return crypto.createHash('sha1').update(String(s == null ? '' : s)).digest('hex');
}

/** normalizeQuery — anahtarın sorgu tarafı: boşluk sadeleşir, harf durumu eşitlenir. */
function normalizeQuery(q) {
  return String(q == null ? '' : q).replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * canonicalUrl — aynı sayfanın farklı yazımlarını tek anahtara indirir:
 * `#fragment` atılır, izleme parametreleri atılır, kalan parametreler
 * SIRALANIR (sıra farkı ayrı sayfa sanılmasın), sondaki `/` kırpılır.
 */
function canonicalUrl(input) {
  const raw = String(input == null ? '' : input).trim();
  let u;
  try { u = new URL(raw); } catch { return raw; }
  u.hash = '';
  const keep = [];
  for (const [k, v] of u.searchParams.entries()) {
    if (TRACKING_PREFIX_RE.test(k) || TRACKING_RE.test(k)) continue;
    keep.push([k, v]);
  }
  keep.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  // Sondaki `/` YOLDAN kırpılır (href'in sonundan değil: sorgu dizesi varsa
  // href `/` ile bitmez ve kırpma sessizce hiç yapılmazdı).
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '');
  u.search = '';
  for (const [k, v] of keep) u.searchParams.append(k, v);
  return u.href;
}

/** searchKey — sorgu önbelleği anahtarı (arka uç imzası anahtara DAHİLDİR). */
function searchKey(query, backendSig, language) {
  return sha1(`${normalizeQuery(query)}|${backendSig || ''}|${language || ''}`);
}

/**
 * createSearchCache — dosya tabanlı önbellek.
 * @param {object} opts
 *   dir          hedef dizin (yoksa oluşturulur; verilmezse devre dışı)
 *   now          saat enjekte etme kancası (TTL testi çevrimdışı koşsun)
 *   enabled      false → tüm okuma/yazmalar no-op (Ayarlar → "önbelleği atla")
 *   maxEntries   girdi tavanı (LRU)
 *   maxBytes     bayt tavanı (LRU)
 */
function createSearchCache(opts = {}) {
  const dir = String(opts.dir || '').trim();
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const enabled = opts.enabled !== false && !!dir;
  const maxEntries = Number(opts.maxEntries) > 0 ? Number(opts.maxEntries) : MAX_ENTRIES;
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : MAX_BYTES;
  // Süreç içi kopya: aynı oturumda disk okuması yapmadan cevap verir.
  // Anahtar DOSYA ADIdır (`sha1.json`), orijinal anahtar değil: `prune` diski
  // silerken yalnız dosya adını bilir, ve silinen girdi bellekte kalırsa
  // "silinmiş" önbellek okunmaya devam ederdi.
  const mem = new Map();

  function nameOf(key) { return `${sha1(key)}.json`; }
  function fileOf(key) { return path.join(dir, nameOf(key)); }

  function ensureDir() {
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* dizin zaten var/yetki */ }
  }

  function readEntry(key) {
    const name = nameOf(key);
    if (mem.has(name)) return mem.get(name);
    let entry = null;
    try {
      const raw = fs.readFileSync(fileOf(key), 'utf8');
      const parsed = JSON.parse(raw);
      // Bozuk/eksik dosya "önbellek girdisi" sayılmaz: sessizce yok hükmündedir
      // ve bir sonraki yazma üzerine yazacaktır.
      if (parsed && typeof parsed === 'object' && typeof parsed.at === 'number') entry = parsed;
    } catch { entry = null; }
    mem.set(name, entry);
    return entry;
  }

  function writeEntry(key, entry) {
    if (!enabled) return;
    ensureDir();
    const f = fileOf(key);
    const tmp = `${f}.tmp`;
    try {
      // Önce geçici dosyaya, sonra `rename`: yarım yazılmış JSON okunmaz.
      fs.writeFileSync(tmp, JSON.stringify(entry));
      fs.renameSync(tmp, f);
      mem.set(nameOf(key), entry);
    } catch { /* disk hatası önbelleği YAVAŞLATMAZ, yalnız devre dışı bırakır */ }
    prune();
  }

  /** prune — LRU: fazla girdi/bayt varsa en eski `at` silinir. */
  function prune() {
    if (!enabled) return 0;
    let files;
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return 0; }
    if (files.length <= maxEntries) {
      // Bayt tavanı girdi sayısından bağımsızdır; önce sayıyı kontrol edip
      // gereksiz okuma yapmamak için boyut taraması yalnızca sayı sınırdaysa koşar.
      let bytes = 0;
      try { for (const f of files) bytes += fs.statSync(path.join(dir, f)).size; } catch { /* yoksay */ }
      if (bytes <= maxBytes) return 0;
    }
    const rows = [];
    for (const f of files) {
      const p = path.join(dir, f);
      try {
        const st = fs.statSync(p);
        const at = JSON.parse(fs.readFileSync(p, 'utf8')).at || 0;
        rows.push({ p, f, at, size: st.size });
      } catch { try { fs.unlinkSync(p); } catch { /* yoksay */ } }
    }
    // Uzun ömürlü önce silinir (küçük `at` = eski).
    rows.sort((a, b) => a.at - b.at);
    let count = rows.length;
    let bytes = rows.reduce((n, r) => n + r.size, 0);
    let removed = 0;
    while (rows.length && (count > maxEntries || bytes > maxBytes)) {
      const r = rows.shift();
      try { fs.unlinkSync(r.p); } catch { /* yoksay */ }
      mem.delete(r.f);
      count--;
      bytes -= r.size;
      removed++;
    }
    return removed;
  }

  return {
    enabled,
    dir,

    // ── sorgu katmanı ──
    getSearch(key) {
      if (!enabled) return null;
      const e = readEntry(key);
      if (!e || e.kind !== 'search') return null;
      if (now() - e.at >= TTL_SEARCH_MS) return null;   // bayat → yeniden ara
      return { results: e.results || [], engine: e.engine || '', at: e.at };
    },
    setSearch(key, value) {
      if (!enabled) return;
      writeEntry(key, { kind: 'search', key, at: now(), results: value.results || [], engine: value.engine || '' });
    },

    // ── sayfa katmanı ──
    /**
     * getPage — girdi VARSA döner; `fresh` bayatlığı söyler. Bayat girdi
     * atılmaz, çünkü koşullu istek (ETag/If-Modified-Since) için gerekir.
     */
    getPage(urlKey) {
      if (!enabled) return null;
      const e = readEntry(urlKey);
      if (!e || e.kind !== 'page' || !e.page) return null;
      return { page: e.page, etag: e.etag || '', lastModified: e.lastModified || '', at: e.at, fresh: now() - e.at < TTL_PAGE_MS };
    },
    setPage(urlKey, page, meta = {}) {
      if (!enabled) return;
      writeEntry(urlKey, {
        kind: 'page',
        // Depolanan anahtar da sha1'dir (sorgu girdisiyle aynı sözleşme): URL
        // yalnız `page.url` alanında yaşar, "anahtar" alanında ham hâlde durmaz.
        key: sha1(urlKey),
        at: now(),
        etag: String(meta.etag || ''),
        lastModified: String(meta.lastModified || ''),
        // HTML YOK: yalnız çıkarılmış metin ve başlık.
        page: {
          url: String(page.url || ''),
          title: String(page.title || ''),
          host: String(page.host || ''),
          text: String(page.text || ''),
          truncated: !!page.truncated,
          chars: Number(page.chars) || 0,
        },
      });
    },
    /** touchPage — 304 sonrası tazelik damgası: içerik değişmedi, yalnız `at` ilerler. */
    touchPage(urlKey) {
      if (!enabled) return;
      const e = readEntry(urlKey);
      if (!e || e.kind !== 'page') return;
      writeEntry(urlKey, { ...e, at: now() });
    },

    prune,
    stats() {
      let files = [];
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { files = []; }
      let bytes = 0;
      for (const f of files) { try { bytes += fs.statSync(path.join(dir, f)).size; } catch { /* yoksay */ } }
      return { entries: files.length, bytes, dir };
    },
    /** clear — yalnız bu önbelleğin dosyalarını siler (test ve "önbelleği temizle"). */
    clear() {
      let n = 0;
      try {
        for (const f of fs.readdirSync(dir)) {
          if (!f.endsWith('.json')) continue;
          try { fs.unlinkSync(path.join(dir, f)); n++; } catch { /* yoksay */ }
        }
      } catch { /* dizin yok */ }
      mem.clear();
      return n;
    },
  };
}

module.exports = {
  createSearchCache,
  normalizeQuery,
  canonicalUrl,
  searchKey,
  sha1,
  TTL_SEARCH_MS,
  TTL_PAGE_MS,
  MAX_ENTRIES,
  MAX_BYTES,
};
