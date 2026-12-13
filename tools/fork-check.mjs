#!/usr/bin/env node
// reMona — sohbet dallandırma kapısı (Faz 3, Codex `thread/fork` eşi).
//
// KAPSAM:
//   1) tur bölme (kullanıcı mesajı sınırları)
//   2) 'truncate': fromTurn'a kadar TAM geçmiş; 'empty': geçmiş YOK + devir özeti
//   3) ayarlar taşınır, kuyruk/akan koşu taşınmaz
//   4) ORİJİNAL DEĞİŞMEZ (hash önce/sonra)
//   5) forkedFrom doğru; alt ajan sohbeti reddedilir
//   6) kablolama: shared/remona-api.js ↔ main.js ↔ preload.js ↔ renderer
//
// NEGATİF TEST: orijinali mutasyona uğratan bir uygulama, kuyruğu taşıyan ya
// da alt ajanı dallandıran bir uygulama bu kapıyı DÜŞÜRÜR.
//
// Kullanım: node tools/fork-check.mjs

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const F = require(path.join(appDir, 'providers', 'fork.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });

// ── örnek sohbet: 5 tur ─────────────────────────────────────────────────────
function makeChat() {
  const messages = [];
  for (let t = 1; t <= 5; t++) {
    messages.push({ role: 'user', content: `istek ${t}` });
    messages.push({ role: 'assistant', content: `yanıt ${t}`, timeline: [{ kind: 'text', text: `yanıt ${t}` }] });
  }
  return {
    id: 'c1', title: 'Uzun sohbet', mode: 'agent', model: 'p/model', permMode: 'ask',
    planFirst: false, effort: 'high', search: 'web', workspace: 'C:/w', projectId: 'p1',
    messages, createdAt: 1, updatedAt: 2,
    queue: [{ id: 'q1', text: 'gönderilmemiş' }], streamRunId: 'run-1',
  };
}

const hash = (o) => crypto.createHash('sha1').update(JSON.stringify(o)).digest('hex');

// ── 1. tur bölme ────────────────────────────────────────────────────────────
{
  const chat = makeChat();
  const turns = F.turnsOf(chat);
  check('tur: 5 kullanıcı turu bulunur', turns.length === 5, turns.length);
  check('tur: ilk tur 0..1 aralığı', turns[0].start === 0 && turns[0].end === 1, JSON.stringify(turns[0]));
  check('tur: son turun metni', turns[4].userText === 'istek 5' && turns[4].assistantText === 'yanıt 5');
  check('tur: boş sohbet 0 tur', F.turnsOf({ messages: [] }).length === 0);
}

// ── 2. truncate: tam geçmiş ─────────────────────────────────────────────────
{
  const chat = makeChat();
  const before = hash(chat);
  const r = F.forkRecord(chat, { fromTurn: 3, mode: 'truncate', now: 1000, id: 'f1' });
  check('truncate: başarılı', r.ok === true && !!r.chat);
  check('truncate: 3 tur = 6 mesaj kopyalandı', r.chat.messages.length === 6, r.chat.messages.length);
  check('truncate: son kopya 3. turun yanıtı', r.chat.messages[5].content === 'yanıt 3');
  check('truncate: özet yok', !r.chat.forkSummary);
  check('truncate: forkedFrom doğru', r.chat.forkedFrom.chatId === 'c1' && r.chat.forkedFrom.turn === 3 && r.chat.forkedFrom.at === 1000);
  check('truncate: yeni kimlik', r.chat.id === 'f1' && r.chat.id !== chat.id);
  check('ORİJİNAL DEĞİŞMEDİ (hash)', hash(chat) === before);
  check('truncate: ayarlar taşındı', r.chat.model === 'p/model' && r.chat.permMode === 'ask' && r.chat.effort === 'high' && r.chat.workspace === 'C:/w');
  check('truncate: kuyruk/akan koşu TAŞINMADI', r.chat.queue === undefined && r.chat.streamRunId === undefined);
  check('truncate: başlık "dal" işaretli', /· dal$/.test(r.chat.title), r.chat.title);
}

// ── 3. empty: geçmiş yok, devir özeti var ───────────────────────────────────
{
  const chat = makeChat();
  const r = F.forkRecord(chat, { fromTurn: 5, mode: 'empty', now: 2000, id: 'f2' });
  check('empty: mesaj taşınmaz', r.ok === true && r.chat.messages.length === 0);
  check('empty: devir özeti var', typeof r.chat.forkSummary === 'string' && r.chat.forkSummary.includes('istek 1'));
  check('empty: özet tavanı aşılmaz', r.chat.forkSummary.length <= F.SUMMARY_MAX + 1, r.chat.forkSummary.length);
  check('empty: promptNote ilk göreve eklenir', F.promptNote(r.chat).includes('DEVİR NOTU'));
  check('empty: özetsiz sohbette promptNote boş', F.promptNote({}) === '');
}

// ── 4. sınırlar ve reddetme ─────────────────────────────────────────────────
{
  const chat = makeChat();
  const clampHigh = F.forkRecord(chat, { fromTurn: 99, mode: 'truncate' });
  check('sınır: fromTurn>tur sayısı kırpılır', clampHigh.chat.messages.length === 10, clampHigh.chat.messages.length);
  const clampLow = F.forkRecord(chat, { fromTurn: -5, mode: 'truncate' });
  check('sınır: negatif fromTurn 0 olur', clampLow.chat.messages.length === 0);
  check('sınır: geçersiz mod "empty" sayılır', F.normalizeOptions({ mode: 'saçma' }, 3).mode === 'empty');
  check('reddet: alt ajan sohbeti', F.forkRecord({ id: 's1', sub: { parentId: 'c1' }, messages: [] }, {}).ok === false);
  check('reddet: kimliksiz kayıt', F.forkRecord({ messages: [] }, {}).ok === false);
  check('kopya: mesaj nesneleri paylaşılmaz', (() => {
    const r = F.forkRecord(chat, { fromTurn: 2, mode: 'truncate' });
    r.chat.messages[0].content = 'değişti';
    return chat.messages[0].content === 'istek 1';
  })());
}

// ── 5. kablolama ────────────────────────────────────────────────────────────
function read(rel) {
  try { return fs.readFileSync(path.join(appDir, rel), 'utf8'); } catch { return ''; }
}
{
  const api = read('shared/remona-api.js');
  check('yüzey: chatFork → chat:fork', /chatFork:\s*\{\s*channel:\s*'chat:fork'/.test(api));
  const main = read('main.js');
  check('ana süreç: ipcMain chat:fork kayıtlı', main.includes("ipcMain.handle('chat:fork'"));
  check('ana süreç: saf çekirdeği kullanır', main.includes("require('./providers/fork')") && main.includes('fork.forkRecord'));
  const pre = read('preload.js');
  check('preload: kanal üretildi', pre.includes('chat:fork'));
  const app = read('renderer/app.js');
  check('arayüz: menü eylemi', app.includes("data-act=\"fork\"") || app.includes("act === 'fork'"));
  check('arayüz: chatFork çağrısı', app.includes('window.remona.chatFork('));
  check('arayüz: dal rozeti', app.includes('ci-fork') && app.includes('forkedFrom'));
  check('arayüz: devir notu göreve eklenir', app.includes('chat.forkSummary'));
  const html = read('renderer/index.html');
  check('HTML: menüde "Buradan dal oluştur"', html.includes('data-act="fork"'));
  const css = read('renderer/styles.css');
  check('CSS: dal rozeti stili', css.includes('.ci-fork'));
}

// ── rapor ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
