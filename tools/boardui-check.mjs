#!/usr/bin/env node
// boardui-check.mjs — D05 "Görev panosunu sadeleştir" sözleşme denetimi.
//
// NEDEN: Pano satırı çalışma anında çizilir; hiçbir şey kırılmadan da bekleyen
// karar görünmez olabilir, engel nedeni renge düşebilir, 20 görev içinde karar
// klavyeyle bulunamaz ya da yürütücü olayı tüm listeyi yeniden çizebilir. Bu
// kapı D05 kabulünü KAYNAK + MODEL düzeyinde ölçer (ağ, tarayıcı, canlı süreç
// yok):
//
//   1) SATIR MODELİ — deriveBoard/deriveRow çıktısı {status, pendingDecision,
//      blocker:{kind,reason}, durationMs, owner} alanlarını taşır; D01–D03
//      durumları düz sözcüklere eşlenir (renk tek başına anlam taşımaz).
//   2) ENGEL ETİKETLERİ — dependency/conflict/resource/budget nedenleri insan
//      okur Türkçe etiket üretir; aynı etiket satır metninde görünür.
//   3) GRUP — "bekleyen karar" grubu HTML'de de İLK sıradadır.
//   4) KLAVYE — 20 görev fixture'ında belgelenen dizi (Alt+B → Enter → Esc →
//      Esc) panel keydown mantığının SAF simülasyonuyla yürütülür; bekleyen
//      kararın kimliği ve açılan/kapanan satır ADIM ADIM yazdırılır.
//   5) CANLI YAMA — node_waited/node_blocked/node_finished/node_serialized/
//      write_conflict_observed olayları YALNIZ hedef satırı değiştirir; diğer
//      satır nesneleri aynı kalır; panel olay yolunda tam çizim çağırmaz.
//   6) SÖZLÜK — yeni metinler en--dynamic.js'te (EN) vardır.
//
// Kullanım: node tools/boardui-check.mjs [--quiet]
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const T = require(path.join(ROOT, 'renderer', 'team-panel.js'));
const teamSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'team-panel.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8');

const quiet = process.argv.includes('--quiet');
let pass = 0;
const fails = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    if (!quiet) console.log('  PASS  ' + label);
    return;
  }
  fails.push(label);
  console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
}

// ── 20 görev fixture'ı ──────────────────────────────────────────────────────
// Tek "bekleyen karar" bilinçli olarak ORTADA (task-17): kullanıcı 20 satırı
// gözle taramak zorunda kalmamalı; klavye onu tek adımda bulmalı.
function fixture() {
  const tasks = [];
  for (let i = 1; i <= 20; i += 1) {
    const t = {
      id: 'task-' + i,
      subject: 'Görev ' + i,
      status: 'pending',
      owner: null,
      dependsOn: [],
      writeScopes: [],
      revision: 1,
      createdAt: 1000 * i,
      updatedAt: 2000 * i,
    };
    if (i === 1) { t.status = 'in_progress'; t.owner = 'ajan-a'; t.startedAt = 1000; }
    else if (i === 2) { t.status = 'waiting'; t.waitReason = 'memory'; t.waitValue = 900; t.waitLimit = 800; }
    else if (i === 3) { t.status = 'blocked'; t.blockedBy = 'task-1'; t.blockedState = 'in_progress'; t.blockReason = 'bağımlı iş sürüyor'; }
    else if (i === 4) { t.status = 'failed'; t.startedAt = 1000; t.endedAt = 5000; }
    else if (i === 5) { t.status = 'cancelled'; t.startedAt = 1000; t.endedAt = 6000; }
    else if (i === 6) { t.status = 'waiting'; t.waitReason = 'budget'; t.waitValue = 0; t.waitLimit = 5; }
    else if (i === 7) { t.status = 'pending'; t.dependsOn = ['task-1']; }
    else if (i === 11) { t.status = 'in_progress'; t.owner = 'ajan-b'; t.startedAt = 10000; t.conflictReasons = ['same_file', 'generated']; }
    else if (i === 17) { t.status = 'pending'; t.awaitingApproval = true; t.decisionText = 'Yayın planını onayla'; }
    else if (i === 19) { t.status = 'in_progress'; t.owner = 'ajan-c'; t.startedAt = 12000; }
    else if (i === 20) { t.status = 'completed'; t.owner = 'ajan-d'; t.startedAt = 1000; t.endedAt = 9000; }
    tasks.push(t);
  }
  return {
    ok: true,
    workspace: 'C:/ws',
    tasks,
    warnings: [{ a: 'task-11', b: 'task-19', pathA: 'src/a.js', pathB: 'src/a.js' }],
    limits: { maxTasks: 256, subjectChars: 200, dependsOnMax: 32 },
  };
}

