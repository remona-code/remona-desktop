#!/usr/bin/env node
// Biçimlendirici denetimi (opencode `core/formatter.ts` +
// `formatter/builtins.ts` eşi; ağsız, Electron'suz).
//
// Doğrulanan sözleşmeler:
//   · uzantı eşleşen biçimlendiriciler SIRAYLA denenir
//   · ilk `exitCode === 0` dönen KAZANIR ve döngü BİTER
//   · kanıtı olmayan biçimlendirici (binary yok / config yok / bağımlılık
//     yok) DEVRE DISIDIR ve dosyaya dokunulmaz
//   · biçimlendirici ÇIKIŞ KODU ≠ 0 dönerse sonrakine geçilir, kod bozulmaz
//   · $FILE ikamesi dosya yoluna yapılır, komut kabuk üzerinden DEĞİL
//     (argüman enjeksiyonu yok)
//
// Kullanım: node tools/formatter-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const F = require(path.join(appDir, 'providers', 'formatter.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);

const IS_WIN = process.platform === 'win32';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-fmt-'));

// Sahte biçimlendirici betiği: `$FILE` formatFile tarafından dosya yoluyla
// değiştirilir ve komut ARGÜMAN OLARAK çalıştırılır (kabuk üzerinden değil —
// komut enjeksiyonu yoktur). Modül kapsamında: birden çok senaryoda kullanılır.
const fakeScript = (code) => 'const fs=require("fs");' + code + ';process.exit(0)';

const w = (rel, body) => {
  const p = path.join(TMP, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body, 'utf8');
  return p;
};
const r = (rel) => fs.readFileSync(path.join(TMP, rel), 'utf8');

// ── 1) katalog: uzantı eşleşmesi ──────────────────────────────────────────
{
  const names = (file) => F.formattersFor(file).map((f) => f.name);
  eq('eslesme: .ts → biome,prettier,oxfmt', names('a.ts'), ['biome', 'prettier', 'oxfmt']);
  check('eslesme: .tsx → JS ailesi', names('a.tsx').includes('prettier'), names('a.tsx').join(','));
  eq('eslesme: .py → ruff,uv', names('a.py'), ['ruff', 'uv']);
  eq('eslesme: .go → gofmt', names('a.go'), ['gofmt']);
  eq('eslesme: .rs → rustfmt', names('a.rs'), ['rustfmt']);
  eq('eslesme: buyuk harf uzantı', names('a.GO').length, 1);
  check('eslesme: bilinmeyen uzantı boş', names('a.xyz').length === 0, names('a.xyz').join(','));
  check('eslesme: uzantısız dosya boş', names('Makefile').length === 0);
  check('eslesme: .clang-format yapılandırma dosyası DEĞİL (esleşmez)', names('.clang-format').length === 0);
  check('katalog: 20+ biçimlendirici tanımlı', F.BUILTINS.length >= 20, String(F.BUILTINS.length));
  check('katalog: adlar benzersiz', new Set(F.BUILTINS.map((f) => f.name)).size === F.BUILTINS.length);
  check('katalog: her biçimlendiricinin uzantısı var', F.BUILTINS.every((f) => Array.isArray(f.extensions) && f.extensions.length));
  check('katalog: her biçimlendirici kanıt üretir', F.BUILTINS.every((f) => typeof f.resolve === 'function'));
}

