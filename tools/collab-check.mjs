#!/usr/bin/env node
// AJANLAR ARASI KOORDİNASYON denetimi (providers/collab.js + agent.js kapıları).
//
// Sözleşme: aynı çalışma alanında birden fazla ajan (paralel alt ajanlar, yan
// yana sohbetler, AYRI uygulama pencereleri) aynı dosyalara yazabilir. Her ajan
// değiştirdiği yolu TALEP eder ("ben bunu değiştiriyorum"); başka CANLI bir
// ajanın tuttuğu yola yazmak reddedilir; YALNIZ talep almış ama yazmamış bitmiş
// ajan kimseyi kilitlemez (uyarı olarak bildirilir ve devralınır) — oysa YAZMIŞ
// bir ajanın yolu turu bitse bile korunur (bkz. bölüm 11); ajanlar birbirine
// mesaj bırakabilir.
//
// Doğrulanan sözleşmeler:
//   · talep/çakışma/çakışan dizin kapsaması (overlaps) ve hiçbir şeyin kısmen
//     alınmaması (atomik talep),
//   · CANLI tutucu yazmayı ENGELLER; yazan ajan engellendiğini ve ne
//     yapabileceğini net bir metinle görür (dosya DEĞİŞMEZ),
//   · YAZMIŞ bitmiş ajanın yolu KORUNUR (başka yazamaz, sahibi yazabilir);
//     yalnız talep almış/kalbi durmuş ajan engellemez: yazılır, uyarı bildirilir,
//     talep devralınır,
//   · süreçler arası görünürlük: başka süreçteki ajan canlı görünür ve onun
//     talebi de yazmayı engeller (iki uygulama penceresi senaryosu),
//   · ajanlar arası mesaj: gönderilen metin alıcının turunda sistem notu olur
//     ve `collab_message` olayı yayılır,
//   · `collab` aracı: status/claim/release/message/inbox + çakışma yönlendirmesi,
//   · kabuk kapısı: komut başka ajanın tuttuğu dosyayı anıyorsa çalışmaz,
//   · bundan doğan bildirim ("X şu yolları talep etti / değiştirdi").
//
// Kullanım: node tools/collab-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const A = require(path.join(appDir, 'providers', 'agent.js'));
const C = require(path.join(appDir, 'providers', 'collab.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-collab-'));

// ── sahte uç (agentloop-check ile aynı biçim): koşuları Electron'suz koşar ──
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const toolFrame = (id, name, args, index = 0) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });

// B07 çift-teslim koruması run_id başına etki izi tutar (yeniden başlatma
// senaryosu). Bu denetim aynı sohbet kimliğiyle ARDIŞIK ayrı koşular kuruyor;
// üretimde her koşunun kimliği benzersizdir. Aksi hâlde ikinci koşunun yazımı
// "yinelenen teslim" sayılırdı (gerçek regresyon değil, fikstür varsayımı).
let runSeq = 0;

async function runScript({ workspace, mode = 'full', script, task = 'işi yap', collab = null, chatId = 'chat', agentTitle = 'Ajan', agentKind = 'chat' }) {
  const requests = [];  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ url: req.url, body: (() => { try { return JSON.parse(body); } catch { return null; } })() });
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
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx: 128000 }] },
    request: { model: 'mock-model', task, workspace, mode, run_id: 'run-' + chatId + '-' + (++runSeq), chat_id: chatId, agent_title: agentTitle, agent_kind: agentKind },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
    collab,
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await sleep(30);
  return { summary, requests, events };
}

const evs = (run, name) => run.events.filter(([ev]) => ev === name).map(([, p]) => p);
const lastToolResults = (run) => {
  // Her turun tool_result çerçeveleri: modelin gördüğü hata metinleri.
  return run.requests.map((r) => r.body && Array.isArray(r.body.messages) ? r.body.messages : []).flat();
};

// ── 1) birim: yol karşılaştırma ──
{
  check('overlaps: aynı yol', C.overlaps('a/b.js', 'a/b.js'));
  check('overlaps: dizin kapsar', C.overlaps('renderer', 'renderer/app.js') && C.overlaps('renderer/app.js', 'renderer'));
  check('overlaps: joker her şeyi kapsar', C.overlaps('*', 'a/b.js'));
  check('overlaps: farklı dosyalar çakışmaz', !C.overlaps('a/b.js', 'a/c.js'));
  check('overlaps: ortak önek ama ayrı dizin', !C.overlaps('src/app', 'src/application'));
  check('norm: ters eğik çizgi ve ./ temizlenir', C.norm('.\\renderer\\app.js') === 'renderer/app.js' && C.norm('./a/') === 'a');
  check('safeId: yol ayırıcıları kaçırılır', !/[\\/]/.test(C.safeId('a/../b c')) && C.safeId('') === 'ajan');
  // Komut yazma niyeti: kapı yalnız YAZANI engeller, okuyanı serbest bırakır
  // (salt-okunur komutu engellemek ajanı kör bırakır — bkz. collab.js başlığı).
  check('komut: salt-okunur inceleme yazma sayılmaz',
    !C.commandWrites('node --check renderer/app.js') && !C.commandWrites('type a.js')
    && !C.commandWrites('Get-Item a.js') && !C.commandWrites('findstr /n x a.js'));
  check('komut: yönlendirme yazma sayılır', C.commandWrites('echo X > a.js') && C.commandWrites('echo X >> a.js'));
  check('komut: yazma/silme fiili yazma sayılır',
    C.commandWrites('del a.js') && C.commandWrites('Remove-Item a.js') && C.commandWrites('copy a.js b.js'));
  check('komut: program çalıştırma yazma sayılır', C.commandWrites('node src/a.js') && C.commandWrites('npm run build'));
  check('komut: sözdizimi kontrolü zinciri salt-okunur kalır', !C.commandWrites('node --check a.js && node -c b.js'));
  // Yıkıcı git yazmadır (başka ajanın işini geri almak); status/diff salt-okunur.
  check('komut: yıkıcı git yazma sayılır, salt-okunur git sayılmaz',
    C.commandWrites('git checkout -- a.js') && C.commandWrites('git reset --hard')
    && !C.commandWrites('git status') && !C.commandWrites('git diff a.js'));
}

// ── 2) birim: talep, çakışma, bırakma, mesaj (aynı süreç) ──
{
  const svcA = C.createCollab();
  const svcB = C.createCollab();          // ayrı "süreç" örneği: defter diskten okunur
  const ws = path.join(TMP, 'unit');
  fs.mkdirSync(ws, { recursive: true });
  const a = svcA.handle({ workspace: ws, id: 'a1', title: 'Sohbet A', mode: 'full' });
  const b = svcB.handle({ workspace: ws, id: 'b1', title: 'Sohbet B', mode: 'full' });

  const r1 = a.claim(['src'], { intent: 'modülü bölüyorum' });
  check('talep: dizin talebi alınır', r1.ok && r1.granted[0] === 'src');
  check('talep: defter diskte (başka örnek görür)', fs.existsSync(path.join(ws, '.remona', 'collab', 'agents', 'a1.json')));

  const r2 = b.claim(['src/app.js'], { intent: 'kendi işim' });
  check('talep: kapsanan yol çakışır ve ALINMAZ', !r2.ok && r2.conflicts.length === 1 && r2.conflicts[0].by.id === 'a1');
  const r3 = b.claim(['tools/other.mjs']);
  check('talep: çakışmayan yol alınır', r3.ok && r3.granted[0] === 'tools/other.mjs');

  const gA = b.guard(['src/app.js'], { tool: 'write_file' });
  check('kapı: canlı başka ajan engeller', !gA.ok && gA.blocked[0].by.title === 'Sohbet A' && gA.blocked[0].live === true);
  const gSelf = a.guard(['src/app.js']);
  check('kapı: kendi talebi kendini engellemez', gSelf.ok);
  const gRead = b.claim(['docs'], { kind: 'read' });
  check('okuma talebi: alınır (engellemez)', gRead.ok);
  const gReadWrite = a.guard(['docs/x.md']);
  check('kapı: okuma talebi ENGEL değil (uyarı)', gReadWrite.ok && gReadWrite.warnings.length === 1);

  const rel = a.release(['src']);
  check('bırakma: kayıt silinir', rel.released === 1 && rel.remaining.length === 0);
  const r4 = b.claim(['src/app.js']);
  check('bırakmadan sonra talep alınır', r4.ok);

  const sent = a.message('b1', 'modülü böldüm, src/app.js sende', 'note');
  check('mesaj: canlı ajana bırakılır', sent.ok === true);
  const inbox = b.inbox();
  // Kutuya duyurular da düşer (A talep aldığında B'ye haber gider): asıl
  // sözleşme, mesajın KENDİSİNİN ve gönderenin doğru olması.
  const got = inbox.find((m) => m.from.id === 'a1' && /src\/app\.js sende/.test(m.text));
  check('mesaj: alıcı okur', !!got && got.kind === 'note', JSON.stringify(inbox).slice(0, 200));
  check('mesaj: duyurular da teslim edilir', inbox.some((m) => m.kind === 'announce'), JSON.stringify(inbox.map((m) => m.kind)));
  check('mesaj: okunduktan sonra kuyruk boşalır', b.inbox().length === 0);
  // Yayın (`to:"*"`): tüm canlı ajanlara gider — joker `safeId` ile bozulmaz.
  const bc = a.message('*', 'herkese duyuru', 'note');
  check('mesaj: yayın tüm canlı ajanlara gider', bc.ok === true && bc.to.includes('b1'), JSON.stringify(bc));
  check('mesaj: yayın alıcıya ulaştı', b.inbox().some((m) => /herkese duyuru/.test(m.text)));

  const board = svcA.board(ws, 'a1');
  check('defter: iki ajan listelenir', board.agents.length === 2 && board.agents.every((x) => x.live));
  check('defter metni: kim neyi tutuyor yazar', /Sohbet B/.test(C.boardText(board, 'a1')) && /src\/app\.js/.test(C.boardText(board, 'a1')));
  b.finish();
  a.finish();
}

