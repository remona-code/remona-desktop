#!/usr/bin/env node
// Koşu maliyeti kapısı (WP-4.1) — Electron'suz; ağ yalnız loopback'e (sahte uç).
//
// Kapsam:
//   • token indirgemesi: OpenAI uyumlu (prompt_tokens önbelleği İÇERİR) ve
//     Anthropic (input_tokens önbelleği İÇERMEZ) biçimleri tek sözleşmeye iner
//   • USD hesabı: fiyat varsa maliyet, yoksa null (uydurma sayı yazılmaz)
//   • fiyat okuma: sağlayıcı model kaydındaki `price` tablosu (tek kaynak)
//   • uçtan uca: yerel ajan koşusu sahte uçla koşar; `usage` → `cost` olayı ve
//     `done.cost` toplamı doğru mu; bütçe aşılırsa koşu BİR SONRAKİ modele
//     turuna geçmeden duruyor mu ("aşmadan durdur" — istek sayısı kanıt)
//   • kablolama: renderer cost olayını işliyor, koşu özeti/gidişat çipi var
//
// Kullanım: node tools/cost-check.mjs
'use strict';

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
delete process.env.REMONA_RUN_BUDGET_USD;   // ortam kapıyı etkilemesin

// ── saf fonksiyonlar: token indirgemesi ────────────────────────────────────
{
  const oa = A.usageTokens({ prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 200 } });
  check('token: OpenAI biçimi (önbellek girdiden düşülür)', oa && oa.in === 800 && oa.cached === 200 && oa.write === 0 && oa.out === 500, JSON.stringify(oa));

  const an = A.usageTokens({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 200 });
  check('token: Anthropic biçimi (önbellek girdiye eklenmez)', an && an.in === 100 && an.cached === 900 && an.write === 200 && an.out === 50, JSON.stringify(an));

  const ds = A.usageTokens({ prompt_tokens: 500, prompt_cache_hit_tokens: 100, completion_tokens: 10 });
  check('token: DeepSeek önbellek alanı', ds && ds.in === 400 && ds.cached === 100, JSON.stringify(ds));

  check('token: boş usage null', A.usageTokens(null) === null && A.usageTokens({}) === null);
  check('token: sıfır usage null', A.usageTokens({ prompt_tokens: 0, completion_tokens: 0 }) === null);
  check('token: negatife düşmez', A.usageTokens({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 500 } }).in === 0);
}

// ── saf fonksiyonlar: USD hesabı ve fiyat okuma ────────────────────────────
{
  const price = { in: 1, cached: 0.1, write: 1.25, out: 2 };
  const t = { in: 800, cached: 200, write: 0, out: 500 };
  const usd = A.costOfTokens(t, price);
  // 800×$1 + 200×$0.10 + 0 + 500×$2 = $0.00182
  check('maliyet: hesap doğru', Math.abs(usd - 0.00182) < 1e-9, String(usd));
  check('maliyet: fiyat yoksa null', A.costOfTokens(t, null) === null);
  check('maliyet: boş token null', A.costOfTokens(null, price) === null);

  const provider = { models: [{ id: 'm1', price }, { id: 'm2' }] };
  check('fiyat: model kaydından okunur', JSON.stringify(A.priceOf(provider, 'm1')) === JSON.stringify(price));
  check('fiyat: fiyatsız model null', A.priceOf(provider, 'm2') === null && A.priceOf(provider, 'yok') === null && A.priceOf({}, 'm1') === null);
  check('fiyat: eksik alan 0 sayılır', A.priceOf({ models: [{ id: 'x', price: { in: 3 } }] }, 'x').out === 0);
  check('biçim: fmtUsd küçük değer 4 hane', A.fmtUsd(0.00182) === '$0.0018' && A.fmtUsd(1.5) === '$1.50');
}

// ── sahte uç ───────────────────────────────────────────────────────────────
const sseFrames = (...objs) => objs.map((o) => 'data: ' + JSON.stringify(o) + '\n\n').join('') + 'data: [DONE]\n\n';
const usageObj = { prompt_tokens: 1000, completion_tokens: 500, prompt_tokens_details: { cached_tokens: 200 } };
const textFrame = (t) => ({ choices: [{ index: 0, finish_reason: 'stop', delta: { content: t } }] });
const toolFrame = (name, args) => ({
  choices: [{
    index: 0, finish_reason: 'tool_calls',
    delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
  }],
});