const NOW = 60000;
const board = T.deriveBoard(fixture(), NOW);
const rows = board.rows;
const byId = (id) => rows.find((r) => r.id === id) || null;
const pendingId = 'task-17';

// ── 1) satır modeli sözleşmesi ─────────────────────────────────────────────
ok(board.ok === true && board.empty === false, 'pano türetildi', JSON.stringify({ ok: board.ok, empty: board.empty }));
ok(rows.length === 20, '20 görev fixture: satır sayısı 20', rows.length);
ok(board.counts.total === 20 && board.counts.pendingDecision === 1,
  'sayaçlar: total 20, bekleyen karar 1', JSON.stringify(board.counts));

const requiredFields = ['status', 'pendingDecision', 'blocker', 'durationMs', 'owner'];
for (const row of rows) {
  const missing = requiredFields.filter((k) => !(k in row));
  ok(missing.length === 0, 'satır ' + row.id + ': sözleşme alanları tam', missing.join(','));
  ok(row.blocker && typeof row.blocker === 'object' && typeof row.blocker.kind === 'string' && typeof row.blocker.reason === 'string',
    'satır ' + row.id + ': blocker {kind, reason} biçimli', JSON.stringify(row.blocker));
  ok(typeof row.status === 'string' && row.status.length > 0, 'satır ' + row.id + ': status metni', row.status);
  ok(typeof row.pendingDecision === 'boolean', 'satır ' + row.id + ': pendingDecision boolean', row.pendingDecision);
  ok(row.durationMs === null || Number.isFinite(row.durationMs), 'satır ' + row.id + ': durationMs sayı ya da null', row.durationMs);
  ok(typeof row.owner === 'string', 'satır ' + row.id + ': owner metni', row.owner);
}

const pendingRow = byId(pendingId);
ok(!!pendingRow && pendingRow.pendingDecision === true, 'task-17 bekleyen karar işaretli', pendingRow && pendingRow.pendingDecision);
ok(pendingRow && pendingRow.statusLabel === 'onay bekliyor', 'bekleyen kararın etiketi "onay bekliyor"', pendingRow && pendingRow.statusLabel);
ok(pendingRow && pendingRow.decisionText === 'Yayın planını onayla', 'karar metni satıra taşındı', pendingRow && pendingRow.decisionText);
ok(rows.filter((r) => r.pendingDecision).length === 1, 'tek bekleyen karar (gürültü yok)');

// Durum → düz sözcük eşlemesi (D01/D03).
const labelCases = [
  ['task-1', 'sürüyor'],
  ['task-2', 'kaynak bekliyor'],
  ['task-3', 'engellendi'],
  ['task-4', 'başarısız'],
  ['task-5', 'durduruldu'],
  ['task-20', 'bitti'],
];
for (const [id, want] of labelCases) {
  const row = byId(id);
  ok(row && row.statusLabel === want, id + ' düz sözcük: ' + want, row && row.statusLabel);
}

// Süre ve sorumlu satırda.
const runRow = byId('task-1');
ok(runRow && runRow.durationMs === NOW - 1000 && runRow.durationText === 'geçen 59 sn',
  'süren görevde geçen süre hesaplandı', runRow && runRow.durationText + ' / ' + runRow.durationMs);
ok(runRow && runRow.owner === 'ajan-a' && runRow.ownerText === 'sahip: ajan-a', 'sorumlu satırda', runRow && runRow.ownerText);
const doneRow = byId('task-20');
ok(doneRow && doneRow.durationMs === 8000 && doneRow.durationMs === 9000 - 1000, 'biten görevde süre başlangıç→bitiş', doneRow && doneRow.durationMs);
ok(pendingRow && pendingRow.durationMs === null && pendingRow.durationText === 'başlamadı', 'başlamamış görevde süre uydurulmadı', pendingRow && pendingRow.durationText);

// ── 2) engel türleri ve etiketleri ─────────────────────────────────────────
const waitRow = byId('task-2');
ok(waitRow && waitRow.blocker.kind === 'resource', 'D03 bellek beklemesi: blocker.kind resource', waitRow && waitRow.blocker.kind);
ok(waitRow && /bellek sınırı/.test(waitRow.blocker.reason) && /değer 900/.test(waitRow.blocker.reason) && /tavan 800/.test(waitRow.blocker.reason),
  'D03 bellek beklemesi metni değer/tavan taşır', waitRow && waitRow.blocker.reason);

