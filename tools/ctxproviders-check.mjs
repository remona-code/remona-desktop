#!/usr/bin/env node
// Composer bağlam sağlayıcıları denetimi (ağsız, Electron'suz).
//
// KAPSAM (B18):
//   · YOL HAPSI: `..` ve kök dışı mutlak yol REDDEDİLİR (sızıntı kapısı)
//   · ikili (NUL) içerik reddedilir
//   · dosya sağlayıcısı: tam dosya, satır aralığı, satır numarası
//   · simge sağlayıcısı: repo-map simgesinden tanım çevresi
//   · diff / terminal sağlayıcıları + boş içerik hatası
//   · assemble: öncelik sırası, tekrar eleme (nedeniyle), bütçe kırpması
//     (nedeniyle), çözülemeyen ref → errors
//   · kayıt: aynı id üzerine yazar ve bunu bildirir; geçersiz sağlayıcı atlanır
//
// NEGATİF TESTLER: her "yapmamalı" kuralı ayrı sınanır.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const CP = require(path.join(appDir, 'providers', 'ctxproviders.js'));

const ROOT = path.join(appDir, 'tools', 'fixtures', 'repomap');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// Sentetik okuma: testte gerçek diske bağımlı olmayalım.
const FILES = new Map([
  ['app.js', "line1\nline2\nline3\nline4\nline5"],
  ['bin.dat', 'abc\u0000def'],
]);
const ctxBase = {
  root: ROOT,
  readFile: (abs) => {
    const rel = path.relative(ROOT, abs).split(path.sep).join('/');
    if (!FILES.has(rel)) throw new Error('yok');
    return FILES.get(rel);
  },
};

// ── 1. yol hapsi ───────────────────────────────────────────────────────────

{
  const ok = CP.resolveInside(ROOT, 'app.js');
  check('hap: kök içi kabul', ok.ok === true, JSON.stringify(ok));
  check('hap: göreli yol normalize', ok.ok && ok.rel === 'app.js', ok.rel);

  const up = CP.resolveInside(ROOT, '../outside.js');
  check('hap: `..` REDDEDİLİR', up.ok === false, JSON.stringify(up));
  check('hap: ret nedeni bildirilir', up.ok === false && /dışına/.test(up.reason), up.reason);

  const absOut = CP.resolveInside(ROOT, path.resolve(appDir, 'package.json'));
  check('hap: kök dışı mutlak yol REDDEDİLİR', absOut.ok === false, JSON.stringify(absOut));

  const absIn = CP.resolveInside(ROOT, path.join(ROOT, 'app.js'));
  check('hap: kök içi mutlak yol kabul', absIn.ok === true, JSON.stringify(absIn));

  check('hap: boş yol reddedilir', CP.resolveInside(ROOT, '').ok === false);
  check('hap: null yol reddedilir', CP.resolveInside(ROOT, null).ok === false);
}

// ── 2. satır dilimi ────────────────────────────────────────────────────────

{
  const s = CP.sliceLines('a\nb\nc\nd', 2, 3);
  check('dilim: satır numarası eklenir', s.text === '2\tb\n3\tc', JSON.stringify(s.text));
  check('dilim: aralık sayısı', s.count === 2, s.count);

  const clamp = CP.sliceLines('a\nb', 1, 999);
  check('dilim: üst sınır kırpılır', clamp.count === 2, clamp.count);

  const inv = CP.sliceLines('a\nb', 3, 1);
  check('dilim: ters aralık boş', inv.text === '' && inv.count === 0, JSON.stringify(inv));
}

// ── 3. kuyruk / bayt tavanı ────────────────────────────────────────────────

{
  const t = CP.tailLines('1\n2\n3\n4\n5', 2);
  check('kuyruk: son N satır', t === '4\n5', JSON.stringify(t));
  check('kuyruk: N büyükse hepsi', CP.tailLines('1\n2', 99) === '1\n2');

  const small = CP.capBytes('abcdef', 3);
  check('tavan: altında kesmez', CP.capBytes('abc', 10).truncated === false);
  check('tavan: üstünde keser', small.truncated === true, small.truncated);
  check('tavan: kesilen uzunluk', small.text.length <= 3, small.text);
  const uni = CP.capBytes('ğğğğğğ', 5);
  check('tavan: UTF-8 ortası bölünmez', uni.text.length <= 3 && !uni.text.includes('\uFFFD'), JSON.stringify(uni.text));
}

// ── 4. seçim sağlayıcısı ───────────────────────────────────────────────────

{
  const r = CP.selectionProvider.resolve({ type: 'selection', text: 'seçili metin' });
  check('seçim: metin alınır', r && r.text === 'seçili metin', r && r.text);
  check('seçim: öncelik en yüksek', r && r.priority === CP.PRIORITY.selection, r && r.priority);
  const e = CP.selectionProvider.resolve({ type: 'selection', text: '   ' });
  check('seçim: boş REDDEDİLİR', e && typeof e.error === 'string', JSON.stringify(e));
}

// ── 5. dosya sağlayıcısı ───────────────────────────────────────────────────

