#!/usr/bin/env node
// reMona — reMona Platform (mağaza) sağlayıcısı kontrolü (Electron'suz, AĞSIZ).
//
// Kapsam (katalog + kayıt + yerel coder döngüsü + Coder paketi paneli):
//   1) katalog: 'remona-platform' ön ayarı — adres, anahtar ipucu, platform bayrağı
//   2) kayıt: platform bayrağı diske yazılır ve yeniden okunur; coder İSTEMCİDE
//      koşar (uç /v1/agent/run sunmuyor)
//   3) coder turları mağazaya `x-remona-mode: coder` ile gider (paket yalnız bu
//      turları ölçer) ve sahte uca /v1/agent/run GİTMEZ
//   4) sohbet turları İŞARETSİZ gider — Coder paketi pencereleri sohbeti saymaz
//   5) 402 (paket kapalı / ödeme kapısı) mesajı kullanıcıyı satın almaya yönlendirir
//   6) panel: /v1/account yanıtı plan.js'in saf dönüşümleriyle üç metreye çevrilir
//      (yüzde, "4 sa 3 dk" geri sayımı, ücretsiz plan durumu, dolu pencere)
//
// Kullanım: node tools/platform-check.mjs        (bitince PASS/FAIL)
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));
const catalog = require(path.join(appDir, 'providers', 'catalog.js'));
const planPanel = require(path.join(appDir, 'renderer', 'plan.js'));

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const check = (name, cond, extra = '') => (cond ? ok : bad)(name, extra);

const NOW = Date.now();
const KEY = 'sk-rmn-check-anahtar';

// ── Sahte mağaza ucu ──────────────────────────────────────────────────────
// Gerçek mağazanın müşteri gördüğü yüzü: /v1/models, /v1/account ve
// /v1/chat/completions (SSE). Coder turlarında önce bir araç çağrısı, araç
// sonucu geldikten sonra metin döner (yerel döngünün iki turu).

function accountFixture(overrides = {}) {
  const rolling = {
    id: 'rolling', label: 'Rolling usage', limit: 5_000_000, used: 1_250_000, remaining: 3_750_000,
    percent: 25, startedAt: new Date(NOW - 3600 * 1000).toISOString(),
    resetsAt: new Date(NOW + (4 * 3600 + 3 * 60) * 1000).toISOString(),
    resetsInMs: (4 * 3600 + 3 * 60) * 1000, active: true, exhausted: false,
    periodMs: 5 * 3600 * 1000, anchor: null,
  };
  const weekly = {
    id: 'weekly', label: 'Weekly usage', limit: 50_000_000, used: 18_000_000, remaining: 32_000_000,
    percent: 36, startedAt: new Date(NOW - 3 * 24 * 3600 * 1000).toISOString(),
    resetsAt: new Date(NOW + (2 * 24 + 23) * 3600 * 1000).toISOString(),
    resetsInMs: (2 * 24 + 23) * 3600 * 1000, active: true, exhausted: false,
    periodMs: null, anchor: 'week',
  };
  const monthly = {
    id: 'monthly', label: 'Monthly usage', limit: 200_000_000, used: 100_000_000, remaining: 100_000_000,
    percent: 50, startedAt: new Date(NOW - 6 * 24 * 3600 * 1000).toISOString(),
    resetsAt: new Date(NOW + (24 * 24 + 19) * 3600 * 1000).toISOString(),
    resetsInMs: (24 * 24 + 19) * 3600 * 1000, active: true, exhausted: false,
    periodMs: null, anchor: 'signup',
    // Aylık pencere upstream bütçesi taşır (plans.mjs budgetUsd) — gerçek
    // /v1/account gövdesiyle aynı alanlar: usedUsd/remainingUsd/costPercent.
    budgetUsd: 4, usedUsd: 1, remainingUsd: 3, costPercent: 25,
  };
  return {
    object: 'account',
    email: 'check@remona.local',
    createdAt: new Date(NOW - 86400 * 1000).toISOString(),
    key: { id: 'key_1', name: 'default', prefix: 'sk-rmn-abc123' },
    plan: {
      id: 'coder', name: 'Coder', coder: true, since: new Date(NOW - 7200 * 1000).toISOString(),
      tagline: 'Coding agent access — metered in three renewable windows',
      points: ['Everything in Free, plus coder mode in the reMona IDE'],
      models: { all: true, published: 247 },
    },
    windows: [rolling, weekly, monthly],
    limits: { mode: 'windows', note: 'Coder paketi: coder istekleri üç pencerede ölçülür (rolling 5 saat, haftalık, aylık).' },
    usage: { windowDays: 30, totals: { requests: 2, totalTokens: 53, costUsd: 0.0004 } },
    ...overrides,
  };
}

