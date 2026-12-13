#!/usr/bin/env node
// Tanılama + düzenleme sonrası doğrulama denetimi (ağsız, Electron'suz).
//
// Doğrulanan sözleşmeler:
//   · her çalıştırıcının AYRIŞTIRICISI kendi biçimini doğru okur
//     (tsc / eslint / ruff / pyright / cargo / go vet)
//   · çıktı sözleşmesi tek biçim: { file, line, col, severity, code, message }
//     — sayılar 1 tabanlı, dosya çalışma alanına göreli
//   · KANIT kapısı: yapılandırma/binary/bağımlılık yoksa çalıştırıcı YOK
//     (yanlış derleyici koşturup sahte hata üretilmez)
//   · sıralama/ciddiyet eşiği/tavan/`whole` süzgeci sözleşmesi
//   · araç ucu: `diagnostics` plan modunda AÇIK, salt-okunur (onay istemez),
//     yol verilmezse hiçbir şey taramaz ve bunu söyler
//   · düzenleme sonrası kanca: kanıt yoksa BOŞ (araç sonucu değişmez),
//     test yalnız açıkken koşar ve geçti/başarısız satırı üretir
//
// Kullanım: node tools/diagnostics-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const D = require(path.join(appDir, 'providers', 'diagnostics.js'));
const V = require(path.join(appDir, 'providers', 'verify.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));
const P = require(path.join(appDir, 'providers', 'permission.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-diag-'));
const ROOT = path.join(tmp, 'proj');
fs.mkdirSync(ROOT, { recursive: true });
const W = (rel, body) => {
  const abs = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body, 'utf8');
  return abs;
};

const byId = (id) => D.RUNNERS.find((r) => r.id === id);

// ── 1. ayrıştırıcılar ──────────────────────────────────────────────────────

console.log('— ayrıştırıcılar: her biri kendi biçimini okur —');
{
  const tsc = byId('tsc');
  const items = tsc.parse(ROOT, '', [
    "src/a.ts(4,10): error TS2322: Type 'string' is not assignable to type 'number'.",
    'src/b.ts(1,1): warning TS6133: \'x\' is declared but its value is never read.',
    'not a diagnostic line',
  ].join('\n'));
  check('tsc: iki tanılama ayrıştırılır', items.length === 2, `n=${items.length}`);
  check('tsc: dosya/satır/kolon/kod doğru',
    items[0] && items[0].file === 'src/a.ts' && items[0].line === 4 && items[0].col === 10 && items[0].code === 'TS2322',
    JSON.stringify(items[0]));
  check('tsc: ciddiyet error/warning ayrılır', items[0].severity === 'error' && items[1].severity === 'warning');
  check('tsc: gürültü satırı öğe üretmez', items.length === 2);
}

{
  const eslint = byId('eslint');
  const payload = [{
    filePath: path.join(ROOT, 'src', 'a.js'),
    messages: [
      { line: 2, column: 5, severity: 2, ruleId: 'no-unused-vars', message: "'x' is assigned a value but never used." },
      { line: 7, column: 1, severity: 1, ruleId: 'eqeqeq', message: 'Expected === and instead saw ==.' },
    ],
  }];
  const items = eslint.parse(ROOT, 'noise before\n' + JSON.stringify(payload));
  check('eslint: iki öğe', items.length === 2, `n=${items.length}`);
  check('eslint: severity 2→error, 1→warning', items[0].severity === 'error' && items[1].severity === 'warning');
  check('eslint: kural kimliği taşınır', items[0].code === 'no-unused-vars');
  check('eslint: mutlak yol göreliye çevrilir', items[0].file === 'src/a.js', items[0].file);
}

{
  const ruff = byId('ruff');
  const payload = [{
    filename: path.join(ROOT, 'app.py'),
    code: 'F401',
    message: "'os' imported but unused",
    location: { row: 3, column: 8 },
  }];
  const items = ruff.parse(ROOT, JSON.stringify(payload));
  check('ruff: öğe ayrıştırılır', items.length === 1 && items[0].code === 'F401', JSON.stringify(items[0]));
  check('ruff: satır/kolon korunur', items[0] && items[0].line === 3 && items[0].col === 8);
}

{
  const pyright = byId('pyright');
  const payload = {
    generalDiagnostics: [{
      file: path.join(ROOT, 'm.py'),
      severity: 'error',
      message: '"x" is not defined',
      rule: 'reportUndefinedVariable',
      range: { start: { line: 9, character: 4 }, end: { line: 9, character: 5 } },
    }],
  };
  const items = pyright.parse(ROOT, JSON.stringify(payload));
  check('pyright: 0 tabanlı satır/karakter 1 tabanlıya çevrilir',
    items[0] && items[0].line === 10 && items[0].col === 5, JSON.stringify(items[0]));
  check('pyright: kural kimliği taşınır', items[0] && items[0].code === 'reportUndefinedVariable');
}

{
  const cargo = byId('cargo');
  const line = JSON.stringify({
    reason: 'compiler-message',
    message: {
      level: 'error',
      message: 'mismatched types',
      code: { code: 'E0308' },
      spans: [{ file_name: 'src/main.rs', line_start: 12, column_start: 7, is_primary: true }],
    },
  });
  const items = cargo.parse(ROOT, line + '\n' + JSON.stringify({ reason: 'compiler-artifact' }));
  check('cargo: compiler-message ayrıştırılır, artefakt atlanır', items.length === 1, `n=${items.length}`);
  check('cargo: kod/satır/kolon doğru',
    items[0] && items[0].code === 'E0308' && items[0].line === 12 && items[0].col === 7);
}

{
  const go = byId('govet');
  const items = go.parse(ROOT, '', '# example.com/pkg\n./main.go:5:2: printf: non-constant format string\n');
  check('govet: paket başlığı atlanır, tanılama okunur', items.length === 1, `n=${items.length}`);
  check('govet: satır/kolon doğru', items[0] && items[0].line === 5 && items[0].col === 2);
  check('govet: kimlik govet (gofmt değil)', go.id === 'govet');
}

// ── 2. sözleşme yardımcıları ───────────────────────────────────────────────

console.log('— sözleşme: sıralama, eşik, dosya yolu —');
{
  const mk = (file, line, sev) => ({ file, line, col: 1, severity: sev, code: '', message: 'm' });
  const sorted = D.sortItems([mk('b.ts', 9, 'warning'), mk('a.ts', 5, 'error'), mk('a.ts', 2, 'error')]);
  check('sıralama: önce ciddiyet (error önce)', sorted[0].severity === 'error' && sorted[2].severity === 'warning');
  check('sıralama: aynı ciddiyette dosya+satır', sorted[0].file === 'a.ts' && sorted[0].line === 2 && sorted[1].line === 5);
  check('eşik: error ≥ warning', D.severityAtLeast('error', 'warning') === true);
  check('eşik: info < warning (süzülür)', D.severityAtLeast('info', 'warning') === false);
  check('eşik: bilinmeyen ciddiyet en sonda süzülür', D.severityAtLeast('what', 'warning') === false);
  check('relOf: kök içi göreli + eğik çizgi',
    D.relOf(ROOT, path.join(ROOT, 'src', 'x', 'y.ts')) === 'src/x/y.ts', D.relOf(ROOT, path.join(ROOT, 'src', 'x', 'y.ts')));
  check('formatItems: E/W etiketi üretir',
    /E \[TS1\] msg/.test(D.formatItems([{ file: 'a.ts', line: 1, col: 1, severity: 'error', code: 'TS1', message: 'msg' }])));
}

// ── 3. kanıt kapısı ────────────────────────────────────────────────────────

console.log('— kanıt kapısı: kanıt yoksa çalıştırıcı YOK —');
{
  const bare = path.join(tmp, 'bare');
  fs.mkdirSync(bare, { recursive: true });
  fs.writeFileSync(path.join(bare, 'a.ts'), 'const x: number = "s";\n');
  check('kanıtsız projede çalıştırıcı yok', D.hasRunners(bare, [path.join(bare, 'a.ts')]) === false);
  const r = D.runDiagnostics(bare, { paths: [path.join(bare, 'a.ts')] });
  check('runDiagnostics: kanıt yoksa ok=false', r.ok === false);
  check('runDiagnostics: neden bildirilir',
    /bulunamadı/.test(r.note), r.note);
  check('runDiagnostics: sahte öğe üretilmez', r.total === 0 && r.items.length === 0);
}
{
  // tsconfig + `typescript` bağımlılığı + .bin/tsc kanıtı → çalıştırıcı VAR.
  const withEv = path.join(tmp, 'withEv');
  fs.mkdirSync(path.join(withEv, 'node_modules', '.bin'), { recursive: true });
  fs.writeFileSync(path.join(withEv, 'tsconfig.json'), '{}');
  fs.writeFileSync(path.join(withEv, 'package.json'), JSON.stringify({ devDependencies: { typescript: '5.0.0' } }));
  fs.writeFileSync(path.join(withEv, 'node_modules', '.bin', 'tsc.cmd'), '@echo off\r\n');
  fs.writeFileSync(path.join(withEv, 'a.ts'), 'const x = 1;\n');
  check('tsconfig + bağımlılık + binary → çalıştırıcı var',
    D.hasRunners(withEv, [path.join(withEv, 'a.ts')]) === true);
}
{
  // Kanıt var ama dosya uzantısı kapsam dışı → yine yok.
  const withEv = path.join(tmp, 'withEv');
  fs.writeFileSync(path.join(withEv, 'notlar.md'), '# x\n');
  check('uzantı kapsam dışıysa çalıştırıcı yok',
    D.hasRunners(withEv, [path.join(withEv, 'notlar.md')]) === false);
}

// ── 4. koşum orkestrasyonu (enjekte çalıştırıcılarla) ──────────────────────

console.log('— orkestrasyon: birleştirme, süzme, tavan, hata —');
{
  const f = path.join(ROOT, 'x.ts');
  fs.writeFileSync(f, 'const a = 1;\n');
  const mkRunner = (id, items, opts = {}) => ({
    id, label: id, extensions: ['.ts'],
    resolve: () => ({ bin: process.execPath, args: ['-e', '0'], whole: !!opts.whole }),
    parse: () => (typeof items === 'function' ? items() : items),
  });
  const r1 = mkRunner('one', [
    { file: 'x.ts', line: 3, col: 1, severity: 'warning', code: 'W1', message: 'uyarı' },
    { file: 'x.ts', line: 1, col: 1, severity: 'error', code: 'E1', message: 'hata' },
  ]);
  const r = D.runDiagnostics(ROOT, { paths: [f], runnerObjects: [r1] });
  check('iki çalıştırıcı sonucu birleşir/sıralanır (error önce)',
    r.ok === true && r.items.length === 2 && r.items[0].severity === 'error', `n=${r.items.length}`);
  check('eşik süzgeci: severity=error yalnız hatayı bırakır',
    D.runDiagnostics(ROOT, { paths: [f], severity: 'error', runnerObjects: [r1] }).items.length === 1);
  check('tavan: maxItems uygulanır',
    D.runDiagnostics(ROOT, { paths: [f], maxItems: 1, runnerObjects: [r1] }).items.length === 1);
  check('tavan: truncated bildirilir',
    D.runDiagnostics(ROOT, { paths: [f], maxItems: 1, runnerObjects: [r1] }).truncated === true);

  // `whole` çalıştırıcı projeyi tarar → istenen dosyalara süzülür.
  const other = path.join(ROOT, 'y.ts');
  fs.writeFileSync(other, 'const b = 2;\n');
  const wide = mkRunner('wide', [
    { file: 'x.ts', line: 1, col: 1, severity: 'error', code: '', message: 'istenen' },
    { file: 'y.ts', line: 1, col: 1, severity: 'error', code: '', message: 'istenmeyen' },
  ], { whole: true });
  const rw = D.runDiagnostics(ROOT, { paths: [f], runnerObjects: [wide] });
  check('whole: yalnız istenen dosyanın öğeleri döner',
    rw.items.length === 1 && rw.items[0].message === 'istenen', `n=${rw.items.length}`);

  // Başarısız çalıştırıcı koşuyu DÜŞÜRMEZ, not düşer.
  const broken = { id: 'broken', label: 'broken', extensions: ['.ts'], resolve: () => ({ bin: path.join(tmp, 'yok-binary-xyz'), args: [], whole: false }), parse: () => [] };
  const rb = D.runDiagnostics(ROOT, { paths: [f], runnerObjects: [broken] });
  check('başarısız çalıştırıcı koşuyu düşürmez', rb.ok === false && rb.items.length === 0);
  check('başarısız çalıştırıcı kaydı ran=false taşır',
    rb.runners[0] && rb.runners[0].ran === false && !!rb.runners[0].error, JSON.stringify(rb.runners[0]));

  // Ayrıştırıcı patlarsa koşu yine ayakta kalır.
  const thrower = mkRunner('thrower', () => { throw new Error('boom'); });
  const rt = D.runDiagnostics(ROOT, { paths: [f], runnerObjects: [thrower] });
  check('ayrıştırıcı hatası yutulur (koşu ayakta)', rt.ok === true && rt.items.length === 0);
}

// ── 5. araç ucu (agent.js) ─────────────────────────────────────────────────

console.log('— araç ucu: şema, mod, izin, yürütme —');
{
  const planSchemas = A.schemasForMode('plan');
  const schema = planSchemas.find((t) => t.name === 'diagnostics');
  check('şema kayıtlı (plan modu araç listesinde)', !!schema);
  check('şema paths/severity/max_items taşır',
    !!(schema && schema.parameters.properties.paths && schema.parameters.properties.severity && schema.parameters.properties.max_items));
  check('plan modunda sunulur', A.toolNamesForMode('plan').includes('diagnostics'));
  check('build modunda sunulur', A.toolNamesForMode('build').includes('diagnostics'));
  check('full modunda sunulur', A.toolNamesForMode('full').includes('diagnostics'));
  check('salt-okunur: onay istemez', A.needsApproval('diagnostics', { paths: ['a.ts'] }) === false);
  check('izin motoru read ailesinde', P.actionForTool('diagnostics') === 'read');
  const d = P.decide({ action: P.actionForTool('diagnostics'), resources: P.resourcesForTool('diagnostics', { paths: ['src/a.ts'] }, null) }, P.MODE_RULES.plan, []);
  check('plan kuralı diagnostics çağrısını reddetmez', d.effect !== 'deny', d.effect);
}
{
  // Yürütme: kanıtsız çalışma alanı → dürüst "çalıştırılamadı" yanıtı.
  const ws = path.join(tmp, 'ws');
  fs.mkdirSync(ws, { recursive: true });
  fs.writeFileSync(path.join(ws, 'a.js'), 'const x = 1;\n');
  const sandbox = new A.Sandbox(ws);
  const ctx = { sandbox, mode: 'plan', allowed: new Set(['diagnostics']), log: () => {}, runState: {} };

  const none = await A.executeTool('diagnostics', {}, ctx);
  check('yol verilmezse tarama yapılmaz', none && none.isError === false && /Denetlenecek dosya verilmedi/.test(String(none.output)),
    none && String(none.output).slice(0, 80));

  const miss = await A.executeTool('diagnostics', { paths: ['a.js'] }, ctx);
  check('kanıt yoksa dürüst hata metni', miss && miss.isError === false && /Tanılama çalıştırılamadı/.test(String(miss.output)),
    miss && String(miss.output).slice(0, 100));
  check('kanıt yoksa sahte tanılama satırı yok', miss && !/\d+:\d+ [EWI]/.test(String(miss.output)));

  // Sandbox dışına çıkan yol sessizce atlanır (hata değil, tarama yok).
  const out = await A.executeTool('diagnostics', { paths: ['../../etc/passwd'] }, ctx);
  check('sandbox dışı yol reddedilir/atlanır', out && out.isError === false);
}

// ── 6. düzenleme sonrası doğrulama (verify.js) ─────────────────────────────

console.log('— doğrulama: kanıt yoksa sessiz, test yalnız açıkken —');
{
  const bare = path.join(tmp, 'bare');
  const lint = V.runLint(bare, [path.join(bare, 'a.ts')]);
  check('kanıt yoksa lint ran=false', lint.ran === false && lint.report === null);
  const v = V.verifyAfterEdit(bare, [path.join(bare, 'a.ts')], {});
  check('kanıt yoksa doğrulama satırı BOŞ (araç sonucu değişmez)', v.lines.length === 0, JSON.stringify(v.lines));
  check('test kapalıyken koşmaz', v.test === null);
}
{
  const pkg = path.join(tmp, 'pkg');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ scripts: { test: 'no test specified' } }));
  check('"no test specified" test komutu sayılmaz', V.resolveTestCommand(pkg) === null);
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ scripts: { test: 'node run.mjs' } }));
  const cmd = V.resolveTestCommand(pkg);
  check('gerçek test betiği çözülür', !!cmd && cmd.id === 'npm' && cmd.args.includes('test'));
}
{
  // Sahte test komutu: geçen ve düşen.
  const okRun = V.runTest(ROOT, { command: { bin: process.execPath, args: ['-e', 'process.exit(0)'], label: 'fake' } });
  check('test: geçen koşu ran=true, exitCode 0', okRun.ran === true && okRun.exitCode === 0, JSON.stringify(okRun).slice(0, 90));
  const linesOk = V.buildLines({ ran: true, report: { items: [], total: 0, truncated: false } }, okRun);
  check('test: geçti satırı üretilir', linesOk.some((l) => /geçti/.test(l)), linesOk.join('|'));

  const badRun = V.runTest(ROOT, { command: { bin: process.execPath, args: ['-e', 'console.error("patladı");process.exit(3)'], label: 'fake' } });
  check('test: düşen koşu exitCode 3', badRun.ran === true && badRun.exitCode === 3);
  const linesBad = V.buildLines(null, badRun);
  check('test: BAŞARISIZ satırı üretilir', linesBad.some((l) => /BAŞARISIZ/.test(l)), linesBad.join('|'));
  check('test: hata çıktısı kuyruğu eklenir', linesBad.some((l) => /patladı/.test(l)), linesBad.join('|'));
}
{
  // Lint raporu satırları: temiz / hatalı.
  const clean = V.buildLines({ ran: true, report: { items: [], total: 0, truncated: false } }, null);
  check('lint temizse "Tanılama: temiz"', clean.some((l) => /temiz/.test(l)), clean.join('|'));
  const dirty = V.buildLines({
    ran: true,
    report: {
      items: [{ file: 'a.ts', line: 2, col: 3, severity: 'error', code: 'E1', message: 'bozuk' }],
      total: 1, truncated: false,
    },
  }, null);
  check('lint hatalıysa özet + satır', dirty.some((l) => /1 hata/.test(l)) && dirty.some((l) => /a\.ts:2:3 E/.test(l)), dirty.join('|'));
  check('blok satır tavanı aşılmaz', dirty.length <= V.MAX_BLOCK_LINES);
}