{
  const full = CP.fileProvider.resolve({ path: 'app.js' }, ctxBase);
  check('dosya: tam içerik', full && full.text.includes('line5'), full && full.text.slice(0, 20));
  check('dosya: satır numaralı', full && full.text.startsWith('1\tline1'), full && full.text.slice(0, 12));
  check('dosya: kaynak yolu', full && full.source === 'app.js', full && full.source);

  const ranged = CP.fileProvider.resolve({ path: 'app.js', startLine: 2, endLine: 3 }, ctxBase);
  check('dosya: aralık', ranged && ranged.text === '2\tline2\n3\tline3', ranged && JSON.stringify(ranged.text));
  check('dosya: başlıkta aralık', ranged && ranged.title === 'app.js:2-3', ranged && ranged.title);

  const bin = CP.fileProvider.resolve({ path: 'bin.dat' }, ctxBase);
  check('dosya: ikili REDDEDİLİR', bin && /ikili/.test(bin.error || ''), JSON.stringify(bin));

  const esc = CP.fileProvider.resolve({ path: '../package.json' }, ctxBase);
  check('dosya: kaçış REDDEDİLİR', esc && /reddedildi/.test(esc.error || ''), JSON.stringify(esc));

  const miss = CP.fileProvider.resolve({ path: 'yok.js' }, ctxBase);
  check('dosya: yok → hata', miss && /okunamadı/.test(miss.error || ''), JSON.stringify(miss));
}

// ── 6. simge sağlayıcısı ───────────────────────────────────────────────────

{
  const ctx = { ...ctxBase, symbols: [{ name: 'line3', rel: 'app.js', line: 3 }] };
  const r = CP.symbolProvider.resolve({ type: 'symbol', name: 'line3', lines: 2 }, ctx);
  check('simge: tanım çevresi', r && r.text.startsWith('3\tline3'), r && JSON.stringify(r.text));
  check('simge: başlıkta konum', r && /app\.js:3/.test(r.title), r && r.title);

  const miss = CP.symbolProvider.resolve({ type: 'symbol', name: 'yokSimge' }, ctx);
  check('simge: yok → hata', miss && /bulunamadı/.test(miss.error || ''), JSON.stringify(miss));

  const empty = CP.symbolProvider.resolve({ type: 'symbol', name: '' }, ctx);
  check('simge: boş ad → hata', empty && /boş/.test(empty.error || ''), JSON.stringify(empty));
}

// ── 7. diff / terminal sağlayıcıları ───────────────────────────────────────

{
  const d = CP.diffProvider.resolve({ type: 'diff' }, { diff: 'diff --git a b\n+satır' });
  check('diff: metin alınır', d && d.text.includes('+satır'), d && d.text);
  const de = CP.diffProvider.resolve({ type: 'diff' }, { diff: '  ' });
  check('diff: boş → hata', de && /değişiklik yok/.test(de.error || ''), JSON.stringify(de));

  const viaFn = CP.diffProvider.resolve({ type: 'diff' }, { gitDiff: () => 'DIFF' });
  check('diff: gitDiff işlevi kullanılır', viaFn && viaFn.text === 'DIFF', viaFn && viaFn.text);

  const throwing = CP.diffProvider.resolve({ type: 'diff' }, { gitDiff: () => { throw new Error('git yok'); } });
  check('diff: git hatası yutulmaz → hata', throwing && /değişiklik yok/.test(throwing.error || ''), JSON.stringify(throwing));

  const t = CP.terminalProvider.resolve({ type: 'terminal', lines: 2 }, { terminal: 'a\nb\nc\nd' });
  check('terminal: son satırlar', t && t.text === 'c\nd', t && JSON.stringify(t.text));
  const te = CP.terminalProvider.resolve({ type: 'terminal' }, { terminal: '   ' });
  check('terminal: boş → hata', te && /çıktısı yok/.test(te.error || ''), JSON.stringify(te));
}

// ── 8. assemble: öncelik + tekrar + bütçe + hata ───────────────────────────

{
  const ctx = {
    ...ctxBase,
    terminal: 'son satır 1\nson satır 2',
    diff: 'diff metni',
    symbols: [{ name: 'line1', rel: 'app.js', line: 1 }],
  };
  const r = CP.assemble([
    { type: 'terminal' },
    { type: 'file', path: 'app.js' },
    { type: 'selection', text: 'SEÇİM' },
  ], ctx, { budget: 100000 });

  check('assemble: üç öğe', r.items.length === 3, r.items.length);
  check('assemble: seçim önce', r.items[0].kind === 'selection', r.items.map((i) => i.kind).join(','));
  check('assemble: dosya ikinci', r.items[1].kind === 'file', r.items.map((i) => i.kind).join(','));
  check('assemble: terminal son', r.items[2].kind === 'terminal', r.items.map((i) => i.kind).join(','));
  check('assemble: token sayılır', r.tokens > 0, r.tokens);
  check('assemble: hata yok', r.errors.length === 0, JSON.stringify(r.errors));
  check('assemble: bütçe bildirilir', r.budget === 100000, r.budget);
}