// malformedToolCalls — gerçek mağazanın katı doğrulaması: asistan turundaki her
// tool_calls girdisi id + type:'function' + function.{name,arguments} taşımalı;
// araç sonucu mesajı tool_call_id'siz olamaz. İhlalde true döner (uç 400 verir).
function malformedToolCalls(body) {
  const messages = (body && Array.isArray(body.messages)) ? body.messages : [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (!tc || !tc.id || tc.type !== 'function' || !tc.function ||
            typeof tc.function.name !== 'string' || !tc.function.name ||
            typeof tc.function.arguments !== 'string') return true;
      }
    }
    if (m.role === 'tool' && !m.tool_call_id) return true;
  }
  return false;
}

function startMockStore() {
  const seen = { chat: [], account: 0, models: 0, agent: 0, accountMode: 'coder' };
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      const sse = (frames) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(frames.join(''));
      };

      if (url.endsWith('/v1/models')) {
        seen.models++;
        // Gerçek mağazanın /v1/models meta bloğu (stepfun/catalog.mjs): görünen
        // ad + bağlam + yayın fiyatı + ücretsiz/fiyatlanmamış işaretleri.
        return json({ object: 'list', data: [
          {
            id: 'remona-3.5-flash', object: 'model',
            remona: {
              name: 'Remona 3.5 Flash', context: 1_000_000,
              price: { in: 0.15, cached: 0.03, write: 0.6, out: 0.6 },
              free: false, priced: true,
              toolCall: true, vision: true, reasoning: true, maxOutput: 65536,
            },
          },
          {
            id: 'remona-5-preview', object: 'model',
            remona: { name: 'Remona 5 Preview', context: 200_000, price: null, free: true, priced: true, toolCall: true, vision: false },
          },
          {
            id: 'remona-unpriced', object: 'model',
            remona: {
              name: 'Remona Unpriced', context: 131072, price: { in: 0, out: 0 }, free: false, priced: false,
              toolCall: false, vision: false, reasoning: false,
            },
          },
        ] });
      }
      if (url.endsWith('/v1/account')) {
        seen.account++;
        // 'error': hesap okunamıyor — ön kontrol çekilir, engel kapıdan gelir.
        if (seen.accountMode === 'error') return json({ error: { message: 'iç hata', type: 'server_error' } }, 500);
        if (seen.accountMode === 'free') {
          return json(accountFixture({ plan: { id: 'free', name: 'Free', coder: false, since: null }, windows: [], limits: { mode: 'locked' } }));
        }
        // 'exhausted': rolling penceresi dolu — ön kontrol geri sayım verir.
        if (seen.accountMode === 'exhausted') {
          const fx = accountFixture();
          return json(accountFixture({
            windows: fx.windows.map((w) => (w.id === 'rolling'
              ? { ...w, used: w.limit, remaining: 0, percent: 100, exhausted: true }
              : w)),
          }));
        }
        // 'budget': aylık pencere TOKEN tavanını değil BÜTÇEYİ aşmış — ön
        // kontrol mesajı bütçeyi söyler (token mesajı değil).
        if (seen.accountMode === 'budget') {
          const fx = accountFixture();
          return json(accountFixture({
            windows: fx.windows.map((w) => (w.id === 'monthly'
              ? { ...w, usedUsd: 5.2, remainingUsd: 0, costPercent: 100, percent: 100, exhausted: true }
              : w)),
          }));
        }
        return json(accountFixture());
      }
      if (url.endsWith('/v1/agent/run')) {
        seen.agent++;
        return json({ error: { message: 'bu uç /v1/agent/run sunmaz', type: 'invalid_request_error' } }, 404);
      }
      if (url.endsWith('/v1/chat/completions')) {
        let body = null;
        try { body = JSON.parse(raw); } catch { /* bozuk gövde */ }
        seen.chat.push({ headers: req.headers, body });
        if (seen.chatBlocked) {
          return json({
            error: {
              message: 'Bu anahtar etkin bir pakete bağlı değil: API kullanımı için Coder paketi gerekir. ' +
                'Konsoldan satın alın (₺349,00 / 30 gün, test modu); ödeme onaylanınca anahtar otomatik açılır.',
              type: 'invalid_request_error', code: 'payment_required', param: null,
              plan: { id: 'free', coder: false, expiresAt: null },
              payment: { provider: 'paytr', enabled: true, testMode: true, currency: 'TRY', priceKurus: 34900, priceText: '₺349,00', periodDays: 30 },
            },
          }, 402);
        }
        // Pencere KOŞU ORTASINDA doldu: 429 + window gövdesi + Retry-After.
        if (seen.chat429FromTurn && seen.chat.length >= seen.chat429FromTurn) {
          res.setHeader('Retry-After', '900');
          return json({
            error: {
              message: 'Rolling usage penceresi doldu (5,000,000 token).',
              type: 'rate_limit_error', code: 'usage_window_exhausted', param: null,
              window: {
                id: 'rolling', label: 'Rolling usage', limit: 5_000_000, used: 5_000_000,
                remaining: 0, percent: 100,
                resetsAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
                resetsInMs: 15 * 60 * 1000, active: true, exhausted: true,
              },
            },
          }, 429);
        }
        // GERÇEK mağaza katıdır: araç çağrılı turlarda kanonik OpenAI biçimini
        // şart koşar — yerel döngünün {index, name, arguments} kaydı 400 alır.
        // Sahte uç aynı kuralı uygular ki regresyon burada yakalansın.
        if (malformedToolCalls(body)) {
          return json({ error: { message: 'tool_calls.id and tool_calls.type are required', type: 'invalid_request_error', code: 'invalid_tool_calls' } }, 400);
        }
        const answered = (body && body.messages || []).some((m) => m && m.role === 'tool');
        if (!answered) {
          return sse([
            'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"notlar.txt\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            'data: [DONE]\n\n',
          ]);
        }
        return sse([
          'data: {"choices":[{"index":0,"delta":{"content":"özet: kırmızı, mavi"}}]}\n\n',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":30,"completion_tokens":8,"total_tokens":38}}\n\n',
          'data: [DONE]\n\n',
        ]);
      }
      json({ error: { message: 'yok: ' + url } }, 404);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server, url: 'http://127.0.0.1:' + server.address().port, seen,
    // keep-alive soketleri açıkken close() callback'i gelmez; önce soketleri kapat
    // (ölçüldü: içeride 53/53 PASS edip 180 sn timeout'a düşüyordu).
    close: () => { server.closeAllConnections?.(); return server.close(); },
  })));
}

