#!/usr/bin/env node
// Tur yazgısı denetimi (opencode Outcome eşi; sahte uçlu koşular +
// sınıflandırıcı birimleri; Electron'suz, ağsız).
//
// providers/agent.js: taşıma/429/5xx'de bekle-tekrarla (Retry + `retry`
// olayı), yarım akışta kaldığı yerden devam notu (Continue), bağlam
// taşmasında bir kez özetle-küçült (Compacted + `compaction` olayı),
// bağımsız araçların eşzamanlı koşusu (tavan 8, sonuç sırası korunur),
// değişim öncesi anlık görüntü (`done` karesinde files_changed), adım
// tavanında araçsız final turu (MAX_STEPS_PROMPT). Politika hataları
// (kapı/401/403/404/400) denenmez.
//
// Bağlantı kopma senaryoları (opencode step.ts/retry.ts/provider-error.ts
// eşi): bitiş işareti ([DONE]/finish_reason) gelmeden kapanan akış
// `incomplete-stream` sayılır — yarım metin geçmişe eklenip devam notuyla
// sürer (sessiz kesilme artık TAM yanıt sayılmaz); ani soket kopması
// sınıflandırılamayan sağlayıcı arızası olarak denenir; 429'un hesap/kota
// tavanı ile hız sınırı ayrılır (tavan denenmez); `x-should-retry` başlığı
// sınıflandırmayı ezer; `retry` olayı denemenin ANINI (`at`) taşır.
//
// Kullanım: node tools/agentloop-check.mjs
// Not: REMONA_AGENT_MAX_STEPS bu süreçte 2'ye sabitlenir (tavan senaryosu).
'use strict';

process.env.REMONA_AGENT_MAX_STEPS = '2';

// ── denetim izolasyonu: MCP katmanı KAPALI ───────────────────────────────
// Yukarıdaki açıklama: tohumlanmış MCP paketi (~600 araç) tahminî bağlamı
// tavanın üstüne çıkarıyor, küçültme ilk turda proaktif tetikleniyor ve bu
// kapının ölçtüğü taşma yolu hiç çalışmıyor. Kancalar kodda denetimler için
// belgeli (seedpack.js REMONA_SEED_DIR, mcp.js REMONA_MCP_HOME).
const EMPTY_SEED_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-no-seed-'));
process.env.REMONA_SEED_DIR = EMPTY_SEED_DIR;   // seed/seed-mcp.json yok
process.env.REMONA_MCP_HOME = '';                 // kullanıcı MCP katmanı yok


import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ── sınıflandırıcılar ──
{
  const err = (status, message, extra = {}) => Object.assign(new Error(message), { status }, extra);
  check('retryable: 503/429/5xx', A.isRetryableTurnError(err(503, 'Mock: HTTP 503')) && A.isRetryableTurnError(err(429, 'Mock: (429)')) && A.isRetryableTurnError(err(0, 'fetch failed')));
  check('retryable: zaman aşımı', A.isRetryableTurnError(err(0, 'model yanıtı zaman aşımı')) && A.isTimeoutTurnError(err(0, 'yanıt timeout')));
  check('retryable: boş akış', A.isRetryableTurnError(err(0, 'Mock: akış boş döndü')));
  check('dönülmez: 400/401/403/404', !A.isRetryableTurnError(err(400, 'Mock: HTTP 400 — kötü istek')) && !A.isRetryableTurnError(err(401, 'x')) && !A.isRetryableTurnError(err(403, 'x')) && !A.isRetryableTurnError(err(404, 'x')));
  check('dönülmez: kota kapısı', !A.isRetryableTurnError(err(429, 'kota', { plan_gate: { code: 'x' } })));
  check('dönülmez: iptal', !A.isRetryableTurnError(Object.assign(new Error('koşu durduruldu'), { name: 'AbortError' })));
  // ── sınıflandırma sırası (provider-error.ts isRetryable birebir) ──
  // `x-should-retry` başlığı sınıflandırmayı EZER: sağlayıcının sözü koddan önce.
  check('sınıflandırma: x-should-retry=true 400\'ı bile denenebilir yapar',
    A.isRetryableTurnError(err(400, 'kötü istek', { shouldRetry: true })));
  check('sınıflandırma: x-should-retry=false 503\'ü bile durdurur',
    !A.isRetryableTurnError(err(503, 'geçici arıza', { shouldRetry: false })));
  // Kota/hesap tavanı (QuotaExceeded) DENENMEZ: 402 her zaman, 429 yalnız
  // gövdesi tavan işareti taşıyorsa. Düz 429 hız sınırıdır, denenir.
  check('sınıflandırma: 402 hesap tavanı denenmez',
    !A.isRetryableTurnError(err(402, 'kredi bitti')) && A.isQuotaTurnError(err(402, 'kredi bitti')));
  check('sınıflandırma: 429 + kota işareti denenmez (hız sınırı değil)',
    !A.isRetryableTurnError(err(429, 'Mock: (429) — insufficient_quota: You exceeded your current quota'))
    && A.isQuotaTurnError(err(429, 'usage limit reached')));
  check('sınıflandırma: düz 429 (hız sınırı) DENENİR',
    A.isRetryableTurnError(err(429, 'Mock: kota veya hız sınırı (429) — rate limit exceeded, slow down')));
  // Tanınmayan sağlayıcı arızası denenir (UnknownProvider). İşaret yalnız
  // sağlayıcı/taşıma katmanından çıkan hatalara konur — yerel kod hataları
  // (şablon/seçim/çalışma alanı) boşuna on deneme harcamaz.
  check('sınıflandırma: tanınmayan SAĞLAYICI arızası denenir',
    A.isRetryableTurnError(err(0, 'tuhaf bir arıza', { provider_failure: true })));
  check('sınıflandırma: işaretsiz tanınmayan hata (yerel) DENENMEZ',
    !A.isRetryableTurnError(err(0, 'çalışma alanı seçilmedi')));
  check('sınıflandırma: yarım akış (incomplete-stream) denenir',
    A.isRetryableTurnError(err(0, 'Mock: akış bitiş işareti gelmeden kesildi (incomplete-stream)')));
  check('taşma: bağlam metni', A.isOverflowTurnError(err(400, 'Mock: HTTP 400 — maximum context length exceeded')) && A.isOverflowTurnError(err(413, 'büyük')));
  check('taşma değil: istemci gövde tavanı', !A.isOverflowTurnError(err(413, 'istek gövdesi çok büyük')));
  check('taşma değil: düz 400', !A.isOverflowTurnError(err(400, 'Mock: HTTP 400 — kötü istek')));
  const d1 = A.retryDelayMs(1, 0);
  const d3 = A.retryDelayMs(3, 0);
  const d9 = A.retryDelayMs(9, 0);
  // Taban/tavan KISA (kullanıcı geri bildirimi 20.10.2026): 700 ms → 3,5 sn.
  check('bekleme: üssel büyüme + tavan', d1 >= 500 && d1 <= 950 && d3 > d1 && d9 <= 3500 + 1, `${d1}/${d3}/${d9}`);
  // Tavan JİTTER SONRASI da geçerli olmalı. Tek örnek yetersiz: hata
  // yalnız jitter yüksek çıktığında görünür (ölçüldü: ×1.25 ile 12.5 sn).
  const samples = Array.from({ length: 400 }, () => A.retryDelayMs(9, 0));
  check('bekleme: tavan 400 örnekte de aşılmıyor', Math.max(...samples) <= 3500, `en büyük=${Math.max(...samples)}`);
  const samples3 = Array.from({ length: 200 }, () => A.retryDelayMs(3, 0));
  check('bekleme: 3. denemede alt sınır da korunuyor', Math.min(...samples3) >= 2000, `en küçük=${Math.min(...samples3)}`);
  check('bekleme: hiçbir örnek tavanı aşmıyor',
    samples.concat(samples3).every((v) => v <= 3500 && v >= 500),
    `min=${Math.min(...samples.concat(samples3))} max=${Math.max(...samples.concat(samples3))}`);
  check('bekleme: Retry-After saygısı (60 sn tavan)', A.retryDelayMs(1, 30000) >= 30000 && A.retryDelayMs(1, 30 * 60000) <= 60 * 1000 + 1);
  check('bekleme: hep sonlu/pozitif', [1, 2, 5, 10].every((a) => Number.isFinite(A.retryDelayMs(a, 0)) && A.retryDelayMs(a, 0) >= 0));
  check('bekleme: çok büyük deneme sayısı taşmaz', A.retryDelayMs(64, 0) <= 3500 && Number.isFinite(A.retryDelayMs(1000, 0)));
  check('sabitler: kısa bekleme tabanı/tavanı', A.RETRY_BASE_MS === 700 && A.RETRY_CAP_MS === 3500);

  // ── düşünme yankısı (DeepSeek tool_calls 400'ü) ──
  // Ölçüm: DeepSeek düşünme modu, `tool_calls` taşıyan asistan mesajında
  // `reasoning_content` alanını geri ister; alan yoksa 400 döner. Onarım
  // istemcide: eksik alan boş dizeyle tamamlanıp tur yeniden gönderilir.
  check('yankı: 400 metni tanınır',
    A.isReasoningEchoTurnError(err(400, 'OpenCode Zen (ücretsiz) 2: HTTP 400 — [invalid_request_error] The `reasoning_content` in the thinking mode must be passed back to the API.'))
    && A.isReasoningEchoTurnError(err(400, 'thinking is enabled but reasoning_content is missing in assistant tool call message'))
    && !A.isReasoningEchoTurnError(err(400, 'Mock: HTTP 400 — kötü istek'))
    && !A.isReasoningEchoTurnError(err(429, 'reasoning_content yok')));
  const hist = [
    { role: 'user', content: 'görev' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', name: 'read_file', arguments: '{}' }] },
    { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: 'x' },
  ];
  check('yankı: onarım eksik alanı boş dizeyle tamamlar',
    A.repairReasoningEcho(hist) === 1 && hist[1].reasoning_content === '');
  check('yankı: dolu alan onarılmaz (sonsuz döngü yok)', A.repairReasoningEcho(hist) === 0);
  check('yankı: araçsız mesajlara dokunulmaz',
    A.repairReasoningEcho([{ role: 'assistant', content: 'düz metin' }]) === 0);
  check('yankı modu: provider.reasoningEcho açıkça yönlendirir',
    A.reasoningEchoMode({ reasoningEcho: 'always' }, 'remona-reason') === 'always'
    && A.reasoningEchoMode({ reasoningEcho: 'seen' }, 'remona-pro') === 'seen'
    && A.reasoningEchoMode({ api: 'custom' }, 'remona-fast') === '');
  check('sabitler: MAX_STEPS_PROMPT araçsız final ister', /Respond with text ONLY/.test(A.MAX_STEPS_PROMPT) && /Do NOT make any tool calls/.test(A.MAX_STEPS_PROMPT));
  check('sabitler: devam notu', /Continue from where you left off/.test(A.CONTINUE_AFTER_INCOMPLETE_STREAM));
  const par = await A.runParallel([async () => 1, async () => { throw new Error('x'); }, async () => 3], 2);
  check('runParallel: sıra korunur, düşen gömülür', par[0] === 1 && par[2] === 3 && par[1] && par[1].isError === true);
  const ser = A.serializeMessagesForSummary([
    { role: 'user', content: 'görev' },
    { role: 'assistant', content: 'bakıyorum', tool_calls: [{ function: { name: 'glob', arguments: '{}' } }] },
    { role: 'tool', name: 'glob', content: 'a.js' },
  ]);
  check('özet girdisi: roller + çağrı + sonuç', ser.includes('user: görev') && ser.includes('call: glob') && ser.includes('result(glob): a.js'), ser.slice(0, 120));
}

// ── sahte uçlu koşular ──
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const toolFrame = (id, name, args, index = 0) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });

