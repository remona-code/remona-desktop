#!/usr/bin/env node
// patch aracı + edit_file akıllı eşleştirme denetimi (opencode patch/edit
// eşi; birim + sahte uçlu koşu; Electron'suz, ağsız).
//
// providers/patch.js: `*** Begin Patch` ayrıştırma (Add/Update/Move/Delete),
// bağlam eşleştirme (akış halinde ilerleme + normalize geri düşüşü),
// atomiklik (bir hunk tutmazsa hiçbiri yazılmaz).
// providers/agent.js: patch plan modunda kapalı, yazma öncesi anlık görüntü,
// dosya başına diff özeti; edit_file aşamalı eşleşme + diff özeti.
//
// Kullanım: node tools/patch-check.mjs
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
const P = require(path.join(appDir, 'providers', 'patch.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

// ── ayrıştırma ──
{
  const ok = P.parsePatch('*** Begin Patch\n*** Add File: a.js\n+line1\n+line2\n*** End Patch');
  check('parse: add dosyası', ok.ok && ok.ops.length === 1 && ok.ops[0].type === 'add'
    && ok.ops[0].chunks[0].lines.join('|') === 'line1|line2', JSON.stringify(ok).slice(0, 160));
  const up = P.parsePatch('*** Begin Patch\n*** Update File: b.js\n*** Move to: c.js\n@@ fn():\n-old\n+new\n*** Delete File: d.js\n*** End Patch');
  check('parse: update(+move) + delete', up.ok && up.ops.length === 2
    && up.ops[0].movePath === 'c.js' && up.ops[0].chunks[0].hint === 'fn():'
    && up.ops[0].chunks[0].old.join('|') === 'old' && up.ops[0].chunks[0].new.join('|') === 'new'
    && up.ops[1].type === 'delete', JSON.stringify(up).slice(0, 220));
  const ctx = P.parsePatch('*** Begin Patch\n*** Update File: e.js\n keep\n-remove\n+add\n*** End Patch');
  check('parse: bağlam satırı (space) hem old hem new', ctx.ok
    && ctx.ops[0].chunks[0].old.join('|') === 'keep|remove' && ctx.ops[0].chunks[0].new.join('|') === 'keep|add',
    JSON.stringify(ctx).slice(0, 200));
  check('parse: envelope eksikse hata', !P.parsePatch('*** Add File: a.js\n+x').ok);
  check('parse: Add File "+"sız satır reddedilir',
    !P.parsePatch('*** Begin Patch\n*** Add File: a.js\nno plus\n*** End Patch').ok);
  check('parse: Update hunk yoksa hata',
    !P.parsePatch('*** Begin Patch\n*** Update File: a.js\n*** End Patch').ok);
  check('parse: boş yama hatası', !P.parsePatch('*** Begin Patch\n*** End Patch').ok);
}

// ── bağlam eşleştirme ──
{
  const file = 'bir\niki\nüç\ndört\nbeş';
  const r1 = P.applyChunks(file, [{ kind: 'hunk', old: ['üç'], new: ['ÜÇ!'] }]);
  check('uygula: tek satır değişimi', r1.ok && r1.lines.join('|') === 'bir|iki|ÜÇ!|dört|beş', JSON.stringify(r1).slice(0, 160));
  const r2 = P.applyChunks(file, [{ kind: 'hunk', old: ['iki', 'üç'], new: ['İKİ-ÜÇ'] }]);
  check('uygula: çok satırlı blok', r2.ok && r2.lines.join('|') === 'bir|İKİ-ÜÇ|dört|beş', JSON.stringify(r2).slice(0, 160));
  const r3 = P.applyChunks(file, [{ kind: 'hunk', old: ['YOK'], new: ['x'] }]);
  check('uygula: bulunamayan bağlam hata', !r3.ok && /hunk 1 uyuşmadı/.test(r3.error), JSON.stringify(r3).slice(0, 160));
  // Aynı satır iki kez geçiyor: akış halinde ilerleme ikinciyi hedefler.
  const dup = 'x\ny\nx\ny';
  const r4 = P.applyChunks(dup, [
    { kind: 'hunk', old: ['y'], new: ['Y1'] },
    { kind: 'hunk', old: ['y'], new: ['Y2'] },
  ]);
  check('uygula: akış halinde ilerleme', r4.ok && r4.lines.join('|') === 'x|Y1|x|Y2', JSON.stringify(r4).slice(0, 160));
  // Normalize geri düşüşü: dosyada tipografik tırnak var, model ASCII gönderdi.
  const smart = 'const a = “değer”';
  const r5 = P.applyChunks(smart, [{ kind: 'hunk', old: ['const a = "değer"'], new: ['const a = "x"'] }]);
  check('uygula: tırnak normalizasyonu geri düşüşü', r5.ok && r5.lines.join('|') === 'const a = "x"', JSON.stringify(r5).slice(0, 160));
  const st = P.diffStats('a\nb\nc', 'a\nB\nc\nd');
  // 'b'→'B' bir silme + bir ekleme, eklenen 'd' bir ekleme. Eski beklenti 3/2
  // idi: kaba sayaç ortak önek/sonek dışındaki her satırı sayıyordu.
  check('diffStats: ekleme/silme', st.adds === 2 && st.dels === 1, JSON.stringify(st));
  // İki UZAK hunk: kırpma sonrası blok alanı tavanı aşar; ara satırlar
  // 'değişti' sayılmamalı (16 bin satırlık dosyada 12.664 sanılıyordu).
  const big = [];
  for (let i = 0; i < 16000; i++) big.push('const satir' + i + ' = ' + i + ';');
  const bigAfter = big.slice();
  bigAfter[3000] = 'const satir3000 = "degisti";';
  bigAfter[9000] = 'const satir9000 = "degisti";';
  bigAfter.splice(12000, 0, 'const eklendi = 1;');
  const far = P.diffStats(big.join('\n'), bigAfter.join('\n'));
  check('diffStats: uzak iki hunk aradaki satırları saymaz', far.adds === 3 && far.dels === 2, JSON.stringify(far));
  const sameBig = P.diffStats(big.join('\n'), big.join('\n'));
  check('diffStats: değişmeyen büyük dosya sıfır', sameBig.adds === 0 && sameBig.dels === 0, JSON.stringify(sameBig));
  const other = [];
  for (let i = 0; i < 16000; i++) other.push('static deger_' + (i * 7) + ' = ' + (i * 13) + ';');
  const rw = P.diffStats(big.join('\n'), other.join('\n'));
  check('diffStats: tam yeniden yazım kaba sayım (sahte sıfır yok)', rw.adds === 16000 && rw.dels === 16000, JSON.stringify(rw));
  check('diffStats: son satır sonu korunur (gereksiz fark yok)',
    JSON.stringify(P.diffStats('a\nb\n', 'a\nb\n')) === JSON.stringify({ adds: 0, dels: 0 }), JSON.stringify(P.diffStats('a\nb\n', 'a\nb\n')));
  check('applyChunks: dosya sonu satır sonu korunur',
    P.applyChunks('a\nb\n', [{ kind: 'hunk', old: ['a'], new: ['A'] }]).lines.join('\n') === 'A\nb\n',
    JSON.stringify(P.applyChunks('a\nb\n', [{ kind: 'hunk', old: ['a'], new: ['A'] }]).lines));
}

// ── edit_file akıllı eşleştirme (birim düzeyi: araç koşusuyla) ──
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });

