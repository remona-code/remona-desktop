#!/usr/bin/env node
// reMona — sağlayıcı ağ geçidi kontrolü (Electron'suz, deterministik).
//
// Kapsam (yeni mimarinin çekirdeği):
//   1) ağ geçidi jetonu: jeton olmadan/yanlış jetonla 401,
//   2) sağlayıcı listesi renderer'a API ANAHTARI SIZDIRMAZ (yalnız hasKey),
//   3) OpenAI uyumlu yol eşlemesi: /v1/chat/completions → <base>/chat/completions,
//      anahtar main tarafında Authorization başlığına konur (istemci taşımaz),
//   4) SSE akışı birebir aktarılır ([DONE] ve içerik deltaları kaybolmaz),
//   5) Anthropic adaptörü: /v1/chat/completions → /v1/messages çevrilir,
//      x-api-key + anthropic-version gönderilir, SSE olayları OpenAI
//      deltalarına çevrilir (text_delta → content, thinking_delta → reasoning),
//   6) `mapPath`: istemci yolundaki baştaki /v1 soyulur, hedef kök adrese
//      (baseUrl) eklenir — köprü pass-through yolu kaldırıldı.
//   7) hata yolları: bilinmeyen sağlayıcı 404, kapalı sağlayıcı 409,
//      anahtarsız zorunlu sağlayıcı 400, erişilemeyen uç 502.
//
// Kullanım: node tools/gateway-check.mjs        (bitince PASS/FAIL)
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { createProviderGateway, modelCtx, effortMeta, validateProviderUrl, assertSafeProviderUrl } = require(path.join(appDir, 'providers', 'gateway.js'));
const { toAnthropicMessages } = require(path.join(appDir, 'providers', 'agent.js'));
// B05 uçtan uca ret vakası gerçek bir üst deposu kurar (yalnız yerel git).
const G = require(path.join(appDir, 'providers', 'git.js'));

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });

// ── saf birim: vendor bağlam penceresi + Anthropic tool_use çevirisi ─────

// modelCtx: alan adı uçtan uca değişir; makul aralıkta olan alınır.
modelCtx({ context_length: 131072 }) === 131072
  ? ok('modelCtx: context_length') : bad('modelCtx: context_length', JSON.stringify(modelCtx({ context_length: 131072 })));
modelCtx({ architecture: 1, top_provider: { context_length: 200000 } }) === 200000
  ? ok('modelCtx: OpenRouter top_provider') : bad('modelCtx: OpenRouter top_provider', String(modelCtx({ top_provider: { context_length: 200000 } })));
modelCtx({ context_window: 8192 }) === 8192 && modelCtx({ ctx: 5 }) === 0 && modelCtx({}) === 0
  ? ok('modelCtx: window + makulsüz/boş 0') : bad('modelCtx: window + makulsüz/boş 0');