// ── 3) bitmiş ajan ENGELLEMEZ: uyarı + devralma ──
{
  const svc = C.createCollab();
  const ws = path.join(TMP, 'idle');
  fs.mkdirSync(ws, { recursive: true });
  const dead = svc.handle({ workspace: ws, id: 'd1', title: 'Bitmiş Ajan', mode: 'full' });
  dead.claim(['tools/x.mjs'], { intent: 'işi bitmiş' });
  dead.finish();
  const me = svc.handle({ workspace: ws, id: 'm1', title: 'Ben', mode: 'full' });
  const g = me.guard(['tools/x.mjs']);
  check('bitmiş ajan: yazmayı ENGELLEMEZ', g.ok === true && g.blocked.length === 0);
  check('bitmiş ajan: uyarı verilir', g.warnings.length === 1 && /tools\/x\.mjs/.test(C.warningText(g.warnings)));
  me.finish();
  // Kalbi durmuş (başka süreç) kayıt: canlı sayılmaz.
  const stale = { v: 1, id: 'ghost', instance: 'pYabanci-1', title: 'Hayalet', kind: 'chat', status: 'working', at: Date.now() - (C.ALIVE_MS + 60000), claims: [{ path: 'tools/y.mjs', kind: 'edit', at: Date.now() - 90000, until: Date.now() + 600000 }] };
  fs.mkdirSync(path.join(ws, '.remona', 'collab', 'agents'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.remona', 'collab', 'agents', 'ghost.json'), JSON.stringify(stale), 'utf8');
  const g2 = svc.handle({ workspace: ws, id: 'm2', title: 'Ben 2' }).guard(['tools/y.mjs']);
  check('kalbi durmuş süreç: engellemez (uyarı)', g2.ok === true && g2.warnings.length === 1);
}

// ── 4) süreçler arası: ayrı uygulama penceresi senaryosu ──
{
  const ws = path.join(TMP, 'cross');
  fs.mkdirSync(ws, { recursive: true });
  const childFile = path.join(ws, 'child-agent.cjs');
  fs.writeFileSync(childFile, `
'use strict';
const path = require('path');
const C = require(process.argv[2]);
const svc = C.createCollab();
const h = svc.handle({ workspace: process.argv[3], id: 'pencere-2', title: 'İkinci pencere', mode: 'full' });
h.claim(['providers/collab.js'], { intent: 'ikinci pencerede düzenliyorum' });
process.stdout.write('READY\\n');
setTimeout(() => process.exit(0), 8000);
`, 'utf8');
  const child = spawn(process.execPath, [childFile, path.join(appDir, 'providers', 'collab.js'), ws], { stdio: ['ignore', 'pipe', 'pipe'] });
  const ready = await new Promise((resolve) => {
    let buf = '';
    const t = setTimeout(() => resolve(false), 5000);
    child.stdout.on('data', (d) => { buf += String(d); if (buf.includes('READY')) { clearTimeout(t); resolve(true); } });
    child.on('exit', () => { clearTimeout(t); resolve(false); });
  });
  check('süreçler arası: çocuk süreç talebini yazdı', ready === true);
  const svc = C.createCollab();
  const board = svc.board(ws, '');
  const other = board.agents.find((x) => x.id === 'pencere-2');
  check('süreçler arası: kayıt defterde görünür', !!other && other.title === 'İkinci pencere');
  check('süreçler arası: CANLI sayılır (kalp atışı taze)', !!other && other.live === true);
  const me = svc.handle({ workspace: ws, id: 'pencere-1', title: 'Birinci pencere', mode: 'full' });
  const g = me.guard(['providers/collab.js']);
  check('süreçler arası: diğer pencerenin talebi yazmayı engeller', g.ok === false && /İkinci pencere/.test(C.conflictText(g.blocked)));
  me.release();
  child.kill();
  await new Promise((r) => child.on('exit', r));
}

// ── 5) uçtan uca: iki koşu, canlı tutucu, mesaj teslimi ──
{
  const ws = path.join(TMP, 'e2e');
  fs.mkdirSync(path.join(ws, 'renderer'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'renderer', 'app.js'), '// özgün içerik\nconst a = 1;\n', 'utf8');
  const svc = C.createCollab();

  // A: canlı kalacak ajan (koşusu bitmeden talebi duruyor gibi: handle açık tutulur).
  const holder = svc.handle({ workspace: ws, id: 'chatA', title: 'Sohbet A', mode: 'full', onEvent: () => {} });
  holder.claim(['renderer/app.js'], { intent: 'buton düzeltmesi' });

  // B: yazmaya çalışır → reddedilmeli, dosya DEĞİŞMEMELİ.
  const runB = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'chatB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('t1', 'write_file', { path: 'renderer/app.js', content: '// B yazdı\n' }), finish: 'tool_calls' },
      { frame: textFrame('yazamadım') },
    ],
  });
  const wrote = runB.events.filter(([ev, p]) => ev === 'tool_result' && p && String(p.output || '').length);
  const firstResult = wrote.length ? wrote[0][1] : null;
  check('uçtan uca: yazma reddedildi (is_error)', !!firstResult && firstResult.is_error === true);
  check('uçtan uca: hata metni tutucuyu adıyla söyler', !!firstResult && /Sohbet A/.test(String(firstResult.output)) && /YAZILMADI/.test(String(firstResult.display)));
  check('uçtan uca: hata metni çıkış yolu gösterir', !!firstResult && /collab action:"propose"/.test(String(firstResult.output)));
  check('uçtan uca: dosya DEĞİŞMEDİ', fs.readFileSync(path.join(ws, 'renderer', 'app.js'), 'utf8').startsWith('// özgün içerik'));
  check('uçtan uca: `collab` olayı engeli bildirdi', evs(runB, 'collab').some((p) => p && p.reason === 'blocked'));
  check('uçtan uca: engel kaydı tutucuyu taşıyor', evs(runB, 'collab').some((p) => p && p.reason === 'blocked' && p.blocked && p.blocked[0].by.id === 'chatA'));
  // Defter olayı board taşır (panel bu veriyle çizilir).
  const boardEv = evs(runB, 'collab').find((p) => p && p.board);
  check('uçtan uca: olay defter anlık görüntüsü taşır', !!boardEv && boardEv.board.agents.some((x) => x.title === 'Sohbet B'));

  // B: engellenen yolu İSTE (mesaj) → A'nın kutusuna düşer, A bir sonraki turunda okur.
  const runB2 = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'chatB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('t2', 'collab', { action: 'message', to: 'chatA', kind: 'request', text: 'renderer/app.js bana gerek — işin bitince bırakır mısın?' }), finish: 'tool_calls' },
      { frame: textFrame('istedim') },
    ],
  });
  const msgResult = evs(runB2, 'tool_result').find((p) => p && /mesaj gönderildi/.test(String(p.display || '')));
  check('uçtan uca: mesaj aracı gönderdi', !!msgResult && msgResult.is_error === false);

  // A: tur başında mesajı sistem notu olarak alır + `collab_message` olayı düşer.
  const inboxDir = path.join(ws, '.remona', 'collab', 'inbox', 'chatA');
  check('uçtan uca: mesaj A kutusuna yazıldı', fs.existsSync(inboxDir) && fs.readdirSync(inboxDir).filter((f) => f.endsWith('.json')).length >= 1);
  const runA = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'chatA',
    agentTitle: 'Sohbet A',
    script: [{ frame: textFrame('okudum, bitirince bırakıyorum') }],
  });
  const msgEvents = evs(runA, 'collab_message');
  const gotMsg = msgEvents.find((m) => /renderer\/app\.js bana gerek/.test(String(m.text)) && m.from && m.from.id === 'chatB');
  check('uçtan uca: A mesajı olayla aldı', !!gotMsg, JSON.stringify(msgEvents).slice(0, 240));
  const sysMsgs = runA.requests[0].body.messages.filter((m) => m.role === 'system' || m.role === 'user').map((m) => String(m.content));
  check('uçtan uca: mesaj modele SİSTEM NOTU olarak gitti', sysMsgs.some((t) => /\[Ajan mesajı · istek\]/.test(t) && /renderer\/app\.js bana gerek/.test(t)));
  // Açılış notu: koşu BAŞLARKEN başka CANLI ajan varsa verilir. B'nin ilk koşusu
  // sırasında A canlıydı ve dosyayı tutuyordu — not orada görünmeli.
  const bStart = runB.requests[0].body.messages.filter((m) => m.role === 'system').map((m) => String(m.content));
  check('uçtan uca: açılış notu canlı tutucuyu anlattı', bStart.some((t) => /\[Koordinasyon\]/.test(t) && /Sohbet A/.test(t) && /renderer\/app\.js/.test(t)), bStart.join(' | ').slice(0, 240));

  // A: bırakır → B yazabilir (kilitlenme yok).
  const runA2 = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'chatA',
    agentTitle: 'Sohbet A',
    script: [
      { frame: toolFrame('t3', 'collab', { action: 'release', paths: ['renderer/app.js'] }), finish: 'tool_calls' },
      { frame: textFrame('bıraktım') },
    ],
  });
  const relResult = evs(runA2, 'tool_result').find((p) => p && /talep bırakıldı/.test(String(p.display || '')));
  check('uçtan uca: bırakma aracı çalıştı', !!relResult && relResult.is_error === false);
  holder.finish();
  const runB3 = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'chatB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('t4', 'write_file', { path: 'renderer/app.js', content: '// B yazdı\n' }), finish: 'tool_calls' },
      { frame: textFrame('yazdım') },
    ],
  });
  const okResult = evs(runB3, 'tool_result').find((p) => p && /yazıldı/.test(String(p.display || '')));
  check('uçtan uca: bırakıldıktan sonra yazma başarılı', !!okResult && okResult.is_error === false);
  check('uçtan uca: dosya gerçekten yazıldı', fs.readFileSync(path.join(ws, 'renderer', 'app.js'), 'utf8').startsWith('// B yazdı'));
  // Yazma sonrası talep kendiliğinden doğar + duyuru diğer ajana bırakılır.
  const noteBoard = svc.board(ws, '');
  const bAgent = noteBoard.agents.find((x) => x.id === 'chatB');
  check('uçtan uca: yazma talebi kendiliğinden açıldı', !!bAgent && bAgent.claims.some((c) => c.path === 'renderer/app.js' && c.kind === 'edit'));
}

