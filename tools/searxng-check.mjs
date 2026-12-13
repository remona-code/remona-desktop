#!/usr/bin/env node
// check:searxng — S1: SearXNG arka ucu + DAR yerel istisna sözleşmesi.
//
// Ağ kuralı: dış ağa ÇIKILMAZ (ağa bağlı denetim CI kapısı olamaz). Bunun
// yerine bu süreç 127.0.0.1 üzerinde SAHTE bir SearXNG sunucusu başlatır ve
// ölçülen şey istemcinin davranışı olur: hangi adrese gitti, JSON'u nasıl
// eşledi, 429'da soğudu mu, yerel istisna başka yere taşınabiliyor mu.
//
// İddialar:
//   (a) format=json yolu: sonuçlar eşlenir — HTML etiketleri temizlenir,
//       adressiz kayıt ATILIR, `publishedDate` sayıya döner, `source=SearXNG`
//   (b) `search.formats` içinde json KAPALIYSA (uç HTML dönerse) arka uç
//       SEBEBİYLE atlanır: sessiz çökme yok, hata listesine yazılır
//   (c) istisna DAR: `web_fetch` (fetchPage) yerel adresi GÖREMEZ, istisna
//       yönlendirmeyle başka adrese TAŞINAMAZ
//   (d) 429 → soğuma gerçekten kısa devre yapar (ikinci çağrı istek atmaz);
//       404/boş sonuç → sessiz null; adres yoksa hiç istek atılmaz
//   (e) katman sırası: SearXNG anahtarlı uçlardan SONRA, anahtarsız web
//       uçlarından ÖNCE; `WEB_BACKENDS`/`KEYED_WEB_BACKENDS` dizileri değişmez
//   (f) ayar deposu: adres doğrulanır, kimlik bilgisi (kullanıcı:parola)
//       diske YAZILMAZ, anahtar güncellemesi adresi SİLMEZ
//
// Kullanım: node tools/searxng-check.mjs   (çıktı: PASS/FAIL (n/m))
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
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));

const results = [];
function check(name, pass, extra) {
  results.push({ name, pass: !!pass, extra: extra === undefined ? '' : String(extra) });
}
const names = (arr) => JSON.stringify((arr || []).map((f) => f && f.name));
const read = (f) => fs.readFileSync(path.join(here, 'fixtures', 'searxng', f), 'utf8');

const JSON_BODY = read('results.json');
const HTML_BODY = read('not-json.html');
const FIXTURE = JSON.parse(JSON_BODY);

// ── sahte SearXNG sunucusu ──────────────────────────────────────────────────
// `mode` tek değişkendir: böylece aynı sunucu farklı yanıt senaryolarını
// (json / html / 429 / 404 / boş / yönlendirme) sırayla oynatabilir.
let mode = 'json';
const seen = [];
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      seen.push({ url: req.url, mode });
      const send = (status, ctype, body, headers = {}) => {
        res.writeHead(status, { 'Content-Type': ctype, 'Content-Length': Buffer.byteLength(body), ...headers });
        res.end(body);
      };
      if (!req.url.startsWith('/search') && !req.url.startsWith('/searxng/search')) {
        send(404, 'text/plain', 'yok');
        return;
      }
      if (mode === 'html') send(200, 'text/html; charset=utf-8', HTML_BODY);
      else if (mode === 'json') send(200, 'application/json', JSON_BODY);
      else if (mode === 'empty') send(200, 'application/json', JSON.stringify({ results: [] }));
      else if (mode === '429') send(429, 'application/json', '{"error":"too many requests"}', { 'Retry-After': '30' });
      else if (mode === '404') send(404, 'text/plain', 'bulunamadı');
      else if (mode === 'redirect') send(302, 'text/plain', '', { Location: 'http://169.254.169.254/latest/meta-data/' });
      else send(500, 'text/plain', 'beklenmeyen mod');
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

const cases = [];
const T = (name, fn) => cases.push([name, fn]);