// Script girdisi: {frame} (SSE turu), {status, message} (HTTP hatası),
// {headers} (yanıt başlıkları), {noTerminal} (bitiş işareti OLMADAN düzgün
// kapanış — sessiz kesilme) ya da {drop} (soket yarıda düşer — ani kopma).
async function runScript({ workspace, mode = 'full', script, task = 'işi yap', history = null, ctx = 128000, images = null, mset = null, todos = null, model = 'mock-model', reasoningEcho = '' }) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş */ }
      requests.push({ url: req.url, body: parsed });
      const step = script[Math.min(n, script.length - 1)];
      n++;
      if (step.status) {
        res.writeHead(step.status, { 'Content-Type': 'application/json', ...(step.headers || {}) });
        res.end(JSON.stringify({ error: { message: step.message || ('hata ' + step.status) } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', ...(step.headers || {}) });
      if (step.drop) {
        // Ani kopma: parça yazılır, KISA bir boşaltma penceresinden sonra soket
        // düşer — istemci taşıma hatası görür ama akan parça eline geçmiş olur
        // (gerçek kopmada da parçalar gelir, sonra bağlantı düşer).
        if (step.frame) res.write(sse(step.frame));
        setTimeout(() => { try { res.socket.destroy(); } catch { /* zaten kapandı */ } }, 80);
        return;
      }
      if (step.noTerminal) {
        // Sessiz kesilme (opencode `unknownFinish`): parça gelir, akış DÜZGÜN
        // kapanır ama ne finish_reason ne [DONE] vardır — yarım yanıt.
        if (step.frame) res.write(sse(step.frame));
        res.end();
        return;
      }
      res.write(sse(step.frame));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  const logs = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, ...(reasoningEcho ? { reasoningEcho } : {}), models: [{ id: model, ctx, ...(mset ? { mset } : {}) }] },
    request: {
      model, task, workspace, mode, run_id: 'loop',
      ...(history ? { history } : {}),
      ...(images ? { images } : {}),
      ...(todos ? { todos } : {}),
    },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: (m) => logs.push(String(m)),
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await new Promise((r) => setTimeout(r, 50));
  return { summary, requests, events, logs };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-agentloop-'));
fs.writeFileSync(path.join(tmp, 'a.txt'), 'A-içerik\n', 'utf8');
fs.writeFileSync(path.join(tmp, 'b.txt'), 'B-içerik\n', 'utf8');
fs.writeFileSync(path.join(tmp, 'c.txt'), 'C-içerik\n', 'utf8');

const evs = (run, name) => run.events.filter(([ev]) => ev === name).map(([, p]) => p);

// 1) Retry: iki 503, sonra araçlı tur, sonra metin.
{
  // REMONA_AGENT_MAX_STEPS=2: 2 tur hakkı var (araçlı tur + final metin).
  const run = await runScript({
    workspace: tmp,
    script: [
      { status: 503, message: 'geçici arıza' },
      { status: 503, message: 'geçici arıza' },
      { frame: { ...toolFrame('call_1', 'read_file', { path: 'a.txt' }), }, finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  const retries = evs(run, 'retry');
  check('retry: iki düşüş iki `retry` olayı', retries.length === 2 && retries[0].attempt === 1 && retries[1].attempt === 2, JSON.stringify(retries));
  check('retry: denemeler sayıldı (3 istek + final)', run.requests.length === 4, String(run.requests.length));
  check('retry: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// 2) Dönülmez hata: 400 tek istekte düşer.
{
  const run = await runScript({
    workspace: tmp,
    script: [{ status: 400, message: 'kötü istek' }],
  });
  check('400: retry yok, tek istek', evs(run, 'retry').length === 0 && run.requests.length === 1);
  check('400: koşu error', run.summary.reason === 'error', JSON.stringify(run.summary));
}

// 2b) Düşünme yankısı (DeepSeek): `tool_calls` taşıyan asistan turu sonraki
// istekte `reasoning_content` alanını taşımak zorundadır. Akış reasoning
// vermese de alan BOŞ dizeyle gider — asıl şikâyet (Zen ücretsiz hat 400'ü:
// "The reasoning_content in the thinking mode must be passed back") buydu.
{
  const run = await runScript({
    workspace: tmp,
    model: 'remona-reason',
    reasoningEcho: 'always',
    script: [
      { frame: toolFrame('call_1', 'read_file', { path: 'a.txt' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  const msgs = (run.requests[1] && run.requests[1].body && Array.isArray(run.requests[1].body.messages))
    ? run.requests[1].body.messages : [];
  const toolTurn = msgs.find((m) => m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
  check('yankı e2e: araç turu ikinci istekte', !!toolTurn, JSON.stringify(msgs.map((m) => m && m.role)));
  check('yankı e2e: reasoning_content geri gönderildi (boş dize de geçerli)',
    !!toolTurn && typeof toolTurn.reasoning_content === 'string', JSON.stringify(toolTurn && toolTurn.reasoning_content));
  check('yankı e2e: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// 2c) Yankı onarımı: sunucu eksik nanesiniyle 400 dönerse gövde onarılır ve
// tur KISA bir beklemeden sonra yinelenir (aynı 400 on kez tekrarlanmaz,
// kullanıcı "yeniden bağlanılıyor" satırını görür).
{
  const run = await runScript({
    workspace: tmp,
    script: [
      { frame: toolFrame('call_1', 'read_file', { path: 'a.txt' }), finish: 'tool_calls' },
      { status: 400, message: 'The `reasoning_content` in the thinking mode must be passed back to the API.' },
      { frame: textFrame('bitti') },
    ],
  });
  const retries = evs(run, 'retry');
  check('yankı onarımı: tek `retry` olayı (kısa bekleme)', retries.length === 1 && retries[0].delay_ms === 250, JSON.stringify(retries));
  check('yankı onarımı: onarılan istek gönderildi (3 istek)', run.requests.length === 3, String(run.requests.length));
  check('yankı onarımı: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// 3) Paralel: tek turda 3 bağımsız okuma.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      {
        frame: {
          choices: [{
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, id: 'p1', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } },
                { index: 1, id: 'p2', function: { name: 'read_file', arguments: JSON.stringify({ path: 'b.txt' }) } },
                { index: 2, id: 'p3', function: { name: 'read_file', arguments: JSON.stringify({ path: 'c.txt' }) } },
              ],
            },
          }],
        },
        finish: 'tool_calls',
      },
      { frame: textFrame('üçü de okundu') },
    ],
  });
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('paralel: üç sonuç sırayla döndü',
    toolMsgs.length === 3 && /A-içerik/.test(toolMsgs[0].content) && /B-içerik/.test(toolMsgs[1].content) && /C-içerik/.test(toolMsgs[2].content),
    JSON.stringify(toolMsgs.map((m) => String(m.content).slice(0, 20))));
  check('paralel: iki uç isteği (tur + final)', run.requests.length === 2, String(run.requests.length));
  check('paralel: finished', run.summary.reason === 'finished');
  // Resmî `batch` olayı: tek turdaki üç çağrı TEK özetle kapanır.
  const batches = evs(run, 'tool_batch');
  check('batch: tek turda üç çağrı tek batch',
    batches.length === 1
    && batches[0].kind === 'batch'
    && JSON.stringify(batches[0].toolCallIds) === JSON.stringify(['p1', 'p2', 'p3'])
    && batches[0].successCount === 3
    && batches[0].errorCount === 0,
    JSON.stringify(batches));
}

// 3b) Batch sayaçları: bir başarılı + bir hatalı çağrı aynı özette.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      {
        frame: {
          choices: [{
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, id: 'b1', function: { name: 'read_file', arguments: JSON.stringify({ path: 'a.txt' }) } },
                { index: 1, id: 'b2', function: { name: 'read_file', arguments: JSON.stringify({ path: 'yok-boyle-dosya.txt' }) } },
              ],
            },
          }],
        },
        finish: 'tool_calls',
      },
      { frame: textFrame('tamam') },
    ],
  });
  const batches = evs(run, 'tool_batch');
  check('batch: hata sayacı hatalı sonucu sayıyor',
    batches.length === 1
    && batches[0].successCount === 1
    && batches[0].errorCount === 1
    && JSON.stringify(batches[0].toolCallIds) === JSON.stringify(['b1', 'b2']),
    JSON.stringify(batches));
}

// 4) Adım tavanı: hep araç çağıran model, araçsız final turuyla biter.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      { frame: toolFrame('t1', 'read_file', { path: 'a.txt' }), finish: 'tool_calls' },
      { frame: toolFrame('t2', 'read_file', { path: 'b.txt' }), finish: 'tool_calls' },
      { frame: textFrame('tavan özeti: A ve B okundu') },
    ],
  });
  const finalReq = run.requests[run.requests.length - 1]?.body;
  check('tavan: final turda gerçek araç yok', !finalReq?.tools?.length, JSON.stringify({ tools: finalReq?.tools?.length }));
  check('tavan: MAX_STEPS_PROMPT eklendi',
    (finalReq?.messages || []).some((m) => m.role === 'assistant' && String(m.content || '').includes('MAXIMUM STEPS REACHED')));
  check('tavan: max_steps + model metni', run.summary.reason === 'max_steps', JSON.stringify(run.summary));
}