// ── 6) `collab` aracı: status / claim / inbox + kabuk kapısı ──
{
  const ws = path.join(TMP, 'tool');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'const a = 1;\n', 'utf8');
  const svc = C.createCollab();
  const other = svc.handle({ workspace: ws, id: 'other', title: 'Diğer Ajan', mode: 'full' });
  other.claim(['src/a.js'], { intent: 'benim işim' });

  const run = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'me',
    agentTitle: 'Ben',
    script: [
      { frame: toolFrame('c1', 'collab', { action: 'status' }), finish: 'tool_calls' },
      { frame: toolFrame('c2', 'collab', { action: 'claim', paths: ['src/a.js'], intent: 'ben de' }), finish: 'tool_calls' },
      { frame: toolFrame('c3', 'bash', { command: 'node src/a.js --check' }), finish: 'tool_calls' },
      { frame: toolFrame('c5', 'bash', { command: 'node --check src/a.js' }), finish: 'tool_calls' },
      { frame: toolFrame('c6', 'bash', { command: 'echo X > src/a.js' }), finish: 'tool_calls' },
      { frame: toolFrame('c4', 'collab', { action: 'inbox' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  const toolRes = evs(run, 'tool_result');
  const status = toolRes.find((p) => p && /koordinasyon ·/.test(String(p.display || '')));
  check('araç: status defteri yazdırır', !!status && status.is_error === false && /Diğer Ajan/.test(String(status.output)));
  const claim = toolRes.find((p) => p && /talep çakıştı/.test(String(p.display || '')));
  check('araç: çakışan talep reddedilir + yönlendirme', !!claim && claim.is_error === true && /collab action:"propose"/.test(String(claim.output)));
  const bash = toolRes.find((p) => p && /bash —/.test(String(p.display || '')));
  check('kabuk kapısı: tutulan dosyayı çalıştıran komut engellenir', !!bash && bash.is_error === true && /src\/a\.js/.test(String(bash.output)));
  // Salt-okunur inceleme GEÇER (c5): ajan tutulan dosyayı okuyabilmeli, kör kalmasın.
  const roBash = toolRes.find((p) => p && p.id === 'c5');
  check('kabuk kapısı: salt-okunur sözdizimi kontrolü geçer',
    !!roBash && roBash.is_error !== true && /çıkış kodu: 0/.test(String(roBash.output || '')));
  // Yönlendirme yazmadır (c6): aynı yolu YAZAN komut yine engellenir.
  const wrBash = toolRes.find((p) => p && p.id === 'c6');
  check('kabuk kapısı: yönlendirmeyle yazma engellenir',
    !!wrBash && wrBash.is_error === true && /src\/a\.js/.test(String(wrBash.output || '')));
  const inbox = toolRes.find((p) => p && /gelen mesaj/.test(String(p.display || '')));
  check('araç: inbox boş olduğunu söyler', !!inbox && inbox.is_error === false && /okunmamış mesaj yok/.test(String(inbox.output)));
  check('araç: koşu normal bitti', run.summary.reason === 'finished', JSON.stringify(run.summary));
  other.finish();
}

// ── 7) servissiz koşu: davranış eskisiyle aynı (araç yok, kapı yok) ──
{
  const ws = path.join(TMP, 'noplain');
  fs.mkdirSync(ws, { recursive: true });
  const svc = C.createCollab();
  const other = svc.handle({ workspace: ws, id: 'other2', title: 'Tutucu', mode: 'full' });
  other.claim(['a.txt'], { intent: 'benim' });
  fs.writeFileSync(path.join(ws, 'a.txt'), 'eski\n', 'utf8');
  const run = await runScript({
    workspace: ws,
    collab: null,
    chatId: 'lone',
    script: [
      { frame: toolFrame('n1', 'write_file', { path: 'a.txt', content: 'yeni\n' }), finish: 'tool_calls' },
      { frame: textFrame('yazdım') },
    ],
  });
  check('servissiz: yazma engellenmez (eski davranış)', fs.readFileSync(path.join(ws, 'a.txt'), 'utf8') === 'yeni\n');
  check('servissiz: collab aracı şemada yok', !run.requests[0].body.tools.some((t) => t.function && t.function.name === 'collab'));
  check('servissiz: koordinasyon notu da yok', !JSON.stringify(run.requests[0].body.messages).includes('Koordinasyon'));
  other.finish();
}

// ── 8) sistem istemi: araç listesi + koordinasyon sözleşmesi ──
//
// BAYRAK YOKLUĞU SESSİZ BİR ÖLÜM: `collab` aracı şemada varken istemdeki
// "bu ortamdaki araç seti TAM OLARAK şunlardır" listesinde yoksa model onu yok
// sayar ve sözleşme hiç anlatılmaz. Bu yüzden liste ve sözleşme ölçülür.
{
  const ws = path.join(TMP, 'prompt');
  fs.mkdirSync(ws, { recursive: true });
  const svc = C.createCollab();
  const other = svc.handle({ workspace: ws, id: 'p-other', title: 'Komşu Ajan', mode: 'full' });
  other.claim(['src/x.js'], { intent: 'komşu düzenliyor' });

  const run = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'p-me',
    agentTitle: 'Ben',
    script: [{ frame: textFrame('tamam') }],
  });
  const sysMsg = run.requests[0].body.messages
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');
  check('istem: araç listesinde collab sayılır', /The tool set of this IDE is exactly:[^\n]*\bcollab\b/.test(sysMsg));
  check('istem: koordinasyon sözleşmesi anlatılır', /Coordination: other agents may be working/.test(sysMsg));
  check('istem: talep/bırakma protokolü yazılı', /collab action:"claim"/.test(sysMsg) && /collab action:"release"/.test(sysMsg));
  check('istem: ANLAŞMA protokolü yazılı (propose + respond)', /collab action:"propose"/.test(sysMsg) && /collab action:"respond"/.test(sysMsg));
  check('istem: kabulün bir EYLEM olduğu anlatılır', /accept is an ACTION/.test(sysMsg));
  check('istem: canlı komşu ajan açılışta bildirilir', /\[Koordinasyon\][\s\S]*Komşu Ajan/.test(sysMsg));
  other.finish();
}

// ── 9) reserve: yazma ÖNCESİ rezervasyon ──
//
// Kapı açıldıktan sonra yol HEMEN tutulmalı: talep yalnız yazma sonrası
// işaretlenirse iki ajanın aynı anda yazdığı yarışta iki yazma da geçer.
{
  const ws = path.join(TMP, 'reserve');
  fs.mkdirSync(ws, { recursive: true });
  const svc = C.createCollab();
  const me = svc.handle({ workspace: ws, id: 'r-me', title: 'Ben', mode: 'full' });
  const other = svc.handle({ workspace: ws, id: 'r-other', title: 'Komşu', mode: 'full' });

  me.reserve(['r.txt'], 'edit_file');
  const g = other.guard(['r.txt']);
  check('rezerve: yazılmadan tutulan yol başka canlı ajanı engeller', !g.ok && g.blocked[0].by.id === 'r-me');
  const row = svc.board(ws, '').agents.find((x) => x.id === 'r-me');
  check('rezerve: talep niyeti araçtan türer', !!row && row.claims.some((c) => c.path === 'r.txt' && c.kind === 'edit' && /edit_file/.test(c.intent)));
  check('rezerve: kendi yazımı kendini engellemez', me.guard(['r.txt']).ok);
  me.finish();
  other.finish();

  // Uçtan uca: BAŞARISIZ bir düzenleme bile rezervasyonu bırakır (talep kapı
  // geçilirken konmuştu, yazma ise eşleşme bulamadı).
  fs.writeFileSync(path.join(ws, 'r2.txt'), 'içerik\n', 'utf8');
  const run = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'r-e2e',
    agentTitle: 'Ben',
    script: [
      { frame: toolFrame('r1', 'edit_file', { path: 'r2.txt', old_string: 'BULUNMAYAN METİN', new_string: 'x' }), finish: 'tool_calls' },
      { frame: textFrame('olmadı') },
    ],
  });
  const res = evs(run, 'tool_result').find((p) => p && /eşleşme yok/.test(String(p.output || '')));
  check('rezerve: başarısız düzenleme yazılmadı ve hata bildirildi', !!res && res.is_error === true);
  check('rezerve: dosya değişmedi', fs.readFileSync(path.join(ws, 'r2.txt'), 'utf8') === 'içerik\n');
  const row2 = svc.board(ws, '').agents.find((x) => x.id === 'r-e2e');
  check('rezerve: uçtan uca — yazma denenmeden önce yol tutuldu', !!row2 && row2.claims.some((c) => c.path === 'r2.txt' && /değiştiriliyor/.test(c.intent)));
  check('rezerve: defter olayı yayıldı', evs(run, 'collab').some((p) => p && p.reason === 'reserve'));
}

