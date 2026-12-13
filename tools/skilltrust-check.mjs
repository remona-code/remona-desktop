#!/usr/bin/env node
// Beceri güvenliği denetimi (ağsız, Electron'suz).
//
// KAPSAM (B6):
//   · içerik özeti (hash) paket kimliğidir — aynı ad, farklı içerik "changed"
//   · durumlar: trusted / new / changed / user-only / unknown (fail-closed)
//   · onay defteri: normalize (bozuk kayıt atılır), approve, revoke, disk turu
//   · disable-model-invocation → model kendi kendine yükleyemez (deny)
//   · gövde taraması: yüksek riskli komut KANITLA (satır numarası) döner
//   · katalog/arama: model-invocation kapalı paket GÖRÜNMEZ
//
// NEGATİF TEST: onaylı paket değişince "trusted" dönerse düşer; user-only
// paket allow alırsa düşer; riskli gövde bulunamazsa düşer.

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const T = require(path.join(appDir, 'providers', 'skill-trust.js'));
const S = require(path.join(appDir, 'providers', 'skills.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const H1 = 'a'.repeat(32);
const H2 = 'b'.repeat(32);

// ── 1. decide: beş durum ───────────────────────────────────────────────────

{
  const book = { demo: H1 };
  const same = T.decide({ name: 'demo', hash: H1 }, book);
  check('onaylı paket → trusted/allow', same.state === 'trusted' && same.effect === 'allow', `${same.state}/${same.effect}`);

  const first = T.decide({ name: 'yeni-paket', hash: H1 }, book);
  check('ilk kullanım → new/ask', first.state === 'new' && first.effect === 'ask', `${first.state}/${first.effect}`);
  check('ilk kullanım: gerekçe özeti gösterir', /özet/.test(first.reason), first.reason);

  const swapped = T.decide({ name: 'demo', hash: H2 }, book);
  check('onaylı ama DEĞİŞMİŞ → changed/ask', swapped.state === 'changed' && swapped.effect === 'ask', `${swapped.state}/${swapped.effect}`);
  check('changed: iki özeti de gösterir', swapped.reason.includes(H1.slice(0, 12)) && swapped.reason.includes(H2.slice(0, 12)), swapped.reason);
  check('changed: eski özet taşınır', swapped.trustedHash === H1, swapped.trustedHash);

  const noHash = T.decide({ name: 'demo', hash: '' }, book);
  check('özet yok → unknown/ask (fail-closed)', noHash.state === 'unknown' && noHash.effect === 'ask', `${noHash.state}/${noHash.effect}`);

  const userOnly = T.decide({ name: 'demo', hash: H1, disableModelInvocation: true }, book);
  check('user-only → deny', userOnly.state === 'user-only' && userOnly.effect === 'deny', `${userOnly.state}/${userOnly.effect}`);
  check('user-only: onaylı olsa bile deny', userOnly.effect === 'deny');
}

// ── 2. normalizeTrusted: bozuk kayıt atılır ────────────────────────────────

{
  const norm = T.normalizeTrusted({
    iyi: H1,
    'kisa': 'abc',
    'bos': '',
    'sayi': 42,
    'buyuk': H2.toUpperCase(),
  });
  check('normalize: geçerli kayıt kalır', !!norm.iyi, Object.keys(norm).join(','));
  check('normalize: kısa özet atılır', norm.kisa === undefined);
  check('normalize: boş özet atılır', norm.bos === undefined);
  check('normalize: sayı atılır', norm.sayi === undefined);
  check('normalize: büyük harf küçültülür', norm.buyuk === H2, norm.buyuk);
  check('normalize: dizi reddedilir', Object.keys(T.normalizeTrusted([1, 2, 3])).length === 0);
  check('normalize: null → boş', Object.keys(T.normalizeTrusted(null)).length === 0);
}

// ── 3. approve / revoke ───────────────────────────────────────────────────

{
  const a = T.approve({}, 'demo', H1);
  check('approve: kayıt ekler', a.demo === H1, a.demo);
  const b = T.approve(a, 'demo', H2);
  check('approve: aynı adı günceller', b.demo === H2, b.demo);
  const r = T.revoke(b, 'demo');
  check('revoke: kaydı siler', r.demo === undefined);
  check('revoke: diğerlerine dokunmaz', T.revoke(T.approve({}, 'x', H1), 'y').x === H1);
  check('approve: geçersiz özet eklemez', T.approve({}, 'z', 'nope').z === undefined);
  check('trustedCount', T.trustedCount(T.approve({}, 'a', H1)) === 1);
}

// ── 4. disk turu (geçici dizin) ────────────────────────────────────────────

{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltrust-'));
  const file = path.join(dir, 'nested', 'skill-trust.json');
  try {
    check('disk: dosya yokken boş defter', Object.keys(T.loadTrusted(file)).length === 0);
    T.saveTrusted(file, { demo: H1 });
    check('disk: yazdıktan sonra okunur', T.loadTrusted(file).demo === H1, T.loadTrusted(file).demo);
    check('disk: geçici dosya kalmaz', !fs.existsSync(file + '.tmp'));
    fs.writeFileSync(file, '{bozuk json', 'utf8');
    check('disk: bozuk defter fail-closed (boş)', Object.keys(T.loadTrusted(file)).length === 0);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* geçici */ }
  }
}

// ── 5. gövde taraması: kanıt ──────────────────────────────────────────────

{
  const RISKY = ['# Paket', '', '## Adımlar', '1. Şunu çalıştır:', '', '```bash', 'r' + 'm -rf /tmp/proje', '```'].join('\n');
  const scan = T.scanBody(RISKY);
  check('tarama: riskli komut bulunur', scan.findings.length >= 1, JSON.stringify(scan.findings[0] || null));
  check('tarama: satır numarası verilir', scan.findings.length > 0 && scan.findings[0].line === 7, scan.findings[0] && scan.findings[0].line);
  check('tarama: gerekçe taşınır', scan.findings.length > 0 && String(scan.findings[0].reason).length > 0, scan.findings[0] && scan.findings[0].reason);

  const clean = ['# Paket', 'Bu paket yalnız açıklama içerir.', 'Adımlar düz metindir.'].join('\n');
  const scan2 = T.scanBody(clean);
  check('tarama: temiz gövdede bulgu yok', scan2.findings.length === 0, scan2.findings.length);
  check('tarama: boş gövde güvenli', T.scanBody('').findings.length === 0);
}

// ── 6. skills.js entegrasyonu ─────────────────────────────────────────────

{
  const p = S.parseSkillFile('---\nname: demo\ndescription: x\ndisable-model-invocation: true\n---\ngovde');
  check('ayrıştırma: hash üretilir', /^[0-9a-f]{32}$/.test(p.hash), p.hash);
  check('ayrıştırma: disable-model-invocation okunur', p.disableModelInvocation === true, p.disableModelInvocation);
  const p2 = S.parseSkillFile('---\nname: demo2\ndescription: y\n---\ngovde2');
  check('ayrıştırma: bayrak yoksa false', p2.disableModelInvocation === false, p2.disableModelInvocation);
  check('ayrıştırma: farklı içerik farklı özet', p.hash !== p2.hash);
  check('ayrıştırma: aynı içerik aynı özet', S.parseSkillFile('---\nname: demo\ndescription: x\ndisable-model-invocation: true\n---\ngovde').hash === p.hash);

  const all = [{ name: 'a', description: 'x', hash: '1'.repeat(32) }, { name: 'b', description: 'y', hash: '2'.repeat(32), disableModelInvocation: true }];
  check('modelVisible: user-only paket gizlenir', S.modelVisible(all).map((s) => s.name).join(',') === 'a', S.modelVisible(all).map((s) => s.name).join(','));
  check('katalog: user-only paket metinde YOK', !S.catalogText(all).includes('**b**') && !/^b\b/m.test(S.catalogText(all)), 'katalog tarandı');
  check('arama: user-only paket dönmez', !S.searchSkills(all, 'y').some((s) => s.name === 'b'));
}

// ── 7. etiketler ──────────────────────────────────────────────────────────

{
  check('etiket: changed uyarır', /DEĞİŞMİŞ/i.test(T.stateLabel('changed')), T.stateLabel('changed'));
  check('etiket: bilinmeyen durum güvenli', /bilinmiyor/i.test(T.stateLabel('zzz')), T.stateLabel('zzz'));
}

// ── rapor ─────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== skilltrust-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
