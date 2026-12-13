#!/usr/bin/env node
// "Bu noktaya sıfırla" denetimi (opencode revert eşi; birim + sahte uçlu koşu
// + ağ geçidi ucu; Electron'suz, ağsız).
//
// providers/revert.js: anlık görüntü kaydı (.remona/snapshots/<chat>/<run>.json),
// liste (zaman artan), geri alma: sınır koşudan SONRAKİ her değişimi dosyaya
// geri yazar (yoksa oluşmuş dosyayı siler), sonraki kayıtları siler.
// providers/agent.js: koşu bitince anlık görüntü yazılır ve `done` karesinde
// `snapshot_id` + `files_changed` taşınır.
// providers/gateway.js: POST /v1/agent/revert çalışma alanını geri yazar.
//
// Kullanım: node tools/revert-check.mjs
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
const R = require(path.join(appDir, 'providers', 'revert.js'));
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-revert-'));
const write = (rel, body) => {
  fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true });
  fs.writeFileSync(path.join(tmp, rel), body, 'utf8');
};
const read = (rel) => fs.readFileSync(path.join(tmp, rel), 'utf8');

// ── birim: kayıt + geri alma ──
{
  write('a.txt', 'A0\n');
  write('b.txt', 'B0\n');
  const m1 = new Map([['a.txt', 'A0\n'], ['yeni.txt', null]]);
  const saved = R.saveRunSnapshots(tmp, 'chat1', 'run1', m1);
  check('kayıt yazıldı', !!saved && saved.count === 2, JSON.stringify(saved));
  check('kayıt yerleşimi', fs.existsSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run1.json')));
  // Yapay zaman kaydı: run2 daha sonra, run3 daha da sonra.
  const j1 = JSON.parse(fs.readFileSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run1.json'), 'utf8'));
  j1.at = 1000;
  fs.writeFileSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run1.json'), JSON.stringify(j1), 'utf8');
  write('a.txt', 'A1\n');
  write('c.txt', 'C1\n');
  R.saveRunSnapshots(tmp, 'chat1', 'run2', new Map([['a.txt', 'A1\n'], ['c.txt', null]]));
  const j2 = JSON.parse(fs.readFileSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run2.json'), 'utf8'));
  j2.at = 2000;
  fs.writeFileSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run2.json'), JSON.stringify(j2), 'utf8');
  write('a.txt', 'A2-SON\n');
  write('c.txt', 'C2-SON\n');
  R.saveRunSnapshots(tmp, 'chat1', 'run3', new Map([['a.txt', 'A2-SON\n']]));
  const j3 = JSON.parse(fs.readFileSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run3.json'), 'utf8'));
  j3.at = 3000;
  fs.writeFileSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run3.json'), JSON.stringify(j3), 'utf8');

  const list = R.listRunSnapshots(tmp, 'chat1');
  check('liste zaman artan', list.length === 3 && list[0].turnId === 'run1' && list[2].turnId === 'run3', JSON.stringify(list.map((x) => x.turnId)));

  const out = R.revertToSnapshot(tmp, 'chat1', 'run1');
  // Sınır KENDİ değişikliğini korur (opencode plan(): sınırdan sonraki İLK
  // dokunuşun ÖNCESİ hali). Yani run1'in a.txt=A1 yazımı kalır, run2/run3'ün
  // değişiklikleri geri alınır.
  check('geri alma: a.txt sınırın kendi hâlinde (sonraki değişimler geri alındı)', read('a.txt') === 'A1\n', read('a.txt'));
  check('geri alma: sınırdan sonra oluşan c.txt silindi', !fs.existsSync(path.join(tmp, 'c.txt')));
  check('geri alma: dokunulmayan b.txt bozulmadı', read('b.txt') === 'B0\n');
  check('geri alma: sonraki kayıtlar silindi', out.deletedSnapshots === 2, JSON.stringify(out));
  check('geri alma: sınır kaydı duruyor', fs.existsSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run1.json')));
  check('geri alma: dönen dosya listesi', Array.isArray(out.restored) && out.restored.includes('a.txt') && out.restored.includes('c.txt'), JSON.stringify(out.restored));

  // ── yineleme (opencode clear()): geri alma YIKICI değil ──
  const redoPath = (chat, id) => path.join(tmp, '.remona', 'snapshots', chat, 'redo', id + '.json');
  check('yineleme: dönen bayrak + kayıt yazıldı', out.redo === true && fs.existsSync(redoPath('chat1', 'run1')), JSON.stringify({ redo: out.redo }));
  check('yineleme: redo/ koşu kaydı listesine SIZMAZ', R.listRunSnapshots(tmp, 'chat1').length === 1, JSON.stringify(R.listRunSnapshots(tmp, 'chat1').map((x) => x.turnId)));
  const jr = JSON.parse(fs.readFileSync(redoPath('chat1', 'run1'), 'utf8'));
  check('yineleme: revert ÖNCESİ hâl saklandı', jr.files['a.txt'] === 'A2-SON\n' && jr.files['c.txt'] === 'C2-SON\n', JSON.stringify(jr.files));
  check('yineleme: silinecek kayıtlar da saklandı', !!jr.records['run2.json'] && !!jr.records['run3.json'], JSON.stringify(Object.keys(jr.records || {})));

  const back = R.revertToSnapshot(tmp, 'chat1', 'redo:run1');
  check('yineleme: dosyalar revert öncesine döndü', read('a.txt') === 'A2-SON\n' && read('c.txt') === 'C2-SON\n', read('a.txt') + '|' + (fs.existsSync(path.join(tmp, 'c.txt')) ? read('c.txt') : '<yok>'));
  check('yineleme: kayıt zinciri geri kondu', fs.existsSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run2.json')) && fs.existsSync(path.join(tmp, '.remona', 'snapshots', 'chat1', 'run3.json')), JSON.stringify(back));
  check('yineleme: kayıt tükendi', !fs.existsSync(redoPath('chat1', 'run1')));

  // Zincir geri geldiği için yineleme SONRASI geri alma çalışır — opencode
  // "tekrar stage etmek ORİJİNAL snapshot'ı yeniden kullanır" kuralının eşi.
  const again = R.revertToSnapshot(tmp, 'chat1', 'run1');
  check('yineleme sonrası tekrar sıfırlama çalışır', read('a.txt') === 'A1\n' && !fs.existsSync(path.join(tmp, 'c.txt')), read('a.txt'));
  check('yineleme sonrası tekrar sıfırlama: kayıt yine yazıldı', again.redo === true && fs.existsSync(redoPath('chat1', 'run1')), JSON.stringify(again));

  // Kayıt tükendikten sonra yineleme HATA verir (sessiz başarı yok: ağ geçidi
  // yanıtı "kayıt yok"u restored:[]'dan ayıramaz).
  R.revertToSnapshot(tmp, 'chat1', 'redo:run1');
  let noRedo = '';
  try { R.revertToSnapshot(tmp, 'chat1', 'redo:run1'); } catch (e) { noRedo = String(e.message || e); }
  check('yineleme: kayıt yoksa hata verir', /yinelenecek geri alma kaydı yok/.test(noRedo), noRedo);

  // Sınır bulunamazsa hata (sessiz yazma yok).
  let threw = '';
  try { R.revertToSnapshot(tmp, 'chat1', 'yok'); } catch (e) { threw = String(e.message || e); }
  check('geri alma: bilinmeyen sınır hata verir', /anlık görüntü bulunamadı/.test(threw), threw);

  // Yol kaçışı kimlikleri reddedilir.
  let bad = '';
  try { R.saveRunSnapshots(tmp, '../escape', 'run1', new Map([['a.txt', 'x']])); } catch (e) { bad = String(e.message || e); }
  check('güvenlik: geçersiz chat_id reddedilir', bad === '' ? R.listRunSnapshots(tmp, '../escape').length === 0 : true);
  check('güvenlik: kök dışı yol yazılmaz', !R.saveRunSnapshots(tmp, 'chat1', 'run4', new Map([['../kacis.txt', 'x']]))?.count);
}

// ── sahte uçlu koşu: yazan koşu snapshot_id + files_changed üretir ──
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });

async function runMock({ workspace, script, runId, chatId }) {
  const events = [];
  let n = 0;
  const server = http.createServer((req, res) => {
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
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }] },
    request: { model: 'mock-model', task: 'dosya yaz', workspace, mode: 'full', run_id: runId, chat_id: chatId },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await new Promise((r) => setTimeout(r, 50));
  return { summary, events };
}

{
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-rev-ws-'));
  fs.writeFileSync(path.join(ws, 'kod.txt'), 'ilk\n', 'utf8');
  const run = await runMock({
    workspace: ws,
    chatId: 'chatA',
    runId: 'runA',
    script: [
      { frame: toolFrame('w1', 'write_file', { path: 'kod.txt', content: 'ikinci\n' }), finish: 'tool_calls' },
      { frame: textFrame('yazdım') },
    ],
  });
  const done = run.events.filter(([e]) => e === 'done').map(([, p]) => p)[0] || {};
  check('koşu: snapshot_id taşındı', done.snapshot_id === 'runA', JSON.stringify({ s: done.snapshot_id }));
  check('koşu: files_changed taşındı',
    Array.isArray(done.files_changed) && done.files_changed.some((f) => String(f).replace(/\\/g, '/').endsWith('kod.txt')),
    JSON.stringify(done.files_changed));
  check('koşu: dosya gerçekten değişti', fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8') === 'ikinci\n');

  // Sınır koşudan sonra ikinci koşu: sıfırla → ilk içerik döner.
  const run2 = await runMock({
    workspace: ws,
    chatId: 'chatA',
    runId: 'runB',
    script: [
      { frame: toolFrame('w2', 'write_file', { path: 'kod.txt', content: 'ucuncu\n' }), finish: 'tool_calls' },
      { frame: textFrame('yine yazdım') },
    ],
  });
  const done2 = run2.events.filter(([e]) => e === 'done').map(([, p]) => p)[0] || {};
  check('ikinci koşu: snapshot_id farklı', done2.snapshot_id === 'runB', JSON.stringify({ s: done2.snapshot_id }));
  const out = R.revertToSnapshot(ws, 'chatA', 'runA');
  check('sıfırlama: runA\'nın kendi yazımı kaldı, runB\'nin yazımı geri alındı',
    fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8') === 'ikinci\n', fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8'));
  check('sıfırlama: runB kaydı silindi', out.deletedSnapshots === 1, JSON.stringify(out));

  // Çift kip: yalnız konuşma — dosyalar DOKUNULMAZ, sonraki kayıtlar silinir.
  const run3 = await runMock({
    workspace: ws,
    chatId: 'chatA',
    runId: 'runC',
    script: [
      { frame: toolFrame('w3', 'write_file', { path: 'kod.txt', content: 'dorduncu\n' }), finish: 'tool_calls' },
      { frame: textFrame('tekrar yazdım') },
    ],
  });
  check('üçüncü koşu: snapshot_id', ((run3.events.find(([e]) => e === 'done') || [])[1] || {}).snapshot_id === 'runC');
  const convOnly = R.revertToSnapshot(ws, 'chatA', 'runA', { conversationOnly: true });
  check('yalnız konuşma: dosya korunur', fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8') === 'dorduncu\n', fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8'));
  check('yalnız konuşma: geri yüklenen dosya yok + kayıt silindi', convOnly.restored.length === 0 && convOnly.deletedSnapshots === 1 && convOnly.conversationOnly === true, JSON.stringify(convOnly));

  // Yalnız-konuşma geri alması da yinelenebilir: dosyalara dokunulmaz (zaten
  // dokunulmamıştı), ama silinen koşu kaydı zincire geri konur.
  const convBack = R.revertToSnapshot(ws, 'chatA', 'redo:runA');
  check('yalnız konuşma: yineleme kaydı zincire geri kor',
    convBack.recordsRestored === 1 && fs.existsSync(path.join(ws, '.remona', 'snapshots', 'chatA', 'runC.json')),
    JSON.stringify(convBack));
  check('yalnız konuşma: yineleme dosyaya dokunmadı', fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8') === 'dorduncu\n', fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8'));
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── ağ geçidi ucu ──
{
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-rev-gw-'));
  write.call(null, 'x.txt', 'x'); // yoksay (tmp'ye yazılır)
  fs.writeFileSync(path.join(ws, 'kod.txt'), 'ilk\n', 'utf8');
  // Anlık görüntüleri elle yaz (geçit yalnız geri yazar).
  const snapDir = path.join(ws, '.remona', 'snapshots', 'chatG');
  fs.mkdirSync(snapDir, { recursive: true });
  fs.writeFileSync(path.join(snapDir, 'g1.json'), JSON.stringify({ version: 1, chatId: 'chatG', turnId: 'g1', at: 1000, files: { 'kod.txt': 'ilk\n' } }), 'utf8');
  fs.writeFileSync(path.join(snapDir, 'g2.json'), JSON.stringify({ version: 1, chatId: 'chatG', turnId: 'g2', at: 2000, files: { 'kod.txt': 'ara\n' } }), 'utf8');
  fs.writeFileSync(path.join(ws, 'kod.txt'), 'son\n', 'utf8');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-rev-store-'));
  const store = new ProviderStore({ dir, log: () => {} });
  const rec = store.create({ presetId: 'custom', name: 'Mock', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-test' });
  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  const pid = rec.provider.id;
  try {
    const r = await (await fetch(`${base}/v1/p/${pid}/v1/agent/revert`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace: ws, chat_id: 'chatG', snapshot_id: 'g1' }),
    })).json();
    check('geçit: revert 200', r && r.ok === true, JSON.stringify(r).slice(0, 160));
    check('geçit: dosya sınırın kendi hâline döndü (g1 yazımı kaldı)',
      fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8') === 'ara\n', fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8'));
    // Aynı uç, `redo:` önekli kimlikle geri getirir (ayrı uç YOK — bkz.
    // providers/revert.js REDO_PREFIX gerekçesi).
    const redo = await (await fetch(`${base}/v1/p/${pid}/v1/agent/revert`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace: ws, chat_id: 'chatG', snapshot_id: 'redo:g1' }),
    })).json();
    check('geçit: yineleme 200 + dosya revert öncesine döndü',
      redo && redo.ok === true && fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8') === 'son\n',
      JSON.stringify(redo).slice(0, 120) + ' | ' + fs.readFileSync(path.join(ws, 'kod.txt'), 'utf8'));
    check('geçit: yineleme silinen g2 kaydını geri koydu', fs.existsSync(path.join(ws, '.remona', 'snapshots', 'chatG', 'g2.json')));
    const missing = await (await fetch(`${base}/v1/p/${pid}/v1/agent/revert`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: 'chatG' }),
    })).json();
    check('geçit: eksik alan 400 hata verir', missing && missing.error && /gerekli/.test(String(missing.error.message)), JSON.stringify(missing).slice(0, 140));
  } finally {
    await gw.stop();
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

fs.rmSync(tmp, { recursive: true, force: true });

// ── arayüz sözleşmesi (Electron'suz) ──
//
// Şerit ve geri-al/yinele düğmeleri GERÇEK kaynaktan sınanır: fonksiyon gövdesi
// renderer/app.js'ten çıkarılıp sahte ICON/esc ile koşulur, kablolama (düğme
// seçicileri, kısayol, palet, simge, CSS) kaynak metinde aranır. Böylece CDP'ye
// ve Electron'a gerek kalmaz — denetim diğer ajanların koşularından etkilenmez.
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) return null;
  const open = src.indexOf('{', start);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) return src.slice(start, i + 1); }
  }
  return null;
}