// ── 2) kanıt mantığı: config yoksa devre disi ────────────────────────────
{
  const byName = (n) => F.BUILTINS.find((f) => f.name === n);
  // .zig için `zig` binary'si muhtemelen yok → kanıt eksik → false
  const zigBin = F.which('zig', TMP);
  const zigCmd = byName('zig').resolve(TMP);
  check('kanıt: binary yoksa komut cozulmez', !!zigBin || zigCmd === false, `bin=${zigBin} cmd=${JSON.stringify(zigCmd)}`);
  // clang-format: config dosyası YOK → false (binary olsa bile)
  check('kanıt: yapılandırma dosyası yoksa clang-format devre disi',
    byName('clang-format').resolve(TMP) === false, JSON.stringify(byName('clang-format').resolve(TMP)));
  w('.clang-format', 'BasedOnStyle: LLVM\n');
  F.clearCache();
  const ccBin = F.which('clang-format', TMP);
  const ccCmd = byName('clang-format').resolve(TMP);
  check('kanıt: config dosyası + binary → komut',
    !!ccBin ? ccCmd === ['-i', '$FILE'] : ccCmd === false, `bin=${ccBin} cmd=${JSON.stringify(ccCmd)}`);
  // prettier: package.json'da bagimlilik YOK → false
  w('package.json', JSON.stringify({ name: 'x', version: '1.0.0' }));
  F.clearCache();
  check('kanıt: prettier bagimliligi yoksa devre disi',
    byName('prettier').resolve(TMP) === false, JSON.stringify(byName('prettier').resolve(TMP)));
  // package.json'da bagimlilik VARSA + yerel binary varsa → [binary, ...args]
  w('package.json', JSON.stringify({ name: 'x', devDependencies: { prettier: '^3.0.0', oxfmt: '^1.0.0' } }));
  const bin = path.join(TMP, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, IS_WIN ? 'prettier.CMD' : 'prettier'), '@echo off\n', 'utf8');
  fs.writeFileSync(path.join(bin, IS_WIN ? 'oxfmt.CMD' : 'oxfmt'), '@echo off\n', 'utf8');
  F.clearCache();
  // Dönüş sözleşmesi (opencode `enabled: string[]|false`): 0. eleman BİNEDİR.
  const pCmd = byName('prettier').resolve(TMP);
  check('kanıt: bagimlilik + yerel binary → komut',
    Array.isArray(pCmd) && pCmd.length === 3 && pCmd[1] === '--write' && pCmd[2] === '$FILE'
      && pCmd[0].toLowerCase().includes('prettier'), JSON.stringify(pCmd));
  const oCmd = byName('oxfmt').resolve(TMP);
  eq('kanıt: oxfmt aynı kuralı kullanır', Array.isArray(oCmd) ? oCmd.slice(1) : oCmd, ['$FILE']);
  // Aynı bagimlilik AMA binary yoksa → false
  fs.rmSync(path.join(bin, IS_WIN ? 'prettier.CMD' : 'prettier'), { force: true });
  F.clearCache();
  check('kanıt: bagimlilik var ama binary yok → devre disi',
    byName('prettier').resolve(TMP) === false, JSON.stringify(byName('prettier').resolve(TMP)));
}

// opencode ile uyum: çözülen dizinin 0. elemanı çalıştırılacak BİNEDİR
{
  const byName = (n) => F.BUILTINS.find((f) => f.name === n);
  const gofmt = byName('gofmt').resolve(TMP);
  if (gofmt === false) {
    check('sözleşme: binary yokken false', true);
  } else {
    eq('sözleşme: gofmt args', gofmt.slice(1), ['-w', '$FILE']);
    check('sözleşme: gofmt 0. eleman binary', /gofmt(\.exe)?$/i.test(gofmt[0]), gofmt[0]);
  }
  check('sözleşme: her biçimlendiricinin binary alanı var',
    F.BUILTINS.every((f) => typeof f.binary === 'string' && f.binary.length > 0),
    F.BUILTINS.filter((f) => !f.binary).map((f) => f.name).join(','));
}

// ── 3) which / findUp ─────────────────────────────────────────────────────
{
  check('which: node bulunur', !!F.which('node', TMP));
  eq('which: olmayan binary bos', F.which('boyle-binary-yok-98765', TMP), '');
  eq('which: null guvenli', F.which(null, TMP), '');
  eq('which: bos ad guvenli', F.which('   ', TMP), '');
  w('a/b/c/package.json', '{"name":"ic"}');
  w('a/b/c/kirpik.json', '{bozuk json');
  const found = F.findUp('package.json', path.join(TMP, 'a', 'b', 'c'));
  const rel = found.map((p) => path.relative(TMP, p));
  check('findUp: yukarı doğru bulur', rel.includes(path.join('a', 'b', 'c', 'package.json')), JSON.stringify(rel));
  check('findUp: kok seviyesini de bulur', rel.includes('package.json'), JSON.stringify(rel));
  check('findUp: olmayan dosya bos dizi', F.findUp('boyle-dosya-yok-98765.json', TMP).length === 0);
  check('findUp: siralama EN YAKINDAN uzağa',
    found.indexOf(path.join(TMP, 'a', 'b', 'c', 'package.json')) < found.indexOf(path.join(TMP, 'package.json')),
    JSON.stringify(rel));
}