// ── yardımcılar ───────────────────────────────────────────────────────────

async function readSSE(res) {
  const text = await res.text();
  return text.split('\n\n').filter(Boolean);
}

const eventsOf = (frames) => frames.map((f) => (/event: (\w+)/.exec(f) || [])[1]).filter(Boolean);

// ── 1. katalog + kayıt ────────────────────────────────────────────────────

const preset = catalog.preset('remona-platform');
check('katalog: reMona Platform ön ayarı var', !!preset, preset ? preset.label : 'yok');
check('katalog: adres + anahtar ipucu + platform bayrağı',
  preset && preset.baseUrl === 'https://remona.net/v1' && /sk-rmn/.test(preset.keyHint || '') && preset.platform === true,
  preset ? preset.baseUrl + ' · ' + preset.keyHint : '');
check('katalog: tohum model listesi (mağazaya ulaşılamazsa seçici boş kalmasın)',
  preset && Array.isArray(preset.fallbackModels) && preset.fallbackModels.length >= 3,
  preset ? String((preset.fallbackModels || []).length) : '0');
const created = catalog.createProvider('remona-platform');
check('kayıt: platform + istemci tarafı coder (uç agent/run sunmuyor)',
  created && created.platform === true && catalog.supportsLocalAgent(created) === true,
  created ? 'platform=' + created.platform + ' localAgent=' + catalog.supportsLocalAgent(created) : '');