// ── 10) sohbet yüzeyi: koordinasyon SOHBETE yazılmaz ──
//
// Koordinasyonun model tarafı (tur başında `role:'system'` notu) yukarıda
// doğrulanır ve DEĞİŞMEZ. Kullanıcı tarafı ise sessizdir: ajan-ajan mesajı
// sohbete kart olarak yazılmaz, engel toast'ı çıkmaz — kayıt yalnız "Ajanlar"
// panelinde görünür. Bu bölüm kaynağı denetler ki kart/toast sessizce geri
// gelmesin (bkz. renderer/DESIGN.md → Kurallar).
{
  const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  check('sohbet: ajan mesajı timeline parçası yazılmaz', !/kind:\s*'agentmsg'/.test(appSrc));
  check('sohbet: ajan mesajı kartı tamamen kalktı (app + css)',
    !/am-card/.test(appSrc) && !/\bam-(card|head|text)\b/.test(cssSrc));
  check('panel: ajan mesajı kaydı sürüyor', /RemonaAgents\.pushMessage\(j\)/.test(appSrc));
  check('panel: yazma engeli panele düşer (sohbete toast yok)', /RemonaAgents\.noteBlocked\(j\)/.test(appSrc));
  // Müzakere de panele düşer: kullanıcı hem "kim neyi istiyor" hem de anlaşmanın
  // nasıl bittiğini (kabul/ret/karşı teklif) görebilmeli. Sohbet yüzeyi ise
  // sessiz kalır — koordinasyonun yeri panel.
  const agSrc = fs.readFileSync(path.join(appDir, 'renderer', 'agents.js'), 'utf8');
  check('panel: anlaşma satırları çizilir (yol · karşı ajan · tür)',
    /ag-props/.test(agSrc) && /propose: 'anlaşma önerisi'/.test(agSrc) && /retract: 'geri çekme'/.test(agSrc) && /TAKAS/.test(agSrc));
}

// ── 11) TUR BİTİNCE KORUMA: yazılmış dosyaya ikinci el sürmez ──
//
// EN KRİTİK BOŞLUK: bir ajan turunu bitirdiğinde (boşta) artık "canlı"
// sayılmaz. Eski kuralda koruma tam o anda düşüyordu: başka bir ajan, yarım
// kalmış düzenlemeyi anında ezebiliyordu. Bu, koordinasyonun çözmeyi vaadettiği
// iki klasik bozulmadan "kaybolan güncelleme"yi TAM OLARAK serbest bırakıyordu.
//
// YENİ KURAL: bir ajanın EN SON yazdığı yol, turu bitse bile POST_WRITE_HOLD_MS
// boyunca korunur. Korumayı yalnız SAHİBİ geçebilir (kendi işine devam eder);
// başka canlı ajan engellenir. Kapsam dışı: koruma süresi dolunca, ya da ajan
// yalnız talep almış ama yazmamışsa, eski davranış (uyarı + devralma) sürer.
{
  const ws = path.join(TMP, 'hold');
  fs.mkdirSync(path.join(ws, 'renderer'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'renderer', 'app.js'), '// özgün\nconst a = 1;\n', 'utf8');
  const svc = C.createCollab();

  // A: yazdı, sonra turunu bitirdi (boşta) — gerçek hayattaki "cevabı verdi ama
  // düzenlemeyi tamamlayamadı" durumu.
  const A = svc.handle({ workspace: ws, id: 'holdA', title: 'Sohbet A', mode: 'full' });
  A.claim(['renderer/app.js'], { intent: 'butun düzenlemesi' });
  A.noteWrite(['renderer/app.js'], 'edit_file');
  A.finish('idle');

  // B: aynı dosyaya yazmaya kalkar → koruma süresi içinde engellenmeli.
  const B = svc.handle({ workspace: ws, id: 'holdB', title: 'Sohbet B', mode: 'full' });
  const g = B.guard(['renderer/app.js'], { tool: 'write_file' });
  check('koruma: turu bitmiş ajanın yazdığı yol başka ajanı ENGELLER',
    g.ok === false && g.blocked.length === 1 && g.blocked[0].by.id === 'holdA');
  check('koruma: engelleme metni "yazma yapılmadı" der',
    /YAZILMADI/.test(C.conflictText(g.blocked)) && /Sohbet A/.test(C.conflictText(g.blocked)));
  check('koruma: kapandıktan sonra dosya DEĞİŞMEMELİ',
    fs.readFileSync(path.join(ws, 'renderer', 'app.js'), 'utf8') === '// özgün\nconst a = 1;\n');

  // SAHİBİ geçebilir: korumayı kendi ajanının kendi işini durdurmak için değil,
  // başkasını durdurmak için kondu.
  check('koruma: SAHİBİ ajan kendi yolunu yazmaya devam edebilir', A.guard(['renderer/app.js']).ok === true);

  // Kapsama da korunur: `renderer` talep eden ajan, altındaki dosyayı korur.
  const g2 = B.guard(['renderer/app.js'], { tool: 'edit_file' });
  check('koruma: kapsanan yol da korunur', g2.ok === false);

  // Aday-talep: ajan yalnız TALEP alıp yazmamışsa (aksi durum DAHA DÜŞÜK ölçüde)
  // koruma YOKTUR — yalnız canlılık sayılır (eski davranış).
  const C2 = svc.handle({ workspace: ws, id: 'holdC', title: 'Sohbet C', mode: 'full' });
  C2.claim(['tools/plan.mjs'], { intent: 'planı yazacağım' });
  C2.finish('idle');
  const D = svc.handle({ workspace: ws, id: 'holdD', title: 'Sohbet D', mode: 'full' });
  const g3 = D.guard(['tools/plan.mjs']);
  check('koruma: yazmadan biten ajan ENGELLEMEZ (yalnız uyarı)', g3.ok === true && g3.warnings.length === 1);

  // Uzun turna: kalp atışı diske yazılırken, koruma anı DEĞİŞTİRMEMELİ — koruma
  // yalnız son yazma anını izler (kullanıcı mesajının turda `touch` ile tazelenmesi
  // ani bir "koruma suresi doldu" anlamına gelmez).
  A.touch('working');
  const g4 = B.guard(['renderer/app.js']);
  check('koruma: kalp atışı tazelense bile son-yazma koruması sürer', g4.ok === false);

  A.finish();
  B.finish();
  C2.finish();
  D.finish();
}