const budgetRow = byId('task-6');
ok(budgetRow && budgetRow.blocker.kind === 'budget' && /para bütçesi/.test(budgetRow.blocker.reason),
  'D03 bütçe beklemesi: blocker.kind budget + "para bütçesi"', budgetRow && JSON.stringify(budgetRow.blocker));

const depRow = byId('task-3');
ok(depRow && depRow.blocker.kind === 'dependency' && /task-1/.test(depRow.blocker.reason) && /engel/.test(depRow.blocker.reason),
  'D01 blockedBy: blocker.kind dependency + kaynak kimliği', depRow && depRow.blocker.reason);

const conflictRow = byId('task-11');
ok(conflictRow && conflictRow.blocker.kind === 'conflict' && /aynı dosya/.test(conflictRow.blocker.reason) && /üretilen dosya/.test(conflictRow.blocker.reason),
  'D02 çakışması: blocker.kind conflict + neden etiketleri', conflictRow && conflictRow.blocker.reason);

const dependencyLabel = T.reasonLabel('dependency', 'pending');
ok(dependencyLabel === 'bağımlılık bekliyor', 'etiket: dependency → bağımlılık bekliyor', dependencyLabel);
for (const [reason, want] of [['same_file', 'aynı dosya'], ['moved_file', 'taşınan dosya'], ['shared_schema', 'ortak şema'], ['generated', 'üretilen dosya']]) {
  ok(T.reasonLabel('conflict', reason) === want, 'etiket: conflict/' + reason + ' → ' + want, T.reasonLabel('conflict', reason));
}
for (const [reason, want] of [['parallel', 'paralel iş sınırı'], ['memory', 'bellek sınırı'], ['calls', 'çağrı penceresi']]) {
  ok(T.reasonLabel('resource', reason) === want, 'etiket: resource/' + reason + ' → ' + want, T.reasonLabel('resource', reason));
}
ok(T.reasonLabel('budget', 'budget') === 'para bütçesi', 'etiket: budget → para bütçesi', T.reasonLabel('budget', 'budget'));

// ── 3) grup sırası: bekleyen karar İLK ─────────────────────────────────────
ok(Array.isArray(board.groups) && board.groups.length > 0, 'gruplar türetildi', board.groups && board.groups.length);
ok(board.groups[0] && board.groups[0].key === 'decision', 'ilk grup "decision"', board.groups[0] && board.groups[0].key);
ok(board.groups[0] && board.groups[0].rows.length === 1 && board.groups[0].rows[0].id === pendingId,
  'ilk grup bekleyen kararı taşır', board.groups[0] && board.groups[0].rows.map((r) => r.id).join(','));
const groupKeys = board.groups.map((g) => g.key);
ok(groupKeys.indexOf('decision') === 0, 'grup sırası decision başta', groupKeys.join(' > '));
ok(groupKeys.indexOf('running') > groupKeys.indexOf('decision'), 'süren grubu karardan sonra');

const allHTML = T.groupsHTML(rows, {});
const decisionAt = allHTML.indexOf('data-tp-group="decision"');
const runningAt = allHTML.indexOf('data-tp-group="running"');
const queuedAt = allHTML.indexOf('data-tp-group="queued"');
const doneAt = allHTML.indexOf('data-tp-group="done"');
ok(decisionAt >= 0 && runningAt > decisionAt, 'HTML: decision grubu running\'den ÖNCE', decisionAt + ' < ' + runningAt);
ok(queuedAt > decisionAt && doneAt > decisionAt, 'HTML: decision grubu queued/done\'dan ÖNCE');
const filterHTML = T.groupsHTML(rows, { filter: 'pending' });
ok(filterHTML.indexOf('data-tp-id="' + pendingId + '"') >= 0, 'süzgeç: bekleyen karar satırı çizildi');
ok(filterHTML.indexOf('data-tp-id="task-1"') < 0 && filterHTML.indexOf('data-tp-id="task-20"') < 0,
  'süzgeç: karar dışındaki satırlar gizlendi');

// ── 4) satır HTML + aria + görünür odak ────────────────────────────────────
const pendingHTML = T.rowHTML(pendingRow, false);
ok(/<button type="button" class="tp-task[^"]*" data-tp-id="task-17"/.test(pendingHTML), 'satır <button> (native Tab/Enter/Space)');
ok(/data-tp-decision="1"/.test(pendingHTML), 'bekleyen karar satırı data-tp-decision=1');
ok(/aria-expanded="false"/.test(pendingHTML) && /aria-controls="tp-detail-task-17"/.test(pendingHTML),
  'satır aria-expanded + aria-controls taşır');