// 5) Anlık görüntü: yazılan dosya done karesinde.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      { frame: toolFrame('w1', 'write_file', { path: 'yeni.txt', content: 'selam' }), finish: 'tool_calls' },
      { frame: textFrame('yazıldı') },
    ],
  });
  const done = evs(run, 'done')[0] || {};
  check('snapshot: files_changed yeni dosyayı taşır',
    Array.isArray(done.files_changed) && done.files_changed.some((f) => String(f).replace(/\\/g, '/').endsWith('yeni.txt')),
    JSON.stringify(done.files_changed));
  check('snapshot: dosya gerçekten yazıldı', fs.readFileSync(path.join(tmp, 'yeni.txt'), 'utf8') === 'selam');
}

// Geçmiş üreten yardımcı: küçültme için gerçek bir takas sırası.
const longHistory = (turns, size = 4000) => {
  const out = [];
  for (let i = 0; i < turns; i++) {
    out.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `${i}. tur — ` + 'x'.repeat(size) });
  }
  return out;
};

// Yapısal özet: şablonun `##` başlıklarından birini içermeli (doğrulama).
const GOOD_SUMMARY = [
  '## Objective',
  '- a.txt dosyasını oku ve özetle',
  '## Requirements',
  '- (none)',
  '## Decisions',
  '- (none)',
  '## Work State',
  '### Completed',
  '- (none)',
  '### Active',
  '- dosya okunuyor',
  '### Blocked',
  '- (none)',
  '## Next Move',
  '1. dosyayı oku',
  '## Relevant Files',
  '- `a.txt`: okunacak',
  '## Important Context',
  '- (none)',
].join('\n');

// 6) Taşma → yapısal özetle küçült → devam (overflow recovery, tur başına 1).
{
  const run = await runScript({
    workspace: tmp,
    history: longHistory(30, 3000),
    script: [
      { status: 400, message: 'maximum context length exceeded' },
      // özet turu (araçsız) buraya düşer; mock yapısal özet döndürür:
      { frame: textFrame(GOOD_SUMMARY) },
      { frame: textFrame('sonuç: A-içerik') },
    ],
    task: 'a.txt dosyasını oku ve söyle',
  });
  // İstekler: [orijinal, özet, final]. Özet isteği ŞABLON yönergesi taşır,
  // gerçek araç taşımaz.
  const summaryReq = run.requests[1]?.body;
  const summaryText = JSON.stringify(summaryReq?.messages || '');
  check('compaction: özet turu şablon yönergesiyle gitti, araçsız',
    /conversation above into a structured summary/.test(summaryText) && !summaryReq?.tools?.length, summaryText.slice(0, 160));
  check('compaction: 8 bölümlü şablon istemde',
    /## Objective/.test(summaryText) && /## Relevant Files/.test(summaryText) && /## Next Move/.test(summaryText));
  check('compaction: `compaction` olayı yayınlandı', evs(run, 'compaction').length === 1);
  check('compaction: olay overflow gerekçesini taşır',
    evs(run, 'compaction')[0]?.reason === 'overflow', JSON.stringify(evs(run, 'compaction')[0]));
  check('compaction: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
  // Yeniden kurulan geçmiş: görev + checkpoint + son pencere.
  const rebuilt = JSON.stringify(run.requests[2]?.body?.messages || '');
  check('compaction: checkpoint sarmalı kuruldu', /<conversation-checkpoint>/.test(rebuilt) && /## Objective/.test(rebuilt));
  check('compaction: geçmiş küçüldü',
    JSON.stringify(run.requests[0]?.body?.messages || '').length > rebuilt.length);
}

// 7) Proaktif küçültme: taşma YOK, tavan aşılınca tur başında küçülür.
{
  const run = await runScript({
    workspace: tmp,
    // ctx 32000 → tavan 16000; geçmiş ~30k token → tavan aşılır.
    ctx: 32000,
    history: longHistory(40, 3000),
    script: [
      { frame: textFrame(GOOD_SUMMARY) },
      { frame: textFrame('proaktif sonrası devam') },
    ],
    task: 'devam et',
  });
  check('compaction: proaktif — ilk istek zaten küçülmüş',
    /<conversation-checkpoint>/.test(JSON.stringify(run.requests[1]?.body?.messages || '')),
    JSON.stringify(run.requests[1]?.body?.messages || '').slice(0, 120));
  check('compaction: proaktif gerekçesi `auto`',
    evs(run, 'compaction')[0]?.reason === 'auto', JSON.stringify(evs(run, 'compaction')[0]));
  check('compaction: proaktif koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// 8) İkinci küçültme "update" istemi kullanır (önceki özet tazelenir).
{
  fs.writeFileSync(path.join(tmp, 'big.txt'), 'k'.repeat(200000), 'utf8');
  const run = await runScript({
    workspace: tmp,
    history: longHistory(30, 3000),
    script: [
      { status: 400, message: 'maximum context length exceeded' },        // step1 tur1
      { frame: textFrame(GOOD_SUMMARY) },                                 // küçültme 1
      { frame: toolFrame('c1', 'read_file', { path: 'big.txt' }), finish: 'tool_calls' },
      { status: 400, message: 'maximum context length exceeded' },        // step2 tur1
      { frame: textFrame(GOOD_SUMMARY) },                                 // küçültme 2
      { frame: textFrame('bitti') },                                      // step2 final
    ],
    task: 'big.txt dosyasını oku',
  });
  const first = JSON.stringify(run.requests[1]?.body?.messages || '');
  const second = JSON.stringify(run.requests[4]?.body?.messages || '');
  check('compaction: ilk küçültme "new" istemi',
    /summarize the conversation above into a structured summary/.test(first), first.slice(0, 120));
  check('compaction: ikinci küçültme "update" istemi (önceki özet tazelenir)',
    /consolidated summary/.test(second) && /Newer history always takes precedence/.test(second), second.slice(0, 120));
  check('compaction: iki küçültme olayı', evs(run, 'compaction').length === 2, String(evs(run, 'compaction').length));
  check('compaction: ikinci küçültmede eski özet de girdi',
    /## Objective/.test(second) && /The following is a summary/.test(second) === false, second.slice(0, 160));
  check('compaction: iki küçültme sonrası finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// ── görsel yolu (kullanıcı eki): coder + sohbet ────────────────────────────
// Kullanıcı bir görsel iliştirdiğinde (coder'da /v1/agent/run gövdesindeki
// `images`, sohbette içerik parçaları) görsel modele ULAŞMALI ve içerik
// `String()` ile bozulmamalı. Eskiden bu yol "[object Object],[object Object]"
// üretiyordu: dizi içerik dizgeye zorlanıyor, kullanıcının metni ve görseli
// birlikte kayboluyordu.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

// 9) Coder: görsel görev turunun İÇİNDE, metin + image_url parçaları olarak.
{
  const run = await runScript({
    workspace: tmp,
    task: 'bu görselde ne var?',
    images: [PNG],
    script: [{ frame: textFrame('kırmızı bir dikdörtgen var') }],
  });
  const msgs = run.requests[0]?.body?.messages || [];
  const user = msgs.find((m) => m.role === 'user');
  const parts = Array.isArray(user && user.content) ? user.content : [];
  check('görsel(coder): görev turu metin + image_url parçaları',
    parts.length === 2 && parts[0].type === 'text' && /bu görselde ne var/.test(parts[0].text)
      && parts[1].type === 'image_url' && parts[1].image_url.url === PNG,
    JSON.stringify(parts).slice(0, 160));
  check('görsel(coder): içerik String() ile bozulmadı',
    !JSON.stringify(msgs).includes('[object Object]'));
}

// 10) Coder, görmeyen model: base64 taşınmaz, modele adı not düşülür.
{
  const run = await runScript({
    workspace: tmp,
    task: 'şu görsele bak',
    images: [PNG],
    mset: { inputs: { image: false } },
    script: [{ frame: textFrame('görseli alamıyorum') }],
  });
  const msgs = run.requests[0]?.body?.messages || [];
  const user = msgs.find((m) => m.role === 'user');
  check('görsel(coder): görmeyen modele base64 gitmez, not düşülür',
    typeof user.content === 'string' && /görseller modele iletilemedi/.test(user.content) && !user.content.includes('base64'),
    String(user.content).slice(0, 180));
}

// 11) Coder geçmişi: dizi içerik korunur (String() onu bozardı).
{
  const run = await runScript({
    workspace: tmp,
    history: [
      { role: 'user', content: [{ type: 'text', text: 'önceki görsel' }, { type: 'image_url', image_url: { url: PNG } }] },
      { role: 'assistant', content: 'gördüm' },
    ],
    task: 'devam et',
    script: [{ frame: textFrame('devam ediyorum') }],
  });
  const msgs = run.requests[0]?.body?.messages || [];
  const hist = msgs.find((m) => m.role === 'user' && Array.isArray(m.content));
  check('görsel(coder geçmiş): dizi içerik korunur (görsel düşmez)',
    !!hist && hist.content.some((p) => p.type === 'image_url' && p.image_url.url === PNG),
    JSON.stringify(msgs.map((m) => m.role)));
  check('görsel(coder geçmiş): [object Object] yok', !JSON.stringify(msgs).includes('[object Object]'));
  const taskMsg = msgs.filter((m) => m.role === 'user').pop();
  check('görsel(coder geçmiş): görev metni ayrı turda düz metin',
    typeof taskMsg.content === 'string' && taskMsg.content === 'devam et', JSON.stringify(taskMsg));
}

// 12) Dizi içerik yardımcıları (tek kaynak: metin indirgeme + koruyan ekleme).
{
  const arr = [{ type: 'text', text: 'selam' }, { type: 'image_url', image_url: { url: PNG } }];
  check('contentTextOf: dizi → yazılan metin', A.contentTextOf(arr) === 'selam');
  const appended = A.appendContentText(arr, '\n\nNOT');
  check('appendContentText: dizi korunur, not son metin parçasına eklenir',
    Array.isArray(appended) && appended.length === 2 && appended[0].text === 'selam\n\nNOT'
      && appended[1].image_url.url === PNG && arr[0].text === 'selam',
    JSON.stringify(appended).slice(0, 160));
  check('appendContentText: düz metin davranışı korunur', A.appendContentText('a', 'b') === 'ab');
  const onlyImage = A.appendContentText([{ type: 'image_url', image_url: { url: PNG } }], 'x');
  check('appendContentText: yalnız görselli turda yeni metin parçası açılır',
    Array.isArray(onlyImage) && onlyImage.length === 2 && onlyImage[1].type === 'text' && onlyImage[1].text === 'x',
    JSON.stringify(onlyImage));
  check('appendContentText: boş/eksik girdiye dayanıklı',
    A.appendContentText(undefined, 'x') === 'x' && A.appendContentText('a', '') === 'a');
}

// 13) Sohbet arama döngüsü: görselli kullanıcı turu bozulmadan uca gider.
{
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş */ }
      requests.push(parsed);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(textFrame('mavi bir kare görüyorum')));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  await A.runLocalChatSearch({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx: 128000 }] },
    request: {
      model: 'mock-model',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'bu görselde ne var' }, { type: 'image_url', image_url: { url: PNG } }] }],
      search: {},
    },
    signal: null,
    emit: () => {},
    log: () => {},
    resolveAuth: async () => ({}),
  });
  await new Promise((r) => server.close(r));
  const msgs = requests[0]?.messages || [];
  const user = msgs.find((m) => m.role === 'user');
  check('görsel(sohbet): arama döngüsü görselli içeriği korur',
    Array.isArray(user && user.content) && user.content.some((p) => p.type === 'image_url' && p.image_url.url === PNG),
    JSON.stringify(user).slice(0, 200));
  check('görsel(sohbet): arama notu eklendi, görsel düşmedi',
    Array.isArray(user && user.content) && /Uygulama araması açık/.test(JSON.stringify(user.content))
      && !JSON.stringify(msgs).includes('[object Object]'),
    JSON.stringify(user).slice(0, 200));
  check('görsel(sohbet): kullanıcının yazdığı metin kaybolmadı',
    Array.isArray(user && user.content) && /bu görselde ne var/.test(String(user.content[0].text)),
    JSON.stringify(user && user.content && user.content[0]).slice(0, 160));
}

