#!/usr/bin/env node
// F3 KAPISI — kalıcı koşu olay defteri ve replay (Electron'suz, ağsız).
//
// NE ÖLÇER:
// 1. DEFTER — 30 olaylık bir koşu diske yazılır: satır sayısı KALICI tip
//    sayısına eşit, `seq` monoton ve tekil, GEÇİCİ tipler (delta/progress/
//    usage) diskte yok ama aynı süreçte bellek kuyruğunda TTL kadar duruyor.
// 2. REPLAY — defterden kurulan projeksiyon CANLI koşunun çizelgesiyle DERİN
//    EŞİT. Bu, iki ayrı uygulamayı karşılaştırmaz: canlı yol da replay de
//    `reduce`'ten geçer (tek uygulama). Ölçülen şey defterin SADAKATİDİR —
//    kırpma, ayıklama ve sıralama projeksiyonu bozmamalı.
// 3. DAYANIKLILIK — bozuk/kesik satır koşuyu ÖLDÜRMEZ; satırlar karışsa bile
//    sıra `seq`'ten kurulur (Claude JSONL kuralı, migrate.js:149).
// 4. SINIRLAR — çıktı kırpması canlı kırpmayla aynı metni üretir ve YAPIŞKAN
//    (replay ikinci kez kırpmaz); büyük argüman kırpılmaz; satır tavanı aşımı
//    SESSİZ değil (işaret satırı).
// 5. BAĞLAMA — gateway `send` deftere yazar, `/v1/agent/events` replay sunar,
//    renderer çizelgeyi `reduce` ile kurar ve run-events.js app.js'ten ÖNCE
//    yüklenir.
//
// Kullanım: node tools/runevents-check.mjs [--app <dizin>]
//   Duyarlılık kanıtı için tek dosya geçersiz kılmaları:
//     --revents=…  --appjs=…  --html=…  --gw=…
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const appFlag = argv.indexOf('--app');
const baseDir = appFlag >= 0 && argv[appFlag + 1]
  ? path.resolve(argv[appFlag + 1])
  : path.resolve(import.meta.dirname, '..');

const optPath = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return path.resolve(hit ? hit.slice(name.length + 3) : fallback);
};
const rePath = optPath('revents', path.join(baseDir, 'providers', 'run-events.js'));
const appPath = optPath('appjs', path.join(baseDir, 'renderer', 'app.js'));
const htmlPath = optPath('html', path.join(baseDir, 'renderer', 'index.html'));
const gwPath = optPath('gw', path.join(baseDir, 'providers', 'gateway.js'));

const RE = require(rePath);
const appSrc = fs.readFileSync(appPath, 'utf8');
const htmlSrc = fs.readFileSync(htmlPath, 'utf8');
const gwSrc = fs.readFileSync(gwPath, 'utf8');

let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log(`PASS ${name}`); return; }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
};
const section = (t) => console.log(`— ${t} —`);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-f3-'));
const chatId = 'sohbet-1';
const runId = 'kosu-1';

