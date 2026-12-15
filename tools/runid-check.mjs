#!/usr/bin/env node
// B01 KAPISI — kalıcı görev kimliği, tekrarlı olay ve adım sırası.
//
// NE ÖLÇER (hepsi Electron'suz ve ağsız; yalnız geçici dizinler):
//   1. KİMLİK — her defter satırında taskId/rootRunId/parentRunId/attempt/
//      eventId var. Kök koşu zinciri açar; `:subN` (ve `@damga`) çocukları
//      aynı taskId'ye bağlar; açık attempt yeniden denemeyi taşır.
//   2. TEKRAR — eventId kayıt kimliğinden türetilir (rastgele değil); aynı
//      dosya iki kez teslim edilirse `duplicates` sayılır ve projeksiyon
//      (parçalar, done/cost sayaçları) DEĞİŞMEZ.
//   3. GERİYE UYUM — v1 (kimliksiz) dosya aynı projeksiyonu üretir; kimlik
//      alanları türetilir ve meta.legacy=true işaretlenir.
//   4. ÇOCUK ZİNCİRİ — `childRequestFor` + gerçek ön plan koşu döngüsü
//      (offline harness) çocuk defterini kök/üst/deneme ile yazar; aynı ana
//      koşunun iki çocuğu AYNI dosyaya karışmaz.
//   5. DENEME — aynı görevin 2. denemesi yeni runId + attempt=2 alır; 1.
//      denemenin dosyası BAYT BAYT değişmez.
//   6. ADIM SIRASI — tool adımları `seq` sırasıyla, `turn` ile listelenir;
//      seq yeniden numaralanmaz.
//   7. CLI — `remona runs` ve `remona run <runId>` aynı defteri AĞ GEÇİDİ
//      AÇMADAN okur (gerçek süreç, geçici REMONA_USER_DATA).
//
// Kullanım: node tools/runid-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const RE = require(path.join(appDir, 'providers', 'run-events.js'));
const SR = require(path.join(appDir, 'providers', 'subagent-run.js'));

let pass = 0;
const fails = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; console.log('PASS ' + name); return; }
  fails.push(name);
  console.log('FAIL ' + name + (detail ? ' — ' + detail : ''));
}
function section(t) { console.log('— ' + t + ' —'); }
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-b01-'));
const ws = path.join(tmpRoot, 'ws');
fs.mkdirSync(ws, { recursive: true });
const readLines = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
const clone = (v) => JSON.parse(JSON.stringify(v));

function ledgerOf(chatId, runId, opts = {}) {
  return RE.createLedger({ root: ws, chatId, runId, ...opts });
}