// 13b) Sohbet arama döngüsü: DeepSeek araç turu ikinci istekte
// `reasoning_content` taşır. Sohbet yolu bu alanı HİÇ yazmıyordu — Zen
// ücretsiz hatta ikinci turda 400'e düşen yol buydu.
{
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş */ }
      requests.push(parsed);
      const first = n++ === 0;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(first ? toolFrame('c1', 'bilinmeyen_arac', {}) : textFrame('bitti')));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: first ? 'tool_calls' : 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  await A.runLocalChatSearch({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', reasoningEcho: 'always', baseUrl: base, models: [{ id: 'remona-reason', ctx: 128000 }] },
    request: { model: 'remona-reason', messages: [{ role: 'user', content: 'ara' }], search: {} },
    signal: null,
    emit: () => {},
    log: () => {},
    resolveAuth: async () => ({}),
  });
  await new Promise((r) => server.close(r));
  const msgs = (requests[1] && Array.isArray(requests[1].messages)) ? requests[1].messages : [];
  const a = msgs.find((m) => m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
  check('yankı(sohbet): araç turu ikinci istekte', !!a, JSON.stringify(msgs.map((m) => m && m.role)));
  check('yankı(sohbet): reasoning_content alanı gönderildi',
    !!a && typeof a.reasoning_content === 'string', JSON.stringify(a && a.reasoning_content));
}