// ── 1. koşu betiği: gerçek bir turun olay dizisi (30 olay) ──────────────────
const EV = [];
const add = (type, payload) => EV.push({ type, payload });
add('reasoning', { text: 'Önce dosyayı okuyacağım.' });
add('assistant_text', { text: 'Dosyayı okuyorum.' });
add('tool_call_delta', { index: 0, id: 'c1', name: 'read_file', args: '{"path":' });
add('tool_call_delta', { index: 0, args: '"a.txt"}' });
add('tool_call', { index: 0, id: 'c1', name: 'read_file', arguments: '{"path":"a.txt"}' });
add('tool_call_progress', { id: 'c1', chunk: 'satır 1\n', seq: 1 });
add('tool_result', { id: 'c1', name: 'read_file', output: 'satır 1\nsatır 2\n', display: 'a.txt', is_error: false });
add('assistant_text', { text: 'Şimdi yazacağım.' });
add('tool_call_delta', { index: 0, id: 'c2', name: 'write_file', args: '{"path":"b.txt",' });
add('tool_call_delta', { index: 0, args: '"content":"merhaba"}' });
add('tool_call', { index: 0, id: 'c2', name: 'write_file', arguments: '{"path":"b.txt","content":"merhaba"}' });
add('tool_result', { id: 'c2', name: 'write_file', output: 'yazıldı', display: 'b.txt', is_error: false });
add('reasoning', { text: 'Şimdi arıyorum.' });
add('tool_call_delta', { index: 0, id: 'c3', name: 'grep', args: '{"pattern":"mer' });
add('tool_call_delta', { index: 0, args: 'haba"}' });
add('tool_call', { index: 0, id: 'c3', name: 'grep', arguments: '{"pattern":"merhaba"}' });
add('tool_result', { id: 'c3', name: 'grep', output: 'b.txt:1:merhaba', display: '', is_error: false });
// İndeks her model turunda 0'a döner: kimlik taşıyan yeni çağrı YENİ kart açar,
// önceki karta parça eklemez (regresyon: write argümanları grep kartına sızdı).
add('tool_call', { index: 0, id: 'c4', name: 'bash', arguments: '{"command":"echo hi"}' });
add('tool_result', { id: 'c4', name: 'bash', output: 'hi\n', display: 'echo hi', is_error: false, outputFile: '.remona/tool-output/x.txt' });
// B02: yapılandırılmış test sonucu defterden yeniden kurulan kartta KALMALI
// (B06 sonuç kartı yenilemeden sonra da kanıtı gösterebilsin).
EV[EV.length - 1].payload.testResult = {
  kind: 'test', runner: 'node-script', testsRun: 2, passed: 2, failed: 0, skipped: 0,
  parseable: true, exitCode: 0, evidence: 'pass', reason: '',
};
add('tool_batch', { toolCallIds: ['c3', 'c4'], successCount: 2, errorCount: 0 });
add('assistant_text', { text: 'Bitirdim.' });
add('usage', { input_tokens: 10, output_tokens: 20 });
add('step', { n: 1 });
add('retry', { attempt: 1, reason: '503' });
add('sources', { list: [{ title: 'x', url: 'https://example.com' }] });
add('collab', { reason: 'claim', agent: 'a' });
add('fs_changed', { file: 'b.txt' });
add('guardian_warn', { message: 'dikkat' });
add('cost', { usd: 0.01, tokens: 30 });
add('done', { reason: 'finished', steps: 3, tool_calls: 4, duration_ms: 1234 });

// Sözleşme listeleri KAPIDA sabittir, üründen hesaplanmaz: `isTransient` bozulursa
// "beklenen" de onunla birlikte kayar ve iddia totoloji olur (kapı yeşil kalırdı).
const CONTRACT_TRANSIENT = ['tool_call_delta', 'tool_call_progress', 'usage'];
const PART_EVENTS = ['reasoning', 'assistant_text', 'tool_call', 'tool_call_delta', 'tool_result', 'tool_batch', 'subagents'];
const transientCount = EV.filter((e) => CONTRACT_TRANSIENT.indexOf(e.type) >= 0).length;
const expectedPersistent = EV.length - transientCount;

// ── 2. canlı koşu: aynı olaylar `reduce` ile (tek uygulama) ────────────────
const live = RE.freshState();
for (const ev of EV) RE.reduce(live, ev, { live: true });

// ── 3. defter: aynı olaylar diske ──────────────────────────────────────────
const ledger = RE.createLedger({ root: tmpRoot, chatId, runId });
for (const ev of EV) ledger.emit(ev.type, ev.payload);

