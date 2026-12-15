#!/usr/bin/env node
// check:lsp — E09 dil sunucusu pilotunun sözleşmesi.
//
// Electron/preload YOK; gerçek TS/Python sunucuları da gerekmez. Sahte LSP
// sunucusu (tools/fixtures/fake-lsp.mjs) stdio üzerinden konuşur ve ürünün
// GERÇEK istemcisini/ajan aracını sınar:
//   · kanıt kapısı: sunucu yoksa süreç başlatılmaz, açık hata döner;
//   · initialize/didOpen/publishDiagnostics/definition/references;
//   · 1-tabanlı satır/kolon, çalışma alanına göreli dosya;
//   · yol çalışma alanı dışına çıkamaz; desteklenmeyen uzantı reddedilir;
//   · sunucu çökerse/zaman aşımına uğrarsa araç düşmez.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lsp = require(path.join(ROOT, 'providers', 'lsp.js'));
const agent = require(path.join(ROOT, 'providers', 'agent.js'));

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ok  ' + name + (detail ? '  — ' + detail : '')); return; }
  fail++;
  failures.push(name + (detail ? ' — ' + detail : ''));
  console.log('  FAIL ' + name + (detail ? '  — ' + detail : ''));
}

const FAKE = path.join(ROOT, 'tools', 'fixtures', 'fake-lsp.mjs');
const failFn = (msg) => ({ display: 'lsp reddedildi', output: String(msg), isError: true });

function makeWorkspace(opts = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-check-'));
  fs.mkdirSync(path.join(ws, '.remona'), { recursive: true });
  const cfg = opts.config === undefined
    ? { typescript: { command: process.execPath, args: [FAKE] } }
    : opts.config;
  fs.writeFileSync(path.join(ws, '.remona', 'lsp.json'), JSON.stringify(cfg), 'utf8');
  fs.writeFileSync(path.join(ws, 'a.ts'), 'const x = 1;\nfunction f(){}\nf();\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'b.py'), 'print(1)\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'note.txt'), 'metin\n', 'utf8');
  return ws;
}
const ctxOf = (ws) => ({
  sandbox: {
    root: ws,
    resolve: (p) => path.resolve(ws, String(p)),
    rel: (p) => path.relative(ws, p),
  },
  log: () => {},
});