// 13c) Sohbet arama döngüsü 400 "reasoning_content must be passed back"
// alırsa: gövde ONARILIR (eksik alan boş dize) ve tur KISA beklemeden sonra
// yeniden gönderilir. Kullanıcı şikâyeti (20 Ekim 2026): sohbet yolunda hiç
// yeniden bağlanma yoktu — 400 doğrudan kullanıcıya düşüyordu.
{
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş */ }
      requests.push(parsed);
      if (n++ === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: {
            message: 'Upstream request failed: [invalid_request_error] The `reasoning_content` in the thinking mode must be passed back to the API.',
            type: 'invalid_request_error',
          },
        }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(textFrame('onarıldı')));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  // Onarım KAPALIYKEN bu çağrı 400 ile fırlatır. Fırlatma yutulmazsa
  // süreç çöker ve kapının sonraki iddiaları hiç yazılmaz; bu yüzden
  // fırlatma açıkça yakalanır ve bir İDDİAYA çevrilir.
  let summary = null;
  let thrown = null;
  try {
    summary = await A.runLocalChatSearch({
      provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-think', ctx: 128000 }] },
      request: {
        model: 'mock-think',
        messages: [
          { role: 'user', content: 'yaz' },
          { role: 'assistant', content: '', tool_calls: [{ id: 'c9', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'c9', content: 'sonuç' },
          { role: 'user', content: 'devam' },
        ],
        search: {},
      },
      signal: null,
      emit: (ev, p) => events.push({ ev, p }),
      log: () => {},
      resolveAuth: async () => ({}),
    });
  } catch (e) {
    thrown = e;
  }
  await new Promise((r) => server.close(r));
  const retries = events.filter((x) => x.ev === 'retry');
  check('sohbet onarımı: tur fırlatmadı (hata kullanıcıya düşmez)',
    !thrown, String(thrown && thrown.message).slice(0, 160));
  check('sohbet onarımı: 400 sonrası istek yenilendi', requests.length === 2, 'istek: ' + requests.length);
  const a1 = ((requests[1] && requests[1].messages) || [])
    .find((m) => m && m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length);
  check('sohbet onarımı: ikinci istekte reasoning_content var (boş dize)',
    !!a1 && typeof a1.reasoning_content === 'string', JSON.stringify(a1 && a1.reasoning_content));
  check('sohbet onarımı: tek `retry` olayı ve 250 ms bekleme',
    retries.length === 1 && retries[0].p && retries[0].p.delay_ms === 250,
    JSON.stringify(retries));
  check('sohbet onarımı: koşu finished', summary && summary.reason === 'finished', JSON.stringify(summary));
}

// ── bağlam taşması kurtarma (Zen ücretsiz hat: "more tokens than this
// model's maximum context length allows") ───────────────────────────────────
//
// Şikâyet (20 Ekim 2026): uzun sohbette 400 geldiğinde koşu ÖLÜYORDU ve
// hiçbir yeniden deneme yapılmıyordu. İki boşluk kapatıldı:
//   · özet isteğinin KENDİSİ de taşıyordu (küçültme zaten geçmiş pencereyi
//     aştığı için başlar) → girdi bütçesi yarıya indirilerek yeniden denenir,
//   · özet hiç yapılamıyorsa geçmiş SEYRELTİLİR (eski turların içeriği
//     boşaltılır, rol sırası ve takas eşleşmesi korunur) ve tur yeniden gider.

// 13d) Özet isteği de taşarsa: bütçe yarıya iner, ikinci özet isteği geçer.
{
  const run = await runScript({
    workspace: tmp,
    history: longHistory(30, 3000),
    script: [
      { status: 400, message: 'maximum context length exceeded' },   // asıl tur
      { status: 400, message: 'maximum context length exceeded' },   // özet turu 1
      { frame: textFrame(GOOD_SUMMARY) },                            // özet turu 2
      { frame: textFrame('küçültmeden sonra devam') },                // asıl tur (yeniden)
    ],
    task: 'a.txt dosyasını oku ve söyle',
  });
  const ladder = run.logs.filter((l) => /özet isteği de taştı/.test(l));
  check('taşma: özet isteği taşınca girdi bütçesi düşürülüp YENİDEN denendi',
    ladder.length >= 1, ladder.join(' | '));
  check('taşma: küçültme tamamlandı (compaction olayı, gerekçe overflow)',
    evs(run, 'compaction').length === 1 && evs(run, 'compaction')[0]?.reason === 'overflow',
    JSON.stringify(evs(run, 'compaction')));
  check('taşma: koşu ham 400 ile ölmedi', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// 13e) Özet hiç yapılamıyorsa: geçmiş seyreltilir ve tur yeniden gönderilir.
{
  const OVER = { status: 400, message: 'maximum context length exceeded' };
  const run = await runScript({
    workspace: tmp,
    history: longHistory(30, 3000),
    script: [OVER, OVER, OVER, OVER, { frame: textFrame('seyreltme sonrası cevap') }],
    task: 'a.txt dosyasını oku ve söyle',
  });
  const shrunk = evs(run, 'compaction').filter((p) => p && p.reason === 'overflow-shrink');
  check('taşma: özet yapılamayınca geçmiş seyreltildi', shrunk.length === 1, JSON.stringify(evs(run, 'compaction')));
  check('taşma: seyreltme olayı kaç mesajın boşaltıldığını taşır',
    shrunk.length === 1 && Number(shrunk[0].elided) > 0 && Number(shrunk[0].saved_tokens) > 0,
    JSON.stringify(shrunk[0]));
  const last = JSON.stringify(run.requests[run.requests.length - 1]?.body?.messages || '');
  check('taşma: seyreltilen mesajlar yer tutucuyla gitti',
    /message elided for context overflow recovery/.test(last), last.slice(0, 180));
  check('taşma: seyreltme sonrası koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// 13f) Kurtarma yetmezse: kullanıcı EYLEMLİ hata metni görür (ham sağlayıcı
// metni "ne yapayım" sorusunu yanıtlamıyordu).
{
  const OVER = { status: 400, message: 'maximum context length exceeded' };
  const run = await runScript({
    workspace: tmp,
    task: 'şunu özetle: ' + 'y'.repeat(200000),
    script: [OVER, OVER, OVER, OVER],
  });
  const errs = evs(run, 'error').map((p) => String((p && p.message) || ''));
  check('taşma: kurtarma yetmezse koşu error', run.summary.reason === 'error', JSON.stringify(run.summary));
  check('taşma: hata metni eylem önerir (yeni sohbet / kısalt)',
    errs.some((m) => /bağlam penceresi doldu/.test(m) && /Yeni bir sohbet/.test(m)),
    JSON.stringify(errs).slice(0, 220));
}

// 13g) Sohbet arama yolu da taşmada yenilenir (bu yol özet turu açmaz:
// geçmiş seyreltilir). Asıl şikâyet: "reconnect denenmiyor".
{
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş */ }
      requests.push(parsed);
      if (n++ === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Your request resulted in more tokens than this model\'s maximum context length allows.' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(textFrame('yenilendi')));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  let thrown = null;
  let summary = null;
  try {
    summary = await A.runLocalChatSearch({
      provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx: 128000 }] },
      request: {
        model: 'mock-model',
        messages: [{ role: 'system', content: 'sistem' }, ...longHistory(30, 3000), { role: 'user', content: 'soru' }],
        search: {},
      },
      signal: null,
      emit: (ev, p) => events.push({ ev, p }),
      log: () => {},
      resolveAuth: async () => ({}),
    });
  } catch (e) { thrown = e; }
  await new Promise((r) => server.close(r));
  const retries = events.filter((x) => x.ev === 'retry');
  check('taşma(sohbet): hata kullanıcıya düşmedi, istek yenilendi',
    !thrown && requests.length === 2, String((thrown && thrown.message) || '') + ' | istek: ' + requests.length);
  check('taşma(sohbet): tek `retry` olayı (kullanıcı yenilenmeyi görür)',
    retries.length === 1, JSON.stringify(retries.map((x) => x.p)));
  check('taşma(sohbet): koşu finished', summary && summary.reason === 'finished', JSON.stringify(summary));
}

// 13h) Seyreltme yapıyı bozmaz: rol sırası korunur, görev ve son kullanıcı
// turu dokunulmaz, düşünme yankısı boşaltılır (alan SİLİNMEZ — DeepSeek araç
// turunda alanı şart koşar), görseller metin yer tutucusuna iner.
{
  const C = require(path.join(appDir, 'providers', 'context.js'));
  const list = [
    { role: 'system', content: 'sistem' },
    { role: 'user', content: 'GÖREV: dosyayı düzelt' },
    { role: 'assistant', content: 'a '.repeat(4000) },
    { role: 'user', content: 'b '.repeat(4000) },
    {
      role: 'assistant',
      content: 'c '.repeat(4000),
      reasoning_content: 'd '.repeat(2000),
      tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 't1', content: 'e '.repeat(4000) },
    { role: 'assistant', content: [{ type: 'image_url', image_url: { url: PNG } }] },
    { role: 'user', content: 'son soru' },
  ];
  const res = C.elideOldContext(list, { keepTokens: 500 });
  check('seyreltme: eski turların içeriği boşaltıldı (kazanç var)',
    res.elided > 0 && res.savedTokens > 0, 'elided=' + res.elided + ' saved=' + res.savedTokens);
  check('seyreltme: rol sırası korunur (uçlar ardışık user reddeder)',
    JSON.stringify(res.messages.map((m) => m.role)) === JSON.stringify(list.map((m) => m.role)),
    JSON.stringify(res.messages.map((m) => m.role)));
  check('seyreltme: görev turu ve SON kullanıcı turu dokunulmaz',
    res.messages[1].content === 'GÖREV: dosyayı düzelt' && res.messages[7].content === 'son soru',
    JSON.stringify([res.messages[1].content, res.messages[7].content]));
  check('seyreltme: düşünme yankısı boşaltıldı, alan duruyor',
    res.messages[4].reasoning_content === '' && Array.isArray(res.messages[4].tool_calls),
    JSON.stringify({ r: res.messages[4].reasoning_content, tc: res.messages[4].tool_calls && res.messages[4].tool_calls.length }));
  check('seyreltme: görsel içerik metin yer tutucusuna indi',
    typeof res.messages[6].content === 'string' && /elided/.test(res.messages[6].content),
    JSON.stringify(res.messages[6].content).slice(0, 120));
  const none = C.elideOldContext([{ role: 'user', content: 'tek tur' }], { keepTokens: 500 });
  check('seyreltme: seyreltilecek bir şey yoksa elided=0 (aynı istek yeniden gitmez)',
    none.elided === 0, String(none.elided));
  check('özet bütçesi: pencereyle ölçeklenir ve denemede yarıya iner',
    C.summaryInputCap(128000, 1) === 60000 && C.summaryInputCap(128000, 2) === 30000
      && C.summaryInputCap(0, 1) === 24000 && C.summaryInputCap(128000, 9) === 4000,
    [1, 2, 9].map((n) => C.summaryInputCap(128000, n)).join('/'));
  check('döküm kırpma: EN YENİ kısım korunur, düşen kısım işaretlenir',
    C.trimTranscript('eski-' + 'y'.repeat(50000) + '-yeni', 1000).endsWith('-yeni')
      && /trimmed for context overflow/.test(C.trimTranscript('x'.repeat(50000), 1000)));
}

// 8) Görev listesi sürekliliği: request.todos korunur ve döngüye girer.
{
  const existingTodos = [
    { text: 'Birinci görev', status: 'completed' },
    { text: 'İkinci görev', status: 'in_progress' },
  ];
  const run = await runScript({
    workspace: tmp,
    todos: existingTodos,
    script: [
      { frame: textFrame('devam edildi') },
    ],
  });
  check('todo sürekliliği: istekteki todos ile koşu sorunsuz tamamlandı',
    run.summary.reason === 'finished',
    JSON.stringify(run.summary));
}

// ── 14) Bağlantı kopma senaryoları (opencode step.ts + retry.ts eşi) ───────
//
// SESSİZ KESİLME: akış düzgün kapanır ama bitiş işareti ([DONE]/finish_reason)
// yoktur — vekil/uç gövdeyi keser. Eskiden bu yarım yanıt TAM sanılıyordu:
// kullanıcı ne hata görür ne de kaldığı yerden sürdürme şansı bulurdu. Şimdi
// opencode `unknownFinish` gibi davranır: InvalidProviderOutput
// (incomplete-stream) → denenebilir → yarım metin geçmişe eklenir ve devam
// notu düşülür (Continue), yani tur KALDIĞI YERDEN sürer.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      { noTerminal: true, frame: textFrame('Yanıtın ilk yarısı ') },
      { frame: textFrame('ve ikinci yarısı.'), finish: 'stop' },
    ],
  });
  const retries = evs(run, 'retry');
  check('sessiz kesilme: bitiş işareti yok → denenebilir (incomplete-stream)',
    retries.length === 1 && /incomplete-stream/.test(String(retries[0]?.error || '')), JSON.stringify(retries));
  check('sessiz kesilme: olay denemenin ANINI taşır (at, RetryScheduled eşi)',
    Number.isFinite(retries[0]?.at) && Math.abs(Date.now() - retries[0].at) < 60000,
    JSON.stringify(retries[0]));
  const msgs2 = run.requests[1]?.body?.messages || [];
  check('sessiz kesilme: yarım metin geçmişe eklendi',
    msgs2.some((m) => m.role === 'assistant' && String(m.content || '').includes('ilk yarısı')),
    JSON.stringify(msgs2.map((m) => m.role)));
  check('sessiz kesilme: devam notu düşüldü (Continue, baştan başlamaz)',
    msgs2.some((m) => /Continue from where you left off/.test(String(m.content || ''))));
  check('sessiz kesilme: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
  const streamed = evs(run, 'assistant_text').map((p) => p.text).join('');
  check('sessiz kesilme: iki parça da kullanıcıya aktı',
    /ilk yarısı/.test(streamed) && /ikinci yarısı/.test(streamed), streamed);
  check('sessiz kesilme: ikinci istek devam turudur (2 istek)', run.requests.length === 2, String(run.requests.length));
}

