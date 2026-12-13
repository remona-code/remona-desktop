#!/usr/bin/env node
// Sohbet araması — yerel döngülü sağlayıcılarda uygulama döngüsü (saf; Electron'suz).
//
// Sözleşme (README "Web araması"):
//   1) Arama HER ZAMAN açıktır: yerel döngülü sağlayıcıda sohbet isteği
//      web_search/web_fetch araçlarını taşır ve döngüyü ana süreç koşturur
//      (providers/agent.js → runLocalChatSearch).
//   2) Sohbete dosya/kabuk araçları SIZMAZ (yalnız araştırma araçları).
//   3) Kaynaklar 1'den artan sırayla numaralanır (ref_id turn0searchN ↔ index N).
//   4) Model yeteneğinde "Yerleşik web araması" işaretliyse istek SAĞLAYICININ
//      kendi arama alanıyla gider (OpenAI web_search_options, OpenRouter
//      plugins, Anthropic/Responses sunucu aracı) ve uygulama araçları
//      EKLENMEZ.
//   5) Uç yerleşik alanı tanımıyorsa (bilinmeyen uç) ya da istek düşerse arama
//      uygulama araçlarına düşer — işaretli model diye aramasız kalmaz.
//
// Sahte uçlar 127.0.0.1'de koşar; ağa çıkılmaz (boş sorgu / özel adres
// araçları anında hata döndürür, gerçek arama motoru çağrılmaz).
//
// Kullanım: node tools/searchlocal-check.mjs   (bitince çıktı: PASS/FAIL)
'use strict';

import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const agent = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
// check(name, koşul, hataAyrıntısı, okAyrıntısı) — okAyrıntısı yalnız GEÇERKEN
// yazdırılır: teşhis metni başarı satırında "FAIL gibi" görünmesin.
const check = (name, cond, failDetail = '', okDetail = '') => results.push({ name, pass: !!cond, extra: cond ? okDetail : failDetail });

const sse = (res, frames) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  for (const f of frames) res.write('data: ' + JSON.stringify(f) + '\n\n');
  res.end('data: [DONE]\n\n');
};

// textTurn — düz metin turu (araç çağrısı yok).
const textTurn = (res, text) => sse(res, [
  { choices: [{ index: 0, delta: { content: text } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
]);

// toolTurn — tek araç çağrısı turu.
const toolTurn = (res, name, args) => sse(res, [
  { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
]);

// ── sahte OpenAI uyumlu uç ────────────────────────────────────────────────

function startFake({ onChat }) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* yok */ }
      seen.push({ url: req.url, headers: req.headers, body });
      onChat({ req, res, body, n: seen.length });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() });
    });
  });
}

const run = async (provider, request, { emit } = {}) => {
  const events = [];
  const emitFn = (ev, payload) => { events.push([ev, payload]); if (emit) emit(ev, payload); };
  const summary = await agent.runLocalChatSearch({
    provider,
    request,
    signal: undefined,
    emit: emitFn,
    log: () => {},
    resolveAuth: async (extra = {}) => ({ Authorization: 'Bearer test-key', ...extra }),
  });
  return { summary, events };
};

const userMsg = (t) => [{ role: 'user', content: t }];

// Kaynak olaylarını (search_sources çerçevesi) düzleştir.
const sourcesOf = (events) => events.filter(([ev]) => ev === 'sources').flatMap(([, p]) => p.sources || []);
const textOf = (events) => events.filter(([ev]) => ev === 'assistant_text').map(([, p]) => p.text).join('');
const toolNamesIn = (body) => (Array.isArray(body.tools) ? body.tools : []).map((t) => (t && t.function && t.function.name) || (t && t.type) || '');

// ── 1) uygulama döngüsü: araç çağrısı → araç yürütülür → cevap ────────────