// ── 1. şema v2 ve kimlik zinciri ───────────────────────────────────────────
section('kimlik');
{
  const l = ledgerOf('sohbet-1', 'run-a');
  l.emit('reasoning', { text: 'düşünüyorum' });
  l.emit('usage', { input_tokens: 10, output_tokens: 2 }); // geçici: diske değil
  l.emit('tool_call', { index: 0, id: 'c1', name: 'read_file', arguments: '{"path":"a.txt"}' });
  l.emit('tool_result', { id: 'c1', name: 'read_file', output: 'ok', display: 'a.txt' });
  l.emit('cost', { usd: 0.01, tokens: { total: 12 } });
  l.emit('done', { reason: 'finished', steps: 1, tool_calls: 1 });
  const lines = readLines(l.file);
  check('satırlar şema v2', lines.length === 5 && lines.every((x) => x.v === 2), `satır=${lines.length}`);
  check('kimlik alanları her satırda',
    lines.every((x) => x.runId === 'run-a' && x.taskId === 'task-run-a'
      && x.rootRunId === 'run-a' && x.parentRunId === '' && x.attempt === 1
      && x.chatId === 'sohbet-1'));
  check('eventId kararlı sha256 (24 hex)',
    lines.every((x) => /^[0-9a-f]{24}$/.test(String(x.eventId || ''))));
  check('geçici olay diske yazılmadı ama kimlik taşıyor',
    l.stats.skippedTransient === 1 && l.liveTail().length === 1
      && l.liveTail()[0].v === 2 && /^[0-9a-f]{24}$/.test(l.liveTail()[0].eventId)
      && l.liveTail()[0].rootRunId === 'run-a' && l.liveTail()[0].attempt === 1);
  check('createLedger kimliği döndürür',
    l.taskId === 'task-run-a' && l.rootRunId === 'run-a' && l.parentRunId === '' && l.attempt === 1);
}
{
  const child = RE.identityOf({ runId: 'run-a:sub1' });
  const tagged = RE.identityOf({ runId: 'run-a:sub1@x1' });
  const grand = RE.identityOf({ runId: 'run-a:sub1@x1:sub2@x2' });
  check('çocuk kimliği runId`den türetilir',
    child.rootRunId === 'run-a' && child.parentRunId === 'run-a' && child.taskId === 'task-run-a' && child.attempt === 1);
  check('tekil yürütme eki (@damga) kök/üstü bozmaz',
    tagged.rootRunId === 'run-a' && tagged.parentRunId === 'run-a' && tagged.taskId === 'task-run-a');
  check('torun zinciri kökte birleşir',
    grand.rootRunId === 'run-a' && grand.parentRunId === 'run-a:sub1@x1' && grand.taskId === 'task-run-a');
  check('açık attempt türetileni ezer', RE.identityOf({ runId: 'run-y', taskId: 'task-x', rootRunId: 'run-a', attempt: 3 }).attempt === 3);
}

// ── 2. eventId kararlılığı ve tekrarlı teslim ──────────────────────────────
section('tekrar');
{
  const file = ledgerOf('sohbet-1', 'run-dup').file;
  const l = ledgerOf('sohbet-1', 'run-dup');
  l.emit('reasoning', { text: 'a' });
  l.emit('assistant_text', { text: 'merhaba ' });
  l.emit('assistant_text', { text: 'dünya' });
  l.emit('tool_call', { index: 0, id: 'd1', name: 'grep', arguments: '{"pattern":"x"}' });
  l.emit('tool_result', { id: 'd1', name: 'grep', output: 'x:1' });
  l.emit('cost', { usd: 0.02, tokens: { total: 7 } });
  l.emit('done', { reason: 'finished', steps: 1, tool_calls: 1 });
  const text = fs.readFileSync(file, 'utf8');
  const once = RE.parseLines(text);
  const twice = RE.parseLines(text + text);
  check('aynı dosya iki kez: olay sayısı değişmez', once.events.length === 7 && twice.events.length === 7,
    `tek=${once.events.length} çift=${twice.events.length}`);
  check('tekrarlar sayılır (ilk kazanır)', once.duplicates === 0 && twice.duplicates === 7,
    `tekrar=${twice.duplicates}`);
  const p1 = RE.project(once.events);
  const p2 = RE.project(twice.events);
  check('projeksiyon parçaları AYNI (tekrarlı teslim)', JSON.stringify(p1.parts) === JSON.stringify(p2.parts));
  check('projeksiyon sayaç/toplamları AYNI (done/cost)',
    JSON.stringify(p1.meta) === JSON.stringify(p2.meta)
      && p2.meta.done.toolCalls === 1 && p2.meta.cost.tokens.total === 7);
  check('describeRun tekrarlı girdide aynı özeti verir',
    JSON.stringify(RE.describeRun(once.events)) === JSON.stringify(RE.describeRun(twice.events)));
  // Farklı zaman damgasıyla yeniden teslim: kimlik `at`e bağlı değildir.
  const recs = text.split(/\r?\n/).filter(Boolean);
  const retimed = recs.map((line, i) => {
    const o = JSON.parse(line);
    if (i === 1) o.at = o.at + 999999;
    return JSON.stringify(o);
  }).join('\n') + '\n';
  const mixed = RE.parseLines(text + retimed);
  check('farklı `at` aynı kimlik: tekrar sayılır, projeksiyon değişmez',
    mixed.duplicates === 7 && JSON.stringify(RE.project(mixed.events).parts) === JSON.stringify(p1.parts));
  // Aynı kimlik, farklı gövde: İLK kayıt kazanır.
  const o = JSON.parse(recs[2]);
  o.eventId = JSON.parse(recs[1]).eventId;
  o.payload = { text: 'SAHTE' };
  const firstWins = RE.parseLines(text + JSON.stringify(o) + '\n');
  const firstText = firstWins.events.find((e) => e.eventId === o.eventId).payload.text;
  check('aynı eventId`de gövde farklıysa İLK kayıt kazanır', firstText === 'merhaba ' && firstWins.duplicates === 1,
    JSON.stringify(firstText));
  // Payload anahtar sırası kimliği değiştirmez.
  const idA = RE.eventIdFor('r', 1, 'tool_call', { a: 1, b: { c: 2, d: 3 } });
  const idB = RE.eventIdFor('r', 1, 'tool_call', { b: { d: 3, c: 2 }, a: 1 });
  check('eventId payload anahtar sırasından bağımsız', idA === idB);
  check('eventId runId/seq/type ile değişir',
    RE.eventIdFor('r1', 1, 'x', {}) !== RE.eventIdFor('r2', 1, 'x', {})
      && RE.eventIdFor('r1', 1, 'x', {}) !== RE.eventIdFor('r1', 2, 'x', {})
      && RE.eventIdFor('r1', 1, 'x', {}) !== RE.eventIdFor('r1', 1, 'y', {}));
}