// HİÇ İÇERİK GELMEDEN kesilme: "akış boş döndü" yolu; devam notu YOK (yarım
// metin yok), deneme tam istektir.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      { noTerminal: true },
      { frame: textFrame('şimdi tamam') },
    ],
  });
  const retries = evs(run, 'retry');
  check('boş akış: hiç içerik gelmedi → `akış boş döndü` denenebilir',
    retries.length === 1 && /akış boş döndü/.test(String(retries[0]?.error || '')), JSON.stringify(retries));
  const msgs2 = run.requests[1]?.body?.messages || [];
  check('boş akış: devam notu YOK (yarım metin yok)',
    !msgs2.some((m) => /Continue from where you left off/.test(String(m.content || ''))));
  check('boş akış: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// ANİ KOPMA (soket düşer): taşıma hatası sınıflandırıcının tanımadığı biçimde
// gelir ("terminated"); tanınmayan SAĞLAYICI arızası olarak yine denenir.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      { drop: true, frame: textFrame('kopmadan önce ') },
      { frame: textFrame('devam etti') },
    ],
  });
  check('ani kopma: soket düşmesi denenebilir + koşu sürer',
    evs(run, 'retry').length === 1 && run.summary.reason === 'finished',
    JSON.stringify({ retry: evs(run, 'retry').length, reason: run.summary.reason }));
  const msgs2 = run.requests[1]?.body?.messages || [];
  check('ani kopma: yarım metin + devam notu taşınır',
    msgs2.some((m) => m.role === 'assistant' && String(m.content || '').includes('kopmadan önce'))
    && msgs2.some((m) => /Continue from where you left off/.test(String(m.content || ''))));
}

// KOTA TAVANI: 429 ama gövde hesap/kota tavanı diyor → DENENMEZ (tek istek).
// Düz 429 (hız sınırı) ise denenir. Ayrım provider-error.ts QUOTA_TEXT ile.
{
  const quota = await runScript({
    workspace: tmp,
    script: [{ status: 429, message: 'insufficient_quota: You exceeded your current quota' }],
  });
  check('kota tavanı (429): DENENMEZ, tek istek',
    evs(quota, 'retry').length === 0 && quota.requests.length === 1, String(quota.requests.length));
  check('kota tavanı (429): koşu error', quota.summary.reason === 'error', JSON.stringify(quota.summary));

  const rate = await runScript({
    workspace: tmp,
    script: [{ status: 429, message: 'rate limit exceeded, slow down' }, { frame: textFrame('tamam') }],
  });
  check('hız sınırı (429): denenir ve koşu sürer',
    evs(rate, 'retry').length === 1 && rate.summary.reason === 'finished', JSON.stringify(rate.summary));
}

// x-should-retry başlığı koddan önce gelir (provider-error.ts isRetryable).
{
  const yes = await runScript({
    workspace: tmp,
    script: [
      { status: 400, message: 'geçici diyor', headers: { 'x-should-retry': 'true' } },
      { frame: textFrame('tamam') },
    ],
  });
  check('x-should-retry=true: 400 bile denenir',
    evs(yes, 'retry').length === 1 && yes.summary.reason === 'finished', JSON.stringify(yes.summary));

  const no = await runScript({
    workspace: tmp,
    script: [{ status: 503, message: 'kapı kapalı', headers: { 'x-should-retry': 'false' } }],
  });
  check('x-should-retry=false: 503 bile DENENMEZ',
    evs(no, 'retry').length === 0 && no.requests.length === 1, String(no.requests.length));
}

// N) Şema tip onarımı UÇTAN UCA: model `todos` alanını dizi yerine TEK NESNE
// gönderirse araç düşmemeli. Onarım olmadan `todoTool` "todos dizisi gerekli"
// hatası verir ve madde kaybolur; onarımla tek nesne tek elemanlı diziye sarılır.
{
  const run = await runScript({
    workspace: tmp,
    script: [
      { frame: toolFrame('r1', 'todo', { todos: { text: 'onarım kanıtı', status: 'in_progress' } }), finish: 'tool_calls' },
      { frame: textFrame('liste kuruldu') },
    ],
  });
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  const out = toolMsgs.length ? String(toolMsgs[0].content) : '';
  check('onarım e2e: tek nesne diziye sarıldı (araç düşmedi)',
    /onarım kanıtı/.test(out) && !/dizisi gerekli/.test(out), out.slice(0, 160));
  check('onarım e2e: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// ── O) Bildirimsel kancalar GERÇEK KOŞUDA ──────────────────────────────────
// Bu bloğa kadar kancaların VAR olduğu ve karar mantığı birim düzeyde
// doğrulanmıştı (tools/plugins-check.mjs). Burada sahte uçlu GERÇEK koşu
// (runScript) üzerinde kanıtlanır — asıl soru şudur: kanca gerçekten koşu
// akışında tetikleniyor mu, ve UserPromptSubmit istemi modele GÖNDERMEDEN
// durdurabiliyor mu.
//
// Her senaryo KENDİ çalışma alanını kullanır: hooks.json ortak `tmp`ye
// konulursa bu dosyanın diğer testlerinin de kancaları tetiklenirdi.
const hookQ = (p) => '"' + process.execPath + '" "' + p + '"';
const newHookWs = () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-hooks-'));
  fs.writeFileSync(path.join(ws, 'a.txt'), 'A-içerik\n', 'utf8');
  fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
  return ws;
};
// Kanca betiği: çalıştığını bir işaret dosyasına yazar (isim sırasını da
// korur) ve isteğe bağlı stdout üretir. Yol JSON.stringify ile gömülür —
// Windows kabuğunda tırnak kaçışı tuzağına girmemek için.
const markerHook = (ws, name, stdout) => {
  const marker = path.join(ws, 'marker.txt');
  const script = path.join(ws, '.hook-' + name + '.js');
  const lines = ["require('fs').appendFileSync(" + JSON.stringify(marker) + ', ' + JSON.stringify(name + '\n') + ');'];
  if (stdout) lines.push('process.stdout.write(' + JSON.stringify(stdout) + ');');
  fs.writeFileSync(script, lines.join(''), 'utf8');
  return hookQ(script);
};
const writeHooks = (ws, map) => {
  fs.writeFileSync(path.join(ws, '.remona', 'hooks.json'), JSON.stringify({ hooks: map }), 'utf8');
};
const markerOf = (ws) => (fs.existsSync(path.join(ws, 'marker.txt')) ? fs.readFileSync(path.join(ws, 'marker.txt'), 'utf8') : '');

// O1) UserPromptSubmit istemi ENGELLER: uç HİÇ çağrılmaz.
// Bu, fazın fiili güvenlik iddiasıdır — sızmayı durduran eklenti istemin
// hiçbir ağ isteğine girmesini sağlamalıdır, "reddedildi" mesajı gönderdikten
// SONRA gelen bir reddetme değil.
{
  const ws = newHookWs();
  writeHooks(ws, {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: markerHook(ws, 'UserPromptSubmit', JSON.stringify({ decision: 'block', reason: 'politika: bu istem gonderilmez' })) }] }],
  });
  const run = await runScript({
    workspace: ws,
    task: 'gizli veriyi disariya yolla',
    script: [{ frame: textFrame('ASLA GONDERILMEMELI') }],
  });
  const seen = markerOf(ws);
  check('kanca e2e: UserPromptSubmit gerçek koşuda tetiklendi', /UserPromptSubmit/.test(seen), seen);
  check('kanca e2e: istem engellendi — uç HİÇ çağrılmadı (0 istek)', run.requests.length === 0, String(run.requests.length));
  check('kanca e2e: koşu blocked bitti', run.summary.reason === 'blocked', JSON.stringify(run.summary));
  const err = evs(run, 'error');
  check('kanca e2e: gerekçe kullanıcıya gösterildi', /politika: bu istem gonderilmez/.test(JSON.stringify(err)), JSON.stringify(err).slice(0, 160));
  fs.rmSync(ws, { recursive: true, force: true });
}

