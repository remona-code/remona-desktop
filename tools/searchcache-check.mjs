#!/usr/bin/env node
// check:searchcache — S11: arama/sayfa önbelleği sözleşmesi.
//
// Ağ kuralı: dış ağa ÇIKILMAZ. İki ayrı taşıma kullanılır, çünkü iki katman
// farklı yollardan geçer:
//   • SORGU katmanı → 127.0.0.1'de SAHTE bir SearXNG sunucusu (gerçek soket).
//     `search()` yerel istisnadan geçer, istek sayısı dosyadan bağımsız ölçülür.
//   • SAYFA katmanı → sahte `globalThis.fetch`. `fetchPage` yerel adresi SSRF
//     koruması yüzünden GÖREMEZ (S1'in kuralı, kasıtlı), bu yüzden genel bir
//     IP sabitine gidilir ve taşıma taklit edilir; gereken şey ağ değil, kod
//     yolunun kendisidir.
//
// İddialar (plan S11):
//   (a) aynı sorgu 2. kez AĞA ÇIKMAZ; sonuç aynı, `cached` işaretli, zincirde cache adımı
//   (b) TTL içinde önbellek, TTL dolunca yeniden çeker (saat enjekte edilir)
//   (c) LRU tavanı: en eski girdi silinir (girdi tavanı VE bayt tavanı)
//   (d) HTML DİSKE YAZILMAZ; yalnız çıkarılmış metin/başlık yazılır, ham sorgu da yazılmaz
//   (e) `noCache` iki katmanı da atlar
//   (f) sayfa TTL'i dolunca KOŞULLU istek yapılır; 304 → önbellekten döner ve tazelenir
//   (g) URL yazım farkı (`#`, `utm_*`, sondaki `/`) TEK girdi sayılır
//   (h) arka uç imzası/dil değişince ESKİ sonuç kullanılmaz
//   (i) NEGATİF: kazanç önbellekten geliyor (kapatılınca istek sayısı geri artıyor)
//
// Kullanım: node tools/searchcache-check.mjs   (çıktı: PASS/FAIL (n/m))
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const search = require(path.join(appDir, 'providers', 'search.js'));
const CACHE = require(path.join(appDir, 'providers', 'search-cache.js'));

const results = [];
function check(name, pass, extra) {
  results.push({ name, pass: !!pass, extra: extra === undefined ? '' : String(extra) });
}
const J = (x) => JSON.stringify(x);

// ── geçici dizinler (kullanıcının gerçek veri dizinine YAZILMAZ) ────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cache-a-'));
const TMP2 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cache-b-'));
const TMP3 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cache-c-'));
const readAll = (dir) => {
  let out = '';
  for (const f of fs.readdirSync(dir)) {
    try { out += fs.readFileSync(path.join(dir, f), 'utf8'); } catch { /* yoksay */ }
  }
  return out;
};
const entriesIn = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length;
const removeDirs = () => {
  for (const d of [TMP, TMP2, TMP3]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* yoksay */ } }
};

// Enjekte saat: TTL çevrimdışı ve KESİN ölçülsün. Fonksiyon kimliği sabit
// tutulur, geri dönen değer değişir — önbellek örneği yeniden kurulmaz.
let clock = 1700000000000;
const clockNow = () => clock;