// ── 3. v1 geriye uyum ──────────────────────────────────────────────────────
section('v1');
{
  const file = path.join(ws, '.remona', 'runs', 'eski', 'run-v1.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const raw = [
    { v: 1, runId: 'run-v1', chatId: 'eski', seq: 1, at: 10, turn: 0, type: 'reasoning', payload: { text: 'bak' } },
    { v: 1, runId: 'run-v1', chatId: 'eski', seq: 2, at: 11, turn: 0, type: 'tool_call', payload: { index: 0, id: 'v1c', name: 'bash', arguments: '{"command":"echo hi"}' } },
    { v: 1, runId: 'run-v1', chatId: 'eski', seq: 3, at: 12, turn: 0, type: 'tool_result', payload: { id: 'v1c', name: 'bash', output: 'hi' } },
    { v: 1, runId: 'run-v1', chatId: 'eski', seq: 4, at: 13, turn: 0, type: 'done', payload: { reason: 'finished', steps: 1, tool_calls: 1 } },
  ];
  // Aynı satır iki kez: v1 dosyada da tekrar ayıklanmalı.
  fs.writeFileSync(file, raw.map((r) => JSON.stringify(r)).concat([JSON.stringify(raw[1])]).join('\n') + '\n', 'utf8');
  const r = RE.replay({ file });
  check('v1 satırlar okunur, tekrar ayıklanır', r.events.length === 4 && r.duplicates === 1 && r.legacy === true,
    `olay=${r.events.length} tekrar=${r.duplicates} legacy=${r.legacy}`);
  check('v1 kimliği türetilir (root=runId, attempt=1, taskId)',
    r.events.every((e) => e.rootRunId === 'run-v1' && e.parentRunId === '' && e.attempt === 1
      && e.taskId === 'task-run-v1' && /^[0-9a-f]{24}$/.test(e.eventId)));
  const proj = RE.project(r.events);
  // Tekilleştirilmiş ham liste (raw'ın kendisi 4 benzersiz olaydır).
  const uniqRaw = RE.project(raw.map((x) => ({ type: x.type, payload: x.payload })));
  check('v1 projeksiyonu kimliksiz olaylarla AYNI (parçalar)', JSON.stringify(proj.parts) === JSON.stringify(uniqRaw.parts));
  check('v1 projeksiyon meta`sı legacy:true taşır', proj.meta.legacy === true);
  const rp = RE.replayProject({ file });
  check('v1 okuma özeti: taskId/kök/deneme ve legacy',
    rp.run.taskId === 'task-run-v1' && rp.run.rootRunId === 'run-v1' && rp.run.attempt === 1 && rp.run.legacy === true,
    JSON.stringify(rp.run));
  check('v1 adım sırası okunur', rp.steps.length === 1 && rp.steps[0].tool === 'bash' && rp.steps[0].status === 'ok');
  check('v2 projeksiyon meta`sında legacy YOK (canlı eşitliği)',
    RE.project(readLines(ledgerOf('sohbet-1', 'run-a').file).map((x) => ({ type: x.type, payload: x.payload, legacy: false }))).meta.legacy === undefined);
}

