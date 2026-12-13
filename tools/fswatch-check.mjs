#!/usr/bin/env node
// reMona — dosya izleme kapısı (Faz 5, Codex `fs/watch` + `fs/changed` eşi).
//
// KAPSAM:
//   1) yok sayılan dizinler (node_modules/.git/dist*/…)
//   2) GERÇEK geçici klasörde add / change / unlink partileri
//   3) debounce: ardışık yazımlar TEK partide birleşir
//   4) taşma: saniyede eşik üzeri olay → tek `overflow` partisi
//   5) close: sonrasında olay gelmez
//   6) kablolama: agent.js izleyiciyi kurar, tur başında boşaltır, kapatır
//
// NEGATİF TEST: yok sayılan dizinden olay sızdıran, unlink'i `change` sayan
// ya da debounce'u kaldıran uygulama bu kapıyı DÜŞÜRÜR.
//
// Kullanım: node tools/fswatch-check.mjs

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const W = require(path.join(appDir, 'providers', 'fswatch.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 1. yok sayma (saf) ──────────────────────────────────────────────────────
{
  const ig = W.DEFAULT_IGNORE;
  check('yok say: node_modules', W.isIgnored('node_modules/x/y.js', ig) === true);
  check('yok say: .git', W.isIgnored('.git/index', ig) === true);
  check('yok say: dist_build', W.isIgnored('dist_build/a.js', ig) === true);
  check('yok say: src SERBEST', W.isIgnored('src/app.js', ig) === false);
  check('yok say: kök dosyası serbest', W.isIgnored('package.json', ig) === false);
  check('yok say: boş yol yok sayılır', W.isIgnored('', ig) === true);
}

// ── 2. gerçek klasör: add / change / unlink ─────────────────────────────────
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-fsw-'));
  const batches = [];
  const w = W.watch(root, { debounceMs: 80, onBatch: (b) => batches.push(b) });
  await sleep(120);

  fs.writeFileSync(path.join(root, 'a.txt'), 'bir');
  await sleep(450);
  const add = batches.find((b) => b.added.includes('a.txt'));
  check('gerçek: yeni dosya add olarak gelir', !!add, JSON.stringify(batches.map((b) => b.added)));
  check('gerçek: izleyici kuruldu', w.stats().watchers >= 1, JSON.stringify(w.stats()));

  batches.length = 0;
  fs.appendFileSync(path.join(root, 'a.txt'), 'iki');
  await sleep(450);
  const chg = batches.find((b) => b.changed.includes('a.txt'));
  check('gerçek: değişiklik change olarak gelir', !!chg, JSON.stringify(batches.map((b) => b.changed)));

  batches.length = 0;
  fs.unlinkSync(path.join(root, 'a.txt'));
  await sleep(450);
  const rem = batches.find((b) => b.removed.includes('a.txt'));
  check('gerçek: silme removed olarak gelir', !!rem, JSON.stringify(batches.map((b) => b.removed)));

  // ── 3. yok sayılan dizin ──
  batches.length = 0;
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules', 'x.js'), 'x');
  await sleep(500);
  check('gerçek: node_modules olay ÜRETMEZ', batches.length === 0, JSON.stringify(batches));

  // ── 4. debounce birleştirme ──
  batches.length = 0;
  for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(root, 'b.txt'), 'x'.repeat(i + 1));
  await sleep(600);
  check('debounce: 6 yazım tek partide', batches.length === 1, batches.length);
  check('debounce: parti yolu taşır', batches[0] && batches[0].paths.includes('b.txt'), JSON.stringify(batches[0] && batches[0].paths));

  // ── 5. taşma ──
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-fsw2-'));
  const ov = [];
  const w2 = W.watch(root2, { debounceMs: 60, maxPerSecond: 5, onBatch: (b) => ov.push(b) });
  await sleep(120);
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(root2, 'f' + i + '.txt'), 'x');
  await sleep(700);
  check('taşma: overflow partisi yayınlandı', ov.some((b) => b.overflow === true), JSON.stringify(ov.map((b) => b.overflow)));
  check('taşma: sayaç artar', w2.stats().overflow >= 1, w2.stats().overflow);
  w2.close();
  try { fs.rmSync(root2, { recursive: true, force: true }); } catch { /* yoksay */ }

  // ── 6. close sonrası sessizlik ──
  w.close();
  batches.length = 0;
  fs.writeFileSync(path.join(root, 'c.txt'), 'sonra');
  await sleep(500);
  check('close: sonrasında olay gelmez', batches.length === 0, batches.length);
  check('close: durum kapalı', w.stats().closed === true);

  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── 7. kablolama ────────────────────────────────────────────────────────────
{
  let agent = '';
  try { agent = fs.readFileSync(path.join(appDir, 'providers/agent.js'), 'utf8'); } catch { /* yoksay */ }
  check('kablolama: agent izleyiciyi yükler', agent.includes("require('./fswatch')"));
  check('kablolama: koşu başında izleyici kurulur', agent.includes('fswatch.watch(sandbox.root'));
  check('kablolama: tur başında boşaltılır', agent.includes('fsWatch.drain()'));
  check('kablolama: olay yayınlanır', agent.includes("emit('fs_changed'"));
  check('kablolama: koşu sonunda kapatılır', agent.includes('fsWatch.close()'));
}

// ── rapor ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