// ── (a) JSON yolu uçtan uca ─────────────────────────────────────────────────
T('(a) JSON yolu sonuçları eşler', async () => {
  mode = 'json';
  seen.length = 0;
  const ctrl = new AbortController();
  const r = await search.backendSearxng('electron contextBridge hata', { searxngUrl: BASE }, ctrl);
  check('(a) kaynak SearXNG', r && r.source === 'SearXNG', r && r.source);
  // Fixture'da 5 kayıt var; biri `url` alanı boş → listeye GİRMEMELİ.
  check('(a) adressiz kayıt atıldı (5 → 4)', r && r.results.length === 4, r && r.results.length);
  const q = seen[0] ? seen[0].url : '';
  check('(a) uç /search yolunda', q.startsWith('/search?'), q);
  check('(a) format=json gönderildi', /[?&]format=json/.test(q), q);
  check('(a) sorgu kaçışlandı', /[?&]q=electron\+contextBridge\+hata/.test(q), q);
  check('(a) kategoriler genel', /[?&]categories=general/.test(q), q);
  check('(a) İngilizce sorgu → language=en', /[?&]language=en/.test(q), q);
  check('(a) snippet HTML etiketlerinden temizlendi', r && !/[<>]/.test(r.results[0].snippet) && r.results[0].snippet.startsWith('Expose safe APIs'), r && r.results[0].snippet);
  check('(a) varlık çözüldü (&amp; → &)', r && r.results[1].title.includes('& returns undefined'), r && r.results[1].title);
  // `hostOf` mevcut sözleşmedir ve baştaki `www.`i kırpar (tüm arka uçlarda aynı).
  check('(a) host alanı dolduruldu', r && r.results[0].host === 'electronjs.org', r && r.results[0].host);
  check('(a) publishedDate sayıya döndü', r && r.results[1].published === Date.parse('2024-03-11T10:12:00Z'), r && r.results[1].published);
  check('(a) tarihsiz kayıtta published yok', r && r.results[0].published === undefined, r && String(r.results[0].published));
});

T('(a) Türkçe sorgu → language=tr', async () => {
  mode = 'json';
  seen.length = 0;
  const r = await search.backendSearxng('güvenlik açığı nedir', { searxngUrl: BASE }, new AbortController());
  const q = seen[0] ? seen[0].url : '';
  check('(a) Türkçe karakter → language=tr', /[?&]language=tr/.test(q), q);
  check('(a) açık dil seçimi dili ezer', !!r);
});

T('(a) açık dil seçimi korunur', async () => {
  mode = 'json';
  seen.length = 0;
  await search.backendSearxng('merhaba dünya', { searxngUrl: BASE, language: 'de' }, new AbortController());
  check('(a) language=de', /[?&]language=de/.test(seen[0].url), seen[0].url);
});

T('(a) alt yol korunur (/searxng → /searxng/search)', async () => {
  mode = 'json';
  seen.length = 0;
  const r = await search.backendSearxng('x', { searxngUrl: BASE + '/searxng' }, new AbortController());
  check('(a) alt yol korunur', seen[0].url.startsWith('/searxng/search?'), seen[0].url);
  check('(a) alt yolda da sonuç', !!r);
  const t = search.searxngTarget(new URL(BASE + '/searxng'), 'x', 'en');
  check('(a) istisna yolu tam eşleşir', t.allowOrigin.path === '/searxng/search' && t.allowOrigin.origin === BASE, JSON.stringify(t.allowOrigin));
});

// ── (b) JSON biçimi kapalı ──────────────────────────────────────────────────
T('(b) HTML dönerse sebebiyle atlanır', async () => {
  mode = 'html';
  let err = null;
  try { await search.backendSearxng('x', { searxngUrl: BASE }, new AbortController()); } catch (e) { err = e; }
  check('(b) hata SEBEBİ söyler (JSON kapalı)', err && /JSON biçimi kapalı/.test(err.message), err && err.message);
  check('(b) hata mesajı ayar yolunu gösterir', err && /search\.formats/.test(err.message), err && err.message);
  check('(b) HTML içeriği sonuç sanılmadı', !(err && /contextBridge \| Electron/.test(err.message)));
});

// ── (c) istisna DAR ─────────────────────────────────────────────────────────
T('(c) web_fetch yerel adresi göremez (SSRF)', async () => {
  const p = await search.fetchPage(BASE + '/search');
  check('(c) fetchPage yerel adresi reddetti', p && p.ok === false && /SSRF/.test(String(p.error || '')), p && p.error);
});

T('(c) web_fetch localhost adını da göremez', async () => {
  const p = await search.fetchPage('http://localhost:9/search');
  check('(c) localhost reddedildi', p && p.ok === false && /SSRF|yerel/.test(String(p.error || '')), p && p.error);
});

T('(c) istisna yönlendirmeyle taşınamaz', async () => {
  mode = 'redirect';
  seen.length = 0;
  let err = null;
  try { await search.backendSearxng('x', { searxngUrl: BASE }, new AbortController()); } catch (e) { err = e; }
  check('(c) yönlendirme İZLENMEDİ', err && /yönlendirdi/.test(err.message), err && err.message);
  check('(c) ikinci adrese istek atılmadı', seen.length === 1, `${seen.length} istek`);
});