check('görünüm: publicProvider platform bayrağını taşır', catalog.publicProvider(created).platform === true);
check('görünüm: platform notu coder/pencere sözleşmesini anlatıyor',
  /Coder paketi|coder/i.test(catalog.publicProvider(created).note || ''));

// ── 2. panel: /v1/account → plan.js dönüşümleri (saf) ─────────────────────

const model = planPanel.planModel(accountFixture());
check('panel: paket + üç pencere okundu', model.coder === true && model.windows.length === 3 && model.name === 'Coder paketi', model.name);
const meters = planPanel.metersHTML(model, NOW);
check('panel: üç metre de çizildi', ['Rolling (5 saat)', 'Haftalık', 'Aylık'].every((l) => meters.includes(l)));
check('panel: yüzdeler API değerinden', meters.includes('%25 kullanıldı') && meters.includes('%36 kullanıldı') && meters.includes('%50 kullanıldı'));
check('panel: geri sayım biçimi (4 sa 3 dk / 2 gün 23 sa / 24 gün 19 sa)',
  meters.includes('4 sa 3 dk') && meters.includes('2 gün 23 sa') && meters.includes('24 gün 19 sa'));
check('panel: token sayıları yerel biçimde', meters.includes('1.250.000 / 5.000.000 token'));
const blockedModel = planPanel.planModel(accountFixture({
  windows: [{ ...accountFixture().windows[0], used: 6_000_000, remaining: 0, percent: 100, exhausted: true }],
}));
check('panel: dolu pencere err sınıfıyla işaretlenir ve %100 gösterir',
  planPanel.metersHTML(blockedModel, NOW).includes('plan-meter err') && planPanel.metersHTML(blockedModel, NOW).includes('%100 kullanıldı'));
const freeModel = planPanel.planModel(accountFixture({ plan: { id: 'free', name: 'Free', coder: false }, windows: [], limits: { mode: 'locked' } }));
check('panel: ücretsiz planda metre yok, satın alma yönlendirmesi var',
  planPanel.metersHTML(freeModel, NOW) === '' &&
  planPanel.panelHTML({ state: 'ok', model: freeModel }).includes('Satın alma henüz açılmadı'));
check('panel: pencere başlamamışsa "ilk coder isteğiyle başlar"',
  planPanel.metersHTML(planPanel.planModel(accountFixture({
    windows: [{ ...accountFixture().windows[0], active: false, used: 0, percent: 0, startedAt: null, resetsAt: null, resetsInMs: null }],
  })), NOW).includes('pencere ilk coder isteğiyle başlar'));
check('panel: bağlantı yokken kurulum ipucu verir',
  planPanel.panelHTML({ state: 'no-provider' }).includes('reMona hesabınızla giriş yapın'));
check('panel: hata durumu bağlantı adresini işaret eder',
  planPanel.panelHTML({ state: 'error', message: 'gateway erişilemedi' }).includes('bağlantı adresi'));
check('panel: kapalı sağlayıcı ayrı söylenir (kurulum ipucu değil)',
  planPanel.panelHTML({ state: 'disabled' }).includes('kapalı'));
check('panel: 30 günlük özet (istek · token · ücret)',
  (() => {
    const html = planPanel.usageHTML(planPanel.planModel(accountFixture()));
    // USD biçimi tek kaynaktır (renderer/usd.js): mağaza standardı noktalıdır.
    return html.includes('Son 30 gün') && html.includes('2</b> istek') &&
      html.includes('53</b> token') && html.includes('$0.0004');
  })());
check('panel: limit notu gösterilir',
  planPanel.panelHTML({ state: 'ok', model: planPanel.planModel(accountFixture()) })
    .includes('üç pencerede ölçülür'));
check('panel: paket başlangıcı rozet başlığında',
  planPanel.panelHTML({ state: 'ok', model: planPanel.planModel(accountFixture()) })
    .includes('paket başlangıcı'));