{
  // Tekrar: aynı içerik iki kez → biri düşer ve NEDENİ yazılır.
  const r = CP.assemble([
    { type: 'selection', text: 'AYNI', title: 'A' },
    { type: 'selection', text: 'AYNI', title: 'B' },
  ], {}, { budget: 100000 });
  check('tekrar: tek öğe girer', r.items.length === 1, r.items.length);
  check('tekrar: düşen bildirilir', r.dropped.length === 1, r.dropped.length);
  check('tekrar: nedeni yazılır', r.dropped[0] && /tekrar/.test(r.dropped[0].reason), r.dropped[0] && r.dropped[0].reason);
  check('tekrar: truncated true', r.truncated === true, r.truncated);
}

{
  // Bütçe: çok küçük bütçede hiçbir öğe sığmaz → düşer, neden yazılır.
  const r = CP.assemble([
    { type: 'selection', text: 'x'.repeat(400) },
  ], {}, { budget: 10 });
  check('bütçe: sığmayan girmez', r.items.length === 0, r.items.length);
  check('bütçe: düşen bildirilir', r.dropped.length === 1, r.dropped.length);
  check('bütçe: nedeni bütçe', r.dropped[0] && /bütçe/.test(r.dropped[0].reason), r.dropped[0] && r.dropped[0].reason);
}

{
  const r = CP.assemble([
    { type: 'yokboyle' },
    { path: '../kacis.js' },
    'düz metin ref',
    { type: 'selection', text: 'ok' },
  ], ctxBase, { budget: 100000 });
  check('hata: bilinmeyen sağlayıcı', r.errors.some((e) => /sağlayıcı yok/.test(e.reason)), JSON.stringify(r.errors.map((e) => e.reason)));
  check('hata: kaçış yolu', r.errors.some((e) => /reddedildi/.test(e.reason)), JSON.stringify(r.errors.map((e) => e.reason)));
  check('hata: türsüz ref', r.errors.some((e) => /tür belirlenemedi/.test(e.reason)), JSON.stringify(r.errors.map((e) => e.reason)));
  check('hata: geçerli olan yine girer', r.items.length === 1, r.items.length);
}

// ── 9. tür çıkarımı ────────────────────────────────────────────────────────

check('tür: açık type kazanır', CP.kindOf({ type: 'diff', path: 'x' }) === 'diff', CP.kindOf({ type: 'diff', path: 'x' }));
check('tür: path → file', CP.kindOf({ path: 'a.js' }) === 'file');
check('tür: name → symbol', CP.kindOf({ name: 'fn' }) === 'symbol');
check('tür: text → selection', CP.kindOf({ text: 'abc' }) === 'selection');
check('tür: boş nesne → null', CP.kindOf({}) === null);
check('tür: null → null', CP.kindOf(null) === null);

// ── 10. kayıt ──────────────────────────────────────────────────────────────

{
  const reg = CP.createRegistry();
  const ids = reg.ids().sort();
  check('kayıt: beş varsayılan', ids.length === 5, ids.join(','));
  check('kayıt: beklenen idler', ['diff', 'file', 'selection', 'symbol', 'terminal'].every((x) => ids.includes(x)), ids.join(','));
  check('kayıt: bilinmeyen id → null', reg.get('yok') === null);

  const custom = { id: 'file', kind: 'file', label: 'Özel', priority: 1, resolve: () => ({ id: 'x', text: 'özel', title: 'Özel' }) };
  const reg2 = CP.createRegistry([CP.fileProvider, custom]);
  check('kayıt: üzerine yazma bildirilir', reg2.replaced.includes('file'), reg2.replaced.join(','));
  check('kayıt: son kayıt kazanır', reg2.get('file').label === 'Özel', reg2.get('file').label);

  const reg3 = CP.createRegistry([{ id: 'bozuk' }, { id: 'ok', resolve: () => ({}) }]);
  check('kayıt: geçersiz sağlayıcı atlanır', reg3.ids().length === 1 && reg3.ids()[0] === 'ok', reg3.ids().join(','));

  check('kayıt: list() özet verir', reg.list().every((p) => p.id && p.label && Number.isFinite(p.priority)));
}

// ── 11. istem bloğu / özet ─────────────────────────────────────────────────

{
  check('blok: boş → boş', CP.toPromptBlock([]) === '');
  const blk = CP.toPromptBlock([{ title: 'a.js', text: 'gövde', truncated: false }]);
  check('blok: başlık var', blk.includes('## Ekli bağlam') && blk.includes('### a.js'), blk.slice(0, 30));
  const trunc = CP.toPromptBlock([{ title: 'b', text: 'x', truncated: true }]);
  check('blok: kırpma notu', trunc.includes('tavana takıldı'), trunc.slice(0, 80));

  check('özet: biçim', CP.summary({ items: [{}], dropped: [{}], errors: [], tokens: 5, budget: 10 }) === '1 bağlam eklendi, 1 düştü (5/10 token)', CP.summary({ items: [{}], dropped: [{}], errors: [], tokens: 5, budget: 10 }));
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== ctxproviders-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