// ── 4) readJson / bagimlilik yardımcıları ─────────────────────────────────
{
  eq('readJson: gecerli', F.readJson(path.join(TMP, 'package.json')).name, 'x');
  eq('readJson: bozuk → null', F.readJson(path.join(TMP, 'a', 'b', 'c', 'kirpik.json')), null);
  eq('readJson: yok → null', F.readJson(path.join(TMP, 'yok.json')), null);
  check('hasDependency: dependencies', F.hasDependency({ dependencies: { a: '1' } }, 'a') === true);
  check('hasDependency: devDependencies', F.hasDependency({ devDependencies: { b: '1' } }, 'b') === true);
  check('hasDependency: peerDependencies', F.hasDependency({ peerDependencies: { c: '1' } }, 'c') === true);
  check('hasDependency: yok', F.hasDependency({ dependencies: { a: '1' } }, 'z') === false);
  check('hasDependency: null guvenli', F.hasDependency(null, 'a') === false);
  check('hasRecordKey: require-dev', F.hasRecordKey({ 'require-dev': { 'laravel/pint': '^1' } }, 'require-dev', 'laravel/pint') === true);
  check('hasRecordKey: yanlış bölüm', F.hasRecordKey({ require: {} }, 'require-dev', 'laravel/pint') === false);
}

// ── 5) formatFile: kanıtsız dosyaya dokunulmaz ────────────────────────────
{
  const f = w('dokunma.py', 'x   =   1\n');
  const r1 = F.formatFile(TMP, f);
  check('calistirma: kanıtsız dosya değişmez', r1.ok === false, JSON.stringify(r1));
  eq('calistirma: icerik aynı', r('dokunma.py'), 'x   =   1\n');
  const unknown = w('dokunma.xyz', 'abc\n');
  eq('calistirma: bilinmeyen uzantı', F.formatFile(TMP, unknown).reason, 'biçimlendirici yok');
  eq('calistirma: yok dosya', F.formatFile(TMP, path.join(TMP, 'yok.py')).reason, 'dosya yok');
  eq('calistirma: dizin', F.formatFile(TMP, path.join(TMP, 'a')).reason, 'dosya değil');
}

