#!/usr/bin/env node
// check:searchplan — S3: deterministik sorgu planı + `searchPlanned` bağlaması.
//
// Ağ kuralı: dış ağa ÇIKILMAZ (ağa bağlı denetim CI kapısı olamaz). Bunun
// yerine 127.0.0.1 üzerinde SAHTE bir SearXNG sunucusu koşar; sunucu her
// isteğin `q` parametresine göre AYRI bir sonuç üretir. Böylece "kaç sorgu
// gerçekten tele çıktı" ve "hangi sorgu çıktı" ÖLÇÜLÜR — yorumla değil sayıyla.
//
// İddialar:
//   (a) hata + sürüm sorusu TIRNAKLI imza alt sorgusu üretir ve bu alt sorgular
//       gerçekten arka uca gider; imza `44'te` dilimini üretmez (regresyon)
//   (b) determinizm: aynı girdi → aynı çıktı (50 koşu, tek çıktı); planlayıcı
//       hiç `require()` etmez (ağ/saat/rastgelelik yok)
//   (c) LLM yolu: zaman aşımı/hata → heuristiğe düşer ve toplam gecikme ≤ 2 sn;
//       başarılı çıktı BİRLEŞİR ve 4 sorguya kesilir; uydurulmuş URL reddedilir
//   (d) tavanlar: en çok 3 alt sorgu / 4 sorgu, her sorgu ≤ 120 karakter
//   (e) boş sorgu plan üretmez; `search()`ın hata metni AYNEN korunur, istek yok
//   (f) regresyon/negatif: `search()` çıktı şekli genişlemedi (plan/queries YOK)
//       ve tek istek atar; plan katkısı olmayan sade soru da tek sorgu yolundan
//       gider — yani yeni yol yalnız plan GERÇEKTEN bir şey kattığında devreye girer
//
// Kullanım: node tools/searchplan-check.mjs   (çıktı: PASS/FAIL (n/m))
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const search = require(path.join(appDir, 'providers', 'search.js'));
const planner = require(path.join(appDir, 'providers', 'search-plan.js'));

const results = [];
function check(name, pass, extra) {
  results.push({ name, pass: !!pass, extra: extra === undefined ? '' : String(extra) });
}
const J = (x) => JSON.stringify(x);

const BASE_RESULTS = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'searchplan', 'results.json'), 'utf8')).results;
const PLAN_SRC = fs.readFileSync(path.join(appDir, 'providers', 'search-plan.js'), 'utf8');

// ── sahte SearXNG sunucusu ──────────────────────────────────────────────────
// Sabit taban kümesi + sorguya ÖZEL tek kayıt. Sorguya özel kaydın URL'i
// sorgudan türetilir, böylece "bu alt sorgu koştu mu" doğrudan sonuçlardan da
// doğrulanabilir.
const seen = [];
function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
      seen.push({ q, url: req.url });
      const send = (status, ctype, body) => {
        res.writeHead(status, { 'Content-Type': ctype, 'Content-Length': Buffer.byteLength(body) });
        res.end(body);
      };
      if (!req.url.startsWith('/search')) { send(404, 'text/plain', 'yok'); return; }
      const slug = q.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'x';
      const body = JSON.stringify({
        query: q,
        results: [
          ...BASE_RESULTS,
          {
            url: `https://ornek.test/s/${slug}`,
            title: `Sorguya özel kayıt`,
            content: `Bu kayıt yalnızca su sorgu için üretildi: ${q}`,
            engine: 'test',
            publishedDate: null,
            score: 1,
          },
        ],
      });
      send(200, 'application/json', body);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

const cases = [];
const T = (name, fn) => cases.push([name, fn]);

// Yerel ağ ayarı: yalnız SearXNG açık, adresi 127.0.0.1.
const OFF = ['brave', 'firecrawl', 'exa', 'tavily', 'tinyfish', 'parallel', 'wikipedia', 'stackexchange'];
let srv = null;
let BASE = '';
// S11: bu kapı AĞI ölçer ("kaç sorgu tele çıktı") ve önbelleğin kendi kapısı
// `check:searchcache`tir. Önbellek açık kalsaydı ikinci çağrı ağa hiç çıkmaz ve
// sayı iddiaları anlamsızlaşırdı; ayrıca yazma yolu kullanıcının gerçek veri
// dizinine düşmez.
const local = (extra = {}) => ({ searxngUrl: BASE, backendOrder: ['searxng'], backendOff: OFF, noCache: true, ...extra });

