#!/usr/bin/env node
// Soru aracı denetimi (opencode question eşi; birim + sahte uçlu koşu +
// ağ geçidi uçtan uca; Electron'suz, ağsız).
//
// providers/agent.js: `question` şeması her modda sunulur, girdisi doğrulanır
// (1–5 soru), kanal yoksa "kanal yok" hatası döner, yanıtlar modele
// `Kullanıcının yanıtları: ...` diye taşınır, mesajlı kapatma hata sonucu,
// mesajsız kapatma koşuyu `dismissed` ile bitirir.
// providers/gateway.js: `question` SSE olayı + POST /v1/agent/answer
// (yanıt/kapatma), bilinmeyen kimlik 404.
//
// Kullanım: node tools/question-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const A = require(path.join(appDir, 'providers', 'agent.js'));
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ── şema + mod ──
{
  for (const mode of ['plan', 'build', 'full', 'ask']) {
    check(`question ${mode} modunda sunulur`, A.toolNamesForMode(mode).includes('question'));
  }
  const schemas = A.schemasForMode('full', {});
  const q = schemas.find((s) => s.name === 'question');
  check('question şeması soru dizisini ister',
    !!q && q.parameters && q.parameters.required && q.parameters.required.includes('questions'));
}

// ── sahte uçlu koşu (kanal doğrudan verilir) ──
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });

async function runMock({ workspace, script, question, mode = 'full' }) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try { requests.push({ url: req.url, body: JSON.parse(body) }); } catch { requests.push({ url: req.url, body: null }); }
      const step = script[Math.min(n, script.length - 1)];
      n++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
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
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }] },
    request: { model: 'mock-model', task: 'sor ve bitir', workspace, mode, run_id: 'q' },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
    ...(question !== undefined ? { question } : {}),
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await new Promise((r) => setTimeout(r, 50));
  return { summary, requests, events };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-question-'));
const Q = [{ header: 'Yön', question: 'Hangi yön?', options: [{ label: 'A' }, { label: 'B', description: 'ikinci' }] }];

{
  const seen = [];
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('c1', 'question', { questions: Q }), finish: 'tool_calls' },
      { frame: textFrame('tamam') },
    ],
    question: async (qs) => { seen.push(qs); return { answers: [[qs[0].options[1].label]] }; },
  });
  check('kanal soruları aldı', seen.length === 1 && seen[0][0].question === 'Hangi yön?');
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('yanıt modele taşındı',
    toolMsgs.some((m) => /Kullanıcının yanıtları/.test(String(m.content)) && /"Hangi yön\?"="B"/.test(String(m.content))),
    JSON.stringify(toolMsgs.map((m) => String(m.content).slice(0, 100))));
  check('yanıtlı koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

{
  // Kanal yok: model "kanal yok" hatası görür, koşu sürer.
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('c2', 'question', { questions: Q }), finish: 'tool_calls' },
      { frame: textFrame('varsayımla bitti') },
    ],
  });
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('kanalsız koşu: "kanal hazır değil" sonucu', toolMsgs.some((m) => /soru kanalı bu koşuda hazır değil/.test(String(m.content))), JSON.stringify(toolMsgs.map((m) => String(m.content).slice(0, 90))));
  check('kanalsız koşu finished', run.summary.reason === 'finished');
}

{
  // Bozuk girdi: model hata sonucu görür.
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('c3', 'question', { questions: [] }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
    question: async () => ({ answers: [] }),
  });
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('boş questions reddedildi', toolMsgs.some((m) => /1–5 soru/.test(String(m.content))));
}

{
  // Mesajlı kapatma: hata sonucu, koşu sürer.
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('c4', 'question', { questions: Q }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
    question: async () => ({ dismissed: true, message: 'şimdi değil' }),
  });
  const toolMsgs = (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool');
  check('mesajlı kapatma: hata sonucu', toolMsgs.some((m) => /yanıtlamadı: şimdi değil/.test(String(m.content))));
  check('mesajlı kapatma: koşu sürer', run.summary.reason === 'finished');
}