// toAnthropicMessages: OpenAI yerel-döngü geçmişi → Anthropic blokları.
{
  const out = toAnthropicMessages([
    { role: 'assistant', content: 'bakıyorum', tool_calls: [{ id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'içerik', is_error: false },
    { role: 'tool', tool_call_id: 'call_2', content: 'hata', is_error: true },
    { role: 'user', content: 'devam' },
  ]);
  const a = out[0], b = out[1], c = out[2];
  a && a.role === 'assistant' && a.content[0].type === 'text' && a.content[1].type === 'tool_use' &&
    a.content[1].input.path === 'a.txt'
    ? ok('anthropic geçmiş: assistant tool_use bloğu') : bad('anthropic geçmiş: assistant tool_use bloğu', JSON.stringify(a));
  b && b.role === 'user' && b.content.every((x) => x.type === 'tool_result')
    ? ok('anthropic geçmiş: ardışık tool_result TEK user mesajında') : bad('anthropic geçmiş: tool_result birleşimi', JSON.stringify(b));
  b && b.content[1].is_error === true
    ? ok('anthropic geçmiş: is_error taşınır') : bad('anthropic geçmiş: is_error taşınır', JSON.stringify(b));
  c && c.role === 'user' && typeof c.content === 'string' && c.content === 'devam'
    ? ok('anthropic geçmiş: düz user mesaj ayrı kalır') : bad('anthropic geçmiş: düz user mesaj', JSON.stringify(c));
}

// effortMeta: uç eforu hangi biçimde yayınlarsa yayınlasın kanonik nesneye
// çevrilir. Düz DİZİ/meta metin (eskiden olduğu gibi) depoda elendiği için
// yetenek seçiciye hiç ulaşamıyordu.
{
  const lv = (m) => (m && Array.isArray(m.levels) && m.levels.length ? m.levels.join(',') : 'yok');
  // mağaza `remona` meta bloğu: kanonik nesne olduğu gibi korunur.
  const canon = effortMeta({ id: 'a' }, { effort: { supported: true, levels: ['low', 'high'] } });
  canon && canon.supported === true && lv(canon) === 'low,high'
    ? ok('effortMeta: mağaza kanonik meta') : bad('effortMeta: mağaza kanonik meta', JSON.stringify(canon));
  // doğrudan üst düzey liste (dizi) → seviyelere çevrilir.
  const arr = effortMeta({ id: 'b', reasoning_effort: ['low', 'high', 'max'] }, null);
  arr && arr.supported === true && lv(arr) === 'low,high,max'
    ? ok('effortMeta: reasoning_effort dizisi') : bad('effortMeta: reasoning_effort dizisi', JSON.stringify(arr));
  // tek metin: tek seviye.
  const one = effortMeta({ id: 'c', reasoning_effort: 'High' }, null);
  one && one.supported === true && lv(one) === 'high'
    ? ok('effortMeta: reasoning_effort metni (High→high)') : bad('effortMeta: reasoning_effort metni', JSON.stringify(one));
  // köprü sözleşmesi (thinking_effort_level) ve katalog biçimi (reasoning_options).
  const bridge = effortMeta({ id: 'd', thinking_effort_level: ['high', 'max'] }, null);
  bridge && lv(bridge) === 'high,max'
    ? ok('effortMeta: thinking_effort_level (köprü)') : bad('effortMeta: thinking_effort_level', JSON.stringify(bridge));
  const cat = effortMeta({ id: 'e', reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'xhigh'] }, { type: 'summary' }] }, null);
  cat && lv(cat) === 'low,medium,xhigh'
    ? ok('effortMeta: reasoning_options katalog biçimi') : bad('effortMeta: reasoning_options', JSON.stringify(cat));
  // yalnız bayrak: seviye listesi yok → "kısıt yok" (renderer'da boş levels = serbest).
  const flag = effortMeta({ id: 'f', reasoning: true }, null);
  flag && flag.supported === true && lv(flag) === 'yok'
    ? ok('effortMeta: yalnız reasoning bayrağı') : bad('effortMeta: reasoning bayrağı', JSON.stringify(flag));
  // açık "efor yok" ve hiç bildirim yok → null (istemci karar vermez).
  const no = effortMeta({ id: 'g', reasoning: false }, null);
  no && no.supported === false
    ? ok('effortMeta: reasoning:false → desteklenmiyor') : bad('effortMeta: reasoning:false', JSON.stringify(no));
  effortMeta({ id: 'h' }, null) === null && effortMeta({ id: 'i', reasoning_options: [{ type: 'summary' }] }, null) === null
    ? ok('effortMeta: bildirim yok → null') : bad('effortMeta: bildirim yok', JSON.stringify(effortMeta({ id: 'h' }, null)));
  // taşkın/bozuk veri sınırlanır: yinelenenler atılır, liste kırpılır.
  const big = effortMeta({ id: 'j', reasoning_effort: Array.from({ length: 40 }, (_, n) => 'L' + n) }, null);
  big && big.levels.length === 12
    ? ok('effortMeta: taşkın liste 12 ile sınırlanır') : bad('effortMeta: taşkın liste', String(big && big.levels.length));
  const dup = effortMeta({ id: 'k', reasoning_effort: ['low', 'LOW', ' low '] }, null);
  dup && lv(dup) === 'low'
    ? ok('effortMeta: yinelenen/küçük harf normalizasyonu') : bad('effortMeta: yinelenen', JSON.stringify(dup));
}

// ── sahte uçlar ───────────────────────────────────────────────────────────