ok(/id="tp-detail-task-17"[^>]* hidden/.test(pendingHTML), 'ayrıntı paneli gizli başlar');
ok(/onay bekliyor/.test(pendingHTML) && /Yayın planını onayla/.test(pendingHTML), 'karar etiketi ve metni satırda');
ok(/süre/.test(pendingHTML) && /başlamadı/.test(pendingHTML), 'süre satırda yazılı');
ok(/sorumlu/.test(pendingHTML) && /sahipsiz/.test(pendingHTML), 'sorumlu satırda yazılı');
const blockedHTML = T.rowHTML(byId('task-3'), false);
ok(/engellendi/.test(blockedHTML) && /task-1/.test(blockedHTML), 'engel satırda yazıyla');
const conflictHTML = T.rowHTML(byId('task-11'), false);
ok(/yazma çakışması/.test(conflictHTML), 'çakışma satırda yazıyla');
const openHTML = T.rowHTML(pendingRow, true);
ok(/aria-expanded="true"/.test(openHTML) && /id="tp-detail-task-17"(?! hidden)/.test(openHTML),
  'açık satır aria-expanded=true + panel görünür');

ok(/\.tp-task:focus-visible/.test(cssSrc) && /box-shadow: 0 0 0 2px var\(--ring-soft\)/.test(cssSrc),
  'CSS: görünür odak halkası (.tp-task:focus-visible)');
ok(/\.tp-detail\[hidden\] \{ display: none; \}/.test(cssSrc), 'CSS: kapalı ayrıntı gizli');