// ── 4. alt ajan zinciri (saf istek + gerçek koşu döngüsü) ──────────────────
section('çocuk zinciri');
{
  const base = { chat_id: 'sohbet-1', run_id: 'root-run', workspace: ws, mode: 'build', model: 'm' };
  const c1 = SR.childRequestFor({ request: base, task: { task: 'tara' }, index: 0, model: 'm', mode: 'build', depth: 1 });
  const c2 = SR.childRequestFor({ request: base, task: { task: 'tara' }, index: 0, model: 'm', mode: 'build', depth: 1, runTag: 'x1' });
  check('çocuk isteği kök/üst/görev/deneme taşır',
    c1.run_id === 'root-run:sub1' && c1.chat_id === 'sohbet-1#sub1'
      && c1.task_id === 'task-root-run' && c1.root_run_id === 'root-run'
      && c1.parent_run_id === 'root-run' && c1.attempt === 1);
  check('tekil yürütme eki runId`ye eklenir', c2.run_id === 'root-run:sub1@x1'
    && RE.identityOf({ runId: c2.run_id }).rootRunId === 'root-run');
  const nested = SR.childRequestFor({ request: c2, task: { task: 'alt' }, index: 1, model: 'm', mode: 'build', depth: 2, runTag: 'x2' });
  check('torun isteği aynı kökü korur',
    nested.run_id === 'root-run:sub1@x1:sub2@x2' && nested.task_id === 'task-root-run'
      && nested.root_run_id === 'root-run' && nested.parent_run_id === 'root-run:sub1@x1' && nested.attempt === 1);
}
{
  // Ana koşunun defteri (gateway'in yaptığı iş) + ön plan çocuk koşusu.
  const parent = ledgerOf('sohbet-1', 'root-run');
  parent.emit('assistant_text', { text: 'alt ajana devrediyorum' });
  parent.emit('done', { reason: 'subagents', steps: 0, tool_calls: 0 });

  const runChild = async ({ request, emit }) => {
    emit('assistant_text', { text: 'çocuk raporu' });
    emit('tool_call', { index: 0, id: 'g1', name: 'grep', arguments: '{"pattern":"a"}' });
    emit('tool_result', { id: 'g1', name: 'grep', output: 'a:1' });
    emit('done', { reason: 'finished', final_text: 'çocuk raporu', steps: 1, tool_calls: 1 });
    return { reason: 'finished', steps: 1, toolCalls: 1 };
  };
  const parallel = (fns) => Promise.all(fns.map((f) => f()));
  const baseReq = { chat_id: 'sohbet-1', run_id: 'root-run', workspace: ws, mode: 'build', model: 'm' };
  const runOnce = () => SR.runForeground({
    runAgent: runChild, parallel, provider: { id: 'p' }, request: baseReq,
    model: 'm', mode: 'build', tasks: [{ task: 'tara' }],
  });
  await runOnce();
  await runOnce(); // aynı ana koşunun İKİNCİ çocuğu: aynı dosyaya karışmamalı
  const runs = RE.listWorkspaceRuns(ws).filter((r) => r.rootRunId === 'root-run');
  const childRuns = runs.filter((r) => r.parentRunId === 'root-run' && r.taskId === 'task-root-run');
  check('iki çocuk koşusu AYRI dosyalara yazıldı', childRuns.length === 2,
    childRuns.map((r) => r.fileId).join(','));
  const uniqRunIds = new Set(childRuns.map((r) => r.runId));
  check('her çocuğun KENDİ runId`si var', uniqRunIds.size === 2 && childRuns.every((r) => /@/.test(r.runId)),
    [...uniqRunIds].join(' | '));
  const childFiles = [...new Set(childRuns.map((r) => r.file))];
  let seqOk = true; let identityOk = true;
  for (const f of childFiles) {
    const recs = readLines(f);
    const seqs = recs.map((x) => x.seq);
    if (!seqs.every((s, i) => s === i + 1)) seqOk = false;
    if (!recs.every((x) => x.rootRunId === 'root-run' && x.parentRunId === 'root-run'
      && x.taskId === 'task-root-run' && x.attempt === 1)) identityOk = false;
  }
  check('her çocuk dosyası kendi 1..N seq`sine sahip (karışma yok)', seqOk);
  check('çocuk satırları kök/üst/görev/deneme taşır', identityOk);
  const desc = RE.replayProject({ file: childFiles[0] }).run;
  check('çocuk okuma özeti: kök görev + üst + attempt + adım',
    desc.taskId === 'task-root-run' && desc.rootRunId === 'root-run'
      && desc.parentRunId === 'root-run' && desc.attempt === 1 && desc.steps.length === 1);
}