// ── 7. kanca bağlantısı ───────────────────────────────────────────────────

console.log('— kanca: ctx.verifyAfter olmadan sessiz —');
{
  const ws = path.join(tmp, 'ws');
  const abs = path.join(ws, 'a.js');
  fs.writeFileSync(abs, 'const x = 1;\n');
  const sandbox = new A.Sandbox(ws);
  // verifyAfter YOK → doğrulama satırı eklenmez, sonuç normal döner.
  const ctx = { sandbox, mode: 'full', allowed: new Set(['edit_file', 'write_file']), log: () => {}, runState: {}, readFiles: new Map() };
  const r = await A.executeTool('edit_file', { path: 'a.js', old_string: 'const x = 1;', new_string: 'const y = 1;' }, ctx);
  check('kanca yokken düzenleme normal çalışır', r && r.isError === false, r && String(r.output).slice(0, 60));
  check('kanca yokken doğrulama bloğu eklenmez', r && !/Tanılama:/.test(String(r.output)));

  // verifyAfter VAR ve boş döner → yine eklenmez.
  const ctx2 = { ...ctx, verifyAfter: () => [] };
  fs.writeFileSync(abs, 'const x = 1;\n');
  const r2 = await A.executeTool('edit_file', { path: 'a.js', old_string: 'const x = 1;', new_string: 'const z = 1;' }, ctx2);
  check('verifyAfter boşsa satır eklenmez', r2 && r2.isError === false && !/Tanılama:/.test(String(r2.output)));

  // verifyAfter satır döner → sonuca eklenir.
  const ctx3 = { ...ctx, verifyAfter: () => ['Tanılama: 1 hata', 'a.js:1:1 E [E1] bozuk'] };
  fs.writeFileSync(abs, 'const x = 1;\n');
  const r3 = await A.executeTool('edit_file', { path: 'a.js', old_string: 'const x = 1;', new_string: 'const q = 1;' }, ctx3);
  check('verifyAfter satırı sonuca eklenir',
    r3 && /Tanılama: 1 hata/.test(String(r3.output)) && /a\.js:1:1 E/.test(String(r3.output)),
    r3 && String(r3.output).slice(-80));
}

// ── sonuç ─────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.pass);
for (const r of results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass || !r.extra ? '' : ` → ${r.extra}`}`);
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kalsın */ }
console.log(`\n${results.length - failed.length}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
