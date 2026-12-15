#!/usr/bin/env node
// Koşu sonu kanıt denetimi (critic) testleri (ağsız, Electron'suz).
//
// KAPSAM (B17):
//   · iddia algılama: değişiklik / doğrulama / olumsuzlama
//   · kanıt toplama: yalnız BAŞARILI yazan ve kabuk çağrıları
//   · dört bulgu: kanıtsız değişiklik, kanıtsız doğrulama, sessiz değişiklik,
//     hedefi okunamayan yazma
//   · karar merdiveni (fail > warn > info > ok) ve footer metni
//
// NEGATİF TEST: hiç yazma yokken "düzelttim" yazan özet 'fail' vermezse düşer;
// başarısız (err) çağrı kanıt sayılırsa düşer.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const CR = require(path.join(appDir, 'providers', 'critic.js'));
// B02: test kanıtı artık yapılandırılmış kayıttan gelir; temiz koşu örneği
// gerçek sınıflandırıcıyla üretilir (elle yazılmış sahte kanıt yok).
const TR = require(path.join(appDir, 'providers', 'test-result.js'));
const passRun = TR.classify({ command: 'npm test', exitCode: 0, stdout: 'Tests: 3 passed, 3 total' });

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const call = (name, status, args) => ({ name, status, args });

// ── 1. iddia algılama ───────────────────────────────────────────────────────

{
  const c1 = CR.detectClaims('providers/agent.js dosyasını düzelttim ve ekledim.');
  check('iddia: değişiklik yakalanır', c1.change === true);

  const c2 = CR.detectClaims('Yalnız okudum, hiçbir şey değiştirmedim.');
  check('iddia: olumsuzlama iddiayı susturur', c2.change === false, c2.change);
  check('iddia: olumsuzlama işaretlenir', c2.negated === true);

  const c3 = CR.detectClaims('Tüm testler geçti, doğrulandı.');
  check('iddia: doğrulama yakalanır', c3.test === true);

  const c4 = CR.detectClaims('Bir şey yapmadım, gerekmedi.');
  check('iddia: "gerekmedi" iddia sayılmaz', c4.change === false && c4.test === false);

  const c5 = CR.detectClaims('implemented the parser and tests passed');
  check('iddia: İngilizce kalıplar da çalışır', c5.change === true && c5.test === true);

  const c6 = CR.detectClaims('');
  check('iddia: boş özet iddiasız', c6.change === false && c6.test === false);

  // "düzenlemedim" bir DEĞİŞİKLİK iddiası değildir (olumsuz fiil zaten
  // CHANGE kalıplarına uymaz) ama "testler geçti" gerçek bir DOĞRULAMA
  // iddiasıdır: global olumsuzlama yalnız "hiçbir şey yapılmadı" cümlesini
  // susturur, ayrı bir olumlu iddiayı değil.
  const c7 = CR.detectClaims('Dosyayı düzenlemedim ama testler geçti.');
  check('iddia: olumsuz fiil değişiklik sayılmaz', c7.change === false, c7.change);
  check('iddia: ayrı doğrulama iddiası korunur', c7.test === true, c7.test);

  const c8 = CR.detectClaims('Hiçbir şey yapmadım; hiçbir dosya değişmedi.');
  check('iddia: global olumsuzlama hepsini susturur', c8.change === false && c8.test === false);
}

// ── 2. kanıt toplama ────────────────────────────────────────────────────────

{
  const ev = CR.collectEvidence([
    call('edit_file', 'ok', { path: 'src/a.js' }),
    call('write_file', 'err', { path: 'src/b.js' }),
    call('patch', 'running', { patch_text: 'x' }),
    call('bash', 'ok', { command: 'node tools/x.mjs' }),
    call('bash', 'err', { command: 'false' }),
    call('read_file', 'ok', { path: 'src/a.js' }),
    call('grep', 'done', { pattern: 'x' }),
  ]);
  check('kanıt: başarılı yazma sayılır', ev.writes.length === 1, ev.writes.length);
  check('kanıt: hedef yol çıkarılır', ev.writes[0].path === 'src/a.js', ev.writes[0].path);
  check('kanıt: hatalı yazma sayılmaz', !ev.writes.some((w) => w.path === 'src/b.js'));
  check('kanıt: süren çağrı sayılmaz', ev.writes.length === 1);
  check('kanıt: başarılı kabuk sayılır', ev.shells.length === 1, ev.shells.length);
  check('kanıt: okuma sayılır', ev.reads === 1, ev.reads);
  check('kanıt: toplam çağrı', ev.calls === 7, ev.calls);
  check('kanıt: boş girdi güvenli', CR.collectEvidence(null).calls === 0);

  // JSON metni argüman (kayıtlı mesajlarda böyle gelir).
  const fromJson = CR.extractPath('{"path":"a\\\\b.js"}');
  check('kanıt: JSON argümandan yol', fromJson === 'a/b.js', fromJson);
  check('kanıt: bozuk JSON boş yol', CR.extractPath('{bozuk') === '');
  check('kanıt: nesne olmayan boş yol', CR.extractPath(42) === '');
}