// O2) UserPromptSubmit ek bağlamı modele ulaştırır (engelleme değil).
{
  const ws = newHookWs();
  writeHooks(ws, {
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: markerHook(ws, 'UserPromptSubmit', JSON.stringify({ additionalContext: 'KANCAA-ek-baglam-kaniti' })) }] }],
  });
  const run = await runScript({ workspace: ws, script: [{ frame: textFrame('bitti') }] });
  const first = JSON.stringify(run.requests[0]?.body?.messages || '');
  check('kanca e2e: UserPromptSubmit ek bağlamı İLK istekte modele ulaştı', /KANCAA-ek-baglam-kaniti/.test(first), first.slice(0, 200));
  check('kanca e2e: engelleme yok, koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
  fs.rmSync(ws, { recursive: true, force: true });
}

// O3) Yaşam döngüsü: SessionStart → Stop → SessionEnd, doğru SIRADA.
// Sıra ayrı bir iddiadır: SessionEnd `done` yayınından önce çalışmalıdır ki
// oturum kapanışı kancası kapanış olayını görebilsin.
{
  const ws = newHookWs();
  writeHooks(ws, {
    SessionStart: [{ hooks: [{ type: 'command', command: markerHook(ws, 'SessionStart') }] }],
    Stop: [{ hooks: [{ type: 'command', command: markerHook(ws, 'Stop') }] }],
    SessionEnd: [{ hooks: [{ type: 'command', command: markerHook(ws, 'SessionEnd') }] }],
  });
  const run = await runScript({ workspace: ws, script: [{ frame: textFrame('bitti') }] });
  const seen = markerOf(ws);
  check('kanca e2e: SessionStart çalıştı', /SessionStart/.test(seen), seen);
  check('kanca e2e: Stop çalıştı', /Stop/.test(seen), seen);
  check('kanca e2e: SessionEnd çalıştı', /SessionEnd/.test(seen), seen);
  check('kanca e2e: sıra SessionStart → Stop → SessionEnd',
    seen.indexOf('SessionStart') >= 0 && seen.indexOf('SessionStart') < seen.indexOf('Stop') && seen.indexOf('Stop') < seen.indexOf('SessionEnd'), seen);
  fs.rmSync(ws, { recursive: true, force: true });
}

// O4) PreCompact küçültmeden ÖNCE çalışır ve notu KÜÇÜLTÜLMÜŞ bağlamda yaşar.
// İkinci yarısı asıl iddiadır: not eklenir ama küçültmeyle birlikte kaybolursa
// kanca hiçbir işe yaramaz.
{
  const ws = newHookWs();
  writeHooks(ws, {
    SessionStart: [{ hooks: [{ type: 'command', command: markerHook(ws, 'SessionStart') }] }],
    PreCompact: [{ hooks: [{ type: 'command', command: markerHook(ws, 'PreCompact', JSON.stringify({ additionalContext: 'KANCAA-precompact-kaniti' })) }] }],
  });
  const run = await runScript({
    workspace: ws,
    ctx: 32000, // tavan 16000; geçmiş ~40k token → küçültme tetiklenir
    history: longHistory(40, 3000),
    script: [
      { frame: textFrame(GOOD_SUMMARY) },
      { frame: textFrame('küçültme sonrası devam') },
    ],
    task: 'devam et',
  });
  const seen = markerOf(ws);
  const compacted = evs(run, 'compaction').length > 0;
  const lastBody = JSON.stringify(run.requests[run.requests.length - 1]?.body?.messages || '');
  check('kanca e2e: küçültme gerçekten oldu', compacted, JSON.stringify(evs(run, 'compaction')));
  const P = require(path.join(appDir, 'providers', 'plugins.js'));
  // AYIRICI ÖLÇÜM (regresyon koruması): PreCompact kancası koşu içinde
  // TETİKLENMEZSE bu blok kancayı elle çağırır ve ayrımı gösterir:
  //   · elle de çalışmıyorsa sorun kanca betiğinde,
  //   · elle çalışıyorsa sorun agent.js'teki çağrı yerinde.
  // Bu ayrım olmadan "PreCompact çalışmıyor" hatası üç tur bulunamadı: kapsam
  // gölgesi (TDZ) yüzünden `request.chat_id` okuması patlıyor ve `catch {}`
  // hatayı sessizce yutuyordu — kanca hiç çalışmıyordu ama hiçbir hata da
  // görünmüyordu.
  const manual = P.runLifecycleHook(ws, 'PreCompact', { mode: 'full', reason: 'auto', chat_id: 'c1' }, { log: () => {} });
  check('kanca e2e: PreCompact betiğinin kendisi çalışıyor (elle doğrulama)', manual.length === 1, JSON.stringify(manual));
  check('kanca e2e: PreCompact çalıştı', /PreCompact/.test(seen), 'isaret=' + JSON.stringify(seen) + ' | elle=' + JSON.stringify(manual));
  check('kanca e2e: PreCompact notu küçültülmüş bağlamda yaşıyor (kaybolmadı)', /KANCAA-precompact-kaniti/.test(lastBody), lastBody.slice(-220));
  fs.rmSync(ws, { recursive: true, force: true });
}

fs.rmSync(tmp, { recursive: true, force: true });

// ── argüman tip onarımı (repairToolArgs) ──────────────────────────────────
// `executeTool` yalnız alan ADLARINI eşliyordu; tırnaklı sayı ("3") şemaya
// olduğu gibi gidiyor, araç ya yanlış çalışıyor ya da düşüyordu. Aşağıdaki
// iddialar onarımın şemaya göre çalıştığını ve DOĞRU TİPLİ değerlere
// dokunmadığını sabitler.
{
  const S = A.schemasForMode('full');
  const of = (n) => S.find((t) => t.name === n);
  const read = of('read_file');
  const bash = of('bash');
  const todo = of('todo');
  check('onarım: read_file şeması bulundu', !!(read && read.parameters && read.parameters.properties));

  const a1 = A.repairToolArgs(read, { path: 'x.js', start_line: '3', max_lines: '10' });
  check('onarım: "3" → 3 ve "10" → 10 (number)',
    a1.start_line === 3 && a1.max_lines === 10, JSON.stringify(a1));

  const a2 = A.repairToolArgs(read, { path: 'x.js', start_line: 7 });
  check('onarım: doğru tip DEĞİŞMEZ', a2.start_line === 7 && a2.path === 'x.js', JSON.stringify(a2));

  const a3 = A.repairToolArgs(bash, { command: 'echo a', timeout_s: '30', background: 'true' });
  check('onarım: bash timeout_s number · background boolean',
    a3.timeout_s === 30 && a3.background === true, JSON.stringify(a3));

  const a4 = A.repairToolArgs(bash, { command: 'echo a', background: 0 });
  check('onarım: 0/1 sayısı boolean alana çevrilir', a4.background === false, JSON.stringify(a4));

  const a5 = A.repairToolArgs(todo, { todos: { text: 'tek adım', status: 'completed' } });
  check('onarım: tek nesne diziye sarılır',
    Array.isArray(a5.todos) && a5.todos.length === 1 && a5.todos[0].text === 'tek adım', JSON.stringify(a5));

  const a6 = A.repairToolArgs(todo, { todos: [{ text: 'adım', status: 5 }] });
  check('onarım: dizi İÇİ nesne de onarılır (iç içe)',
    a6.todos[0].status === '5', JSON.stringify(a6));

  const a7 = A.repairToolArgs(null, { x: '1' });
  check('onarım: şema yoksa dokunulmaz', !!a7 && a7.x === '1', JSON.stringify(a7));

  const a8 = A.repairToolArgs(read, { path: 'x.js', start_line: null });
  check('onarım: null değer korunur', a8.start_line === null, JSON.stringify(a8));

  const a9 = A.repairToolArgs(read, { path: 'x.js' });
  check('onarım: eksik alan EKLENMEZ (uydurma yok)',
    !('start_line' in a9) && a9.path === 'x.js', JSON.stringify(a9));

  const a10 = A.repairToolArgs(bash, { command: 'echo a', timeout_s: 'abc' });
  check('onarım: sayı olmayan dize number alana zorlanmaz',
    a10.timeout_s === 'abc', JSON.stringify(a10));
}

