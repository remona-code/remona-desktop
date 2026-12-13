#!/usr/bin/env node
// reMona — ajan prompt sözleşmesi kapısı. Electron'suz, deterministik, kendi kendine yeterli.
//
// Kapsam:
//   1) Coder koşusunun sistem istemi: persona (prompts/agent-system.md) +
//      gitStatus + yerel kabuk sözleşmesi. Uzak uçta kabuk sözleşmesi DÜŞER.
//   2) Todo nudge'ı: "gentle reminder" metni, SYSTEM rolü, boş
//      listede de tetiklenir, kadans ~10 tur (yerel döngü, providers/agent.js).
//   3) Koşu ortası mesaj (steer): /v1/agent/steer sözleşmesi (run_id + text),
//      döngü enjeksiyonu, "The user sent a new message while you were working"
//      sarmalayıcısı ve renderer'ın run_id gönderimi.
//   4) Persona dosyası çekirdek bölümleri taşır (Harness,
//      Communicating with the user, Context management, autonomy kuralları).
//
// Kullanım: node tools/promptparity-check.mjs      (bitince PASS/FAIL)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });

function read(rel) {
  try { return fs.readFileSync(path.join(appDir, rel), 'utf8'); } catch { return ''; }
}

// ── 1) coder koşusunun sistem istemi ────────────────────────────────────
{
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-promptparity-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: tmpWs, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@remona.local'], { cwd: tmpWs, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpWs, stdio: 'ignore' });
    fs.writeFileSync(path.join(tmpWs, 'README.md'), 'hi\n', 'utf8');
    execFileSync('git', ['add', 'README.md'], { cwd: tmpWs, stdio: 'ignore' });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmpWs, stdio: 'ignore' });

    const local = A.agentSystemPrompt(tmpWs, { provider: 'yerel', model: 'remona-pro', baseUrl: 'http://localhost:3001' });
    const remote = A.agentSystemPrompt('/srv/ws', { provider: 'uzak', model: 'remona-pro', baseUrl: 'https://api.example.com' });

    check('ajan istemi: persona kimliği', local.includes('You are Remona, an interactive coding agent'));
    check('ajan istemi: Harness bölümü', local.includes('# Harness'));
    check('ajan istemi: Communicating with the user', local.includes('# Communicating with the user'));
    check('ajan istemi: Context management', local.includes('# Context management'));
    check('ajan istemi: ortam satırları dolu', /Primary working directory: .+/.test(local) && /You are powered by the model named .+/.test(local));
    check('ajan istemi: gitStatus fotoğrafı', local.includes('gitStatus: This is the git status at the start of the run'));
    check('ajan istemi: yerel kabuk sözleşmesi', local.includes('# Shell contract (this machine)') && local.includes('cmd.exe'));
    check('ajan istemi: yerel araç sözleşmesi GİRMEZ', !local.includes('Local tool contract'));
    check('uzak uç: kabuk sözleşmesi düşer', !remote.includes('# Shell contract') && !remote.includes('cmd.exe'));
    check('uzak uç: ortam bilinmiyor olarak işaretli', /Shell: unknown \(the model runs on a remote endpoint\)/.test(remote));
    check('loopback tespiti', A.isLoopbackBase('http://127.0.0.1:3001') && A.isLoopbackBase('http://localhost:3001') &&
      !A.isLoopbackBase('https://api.example.com') && !A.isLoopbackBase(''));
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
}

// ── 2) todo nudge'ı (yerel döngü) ───────────────────────────────────────
{
  const js = read('providers/agent.js');
  const marker = "The todo tool hasn't been used recently";

  check('nudge metni: masaüstü', js.includes(marker) && js.includes('gentle reminder'));
  check('nudge listesi: numaralı [durum] biçimi (masaüstü)', js.includes('renderTodoReminderList') && js.includes('`${i + 1}. [${t.status}] ${t.text}`'));
  check('nudge boş listede de gider (masaüstü)', /if \(!list\.length\) return text;/.test(js));
  check('nudge SYSTEM rolünde (masaüstü)', /messages\.push\(\{ role: 'system', content: todoReminderText\(runState\) \}\)/.test(js));
  check('nudge kadansı 10 tur (masaüstü)', /const TODO_REMINDER_INTERVAL = 10;/.test(js));
  check('nudge yalnız todo sunulurken (masaüstü)', /!todoTouched && allowed\.has\('todo'\)/.test(js));
}

// ── 3) koşu ortası mesaj (steer) ────────────────────────────────────────
{
  const js = read('providers/agent.js');
  const gw = read('providers/gateway.js');
  const app = read('renderer/app.js');
  const header = 'The user sent a new message while you were working:';

  check('steer sarmalayıcısı: masaüstü', js.includes('steerMessageText') && js.includes(header) && js.includes('mid-turn'));
  check('steer kuyruğu: masaüstü', js.includes('createSteerInbox') && /steerDrain\(\)/.test(js));
  check('steer döngü enjeksiyonu: masaüstü (tur öncesi)', /if \(steerDrain\) \{\s*\n\s*for \(const text of steerDrain\(\)\)/.test(js));
  check('steer olayı (SSE/emit)', js.includes("emit('steer', { text })"));
  check('steer ucu: masaüstü ağ geçidi', gw.includes('/v1/agent/steer') && gw.includes('steerLocalRunRequest'));
  check('steer kaydı koşu bitince silinir', /if \(inbox\) steerRuns\.delete\(runId\)/.test(gw));
  check('renderer koşu kimliği gönderir', /run_id: runId/.test(app) && app.includes('newRunId()'));
  check('renderer steer dener, olmazsa kuyruklar', app.includes('steerRun(chat, t)') && app.includes('enqueueFollowUp'));
}

// ── 4) persona dosyası çekirdek bölümleri taşır ─────────────────────────
{
  const persona = read('prompts/agent-system.md');
  const pieces = [
    '# Harness',
    '# Remona Desktop Context',
    '# Communicating with the user',
    '# Session-specific guidance',
    '# Environment',
    '# Context management',
    'Lead with the outcome.',
    'You are operating autonomously.',
    '::code-comment{',
  ];
  for (const p of pieces) check('persona: ' + p, persona.includes(p));
  check('persona: yer tutucular', /\{\{WORKSPACE\}\}/.test(persona) && /\{\{MODEL\}\}/.test(persona));
  // Kimlik satırı Remona markalıdır.
  check('persona: markalı kimlik', persona.includes('You are Remona, an interactive coding agent'));
}

// ── rapor ───────────────────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (!r.pass) failed++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
}
console.log(`\n${results.length - failed}/${results.length} geçti`);
if (failed) {
  console.log('FAIL — prompt parite sözleşmesi bozuldu');
  process.exit(1);
}
console.log('PASS — prompt parite sözleşmesi yerinde');