// ── 3. bulgular ─────────────────────────────────────────────────────────────

{
  // a) Kanıtsız değişiklik iddiası.
  const a = CR.audit({ summary: 'Dosyayı düzelttim.', toolCalls: [call('read_file', 'ok', { path: 'a.js' })] });
  check('bulgu: kanıtsız iddia fail', a.verdict === 'fail', a.verdict);
  check('bulgu: kod unsupported-change', a.issues.some((i) => i.code === 'unsupported-change'));
  check('bulgu: gerekçe kanıtı anar', /Kanıt yok/.test(a.issues[0].message));

  // b) Kanıtsız doğrulama iddiası (kabuk hiç koşmadı).
  const b = CR.audit({ summary: 'Testler geçti.', toolCalls: [call('edit_file', 'ok', { path: 'a.js' })] });
  check('bulgu: kanıtsız doğrulama fail', b.verdict === 'fail', b.verdict);
  check('bulgu: kod unsupported-test', b.issues.some((i) => i.code === 'unsupported-test'));

  // c) Sessiz değişiklik: dosya değişti, özet adlandırmıyor.
  const c = CR.audit({ summary: 'İş tamam.', toolCalls: [call('edit_file', 'ok', { path: 'src/a.js' })] });
  check('bulgu: sessiz değişiklik warn', c.verdict === 'warn', c.verdict);
  check('bulgu: kod silent-change', c.issues.some((i) => i.code === 'silent-change'));
  check('bulgu: dosya adı bulguda', /a\.js/.test(c.issues[0].message), c.issues[0].message);

  // d) Temiz koşu: iddia + kanıt + dosya adı. Test kanıtı `testResult`
  //    kaydıdır; başarılı kabuk tek başına yetmez (B02).
  const d = CR.audit({
    summary: 'src/a.js düzelttim ve testler geçti.',
    toolCalls: [
      call('edit_file', 'ok', { path: 'src/a.js' }),
      { ...call('bash', 'ok', { command: 'npm test' }), testResult: passRun },
    ],
  });
  check('bulgu: temiz koşu ok', d.verdict === 'ok', JSON.stringify(d.issues));
  check('bulgu: temiz koşuda footer boş', CR.footer(d) === '');

  // e) Hedefi okunamayan yazma → info (karar değişmez).
  const e = CR.audit({ summary: 'a.js değişti.', toolCalls: [call('patch', 'ok', { patch_text: 'x' })] });
  check('bulgu: hedefsiz yazma info', e.issues.some((i) => i.code === 'unattributed-write' && i.severity === 'info'));
  check('bulgu: info kararı warn yapmaz', e.verdict === 'ok' || e.issues.every((i) => i.severity !== 'fail'), e.verdict);

  // f) Hiçbir şey yok: boş koşu temiz sayılır (yanlış suçlama yok).
  const f = CR.audit({ summary: '', toolCalls: [] });
  check('bulgu: boş koşu ok', f.verdict === 'ok', f.verdict);
  check('bulgu: boş koşu sayımları sıfır', f.counts.writes === 0 && f.counts.shells === 0);
}

// ── 4. footer + etiket ─────────────────────────────────────────────────────

{
  const bad = CR.audit({ summary: 'Düzelttim, testler geçti.', toolCalls: [] });
  const foot = CR.footer(bad);
  check('footer: blok üretilir', foot.startsWith('\n\n---\nKoşu denetimi (kanıt):'));
  check('footer: iki bulgu listelenir', (foot.match(/\n[✗!·]/g) || []).length === 2, foot);

  check('etiket: fail Türkçe', CR.verdictLabel('fail') === 'kanıtsız iddia');
  check('etiket: ok Türkçe', CR.verdictLabel('ok') === 'kanıtlı');
  check('etiket: bilinmeyen ok sayılır', CR.verdictLabel('zzz') === 'kanıtlı');
  check('footer: boş sonuç güvenli', CR.footer(null) === '');
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== critic-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
