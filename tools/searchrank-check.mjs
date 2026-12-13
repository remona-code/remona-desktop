#!/usr/bin/env node
// check:searchrank — S4 (RRF füzyonu + sıralama) sözleşmesi.
//
// Bu dosya AĞA ÇIKMAZ ve Electron başlatmaz: yalnız `providers/search-rank.js`
// saf fonksiyonlarını sabit girdilerle ölçer. RRF matematiği sabit sayılarla
// doğrulanır (uydurma değil, formülün kendisi).
//
// Ölçülen iddialar (plan §6 S4 kabul maddeleri):
//   (a) 3 grupta 2. sıradaki URL, tek grupta 1. sıradakini GEÇER (RRF + uzlaşma)
//   (b) aynı host'tan 5 sonuç → çıktıda 3'e iner
//   (c) `utm_*`/`?ref=` farkı AYNI sayfa sayılır
//   (d) `seenBy` doğru sayılır (kaç bağımsız grup buldu)
//   (e) tek gruplu girdide SIRA KORUNUR (mevcut davranış bozulmaz)
// ve ek olarak: ağırlık bonusu (docs./gov/edu/github, teknikte Stack Overflow),
// ayna sayfa (snippet parmak izi), determinizm, boş/geçersiz girdi, taşınan
// `dedupeResults` sözleşmesi ve `search.js`in onu yeniden dışa açması.
//
// Kullanım: node tools/searchrank-check.mjs   (bitince çıktı: PASS/FAIL)

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '..');
const require = createRequire(import.meta.url);
const rank = require(path.join(appDir, 'providers', 'search-rank.js'));
const search = require(path.join(appDir, 'providers', 'search.js'));

const results = [];
function check(name, pass, extra) {
  results.push({ name, pass: !!pass, extra: extra === undefined ? '' : String(extra) });
}

const r = (url, extra = {}) => ({ url, title: extra.title || '', snippet: extra.snippet || '', ...extra });
const g = (query, list) => ({ query, source: 'test', results: list });

// ── (a) RRF matematiği: yaygın sonuç, tek gruptaki tepe sonucu geçer ──────
{
  const X = 'https://a.test/x';
  const Y = 'https://a.test/y';
  const fused = rank.fuse([
    g('q1', [r(Y), r(X)]),
    g('q2', [r('https://b.test/b1'), r(X)]),
    g('q3', [r('https://c.test/c1'), r(X)]),
  ], { limit: 10 });
  check('(a) ortak sonuç ilk sıraya geçti', fused[0] && fused[0].url === X, fused[0] && fused[0].url);
  // X: 3 × 1/(60+2) + uzlaşma 2 × 0.12 = 0,288387
  check('(a) RRF puanı formülle birebir', fused[0] && Math.abs(fused[0].score - 0.2884) < 0.0002, fused[0] && fused[0].score);
  const y = fused.find((x) => x.url === Y);
  check('(a) tek gruptaki tepe sonuç 1/61 puanında', y && Math.abs(y.score - 0.0164) < 0.0002, y && y.score);
  check('(a) ortak sonuç, tepe sonuçtan ÖNDE', fused.findIndex((x) => x.url === X) < fused.findIndex((x) => x.url === Y));
}

// ── (a2) RRF sabiti: iki grupta 1. sıra = 2/61 + uzlaşma ──────────────────
{
  const fused = rank.fuse([
    g('q1', [r('https://a.test/p')]),
    g('q2', [r('https://a.test/p')]),
  ], { limit: 5 });
  check('(a2) iki grupta 1. sıra puanı', fused.length === 1 && Math.abs(fused[0].score - 0.1528) < 0.0002, JSON.stringify(fused[0]));
  check('(a2) RRF_K sabiti 60', rank.RRF_K === 60, String(rank.RRF_K));
}

// ── (b) host çeşitliliği: aynı host'tan 5 sonuç çıktıda 3'e iner ──────────
{
  const many = [];
  for (let i = 1; i <= 5; i++) many.push(r('https://h1.test/' + i));
  const others = [];
  for (let i = 2; i <= 6; i++) others.push(r('https://h' + i + '.test/1'));
  const fused = rank.fuse([
    g('q1', many.concat(others)),
    g('q2', many.slice()),
  ], { limit: 20 });
  const h1 = fused.filter((x) => x.host === 'h1.test').length;
  check('(b) aynı host 3 sonuçla sınırlandı', h1 === 3, `${h1} sonuç`);
  check('(b) diğer hostlar korundu', fused.some((x) => x.host === 'h2.test'), fused.map((x) => x.host).join(','));
  check('(b) HOST_CAP sabiti 3', rank.HOST_CAP === 3, String(rank.HOST_CAP));
  // `perHost` yükseltilince tavan gevşer (kullanıcı tam liste isteyebilir).
  const wide = rank.fuse([g('q1', many.concat(others)), g('q2', many.slice())], { limit: 20, perHost: 10 });
  check('(b) perHost yükseltilince tam liste döner', wide.filter((x) => x.host === 'h1.test').length === 5, String(wide.filter((x) => x.host === 'h1.test').length));
}