// ── sahte SearXNG sunucusu (sorgu katmanı) ─────────────────────────────────
const seen = [];
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
      seen.push({ q, url: req.url });
      const body = JSON.stringify({
        query: q,
        results: [
          { url: 'https://ornek.test/a', title: 'Sabit kayıt', content: 'gomlek', engine: 'test', publishedDate: null, score: 1 },
          { url: `https://ornek.test/q/${encodeURIComponent(q).slice(0, 24)}`, title: `Sorguya özel: ${q}`, content: 'x', engine: 'test', publishedDate: null, score: 1 },
        ],
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

// ── sahte sayfa taşıması (sayfa katmanı) ───────────────────────────────────
// Genel IP sabiti: `assertPublicHost` DNS'siz geçer (yerel adres yasak kalır).
const PAGE_HOST = '93.184.216.34';
const PAGE_URL = `http://${PAGE_HOST}/page`;
const PAGE_ALT = `http://${PAGE_HOST}/basqa`;
const PAGE_CANON = `http://${PAGE_HOST}/doc`;
const ETAG = '"v1-abc"';
const PAGE_HTML = '<!doctype html><html><head><title>Önbellek Sayfası</title>'
  + '<script>var gizli = 1;</script><style>.x{color:red}</style></head><body>'
  + '<nav>Gezinme bağlantıları</nav>'
  + '<article><h1>Önbellek Sayfası</h1><p>Bu paragraf önbelleğe yazılan çıkarılmış metindir ve HTML etiketi içermez.</p>'
  + '<p>İkinci paragraf da gövdeye aittir.</p></article>'
  + '<footer>Alt bilgi</footer></body></html>';

const pageHits = [];
let realFetch = globalThis.fetch;
function installFakeFetch() {
  realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init = {}) => {
    const url = typeof u === 'string' ? u : String((u && u.href) || u);
    // Yerel SearXNG sunucusu GERÇEK soketten gider — sorgu katmanı gerçekten ölçülsün.
    if (url.startsWith(BASE)) return realFetch(u, init);
    const h = init.headers || {};
    pageHits.push({ url, headers: { ...h } });
    const mk = (status, headers, body) => ({
      ok: status >= 200 && status < 300,
      status,
      url,
      headers: { get: (k) => (headers[String(k).toLowerCase()] === undefined ? null : headers[String(k).toLowerCase()]) },
      arrayBuffer: async () => new TextEncoder().encode(body),
    });
    if (h['If-None-Match'] === ETAG) return mk(304, { etag: ETAG }, '');
    return mk(200, {
      'content-type': 'text/html; charset=utf-8',
      etag: ETAG,
      'last-modified': 'Mon, 01 Jan 2024 00:00:00 GMT',
    }, PAGE_HTML);
  };
}

const cases = [];
const T = (name, fn) => cases.push([name, fn]);

const OFF = ['brave', 'firecrawl', 'exa', 'tavily', 'tinyfish', 'parallel', 'wikipedia', 'stackexchange'];
let srv = null;
let BASE = '';
// Önbellek AÇIK (varsayılan davranış): dizin ve saat enjekte edilir.
const OPT = (extra = {}) => ({
  searxngUrl: BASE,
  backendOrder: ['searxng'],
  backendOff: OFF,
  cacheDir: TMP,
  now: clockNow,
  ...extra,
});

// ── (a) ikinci çağrı ağa çıkmaz ────────────────────────────────────────────
T('(a) aynı sorgu 2. kez ağa çıkmaz', async () => {
  seen.length = 0;
  const o = OPT();
  const r1 = await search.search('önbellek sorgusu bir', o);
  const ilk = seen.length;
  const r2 = await search.search('önbellek sorgusu bir', o);
  check('(a) 1. çağrı ağa çıktı', ilk === 1, ilk);
  check('(a) 2. çağrı ağa ÇIKMADI', seen.length === ilk, `${ilk} → ${seen.length}`);
  check('(a) sonuç aynı', J(r1.results) === J(r2.results));
  check('(a) ok + sorgu korunur', r2.ok === true && r2.query === 'önbellek sorgusu bir', r2.query);
  check('(a) `cached` işaretlendi', r2.cached === true, J(r2.cached));
  check('(a) zincirde cache adımı', !!r2.chain[0] && r2.chain[0].id === 'cache', J(r2.chain));
  check('(a) diske girdi yazıldı', entriesIn(TMP) >= 1, entriesIn(TMP));
});

// ── (b) TTL ────────────────────────────────────────────────────────────────
T('(b) TTL içinde önbellek, dolunca yeniden çeker', async () => {
  check('(b) sorgu TTL 10 dk', CACHE.TTL_SEARCH_MS === 10 * 60 * 1000, CACHE.TTL_SEARCH_MS);
  seen.length = 0;
  const o = OPT();
  await search.search('önbellek sorgusu iki', o);
  clock += CACHE.TTL_SEARCH_MS - 1000;            // hâlâ taze
  const r2 = await search.search('önbellek sorgusu iki', o);
  check('(b) TTL içinde ağa çıkmaz', seen.length === 1, seen.length);
  check('(b) TTL içinde cached', r2.cached === true);
  clock += 2000;                                   // TTL aşıldı
  const r3 = await search.search('önbellek sorgusu iki', o);
  check('(b) TTL dolunca ağa çıkar', seen.length === 2, seen.length);
  check('(b) bayat girdi kullanılmadı', r3.cached !== true, J(r3.cached));
});

// ── (c) LRU ────────────────────────────────────────────────────────────────
T('(c) LRU tavanı en eskiyi siler', () => {
  const c = CACHE.createSearchCache({ dir: TMP2, now: clockNow, maxEntries: 3 });
  for (let i = 0; i < 5; i++) {
    clock += 1000;
    c.setSearch(`lru-${i}`, { results: [{ url: `https://e.test/${i}`, title: `t${i}` }], engine: 'x' });
  }
  check('(c) girdi tavanı uygulandı', c.stats().entries === 3, c.stats().entries);
  check('(c) en yeni girdi duruyor', !!c.getSearch('lru-4'));
  check('(c) en eski girdi silindi', !c.getSearch('lru-0'), J(c.getSearch('lru-0')));
  check('(c) silinenin DOSYASI da gitti', !fs.readdirSync(TMP2).includes(`${CACHE.sha1('lru-0')}.json`));

  const c2 = CACHE.createSearchCache({ dir: TMP3, now: clockNow, maxEntries: 1000, maxBytes: 1200 });
  for (let i = 0; i < 6; i++) {
    clock += 1000;
    c2.setSearch(`bayt-${i}`, { results: [{ url: `https://e.test/${i}`, title: 'x'.repeat(120) }], engine: 'y' });
  }
  check('(c) bayt tavanı girdileri kıstı', c2.stats().entries < 6, c2.stats().entries);
  check('(c) bayt tavanı altında kalındı', c2.stats().bytes <= 1200, c2.stats().bytes);
});

// ── (d) HTML diske yazılmaz ────────────────────────────────────────────────
T('(d) HTML diske yazılmaz, çıkarılmış metin yazılır', async () => {
  pageHits.length = 0;
  const p = await search.fetchPage(PAGE_URL, OPT());
  check('(d) sayfa çekildi', p.ok === true, J(p.error));
  check('(d) başlık çıkarıldı', p.title === 'Önbellek Sayfası', p.title);
  check('(d) metin markdown/metedir', /çıkarılmış metindir/.test(p.text), p.text.slice(0, 80));
  const dump = readAll(TMP);
  check('(d) diskte HTML ETİKETİ yok', !/<\/?(html|head|body|script|style|nav|footer|article|div|span)\b/i.test(dump));
  check('(d) diskte `<` ile açılan işaret yok', !/</.test(dump), dump.slice(0, 100));
  check('(d) çıkarılmış metin diskte', dump.includes('çıkarılmış metindir'));
  // Sorgu ALAN olarak saklanmaz: girdi şemasında `q`/`query` yoktur, dosya adı
  // ve `key` sha1'dir. Sorgu metni diske ancak ARAMA SONUCUNUN kendi başlığı/
  // URL'i içinde girebilir — o sonucun kendisidir, önbelleğin eklediği alan değil.
  const girdiler = fs.readdirSync(TMP)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ f, e: JSON.parse(fs.readFileSync(path.join(TMP, f), 'utf8')) }));
  check('(d) girdide ham sorgu ALANI yok', girdiler.every((x) => !('q' in x.e) && !('query' in x.e)), J(girdiler.map((x) => Object.keys(x.e))));
  check('(d) dosya adları hash', girdiler.every((x) => /^[0-9a-f]{40}\.json$/.test(x.f)), J(girdiler.map((x) => x.f)));
  check('(d) anahtar sha1', girdiler.every((x) => /^[0-9a-f]{40}$/.test(String(x.e.key || ''))), J(girdiler.map((x) => String(x.e.key || '').length)));
  check('(d) 304 için ETag saklandı', dump.includes('v1-abc'));
});

