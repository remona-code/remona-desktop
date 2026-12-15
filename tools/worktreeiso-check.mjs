#!/usr/bin/env node
// Alt ajan YALITIM (worktree) denetimi — A04 "İzolasyon hatasında dur".
//
//   node tools/worktreeiso-check.mjs
//
// Sözleşme (fail-closed): `workspace:"worktree"` İSTENDİĞİ hâlde yalıtım
// sağlanamıyorsa alt ajan ANA ÇALIŞMA DİZİNİNDE BAŞLATILMAZ. Kart ve alt ajan
// kaydı hata durumu + makine okunur kod taşır. Varsayılan `inherit` yolu
// değişmez.
//
// Her senaryo GERÇEK bir geçici git deposunda koşar ve ana çalışma ağacının
// önce/sonra fotoğrafını karşılaştırır:
//   · dosya listesi + SHA-256 içerik özetleri (`.git` hariç; başarılı S5'te
//     `.remona/worktrees` de hariç — worktree oraya AÇILIR),
//   · `git status --porcelain=v1 -uall` çıktısı,
//   · önceden var olan commit edilmemiş kullanıcı düzenlemesinin korunması.
//
// Senaryolar: S1 worktree add hatası (dal zaten var / geçersiz taban),
// S2 köprü yok / köprü fırlatıyor, S3 hedef yolda (a) ilgisiz dizin,
// (b) yanlış dalda worktree, (c) bayat/askıda worktree, S4 kayıtlı worktree'si
// kaybolmuş sürdürülen oturum, S5 başarılı oluşturma (bugünkü davranış korunur).
//
// Electron ve model/ağ YOKTUR; yalnız yerel git çalışır.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const G = require(path.join(appDir, 'providers', 'git.js'));
const SUBSRC = fs.readFileSync(path.join(appDir, 'renderer', 'subagents.js'), 'utf8');

let checks = 0;
let failures = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL  ' + name + (detail ? '\n      ' + String(detail).slice(0, 500) : ''));
  } else {
    console.log('ok    ' + name);
  }
}

process.env.GIT_AUTHOR_NAME = 'reMona Test';
process.env.GIT_AUTHOR_EMAIL = 'test@remona.local';
process.env.GIT_COMMITTER_NAME = 'reMona Test';
process.env.GIT_COMMITTER_EMAIL = 'test@remona.local';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-wtiso-'));
const REPO = path.join(TMP, 'repo');

// ── ana ağaç fotoğrafı ─────────────────────────────────────────────────────

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function walkFiles(root, rel = '', out = []) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!rel && e.name === '.git') continue; // depo meta verisi ana ağaç DEĞİL
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) walkFiles(root, r, out);
    else if (e.isFile()) out.push(r);
  }
  return out;
}

async function snapshot({ includeRemona = true } = {}) {
  const files = walkFiles(REPO)
    .filter((f) => includeRemona || !f.startsWith('.remona/'))
    .sort()
    .map((f) => [f, sha256(fs.readFileSync(path.join(REPO, ...f.split('/'))))]);
  const st = await G.run(REPO, ['--no-optional-locks', 'status', '--porcelain=v1', '-uall']);
  return { files, status: String(st.out || '') };
}

const snapEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const snapDetail = (a, b) => JSON.stringify({ before: a, after: b });

// ── renderer koşum kabuğu (Electron'suz) ───────────────────────────────────

function makeApi(runAgent, uidStart = 0) {
  let uid = uidStart;
  return {
    state: { config: { workspace: REPO, subagents: { max: 3 } }, chats: [], stopFlags: {}, pendingAtts: {} },
    resolveWorkspace: () => REPO,
    permOf: () => 'full',
    pickSubEffort: () => 'low',
    uid: () => 'c' + (++uid),
    esc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    clipOutput: (s) => String(s || ''),
    persist() {}, scheduleRender() {}, renderChatList() {}, renderChat() {},
    toast() {}, ICON: () => '', PERM_MODES: {},
    isStreaming: () => false,
    turnRuns: 0,
    runTurnWithRetry() { this.turnRuns = (this.turnRuns || 0) + 1; },
    steer() {},
    requestStop() {},
    selectChat() {},
    runAgent,
    hasResumableWork: () => false,
    resumeFromPartial() {},
    isTransientError: () => false,
  };
}