// ── 5) klavye sözleşmesi + 20 görev simülasyonu ────────────────────────────
ok(/addEventListener\('keydown'/.test(teamSrc) && /\$test\.keyAction\(/.test(teamSrc),
  'panel keydown dinleyicisi keyAction kararını kullanır');
ok(/addEventListener\('click'/.test(teamSrc) && /data-tp-id/.test(teamSrc), 'tıklama delege edilmiş (data-tp-id)');
ok(/data-tp-pending/.test(teamSrc) && /Alt\+B/.test(teamSrc), 'görünür "bekleyen karar" düğmesi + Alt+B ipucu');
ok(/remona:runner-event/.test(teamSrc), 'canlı olay taşıyıcısı dinleniyor');

ok(T.keyAction('b', { altKey: true }) === 'togglePending', 'kısayol: Alt+B → togglePending');
ok(T.keyAction('Enter', { focusId: pendingId }) === 'open', 'Enter → open');
ok(T.keyAction('Escape', { openId: pendingId }) === 'close', 'Esc (açık satır) → close');
ok(T.keyAction('Escape', { filter: 'pending' }) === 'clear', 'Esc (süzgeç) → clear');

// Belgelenen dizi: Alt+B → Enter → Esc → Esc. Panel keydown mantığının SAF
// simülasyonu; her adım iz olarak yazdırılır (iddia değil, kanıt).
const sim = T.keyboardSim(rows, [
  { key: 'b', altKey: true },
  { key: 'Enter' },
  { key: 'Escape' },
  { key: 'Escape' },
]);
if (!quiet) {
  console.log('');
  console.log('  — 20 görev klavye simülasyonu (Alt+B → Enter → Esc → Esc) —');
  for (const step of sim.steps) {
    console.log('    ' + String(step.key).padEnd(7) + ' → ' + String(step.action).padEnd(14)
      + ' süzgeç=' + (step.filter || 'all') + ' odak=' + (step.focusId || '-') + ' açık=' + (step.openId || '-'));
  }
  console.log('');
}
ok(sim.steps[0] && sim.steps[0].action === 'togglePending' && sim.steps[0].filter === 'pending',
  'simülasyon 1. adım: süzgeç bekleyen karara geçti', JSON.stringify(sim.steps[0]));
ok(sim.steps[0] && sim.steps[0].focusId === pendingId,
  'simülasyon 1. adım: odak bekleyen kararda (task-17)', sim.steps[0] && sim.steps[0].focusId);
ok(sim.steps[1] && sim.steps[1].action === 'open' && sim.steps[1].openId === pendingId,
  'simülasyon 2. adım: Enter kararı açtı', JSON.stringify(sim.steps[1]));
ok(sim.steps[2] && sim.steps[2].action === 'close' && sim.steps[2].openId === '',
  'simülasyon 3. adım: Esc kararı kapattı', JSON.stringify(sim.steps[2]));
ok(sim.steps[3] && sim.steps[3].action === 'clear' && sim.steps[3].filter === '',
  'simülasyon 4. adım: ikinci Esc süzgeci temizledi', JSON.stringify(sim.steps[3]));

// ── 6) canlı olay yaması (D01/D02/D03) ─────────────────────────────────────
const untouched = rows.find((r) => r.id === 'task-1');
const waited = T.applyEvent(board, { type: 'node_waited', id: 'task-19', reason: 'memory', value: 900, limit: 800 }, NOW + 1000);
ok(waited.changed.length === 1 && waited.changed[0] === 'task-19', 'node_waited yalnız task-19\'u değiştirdi', JSON.stringify(waited.changed));
const waitedRow = byId('task-19');
ok(waitedRow.status === 'waiting' && waitedRow.statusLabel === 'kaynak bekliyor', 'node_waited: satır kaynak bekliyor', waitedRow.statusLabel);
ok(waitedRow.blocker.kind === 'resource' && /bellek sınırı/.test(waitedRow.blocker.reason), 'node_waited: engel nedeni bellek sınırı', waitedRow.blocker.reason);
ok(waitedRow.group === 'waiting', 'node_waited: satır waiting grubuna girdi', waitedRow.group);
ok(byId('task-1') === untouched, 'canlı olay diğer satır NESNELERİNE dokunmadı');

const blocked = T.applyEvent(board, { type: 'node_blocked', id: 'task-19', blockedBy: 'task-1', blockedState: 'in_progress', reason: 'bağımlı iş sürüyor' }, NOW + 2000);
ok(blocked.changed.length === 1 && waitedRow.blocker.kind === 'dependency' && /task-1/.test(waitedRow.blocker.reason),
  'node_blocked: engel dependency + blockedBy metni', waitedRow.blocker.reason);
ok(waitedRow.status === 'blocked' && waitedRow.group === 'blocked', 'node_blocked: durum/grup engellendi');

const finished = T.applyEvent(board, { type: 'node_finished', id: 'task-19', state: 'failed' }, NOW + 3000);
ok(finished.changed.length === 1 && waitedRow.status === 'failed' && waitedRow.statusLabel === 'başarısız',
  'node_finished(failed): durum başarısız', waitedRow.statusLabel);
ok(waitedRow.blocker.kind === '' && waitedRow.blocker.reason === '', 'node_finished: terminal satırda engel temizlendi', JSON.stringify(waitedRow.blocker));
ok(Number.isFinite(waitedRow.durationMs) && waitedRow.group === 'blocked', 'node_finished: süre sabitlendi, grup blocked', waitedRow.durationText);

const serialized = T.applyEvent(board, { type: 'node_serialized', id: 'task-7', after: 'task-6', reasons: ['same_file', 'generated'] }, NOW + 4000);
ok(serialized.changed.length === 1 && byId('task-7').blocker.kind === 'conflict'
  && /aynı dosya/.test(byId('task-7').blocker.reason) && /task-6 bitmeden başlamaz/.test(byId('task-7').blocker.reason),
  'node_serialized: çakışma nedeni + sıra metni', byId('task-7').blocker.reason);

const wc = T.applyEvent(board, { type: 'write_conflict_observed', a: 'task-11', b: 'task-19', reasons: ['same_file'] }, NOW + 5000);
ok(wc.changed.length === 2, 'write_conflict_observed iki satırı işaretledi', JSON.stringify(wc.changed));
ok(byId('task-11').blocker.kind === 'conflict', 'write_conflict_observed: task-11 conflict');

const done = T.applyEvent(board, { type: 'node_finished', id: pendingId, state: 'completed' }, NOW + 6000);
ok(done.changed.length === 1 && pendingRow.pendingDecision === false && board.counts.pendingDecision === 0,
  'node_finished: bekleyen karar kapandı (sayaç 0)', board.counts.pendingDecision);
const unknown = T.applyEvent(board, { type: 'node_waited', id: 'task-999', reason: 'calls' }, NOW + 7000);
ok(unknown.changed.length === 0, 'eşleşmeyen olay sessizce yok sayıldı', JSON.stringify(unknown.changed));

// Olay yolu tam çizim çağırmamalı; yalnız satır yamalamalı.
const evStart = teamSrc.indexOf('function event(ev)');
const evEnd = teamSrc.indexOf('function focusRowId', evStart);
const evBody = evStart >= 0 && evEnd > evStart ? teamSrc.slice(evStart, evEnd) : '';
ok(evBody.length > 0, 'kaynak: event() gövdesi bulundu');
ok(/patchRow\(/.test(evBody) && !/paint\(\)/.test(evBody), 'canlı olay tam çizim (paint) çağırmaz; satır yamalar');
ok(/function patchRow\(/.test(teamSrc) && /replaceWith\(/.test(teamSrc), 'kaynak: patchRow replaceWith ile tek satırı değiştirir');
ok(/ensureGroup\(/.test(teamSrc) && /data-tp-group/.test(teamSrc), 'canlı olay satırı doğru gruba taşır');

// ── 7) sözlük (EN) ─────────────────────────────────────────────────────────
const dynSrc = fs.readFileSync(path.join(ROOT, 'shared', 'locales', 'en--dynamic.js'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', 'globalThis', dynSrc + '\n;return module.exports;')(mod, mod.exports, globalThis);
const en = mod.exports || {};
const NEEDED = [
  'bekleyen karar', 'Bekleyen karara git (Alt+B)', 'Bekleyen karar yok.',
  'süzgeç: bekleyen karar — Esc temizler', 'tüm görevler', 'onay bekliyor',
  'bekliyor', 'bitti', 'sahipsiz', 'bilinmiyor', 'durum', 'karar', 'bağımlı',
  'bağımlılık bekliyor', 'yazma çakışması', 'kaynak bekliyor', 'bütçe bekliyor',
  'engellendi', 'engel', 'engel yok', 'paralel iş sınırı', 'bellek sınırı',
  'çağrı penceresi', 'para bütçesi', 'aynı dosya', 'taşınan dosya', 'ortak şema',
  'üretilen dosya', 'süre', 'geçen', 'başlamadı', 'satır ayrıntısı', 'kapat (Esc)',
  'karar ayrıntısı', 'karar bu panelden verilmez; model araçlarıyla verilir.', 'rev', 'tavan',
];
const TR = /[çğıöşüÇĞİÖŞ]/;
const missing = NEEDED.filter((k) => !(k in en));
ok(missing.length === 0, 'en--dynamic.js: D05 anahtarları tam', missing.join(' | '));
const badValues = NEEDED.filter((k) => k in en && TR.test(String(en[k])));
ok(badValues.length === 0, 'en değerlerinde Türkçe harf yok', badValues.join(' | '));
const notInSource = NEEDED.filter((k) => !teamSrc.includes(k));
ok(notInSource.length === 0, 'her anahtar team-panel.js\'te geçiyor (bayat anahtar yok)', notInSource.join(' | '));

// ── 8) alan tablosu + özet ─────────────────────────────────────────────────
if (!quiet) {
  console.log('');
  console.log('  — D05 satır modeli (taze fixture: task-17 karar, task-2 kaynak, task-1 süren) —');
  const sampleBoard = T.deriveBoard(fixture(), NOW);
  const decisionSample = sampleBoard.rows.find((r) => r.id === pendingId) || {};
  const waitSample = sampleBoard.rows.find((r) => r.id === 'task-2') || {};
  const runSample = sampleBoard.rows.find((r) => r.id === 'task-1') || {};
  const table = [
    ['status', typeof decisionSample.status, 'D01 düğüm durumu / pano durumu', decisionSample.status],
    ['pendingDecision', typeof decisionSample.pendingDecision, 'awaitingApproval|decision|status', decisionSample.pendingDecision],
    ['blocker.kind', waitSample.blocker && typeof waitSample.blocker.kind, 'D01 blockedBy / D02 reasons / D03 reason', waitSample.blocker && waitSample.blocker.kind],
    ['blocker.reason', waitSample.blocker && typeof waitSample.blocker.reason, 'insan okur Türkçe etiket', waitSample.blocker && waitSample.blocker.reason],
    ['durationMs', runSample.durationMs === null ? 'null' : typeof runSample.durationMs, 'startedAt/endedAt/now', runSample.durationMs],
    ['owner', typeof runSample.owner, 'pano sahibi', runSample.owner],
  ];
  for (const r of table) console.log('    ' + r[0].padEnd(17) + ' ' + String(r[1]).padEnd(10) + ' ' + r[2].padEnd(42) + ' ' + String(r[3]));
  console.log('');
}

const total = pass + fails.length;
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