// ── (e) noCache ────────────────────────────────────────────────────────────
T('(e) noCache iki katmanı da atlar', async () => {
  seen.length = 0;
  const o = OPT({ noCache: true });
  await search.search('önbellek sorgusu bir', o);   // bu sorgu önbellekte
  check('(e) sorgu katmanı atlandı', seen.length === 1, seen.length);
  pageHits.length = 0;
  await search.fetchPage(PAGE_URL, o);              // bu sayfa önbellekte
  await search.fetchPage(PAGE_URL, o);
  check('(e) sayfa katmanı atlandı (2 istek)', pageHits.length === 2, pageHits.length);
});

// ── (f) 304 ────────────────────────────────────────────────────────────────
T('(f) bayat sayfa → koşullu istek; 304 önbellekten döner', async () => {
  check('(f) sayfa TTL 24 sa', CACHE.TTL_PAGE_MS === 24 * 60 * 60 * 1000, CACHE.TTL_PAGE_MS);
  const o = OPT();
  pageHits.length = 0;
  const a = await search.fetchPage(PAGE_ALT, o);
  check('(f) ilk çekim 200', a.ok === true && a.cached !== true);
  check('(f) ilk istekte koşullu başlık YOK', !pageHits[0].headers['If-None-Match'], J(pageHits[0].headers));
  clock += CACHE.TTL_PAGE_MS + 1000;
  const b = await search.fetchPage(PAGE_ALT, o);
  check('(f) bayat girdi istek yaptı', pageHits.length === 2, pageHits.length);
  check('(f) If-None-Match gönderildi', pageHits[1].headers['If-None-Match'] === ETAG, J(pageHits[1].headers));
  check('(f) 304 → gövde indirilmedi, önbellekten döndü', b.ok === true && b.cached === true, J(b.cached));
  check('(f) metin değişmedi', b.text === a.text);
  const c = await search.fetchPage(PAGE_ALT, o);
  check('(f) 304 tazeleme sonrası yeni istek YOK', pageHits.length === 2, pageHits.length);
  check('(f) üçüncü çağrı önbellekten', c.cached === true);
});