function startMock({ label, sse, models, modelsRaw, messages, script, redirectTo }) {
  const seen = { requests: [] };
  let turn = 0;
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.requests.push({ url, method: req.method, headers: req.headers, body: raw });
      if ((url === '/v1/models' || url === '/models') && redirectTo) {
        res.writeHead(302, { Location: redirectTo });
        res.end();
        return;
      }
      if (url === '/v1/models' || url === '/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          object: 'list',
          data: Array.isArray(modelsRaw)
            ? modelsRaw
            : (models || []).map((id) => ({ id, display_name: id.toUpperCase() })),
        }));
        return;
      }
      if (sse && url === sse) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        if (Array.isArray(script) && script.length) {
          const step = script[Math.min(turn, script.length - 1)];
          turn++;
          res.end(step);
          return;
        }
        res.end('data: {"choices":[{"index":0,"delta":{"content":"merhaba"}}]}\n\ndata: [DONE]\n\n');
        return;
      }
      if (messages && url === messages) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(
          'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"msg-test-1","usage":{"input_tokens":7,"output_tokens":0}}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"düşünüyorum"}}\n\n' +
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"merhaba"}}\n\n' +
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n' +
          'event: message_stop\ndata: {"type":"message_stop"}\n\n'
        );
        return;
      }
      if (url === '/messages' || url === '/v1/messages') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'mesaj yolu yanlış: ' + url } }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}

const readSSE = async (res) => {
  const text = await res.text();
  return text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
};

// ── akış ─────────────────────────────────────────────────────────────────