async function caseAppLoop() {
  const fake = await startFake({
    onChat: ({ res, body }) => {
      const hasToolResult = (body.messages || []).some((m) => m.role === 'tool');
      if (hasToolResult) return textTurn(res, 'bulgulara göre cevap [kaynak](https://example.com)');
      return toolTurn(res, 'web_search', { query: '' }); // boş sorgu: ağa ÇIKILMAZ, araç hata döner
    },
  });
  try {
    const provider = { id: 'local1', name: 'Yerel Uç', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'test-key' };
    const { summary, events } = await run(provider, { model: 'm1', messages: userMsg('bugün hava nasıl?') });

    check('döngü: iki tur (araç + sonuç)', fake.seen.length === 2, `istek=${fake.seen.length} tur=${summary.turns}`, `tur=${summary.turns}`);
    check('döngü: sonuç metni aktı', /bulgulara göre cevap/.test(textOf(events)), textOf(events).slice(0, 80));
    check('döngü: nihai cevap döndü', summary.reason === 'finished' && summary.mode === 'local', JSON.stringify(summary), `mod=${summary.mode}`);

    const first = fake.seen[0].body;
    check('araçlar: web_search + web_fetch sunuldu', toolNamesIn(first).includes('web_search') && toolNamesIn(first).includes('web_fetch'), toolNamesIn(first).join(','), toolNamesIn(first).join(','));
    check('araçlar: dosya/kabuk aracı SIZMADI', !toolNamesIn(first).some((n) => ['bash', 'read_file', 'write_file', 'edit_file', 'glob', 'grep', 'list_dir'].includes(n)), toolNamesIn(first).join(','));
    check('not: son kullanıcı turunda', (first.messages || []).some((m) => m.role === 'user' && /Uygulama araması açık/.test(String(m.content))), 'arama notu bulunamadı');
    check('atıf yönergesi: web_search açıklamasında', /runs the search for you/.test(String((first.tools || []).find((t) => t.function && t.function.name === 'web_search')?.function?.description || '')), 'yönerge eksik');

    const second = fake.seen[1].body;
    const toolMsg = (second.messages || []).find((m) => m.role === 'tool');
    check('araç sonucu modele geri verildi', !!toolMsg && /query/.test(String(toolMsg.content)), toolMsg ? String(toolMsg.content).slice(0, 60) : '(yok)');
    // Araç kartı olayı (tool_call) sohbet yolunda YAYINLANMAZ (README "Araç
    // çağrıları sohbete düşmez"). Akış çerçeveleri ağ geçidinde denetlenir
    // (aşağıdaki "ağ geçidi çerçeveleri" bölümü) — içerideki tool_call_delta
    // olayını ağ geçidi çerçeveye ÇEVİRMEZ.
    check('araç kartı olayı yok (sohbette yürütme kartı çizilmez)', !events.some(([ev]) => ev === 'tool_call'), 'tool_call sızdı');
    check('ilerleme notu düşünceye yazıldı', events.some(([ev, p]) => ev === 'reasoning' && /🔎/.test(String(p.text))), 'ilerleme notu yok');
    check('kimlik başlığı: anahtar ana süreçte eklendi', fake.seen[0].headers.authorization === 'Bearer test-key', String(fake.seen[0].headers.authorization || '(yok)'));
  } finally { fake.close(); }
}

// ── 1b) ağ geçidi: sohbet çerçeveleri (araç çağrısı İSTEMCİYE gitmez) ─────