// ── (c) izleme parametreleri sayfa kimliğine girmez ───────────────────────
{
  const fused = rank.fuse([
    g('q1', [r('https://a.test/doc?utm_source=nl&utm_medium=email'), r('https://a.test/other')]),
    g('q2', [r('https://a.test/doc/?ref=twitter'), r('https://a.test/third')]),
  ], { limit: 10 });
  const doc = fused.find((x) => /\/doc/.test(x.url));
  check('(c) izleme parametreli iki URL tek kayda indi', fused.filter((x) => /\/doc/.test(x.url)).length === 1, String(fused.length));
  check('(c) birleşen kayıt seenBy=2', doc && doc.seenBy === 2, doc && doc.seenBy);
  check('(c) www ve sondaki / eşitlenir', rank.normalizeUrl('https://www.a.test/doc/?utm_source=x#f') === 'https://a.test/doc', rank.normalizeUrl('https://www.a.test/doc/?utm_source=x#f'));
  check('(c) izleme listesi sabit', rank.TRACKING_PARAMS.has('utm_source') && rank.TRACKING_PARAMS.has('fbclid'), [...rank.TRACKING_PARAMS].slice(0, 3).join(','));
  check('(c) izleme parametresi OLMAYAN sorgu korunur', rank.normalizeUrl('https://a.test/s?q=1') === 'https://a.test/s?q=1', rank.normalizeUrl('https://a.test/s?q=1'));
}

// ── (d) seenBy: bağımsız grup sayısı ──────────────────────────────────────
{
  const U = 'https://a.test/u';
  const three = rank.fuse([g('q1', [r(U)]), g('q2', [r(U)]), g('q3', [r(U)])], { limit: 5 });
  check('(d) üç grupta seenBy=3', three[0] && three[0].seenBy === 3, three[0] && three[0].seenBy);
  const one = rank.fuse([g('q1', [r(U), r('https://b.test/v')])], { limit: 5 });
  check('(d) tek grupta seenBy=1', one.every((x) => x.seenBy === 1), JSON.stringify(one.map((x) => x.seenBy)));
}

// ── (e) TEK GRUP: sıra korunur (regresyon) ────────────────────────────────
{
  const urls = ['https://one.test/a', 'https://two.test/b', 'https://three.test/c'];
  const fused = rank.fuse([g('q1', urls.map((u) => r(u)))], { limit: 10 });
  check('(e) tek grupta sıra birebir korundu', JSON.stringify(fused.map((x) => x.url)) === JSON.stringify(urls), JSON.stringify(fused.map((x) => x.url)));
  const withDup = rank.fuse([g('q1', [r(urls[0]), r(urls[1]), r(urls[0]), r(urls[2])])], { limit: 10 });
  check('(e) tekrarlar atılır, sıra bozulmaz', JSON.stringify(withDup.map((x) => x.url)) === JSON.stringify(urls), JSON.stringify(withDup.map((x) => x.url)));
  const govRank2 = ['https://plain.test/1', 'https://x.gov/2'];
  const sg = rank.fuse([g('q1', govRank2.map((u) => r(u)))], { limit: 10 });
  check('(e) tek grupta ağırlık sırayı DEĞİŞTİRMEZ', sg[0].url === 'https://plain.test/1', JSON.stringify(sg.map((x) => x.url)));
}

// ── ağırlık bonusu (çok gruplu yol) ───────────────────────────────────────
{
  const fused = rank.fuse([
    g('q1', [r('https://plain.test/a')]),
    g('q2', [r('https://docs.x.test/b')]),
  ], { limit: 5 });
  check('ağırlık: docs. sonucu öne geçti', fused[0].url === 'https://docs.x.test/b', JSON.stringify(fused.map((x) => [x.url, x.score])));
  const so = [r('https://stackoverflow.com/q/1')];
  const plain = [r('https://plain.test/a')];
  const noTech = rank.fuse([g('q1', plain), g('q2', so)], { limit: 5 });
  const tech = rank.fuse([g('q1', plain), g('q2', so)], { limit: 5, tech: true });
  check('ağırlık: teknik sorguda Stack Overflow öne geçer', tech[0].url === 'https://stackoverflow.com/q/1', tech[0].url);
  check('ağırlık: teknik değilse bonus yok', noTech[0].url === 'https://plain.test/a', noTech[0].url);
  check('ağırlık: weightOf docs/gov/edu/github', rank.weightOf('docs.x.test') === 0.1 && rank.weightOf('x.gov') === 0.1 && rank.weightOf('x.edu') === 0.1 && rank.weightOf('github.com') === 0.1, String(rank.weightOf('docs.x.test')));
  check('ağırlık: bilinmeyen host 0', rank.weightOf('rastgele.test') === 0, String(rank.weightOf('rastgele.test')));
}