// ── (g) URL kanonikleştirme ────────────────────────────────────────────────
T('(g) URL yazım farkı tek girdi sayılır', async () => {
  const o = OPT();
  const c1 = CACHE.canonicalUrl(`${PAGE_CANON}#bolum`);
  const c2 = CACHE.canonicalUrl(`${PAGE_CANON}?utm_source=twitter&utm_campaign=x`);
  const c3 = CACHE.canonicalUrl(`${PAGE_CANON}/`);
  check('(g) üç yazım aynı anahtar', c1 === c2 && c2 === c3, `${c1} | ${c2} | ${c3}`);
  check('(g) utm_ atıldı', c2 === PAGE_CANON, c2);
  check('(g) izleme dışı parametre korunur', CACHE.canonicalUrl(`${PAGE_CANON}?p=2`) === `${PAGE_CANON}?p=2`);
  check('(g) sorgu parametresi SIRASI eşitlenir', CACHE.canonicalUrl(`${PAGE_CANON}?b=2&a=1`) === CACHE.canonicalUrl(`${PAGE_CANON}?a=1&b=2`));
  pageHits.length = 0;
  const r1 = await search.fetchPage(`${PAGE_CANON}#bolum`, o);
  const r2 = await search.fetchPage(`${PAGE_CANON}?utm_source=twitter`, o);
  const r3 = await search.fetchPage(`${PAGE_CANON}/`, o);
  check('(g) üç yazım TEK istek', pageHits.length === 1, pageHits.length);
  check('(g) üçü de başarılı', r1.ok && r2.ok && r3.ok);
  check('(g) üçü de önbellekten döndü', r2.cached === true && r3.cached === true);
});