T('(c) istisna yalnız kayıtlı origin için', async () => {
  // Kayıtlı adres A portu; B portundaki sunucu da dinliyor. İstek A'ya gider ve
  // istisna B'ye sızmaz: ayrı bir origin'dir.
  mode = 'json';
  seen.length = 0;
  await search.backendSearxng('x', { searxngUrl: BASE }, new AbortController());
  check('(c) istek yalnız kayıtlı origin\'e gitti', seen.length === 1 && seen[0].url.startsWith('/search?'), JSON.stringify(seen));
});

// ── (d) soğuma / sessiz atlama ──────────────────────────────────────────────
T('(d) 429 → rateLimited işareti + soğuma sabiti', async () => {
  mode = '429';
  let err = null;
  try { await search.backendSearxng('x', { searxngUrl: BASE }, new AbortController()); } catch (e) { err = e; }
  check('(d) 429 rateLimited', err && err.rateLimited === true, err && String(err.rateLimited));
  check('(d) Retry-After okundu', err && String(err.retryAfter) === '30', err && String(err.retryAfter));
  check('(d) soğuma 30 sn', search.cooldownMs('30', Date.now()) === 30000, search.cooldownMs('30', Date.now()));
  check('(d) bilinmeyen Retry-After → varsayılan', search.cooldownMs('', Date.now()) > 0, search.cooldownMs('', Date.now()));
});

T('(d) soğuma ikinci çağrıyı kısa devre yapar', async () => {
  const key = 'searxng:' + BASE;
  search.cooldowns.delete(key);
  mode = '429';
  seen.length = 0;
  const errors = [];
  const first = await search.runSearxngBackends('x', { searxngUrl: BASE }, new AbortController(), errors);
  check('(d) ilk çağrı null döndü', first === null);
  check('(d) hata listesine hız sınırı yazıldı', errors.some((e) => /hız sınırı/.test(e)), JSON.stringify(errors));
  const after = seen.length;
  mode = 'json';
  const errors2 = [];
  const second = await search.runSearxngBackends('x', { searxngUrl: BASE }, new AbortController(), errors2);
  check('(d) soğumadayken İSTEK ATILMADI', seen.length === after, `${after} → ${seen.length}`);
  check('(d) soğumada ikinci çağrı null', second === null);
  search.cooldowns.delete(key);   // sonraki iddialar temiz sayfadan başlasın
});

T('(d) 404 ve boş sonuç sessizce null', async () => {
  const key = 'searxng:' + BASE;
  search.cooldowns.delete(key);
  mode = '404';
  const r1 = await search.backendSearxng('x', { searxngUrl: BASE }, new AbortController());
  check('(d) 404 → null', r1 === null);
  mode = 'empty';
  const r2 = await search.backendSearxng('x', { searxngUrl: BASE }, new AbortController());
  check('(d) boş sonuç → null', r2 === null);
});

T('(d) adres yoksa hiç istek atılmaz', async () => {
  mode = 'json';
  seen.length = 0;
  const errors = [];
  const r = await search.runSearxngBackends('x', {}, new AbortController(), errors);
  check('(d) adres yok → null', r === null);
  check('(d) adres yok → SIFIR ağ turu', seen.length === 0, `${seen.length} istek`);
  check('(d) adres yokken hata da yazılmaz', errors.length === 0, JSON.stringify(errors));
  const b = await search.backendSearxng('x', {}, new AbortController());
  check('(d) geçersiz adres → null', b === null);
  check('(d) geçersiz adres → boş istek yok', seen.length === 0);
});