function startMock(responses) {
  const seen = { requests: 0 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString('utf8'); });
    req.on('end', () => {
      seen.requests++;
      const frame = responses[Math.min(seen.requests - 1, responses.length - 1)];
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.end(frame);
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, seen, url: `http://127.0.0.1:${server.address().port}` })));
}

const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-cost-'));
const price = { in: 1, cached: 0.1, write: 0, out: 2 };

async function run(provider, request) {
  const events = [];
  const emit = (ev, payload) => events.push({ ev, payload });
  const summary = await A.runLocalAgent({ provider, request, signal: null, emit, log: () => {} });
  return { events, summary, done: events.filter((e) => e.ev === 'done').map((e) => e.payload).pop() || {} };
}

// 1) tek tur: usage → cost olayı → done.cost
{
  const mock = await startMock([sseFrames(textFrame('bitti'), { choices: [], usage: usageObj })]);
  const provider = { id: 'p_cost', name: 'Sahte uç', baseUrl: `${mock.url}/v1`, kind: 'openai', auth: 'bearer', apiKey: 'sk-test', models: [{ id: 'm1', price }] };
  const { events, summary, done } = await run(provider, { model: 'm1', task: 'merhaba', workspace: wsDir, mode: 'plan' });

  const usageEv = events.find((e) => e.ev === 'usage');
  check('uçtan uca: usage olayı yayınlandı', !!usageEv && usageEv.payload.prompt_tokens === 1000);
  const costEv = events.filter((e) => e.ev === 'cost').pop();
  check('uçtan uca: cost olayı yayınlandı', !!costEv);
  check('uçtan uca: cost usd doğru', costEv && Math.abs(costEv.payload.usd - 0.00182) < 1e-9, JSON.stringify(costEv && costEv.payload));
  check('uçtan uca: cost token toplamı', costEv && costEv.payload.tokens.total === 1500 && costEv.payload.tokens.in === 800 && costEv.payload.tokens.cached === 200, JSON.stringify(costEv && costEv.payload.tokens));
  check('uçtan uca: fiyatlı işareti', costEv && costEv.payload.priced === true);
  check('uçtan uca: done.cost aynı kaynaktan', done.cost && Math.abs(done.cost.usd - 0.00182) < 1e-9 && done.cost.tokens.total === 1500);
  check('uçtan uca: koşu normal bitti', summary.reason === 'finished' && mock.seen.requests === 1, summary.reason + ' / istek ' + mock.seen.requests);
  mock.server.closeAllConnections?.(); mock.server.close();
}

// 2) bütçe: ilk tur bütçeyi aşar → İKİNCİ istek yapılmadan durur
{
  const mock = await startMock([
    sseFrames(toolFrame('list_dir', { path: '.' }), { choices: [], usage: usageObj }),
    sseFrames(textFrame('özet'), { choices: [], usage: usageObj }),
  ]);
  const provider = { id: 'p_budget', name: 'Sahte uç', baseUrl: `${mock.url}/v1`, kind: 'openai', auth: 'bearer', apiKey: 'sk-test', models: [{ id: 'm1', price }] };
  const { events, summary, done } = await run(provider, { model: 'm1', task: 'listele', workspace: wsDir, mode: 'plan', budget_usd: 0.0005 });

  check('bütçe: koşu budget sebebiyle durdu', summary.reason === 'budget', summary.reason);
  check('bütçe: ikinci modele turu YAPILMADI', mock.seen.requests === 1, 'istek ' + mock.seen.requests);
  const errEv = events.filter((e) => e.ev === 'error').pop();
  check('bütçe: yapısal hata olayı', errEv && errEv.payload.budget_stop === true && /bütçe/i.test(errEv.payload.message));
  check('bütçe: done.cost korunur', done.cost && Math.abs(done.cost.usd - 0.00182) < 1e-9);
  check('bütçe: araç çalıştı (tur tamamlandı)', events.some((e) => e.ev === 'tool_result' && e.payload.name === 'list_dir'));
  mock.server.closeAllConnections?.(); mock.server.close();
}