// ── (h) imza ve dil ────────────────────────────────────────────────────────
T('(h) arka uç imzası/dil değişince eski sonuç kullanılmaz', async () => {
  check('(h) searchKey imzaya duyarlı', CACHE.searchKey('q', 'a', 'tr') !== CACHE.searchKey('q', 'b', 'tr'));
  check('(h) searchKey dile duyarlı', CACHE.searchKey('q', 'a', 'tr') !== CACHE.searchKey('q', 'a', 'en'));
  check('(h) sorgu normalizasyonu', CACHE.searchKey('  Merhaba   Dünya ', 'a', 'tr') === CACHE.searchKey('merhaba dünya', 'a', 'tr'));
  seen.length = 0;
  await search.search('imza sorgusu', OPT());
  await search.search('imza sorgusu', OPT({ backendOrder: ['searxng', 'exa'] }));
  check('(h) imza değişince ağa çıkıldı', seen.length === 2, seen.length);
  seen.length = 0;
  const r = await search.search('imza sorgusu', OPT());
  check('(h) eski imza yine önbellekten', r.cached === true && seen.length === 0, seen.length);
});

// ── (i) negatif kanıt ──────────────────────────────────────────────────────
T('(i) NEGATİF: kazanç önbellekten geliyor', async () => {
  const onc = OPT({ noCache: true });
  seen.length = 0;
  await search.search('negatif sorgu', onc);
  await search.search('negatif sorgu', onc);
  check('negatif: önbelleksiz 2 istek', seen.length === 2, seen.length);
  seen.length = 0;
  const o = OPT();
  await search.search('negatif sorgu', o);
  await search.search('negatif sorgu', o);
  check('negatif: önbellekli 1 istek', seen.length === 1, seen.length);
  const taze = await search.search('taze sonuc sorgusu', o);
  check('negatif: taze sonuçta `cached` alanı YOK', !('cached' in taze), J(Object.keys(taze)));
  check('negatif: girdiler gerçekten diske yazıldı', entriesIn(TMP) >= 3, entriesIn(TMP));
});

// ── koşum ───────────────────────────────────────────────────────────────────
async function main() {
  const started = await startServer();
  srv = started.srv;
  BASE = `http://127.0.0.1:${started.port}`;
  installFakeFetch();
  for (const [name, fn] of cases) {
    try {
      await fn();
    } catch (e) {
      check(name + ': koşum hatası', false, String((e && e.stack) || e).slice(0, 400));
    }
  }
}

function shutdown() {
  if (realFetch) globalThis.fetch = realFetch;
  removeDirs();
  if (!srv) return;
  try { srv.closeAllConnections(); srv.close(); } catch { /* yoksay */ }
}

main().then(() => {
  let failed = 0;
  for (const r of results) {
    if (r.pass) console.log('  ok   ' + r.name + (r.extra ? '  — ' + r.extra : ''));
    else { failed++; console.log('  FAIL ' + r.name + (r.extra ? '  — ' + r.extra : '')); }
  }
  console.log(`\n${failed ? 'FAIL' : 'PASS'} (${results.length - failed}/${results.length})`);
  shutdown();
  process.exitCode = failed ? 1 : 0;
}).catch((e) => {
  console.log('koşum hatası: ' + String((e && e.stack) || e));
  shutdown();
  process.exitCode = 1;
});