{
  // Mesajsız kapatma: koşu `dismissed` ile biter.
  const run = await runMock({
    workspace: tmp,
    script: [{ frame: toolFrame('c5', 'question', { questions: Q }), finish: 'tool_calls' }],
    question: async () => ({ dismissed: true }),
  });
  check('mesajsız kapatma: dismissed', run.summary.reason === 'dismissed', JSON.stringify(run.summary));
}

// ── ağ geçidi uçtan uca: soru olayı → yanıt → devam ──
{
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-q-gw-'));
  // Sahte uç: önce soru çağrısı, sonra final metin.
  const script = [
    { frame: toolFrame('g1', 'question', { questions: Q }), finish: 'tool_calls' },
    { frame: textFrame('yanıtla bitti') },
  ];
  let n = 0;
  const upstream = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const step = script[Math.min(n, script.length - 1)];
      n++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(step.frame));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-q-store-'));
  const store = new ProviderStore({ dir, log: () => {} });
  const rec = store.create({ presetId: 'custom', name: 'Mock', baseUrl: `http://127.0.0.1:${upstream.address().port}/v1`, apiKey: 'sk-test' });
  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  const pid = rec.provider.id;
  try {
    // Koşuyu başlat (yanıt vermeden arka planda tut).
    const runRes = await fetch(`${base}/v1/p/${pid}/v1/agent/run`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'mock-model', task: 'sor', workspace: ws, mode: 'full', run_id: 'gwq1' }),
    });
    // SSE akışını oku, soru olayını yakala.
    let buf = '';
    let qid = null;
    const reader = runRes.body.getReader();
    const dec = new TextDecoder();
    const deadline = Date.now() + 20000;
    while (!qid && Date.now() < deadline) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const m = /"id":"(q\d+)"/.exec(buf);
      if (m && buf.includes('"question"')) { qid = m[1]; break; }
    }
    check('geçit: `question` olayı aktı', !!qid, buf.slice(0, 160));
    const ans = await (await fetch(`${base}/v1/p/${pid}/v1/agent/answer`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: 'gwq1', id: qid, answers: [['A']] }),
    })).json();
    check('geçit: yanıt kabul edildi', ans && ans.ok === true, JSON.stringify(ans).slice(0, 120));
    // Akışın sonunu bekle (done).
    let tail = '';
    const deadline2 = Date.now() + 20000;
    let finished = false;
    while (Date.now() < deadline2) {
      const { done, value } = await reader.read();
      if (done) break;
      tail += dec.decode(value, { stream: true });
      if (tail.includes('"finished"') || tail.includes('event: done')) { finished = true; break; }
    }
    try { await reader.cancel(); } catch { /* yoksay */ }
    check('geçit: yanıt sonrası koşu bitti', finished || tail.includes('done'), tail.slice(-160));
    const unknown = await (await fetch(`${base}/v1/p/${pid}/v1/agent/answer`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ run_id: 'yok', id: 'q9', answers: [] }),
    })).json();
    check('geçit: bilinmeyen koşu 404', unknown && unknown.error, JSON.stringify(unknown).slice(0, 120));
  } finally {
    await gw.stop();
    await new Promise((r) => upstream.close(r));
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ═══════════════ ADIM ADIM AKIŞ (renderer sözleşmesi) ════════════════════
// Kullanıcı isteği: sorular TEK TEK, sırayla sorulur. Kart aynı anda tek
// soru gösterir, "Devam" sıradakine geçer, "Geri" döner, son adımda "Gönder"
// tüm yanıtları iletir. Renderer gerçek Electron olduğu için burada kartın
{
  const app = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const qFrom = app.indexOf("const qBtn = e.target.closest('[data-question-next]");
  // Dilim ÇAPASI önemli: `if (p.kind === 'question')` metni dosyada İKİ kez
  // geçer — önce parça imza fonksiyonunda (draft/step'i imzaya yazan yer),
  // sonra kart gövdesinde. İlk eşleşmeden dilim alınınca denetim imza
  // fonksiyonunu "kart" sanıp tüm adım iddialarını düşürüyordu; bu yüzden
  // dilim, kart gövdesini açan YORUMDAN başlatılır.
  const cardFrom = app.indexOf('// Soru kartı (question aracı)');
  const cardTo = app.indexOf('// Alt ajan kartı:', cardFrom);
  const handler = app.slice(qFrom, app.indexOf('// Sıfırlama ("bu noktaya sıfırla")', qFrom));
  const card = app.slice(cardFrom, cardTo);
  check('adım: dilimler boş değil', qFrom > 0 && cardFrom > 0 && handler.length > 400 && card.length > 400,
    `card=${card.length} handler=${handler.length}`);

  // Bekleyen kart TEK soru çiziyor. Dikkat: "bitti" görünümü TÜM yanıtları
  // listeler (doğru davranış), dolayısıyla `qs.map` varlığı tek başına
  // ölçüt değil — tek soru çizimi `qs[step]` + tek `data-q` ile sınanır.
  check('adım: kart TEK soru çiziyor (tüm liste değil)',
    /const q = qs\[step\] \|\| \{\}/.test(card)
    && /data-q="\$\{step\}"/.test(card)
    && /data-qcustom="\$\{step\}"/.test(card)
    && (card.match(/data-q="/g) || []).length === 1,
    `data-q sayısı=${(card.match(/data-q="/g) || []).length}`);
  check('adım: ilerleme göstergesi var ("Soru N / M")',
    /Soru \$\{step \+ 1\} \/ \$\{total\}/.test(card));
  check('adım: ilerleme çubuğu noktaları çiziliyor',
    /qq-progress/.test(card) && /i < step \? 'done'/.test(card));
  check('adım: Geri düğmesi yalnız 2. adımda ve sonrasında',
    /step > 0 \? '<button class="ac-btn" data-question-prev="1">Geri<\/button>' : ''/.test(card));
  check('adım: son adımda düğme "Gönder", diğerinde "Devam"',
    /last \? 'Gönder' : 'Devam'/.test(card));
  check('adım: Vazgeç her adımda duruyor', /data-question-dismiss="1">Vazgeç/.test(card));
  check('adım: seçili seçenek adımlar arasında KORUNUYOR',
    /held\.includes\(String\(o\.label/.test(card) && /item\.draft\[at\] = picked/.test(handler));
  check('adım: serbest metin adımlar arasında korunuyor',
    /item\.custom\[at\] = free/.test(handler) && /customs\[step\]/.test(card));
  check('adım: Devam koşuyu BEKLETMİYOR (yeni tur değil, yeni adım)',
    /item\.step = step \+ 1;/.test(handler) && /renderChat\(\);\s*return;/.test(handler));
  check('adım: sadece son adımda yanıt koşuya iletiliyor',
    /const last = step >= total - 1;/.test(handler)
      && /if \(!last && !qBtn\.hasAttribute\('data-question-send'\)\)/.test(handler));
  check('adım: tüm yanıtlar toplanıp tek pakette gönderiliyor',
    /for \(let i = 0; i < total; i\+\+\)/.test(handler) && /answers\.push\(a\)/.test(handler));
  check('adım: geri dönüşte yazılan yanıt kaybolmuyor',
    /collect\(step\);/.test(handler) && /item\.step = Math\.max\(0, step - 1\)/.test(handler));
  check('adım: yeni soru gelince adım sıfırlanıyor',
    /item\.step = 0;/.test(app) && /item\.draft = \[\];/.test(app) && /item\.custom = \[\];/.test(app));
  check('adım: eski "Gönder" düğmesi geriye uyum olarak duruyor',
    /data-question-send/.test(app));
  check('adım: modele öncelik sırası öğretiliyor',
    /put the decision that matters most FIRST/.test(fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8')));

  const css = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  check('adım: ilerleme çubuğu stili var', /\.qq-progress i \{/.test(css) && /\.qq-progress i\.now/.test(css));
}

fs.rmSync(tmp, { recursive: true, force: true });

// ── rapor ──
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);
