#!/usr/bin/env node
// Yerel anlamsal kod indeksi denetimi (ağsız, Electron'suz).
//
// KAPSAM (B22):
//   · sözcükleştirme: camelCase / snake_case parçalama, durak sözcük atma,
//     3-gram üretimi
//   · gömme: L2-normalized, deterministik, sabit boyut
//   · kosinüs: aynı metin ≈ 1, ilgisiz metin düşük
//   · indeks: dosya + simge parçaları, node_modules sızmaz
//   · arama: TAM AD eşleşmesi ilk sırada (harfi eşleşme ezilmez),
//     anlamsal eşleşme (compute total → compute_total) çalışır,
//     topK / minScore / rel süzgeci
//   · serileştirme turu: skorlar ve adlar korunur; bozuk JSON → null
//
// NEGATİF TESTLER: her "yapmamalı" kuralı ayrı sınanır.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const CI = require(path.join(appDir, 'providers', 'codeindex.js'));
const RM = require(path.join(appDir, 'providers', 'repo-map.js'));

const FIXTURE = path.join(appDir, 'tools', 'fixtures', 'repomap');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. hash determinizmi ───────────────────────────────────────────────────

check('hash: aynı metin aynı', CI.fnv1a('abc') === CI.fnv1a('abc'), CI.fnv1a('abc'));
check('hash: farklı metin farklı', CI.fnv1a('abc') !== CI.fnv1a('abd'));
check('hash: 32-bit aralık', CI.fnv1a('xyz') >= 0 && CI.fnv1a('xyz') <= 0xffffffff, CI.fnv1a('xyz'));

// ── 2. sözcükleştirme ──────────────────────────────────────────────────────

{
  const a = CI.tokenize('parseCommand', { grams: false });
  check('token: camelCase parçalanır', a.includes('parse') && a.includes('command'), a.join('|'));
  const b = CI.tokenize('parse_command', { grams: false });
  check('token: snake_case parçalanır', b.includes('parse') && b.includes('command'), b.join('|'));
  const c = CI.tokenize('parse-command', { grams: false });
  check('token: kebab-case parçalanır', c.includes('parse') && c.includes('command'), c.join('|'));
  check('token: üç biçim aynı kümeye iner', JSON.stringify(a.slice().sort()) === JSON.stringify(b.slice().sort()) && JSON.stringify(b.slice().sort()) === JSON.stringify(c.slice().sort()), `${a}|${b}|${c}`);
}

{
  const t = CI.tokenize('const value = the function', { grams: false });
  check('token: durak sözcük atılır (const)', !t.includes('const'), t.join('|'));
  check('token: durak sözcük atılır (the)', !t.includes('the'), t.join('|'));
  check('token: anlamlı sözcük kalır', t.includes('value'), t.join('|'));
}

{
  const t = CI.tokenize('parseCommand');
  check('token: 3-gram üretilir', t.some((x) => x.startsWith('#')), t.slice(0, 6).join('|'));
  const t2 = CI.tokenize('parseCommand', { grams: false });
  check('token: gram kapatılabilir', !t2.some((x) => x.startsWith('#')), t2.join('|'));
}

check('token: boş metin → boş', CI.tokenize('').length === 0);
check('token: null → boş', CI.tokenize(null).length === 0);
check('token: tek harf atılır', CI.tokenize('a b c', { grams: false }).length === 0);

// ── 3. gömme vektörü ───────────────────────────────────────────────────────

{
  const e1 = CI.embed(CI.tokenize('parse command line tokens'));
  let sq = 0;
  for (const v of e1.vec) sq += v * v;
  check('vektör: boyut sabit', e1.vec.length === CI.DIM, e1.vec.length);
  check('vektör: L2 normalize', Math.abs(sq - 1) < 1e-6, sq);
  check('vektör: norm bayrağı 1', e1.norm === 1, e1.norm);

  const e2 = CI.embed(CI.tokenize('parse command line tokens'));
  check('vektör: deterministik', JSON.stringify(e1.vec) === JSON.stringify(e2.vec));

  const e3 = CI.embed([]);
  check('vektör: boş parça → sıfır norm', e3.norm === 0 && e3.vec.every((v) => v === 0));
}

// ── 4. kosinüs ─────────────────────────────────────────────────────────────

{
  const a = CI.embed(CI.tokenize('read file contents')).vec;
  const b = CI.embed(CI.tokenize('read file contents')).vec;
  const c = CI.embed(CI.tokenize('network socket timeout')).vec;
  const same = CI.cosine(a, b);
  const diff = CI.cosine(a, c);
  check('kosinüs: aynı metin ≈ 1', Math.abs(same - 1) < 1e-6, same);
  check('kosinüs: ilgisiz metin düşük', diff < 0.5, diff);
  check('kosinüs: boyut uyuşmazlığı → 0', CI.cosine([1, 0], [1, 0, 0]) === 0);
  check('kosinüs: null → 0', CI.cosine(null, [1]) === 0);
}

// ── 5. indeks kurulumu ─────────────────────────────────────────────────────

const map = RM.scan(FIXTURE);
const index = CI.buildIndex(map);

{
  const kinds = new Set(index.chunks.map((c) => c.kind));
  check('indeks: parça var', index.chunks.length > 0, index.chunks.length);
  check('indeks: dosya parçası var', kinds.has('file'), [...kinds].join(','));
  check('indeks: simge parçası var', index.chunks.some((c) => c.kind === 'fn'), [...kinds].join(','));
  check('indeks: boyut sabit', index.dim === CI.DIM, index.dim);
  check('indeks: sürüm yazılı', index.version === CI.VERSION, index.version);
  check('indeks: node_modules YOK', !index.chunks.some((c) => c.rel.includes('node_modules')));

  // Parça kimlikleri benzersiz olmalı — aksi hâlde similar/geri yükleme şaşar.
  const ids = index.chunks.map((c) => c.id);
  check('indeks: kimlikler benzersiz', new Set(ids).size === ids.length, `${ids.length} → ${new Set(ids).size}`);
}