function loadSubagents(api, remona) {
  const win = { remona };
  const doc = { querySelector: () => null };
  new Function('window', 'document', SUBSRC)(win, doc);
  const R = win.RemonaSubagents;
  R.init(api);
  return { R, api };
}

function parentChat(api, id) {
  const chat = {
    id, mode: 'agent', title: 'ana sohbet', workspace: REPO, model: 'mock-model',
    permMode: 'full', messages: [], updatedAt: Date.now(),
  };
  api.state.chats.push(chat);
  return chat;
}

const neverRun = async () => { throw new Error('runAgent çağrılmamalıydı'); };
// Yalıtım hatasında çalışma alanı ERİŞİLEMEZ bir yola kilitlenir: ana dizin
// değil, var olmayan yol (Sandbox reddeder).
const isBlockedWorkspace = (ws) => !!ws && ws !== REPO && !fs.existsSync(ws)
  && /isolation-unavailable/.test(String(ws).replace(/[\\/]+/g, '/'));
const realBridge = { gitWorktreeCreate: (ws, name, opts) => G.worktreeCreate(ws, name, opts) };

// ── depo kurulumu ──────────────────────────────────────────────────────────
//
// `.remona/` gitignore'dadır (git.js sözleşmesi): worktree meta verisi ana
// ağacın KULLANICI durumuna karışmaz. Kullanıcının commit edilmemiş
// düzenlemesi + izlenmeyen notu senaryolardan ÖNCE vardır ve SONRA korunur.
fs.mkdirSync(REPO, { recursive: true });
{
  const init = await G.run(REPO, ['init', '-q', '-b', 'main']);
  check('ortam: geçici depo kuruldu', init.ok === true, init.err);
  fs.writeFileSync(path.join(REPO, '.gitignore'), '.remona/\n');
  fs.writeFileSync(path.join(REPO, 'src.txt'), 'taban sürüm\n');
  await G.stage(REPO, ['.gitignore', 'src.txt']);
  const c = await G.commit(REPO, 'ilk commit');
  check('ortam: ilk commit', c.ok === true, JSON.stringify(c));
  fs.writeFileSync(path.join(REPO, 'src.txt'), 'kullanıcının commit edilmemiş düzenlemesi\n');
  fs.writeFileSync(path.join(REPO, 'kullanici-notu.txt'), 'kullanıcı notu\n');
  const st = await G.status(REPO);
  check('ortam: kullanıcı değişikliği + izlenmeyen dosya hazır',
    st.counts.unstaged === 1 && st.counts.untracked === 1, JSON.stringify(st.counts));
}

const USER_EDIT = 'kullanıcının commit edilmemiş düzenlemesi\n';

// ── S1 · worktree add hatası ───────────────────────────────────────────────