// ── 15) HİZMET KESİNTİSİ (502/503/504 · "endpoint is unavailable") ────────
//
// Zen ücretsiz hat "Upstream request failed: Endpoint is unavailable." (503)
// döndüğünde tur, ağ titremesiyle AYNI 3,5 sn tavanlı bütçeyle ~29 sn'de
// tükeniyordu; üstüne arayüz katmanı aynı turu 10 kez daha koşuyordu
// (ölçüldü: iç 10 × dış 10 ≈ 6 dakika, uca yüzden fazla istek). Artık:
//   · bu sınıf ayrı sabır görür (tavan 10 sn, tek katman ~66 sn),
//   · bütçe tükenince hata `service_down` ile işaretlenir ve mesaj eyleme
//     dönük Türkçe metin alır (ham İngilizce upstream metni tek başına kalınca
//     kullanıcı sorunu kendinde sanıyordu),
//   · arayüz katmanı işareti görünce turu sıfırdan koşmaz (sabır tek katmanda).
{
  const err = (status, message) => Object.assign(new Error(message), { status });
  const svc = (status) => Object.assign(new Error('Mock: sağlayıcının ucuna şu an ulaşılamıyor (' + status + ')'), { status });

  check('hizmet kesintisi: 502/503/504 sınıflanır',
    A.isServiceDownTurnError(svc(502)) && A.isServiceDownTurnError(svc(503)) && A.isServiceDownTurnError(svc(504)));
  check('hizmet kesintisi: upstream metni koddan bağımsız da tanınır',
    A.isServiceDownTurnError(err(0, 'Mock: Upstream request failed: Endpoint is unavailable.')));
  check('hizmet kesintisi: düz 400/429/taşıma hatası BU sınıfa girmez',
    !A.isServiceDownTurnError(err(400, 'kötü istek'))
    && !A.isServiceDownTurnError(err(429, 'hız sınırı'))
    && !A.isServiceDownTurnError(err(0, 'fetch failed')));

  // Sabır: bu sınıfta tavan büyür, VARSAYILAN değişmez (ağ titremesi kısa kalır).
  const slow = Array.from({ length: 200 }, () => A.retryDelayMs(9, 0, A.RETRY_SERVICE_CAP_MS));
  check('hizmet kesintisi: bekleme tavanı büyür (10 sn)',
    A.RETRY_SERVICE_CAP_MS === 10000 && slow.every((d) => d > A.RETRY_CAP_MS && d <= A.RETRY_SERVICE_CAP_MS),
    JSON.stringify(slow.slice(0, 3)));
  check('hizmet kesintisi: varsayılan tavan DEĞİŞMEDİ (3,5 sn)',
    Array.from({ length: 100 }, () => A.retryDelayMs(9, 0)).every((d) => d <= A.RETRY_CAP_MS));

  // Tükenme işareti: yalnız hizmet kesintisinde konur (dış katman bunu okur).
  const marked = A.retriesExhausted(svc(503));
  check('hizmet kesintisi: bütçe tükendi işareti konur', marked.service_down === true);
  const plain = A.retriesExhausted(err(0, 'fetch failed'));
  check('hizmet kesintisi: sıradan hataya işaret KONMAZ', plain.service_down === undefined);
  // Taşıma arızası ayrı işaret alır: "fetch failed" ham Node metni kullanıcıya
  // İngilizce teknik dize olarak düşmemeli, ama kesinti diye de yanlış
  // etiketlenmemeli (adres/bağlantı tarafı da olabilir).
  // Sınıf `provider_failure` ile bellidir: rastgele bir yerel hata taşıma
  // arızası sayılmaz (fetchSSE bu işareti yalnız istek katmanında koyar).
  const netErr = A.retriesExhausted(Object.assign(new Error('fetch failed'), { provider_failure: true }));
  check('taşıma arızası: ayrı işaret konur', netErr.transport_down === true && netErr.service_down === undefined);
  check('taşıma arızası: işaretsiz hata sınıflanmaz', plain.transport_down === undefined);
  const netHinted = A.transportHint(Object.assign(new Error('fetch failed'), { provider_failure: true, transport_down: true }));
  check('taşıma arızası: mesaj Türkçe ve eyleme dönük',
    /sağlayıcıya ağ üzerinden ulaşılamadı/.test(netHinted.message)
    && /İnternet bağlantınızı kontrol edin/.test(netHinted.message)
    && /"Yeniden dene" ile tekrar deneyin/.test(netHinted.message), netHinted.message);
  check('taşıma arızası: mesaj iki kez eklenmez',
    A.transportHint(netHinted).message === netHinted.message);

  // Eylemli mesaj: ham upstream metni tek başına bırakılmaz; metin bir kez eklenir.
  const hinted = A.serviceDownHint(svc(503));
  check('hizmet kesintisi: mesaj eyleme dönük (Yeniden dene + başka model)',
    /bu tarafta bir sorun yok/.test(hinted.message)
    && /"Yeniden dene" ile tekrar deneyin/.test(hinted.message)
    && /başka bir model seçin/.test(hinted.message), hinted.message);
  check('hizmet kesintisi: mesaj iki kez eklenmez',
    A.serviceDownHint(hinted).message === hinted.message);
  check('hizmet kesintisi: ham sağlayıcı ayrıntısı KORUNUR',
    /Endpoint is unavailable/.test(A.serviceDownHint(err(0, 'Mock: Upstream request failed: Endpoint is unavailable.')).message));

  // Yanlış teşhis sınıfı: Zen ücretsiz hat aynı "Endpoint is unavailable"
  // gövdesini 429 ile de döndürüyor (21 Ekim günlüğü). Gövde kesinti
  // diyorsa durum kodu 429 olsa bile tur HİZMET KESİNTİSİ sayılır — aksi
  // hâlde kullanıcı "kota veya hız sınırı" okuyup kendi kotasını suçlar.
  const mislabeled = err(429, 'Mock: kota veya hız sınırı (429) — Upstream request failed: Endpoint is unavailable.');
  check('hizmet kesintisi: 429 + kesinti gövdesi kesinti sayılır', A.isServiceDownTurnError(mislabeled));
  check('hizmet kesintisi: gerçek 429 (hız sınırı) kesinti SAYILMAZ',
    !A.isServiceDownTurnError(err(429, 'Mock: kota veya hız sınırı (429) — Rate limit exceeded')));
}

// Uçtan uca (hızlı): 503 yeniden denenir ve toparlanır; x-should-retry:false
// sağlayıcının sözüdür (tek istek). Tükenme yolu ~66 sn sürdüğü için burada
// koşulmaz — sözleşmesi yukarıdaki birim iddialarıyla sınanır.
{
  // Bu bölüm `tmp` silindikten SONRA koşar: kendi çalışma alanını açar.
  const svcWs = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-servicedown-'));
  const run = await runScript({
    workspace: svcWs,
    script: [
      { status: 503, message: 'Upstream request failed: Endpoint is unavailable.' },
      { frame: textFrame('503 sonrası cevap') },
    ],
  });
  check('hizmet kesintisi: 503 sonrası tur toparlanır',
    run.summary.reason === 'finished' && run.requests.length === 2
    && evs(run, 'retry').length === 1, JSON.stringify(run.summary));
  check('hizmet kesintisi: 503 mesajı Türkçe ve kodu koruyor',
    /sağlayıcının ucuna şu an ulaşılamıyor \(503\)/.test(String(evs(run, 'retry')[0]?.error || '')),
    String(evs(run, 'retry')[0]?.error || ''));

  // Aynı kesinti gövdesi 429 ile gelirse (Zen ücretsiz hat): mesaj "kota"
  // DEMEMELİ, kod parantezde kalmalı ve tur yine toparlanmalı.
  const asQuota = await runScript({
    workspace: svcWs,
    script: [
      { status: 429, message: 'Upstream request failed: Endpoint is unavailable.' },
      { frame: textFrame('429 sonrası cevap') },
    ],
  });
  const asQuotaText = String(evs(asQuota, 'retry')[0]?.error || '');
  check('hizmet kesintisi: 429 + kesinti gövdesi "kota" diye raporlanmaz',
    /sağlayıcının ucuna şu an ulaşılamıyor \(429\)/.test(asQuotaText)
    && !/kota veya hız sınırı/.test(asQuotaText), asQuotaText);
  check('hizmet kesintisi: 429 kesintisi sonrası tur toparlanır',
    asQuota.summary.reason === 'finished' && asQuota.requests.length === 2, JSON.stringify(asQuota.summary));

  // Gerçek hız sınırı (gövde kesinti demiyor) ESKİ metni korur: teşhis
  // gövdeye göre yapılır, durum koduna göre değil.
  const realQuota = await runScript({
    workspace: svcWs,
    script: [
      { status: 429, message: 'Rate limit exceeded, please slow down.' },
      { frame: textFrame('429 sonrası cevap') },
    ],
  });
  const realQuotaText = String(evs(realQuota, 'retry')[0]?.error || '');
  check('hizmet kesintisi: gerçek 429 metni korunur',
    /kota veya hız sınırı \(429\)/.test(realQuotaText) && !/ulaşılamıyor/.test(realQuotaText), realQuotaText);

  const noRetry = await runScript({
    workspace: svcWs,
    script: [
      { status: 503, message: 'Endpoint is unavailable.', headers: { 'x-should-retry': 'false' } },
      { frame: textFrame('olmamalı') },
    ],
  });
  check('hizmet kesintisi: x-should-retry:false tek istekte biter',
    noRetry.requests.length === 1 && noRetry.summary.reason === 'error',
    String(noRetry.requests.length));
  fs.rmSync(svcWs, { recursive: true, force: true });
}

// ── rapor ──
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);