const lines = fs.readFileSync(ledger.file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
const replay = RE.replay({ root: tmpRoot, chatId, runId });
const proj = RE.project(replay.events);

// Oturuma özgü damgalar ve defterde TUTULMAYAN görsel kareler dışında
// karşılaştırılır (sözleşme 2b: görseller base64'tür, defterde yoktur).
const comparable = (parts) => RE.stable(parts).map((p) => {
  const o = Object.assign({}, p);
  delete o.images;
  delete o.imagesDropped;
  return o;
});

section('defter');
check('defter: geçici tip sözleşmesi ürünle aynı',
  JSON.stringify(RE.TRANSIENT_TYPES.slice().sort()) === JSON.stringify(CONTRACT_TRANSIENT.slice().sort()),
  `ürün=${RE.TRANSIENT_TYPES.join(',')}`);
{
  const card = proj.parts.find((p) => p.kind === 'tool' && p.id === 'c4');
  check('defter: tool kartı B02 testResult kaydını taşır (yeniden kurulumda kanıt)',
    !!(card && card.testResult && card.testResult.evidence === 'pass' && card.testResult.passed === 2),
    JSON.stringify(card && card.testResult));
}
check(`defter: satır sayısı = kalıcı tip sayısı (${expectedPersistent}/${EV.length})`,
  lines.length === expectedPersistent, `satır=${lines.length} beklenen=${expectedPersistent}`);
check('defter: geçici tipler diskte YOK',
  lines.every((l) => !RE.isTransient(l.type)),
  lines.filter((l) => RE.isTransient(l.type)).map((l) => l.type).join(','));
// `seq` koşunun TÜM olaylarını sayar; geçici tipler numarayı TÜKETİR ama
// diske yazılmaz — bu yüzden dosyada BOŞLUK olması doğrudur ve boşluk sayısı
// geçici olay sayısına eşit olmalıdır (aksi hâlde sessizce olay düşüyor).
{
  const seqs = lines.map((l) => l.seq);
  const increasing = seqs.every((s, i) => i === 0 || s > seqs[i - 1]);
  const unique = new Set(seqs).size === seqs.length;
  const missing = EV.length - seqs.length;
  check('defter: seq monoton, tekil ve boşluklar geçici olaylardan',
    increasing && unique && missing === transientCount,
    `artan=${increasing} tekil=${unique} boşluk=${missing}/${transientCount}`);
}
{
  // Disktekiler TEK BAŞINA yetmez: geçici olaylar da numara tüketir. Koşunun
  // TAMAMI (disk + bellek kuyruğu) 1..N'i boşluksuz ve tekille kaplamalı.
  const all = lines.map((l) => l.seq).concat(ledger.liveTail().map((r) => r.seq));
  const uniq = new Set(all).size === all.length;
  const covers = all.length === EV.length
    && Math.min.apply(null, all) === 1 && Math.max.apply(null, all) === EV.length;
  check('defter: seq KOŞUNUN TÜM olaylarını sayar (disk + bellek kuyruğu)',
    uniq && covers,
    `tekil=${uniq} kapsam=${all.length}/${EV.length} min=${Math.min.apply(null, all)} max=${Math.max.apply(null, all)}`);
}
check('defter: kayıt alanları tam',
  lines.every((l) => l.v === RE.SCHEMA && l.runId === runId && l.chatId === chatId && l.turn === 0
    && typeof l.at === 'number' && typeof l.type === 'string' && l.payload !== undefined));
check('defter: dosya yolu çalışma alanı altında (dizin geçişi yok)',
  ledger.file.startsWith(path.join(tmpRoot, '.remona', 'runs'))
  && RE.runFile(tmpRoot, '../../kacis', 'x').indexOf('..' + path.sep) < 0);

section('replay');
check('replay: projeksiyon canlı çizelgeye DERİN EŞİT',
  JSON.stringify(comparable(proj.parts)) === JSON.stringify(comparable(live.parts)),
  `canlı=${JSON.stringify(comparable(live.parts)).slice(0, 160)}`);
check('replay: meta (done/cost) eşit',
  JSON.stringify(proj.meta) === JSON.stringify(live.meta),
  `canlı=${JSON.stringify(live.meta)} defter=${JSON.stringify(proj.meta)}`);
check('replay: iki kez aynı sonuç (idempotent)',
  JSON.stringify(RE.project(replay.events).parts) === JSON.stringify(proj.parts));
check('replay: kart sayısı ve türleri korunur',
  proj.parts.length === live.parts.length
  && proj.parts.filter((p) => p.kind === 'tool').length === 4
  && proj.parts.filter((p) => p.kind === 'reasoning').length === 2,
  `parça=${proj.parts.length} araç=${proj.parts.filter((p) => p.kind === 'tool').length}`);

section('dayanıklılık');
{
  const file = RE.runFile(tmpRoot, chatId, 'bozuk');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const good = lines.slice(0, 5).map((l) => JSON.stringify(l)).join('\n') + '\n';
  // Bozuk satır + kesik JSON + geçerli kuyruk: ayrıştırıcı 2 satırı atlar,
  // 6 geçerli olayı korur (koşu ölmez).
  fs.writeFileSync(file, good + '{bozuk json\n' + '{"v":1,"type":"tool_result","payl\n'
    + JSON.stringify({ v: 1, runId: 'bozuk', chatId, seq: 6, at: 1, turn: 0, type: 'done', payload: { reason: 'x' } }) + '\n', 'utf8');
  const r = RE.replay({ root: tmpRoot, chatId, runId: 'bozuk' });
  check('bozuk satır koşuyu öldürmez (atlanır, sayılır)', r.events.length === 6 && r.skippedLines === 2,
    `olay=${r.events.length} atlanan=${r.skippedLines}`);
}
{
  // Satırlar KARIŞIK yazılsa bile sıra `seq`'ten kurulur.
  const file = RE.runFile(tmpRoot, chatId, 'karisik');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const shuffled = lines.slice(0, 6).reverse();
  fs.writeFileSync(file, shuffled.map((l) => JSON.stringify({ ...l, runId: 'karisik' })).join('\n') + '\n', 'utf8');
  const r = RE.replay({ root: tmpRoot, chatId, runId: 'karisik' });
  const seqs = r.events.map((e) => e.seq);
  check('karışık satır sırası seq ile düzeltilir',
    seqs.every((s, i) => i === 0 || s > seqs[i - 1]), seqs.join(','));
}
{
  // Bellek kuyruğu: geçici olaylar diskte yok ama aynı süreçte TTL kadar var.
  let clock = 1000;
  const mem = RE.createLedger({ root: tmpRoot, chatId, runId: 'bellek', now: () => clock });
  mem.emit('tool_call_delta', { index: 0, id: 'm1', name: 'read_file', args: '{"a' });
  mem.emit('assistant_text', { text: 'kalıcı' });
  const inside = mem.liveTail();
  clock += RE.TRANSIENT_TTL_MS + 1000;
  const expired = mem.liveTail();
  check('bellek kuyruğu: geçici olay TTL içinde okunur, sonra düşer',
    inside.length === 1 && inside[0].type === 'tool_call_delta' && expired.length === 0,
    `içinde=${inside.length} sonra=${expired.length}`);
  check('bellek kuyruğu: geçici olay diske yazılmadı',
    mem.stats.written === 1 && mem.stats.skippedTransient === 1,
    `yazılan=${mem.stats.written} geçici=${mem.stats.skippedTransient}`);
}

section('sınırlar');
{
  // Defter, ÇIKTI alanını renderer'ın kırpmasıyla AYNI kuralla saklamalı:
  // genel dize tavanı (LINE_CLIP) ile kırpılırsa replay metni canlıdan ayrışır.
  const long = 'Z'.repeat(RE.OUTPUT_CLIP + 100);
  const kept = RE.sanitizePayload({ output: long, other: long }, 0);
  check('defter: çıktı alanı canlı kırpmayla saklanır (genel tavanla değil)',
    kept.output === RE.clipOutput(long) && kept.other.length > RE.OUTPUT_CLIP,
    `çıktı=${kept.output.length} diğer=${kept.other.length}`);
}
{
  const big = 'A'.repeat(RE.OUTPUT_CLIP + 5000);
  const once = RE.clipOutput(big);
  const twice = RE.clipOutput(once);
  check('çıktı kırpması: canlı tavanla aynı ve YAPIŞKAN',
    once.length === RE.OUTPUT_CLIP + '\n… (kısaltıldı)'.length
    && once.endsWith('\n… (kısaltıldı)') && twice === once,
    `uzunluk=${once.length}`);
}
{
  // Yapışkanlık TAVANLA sınırlı olmalı: sonu işaretle biten ama uzun olan
  // içerik kırpmayı atlamamalı (yoksa defter satır tavanı sessizce aşılır).
  const tricky = 'Q'.repeat(RE.OUTPUT_CLIP + 50) + '\n… (kısaltıldı)';
  const out = RE.clipOutput(tricky);
  check('çıktı kırpması: yapışkanlık tavanla sınırlı (uzun içerik kırpmayı ATLAMAZ)',
    out.length <= RE.OUTPUT_CLIP + '\n… (kısaltıldı)'.length,
    `uzunluk=${out.length}`);
}
{
  // Büyük argüman kırpılmaz: canlı çizelge argümanı tam tutar, defter de tutmalı.
  const body = 'x'.repeat(30000);
  const l2 = RE.createLedger({ root: tmpRoot, chatId, runId: 'buyukarg' });
  l2.emit('tool_call', { index: 0, id: 'w1', name: 'write_file', arguments: JSON.stringify({ path: 'c.txt', content: body }) });
  const r2 = RE.replay({ root: tmpRoot, chatId, runId: 'buyukarg' });
  const card = r2.events.length ? RE.project(r2.events).parts.find((p) => p.kind === 'tool') : null;
  check('büyük argüman defterde kırpılmaz', !!card && String(card.args).indexOf(body) >= 0,
    card ? `argüman uzunluğu=${String(card.args).length}` : 'kart yok');
}
{
  // Satır tavanı sessiz değil: tek olay tavanı aşarsa işaret satırı yazılır.
  const l3 = RE.createLedger({ root: tmpRoot, chatId, runId: 'tavan' });
  const many = {};
  for (let i = 0; i < 6; i += 1) many['k' + i] = 'B'.repeat(200000);
  l3.emit('tool_result', Object.assign({ id: 'x', name: 'y' }, many));
  const written = fs.readFileSync(l3.file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const last = written[written.length - 1];
  check('satır tavanı aşımı SESSİZ değil (işaret satırı)',
    written.length === 1 && last.payload && last.payload.truncated === true,
    `satır=${written.length} payload=${JSON.stringify(last.payload).slice(0, 80)}`);
}
{
  // Görseller deftere girmez (base64): kart yeniden kurulunca görselsiz olur.
  const l4 = RE.createLedger({ root: tmpRoot, chatId, runId: 'gorsel' });
  l4.emit('tool_result', { id: 's1', name: 'browser', output: 'ok', images: ['data:image/png;base64,AAAA'] });
  const txt = fs.readFileSync(l4.file, 'utf8');
  const r4 = RE.replay({ root: tmpRoot, chatId, runId: 'gorsel' });
  const card4 = RE.project(r4.events).parts.find((p) => p.kind === 'tool');
  check('görsel kareler defterde YOK, sayısı bildirilir',
    txt.indexOf('base64') < 0 && card4 && card4.images === undefined && card4.imagesDropped === 1,
    txt.indexOf('base64') < 0 ? 'kart=' + JSON.stringify(card4 && card4.imagesDropped) : 'base64 sızdı');
}
{
  // Defter "en iyi çaba": çalışma alanı yoksa sessizce kapalı, fırlatmaz.
  let threw = false;
  try {
    const l5 = RE.createLedger({ root: '', chatId: 'x', runId: 'y' });
    l5.emit('assistant_text', { text: 'a' });
    if (l5.stats.written !== 0) threw = true;
  } catch { threw = true; }
  check('defter kapalıyken (kök yok) fırlatmaz', threw === false);
}

section('bağlama');
{
  const iHtml = htmlSrc.indexOf('src="../providers/run-events.js"');
  const iApp = htmlSrc.indexOf('src="app.js"');
  check('renderer: run-events.js app.js\'ten ÖNCE yüklenir', iHtml > 0 && iApp > 0 && iHtml < iApp,
    `run-events=${iHtml} app=${iApp}`);
}
check('renderer: çizelgeyi `reduce` kuruyor (tek uygulama)',
  /const runEvents = window\.RemonaRunEvents/.test(appSrc));
{
  // Sabit SAYI iddiası duyarsızdı (bir çağrı silinse de taban tutuyordu).
  // Ölçülen sözleşme: PARÇA üreten her olayın kendi `case` gövdesi `reduce`
  // çağırmalı ve çizelgeyi AYRICA mutasyona uğratmamalı.
  const src = appSrc.split(/\r?\n/);
  const start = src.findIndex((l) => /switch \(ev\.event\)/.test(l));
  let depth = 0; let started = false; let end = src.length;
  for (let i = start; i >= 0 && i < src.length; i += 1) {
    for (const ch of src[i]) { if (ch === '{') { depth += 1; started = true; } else if (ch === '}') depth -= 1; }
    if (started && depth === 0) { end = i + 1; break; }
  }
  const marks = [];
  for (let i = start; i < end; i += 1) {
    const m = src[i].match(/^\s*case '([a-z_]+)':/);
    if (m) marks.push({ name: m[1], at: i });
  }
  const missing = [];
  const mutating = [];
  PART_EVENTS.forEach((name) => {
    const k = marks.findIndex((x) => x.name === name);
    if (k < 0) { missing.push(name + '(case yok)'); return; }
    const body = src.slice(marks[k].at, k + 1 < marks.length ? marks[k + 1].at : end).join('\n');
    if (!/runEvents\.reduce\(/.test(body)) missing.push(name);
    if (/msg\.timeline\.push\(/.test(body) || /\.args \+= /.test(body)) mutating.push(name);
  });
  check('renderer: PARÇA üreten her olay tek uygulamadan (reduce) geçer',
    start >= 0 && missing.length === 0 && mutating.length === 0,
    `reduce yok=${missing.join(',') || '-'} ayrık mutasyon=${mutating.join(',') || '-'}`);
}
check('renderer: ayrık çizelge mutasyonları KALMADI',
  !/item\.args \+= j\.args/.test(appSrc)
  && !/item\.output = clipOutput\(j\.output/.test(appSrc)
  && !/last\.kind === 'text'\) last\.text \+=/.test(appSrc));
check('gateway: send deftere yazıyor (tek nokta)',
  /ledger\.emit\(event, payload\)/.test(gwSrc) && /runEvents\.createLedger\(/.test(gwSrc));
check('gateway: replay ucu var (/v1/agent/events)',
  gwSrc.indexOf("'/v1/agent/events'") >= 0 && /runEvents\.(?:replayProject|replay)\(/.test(gwSrc)
  && /runEvents\.listRuns\(/.test(gwSrc));
check('gateway: replay yanıtı kimlik + adım özetini taşır (B01)',
  /run:\s*r\.run/.test(gwSrc) && /steps:\s*r\.steps/.test(gwSrc) && /duplicates:\s*r\.duplicates/.test(gwSrc));
check('gateway: disk tavanı uygulanıyor (prune)',
  /runEvents\.pruneRuns\(/.test(gwSrc));
check('renderer: açılış kurtarması çizelgeyi defterden kuruyor',
  // ÇAĞRI biçimi aranır: yalnız tanımı kalmış bir fonksiyon kurtarma yapmaz.
  /restoreInterruptedFromLedger\(\)\.catch\(/.test(appSrc)
  && /msg\.meta\.runId = runId;/.test(appSrc)
  && /'\/v1\/agent\/events'/.test(appSrc));

// ── temizlik ───────────────────────────────────────────────────────────────
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