{
  const before = await snapshot();
  // Aynı adda dal önceden var: `git worktree add -b` düşer.
  await G.run(REPO, ['branch', 'remona/sa-c1']);
  const before2 = await snapshot();
  check('S1: dal hazırlığı ana ağacı değiştirmez', snapEq(before, before2));
  const { R, api } = loadSubagents(makeApi(neverRun), realBridge);
  const parent = parentChat(api, 'p1');
  const items = await R.spawn(parent, [{ task: 'yalıtılmış iş', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot();
  check('S1: dal zaten var → kart HATA (kod exists)', items.length === 1
    && items[0].part.status === 'error' && items[0].part.errorCode === 'exists',
    JSON.stringify(items.map((x) => x.part)));
  check('S1: alt ajan ana dizinde BAŞLATILMADI (çalışma alanı kilitli)', isBlockedWorkspace(items[0].child.workspace),
    JSON.stringify({ workspace: items[0].child.workspace }));
  check('S1: sohbet + kart aynı hata durumunu taşır', items[0].child.sub.status === 'error'
    && items[0].child.sub.isolationError?.code === 'exists'
    && /ana dizinde başlatılmadı/.test(items[0].part.error), JSON.stringify(items[0].child.sub));
  check('S1: ANA AĞAÇ SIFIR DEĞİŞİM (dosyalar + status)', snapEq(before2, after), snapDetail(before2, after));
  check('S1: hedef klasör oluşmadı', !fs.existsSync(path.join(REPO, '.remona', 'worktrees', 'sa-c1')));
  // Kart GERÇEKTEN çiziyor: mesaj + makine kodu (mevcut hata satırı düzeni).
  let card = '';
  try {
    items[0].part.uiOpen = true; // hata metni kart AÇIKKEN çizilir (bugünkü düzen)
    card = R.cardHTML(items[0].part, 0, 0);
  } catch (e) { card = 'CARD HATASI: ' + String(e && e.message); }
  check('S1: kartta Türkçe mesaj + kod görünür',
    /ana dizinde başlatılmadı/.test(card) && /<code>exists<\/code>/.test(card), card.slice(0, 400));
}

{
  // Geçersiz taban sürümü: sağlayıcı katmanı ayrıntılı kod döndürür.
  const before = await snapshot();
  const bad = await G.worktreeCreate(REPO, 'sa-badbase', { base: 'yok-boyle-bir-ref' });
  const after = await snapshot();
  check('S1b: geçersiz taban → error=badbase', bad.ok === false && bad.error === 'badbase', JSON.stringify(bad));
  check('S1b: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

// ── S2 · köprü yok / köprü fırlatıyor ─────────────────────────────────────

{
  const before = await snapshot();
  const { R, api } = loadSubagents(makeApi(neverRun), undefined);
  const parent = parentChat(api, 'p2');
  const items = await R.spawn(parent, [{ task: 'köprüsüz iş', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot();
  check('S2a: köprü yok → kart HATA (kod no-ipc)', items[0]?.part.status === 'error'
    && items[0].part.errorCode === 'no-ipc', JSON.stringify(items[0]?.part));
  check('S2a: alt ajan çalışma alanı kilitli (ana dizin değil)', isBlockedWorkspace(items[0].child.workspace));
  check('S2a: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

{
  const before = await snapshot();
  const throwBridge = { gitWorktreeCreate: async () => { throw new Error('köprü koptu'); } };
  const { R, api } = loadSubagents(makeApi(neverRun), throwBridge);
  const parent = parentChat(api, 'p3');
  const items = await R.spawn(parent, [{ task: 'fırlatan köprü', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot();
  check('S2b: köprü fırlatıyor → kart HATA (kod ipc-error)', items[0]?.part.status === 'error'
    && items[0].part.errorCode === 'ipc-error', JSON.stringify(items[0]?.part));
  check('S2b: alt ajan ana dizinde BAŞLATILMADI', isBlockedWorkspace(items[0].child.workspace));
  check('S2b: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

// ── S3 · hedef yol zaten var ───────────────────────────────────────────────

{
  // (a) İlgisiz düz dizin + kullanıcı dosyası: OK denmez, SİLİNMEZ.
  const target = path.join(REPO, '.remona', 'worktrees', 'sa-c1');
  fs.mkdirSync(target, { recursive: true });
  const userFile = path.join(target, 'kullanici-isi.txt');
  fs.writeFileSync(userFile, 'bu dosya korunmalı\n');
  const before = await snapshot();
  const { R, api } = loadSubagents(makeApi(neverRun), realBridge);
  const parent = parentChat(api, 'p4');
  const items = await R.spawn(parent, [{ task: 'ilgisiz dizin', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot();
  check('S3a: ilgisiz dizin → kart HATA (kod unrelated)', items[0]?.part.status === 'error'
    && items[0].part.errorCode === 'unrelated', JSON.stringify(items[0]?.part));
  check('S3a: alt ajan ana dizinde BAŞLATILMADI', isBlockedWorkspace(items[0].child.workspace));
  check('S3a: kullanıcı dosyası SİLİNMEDİ/değişmedi',
    fs.existsSync(userFile) && fs.readFileSync(userFile, 'utf8') === 'bu dosya korunmalı\n');
  check('S3a: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

{
  // (b) Aynı yolda FARKLI dalda gerçek worktree: OK denmez.
  const target = path.join(REPO, '.remona', 'worktrees', 'sa-c1');
  fs.rmSync(target, { recursive: true, force: true });
  await G.run(REPO, ['worktree', 'add', '-b', 'remona/baska-dal', target, 'HEAD']);
  const before = await snapshot();
  const { R, api } = loadSubagents(makeApi(neverRun), realBridge);
  const parent = parentChat(api, 'p5');
  const items = await R.spawn(parent, [{ task: 'yanlış dal', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot();
  check('S3b: yanlış dal → kart HATA (kod wrongbranch)', items[0]?.part.status === 'error'
    && items[0].part.errorCode === 'wrongbranch', JSON.stringify(items[0]?.part));
  check('S3b: alt ajan ana dizinde BAŞLATILMADI', isBlockedWorkspace(items[0].child.workspace));
  check('S3b: mevcut worktree yerinde duruyor (silinmedi)',
    fs.existsSync(path.join(target, '.git')) && (await G.worktreeList(REPO)).worktrees.some((w) => w.branch === 'remona/baska-dal'));
  check('S3b: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

{
  // (c) Kaydı kalmış ama dizini silinmiş (bayat/prunable) worktree.
  const target = path.join(REPO, '.remona', 'worktrees', 'sa-c1');
  fs.rmSync(target, { recursive: true, force: true }); // kayıt .git'te kalır
  const list = await G.worktreeList(REPO);
  const stale = list.worktrees.find((w) => /sa-c1$/.test(String(w.path).replace(/\\/g, '/')));
  check('S3c: bayat worktree kaydı hazır (prunable)', !!stale && stale.prunable === true, JSON.stringify(stale));
  const direct = await G.worktreeCreate(REPO, 'sa-c1', { expectExisting: true, path: target, branch: 'remona/baska-dal' });
  check('S3c: kayıtlı ağaç yoksa sağlayıcı error=stale (yeni ağaç AÇMAZ)',
    direct.ok === false && direct.error === 'stale', JSON.stringify(direct));
  const before = await snapshot();
  const { R, api } = loadSubagents(makeApi(neverRun), realBridge);
  const parent = parentChat(api, 'p6');
  const items = await R.spawn(parent, [{ task: 'bayat kayıt', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot();
  check('S3c: bayat kayıt → kart HATA (exists/stale)', items[0]?.part.status === 'error'
    && (items[0].part.errorCode === 'exists' || items[0].part.errorCode === 'stale'),
    JSON.stringify(items[0]?.part));
  check('S3c: alt ajan ana dizinde BAŞLATILMADI', isBlockedWorkspace(items[0].child.workspace));
  check('S3c: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

// ── S4 · sürdürülen oturumun kayıtlı worktree'si kayıp ─────────────────────

{
  const gone = path.join(REPO, '.remona', 'worktrees', 'sa-r1');
  const before = await snapshot();
  const { R, api } = loadSubagents(makeApi(neverRun), realBridge);
  const parent = parentChat(api, 'p7');
  const old = {
    id: 'r1', title: 'sürdürülen alt ajan', mode: 'agent', workspace: gone, model: 'mock-model',
    messages: [], createdAt: Date.now(), updatedAt: Date.now(),
    sub: {
      parentId: parent.id, title: 'sürdürülen alt ajan', task: 'önceki iş', status: 'stopped',
      isolation: 'worktree', worktree: gone, worktreeBranch: 'remona/sa-r1',
    },
  };
  api.state.chats.push(old);
  const items = await R.spawn(parent, [{ task: 'devam et', session: 'r1', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot();
  check('S4: kayıp worktree → kart HATA (kod stale)', items[0]?.part.status === 'error'
    && items[0].part.errorCode === 'stale', JSON.stringify(items[0]?.part));
  check('S4: alt ajan ana dizinde BAŞLATILMADI (workspace kilitli)', isBlockedWorkspace(items[0].child.workspace),
    JSON.stringify({ workspace: items[0].child.workspace }));
  check('S4: hata kaydı sohbette kalıcı', old.sub.status === 'error' && old.sub.isolationError?.code === 'stale',
    JSON.stringify(old.sub));
  check('S4: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

{
  // Kayıtlı yol VAR ama bu deponun worktree'si değil (ilgisiz dizin).
  const fake = path.join(REPO, '.remona', 'worktrees', 'sa-r2');
  fs.mkdirSync(fake, { recursive: true });
  fs.writeFileSync(path.join(fake, 'kullanici-isi.txt'), 'korunmalı\n');
  const before = await snapshot();
  const { R, api } = loadSubagents(makeApi(neverRun), realBridge);
  const parent = parentChat(api, 'p8');
  const old = {
    id: 'r2', title: 'sürdürülen alt ajan 2', mode: 'agent', workspace: fake, model: 'mock-model',
    messages: [], createdAt: Date.now(), updatedAt: Date.now(),
    sub: {
      parentId: parent.id, title: 'sürdürülen alt ajan 2', task: 'önceki iş', status: 'stopped',
      isolation: 'worktree', worktree: fake, worktreeBranch: 'remona/sa-r2',
    },
  };
  api.state.chats.push(old);
  const items = await R.spawn(parent, [{ task: 'devam et', session: 'r2' }], { autoContinue: false });
  const after = await snapshot();
  check('S4b: kayıtlı yol ilgisiz dizin → kart HATA (kod unrelated)', items[0]?.part.status === 'error'
    && items[0].part.errorCode === 'unrelated', JSON.stringify(items[0]?.part));
  check('S4b: alt ajan ana dizinde BAŞLATILMADI', isBlockedWorkspace(items[0].child.workspace));
  check('S4b: kullanıcı dosyası korundu', fs.readFileSync(path.join(fake, 'kullanici-isi.txt'), 'utf8') === 'korunmalı\n');
  check('S4b: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

// ── S4c/S4d · yeniden çalıştırma ve doğrudan mesaj da ana dize düşmez ──────

{
  const gone = path.join(REPO, '.remona', 'worktrees', 'sa-r3');
  const before = await snapshot();
  const ran = [];
  const runAgent = async (chat) => { ran.push(chat.id); };
  const { R, api } = loadSubagents(makeApi(runAgent), realBridge);
  const parent = parentChat(api, 'p10');
  const child = {
    id: 'r3', title: 'yeniden çalıştır', mode: 'agent', workspace: gone, model: 'mock-model',
    messages: [], createdAt: Date.now(), updatedAt: Date.now(),
    sub: {
      parentId: parent.id, title: 'yeniden çalıştır', task: 'iş', status: 'error',
      isolation: 'worktree', worktree: gone, worktreeBranch: 'remona/sa-r3',
    },
  };
  api.state.chats.push(child);
  const part = {
    kind: 'subagent', id: 'sr3-2', chatId: 'r3', title: 'yeniden çalıştır', task: 'iş',
    mode: 'full', status: 'error', startedAt: Date.now(), error: 'eski hata',
  };
  parent.messages.push({ role: 'assistant', content: '', timeline: [part] });
  const ev = {
    type: 'click',
    target: { closest: (sel) => (sel === '[data-sub-retry]' ? { dataset: { subRetry: '0:0' } } : null) },
  };
  R.handleClick(ev, parent);
  await new Promise((r) => setTimeout(r, 100));
  const after = await snapshot();
  check('S4c: "Yeniden çalıştır" kayıp worktree’de ana dize DÜŞMEZ',
    part.status === 'error' && part.errorCode === 'stale' && ran.length === 0
      && isBlockedWorkspace(child.workspace), JSON.stringify({ part, ws: child.workspace, ran }));
  check('S4c: ANA AĞAÇ SIFIR DEĞİŞİM', snapEq(before, after), snapDetail(before, after));
}

{
  const { R, api } = loadSubagents(makeApi(neverRun), realBridge);
  const parent = parentChat(api, 'p11');
  const child = {
    id: 'r4', title: 'doğrudan mesaj', mode: 'agent', workspace: path.join(REPO, '.remona', 'isolation-unavailable', 'sa-r4'),
    model: 'mock-model', messages: [], createdAt: Date.now(), updatedAt: Date.now(),
    sub: {
      parentId: parent.id, title: 'doğrudan mesaj', task: 'iş', status: 'error', isolation: 'worktree',
      isolationError: { code: 'stale', reason: 'stale', message: 'Kayıtlı çalışma ağacı bulunamadı ya da bayat — alt ajan ana dizinde başlatılmadı' },
    },
  };
  api.state.chats.push(child);
  const input = { value: 'devam et' };
  const form = { dataset: { subForm: 'r4' }, querySelector: () => input };
  const ev = {
    type: 'submit',
    preventDefault() {},
    target: { closest: (sel) => (sel === '[data-sub-form]' ? form : null) },
  };
  R.handleClick(ev, parent);
  check('S4d: doğrudan mesaj yalıtım hatasında alt ajanı BAŞLATMAZ',
    api.turnRuns === 0 && child.messages.length === 0 && child.sub.status === 'error',
    JSON.stringify({ turnRuns: api.turnRuns, messages: child.messages.length }));
}

// ── S5 · başarılı oluşturma (bugünkü davranış korunur) ─────────────────────

{
  const before = await snapshot({ includeRemona: false });
  const ran = [];
  const runAgent = async (chat) => {
    ran.push(chat.workspace);
    // Çocuğun yazdığı dosya WORKTREE'ye gider, ana ağaca değil.
    fs.writeFileSync(path.join(chat.workspace, 'ajan-cikti.txt'), 'çocuk çıktısı\n');
  };
  const { R, api } = loadSubagents(makeApi(runAgent, 50), realBridge);
  const parent = parentChat(api, 'p9');
  const items = await R.spawn(parent, [{ task: 'yalıtılmış başarılı iş', workspace: 'worktree' }], { autoContinue: false });
  const after = await snapshot({ includeRemona: false });
  const child = items[0]?.child;
  const part = items[0]?.part;
  const wantPath = path.join(REPO, '.remona', 'worktrees', 'sa-c51');
  check('S5: alt ajan İZOLE worktree yolunda koştu',
    ran.length === 1 && child.workspace === wantPath && fs.existsSync(path.join(wantPath, 'ajan-cikti.txt')),
    JSON.stringify({ ran, ws: child.workspace, wantPath }));
  check('S5: dal kaydedildi (sohbet + kart)',
    child.sub.worktreeBranch === 'remona/sa-c51' && child.sub.worktree === wantPath
      && part.worktreeBranch === 'remona/sa-c51' && part.status === 'done', JSON.stringify({ sub: child.sub, part }));
  check('S5: çocuk ana ağaca YAZMADI (kullanıcı dosyaları aynı)', snapEq(before, after), snapDetail(before, after));
  check('S5: kullanıcı düzenlemesi korundu', fs.readFileSync(path.join(REPO, 'src.txt'), 'utf8') === USER_EDIT);
  const br = await G.branches(REPO);
  check('S5: çalışma ağacı dalı depoda kayıtlı', br.branches.some((b) => b.name === 'remona/sa-c51'), JSON.stringify(br.branches.map((b) => b.name)));
}

// ── sonuç ──────────────────────────────────────────────────────────────────

for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await new Promise((r) => setTimeout(r, 300)); }
}

console.log(`\n${checks - failures}/${checks} geçti`);
process.exit(failures === 0 ? 0 : 1);