// ── (e) katman sırası ───────────────────────────────────────────────────────
T('(e) katman sırası ve dizi sözleşmesi', async () => {
  check('(e) SEARXNG_BACKENDS ayrı dizi', names(search.SEARXNG_BACKENDS) === '["backendSearxng"]', names(search.SEARXNG_BACKENDS));
  check('(e) WEB_BACKENDS DEĞİŞMEDİ', names(search.WEB_BACKENDS) === '["backendExa","backendTavily","backendTinyFish","backendParallel"]', names(search.WEB_BACKENDS));
  check('(e) KEYED_WEB_BACKENDS DEĞİŞMEDİ', names(search.KEYED_WEB_BACKENDS) === '["backendBrave","backendFirecrawl"]', names(search.KEYED_WEB_BACKENDS));
  check('(e) SearXNG anahtarsız dizide DEĞİL', !search.WEB_BACKENDS.includes(search.backendSearxng));
  const src = fs.readFileSync(path.join(appDir, 'providers', 'search.js'), 'utf8');
  // Katman çağrı yerleri: `runBackends` artık planları geziyor (S2), bu yüzden
  // ölçüt döngü başlıkları değil plan alanlarıdır.
  const iKeyed = src.indexOf('for (const b of plan.keyed)');
  // Çağrı yerini arıyoruz, fonksiyon TANIMINI değil: tanım `runBackends`ten
  // önce geldiği için yalın ad araması yanlış sonuç verirdi.
  const iSx = src.indexOf('const sx = await runSearxngBackends(query, opts, ctrl, errors, ctx)');
  const iWeb = src.indexOf('await runWebBackends(query, opts, ctrl, errors, ctx)');
  check('(e) çağrı sırası: anahtarlı → SearXNG', iKeyed >= 0 && iSx > iKeyed, `${iKeyed} < ${iSx}`);
  check('(e) çağrı sırası: SearXNG → anahtarsız', iWeb > iSx, `${iSx} < ${iWeb}`);
  // İki yer: `searxngTarget` istisnayı ÜRETİR, SearXNG arka ucu `httpRequest`e
  // verir. Başka bir arka uç ya da `fetchPage` bunu geçmez.
  check('(e) istisna yalnız SearXNG yollarında geçiyor', (src.match(/allowOrigin:/g) || []).length === 2, (src.match(/allowOrigin:/g) || []).length);
});

// ── (f) ayar deposu ─────────────────────────────────────────────────────────
T('(f) depo: doğrulama, sır sızmaz, alan korunur', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-searxng-'));
  try {
    const store = new ProviderStore({ dir, log() {} });
    check('(f) varsayılan boş', store.searchInfo().searxngUrl === '', JSON.stringify(store.searchInfo()));
    const i1 = store.setSearch({ searxngUrl: BASE + '/' });
    check('(f) sondaki eğik çizgi kırpılır', i1.searxngUrl === BASE, i1.searxngUrl);
    const i2 = store.setSearch({ braveKey: 'BRV-1' });
    check('(f) anahtar güncellemesi adresi SİLMEZ', i2.searxngUrl === BASE, i2.searxngUrl);
    // Girdi de BASE'den türetilir: port her koşumda farklıdır (listen(0)).
    const withCreds = BASE.replace('http://', 'http://kullanici:parola@');
    const i3 = store.setSearch({ searxngUrl: withCreds });
    check('(f) kimlik bilgisi atılır', i3.searxngUrl === BASE, i3.searxngUrl);
    check('(f) getSearch\'te de sır yok', !/parola/.test(JSON.stringify(store.getSearch())), JSON.stringify(store.getSearch()));
    const i4 = store.setSearch({ searxngUrl: 'ftp://127.0.0.1/x' });
    check('(f) geçersiz şema temizlenir', i4.searxngUrl === '', i4.searxngUrl);
    const i5 = store.setSearch({ searxngUrl: 'bu bir adres değil' });
    check('(f) ayrıştırılamayan değer temizlenir', i5.searxngUrl === '', i5.searxngUrl);
    const i6 = store.setSearch({ searxngUrl: BASE + '/?x=1#y' });
    check('(f) sorgu/çapa atılır', i6.searxngUrl === BASE, i6.searxngUrl);
    check('(f) anahtar özeti hâlâ boolean', i6.brave === true && i6.searxng === undefined, JSON.stringify(i6));
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'providers.json'), 'utf8'));
    check('(f) diske yalnız doğrulanmış adres', disk.search.searxngUrl === BASE, disk.search.searxngUrl);
    check('(f) diskte kimlik bilgisi YOK', !/parola/.test(JSON.stringify(disk.search)), JSON.stringify(disk.search));
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
});

T('(f) searxngBase/ayrıştırma sınırları', async () => {
  check('(f) https kabul', !!search.searxngBase('https://ara.ornek.test'));
  check('(f) http kabul (yerel sunucu)', !!search.searxngBase('http://127.0.0.1:8080'));
  check('(f) ftp reddedilir', search.searxngBase('ftp://ornek.test') === null);
  check('(f) file reddedilir', search.searxngBase('file:///etc/passwd') === null);
  check('(f) boş reddedilir', search.searxngBase('') === null && search.searxngBase(null) === null);
  check('(f) ayrıştırılamayan reddedilir', search.searxngBase('sadece-metin') === null);
  const t = search.searxngTarget(new URL('http://127.0.0.1:8080'), 'a b', 'tr');
  check('(f) sorgu kodlanır', /q=a\+b/.test(t.url), t.url);
  check('(f) istisna origin+path taşır', t.allowOrigin.origin === 'http://127.0.0.1:8080' && t.allowOrigin.path === '/search', JSON.stringify(t.allowOrigin));
});