// ── 6. arama: tam ad eşleşmesi ilk sırada ──────────────────────────────────

{
  const hits = CI.search(index, 'usedSymbol', { topK: 5 });
  check('arama: sonuç var', hits.length > 0, hits.length);
  check('arama: tam ad ilk sırada', hits[0] && hits[0].name === 'usedSymbol', hits[0] && hits[0].name);
  check('arama: harfi işaretli', hits[0] && hits[0].lexical === true, hits[0] && hits[0].lexical);
  check('arama: skor azalan', hits.every((h, i) => i === 0 || hits[i - 1].score >= h.score), hits.map((h) => h.score).join(','));
}

// ── 7. arama: anlamsal (harfi olmayan) eşleşme ─────────────────────────────

{
  // "compute total" sorgusu kodda BİR ARADA geçmiyor; `compute_total` var.
  const hits = CI.search(index, 'compute total', { topK: 5 });
  const found = hits.find((h) => h.name === 'compute_total');
  check('arama: snake_case anlamsal eşleşme', !!found, hits.map((h) => h.name).join(','));
  check('arama: eşleşme harfi değil (bonus yok)', found && found.lexical === false, found && found.lexical);
  check('arama: anlamsal skor > 0', found && found.sem > 0, found && found.sem);
}

// ── 8. arama süzgeçleri ────────────────────────────────────────────────────

{
  check('arama: boş sorgu → boş', CI.search(index, '').length === 0);
  check('arama: null sorgu → boş', CI.search(index, null).length === 0);
  check('arama: indeks yok → boş', CI.search(null, 'x').length === 0);
  check('arama: boş indeks → boş', CI.search({ chunks: [], dim: CI.DIM }, 'x').length === 0);

  const few = CI.search(index, 'server handler', { topK: 2 });
  check('arama: topK uygulanır', few.length <= 2, few.length);

  const high = CI.search(index, 'usedSymbol', { minScore: 10 });
  check('arama: minScore süzer', high.length === 0, high.length);

  const filtered = CI.search(index, 'function', { rel: 'py/', topK: 20 });
  check('arama: rel süzgeci', filtered.every((h) => h.rel.startsWith('py/')), filtered.map((h) => h.rel).join(','));
}

// ── 9. similar ─────────────────────────────────────────────────────────────

{
  const target = index.chunks.find((c) => c.name === 'usedSymbol');
  const sim = CI.similar(index, target.id, { topK: 3 });
  check('similar: sonuç var', sim.length > 0, sim.length);
  check('similar: kendini döndürmez', !sim.some((h) => h.id === target.id), sim.map((h) => h.id).join(','));
  check('similar: topK uygulanır', sim.length <= 3, sim.length);
  check('similar: bilinmeyen kimlik → boş', CI.similar(index, 'yok:boyle').length === 0);
}

// ── 10. serileştirme turu ──────────────────────────────────────────────────

{
  const json = CI.serialize(index);
  check('seri: JSON üretilir', typeof json === 'string' && json.length > 10, json.length);
  const back = CI.deserialize(json);
  check('seri: geri okunur', !!back, !!back);
  check('seri: parça sayısı korunur', back && back.chunks.length === index.chunks.length, back && `${back.chunks.length}/${index.chunks.length}`);
  check('seri: boyut korunur', back && back.dim === index.dim, back && back.dim);

  const a = CI.search(index, 'usedSymbol', { topK: 3 });
  const b = CI.search(back, 'usedSymbol', { topK: 3 });
  check('seri: adlar korunur', JSON.stringify(a.map((h) => h.name)) === JSON.stringify(b.map((h) => h.name)), `${a.map((h) => h.name)} | ${b.map((h) => h.name)}`);
  const dmax = Math.max(...a.map((h, i) => Math.abs(h.score - (b[i] ? b[i].score : 0))));
  check('seri: skorlar yakın (4 hane)', dmax < 0.01, dmax);
}

// ── 11. bozuk girdi → null ─────────────────────────────────────────────────

check('bozuk: geçersiz JSON → null', CI.deserialize('{not json') === null);
check('bozuk: boş string → null', CI.deserialize('') === null);
check('bozuk: chunks yok → null', CI.deserialize(JSON.stringify({ dim: 8 })) === null);
check('bozuk: dim yok → null', CI.deserialize(JSON.stringify({ chunks: [] })) === null);
check('bozuk: boyut uyuşmayan parça atlanır', CI.deserialize(JSON.stringify({ dim: 4, chunks: [{ id: 'x', vec: [1, 2] }] })) === null);

// ── 12. formatHits ─────────────────────────────────────────────────────────

{
  check('biçim: boş → "eşleşme yok"', CI.formatHits([]) === 'eşleşme yok', CI.formatHits([]));
  const s = CI.formatHits([{ rel: 'a/b.js', line: 3, name: 'fn', score: 0.5 }]);
  check('biçim: yol:satır ad skor', s === 'a/b.js:3 fn (0.5)', s);
}

// ── 13. kimlik biçimi ──────────────────────────────────────────────────────

{
  const f = index.chunks.find((c) => c.kind === 'file');
  const s = index.chunks.find((c) => c.kind === 'fn');
  check('kimlik: dosya f: öneki', f.id.startsWith('f:'), f.id);
  check('kimlik: simge s: öneki', s.id.startsWith('s:'), s.id);
  check('kimlik: simge satır taşır', s.id.includes(`#${s.line}`), s.id);
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== codeindex-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