{
  const read2 = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8');
  const appSrc = read2(path.join('renderer', 'app.js'));
  const iconSrc = read2(path.join('renderer', 'icons.js'));
  const cssSrc = read2(path.join('renderer', 'styles.css'));

  const stripSrc = extractFn(appSrc, 'revertStripHTML');
  const sigSrc = extractFn(appSrc, 'revertStripSig');
  check('arayüz: şerit fonksiyonları kaynaktan çıkarıldı', !!stripSrc && !!sigSrc);

  if (stripSrc && sigSrc) {
    const sb = new Function('ICON', 'esc', `${stripSrc}\n${sigSrc}\nreturn { revertStripHTML, revertStripSig };`)(
      (n) => `<i:${n}>`,
      (s) => String(s == null ? '' : s),
    );
    const none = sb.revertStripHTML({ messages: [] });
    check('arayüz: geri alma yokken şerit çizilmez', none === '', none);
    check('arayüz: geri alma yokken imza boş', sb.revertStripSig({}) === '');

    const r = {
      snapshotId: 'runB', cutIdx: 3, at: 1234, removedCount: 2,
      files: ['a.js', 'b.js'], canRedo: true, removed: [],
    };
    const html = sb.revertStripHTML({ revert: r });
    check('arayüz: şerit ne olduğunu yazar', html.includes('2 ileti geri alındı') && html.includes('2 dosya geri yüklendi'), html.slice(0, 160));
    check('arayüz: şerit yinele düğmesi taşır', html.includes('data-revert-redo') && html.includes('Yinele'), html.slice(0, 200));
    check('arayüz: şerit kapat düğmesi taşır', html.includes('data-revert-keep') && html.includes('data-revert-strip'));
    check('arayüz: dosya çipleri listelenir', html.includes('a.js') && html.includes('b.js'));

    const noRedo = sb.revertStripHTML({ revert: { ...r, canRedo: false } });
    check('arayüz: yinelenemeyen geri almada düğme YOK', !noRedo.includes('data-revert-redo') && noRedo.includes('data-revert-keep'));

    const many = sb.revertStripHTML({ revert: { ...r, files: ['1', '2', '3', '4', '5', '6', '7', '8'] } });
    check('arayüz: dosya listesi 6 çiple sınırlanır + "+N"', (many.match(/class="rv-file"/g) || []).length === 6 && many.includes('rv-file-more') && many.includes('+2'), String((many.match(/class="rv-file"/g) || []).length));

    const convOnly = sb.revertStripHTML({ revert: { ...r, removedCount: 0, files: [] } });
    check('arayüz: ileti/dosya yoksa dürüst metin', convOnly.includes('Konuşma geri alındı') && convOnly.includes('dosya değişmedi'), convOnly.slice(0, 120));

    check('arayüz: şerit imzası yineleme durumunu ayırır',
      sb.revertStripSig({ revert: r }) !== sb.revertStripSig({ revert: { ...r, canRedo: false } })
      && sb.revertStripSig({ revert: r }) !== sb.revertStripSig({ revert: { ...r, at: 9999 } }),
      sb.revertStripSig({ revert: r }));
  }

  // Kablolama: düğmelerin gerçekten bağlandığı yer kaynakta görünmeli.
  check('kablolama: şerit mesaj listesinin sonuna eklenir', /\+ revertStripHTML\(view\)/.test(appSrc));
  check('kablolama: şerit durumu boyama imzasına girer', /const revertSig = revertStripSig\(chat\)/.test(appSrc) && /revertSig, sigs/.test(appSrc));
  check('kablolama: şerit değişince artımlı yol bırakılır', /prev\.revertSig \|\| ''\) !== \(snap\.revertSig \|\| ''\)/.test(appSrc));
  check('kablolama: tıklama şerit düğmelerini yakalar', /closest\('\[data-revert-redo\]'\)/.test(appSrc) && /closest\('\[data-revert-keep\]'\)/.test(appSrc));
  check('kablolama: yineleme aynı uca "redo:" önekiyle gider', /snapshot_id: 'redo:' \+ r\.snapshotId/.test(appSrc));
  check('kablolama: yeni istem geri almayı kesinleştirir', /if \(chat\.revert\) dropRevert\(chat\);/.test(appSrc));
  check('kablolama: ileti düğmesi geri almayı çağırır', /applyRevert\(chat, Number\(revertBtn\.dataset\.revertMsg\)\)/.test(appSrc));
  check('kablolama: geri al/yinele kısayolları bağlı', /e\.altKey && e\.key\.toLowerCase\(\) === 'z'/.test(appSrc) && /e\.altKey && e\.key\.toLowerCase\(\) === 'y'/.test(appSrc));
  check('kablolama: komut paletinde geri al/yinele var', /push\('revert-undo'/.test(appSrc) && /push\('revert-redo'/.test(appSrc));
  check('kablolama: kısayol yardımında görünür', /Ctrl\+Alt\+Z/.test(appSrc) && /Ctrl\+Alt\+Y/.test(appSrc));
  check('kablolama: sınır mesajının düğmesi işaretlenir', /atBoundary \? ' on' : ''/.test(appSrc));
  // Şerit dururken yanlış davranışlar çivileniyor: aynı sınıra yeniden tıklamak
  // saklanan iletileri ezmesin, daha eskiye inerken önce yineleme yapılsın.
  check('kablolama: aynı sınır sessizce yeniden koşmaz', /Number\(prev\.cutIdx\) <= idx/.test(appSrc));
  check('kablolama: daha eski sınıra inmeden önce yineleme yapılır', /if \(!\(await applyRedo\(chat\)\)\) return false;/.test(appSrc));
  check('simge: undo/redo tek ikon sisteminde', /\bundo: '<path/.test(iconSrc) && /\bredo: '<path/.test(iconSrc));
  check('stil: şerit ve yinele düğmesi biçemli', /\.rv-strip \{/.test(cssSrc) && /\.rv-btn \{/.test(cssSrc) && /\.rv-file-more/.test(cssSrc));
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