// S3'ün ana örneği: hata METNİ + sürüm aynı soruda.
const Q = 'Electron 44\'te contextBridge hatası alıyorum: "Unable to load preload script" sürüm uyumu nasıl?';
const SIG = 'Unable to load preload script';

// ── (a) hata + sürüm → tırnaklı alt sorgular, tele çıkıyor ──────────────────
let planliIstek = 0;
T('(a) tırnaklı imza alt sorgusu', () => {
  const p = planner.plan(Q);
  check('(a) imza TIRNAKLI alt sorgu', p.subQueries.includes(`"${SIG}"`), J(p.subQueries));
  check('(a) imza + sürüm birlikte', p.subQueries.some((s) => s.includes(SIG) && s.includes('Electron 44')), J(p.subQueries));
  check('(a) REGRESYON: "te contextBridge..." dilimi üretilmiyor', !p.subQueries.some((s) => /te contextBridge/.test(s)), J(p.subQueries));
  check('(a) imza çıkarımı tırnaklı mesaj', planner.errorSignature(Q) === SIG, planner.errorSignature(Q));
  check('(a) niyetler sabit sırada', J(p.intents) === J(['error', 'version']), J(p.intents));
  check('(a) dil tr', p.language === 'tr', p.language);
  check('(a) en çok 3 alt sorgu', p.subQueries.length <= 3, p.subQueries.length);
});

T('(a) planlı arama alt sorguları gerçekten koşar', async () => {
  seen.length = 0;
  const r = await search.searchPlanned(Q, local());
  planliIstek = seen.length;
  check('(a) ok + sonuç', r.ok === true && r.results.length > 0, r.results.length);
  check('(a) birden çok sorgu tele çıktı', seen.length >= 2, seen.length);
  check('(a) imza sorgusu tele çıktı', seen.some((s) => s.q.includes(SIG)), J(seen.map((s) => s.q)));
  check('(a) sürüm sorgusu tele çıktı', seen.some((s) => s.q.includes('Electron 44')), J(seen.map((s) => s.q)));
  check('(a) plan alanı döndü', !!r.plan && r.plan.subQueries.length >= 1, J(r.plan));
  check('(a) rewritten plandan', r.plan.rewritten === planner.plan(Q).rewritten);
  check('(a) queries listesi plandan', Array.isArray(r.queries) && r.queries.length === 1 + r.plan.subQueries.length, J(r.queries));
  // Plan "dil arka uçlara geçer" diyor: alt sorgular tekrar yazılırken Türkçe
  // karakter düşse bile dil 'tr' kalmalı.
  check('(a) dil arka uca geçti (language=tr)', seen.every((s) => /[?&]language=tr/.test(s.url)), J(seen.map((s) => s.url)));
});