// 3) bütçe altında: koşu sürer, aşım yok
{
  const mock = await startMock([
    sseFrames(toolFrame('list_dir', { path: '.' }), { choices: [], usage: usageObj }),
    sseFrames(textFrame('özet'), { choices: [], usage: usageObj }),
  ]);
  const provider = { id: 'p_ok', name: 'Sahte uç', baseUrl: `${mock.url}/v1`, kind: 'openai', auth: 'bearer', apiKey: 'sk-test', models: [{ id: 'm1', price }] };
  const { summary, done } = await run(provider, { model: 'm1', task: 'listele', workspace: wsDir, mode: 'plan', budget_usd: 0.01 });
  check('bütçe altı: koşu tamamlandı', summary.reason === 'finished' && mock.seen.requests === 2, summary.reason + ' / istek ' + mock.seen.requests);
  check('bütçe altı: iki tur toplandı', done.cost && Math.abs(done.cost.usd - 0.00364) < 1e-9, String(done.cost && done.cost.usd));
  mock.server.closeAllConnections?.(); mock.server.close();
}

// 4) fiyatsız model: token sayılır, USD yok, bütçe kapısı sessizce açık
{
  const mock = await startMock([
    sseFrames(toolFrame('list_dir', { path: '.' }), { choices: [], usage: usageObj }),
    sseFrames(textFrame('özet'), { choices: [], usage: usageObj }),
  ]);
  const provider = { id: 'p_free', name: 'Sahte uç', baseUrl: `${mock.url}/v1`, kind: 'openai', auth: 'bearer', apiKey: 'sk-test', models: [{ id: 'm1' }] };
  const { summary, done } = await run(provider, { model: 'm1', task: 'listele', workspace: wsDir, mode: 'plan', budget_usd: 0.000001 });
  check('fiyatsız: koşu durdurulmadı', summary.reason === 'finished' && mock.seen.requests === 2, summary.reason + ' / istek ' + mock.seen.requests);
  check('fiyatsız: priced false, usd 0, token sayılır', done.cost && done.cost.priced === false && done.cost.usd === 0 && done.cost.tokens.total === 3000, JSON.stringify(done.cost));
  mock.server.closeAllConnections?.(); mock.server.close();
}

// ── kablolama (kaynak düzeyi; sessiz çürümeye karşı) ───────────────────────
{
  const app = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const agent = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  check('kablolama: renderer cost olayını işliyor', app.includes("case 'cost'") && app.includes('msg.meta.cost'));
  check('kablolama: koşu özeti maliyet çipi', app.includes('as-chip') && /m\.meta\.cost && m\.meta\.cost\.priced/.test(app));
  check('kablolama: gidişat görünümünde maliyet', app.includes("head.push('maliyet '"));
  check('kablolama: done.cost okunuyor', /j\.cost && typeof j\.cost === 'object'/.test(app));
  check('kablolama: bütçe kapısı döngü başında', agent.includes('budget_stop') && /runCost\.usd >= budgetUsd/.test(agent));
  check('kablolama: cost olayı emit ediliyor', /emit\('cost',/.test(agent));
  const html = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8');
  check('kablolama: bütçe ayarı Genel panelde', html.includes('id="inRunBudget"'));
  check('kablolama: bütçe config’e yazılıyor', app.includes('state.config.runBudgetUsd') && app.includes("$('#inRunBudget')"));
  check('kablolama: bütçe istek gövdesinde', /payload\.budget_usd = Number\(state\.config\.runBudgetUsd\)/.test(app));
}

// ── rapor ─────────────────────────────────────────────────────────────────
try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch { /* yoksay */ }
const failed = results.filter((r) => !r.pass);
console.log(`— koşu maliyeti kapısı — ${results.length - failed.length}/${results.length} geçti`);
for (const r of results) if (!r.pass) console.log('  FAIL ' + r.name + (r.extra ? ' — ' + r.extra : ''));
if (failed.length) { console.log(`\nFAIL ${failed.length} iddia düştü`); process.exit(1); }
console.log('\nPASS — maliyet muhasebesi ve bütçe kapısı yerinde');
// Kalan soket/timer tutamaçları yüzünden süreç asılı kalmasın: doğal çıkış
// olmazsa 250 ms sonra zorla çık (unref: doğal çıkışı ENGELLEMEZ).
setTimeout(() => process.exit(process.exitCode || 0), 250).unref();

