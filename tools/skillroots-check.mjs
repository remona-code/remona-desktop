#!/usr/bin/env node
// reMona — beceri ek kökleri + uzak indirme kapısı (Faz 7).
//
// KAPSAM:
//   1) `extraRoots` normalizasyonu (mutlak yol, ~ / %USERPROFILE%, trust, tekilleştirme)
//   2) yükleme SIRASI: aynı adlı beceride ÇALIŞMA ALANI kazanır
//   3) güven etiketi beceri kaydına taşınır (extra → 'ask', extra-trusted → 'trusted')
//   4) uzak indirme: yalnız https, sha256 ZORUNLU, uyuşmazsa YAZILMAZ
//   5) indirilen beceri 'ask' güveniyle başlar (otomatik etkinleşmez)
//
// NEGATİF TEST: sırayı ters çeviren, trust'ı yutan ya da sha uyuşmazlığında
// yazan uygulama bu kapıyı DÜŞÜRÜR.
//
// Kullanım: node tools/skillroots-check.mjs

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const S = require(path.join(appDir, 'providers', 'skills.js'));
const F = require(path.join(appDir, 'providers', 'skill-fetch.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });

// ── 1. normalizasyon ────────────────────────────────────────────────────────
{
  const home = os.homedir();
  const n = S.normalizeExtraRoots(['~/ekip/beceriler', 'goreli/yol', { path: '%USERPROFILE%/x', trust: 'trusted' }, { path: '~/ekip/beceriler' }]);
  check('kök: mutlak + ~ çözülür', n.length >= 1 && n[0].dir.startsWith(home), JSON.stringify(n[0]));
  check('kök: göreli yol ATILIR', n.every((r) => path.isAbsolute(r.dir)));
  check('kök: %USERPROFILE% çözülür', n.some((r) => r.dir.startsWith(home) && r.trust === 'trusted'), JSON.stringify(n));
  check('kök: yinelenen yol tek kez', new Set(n.map((r) => r.dir.toLowerCase())).size === n.length);
  check('kök: varsayılan güven ask', S.normalizeExtraRoots(['C:/a'])[0].trust === 'ask');
  check('kök: bilinmeyen güven ask sayılır', S.normalizeExtraRoots([{ path: 'C:/a', trust: 'root' }])[0].trust === 'ask');
  check('kök: bozuk girdi boş dizi', S.normalizeExtraRoots(null).length === 0 && S.normalizeExtraRoots([5, null]).length === 0);
}

// ── 2/3. gerçek yükleme sırası + güven etiketi ──────────────────────────────
{
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-skills-'));
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-extra-'));
  const trusted = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-trusted-'));
  const writeSkill = (root, name, desc) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\n\ngövde ${desc}\n`);
  };
  try {
    // Çalışma alanı beceri kökü `<ws>/.remona/skills`tir (ürün sözleşmesi).
    writeSkill(path.join(ws, '.remona', 'skills'), 'alpha', 'çalışma alanı sürümü');
    writeSkill(extra, 'alpha', 'ek kök sürümü');
    writeSkill(extra, 'beta', 'yalnız ek kökte');
    writeSkill(trusted, 'gamma', 'güvenilen kök');
    fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.remona', 'skills.json'), JSON.stringify({
      extraRoots: [{ path: extra, trust: 'ask' }, { path: trusted, trust: 'trusted' }],
    }));

    const skills = S.loadSkills(ws, { seed: false, home: os.tmpdir() + '/yok-boyle-ev' });
    const alpha = skills.find((s) => s.name === 'alpha');
    check('sıra: aynı adda çalışma alanı kazanır', alpha && alpha.source === 'workspace', alpha && alpha.source);
    check('sıra: çalışma alanı gövdesi taşınır', alpha && alpha.description.includes('çalışma alanı'));

    const beta = skills.find((s) => s.name === 'beta');
    check('ek kök: beceri yüklendi', !!beta && beta.source === 'extra');
    check('ek kök: güven etiketi ask', beta && beta.trust === 'ask', beta && beta.trust);

    const gamma = skills.find((s) => s.name === 'gamma');
    check('güvenilen kök: trust=trusted', gamma && gamma.trust === 'trusted', gamma && gamma.trust);

    // extraRoots:false → ek kökler hiç okunmaz.
    const off = S.loadSkills(ws, { seed: false, home: os.tmpdir() + '/yok-boyle-ev', extraRoots: false });
    check('kapatma: extraRoots:false ek kökü okumaz', !off.some((s) => s.name === 'beta'));
  } finally {
    for (const d of [ws, extra, trusted]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* yoksay */ } }
  }
}

// ── 4/5. uzak indirme ───────────────────────────────────────────────────────
{
  const doc = '---\nname: uzak\ndescription: uzak beceri\n---\n\ngövde\n';
  const good = Buffer.from(doc, 'utf8');
  const hash = crypto.createHash('sha256').update(good).digest('hex');

  check('sha: doğru özet kabul', F.verifySha256(good, hash) === true);
  check('sha: yanlış özet reddedilir', F.verifySha256(good, 'a'.repeat(64)) === false);
  check('sha: biçimsiz özet reddedilir', F.verifySha256(good, 'kisa') === false);

  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-fetch-'));
  try {
    const httpUrl = await F.fetchSkillFile({ url: 'http://ornek.test/a.md', sha256: hash, destRoot: dest, name: 'uzak', get: async () => good });
    check('indirme: http REDDEDİLİR', httpUrl.ok === false && /https/.test(httpUrl.error), httpUrl.error);

    const noSha = await F.fetchSkillFile({ url: 'https://ornek.test/a.md', destRoot: dest, name: 'uzak', get: async () => good });
    check('indirme: sha256 zorunlu', noSha.ok === false && /sha256/.test(noSha.error), noSha.error);

    const wrong = await F.fetchSkillFile({ url: 'https://ornek.test/a.md', sha256: 'b'.repeat(64), destRoot: dest, name: 'uzak', get: async () => good });
    check('indirme: sha uyuşmazlığında YAZILMAZ', wrong.ok === false && !fs.existsSync(path.join(dest, 'uzak')), wrong.error);

    const badDoc = 'sadece metin';
    const badDocHash = crypto.createHash('sha256').update(Buffer.from(badDoc)).digest('hex');
    const notSkill = await F.fetchSkillFile({ url: 'https://ornek.test/a.md', sha256: badDocHash, destRoot: dest, name: 'uzak2', get: async () => Buffer.from(badDoc) });
    check('indirme: frontmatter yoksa reddedilir', notSkill.ok === false && !fs.existsSync(path.join(dest, 'uzak2')), notSkill.error);

    const ok = await F.fetchSkillFile({ url: 'https://ornek.test/a.md', sha256: hash, destRoot: dest, name: 'uzak', get: async () => good });
    check('indirme: doğru özetle yazılır', ok.ok === true && fs.existsSync(path.join(dest, 'uzak', 'SKILL.md')), ok.error);
    check('indirme: güven ask olarak başlar', ok.trust === 'ask', ok.trust);
    const marker = JSON.parse(fs.readFileSync(path.join(dest, 'uzak', '.remona-remote.json'), 'utf8'));
    check('indirme: köken dosyası (sha + güven) yazılır', marker.sha256 === hash && marker.trust === 'ask');

    const big = Buffer.alloc(F.MAX_BYTES + 10, 0x2d);
    const bigHash = crypto.createHash('sha256').update(big).digest('hex');
    const oversized = await F.fetchSkillFile({ url: 'https://ornek.test/big.md', sha256: bigHash, destRoot: dest, name: 'buyuk', get: async () => big });
    check('indirme: boyut tavanı aşılınca reddedilir', oversized.ok === false && /büyük/.test(oversized.error), oversized.error);
  } finally {
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

// ── rapor ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