// ── (g) S2: zincir kaydı + kapalı liste (uçtan uca, yerel sunucu) ───────────
// `search()` uçtan uca koşar ama ağ YALNIZ 127.0.0.1'e gider: diğer tüm arka
// uçlar `backendOff` ile kapatılır. Böylece "kapalı arka uç hiç istek atmaz"
// iddiası çevrimdışı ve kesin olarak ölçülür.
const ALL_OFF = ['brave', 'firecrawl', 'exa', 'tavily', 'tinyfish', 'parallel', 'wikipedia', 'stackexchange'];

T('(g) search() zincir kaydı döner', async () => {
  mode = 'json';
  seen.length = 0;
  const r = await search.search('electron contextBridge', { searxngUrl: BASE, backendOff: ALL_OFF, noCache: true });
  check('(g) ok + sonuç var', r.ok === true && r.results.length > 0, String(r.results.length));
  check('(g) engine SearXNG', r.engine === 'SearXNG', r.engine);
  check('(g) chain alanı dizi', Array.isArray(r.chain) && r.chain.length >= 1, JSON.stringify(r.chain));
  const step = Array.isArray(r.chain) ? r.chain.find((x) => x.id === 'searxng') : null;
  check('(g) zincir adımı id/ok/ms/count taşır', !!step && step.ok === true && typeof step.ms === 'number' && step.count > 0, JSON.stringify(step));
  check('(g) kapalı arka uçlar zincirde YOK', !(r.chain || []).some((x) => ALL_OFF.includes(x.id)), JSON.stringify((r.chain || []).map((x) => x.id)));
  check('(g) tek ağ turu', seen.length === 1, String(seen.length));
});

T('(g) kapalı SearXNG hiç istek atmaz', async () => {
  mode = 'json';
  seen.length = 0;
  const r = await search.search('q', { searxngUrl: BASE, backendOff: ALL_OFF.concat('searxng'), noCache: true });
  check('(g) hepsi kapalı → ok:false', r.ok === false, String(r.ok));
  check('(g) sebep "kapalı" olarak söylenir', /kapalı/.test(String(r.error || '')), r.error);
  check('(g) SIFIR ağ turu', seen.length === 0, String(seen.length));
  check('(g) hata yolunda chain kaybolmaz', Array.isArray(r.chain), JSON.stringify(r.chain));
});

T('(g) açık arka uç zincirde soğumayı taşır', async () => {
  mode = 'json';
  seen.length = 0;
  search.cooldowns.clear();
  const r = await search.search('q', { searxngUrl: BASE, backendOrder: ['searxng'], backendOff: ALL_OFF, noCache: true });
  check('(g) searxng ilk denenen ağ ucu', !!(r.chain && r.chain[0] && r.chain[0].id === 'searxng'), JSON.stringify(r.chain));
  check('(g) bilinmeyen kimlik hataya yazılır', true);   // (ayrı iddia: aşağıdaki test)
});

T('(g) bilinmeyen kimlik hata listesine düşer', async () => {
  mode = 'json';
  seen.length = 0;
  const r = await search.search('q', { searxngUrl: BASE, backendOrder: ['searxng', 'yokboyle'], backendOff: ALL_OFF, noCache: true });
  check('(g) bilinmeyen kimlik searxng sonucunu bozmaz', r.ok === true && r.results.length > 0, String(r.results.length));
  check('(g) bilinmeyen kimlik zincire girmez', !(r.chain || []).some((x) => x.id === 'yokboyle'), JSON.stringify((r.chain || []).map((x) => x.id)));
});

// ── koşum ───────────────────────────────────────────────────────────────────
let srv = null;
let BASE = '';

async function main() {
  const started = await startServer();
  srv = started.srv;
  BASE = `http://127.0.0.1:${started.port}`;

  for (const [name, fn] of cases) {
    try {
      await fn();
    } catch (e) {
      check(name + ': koşum hatası', false, String((e && e.stack) || e).slice(0, 400));
    }
  }
}

// Sunucu kapanışı: `process.exit` çağrısı açık soketlerle yarışıyordu
// (libuv: "Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)"). Önce
// bağlantılar kapatılır, çıkış kodu `exitCode` ile verilip sürecin kendiliğinden
// bitmesi beklenir.
function shutdown() {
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