// ── 12) koruma UÇTAN UCA: bitmiş ajanın yazdığı dosyaya ikinci koşu yazamaz ──
//
// Birim düzeyi koruma yeterli değil: kapının model gördüğü yoldan da
// (write_file/edit_file/patch) geçtiğini ve DOSYANIN gerçekten değişmediğini
// kanıtlar.
{
  const ws = path.join(TMP, 'holde2e');
  fs.mkdirSync(path.join(ws, 'renderer'), { recursive: true });
  const ORIG = '// özgün\nconst a = 1;\n';
  fs.writeFileSync(path.join(ws, 'renderer', 'app.js'), ORIG, 'utf8');
  const svc = C.createCollab();

  // A: yazdı ve turunu bitirdi (boşta) — başka ajan artık onu "canlı" görmez.
  const A = svc.handle({ workspace: ws, id: 'heA', title: 'Sohbet A', mode: 'full' });
  A.claim(['renderer/app.js'], { intent: 'özelliği yazdı' });
  A.noteWrite(['renderer/app.js'], 'write_file');
  A.finish('idle');

  // B: üç yazma aracıyla da denesin — hiçbiri geçmemeli, dosya değişmemeli.
  const run = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'heB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('w1', 'write_file', { path: 'renderer/app.js', content: '// B ezdi\n' }), finish: 'tool_calls' },
      { frame: toolFrame('e1', 'edit_file', { path: 'renderer/app.js', old_string: 'const a = 1;', new_string: 'const a = 2;' }), finish: 'tool_calls' },
      { frame: toolFrame('p1', 'patch', { path: 'renderer/app.js', patch_text: '*** Begin Patch\n*** Update File: renderer/app.js\n@@\n-// özgün\n+// B yama yaptı\n*** End Patch\n' }), finish: 'tool_calls' },
      { frame: textFrame('yapamadım') },
    ],
  });
  const res = evs(run, 'tool_result');
  check('koruma(uçtan uca): write_file engellendi',
    res.some((p) => p && /YAZILMADI/.test(String(p.output || ''))), JSON.stringify(res.map((p) => String(p.output || '').slice(0, 90))));
  check('koruma(uçtan uca): edit_file engellendi',
    res.filter((p) => p && /YAZILMADI/.test(String(p.output || ''))).length >= 2, JSON.stringify(res.map((p) => String(p.output || '').slice(0, 90))));
  check('koruma(uçtan uca): patch engellendi',
    res.filter((p) => p && /YAZILMADI/.test(String(p.output || ''))).length >= 3, JSON.stringify(res.map((p) => String(p.output || '').slice(0, 90))));
  check('koruma(uçtan uca): DOSYA DEĞİŞMEDİ', fs.readFileSync(path.join(ws, 'renderer', 'app.js'), 'utf8') === ORIG);
  check('koruma(uçtan uca): engel mesajı sahibini adres gösterir',
    res.some((p) => p && /Sohbet A/.test(String(p.output || ''))));

  A.finish();
}