// ── 1) uzantı/dil + sunucu çözümleme ───────────────────────────────────────
{
  ok('kind: .ts', lsp.kindForFile('a.ts') === 'typescript');
  ok('kind: .tsx', lsp.kindForFile('a.tsx') === 'typescript');
  ok('kind: .py', lsp.kindForFile('a.py') === 'python');
  ok('kind: bilinmeyen', lsp.kindForFile('a.txt') === '');
  ok('languageId: tsx', lsp.languageIdFor('a.tsx') === 'typescriptreact');
  if (process.platform === 'win32') {
    ok('URI eşleşmesi: sürücü büyük/küçük + yüzde-kod',
      lsp.uriKey('file:///C:/x/a.ts') === lsp.uriKey('file:///c%3A/x/a.ts'),
      lsp.uriKey('file:///C:/x/a.ts') + ' ≠ ' + lsp.uriKey('file:///c%3A/x/a.ts'));
  } else {
    ok('URI eşleşmesi: aynı dosya', lsp.uriKey('file:///tmp/a.ts') === lsp.uriKey('file:///tmp/a.ts'));
  }
  const ws = makeWorkspace();
  const s = lsp.resolveServer('typescript', { root: ws });
  ok('çözümleme: config sunucusu', s.ok && s.source === 'config' && s.command === process.execPath, JSON.stringify(s));
  const cfg = JSON.parse(fs.readFileSync(path.join(ws, '.remona', 'lsp.json'), 'utf8'));
  cfg.python = { command: 'boyle-bir-sunucu-yok-xyz', args: [] };
  fs.writeFileSync(path.join(ws, '.remona', 'lsp.json'), JSON.stringify(cfg));
  const missing = lsp.resolveServer('python', { root: ws });
  ok('çözümleme: yok olan config reddedilir', !missing.ok && missing.error === 'configured_server_missing', JSON.stringify(missing));
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 2) istemci protokolü (sahte sunucu) ────────────────────────────────────
{
  const ws = makeWorkspace();
  const s = lsp.resolveServer('typescript', { root: ws });
  const client = lsp.createLspClient({ command: s.command, args: s.args, root: ws, timeoutMs: 5000 });
  const init = await client.initialize();
  ok('initialize yetenek döndürür', !!(init && init.capabilities), JSON.stringify(init && init.serverInfo));
  const text = fs.readFileSync(path.join(ws, 'a.ts'), 'utf8');
  const uri = client.open(path.join(ws, 'a.ts'), text, 'typescript');
  const diag = await client.waitDiagnostics(uri, 3000);
  ok('didOpen → publishDiagnostics', diag.diagnostics.length === 1 && diag.diagnostics[0].code === 'FAKE1', JSON.stringify(diag.diagnostics));
  const def = await client.request('textDocument/definition', { textDocument: { uri }, position: { line: 1, character: 0 } }, 3000);
  ok('definition konumu', Array.isArray(def) && def.length === 1 && def[0].range.start.line === 2, JSON.stringify(def));
  const refs = await client.request('textDocument/references', { textDocument: { uri }, position: { line: 1, character: 0 }, context: { includeDeclaration: true } }, 3000);
  ok('references iki konum', Array.isArray(refs) && refs.length === 2, JSON.stringify(refs && refs.length));
  await client.shutdown();
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 3) ajan aracı: durum/tanılama/tanım/başvuru ────────────────────────────
{
  const ws = makeWorkspace();
  const ctx = ctxOf(ws);
  let r = await agent.runLspTool({ action: 'status' }, ctx, failFn);
  ok('araç: status iki dili raporlar', r.isError === false && /typescript: hazır/.test(r.output) && /python: kurulu değil/.test(r.output), r.output);
  r = await agent.runLspTool({ action: 'diagnostics', path: 'a.ts' }, ctx, failFn);
  ok('araç: tanılama normalize', r.isError === false && /a\.ts:1:4 error \[FAKE1\]/.test(r.output), r.output);
  r = await agent.runLspTool({ action: 'definition', path: 'a.ts', line: 2, column: 1 }, ctx, failFn);
  ok('araç: tanıma git normalize', r.isError === false && /a\.ts:3:5/.test(r.output), r.output);
  r = await agent.runLspTool({ action: 'references', path: 'a.ts', line: 2, column: 1 }, ctx, failFn);
  ok('araç: başvurular normalize', r.isError === false && /a\.ts:3:5/.test(r.output) && /a\.ts:6:1/.test(r.output), r.output);
  r = await agent.runLspTool({ action: 'diagnostics', path: '../kacis.ts' }, ctx, failFn);
  ok('araç: yol çalışma alanı dışına çıkamaz', r.isError === true && /dışında/.test(r.output), r.output);
  r = await agent.runLspTool({ action: 'diagnostics', path: 'note.txt' }, ctx, failFn);
  ok('araç: desteklenmeyen uzantı reddedilir', r.isError === true && /ts\/\.tsx\/\.py/.test(r.output), r.output);
  fs.writeFileSync(path.join(ws, 'buyuk.ts'), 'x'.repeat(2 * 1024 * 1024 + 10));
  r = await agent.runLspTool({ action: 'diagnostics', path: 'buyuk.ts' }, ctx, failFn);
  ok('araç: 2 MB üstü dosya sunucuya verilmez', r.isError === true && /2 MB/.test(r.output), r.output);
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 4) sunucu yok/çöker/zaman aşımı: araç düşmez ───────────────────────────
{
  const ws = makeWorkspace({ config: {} });
  const ctx = ctxOf(ws);
  let r = await agent.runLspTool({ action: 'diagnostics', path: 'a.ts' }, ctx, failFn);
  ok('sunucu yoksa açık hata', r.isError === true && /dil sunucusu kurulu değil/.test(r.output), r.output);
  const cfg = { typescript: { command: process.execPath, args: ['-e', 'process.exit(1)'] } };
  fs.writeFileSync(path.join(ws, '.remona', 'lsp.json'), JSON.stringify(cfg));
  r = await agent.runLspTool({ action: 'diagnostics', path: 'a.ts' }, ctx, failFn);
  ok('sunucu çökerse araç düşmez', r.isError === true && /lsp:/.test(r.output), r.output);
  fs.rmSync(ws, { recursive: true, force: true });
}

// ── 5) yüzey: preload'a dokunulmadı ────────────────────────────────────────
{
  const api = require(path.join(ROOT, 'shared', 'remona-api.js'));
  ok('preload yüzeyi 164 (E09 ajan tarafı)', Object.keys(api.methods).length === 164, String(Object.keys(api.methods).length));
  const presets = require(path.join(ROOT, 'providers', 'presets.js'));
  ok('lsp her modda sunulur (salt okuma)', presets.MODES.every((m) => presets.toolsForMode(m).includes('lsp')));
}

console.log('\n' + pass + '/' + (pass + fail) + ' denetim geçti');
if (fail) for (const f of failures) console.log('  ✗ ' + f);
process.exitCode = fail ? 1 : 0;
setTimeout(() => process.exit(process.exitCode), 150).unref();
