#!/usr/bin/env node
// reMona — kod inceleme modu kapısı (Faz 4, Codex `review/start` eşi).
//
// KAPSAM:
//   1) durum normalizasyonu (kapsam kümesi, katı mod, taban)
//   2) yazma aracı kapısı (dosya araçları + MCP yazma fiilleri)
//   3) boş diff → model ÇAĞRILMAZ
//   4) istem kurucu (kural metni, kapsam, katı mod, boyut tavanı)
//   5) bulgu ayrıştırıcı (P0..P3, dosya:satır, neden → öneri, uyumsuz satır korunur)
//   6) kablolama: agent.js kapıları + renderer `/incele` + istek gövdesi
//
// NEGATİF TEST: yazma aracını geçiren, boş diff'te model çağıran ya da
// "Bulgu yok" yanıtını bulgu sayan uygulama bu kapıyı DÜŞÜRÜR.
//
// Kullanım: node tools/review-check.mjs

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const R = require(path.join(appDir, 'providers', 'review.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });

// ── 1. durum ────────────────────────────────────────────────────────────────
{
  const d = R.normalizeState(undefined);
  check('durum: varsayılan kapalı', d.active === false);
  check('durum: varsayılan kapsam worktree', d.scope === 'worktree');
  check('durum: aktif + kapsam kabul', R.normalizeState({ active: true, scope: 'staged', strict: true }).scope === 'staged');
  check('durum: bilinmeyen kapsam worktree', R.normalizeState({ scope: 'hersey' }).scope === 'worktree');
  check('durum: kapsam kümesi 3', R.SCOPES.length === 3, R.SCOPES.join(','));
  check('durum: taban kırpılır', R.normalizeState({ base: 'x'.repeat(300) }).base.length === 120);
}

// ── 2. yazma kapısı ─────────────────────────────────────────────────────────
{
  check('kapı: write_file kapalı', R.blocksTool('write_file') === true);
  check('kapı: edit_file kapalı', R.blocksTool('edit_file') === true);
  check('kapı: patch kapalı', R.blocksTool('patch') === true);
  check('kapı: generate_image kapalı', R.blocksTool('generate_image') === true);
  check('kapı: diagram kapalı', R.blocksTool('diagram') === true);
  check('kapı: read_file SERBEST', R.blocksTool('read_file') === false);
  check('kapı: grep SERBEST', R.blocksTool('grep') === false);
  check('kapı: bash SERBEST (shell kapısı ayrı)', R.blocksTool('bash') === false);
  check('kapı: MCP yazma fiili kapalı', R.blocksTool('mcp__fs__write_file') === true);
  check('kapı: MCP okuma serbest', R.blocksTool('mcp__chrome__click') === false);
  check('kapı: boş ad serbest', R.blocksTool('') === false);
}

// ── 3. boş diff ─────────────────────────────────────────────────────────────
{
  check('boş: boş metin', R.diffIsEmpty('') === true);
  check('boş: yalnız dal başlığı', R.diffIsEmpty('## main...origin/main') === true);
  check('boş: gerçek diff dolu', R.diffIsEmpty('diff --git a/x b/x\n+1') === false);
  check('boş: porcelain satırı dolu', R.diffIsEmpty(' M src/a.js') === false);
}

// ── 4. istem ────────────────────────────────────────────────────────────────
{
  const p = R.buildPrompt({ scope: 'staged', strict: true, stat: 'a.js | 2 +-', diff: 'diff --git a/a.js b/a.js' });
  check('istem: inceleme modu başlığı', p.includes('İNCELEME MODU'));
  check('istem: bulgu biçimi yazılı', p.includes('P0|P1|P2|P3') || p.includes('[P0'));
  check('istem: kapsam yazılı', p.includes('Kapsam: staged'));
  check('istem: katı mod satırı', p.includes('KATI MOD'));
  check('istem: diff taşınır', p.includes('diff --git'));
  const big = R.buildPrompt({ scope: 'worktree', diff: 'x'.repeat(200000) });
  check('istem: dev diff kırpılır', big.length < 130000, big.length);
}

// ── 5. bulgu ayrıştırma ─────────────────────────────────────────────────────
{
  const txt = [
    '- [P1] src/app.js:42 — null kontrolü yok → `if (!x) return`',
    '- [P0] providers/a.js:7 — sır diske yazılıyor → env kullan',
    '- düz madde biçimsiz',
  ].join('\n');
  const f = R.parseFindings(txt);
  check('bulgu: 3 satır okunur', f.length === 3, f.length);
  check('bulgu: dosya + satır', f[0].file === 'src/app.js' && f[0].line === 42);
  check('bulgu: önem + neden', f[0].severity === 'P1' && f[0].why.includes('null kontrolü'));
  check('bulgu: öneri ayrılır', f[0].fix.includes('return'));
  check('bulgu: biçimsiz madde kaybolmaz (P2)', f[2].severity === 'P2' && f[2].why.includes('düz madde'));
  check('bulgu: "Bulgu yok" boş liste', R.parseFindings('Bulgu yok').length === 0);
  check('bulgu: boş metin boş liste', R.parseFindings('').length === 0);

  const s = R.summarize(f);
  check('özet: toplam + P0 sayısı', s.total === 3 && s.P0 === 1 && s.P1 === 1, JSON.stringify(s));
}

// ── 6. kablolama ────────────────────────────────────────────────────────────
function read(rel) {
  try { return fs.readFileSync(path.join(appDir, rel), 'utf8'); } catch { return ''; }
}
{
  const agent = read('providers/agent.js');
  check('ajan: review modülü yüklenir', agent.includes("require('./review')"));
  check('ajan: durum normalize edilir', agent.includes('reviewLib.normalizeState(request.review)'));
  check('ajan: yazma aracı kapısı', agent.includes('reviewCfg.active && reviewLib.blocksTool(toolName)'));
  check('ajan: kabuk plan kapısına düşer', agent.includes("reviewCfg.active ? 'plan' : mode"));
  check('ajan: boş diff erken döner', agent.includes("reason: 'review_empty'"));
  check('ajan: istem eki eklenir', agent.includes('reviewLib.buildPrompt('));

  const app = read('renderer/app.js');
  check('arayüz: /incele komutu', app.includes('/^\\s*\\/incele'));
  check('arayüz: istek gövdesi review taşır', app.includes('...(reviewReq ? { review: reviewReq } : {})'));
  check('arayüz: kapsam seçimi tur/sahne', app.includes("'staged'") && app.includes("'turn'"));
}

// ── rapor ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