// ── 13) ANLAŞMA: öneri → yanıt (kabul bir SÖZ değil EYLEMDİR) ──
//
// Engel "yazamadım" der; anlaşma yol açar. Doğrulanan sözleşmeler:
//   · öneri yalnız HEDEFİN GERÇEKTEN TUTTUĞU yollar için kurulur ve kurulamazsa
//     modeli doğru yola (doğrudan claim) yönlendirir,
//   · öneri defterde iki tarafta da görünür (veren "out", alan "in") ve alan
//     tarafa HAZIR yanıt çağrısı verilir,
//   · KABUL yolu o anda bırakır — yazma sonrası koruma dahil (yetim bir koruma
//     bırakmak, anlaşmayı kâğıt üstünde bırakırdı),
//   · RED yolu bırakmaz, KARŞI TEKLİF yalnız verilen kısmı bırakır,
//   · yanıtlanan öneri kapanır (aynı öneri iki kez yanıtlanmaz), süresi geçen
//     öneri kimseyi bekletmez,
//   · GERİ ÇEKME: kurulan öneri iptal edilebilir (kimsenin istemediği teklif
//     karşı tarafı meşgul etmez) ve geri çekme yol BIRAKMAZ,
//   · "kabul ettim" ile "bıraktım" ayrıdır: yol artık tutulmuyorsa mesaj bunu
//     söyler, isteyeni "yol boş" diye yanıltmaz,
//   · süresi geçen öneri SİLİNMEZ: 'expired' olarak iz bırakır ve defter bunu
//     "yanıtsız düştü" diye yazar,
//   · aynı sohbet BAŞKA bir süreçte yeniden koşarsa kaydı diskten devralır
//     (talepler ve bekleyen öneriler pencere değiştirince buharlaşmaz),
//   · karşılıklı bekleyen öneriler TAKAS, üç ajanlı döngü HALKA olarak işaretlenir
//     ve kilitlenme kuralı deftere yazılır.
{
  const ws = path.join(TMP, 'negotiate');
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  for (const f of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'k1', 'k2', 'r1', 'r2', 'r3', 'y1', 'y2']) {
    fs.writeFileSync(path.join(ws, 'src', f + '.js'), '// ' + f + '\n', 'utf8');
  }
  const svcA = C.createCollab();
  const svcB = C.createCollab();
  const A = svcA.handle({ workspace: ws, id: 'nA', title: 'Sohbet A', mode: 'full' });
  const B = svcB.handle({ workspace: ws, id: 'nB', title: 'Sohbet B', mode: 'full' });
  A.claim(['src/a.js'], { intent: 'a.js üzerinde çalışıyorum' });
  B.claim(['src/b.js'], { intent: 'b.js üzerinde çalışıyorum' });

  // Önerinin DÜRÜSTLÜĞÜ: isteyecek bir şey yoksa öneri kurulmaz.
  const pFree = A.propose({ to: 'nB', paths: ['src/hic.js'] });
  check('anlaşma: hedefin tutmadığı yol için öneri kurulmaz (doğrudan claim önerilir)',
    pFree.ok === false && /claim/.test(String(pFree.error)), JSON.stringify(pFree));
  check('anlaşma: koşmayan ajana öneri kurulmaz', A.propose({ to: 'yokk', paths: ['src/b.js'] }).ok === false);

  const p1 = A.propose({ to: 'nB', paths: ['src/b.js'], ask: 'release', intent: 'aynı modülü bitirmem gerek' });
  check('anlaşma: öneri kimliği, hedefi ve türü döner',
    p1.ok === true && /^o/.test(String(p1.id)) && p1.held[0] === 'src/b.js' && p1.title === 'Sohbet B' && p1.ask === 'release');
  const rowOut = svcA.board(ws, 'nA').agents.find((x) => x.id === 'nA').props.find((p) => p.id === p1.id);
  const rowIn = svcB.board(ws, 'nB').agents.find((x) => x.id === 'nA').props.find((p) => p.id === p1.id);
  check('anlaşma: defterde öneri (veren taraf "out")', !!rowOut && rowOut.dir === 'out' && rowOut.state === 'pending');
  check('anlaşma: defterde öneri (alan taraf "in", yanıt bekliyor)', !!rowIn && rowIn.dir === 'in' && rowIn.state === 'pending');
  check('anlaşma: yanıtın çağrısı hazır verilir',
    /SENDEN YANIT BEKLENİYOR/.test(C.boardText(svcB.board(ws, 'nB'), 'nB'))
    && C.boardText(svcB.board(ws, 'nB'), 'nB').includes('respond" id:"' + p1.id));

  // Öneri MESAJ olarak da düşer: model onu tur başında sistem notu olarak görür.
  const p1b = A.propose({ to: 'nB', paths: ['src/b.js'], ask: 'release', intent: 'aynı modülü bitirmem gerek' });
  check('anlaşma: aynı öneriyi yeniden kurmak kimliği KORUR (tazeler)',
    p1b.ok === true && p1b.id === p1.id && p1b.refreshed === true, JSON.stringify(p1b).slice(0, 200));
  const propMsgs = B.inbox().filter((m) => m.kind === 'propose' && m.id === p1.id);
  check('anlaşma: öneri alıcıya kimlikli MESAJ olarak düşer', propMsgs.length === 1 && propMsgs[0].ask === 'release', 'adet=' + propMsgs.length);
  const propMsg = propMsgs[0];
  check('anlaşma: tazeleme mesajı ÇİFTLEMEZ (öneri başına tek bildirim)', propMsgs.length === 1);
  check('anlaşma: mesaj kabulün eylem olduğunu söyler', !!propMsg && /EYLEMDİR/.test(propMsg.text));
  check('anlaşma: mesaj modele kimliğiyle sistem notu olarak yazılır',
    !!propMsg && /ANLAŞMA ÖNERİSİ/.test(C.noteText(propMsg)) && C.noteText(propMsg).includes('id:"' + p1.id));

  check('anlaşma: kendi önerine yanıt verilemez',
    A.respond({ id: p1.id, verdict: 'accept' }).ok === false);

  // RED: yol bırakılmaz, gerekçe karşı tarafa gider, öneri kapanır.
  const dec = B.respond({ id: p1.id, verdict: 'decline', text: 'bu modülü ben bitiriyorum' });
  check('anlaşma: red yolu BIRAKMAZ', dec.ok === true && dec.verdict === 'decline' && dec.granted.length === 0);
  check('anlaşma: red sonrası yol sahibinde kalır',
    svcB.board(ws, 'nB').agents.find((x) => x.id === 'nB').claims.some((c) => c.path === 'src/b.js'));
  const decMsg = A.inbox().find((m) => m.kind === 'decline' && m.re === p1.id);
  check('anlaşma: ret yanıtı öneri sahibine ulaşır (re = kimlik)', !!decMsg);
  check('anlaşma: yanıt öneriyi kapatır (beklemede kalmaz)',
    svcA.board(ws, 'nA').agents.find((x) => x.id === 'nA').props.some((p) => p.id === p1.id && p.state === 'declined'));
  check('anlaşma: yanıtlanmış öneriye ikinci yanıt verilemez', B.respond({ id: p1.id, verdict: 'accept' }).ok === false);
  check('anlaşma: kapanan öneri yanıt listesinden düşer',
    !/SENDEN YANIT BEKLENİYOR/.test(C.boardText(svcB.board(ws, 'nB'), 'nB')));

  // KARŞI TEKLİF: yalnız verilen kısım bırakılır.
  B.claim(['src/c.js'], { intent: 'c.js benim' });
  const p2 = A.propose({ to: 'nB', paths: ['src/b.js', 'src/c.js'], ask: 'release', intent: 'ikisi de gerek' });
  check('anlaşma: çok yollu öneri yalnız TUTULAN yolları taşır', p2.ok === true && p2.held.length === 2);
  const cnt = B.respond({ id: p2.id, verdict: 'counter', paths: ['src/c.js'], text: 'c.js serbest' });
  check('anlaşma: karşı teklif yalnız verilen yolu bırakır',
    cnt.ok === true && cnt.granted.length === 1 && cnt.granted[0] === 'src/c.js');
  check('anlaşma: karşı teklif verilmeyeni açıkça söyler', cnt.refused.includes('src/b.js'));
  check('anlaşma: karşı teklifte verilmeyen yol sahibinde kalır',
    svcB.board(ws, 'nB').agents.find((x) => x.id === 'nB').claims.some((c) => c.path === 'src/b.js')
    && !svcB.board(ws, 'nB').agents.find((x) => x.id === 'nB').claims.some((c) => c.path === 'src/c.js'));
  const p3 = A.propose({ to: 'nB', paths: ['src/c.js'], ask: 'release' });
  check('anlaşma: karşı teklif için verecek yol şart',
    p3.ok === false || B.respond({ id: p3.id, verdict: 'counter' }).ok === false);

  // KABUL: yazma sonrası KORUMA dahil yolu bırakır — anlaşma gerçekten yazdırır.
  A.claim(['src/e.js'], { intent: 'e.js yazıldı' });
  A.noteWrite(['src/e.js'], 'write_file');
  check('anlaşma: yazılmış yol karşı tarafı engeller (koruma açık)', B.guard(['src/e.js']).ok === false);
  const p4 = B.propose({ to: 'nA', paths: ['src/e.js'], ask: 'release', intent: 'e.js de gerek' });
  check('anlaşma: yazılmış yol için öneri kurulur', p4.ok === true);
  const acc = A.respond({ id: p4.id, verdict: 'accept' });
  check('anlaşma: kabul yolu HEMEN bırakır', acc.ok === true && acc.granted[0] === 'src/e.js');
  check('anlaşma: kabulden sonra karşı tarafın yazma kapısı AÇILIR (koruma kalktı)', B.guard(['src/e.js']).ok === true);
  const accMsg = B.inbox().find((m) => m.kind === 'accept' && m.re === p4.id);
  check('anlaşma: kabul mesajı isteyene ulaşır', !!accMsg && accMsg.granted.includes('src/e.js'));
  check('anlaşma: kabul edilen yol isteyen adına KENDİLİĞİNDEN rezerve edilir',
    svcB.board(ws, 'nB').agents.find((x) => x.id === 'nB').claims.some((c) => c.path === 'src/e.js' && /anlaşma/.test(c.intent)));
  check('anlaşma: kabul notu modele "UYGULANDI" der', !!accMsg && /Anlaşma UYGULANDI/.test(C.noteText(accMsg)));

  // PAYLAŞIM: kabul yol BIRAKMAZ (istenen yalnız okumaktı).
  B.claim(['src/f.js'], { intent: 'f.js benim' });
  const p5 = A.propose({ to: 'nB', paths: ['src/f.js'], ask: 'share', intent: 'sadece okuyacağım' });
  check('anlaşma: paylaşım önerisi kurulur', p5.ok === true && p5.ask === 'share');
  const accShare = B.respond({ id: p5.id, verdict: 'accept' });
  check('anlaşma: paylaşım kabulü yolu BIRAKMAZ', accShare.ok === true && accShare.granted.length === 0);
  check('anlaşma: paylaşım kabulünde yol sahibinde kalır (yazma kapalı)',
    svcB.board(ws, 'nB').agents.find((x) => x.id === 'nB').claims.some((c) => c.path === 'src/f.js')
    && A.guard(['src/f.js']).ok === false);

  // KOŞMAYAN ajanın TAZE yazdığı yol: anlaşma kurulamaz ama "doğrudan claim et"
  // demek YANLIŞ olurdu — yazma kapısı koruma yüzünden hâlâ kapalı.
  const svcH = C.createCollab();
  const H = svcH.handle({ workspace: ws, id: 'nH', title: 'Yazıp Bitiren', mode: 'full' });
  H.claim(['src/h1.js'], { intent: 'yazdım' });
  H.noteWrite(['src/h1.js'], 'write_file');
  H.finish('idle');
  const svcI = C.createCollab();
  const I2 = svcI.handle({ workspace: ws, id: 'nI', title: 'İsteyen', mode: 'full' });
  check('anlaşma: koşmayan ajanın yazdığı yol yazmayı hâlâ engeller', I2.guard(['src/h1.js']).ok === false);
  const pH = I2.propose({ to: 'nH', paths: ['src/h1.js'], ask: 'release' });
  check('anlaşma: koşmayan ajana öneri kurulmaz ama DOĞRU çıkış yolu söylenir',
    pH.ok === false && /koruma/.test(String(pH.error)) && !/doğrudan al/.test(String(pH.error)), String(pH.error));

  // TAKAS: karşılıklı bekleyen öneriler işaretlenir.
  const kA = svcA.handle({ workspace: ws, id: 'nK1', title: 'Takas A', mode: 'full' });
  const kB = svcB.handle({ workspace: ws, id: 'nK2', title: 'Takas B', mode: 'full' });
  kA.claim(['src/k1.js'], { intent: 'k1' });
  kB.claim(['src/k2.js'], { intent: 'k2' });
  kA.propose({ to: 'nK2', paths: ['src/k2.js'], intent: 'k2 gerek' });
  kB.propose({ to: 'nK1', paths: ['src/k1.js'], intent: 'k1 gerek' });
  const kRow = svcA.board(ws, 'nK1').agents.find((x) => x.id === 'nK1').props.find((p) => p.to === 'nK2');
  check('anlaşma: karşılıklı bekleyen öneri TAKAS olarak işaretlenir',
    !!kRow && kRow.trade === true && !!kRow.tradeWith && kRow.tradeWith.by === 'nK2', JSON.stringify(kRow).slice(0, 220));
  check('anlaşma: defter takas fırsatını yazar (iki taraf da kazanır)',
    /TAKAS/.test(C.boardText(svcB.board(ws, 'nK2'), 'nK2')));

  // HALKA: üç ajanlı döngü — "ikiniz de kabul edin" yetmez, kural yazılır.
  const rA = svcA.handle({ workspace: ws, id: 'nR1', title: 'Halka A', mode: 'full' });
  const rB = svcB.handle({ workspace: ws, id: 'nR2', title: 'Halka B', mode: 'full' });
  const rC = C.createCollab().handle({ workspace: ws, id: 'nR3', title: 'Halka C', mode: 'full' });
  rA.claim(['src/r1.js'], { intent: 'r1' });
  rB.claim(['src/r2.js'], { intent: 'r2' });
  rC.claim(['src/r3.js'], { intent: 'r3' });
  rA.propose({ to: 'nR2', paths: ['src/r2.js'] });
  rB.propose({ to: 'nR3', paths: ['src/r3.js'] });
  rC.propose({ to: 'nR1', paths: ['src/r1.js'] });
  const ringRow = svcA.board(ws, 'nR1').agents.find((x) => x.id === 'nR1').props.find((p) => p.to === 'nR2');
  check('anlaşma: üç ajanlı döngü HALKA olarak işaretlenir',
    !!ringRow && Array.isArray(ringRow.ring) && ringRow.ring.length === 3, JSON.stringify(ringRow).slice(0, 220));
  check('anlaşma: halka takas sayılmaz (farklı durum) ve kural deftere yazılır',
    !!ringRow && ringRow.trade === undefined && /HALKA/.test(C.boardText(svcB.board(ws, 'nR2'), 'nR2')));

  // SÜRE: dolan öneri kimseyi bekletmez (isteyen tarafın turu biter, cevap gelmez).
  const svcT = C.createCollab();
  const T = svcT.handle({ workspace: ws, id: 'nT', title: 'Süre İsteyen', mode: 'full' });
  const svcU = C.createCollab();
  const U = svcU.handle({ workspace: ws, id: 'nU', title: 'Süre Veren', mode: 'full' });
  U.claim(['src/g.js'], { intent: 'g bende' });
  const pT = T.propose({ to: 'nU', paths: ['src/g.js'], ask: 'release', intent: 'süre testi' });
  check('anlaşma: süre testi önerisi kuruldu', pT.ok === true, JSON.stringify(pT));
  const tFile = path.join(ws, '.remona', 'collab', 'agents', 'nT.json');
  const tRec = JSON.parse(fs.readFileSync(tFile, 'utf8'));
  tRec.props = tRec.props.map((p) => Object.assign({}, p, { until: Date.now() - 1000 }));
  fs.writeFileSync(tFile, JSON.stringify(tRec), 'utf8');
  // Defter BAŞKA bir servis örneğinden okunur: kendi örneğinde kayıt bellekte
  // durur (süreç içi gerçek kesindir) ve diskteki değişikliği görmez.
  const svcV = C.createCollab();
  const expRow = svcV.board(ws, 'nT').agents.find((x) => x.id === 'nT').props.find((p) => p.id === pT.id);
  check('anlaşma: süresi geçen öneri "expired" görünür', !!expRow && expRow.expired === true);
  check('anlaşma: süresi geçen öneriye yanıt verilemez', U.respond({ id: pT.id, verdict: 'accept' }).ok === false);
  check('anlaşma: süresi geçen öneri bekleyenler listesinden düşer',
    !/SENDEN YANIT BEKLENİYOR/.test(C.boardText(svcV.board(ws, 'nU'), 'nU')));

  // ── GERİ ÇEKME: kurulan öneri iptal edilebilir ──
  //
  // Müzakere tek yönlü olamaz. Aksi hâlde artık kimsenin istemediği bir teklif
  // karşı tarafı dakikalarca meşgul eder: yanıt yazar, kabul eder, yol boşuna el
  // değiştirir. Geri çekme bu yüzden nezaket değil, protokolün parçasıdır.
  const wA = svcA.handle({ workspace: ws, id: 'nW1', title: 'Çeken A', mode: 'full' });
  const wB = svcB.handle({ workspace: ws, id: 'nW2', title: 'Çeken B', mode: 'full' });
  wB.claim(['src/d.js'], { intent: 'd bende' });
  const pw = wA.propose({ to: 'nW2', paths: ['src/d.js'], intent: 'd gerek' });
  check('anlaşma: geri çekme testi önerisi kuruldu', pw.ok === true, JSON.stringify(pw));
  const wr = wA.retract({ id: pw.id });
  check('anlaşma: geri çekme bekleyen öneriyi kapatır', wr.ok === true && wr.count === 1 && wr.ids[0] === pw.id, JSON.stringify(wr));
  check('anlaşma: geri çekilen öneri defterde "retracted" görünür',
    svcA.board(ws, 'nW1').agents.find((x) => x.id === 'nW1').props.some((p) => p.id === pw.id && p.state === 'retracted'));
  check('anlaşma: geri çekilen öneriye yanıt verilemez',
    wB.respond({ id: pw.id, verdict: 'accept' }).ok === false);
  check('anlaşma: geri çekme YOL BIRAKMAZ (yol sahibinde kalır)',
    svcB.board(ws, 'nW2').agents.find((x) => x.id === 'nW2').claims.some((c) => c.path === 'src/d.js'));
  const wMsg = wB.inbox().find((m) => m.kind === 'retract' && m.re === pw.id);
  check('anlaşma: geri çekme karşı tarafa bildirilir (sessiz iptal yok)',
    !!wMsg && /GERİ ÇEKTİ/.test(wMsg.text), String(wMsg && wMsg.text).slice(0, 160));
  check('anlaşma: geri çekme notu "yolu bırakma" der', !!wMsg && /BIRAKMA/.test(C.noteText(wMsg)));
  const wr2 = wA.retract({ id: pw.id });
  check('anlaşma: kapanmış öneri yeniden geri çekilemez (dürüst hata)',
    wr2.ok === false && /kapanmış/.test(String(wr2.error)), String(wr2.error));
  const wr3 = wB.retract();
  check('anlaşma: boşta geri çekme dürüst hata verir',
    wr3.ok === false && /geri çekilecek bir şey/.test(String(wr3.error)), String(wr3.error));
  check('anlaşma: başkasının önerisi geri çekilemez', wB.retract({ id: pw.id }).ok === false);

  // ── DÜRÜST KABUL: "kabul ettim" ile "bıraktım" aynı şey değildir ──
  //
  // Öneri 8 dk yaşar, yazmadan doğan talep 3 dk: cevap gelene kadar yol sahibi
  // kendi yolunu bırakmış (ya da talebinin süresi geçmiş) olabilir. O anda
  // "yolu BIRAKTI" demek isteyeni yanıltır — metin, doğru hamleyi söyler.
  wB.claim(['src/d.js'], { intent: 'd yine bende' });
  const pk = wA.propose({ to: 'nW2', paths: ['src/d.js'], intent: 'd lazım' });
  wB.release(['src/d.js']);
  const accNone = wB.respond({ id: pk.id, verdict: 'accept' });
  check('anlaşma: tutulmayan yolu kabul etmek "verildi" DEMEZ',
    accNone.ok === true && accNone.granted.length === 0 && accNone.refused.includes('src/d.js'),
    JSON.stringify(accNone).slice(0, 200));
  const kMsg = wA.inbox().find((m) => m.kind === 'accept' && m.re === pk.id);
  check('anlaşma: boş kabul mesajı "BIRAKTI" demez, doğru hamleyi söyler',
    !!kMsg && !/BIRAKTI/.test(kMsg.text) && /ARTIK TUTMUYOR/.test(kMsg.text) && /claim/.test(kMsg.text),
    String(kMsg && kMsg.text).slice(0, 200));
  check('anlaşma: boş kabul notu "UYGULANDI" demez',
    !!kMsg && !/UYGULANDI/.test(C.noteText(kMsg)) && /claim/.test(C.noteText(kMsg)));
  check('anlaşma: paylaşım kabulü notu "yol sahibinde kaldı" der',
    /SAHİBİNDE KALDI/.test(C.noteText({ kind: 'accept', ask: 'share', granted: [], text: 'x', from: { title: 'Ajan', id: 'x' } })));

  // ── SÜRESİ GEÇEN ÖNERİ İZ BIRAKIR ──
  //
  // Öneri sessizce silinirse ajan "sordum da ne oldu?" sorusunun cevabını
  // kaybeder ve aynı yolu sonsuz kez ister. Durum 'expired' yazılır, temizlik
  // cevaplananlarla aynı kurala (PRUNE_MS) bağlanır.
  const svcZ = C.createCollab();
  const Z = svcZ.handle({ workspace: ws, id: 'nZ', title: 'Süre Kurbanı', mode: 'full' });
  const svcY = C.createCollab();
  const Yh = svcY.handle({ workspace: ws, id: 'nY', title: 'Süre Sessizi', mode: 'full' });
  Yh.claim(['src/y1.js', 'src/y2.js'], { intent: 'y1,y2 bende' });
  const pz = Z.propose({ to: 'nY', paths: ['src/y1.js'], intent: 'y1 gerek' });
  check('anlaşma: süre izi testi önerisi kuruldu', pz.ok === true, JSON.stringify(pz));
  // Süre DİSKTE geçmişe çekilir: kaydı yeniden yükleyen koşuda trim çalışır ve
  // öneri silinmemelidir. (Bellekteki kayıt diskten bağımsızdır; bu yüzden
  // taze bir servis örneği kurulur — süreç içi kayıt kesin kabul edilir.)
  const zFile = path.join(ws, '.remona', 'collab', 'agents', 'nZ.json');
  const zRec = JSON.parse(fs.readFileSync(zFile, 'utf8'));
  zRec.props = zRec.props.map((p) => Object.assign({}, p, { until: Date.now() - 1000 }));
  fs.writeFileSync(zFile, JSON.stringify(zRec), 'utf8');
  const Z2 = C.createCollab().handle({ workspace: ws, id: 'nZ', title: 'Süre Kurbanı', mode: 'full' });
  const pz2 = Z2.propose({ to: 'nY', paths: ['src/y2.js'], intent: 'y2 gerek' });
  check('anlaşma: süre izi (trim tetiklendi)', pz2.ok === true, JSON.stringify(pz2));
  const svcQ = C.createCollab();
  const deadRow = svcQ.board(ws, 'nZ').agents.find((x) => x.id === 'nZ').props.find((p) => p.id === pz.id);
  check('anlaşma: süresi geçen öneri SİLİNMEZ, "expired" durumuyla iz bırakır',
    !!deadRow && deadRow.state === 'expired', String(deadRow && deadRow.state));
  check('anlaşma: defter cevapsız öneriyi "yanıtsız düştü" diye yazar',
    /YANITSIZ DÜŞEN ÖNERİLERİN/.test(C.boardText(svcQ.board(ws, 'nZ'), 'nZ')));
  check('anlaşma: açılış notu cevapsız öneriyi hatırlatır',
    /YANITSIZ DÜŞEN/.test(C.startNote(svcQ.board(ws, 'nZ'), 'nZ')));

  // ── TAZE KOŞU KAYDI DEVRALIR ──
  //
  // Aynı sohbet başka bir pencerede/süreçte yeniden koşarsa kayıt DİSKTEN
  // okunur. Okunmasaydı taze koşu boş bir kaydı üzerine yazar: yazma koruması
  // ve bekleyen anlaşmalar buharlaşır (ayırt edici test: devralan koşunun
  // yazdığı kayıtta talep hâlâ duruyor mu).
  fs.writeFileSync(path.join(ws, 'src', 'z9.js'), '// z9\n', 'utf8');
  const S1 = C.createCollab().handle({ workspace: ws, id: 'nS', title: 'Devralan', mode: 'full' });
  S1.claim(['src/z9.js'], { intent: 'z9 bende' });
  const S2 = C.createCollab().handle({ workspace: ws, id: 'nS', title: 'Devralan', mode: 'full' });
  S2.touch();
  const svcS3 = C.createCollab();
  check('anlaşma: taze koşu talepleri DİSKTEN devralır (başka pencerede kaybolmaz)',
    C.boardText(svcS3.board(ws, 'nS'), 'nS').includes('src/z9.js'),
    C.boardText(svcS3.board(ws, 'nS'), 'nS').slice(0, 200));
  const S3 = C.createCollab().handle({ workspace: ws, id: 'nS2', title: 'Diğer', mode: 'full' });
  check('anlaşma: devralınan talep yazmayı hâlâ engeller', S3.guard(['src/z9.js']).ok === false);

  for (const h of [A, B, kA, kB, rA, rB, rC, T, U, I2, wA, wB, Z, Yh, Z2, S1, S2, S3]) h.finish();
}

