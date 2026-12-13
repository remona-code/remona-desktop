#!/usr/bin/env node
// Uygulama web araması — OpenCode sağlayıcı katmanı (SAF, ağa çıkmaz).
//
// Sözleşme (providers/search.js):
//   1) Anahtarsız GERÇEK web katmanı vardır: Exa, Tavily, TinyFish, Parallel.
//      Hepsi OpenCode'un MCP `tools/call` biçimini kullanır; API anahtarı
//      gerektirmez. Anahtarsızken bile arama Wikipedia'ya düşmeden gerçek
//      web indeksinden sonuç döndürür.
//   2) Firecrawl ve Brave anahtar ŞART koşar: anahtar yoksa HİÇ İSTEK ATILMAZ
//      (boşuna ağ turu ve gecikme olmasın).
//   3) 429 dönen uç soğumaya alınır (retry-after'a göre) ve sıradaki denenir.
//   4) Arama anahtarları renderer'a SIZMAZ: yalnız "anahtar var mı" bilgisi
//      (boolean) görünür.
//
// Bu dosya ağa ÇIKMAZ: yalnız saf ayrıştırıcıları, katman sıralamasını ve
// depo sözleşmesini ölçer. Gerçek uçlara canlı istek atan bir denetim CI'ya
// bağlanamaz (uçlar bölge/kota durumuna göre değişir).
//
// Kullanım: node tools/websearch-check.mjs   (bitince çıktı: PASS/FAIL)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');

const results = [];
// check(name, koşul, hataAyrıntısı, okAyrıntısı) — okAyrıntısı yalnız GEÇERKEN
// yazdırılır: teşhis metni başarı satırında "FAIL gibi" görünmesin.
const check = (name, cond, failDetail = '', okDetail = '') =>
  results.push({ name, pass: !!cond, extra: cond ? okDetail : failDetail });

const search = require(path.join(appDir, 'providers', 'search.js'));
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));

const names = (list) => (Array.isArray(list) ? list.map((f) => f && f.name) : []);

// ── 1) MCP yanıt ayrıştırma ──────────────────────────────────────────────

function caseMcpParse() {
  // OpenCode uçları yanıtı ya düz JSON ya da SSE çerçevesi olarak verir.
  const plain = search.mcpParseResult('{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"MERHABA"}]}}');
  check('MCP: düz JSON yanıtı ayrıştırıldı', !!plain && search.mcpText(plain) === 'MERHABA', JSON.stringify(plain && search.mcpText(plain)));

  const sse = search.mcpParseResult('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"SSE-GOVDE"}]}}\n\n');
  check('MCP: SSE (data:) çerçevesi ayrıştırıldı', !!sse && search.mcpText(sse) === 'SSE-GOVDE', JSON.stringify(sse && search.mcpText(sse)));

  check('MCP: bozuk gövde undefined (arama düşmez)', search.mcpParseResult('bu JSON değil') === undefined, String(search.mcpParseResult('bu JSON değil')));

  // content[] içinde metin olmayan bloklar atlanır.
  const mixed = { content: [{ type: 'image', data: 'x' }, { type: 'text', text: 'İKİNCİ' }] };
  check('MCP: metin olmayan içerik blokları atlandı', search.mcpText(mixed) === 'İKİNCİ', search.mcpText(mixed));
  check('MCP: içerik yoksa boş metin', search.mcpText(null) === '' && search.mcpText({}) === '', JSON.stringify(search.mcpText({})));
}

// ── 2) Exa metin biçimi ──────────────────────────────────────────────────

function caseExaParse() {
  const text = [
    'Title: ipcRenderer | Electron',
    'URL: https://www.electronjs.org/docs/latest/api/ipc-renderer',
    'Published: N/A',
    'Author: N/A',
    'Highlights:',
    'ipcRenderer.invoke kanal üzerinden sonuç döndürür.',
    '',
    '---',
    '',
    'Title: N/A',
    'URL: https://example.com/ikinci',
    'Published: 2024-05-01',
    'Highlights:',
    'İkinci sayfanın özeti.',
  ].join('\n');
  const rows = search.parseExaText(text);
  check('Exa: iki blok ayrıştırıldı', rows.length === 2, JSON.stringify(rows.map((r) => r.url)));
  check('Exa: başlık ve özet alındı', rows[0] && rows[0].title === 'ipcRenderer | Electron' && /invoke/.test(rows[0].snippet), JSON.stringify(rows[0] && { t: rows[0].title, s: rows[0].snippet }));
  check('Exa: Published "N/A" → tarih YOK', rows[0] && rows[0].published === undefined, String(rows[0] && rows[0].published));
  check('Exa: geçerli tarih → published dolu', rows[1] && Number.isFinite(rows[1].published), String(rows[1] && rows[1].published));
  check('Exa: "N/A" başlık boş bırakıldı', rows[1] && rows[1].title === '', JSON.stringify(rows[1] && rows[1].title));
  check('Exa: host adresten türetildi', rows[0] && rows[0].host === 'electronjs.org', String(rows[0] && rows[0].host));
  check('Exa: URL olmayan blok atlandı', search.parseExaText('Title: x\nHighlights:\nyok').length === 0, 'URL yok ama sonuç üretildi');
  check('Exa: http olmayan URL atlandı', search.parseExaText('URL: ftp://a/b\nHighlights: x').length === 0, 'ftp URL kabul edildi');
}

