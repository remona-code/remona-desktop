#!/usr/bin/env node
// D1 KAPISI — paylaşılan görev panosu (takım panosu) + model araçları.
//
// NE ÖLÇER:
//   1. GÖREV MODELİ — create/get/list/state: şema alanları, pending/sahipsiz/
//      revizyon-1 başlangıç, now enjeksiyonu, dışarıya KOPYA (dış mutasyon
//      içeriği bozamaz).
//   2. DEPO — append-only JSONL (<ws>/.remona/team/board.jsonl), board/task
//      olayları, REPLAY determinizmi, yarım/bozuk satırın atlanması, 2 MB
//      üstünde board/snapshot sıkıştırması (temp+rename, artık .tmp yok).
//   3. DAG — var olmayan/tekrar eden/kendine bağlanan bağımlılık reddi, döngü
//      reddi (A→B→C zincirinde A'yı C'ye bağlama), claim yalnız tüm bağımlılıklar
//      completed iken.
//   4. CAS — eskimiş expectedRevision reddedilir ve HİÇBİR ŞEY yazmaz; iki
//      pencere aynı revizyonu okusa bile ikinci yazan kaybolmaz (STALE).
//   5. SAHİPLİK — başkasının görevini complete/release/edit/delete edememe,
//      claim yalnız sahipsiz/pending, assign kuralları.
//   6. TOMBSTONE + KİMLİK — silme kaydı tarihiyle korur, aktif listede
//      görünmez, kimlik (task-<n>) ASLA yeniden kullanılmaz, tavan aktif sayar.
//   7. KAPSAM UYARISI — writeScopes çakışması uyarıdır, claim'i/ENGEL değildir.
//   8. PROTOKOL KİRLENMESİ — günlükteki/girdideki `__proto__` Object.prototype
//      kirletemez.
//   9. ARAÇ YÜZÜ — 4 araç her modda sunulur, şemalar biçimli, tool-contract
//      kayıtları tutarlı, sistem isteminde pano sözleşmesi var.
//  10. UÇTAN UCA — sahte uçla (Electron'suz) gerçek ajan döngüsünden
//      team_task_create/list/get/update çağrıları; ikinci sohbet aynı panoyu
//      görür, claim→complete pano dosyasına işler.
//  11. DUYARLILIK — geçici kopyada DAG döngü kontrolü ve CAS kontrolü
//      bozulur; kapının DÜŞTÜĞÜ kanıtlanır ("temiz N/N · bozulmuş M/N").
//
// Kullanım: node tools/team-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const B = require(path.join(appDir, 'providers', 'team-board.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));
const CC = require(path.join(appDir, 'providers', 'tool-contract.js'));

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, pass: !!cond, extra });
  return !!cond;
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-team-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const wsOf = (name) => {
  const ws = path.join(TMP, name);
  fs.mkdirSync(ws, { recursive: true });
  return ws;
};
const bfile = (ws) => path.join(ws, '.remona', 'team', 'board.jsonl');
const linesOf = (ws) => fs.readFileSync(bfile(ws), 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
const errOf = (fn) => {
  try { fn(); return null; } catch (e) { return e; }
};
const codeOf = (fn) => {
  const e = errOf(fn);
  if (!e) return '';
  return e.code ? String(e.code) : 'THROW:' + String((e && e.message) || e);
};

// ── 1) görev modeli: create / get / list / state ───────────────────────────
{
  const ws = wsOf('birim-temel');
  let clock = 1000;
  const board = B.createBoard(ws, { now: () => clock });
  const t1 = board.create({ subject: 'İlk görev', description: 'Ayrıntı', writeScopes: ['src/app.js'] }, { by: 'ajan-a' });
  check('birim: create task-1 üretir', t1.id === 'task-1', t1.id);
  check('birim: başlangıç pending/sahipsiz/revizyon 1', t1.status === 'pending' && t1.owner === null && t1.revision === 1);
  check('birim: alanlar korunur', t1.subject === 'İlk görev' && t1.description === 'Ayrıntı' && t1.writeScopes.join() === 'src/app.js');
  check('birim: enjekte edilen now createdAt/updatedAt', t1.createdAt === 1000 && t1.updatedAt === 1000);
  check('birim: görev şeması alanları tam',
    ['id', 'subject', 'description', 'status', 'owner', 'dependsOn', 'writeScopes', 'revision', 'createdAt', 'updatedAt'].every((k) => k in t1));
  check('birim: günlük yolu <ws>/.remona/team/board.jsonl', fs.existsSync(bfile(ws)) && board.paths().file === path.resolve(bfile(ws)));
  const ev1 = linesOf(ws);
  check('depo: board/task olayı yazıldı', ev1.length === 1 && ev1[0].type === 'board/task' && ev1[0].task.id === 'task-1');
  check('depo: olay aktörü (by) taşır', ev1[0].by === 'ajan-a');
  clock = 2500;
  const t2 = board.create({ subject: 'İkinci görev', dependsOn: ['task-1'] }, { by: 'ajan-b' });
  check('birim: bağımlı görev dependsOn taşır', t2.dependsOn.length === 1 && t2.dependsOn[0] === 'task-1');
  check('birim: get görevi döndürür', !!board.get('task-1') && board.get('task-1').id === 'task-1');
  check('birim: get bilinmeyen kimlikte null', board.get('task-99') === null && board.get('') === null);
  check('birim: list aktif görevleri getirir', board.list().tasks.length === 2);
  check('birim: list dışarıya kopya verir', (() => {
    const row = board.list().tasks[0];
    row.subject = 'bozuldu';
    return board.get('task-1').subject === 'İlk görev';
  })());
  const st = board.state();
  check('birim: state sınırları', st.limits.maxTasks === 256 && st.limits.subjectChars === 200
    && st.limits.descriptionChars === 4000 && st.limits.dependsOnMax === 32 && st.limits.writeScopesMax === 20);
  check('birim: state tüm görevleri verir', st.tasks.length === 2);
  check('birim: durum süzgeci', board.list({ status: 'pending' }).tasks.length === 2
    && board.list({ status: 'in_progress' }).tasks.length === 0 && board.list({ status: 'completed' }).tasks.length === 0);
  check('birim: bilinmeyen durum TİPLİ hata', codeOf(() => board.list({ status: 'saçma' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  const ws2 = wsOf('birim-temel2');
  check('birim: ayrı çalışma alanı yalıtılır', B.createBoard(ws2).list().tasks.length === 0);
  const e = errOf(() => board.create({ subject: '' }, { by: 'x' }));
  check('hata: TeamBoardError tipi/kodu', e instanceof B.TeamBoardError && e instanceof Error
    && e.name === 'TeamBoardError' && e.code === 'TEAM_TASK_INVALID_ARGUMENT');
  check('şema: durum ve eylem kümeleri kapalı', B.STATUSES.join() === 'pending,in_progress,completed'
    && B.ACTIONS.join() === 'claim,complete,release,reopen,edit,assign,delete');
}

// ── 2) doğrulama ve sınırlar ───────────────────────────────────────────────
{
  const ws = wsOf('birim-dogrulama');
  const board = B.createBoard(ws);
  check('doğrulama: boş subject reddedilir', codeOf(() => board.create({}, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: subject 200 sınırı kabul', board.create({ subject: 's'.repeat(200) }, { by: 'a' }).id === 'task-1');
  check('doğrulama: subject 201 reddedilir', codeOf(() => board.create({ subject: 's'.repeat(201) }, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: description 4000 sınırı kabul', board.create({ subject: 'd', description: 'x'.repeat(4000) }, { by: 'a' }).id === 'task-2');
  check('doğrulama: description 4001 reddedilir', codeOf(() => board.create({ subject: 'd', description: 'x'.repeat(4001) }, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: var olmayan bağımlılık NOT_FOUND', codeOf(() => board.create({ subject: 'd', dependsOn: ['task-77'] }, { by: 'a' })) === 'TEAM_TASK_NOT_FOUND');
  check('doğrulama: bağımlılık biçimi reddi', codeOf(() => board.create({ subject: 'd', dependsOn: ['77'] }, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: tekrar eden bağımlılık reddi', codeOf(() => board.create({ subject: 'd', dependsOn: ['task-1', 'task-1'] }, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: dependsOn en çok 32', codeOf(() => board.create({ subject: 'd', dependsOn: Array.from({ length: 33 }, (_, i) => 'task-' + (i + 1)) }, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: writeScopes en çok 20', codeOf(() => board.create({ subject: 'd', writeScopes: Array.from({ length: 21 }, (_, i) => 'p' + i) }, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: writeScopes dizi olmalı', codeOf(() => board.create({ subject: 'd', writeScopes: 'src' }, { by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: by (aktör) zorunlu', codeOf(() => board.create({ subject: 'd' }, {})) === 'TEAM_TASK_INVALID_ARGUMENT');
  // Normalizasyon: ters eğik çizgi, ./ öneki, sondaki / ve tekrarlar.
  const norm = board.create({ subject: 'norm', writeScopes: ['\\src\\app.js/', './src/app.js', 'docs/', '*'] }, { by: 'a' });
  check('doğrulama: writeScopes normalize + tekilleştir', norm.writeScopes.join('|') === 'src/app.js|docs|*', norm.writeScopes.join('|'));
  check('doğrulama: bilinmeyen görev kimliği biçimi', codeOf(() => board.update('task-x', 1, {}, { action: 'claim', by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: olmayan görev NOT_FOUND', codeOf(() => board.update('task-99', 1, {}, { action: 'claim', by: 'a' })) === 'TEAM_TASK_NOT_FOUND');
}

// ── 3) DAG: döngü, kendine bağlanma, tekrar ────────────────────────────────
{
  const ws = wsOf('birim-dag');
  const board = B.createBoard(ws);
  board.create({ subject: 'A' }, { by: 'a' });
  board.create({ subject: 'B', dependsOn: ['task-1'] }, { by: 'a' });
  board.create({ subject: 'C', dependsOn: ['task-2'] }, { by: 'a' });
  check('DAG: kendine bağımlılık CYCLE kodu', codeOf(() => board.update('task-3', 1, { dependsOn: ['task-3'] }, { action: 'edit', by: 'a' })) === 'TEAM_TASK_DEPENDENCY_CYCLE');
  check('DAG: zincir döngüsü reddedilir (A→C→B→A)', codeOf(() => board.update('task-1', 1, { dependsOn: ['task-3'] }, { action: 'edit', by: 'a' })) === 'TEAM_TASK_DEPENDENCY_CYCLE');
  check('DAG: reddedilen düzenleme diske yazılmaz', board.get('task-1').dependsOn.length === 0 && board.get('task-1').revision === 1);
  check('DAG: döngüsüz düzenleme kabul', board.update('task-2', 1, { description: 'd' }, { action: 'edit', by: 'a' }).description === 'd');
  check('DAG: bağımlılık tamamlanmadan claim BLOCKED', codeOf(() => board.update('task-2', 2, {}, { action: 'claim', by: 'a' })) === 'TEAM_TASK_BLOCKED');
  check('DAG: blokaj durumu/revizyonu değiştirmez', board.get('task-2').status === 'pending' && board.get('task-2').revision === 2);
  board.update('task-1', 1, {}, { action: 'claim', by: 'a' });
  board.update('task-1', 2, {}, { action: 'complete', by: 'a' });
  check('DAG: bağımlılık tamamlanınca claim başarılı', board.update('task-2', 2, {}, { action: 'claim', by: 'a' }).status === 'in_progress');
}

// ── 4) sahiplik + CAS ──────────────────────────────────────────────────────
{
  const ws = wsOf('birim-sahiplik');
  const board = B.createBoard(ws);
  board.create({ subject: 'A' }, { by: 'a' });                 // task-1
  board.create({ subject: 'B' }, { by: 'b' });                 // task-2
  const claimed = board.update('task-1', 1, {}, { action: 'claim', by: 'a' });
  check('sahiplik: claim owner+in_progress+rev', claimed.owner === 'a' && claimed.status === 'in_progress' && claimed.revision === 2);
  check('sahiplik: başkası claim edemez', codeOf(() => board.update('task-1', 2, {}, { action: 'claim', by: 'b' })) === 'TEAM_TASK_ALREADY_CLAIMED');
  check('sahiplik: başkası complete edemez', codeOf(() => board.update('task-1', 2, {}, { action: 'complete', by: 'b' })) === 'TEAM_TASK_UNAUTHORIZED');
  check('sahiplik: başkası release edemez', codeOf(() => board.update('task-1', 2, {}, { action: 'release', by: 'b' })) === 'TEAM_TASK_UNAUTHORIZED');
  check('CAS: eskimiş revizyon STALE_REVISION', codeOf(() => board.update('task-1', 1, {}, { action: 'complete', by: 'a' })) === 'TEAM_TASK_STALE_REVISION');
  check('CAS: eskimiş revizyon günlüğe YAZMAZ', (() => {
    const before = linesOf(ws).length;
    errOf(() => board.update('task-1', 1, {}, { action: 'complete', by: 'a' }));
    return linesOf(ws).length === before && board.get('task-1').revision === 2;
  })());
  const done = board.update('task-1', 2, {}, { action: 'complete', by: 'a' });
  check('sahiplik: sahibi complete eder', done.status === 'completed' && done.revision === 3);
  check('sahiplik: completed listede varsayılan gizli', !board.list().tasks.some((t) => t.id === 'task-1'));
  check('sahiplik: includeCompleted completed gösterir', board.list({ includeCompleted: true }).tasks.some((t) => t.id === 'task-1'));
  check('sahiplik: completed görev claim edilemez (sahibi)', codeOf(() => board.update('task-1', 3, {}, { action: 'claim', by: 'a' })) === 'TEAM_TASK_INVALID_TRANSITION');
  check('sahiplik: completed görev başkasına claim ALREADY_CLAIMED', codeOf(() => board.update('task-1', 3, {}, { action: 'claim', by: 'b' })) === 'TEAM_TASK_ALREADY_CLAIMED');
  check('sahiplik: reopen completed→pending/sahipsiz', (() => {
    const re = board.update('task-1', 3, {}, { action: 'reopen', by: 'a' });
    return re.status === 'pending' && re.owner === null;
  })());
  check('sahiplik: sahipsiz pending görevi reopen edemez (UNAUTHORIZED)', codeOf(() => board.update('task-1', 4, {}, { action: 'reopen', by: 'a' })) === 'TEAM_TASK_UNAUTHORIZED');
  check('sahiplik: sahibi pending görevi reopen edemez (INVALID_TRANSITION)', (() => {
    board.update('task-1', 4, {}, { action: 'claim', by: 'a' });          // rev 5, in_progress
    return codeOf(() => board.update('task-1', 5, {}, { action: 'reopen', by: 'a' })) === 'TEAM_TASK_INVALID_TRANSITION';
  })());
  check('doğrulama: bilinmeyen eylem reddi', codeOf(() => board.update('task-2', 1, {}, { action: 'patlat', by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: expectedRevision tam sayı olmalı', codeOf(() => board.update('task-2', '1', {}, { action: 'claim', by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('doğrulama: by zorunlu (update)', codeOf(() => board.update('task-2', 1, { subject: 'x' }, { action: 'edit' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  // assign: sahipsiz görev devredilir; sahipliyi başkası devredemez.
  check('sahiplik: sahipsiz görev devredilir', (() => {
    const asg = board.update('task-2', 1, { owner: 'b' }, { action: 'assign', by: 'a' });
    return asg.owner === 'b' && asg.status === 'in_progress';
  })());
  check('sahiplik: sahipli görevi başkası devredemez', codeOf(() => board.update('task-2', 2, { owner: 'a' }, { action: 'assign', by: 'a' })) === 'TEAM_TASK_UNAUTHORIZED');
  check('sahiplik: assign owner boş → sahipsiz pending', (() => {
    const un = board.update('task-2', 2, {}, { action: 'assign', by: 'b' });
    return un.owner === null && un.status === 'pending';
  })());
  check('sahiplik: edit sahipsiz görevi düzenler', board.update('task-2', 3, { subject: 'B2' }, { action: 'edit', by: 'a' }).subject === 'B2');
  check('sahiplik: edit boş yama reddedilir', codeOf(() => board.update('task-2', 4, {}, { action: 'edit', by: 'a' })) === 'TEAM_TASK_INVALID_ARGUMENT');
  // İki pencere aynı revizyonu okur: ikinci yazan kaybolmaz (CAS).
  const boardA = B.createBoard(ws, { maxTasks: 256 });
  const boardB = B.createBoard(ws);
  boardA.create({ subject: 'CAS yarışı' }, { by: 'a' });        // task-3
  check('CAS: iki pencere aynı revizyonu okur',
    boardA.get('task-3').revision === 1 && boardB.get('task-3').revision === 1);
  check('CAS: ilk yazan kazanır', boardA.update('task-3', 1, {}, { action: 'claim', by: 'a' }).revision === 2);
  check('CAS: ikinci yazan STALE alır (sessiz ezme yok)', codeOf(() => boardB.update('task-3', 1, {}, { action: 'claim', by: 'b' })) === 'TEAM_TASK_STALE_REVISION');
}

// ── 5) tombstone, kimlik, tavan ────────────────────────────────────────────
{
  const ws = wsOf('birim-tombstone');
  let clock = 100;
  const board = B.createBoard(ws, { now: () => clock });
  board.create({ subject: 'silinecek' }, { by: 'a' });                          // task-1
  board.create({ subject: 'bağımlı', dependsOn: ['task-1'] }, { by: 'a' });     // task-2
  clock = 500;
  check('tombstone: bağımlı görev silinemez', codeOf(() => board.update('task-1', 1, {}, { action: 'delete', by: 'a' })) === 'TEAM_TASK_HAS_DEPENDENTS');
  const del2 = board.update('task-2', 1, {}, { action: 'delete', by: 'a' });
  check('tombstone: delete deleted+deletedAt, createdAt korunur', del2.deleted === true && del2.deletedAt === 500 && del2.createdAt === 100);
  check('tombstone: get silinmişi döndürür', !!board.get('task-2') && board.get('task-2').deleted === true);
  check('tombstone: list silinmişi gizler', !board.list().tasks.some((t) => t.id === 'task-2'));
  check('tombstone: state silinmişi taşır', board.state().tasks.some((t) => t.id === 'task-2' && t.deleted === true));
  check('tombstone: silinmiş göreve update DELETED', codeOf(() => board.update('task-2', 2, { subject: 'x' }, { action: 'edit', by: 'a' })) === 'TEAM_TASK_DELETED');
  const next = board.create({ subject: 'yeni' }, { by: 'a' });
  check('kimlik: tombstone sonrası kimlik yeniden kullanılmaz', next.id === 'task-3', next.id);
  check('tombstone: sahipli görevi başkası silemez', (() => {
    const fresh = B.createBoard(ws);
    fresh.create({ subject: 'sahipli' }, { by: 'a' });                        // task-4
    fresh.update('task-4', 1, {}, { action: 'claim', by: 'a' });
    return codeOf(() => fresh.update('task-4', 2, {}, { action: 'delete', by: 'b' })) === 'TEAM_TASK_UNAUTHORIZED';
  })());
  check('tombstone: sahibi silebilir', (() => {
    const fresh = B.createBoard(ws);
    return fresh.update('task-4', 2, {}, { action: 'delete', by: 'a' }).deleted === true;
  })());
}
{
  const ws = wsOf('birim-limit');
  const board = B.createBoard(ws, { maxTasks: 3 });
  for (let i = 0; i < 3; i++) board.create({ subject: 'g' + i }, { by: 'a' });
  check('limit: maxTasks tavanı LIMIT döner', codeOf(() => board.create({ subject: 'fazla' }, { by: 'a' })) === 'TEAM_TASK_LIMIT');
  check('limit: state.limits yapılandırılan değeri verir', board.state().limits.maxTasks === 3);
  board.update('task-1', 1, {}, { action: 'delete', by: 'a' });
  check('limit: tombstone aktif sayılmaz', board.create({ subject: 'yeni' }, { by: 'a' }).id === 'task-4');
  check('limit: maxTasks 256 üstü reddedilir', codeOf(() => B.createBoard(ws, { maxTasks: 257 })) === 'TEAM_TASK_INVALID_ARGUMENT');
  check('snapshot: eşik sabiti 2 MB', B.SNAPSHOT_BYTES === 2 * 1024 * 1024);
}

// ── 6) write-scope uyarısı: engel DEĞİL ────────────────────────────────────
{
  const ws = wsOf('birim-kapsam');
  const board = B.createBoard(ws);
  board.create({ subject: 'A', writeScopes: ['src'] }, { by: 'a' });              // task-1
  board.update('task-1', 1, {}, { action: 'claim', by: 'a' });
  board.create({ subject: 'B', writeScopes: ['src/app.js', 'docs'] }, { by: 'b' }); // task-2
  const warnings = board.list().warnings;
  check('kapsam: in_progress ↔ pending çakışması uyarı üretir',
    warnings.length === 1 && warnings[0].a === 'task-1' && warnings[0].b === 'task-2' && warnings[0].pathA === 'src',
    JSON.stringify(warnings));
  check('kapsam: uyarı claim ENGELİ değil', board.update('task-2', 1, {}, { action: 'claim', by: 'b' }).status === 'in_progress');
  check('kapsam: ikisi de in_progress çakışması uyarı üretir', board.list().warnings.length === 1);
}
{
  const ws = wsOf('birim-kapsam-ayni');
  const board = B.createBoard(ws);
  board.create({ subject: 'A', writeScopes: ['src'] }, { by: 'a' });
  board.create({ subject: 'B', writeScopes: ['src/x.js'] }, { by: 'a' });
  board.update('task-1', 1, {}, { action: 'claim', by: 'a' });
  board.update('task-2', 1, {}, { action: 'claim', by: 'a' });
  check('kapsam: aynı sahibin görevleri uyarı üretmez', board.list().warnings.length === 0);
}
{
  const ws = wsOf('birim-kapsam-ayri');
  const board = B.createBoard(ws);
  board.create({ subject: 'A', writeScopes: ['renderer'] }, { by: 'a' });
  board.create({ subject: 'B', writeScopes: ['providers'] }, { by: 'b' });
  board.update('task-1', 1, {}, { action: 'claim', by: 'a' });
  board.update('task-2', 1, {}, { action: 'claim', by: 'b' });
  check('kapsam: ayrı dizinler uyarı üretmez', board.list().warnings.length === 0);
  const ws2 = wsOf('birim-kapsam-joker');
  const board2 = B.createBoard(ws2);
  board2.create({ subject: 'A', writeScopes: ['*'] }, { by: 'a' });              // task-1
  board2.create({ subject: 'B', writeScopes: ['src/y.js'] }, { by: 'b' });        // task-2
  board2.update('task-1', 1, {}, { action: 'claim', by: 'a' });
  board2.update('task-2', 1, {}, { action: 'claim', by: 'b' });
  check('kapsam: joker (*) her kapsamla çakışır', board2.list().warnings.length === 1);
}

// ── 7) depo: replay, bozuk satır, snapshot (temp+rename) ───────────────────
{
  const ws = wsOf('birim-replay');
  const board = B.createBoard(ws, { now: () => 1000 });
  board.create({ subject: 'A', description: 'x', writeScopes: ['a'] }, { by: 'a' });
  board.update('task-1', 1, {}, { action: 'claim', by: 'a' });
  const fresh = B.createBoard(ws);
  check('replay: yeni pano durumu diskten okur', fresh.get('task-1').owner === 'a' && fresh.get('task-1').revision === 2);
  check('replay: iki örnek deterministik aynı durum', JSON.stringify(fresh.state()) === JSON.stringify(board.state()));
  fs.appendFileSync(bfile(ws), '{yarım kalmış bozuk satır\n', 'utf8');
  const logs = [];
  const healed = B.createBoard(ws, { log: (m) => logs.push(String(m)) });
  check('replay: yarım/bozuk satır pano okumasını düşürmez', !!healed.get('task-1') && healed.get('task-1').owner === 'a');
  check('replay: bozuk satır loglanır', logs.some((m) => /bozuk günlük satırı/.test(m)), logs.join(' | ').slice(0, 120));
  check('replay: bozuk satırdan sonra yazma sürer', healed.create({ subject: 'B' }, { by: 'a' }).id === 'task-2');
}
{
  const dirWs = wsOf('birim-snapshot');
  const board = B.createBoard(dirWs, { snapshotBytes: 600, now: () => 5000 });
  let compacted = false;
  for (let i = 0; i < 4; i++) {
    board.create({ subject: 'G' + i, description: 'x'.repeat(120) }, { by: 'a' });
    if (fs.statSync(bfile(dirWs)).size <= 600) continue;
    compacted = true;
    break;
  }
  check('snapshot: boyut eşiği aşılınca sıkıştırma tetiklendi', compacted || linesOf(dirWs).some((e) => e.type === 'board/snapshot'));
  const snapLines = linesOf(dirWs);
  check('snapshot: günlük TEK board/snapshot olayına indi', snapLines.length === 1 && snapLines[0].type === 'board/snapshot', 'satır=' + snapLines.length);
  check('snapshot: olay görevleri taşır', Array.isArray(snapLines[0].tasks) && snapLines[0].tasks.length > 0);
  const after = B.createBoard(dirWs);
  check('snapshot: replay sonrası görevler korunur', after.list().tasks.length === snapLines[0].tasks.length && !!after.get('task-1'));
  check('snapshot: kimlik sayacı korunur (yeniden kullanım yok)', after.create({ subject: 'yeni' }, { by: 'a' }).id === 'task-' + (snapLines[0].tasks.length + 1));
  check('snapshot: geçici dosya kalmadı (atomik rename)',
    fs.readdirSync(path.dirname(bfile(dirWs))).every((f) => !f.includes('.tmp')));
  // Tombstone sıkıştırmada korunur: silme bilgisi kaybolursa id yeniden kullanılabilirdi.
  const board2 = B.createBoard(dirWs, { snapshotBytes: 200 });
  board2.update('task-2', 1, {}, { action: 'delete', by: 'a' });
  board2.create({ subject: 'z'.repeat(100) }, { by: 'a' });
  board2.create({ subject: 'z'.repeat(100) }, { by: 'a' });
  const snap2 = linesOf(dirWs);
  check('snapshot: tombstone anlık görüntüde korunur',
    snap2.length === 1 && snap2[0].type === 'board/snapshot' && snap2[0].tasks.some((t) => t.id === 'task-2' && t.deleted === true));
  check('snapshot: get tombstone sıkıştırma sonrası da okunur', !!B.createBoard(dirWs).get('task-2')?.deleted);
}

// ── 8) prototip kirlenmesi yok ─────────────────────────────────────────────
{
  const ws = wsOf('birim-proto');
  fs.mkdirSync(path.dirname(bfile(ws)), { recursive: true });
  const evilTask = '{"id":"task-1","subject":"A","description":"","status":"pending","owner":null,'
    + '"dependsOn":[],"writeScopes":[],"revision":1,"createdAt":1,"updatedAt":1,"__proto__":{"polluted":true}}';
  fs.writeFileSync(bfile(ws), JSON.stringify({ v: 1, type: 'board/task', at: 1, task: JSON.parse(evilTask) }) + '\n', 'utf8');
  const board = B.createBoard(ws);
  const got = board.get('task-1');
  check('proto: günlükteki __proto__ prototype kirletmez', !!got && got.subject === 'A' && ({}).polluted === undefined && Object.prototype.polluted === undefined);
  const patch = JSON.parse('{"__proto__":{"polluted":true},"subject":"B"}');
  const edited = board.update('task-1', 1, patch, { action: 'edit', by: 'a' });
  check('proto: yamadaki __proto__ yok sayılır', edited.subject === 'B' && ({}).polluted === undefined);
  const createdInput = JSON.parse('{"__proto__":{"polluted":true},"subject":"C"}');
  const created = board.create(createdInput, { by: 'a' });
  check('proto: create girdisindeki __proto__ yok sayılır', created.subject === 'C' && ({}).polluted === undefined);
  check('proto: dönen görev normal nesne', Object.getPrototypeOf(edited) === Object.prototype);
}

// ── 9) araç yüzü + tool-contract + sistem istemi ───────────────────────────
{
  const MODES = ['plan', 'build', 'ask', 'full'];
  check('araç: 4 araç her modda sunulur', MODES.every((m) => A.TEAM_TOOLS.every((n) => A.toolNamesForMode(m, {}).includes(n))));
  check('araç: TEAM_TOOLS sabiti doğru', A.TEAM_TOOLS.join() === 'team_task_create,team_task_list,team_task_get,team_task_update');
  check('araç: schemasForMode her modda 4 şemayı verir', MODES.every((m) => {
    const names = A.schemasForMode(m, {}).map((t) => t.name);
    return A.TEAM_TOOLS.every((n) => names.includes(n));
  }));
  const schemas = A.schemasForMode('full', {}).filter((t) => t.name.startsWith('team_task'));
  check('araç: şema biçimi (name+description+parameters)', schemas.length === 4
    && schemas.every((s) => typeof s.name === 'string' && typeof s.description === 'string'
      && s.description.length > 40 && s.parameters && s.parameters.type === 'object'));
  const createSchema = schemas.find((s) => s.name === 'team_task_create');
  check('araç: create şeması subject zorunlu',
    !!createSchema && Array.isArray(createSchema.parameters.required) && createSchema.parameters.required.includes('subject')
    && !!createSchema.parameters.properties.blocked_by && !!createSchema.parameters.properties.write_scopes);
  const updateSchema = schemas.find((s) => s.name === 'team_task_update');
  check('araç: update şeması task_id+expected_revision+action zorunlu',
    !!updateSchema && ['task_id', 'expected_revision', 'action'].every((k) => updateSchema.parameters.required.includes(k)));
  check('araç: update eylem enum plan sözleşmesini kapsar',
    !!updateSchema && ['claim', 'complete', 'release', 'reopen', 'edit', 'assign', 'delete'].every((a) => updateSchema.parameters.properties.action.enum.includes(a)));
  const prompt = A.buildSystemPrompt(TMP, 'build', {});
  check('istem: paylaşılan görev panosu notu var', /Shared task board/.test(prompt) && prompt.includes(A.TEAM_BOARD_NOTE));
  check('istem: araç listesi 4 pano aracını sayar',
    /The tool set of this IDE is exactly:[^\n]*team_task_create[^\n]*team_task_update/.test(prompt));
  check('istem: not claim/CAS/tombstone sözleşmesini anlatır',
    /claim/.test(A.TEAM_BOARD_NOTE) && /expected_revision/.test(A.TEAM_BOARD_NOTE) && /tombstone/.test(A.TEAM_BOARD_NOTE));
  check('sözleşme: 4 araç kayıtlı', A.TEAM_TOOLS.every((n) => !!CC.get(n)));
  check('sözleşme: mod setleri tüm modlar', A.TEAM_TOOLS.every((n) => MODES.every((m) => CC.get(n).modes.includes(m))));
  check('sözleşme: readOnly list/get, yazan create/update',
    CC.get('team_task_list').readOnly === true && CC.get('team_task_get').readOnly === true
    && CC.get('team_task_create').readOnly === false && CC.get('team_task_update').readOnly === false);
  check('sözleşme: aile DELEGATE', A.TEAM_TOOLS.every((n) => CC.get(n).family === CC.FAMILIES.DELEGATE));
  check('sözleşme: approval never', A.TEAM_TOOLS.every((n) => CC.get(n).approval === 'never'));
  check('sözleşme: registry.resolve 4 aracı çözer', A.TEAM_TOOLS.every((n) => {
    const r = CC.resolve(n);
    return r && r.source === 'fixed';
  }));
}

// ── 10) yürütücü birim: araç çıktıları (sahte uç gerekmez) ────────────────
{
  const ws = wsOf('arac-birim');
  const ctx = { sandbox: { root: ws }, chatId: 'chat-x' };
  const created = A.teamTool('team_task_create', { subject: 'Araç görevi', description: 'x' }, ctx);
  check('yürütücü: create görev kimliği + claim komutu verir',
    created.isError === false && /task-1/.test(created.output) && /action:"claim"/.test(created.output) && /görev oluşturuldu/.test(created.display));
  const listed = A.teamTool('team_task_list', {}, ctx);
  check('yürütücü: list görev satırıyla döner', listed.isError === false && /task-1/.test(listed.output) && /görev panosu/.test(listed.display));
  const got = A.teamTool('team_task_get', { task_id: 'task-1' }, ctx);
  check('yürütücü: get ayrıntı verir', got.isError === false && /revizyon 1/.test(got.output) && /hazır/.test(got.output));
  check('yürütücü: create aktörü sohbet kimliği (sahiplik kararlı)',
    linesOf(ws)[0].by === 'chat:chat-x');
  const missing = A.teamTool('team_task_get', { task_id: 'task-77' }, ctx);
  check('yürütücü: bilinmeyen görev TİP KODUYLA döner', missing.isError === true && /TEAM_TASK_NOT_FOUND/.test(missing.output));
  const stale = A.teamTool('team_task_update', { task_id: 'task-1', expected_revision: 9, action: 'claim' }, ctx);
  check('yürütücü: eskimiş revizyon kod + kurtarma ipucu verir',
    stale.isError === true && /TEAM_TASK_STALE_REVISION/.test(stale.output) && /team_task_get/.test(stale.output));
  const claimed = A.teamTool('team_task_update', { task_id: 'task-1', expected_revision: 1, action: 'claim' }, ctx);
  check('yürütücü: claim başarılı (in_progress)', claimed.isError === false && /in_progress/.test(claimed.output) && /alındı/.test(claimed.output));
  const badAction = A.teamTool('team_task_update', { task_id: 'task-1', expected_revision: 2, action: 'patlat' }, ctx);
  check('yürütücü: bilinmeyen eylem reddedilir', badAction.isError === true && /TEAM_TASK_INVALID_ARGUMENT/.test(badAction.output));
  const noId = A.teamTool('team_task_update', { expected_revision: 2, action: 'claim' }, ctx);
  check('yürütücü: task_id yoksa INVALID_ARGUMENT', noId.isError === true && /TEAM_TASK_INVALID_ARGUMENT/.test(noId.output));
  const noWs = A.teamTool('team_task_list', {}, { sandbox: {} });
  check('yürütücü: çalışma alanı yoksa anlaşılır hata', noWs.isError === true && /Çalışma alanı yolu olmadan/.test(noWs.output));
}

// ── 11) uçtan uca: sahte uç + gerçek ajan döngüsü ──────────────────────────
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const toolFrame = (id, name, args, index = 0) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });

async function runScript({ workspace, mode = 'full', script, task = 'işi yap', chatId = 'chat', agentTitle = 'Ajan', agentKind = 'chat' }) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      requests.push({ url: req.url, body: (() => { try { return JSON.parse(body); } catch { return null; } })() });
      const step = script[Math.min(n, script.length - 1)];
      n++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(step.frame));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx: 128000 }] },
    request: { model: 'mock-model', task, workspace, mode, run_id: 'run-' + chatId, chat_id: chatId, agent_title: agentTitle, agent_kind: agentKind },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await sleep(30);
  return { summary, requests, events };
}
const evs = (run, name) => run.events.filter(([ev]) => ev === name).map(([, p]) => p);

{
  const ws = wsOf('e2e');
  const run1 = await runScript({
    workspace: ws,
    chatId: 'e2eA',
    agentTitle: 'Sohbet A',
    script: [
      { frame: toolFrame('t1', 'team_task_create', { subject: 'E2E görev', description: 'panodan' }), finish: 'tool_calls' },
      { frame: toolFrame('t2', 'team_task_list', {}), finish: 'tool_calls' },
      { frame: textFrame('bitti') },
    ],
  });
  const createRes = evs(run1, 'tool_result').find((p) => /görev oluşturuldu/.test(String(p.display || '')));
  check('e2e: team_task_create araç yolundan çalıştı', !!createRes && createRes.is_error === false);
  check('e2e: pano dosyası diskte oluştu', fs.existsSync(bfile(ws)));
  check('e2e: görev günlüğe yazıldı',
    linesOf(ws).some((e) => e.type === 'board/task' && e.task.subject === 'E2E görev'));
  const listRes = evs(run1, 'tool_result').find((p) => /görev panosu/.test(String(p.display || '')));
  check('e2e: team_task_list görevi listeledi', !!listRes && /task-1/.test(String(listRes.output)) && listRes.is_error === false);
  const sys1 = (run1.requests[0] && run1.requests[0].body && Array.isArray(run1.requests[0].body.messages) ? run1.requests[0].body.messages : [])
    .filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
  check('e2e: sistem istemi pano sözleşmesini taşır', /Shared task board/.test(sys1) && /team_task_update/.test(sys1));
  check('e2e: araç şemaları istekte gönderildi',
    !!run1.requests[0] && JSON.stringify(run1.requests[0].body).includes('team_task_create'));

  const run2 = await runScript({
    workspace: ws,
    chatId: 'e2eB',
    agentTitle: 'Sohbet B',
    script: [
      { frame: toolFrame('t3', 'team_task_get', { task_id: 'task-1' }), finish: 'tool_calls' },
      { frame: toolFrame('t4', 'team_task_update', { task_id: 'task-1', expected_revision: 1, action: 'claim' }), finish: 'tool_calls' },
      { frame: toolFrame('t5', 'team_task_update', { task_id: 'task-1', expected_revision: 2, action: 'complete' }), finish: 'tool_calls' },
      { frame: textFrame('tamam') },
    ],
  });
  check('e2e: ikinci sohbet aynı panoyu okur', evs(run2, 'tool_result').some((p) => /task-1/.test(String(p.output || '')) && p.is_error === false));
  check('e2e: claim araç yolundan başarılı', evs(run2, 'tool_result').some((p) => /Görev task-1 alındı/.test(String(p.output || ''))));
  check('e2e: complete araç yolundan başarılı', evs(run2, 'tool_result').some((p) => /Görev task-1 tamamlandı/.test(String(p.output || ''))));
  const final = B.createBoard(ws).get('task-1');
  check('e2e: pano kalıcı durumu completed', !!final && final.status === 'completed');
  check('e2e: işlemi yapan sohbet kimliği olayda', linesOf(ws).some((e) => e.action === 'complete' && e.by === 'chat:e2eB'));

  const run3 = await runScript({
    workspace: ws,
    mode: 'plan',
    chatId: 'e2eC',
    agentTitle: 'Sohbet C',
    script: [
      { frame: toolFrame('t6', 'team_task_list', { include_completed: true }), finish: 'tool_calls' },
      { frame: textFrame('ok') },
    ],
  });
  const planList = evs(run3, 'tool_result').find((p) => /görev panosu/.test(String(p.display || '')));
  check('e2e: plan modunda pano listelenir (salt okuma)', !!planList && planList.is_error === false && /task-1/.test(String(planList.output)));
}

// ── 12) DUYARLILIK: bozuk kopyada kapı DÜŞER ──────────────────────────────
//
// Enjeksiyon, panonun KARAR noktalarına yapılır:
//   · DAG: `hasCycle` sonucu yutulur → döngü kabul edilir,
//   · CAS: revizyon karşılaştırması yutulur → eskimiş revizyon kabul edilir.
// İki kopya AYNI duyarlılık denetiminden geçirilir; temiz kopyada ikisi de
// yakalanır, bozulmuş kopyada ikisi de kaçar. Sayılar raporda yazılır.
const SENS_DAG_MARKER = 'if (hasCycle(tasks))';
const SENS_CAS_MARKER = 'if (task.revision !== expectedRevision) {';
const SENS_TOTAL = 2;
let SENS_CLEAN = 0;
let SENS_BROKEN = 0;

function sensitivitySuite(lib) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-team-sens-'));
  const out = { cycleRejected: false, staleRejected: false };
  try {
    const board = lib.createBoard(ws, { now: () => 1 });
    board.create({ subject: 'A' }, { by: 'a' });                             // task-1
    board.create({ subject: 'B', dependsOn: ['task-1'] }, { by: 'a' });      // task-2
    const stale = codeOf(() => board.update('task-1', 99, {}, { action: 'claim', by: 'a' }));
    out.staleRejected = stale === 'TEAM_TASK_STALE_REVISION';
    const rev = lib.createBoard(ws).get('task-1').revision;                  // bozuk CAS'ta 2 olur
    const cycle = codeOf(() => board.update('task-1', rev, { dependsOn: ['task-2'] }, { action: 'edit', by: 'a' }));
    out.cycleRejected = cycle === 'TEAM_TASK_DEPENDENCY_CYCLE';
  } finally {
    try { fs.rmSync(ws, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* yoksay */ }
  }
  return out;
}

{
  const clean = sensitivitySuite(B);
  SENS_CLEAN = [clean.cycleRejected, clean.staleRejected].filter(Boolean).length;
  check('duyarlılık: temiz panoda DAG döngüsü reddedilir', clean.cycleRejected);
  check('duyarlılık: temiz panoda eskimiş revizyon reddedilir', clean.staleRejected);

  let broken = null;
  let brokenLib = null;
  const sensDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-team-broken-'));
  try {
    const src = fs.readFileSync(path.join(appDir, 'providers', 'team-board.js'), 'utf8');
    check('duyarlılık: DAG enjeksiyon çapası bulunur', src.includes(SENS_DAG_MARKER));
    check('duyarlılık: CAS enjeksiyon çapası bulunur', src.includes(SENS_CAS_MARKER));
    let patched = src;
    if (patched.includes(SENS_DAG_MARKER)) patched = patched.replace(SENS_DAG_MARKER, 'if (false && hasCycle(tasks))');
    if (patched.includes(SENS_CAS_MARKER)) patched = patched.replace(SENS_CAS_MARKER, 'if (false && task.revision !== expectedRevision) {');
    check('duyarlılık: bozuk kopya gerçekten değişti', patched !== src);
    fs.writeFileSync(path.join(sensDir, 'team-board.js'), patched, 'utf8');
    // Panonun tek çalışma-zamanı bağımlılığı appdir.js: geçici kopyada da bulunmalı.
    fs.copyFileSync(path.join(appDir, 'providers', 'appdir.js'), path.join(sensDir, 'appdir.js'));
    delete require.cache[path.join(sensDir, 'team-board.js')];
    brokenLib = require(path.join(sensDir, 'team-board.js'));
    broken = sensitivitySuite(brokenLib);
    SENS_BROKEN = [broken.cycleRejected, broken.staleRejected].filter(Boolean).length;
    check('duyarlılık: bozulmuş kopyada döngü YUTULUYOR (kapı hassas)', broken.cycleRejected === false);
    check('duyarlılık: bozulmuş kopyada eskimiş revizyon YUTULUYOR (kapı hassas)', broken.staleRejected === false);
  } finally {
    try { fs.rmSync(sensDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* yoksay */ }
    for (const k of Object.keys(require.cache)) if (k.includes('remona-team-broken-')) delete require.cache[k];
  }
}

// ── kapsam + rapor ─────────────────────────────────────────────────────────
check('kapsam: kontrol sayısı >= 60', results.length >= 60, String(results.length));

let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + String(r.extra).slice(0, 200) : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
console.log(`temiz ${SENS_CLEAN}/${SENS_TOTAL} · bozulmuş ${SENS_BROKEN}/${SENS_TOTAL}`);
for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await sleep(300); }
}
process.exit(failed === 0 ? 0 : 1);
