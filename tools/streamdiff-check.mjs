#!/usr/bin/env node
// Akış içi kalıcı diff bloğu denetimi (ağsız, Electron'suz).
//
// KAPSAM (B11):
//   · satır LCS'i (ekleme/silme/eşit) ve maliyet tavanı
//   · bölüt (hunk) gruplama: uzun eşit bloklar kırpılır, boşluk imlenir
//   · araç → blok: edit_file, write_file, patch (çok dosyalı)
//   · mesaj timeline'ından toplama: yalnız TAMAMLANMIŞ + BAŞARILI çağrılar
//   · önizleme kırpması ve "N satır daha" tutamağı
//   · HTML kaçışı (XSS) ve sınıf sözleşmesi
//   · renderer bağlantısı: index.html yükleme sırası, app.js kullanımı, CSS
//
// NEGATİF TEST: kaçışsız `<script>` geçerse düşer; başarısız çağrı bloğa
// girerse düşer; index.html modülü app.js'ten SONRA yüklerse düşer.

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const SD = require(path.join(appDir, 'renderer', 'streamdiff.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. satır bölme ──────────────────────────────────────────────────────────

{
  check('satır: CRLF normalize edilir', SD.splitLines('a\r\nb').length === 2);
  check('satır: CRLF içeriği temiz', SD.splitLines('a\r\nb')[0] === 'a');
  check('satır: boş metin sıfır satır', SD.splitLines('').length === 0);
  check('satır: null güvenli', SD.splitLines(null).length === 0);
  check('satır: tek satır', SD.splitLines('x').length === 1);
}

// ── 2. diffOps ──────────────────────────────────────────────────────────────

{
  const same = SD.diffOps(['a', 'b'], ['a', 'b']);
  check('diff: aynı içerik yalnız bağlam', same.length === 1 && same[0].t === ' ');
  check('diff: bağlam satırları korunur', same[0].lines.join('|') === 'a|b');

  const add = SD.diffOps(['a'], ['a', 'b']);
  check('diff: ekleme + op üretir', add.some((o) => o.t === '+' && o.lines.includes('b')));

  const del = SD.diffOps(['a', 'b'], ['a']);
  check('diff: silme - op üretir', del.some((o) => o.t === '-' && o.lines.includes('b')));

  const rep = SD.diffOps(['a', 'x', 'c'], ['a', 'y', 'c']);
  const ops = rep.map((o) => o.t).join('');
  check('diff: değişim -/+ sırası', ops === ' -+ ', ops);
  check('diff: değişimde bağlam korunur', rep[0].lines[0] === 'a' && rep[rep.length - 1].lines[0] === 'c');

  const emptyOld = SD.diffOps([], ['a', 'b']);
  check('diff: boş eskiden tamamı ekleme', emptyOld.length === 1 && emptyOld[0].t === '+');
  const emptyNew = SD.diffOps(['a'], []);
  check('diff: boş yeniden tamamı silme', emptyNew.length === 1 && emptyNew[0].t === '-');
  check('diff: iki boş giriş boş çıktı', SD.diffOps([], []).length === 0);

  // Maliyet tavanı: 501×501 hücre = 251001 > 250000 → null.
  const bigA = new Array(501).fill('x');
  const bigB = new Array(501).fill('y');
  check('diff: maliyet tavanı aşılırsa null', SD.diffOps(bigA, bigB) === null);
  check('diff: tavan sınırında hesaplanır', SD.diffOps(new Array(400).fill('x'), new Array(400).fill('y')) !== null);
}

// ── 3. toHunks ──────────────────────────────────────────────────────────────

{
  const ops = [
    { t: ' ', lines: ['a', 'b'] },
    { t: '-', lines: ['x'] },
    { t: '+', lines: ['y'] },
  ];
  const h = SD.toHunks(ops, 3);
  check('hunk: tek bölüt', h.length === 1, h.length);
  check('hunk: satırlar sıralı', h[0].lines.map((l) => l.t).join('') === '  -+', h[0].lines.map((l) => l.t).join(''));
  check('hunk: değişimde bağlam iki yanda', h[0].lines[0].t === ' ' && h[0].lines[1].t === ' ');

  // İki ayrı değişim, aralarında 10 eşit satır, bağlam 2 → İKİ bölüt.
  const gap = new Array(10).fill('same');
  const split = SD.toHunks([
    { t: '+', lines: ['birinci'] },
    { t: ' ', lines: gap },
    { t: '+', lines: ['ikinci'] },
  ], 2);
  check('hunk: uzak değişim iki bölüt', split.length === 2, split.length);
  check('hunk: ikinci bölütte boşluk imi', split[1].gapBefore === true);
  check('hunk: her bölüt en çok 2+1+2 satır', split[0].lines.length === 3 && split[1].lines.length === 3,
    `${split[0].lines.length}/${split[1].lines.length}`);
  check('hunk: birinci bölüt değişimle başlar', split[0].lines[0].t === '+');

  // Değişiklik yoksa bölüt de yok.
  check('hunk: eşit içerikte bölüt yok', SD.toHunks([{ t: ' ', lines: ['a', 'b'] }], 3).length === 0);
  check('hunk: boş giriş boş çıktı', SD.toHunks([], 3).length === 0);
}

// ── 4. summarize ────────────────────────────────────────────────────────────

{
  const sum = SD.summarize([{ lines: [{ t: '+' }, { t: '+' }, { t: '-' }, { t: ' ' }] }]);
  check('özet: ekleme sayısı', sum.adds === 2, sum.adds);
  check('özet: silme sayısı', sum.dels === 1, sum.dels);
  check('özet: satır sayısı', sum.rows === 4, sum.rows);
  check('özet: bölüt sayısı', sum.hunks === 1);
  check('özet: boş girişte sıfır', SD.summarize([]).rows === 0);
}

// ── 5. blockForTool ─────────────────────────────────────────────────────────

{
  const edit = SD.blockForTool('edit_file', { path: 'a.js', old_string: 'x\ny', new_string: 'x\nz' });
  check('blok: edit_file tek blok', edit.length === 1);
  check('blok: dosya yolu taşınır', edit[0].path === 'a.js');
  check('blok: düzenlemede +1 -1', edit[0].adds === 1 && edit[0].dels === 1, `${edit[0].adds}/${edit[0].dels}`);

  const write = SD.blockForTool('write_file', { path: 'b.js', content: 'l1\nl2\nl3' });
  check('blok: write_file tamamı ekleme', write[0].adds === 3 && write[0].dels === 0, `${write[0].adds}/${write[0].dels}`);

  check('blok: eksik argüman boş', SD.blockForTool('edit_file', { path: 'a' }).length === 0);
  check('blok: bilinmeyen araç boş', SD.blockForTool('bash', { command: 'ls' }).length === 0);

  const patchText = [
    '*** Begin Patch',
    '*** Add File: yeni.js',
    '+satır 1',
    '+satır 2',
    '*** Update File: eski.js',
    '@@ bölüm',
    ' bağlam',
    '-gitti',
    '+geldi',
    '*** Delete File: ölü.js',
    '*** End Patch',
  ].join('\n');
  const blocks = SD.blockForTool('patch', { patch_text: patchText });
  check('blok: patch üç dosya bloğu', blocks.length === 3, blocks.length);
  check('blok: patch ilk yol', blocks[0].path === 'yeni.js', blocks[0].path);
  check('blok: patch ekleme sayısı', blocks[0].adds === 2, blocks[0].adds);
  check('blok: patch ikinci yol', blocks[1].path === 'eski.js', blocks[1].path);
  check('blok: patch ikinci +1 -1', blocks[1].adds === 1 && blocks[1].dels === 1, `${blocks[1].adds}/${blocks[1].dels}`);
  check('blok: patch @@ satırı diff\'e girmez', !blocks[1].hunks[0].lines.some((l) => /@@/.test(l.text)));
  check('blok: boş yamada blok yok', SD.blockForTool('patch', { patch_text: '' }).length === 0);
}

// ── 6. collectForMessage ────────────────────────────────────────────────────

{
  const items = [
    { kind: 'ready', name: 'edit_file', status: 'ok', args: { path: 'a.js', old_string: 'x', new_string: 'y' } },
    { kind: 'ready', name: 'edit_file', status: 'err', args: { path: 'b.js', old_string: 'x', new_string: 'y' } },
    { kind: 'ready', name: 'write_file', status: 'running', args: { path: 'c.js', content: 'z' } },
    { kind: 'ready', name: 'bash', status: 'ok', args: { command: 'ls' } },
    { kind: 'ready', name: 'write_file', status: 'done', args: '{"path":"d.js","content":"q"}' },
    { kind: 'text', status: 'ok' },
  ];
  const got = SD.collectForMessage(items);
  check('toplama: iki blok (ok + done)', got.length === 2, got.length);
  check('toplama: hatalı çağrı dışlanır', !got.some((b) => b.path === 'b.js'));
  check('toplama: süren çağrı dışlanır', !got.some((b) => b.path === 'c.js'));
  check('toplama: JSON metni çözülür', got.some((b) => b.path === 'd.js'));
  check('toplama: boş timeline güvenli', SD.collectForMessage(null).length === 0);
}

// ── 7. lineRows + toHTML ────────────────────────────────────────────────────

{
  const lines = new Array(20).fill(0).map((_, i) => ({ t: '+', text: 'satır ' + i }));
  const block = { path: 'p.js', adds: 20, dels: 0, hunks: [{ lines }] };

  const closed = SD.lineRows(block, false);
  check('satırlar: önizleme kırpar', closed.rows.length === SD.PREVIEW_ROWS, closed.rows.length);
  check('satırlar: gizli sayısı', closed.hidden === 20 - SD.PREVIEW_ROWS, closed.hidden);
  check('satırlar: toplam korunur', closed.total === 20);

  const open = SD.lineRows(block, true);
  check('satırlar: açıkken hepsi', open.rows.length === 20 && open.hidden === 0);

  const html = SD.toHTML(block, 0, false);
  check('html: kapsayıcı sınıfı', html.includes('class="msg-diff"'));
  check('html: dosya yolu', html.includes('p.js'));
  check('html: artı sayısı', html.includes('+20'));
  check('html: satır sınıfı', html.includes('class="mdl add"'));
  check('html: kırpma tutamağı', html.includes('data-mdiff-more="0"'));
  check('html: tutamak metni', /\d+ satır daha/.test(html));

  const full = SD.toHTML({ path: 'p.js', adds: 2, hunks: [{ lines: lines.slice(0, 2) }] }, 1, false);
  check('html: kırpılmayan blokta tutamak yok', !full.includes('data-mdiff-more'));

  // XSS: içerik kaçışsız geçerse blok HTML'i enjekte eder.
  const evil = SD.toHTML({ path: '<img src=x onerror=alert(1)>', hunks: [{ lines: [{ t: '+', text: '<script>alert(1)</script>' }] }] }, 0, false);
  check('html: yol kaçışlanır', !evil.includes('<img') && evil.includes('&lt;img'));
  check('html: satır kaçışlanır', !evil.includes('<script>') && evil.includes('&lt;script&gt;'));

  check('html: boş liste boş metin', SD.toHTMLAll([]) === '');
  check('html: toHTMLAll blokları birleştirir', SD.toHTMLAll([block, block]).split('class="msg-diff"').length === 3);
}

// ── 8. renderer bağlantısı ─────────────────────────────────────────────────

{
  const html = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8');
  const sdAt = html.indexOf('streamdiff.js');
  const appAt = html.indexOf('src="app.js"');
  check('bağlantı: index.html streamdiff.js yükler', sdAt > 0);
  check('bağlantı: streamdiff.js app.js\'ten ÖNCE', sdAt > 0 && appAt > 0 && sdAt < appAt, `${sdAt} < ${appAt}`);

  const app = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  check('bağlantı: app.js modülü kullanır', app.includes('RemonaStreamDiff'));
  check('bağlantı: app.js kalıcı diff bölgesi basar', app.includes('msg-diff'));
  check('bağlantı: app.js tutamak tıklamasını bağlar', app.includes('data-mdiff-more'));

  const css = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  check('css: kapsayıcı kuralı var', /\.msg-diff\s*\{/.test(css));
  check('css: ekleme rengi var', /\.mdl\.add\s*\{/.test(css));
  check('css: silme rengi var', /\.mdl\.del\s*\{/.test(css));
  check('css: tutamak kuralı var', /\.mdiff-more\s*\{/.test(css));
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== streamdiff-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