// ── 6) formatFile: SAHTE biçimlendirici (uçtan uca, gerçek süreç) ─────────
{
  const saved = F.BUILTINS.splice(0, F.BUILTINS.length);
  const mk = (name, code, exts) => ({
    name, extensions: exts,
    resolve: () => [process.execPath, '-e', fakeScript(code), '$FILE'],
  });
  F.BUILTINS.push(
    // 1) hata veren (exit 1) → atlanır
    mk('bozuk', 'process.exit(1)', ['.fmt1']),
    // 2) icerigi GERÇEKTEN degistiren basarili bicimlendirici → kazanır
    mk('duzeltici', 'fs.writeFileSync(process.argv[1],"BICIMLENDI\\n")', ['.fmt1']),
    // 3) sonraki ASLA ÇALIŞMAMALI (kaydedilirse kazanan degismis olur)
    mk('sonraki', 'fs.writeFileSync(process.argv[1],"YANLIŞ\\n")', ['.fmt1']),
  );
  F.clearCache();

  const f = w('kod.fmt1', 'ham   icerik\n');
  const r1 = F.formatFile(TMP, f);
  check('uçtan uca: ilk başarılı kazandı', r1.ok === true && r1.formatter === 'duzeltici', JSON.stringify({ ok: r1.ok, f: r1.formatter }));
  eq('uçtan uca: içerik biçimlendi', r('kod.fmt1'), 'BICIMLENDI\n');
  check('uçtan uca: değişiklik bildirildi', r1.changed === true, String(r1.changed));
  check('uçtan uca: sonraki biçimlendirici çalışmadı', r('kod.fmt1') !== 'YANLIŞ\n');

  // Degisiklik yoksa `changed:false` ama yine basarili
  const f2 = w('kod2.fmt1', 'BICIMLENDI\n');
  const r2 = F.formatFile(TMP, f2);
  check('uçtan uca: zaten biçimli → changed:false', r2.ok === true && r2.changed === false, JSON.stringify({ ok: r2.ok, c: r2.changed }));

  // HEPSİ başarısız → kod bozulmaz
  F.BUILTINS.splice(0, F.BUILTINS.length);
  F.BUILTINS.push({ name: 'hep-basariz', extensions: ['.fmt2'], resolve: () => [process.execPath, '-e', 'process.exit(3)', '$FILE'] });
  F.clearCache();
  const f3 = w('kod3.fmt2', 'KIRILMAZ\n');
  const r3 = F.formatFile(TMP, f3);
  check('uçtan uca: hepsi başarısız → ok:false', r3.ok === false, JSON.stringify(r3));
  eq('uçtan uca: içerik BOZULMADI', r('kod3.fmt2'), 'KIRILMAZ\n');

  // $FILE ikamesi + kabuk enjeksiyonu güvenliği: boşluklu/semikolonlu yol
  F.BUILTINS.splice(0, F.BUILTINS.length);
  F.BUILTINS.push({
    name: 'arguman',
    extensions: ['.fmt3'],
    resolve: () => [process.execPath, '-e', fakeScript('fs.writeFileSync(process.argv[1],"ARG\\n")'), '$FILE'],
  });
  F.clearCache();
  const weird = w('bos ad; rm -rf x.fmt3', 'X\n');
  const r4 = F.formatFile(TMP, weird);
  check('güvenlik: boşluklu/semikolonlu yol ARGÜMAN olarak gitti (kabuk yok)',
    r4.ok === true && fs.readFileSync(weird, 'utf8') === 'ARG\n', JSON.stringify({ ok: r4.ok, reason: r4.reason }));

  F.BUILTINS.splice(0, F.BUILTINS.length, ...saved);
  F.clearCache();
}

// ── 7) formatMany ─────────────────────────────────────────────────────────
{
  const saved = F.BUILTINS.splice(0, F.BUILTINS.length);
  F.BUILTINS.push({
    name: 'toplu', extensions: ['.fmt4'],
    resolve: () => [process.execPath, '-e', fakeScript('fs.writeFileSync(process.argv[1],"TOPLU\\n")'), '$FILE'],
  });
  F.clearCache();
  const a = w('a.fmt4', 'a\n');
  const b = w('b.fmt4', 'b\n');
  const c = w('c.unknown', 'c\n');
  const res = F.formatMany(TMP, [a, b, c, path.join(TMP, 'yok.fmt4')]);
  eq('toplu: ikisi biçimlendi', res.formatted.length, 2);
  eq('toplu: atlanan sayısı', res.skipped.length, 2);
  eq('toplu: içerikler', r('a.fmt4') + r('b.fmt4'), 'TOPLU\nTOPLU\n');
  check('toplu: biçimlendirilen dosya yolu doner', res.formatted.every((f) => !!f.file), JSON.stringify(res.formatted.map((f) => f.file)));
  const empty = F.formatMany(TMP, []);
  check('toplu: boş dizi güvenli', empty.formatted.length === 0 && empty.skipped.length === 0);
  check('toplu: tanımsız girdi güvenli', F.formatMany(TMP, null).formatted.length === 0);
  F.BUILTINS.splice(0, F.BUILTINS.length, ...saved);
  F.clearCache();
}