// ── 14) ANLAŞMA UÇTAN UCA: kabul yazmayı GERÇEKTEN açar ──
//
// Birim düzeyi yetmez: kabulün araç yolundan (collab action:"respond") geçtiği,
// karşı tarafın tur başında SİSTEM NOTU olarak gördüğü ve sonrasında o dosyaya
// gerçekten YAZABİLDİĞİ kanıtlanır.
{
  const ws = path.join(TMP, 'neg-e2e');
  fs.mkdirSync(path.join(ws, 'renderer'), { recursive: true });
  const ORIG = '// özgün\nconst a = 1;\n';
  fs.writeFileSync(path.join(ws, 'renderer', 'app.js'), ORIG, 'utf8');
  const svc = C.createCollab();

  // A: yolu tuttu ve YAZDI (yazma koruması açık), koşusu hâlâ canlı.
  const holder = svc.handle({ workspace: ws, id: 'e2eA', title: 'Sohbet A', mode: 'full', onEvent: () => {} });
  holder.claim(['renderer/app.js'], { intent: 'buton düzeltmesi' });
  holder.noteWrite(['renderer/app.js'], 'write_file');

  // B: yazmayı dener (reddedilir) → ANLAŞMA önerir (araç yoluyla).
  const runB = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'e2eB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('n1', 'write_file', { path: 'renderer/app.js', content: '// B ezdi\n' }), finish: 'tool_calls' },
      { frame: toolFrame('n2', 'collab', { action: 'propose', to: 'e2eA', paths: ['renderer/app.js'], ask: 'release', intent: 'aynı dosyada düzeltmem var' }), finish: 'tool_calls' },
      { frame: textFrame('engellendim, öneri bıraktım') },
    ],
  });
  const blockedRes = evs(runB, 'tool_result').find((p) => p && /YAZILMADI/.test(String(p.output || '')));
  check('e2e anlaşma: yazma reddedildi', !!blockedRes && blockedRes.is_error === true);
  check('e2e anlaşma: ret metni propose çağrısını HAZIR verir',
    !!blockedRes && /action:"propose"/.test(String(blockedRes.output)) && /paths:\[/.test(String(blockedRes.output)));
  const propRes = evs(runB, 'tool_result').find((p) => p && /öneri gönderildi/.test(String(p.display || '')));
  check('e2e anlaşma: öneri aracı çalıştı ve kimlik döndü',
    !!propRes && propRes.is_error === false && /id: o/.test(String(propRes.output)), String(propRes && propRes.output).slice(0, 160));
  const e2eAInbox = path.join(ws, '.remona', 'collab', 'inbox', 'e2eA');
  const propMsg = fs.readdirSync(e2eAInbox).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(e2eAInbox, f), 'utf8')))
    .find((m) => m.kind === 'propose');
  check('e2e anlaşma: öneri A kutusunda kimlikle duruyor', !!propMsg && /^o/.test(String(propMsg.id)));
  check('e2e anlaşma: öneri yazma DEĞİLDİR (dosya değişmedi)',
    fs.readFileSync(path.join(ws, 'renderer', 'app.js'), 'utf8') === ORIG);
  const sysB = runB.requests[0].body.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
  check('istem: anlaşma sözleşmesi koşuya anlatılır',
    /collab action:"propose"/.test(sysB) && /collab action:"respond"/.test(sysB) && /collab action:"retract"/.test(sysB) && /accept is an ACTION/.test(sysB));

  // A: tur başında öneriyi sistem notu olarak görür ve araçla KABUL eder.
  const runA = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'e2eA',
    agentTitle: 'Sohbet A',
    script: [
      { frame: toolFrame('a1', 'collab', { action: 'respond', id: propMsg.id, verdict: 'accept' }), finish: 'tool_calls' },
      { frame: textFrame('bıraktım') },
    ],
  });
  const sysA = runA.requests[0].body.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
  check('e2e anlaşma: öneri A\'nın turunda SİSTEM NOTU olarak görünür',
    /ANLAŞMA ÖNERİSİ/.test(sysA) && sysA.includes('id:"' + propMsg.id));
  const accRes = evs(runA, 'tool_result').find((p) => p && /kabul edildi/.test(String(p.display || '')));
  check('e2e anlaşma: kabul aracı yolu bıraktı', !!accRes && accRes.is_error === false, String(accRes && accRes.output).slice(0, 160));
  check('e2e anlaşma: A artık o yolu tutmuyor',
    !(svc.board(ws, 'e2eA').agents.find((x) => x.id === 'e2eA') || { claims: [] }).claims.some((c) => c.path === 'renderer/app.js'));

  // B: sonraki turunda kabulü okur ve YAZAR — engel kalkmış olmalı.
  const runB2 = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'e2eB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('n3', 'write_file', { path: 'renderer/app.js', content: '// B yazdı\n' }), finish: 'tool_calls' },
      { frame: textFrame('yazdım') },
    ],
  });
  const sysB2 = runB2.requests[0].body.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
  check('e2e anlaşma: kabul B\'nin turunda SİSTEM NOTU olarak görünür',
    /Anlaşma UYGULANDI/.test(sysB2), sysB2.slice(0, 200));
  const okWrite = evs(runB2, 'tool_result').find((p) => p && /yazıldı/.test(String(p.display || '')));
  check('e2e anlaşma: ANLAŞMADAN SONRA yazma başarılı', !!okWrite && okWrite.is_error === false, JSON.stringify(evs(runB2, 'tool_result').map((p) => String(p.output || '').slice(0, 80))));
  check('e2e anlaşma: dosya gerçekten yazıldı',
    fs.readFileSync(path.join(ws, 'renderer', 'app.js'), 'utf8').startsWith('// B yazdı'));

  // GERİ ÇEKME uçtan uca: teklifi KURAN ajan onu araç yolundan iptal eder.
  // Karşı taraf "yolu bırakma" mesajını alır ve öneri defterde kapanır — aksi
  // hâlde karşı ajan, artık istenmeyen bir soruya tur harcayıp yolu boşuna
  // bırakırdı. (e2eA bu noktada koşmuyor: biten ajana öneri kurulmaz. Bu yüzden
  // süren bir koşu — C — kurulur ve yol onun adına tutulur.)
  fs.writeFileSync(path.join(ws, 'renderer', 'panel.js'), '// panel\n', 'utf8');
  const holderC = svc.handle({ workspace: ws, id: 'e2eC', title: 'Sohbet C', mode: 'full' });
  holderC.claim(['renderer/panel.js'], { intent: 'panel işi' });
  const runB3 = await runScript({
    workspace: ws,
    collab: svc,
    chatId: 'e2eB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('n4', 'collab', { action: 'propose', to: 'e2eC', paths: ['renderer/panel.js'], ask: 'release', intent: 'panel de gerek' }), finish: 'tool_calls' },
      { frame: toolFrame('n5', 'collab', { action: 'retract' }), finish: 'tool_calls' },
      { frame: textFrame('vazgeçtim') },
    ],
  });
  const retRes = evs(runB3, 'tool_result').find((p) => p && /geri çekildi/.test(String(p.display || '')));
  check('e2e geri çekme: araç yolu bekleyen öneriyi iptal etti',
    !!retRes && retRes.is_error === false, String(retRes && retRes.output).slice(0, 160));
  const cInbox = path.join(ws, '.remona', 'collab', 'inbox', 'e2eC');
  const cMsgs = fs.readdirSync(cInbox).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(cInbox, f), 'utf8')));
  check('e2e geri çekme: karşı ajanın kutusunda "yolu bırakma" mesajı var',
    cMsgs.some((m) => m.kind === 'retract' && /GERİ ÇEKTİ/.test(String(m.text))),
    JSON.stringify(cMsgs.map((m) => m.kind)));
  check('e2e geri çekme: öneri artık BEKLEYEN değil ve yol C\'de kaldı',
    !svc.board(ws, 'e2eC').agents.find((x) => x.id === 'e2eB').props.some((p) => p.state === 'pending')
    && svc.board(ws, 'e2eC').agents.find((x) => x.id === 'e2eC').claims.some((c) => c.path === 'renderer/panel.js'));
  check('e2e geri çekme: B\'nin kendi defterinde "retracted" olarak görünür',
    svc.board(ws, 'e2eB').agents.find((x) => x.id === 'e2eB').props.some((p) => p.state === 'retracted'));
  holderC.finish();
}

// ── sonuç ──
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + String(r.extra).slice(0, 200) : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await sleep(300); }
}
process.exit(failed === 0 ? 0 : 1);