// ── ayna sayfa (aynı özet, başka alan adı) ────────────────────────────────
{
  const snip = 'Bu paragraf bir ayna sitede birebir aynı şekilde yayınlandığı için parmak izi eşleşir.';
  const fused = rank.fuse([
    g('q1', [r('https://origin.test/page', { snippet: snip })]),
    g('q2', [r('https://mirror.test/page', { snippet: snip })]),
  ], { limit: 10 });
  check('ayna: iki adres tek kayda indi', fused.length === 1, String(fused.length));
  check('ayna: seenBy=2', fused[0] && fused[0].seenBy === 2, fused[0] && fused[0].seenBy);
  check('ayna: kısa özet parmak izi üretmez', rank.snippetFp('kısa özet') === '', rank.snippetFp('kısa özet'));
  check('ayna: parmak izi deterministik', rank.snippetFp(snip) === rank.snippetFp(snip));
}

// ── determinizm / sınır durumlar ──────────────────────────────────────────
{
  const build = () => [
    g('q1', [r('https://a.test/1'), r('https://b.test/2'), r('https://a.test/3')]),
    g('q2', [r('https://b.test/2'), r('https://c.test/3')]),
  ];
  check('determinizm: aynı girdi aynı çıktı', JSON.stringify(rank.fuse(build(), { limit: 10 })) === JSON.stringify(rank.fuse(build(), { limit: 10 })));
  check('boş girdi → boş liste', rank.fuse([]).length === 0 && rank.fuse([g('q', [])]).length === 0);
  check('geçersiz girdi → boş liste', rank.fuse(null).length === 0 && rank.fuse(undefined).length === 0);
  const bad = rank.fuse([g('q1', [r('ftp://a.test/x'), r('javascript:void(0)'), r('https://ok.test/1')]), g('q2', [r('https://ok.test/1')])], { limit: 5 });
  check('http dışı adresler elenir', bad.length === 1 && bad[0].url === 'https://ok.test/1', JSON.stringify(bad.map((x) => x.url)));
  const limited = rank.fuse([g('q1', [r('https://a.test/1')]), g('q2', [r('https://b.test/1'), r('https://c.test/1')])], { limit: 2 });
  check('limit uygulanır', limited.length === 2, String(limited.length));
  check('host alanı doldurulur', rank.fuse([g('q1', [r('https://www.x.test/a')]), g('q2', [r('https://y.test/a')])], { limit: 5 }).every((x) => !!x.host), JSON.stringify(rank.fuse([g('q1', [r('https://www.x.test/a')]), g('q2', [r('https://y.test/a')])], { limit: 5 }).map((x) => x.host)));
}

// ── taşınan dedupeResults sözleşmesi + search.js uyumluluğu ───────────────
{
  const list = [r('https://a.test/x?p=1'), r('https://a.test/x?p=2'), r('https://b.test/y'), r('ftp://c.test/z')];
  const d = rank.dedupeResults(list, 10);
  check('dedupe: sorgu dizesi yok sayılır (host+yol)', d.length === 2 && d[0].url === 'https://a.test/x?p=1' && d[1].url === 'https://b.test/y', JSON.stringify(d.map((x) => x.url)));
  check('dedupe: http dışı elenir', d.every((x) => /^https:/.test(x.url)));
  check('dedupe: limit uygulanır', rank.dedupeResults(list, 1).length === 1);
  check('dedupe: host alanı doldurulur', rank.dedupeResults([r('https://www.a.test/x')], 5)[0].host === 'a.test', rank.dedupeResults([r('https://www.a.test/x')], 5)[0].host);
  check('search.js dedupeResults YENİDEN dışa açıyor', typeof search.dedupeResults === 'function');
  check('search.js fuse bağlı (aynı fonksiyon)', search.fuse === rank.fuse);
  check('search.js searchMany dışa açık', typeof search.searchMany === 'function');
  check('search.js tavanı 4 sorgu', search.SEARCH_PLAN_MAX_QUERIES === 4, String(search.SEARCH_PLAN_MAX_QUERIES));
}

// ── koşum ─────────────────────────────────────────────────────────────────
let failed = 0;
for (const x of results) {
  if (x.pass) console.log('  ok   ' + x.name + (x.extra ? '  — ' + x.extra : ''));
  else { failed++; console.log('  FAIL ' + x.name + (x.extra ? '  — ' + x.extra : '')); }
}
console.log(`\n${failed ? 'FAIL' : 'PASS'} (${results.length - failed}/${results.length})`);
process.exitCode = failed ? 1 : 0;
