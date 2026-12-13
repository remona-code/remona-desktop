#!/usr/bin/env node
// Komut yürütme sandbox'ı denetimi (ağsız, Electron'suz).
//
// KAPSAM (B21):
//   · politika doğrulama: geçersiz değer sessizce yutulmaz, hata listelenir
//   · ORTAM SÜZGECİ: allowlist dışı düşer + SIR adları (TOKEN/SECRET/KEY...)
//     allowlist'te olsa bile düşer
//   · cwd hapsi: kök dışı cwd REDDEDİLİR
//   · yazma allowlist'i: kök dışı hedef REDDEDİLİR
//   · GERÇEK çalıştırma: çıktı yakalanır, çıkış kodu döner
//   · süre tavanı: uzun komut ÖLDÜRÜLÜR ve `timedOut` bildirilir
//   · çıktı tavanı: tavan aşılınca `truncated` + `killed`
//   · olmayan komut → hata (çökme yok)
//   · arkayüz dürüstlüğü: jobObject/bwrap raporu ÖLÇÜMLE aynı (yalan yok)
//   · ağ politikası: allowNetwork:false iken ağı gerektiren komut DENY
//   · GERÇEK Job Object: atama, bellek tavanı, ayrılmış torunun ölümü
//
// NEGATİF TESTLER: her "yapmamalı" kuralı ayrı sınanır.