// ── 5. deneme artışı: eski kayıtlar korunur ────────────────────────────────
section('deneme');
{
  const l1 = ledgerOf('sohbet-1', 'run-attempt-1', { taskId: 'task-x', rootRunId: 'run-attempt-1', attempt: 1 });
  l1.emit('assistant_text', { text: '1. deneme' });
  l1.emit('done', { reason: 'error', steps: 0, tool_calls: 0 });
  const before = fs.readFileSync(l1.file);
  const beforeHash = sha(before);

  const l2 = ledgerOf('sohbet-1', 'run-attempt-2', { taskId: 'task-x', rootRunId: 'run-attempt-1', attempt: 2 });
  l2.emit('assistant_text', { text: '2. deneme' });
  l2.emit('done', { reason: 'finished', steps: 0, tool_calls: 0 });
  const after = fs.readFileSync(l1.file);
  check('1. denemenin dosyası BAYT BAYT değişmedi', sha(after) === beforeHash,
    `${beforeHash.slice(0, 12)} → ${sha(after).slice(0, 12)}`);
  check('1. deneme kayıtları duruyor (silinmedi)', readLines(l1.file).length === 2
    && readLines(l1.file)[0].payload.text === '1. deneme');
  const recs2 = readLines(l2.file);
  check('2. deneme yeni runId + attempt=2 + aynı görev/kök',
    recs2.every((x) => x.runId === 'run-attempt-2' && x.attempt === 2
      && x.taskId === 'task-x' && x.rootRunId === 'run-attempt-1' && x.parentRunId === ''));
  const a1 = RE.describeRun(RE.replay({ file: l1.file }).events);
  const a2 = RE.describeRun(RE.replay({ file: l2.file }).events);
  check('okuma: iki deneme aynı taskId, farklı attempt',
    a1.taskId === a2.taskId && a1.attempt === 1 && a2.attempt === 2 && a1.runId !== a2.runId);
}