// ── 3) Soğuma (429) hesabı ───────────────────────────────────────────────

function caseCooldown() {
  const now = Date.now();
  check('soğuma: saniye cinsinden retry-after', search.cooldownMs('30', now) === 30000, String(search.cooldownMs('30', now)));
  check('soğuma: boş retry-after → varsayılan 60 sn', search.cooldownMs('', now) === 60000, String(search.cooldownMs('', now)));
  check('soğuma: anlamsız değer → varsayılan 60 sn', search.cooldownMs('ne-zaman', now) === 60000, String(search.cooldownMs('ne-zaman', now)));
  check('soğuma: negatif saniye → varsayılan 60 sn', search.cooldownMs('-5', now) === 60000, String(search.cooldownMs('-5', now)));
  const future = new Date(now + 45000).toUTCString();
  const fromDate = search.cooldownMs(future, now);
  check('soğuma: HTTP-date retry-after → kalan süre', fromDate > 40000 && fromDate <= 46000, String(fromDate));
  const past = new Date(now - 60000).toUTCString();
  check('soğuma: geçmiş tarih → 0 sn', search.cooldownMs(past, now) === 0, String(search.cooldownMs(past, now)));
  check('soğuma: durum paylaşılan (Map)', search.cooldowns instanceof Map, String(search.cooldowns && search.cooldowns.constructor && search.cooldowns.constructor.name));
}

// ── 4) Katman sıralaması ve uç adresleri ─────────────────────────────────