// ── (b) determinizm + saflık ────────────────────────────────────────────────
T('(b) determinizm ve saflık', () => {
  check('(b) aynı girdi → aynı çıktı', J(planner.plan(Q)) === J(planner.plan(Q)));
  const set = new Set();
  for (let i = 0; i < 50; i++) set.add(J(planner.plan(Q)));
  check('(b) 50 koşuda TEK çıktı', set.size === 1, set.size);
  check('(b) queriesOf deterministik', J(planner.queriesOf(Q)) === J(planner.queriesOf(Q)));
  // Saflık kanıtı: dosya hiçbir şey `require` etmiyorsa ağ/saat/rastgelelik
  // çağıracak bir yüzeyi de yoktur — determinizm böylece yapısal olarak kilitlenir.
  check('(b) planlayıcı hiç require() etmez', !/require\(/.test(PLAN_SRC), (PLAN_SRC.match(/require\(/g) || []).length);
  check('(b) planlayıcı Date/Math.random kullanmaz', !/\bDate\.now|Math\.random|new Date\b/.test(PLAN_SRC));
});

// ── (c) LLM yolu: düşüş, bütçe, doğrulama ──────────────────────────────────
T('(c) LLM zaman aşımı → heuristik, ≤ 2 sn', async () => {
  const t0 = Date.now();
  const r = await planner.planWithLlm(Q, { llm: () => new Promise(() => {}) });
  const dt = Date.now() - t0;
  check('(c) fallback işaretlendi', r.fallback === true, J(r.fallback));
  check('(c) alt sorgular heuristikle AYNI', J(r.subQueries) === J(planner.plan(Q).subQueries), J(r.subQueries));
  check('(c) gecikme ≤ 2 sn (ölçülen)', dt <= planner.LLM_TIMEOUT_MS + 500, `${dt} ms`);
});

T('(c) LLM hatası → heuristik', async () => {
  const r = await planner.planWithLlm(Q, { llm: () => { throw new Error('model yok'); } });
  check('(c) fallback işaretlendi', r.fallback === true);
  check('(c) ana sorgu korundu', r.rewritten === planner.plan(Q).rewritten);
});

T('(c) LLM çıktısı birleşir ve 4 sorguya kesilir', async () => {
  const r = await planner.planWithLlm('merhaba dünya', { llm: () => ['ek bir', 'ek iki', 'ek uc', 'ek dort'] });
  check('(c) llm bayrağı', r.llm === true);
  const list = planner.queriesOf(r);
  check('(c) toplam sorgu 4 (ana + 3)', list.length === 4, J(list));
  check('(c) ilk öğe ana sorgu', list[0] === r.rewritten, J(list));
});

T('(c) model uydurması reddedilir', () => {
  check('(c) URL reddedildi', J(planner.parseLlmPlan('["https://uydurma.test/a","gercek sorgu budur"]')) === J(['gercek sorgu budur']));
  check('(c) boş öğe atıldı', J(planner.parseLlmPlan('["", "   ", "gecerli sorgu"]')) === J(['gecerli sorgu']));
  check('(c) JSON olmayan çıktı satırlara ayrılır', planner.parseLlmPlan('- birinci sorgu\n- ikinci sorgu').length === 2);
  check('(c) en çok 3 öğe alınır', planner.parseLlmPlan(J(['a b c d e f g', 'h i j k l m n', 'o p q r s t u', 'v w x y z a b', 'c d e f g h i'])).length === 3);
});

// ── (d) tavanlar ────────────────────────────────────────────────────────────
T('(d) tavanlar ölçülüyor', async () => {
  check('(d) MAX_SUB_QUERIES = 3', planner.MAX_SUB_QUERIES === 3, planner.MAX_SUB_QUERIES);
  check('(d) MAX_QUERY_CHARS = 120', planner.MAX_QUERY_CHARS === 120, planner.MAX_QUERY_CHARS);
  check('(d) search.js tavanı 4', search.SEARCH_PLAN_MAX_QUERIES === 4, search.SEARCH_PLAN_MAX_QUERIES);
  check('(d) 5 alt sorgu 4 sorguya kesilir', planner.queriesOf({ rewritten: 'a', subQueries: ['b', 'c', 'd', 'e', 'f'] }).length === 4);
  check('(d) uzun sorgu 120 karaktere kırpılır', planner.clip('x'.repeat(400)).length === 120, planner.clip('x'.repeat(400)).length);
  // Uçtan uca: 9 sorguyla çağrılsa bile tele en çok 4 sorgu çıkar (kota tavanı).
  seen.length = 0;
  const nine = Array.from({ length: 9 }, (_, i) => `sorgu ${i}`);
  await search.searchMany(nine, local());
  check('(d) searchMany 9 → en çok 4 istek', seen.length <= 4, seen.length);
});

// ── (e) boş sorgu ───────────────────────────────────────────────────────────
T('(e) boş sorgu plan üretmez, hata aynen korunur', async () => {
  check('(e) plan boş', planner.plan('   ').empty === true);
  check('(e) queriesOf boş', planner.queriesOf('   ').length === 0);
  const rawErr = (await search.search('', local())).error;
  seen.length = 0;
  const r = await search.searchPlanned('   ', local());
  check('(e) ok false', r.ok === false);
  check('(e) hata metni search() ile AYNI', r.error === rawErr, `${r.error} / ${rawErr}`);
  check('(e) queries boş dizi', Array.isArray(r.queries) && r.queries.length === 0);
  check('(e) HİÇ istek atılmadı', seen.length === 0, seen.length);
});

// ── (f) regresyon + negatif kanıt ───────────────────────────────────────────
T('(f) search() sözleşmesi genişlemedi', async () => {
  seen.length = 0;
  const r = await search.search('Electron ipcRenderer nedir', local());
  check('(f) search() çıktısında plan YOK', !('plan' in r), J(Object.keys(r)));
  check('(f) search() çıktısında queries YOK', !('queries' in r), J(Object.keys(r)));
  check('(f) search() tek istek atar', seen.length === 1, seen.length);
  check('(f) search() sorguyu değiştirmez', r.query === 'Electron ipcRenderer nedir', r.query);
});

T('(f) plan katkısı yoksa tek sorgu yolu', async () => {
  seen.length = 0;
  const r = await search.searchPlanned('merhaba dünya', local());
  check('(f) queries tek öğe', r.queries.length === 1, J(r.queries));
  check('(f) tek istek', seen.length === 1, seen.length);
  check('(f) plan boş alt sorgu', r.plan.subQueries.length === 0, J(r.plan));
  check('(f) sonuçlar search() ile aynı', J(r.results) === J((await search.search('merhaba dünya', local())).results));
});

T('(f) NEGATİF: plansız yol imzayı ve sürümü ayıramaz', async () => {
  seen.length = 0;
  await search.search(Q, local());
  check('negatif: plansız yol TEK sorgu atar', seen.length === 1, seen.length);
  // Kullanıcı imzayı zaten yazdığı için ham sorgu onu İÇERİR; ölçülen şey
  // ham sorgunun DEĞİŞTİRİLMEDEN gönderilmesi ve AYRI bir imza sorgusunun
  // hiç üretilmemesidir.
  check('negatif: plansız yol sorguyu değiştirmez', seen[0].q === Q, seen[0] && seen[0].q);
  check('negatif: plansız yolda AYRI imza sorgusu yok', !seen.some((s) => s.q === `"${SIG}"`), J(seen.map((s) => s.q)));
  check('negatif: planlı yol daha çok sorgu taradı', planliIstek > seen.length, `${planliIstek} > ${seen.length}`);
});

T('(f) NEGATİF KANIT: eski tırnak kalıbı imzayı bozuyordu', () => {
  // Düzeltilen kusur: TEK tırnak sınıfından oluşan eski kalıp, `44'te`
  // içindeki apostrofu AÇILIŞ tırnağı sanıyor ve imzayı bir sonraki ÇİFT
  // tırnağa kadar olan dilimden üretiyordu. Kapı bunu kendi içinde koşturur:
  // eski davranış yeniden gelirse `(a) REGRESYON` iddiası kırmızıya düşer.
  const OLD_QUOTED_RE = /["'“”‘’]([^"'“”‘’]{8,120})["'“”‘’]/;
  const oldSig = (OLD_QUOTED_RE.exec(Q) || [])[1] || '';
  check('negatif: eski kalıp gerçekten çöp dilim üretir', /te contextBridge/.test(oldSig), oldSig);
  check('negatif: yeni kalıp doğru imzayı verir', planner.errorSignature(Q) === SIG, planner.errorSignature(Q));
  check('negatif: ikisi FARKLI (düzeltme iş yapıyor)', oldSig !== planner.errorSignature(Q), `${oldSig} ≠ ${planner.errorSignature(Q)}`);
});

// ── koşum ───────────────────────────────────────────────────────────────────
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

// Kapanış: açık soketlerle `process.exit` yarışıyordu (libuv assertion).
// Önce bağlantılar kapatılır, çıkış kodu `exitCode` ile verilir.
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