// ── 6. adım sırası (seq korunur, turn taşınır) ─────────────────────────────
section('adım sırası');
{
  const l = ledgerOf('sohbet-1', 'run-steps');
  l.emit('tool_call', { index: 0, id: 's1', name: 'read_file', arguments: '{}' });
  l.emit('usage', { input_tokens: 1, output_tokens: 1 }); // seq tüketir, diske yazılmaz
  l.emit('tool_result', { id: 's1', name: 'read_file', output: 'ok' });
  l.emit('tool_call', { index: 0, id: 's2', name: 'write_file', arguments: '{}' });
  l.emit('tool_result', { id: 's2', name: 'write_file', output: 'ok' });
  l.emit('tool_call', { index: 0, id: 's3', name: 'bash', arguments: '{}' });
  l.emit('tool_result', { id: 's3', name: 'bash', output: 'hata', is_error: true });
  // Bazı uçlar aynı çağrı kimliğini sonraki turda YENİDEN kullanır: sonuçtan
  // sonra gelen aynı id YENİ adım açmalı (eski adımı güncellememeli).
  l.emit('tool_call', { index: 0, id: 's1', name: 'grep', arguments: '{}' });
  l.emit('tool_result', { id: 's1', name: 'grep', output: 'x' });
  const r = RE.replay({ file: l.file });
  const steps = RE.stepsOf(r.events);
  check('adımlar seq sırasıyla: read → write → bash → grep',
    steps.length === 4 && steps[0].tool === 'read_file' && steps[1].tool === 'write_file'
      && steps[2].tool === 'bash' && steps[3].tool === 'grep',
    steps.map((s) => s.tool).join(','));
  check('adım numarası görüntüleme içindir, seq KORUNUR',
    steps.map((s) => s.step).join(',') === '1,2,3,4'
      && steps.map((s) => s.seq).join(',') === '1,4,6,8');
  check('durum ve turn taşınır', steps[0].status === 'ok' && steps[2].status === 'error'
    && steps[3].status === 'ok' && steps.every((s) => s.turn === 0));
  check('describeRun aynı sıralı listeyi verir',
    JSON.stringify(RE.describeRun(r.events).steps) === JSON.stringify(steps));
  const turns = ledgerOf('sohbet-1', 'run-turns');
  turns.emit('tool_call', { index: 0, id: 't1', name: 'read_file', arguments: '{}' });
  turns.emit('done', { reason: 'finished', steps: 1, tool_calls: 1 });
  const t2 = ledgerOf('sohbet-1', 'run-turns-2', { turn: 3 });
  // Ayrı koşu; aynı defteri kirletmez. Amaç: turn alanının satırdan okunması.
  t2.emit('tool_call', { index: 0, id: 't2', name: 'grep', arguments: '{}' });
  const t2r = RE.replay({ file: t2.file });
  check('turn satırdan gelir', RE.stepsOf(t2r.events)[0].turn === 3);
}