check('panel: pencere kuralları (5 saat / Pazartesi / kayıt günü)',
  planPanel.windowRule({ periodMs: 5 * 3600 * 1000 }).includes('5 saatte yenilenir') &&
  planPanel.windowRule({ anchor: 'week' }).includes('Pazartesi 00:00 UTC') &&
  planPanel.windowRule({ anchor: 'signup' }).includes('kayıt gününüzde ayda bir') &&
  planPanel.windowRule({ anchor: 'month' }).includes('ayın 1\'i 00:00 UTC'));
check('panel: kurallar metrenin altında görünür',
  planPanel.metersHTML(planPanel.planModel(accountFixture()), NOW)
    .includes('ilk coder isteğiyle başlar · 5 saatte yenilenir'));
check('panel: paket kapsamı — model sayısı + ölçüm sözleşmesi',
  (() => {
    const html = planPanel.panelHTML({ state: 'ok', model: planPanel.planModel(accountFixture()) });
    return html.includes('Paket kapsamı') && html.includes('247') &&
      html.includes('Sohbet: etkin pakette aylık cüzdana tabidir') && html.includes('araç destekleyen sohbet modelleriyle');
  })());
check('panel: ödeme açıkken fiyat CTA görünür (₺ / 30 gün)',
  planPanel.panelHTML({ state: 'ok', model: planPanel.planModel(accountFixture({
    plan: {
      id: 'free', name: 'Free', coder: false,
      payment: { enabled: true, priceText: '₺149,00', periodDays: 30 },
    },
    windows: [], limits: { mode: 'locked' },
  })) }).includes('₺149,00 / 30 gün'));
check('panel: süreli pakette bitiş gösterilir',
  planPanel.panelHTML({ state: 'ok', model: planPanel.planModel(accountFixture({
    plan: { id: 'coder', name: 'Coder', coder: true, expiresAt: new Date(NOW + 86400000).toISOString() },
  })) }).includes('Paket bitişi'));

// ── 3. uçtan uca: coder turları işaretli, sohbet işaretsiz ────────────────

