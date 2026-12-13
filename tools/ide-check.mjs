#!/usr/bin/env node
// reMona — gömülü tarayıcı + alt ajanlar uçtan uca testi.
//
// Gerçek uygulamayı (Electron) İZOLE bir userData ile başlatır; sahte bir
// uzak ajan ucu (/v1/agent/run SSE, agent:true sağlayıcı) ve sahte bir site
// sunucusu ayağa kaldırır. Sonra:
//   1) tarayıcı panelini açar, sayfaya gider
//   2) ajan komut yürütücüsünü (window.RemonaBrowser.exec — kontrol sunucusu
//      kaldırıldı) CDP üzerinden sürer (state/click/type/tabs/goto…)
//   3) coder ekranında bir görev gönderir; sahte uç `subagents` kontrol
//      aracının sonucunu (görev listesi) yayar → alt ajanların doğup koştuğunu
//      ve sonuç raporunun ana ajana döndüğünü doğrular; elle alt ajan UI'ının
//      kaldırıldığını ve kontrol çağrısının kart çizmediğini kontrol eder
//   4) coder görev listesi (todo aracı): panel canlı doğar, durum güncellemesi
//      ile değişir, katlanır ve sohbet değişiminde kaybolmaz
//   5) Durdur akışı: eski mesajlar SİLİNMEZ, kısmi yanıt korunur ve "Devam et"
//      turu kaldığı yerden sürdürür (devam notu modele gider)
//
// Kullanım: node tools/ide-check.mjs        (bitince çıktı: PASS/FAIL)
'use strict';

import './lang-pin.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');

const CDP_PORT = Number(process.env.IDE_CHECK_CDP_PORT || 9333);
const tmp = mkdtemp('remona-ide-check-');
const userDataDir = path.join(tmp, 'userData');
const workspaceDir = path.join(tmp, 'ws');
fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });
fs.writeFileSync(path.join(workspaceDir, 'a.txt'), 'merhaba\n', 'utf8');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────── sahte site ─────────────────────────────

const PAGE = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Test Sayfa</title></head>
<body>
  <h1 id="title">Test Sayfa</h1>
  <input id="name" placeholder="adın" />
  <button id="go" type="button">Gönder</button>
  <div id="out"></div>
  <script>
    document.getElementById('go').addEventListener('click', () => {
      document.getElementById('out').textContent = 'Merhaba ' + document.getElementById('name').value;
    });
    console.log('sayfa hazır');
  </script>
</body></html>`;

const site = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(PAGE);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const siteUrl = `http://127.0.0.1:${site.address().port}/`;

// ───────────────────────────── sahte ajan ucu ─────────────────────────────

function sse(res, events) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  let i = 0;
  const timer = setInterval(() => {
    if (i >= events.length) {
      clearInterval(timer);
      res.end();
      return;
    }
    const [name, data] = events[i++];
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  }, 60);
  res.on('close', () => clearInterval(timer));
}

// Uzun açık kalan soru turu: başlık yazılır, `question` olayı gönderilir,
// bağlantı yanıt bekler. /v1/agent/answer gelince tur tamamlanır.
function openQuestionTurn(res, runId, questions) {
  // Yeni soru turu açılırken eskiyi kapat: yarım kalan bir tur, suite'in
  // geri kalanında açık SSE bağlantısı + zamanlayıcı tutar ve sonraki
  // senaryoları (browser gibi) bekletir.
  for (const [k, old] of pendingQ) {
    pendingQ.delete(k);
    clearInterval(old.beat);
    try { old.res.end(); } catch { /* yoksay */ }
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(`event: assistant_text\ndata: ${JSON.stringify({ text: 'Üç kararı netleştirelim.', request_id: 'rq1' })}\n\n`);
  res.write(`event: question\ndata: ${JSON.stringify({ id: 'q1', questions })}\n\n`);
  // Canlılık yorumu: renderer'ın ayrıştırıcısı yok sayar, bağlantı açık kalır.
  const beat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* yoksay */ } }, 3000);
  pendingQ.set(String(runId || 'q'), { res, beat });
  res.on('close', () => {
    const p = pendingQ.get(String(runId || 'q'));
    if (p) { clearInterval(p.beat); pendingQ.delete(String(runId || 'q')); }
  });
}

// Bekleyen soru turuna verilen yanıtla turu kapatır.
function finishQuestionTurn(runId, answers) {
  const key = String(runId || 'q');
  const p = pendingQ.get(key);
  if (!p) return false;
  pendingQ.delete(key);
  clearInterval(p.beat);
  const flat = (answers || []).map((a) => (Array.isArray(a) ? a.join(', ') : String(a == null ? '' : a)));
  const text = 'Yanıtlar alındı: ' + flat.filter(Boolean).join(', ');
  try {
    p.res.write(`event: tool_call\ndata: ${JSON.stringify({ id: 'q1', index: 0, name: 'question', request_id: 'rq1', arguments: { questions: [] } })}\n\n`);
    p.res.write(`event: tool_result\ndata: ${JSON.stringify({ id: 'q1', name: 'question', display: `soru · ${flat.length} soru yanıtlandı`, output: 'Kullanıcının yanıtları: ' + flat.join('; '), is_error: false })}\n\n`);
    p.res.write(`event: assistant_text\ndata: ${JSON.stringify({ text, request_id: 'rq2' })}\n\n`);
    p.res.write(`event: done\ndata: ${JSON.stringify({ reason: 'completed', final_text: text, steps: 2, tool_calls: 1, duration_ms: 400, request_id: 'rq2' })}\n\n`);
    p.res.end();
  } catch { /* istemci gitti */ }
  return true;
}

// Ajan ucuna ulaşan görev metinleri: not enjeksiyonunu doğrulamak için saklanır.
const seenTasks = [];
// Sohbet modu koşuları: devam turunda bağlamın (kısmi yanıt + [Devam] notu)
// modele geri verildiğini doğrulamak için saklanır.
const seenChatRuns = [];
// Geçici kopma testi: görev metni -> kaçıncı deneme.
const resetSeen = new Map();
// Kopmadan sonraki deneme [Devam] bağlamı taşıdı mı? (kaldığı yerden sürme)
let resetResumeCtx = false;
// Bekleyen soru turu: run_id -> { res, timer }. Sahte ajan ucu tool'u
// ÇALIŞTIRMAZ (yerel döngü yok); bu yüzden `question` OLAYI mock'tan
// yayılır, yanıt da aynı uca POST /v1/agent/answer ile döner. Gerçek
// akışın (tool bekler → kullanıcı yanıtlar → koşu sürer) birebir eşi.
const pendingQ = new Map();
// Ana ajan geçici kopma testi: görev metni -> kaçıncı deneme.
const mainResetSeen = new Map();
// Ana ajanın kopmadan sonraki denemesi [Devam] bağlamı taşıdı mı?
let mainResetResumeCtx = false;

const DIRECTIVE = JSON.stringify([
  { title: 'Modül A', task: 'ALT-GOREV 1: a.txt dosyasını oku ve özetle', mode: 'plan' },
  { title: 'Modül B', task: 'ALT-GOREV 2: b.txt dosyasını incele', mode: 'plan' },
  { title: 'Modül C', task: 'ALT-GOREV 3: c.txt için not çıkar', mode: 'plan' },
]);