async function run() {
  const openai = await startMock({ models: ['mock-model-1', 'mock-model-2'], sse: '/v1/chat/completions' });
  const claude = await startMock({ messages: '/v1/messages' });
  // Efor yeteneğini HER FARKLI biçimde yayınlayan satırlar: satır üst düzeyi
  // liste, mağaza `remona` meta bloğu, katalog `reasoning_options`, yalnız bayrak
  // ve hiç bildirim yapmayan satır.
  const effortMock = await startMock({
    modelsRaw: [
      { id: 'm-dizi', reasoning_effort: ['low', 'high'] },
      { id: 'm-magaza', remona: { effort: { supported: true, levels: ['low', 'high', 'max'] } } },
      { id: 'm-katalog', reasoning_options: [{ type: 'effort', values: ['high'] }, { type: 'summary' }] },
      { id: 'm-bayrak', reasoning: true },
      { id: 'm-yok' },
    ],
  });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-gateway-check-'));
  const store = new ProviderStore({ dir, log: () => {} });
  const errors = [];

  const openaiRec = store.create({ presetId: 'custom', name: 'Mock Custom', baseUrl: `${openai.url}/v1`, apiKey: 'sk-test-123' });
  if (!openaiRec.ok) errors.push('custom sağlayıcı: ' + openaiRec.error);
  const claudeRec = store.create({ presetId: 'custom-messages', name: 'Mock Messages', baseUrl: `${claude.url}/v1`, apiKey: 'sk-msg-test' });
  if (!claudeRec.ok) errors.push('messages sağlayıcı: ' + claudeRec.error);
  const effortRec = store.create({ presetId: 'custom', name: 'Mock Effort', baseUrl: `${effortMock.url}/v1`, apiKey: 'sk-effort-1' });
  if (!effortRec.ok) errors.push('efor sağlayıcı: ' + effortRec.error);
  const noKeyRec = store.create({ presetId: 'custom', name: 'Anahtarsız', baseUrl: 'https://custom-nokey.example/v1' });
  if (!noKeyRec.ok) errors.push('anahtarsız sağlayıcı: ' + noKeyRec.error);
  if (errors.length) { bad('sağlayıcı kayıtları oluşturuldu', errors.join(' | ')); return; }

  const idOpenai = openaiRec.provider.id;
  const idClaude = claudeRec.provider.id;
  const idEffort = effortRec.provider.id;
  const idNoKey = noKeyRec.provider.id;
  store.update(idNoKey, { enabled: false }); // kapalı sağlayıcı senaryosu

  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  const call = (p, opts = {}) => fetch(base + p, { ...opts, headers: { Authorization: 'Bearer ' + (opts.token === undefined ? token : opts.token), 'Content-Type': 'application/json', ...(opts.headers || {}) } });

  try {
    // 1) jeton
    const noAuth = await fetch(base + '/v1/providers');
    noAuth.status === 401 ? ok('jetonsuz istek 401') : bad('jetonsuz istek 401', 'HTTP ' + noAuth.status);
    const wrong = await fetch(base + '/v1/providers', { headers: { Authorization: 'Bearer yanlis' } });
    wrong.status === 401 ? ok('yanlış jeton 401') : bad('yanlış jeton 401', 'HTTP ' + wrong.status);

    // 2) liste anahtar sızdırmaz
    const list = await (await call('/v1/providers')).json();
    const raw = JSON.stringify(list);
    !/"apiKey"/.test(raw) && !/sk-test-123/.test(raw) && !/sk-msg-test/.test(raw)
      ? ok('sağlayıcı listesi API anahtarı içermiyor')
      : bad('sağlayıcı listesi API anahtarı içermiyor', raw.slice(0, 200));
    const mine = list.providers.find((p) => p.id === idOpenai);
    mine && mine.hasKey === true ? ok('hasKey bilgisi renderer’a geliyor', 'hasKey=true') : bad('hasKey bilgisi renderer’a geliyor', JSON.stringify(mine));

    // 3) model listesi + önbellek
    const modelsRes = await (await call('/v1/providers/models', { method: 'POST', body: JSON.stringify({ id: idOpenai }) })).json();
    modelsRes.ok && modelsRes.count === 2 ? ok('model listesi çekildi ve önbelleğe yazıldı', '2 model') : bad('model listesi çekildi ve önbelleğe yazıldı', JSON.stringify(modelsRes).slice(0, 200));
    const fetchReq = openai.seen.requests.find((r) => r.url === '/v1/models');
    fetchReq && fetchReq.headers.authorization === 'Bearer sk-test-123'
      ? ok('model listesi isteğine anahtar main tarafında eklendi')
      : bad('model listesi isteğine anahtar main tarafında eklendi', JSON.stringify((fetchReq || {}).headers || {}).slice(0, 160));

    // 4) efor yeteneği: /v1/models → depo → publicView (renderer'ın gördüğü)
    await (await call('/v1/providers/models', { method: 'POST', body: JSON.stringify({ id: idEffort }) })).json();
    const effView = await (await call('/v1/providers')).json();
    const effP = effView.providers.find((p) => p.id === idEffort);
    const effOf = (mid) => (effP && effP.models.find((m) => m.id === mid) || {}).effort;
    const lvOf = (mid) => {
      const e = effOf(mid);
      return e && Array.isArray(e.levels) && e.levels.length ? e.levels.join(',') : 'yok';
    };
    // Satır üst düzeyi DİZİ: eskiden depo eliyordu, yetenek seçiciye ulaşamıyordu.
    effOf('m-dizi') && effOf('m-dizi').supported === true && lvOf('m-dizi') === 'low,high'
      ? ok('efor uçtan uca: satır dizisi → renderer', lvOf('m-dizi'))
      : bad('efor uçtan uca: satır dizisi', JSON.stringify(effOf('m-dizi')));
    effOf('m-magaza') && lvOf('m-magaza') === 'low,high,max'
      ? ok('efor uçtan uca: mağaza remona meta', lvOf('m-magaza'))
      : bad('efor uçtan uca: mağaza meta', JSON.stringify(effOf('m-magaza')));
    effOf('m-katalog') && lvOf('m-katalog') === 'high'
      ? ok('efor uçtan uca: reasoning_options', lvOf('m-katalog'))
      : bad('efor uçtan uca: reasoning_options', JSON.stringify(effOf('m-katalog')));
    // Yalnız bayrak: seviye listesi boş = kısıt yok (renderer'da hepsi serbest).
    effOf('m-bayrak') && effOf('m-bayrak').supported === true && lvOf('m-bayrak') === 'yok'
      ? ok('efor uçtan uca: yalnız bayrak → kısıt yok')
      : bad('efor uçtan uca: yalnız bayrak', JSON.stringify(effOf('m-bayrak')));
    // Bildirim yok → alan hiç taşınmaz (istemci karar verir).
    !effOf('m-yok')
      ? ok('efor uçtan uca: bildirim yok → alan boş')
      : bad('efor uçtan uca: bildirim yok', JSON.stringify(effOf('m-yok')));
    // Diskte kanonik kaldı: yeniden yüklemede biçim bozulmaz. setModels yazımı
    // gecikmeye aldığı için önce save() ile diske yazılır.
    store.save();
    const reloaded = new ProviderStore({ dir, log: () => {} }).get(idEffort);
    const rEff = ((reloaded && reloaded.models || []).find((m) => m.id === 'm-dizi') || {}).effort;
    rEff && rEff.supported === true && Array.isArray(rEff.levels) && rEff.levels.join(',') === 'low,high'
      ? ok('efor diske kanonik yazıldı (yeniden yükleme)')
      : bad('efor diske kanonik yazıldı', JSON.stringify(rEff));

    // 5) SSE sohbeti birebir aktarılır
    const chat = await call(`/v1/p/${idOpenai}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: 'mock-gpt-1', stream: true, messages: [{ role: 'user', content: 'selam' }] }),
    });
    chat.status === 200 && String(chat.headers.get('content-type') || '').includes('text/event-stream')
      ? ok('OpenAI uyumlu sohbet SSE olarak aktarıldı')
      : bad('OpenAI uyumlu sohbet SSE olarak aktarıldı', 'HTTP ' + chat.status + ' ' + String(chat.headers.get('content-type')));
    const chatLines = await readSSE(chat);
    chatLines.length === 2 && chatLines[1] === '[DONE]' && /merhaba/.test(chatLines[0])
      ? ok('SSE deltaları ve [DONE] kaybolmadı')
      : bad('SSE deltaları ve [DONE] kaybolmadı', JSON.stringify(chatLines).slice(0, 200));
    const chatUp = openai.seen.requests.find((r) => r.url === '/v1/chat/completions');
    chatUp && chatUp.headers.authorization === 'Bearer sk-test-123'
      ? ok('sohbet isteğine anahtar eklendi (istemci anahtar taşımadı)')
      : bad('sohbet isteğine anahtar eklendi (istemci anahtar taşımadı)', JSON.stringify((chatUp || {}).headers || {}).slice(0, 160));
    chatUp && chatUp.url === '/v1/chat/completions'
      ? ok('yol eşlemesi: istemci /v1/chat/completions → uç /v1/chat/completions')
      : bad('yol eşlemesi: istemci /v1/chat/completions → uç /v1/chat/completions', String((chatUp || {}).url));

    // 5) Anthropic adaptörü
    const ac = await call(`/v1/p/${idClaude}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: 'msg-test-1', stream: true, messages: [{ role: 'system', content: 'kısa cevap ver' }, { role: 'user', content: 'selam' }] }),
    });
    const acLines = await readSSE(ac);
    const joined = acLines.join('\n');
    const up = claude.seen.requests.find((r) => r.url === '/v1/messages');
    if (!up) bad('Messages: /v1/chat/completions → /v1/messages', 'istek /messages yoluyla gelmedi: ' + JSON.stringify(claude.seen.requests.map((r) => r.url)));
    else {
      ok('Messages: /v1/chat/completions → /v1/messages');
      let body = {};
      try { body = JSON.parse(up.body); } catch { /* yok */ }
      body.system === 'kısa cevap ver' && Array.isArray(body.messages) && body.messages.length === 1 && body.messages[0].role === 'user'
        ? ok('Messages: system ayrıldı, mesajlar çevrildi', JSON.stringify(body).slice(0, 120))
        : bad('Messages: system ayrıldı, mesajlar çevrildi', JSON.stringify(body).slice(0, 200));
      up.headers['x-api-key'] === 'sk-msg-test' && up.headers['anthropic-version']
        ? ok('Messages: x-api-key + anthropic-version başlıkları')
        : bad('Messages: x-api-key + anthropic-version başlıkları', JSON.stringify(up.headers).slice(0, 160));
      /"content":"merhaba"/.test(joined) && /"reasoning_content":"düşünüyorum"/.test(joined)
        ? ok('Anthropic: text_delta → content, thinking_delta → reasoning_content')
        : bad('Anthropic: akış çevirisi', joined.slice(0, 240));
      /"finish_reason":"stop"/.test(joined) && acLines[acLines.length - 1] === '[DONE]'
        ? ok('Anthropic: finish_reason eşlendi ve [DONE] gönderildi')
        : bad('Anthropic: finish_reason eşlendi ve [DONE] gönderildi', joined.slice(-160));
    }

    // 6) mapPath: istemci yolundaki baştaki /v1 soyulur, hedef baseUrl'e
    //    eklenir. Köprü pass-through testleri kaldırıldı (köprü kaldırıldı):
    //    iki farklı istemci yolu da uçta AYNI yola düşmeli.
    const beforeStrip = openai.seen.requests.filter((r) => r.url === '/v1/chat/completions').length;
    const noV1 = await call(`/v1/p/${idOpenai}/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: 'mock-gpt-1', stream: true, messages: [{ role: 'user', content: 'selam' }] }),
    });
    const afterStrip = openai.seen.requests.filter((r) => r.url === '/v1/chat/completions').length;
    noV1.status === 200 && afterStrip === beforeStrip + 1
      ? ok('/v1 öneki soyuldu: /chat/completions isteği uçta /v1/chat/completions oldu')
      : bad('/v1 öneki soyulmadı', 'HTTP ' + noV1.status + ' · istek=' + (afterStrip - beforeStrip));

    // 7) hata yolları
    const unknown = await call('/v1/p/p_yokkkkk/v1/models');
    unknown.status === 404 ? ok('bilinmeyen sağlayıcı 404') : bad('bilinmeyen sağlayıcı 404', 'HTTP ' + unknown.status);
    const disabled = await call(`/v1/p/${idNoKey}/v1/models`);
    disabled.status === 409 ? ok('kapalı sağlayıcı 409') : bad('kapalı sağlayıcı 409', 'HTTP ' + disabled.status);

    // anahtarsız zorunlu sağlayıcı: yeni bir kayıt (etkin) ile
    const noKey2 = store.create({ presetId: 'custom-messages', name: 'Anahtarsız zorunlu', baseUrl: 'https://custom-endpoint.example/v1' });
    const nk = await call(`/v1/p/${noKey2.provider.id}/v1/chat/completions`, { method: 'POST', body: '{}' });
    const nkj = await nk.json().catch(() => ({}));
    // Not: mesaj sağlayıcı ADINI taşımaz; kullanıcıya yönerimi verir.
    nk.status === 400 && /giriş yapılmamış|anahtar/i.test(JSON.stringify(nkj)) ? ok('anahtarsız sağlayıcı net hata verdi (400)') : bad('anahtarsız sağlayıcı net hata verdi', 'HTTP ' + nk.status + ' ' + JSON.stringify(nkj).slice(0, 120));

    // erişilemeyen uç → 502
    const dead = store.create({ presetId: 'custom', name: 'Ölü uç', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x' });
    const dr = await call(`/v1/p/${dead.provider.id}/v1/chat/completions`, { method: 'POST', body: '{}' });
    dr.status === 502 ? ok('erişilemeyen uç 502 döndü') : bad('erişilemeyen uç 502 döndü', 'HTTP ' + dr.status);

    // 8) yerel coder döngüsü: /v1/agent/run (uç kendi ajan ucunu SUNMUYOR).
    // Renderer'ın gerçek yolu bu HTTP sözleşmesidir: bayrak (allow_subagents)
    // gövdede gider, kontrol çağrısı koşuyu bitirir ve görev listesi `subagents`
    // olayıyla döner; bayrak yoksa araç sunulmaz ve çağrı normal araç hatası olur.
    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-gateway-agent-'));
    const sseFrame = (obj) => 'data: ' + JSON.stringify(obj) + '\n\ndata: [DONE]\n\n';
    const agentMock = await startMock({
      label: 'Mock Agent',
      sse: '/v1/chat/completions',
      script: [
        sseFrame({
          choices: [{
            index: 0, finish_reason: 'tool_calls',
            delta: {
              tool_calls: [{
                index: 0, id: 'call_sb', type: 'function',
                function: {
                  name: 'subagents',
                  arguments: JSON.stringify({ tasks: [{ title: 'Modül A', task: 'ALT-GOREV 1: a.txt', mode: 'plan' }, { task: 'ALT-GOREV 2: b.txt' }] }),
                },
              }],
            },
          }],
        }),
        sseFrame({ choices: [{ index: 0, finish_reason: 'stop', delta: { content: 'kendim yaptım' } }] }),
      ],
    });
    const agentRec = store.create({ presetId: 'custom', name: 'Mock yerel ajan', baseUrl: `${agentMock.url}/v1`, apiKey: 'sk-agent-test' });
    const idAgent = agentRec.provider.id;
    const parseFrames = (text) => text.split('\n\n').map((block) => {
      if (!/^event: /m.test(block)) return null;
      const ev = /event: (\S+)/.exec(block);
      const dt = /data: (.*)/.exec(block);
      if (!ev || !dt) return null;
      let json = null;
      try { json = JSON.parse(dt[1]); } catch { /* boş gövde */ }
      return [ev[1], json];
    }).filter(Boolean);

    const agOk = await call(`/v1/p/${idAgent}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'mock-gpt-1', task: 'görevi alt ajanlara böl', workspace: wsDir, mode: 'full', allow_subagents: true, run_id: 'run_gw_1' }),
    });
    const agFrames = parseFrames(await agOk.text());
    const subEvent = agFrames.find(([ev]) => ev === 'subagents');
    const doneEvent = agFrames.find(([ev]) => ev === 'done');
    const firstBody = String(agentMock.seen.requests[0]?.body || '');
    agOk.status === 200 && String(agOk.headers.get('content-type') || '').includes('text/event-stream')
      ? ok('yerel /v1/agent/run SSE akıyor') : bad('yerel /v1/agent/run SSE akıyor', 'HTTP ' + agOk.status);
    firstBody.includes('"subagents"')
      ? ok('allow_subagents ile subagents aracı uca sunuldu') : bad('subagents aracı şemalarda yok', firstBody.slice(0, 160));
    subEvent && subEvent[1].tasks.length === 2 && subEvent[1].tasks[0].title === 'Modül A'
      ? ok('subagents olayı görev listesini taşıdı') : bad('subagents olayı eksik/bozuk', JSON.stringify(subEvent));
    doneEvent && doneEvent[1].reason === 'subagents'
      ? ok('koşu subagents reason\'ıyla bitti') : bad('koşu reason subagents değil', JSON.stringify(doneEvent));
    !agFrames.some(([ev, p]) => ev === 'tool_call' && p && p.name === 'subagents')
      ? ok('kontrol çağrısı araç kartı olarak yayılmadı') : bad('subagents tool_call olarak yayıldı');

    const agNo = await call(`/v1/p/${idAgent}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'mock-gpt-1', task: 'görevi kendin yap', workspace: wsDir, mode: 'full', run_id: 'run_gw_2' }),
    });
    const agNoFrames = parseFrames(await agNo.text());
    const noFlagTool = (agentMock.seen.requests.find((r) => String(r.body || '').includes('görevi kendin yap')) || {}).body || '';
    !String(noFlagTool).includes('"subagents"')
      ? ok('bayraksız koşuda subagents şemalarda yok') : bad('bayraksız koşuda subagents sunuldu');
    agNoFrames.some(([ev, p]) => ev === 'done' && p && p.reason === 'finished' && !agNoFrames.some(([e2, p2]) => e2 === 'subagents' && p2))
      ? ok('bayraksız koşu normal bitti (devir uygulanmadı)') : bad('bayraksız koşu beklenmedik bitti', JSON.stringify(agNoFrames.map((f) => f[0])));

    // 8b) B05 — çalışma alanı sahipliği uçtan uca: jetonla kimliklenmiş çocuk
    // koşu, üst deposunun DIŞINDAKİ ilgisiz bir dizini isterse 403 + JSON alır;
    // model HİÇ çağrılmaz ve reddedilen dizine defter/`.remona` yazılmaz.
    const claimParent = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-gw-claim-parent-'));
    const claimOther = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-gw-claim-other-'));
    const claimInit = await G.run(claimParent, ['init', '-q', '-b', 'main']);
    if (!claimInit.ok) bad('B05: geçici üst depo kurulamadı', claimInit.err);
    const modelCallsBefore = agentMock.seen.requests.length;
    const mismatch = await call(`/v1/p/${idAgent}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({
        model: 'mock-gpt-1', task: 'ilgisiz dizinde koş', workspace: claimOther,
        parent_run_id: 'run_parent_x', root_run_id: 'run_parent_x',
        parent_workspace: claimParent, run_id: 'run_child_x', attempt: 1,
      }),
    });
    const mismatchBody = await mismatch.json().catch(() => ({}));
    mismatch.status === 403
      ? ok('B05: çocuk koşu ilgisiz dizini 403 ile reddedildi')
      : bad('B05: ilgisiz dizin reddedilmedi', 'HTTP ' + mismatch.status + ' ' + JSON.stringify(mismatchBody).slice(0, 160));
    String(mismatch.headers.get('content-type') || '').includes('application/json')
      ? ok('B05: ret yanıtı JSON (SSE başlığı yazılmadı)')
      : bad('B05: ret yanıtı JSON değil', String(mismatch.headers.get('content-type')));
    mismatchBody && mismatchBody.error && mismatchBody.error.code === 'workspace_mismatch' && mismatchBody.error.reason === 'unrelated_dir'
      ? ok('B05: ret gövdesi workspace_mismatch + reason=unrelated_dir')
      : bad('B05: ret gövdesi yanlış', JSON.stringify(mismatchBody).slice(0, 200));
    agentMock.seen.requests.length === modelCallsBefore
      ? ok('B05: reddedilen koşu model çağrısı YAPMADI') : bad('B05: reddedilen koşu modele gitti');
    !fs.existsSync(path.join(claimOther, '.remona'))
      ? ok('B05: reddedilen dizine defter yazılmadı (.remona yok)')
      : bad('B05: reddedilen dizinde .remona oluştu');
    try { fs.rmSync(claimParent, { recursive: true, force: true }); } catch { /* yoksay */ }
    try { fs.rmSync(claimOther, { recursive: true, force: true }); } catch { /* yoksay */ }

    try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch { /* yoksay */ }
    agentMock.close();

    // 9) H5 + L1 güvenlik kapıları: yerel BYOK serbest, bulut metadata/redirect kapalı
    for (const okUrl of ['http://127.0.0.1:11434/v1', 'http://localhost:8080/v1', 'http://192.168.1.50:8080/v1', 'https://custom.example/v1']) {
      let allowed = true;
      try { await assertSafeProviderUrl(okUrl, { preset: 'custom' }); } catch { allowed = false; }
      allowed ? ok('H5: yerel/özel BYOK adresi serbest: ' + okUrl) : bad('H5: yerel BYOK engellendi: ' + okUrl);
    }
    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data',
      'http://[::ffff:169.254.169.254]/v1',
      'http://[fe80::1]/v1',
      'http://metadata.google.internal/computeMetadata/v1',
      'http://0.0.0.0:8080/v1',
      'https://user:pass@custom.example/v1',
    ]) {
      let blocked = false;
      try { await assertSafeProviderUrl(badUrl, { preset: 'custom' }); } catch { blocked = true; }
      blocked ? ok('H5: metadata/link-local/userinfo adresi engellendi: ' + badUrl) : bad('H5: tehlikeli adres geçebildi: ' + badUrl);
    }
    let oauthHttpBlocked = false;
    try { validateProviderUrl('http://evil.example.com/v1', { preset: 'remona-platform' }); } catch { oauthHttpBlocked = true; }
    oauthHttpBlocked
      ? ok('H5: OAuth sağlayıcısında non-loopback http:// reddedilir')
      : bad('H5: OAuth non-loopback http:// izinli kaldı');

    const redirTarget = await startMock({ models: ['leak-target'] });
    const redirMock = await startMock({ redirectTo: `${redirTarget.url}/v1/models` });
    const redirRec = store.create({ presetId: 'custom', name: 'Redirect Mock', baseUrl: `${redirMock.url}/v1`, apiKey: 'sk-never-leak' });
    const redirRes = await gw.fetchModels(store.get(redirRec.provider.id));
    redirRes.ok === false && /yönlendirme/.test(redirRes.error) && redirTarget.seen.requests.length === 0
      ? ok('H5: fetchModels 302 yönlendirmesini reddeder ve anahtarı sızdırmaz')
      : bad('H5: 302 yönlendirmesi engellenmedi', JSON.stringify(redirRes));
    redirMock.close(); redirTarget.close();

    const metaRec = store.create({ presetId: 'custom', name: 'Meta', baseUrl: 'http://169.254.169.254/v1', apiKey: 'sk-m' });
    if (metaRec.ok) {
      const mRes = await call(`/v1/p/${metaRec.provider.id}/v1/chat/completions`, { method: 'POST', body: '{}' });
      mRes.status === 400
        ? ok('H5: ağ geçidi proxy 169.254.169.254 isteğini 400 ile durdurur')
        : bad('H5: metadata proxy isteği 400 dönmedi', 'HTTP ' + mRes.status);
    }

    const gwSrc = fs.readFileSync(path.join(appDir, 'providers', 'gateway.js'), 'utf8');
    const ctlSrc = fs.readFileSync(path.join(appDir, 'browser', 'control.js'), 'utf8');
    gwSrc.includes('crypto.timingSafeEqual') && ctlSrc.includes('crypto.timingSafeEqual')
      ? ok('L1: gateway.js ve browser/control.js sabit zamanlı timingSafeEqual kullanır')
      : bad('L1: timingSafeEqual eksik');
  } finally {
    await gw.stop();
    openai.close(); claude.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

await run();

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '  ok  ' : ' FAIL '} ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