function caseLayers() {
  check('katman: anahtarsız gerçek-web uçları Exa→Tavily→TinyFish→Parallel',
    JSON.stringify(names(search.WEB_BACKENDS)) === '["backendExa","backendTavily","backendTinyFish","backendParallel"]',
    JSON.stringify(names(search.WEB_BACKENDS)));
  check('katman: anahtar zorunlu uçlar Brave + Firecrawl',
    JSON.stringify(names(search.KEYED_WEB_BACKENDS)) === '["backendBrave","backendFirecrawl"]',
    JSON.stringify(names(search.KEYED_WEB_BACKENDS)));
  check('katman: kapsam katmanı (Wikipedia + Stack Exchange) korundu',
    JSON.stringify(names(search.BACKENDS)) === '["backendWikipedia","backendStackExchange"]',
    JSON.stringify(names(search.BACKENDS)));

  const eps = { exa: search.EXA_ENDPOINT, firecrawl: search.FIRECRAWL_ENDPOINT, tinyfish: search.TINYFISH_ENDPOINT, parallel: search.PARALLEL_ENDPOINT };
  const allHttps = Object.values(eps).every((u) => /^https:\/\//.test(u));
  check('uçlar: hepsi https ve sabit', allHttps, JSON.stringify(eps));
}

// ── 4b) Arka uç sırası / kapalı liste (S2) ───────────────────────────────
// Kullanıcı ayarı katman YAPISINI bozmaz: yalnız kapalı kimlikler düşer ve
// verilen kimliklerin göreli sırası değişir. Burada ağa çıkılmaz — yalnız
// saf `planBackends` ölçülür.

function caseBackendPlan() {
  const ids = search.BACKEND_IDS;
  check('sıra: kimlik listesi sabit ve benzersiz', Array.isArray(ids) && ids.length === new Set(ids).size && ids.includes('searxng') && ids.includes('stackexchange'), JSON.stringify(ids));

  const d = search.planBackends({});
  check('sıra: ayar yoksa bugünkü katmanlar', JSON.stringify(names(d.web)) === '["backendExa","backendTavily","backendTinyFish","backendParallel"]' && JSON.stringify(names(d.coverage)) === '["backendWikipedia","backendStackExchange"]' && JSON.stringify(names(d.keyed)) === '["backendBrave","backendFirecrawl"]', JSON.stringify(names(d.web)));
  check('sıra: ayar yoksa hiçbir kimlik atılmaz', d.dropped.length === 0 && d.off.length === 0);

  const o = search.planBackends({ backendOrder: ['parallel', 'exa'] });
  check('sıra: kullanıcı sırası uygulanır', o.web[0].name === 'backendParallel' && o.web[1].name === 'backendExa', JSON.stringify(names(o.web)));
  check('sıra: verilmeyen kimlik yerini KORUR', JSON.stringify(names(o.web)) === '["backendParallel","backendExa","backendTavily","backendTinyFish"]', JSON.stringify(names(o.web)));

  const off = search.planBackends({ backendOff: ['exa', 'wikipedia'] });
  check('kapalı: anahtarsız katmandan düşer', !names(off.web).includes('backendExa') && names(off.web).includes('backendTavily'), JSON.stringify(names(off.web)));
  check('kapalı: kapsam katmanından düşer', JSON.stringify(names(off.coverage)) === '["backendStackExchange"]', JSON.stringify(names(off.coverage)));
  check('kapalı: kapalı kimlik HİÇBİR katmanda yok', [off.keyed, off.searxng, off.web, off.coverage].every((l) => !l.some((f) => f.name === 'backendExa' || f.name === 'backendWikipedia')));

  const un = search.planBackends({ backendOrder: ['SEARXNG', ' exa ', 'exa', 'yok-böyle', '!', 'x'.repeat(40)] });
  check('normalize: büyük harf/boşluk kırpılır, yinelenen tekilleşir', JSON.stringify(un.order) === '["searxng","exa"]', JSON.stringify(un.order));
  // SESSİZ YUTMA YOK: bilinmeyen ad da, bozuk karakterli yazım da bildirilir.
  check('normalize: bilinmeyen kimlik ATILIR ve bildirilir', un.dropped.includes('yok-böyle'), JSON.stringify(un.dropped));
  check('normalize: bozuk karakterli yazım da bildirilir', un.dropped.includes('!'), JSON.stringify(un.dropped));
  check('normalize: uzun kimlik kullanılmaz', !JSON.stringify(un.order).includes('xxxx'), JSON.stringify(un.order));
  check('normalize: kapalı listesindeki bilinmeyen de bildirilir', search.planBackends({ backendOff: ['yok-bu'] }).dropped.includes('yok-bu'), JSON.stringify(search.planBackends({ backendOff: ['yok-bu'] }).dropped));
  check('normalize: bilinen kimlik "atılan" sayılmaz', !search.planBackends({ backendOrder: ['exa'], backendOff: ['tavily'] }).dropped.length, JSON.stringify(search.planBackends({ backendOrder: ['exa'], backendOff: ['tavily'] }).dropped));

  const many = search.planBackends({ backendOrder: Array.from({ length: 30 }, (_, i) => 'id' + i) });
  check('tavan: en çok 16 kimlik saklanır', many.order.length <= 16, String(many.order.length));

  // Dışa açılan diziler DEĞİŞMEZ: plan süzmek orijinal listeyi bozmamalı.
  const before = JSON.stringify(names(search.WEB_BACKENDS));
  search.planBackends({ backendOff: ['exa'], backendOrder: ['parallel'] });
  check('yan etki yok: dışa açılan diziler değişmez', JSON.stringify(names(search.WEB_BACKENDS)) === before, JSON.stringify(names(search.WEB_BACKENDS)));
}

// ── 5) Anahtar yoksa AĞA ÇIKILMAZ (anahtar zorunlu uçlar) ────────────────

async function caseNoKeyNoNetwork() {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls++; return Promise.reject(new Error('ağa çıkılmamalıydı')); };
  try {
    const ctrl = new AbortController();
    const outs = await Promise.all(search.KEYED_WEB_BACKENDS.map((b) => b('test sorgu', {}, ctrl).catch(() => 'THROW')));
    check('anahtarsız: anahtar zorunlu uçlar HİÇ istek atmadı', calls === 0, `fetch çağrısı = ${calls}`);
    check('anahtarsız: bu uçlar null döndü (sıradakine geçilir)', outs.every((o) => o === null), JSON.stringify(outs.map((o) => (o === null ? 'null' : String(o)))));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── 6) Arama deposu: anahtarlar renderer'a sızmaz ────────────────────────

function caseStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rmn-ws-'));
  try {
    const store = new ProviderStore({ dir, log: () => {} });

    const init = store.searchInfo();
    check('depo: altı anahtar da kapalı başlar',
      JSON.stringify(Object.keys(init).sort()) === '["backendOff","backendOrder","brave","exa","firecrawl","parallel","searxngUrl","tavily","tinyfish"]'
        && Object.values(init).every((v) => v === false || v === '' || (Array.isArray(v) && v.length === 0)),
      JSON.stringify(init));

    check('depo: anahtar değeri renderer özetinde GÖRÜNMEZ',
      // Özette YALNIZ boolean bayraklar, boş adres ve kimlik dizileri olur;
      // anahtarın kendisi hiçbir biçimde görünmez.
      Object.values(store.setSearch({ exaKey: 'gizli-anahtar-123' })).every((v) => typeof v === 'boolean' || v === '' || Array.isArray(v))
        && !JSON.stringify(store.searchInfo()).includes('gizli-anahtar-123'),
      JSON.stringify(store.searchInfo()));

    store.setSearch({ exaKey: 'gizli-anahtar-123' });
    check('depo: exa anahtarı kaydedildi', store.searchInfo().exa === true && store.getSearch().exaKey === 'gizli-anahtar-123', JSON.stringify(store.getSearch()));

    // Boş gönderilen alan SİLİNİR, eksik alan KORUNUR.
    store.setSearch({ tavilyKey: 'tv' });
    const after = store.searchInfo();
    check('depo: boş alan silinir / eksik alan korunur', after.exa === true && after.tavily === true, JSON.stringify(after));
    store.setSearch({ exaKey: '' });
    check('depo: boş gönderilen anahtar silindi', store.searchInfo().exa === false && store.searchInfo().tavily === true, JSON.stringify(store.searchInfo()));

    // Diskten okunan kayıt da aynı sözleşmeyi taşımalı.
    const again = new ProviderStore({ dir, log: () => {} });
    check('depo: yazılan anahtar diskten geri okundu', again.getSearch().tavilyKey === 'tv' && again.searchInfo().brave === false, JSON.stringify(again.getSearch()));

    // getSearch alanların TAMAMINI verir (gateway searchOpts'a olduğu gibi geçer).
    const full = again.getSearch();
    check('depo: getSearch altı alanı da içerir',
      // 6 anahtar + searxngUrl (S1) + backendOrder/backendOff (S2)
      JSON.stringify(Object.keys(full).sort()) === '["backendOff","backendOrder","braveKey","exaKey","firecrawlKey","parallelKey","searxngUrl","tavilyKey","tinyfishKey"]',
      JSON.stringify(Object.keys(full)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── 7) Boş sorgu ağa çıkmaz ──────────────────────────────────────────────

async function caseEmptyQuery() {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls++; return Promise.reject(new Error('ağa çıkılmamalıydı')); };
  try {
    const r = await search.search('   ', {});
    check('boş sorgu: hata döner, ağa çıkılmaz', r.ok === false && calls === 0 && /boş/.test(String(r.error)), `${r.ok} / ${r.error} / fetch=${calls}`);
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ── 8) SSRF koruması arama uçlarında da geçerli ──────────────────────────

async function caseSsrf() {
  let blocked = false;
  try {
    await search.assertPublicHost('127.0.0.1');
  } catch { blocked = true; }
  check('SSRF: yerel adres reddedildi', blocked, 'assertPublicHost 127.0.0.1 kabul etti');
  let blocked6 = false;
  try {
    await search.assertPublicHost('::1');
  } catch { blocked6 = true; }
  check('SSRF: yerel IPv6 reddedildi', blocked6, 'assertPublicHost ::1 kabul etti');
  let scheme = false;
  try {
    search.safeHttpUrl('file:///etc/passwd');
  } catch { scheme = true; }
  check('SSRF: http dışı şema reddedildi', scheme, 'file:// kabul edildi');
}

// ── koşu ─────────────────────────────────────────────────────────────────

const cases = [
  ['MCP ayrıştırma', caseMcpParse],
  ['Exa metin biçimi', caseExaParse],
  ['soğuma hesabı', caseCooldown],
  ['katman sıralaması', caseLayers],
  ['arka uç planı (sıra/kapalı)', caseBackendPlan],
  ['anahtarsız ağ sessizliği', caseNoKeyNoNetwork],
  ['arama deposu', caseStore],
  ['boş sorgu', caseEmptyQuery],
  ['SSRF koruması', caseSsrf],
];

for (const [name, fn] of cases) {
  try {
    await fn();
  } catch (e) {
    check(name + ': koşum hatası', false, String((e && e.stack) || e).slice(0, 400));
  }
}

let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok   ' + r.name + (r.extra ? '  — ' + r.extra : ''));
  else { failed++; console.log('  FAIL ' + r.name + (r.extra ? '  — ' + r.extra : '')); }
}
console.log(`\n${failed ? 'FAIL' : 'PASS'} (${results.length - failed}/${results.length})`);
process.exit(failed ? 1 : 0);