async function runMock({ workspace, script, mode = 'full' }) {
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
    request: { model: 'mock-model', task: 'değiştir', workspace, mode, run_id: 'p' },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await new Promise((r) => setTimeout(r, 50));
  return { summary, requests, events };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-patch-'));
const w = (rel, body) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), body, 'utf8'); };
const r = (rel) => fs.readFileSync(path.join(tmp, rel), 'utf8');
const toolText = (run) => (run.requests[1]?.body?.messages || []).filter((m) => m.role === 'tool').map((m) => String(m.content || '')).join('\n');
const evs = (run, name) => run.events.filter(([ev]) => ev === name).map(([, p]) => p);

{
  check('patch araç setinde (build/full), plan modunda YOK',
    A.toolNamesForMode('full').includes('patch') && A.toolNamesForMode('build').includes('patch') && !A.toolNamesForMode('plan').includes('patch'));
}

// Çok dosyalı atomik yama: update + add + delete.
{
  w('bir.js', 'satır1\nsatır2\nsatır3\n');
  w('silinecek.js', 'gidiyorum\n');
  const run = await runMock({
    workspace: tmp,
    script: [
      {
        frame: toolFrame('pt1', 'patch', {
          patch_text: [
            '*** Begin Patch',
            '*** Update File: bir.js',
            '@@ satır2',
            ' satır1',
            '-satır2',
            '+DEĞİŞTİ',
            ' satır3',
            '*** Add File: iki.js',
            '+yeni dosya',
            '*** Delete File: silinecek.js',
            '*** End Patch',
          ].join('\n'),
        }),
        finish: 'tool_calls',
      },
      { frame: textFrame('bitti') },
    ],
  });
  const out = toolText(run);
  check('patch: update uygulandı', r('bir.js') === 'satır1\nDEĞİŞTİ\nsatır3\n', JSON.stringify(r('bir.js')));
  check('patch: add uygulandı', r('iki.js') === 'yeni dosya\n', JSON.stringify(r('iki.js')));
  check('patch: delete uygulandı', !fs.existsSync(path.join(tmp, 'silinecek.js')));
  check('patch: dosya satırı + diff özeti', /M bir\.js · \+\d+\/-\d+/.test(out) && /A iki\.js · \+\d+\/-\d+/.test(out) && /D silinecek\.js/.test(out), out.slice(0, 200));
  check('patch: koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// Atomiklik: ikinci hunk tutmuyor → HİÇBİRİ yazılmaz.
{
  w('atomik.js', 'alpha\nbeta\n');
  const before = r('atomik.js');
  const run = await runMock({
    workspace: tmp,
    script: [
      {
        frame: toolFrame('pt2', 'patch', {
          patch_text: [
            '*** Begin Patch',
            '*** Update File: atomik.js',
            '-alpha',
            '+ALFA',
            '*** Update File: atomik.js',
            '-OLMAYAN SATIR',
            '+x',
            '*** End Patch',
          ].join('\n'),
        }),
        finish: 'tool_calls',
      },
      { frame: textFrame('bitti') },
    ],
  });
  check('patch atomiklik: tutmayan hunk hiçbirini yazmadı', r('atomik.js') === before, JSON.stringify(r('atomik.js')));
  check('patch atomiklik: hata modele döndü', /HİÇBİR DEĞİŞİKLİK YAZILMADI/.test(toolText(run)), toolText(run).slice(0, 160));
}

// Var olmayan dosyada Update reddi.
{
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('pt3', 'patch', { patch_text: '*** Begin Patch\n*** Update File: yok.js\n-a\n+b\n*** End Patch' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  check('patch: yok dosyada Update reddi', /Update File: yok\.js yok/.test(toolText(run)), toolText(run).slice(0, 140));
}

// Plan modunda patch kapalı.
{
  const run = await runMock({
    workspace: tmp,
    mode: 'plan',
    script: [
      { frame: toolFrame('pt4', 'patch', { patch_text: '*** Begin Patch\n*** Add File: planla.txt\n+x\n*** End Patch' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  check('patch: plan modunda reddedildi', /araç bu modda kapalı: patch/.test(toolText(run)), toolText(run).slice(0, 140));
  check('patch: plan modunda dosya yazılmadı', !fs.existsSync(path.join(tmp, 'planla.txt')));
}

// Rename (Move to).
{
  w('eski-ad.js', 'a\nb\n');
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('pt5', 'patch', { patch_text: '*** Begin Patch\n*** Update File: eski-ad.js\n*** Move to: yeni-ad.js\n-a\n+A\n*** End Patch' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  check('patch: yeniden adlandırma', !fs.existsSync(path.join(tmp, 'eski-ad.js')) && r('yeni-ad.js') === 'A\nb\n', JSON.stringify(r('yeni-ad.js')));
  check('patch: rename satırı R ile işaretlendi', /R yeni-ad\.js/.test(toolText(run)), toolText(run).slice(0, 160));
}

// Rename revert kapsamı: taşımanın HEDEFİ de anlık görüntüye girer, yoksa
// önceki sınıra dönüldüğünde hedef artıkta kalır (artık dosya).
{
  w('ktnc-eski.txt', 'içerik\n');
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('pt6', 'patch', { patch_text: '*** Begin Patch\n*** Update File: ktnc-eski.txt\n*** Move to: ktnc-yeni.txt\n-içerik\n+değişti\n*** End Patch' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  const changed = (evs(run, 'done')[0] || {}).files_changed || [];
  const norm = changed.map((f) => String(f).replace(/\\/g, '/'));
  check('patch: rename kaynak dosya değişim listesinde',
    norm.some((f) => f.endsWith('ktnc-eski.txt')), JSON.stringify(norm));
  check('patch: rename HEDEF dosya da değişim listesinde (revert için şart)',
    norm.some((f) => f.endsWith('ktnc-yeni.txt')), JSON.stringify(norm));
}

// ask (değişiklikten önce sor) modunda patch onaya düşmeli.
{
  check('izin: patch ask kapsamında', A.needsApproval('patch', { patch_text: 'x' }) === true);
  check('izin: patch onay kartı dokunulan dosyaları gösterir',
    /yama/.test(A.toolDetail('patch', { patch_text: '*** Begin Patch\n*** Add File: a.js\n+x\n*** Delete File: b.js\n*** End Patch' }))
    && /\+a\.js/.test(A.toolDetail('patch', { patch_text: '*** Begin Patch\n*** Add File: a.js\n+x\n*** Delete File: b.js\n*** End Patch' }))
    && /−b\.js/.test(A.toolDetail('patch', { patch_text: '*** Begin Patch\n*** Add File: a.js\n+x\n*** Delete File: b.js\n*** End Patch' })),
    A.toolDetail('patch', { patch_text: '*** Begin Patch\n*** Add File: a.js\n+x\n*** End Patch' }));
  check('izin: patch onay kartı taşımayı gösterir',
    /→yeni\.js/.test(A.toolDetail('patch', { patch_text: '*** Begin Patch\n*** Update File: a.js\n*** Move to: yeni.js\n-x\n+y\n*** End Patch' })),
    A.toolDetail('patch', { patch_text: '*** Begin Patch\n*** Update File: a.js\n*** Move to: yeni.js\n-x\n+y\n*** End Patch' }));
  check('izin: okuma araçları onay gerektirmez',
    A.needsApproval('read_file', { path: 'a.js' }) === false && A.needsApproval('grep', { pattern: 'x' }) === false);
}

// Hassas dosya kapısı yama gövdesini de görmeli (path alanı yok).
{
  const sb = A.makeSandbox ? A.makeSandbox(tmp) : null;
  const sandboxForTest = sb || {
    resolve: (p) => path.resolve(tmp, p),
    rel: (abs) => path.relative(tmp, abs).replace(/\\/g, '/'),
  };
  const hit = A.sensitiveTarget('patch', { patch_text: '*** Begin Patch\n*** Update File: normal.js\n-x\n+y\n*** Add File: .env\n+SIRI=1\n*** End Patch' }, sandboxForTest);
  check('güvenlik: yama içindeki .env yakalanır', /(^|\/)\.env$/.test(String(hit)), String(hit));
  const mv = A.sensitiveTarget('patch', { patch_text: '*** Begin Patch\n*** Update File: normal.js\n*** Move to: .env\n-x\n+y\n*** End Patch' }, sandboxForTest);
  check('güvenlik: yamanın taşıma HEDEFİ hassas', /(^|\/)\.env$/.test(String(mv)), String(mv));
  const clean = A.sensitiveTarget('patch', { patch_text: '*** Begin Patch\n*** Update File: normal.js\n-x\n+y\n*** Add File: ok.txt\n+z\n*** End Patch' }, sandboxForTest);
  check('güvenlik: temiz yama hassas sayılmaz', clean === '', String(clean));
}

// edit_file: CRLF dosyada LF ile gelen çok satırlı old_string.
{
  w('crlf.txt', 'bir\r\niki\r\nüç\r\n');
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('e1', 'edit_file', { path: 'crlf.txt', old_string: 'bir\niki', new_string: 'bir\nİKİ' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  check('edit: CRLF dosyada çok satırlı eşleşme düzeltildi', r('crlf.txt') === 'bir\r\nİKİ\r\nüç\r\n', JSON.stringify(r('crlf.txt')));
  check('edit: eşleşme yöntemi modele bildirildi', /satır sonu düzeltmesiyle/.test(toolText(run)), toolText(run).slice(0, 200));
}

// edit_file: tipografik tırnak.
{
  w('smart.txt', 'const a = “değer”;\n');
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('e2', 'edit_file', { path: 'smart.txt', old_string: 'const a = "değer";', new_string: 'const a = 1;' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  check('edit: tırnak normalizasyonu ile eşleşti', r('smart.txt') === 'const a = 1;\n', JSON.stringify(r('smart.txt')));
  check('edit: normalizasyon modele bildirildi', /tırnak\/tire normalizasyonuyla/.test(toolText(run)), toolText(run).slice(0, 160));
}

// edit_file: satır sonu boşluk farkı.
{
  w('loose.txt', 'bir   \niki\n');
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('e3', 'edit_file', { path: 'loose.txt', old_string: 'bir\n', new_string: 'BİR\n' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  check('edit: satır sonu boşluğu yok sayılarak eşleşti', r('loose.txt').startsWith('BİR'), JSON.stringify(r('loose.txt')));
}

// write_file: diff özeti.
{
  w('w.txt', 'a\nb\n');
  const run = await runMock({
    workspace: tmp,
    script: [
      { frame: toolFrame('w1', 'write_file', { path: 'w.txt', content: 'a\nB\nc\n' }), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  const out = toolText(run);
  check('write: diff özeti (+/-) döndü', /satır değişti/.test(out) && /\+2\/−1/.test(out), out.slice(0, 160));
}

fs.rmSync(tmp, { recursive: true, force: true });

// ── rapor ──
let failed = 0;
for (const x of results) {
  if (x.pass) console.log('  ok  ' + x.name);
  else { failed++; console.error('FAIL  ' + x.name + (x.extra ? ' — ' + x.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);