async function caseGatewayFrames() {
  const fake = await startFake({
    onChat: ({ res, body }) => {
      const hasToolResult = (body.messages || []).some((m) => m.role === 'tool');
      if (hasToolResult) return sse(res, [
        { choices: [{ index: 0, delta: { content: 'son cevap' } }] },
        { choices: [{ index: 0, delta: { annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.net/k', title: 'K' } }] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]);
      return toolTurn(res, 'web_search', { query: '' });
    },
  });
  const provider = { id: 'gw1', name: 'Sahte Uç', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k', enabled: true, models: [{ id: 'm1' }] };
  const store = { get: (id) => (id === provider.id ? provider : null), list: () => [provider], getSearch: () => ({}), setLastTest: () => {}, setModels: () => {} };
  const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));
  const gw = createProviderGateway({ store, log: () => {} });
  await gw.start();
  try {
    const info = gw.info();
    const res = await fetch(`${info.base}/v1/p/${provider.id}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + info.token },
      body: JSON.stringify({ model: 'm1', stream: true, localSearch: true, messages: [{ role: 'user', content: 'soru' }] }),
    });
    const raw = await res.text();
    const frames = raw.split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter((l) => l && l !== '[DONE]')
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter(Boolean);
    const deltas = frames.flatMap((f) => (f.choices || []).map((c) => c.delta || {}));
    check('ağ geçidi: SSE akışı döndü', res.ok && frames.length > 0, `durum=${res.status} kare=${frames.length}`, `kare=${frames.length}`);
    check('ağ geçidi: metin deltası aktı', deltas.some((d) => /son cevap/.test(String(d.content || ''))), JSON.stringify(deltas.map((d) => d.content || '')));
    const srcDelta = deltas.find((d) => Array.isArray(d.search_sources) && d.search_sources.length);
    check('ağ geçidi: kaynaklar search_sources kanalından aktı', !!srcDelta && srcDelta.search_sources[0].url === 'https://example.net/k', JSON.stringify(srcDelta ? srcDelta.search_sources : null));
    check('ağ geçidi: araç çağrısı İSTEMCİYE gitmedi', !deltas.some((d) => d.tool_calls), 'tool_calls istemciye sızdı');
    check('ağ geçidi: akış [DONE] ile kapandı', raw.trimEnd().endsWith('data: [DONE]'), raw.trimEnd().slice(-40));
  } finally {
    await gw.stop();
    fake.close();
  }
}

// ── 1c) ağ geçidi: yetenek işareti + searchMode kanal kararı ─────────────

async function caseGatewayPolicy() {
  const fake = await startFake({ onChat: ({ res }) => textTurn(res, 'tamam') });
  const mk = (caps) => ({
    id: 'gw2', name: 'Sahte Uç', preset: 'openrouter', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k', enabled: true,
    models: [{ id: 'm1', mset: caps ? { caps } : {} }],
  });
  const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));
  const send = async (provider, extra) => {
    const store = { get: () => provider, list: () => [provider], getSearch: () => ({}), setLastTest: () => {}, setModels: () => {} };
    const gw = createProviderGateway({ store, log: () => {} });
    await gw.start();
    try {
      const info = gw.info();
      const res = await fetch(`${info.base}/v1/p/${provider.id}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + info.token },
        body: JSON.stringify({ model: 'm1', stream: true, localSearch: true, messages: [{ role: 'user', content: 'soru' }], ...extra }),
      });
      return { status: res.status, text: await res.text() };
    } finally { await gw.stop(); }
  };

  // İşaretsiz + otomatik → uygulama araması (araçlar istekte).
  const a = await send(mk(null), {});
  check('karar: işaretsiz + otomatik → uygulama araçları', toolNamesIn(fake.seen[0].body).includes('web_search'), toolNamesIn(fake.seen[0].body).join(','), toolNamesIn(fake.seen[0].body).join(','));

  // İşaretli + otomatik → sağlayıcının kendi kanalı (openrouter plugins).
  await send(mk({ webSearch: true }), {});
  check('karar: işaretli + otomatik → sağlayıcı kanalı', JSON.stringify(fake.seen[1].body.plugins) === '[{"id":"web"}]', JSON.stringify(Object.keys(fake.seen[1].body)));

  // İşaretli + searchMode 'local' → kullanıcı seçimi yeteneğin ÜSTÜNDE.
  await send(mk({ webSearch: true }), { searchMode: 'local' });
  check('karar: searchMode=local işareti EZER', fake.seen[2].body.plugins === undefined && toolNamesIn(fake.seen[2].body).includes('web_search'), JSON.stringify(Object.keys(fake.seen[2].body)));

  // İşaretsiz + searchMode 'native' → sağlayıcı kanalı zorlanır.
  await send(mk(null), { searchMode: 'native' });
  check('karar: searchMode=native işaretsiz modelde de sağlayıcı kanalı', JSON.stringify(fake.seen[3].body.plugins) === '[{"id":"web"}]', JSON.stringify(Object.keys(fake.seen[3].body)));

  check('karar: sohbet akışı bozulmadı', a.status === 200 && /tamam/.test(a.text), `durum=${a.status}`);
}

// ── 1d) araç çağıramayan model: istek DEĞİŞTİRİLMEDEN geçer ──────────────

async function caseNoToolModel() {
  const fake = await startFake({ onChat: ({ res }) => textTurn(res, 'görsel model cevabı') });
  const provider = { id: 'gw3', name: 'Mağaza', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k', enabled: true, models: [{ id: 'vision-x', toolCall: false }] };
  const store = { get: () => provider, list: () => [provider], getSearch: () => ({}), setLastTest: () => {}, setModels: () => {} };
  const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));
  const gw = createProviderGateway({ store, log: () => {} });
  await gw.start();
  try {
    const info = gw.info();
    const res = await fetch(`${info.base}/v1/p/${provider.id}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + info.token },
      body: JSON.stringify({ model: 'vision-x', stream: true, localSearch: true, messages: [{ role: 'user', content: 'bu görselde ne var' }] }),
    });
    const raw = await res.text();
    check('araçsız model: istek araç EKLENMEDEN geçti', fake.seen.length === 1 && !Array.isArray(fake.seen[0].body.tools), JSON.stringify(Object.keys(fake.seen[0].body)));
    check('araçsız model: sohbet bozulmadı', res.status === 200 && /görsel model cevabı/.test(raw), `durum=${res.status}`);
  } finally {
    await gw.stop();
    fake.close();
  }
}

// ── 2) web_fetch: SSRF koruması araç hatası döndürür (ağa çıkmaz) ─────────

async function caseFetchGuard() {
  const fake = await startFake({
    onChat: ({ res, body }) => {
      const hasToolResult = (body.messages || []).some((m) => m.role === 'tool');
      if (hasToolResult) {
        const t = String(((body.messages || []).find((m) => m.role === 'tool') || {}).content || '');
        return textTurn(res, /erişilemez|SSRF/.test(t) ? 'iç adres engellendi' : 'beklenmedik: ' + t.slice(0, 40));
      }
      return toolTurn(res, 'web_fetch', { url: 'http://127.0.0.1:9/gizli' });
    },
  });
  try {
    const provider = { id: 'local2', name: 'Yerel Uç', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k' };
    const { events } = await run(provider, { model: 'm1', messages: userMsg('şu adresi oku') });
    check('web_fetch: yerel adres engellendi (SSRF)', /iç adres engellendi/.test(textOf(events)), textOf(events).slice(0, 80));
  } finally { fake.close(); }
}

// ── 3) yerleşik arama: OpenAI web_search_options ─────────────────────────

async function caseNativeOpenAI() {
  const fake = await startFake({
    onChat: ({ res }) => sse(res, [
      { choices: [{ index: 0, delta: { content: 'kaynaklı cevap' } }] },
      { choices: [{ index: 0, delta: { annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Örnek A' } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]),
  });
  try {
    const provider = { id: 'oai', name: 'OpenAI', preset: 'openai', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k' };
    const { summary, events } = await run(provider, { model: 'gpt-search', messages: userMsg('güncel haber'), nativeSearch: true });

    check('yerleşik (openai): istek web_search_options taşıyor', fake.seen[0].body.web_search_options !== undefined, JSON.stringify(fake.seen[0].body.web_search_options));
    check('yerleşik (openai): uygulama araçları EKLENMEDİ', toolNamesIn(fake.seen[0].body).length === 0, toolNamesIn(fake.seen[0].body).join(','));
    check('yerleşik (openai): tek turda bitti', fake.seen.length === 1 && summary.mode === 'native', `istek=${fake.seen.length} mod=${summary.mode}`);
    const src = sourcesOf(events);
    check('yerleşik (openai): atıf → kaynak paneli', src.length === 1 && src[0].url === 'https://example.com/a', JSON.stringify(src));
    check('yerleşik (openai): kaynak numaralandı (turn0search0 ↔ 1)', src[0] && src[0].ref_id === 'turn0search0' && src[0].index === 1, JSON.stringify(src[0] || {}));
    check('yerleşik (openai): cevap metni aktı', /kaynaklı cevap/.test(textOf(events)), textOf(events).slice(0, 60));
  } finally { fake.close(); }
}

// ── 4) yerleşik arama: OpenRouter eklentisi ──────────────────────────────

async function caseNativeOpenRouter() {
  const fake = await startFake({ onChat: ({ res }) => textTurn(res, 'openrouter cevabı') });
  try {
    const provider = { id: 'or', name: 'OpenRouter', preset: 'openrouter', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k' };
    await run(provider, { model: 'x/y', messages: userMsg('soru'), nativeSearch: true });
    const b = fake.seen[0].body;
    check('yerleşik (openrouter): plugins:[{id:web}] enjekte edildi', JSON.stringify(b.plugins) === '[{"id":"web"}]', JSON.stringify(b.plugins));
    check('yerleşik (openrouter): araç listesi yok', toolNamesIn(b).length === 0, toolNamesIn(b).join(','));
  } finally { fake.close(); }
}

// ── 5) yerleşik arama: Anthropic sunucu aracı + kaynaklar ────────────────

async function caseNativeAnthropic() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* yok */ }
      seen.push({ url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frames = [
        { type: 'message_start', message: { usage: { input_tokens: 5 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://tr.wikipedia.org/wiki/Ankara', title: 'Ankara', encrypted_content: 'x' }] } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Ankara ', citations: [{ type: 'web_search_result_location', url: 'https://tr.wikipedia.org/wiki/Ankara', title: 'Ankara', cited_text: 'başkent' }] } },
        { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'başkenttir.' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
        { type: 'message_stop' },
      ];
      for (const f of frames) res.write('data: ' + JSON.stringify(f) + '\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const provider = { id: 'ant', name: 'Anthropic', preset: 'anthropic', kind: 'anthropic', baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: 'k' };
    const { events, summary } = await run(provider, {
      model: 'claude-x',
      messages: [{ role: 'system', content: 'sistem notu' }, { role: 'user', content: 'başkent neresi?' }],
      nativeSearch: true,
    });
    const tools = (seen[0].body.tools || []);
    const hasServer = tools.some((t) => t.type === 'web_search_20250305' && t.name === 'web_search');
    check('yerleşik (anthropic): sunucu aracı eklendi', hasServer, JSON.stringify(tools.map((t) => t.type || t.name)), String(tools[0] && tools[0].type));
    check('yerleşik (anthropic): sohbet araçları eklenmedi', !tools.some((t) => t.type === 'function' || t.input_schema), JSON.stringify(tools.map((t) => t.type)));
    check('yerleşik (anthropic): sistem mesajı ayrı alana taşındı', seen[0].body.system === 'sistem notu', JSON.stringify(seen[0].body.system));
    check('yerleşik (anthropic): ardışık user mesajı yok (sistem ayrıldı)', (seen[0].body.messages || []).length === 1, JSON.stringify((seen[0].body.messages || []).map((m) => m.role)));
    const src = sourcesOf(events);
    check('yerleşik (anthropic): sonuç bloğu → kaynak', src.length === 1 && /Ankara/.test(src[0].url), JSON.stringify(src.map((s) => s.url)));
    check('yerleşik (anthropic): metin aktı', /başkenttir/.test(textOf(events)), textOf(events));
    check('yerleşik (anthropic): mod= native', summary.mode === 'native', summary.mode);
  } finally { server.close(); }
}

// ── 6) bilinmeyen uç: yerleşik işaretli olsa da arama uygulamaya düşer ───

async function caseUnknownFallback() {
  const fake = await startFake({
    onChat: ({ res, body }) => {
      const hasToolResult = (body.messages || []).some((m) => m.role === 'tool');
      if (hasToolResult) return textTurn(res, 'uygulama aramasıyla cevap');
      return toolTurn(res, 'web_search', { query: '' });
    },
  });
  try {
    const provider = { id: 'nv', name: 'NVIDIA NIM', preset: 'nvidia', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k' };
    const { summary, events } = await run(provider, { model: 'nemotron', messages: userMsg('soru'), nativeSearch: true });
    const names = toolNamesIn(fake.seen[0].body);
    check('bilinmeyen uç: yerleşik alan enjekte EDİLMEDİ', fake.seen[0].body.web_search_options === undefined && fake.seen[0].body.plugins === undefined, JSON.stringify(Object.keys(fake.seen[0].body)));
    check('bilinmeyen uç: arama uygulama araçlarına düştü', names.includes('web_search') && names.includes('web_fetch'), names.join(','), names.join(','));
    check('bilinmeyen uç: arama yine YAPILDI (mod= local)', summary.mode === 'local' && /uygulama aramasıyla cevap/.test(textOf(events)), `${summary.mode} / ${textOf(events).slice(0, 40)}`);
  } finally { fake.close(); }
}

// ── 7) yerleşik istek düşerse: uygulama döngüsüne düşer ──────────────────

async function caseNativeFailureFallback() {
  const fake = await startFake({
    onChat: ({ res, body, n }) => {
      // 1. istek: yerleşik alan taşıyor → uç desteklemiyor (400).
      if (body.web_search_options !== undefined) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'unknown field: web_search_options' } }));
      }
      const hasToolResult = (body.messages || []).some((m) => m.role === 'tool');
      if (hasToolResult) return textTurn(res, 'uygulama aramasıyla kurtarıldı');
      void n;
      return toolTurn(res, 'web_search', { query: '' });
    },
  });
  try {
    const provider = { id: 'oai2', name: 'OpenAI', preset: 'openai', kind: 'openai', baseUrl: fake.url + '/v1', apiKey: 'k' };
    const { summary, events } = await run(provider, { model: 'gpt-x', messages: userMsg('soru'), nativeSearch: true });
    check('düşen yerleşik istek: uygulama aramasına düşüldü', summary.mode === 'local', summary.mode);
    check('düşen yerleşik istek: arama yine yapıldı', /kurtarıldı/.test(textOf(events)), textOf(events).slice(0, 60));
    check('düşen yerleşik istek: 2. istek araç taşıyor', toolNamesIn(fake.seen[1].body).includes('web_search'), toolNamesIn(fake.seen[1].body).join(','));
  } finally { fake.close(); }
}

// ── 8) Responses hattı: sunucu aracı + atıf olayı ────────────────────────

async function caseNativeResponses() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* yok */ }
      seen.push({ url: req.url, body });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frames = [
        { type: 'response.output_text.delta', delta: 'güncel cevap' },
        { type: 'response.output_text.annotation.added', annotation: { type: 'url_citation', url_citation: { url: 'https://example.org/x', title: 'Örnek X' } } },
        { type: 'response.completed', response: { output: [] } },
      ];
      for (const f of frames) res.write('data: ' + JSON.stringify(f) + '\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    // Zen hattı: protokol model kaydından gelir (decorateModels).
    const base = `http://127.0.0.1:${server.address().port}/v1`;
    const provider = {
      id: 'zen', name: 'Ücretsiz Hat', preset: 'opencode-zen', zen: true, kind: 'openai',
      baseUrl: base, models: [{ id: 'muse-spark-x', protocol: 'responses' }],
    };
    const { events, summary } = await run(provider, { model: 'muse-spark-x', messages: userMsg('soru'), nativeSearch: true });
    const tools = (seen[0].body.tools || []);
    check('yerleşik (responses): web_search sunucu aracı eklendi', tools.some((t) => t.type === 'web_search'), JSON.stringify(tools.map((t) => t.type || t.name)));
    const src = sourcesOf(events);
    check('yerleşik (responses): atıf olayı → kaynak', src.length === 1 && src[0].url === 'https://example.org/x', JSON.stringify(src.map((s) => s.url)));
    check('yerleşik (responses): metin aktı', /güncel cevap/.test(textOf(events)), textOf(events).slice(0, 40));
    check('yerleşik (responses): tek tur', summary.turns === 1 && summary.mode === 'native', JSON.stringify(summary));
  } finally { server.close(); }
}

// ── koşu ─────────────────────────────────────────────────────────────────

const cases = [
  ['uygulama döngüsü', caseAppLoop],
  ['ağ geçidi çerçeveleri', caseGatewayFrames],
  ['ağ geçidi kanal kararı', caseGatewayPolicy],
  ['araçsız model kapısı', caseNoToolModel],
  ['web_fetch koruması', caseFetchGuard],
  ['yerleşik arama (OpenAI)', caseNativeOpenAI],
  ['yerleşik arama (OpenRouter)', caseNativeOpenRouter],
  ['yerleşik arama (Anthropic)', caseNativeAnthropic],
  ['bilinmeyen uç → uygulama araması', caseUnknownFallback],
  ['yerleşik istek düşerse → uygulama araması', caseNativeFailureFallback],
  ['yerleşik arama (Responses)', caseNativeResponses],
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