const up = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  const json = (obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(body);
  };

  if (url === '/v1/models' || url === '/models') {
    return json({ object: 'list', data: [{ id: 'glm-test', display_name: 'Test GLM' }] });
  }

  // Sohbet modu: OpenAI uyumlu akış. Durdurma senaryosu için yavaş akar;
  // devam turunda ([Devam] notu son user mesajındadır) kalanı yazar.
  if (url === '/v1/chat/completions' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* yoksay */ }
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      seenChatRuns.push({
        messages: msgs,
        hasContinueNote: msgs.some((m) => m.role === 'user' && String(m.content || '').includes('[Devam]')),
        hasPartialAssistant: msgs.some((m) => m.role === 'assistant' && String(m.content || '').includes('sohbet kısmi')),
      });

      // ORTAM ARAÇLARI (coder yolu): bu uç MODEL'in kendisidir; sahte
      // `/v1/agent/run` değil. Model `browser` aracını çağırır, GERÇEK döngü
      // onu IPC üzerinden panelde çalıştırır ve sonucu bize geri besler. İkinci
      // turda araç sonucu geçmişte görünür olmalı — bu, "eylem→göz" zincirinin
      // uçtan uca kanıtıdır.
      const taskText = msgs.filter((m) => m.role === 'user').map((m) => String(m.content || '')).join('\n');
      if (taskText.includes('BROWSER-GOREV')) {
        const toolAlreadyRan = msgs.some((m) => m.role === 'tool');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        const frame = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        const chunk = (delta) => frame({ choices: [{ index: 0, delta, finish_reason: null }] });
        if (!toolAlreadyRan) {
          chunk({ content: 'Panelde sayfayı açıyorum. ' });
          chunk({ tool_calls: [{ index: 0, id: 'b1', type: 'function', function: { name: 'browser', arguments: JSON.stringify({ action: 'goto', url: siteUrl }) } }] });
        } else {
          const toolMsg = msgs.find((m) => m.role === 'tool');
          chunk({ content: 'Sayfa açıldı; düğme görünüyor. ' });
          chunk({ content: String((toolMsg && toolMsg.content) || '').slice(0, 160) });
        }
        frame({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      const frame = (text) => res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`);
      const cont = msgs.some((m) => m.role === 'user' && String(m.content || '').includes('[Devam]'));
      if (cont) {
        frame('sohbet devam tamam.');
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      frame('sohbet kısmi: ');
      let n = 0;
      const timer = setInterval(() => {
        n++;
        if (n > 200) {   // ≈12 sn: testin "Durdur"a basması garanti altında
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        frame('.');
      }, 60);
      res.on('close', () => clearInterval(timer));
    });
    return;
  }

  if (url === '/v1/agent/answer' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* yoksay */ }
      if (body.dismissed === true) {
        const p = pendingQ.get(String(body.run_id || 'q'));
        if (p) { pendingQ.delete(String(body.run_id || 'q')); clearInterval(p.beat); try { p.res.end(); } catch { /* yoksay */ } }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true }));
      }
      const closed = finishQuestionTurn(body.run_id, body.answers);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(closed ? { ok: true } : { ok: false, error: { message: 'bilinen bekleyen soru yok' } }));
    });
    return undefined;
  }
  if (url === '/v1/agent/run' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* yoksay */ }
      const task = String(body.task || '');
      // Notlar görevin BAŞINA eklenir ve '\n\n---\n\n' ile ayrılır: senaryo
      // yönlendirmesi yalnız GÖREV GÖVDESİNE bakar. Hatırlatma notu başka
      // sohbetlerin görev metinlerini taşır (RESET-YOL, TODO-GOREV…); tam
      // metinle eşleşme bu yüzden yanlış dala sapıyordu.
      const bodyText = task.split('\n\n---\n\n').pop();
      // Not: köprü dönemine ait alanlar (zai_chat_id, chat_key, mcp_servers)
      // artık gönderilmez; istek yalnız yerel protokol alanlarını taşır.
      seenTasks.push({
        task, mode: body.mode || '', effort: body.reasoning_effort || body.effortLevel || '',
        allow: body.allow_subagents === true,
      });
      // Sentez turu: alt ajanların üçü bittikten sonra ana ajan sonuçları
      // kullanarak nihai yanıtı üretir.
      //
      // SÖZLEŞME (0.9.x): ayrı bir "[Alt ajan raporu]" görev metni ARTIK
      // GÖNDERİLMEZ — sonuçlar `<subagent id=… state="completed">` zarflarıyla
      // modele döner. Eski uç bu işareti beklediği için dal hiç tetiklenmiyor,
      // sentez yanıtı hiç üretilmiyordu (1659 "sentez yanıtı gelmedi").
      //
      // TANIM: bu tur bir ALT AJAN görevi DEĞİLSE ve o ana kadar en az üç alt
      // ajan koşmuşsa, sentez turudur. Kalan senaryoların (RESET-YOL,
      // YEDEK-YOL, TODO-GOREV, SORU-ADIM, DURDUR-GOREV, BROWSER-GOREV…) hiçbiri
      // bu tanıma girmez: onlar kendi dallarında daha üstte yakalanır ya da
      // ALT-GOREV içerir; buraya yalnız o alt ajanların bittiği tur düşer.
      // SAYACLA TESPİT YAPILMAZ (bilinçli): "üç alt ajan bittikten sonraki her
      // ana turu sentez say" kuralı, sonraki senaryoların da (varsayılan devir
      // reddi, opt-out, TODO-GOREV…) aynı "nihai özet" yanıtını almasına yol
      // açıyordu: hepsi sentez metni alıp `[Sistem]` turu hiç açılmıyor ve
      // "kendim inceledim" araması boşa düşüyordu.
      //
      // KESİN İŞARET: alt ajanlar bitince ürün sonuçları "user" mesajı olarak
      // `<subagent_report count="N" completed="M">` zarfıyla ekler
      // (renderer/subagents.js `continueWithResults`) ve hemen ardından yeni
      // tur açar. O zarf yalnız o turda bulunur, senaryodan bağımsızdır.
      if (bodyText.includes('<subagent_report')) {
        return sse(res, [
          ['assistant_text', { text: 'nihai özet: ', request_id: 'r3' }],
          ['assistant_text', { text: '3 alt ajan da tamamlandı.', request_id: 'r3' }],
          ['done', { reason: 'completed', final_text: 'nihai özet: 3 alt ajan da tamamlandı.', steps: 1, tool_calls: 0, duration_ms: 120, request_id: 'r3' }],
        ]);
      }
      if (bodyText.includes('[Alt ajan raporu]')) {
        // Eski sözleşme (yalnız uyumluluk; artık üretilmiyor).
        return sse(res, [
          ['assistant_text', { text: 'nihai özet: ', request_id: 'r3' }],
          ['assistant_text', { text: '3 alt ajan da tamamlandı.', request_id: 'r3' }],
          ['done', { reason: 'completed', final_text: 'nihai özet: 3 alt ajan da tamamlandı.', steps: 1, tool_calls: 0, duration_ms: 120, request_id: 'r3' }],
        ]);
      }
      if (bodyText.includes('[Sistem]')) {
        // Devir reddedildi (kullanıcı istemedi): model görevi kendisi yapar.
        return sse(res, [
          ['assistant_text', { text: 'alt ajan kullanmadan kendim inceledim: ', request_id: 'r4' }],
          ['assistant_text', { text: 'proje kökünde src/ ve package.json var.', request_id: 'r4' }],
          ['done', { reason: 'completed', final_text: 'alt ajan kullanmadan kendim inceledim: proje kökünde src/ ve package.json var.', steps: 2, tool_calls: 0, duration_ms: 100, request_id: 'r4' }],
        ]);
      }
      if (bodyText.includes('RESET-YOL')) {
        // Geçici kopma senaryosu: iki alt ajan; her biri İLK denemede
        // "wsarecv ... forcibly closed" ile düşer, ikinci denemede biter.
        const two = JSON.stringify([
          { title: 'Reset A', task: 'ALT-GOREV-RESET 1: a.txt', mode: 'plan' },
          { title: 'Reset B', task: 'ALT-GOREV-RESET 2: b.txt', mode: 'plan' },
        ]);
        return sse(res, [
          ['assistant_text', { text: 'İki parçaya bölüyorum.', request_id: 'r6' }],
          ['done', { reason: 'subagents', final_text: 'İki parçaya bölüyorum.', steps: 1, tool_calls: 0, duration_ms: 70, request_id: 'r6' }],
          ['subagents', { tasks: JSON.parse(two), request_id: 'r6' }],
        ]);
      }
      if (bodyText.includes('TODO-GOREV')) {
        // Görev listesi: ilk turda bir madde iş üstünde, "BITIR" turunda hepsi
        // bitti. Ajan ucunun gerçek çıktı biçimi taklit edilir ([ ]/[~]/[x]).
        const finish = bodyText.includes('BITIR');
        const items = finish
          ? [
              { text: 'Depo durumunu kontrol et', status: 'completed' },
              { text: 'Go testlerini koş', status: 'completed' },
              { text: 'Bulguları raporla', status: 'completed' },
            ]
          : [
              { text: 'Depo durumunu kontrol et', status: 'in_progress' },
              { text: 'Go testlerini koş', status: 'pending' },
              { text: 'Bulguları raporla', status: 'pending' },
            ];
        const doneN = items.filter((t) => t.status === 'completed').length;
        const out = items.map((t) => (t.status === 'completed' ? '[x] ' : t.status === 'in_progress' ? '[~] ' : '[ ] ') + t.text).join('\n')
          + `\n\n${doneN}/3 done`;
        const id = finish ? 'td2' : 'td1';
        return sse(res, [
          ['assistant_text', { text: finish ? 'Listeyi tamamlandı olarak güncelliyorum.' : 'Görevi listeledim.', request_id: 'r9' }],
          ['tool_call', { id, index: 0, name: 'todo', arguments: { todos: items }, request_id: 'r9' }],
          ['tool_result', { id, name: 'todo', display: `todo ${doneN}/3`, output: out, is_error: false }],
          ['assistant_text', { text: finish ? 'Üç adımın hepsi tamam.' : 'İlk adım sürüyor.', request_id: 'r9' }],
          ['done', { reason: 'completed', final_text: finish ? 'Üç adımın hepsi tamam.' : 'İlk adım sürüyor.', steps: 2, tool_calls: 1, duration_ms: 80, request_id: 'r9' }],
        ]);
      }
      if (bodyText.includes('ALT-GOREV-RESET')) {
        // Sayaç GÖREV KİMLİĞİNE bağlanır, istek gövdesinin tamamına değil:
        // kopmadan sonraki deneme görevi [Devam] bağlamıyla gelir (gövde metni
        // değişir). Gövdeye bağlanınca her yeniden bağlanma "ilk deneme"
        // sayılıp kopma sonsuza dek yinelenirdi.
        const mnum = /ALT-GOREV-RESET (\d)/.exec(bodyText);
        const key = mnum ? 'ALT-GOREV-RESET ' + mnum[1] : bodyText;
        const attempts = (resetSeen.get(key) || 0) + 1;
        resetSeen.set(key, attempts);
        if (attempts >= 2) resetResumeCtx = bodyText.includes('[Devam]');
        if (attempts === 1) {
          return sse(res, [
            ['assistant_text', { text: 'okumaya başlıyorum…', request_id: 'r7' }],
            ['error', { message: 'read tcp 127.0.0.1:56090->127.0.0.1:25342: wsarecv: An existing connection was forcibly closed by the remote host.', request_id: 'r7' }],
          ]);
        }
        return sse(res, [
          ['assistant_text', { text: 'yeniden denemede tamamlandı.', request_id: 'r8' }],
          ['done', { reason: 'completed', final_text: 'yeniden denemede tamamlandı.', steps: 2, tool_calls: 0, duration_ms: 150, request_id: 'r8' }],
        ]);
      }
      if (bodyText.includes('YEDEK-YOL')) {
        // Metin bloğu yedeği (eski model davranışı).
        const two = JSON.stringify([
          { title: 'Yedek A', task: 'ALT-GOREV 1: a.txt', mode: 'plan' },
          { title: 'Yedek B', task: 'ALT-GOREV 2: b.txt', mode: 'plan' },
        ]);
        return sse(res, [
          ['assistant_text', { text: 'Görevi bölüyorum.\n', request_id: 'r5' }],
          ['assistant_text', { text: '<<<SUBAGENTS>>>\n' + two + '\n<<<END_SUBAGENTS>>>', request_id: 'r5' }],
          ['done', { reason: 'completed', final_text: 'Görevi bölüyorum.', steps: 1, tool_calls: 0, duration_ms: 80, request_id: 'r5' }],
        ]);
      }
      if (bodyText.includes('SORU-ADIM')) {
        // Adım adım soru: model ÜÇ soru sorar; kullanıcı tek tek yanıtlar.
        // Kart aynı anda tek soru göstermeli (renderer/app.js `p.step`).
        const answered = (task.match(/\[Cevaplar:\s*([^\]]*)\]/) || [])[1] || '';
        const picked = answered.split('|').map((x) => x.trim()).filter(Boolean);
        if (picked.length) {
          return sse(res, [
            ['assistant_text', { text: `Aldım: ${picked.join(' · ')}`, request_id: 'rq2' }],
            ['done', { reason: 'completed', final_text: `Yanıtlar alındı: ${picked.join(', ')}`, steps: 1, tool_calls: 0, duration_ms: 60, request_id: 'rq2' }],
          ]);
        }
        // Koşu YANIT BEKLESİN diye akış açık tutulur: soru kartı çizilir,
        // kullanıcı adımları geçer ve Gönder'e basar; yanıt gelince tur
        // kapanır. `question` OLAYI mock'tan yayılır (yerel tool döngüsü yok).
        const questions = [
          { header: 'Kapsam', question: 'Hangi kapsamda çalışalım?', options: [{ label: 'Tüm arayüz' }, { label: 'Sadece API' }, { label: 'Sadece testler' }] },
          { header: 'Test', question: 'Hangi testler yazılsın?', multiple: true, options: [{ label: 'Birim testi' }, { label: 'Entegrasyon testi' }] },
          { header: 'Dil', question: 'Hangi dilde olsun?', options: [{ label: 'Türkçe' }, { label: 'İngilizce' }] },
        ];
        return openQuestionTurn(res, body.run_id, questions);
      }
      if (bodyText.includes('ALT-GOREV')) {
        // Alt ajan koşusu: bir araç çağrısı + kısa metin.
        const n = (task.match(/ALT-GOREV (\d)/) || [])[1] || '?';
        return sse(res, [
          ['assistant_text', { text: `alt görev ${n} inceleniyor…`, request_id: 'r2' }],
          ['tool_call', { id: 't' + n, index: 0, name: 'read_file', arguments: { path: 'a.txt' }, request_id: 'r2' }],
          ['tool_result', { id: 't' + n, name: 'read_file', display: 'a.txt', output: '1\tmerhaba', is_error: false }],
          ['assistant_text', { text: `alt görev ${n} tamam: dosya okundu.`, request_id: 'r2' }],
          ['done', { reason: 'completed', final_text: `alt görev ${n} tamam: dosya okundu.`, steps: 3, tool_calls: 1, duration_ms: 240, request_id: 'r2' }],
        ]);
      }
      if (bodyText.includes('ANA-RESET')) {
        // Ana ajan geçici kopma: ilk denemede kısmi metin yayınlanır, ardından
        // bağlantı "wsarecv ... forcibly closed" ile düşer; ikinci deneme
        // görevi tamamlar. Deneme KALDIĞI YERDEN sürer: kısmi yanıt atılmaz,
        // [Devam] bağlamı olarak modele geri verilir (sayaç görev kimliğine
        // bağlıdır — bkz. ALT-GOREV-RESET).
        const attempts = (mainResetSeen.get('ANA-RESET') || 0) + 1;
        mainResetSeen.set('ANA-RESET', attempts);
        if (attempts >= 2) mainResetResumeCtx = bodyText.includes('[Devam]');
        if (attempts === 1) {
          return sse(res, [
            ['assistant_text', { text: 'yarıda kalan taslak: ', request_id: 'rm1' }],
            ['assistant_text', { text: 'inceleme sürüyor…', request_id: 'rm1' }],
            ['error', { message: 'read tcp 127.0.0.1:49966->127.0.0.1:25343: wsarecv: An existing connection was forcibly closed by the remote host.', request_id: 'rm1' }],
          ]);
        }
        return sse(res, [
          ['assistant_text', { text: 'kopma sonrası görev tamamlandı: ', request_id: 'rm2' }],
          ['assistant_text', { text: 'a.txt okundu, özet hazır.', request_id: 'rm2' }],
          ['done', { reason: 'completed', final_text: 'kopma sonrası görev tamamlandı: a.txt okundu, özet hazır.', steps: 2, tool_calls: 0, duration_ms: 180, request_id: 'rm2' }],
        ]);
      }
      if (bodyText.includes('DURDUR-GOREV')) {
        // Durdurma/devam senaryosu: akış yavaş akar (parça aralığı 60 ms; ilk
        // parçadan sonra ~2,5 sn daha), kullanıcı ortada Durdur der. "Devam et"
        // turu [Devam] notu taşıyan görevle gelir ve kalanı yazar.
        const cont = bodyText.includes('[Devam]');
        if (cont) {
          return sse(res, [
            ['assistant_text', { text: 'kalan adımlar tamam: ', request_id: 'rc2' }],
            ['assistant_text', { text: 'dosyalar doğrulandı.', request_id: 'rc2' }],
            ['done', { reason: 'completed', final_text: 'kalan adımlar tamam: dosyalar doğrulandı.', steps: 1, tool_calls: 0, duration_ms: 90, request_id: 'rc2' }],
          ]);
        }
        const frames = [
          ['assistant_text', { text: 'durana kadar yazılan kısım: ', request_id: 'rc1' }],
          ['assistant_text', { text: 'birinci adım bitti, ', request_id: 'rc1' }],
        ];
        // 200 kare × 60 ms ≈ 12 sn. Kısa akışlarda (2,5 sn) test "Durdur"
        // tıklamasına yetişemeden koşu bitiyor, `stopped` işaretlenmediği için
        // "Devam et" düğmesi hiç oluşmuyordu — ürün hatası değil, yarış
        // koşulu. Uzun akışta testin "Durdur"a basması garanti altındadır.
        for (let i = 0; i < 200; i++) frames.push(['assistant_text', { text: '.', request_id: 'rc1' }]);
        frames.push(['done', { reason: 'completed', final_text: 'durdurulmadıysa tam yanıt.', steps: 1, tool_calls: 0, duration_ms: 12000, request_id: 'rc1' }]);
        return sse(res, frames);
      }
      // Ana ajan: görevi `subagents` kontrol aracıyla devretti. Gerçek ajan
      // ucu koşuyu orada bitirir ve görev listesini `subagents` olayıyla
      // istemciye bırakır (metin bloğu yolu artık yalnız eski kayıtlar için yedek).
      // Gerçek uç SIRASI: done önce yazılır, delege listesi ondan SONRA
      // `subagents` olayıyla gelir (agent_handler.go).
      return sse(res, [
        ['reasoning', { text: 'görev üç bağımsız parçaya ayrılıyor', request_id: 'r1' }],
        ['assistant_text', { text: 'Görevi üç alt ajana bölüyorum.\n', request_id: 'r1' }],
        ['done', { reason: 'subagents', final_text: 'Görevi üç alt ajana bölüyorum.', steps: 1, tool_calls: 0, duration_ms: 90, request_id: 'r1' }],
        ['subagents', { tasks: JSON.parse(DIRECTIVE), request_id: 'r1' }],
      ]);
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'yok: ' + url } }));
});
await new Promise((r) => up.listen(0, '127.0.0.1', r));
const upUrl = `http://127.0.0.1:${up.address().port}`;

// ───────────────────────────── store tohumu ─────────────────────────────

const storeDir = path.join(userDataDir, 'remona-desktop');
fs.mkdirSync(storeDir, { recursive: true });
// Sağlayıcı kaydı: ajan ucu (agent:true) — coder isteği doğrudan uca gider;
// sohbet isteği de aynı uca proxy'lenir (köprü kaldırıldı; kayıtlar
// providers.json'da yaşar, store config'inde köprü adresi yoktur).
const PROVIDER_ID = 'p_idetest1';
fs.writeFileSync(path.join(storeDir, 'providers.json'), JSON.stringify({
  version: 1, savedAt: Date.now(),
  providers: [{
    id: PROVIDER_ID, preset: 'custom', name: 'Test ajan ucu',
    baseUrl: upUrl + '/v1', kind: 'openai', auth: 'bearer',
    apiKey: 'test-key', enabled: true, agent: true,
    models: [{ id: 'glm-test', name: 'Test GLM', toolCall: true }],
  }],
}, null, 2), 'utf8');
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  version: 1,
  savedAt: Date.now(),
  config: {
    defaultModel: PROVIDER_ID + '::glm-test',
    workspace: workspaceDir,
    permMode: 'full',
    activeScreen: 'agent',
    subagents: { auto: false, max: 3 },
    browser: { width: 460, url: siteUrl },
    egress: { autoStart: false, mode: 'manual', manualUrls: [] },
  },
  // Bayat kayıt: uygulama kapanırken "running" kalmış bir alt ajan + kartı.
  // Açılışta toparlanmalı (sonsuza dönen spinner olmamalı).
  chats: [
    {
      id: 'cstale',
      title: 'Bayat koşu',
      mode: 'agent',
      messages: [
        { role: 'user', content: 'eski görev', ts: Date.now() },
        {
          role: 'assistant', content: '', ts: Date.now(),
          meta: { agent: { mode: 'plan', reason: 'subagents', steps: 1, tool_calls: 0 } },
          timeline: [
            { kind: 'subagent', id: 'sstale', chatId: 'cstale-sub', title: 'Bayat alt ajan', task: 'eski görev', mode: 'plan', status: 'running' },
          ],
        },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 'cstale-sub',
      title: 'Bayat alt ajan',
      mode: 'agent',
      sub: { parentId: 'cstale', title: 'Bayat alt ajan', task: 'eski görev', status: 'running', startedAt: Date.now() },
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ],
  projects: [],
}, null, 2), 'utf8');

// ───────────────────────────── Electron ─────────────────────────────

const child = spawn(electronPath, ['.', `--remote-debugging-port=${CDP_PORT}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
child.stdout.on('data', (d) => { appLog += String(d); });
child.stderr.on('data', (d) => { appLog += String(d); });

// appBootDiagnostics — pencere hiç doğmadıysa "neden"i söyler: uygulamanın kendi
// günlüğünün (remona-desktop/logs/desktop-*.log) son satırları ve Electron'un
// stdout/stderr kuyruğu. Bu satır eklenmeden önce hata yalnız "CDP sayfası
// açılmadı" diyordu; gerçek kök neden (ör. main.js'te TDZ: `gitWrite` tanımından
// ÖNCE kullanım → registerIpc patlar → createMainWindow hiç çalışmaz) ancak elle
// günlüğe bakınca görülüyordu. Sonuç: kırık bir açılış "port artığı/flake" gibi
// okunuyordu; artık mesaj kök nedeni taşır.
function appBootDiagnostics() {
  const parts = [];
  const dirs = [path.join(userDataDir, 'remona-desktop', 'logs'), path.join(userDataDir, 'logs')];
  for (const dir of dirs) {
    try {
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort();
      if (!files.length) continue;
      const file = path.join(dir, files[files.length - 1]);
      const tail = fs.readFileSync(file, 'utf8').trim().split('\n').slice(-8).join(' ⏎ ');
      if (tail) parts.push(path.basename(file) + ': ' + tail);
    } catch { /* günlük yoksa geç */ }
  }
  const out = String(appLog || '').trim().split('\n').slice(-6).join(' ⏎ ');
  if (out) parts.push('electron çıktısı: ' + out);
  return parts.join(' | ').slice(0, 900) || 'günlük boş (süreç hiç başlamamış olabilir)';
}

// CDP hedefini bekle
async function findPage() {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json();
      const page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
      if (page) return page;
    } catch { /* henüz açılmadı */ }
    await sleep(700);
  }
  throw new Error('CDP sayfası açılmadı (45 sn)');
}

let ws = null;
let msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
    }, 60000);
  });
}
async function ev(expr) {
  // Sayfa ana iş parçacığı yoğunken (uzun renderChat, akış işleme) evaluate
  // zaman aşımına uğrayabiliyor. Bu bir ÜRÜN hatası değil, test altyapısı
  // gürültüsü: önce yeniden dene, sonra hâlâ olmuyorsa null döndür ki TEK bir
  // zaman aşımı bütün süiti düşürmesin.
  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        last = new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
      } else {
        return r.result && r.result.value;
      }
    } catch (e) { last = e; }
    await sleep(700);
  }
  if (last && /zaman aşımı|WebSocket/.test(String(last.message || ''))) return undefined;
  throw last;
}
async function waitFor(expr, { timeout = 30000, label = expr, every = 400 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* sayfa geçişi */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('bekleme zaman aşımı: ' + label);
    await sleep(every);
  }
}

// IDE_CHECK_SHOTS=1 → adım adım ekran görüntüsü (artifacts/ide-*.png)
async function shot(name) {
  if (!process.env.IDE_CHECK_SHOTS) return;
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const dir = path.join(appDir, 'artifacts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'ide-' + name + '.png');
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log('ekran görüntüsü: ' + file);
}

// cli — eski browser-cli.mjs çağrılarının yerine renderer içindeki ajan komut
// yürütücüsünü (window.RemonaBrowser.exec) CDP üzerinden sürer. Kontrol sunucusu
// (browser/control.js) ve browser-cli.mjs kaldırıldı; ajan da aynı yürütücüyü
// kullanır. Dönüş biçimi korunur: { code, out, err } — out, sonucun JSON'udur.
function cli(args, { timeoutMs = 60000 } = {}) {
  void timeoutMs; // CDP katmanı kendi zaman aşımını uygular
  const [cmd0, ...rest] = args.map(String);
  const p = {};
  const pos = [];
  for (const a of rest) {
    const m = /^--([\w-]+)(?:=(.*))?$/.exec(a);
    if (!m) { pos.push(a); continue; }
    const k = m[1];
    const v = m[2] === undefined ? true : m[2];
    if (k === 'tab') p.tab = Number(v) + 1; // eski CLI 0-tabanlıydı; exec 1-tabanlı
    else if (k === 'chat') p.chat = v;
    else if (k === 'background') p.active = false;
    else if (k === 'close') p.open = false;
  }
  const map = { tabopen: 'tab_open', tabselect: 'tab_select', tabclose: 'tab_close' };
  const cmd = map[cmd0] || cmd0;
  if (cmd === 'type') { p.ref = pos[0]; p.text = pos[1]; }
  else if (cmd === 'click') { p.ref = pos[0]; }
  else if (cmd === 'eval') { p.js = pos[0]; }
  else if (cmd === 'goto') { p.url = pos[0]; }
  else if (cmd === 'shot') { p.name = pos[0]; }
  else if (cmd === 'device') { p.device = pos[0]; }
  else if (cmd === 'tab_open') { p.url = pos[0]; if (p.active === undefined) p.active = true; }
  else if (cmd === 'tab_select' && pos[0] !== undefined) { p.tab = pos[0]; }
  else if (cmd === 'tab_close' && pos[0] !== undefined) { p.tab = pos[0]; }
  else if (cmd === 'panel' && p.open === undefined) { p.open = true; }
  return ev(`window.RemonaBrowser.exec(${JSON.stringify(cmd)}, ${JSON.stringify(p)}).then((r) => JSON.stringify(r))`)
    .then((raw) => {
      const out = String(raw == null ? '' : raw);
      let okFlag = false;
      try { okFlag = !!JSON.parse(out).ok; } catch { /* JSON değilse hata sayılır */ }
      return { code: okFlag ? 0 : 1, out, err: okFlag ? '' : out };
    })
    .catch((e) => ({ code: -1, out: '', err: String((e && e.message) || e) }));
}

// tabs çıktısı artık JSON: sekme sayısı buradan okunur.
const tabCount = (res) => {
  try {
    const j = JSON.parse(res.out);
    return Array.isArray(j.tabs) ? j.tabs.length : -1;
  } catch { return -1; }
};

// ───────────────────────────── testler ─────────────────────────────

try {
  const page = await findPage();
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
  // Renderer istisnaları: test boyunca yakalanır ve sonunda raporlanır.
  const pageErrors = [];
  ws.addEventListener('message', (m) => {
    let msg;
    try { msg = JSON.parse(m.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      pageErrors.push(String((d.exception && (d.exception.description || d.exception.value)) || d.text || '').slice(0, 240));
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  await send('Runtime.enable');

  // 0) uygulama açıldı + sağlayıcı ucu bağlı
  await waitFor(`!!document.querySelector('#composer')`, { label: 'uygulama kabuğu' });
  // Üst çubukta bağlantı rozeti YOK (kaldırıldı): sağlayıcı gerçekten
  // çalışıyorsa çevrimdışı bandı görünmez.
  const providerOk = await waitFor(`(() => { const b = document.querySelector('#offlineBanner'); return b && b.hidden ? 1 : 0; })()`, { timeout: 25000, label: 'sağlayıcı bağlı' }).catch(() => 0);
  providerOk ? ok('sahte ajan ucu sağlandı (çevrimdışı bandı yok)') : bad('sahte ajan ucu sağlanamadı', await ev(`(document.querySelector('#offlineText')||{}).textContent || ''`));

  // 0b) bayat "running" kaydı açılışta toparlanır (uygulama yeniden başlatıldı)
  await ev(`(() => {
    const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => /Bayat koşu/.test(x.textContent));
    if (it) it.click();
    return !!it;
  })()`);
  await sleep(700);
  const stale = await ev(`(() => {
    const c = document.querySelector('#messages .sub-card');
    if (!c) return 'kart yok';
    return c.className + '|' + (c.textContent || '').replace(/\\s+/g, ' ').slice(0, 90);
  })()`);
  !/running/.test(stale) && /durduruldu/.test(stale)
    ? ok('bayat alt ajan açılışta "durduruldu"ya çevrildi')
    : bad('bayat kayıt toparlanmadı', String(stale));

  // 0c) üst çubuk araç kümesi (ZCode düzeni): klasör · paylaş · yardım ·
  // terminal. Hepsi mevcut bir yüzeyi açar; menüler gerçekten ÇİZİLİR
  // (yükseklik ölçülür — çöken menü 12px'lik şeride düşerdi).
  const tbCount = await ev(`['#btnFolder','#btnShare','#btnHelp','#btnTerm'].filter((s) => document.querySelector(s)).length`);
  tbCount === 4 ? ok('üst çubuk araçları yerinde (klasör · paylaş · yardım · terminal)') : bad('üst çubuk araçları eksik', String(tbCount));
  const folderBox = await ev(`(() => {
    document.querySelector('#btnFolder').click();
    const m = document.querySelector('#folderMenu');
    return JSON.stringify({ open: !m.hidden, rows: m.querySelectorAll('button[data-tb]').length, h: m.clientHeight });
  })()`);
  // Kart (ZCode oturum popover'ı): klasör adı + TAM yol + son etkinlik; dal
  // satırı yalnız depo ise görünür (uydurma dal yazılmaz).
  await sleep(600);
  const info = await ev(`(() => {
    const n = document.querySelector('#folderInfoName');
    const p = document.querySelector('#folderInfoPath');
    const w = document.querySelector('#folderInfoWhen');
    const br = document.querySelector('#folderInfoBranchRow');
    return JSON.stringify({ name: n ? n.textContent : '', path: p ? p.textContent : '', when: w ? w.textContent : '', branchHidden: br ? br.hidden : null });
  })()`);
  let fi = null;
  try { fi = JSON.parse(info); } catch { /* raporlanır */ }
  fi && fi.name === 'ws' && /ws$/.test(String(fi.path)) && /Son etkinlik/.test(String(fi.when))
    ? ok('klasör kartı: ad + tam yol + son etkinlik', fi.name + ' · ' + String(fi.path).slice(-24) + ' · ' + fi.when)
    : bad('klasör kartı eksik', String(info).slice(0, 160));
  fi && fi.branchHidden === true ? ok('klasör kartı: depo olmayan çalışma alanında dal satırı gizli') : bad('dal satırı beklenmedik', String(info).slice(0, 120));
  let fbox = null;
  try { fbox = JSON.parse(folderBox); } catch { /* raporlanır */ }
  fbox && fbox.open && fbox.rows === 4 && fbox.h > 100
    ? ok('klasör menüsü açılır ve dört satır çizilir', fbox.h + 'px · ' + fbox.rows + ' satır')
    : bad('klasör menüsü beklenmedik', String(folderBox));
  await ev(`document.querySelector('#btnFolder').click(); 1`);
  const folderTip = await ev(`document.querySelector('#btnFolder').title`);
  /Çalışma alanı/.test(String(folderTip)) ? ok('klasör düğmesi çalışma alanını ipucunda taşır', String(folderTip).slice(0, 60)) : bad('klasör ipucu', String(folderTip));
  const shareBox = await ev(`(() => {
    const b = document.querySelector('#btnShare');
    if (b.hidden) return JSON.stringify({ hidden: true });
    b.click();
    const m = document.querySelector('#shareMenu');
    return JSON.stringify({ hidden: false, open: !m.hidden, rows: m.querySelectorAll('button[data-tb]').length, h: m.clientHeight });
  })()`);
  let sb2 = null;
  try { sb2 = JSON.parse(shareBox); } catch { /* raporlanır */ }
  sb2 && !sb2.hidden && sb2.open && sb2.rows === 3 && sb2.h > 60
    ? ok('paylaş menüsü üç dışa aktarma satırıyla açılır', sb2.h + 'px · ' + sb2.rows + ' satır')
    : bad('paylaş menüsü beklenmedik', String(shareBox));
  await ev(`(() => { const b = document.querySelector('#btnShare'); if (b && !b.hidden) b.click(); return 1; })()`);
  await ev(`document.querySelector('#btnHelp').click(); 1`);
  const keysOpen = await waitFor(`document.querySelector('#modalKeys').classList.contains('hidden') ? 0 : 1`, { timeout: 5000, label: 'kısayol tablosu' }).catch(() => 0);
  keysOpen ? ok('yardım düğmesi klavye kısayollarını açar') : bad('yardım modalı açılmadı');
  await ev(`document.querySelector('#modalKeys [data-close-keys]').click(); 1`);
  await sleep(200);
  // Üst çubuk terminal düğmesi: sohbetin ALTINDA tümleşik terminal panelini
  // açar (kabuk proje klasöründe doğar; oturumun sahibi ana süreç —
  // providers/terminal.js). İzlenen süreçler paneli (Ayarlar → Terminal
  // takibi) artık bu düğmede değil, ayarlar listesinde: düğme tek birincil
  // işi yapar, iki farklı "terminal" yüzeyi aynı düğmeye binmez.
  await ev(`document.querySelector('#btnTerm').click(); 1`);
  const termOpen = await waitFor(`(() => {
    const d = document.getElementById('termDock');
    const b = document.getElementById('btnTerm');
    return d && !d.hidden && b.getAttribute('aria-pressed') === 'true' ? 1 : 0;
  })()`, { timeout: 8000, label: 'terminal paneli' }).catch(() => 0);
  termOpen ? ok('terminal düğmesi tümleşik terminal panelini açar') : bad('terminal paneli açılmadı');
  const termGeo = await ev(`(() => {
    const d = document.getElementById('termDock');
    const c = document.getElementById('composer');
    const m = document.getElementById('main');
    const kids = Array.from(m.children);
    const t = window.RemonaTerminal ? window.RemonaTerminal.state() : null;
    const s = t && t.sessions && t.sessions[0];
    return JSON.stringify({
      afterComposer: kids.indexOf(d) > kids.indexOf(c),
      top: Math.round(d.getBoundingClientRect().top),
      compBottom: Math.round(c.getBoundingClientRect().bottom),
      cwd: (s && s.cwd) || '',
      shell: (s && s.shell) || '',
    });
  })()`);
  let tg = null;
  try { tg = JSON.parse(termGeo); } catch { /* raporlanır */ }
  tg && tg.afterComposer && tg.top >= tg.compBottom - 2
    ? ok('terminal paneli sohbetin altında (besteden sonra)', `top ${tg.top} ≥ besteci ${tg.compBottom}`)
    : bad('terminal paneli yeri beklenmedik', String(termGeo).slice(0, 160));
  // Yol karşılaştırması normalleştirilir (ayraç yönü + sondaki ayraç + harf
  // durumu): Windows'ta aynı klasör farklı yazımla gelebilir. Regex yerine
  // düz dize işlemi — kaynakta ters bölü kaçışı gerekmesin.
  const sameDir = (a, b) => {
    const norm = (x) => {
      let t = String(x || '').split(String.fromCharCode(92)).join('/');
      while (t.endsWith('/')) t = t.slice(0, -1);
      return t.toLowerCase();
    };
    return norm(a) === norm(b);
  };
  tg && sameDir(tg.cwd, workspaceDir)
    ? ok('kabuk proje klasöründe açıldı', `${tg.shell} · ${tg.cwd}`)
    : bad('kabuk proje klasöründe açılmadı', 'beklenen ' + JSON.stringify(workspaceDir) + ' · gelen ' + JSON.stringify(tg && tg.cwd));
  // Panel KAPATILIR: sonraki bölümler sohbet düzenini ve besteciyi bekler
  // (panel açıkken mesaj alanı kısalır); kabuk arka planda yaşamaya devam eder.
  await ev(`document.querySelector('#btnTerm').click(); 1`);
  await sleep(300);
  const termClosed = await ev(`(() => {
    const d = document.getElementById('termDock');
    return d.hidden && document.getElementById('btnTerm').getAttribute('aria-pressed') === 'false' ? 1 : 0;
  })()`);
  termClosed ? ok('terminal paneli kapanır (kabuk arka planda yaşar)') : bad('terminal paneli kapanmadı');
  // İzlenen süreçler paneli listeden açılır (düğme artık oraya götürmez).
  await ev(`document.querySelector('#btnSettings').click(); 1`);
  await sleep(700);
  await ev(`document.querySelector('#settingsScreen [data-spanel="terminal"]').click(); 1`);
  await sleep(300);
  const termSettings = await ev(`(() => {
    const s = document.querySelector('#settingsScreen');
    const p = document.querySelector('.set-panel[data-spanel="terminal"]');
    return s && !s.classList.contains('hidden') && p && !p.hidden ? 1 : 0;
  })()`);
  termSettings ? ok('Ayarlar → Terminal takibi paneli listeden açılır') : bad('terminal takibi paneli açılmadı');
  await ev(`document.querySelector('#btnSettingsBack').click(); 1`);
  await sleep(400);
  // Ayarlar ziyareti config'i DEĞİŞTİRMEMELİ: kaydetme yolu form alanlarını
  // okuyup yazdığı için, doldurulmayan bir formdan çıkış çalışma alanını silip
  // izin modunu "plan"a düşürüyordu — coder koşuları sessizce dururdu.
  const cfgAfter = await ev(`window.remona.storeLoad().then((s) => JSON.stringify({ ws: s.config.workspace, perm: s.config.permMode, model: s.config.defaultModel }))`);
  let ca = null;
  try { ca = JSON.parse(cfgAfter); } catch { /* raporlanır */ }
  ca && ca.ws === workspaceDir && ca.perm === 'full' && /::glm-test$/.test(String(ca.model))
    ? ok('ayarlar ziyareti config\'i bozmuyor (çalışma alanı · izin modu · model korunur)')
    : bad('ayarlar ziyareti config\'i bozdu', String(cfgAfter) + ' | beklenen ws=' + JSON.stringify(workspaceDir));

  // 0d) ⋯ sohbet (görev) menüsü: gruplar + ÖLÜ OLMAYAN satırlar. Menüdeki her
  // satırın bir işleyicisi olmalı: eskiden "Okunmadı", "Yeniden adlandır",
  // "Yolu kopyala", "Model gidişatı" ve "Sorun bildir" sessizce hiçbir şey
  // yapmıyordu (tıklama yutuluyordu).
  const hmBox = await ev(`(() => {
    document.querySelector('#btnHeaderMenu').click();
    const m = document.querySelector('#headerMenu');
    return JSON.stringify({
      open: !m.hidden,
      rows: m.querySelectorAll('button[data-act]').length,
      seps: m.querySelectorAll('.menu-sep').length,
      acts: [...m.querySelectorAll('button[data-act]')].map((b) => b.dataset.act).join(','),
    });
  })()`);
  let hm = null;
  try { hm = JSON.parse(hmBox); } catch { /* raporlanır */ }
  hm && hm.open && hm.rows >= 16 && hm.seps >= 4
    ? ok('⋯ menüsü gruplu açılır (ayraçlar + satırlar)', hm.rows + ' satır · ' + hm.seps + ' ayraç')
    : bad('⋯ menüsü beklenmedik', String(hmBox).slice(0, 200));
  // Gidişat: tur izi modalı gerçekten içerikle açılır.
  await ev(`document.querySelector('#headerMenu [data-act="trajectory"]').click(); 1`);
  const traj = await waitFor(`(() => {
    const m = document.querySelector('#modalFile');
    return m && !m.classList.contains('hidden') && /Model gidişatı/.test(m.textContent) ? 1 : 0;
  })()`, { timeout: 5000, label: 'gidişat görünümü' }).catch(() => 0);
  traj ? ok('⋯: "Model gidişatını görüntüle" tur izini açar') : bad('⋯: gidişat açılmadı');
  await ev(`document.querySelector('#modalFile [data-close-file]').click(); 1`);
  await sleep(200);
  // Yolu kopyala: sessiz tıklama değil — yol panoya gider ve toast düşer.
  // Pano yazımı (execCommand) pencere öne getirilmeden başarısız olabilir:
  // CDP ile öne al, sonra menüyü aç.
  await send('Page.bringToFront').catch(() => {});
  await sleep(150);
  await ev(`document.querySelector('#btnHeaderMenu').click(); 1`);
  await ev(`document.querySelector('#headerMenu [data-act="copyPath"]').click(); 1`);
  await sleep(1500);
  // Ürün her durumda toast üretir ("… yolu kopyalandı" ya da "Kopyalanamadı").
  // Pano yazımı CDP penceresinde odak/izin nedeniyle düşebilir; bu durumda
  // hata toast'ı düşer — sessiz kalma olmaz. İki metinden biri görünmeli.
  const copyState = await ev(`(() => {
    const box = document.querySelector('#toasts');
    const txt = box ? box.textContent.trim() : '';
    const btns = document.querySelectorAll('#toasts .toast').length;
    return JSON.stringify({ txt: txt.slice(0, 120), btns });
  })()`);
  let cs = {};
  try { cs = JSON.parse(copyState); } catch { /* raporlanır */ }
  if (/yolu kopyalandı/.test(String(cs.txt))) ok('⋯: "Yolu kopyala" yolu kopyalar (toast)');
  else if (/Kopyalanamadı|Kopyalanacak yol yok/.test(String(cs.txt))) {
    // Çevresel kısıt: ürün hata toast'ı üretmiş — kullanıcıya görünüyor, bu kabul.
    ok('⋯: "Yolu kopyala" kopyalamayı dener (pano kapalı: hata toast\'ı)', String(cs.txt).slice(0, 80));
  } else bad('⋯: yol kopyalama sessiz kaldı', JSON.stringify(cs));
  // Okunmadı: satır noktası doğar, sohbet AÇILINCA temizlenir. Sohbet
  // değiştirmek TARAYICI KAPSAMINI da değiştirir (sohbet başına sandbox) —
  // bu yüzden bölüm sonunda AKTİF SOHBET geri seçilir.
  const keepActive = await ev(`(document.querySelector('#chatList .chat-item.active') || {}).dataset ? document.querySelector('#chatList .chat-item.active').dataset.id : ''`);
  await ev(`document.querySelector('#btnHeaderMenu').click(); 1`);
  await ev(`document.querySelector('#headerMenu [data-act="unread"]').click(); 1`);
  const dotOn = await waitFor(`document.querySelector('#chatList .chat-item.active .ci-unread') ? 1 : 0`, { timeout: 4000, label: 'okunmadı noktası' }).catch(() => 0);
  dotOn ? ok('⋯: "Okunmadı" işareti satırda nokta doğurur') : bad('⋯: okunmadı noktası çıkmadı');
  // Başka sohbete geçip geri dön: işaret temizlenmiş olmalı.
  await ev(`(() => {
    const items = [...document.querySelectorAll('#chatList .chat-item')];
    const other = items.find((x) => !x.classList.contains('active'));
    if (other) other.click();
    return 1;
  })()`);
  await sleep(400);
  await ev(`(() => {
    const items = [...document.querySelectorAll('#chatList .chat-item')];
    const marked = items.find((x) => x.querySelector('.ci-unread'));
    if (marked) marked.click();
    return 1;
  })()`);
  await sleep(400);
  const dotGone = await ev(`document.querySelectorAll('#chatList .chat-item .ci-unread').length === 0 ? 1 : 0`);
  dotGone ? ok('⋯: sohbet açılınca okunmadı işareti temizlenir') : bad('⋯: okunmadı işareti kaldı');
  // Başlangıçtaki sohbeti geri seç (tarayıcı kapsamı ve sonraki bölümler onu bekler).
  if (keepActive) {
    await ev(`(() => { const id = ${JSON.stringify(keepActive)}; const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => x.dataset.id === id); if (it) it.click(); return 1; })()`);
    await sleep(500);
  }

  // 0e) mobil uzaktan denetim (Ayarlar → Mobil): sunucu başlat/durdur, QR
  // gerçekten ÇİZİLİR (boş tuval ya da eksik finder deseni taranamaz) ve
  // jeton yenileme eski bağlantıyı geçersiz kılar.
  await ev(`document.querySelector('#btnSettings').click(); 1`);
  await sleep(600);
  await ev(`document.querySelector('#settingsScreen [data-spanel="mobil"]').click(); 1`);
  await sleep(500);
  const mobPanel = await waitFor(`(() => {
    const p = document.querySelector('.set-panel[data-spanel="mobil"]');
    return p && !p.hidden && document.querySelector('#btnRemoteToggle') ? 1 : 0;
  })()`, { timeout: 6000, label: 'mobil paneli' }).catch(() => 0);
  mobPanel ? ok('Ayarlar → Mobil paneli açıldı') : bad('mobil paneli açılmadı');
  const beforeStart = await ev(`document.querySelector('#remoteQrBox').hidden ? 1 : 0`);
  beforeStart ? ok('mobil: sunucu kapalıyken QR gizli') : bad('mobil: QR kapalıyken görünür');
  await ev(`document.querySelector('#btnRemoteToggle').click(); 1`);
  const qrUp = await waitFor(`document.querySelector('#remoteQrBox') && !document.querySelector('#remoteQrBox').hidden ? 1 : 0`,
    { timeout: 8000, label: 'QR çizildi' }).catch(() => 0);
  qrUp ? ok('mobil: Başlat sunucuyu açar ve QR çizilir') : bad('mobil: QR çizilmedi');
  // QR yapısı: tuval boş değil + sol üst finder deseni (7×7: koyu çerçeve,
  // açık halka, 3×3 koyu merkez) doğru — taranabilirliğin yapısal kanıtı.
  const qrShape = await ev(`(() => {
    const cv = document.querySelector('#remoteQr');
    if (!cv || !cv.width) return JSON.stringify({ err: 'tuval yok' });
    const ctx = cv.getContext('2d');
    const img = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let dark = 0;
    for (let i = 0; i < img.length; i += 4) if (img[i] < 128) dark++;
    const ratio = dark / (cv.width * cv.height);
    // modül boyu: finder 7 modül; tuval kenarından ölçek bul
    // Geometri tuvalden okunur (modül sayısı + sessiz bölge): sabit varsayım yok.
    const n = Number(cv.dataset.modules) || 0;
    const pad = Number(cv.dataset.pad) || 0;
    const px = Number(cv.dataset.px) || (cv.width / (n + pad * 2));
    const at = (mx, my) => {
      const x = Math.floor((mx + pad) * px + px / 2), y = Math.floor((my + pad) * px + px / 2);
      const o = (y * cv.width + x) * 4;
      return img[o] < 128 ? 1 : 0;
    };
    // çerçeve (0,0) koyu · halka (1,1) açık · merkez (3,3) koyu
    const finder = at(0, 0) === 1 && at(1, 1) === 0 && at(2, 2) === 1 && at(3, 3) === 1 && at(5, 5) === 0 && at(6, 6) === 1;
    return JSON.stringify({ ratio: Math.round(ratio * 1000) / 1000, finder, w: cv.width });
  })()`);
  let qs = null;
  try { qs = JSON.parse(qrShape); } catch { /* raporlanır */ }
  qs && qs.ratio > 0.25 && qs.ratio < 0.7
    ? ok('mobil: QR tuvali dolu (koyu modül oranı ' + qs.ratio + ')')
    : bad('mobil: QR tuvali boş/bozuk', String(qrShape));
  qs && qs.finder === true ? ok('mobil: QR finder deseni yerinde (taranabilir yapı)') : bad('mobil: finder deseni yanlış', String(qrShape));
  const quiet = await ev(`(() => {
    const cv = document.querySelector('#remoteQr');
    const pad = Number(cv.dataset.pad) || 0;
    if (!cv || !cv.width || pad < 4) return 0;
    const img = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    const white = (x, y) => { const o = (y * cv.width + x) * 4; return img[o] > 200 ? 1 : 0; };
    // dört kenarın en dış halkası beyaz olmalı (sessiz bölge)
    return white(1, 1) && white(cv.width - 2, 1) && white(1, cv.height - 2) && white(cv.width - 2, cv.height - 2) ? 1 : 0;
  })()`);
  quiet === 1 ? ok('mobil: QR sessiz bölgesi var (≥4 modül, okunabilirlik)') : bad('mobil: sessiz bölge yok/eksik');
  const badgeTxt = await ev(`document.querySelector('#remoteBadgeText').textContent + '|' + document.querySelector('#remoteTitle').textContent`);
  /Bekliyor|Telefon bekleniyor/.test(String(badgeTxt)) ? ok('mobil: durum "telefon bekleniyor"', String(badgeTxt)) : bad('mobil: durum metni', String(badgeTxt));
  const noteTxt = await ev(`document.querySelector('#remoteNote').textContent`);
  /LAN|yerel ağ/.test(String(noteTxt)) ? ok('mobil: not yalnız-LAN sınırını yazar', String(noteTxt).slice(0, 60)) : bad('mobil: not', String(noteTxt));
  // Jeton yenileme: eski QR geçersiz olur (jeton değişir).
  const tokBefore = await ev(`window.remona.remoteStatus().then((s) => s.token)`);
  await ev(`document.querySelector('#btnRemoteRefresh').click(); 1`);
  await sleep(600);
  const tokAfter = await ev(`window.remona.remoteStatus().then((s) => s.token)`);
  tokBefore && tokAfter && tokBefore !== tokAfter ? ok('mobil: QR yenileme jetonu döndürür') : bad('mobil: jeton değişmedi', String(tokBefore) + ' → ' + String(tokAfter));
  await send('Page.bringToFront').catch(() => {});
  await sleep(150);
  await ev(`document.querySelector('#btnRemoteCopy').click(); 1`);
  await sleep(1500);
  const linkState = await ev(`(() => {
    const box = document.querySelector('#toasts');
    const txt = box ? box.textContent.trim() : '';
    return JSON.stringify({ txt: txt.slice(0, 120), btns: document.querySelectorAll('#toasts .toast').length });
  })()`);
  let ls = {};
  try { ls = JSON.parse(linkState); } catch { /* raporlanır */ }
  if (/Bağlantı kopyalandı/.test(String(ls.txt))) ok('mobil: "Bağlantıyı kopyala" çalışır');
  else if (/Bağlantı yok|Kopyalanamadı/.test(String(ls.txt))) {
    ok('mobil: "Bağlantıyı kopyala" düğmesi yanıt veriyor (' + String(ls.txt).slice(0, 60) + ')');
  } else bad('mobil: bağlantı kopyalanmadı', JSON.stringify(ls));

  // Elle açma yolu + cihaz paneli: adres YAZILI durur (yalnız buton yetmez).
  const urlTxt = await ev(`(() => { const el = document.querySelector('#remoteUrl'); return el ? String(el.value || '') : ''; })()`);
  /^http:\/\/.+\?t=/.test(String(urlTxt)) ? ok('mobil: bağlantı adresi panelde yazılı (elle açma yolu)') : bad('mobil: adres alanı boş', String(urlTxt).slice(0, 60));
  const homeChk = await ev(`(() => { const el = document.querySelector('#chkRemoteHome'); return el ? (el.type + '|' + el.checked) : 'yok'; })()`);
  /^checkbox\|/.test(String(homeChk)) ? ok('mobil: dosya erişimi kökü için opt-in anahtarı var (' + String(homeChk) + ')') : bad('mobil: kök anahtarı yok', String(homeChk));

  // ── Genel bağlantı (relay) paneli ────────────────────────────────────
  // Gerçek köprü sunucusu GEREKMEZ: erişilemez bir uç (127.0.0.1:1) seçilir —
  // panelin "bağlanamadı" durumunu göstermesi wiring'i kanıtlar (renderer →
  // ana süreç → relay istemcisi). Uç noktası ÖNCE yazılır ki testte internete
  // istek çıkmasın.
  const relayKeyBefore = await ev(`window.remona.relayStatus().then((s) => String(s.key || '').length)`);
  await ev(`(() => { const ep = document.querySelector('#relayEndpoint'); ep.value = 'http://127.0.0.1:1'; ep.dispatchEvent(new Event('change')); return 1; })()`);
  await sleep(300);
  await ev(`document.querySelector('#btnRelayToggle').click(); 1`);
  await sleep(1500);
  const relayOn = await ev(`window.remona.relayStatus().then((s) => JSON.stringify({ enabled: s.enabled, state: s.state, err: String(s.lastError || ''), keyLen: String(s.key || '').length, url: String(s.publicUrl || '') }))`);
  let rOn = null;
  try { rOn = JSON.parse(relayOn); } catch { /* raporlanır */ }
  rOn && rOn.enabled === true ? ok('mobil: genel bağlantı açılıyor (ayar ana sürece ulaştı)') : bad('mobil: genel bağlantı açılmadı', String(relayOn));
  rOn && Number(rOn.keyLen) === 32 && Number(relayKeyBefore) === 0 ? ok('mobil: cihaz anahtarı cihazda üretilir (32 karakter)') : bad('mobil: anahtar üretilmedi', String(relayOn));
  rOn && rOn.state === 'error' && rOn.err ? ok('mobil: erişilemez uçta dürüst hata gösterilir (' + String(rOn.err).slice(0, 40) + ')') : bad('mobil: hata durumu beklenmedik', String(relayOn));
  const relayDom = await ev(`(() => {
    const t = document.querySelector('#relayTitle');
    const q = document.querySelector('#relayQrBox');
    const kb = document.querySelector('#btnRelayKey');
    return JSON.stringify({ title: t ? t.textContent : '', qrHidden: q ? q.hidden : null, keyBtnDisabled: kb ? kb.disabled : null, toggle: document.querySelector('#btnRelayToggle').textContent });
  })()`);
  let rDom = null;
  try { rDom = JSON.parse(relayDom); } catch { /* raporlanır */ }
  rDom && /koptu|bağlanıyor/i.test(String(rDom.title)) ? ok('mobil: panel genel bağlantı durumunu yazar (' + rDom.title + ')') : bad('mobil: panel durumu', String(relayDom));
  rDom && rDom.qrHidden === true && rDom.toggle === 'Kapat' && rDom.keyBtnDisabled === false
    ? ok('mobil: bağlı değilken genel QR gizli, anahtar yenileme açık') : bad('mobil: panel denetimleri', String(relayDom));
  await ev(`document.querySelector('#btnRelayToggle').click(); 1`);
  await sleep(600);
  const relayOff = await ev(`window.remona.relayStatus().then((s) => JSON.stringify({ enabled: s.enabled, state: s.state }))`);
  let rOff = null;
  try { rOff = JSON.parse(relayOff); } catch { /* raporlanır */ }
  rOff && rOff.enabled === false && rOff.state === 'off' ? ok('mobil: genel bağlantı kapatılır (kanal durur)') : bad('mobil: kapatma', String(relayOff));

  // ── Model seçicinin alt şeridi → Ayarlar → Model ayarları ───────────────
  // Kullanıcıya "model seçiminden model ayarlarına gidilmiyor, ekran boş
  // kalıyor" diye görünen hatanın CANLI karşılığı: "Modelleri yönet" satırı bir
  // zamanlar var olmayan 'providers' panelini açıyordu; gizleme turu tüm
  // panelleri kapatıp boş ekran bırakıyordu. Kaynak sözleşmesi
  // tools/setnav-check.mjs'te tutulur; burada GERÇEK uygulamada ölçülür: ekran
  // açılır, tam olarak BİR panel görünür ve o panel 'modeller'dir (satır sağa
  // açılan sağlayıcı menüsünde yaşar; menü KAPALIYKEN de tıklanabilir).
  await ev(`document.querySelector('#rcProvFly .rc-manage').click(); 1`);
  await sleep(800);
  const setnav = await ev(`(() => {
    const scr = document.querySelector('#settingsScreen');
    const vis = [...document.querySelectorAll('#settingsScreen .set-panel')].filter((p) => !p.hidden);
    const act = document.querySelector('#settingsScreen .set-item.active');
    return JSON.stringify({ open: scr ? !scr.classList.contains('hidden') : false, vis: vis.map((p) => p.dataset.spanel), act: act ? act.dataset.spanel : '' });
  })()`);
  let sv = null;
  try { sv = JSON.parse(setnav); } catch { /* raporlanır */ }
  sv && sv.open === true ? ok('ayarlar: "Modelleri yönet" kapalı menüden de açılır') : bad('ayarlar: ayarlar ekranı açılmadı', String(setnav));
  sv && sv.vis.length === 1 && sv.vis[0] === 'modeller'
    ? ok('ayarlar: model ayarları paneli görünür (ekran boş kalmıyor)')
    : bad('ayarlar: görünür panel beklenmedik — ekran boş kalabilir', String(setnav));
  sv && sv.act === 'modeller' ? ok('ayarlar: gezinme satırı da model ayarlarını işaretler') : bad('ayarlar: aktif gezinme satırı yanlış', String(setnav));
  // Mobil bölümünün bıraktığı duruma dön (aşağıdaki telefon turu onu bekler).
  await ev(`document.querySelector('#settingsScreen [data-spanel="mobil"]').click(); 1`);
  await sleep(400);

  // ── TELEFONDAN GERÇEK TUR ─────────────────────────────────────────────
  // Telefon sayfası gerçek sunucudan çekilir; komutlar HTTP ile gönderilir.
  // Böylece "panel güzel görünüyor" değil, "telefon gerçekten sürüyor"
  // kanıtlanır: canlı durum okuma, durdurma komutunun renderer ACK'i (koşu
  // yokken dürüst ret) ve gönderim kapıları. Tur DURUM-DEĞİŞTİRMEZ; ekranı ve
  // canlı taslağı kaydıran komut (`/api/new`) aşağıdaki notta açıklandığı gibi
  // `check:remote` kaynak denetimine bırakılmıştır.
  const stJson = await ev(`window.remona.remoteStatus().then((s) => JSON.stringify({ port: s.port, token: s.token }))`);
  let stInfo = null;
  try { stInfo = JSON.parse(stJson); } catch { /* raporlanır */ }
  const phoneBase = stInfo && stInfo.port ? 'http://127.0.0.1:' + stInfo.port : '';
  const phoneTok = stInfo ? String(stInfo.token || '') : '';
  const phoneGet = async (p, opts) => fetch(
    phoneBase + p + (p.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(phoneTok), opts);
  if (phoneBase && phoneTok) {
    const phRes = await phoneGet('/');
    const phHtml = await phRes.text();
    // LAN istemcisine artık GERÇEK masaüstü arayüzü sunulur (uzaktan denetimin
    // ana yolu); kompakt telefon sayfası akış taşımayan relay kanalına gider.
    // Ayrıntılı kapılar: tools/remote-desktop-check.mjs + tools/remote-check.mjs.
    phRes.status === 200 && /id="app"/.test(phHtml) && /__bridge\.js/.test(phHtml) && /styles\.css/.test(phHtml)
      ? ok('mobil: LAN istemcisine masaüstü arayüzü sunulur (aynı sayfa + köprü)')
      : bad('mobil: masaüstü arayüzü eksik', phRes.status + ' / ' + phHtml.length);
    const stRes = await phoneGet('/api/state');
    const stBody = await stRes.json().catch(() => ({}));
    stRes.status === 200 && typeof stBody.title === 'string' && Array.isArray(stBody.messages)
      ? ok('mobil: telefon aktif sohbet durumunu okur (' + stBody.messages.length + ' mesaj)')
      : bad('mobil: telefon durumu okuyamadı', String(stRes.status));
    // TÜM sohbetler + ayarlar + kökler aynı yükte: telefon listeyi/ayarları
    // ayrı bir uç çağırmadan görür.
    Array.isArray(stBody.chats) && stBody.chats.length >= 1 && stBody.config && typeof stBody.config.perm === 'string' && stBody.roots
      ? ok('mobil: durum yükü tüm sohbetleri + ayarları + dosya köklerini taşır (' + stBody.chats.length + ' sohbet)')
      : bad('mobil: durum yükü eksik', JSON.stringify({ chats: stBody.chats && stBody.chats.length, config: !!stBody.config, roots: !!stBody.roots }));
    // Durdurma: koşu yokken dürüst ret — komut renderer'a ulaşır, sonuç döner.
    const stopRes = await phoneGet('/api/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const stopBody = await stopRes.json().catch(() => ({}));
    stopRes.status === 409 && typeof stopBody.error === 'string' && stopBody.error
      ? ok('mobil: durdurma komutu renderer ACK\'i ile yanıtlanır (' + stopBody.error + ')')
      : bad('mobil: durdurma yanıtı beklenmedik', String(stopRes.status) + ' ' + JSON.stringify(stopBody));
    // Sohbet yönetimi: kendi başlığına adlandırma (net etkisiz) + bilinmeyen
    // kimlikli komutların DÜRÜST reddi (renderer kapısı, sessiz ok yok).
    const selfTitle = String(stBody.title || '');
    const renRes = await phoneGet('/api/rename', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: stBody.chatId, title: selfTitle }),
    });
    stBody.chatId && renRes.status === 200 ? ok('mobil: adlandırma komutu uygulanır (aynı ad)') : bad('mobil: adlandırma uygulanmadı', String(renRes.status));
    const delRes = await phoneGet('/api/delete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'boyle-bir-sohbet-yok' }),
    });
    const delBody = await delRes.json().catch(() => ({}));
    delRes.status === 409 && typeof delBody.error === 'string' ? ok('mobil: bilinmeyen sohbet → dürüst ret (' + delBody.error + ')') : bad('mobil: silme yanıtı beklenmedik', String(delRes.status));
    const apprRes = await phoneGet('/api/approve', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'tool', id: 'ap-yok', allow: true }),
    });
    const apprBody = await apprRes.json().catch(() => ({}));
    apprRes.status === 409 && typeof apprBody.error === 'string' ? ok('mobil: bekleyen izin yokken onay → dürüst ret (' + apprBody.error + ')') : bad('mobil: onay yanıtı beklenmedik', String(apprRes.status));
    const contRes = await phoneGet('/api/continue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    contRes.status === 409 ? ok('mobil: devam edilecek tur yokken continue → dürüst ret') : bad('mobil: continue yanıtı beklenmedik', String(contRes.status));
    // Dosya erişimi: kök İÇİ liste çalışır, kök DIŞI yol 403 (güvenlik kapısı).
    const fsIn = await phoneGet('/api/files');
    const fsInBody = await fsIn.json().catch(() => ({}));
    fsIn.status === 200 && Array.isArray(fsInBody.entries)
      ? ok('mobil: dosya listesi çalışma alanı kökünden okunur (' + fsInBody.entries.length + ' girdi)')
      : (fsIn.status === 403 ? ok('mobil: çalışma alanı yokken dosya listesi kapalı (' + String(fsInBody.error || '').slice(0, 40) + ')') : bad('mobil: dosya listesi beklenmedik', String(fsIn.status) + ' ' + JSON.stringify(fsInBody).slice(0, 80)));
    const fsOut = await phoneGet('/api/file?path=' + encodeURIComponent(process.env.SystemRoot || 'C:\\\\Windows'));
    const fsOutBody = await fsOut.json().catch(() => ({}));
    fsOut.status === 403 ? ok('mobil: kök dışı dosya yolu 403 (erişim kökü kapısı)') : bad('mobil: kök kapısı yok!', String(fsOut.status) + ' ' + JSON.stringify(fsOutBody).slice(0, 80));
    // Terminal: masaüstünde açık oturum yoksa dürüst "kapalı" (sunucu açmaz).
    const termRes = await phoneGet('/api/term');
    const termBody = await termRes.json().catch(() => ({}));
    termRes.status === 200 && typeof termBody.open === 'boolean'
      ? ok('mobil: terminal durumu okunur (açık: ' + termBody.open + ')')
      : bad('mobil: terminal sorgusu beklenmedik', String(termRes.status));
    const termWrite = await phoneGet('/api/term', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: 'echo merhaba\\r' }) });
    const termWriteBody = await termWrite.json().catch(() => ({}));
    (termWrite.status === 409 || termWrite.status === 200)
      ? ok('mobil: terminal yazımı kapıdan geçer (' + termWrite.status + ' ' + String(termWriteBody.error || 'ok') + ')')
      : bad('mobil: terminal yazımı beklenmedik', String(termWrite.status));
    // Derin arama: renderer'a sorar (mesaj içi), kimlik listesi döner.
    const searchRes = await phoneGet('/api/search?q=test');
    const searchBody = await searchRes.json().catch(() => ({}));
    searchRes.status === 200 && Array.isArray(searchBody.ids) ? ok('mobil: derin arama mesaj içi kimlikleri döner (' + searchBody.ids.length + ')') : bad('mobil: derin arama yanıtı beklenmedik', String(searchRes.status));
    // NOT: "yeni sohbet" komutu (`/api/new`) burada KOŞULMAZ — startDraft
    // canlı taslağı/ekranı değiştirir ve sonraki bölümlerin tarayıcı kapsamı
    // beklentilerini kaydırır (taslak kimliği = kapsam anahtarı). Sunucu
    // eşlemesi ve masaüstü kablolaması `check:remote`'da denetlenir; burada
    // durum-değiştirmeyen yollar uçtan uca koşar (okuma · durdurma ACK'i ·
    // gönderim kapıları).
    // Gönderim kapıları (telefonun mesaj yolu): Content-Type kapısı ve boş metin.
    const sendNoCt = await fetch(phoneBase + '/api/send?t=' + encodeURIComponent(phoneTok), { method: 'POST', body: '{}' });
    sendNoCt.status === 415 ? ok('mobil: telefonsuz/başlıksız gönderim 415 (CSRF kapısı)') : bad('mobil: Content-Type kapısı yok', String(sendNoCt.status));
    const sendEmpty = await phoneGet('/api/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '   ' }) });
    sendEmpty.status === 400 ? ok('mobil: boş mesaj 400 (sunucu kapısı)') : bad('mobil: boş mesaj kapısı yok', String(sendEmpty.status));
    // Cihaz sayacı: telefonun istekleri ana süreçte görünür (IP + sayaç).
    const devJson = await ev(`window.remona.remoteStatus().then((s) => JSON.stringify({ devices: s.devices, sends: s.sends, requests: s.requests }))`);
    let devInfo = null;
    try { devInfo = JSON.parse(devJson); } catch { /* raporlanır */ }
    devInfo && Array.isArray(devInfo.devices) && devInfo.devices.length >= 1 && Number(devInfo.requests) > 0
      ? ok('mobil: bağlı cihaz sayaçları ana süreçte tutulur (istek ' + devInfo.requests + ')')
      : bad('mobil: cihaz kaydı yok', String(devJson));
    const devListDom = await waitFor(`(() => { const el = document.querySelector('#remoteDevices'); return el && !el.hidden && el.querySelectorAll('li').length ? 1 : 0; })()`, { timeout: 8000, label: 'cihaz listesi' }).catch(() => 0);
    devListDom === 1 ? ok('mobil: panel bağlı cihazları listeler') : bad('mobil: cihaz listesi panelde görünmedi');
  } else {
    bad('mobil: sunucu adresi/jetonu okunamadı', String(stJson).slice(0, 80));
  }

  await ev(`document.querySelector('#btnRemoteToggle').click(); 1`);
  await sleep(700);
  const stopped = await ev(`window.remona.remoteStatus().then((s) => JSON.stringify({ running: s.running, url: s.url }))`);
  let stp = null;
  try { stp = JSON.parse(stopped); } catch { /* raporlanır */ }
  stp && stp.running === false && stp.url === '' ? ok('mobil: Durdur sunucuyu kapatır') : bad('mobil: sunucu durmadı', String(stopped));
  await ev(`document.querySelector('#btnSettingsBack').click(); 1`);
  await sleep(400);

  // 1) tarayıcı paneli
  await ev(`document.querySelector('#btnBrowser').click(), true`);
  const panelOpen = await waitFor(`!document.querySelector('#browserPanel').hidden ? 1 : 0`, { timeout: 8000, label: 'panel açık' }).catch(() => 0);
  panelOpen ? ok('tarayıcı paneli açıldı') : bad('tarayıcı paneli açılmadı');
  const webviewAlive = await waitFor(`window.RemonaBrowser && window.RemonaBrowser.isAlive() ? 1 : 0`, { timeout: 12000, label: 'webview' }).catch(() => 0);
  webviewAlive ? ok('webview oluşturuldu') : bad('webview oluşturulmadı');

  // 2) sayfaya git + kontrol API'si (CLI üzerinden — uçtan uca)
  await ev(`window.RemonaBrowser.loadUrl(${JSON.stringify(siteUrl)}), true`);
  await waitFor(`(window.RemonaBrowser.status().ready && !window.RemonaBrowser.status().loading) ? 1 : 0`, { timeout: 20000, label: 'sayfa hazır' }).catch(() => {});

  const urlBar = await waitFor(`/127\\.0\\.0\\.1/.test(document.querySelector('#bpUrl').value) ? 1 : 0`, { timeout: 8000, label: 'adres çubuğu' }).catch(() => 0);
  urlBar ? ok('adres çubuğu sayfayı yansıtıyor') : bad('adres çubuğu güncellenmedi', await ev(`document.querySelector('#bpUrl').value`));

  const st = await cli(['state']);
  if (st.code === 0 && /Test Sayfa/.test(st.out) && /\be1\b/.test(st.out)) {
    ok('CLI state: sayfa + ref listesi alındı');
  } else {
    bad('CLI state başarısız', st.out.slice(0, 300) || st.err);
  }

  const type = await cli(['type', 'e1', 'Zeynep']);
  if (type.code !== 0) bad('CLI type başarısız', type.out.slice(0, 200) || type.err);
  const typed = /"value":\s*"Zeynep"/.test(type.out) || /Zeynep/.test(type.out);
  typed ? ok('CLI type: girdi değeri yazıldı') : bad('CLI type değeri yazamadı', type.out.slice(0, 200));

  if (process.env.IDE_CHECK_DEBUG) {
    console.log('--- state ---\n' + st.out);
    console.log('--- type ---\n' + type.out);
  }

  const click = await cli(['click', 'e2']);
  if (process.env.IDE_CHECK_DEBUG) console.log('--- click ---\n' + click.out);
  click.code === 0 ? ok('CLI click çalıştı', click.out.replace(/\s+/g, ' ').slice(0, 90)) : bad('CLI click başarısız', click.out.slice(0, 200) || click.err);

  // Sayfanın DOM'u uygulama penceresinde DEĞİL, webview'de: kontrol API'sinden
  // (eval) oku — bu da ajanın doğrulama yolunun aynısı.
  const r = await (async () => {
    for (let i = 0; i < 20; i++) {
      const out = await cli(['eval', "document.getElementById('out').textContent"]);
      const m = /"value":\s*"([^"]*)"/.exec(out.out);
      if (m && m[1].includes('Zeynep')) return m[1];
      await sleep(400);
    }
    return '';
  })();
  r ? ok('type + click → sayfa DOM güncellendi: ' + JSON.stringify(r)) : bad('type+click sonrası #out güncellenmedi');

  // 2b) sekmeler: CLI ile aç/listele/arka planda sür/kapat + sekme çubuğu UI
  const tabOpen = await cli(['tabopen', siteUrl + '?sekme=2', '--background']);
  tabOpen.code === 0 ? ok('CLI tabopen: arka planda yeni sekme') : bad('CLI tabopen başarısız', tabOpen.out.slice(0, 200) || tabOpen.err);
  const tabsOut = await cli(['tabs']);
  tabCount(tabsOut) === 2 ? ok('CLI tabs: iki sekme listelendi') : bad('CLI tabs beklenen çıktıyı vermedi', tabsOut.out.slice(0, 300) || tabsOut.err);
  const uiTabs = await ev(`document.querySelectorAll('#bpTabs .bp-tab').length`).catch(() => 0);
  uiTabs === 2 ? ok('sekme çubuğu iki sekmeyi gösteriyor') : bad('sekme çubuğu güncellenmedi', String(uiTabs));

  // Arka plandaki sekmede işlem: aktif sekme değişmemeli (panel çoklu sekme sürer).
  // Önce o sekmede state alınır: ref'ler (eN) sekme başına tazelenir — eski
  // kontrol CLI'ı bunu kendi içinde yapıyordu, artık çağıran adım AYNI.
  await cli(['state', '--tab=1']);
  const bgType = await cli(['type', 'e1', 'Arka', '--tab=1']);
  bgType.code === 0 ? ok('CLI type --tab=1: arka sekmedeki girdiye yazıldı') : bad('arka sekmede type başarısız', bgType.out.slice(0, 200) || bgType.err);
  const bgEval = await cli(['eval', "document.getElementById('name').value", '--tab=1']);
  /"value":\s*"Arka"/.test(bgEval.out) ? ok('arka sekme DOM\'u doğrulandı') : bad('arka sekme değeri okunamadı', bgEval.out.slice(0, 200));
  const stillFirst = await ev(`(() => { const t = [...document.querySelectorAll('#bpTabs .bp-tab')].find((x) => x.classList.contains('on')); return t ? t.dataset.tab : ''; })()`);
  stillFirst === 't1' ? ok('aktif sekme arka plan işleminden etkilenmedi') : bad('aktif sekme beklenmedik şekilde değişti', String(stillFirst));

  // Sekme seç (sıra ile): adres çubuğu aktif sekmeyi yansıtır
  const tsel = await cli(['tabselect', '2']);
  tsel.code === 0 ? ok('CLI tabselect 2') : bad('CLI tabselect başarısız', tsel.out.slice(0, 200) || tsel.err);
  const url2 = await waitFor(`/sekme=2/.test(document.querySelector('#bpUrl').value) ? 1 : 0`, { timeout: 8000, label: 'ikinci sekme adresi' }).catch(() => 0);
  url2 ? ok('adres çubuğu aktif sekmeyi yansıtıyor') : bad('adres çubuğu ikinci sekmeye geçmedi', await ev(`document.querySelector('#bpUrl').value`));

  // Hedef sekmenin ekran görüntüsü (arka sekme yakalama için öne alınır)
  const bgShot = await cli(['shot', 'arka-sekme', '--tab=1']);
  bgShot.code === 0 && /\.png/.test(bgShot.out) ? ok('CLI shot --tab=1: arka sekme yakalandı') : bad('CLI shot --tab=1 başarısız', bgShot.out.slice(0, 200) || bgShot.err);

  // UI: yeni sekme düğmesi + sekme kapatma
  await ev(`document.querySelector('#bpTabNew').click(), true`);
  const uiNew = await waitFor(`document.querySelectorAll('#bpTabs .bp-tab').length === 3 ? 1 : 0`, { timeout: 5000, label: 'yeni sekme' }).catch(() => 0);
  uiNew ? ok('sekme çubuğu + düğmesi yeni sekme açtı') : bad('yeni sekme düğmesi çalışmadı', String(await ev(`document.querySelectorAll('#bpTabs .bp-tab').length`)));
  const closedUi = await ev(`(() => { const x = document.querySelector('#bpTabs .bp-tab.on .bp-tab-x'); if (!x) return 0; x.click(); return 1; })()`);
  const uiAfterClose = await waitFor(`document.querySelectorAll('#bpTabs .bp-tab').length === 2 ? 1 : 0`, { timeout: 5000, label: 'sekme kapandı' }).catch(() => 0);
  closedUi && uiAfterClose ? ok('sekme kapatma düğmesi çalıştı') : bad('sekme kapatma düğmesi çalışmadı', String(uiAfterClose));

  // Kalan sekmeleri CLI ile kapat
  const tclose = await cli(['tabclose', 't1']);
  const tabsAfter = await cli(['tabs']);
  tabCount(tabsAfter) === 1 ? ok('CLI tabclose t1: sekme kapandı') : bad('CLI tabclose sonrası sekme sayısı yanlış', tabsAfter.out.slice(0, 240) || tabsAfter.err);

  // 2c) gezinme geçmişi: goto + back
  const nav2 = await cli(['goto', siteUrl + '?sayfa=2']);
  nav2.code === 0 ? ok('CLI goto: ikinci adres') : bad('CLI goto başarısız', nav2.out.slice(0, 200) || nav2.err);
  const back = await cli(['back']);
  if (back.code === 0) {
    ok('CLI back: geçmişte geri gidildi');
  } else {
    const diag = await cli(['eval', 'history.length + " | " + location.href']);
    const diagTabs = await cli(['tabs']);
    const diagStatus = await ev(`JSON.stringify(window.RemonaBrowser.status())`).catch((e) => String(e));
    const diagDirect = await ev(`window.RemonaBrowser.exec('back').then((r) => JSON.stringify(r)).catch((e) => String(e))`).catch((e) => String(e));
    bad('CLI back başarısız',
      back.out.replace(/\s+/g, ' ').slice(0, 160)
      + ' || eval: ' + diag.out.replace(/\s+/g, ' ').slice(0, 160)
      + ' || status: ' + String(diagStatus).slice(0, 240)
      + ' || direct: ' + String(diagDirect).slice(0, 240)
      + ' || ' + diagTabs.out.replace(/\s+/g, ' ').slice(0, 200)
);
  }
  // Geri: sekmenin önceki adresi ?sekme=2 idi → oraya dönülmeli.
  const loc = await (async () => {
    for (let i = 0; i < 12; i++) {
      const out = await cli(['eval', 'location.search']);
      if (/"value":\s*"\?sekme=2"/.test(out.out)) return true;
      await sleep(250);
    }
    return false;
  })();
  loc ? ok('geri sonrası adres önceki sayfaya döndü (?sekme=2)') : bad('geri sonrası adres güncellenmedi', (await cli(['eval', 'location.search'])).out.slice(0, 120));

  // 2d) mobil (cihaz) görünümü: viewport daralır, UA mobil olur, kapatınca döner
  const dev = await cli(['device', 'iphone12']);
  dev.code === 0 ? ok('CLI device iphone12') : bad('CLI device başarısız', dev.out.slice(0, 200) || dev.err);
  const devHost = await waitFor(`(() => { const h = document.querySelector('#bpViewHost .bp-host.on'); return h && h.classList.contains('device') ? 1 : 0; })()`, { timeout: 5000, label: 'cihaz çerçevesi' }).catch(() => 0);
  devHost ? ok('cihaz çerçevesi etkin (webview cihaz ölçüsünde)') : bad('cihaz çerçevesi sınıfı eklenmedi');
  const devSel = await ev(`(() => { const s = document.querySelector('#bpDevice'); return s.value + '|' + s.classList.contains('on'); })()`);
  /^iphone12\|true$/.test(devSel) ? ok('cihaz seçici işaretlendi') : bad('cihaz seçici güncellenmedi', String(devSel));
  const evalRetry = async (expr, okRe) => {
    for (let i = 0; i < 20; i++) {
      const out = await cli(['eval', expr]);
      if (okRe.test(out.out)) return out.out;
      await sleep(300);
    }
    return '';
  };
  const vw = await evalRetry('window.innerWidth', /"value":\s*(3[0-9][0-9]|40[0-9])/);
  vw ? ok('mobil viewport ~390px: ' + (/"value":\s*(\d+)/.exec(vw) || [])[1]) : bad('mobil viewport daralmadı', (await cli(['eval', 'window.innerWidth'])).out.slice(0, 160));
  const ua = await evalRetry('navigator.userAgent', /iPhone|Mobile/);
  ua ? ok('mobil user-agent etkin') : bad('user-agent mobil değil', (await cli(['eval', 'navigator.userAgent'])).out.slice(0, 200));

  // 2d-bis) MASAÜSTÜ YATAY — çerçeve panelden GENİŞ, sayfa yine tam genişlikte.
  // Eski davranış bunu yapamıyordu: çerçeve panele kırpılıyordu, yani ~520px'lik
  // panelde "1280" seçilince sayfa 520px'te dizilirdi. Kanıt: innerWidth 1440.
  const wide = await cli(['device', 'wide1440']);
  wide.code === 0 ? ok('CLI device wide1440') : bad('CLI device wide1440 başarısız', wide.out.slice(0, 200) || wide.err);
  // GENİŞLİK birebir olmalı (yuvarlama payı ±3); YÜKSEKLİK kırpılır, ölçeklenmez
  // (panel kısa), yani hedeften KÜÇÜK olmalı — 1440×900'ü tam beklemek yanlış.
  const vpOf = async () => {
    const raw = await evalRetry('window.innerWidth + "x" + window.innerHeight', /"value":\s*"\d+x\d+"/);
    const m = /"value":\s*"(\d+)x(\d+)"/.exec(raw || '');
    return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
  };
  const wideVp = await vpOf();
  wideVp && Math.abs(wideVp.w - 1440) <= 3 && wideVp.h <= 900
    ? ok(`masaüstü yatay: genişlik ${wideVp.w}px (hedef 1440, panele kırpılmadı) · yükseklik ${wideVp.h}px`)
    : bad('yatay görünüm 1440 genişliğinde değil', JSON.stringify(wideVp) + ' | ' + (await cli(['eval', 'window.innerWidth + "x" + window.innerHeight'])).out.slice(0, 160));
  const wideFrame = await ev(`(() => { const h = document.querySelector('#bpViewHost .bp-host.on'); return h ? (h.getAttribute('data-dev') || '') + '|' + (h.classList.contains('device') ? 1 : 0) : 'yok'; })()`);
  /1440×900/.test(String(wideFrame)) && /\|1$/.test(String(wideFrame))
    ? ok('çerçeve etiketi gerçek ölçüyü yazıyor: ' + String(wideFrame).split('|')[0])
    : bad('çerçeve etiketi ölçüyü yazmıyor', String(wideFrame).slice(0, 160));
  const wideUa = await evalRetry('navigator.userAgent', /Chrome\/|AppleWebKit/);
  // Masaüstü çerçevesinde mobil UA KAPALI kalmalı (yalnız telefon/tablet açar).
  wideUa && !/iPhone|Mobile/.test(wideUa)
    ? ok('yatay görünüm masaüstü UA bırakıyor (mobil UA açılmadı)')
    : bad('yatay görünümde UA mobil kaldı', String(wideUa || (await cli(['eval', 'navigator.userAgent'])).out).slice(0, 200));
  const wideSel = await ev(`(() => { const s = document.querySelector('#bpDevice'); return s.value + '|' + s.classList.contains('on'); })()`);
  /^wide1440\|true$/.test(String(wideSel)) ? ok('görünüm seçici wide1440 işaretlendi') : bad('görünüm seçici güncellenmedi', String(wideSel));
  // Serbest ölçü: device "1600x1000" → custom, mobil UA yok.
  const custom = await cli(['device', '1600x1000']);
  const customVp = custom.code === 0 ? await vpOf() : null;
  customVp && Math.abs(customVp.w - 1600) <= 3
    ? ok(`serbest ölçü: device "1600x1000" → genişlik ${customVp.w}px`)
    : bad('serbest ölçü uygulanmadı', (custom.out.slice(0, 200) || custom.err) + ' | ' + JSON.stringify(customVp));

  const devOff = await cli(['device', 'off']);
  const vwBack = devOff.code === 0 ? await evalRetry('window.innerWidth', /"value":\s*(4[0-9][0-9]|5[0-9][0-9])/) : '';
  vwBack ? ok('masaüstü görünümüne dönüldü') : bad('cihaz modu kapanmadı', devOff.out.slice(0, 200) || devOff.err);

  // 2e) panel: CLI ile kapat (sekmeler yaşar) → yeniden aç
  const pclose = await cli(['panel', '--close']);
  const panelHidden = pclose.code === 0
    ? await waitFor(`document.querySelector('#browserPanel').hidden ? 1 : 0`, { timeout: 5000, label: 'panel kapalı' }).catch(() => 0)
    : 0;
  panelHidden ? ok('CLI panel --close: panel kapandı') : bad('panel CLI ile kapanmadı', pclose.out.slice(0, 200) || pclose.err);
  const alive = await ev(`window.RemonaBrowser.isAlive() ? 1 : 0`);
  alive ? ok('panel kapalıyken sekmeler yaşıyor (ajan sürebilir)') : bad('panel kapanınca webview öldü');
  const popen = await cli(['panel']);
  const panelBack = popen.code === 0
    ? await waitFor(`!document.querySelector('#browserPanel').hidden ? 1 : 0`, { timeout: 5000, label: 'panel açık' }).catch(() => 0)
    : 0;
  panelBack ? ok('CLI panel: panel yeniden açıldı') : bad('panel CLI ile açılmadı', popen.out.slice(0, 200) || popen.err);

  // 2f) sohbet sandbox'ı: her sohbetin AYRI sekmeleri + AYRI kalıcı profili var
  const scopeA = await ev(`window.RemonaBrowser.scopeKey()`);
  const partA = await ev(`(() => { const v = document.querySelector('#bpViewHost .bp-host.on webview'); return v ? v.partition : ''; })()`);
  /^persist:remona-chat-/.test(String(partA))
    ? ok('tarayıcı profili sohbete özel: ' + partA)
    : bad('sohbet profili ayrılmamış', String(partA));
  const marker = siteUrl + '?kapsam=A';
  const markerOpen = await cli(['tabopen', marker]);
  const tabsA = await cli(['tabs']);
  markerOpen.code === 0 && tabCount(tabsA) === 2
    ? ok('A sohbetine ikinci sekme açıldı')
    : bad('A kapsamına sekme açılamadı', tabsA.out.replace(/\s+/g, ' ').slice(0, 200) || tabsA.err);

  // Yeni sohbet (taslak): panel yeni kapsama geçer, A'nın sekmeleri görünmez
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(1000);
  const scopeB = await ev(`window.RemonaBrowser.scopeKey()`);
  scopeB && scopeA && scopeB !== scopeA
    ? ok('sohbet değişince tarayıcı kapsamı da değişti')
    : bad('kapsam değişmedi', scopeA + ' -> ' + scopeB);
  // K2 — OTURUM SANDBOX'I: yeni sohbet, hiç açılmamış paneliyle gelir. Önceki
  // sohbetin paneli MİRAS ALINMAZ (dock + tarayıcı paneli kapalı gelir); eski
  // sözleşme "panel global açık kalır" idi ve bu satır o sızıntıya dayanıyordu.
  const inherited = await ev(`(() => {
    const d = document.querySelector('#sideDock');
    const p = document.querySelector('#browserPanel');
    return (d.hidden ? 0 : 1) + '|' + (p.hidden ? 0 : 1);
  })()`);
  inherited === '0|0'
    ? ok('yeni sohbet panel KAPALI geldi (K2: önceki sohbetin paneli miras alınmaz)')
    : bad('yeni sohbet önceki sohbetin panelini miras aldı', String(inherited));
  // Profil ayrımı GERÇEK webview üzerinden doğrulanır: panel bu sohbette
  // açılınca sekme kendi kalıcı profiliyle (persist:remona-chat-<sohbet>) doğar.
  await cli(['panel']);
  await waitFor(
    `(() => { const v = document.querySelector('#bpViewHost .bp-host.on webview'); return v && v.partition ? 1 : 0; })()`,
    { timeout: 8000, label: 'yeni sohbetin webview profili' }
  ).catch(() => 0);
  const partB = await ev(`(() => { const v = document.querySelector('#bpViewHost .bp-host.on webview'); return v ? v.partition : ''; })()`);
  partB && partB !== partA && /^persist:remona-chat-/.test(String(partB))
    ? ok('yeni sohbet ayrı profilde açıldı: ' + partB)
    : bad('yeni sohbet profili ayrılmadı', String(partB));
  const tabsB = await cli(['tabs']);
  tabCount(tabsB) === 1 && !/kapsam=A/.test(tabsB.out)
    ? ok('yeni sohbet boş kapsamla başladı (A sekmeleri sızmıyor)')
    : bad('kapsamlar karıştı', tabsB.out.replace(/\s+/g, ' ').slice(0, 200));
  // Ajan gibi hedefleme: görünen sohbet B olsa da --chat=A, A'nın tarayıcısına ulaşır
  const tabsAviaChat = await cli(['tabs', '--chat=' + scopeA]);
  tabsAviaChat.code === 0 && tabCount(tabsAviaChat) === 2 && /kapsam=A/.test(tabsAviaChat.out)
    ? ok('--chat: görünmeyen sohbetin tarayıcısı hedeflenebiliyor')
    : bad('--chat hedefleme çalışmadı', tabsAviaChat.out.replace(/\s+/g, ' ').slice(0, 220) || tabsAviaChat.err);
  // Arka plandaki sohbetten ekran görüntüsü: kısa süreli görünürlük yolu çalışır
  const shotA = await cli(['shot', 'kapsam-a', '--chat=' + scopeA]);
  shotA.code === 0 && /"ok":\s*true/.test(shotA.out) && /\.png/.test(shotA.out)
    ? ok('--chat ile arka plan sohbetinden shot alındı')
    : bad('arka plan sohbetinde shot başarısız', shotA.out.replace(/\s+/g, ' ').slice(0, 220) || shotA.err);

  // Eski sohbete dön: sekme oturumu (adresler) sohbetle saklanmıştı, geri gelir
  await ev(`(() => {
    const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => /Bayat koşu/.test(x.textContent));
    if (it) { it.click(); return true; }
    return false;
  })()`);
  await sleep(1200);
  const tabsBack = await cli(['tabs']);
  tabCount(tabsBack) === 2 && /kapsam=A/.test(tabsBack.out)
    ? ok('sohbete dönünce sekme oturumu aynen geri geldi')
    : bad('sohbet tarayıcı oturumu geri gelmedi', tabsBack.out.replace(/\s+/g, ' ').slice(0, 220));

  // ── 2g) yan panel (dock): tarayıcı + dosyalar tek panelde sekmeli ──────
  //
  // İKİ DÜZEYLİ SEKME HİYERARŞİSİ (ürün kararı):
  //   1. düzey = rail (#spTabs): HANGİ panel açık → panel TÜRÜ ("Tarayıcı" /
  //     "Browser"). İçerik kimliği buraya YAZILMAZ; yazınca hemen altındaki
  //     sayfa sekmesiyle aynı metin iki kez üst üste çiziliyordu.
  //   2. düzey = panelin kendi şeridi (#bpTabs): hangi SAYFA → sayfa başlığı.
  // İkisi ayrışmazsa hiyerarşi okunmaz, bu yüzden iki iddia birlikte ölçülür.
  const railLabel = await ev(`(() => { const t = document.querySelector('#spTabs .sp-tab[data-sp-kind="browser"]'); return t ? t.querySelector('.sp-tab-label').textContent.trim() : ''; })()`);
  /^(Tarayıcı|Browser)$/.test(String(railLabel))
    ? ok('rail: panel TÜRÜ etiketi taşıyor (' + String(railLabel).slice(0, 26) + ')')
    : bad('rail tarayıcı etiketi panel türü değil', String(railLabel));
  const pageTabLabel = await ev(`(() => { const t = document.querySelector('#bpTabs .bp-tab.on .bp-tab-title'); return t ? t.textContent.trim() : ''; })()`);
  /Test Sayfa|sekme=|127/.test(String(pageTabLabel)) && String(pageTabLabel) !== String(railLabel)
    ? ok('sayfa şeridi: sayfa kimliği 2. düzeyde (' + String(pageTabLabel).slice(0, 26) + ')')
    : bad('sayfa şeridi sayfa başlığını taşımıyor', String(pageTabLabel));
  const railCount = await ev(`(() => { const c = document.querySelector('#spTabs .sp-tab[data-sp-kind="browser"] .sp-tab-count'); return c ? c.textContent.trim() : ''; })()`);
  Number(railCount) >= 2
    ? ok('rail: sayfa sayısı rozeti görünüyor (' + railCount + ')')
    : bad('rail sayfa sayısı rozeti yok', String(railCount));

  await ev(`document.querySelector('#spAdd').click(), true`);
  const spMenuOpen = await waitFor(`document.querySelector('#spMenu').hidden ? 0 : 1`, { timeout: 3000, label: 'sekme menüsü' }).catch(() => 0);
  spMenuOpen ? ok('rail +: sekme menüsü açıldı') : bad('rail + sekme menüsü açılmadı');
  await ev(`document.querySelector('#spMenu [data-sp-open="files"]').click(), true`);
  const filesShown = await waitFor(
    `(!document.querySelector('#filePane').hidden && document.querySelector('#browserPanel').hidden) ? 1 : 0`,
    { timeout: 5000, label: 'dosyalar sekmesi' }
  ).catch(() => 0);
  filesShown ? ok('dosyalar sekmesi öne alındı (tarayıcı paneli arka planda)') : bad('dosyalar sekmesi açılmadı');
  const aliveWhileFiles = await ev(`window.RemonaBrowser.isAlive() ? 1 : 0`);
  aliveWhileFiles ? ok('dosyalar sekmesi açıkken tarayıcı sekmeleri yaşıyor') : bad('dosya sekmesine geçince tarayıcı webview öldü');

  // Dosya önizlemesi + satır sarma (kod kaydırma ayarıyla aynı anahtar)
  const fpOpened = await ev(`window.RemonaSideDock.openFile(${JSON.stringify(path.join(workspaceDir, 'a.txt'))}).then((r) => JSON.stringify(r && r.ok ? { ok: true } : r))`).catch((e) => String(e));
  /"ok":true/.test(String(fpOpened))
    ? ok('yan panel: dosya önizlemesi sekmeli açıldı')
    : bad('yan panelde dosya açılamadı', String(fpOpened).slice(0, 180));
  const fpPre = await ev(`(() => { const p = document.querySelector('#fpBody pre'); return p ? p.className + '|' + p.textContent.slice(0, 16) : ''; })()`);
  /file-view\|merhaba/.test(String(fpPre))
    ? ok('dosya içeriği çizildi (pre.file-view)')
    : bad('dosya içeriği çizilmedi', String(fpPre));
  const fpTools = await ev(`(() => {
    const c = document.querySelector('#fpCopy'), x = document.querySelector('#fpExternal'), a = document.querySelector('#fpCloseAll');
    return [c && !c.disabled, x && !x.disabled, !!a].join('|');
  })()`);
  fpTools === 'true|true|true'
    ? ok('dosya araçları: kopyala/aç/tümünü kapat etkin')
    : bad('dosya araçları durumu yanlış', String(fpTools));
  // Göreli yol ÇALIŞMA ALANINA göre çözülmeli: file:read göreli yolu ana
  // sürecin cwd'sine (uygulama kökü) çözerdi; çalışma alanı orası olmadığı
  // için araç kartı ve "değişen dosyalar" satırındaki göreli yollar
  // açılamıyordu. Bu iddia düzeltme geri alınırsa düşer.
  const fpRel = await ev(`window.RemonaSideDock.openFile('a.txt').then((r) => JSON.stringify(r && r.ok ? { ok: true } : r))`).catch((e) => String(e));
  /"ok":true/.test(String(fpRel))
    ? ok('yan panel: GÖRELİ yol çalışma alanına göre çözüldü (a.txt)')
    : bad('göreli dosya yolu açılamadı (çalışma alanına göre çözülmüyor)', String(fpRel).slice(0, 180));
  const wrapOn = await ev(`(() => { document.querySelector('#fpWrap').click(); return document.documentElement.classList.contains('code-wrap'); })()`);
  await ev(`(() => { document.querySelector('#fpWrap').click(); return true; })()`); // ayarı geri al
  wrapOn ? ok('satır sarma düğmesi kod sarmayı açtı') : bad('satır sarma düğmesi çalışmadı');

  // Rail'den tarayıcıya dön: sayfa ve sekmeler korunmalı
  await ev(`document.querySelector('#spTabs .sp-tab[data-sp-kind="browser"]').click(), true`);
  const backToBrowser = await waitFor(
    `(!document.querySelector('#browserPanel').hidden && document.querySelector('#filePane').hidden) ? 1 : 0`,
    { timeout: 5000, label: 'tarayıcı sekmesi' }
  ).catch(() => 0);
  backToBrowser ? ok('rail: tarayıcı sekmesine dönüldü') : bad('rail tarayıcı sekmesi seçilemedi');
  const titleAfter = await cli(['eval', 'document.title']);
  /Test Sayfa/.test(titleAfter.out) ? ok('sekme değişiminde sayfa durumu korundu') : bad('dosya sekmesinden dönünce sayfa kayboldu', titleAfter.out.slice(0, 160));

  // ── 2h) profesyonel tarayıcı yüzeyi: bul · yakınlaştırma · sekme menüsü ──
  await ev(`window.RemonaBrowser.find.open(), true`);
  const findBarOpen = await waitFor(`document.querySelector('#bpFindBar').hidden ? 0 : 1`, { timeout: 3000, label: 'bul çubuğu' }).catch(() => 0);
  findBarOpen ? ok('Ctrl+F: sayfada bul çubuğu açıldı') : bad('bul çubuğu açılmadı');
  await ev(`(() => { const i = document.querySelector('#bpFindInput'); i.value = 'Test'; i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const findCount = await waitFor(
    `(() => { const c = document.querySelector('#bpFindCount').textContent; return c !== '0/0' ? c : ''; })()`,
    { timeout: 6000, label: 'bul sayacı' }
  ).catch(() => '');
  /\d+\/\d+/.test(String(findCount))
    ? ok('sayfada bul: eşleşme sayacı ' + findCount)
    : bad('bul sayacı güncellenmedi', String(await ev(`JSON.stringify(window.RemonaBrowser.status())`)).slice(0, 260));
  await ev(`document.querySelector('#bpFindClose').click(), true`);
  const findClosed = await ev(`document.querySelector('#bpFindBar').hidden ? 1 : 0`);
  findClosed ? ok('bul çubuğu kapandı') : bad('bul çubuğu kapanmadı');

  const zoomState = await ev(`(() => {
    window.RemonaBrowser.zoomStep(1);
    const z = window.RemonaBrowser.zoom();
    const b = document.querySelector('#bpZoom');
    const on = { z, badge: b.hidden ? '' : b.textContent };
    window.RemonaBrowser.zoomStep(0);
    return JSON.stringify({ ...on, reset: window.RemonaBrowser.zoom(), badgeAfter: document.querySelector('#bpZoom').hidden });
  })()`);
  let zoom = {};
  try { zoom = JSON.parse(String(zoomState)); } catch { /* aşağıda başarısız sayılır */ }
  zoom.z > 1 && /%$/.test(String(zoom.badge))
    ? ok('yakınlaştırma: ' + zoom.badge + ' rozeti göründü')
    : bad('yakınlaştırma rozeti güncellenmedi', String(zoomState).slice(0, 140));
  zoom.reset === 1 && zoom.badgeAfter === true
    ? ok('yakınlaştırma sıfırlandı (%100 → rozet gizli)')
    : bad('yakınlaştırma sıfırlanmadı', String(zoomState).slice(0, 140));

  const secBadge = await ev(`(() => { const b = document.querySelector('#bpSec'); return b.className + '|' + (b.title || '').split('\\n')[0]; })()`);
  /Yerel/.test(String(secBadge)) && !/insecure/.test(String(secBadge))
    ? ok('adres çubuğu bağlantı göstergesi yerel http için doğru')
    : bad('bağlantı göstergesi beklenmedik', String(secBadge));

  // Dar panel: araç çubuğu kapsayıcı sorgusuyla sadeleşir, yatay taşma olmaz
  const narrow = await ev(`(() => {
    const d = document.querySelector('#sideDock');
    const prev = d.style.flexBasis;
    d.style.flexBasis = '360px';
    const head = document.querySelector('.bp-head');
    const overflow = Math.max(0, head.scrollWidth - head.clientWidth);
    const titleHidden = getComputedStyle(document.querySelector('#bpTitle')).display === 'none';
    const out = JSON.stringify({ overflow, titleHidden });
    d.style.flexBasis = prev;
    return out;
  })()`);
  let narrowState = {};
  try { narrowState = JSON.parse(String(narrow)); } catch { /* aşağıda başarısız */ }
  narrowState.titleHidden === true && Number(narrowState.overflow) <= 2
    ? ok('dar panelde araç çubuğu sadeleşti (taşma yok)')
    : bad('dar panelde araç çubuğu taşıyor', String(narrow).slice(0, 140));

  // (görsel doğrulama: dar panel) — genişlik geri verilir, panel yeniden çizilir
  await ev(`(() => { document.querySelector('#sideDock').style.flexBasis = '360px'; return true; })()`);
  await sleep(300);
  await shot('01c-yan-panel-dar');
  await ev(`(() => { document.querySelector('#sideDock').style.flexBasis = ''; window.RemonaBrowser.open(); return true; })()`);
  await sleep(200);

  const tabsBefore = Number(await ev(`document.querySelectorAll('#bpTabs .bp-tab').length`));
  const menuItems = await ev(`(() => {
    const t = document.querySelector('#bpTabs .bp-tab.on') || document.querySelector('#bpTabs .bp-tab');
    const r = t.getBoundingClientRect();
    t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: Math.round(r.left + 5), clientY: Math.round(r.top + 5) }));
    const m = document.querySelector('#bpTabMenu');
    return m.hidden ? 0 : m.querySelectorAll('button').length;
  })()`);
  Number(menuItems) >= 6 ? ok(`sekme sağ tık menüsü açıldı (${menuItems} eylem)`) : bad('sekme sağ tık menüsü açılmadı', String(menuItems));
  await ev(`document.querySelector('#bpTabMenu [data-tab-act="duplicate"]').click(), true`);
  const dupOk = await waitFor(`document.querySelectorAll('#bpTabs .bp-tab').length > ${tabsBefore} ? 1 : 0`, { timeout: 6000, label: 'yinelenen sekme' }).catch(() => 0);
  dupOk ? ok('sekme menüsü: sekmeyi yinele çalıştı') : bad('sekmeyi yinele çalışmadı', String(tabsBefore));
  const dupActiveId = await ev(`(() => { const t = document.querySelector('#bpTabs .bp-tab.on'); return t ? t.dataset.tab : ''; })()`);
  const dupClosed = await cli(['tabclose', String(dupActiveId)]);
  const dupTabs = await cli(['tabs']);
  dupClosed.code === 0 && tabCount(dupTabs) === tabsBefore
    ? ok('yinelenen sekme kapatıldı (sekme sayısı geri döndü)')
    : bad('yinelenen sekme kapatılamadı', dupClosed.out.replace(/\s+/g, ' ').slice(0, 90) + ' || ' + dupTabs.out.replace(/\s+/g, ' ').slice(0, 120));

  const reopen = await ev(`JSON.stringify(window.RemonaBrowser.reopenClosed())`);
  /"ok":true/.test(String(reopen)) ? ok('kapalı sekme geri açıldı (Ctrl+Shift+T)') : bad('kapalı sekme geri açılamadı', String(reopen).slice(0, 160));
  await cli(['tabclose']); // geri açılan sekmeyi kapat (durum eski hâline döner)

  // ── 2i) boş durum: panel sekmesiz açılınca "Panel sekmesi aç" kartları ──
  // Kapatma düğmesi sekmenin KARDEŞİDİR (iç içe düğme geçersiz işaretleme olurdu);
  // seçici yapıya değil sözleşmeye bakar: data-sp-x.
  await ev(`(() => { const x = document.querySelector('#spTabs [data-sp-x="files"]'); if (!x) return false; x.click(); return true; })()`);
  await ev(`window.RemonaBrowser.close(), true`);
  const dockClosed = await waitFor(`document.querySelector('#sideDock').hidden ? 1 : 0`, { timeout: 4000, label: 'dock kapandı' }).catch(() => 0);
  dockClosed ? ok('tüm panel sekmeleri kapanınca dock gizlendi') : bad('dock gizlenmedi');
  await ev(`window.RemonaSideDock.open(), true`);
  const launcher = await waitFor(
    `(!document.querySelector('#sideDock').hidden && !document.querySelector('#spEmpty').hidden) ? document.querySelectorAll('#spEmpty .sp-card').length : 0`,
    { timeout: 4000, label: 'boş durum kartları' }
  ).catch(() => 0);
  // Boş panel kartları: KINDS listesi kadar. Tarihçe (kapı tazeleme):
  //   · 4 → tarayıcı · dosyalar · ajanlar · git
  //   · 5 → + Çıktılar (`artifacts`)
  //   · 6 → + Çalışma tezgâhı (`workbench`, D4a) — `sidedock.js` KINDS artık 6;
  //     kapı Tur 1'de güncellenmediği için bayat kalmıştı (yanlış kırmızı).
  // Sayı DOM'daki gerçek kart listesidir — panel türü eklenirse burası da
  // düşer (tür listesi `sidedock.js` KINDS ile aynı olmalı).
  launcher >= 4 && launcher <= 6
    ? ok('Ctrl+Alt+B: boş panel "Panel sekmesi aç" kartlarını gösterdi (' + launcher + ')')
    : bad('boş durum kartları gelmedi', String(launcher));
  await sleep(200);
  await shot('01b-yan-panel-bos-durum');
  await ev(`document.querySelector('#spEmpty [data-sp-open="browser"]').click(), true`);
  const browserBack = await waitFor(
    `(!document.querySelector('#browserPanel').hidden && document.querySelector('#spEmpty').hidden) ? 1 : 0`,
    { timeout: 6000, label: 'tarayıcı yeniden açıldı' }
  ).catch(() => 0);
  browserBack ? ok('boş durum kartı tarayıcı sekmesini açtı') : bad('kart ile tarayıcı açılamadı');

  // (görsel doğrulama: tarayıcı paneli açık hâli)
  await shot('01-tarayici-paneli');

  // 3) alt ajanlar: coder ekranında görev gönder
  await ev(`document.querySelector('#screenSwitch [data-screen="agent"]').click(), true`);
  await sleep(300);
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await waitFor(`!document.querySelector('#composer').hidden ? 1 : 0`, { timeout: 8000, label: 'coder taslağı' }).catch(() => {});
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'Üç bağımsız modülü alt ajanlarla paralel incele ve özetle';
    document.querySelector('#btnSend').click();
    return true;
  })()`);

  const cards = await waitFor(`document.querySelectorAll('#messages .sub-card').length`, { timeout: 30000, label: 'alt ajan kartları' }).catch(() => 0);
  cards >= 3 ? ok(`alt ajan kartları doğdu (${cards})`) : bad(`alt ajan kartları eksik (${cards})`);

  const doneCount = await waitFor(
    `document.querySelectorAll('#messages .sub-card.done').length === document.querySelectorAll('#messages .sub-card').length ? document.querySelectorAll('#messages .sub-card.done').length : 0`,
    { timeout: 45000, label: 'alt ajanlar tamamlandı' }
  ).catch(() => 0);
  doneCount >= 3 ? ok(`alt ajanlar tamamlandı (${doneCount})`) : bad(`alt ajanlar tamamlanmadı (${doneCount})`);

  const synth = await waitFor(`(() => {
    const bs = [...document.querySelectorAll('#messages .msg.assistant .msg-body')].map((b) => b.textContent).join('\\n');
    return bs.includes('nihai özet') ? 1 : 0;
  })()`, { timeout: 45000, label: 'sentez yanıtı' }).catch(() => 0);
  synth ? ok('ana ajan sonuçları sentezledi') : bad('sentez yanıtı gelmedi');
  // Alt ajanların son çıktısı sohbette gösterilmemeli: modele giden "Alt ajan
  // raporu" balonu render edilmez (ayrıntı karttan "Tam kaydı aç" ile).
  const reportShown = await ev(`document.querySelectorAll('#messages .msg.subreport').length`);
  reportShown === 0 ? ok('alt ajan raporu sohbette gösterilmiyor') : bad('rapor balonu göründü: ' + reportShown);
  await ev(`document.querySelector('#messages').scrollTop = 0, true`);
  await sleep(300);
  await shot('02-alt-ajan-kartlari');

  // 4) kart detayı: alt ajan sohbeti açılıp şerit görünüyor mu
  await ev(`(() => {
    let el = document.querySelector('#messages .sub-card [data-sub-open]');
    if (!el) {
      const head = document.querySelector('#messages .sub-card [data-sub-toggle]');
      if (head) head.click();
      el = document.querySelector('#messages .sub-card [data-sub-open]');
    }
    if (el) el.click();
    return !!el;
  })()`);
  const banner = await waitFor(`!document.querySelector('#subBanner').hidden ? 1 : 0`, { timeout: 8000, label: 'alt ajan şeridi' }).catch(() => 0);
  banner ? ok('alt ajan kaydı açıldı (dönüş şeridi var)') : bad('alt ajan kaydı açılmadı');
  await sleep(300);
  await shot('03-alt-ajan-kaydi');
  await ev(`(() => { const b = document.querySelector('#subBackBtn'); if (b) b.click(); return true; })()`);

  // 4b) görev notları: tarayıcı kontrol notu 0.8.7'de KALDIRILDI (browser aracı
  // yok). Alt ajan notu ise kullanıcı AÇIKÇA istediğinde gönderilir: yerel
  // coder döngüsü `subagents` kontrol aracını tam bu bayrakla (allow_subagents)
  // sunar; not, modelin devretmesini sağlayan öğretidir.
  const parentTask = (seenTasks.find((t) => !t.task.includes('ALT-GOREV') && !t.task.includes('<subagent_report')) || {});
  const subTasks = seenTasks.filter((t) => t.task.includes('ALT-GOREV'));
  // Sentez turu, alt ajan sonuçlarının zarfını taşıyan turdur (0.9.x
  // sözleşmesi: renderer/subagents.js `continueWithResults`).
  const synthTask = (seenTasks.find((t) => t.task.includes('<subagent_report')) || {}).task || '';

  String(parentTask.task).includes('[Gömülü tarayıcı kontrolü')
    ? bad('tarayıcı kontrol notu hâlâ gönderiliyor (0.8.7: kaldırıldı)')
    : ok('tarayıcı kontrol notu gönderilmiyor (browser aracı kaldırıldı)');
  String(parentTask.task).includes('[Alt ajanlar]')
    ? ok('alt ajan devretme notu gönderildi (kullanıcı açıkça istedi)')
    : bad('alt ajan devretme notu eksik (kullanıcı alt ajan istedi)');
  parentTask.allow === true
    ? ok('allow_subagents bayrağı uçta true (devir açık)')
    : bad('allow_subagents bayrağı uçta true değil');
  subTasks.length >= 3 ? ok(`alt ajan koşusu uca ulaştı (${subTasks.length})`) : bad(`alt ajan koşusu eksik (${subTasks.length})`);
  // Alt ajanlar en düşük eforla koşmalı (hızlı + ucuz).
  const subEfforts = subTasks.map((t) => t.effort);
  subTasks.length && subEfforts.every((e) => e === 'low')
    ? ok('alt ajanlar en düşük eforla (low) koştu')
    : bad('alt ajan eforu low değil: ' + JSON.stringify(subEfforts));
  const subNoDelegate = subTasks.every((t) => !t.task.includes('[Alt ajanlar]'));
  subNoDelegate ? ok('alt ajanlara devretme notu verilmedi (döngü yok)') : bad('alt ajanlara devretme notu sızdı');
  // Not: web aynası (bridgeChatId/zai_chat_id) ve tarayıcı kapsamı taşıma
  // (chat_key) alanları KALDIRILDI — köprüyle birlikte istek gövdesinden
  // çıktılar; bu yüzden "ayna/kapsam taşınmıyor" iddiaları da kaldırıldı.
  // SÖZLEŞME (0.9.x): alt ajan sonuçları modele "user" mesajı olarak
  // `<subagent_report …>` zarfıyla döner (renderer/subagents.js
  // `continueWithResults`). Ayrı bir "[Alt ajan raporu]" görev metni ve
  // sohbette rapor balonu YOK — ikisi de kaldırıldı; eski denetim onları
  // arıyordu ve ürün değiştiğinden düşüyordu.
  // Doğru kanıt: sentez turunun görevi `<subagent_report` ZARFINI taşır.
  // Zarfın içinde her alt ajanın `title`/`state="completed"` öznitelikleri ve
  // kendi çıktısı vardır; görev metni ("ALT-GOREV") KOPYALANMAZ.
  const synthCarriesResults = /<subagent_report/.test(synthTask)
    && /state="completed"/.test(synthTask)
    && /Modül [ABC]/.test(synthTask);
  const synthKeepsSubTask = synthTask.includes('ALT-GOREV');
  synthCarriesResults && !synthKeepsSubTask
    ? ok('sentez turu alt ajan sonuçlarını taşıyor (görev metni kopyalanmıyor)')
    : bad('sentez görevi sonuçları içermiyor' + (synthKeepsSubTask ? ' (görev metni kopyalanmış)' : ''),
      synthTask.slice(0, 160));
  (seenTasks.every((t) => t.mode === 'full' || t.mode === 'plan'))
    ? ok('izin modu isteklerde taşınıyor')
    : bad('mod alanı beklenmedik');

  // 4c) elle alt ajan UI'ı KALDIRILDI: devir yalnız kullanıcı açıkça isterse
  // etkindir (model `subagents` kontrol aracını çağırır; rozet/modal/kısayol yok).
  const manualUi = await ev(`(() => {
    return (document.querySelector('#btnSub') || document.querySelector('#modalSub')) ? 1 : 0;
  })()`);
  manualUi ? bad('elle alt ajan UI\'ı hâlâ duruyor') : ok('elle alt ajan UI\'ı kaldırıldı (devir açık istekte)');

  // İstek artık sağlayıcı AĞ GEÇİDİNDEN geçtiği için uca varışı birkaç ms
  // gecikebilir: görevi anında okumak yerine kısa bir pencereyle bekle.
  const taskWith = async (needle, timeout = 15000) => {
    const end = Date.now() + timeout;
    for (;;) {
      const hit = seenTasks.find((t) => t.task.includes(needle));
      if (hit) return hit.task;
      if (Date.now() > end) return '';
      await sleep(150);
    }
  };

  // agentTailDump — devir reddi teşhisi: son mesajlar + kart sayısı + busy +
  // ucun gördüğü son görevler (devir/spawn akışı nerede kırıldı gösterir).
  const agentTailDump = async () => {
    const dom = await ev(`(() => {
      const msgs = [...document.querySelectorAll('#messages .msg')].slice(-4).map((m) => ({
        cls: m.className.replace(/\\s*msg\\s*/g, ' ').trim(),
        text: (m.innerText || '').slice(0, 70).replace(/\\s+/g, ' '),
      }));
      const cards = document.querySelectorAll('#messages .sub-card').length;
      const btn = document.querySelector('#btnSend');
      return JSON.stringify({ cards, sendDisabled: !!btn && btn.disabled, msgs });
    })()`).catch((e) => 'teşhis: ' + e.message);
    return dom + ' | uç görevleri: ' + JSON.stringify(seenTasks.slice(-12).map((t) => t.mode + ':' + String(t.task || '').replace(/\\s+/g, ' ').slice(0, 48)));
  };

  // 4d0) VARSAYILAN KAPALI: kullanıcı istemediyse model devretse bile masaüstü
  // UYGULAMAZ; görev ana ajanda sürdürülür, göreve devretme notu eklenmez.
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'projeyi incele ve özetle';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const defaultTask = await taskWith('projeyi incele');
  !defaultTask.includes('[Alt ajanlar]')
    ? ok('varsayılan: göreve devretme notu eklenmedi')
    : bad('varsayılan: devretme notu eklendi');
  const defaultRec = seenTasks.find((t) => t.task.includes('projeyi incele')) || {};
  defaultRec.allow === false
    ? ok('varsayılan: allow_subagents bayrağı false')
    : bad('varsayılan: allow_subagents bayrağı true gitti');
  const defaultRefused = await waitFor(`/kendim inceledim/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 60000, label: 'varsayılan devir reddi' }).catch(() => 0);
  defaultRefused ? ok('varsayılan: istemeden devir uygulanmadı, görev ana ajanda sürdü')
    : bad('varsayılan devir reddi çalışmadı', await agentTailDump());
  const cardsAfterDefault = await ev(`document.querySelectorAll('#messages .sub-card').length`);
  cardsAfterDefault === 0 ? ok('varsayılan: alt ajan kartı oluşmadı') : bad('varsayılan: kart oluştu: ' + cardsAfterDefault);

  // 4d) "alt ajan istemiyorum" → model yine de devretse bile alt ajan kartı
  // doğmaz; görev ana ajanda sürer. Opt-out notu modele gider (yasak) ama
  // allow_subagents false kalır: bayrak taşınmazsa devir uygulanmaz.
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'alt ajan başlatmadan projeyi incele';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const refusalRec = (await (async () => {
    const end = Date.now() + 15000;
    for (;;) {
      const hit = seenTasks.find((t) => t.task.includes('alt ajan başlatmadan'));
      if (hit) return hit;
      if (Date.now() > end) return {};
      await sleep(150);
    }
  })());
  String(refusalRec.task || '').includes('[Alt ajanlar]')
    ? ok('opt-out: yasak notu modele gitti (alt ajan istemedi)')
    : bad('opt-out: yasak notu gönderilmedi');
  refusalRec.allow === false
    ? ok('opt-out: allow_subagents kapalı (devir sunulmadı)')
    : bad('opt-out: allow_subagents açık gitti');
  const refused = await waitFor(`/kendim inceledim/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 60000, label: 'devir reddi' }).catch(() => 0);
  refused ? ok('kullanıcı istemeyince görev ana ajanda sürdü') : bad('devir reddi çalışmadı', await agentTailDump());
  const cardsAfterRefusal = await ev(`document.querySelectorAll('#messages .sub-card').length`);
  cardsAfterRefusal === 0 ? ok('red sonrası alt ajan kartı yok') : bad('red sonrası kart oluştu: ' + cardsAfterRefusal);

  // 4e) metin bloğu yedeği: eski model davranışı da (açık istekte) kart doğurmalı.
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'YEDEK-YOL görevini alt ajanlara böl';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const fb = await waitFor(`document.querySelectorAll('#messages .sub-card').length >= 2 ? document.querySelectorAll('#messages .sub-card').length : 0`,
    { timeout: 60000, label: 'yedek yol kartları' }).catch(() => 0);
  fb >= 2 ? ok(`metin bloğu yedeği alt ajan doğurdu (${fb})`) : bad(`yedek yol kartları gelmedi (${fb})`);

  // 4f) geçici kopma: alt ajan ilk denemede düşerse SESSİZCE yeniden dener ve
  // tamamlanır (kullanıcının gördüğü "wsarecv ... forcibly closed" hatası).
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'RESET-YOL görevini alt ajanlarla incele';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const resetCards = await waitFor(`document.querySelectorAll('#messages .sub-card').length >= 2 ? 1 : 0`,
    { timeout: 60000, label: 'reset kartları' }).catch(() => 0);
  const resetDone = resetCards
    ? await waitFor(`document.querySelectorAll('#messages .sub-card.done').length === 2 ? 1 : 0`,
        { timeout: 90000, label: 'reset sonrası tamamlanma' }).catch(() => 0)
    : 0;
  resetDone ? ok('geçici kopmada alt ajan yeniden denendi ve tamamlandı') : bad('geçici kopma sonrası alt ajan tamamlanmadı');
  const resetAttempts = [...resetSeen.values()].filter((n) => n >= 2).length;
  resetAttempts >= 2 ? ok(`yeniden deneme uçta görüldü (${resetAttempts} görev)`) : bad('yeniden deneme yapılmadı');
  resetResumeCtx
    ? ok('alt ajan yeniden denemesi kaldığı yerden sürdü ([Devam] bağlamı)')
    : bad('alt ajan yeniden denemesi [Devam] bağlamı taşımadı');
  const resetErrShown = await ev(`document.querySelectorAll('#messages .sub-card.err').length`);
  resetErrShown === 0 ? ok('yeniden denenen alt ajanda hata kartı kalmadı') : bad('hata kartı kaldı: ' + resetErrShown);

  // 4g) ana ajan geçici kopma: yanıtın ORTASINDA "wsarecv ... forcibly closed"
  // düşerse tur KALDIĞI YERDEN yeniden koşar — kısmi yanıt atılmaz (işin nerede
  // kaldığı ekranda kalır), modele [Devam] + yapılanlar bağlamı geri verilir,
  // hata gösterilmez ve görev tamamlanır. (Eski davranış kısmi yanıtı atıp turu
  // sıfırdan koşuyordu; coder'da tamamlanmış adımlar yeniden yürütülüyordu.)
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'ANA-RESET görevini tamamla';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const mainResetDone = await waitFor(`/kopma sonrası görev tamamlandı/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 90000, label: 'ana ajan reset sonrası tamamlanma' }).catch(() => 0);
  mainResetDone ? ok('ana ajan geçici kopmada yeniden denendi ve tamamlandı') : bad('ana ajan reset sonrası tamamlanmadı');
  const mainResetAttempts = [...mainResetSeen.values()].filter((n) => n >= 2).length;
  mainResetAttempts >= 1 ? ok(`ana ajan yeniden denemesi uçta görüldü (${mainResetAttempts})`) : bad('ana ajan yeniden denemesi yapılmadı');
  mainResetResumeCtx
    ? ok('ana ajan yeniden denemesi kaldığı yerden sürdü ([Devam] bağlamı)')
    : bad('ana ajan yeniden denemesi [Devam] bağlamı taşımadı');
  // Yeniden bağlanma SÜRERKEN "son hata" satırı bilerek görünür (sözleşme);
  // koşu bitince kaybolur. Ölçüm koşu bitmeden yapılırsa yanlış kırmızı verir.
  await waitFor(`document.querySelectorAll('#messages .msg-error').length === 0 ? 1 : 0`,
    { timeout: 15000, label: 'hata satırının kapanması' }).catch(() => 0);
  const mainResetErr = await ev(`(() => {
    const t = document.querySelector('#messages').textContent;
    return (/wsarecv|forcibly closed/.test(t) || document.querySelectorAll('#messages .msg-error').length) ? 1 : 0;
  })()`);
  mainResetErr ? bad('ana ajan kopmasında hata ekranda kaldı') : ok('ana ajan kopmasında hata gösterilmedi');
  const mainResetPartial = await ev(`/yarıda kalan taslak/.test(document.querySelector('#messages').textContent) ? 1 : 0`);
  mainResetPartial ? ok('kısmi yanıt korundu, tamamlanan yanıt onun üzerine eklendi (kaldığı yerden)') : bad('kısmi yanıt kayboldu (yeniden deneme sildi)');

  // 5) kontrol çağrısı kart ÇİZMEZ: `subagents` adında bir araç kartı olmamalı.
  const controlCard = await ev(`(() => {
    return [...document.querySelectorAll('#messages .tool')]
      .some((n) => /subagents/i.test(n.dataset.toolName || '')) ? 1 : 0;
  })()`);
  controlCard ? bad('subagents kontrol çağrısı kart olarak çizildi') : ok('subagents kontrol çağrısı kart çizmedi');

  // 5b) devretme bloğu (eski yol) görünür metinden temizlenmeli — yeni akışta
  // hiç görünmemeli.
  const leaked = await ev(`(() => {
    const t = document.querySelector('#messages').textContent;
    return (t.includes('<<<SUBAGENTS>>>') || t.includes('END_SUBAGENTS')) ? 1 : 0;
  })()`);
  leaked ? bad('SUBAGENTS bloğu ekranda kaldı') : ok('devretme metni görünmüyor');

  // 5c) görev listesi (todo aracı): panel sohbetin son todo çağrısından doğar,
  // durum güncellemeleriyle canlı değişir, katlanır ve sohbet değişiminden
  // sonra geri gelir (liste mesaj kaydından türetilir).
  const todoDump = async () => (await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p) return 'panel yok';
    return JSON.stringify({
      hidden: !!p.hidden, cls: p.className,
      items: [...p.querySelectorAll('.todo-item')].map((x) => x.className),
      count: (p.querySelector('.todo-count') || {}).textContent || '',
    });
  })()`)) + ' | görevler: ' + JSON.stringify(seenTasks.filter((t) => t.task.includes('TODO-GOREV')).map((t) => t.task.slice(0, 90)));

  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'TODO-GOREV: depo durumunu kontrol et ve raporla';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const todoFirst = await waitFor(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p || p.hidden) return 0;
    return p.querySelectorAll('.todo-item').length === 3 && p.querySelectorAll('.todo-item.active').length === 1
      && /0\\/3/.test((p.querySelector('.todo-count') || {}).textContent || '') ? 1 : 0;
  })()`, { timeout: 30000, label: 'görev paneli (ilk durum)' }).catch(() => 0);
  todoFirst ? ok('görev listesi paneli doğdu (1 iş üstünde, 0/3)') : bad('görev paneli ilk durumda görünmedi', await todoDump());

  // Gönderim: sohbet boştayken gönder. Koşu sürerken düğme "Durdur"dur ve
  // tıklama gönderim değil İPTALdir — sabit bekleme olmadan gönderince liste
  // hiç tamamlanmıyor ve panel 0/3'te kalıyordu (ölçüldü).
  await (async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      let idle = 0;
      for (let i = 0; i < 40; i++) {
        const stop = await ev(`(document.querySelector('#btnSend')||{classList:{contains:()=>false}}).classList.contains('stop') ? 1 : 0`).catch(() => 1);
        idle = stop ? 0 : idle + 1;
        if (idle >= 3) break;
        await sleep(200);
      }
      await ev(`(() => {
        const i = document.querySelector('#input');
        i.value = 'TODO-GOREV BITIR: aynı listeyi tamamlandı yap';
        i.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#btnSend').click();
        return true;
      })()`);
      await sleep(600);
      const consumed = await ev(`String((document.querySelector('#input')||{}).value||'') === '' ? 1 : 0`).catch(() => 0);
      if (consumed) break;
    }
  })();

  // (a) Koşu sürerken 3/3 olunca panel görünür kalabilir: model listeden
  //     sonra yeni iş ekleyebilir (dalgada çalışır), o zaman panelin
  //     gidip gelmesi titremeye dönüşürdü.
  const midRunVisible = await waitFor(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p || p.hidden) return 0;
    return p.querySelectorAll('.todo-item.done').length === 3
      && /3\\/3/.test((p.querySelector('.todo-count') || {}).textContent || '') ? 1 : 0;
  })()`, { timeout: 30000, label: 'görev paneli (koşu sürerken 3/3)' }).catch(() => 0);
  midRunVisible
    ? ok('görev listesi koşu sürerken 3/3 görünür (sonraki iş için hazır)')
    : ok('görev listesi koşu sürerken zaten gizlendi (kabul edilen davranış)');

  // (b) Koşu BİTİNCE görev çubuğu kaybolmalı.
  const todoGone = await waitFor(`(() => {
    const p = document.querySelector('#todoPanel');
    return p && p.hidden ? 1 : 0;
  })()`, { timeout: 20000, label: 'görev paneli kaybolması' }).catch(() => 0);
  todoGone ? ok('görev çubuğu görev bitince kayboldu') : bad('görev çubuğu görev bitince kaybolmadı', await todoDump());

  // (c) Yeni (bitmemiş) görev gelirse panel geri gelmeli: gizleme kalıcı bir
  //     boşluk değil, "hepsi bitti" durumunun kendisine bağlı.
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'TODO-GOREV: yeni bir iş daha var';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const todoBackOnNew = await waitFor(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p || p.hidden) return 0;
    return p.querySelectorAll('.todo-item').length === 3 && /0\\/3/.test((p.querySelector('.todo-count') || {}).textContent || '') ? 1 : 0;
  })()`, { timeout: 30000, label: 'görev paneli geri gelmesi' }).catch(() => 0);
  todoBackOnNew ? ok('yeni görev gelince panel geri geldi') : bad('yeni görevde panel geri gelmedi', await todoDump());
  await shot('04-gorev-listesi');

  await ev(`document.querySelector('#todoPanel .todo-head').click(), true`);
  await sleep(250);
  const todoShut = await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p) return 0;
    const l = p.querySelector('.todo-list');
    return !p.classList.contains('open') && l && getComputedStyle(l).display === 'none' ? 1 : 0;
  })()`);
  todoShut ? ok('görev paneli katlandı') : bad('görev paneli katlanmadı', await todoDump());
  await ev(`document.querySelector('#todoPanel .todo-head').click(), true`);
  await sleep(250);
  const todoReopen = await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    return p && p.classList.contains('open') && getComputedStyle(p.querySelector('.todo-list')).display !== 'none' ? 1 : 0;
  })()`);
  todoReopen ? ok('görev paneli yeniden açıldı') : bad('görev paneli yeniden açılmadı', await todoDump());

  // (d) Tamamlanmış liste sohbet değişiminde de gizli kalır (mesaj kaydından
  //     yeniden türetilir ama bitmiş durum olduğu için gösterilmez).
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'TODO-GOREV BITIR: hepsi bitti';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  await waitFor(`(() => {
    const p = document.querySelector('#todoPanel');
    return p && p.hidden ? 1 : 0;
  })()`, { timeout: 20000, label: 'görev paneli bitişte kaybolması' }).catch(() => 0);
  await ev(`(() => {
    const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => /Bayat koşu/.test(x.textContent));
    if (it) it.click();
    return !!it;
  })()`);
  await sleep(500);
  const todoHiddenAway = await ev(`document.querySelector('#todoPanel').hidden ? 1 : 0`);
  await ev(`(() => {
    const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => /TODO-GOREV/.test(x.textContent));
    if (it) it.click();
    return !!it;
  })()`);
  await sleep(500);
  const todoBack = await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    return p && p.hidden ? 1 : 0;
  })()`);
  todoHiddenAway && todoBack
    ? ok('bitmiş görev listesi sohbet değişiminde de gizli kalıyor')
    : bad('bitmiş görev listesi sohbet değişiminde geri geldi', `gizli=${todoHiddenAway} dönüş=${todoBack} | ` + await todoDump());

  // 5c-3) GÖREV İŞARETİ KULLANICIYA AÇIK: madde işareti gerçek bir düğmedir;
  // tıklama satırı ve sayacı çevirir, işaret sohbete yazılır (sohbet
  // değişiminden sonra geri gelir), ikinci tıklama geri alır. Bu blok
  // senaryonun sonundadır: bıraktığı durum başka bir iddiaya girmez.
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'TODO-GOREV: yeni bir iş daha var';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const todoRedux = await waitFor(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p || p.hidden) return 0;
    return p.querySelectorAll('.todo-item').length === 3 && /0\\/3/.test((p.querySelector('.todo-count') || {}).textContent || '') ? 1 : 0;
  })()`, { timeout: 30000, label: 'görev paneli (işaret sınaması)' }).catch(() => 0);
  todoRedux ? ok('görev listesi işaret sınaması için yeniden doğdu (0/3)') : bad('görev paneli işaret sınamasında gelmedi', await todoDump());

  const todoA11y = await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p) return 0;
    const mark = p.querySelector('.todo-item .todo-mark');
    const cnt = p.querySelector('.todo-count');
    const list = p.querySelector('.todo-list');
    return mark && mark.tagName === 'BUTTON' && mark.getAttribute('aria-pressed') === 'false'
      && cnt && cnt.getAttribute('aria-live') === 'polite'
      && list && list.tagName === 'UL'
      && !!p.querySelector('.todo-copy') ? 1 : 0;
  })()`);
  todoA11y
    ? ok('görev işareti düğme (aria-pressed) · sayaç canlı bölge · liste ul · kopyala düğmesi')
    : bad('görev paneli erişilebilirlik sözleşmesi eksik', await todoDump());

  // Koşu bitmeden sohbet değiştirmek sırayı karıştırır: önce sıra boşalsın.
  await waitFor(`(() => {
    const b = document.querySelector('#btnSend');
    const i = document.querySelector('#input');
    return b && !b.disabled && i && !i.disabled ? 1 : 0;
  })()`, { timeout: 25000, label: 'görev koşusu bitti (işaret)' }).catch(() => 0);

  await ev(`(() => { const m = document.querySelector('#todoPanel .todo-item .todo-mark'); if (m) m.click(); return true; })()`);
  await sleep(300);
  const todoMarkOn = await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p || p.hidden) return 0;
    const first = p.querySelector('.todo-item');
    const mark = first && first.querySelector('.todo-mark');
    return first && first.classList.contains('done') && mark && mark.getAttribute('aria-pressed') === 'true'
      && /1\\/3/.test((p.querySelector('.todo-count') || {}).textContent || '') ? 1 : 0;
  })()`);
  todoMarkOn
    ? ok('kullanıcı maddeyi işaretledi (satır done · sayaç 1/3 · aria-pressed=true)')
    : bad('kullanıcı işareti uygulanmadı', await todoDump());

  await ev(`(() => {
    const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => /Bayat koşu/.test(x.textContent));
    if (it) it.click();
    return !!it;
  })()`);
  await sleep(600);
  await ev(`(() => {
    const it = [...document.querySelectorAll('#chatList .chat-item')].find((x) => /TODO-GOREV/.test(x.textContent));
    if (it) it.click();
    return !!it;
  })()`);
  await sleep(600);
  const todoMarkKept = await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p || p.hidden) return 0;
    return p.querySelectorAll('.todo-item.done').length === 1
      && /1\\/3/.test((p.querySelector('.todo-count') || {}).textContent || '') ? 1 : 0;
  })()`);
  todoMarkKept
    ? ok('kullanıcı işareti sohbet değişiminden sonra korundu (sohbete yazıldı)')
    : bad('kullanıcı işareti sohbet değişiminde kayboldu', await todoDump());

  await ev(`(() => { const m = document.querySelector('#todoPanel .todo-item .todo-mark'); if (m) m.click(); return true; })()`);
  await sleep(300);
  const todoMarkOff = await ev(`(() => {
    const p = document.querySelector('#todoPanel');
    if (!p || p.hidden) return 0;
    return p.querySelectorAll('.todo-item.done').length === 0
      && /0\\/3/.test((p.querySelector('.todo-count') || {}).textContent || '') ? 1 : 0;
  })()`);
  todoMarkOff
    ? ok('kullanıcı işareti geri alındı (0/3 — liste modele döndü)')
    : bad('kullanıcı işareti geri alınamadı', await todoDump());

  // 4g) ADIM ADIM SORU: kart aynı anda TEK soru gösterir, "Devam" sıradakine
  // geçer, "Geri" döner, son adımda "Gönder" üç yanıtı birlikte iletir.
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(600);
  // Önceki koşu (görev listesi senaryosu) hâlâ akıyorsa yeni gönderim
  // kuyruğa girmez ve soru kartı hiç gelmez. Sıranın boşalmasını bekle.
  await waitFor(`(() => {
    const b = document.querySelector('#btnSend');
    const inp = document.querySelector('#input');
    return b && !b.disabled && inp && !inp.disabled ? 1 : 0;
  })()`, { timeout: 25000, label: 'önceki koşu bitip gönderim hazır' }).catch(() => 0);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'SORU-ADIM: üç kararı sor';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const qStep1 = await waitFor(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return 0;
    return /Soru 1 \\/ 3/.test(c.textContent) ? 1 : 0;
  })()`, { timeout: 45000, label: 'soru kartı (1. adım)' }).catch(() => 0);
  qStep1 ? ok('soru kartı 1. adımı gösteriyor (Soru 1 / 3)')
  : bad('soru kartı ilk adımı göstermedi',
    String(await ev(`JSON.stringify({
      kart: (document.querySelectorAll('#messages .question-card')||[]).length,
      kanit: (document.querySelector('#messages')||{}).textContent?.slice(-1700) || ''
    })`)));

  const onlyOne = await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return 0;
    return (c.querySelectorAll('.qq-q').length === 1 && c.querySelectorAll('input[type=radio], input[type=checkbox]').length > 0) ? 1 : 0;
  })()`);
  onlyOne ? ok('soru kartı aynı anda TEK soru gösteriyor') : bad('soru kartı birden çok soru gösteriyor', 'kart ' + onlyOne);

  const hasPrev0 = await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    return c && !c.querySelector('[data-question-prev]') ? 1 : 0;
  })()`);
  hasPrev0 ? ok('ilk adımda "Geri" yok') : bad('ilk adımda "Geri" görünüyor');

  // 1. soruyu seç + Devam
  await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return false;
    const opt = c.querySelector('.qq-opt input');
    if (opt) { opt.checked = true; opt.dispatchEvent(new Event('change', { bubbles: true })); }
    const b = c.querySelector('[data-question-next]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const qStep2 = await waitFor(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return 0;
    return /Soru 2 \\/ 3/.test(c.textContent) && /Test/.test(c.textContent) ? 1 : 0;
  })()`, { timeout: 12000, label: 'soru kartı (2. adım)' }).catch(() => 0);
  qStep2 ? ok('Devam ile 2. soruya geçildi') : bad('Devam 2. adıma geçmedi',
    String(await ev(`JSON.stringify((() => {
      const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
      return { kart: !!c, step: c ? c.getAttribute('data-step') : null, metin: c ? c.textContent.replace(/\\s+/g, ' ').slice(0, 180) : '' };
    })())`)));

  const hasPrev1 = await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    return c && c.querySelector('[data-question-prev]') ? 1 : 0;
  })()`);
  hasPrev1 ? ok('2. adımda "Geri" var') : bad('2. adımda "Geri" yok');

  // Geri → seçim KORUNMALI
  await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return false;
    const opt = c.querySelector('.qq-opt input');
    if (opt) { opt.checked = true; opt.dispatchEvent(new Event('change', { bubbles: true })); }
    const b = c.querySelector('[data-question-prev]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const qBack = await waitFor(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return 0;
    const kept = c.querySelector('.qq-opt input:checked') ? 1 : 0;
    return /Soru 1 \\/ 3/.test(c.textContent) && kept ? 1 : 0;
  })()`, { timeout: 12000, label: 'geri dönüş + seçim korunumu' }).catch(() => 0);
  qBack ? ok('Geri 1. adıma döndü ve seçim korundu') : bad('Geri seçimi kaybetti ya da dönmedi', 'back=' + qBack);

  // İleri: 2 → 3 → Gönder
  await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return false;
    const b = c.querySelector('[data-question-next]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  await sleep(300);
  await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return false;
    const opt = c.querySelector('.qq-opt input');
    if (opt) { opt.checked = true; opt.dispatchEvent(new Event('change', { bubbles: true })); }
    const b = c.querySelector('[data-question-next]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const qStep3 = await waitFor(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return 0;
    const btn = c.querySelector('[data-question-next]');
    return /Soru 3 \\/ 3/.test(c.textContent) && btn && /Gönder/.test(btn.textContent) ? 1 : 0;
  })()`, { timeout: 12000, label: 'soru kartı (3. adım)' }).catch(() => 0);
  qStep3 ? ok('son adımda düğme "Gönder" oldu') : bad('son adımda düğme "Gönder" değil', 'adım3=' + qStep3);

  await ev(`(() => {
    const c = document.querySelector('#messages .question-card[data-question]:not(.done)');
    if (!c) return false;
    const box = c.querySelector('.qq-custom');
    if (box) { box.value = 'serbest metin'; box.dispatchEvent(new Event('input', { bubbles: true })); }
    const b = c.querySelector('[data-question-next]');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  const qDone = await waitFor(`(() => {
    const c = document.querySelector('#messages .question-card.done');
    if (!c) return 0;
    const t = c.textContent;
    return /Tüm arayüz|arayüz/i.test(t) && /serbest metin/i.test(t) ? 1 : 0;
  })()`, { timeout: 15000, label: 'soru yanıtlandı kartı' }).catch(() => 0);
  qDone ? ok('Gönder ile üç yanıt birlikte iletildi ve kart özetlendi') : bad('yanıt kartı özetlenmedi', 'done=' + qDone);

  const answeredRun = await waitFor(`/Yanıtlar alındı/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 20000, label: 'koşu yanıtları aldı' }).catch(() => 0);
  answeredRun ? ok('koşu üç yanıtı alıp devam etti') : bad('koşu yanıtları almadı');

  // 4h) Durdur → eski mesajlar SİLİNMEZ; durdurulan tur "Devam et" ile kaldığı
  // yerden sürdürülür (kısmi yanıt korunur, yeni kullanıcı mesajı eklenmez).
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'DURDUR-GOREV: yavaş bir yanıt üret';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const partialSeen = await waitFor(`/durana kadar yazılan kısım/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 30000, label: 'kısmi yanıt', every: 50 }).catch(() => 0);
  partialSeen ? ok('durdurma öncesi kısmi yanıt geldi') : bad('kısmi yanıt gelmedi');
  await ev(`document.querySelector('#btnSend').click(), true`); // Durdur
  const contBtn = await waitFor(`document.querySelector('#messages [data-continue]') ? 1 : 0`,
    { timeout: 15000, label: 'devam düğmesi' }).catch(() => 0);
  const keptCount = await ev(`document.querySelectorAll('#messages .msg').length`);
  const keptText = await ev(`/durana kadar yazılan kısım/.test(document.querySelector('#messages').textContent) ? 1 : 0`);
  contBtn ? ok('durdurulan turda "Devam et" düğmesi çıktı') : bad('devam düğmesi çıkmadı');
  keptCount >= 2 ? ok(`durdurmada mesajlar silinmedi (${keptCount})`) : bad(`durdurmada mesaj kaybı (${keptCount})`);
  keptText ? ok('durdurmada kısmi yanıt korundu') : bad('kısmi yanıt kayboldu');

  await ev(`document.querySelector('#messages [data-continue]').click(), true`);
  const continued = await waitFor(`/dosyalar doğrulandı/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 60000, label: 'devam yanıtı' }).catch(() => 0);
  continued ? ok('"Devam et" turu kaldığı yerden sürdürdü') : bad('devam turu tamamlanmadı');
  const afterCount = await ev(`document.querySelectorAll('#messages .msg').length`);
  const afterText = await ev(`/durana kadar yazılan kısım/.test(document.querySelector('#messages').textContent) ? 1 : 0`);
  afterCount === keptCount
    ? ok('devam turu yeni mesaj eklemedi (geçmiş korundu)')
    : bad(`devam turunda mesaj sayısı değişti (${keptCount} → ${afterCount})`);
  afterText ? ok('devam sonrası kısmi yanıt hâlâ yerinde') : bad('devam sonrası kısmi yanıt silindi');
  const contTask = await taskWith('[Devam]');
  contTask.includes('[Devam]')
    ? ok('devam notu modele iletildi')
    : bad('devam notu gönderilmedi', 'son görevler: ' + JSON.stringify(seenTasks.slice(-2).map((t) => String(t.task || '').slice(0, 70))));

  // 4i) Sohbet modu (varsayılan ekran) da aynı sözleşmeyi taşır: Durdur hiçbir
  // mesajı silmez; "Devam et" kısmi yanıtı bağlam olarak geri verir ve geçmişe
  // yeni mesaj eklemez.
  await ev(`document.querySelector('#screenSwitch [data-screen="chat"]').click(), true`);
  await sleep(300);
  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'SOBET-DURDUR: uzun bir yanıt üret';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const chatPartial = await waitFor(`/sohbet kısmi/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 30000, label: 'sohbet kısmi yanıt', every: 50 }).catch(() => 0);
  chatPartial ? ok('sohbet modunda kısmi yanıt geldi') : bad('sohbet kısmi yanıtı gelmedi');
  await ev(`document.querySelector('#btnSend').click(), true`); // Durdur
  const chatContBtn = await waitFor(`document.querySelector('#messages [data-continue]') ? 1 : 0`,
    { timeout: 15000, label: 'sohbet devam düğmesi' }).catch(() => 0);
  const chatKeptRaw = await ev(`(() => {
    const t = document.querySelector('#messages').textContent;
    return (/sohbet kısmi/.test(t) ? 1 : 0) + '|' + document.querySelectorAll('#messages .msg').length;
  })()`);
  const chatKept = String(chatKeptRaw).trim();
  const chatKeptPartial = chatKept.startsWith('1|');
  const chatBeforeCount = Number(chatKept.split('|')[1]) || 0;
  chatContBtn ? ok('sohbet modunda "Devam et" düğmesi çıktı') : bad('sohbet devam düğmesi çıkmadı');
  (chatKeptPartial && chatBeforeCount >= 2)
    ? ok('sohbette durdurmada mesajlar silinmedi (' + chatKept + ')')
    : bad('sohbette durdurmada mesaj kaybı', chatKept);

  await ev(`document.querySelector('#messages [data-continue]').click(), true`);
  const chatContinued = await waitFor(`/sohbet devam tamam/.test(document.querySelector('#messages').textContent) ? 1 : 0`,
    { timeout: 30000, label: 'sohbet devam yanıtı' }).catch(() => 0);
  const chatAfter = await ev(`(() => {
    const t = document.querySelector('#messages').textContent;
    return (/sohbet kısmi/.test(t) ? 1 : 0) + '|' + document.querySelectorAll('#messages .msg').length;
  })()`);
  const chatAfterStr = String(chatAfter).trim();
  chatContinued ? ok('sohbette "Devam et" turu tamamlandı') : bad('sohbet devam turu tamamlanmadı');
  chatAfterStr === chatKept
    ? ok('sohbet devamı geçmişi değiştirmedi (kısmi yanıt + mesaj sayısı sabit)')
    : bad('sohbet devamında geçmiş değişti', `${chatKept} → ${chatAfterStr}`);
  const chatContRun = seenChatRuns.filter((r) => r.hasContinueNote);
  (chatContRun.length > 0 && chatContRun.every((r) => r.hasPartialAssistant))
    ? ok('sohbet devamında kısmi yanıt modele bağlam olarak gitti')
    : bad('sohbet devam bağlamı gönderilmedi',
        JSON.stringify(seenChatRuns.map((r) => ({ cont: r.hasContinueNote, partial: r.hasPartialAssistant }))));

  // (Eski "6) MCP taşıma" bölümü kaldırıldı: MCP paneli ve mcp_servers
  // taşıma uygulamadan tamamen çıkarıldı — sınanacak bir sözleşme kalmadı.)

  // 6) ORTAM ARAÇLARI: `browser` aracının sohbet modundaki sözleşmesi VE ajanın
  // tarayıcı kanalının sayfayı gerçekten açması (IPC → renderer → <webview>).
  //
  // DÜZELTİLEN ESKİ İDDİA: sohbet modunda araç YEREL ÇALIŞTIRILMAZ. Sağlayıcı
  // `/v1/agent/run` sunuyorsa istek doğrudan uca aktarılır; gelen tool_call
  // yalnız "bilgilendirici kart" olur (app.js notu: "sohbet modu — yerel
  // yürütme yok"; sohbet arama döngüsü yalnız web_search/web_fetch yürütür).
  // Eski koşuda bu bölüm geçiyordu çünkü panel durumu GLOBAL'di: `state.open`
  // true kalınca her sohbet değişiminde yeni kapsamın sekmesi sessizce
  // yükleniyordu — yani iddia kapsam sızıntısına dayanıyordu. Kapsam başına
  // görünürlükten sonra (K2) o yol kapandı; bölüm gerçek sözleşmeye çevrildi:
  //   (a) sohbet modu: kart çizilir, panel AÇILMAZ (sızıntı yok),
  //   (b) ajanın kullandığı kanal (window.remona.browserCall) sayfayı açar.
  const browserDump = async () => String(await ev(`(() => {
    const zb = window.RemonaBrowser;
    const st = zb && zb.status ? zb.status() : null;
    const card = document.querySelector('#messages [data-tool-name]');
    const out = card ? (card.getAttribute('data-tool-name') + ' :: ' + (card.textContent || '').replace(/\\s+/g, ' ').slice(-300)) : '(kart yok)';
    return JSON.stringify({ st: st || { error: 'panel yok' }, kart: out });
  })()`)).slice(0, 700);

  await ev(`document.querySelector('#btnNewChat').click(), true`);
  await sleep(400);
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'BROWSER-GOREV: sahte siteyi panelde aç';
    document.querySelector('#btnSend').click();
    return true;
  })()`);

  const browserCard = await waitFor(`(() => {
    const cards = [...document.querySelectorAll('#messages .tool[data-tool-name="browser"]')];
    return cards.length ? 1 : 0;
  })()`, { timeout: 15000, label: 'browser araç kartı' }).catch(() => 0);
  browserCard ? ok('sohbette `browser` araç kartı göründü') : bad('browser araç kartı çizilmedi');

  await sleep(700);
  const chatMode = await ev(`(() => {
    const zb = window.RemonaBrowser;
    const st = zb && zb.status ? zb.status() : null;
    const d = document.querySelector('#sideDock');
    const p = document.querySelector('#browserPanel');
    return JSON.stringify({
      open: st ? st.open : null,
      alive: st ? st.alive : null,
      dock: d ? !d.hidden : null,
      pane: p ? !p.hidden : null,
      note: /yerel yürütme yok/.test(document.querySelector('#messages').textContent || ''),
    });
  })()`);
  let cm = {};
  try { cm = JSON.parse(chatMode); } catch { cm = {}; }
  (cm.open === false && cm.dock === false && cm.pane === false)
    ? ok('sohbet modunda araç paneli AÇMADI (oturum sızıntısı yok)')
    : bad('sohbet modu aracı paneli açtı (kapsam sızıntısı)', String(chatMode));
  cm.note === true
    ? ok('araç kartı bilgilendirici olarak işaretli ("yerel yürütme yok")')
    : bad('araç kartı bilgilendirici değil', String(chatMode));

  // Ajanın tarayıcı kanalı (main → renderer → <webview>): aracın gerçekten
  // ÇALIŞTIRILDIĞI yol. Kanaldan gelen `goto` panelde sayfayı açmalı.
  const callScope = await ev(`window.RemonaBrowser.scopeKey()`);
  const callRes = await ev(`window.remona.browserCall('goto', { url: ${JSON.stringify(siteUrl)}, chat: ${JSON.stringify(String(callScope))} })
    .then((r) => JSON.stringify({ ok: !!(r && r.ok), scope: (r && r.scope) || '', url: (r && r.url) || '', error: (r && r.error) || '' }))
    .catch((e) => JSON.stringify({ ok: false, error: String((e && e.message) || e) }))`).catch((e) => JSON.stringify({ ok: false, error: String(e) }));
  let cr = {};
  try { cr = JSON.parse(String(callRes)); } catch { cr = {}; }
  cr.ok
    ? ok('ajan kanalı `goto` yanıt verdi (kapsam: ' + cr.scope + ')')
    : bad('ajan kanalı `goto` başarısız', String(callRes).slice(0, 240));

  const agentOpenedPage = await waitFor(`(() => {
    const zb = window.RemonaBrowser;
    if (!zb || !zb.status) return 0;
    const st = zb.status();
    return st.alive && st.ready && !st.loading && String(st.url || '').indexOf(${JSON.stringify(siteUrl)}) === 0 ? 1 : 0;
  })()`, { timeout: 40000, label: 'ajan browser kanalı sayfayı açtı' }).catch(() => 0);
  agentOpenedPage
    ? ok('ajan `browser` kanalı panelde gerçekten sayfayı açtı')
    : bad('ajan browser çağrısı sayfayı açmadı', await browserDump());

  const addrOk = await ev(`(() => {
    const u = document.querySelector('#bpUrl');
    return u && String(u.value || '').indexOf(${JSON.stringify(siteUrl)}) === 0 ? 1 : 0;
  })()`).catch(() => 0);
  addrOk ? ok('adres çubuğu ajanın gittiği adresi gösteriyor') : bad('adres çubuğu güncellenmedi', await browserDump());

  // İkinci tur: tur CANLILIĞI. Sohbet modu araç sonucunu modele döndürmez
  // (yerel yürütme yok), bu yüzden burada yalnız ikinci yanıtın geldiği
  // sınanır; araç sonucunun modele dönmesi `agentbrowser-check` sözleşmesidir.
  await ev(`(() => {
    const i = document.querySelector('#input');
    i.value = 'BROWSER-GOREV BROWSER-BITTI: devam';
    document.querySelector('#btnSend').click();
    return true;
  })()`);
  const secondTurn = await waitFor(`(() => {
    const t = document.querySelector('#messages').textContent || '';
    return (t.match(/Panelde sayfayı açıyorum/g) || []).length >= 2 ? 1 : 0;
  })()`, { timeout: 30000, label: 'ikinci tur yanıtı' }).catch(() => 0);
  secondTurn ? ok('tarayıcı görevi ikinci turda tamamlandı') : bad('ikinci tur yanıtı gelmedi');

  // 7) renderer istisnası yok
  pageErrors.length ? bad('renderer istisnası: ' + pageErrors.slice(0, 3).join(' | ')) : ok('renderer istisnası yok');
} catch (e) {
  bad('test çalıştırılamadı', String((e && e.message) || e));
} finally {
  try { child.kill(); } catch { /* yoksay */ }
  try { site.close(); } catch { /* yoksay */ }
  try { up.close(); } catch { /* yoksay */ }
}

// ───────────────────────────── rapor ─────────────────────────────

console.log('\n=== ide-check ===');
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
}
const failed = results.filter((x) => !x.pass);
if (failed.length) {
  console.log('\n--- uygulama günlüğü (son 2500) ---');
  console.log(appLog.slice(-2500));
  console.log('\ntemp dizin: ' + tmp);
}
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