// ── 8) önbellek ───────────────────────────────────────────────────────────
{
  F.clearCache();
  w('paket.json', JSON.stringify({ devDependencies: { prettier: '^3.0.0' } }));
  const bin = path.join(TMP, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, IS_WIN ? 'prettier.CMD' : 'prettier'), '@echo off\n', 'utf8');
  const pf = F.BUILTINS.find((f) => f.name === 'prettier');
  const pc = pf.resolve(TMP);
  check('önbellek: çözüm doğru', Array.isArray(pc) && pc[1] === '--write' && pc[2] === '$FILE', JSON.stringify(pc));
  F.clearCache();
  const pc2 = pf.resolve(TMP);
  check('önbellek: temizleme sonrası aynı sonuç', JSON.stringify(pc2) === JSON.stringify(pc), JSON.stringify(pc2));
}

// ── 9) Windows .cmd shim: kabuk YOK, gerçek betiğe çözülür ───────────────
// Node, Windows'ta `spawnSync('x.CMD', …)` çağrısını EINVAL ile reddeder;
// tek yol `shell: true` olurdu, o da argümanları kaçırmaz (Node DEP0190) ve
// dosya adındaki `&`/`|`/`;` komut enjeksiyonuna dönüşür. Bu bölüm, npm
// shim'inin ARKASINDAKİ betiğe çözülüp doğrudan `node` ile çalıştırıldığını
// ve hiçbir kabuk devreye girmediğini kanıtlar.
{
  const npmLike = path.join(TMP, 'npmtest');
  const bin = path.join(npmLike, 'node_modules', '.bin');
  const pkgBin = path.join(npmLike, 'node_modules', 'bicimlendirici', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(pkgBin, { recursive: true });
  // `node <betik> <arg1> <arg2>` → dosya yolu SON argümandır (biçimlendirici
  // `--write $FILE` sırasıyla çağrılır).
  fs.writeFileSync(path.join(pkgBin, 'bicimlendirici.js'),
    'const fs=require("fs");fs.writeFileSync(process.argv[process.argv.length-1],"SHIM_OK");', 'utf8');
  const shim = path.join(bin, 'bicimlendirici.CMD');
  fs.writeFileSync(shim, [
    '@ECHO off',
    'SETLOCAL',
    'CALL :find_dp0',
    'IF EXIST "%dp0%\\node.exe" (SET "_prog=%dp0%\\node.exe") ELSE (SET "_prog=node")',
    '"%_prog%"  "%dp0%\\..\\bicimlendirici\\bin\\bicimlendirici.js" %*',
    'ENDLOCAL',
  ].join('\r\n'), 'utf8');

  check('shim: gerçek betik çözüldü', !!F.resolveCmdShim(shim), F.resolveCmdShim(shim));
  check('shim: çözülen yol gerçekten var', fs.existsSync(F.resolveCmdShim(shim) || ''));
  eq('shim: çözümlenemeyen dosya boş', F.resolveCmdShim(path.join(bin, 'yok.CMD')), '');

  const t1 = w('shim1.txt', 'x');
  const r1 = F.spawnFormat(shim, [t1], { cwd: npmLike, timeout: 10000 });
  eq('shim: doğrudan çalıştı (kabuk yok)', fs.readFileSync(t1, 'utf8'), 'SHIM_OK');
  check('shim: çıkış kodu 0', r1.status === 0, String(r1.status));

  // Enjeksiyon denemesi: yol boşluk ve kabuk metakarakteri içeriyor.
  const tricky = path.join(npmLike, 'a b; & echo SIZDIRILDI & .txt');
  fs.writeFileSync(tricky, 'x', 'utf8');
  const r2 = F.spawnFormat(shim, [tricky], { cwd: npmLike, timeout: 10000 });
  eq('shim: zor yol ARGÜMAN olarak gitti', fs.readFileSync(tricky, 'utf8'), 'SHIM_OK');
  check('shim: kabuk komutu ÇALIŞMADI', !fs.existsSync(path.join(npmLike, 'SIZDIRILDI')));

  // Çözümlenemeyen shim: kabuka DÜŞMEZ, hata döner (güvenli taraf).
  const kotu = path.join(bin, 'kotu.CMD');
  fs.writeFileSync(kotu, '@echo off\r\necho merhaba\r\n', 'utf8');
  const r3 = F.spawnFormat(kotu, [], { cwd: npmLike, timeout: 10000 });
  check('shim: çözümlenemeyen shim hata döner (kabuk kullanılmaz)',
    !!r3.error || r3.status !== 0, JSON.stringify({ status: r3.status, err: r3.error && r3.error.code }));

  // Uçtan uca: npm benzeri kurulum, formatter kanıtı, gerçek biçimlendirme
  const saved = F.BUILTINS.splice(0, F.BUILTINS.length);
  fs.writeFileSync(path.join(npmLike, 'package.json'),
    JSON.stringify({ name: 'npmtest', devDependencies: { bicimlendirici: '^1.0.0' } }));
  F.BUILTINS.push({
    name: 'npm-prettier',
    binary: 'bicimlendirici',
    extensions: ['.fmt7'],
    // prettier kanıt kuralı: package.json'da bağımlılık + node_modules/.bin
    resolve: (root) => {
      const has = F.findUp('package.json', root).some((f) => F.hasDependency(F.readJson(f), 'bicimlendirici'));
      const b = F.which('bicimlendirici', root);
      return has && b ? [b, '--write', '$FILE'] : false;
    },
  });
  F.clearCache();
  const f7 = w('npmtest/kod.fmt7', 'ham\n');
  const r7 = F.formatFile(npmLike, f7);
  check('shim: uçtan uca npm benzeri biçimlendirici çalıştı',
    r7.ok === true && r7.formatter === 'npm-prettier', JSON.stringify({ ok: r7.ok, f: r7.formatter }));
  eq('shim: uçtan uca içerik biçimlendi', fs.readFileSync(f7, 'utf8'), 'SHIM_OK');

  F.BUILTINS.splice(0, F.BUILTINS.length, ...saved);
  F.clearCache();
}

// ── 10) ajan uçtan uca: write_file / edit_file / patch biçimlendirir ──────
{
  const A = require(path.join(appDir, 'providers', 'agent.js'));
  const http = require('node:http');
  const saved = F.BUILTINS.splice(0, F.BUILTINS.length);
  // Gerçek bir biçimlendirici gibi davran: girdiyi al, "BIÇIMLI:" önekiyle
  // geri yaz, sıfırla çık.
  const real = (name, exts) => ({
    name, extensions: exts,
    resolve: () => [process.execPath, '-e',
      'const fs=require("fs");const f=process.argv[1];const s=fs.readFileSync(f,"utf8");'
      + 'fs.writeFileSync(f, s.startsWith("BIÇIMLI:")?s:s.replace(/\\s+/g," ").trim()+"\\n");process.exit(0)',
      '$FILE'],
  });
  F.BUILTINS.push(real('kontrol', ['.fmt5', '.js']));
  F.clearCache();

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-fmt-agent-'));
  const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
  const textFrame = (c) => ({ choices: [{ index: 0, delta: { content: c } }] });
  const runAgent = async (script) => {
    const requests = [];
    let n = 0;
    const srv = http.createServer((q, res) => {
      let body = '';
      q.on('data', (d) => { body += d; });
      q.on('end', () => {
        try { requests.push(JSON.parse(body)); } catch { /* boş */ }
        const f = script[Math.min(n, script.length - 1)]; n++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify(f) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: f.choices[0].delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    const summary = await A.runLocalAgent({
      provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'm', ctx: 128000 }] },
      request: { model: 'm', task: 'biçimlendir', workspace: ws, mode: 'full', run_id: 'f' },
      signal: null, emit: () => {}, log: () => {},
    });
    await new Promise((r) => srv.close(r));
    return { summary, requests };
  };
  const toolOut = (reqs) => reqs.slice(1).flatMap((q) => (q.messages || []).filter((m) => m.role === 'tool').map((m) => String(m.content || ''))).join('\n');

  // write_file
  const w1 = await runAgent([
    toolFrame('t1', 'write_file', { path: 'bir.fmt5', content: 'çok    boşluklu    içerik' }),
    textFrame('bitti'),
  ]);
  eq('ajan write: içerik biçimlendirildi', fs.readFileSync(path.join(ws, 'bir.fmt5'), 'utf8'), 'çok boşluklu içerik\n');
  check('ajan write: modele biçimlendirildi bildirildi', /biçimlendirildi/.test(toolOut(w1.requests)), toolOut(w1.requests).slice(0, 200));
  check('ajan write: koşu bitti', w1.summary.reason === 'finished', JSON.stringify(w1.summary));

  // edit_file (dosya hazır, biçimlendirilmemiş)
  fs.writeFileSync(path.join(ws, 'iki.fmt5'), 'bir     iki     üç', 'utf8');
  const w2 = await runAgent([
    toolFrame('t2', 'edit_file', { path: 'iki.fmt5', old_string: 'üç', new_string: 'dört' }),
    textFrame('bitti'),
  ]);
  eq('ajan edit: içerik biçimlendirildi', fs.readFileSync(path.join(ws, 'iki.fmt5'), 'utf8'), 'bir iki dört\n');
  check('ajan edit: koşu bitti', w2.summary.reason === 'finished', JSON.stringify(w2.summary));

  // patch (çok dosyalı)
  fs.writeFileSync(path.join(ws, 'uc.fmt5'), 'bir     iki', 'utf8');
  fs.writeFileSync(path.join(ws, 'dort.fmt5'), 'üç     dört', 'utf8');
  const w3 = await runAgent([
    toolFrame('t3', 'patch', { patch_text: '*** Begin Patch\n*** Update File: uc.fmt5\n-bir     iki\n+bir  iki\n*** Update File: dort.fmt5\n-üç     dört\n+üç  dört\n*** End Patch' }),
    textFrame('bitti'),
  ]);
  eq('ajan patch: ilk dosya', fs.readFileSync(path.join(ws, 'uc.fmt5'), 'utf8'), 'bir iki\n');
  eq('ajan patch: ikinci dosya', fs.readFileSync(path.join(ws, 'dort.fmt5'), 'utf8'), 'üç dört\n');
  check('ajan patch: iki dosya da biçimlendi', /Biçimlendirme:/.test(toolOut(w3.requests)), toolOut(w3.requests).slice(0, 300));
  check('ajan patch: koşu bitti', w3.summary.reason === 'finished', JSON.stringify(w3.summary));

  // Biçimlendiricisi olmayan uzantı: dosya yazılır, DOKUNULMAZ
  const w4 = await runAgent([
    toolFrame('t4', 'write_file', { path: 'bes.xyz', content: 'ham    halde' }),
    textFrame('bitti'),
  ]);
  eq('ajan: biçimlendiricisiz uzantı dokunulmaz', fs.readFileSync(path.join(ws, 'bes.xyz'), 'utf8'), 'ham    halde');
  check('ajan: biçimlendiricisiz uzantıda uyarı YOK', !/biçimlendirildi/.test(toolOut(w4.requests)), toolOut(w4.requests).slice(0, 200));

  // Tüm biçimlendiriciler başarısız: yazma YİNE de gerçekleşir
  F.BUILTINS.splice(0, F.BUILTINS.length);
  F.BUILTINS.push({ name: 'kirik', extensions: ['.fmt6'], resolve: () => [process.execPath, '-e', 'process.exit(9)', '$FILE'] });
  F.clearCache();
  const w5 = await runAgent([
    toolFrame('t5', 'write_file', { path: 'alti.fmt6', content: 'icerik burada' }),
    textFrame('bitti'),
  ]);
  eq('ajan: biçimlendirici çökerse dosya yine yazıldı', fs.readFileSync(path.join(ws, 'alti.fmt6'), 'utf8'), 'icerik burada');
  check('ajan: biçimlendirici çökmesi hataya yol açmaz', w5.summary.reason === 'finished', JSON.stringify(w5.summary));

  F.BUILTINS.splice(0, F.BUILTINS.length, ...saved);
  F.clearCache();
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── rapor ─────────────────────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