'use strict';

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const SB = require(path.join(appDir, 'providers', 'sandbox.js'));
const winjob = require(path.join(appDir, 'providers', 'winjob.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. politika doğrulama ──────────────────────────────────────────────────

{
  const ok = SB.validatePolicy({});
  check('politika: varsayılan geçerli', ok.ok === true, ok.errors.join('; '));
  check('politika: çıktı politikayı taşır', ok.policy && ok.policy.maxMs > 0, ok.policy && ok.policy.maxMs);

  const bad = SB.validatePolicy({ maxMs: -5, maxOutputBytes: 0, allowNetwork: 'evet' });
  check('politika: negatif süre reddedilir', bad.ok === false && bad.errors.some((e) => /maxMs/.test(e)), bad.errors.join('; '));
  check('politika: sıfır çıktı tavanı reddedilir', bad.errors.some((e) => /maxOutputBytes/.test(e)), bad.errors.join('; '));
  check('politika: metin allowNetwork reddedilir', bad.errors.some((e) => /allowNetwork/.test(e)), bad.errors.join('; '));

  const huge = SB.validatePolicy({ maxMs: 60 * 60 * 1000 });
  check('politika: aşırı süre reddedilir', huge.ok === false, huge.errors.join('; '));

  const badRoots = SB.validatePolicy({ writableRoots: 'src' });
  check('politika: metin writableRoots reddedilir', badRoots.ok === false, badRoots.errors.join('; '));
}

// ── 2. ortam süzgeci ───────────────────────────────────────────────────────

{
  const base = {
    PATH: '/usr/bin',
    SystemRoot: 'C:\\Windows',
    GITHUB_TOKEN: 'gizli',
    API_KEY: 'gizli',
    AWS_SECRET_ACCESS_KEY: 'gizli',
    DATABASE_URL: 'postgres://x',
    MY_VAR: 'görünür',
  };
  const { env, dropped } = SB.buildEnv(base, {});
  check('env: PATH geçer', env.PATH === '/usr/bin', env.PATH);
  check('env: SystemRoot geçer', env.SystemRoot === 'C:\\Windows', env.SystemRoot);
  check('env: GITHUB_TOKEN DÜŞER', env.GITHUB_TOKEN === undefined, env.GITHUB_TOKEN);
  check('env: API_KEY DÜŞER', env.API_KEY === undefined, env.API_KEY);
  check('env: AWS_SECRET DÜŞER', env.AWS_SECRET_ACCESS_KEY === undefined, env.AWS_SECRET_ACCESS_KEY);
  check('env: allowlist dışı DÜŞER', env.DATABASE_URL === undefined && env.MY_VAR === undefined, Object.keys(env).join(','));
  check('env: düşenler BİLDİRİLİR', dropped.includes('GITHUB_TOKEN') && dropped.includes('MY_VAR'), dropped.join(','));
}

{
  // Sır adı allowlist'e EKLENSE BİLE geçmez (çift kapı).
  const base = { PATH: '/x', SAFE_TOKEN: 'gizli' };
  const { env } = SB.buildEnv(base, { envAllow: ['PATH', 'SAFE_TOKEN'] });
  check('env: allowlist sırrı açmaz', env.SAFE_TOKEN === undefined, env.SAFE_TOKEN);
}

{
  check('sır: TOKEN yakalanır', SB.isSecretName('GITHUB_TOKEN') === true);
  check('sır: PASSWORD yakalanır', SB.isSecretName('DB_PASSWORD') === true);
  check('sır: _KEY soneki yakalanır', SB.isSecretName('SIGNING_KEY') === true);
  check('sır: PATH sır değil', SB.isSecretName('PATH') === false);
  check('sır: boş ad sır değil', SB.isSecretName('') === false);
}

// ── 3. yol hapsi ───────────────────────────────────────────────────────────

{
  const root = path.join(appDir, 'tools');
  const inside = SB.resolveWritable(root, 'a.txt', {});
  check('yazma: kök içi kabul', inside.ok === true, JSON.stringify(inside));

  const outside = SB.resolveWritable(root, '../package.json', {});
  check('yazma: `..` REDDEDİLİR', outside.ok === false, JSON.stringify(outside));
  check('yazma: ret nedeni', outside.ok === false && /dışında/.test(outside.reason), outside.reason);

  const absOut = SB.resolveWritable(root, path.resolve(appDir, 'package.json'), {});
  check('yazma: kök dışı mutlak REDDEDİLİR', absOut.ok === false, JSON.stringify(absOut));

  const sub = SB.resolveWritable(root, '.', { writableRoots: ['fixtures'] });
  check('yazma: allowlist daraltır', sub.ok === false, JSON.stringify(sub));

  const subOk = SB.resolveWritable(root, 'fixtures/x.txt', { writableRoots: ['fixtures'] });
  check('yazma: allowlist içi kabul', subOk.ok === true, JSON.stringify(subOk));

  check('yazma: boş yol reddedilir', SB.resolveWritable(root, '', {}).ok === false);
}

// ── 4. arkayüz dürüstlüğü ──────────────────────────────────────────────────

// Job katmanı ölçümü bloklar arasında paylaşılır (rapor + gerçek testler).
let jobDetect;
{
  const b = SB.detectBackend();
  check('arkayüz: platform yazılır', typeof b.platform === 'string' && b.platform.length > 0, b.platform);
  check('arkayüz: ağaç öldürme var', b.treeKill === true);
  check('arkayüz: env süzgeci var', b.envFilter === true);
  // Dürüstlük: rapor ÖLÇÜMLE aynı olmalı. Job katmanı varsa true, yoksa
  // false + neden — ikisi de kabul, ama SESSİZ yalan yok.
  jobDetect = winjob.detect();
  check('arkayüz: Job Object raporu ölçümle aynı', b.jobObject === (jobDetect.supported === true), JSON.stringify({ rapor: b.jobObject, olcum: jobDetect.supported }));
  check('arkayüz: Job Object yoksa NEDEN yazılır', b.jobObject === true || (typeof b.jobReason === 'string' && b.jobReason.length > 0), b.jobReason);
  check('arkayüz: bwrap YOK (dürüst)', b.bwrap === false, b.bwrap);
  check('arkayüz: not yazılır', typeof b.note === 'string' && b.note.length > 5, b.note);

  const d = SB.describe({ maxMs: 5000 });
  check('tanım: süre satırı', /5 sn/.test(d), d.split('\n')[0]);
  check('tanım: izolasyon satırı', /izolasyon/.test(d), d);
}

// ── 5. gerçek çalıştırma ───────────────────────────────────────────────────

const NODE = process.execPath;
const ROOT = appDir;

{
  const r = await SB.run({
    cmd: NODE,
    args: ['-e', 'process.stdout.write("MERHABA")'],
    root: ROOT,
  });
  check('çalıştır: çıkış kodu 0', r.code === 0, r.code);
  check('çalıştır: stdout yakalanır', r.stdout === 'MERHABA', JSON.stringify(r.stdout));
  check('çalıştır: hata yok', !r.error, r.error);
  check('çalıştır: timedOut false', r.timedOut === false);
  check('çalıştır: arkayüz raporlanır', r.backend && r.backend.treeKill === true);
}

{
  const r = await SB.run({
    cmd: NODE,
    args: ['-e', 'process.stderr.write("HATA"); process.exit(3)'],
    root: ROOT,
  });
  check('çalıştır: stderr yakalanır', r.stderr === 'HATA', JSON.stringify(r.stderr));
  check('çalıştır: çıkış kodu 3', r.code === 3, r.code);
}

{
  // Sır ortamdan çocuğa GEÇMEZ — çocuk kendi env'ini yazdırır.
  const r = await SB.run({
    cmd: NODE,
    args: ['-e', 'process.stdout.write(String(process.env.GITHUB_TOKEN))'],
    root: ROOT,
    env: { ...process.env, GITHUB_TOKEN: 'gizli-deger' },
  });
  check('çalıştır: sır çocuğa geçmez', r.stdout === 'undefined', JSON.stringify(r.stdout));
}

// ── 6. cwd hapsi ───────────────────────────────────────────────────────────

{
  const r = await SB.run({ cmd: NODE, args: ['-e', '0'], root: ROOT, cwd: '..' });
  check('cwd: kök dışı REDDEDİLİR', !!r.error && /cwd/.test(r.error), r.error);
}

{
  const r = await SB.run({ cmd: NODE, args: ['-e', 'process.stdout.write(process.cwd())'], root: ROOT, cwd: 'tools' });
  check('cwd: kök içi kabul', r.code === 0 && r.stdout.toLowerCase().endsWith('tools'), r.stdout);
}

// ── 7. süre tavanı ─────────────────────────────────────────────────────────

{
  const r = await SB.run({
    cmd: NODE,
    args: ['-e', 'setTimeout(() => {}, 60000)'],
    root: ROOT,
    policy: { maxMs: 500 },
  });
  check('süre: timedOut true', r.timedOut === true, r.timedOut);
  check('süre: killed true', r.killed === true, r.killed);
  check('süre: erken döndü', r.ms < 20000, r.ms);
}

// ── 8. çıktı tavanı ────────────────────────────────────────────────────────

{
  const r = await SB.run({
    cmd: NODE,
    args: ['-e', 'for (let i = 0; i < 5000; i++) process.stdout.write("0123456789")'],
    root: ROOT,
    policy: { maxOutputBytes: 512 },
  });
  check('çıktı: truncated true', r.truncated === true, r.truncated);
  check('çıktı: tavan aşılmaz', r.outBytes <= 512, r.outBytes);
  check('çıktı: killed true', r.killed === true, r.killed);
}

// ── 9. hata yolları ────────────────────────────────────────────────────────

{
  const r = await SB.run({ cmd: 'bu-komut-yok-xyz-123', root: ROOT });
  check('hata: olmayan komut → error', !!r.error, r.error);
  check('hata: çökme yok (nesne döndü)', typeof r === 'object' && r !== null);
}

{
  const r = await SB.run({ root: ROOT });
  check('hata: komut yok → error', !!r.error && /belirtilmedi/.test(r.error), r.error);
}

{
  const r = await SB.run({ cmd: NODE, args: ['-e', '0'], root: ROOT, policy: { maxMs: -1 } });
  check('hata: geçersiz politika → error', !!r.error && /politika/.test(r.error), r.error);
}

{
  const r = await SB.run({ cmd: NODE, args: ['-e', 'process.stdout.write("ok")'], root: ROOT, policy: { maxOutputBytes: 10 } });
  check('tavan: küçük ama yeterli çıktı kesilmez', r.stdout === 'ok' && r.truncated === false, JSON.stringify({ o: r.stdout, t: r.truncated }));
}

// ── 6. ağ politikası (allowNetwork:false → DENY) ────────────────────────────

{
  const CP = require(path.join(appDir, 'providers', 'cmd-parse.js'));
  const deny = CP.networkDecision('curl https://ornek.test/x', { allowNetwork: false });
  check('ağ: curl kapalıyken deny', deny.effect === 'deny' && deny.matched.includes('curl'), JSON.stringify(deny));
  const allow = CP.networkDecision('curl https://ornek.test/x', { allowNetwork: true });
  check('ağ: curl izinliyken allow', allow.effect === 'allow', JSON.stringify(allow));
  check('ağ: npm install deny', CP.networkDecision('npm install lodash', { allowNetwork: false }).effect === 'deny');
  check('ağ: npm test serbest', CP.networkDecision('npm test', { allowNetwork: false }).effect === 'allow');
  check('ağ: git status serbest', CP.networkDecision('git status', { allowNetwork: false }).effect === 'allow');
  check('ağ: git push deny', CP.networkDecision('git push origin main', { allowNetwork: false }).effect === 'deny');
  check('ağ: zincirdeki ağ komutu yakalanır', CP.networkDecision('echo x && wget http://a/b', { allowNetwork: false }).effect === 'deny');
  check('ağ: certutil -urlcache deny', CP.networkDecision('certutil -urlcache -f http://a/b c:\\\\x', { allowNetwork: false }).effect === 'deny');
  check('ağ: powershell iwr deny', CP.networkDecision('powershell -Command "iwr http://a"', { allowNetwork: false }).effect === 'deny');

  const blocked = await SB.run({ cmd: 'curl', args: ['https://ornek.test/x'], root: ROOT });
  check('ağ: sandbox.run ağ komutunu reddeder', blocked.denied === true && /ağ kapalı/.test(String(blocked.error)), JSON.stringify({ denied: blocked.denied, error: blocked.error }));
}

// ── 7. gerçek Job Object (yalnız Windows; kurulamazsa dürüstçe atlanır) ─────

if (winjob.IS_WIN && jobDetect.supported) {
  // (a) sandbox.run atamayı gerçekten yapıyor mu
  {
    const r = await SB.run({ cmd: 'cmd.exe', args: ['/d', '/s', '/c', 'ping -n 3 127.0.0.1 >nul'], root: ROOT, policy: { maxMs: 20000 } });
    check('job: sandbox.run Job Object atar', r.job && r.job.assigned === true, JSON.stringify(r.job));
  }

  // (b) bellek tavanı: 64 MB job içinde 8 MB'lık dilimlerle 640 MB isteyen
  //     süreç tahsis hatası almalı (çekirdek düzeyinde tavan).
  {
    const code = 'const a=[];let i=0;const t=setInterval(()=>{try{a.push(Buffer.alloc(8*1024*1024,1));}catch(e){console.log("TAHSIS_HATASI");process.exit(3);}if(++i>=80){clearInterval(t);console.log("BITSIN");}},120);';
    const r = await SB.run({ cmd: NODE, args: ['-e', code], root: ROOT, policy: { maxMs: 30000 }, jobLimits: { memoryMB: 64, maxProcs: 16 } });
    const capped = r.code === 3 || /TAHSIS_HATASI/.test(String(r.stdout)) || r.code !== 0;
    check('job: bellek tavanı aşılamıyor', capped && !/BITSIN/.test(String(r.stdout)), JSON.stringify({ code: r.code, out: String(r.stdout).slice(0, 80) }));
  }

  // (c) KILL_ON_JOB_CLOSE: `start /b` ile AYRILMIŞ torun, ebeveyn ölünce ölür.
  //     `taskkill /T` bu kopmuş ağacı bulamazdı.
  {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-sbx-'));
    const marker = path.join(tmp, 'torun.txt');
    const inner = `node -e "setTimeout(()=>{require('fs').writeFileSync(process.argv[1],'x')},2200)" "${marker}"`;
    const r = await SB.run({
      cmd: 'cmd.exe',
      args: ['/d', '/s', '/c', `cmd.exe /c start "" /b ${inner} & ping -n 2 127.0.0.1 >nul`],
      root: ROOT, policy: { maxMs: 20000 }, jobLimits: { memoryMB: 512, maxProcs: 32 },
    });
    await new Promise((res) => setTimeout(res, 4000));
    const wrote = fs.existsSync(marker);
    check('job: ayrılmış torun ebeveynle birlikte ölür', wrote === false, JSON.stringify({ exists: wrote, job: r.job }));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
} else {
  check('job: atlanmadı — katman yoksa neden raporlanır', typeof jobDetect.reason === 'string' && jobDetect.reason.length > 0, jobDetect.reason);
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== sandbox-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