// ── 7. CLI: aynı defter, ağ geçidi yok ─────────────────────────────────────
section('CLI');
{
  const cliWs = path.join(tmpRoot, 'cli-ws');
  const dataDir = path.join(tmpRoot, 'cli-data');
  fs.mkdirSync(cliWs, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const l = RE.createLedger({ root: cliWs, chatId: 'sohbet-cli', runId: 'run-cli' });
  l.emit('assistant_text', { text: 'okuyorum' });
  l.emit('tool_call', { index: 0, id: 'c1', name: 'read_file', arguments: '{"path":"a.txt"}' });
  l.emit('tool_result', { id: 'c1', name: 'read_file', output: 'ok', display: 'a.txt' });
  l.emit('tool_call', { index: 0, id: 'c2', name: 'write_file', arguments: '{"path":"b.txt"}' });
  l.emit('tool_result', { id: 'c2', name: 'write_file', output: 'yazıldı', display: 'b.txt' });
  l.emit('cost', { usd: 0.0123, tokens: { total: 42 } });
  l.emit('done', { reason: 'finished', steps: 2, tool_calls: 2 });

  const env = { ...process.env, REMONA_USER_DATA: dataDir, NO_COLOR: '1' };
  const bin = path.join(appDir, 'bin', 'remona.js');
  const runCli = (args) => execFileSync(process.execPath, [bin, ...args], {
    cwd: appDir, env, encoding: 'utf8', timeout: 60000,
  });
  const listOut = runCli(['runs', '--dir', cliWs, '--json']);
  const rows = listOut.trim().split(/\r?\n/).filter(Boolean).map((x) => JSON.parse(x));
  check('CLI runs: koşu listelendi (JSON)',
    rows.length === 1 && rows[0].runId === 'run-cli' && rows[0].chatId === 'sohbet-cli'
      && rows[0].taskId === 'task-run-cli' && rows[0].attempt === 1);
  const detailOut = runCli(['run', 'run-cli', '--dir', cliWs, '--json']);
  const detail = JSON.parse(detailOut.trim().split(/\r?\n/).filter(Boolean).pop());
  check('CLI run: kimlik + durum + adım sırası',
    detail.runId === 'run-cli' && detail.taskId === 'task-run-cli'
      && detail.rootRunId === 'run-cli' && detail.attempt === 1
      && detail.state === 'in_review'
      && detail.steps.length === 2 && detail.steps[0].tool === 'read_file' && detail.steps[1].tool === 'write_file');
  check('CLI run: projeksiyon özeti (parça/araç/sonuç/maliyet)',
    detail.projection.parts === 3 && detail.projection.tools === 2
      && detail.projection.done.reason === 'finished'
      && Math.abs(detail.projection.cost.usd - 0.0123) < 1e-9);
  const human = runCli(['run', 'run-cli', '--dir', cliWs]);
  check('CLI run: insan çıktısı görev/deneme/adımları yazar',
    /görev: task-run-cli/.test(human) && /deneme: 1/.test(human)
      && /1\. read_file/.test(human) && /2\. write_file/.test(human), human.slice(0, 200));
  // Sohbet süzgeci konumsal: yanlış sohbet boş liste verir.
  const other = runCli(['runs', 'baska-sohbet', '--dir', cliWs, '--json']);
  check('CLI runs: sohbet süzgeci', other.trim() === '', other.trim());
  // v1 dosya CLI`dan okunur.
  const v1file = path.join(cliWs, '.remona', 'runs', 'eski', 'run-eski.jsonl');
  fs.mkdirSync(path.dirname(v1file), { recursive: true });
  fs.writeFileSync(v1file, [
    JSON.stringify({ v: 1, runId: 'run-eski', chatId: 'eski', seq: 1, at: 1, turn: 0, type: 'done', payload: { reason: 'aborted' } }),
  ].join('\n') + '\n', 'utf8');
  const v1out = runCli(['run', 'run-eski', '--dir', cliWs, '--json']);
  const v1 = JSON.parse(v1out.trim().split(/\r?\n/).filter(Boolean).pop());
  check('CLI run: v1 dosya türetilmiş kimlikle okunur',
    v1.legacy === true && v1.taskId === 'task-run-eski' && v1.rootRunId === 'run-eski'
      && v1.attempt === 1 && v1.state === 'cancelled');
  // Komut, ağ geçidini AÇMADAN okur: CLI kaynağında replayProject/listWorkspaceRuns.
  const cliSrc = fs.readFileSync(path.join(appDir, 'cli', 'commands.js'), 'utf8');
  check('CLI ayrı ayrıştırıcı yazmıyor (run-events yeniden kullanılıyor)',
    /runEvents\.replayProject\(/.test(cliSrc) && /runEvents\.(listWorkspaceRuns|listRuns)\(/.test(cliSrc)
      && !/JSON\.parse\(line\)/.test(cliSrc));
}

// ── temizlik ───────────────────────────────────────────────────────────────
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