async function run() {
  const mock = await startMockStore();
  const dir = mkdtemp('remona-platform-check-');
  const store = new ProviderStore({ dir, log: () => {} });
  const rec = store.create({ presetId: 'remona-platform', name: 'Platform (sahte mağaza)', baseUrl: mock.url + '/v1', apiKey: KEY });
  if (!rec.ok) { bad('sağlayıcı kaydı oluşturuldu', rec.error); mock.close(); return; }
  const id = rec.provider.id;
  check('kayıt: platform bayrağı diske yazıldı', rec.provider.platform === true);
  const reloaded = new ProviderStore({ dir, log: () => {} }).list().find((p) => p.id === id);
  check('kayıt: platform bayrağı yeniden okundu', reloaded && reloaded.platform === true && reloaded.preset === 'remona-platform');

  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  const call = (p, opts = {}) => fetch(base + p, {
    ...opts,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });

  try {
    // Fiyat zinciri: mağaza /v1/models `remona` bloğu → model kaydı → görünüm.
    const fetched = await gw.fetchModels(store.get(id));
    const flash = (fetched.models || []).find((m) => m.id === 'remona-3.5-flash');
    check('fiyat: meta bloğundan fiyat/ctx/görünen ad okundu',
      fetched.ok === true && !!flash && flash.price && flash.price.in === 0.15 &&
      flash.ctx === 1_000_000 && flash.name === 'Remona 3.5 Flash',
      fetched.ok ? (flash ? JSON.stringify(flash.price) + ' ctx=' + flash.ctx : 'model yok') : (fetched.error || ''));
    check('fiyat: ücretsiz/fiyatlanmamış işaretleri korunur',
      (fetched.models || []).some((m) => m.id === 'remona-5-preview' && m.free === true && !m.price) &&
      (fetched.models || []).some((m) => m.id === 'remona-unpriced' && m.priced === false),
      JSON.stringify((fetched.models || []).map((m) => m.id)));
    if (fetched.ok) store.setModels(id, fetched.models);
    const pubModels = catalog.publicProvider(store.get(id)).models;
    check('fiyat: publicProvider fiyatla görünür (anahtar sızar mı diye de bak)',
      pubModels.some((m) => m.id === 'remona-3.5-flash' && m.price && m.price.in === 0.15 && m.price.out === 0.6) &&
      pubModels.some((m) => m.id === 'remona-5-preview' && m.free === true) &&
      !JSON.stringify(pubModels).includes(KEY),
      JSON.stringify(pubModels.find((m) => m.id === 'remona-5-preview') || {}));
    // Rozet metni (renderer/providers.js fmtPrice — Node'da sahte window ile).
    let fmtPrice = null;
    try {
      global.window = global.window || {};
      window.RemonaMarkdown = window.RemonaMarkdown || { escapeHtml: (s) => String(s) };
      require(path.join(appDir, 'renderer', 'providers.js'));
      fmtPrice = window.RemonaProviders && window.RemonaProviders.fmtPrice;
    } catch { /* tarayıcı modülü yüklenemezse rozet testi atlanır */ }
    check('fiyat: rozet metinleri (Ücretsiz / — / giriş·çıkış)',
      !!fmtPrice && fmtPrice({ in: 0.15, out: 0.6 }, false, true) === '$0.15 · $0.60' &&
      fmtPrice(null, true, true) === 'Ücretsiz' &&
      fmtPrice({ in: 0, out: 0 }, false, false) === '—',
      fmtPrice ? fmtPrice({ in: 0.15, out: 0.6 }, false, true) : 'fmtPrice yüklenemedi');
    check('kullanılabilirlik: toolCall/reasoning/maxOutput kayda ve görünüme geçti',
      pubModels.some((m) => m.id === 'remona-3.5-flash' && m.toolCall === true && m.reasoning === true && m.maxOutput === 65536) &&
      pubModels.some((m) => m.id === 'remona-unpriced' && m.toolCall === false),
      JSON.stringify(pubModels.find((m) => m.id === 'remona-unpriced') || {}));

    // Araçsız model coder'a GİREMEZ: koşu baştan, anlaşılır mesajla reddedilir
    // (mağaza meta'sı remona.toolCall=false → model kaydı → yerel döngü guard'ı).
    const ws2 = mkdtemp('remona-platform-check-ws2-');
    const noToolChat = mock.seen.chat.length;
    const noToolRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-unpriced', task: 'kısa bir iş', mode: 'plan', workspace: ws2 }),
    });
    const noToolText = (await readSSE(noToolRes)).join('\n');
    check('araçsız model coder koşusuna girmez (net mesaj)',
      // C12: yerel coder koşusu yetenek reddinde SSE açmadan 400 döner.
      noToolRes.status === 400 && /araç çağıramıyor/.test(noToolText) &&
      /araç destekleyen sohbet modelleriyle/.test(noToolText),
      'status=' + noToolRes.status + ' ' + noToolText.replace(/\s+/g, ' ').slice(0, 160));
    check('araçsız modelde mağazaya model turu GİTMEDİ', mock.seen.chat.length === noToolChat,
      'eklenen tur=' + (mock.seen.chat.length - noToolChat));

    // Coder koşusu: döngü İSTEMCİDE koşar, iki tur da mağazaya coder olarak
    // bildirilir; /v1/agent/run uca GİTMEZ.
    const ws = mkdtemp('remona-platform-check-ws-');
    fs.writeFileSync(path.join(ws, 'notlar.txt'), 'kırmızı\nmavi\n', 'utf8');
    const agentRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-3.5-flash', task: 'notlar.txt dosyasını oku ve özetle.', mode: 'plan', workspace: ws }),
    });
    const frames = await readSSE(agentRes);
    const kinds = eventsOf(frames);
    check('coder: yerel döngü SSE ile bitti (done)', agentRes.status === 200 && kinds.includes('done') && !kinds.includes('error'), kinds.join(','));
    check('coder: araç gerçekten yerede koştu (tool_result)', kinds.includes('tool_result') && /kırmızı/.test(frames.join('\n')));
    check('coder: /v1/agent/run uca GİTMEDİ (döngü istemcide)', mock.seen.agent === 0, 'uç çağrısı=' + mock.seen.agent);
    const coderTurns = mock.seen.chat.length;
    check('coder: iki model turu da mağazaya gitti', coderTurns === 2, 'tur=' + coderTurns);
    check('coder: her tur x-remona-mode: coder taşıyor',
      mock.seen.chat.every((c) => c.headers['x-remona-mode'] === 'coder'),
      JSON.stringify(mock.seen.chat.map((c) => c.headers['x-remona-mode'])));
    check('coder: anahtar main tarafında eklenir (renderer anahtarı görmez)',
      mock.seen.chat.every((c) => c.headers.authorization === 'Bearer ' + KEY),
      String((mock.seen.chat[0] || {}).headers && mock.seen.chat[0].headers.authorization));
    check('coder: akış istenir (SSE) ve araç şemaları gönderilir',
      mock.seen.chat[0] && mock.seen.chat[0].body && mock.seen.chat[0].body.stream === true &&
      Array.isArray(mock.seen.chat[0].body.tools) && mock.seen.chat[0].body.tools.length > 0);

    // İkinci tur: araç çağrısı + sonucu geri oynatılırken mağaza kanonik
    // OpenAI biçimini şart koşar (id + type:'function' + function:{…}).
    const replay = (mock.seen.chat[1] && mock.seen.chat[1].body && mock.seen.chat[1].body.messages) || [];
    const asst = replay.find((m) => m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
    const toolMsg = replay.find((m) => m && m.role === 'tool');
    check('coder: geri oynatılan araç çağrısı kanonik biçimde (id + type:function)',
      !!asst && asst.tool_calls.every((tc) => tc.id && tc.type === 'function' && tc.function &&
        typeof tc.function.name === 'string' && typeof tc.function.arguments === 'string'),
      asst ? JSON.stringify(asst.tool_calls) : 'asistan turu yok');
    check('coder: araç sonucu tool_call_id ile eşleşir',
      !!toolMsg && toolMsg.tool_call_id === (asst && asst.tool_calls[0] && asst.tool_calls[0].id),
      toolMsg ? 'tool_call_id=' + toolMsg.tool_call_id : 'araç sonucu yok');

    // Sohbet: aynı sağlayıcı, işaretsiz — paket pencereleri sohbeti saymaz.
    const chatRes = await call(`/v1/p/${id}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-3.5-flash', stream: true, messages: [{ role: 'user', content: 'selam' }] }),
    });
    await chatRes.text();
    const chatTurn = mock.seen.chat[mock.seen.chat.length - 1];
    check('sohbet: coder işareti GÖNDERİLMEZ (pencereye girmez)',
      chatRes.status === 200 && chatTurn && chatTurn.headers['x-remona-mode'] === undefined,
      String(chatTurn && chatTurn.headers['x-remona-mode']));

    // /v1/account: panel verisi ağ geçidinden geçer (yol eşlemesi + kimlik).
    const acctRes = await call(`/v1/p/${id}/v1/account`);
    const acct = await acctRes.json();
    check('/v1/account ağ geçidinden okundu', acctRes.status === 200 && acct.plan && acct.plan.coder === true, 'HTTP ' + acctRes.status);
    const live = planPanel.planModel(acct);
    check('canlı yanıt üç metreyi besliyor', live.windows.length === 3 &&
      planPanel.metersHTML(live, NOW).includes('Rolling (5 saat)'));

    // Paket kapalı: ön kontrol koşuyu İLK TURDAN ÖNCE durdurur (CTA'lı mesaj).
    mock.seen.accountMode = 'free';
    const chatBefore = mock.seen.chat.length;
    const freeRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-3.5-flash', task: 'kısa bir iş', mode: 'plan', workspace: ws }),
    });
    const freeText = (await readSSE(freeRes)).join('\n');
    check('paket kapalıyken koşu önceden durur (CTA mesajı)',
      freeRes.status === 200 && /Coder paketi kapalı/.test(freeText) && /Ayarlar → İstatistik/.test(freeText),
      freeText.replace(/\s+/g, ' ').slice(0, 160));
    check('paket kapalıyken mağazaya model turu GİTMEDİ', mock.seen.chat.length === chatBefore,
      'eklenen tur=' + (mock.seen.chat.length - chatBefore));
    const freeAcct = await (await call(`/v1/p/${id}/v1/account`)).json();
    check('ücretsiz plan yanıtı panelde metre çizmez', planPanel.planModel(freeAcct).coder === false);

    // Hesap okunamıyorsa ön kontrol çekilir; engel kapıdan gelen yanıttan okunur.
    mock.seen.accountMode = 'error';
    mock.seen.chatBlocked = true;
    const blockedRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-3.5-flash', task: 'kısa bir iş', mode: 'plan', workspace: ws }),
    });
    const blockedText = (await readSSE(blockedRes)).join('\n');
    check('hesap okunamayınca 402 kapıdan gelir ve satın almaya yönlendirir',
      blockedRes.status === 200 && /etkin bir pakete bağlı değil/.test(blockedText) &&
      /Coder paketiyle açılır/.test(blockedText),
      blockedText.replace(/\s+/g, ' ').slice(0, 160));
    mock.seen.chatBlocked = false;

    // Pencere dolu: ön kontrol geri sayımıyla durur.
    mock.seen.accountMode = 'exhausted';
    const exhRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-3.5-flash', task: 'kısa bir iş', mode: 'plan', workspace: ws }),
    });
    const exhText = (await readSSE(exhRes)).join('\n');
    check('pencere doluyken koşu geri sayım mesajıyla durur',
      exhRes.status === 200 && /penceresi doldu/.test(exhText) &&
      /4 sa \d+ dk içinde yenilenir/.test(exhText) && /Sohbet/.test(exhText),
      exhText.replace(/\s+/g, ' ').slice(0, 160));

    // Aylık BÜTÇE doldu: mesaj bütçeyi söyler (token mesajı değil) — kapı da
    // öyle der (proxy.mjs), IDE aynı pencere nesnesinden Türkçeleştirir.
    mock.seen.accountMode = 'budget';
    const budRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-3.5-flash', task: 'kısa bir iş', mode: 'plan', workspace: ws }),
    });
    const budText = (await readSSE(budRes)).join('\n');
    check('aylık bütçe doluyken koşu bütçe mesajıyla durur',
      budRes.status === 200 && /bütçesi doldu \(\$5\.20 \/ \$4\.00\)/.test(budText) &&
      /Aylık/.test(budText) && /sıfır maliyetli/.test(budText),
      budText.replace(/\s+/g, ' ').slice(0, 160));

    // Koşu ORTASINDA pencere doldu: 429 + window gövdesi mesaja dönüşür
    // (2. turda: 1. tur araç çağrısı, araç sonucundan sonra engel).
    mock.seen.accountMode = 'coder';
    mock.seen.chat429FromTurn = mock.seen.chat.length + 2;
    const midRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-3.5-flash', task: 'notlar.txt oku, özetle.', mode: 'plan', workspace: ws }),
    });
    const midText = (await readSSE(midRes)).join('\n');
    check('koşu ortasında 429 pencere mesajı döner (geri sayım)',
      midRes.status === 200 && /Rolling \(5 saat\) penceresi doldu/.test(midText) &&
      /\d+ dk içinde yenilenir/.test(midText) && /[Ss]ohbet bu pencereden etkilenmez/.test(midText),
      midText.replace(/\s+/g, ' ').slice(0, 200));
    mock.seen.chat429FromTurn = 0;
  } finally {
    await gw.stop();
    mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await run();

// ── Rapor ─────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  [' + r.extra + ']' : ''));
console.log(`[platform-check] ${results.length - failed.length}/${results.length} iddia geçti`);
// Süreç doğal olarak boşalsın: process.exit() Windows'ta kapanmakta olan
// libuv tutamaçlarıyla yarışıp assertion düşürüyor (zen-check de böyle yapar).
process.exitCode = failed.length ? 1 : 0;
// Kalan soket/timer tutamaçları yüzünden süreç asılı kalmasın: doğal çıkış
// olmazsa 250 ms sonra zorla çık (unref: doğal çıkışı ENGELLEMEZ).
setTimeout(() => process.exit(process.exitCode || 0), 250).unref();

