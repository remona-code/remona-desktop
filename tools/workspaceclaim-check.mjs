#!/usr/bin/env node
// reMona — ÇALIŞMA ALANI SAHİPLİĞİ denetimi (B05).
//
//   node tools/workspaceclaim-check.mjs
//
// Sözleşme (REMONA-PLAN.md §11 B05): "Var olan dizinde kök, dal ve görev
// eşleşir. İlgisiz dizin reddedilir ve kaydedilmemiş kullanıcı işi korunur."
//
// Bu betik iki katmanı ayrı sınar:
//   1) providers/workspace-claim.js → GERÇEK geçici git depoları ve worktree
//      kayıtları üzerinde allow/reject matrisi. Her senaryodan ÖNCE ve SONRA
//      ana çalışma ağacının fotoğrafı alınır: dosya listesi + SHA-256 özetleri
//      + `git status --porcelain=v1 -uall`. Önceden var olan commit edilmemiş
//      kullanıcı düzenlemesi her senaryoda BAYT AYNI kalmalıdır.
//   2) providers/gateway.js → kaynak sözleşmesi: koşu işleyicisi defter
//      açılmadan ve ajan çağrılmadan önce workspace-claim'i çağırır; SSE
//      başlığı doğrulamadan sonra yazılır; ret gövdesi `workspace_mismatch`.
//      Uçtan uca HTTP ret vakası tools/gateway-check.mjs içindedir.
//
// Electron, model, ağ ve harici paket YOKTUR; yalnız yerel git çalışır.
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
const W = require(path.join(appDir, 'providers', 'workspace-claim.js'));

let checks = 0;
let failures = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL  ' + name + (detail ? '\n      ' + String(detail).slice(0, 700) : ''));
  } else {
    console.log('ok    ' + name);
  }
}

process.env.GIT_AUTHOR_NAME = 'reMona Test';
process.env.GIT_AUTHOR_EMAIL = 'test@remona.local';
process.env.GIT_COMMITTER_NAME = 'reMona Test';
process.env.GIT_COMMITTER_EMAIL = 'test@remona.local';

// Geçici alan: $TEMP/remona-plan-B05/run-XXXX (görev tanımı gereği).
const scratchBase = path.join(os.tmpdir(), 'remona-plan-B05');
fs.mkdirSync(scratchBase, { recursive: true });
const TMP = fs.mkdtempSync(path.join(scratchBase, 'run-'));
const PARENT = path.join(TMP, 'repo');
const PLAIN_PARENT = path.join(TMP, 'duz-ust');
const UNRELATED = path.join(TMP, 'ilgisiz');
const UNRELATED2 = path.join(TMP, 'ilgisiz-2');
const ROOT_PLAIN = path.join(TMP, 'kok-duz');
const MISSING_ROOT = path.join(TMP, 'yok-kok');
const MISSING_CHILD = path.join(TMP, 'yok-cocuk');
const FILE_CLAIM = path.join(TMP, 'dosya.txt');
const OUTSIDE = path.join(TMP, 'disarida');
const OTHER = path.join(TMP, 'baska-repo');
const OTHER_WT = path.join(TMP, 'baska-agac');
const WT_OK = path.join(PARENT, '.remona', 'worktrees', 'sa-ok');
const WT_WRONG = path.join(PARENT, '.remona', 'worktrees', 'sa-wrong');
const WT_STALE = path.join(PARENT, '.remona', 'worktrees', 'sa-stale');
const WT_GONE = path.join(PARENT, '.remona', 'worktrees', 'sa-gone');
const WT_DETACHED = path.join(PARENT, '.remona', 'worktrees', 'sa-detached');
const SRC = path.join(PARENT, 'src.txt');
const USER_EDIT = 'kullanıcının commit edilmemiş düzenlemesi\n';
const USER_NOTE = 'kullanıcı notu\n';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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

// snapshot — ana ağacın fotoğrafı (kullanıcı işi + git durumu). `.remona`
// DAHİL: doğrulama hiçbir yere yazmamalı; worktree hazırlığı senaryodan önce
// bittiği için fark yalnız doğrulamanın etkisini gösterir.
async function snapshot() {
  const files = walkFiles(PARENT)
    .sort()
    .map((f) => [f, sha256(fs.readFileSync(path.join(PARENT, ...f.split('/'))))]);
  const st = await G.run(PARENT, ['--no-optional-locks', 'status', '--porcelain=v1', '-uall']);
  return { files, status: String(st.out || '') };
}

const snapEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── doğrulama bağımlılıkları (gerçek fs/git; modül bağımsız kalır) ─────────

const DEPS = {
  fs,
  path,
  git: {
    repoRoot: (dir) => G.repoRoot(dir),
    worktreeList: (dir) => G.worktreeList(dir),
    currentBranch: async (dir) => {
      const r = await G.run(dir, ['--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'], { locks: false });
      if (!r.ok) return '';
      const s = String(r.out || '').trim();
      return s === 'HEAD' ? '' : s;
    },
    commonRoot: async (dir) => {
      const r = await G.run(dir, ['--no-optional-locks', 'rev-parse', '--git-common-dir'], { locks: false });
      if (!r.ok) return '';
      let p = String(r.out || '').trim();
      if (!p) return '';
      if (!path.isAbsolute(p)) p = path.resolve(dir, p);
      try { p = fs.realpathSync(p); } catch { p = path.resolve(p); }
      return path.basename(p) === '.git' ? path.dirname(p) : p;
    },
  },
  findParentWorkspace: async () => '',
};

// scenario — tek vakayı koşar; reason'ı, ana ağaç fotoğrafını ve kullanıcı
// düzenlemesinin bayt kimliğini AYRI AYRI doğrular.
async function scenario(label, claim, want, depsOverride) {
  const before = await snapshot();
  const userHashBefore = sha256(fs.readFileSync(SRC));
  let res = null;
  try { res = await W.verify(claim, depsOverride || DEPS); }
  catch (e) { res = { ok: false, reason: 'threw', message: String((e && e.message) || e) }; }
  const after = await snapshot();
  const userHashAfter = sha256(fs.readFileSync(SRC));
  const wantOk = want === 'ok';
  check(`${label}: reason=${want}`, res && res.ok === wantOk && res.reason === want, JSON.stringify(res));
  check(`${label}: ana ağaç + git durumu AYNI`, snapEq(before, after),
    JSON.stringify({ before, after }).slice(0, 700));
  check(`${label}: kullanıcı düzenlemesi BAYT AYNI`,
    userHashBefore === userHashAfter && fs.readFileSync(SRC, 'utf8') === USER_EDIT);
  return res;
}

// ── ortam: iki depo + worktree kayıtları ───────────────────────────────────

async function initRepo(dir, branch) {
  const init = await G.run(dir, ['init', '-q', '-b', branch]);
  check(`ortam: ${path.basename(dir)} deposu kuruldu`, init.ok === true, init.err);
  fs.writeFileSync(path.join(dir, '.gitignore'), '.remona/\n');
  fs.writeFileSync(path.join(dir, 'src.txt'), 'taban sürüm\n');
  await G.stage(dir, ['.gitignore', 'src.txt']);
  const c = await G.commit(dir, 'ilk commit');
  check(`ortam: ${path.basename(dir)} ilk commit`, c.ok === true, JSON.stringify(c));
}

fs.mkdirSync(PARENT, { recursive: true });
fs.mkdirSync(PLAIN_PARENT, { recursive: true });
fs.mkdirSync(UNRELATED, { recursive: true });
fs.mkdirSync(UNRELATED2, { recursive: true });
fs.mkdirSync(ROOT_PLAIN, { recursive: true });
fs.mkdirSync(OUTSIDE, { recursive: true });
fs.writeFileSync(FILE_CLAIM, 'dosya\n');
await initRepo(PARENT, 'main');
// Kullanıcının kaydedilmemiş işi: commit edilmemiş düzenleme + izlenmeyen not.
fs.writeFileSync(SRC, USER_EDIT);
fs.writeFileSync(path.join(PARENT, 'kullanici-notu.txt'), USER_NOTE);

async function addWorktree(dir, branch, target) {
  const r = await G.run(dir, ['worktree', 'add', '-q', '-b', branch, target, 'HEAD']);
  check(`ortam: worktree ${path.basename(target)} (${branch})`, r.ok === true, r.err);
}
await addWorktree(PARENT, 'remona/sa-ok', WT_OK);
await addWorktree(PARENT, 'feature/yanlis', WT_WRONG);
await addWorktree(PARENT, 'remona/sa-stale', WT_STALE);
await addWorktree(PARENT, 'remona/sa-gone', WT_GONE);
await addWorktree(PARENT, 'remona/sa-detached', WT_DETACHED);
// Bayat kayıt: worktree'nin `.git` işaretçisi silinir; DİZİN KALIR (kullanıcı
// işi olabilir). `git worktree list` bunu `prunable` işaretler.
fs.rmSync(path.join(WT_STALE, '.git'), { force: true });
// Kayıt var, DİZİN tamamen yok: bayat/prunable işareti (A04 `stale`).
fs.rmSync(WT_GONE, { recursive: true, force: true });
// Ayrık HEAD: kayıt dal taşımaz → wrong_branch.
await G.run(WT_DETACHED, ['checkout', '-q', '--detach']);
// Başka deponun worktree'si: üst deponun kaydında YOK.
fs.mkdirSync(OTHER, { recursive: true });
await initRepo(OTHER, 'main');
await addWorktree(OTHER, 'remona/sa-other', OTHER_WT);

// Sembolik bağlar (Windows'ta junction; yönetici hakkı gerekmez).
const LINK_TO_PARENT = path.join(TMP, 'ust-bag');
const LINK_OUTSIDE = path.join(TMP, 'disari-bag');
fs.symlinkSync(PARENT, LINK_TO_PARENT, process.platform === 'win32' ? 'junction' : 'dir');
fs.symlinkSync(OUTSIDE, LINK_OUTSIDE, process.platform === 'win32' ? 'junction' : 'dir');

const before0 = await snapshot();
check('ortam: kullanıcı değişikliği + izlenmeyen not hazır',
  before0.status.includes(' M src.txt') && before0.status.includes('?? kullanici-notu.txt'),
  JSON.stringify(before0.status));
check('ortam: bayat worktree kaydı prunable',
  (await G.worktreeList(PARENT)).worktrees.find((w) => /sa-stale/.test(w.path) && w.prunable === true) != null);

// ── modül yüzeyi ───────────────────────────────────────────────────────────

{
  const need = ['not_exists', 'not_dir', 'outside_allowed', 'not_a_repo', 'unrelated_dir', 'wrong_branch', 'stale_worktree', 'parent_mismatch'];
  check('modül: tüm ret kodları tanımlı', need.every((r) => W.REASONS.includes(r)), JSON.stringify(W.REASONS));
  const modSrc = fs.readFileSync(path.join(appDir, 'providers', 'workspace-claim.js'), 'utf8');
  const reqs = [...modSrc.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]);
  check('modül: yalnız yerleşik fs/path (harici paket yok)',
    reqs.length === 2 && reqs.every((r) => r === 'fs' || r === 'path'), JSON.stringify(reqs));
  check('modül: run kimliğinden dal türetme (A04 sa-*)',
    W.branchFromRunId('sa-c3') === 'remona/sa-c3'
      && W.branchFromRunId('remona/sa-c3') === 'remona/sa-c3'
      && W.branchFromRunId('ust:sub1@sa-c3') === 'remona/sa-c3'
      && W.branchFromRunId('550e8400-e29b') === '');
  check('modül: yerleşimden dal türetme (.remona/worktrees/sa-*)',
    W.branchFromPath(WT_OK) === 'remona/sa-ok'
      && W.branchFromPath(path.join(TMP, 'baska-yer', 'sa-x')) === '');
}
{
  // fs/path enjekte edilmezse Node yerleşikleri kullanılır (yalnız git enjekte).
  const r = await W.verify({ workspace: ROOT_PLAIN }, { git: DEPS.git });
  check('modül: yalnız git enjekte edilince de çalışır', r && r.ok === true && r.repo === null, JSON.stringify(r));
}

// ── ALLOW: kök koşu ────────────────────────────────────────────────────────

{
  const r = await scenario('kök: var olan düz dizin', { workspace: ROOT_PLAIN }, 'ok');
  check('kök: depo yok → repo=null (git denetimi atlandı)', r && r.repo === null && r.ok === true, JSON.stringify(r));
}
{
  const r = await scenario('kök: var olan depo dizini', { workspace: PARENT }, 'ok');
  check('kök: depo kökü + dal raporlandı', r && r.repo && r.repo.branch === 'main' && r.branch === 'main', JSON.stringify(r));
}
{
  // `root_run_id` taşıyan ama `parent_run_id` taşımayan istek KÖK koşudur:
  // çocuk kuralları (üst/worktree) uygulanmaz.
  const r = await scenario('kök: root_run_id taşıyan kök koşu', { workspace: ROOT_PLAIN, runId: 'run-root-1', rootRunId: 'run-root-1' }, 'ok');
  check('kök: root_run_id çocuk sayılmadı (repo=null)', r && r.repo === null && r.ok === true, JSON.stringify(r));
}

// ── ALLOW: çocuk koşu ──────────────────────────────────────────────────────

{
  const r = await scenario('çocuk: üstü devral (inherit)',
    { workspace: PARENT, runId: 'run-child-1', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT }, 'ok');
  check('çocuk: inherit işaretlendi, worktree değil', r && r.inherited === true && r.worktree === false, JSON.stringify(r));
}
{
  const r = await scenario('çocuk: beklenen dallı worktree (açık alan)',
    { workspace: WT_OK, runId: 'run-child-2', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT, expectedBranch: 'remona/sa-ok' }, 'ok');
  check('çocuk: worktree + dal + kök raporlandı',
    r && r.worktree === true && r.branch === 'remona/sa-ok' && W.samePath(path, r.worktreePath, WT_OK) && r.root === PARENT, JSON.stringify(r));
}
{
  const r = await scenario('çocuk: dal koşu kimliğinden türetildi (sa-ok)',
    { workspace: WT_OK, runId: 'sa-ok', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT }, 'ok');
  check('çocuk: türetilen dal eşleşti', r && r.branch === 'remona/sa-ok', JSON.stringify(r));
}
{
  const r = await scenario('çocuk: dal yerleşimden türetildi (opak koşu kimliği)',
    { workspace: WT_OK, runId: 'kosu-uuid-benzeri', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT }, 'ok');
  check('çocuk: yerleşim dalı eşleşti', r && r.branch === 'remona/sa-ok', JSON.stringify(r));
}
{
  const r = await scenario('çocuk: üstün alanına bağ → inherit (realpath)',
    { workspace: LINK_TO_PARENT, runId: 'run-child-3', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT }, 'ok');
  check('çocuk: bağ hedefi gerçek yol olarak raporlandı',
    r && r.inherited === true && W.samePath(path, r.realpath, PARENT), JSON.stringify(r));
}
{
  const deps = { ...DEPS, findParentWorkspace: async () => PARENT };
  const r = await scenario('çocuk: parent_workspace yok → defter yedeği',
    { workspace: PARENT, runId: 'run-child-4', rootRunId: 'run-p', parentRunId: 'run-p' }, 'ok', deps);
  check('çocuk: defterden bulunan üst ile inherit', r && r.inherited === true && r.parentWorkspace === PARENT, JSON.stringify(r));
}

// ── REJECT ─────────────────────────────────────────────────────────────────

await scenario('ret: ilgisiz dizin',
  { workspace: UNRELATED, runId: 'run-child-5', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT }, 'unrelated_dir');

await scenario('ret: yanlış dal (açık beklenen dal)',
  { workspace: WT_WRONG, runId: 'run-child-6', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT, expectedBranch: 'remona/sa-wrong' }, 'wrong_branch');

await scenario('ret: yanlış dal (koşu kimliğinden türetilen)',
  { workspace: WT_WRONG, runId: 'sa-wrong', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT }, 'wrong_branch');

await scenario('ret: bayat/askıda worktree (prunable)',
  { workspace: WT_STALE, runId: 'run-child-7', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT, expectedBranch: 'remona/sa-stale' }, 'stale_worktree');

{
  // Kayıt duruyor, dizin tamamen SİLİNMİŞ: "yok" değil "bayat" raporlanır.
  const r = await scenario('ret: kayıtlı worktree dizini silinmiş',
    { workspace: WT_GONE, runId: 'run-child-7b', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT, expectedBranch: 'remona/sa-gone' }, 'stale_worktree');
  check('ret: kayıp kayıt bayat olarak işaretlendi', r && /bayat|prunable/i.test(r.message), JSON.stringify(r));
}

await scenario('ret: ayrık HEAD worktree',
  { workspace: WT_DETACHED, runId: 'run-child-8', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT, expectedBranch: 'remona/sa-detached' }, 'wrong_branch');

await scenario('ret: başka deponun worktree\'si',
  { workspace: OTHER_WT, runId: 'run-child-9', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT, expectedBranch: 'remona/sa-other' }, 'unrelated_dir');

{
  const r = await scenario('ret: çocuk çalışma alanı yok',
    { workspace: MISSING_CHILD, runId: 'run-child-10', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PARENT }, 'not_exists');
  check('ret: yok olan çocuk dizini için kök/dal boş', r && r.root === '' && r.branch === '' && r.worktreePath === '', JSON.stringify(r));
}

await scenario('ret: kök çalışma alanı yok', { workspace: MISSING_ROOT }, 'not_exists');
await scenario('ret: kök çalışma alanı dizin değil', { workspace: FILE_CLAIM }, 'not_dir');

{
  const deps = { ...DEPS, allowedRoots: [PARENT] };
  await scenario('ret: izinli kök dışına bağ',
    { workspace: LINK_OUTSIDE }, 'outside_allowed', deps);
}

{
  const deps = { ...DEPS, findParentWorkspace: async () => '' };
  await scenario('ret: üst çalışma alanı bilinmiyor',
    { workspace: UNRELATED, runId: 'run-child-11', rootRunId: 'run-p', parentRunId: 'run-p' }, 'parent_mismatch', deps);
}

{
  await scenario('ret: çocuk, git olmayan üstün ilgisiz dizinini istiyor',
    { workspace: UNRELATED2, runId: 'run-child-12', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: PLAIN_PARENT }, 'not_a_repo');
}

{
  // Üst worktree'de koşarken çocuk kullanıcının ANA ağacını isterse: kayıt
  // listede görünse bile ana ağaç çocuğa VERİLMEZ.
  const r = await scenario('ret: çocuk kullanıcının ana ağacını istiyor',
    { workspace: PARENT, runId: 'run-child-13', rootRunId: 'run-p', parentRunId: 'run-p', parentWorkspace: WT_OK, expectedBranch: 'remona/sa-ok' }, 'unrelated_dir');
  check('ret: ana ağaç reddi gerekçeli', r && /ana çalışma ağacı/i.test(r.message), JSON.stringify(r));
}

// Kullanıcı işinin SON durumu (tüm senaryolardan sonra).
check('son: kullanıcı düzenlemesi hâlâ bayt aynı', fs.readFileSync(SRC, 'utf8') === USER_EDIT);
check('son: izlenmeyen kullanıcı notu hâlâ duruyor', fs.readFileSync(path.join(PARENT, 'kullanici-notu.txt'), 'utf8') === USER_NOTE);
{
  const st = await G.run(PARENT, ['--no-optional-locks', 'status', '--porcelain=v1', '-uall']);
  check('son: git durumu kullanıcı işini aynı gösteriyor',
    / M src\.txt/.test(String(st.out || '')) && /^\?\? kullanici-notu\.txt/m.test(String(st.out || '')), String(st.out || ''));
}

// ── geçit kaynak sözleşmesi ────────────────────────────────────────────────

{
  const src = fs.readFileSync(path.join(appDir, 'providers', 'gateway.js'), 'utf8');
  check('geçit: workspace-claim içe aktarıldı', /require\('\.\/workspace-claim'\)/.test(src));
  const start = src.indexOf('function runLocalAgentRequest');
  const end = src.indexOf('function runLocalChatRequest');
  const handler = start >= 0 && end > start ? src.slice(start, end) : '';
  const iVerify = handler.indexOf('verifyClaimForRun(');
  const iWrite = handler.indexOf('res.writeHead(200');
  const iLedger = handler.indexOf('runEvents.createLedger(');
  const iAgent = handler.indexOf('await runLocalAgent(');
  check('geçit: işleyici doğrulamayı defterden ÖNCE çağırır',
    iVerify >= 0 && iLedger > iVerify, JSON.stringify({ iVerify, iLedger }));
  check('geçit: işleyici doğrulamayı ajandan ÖNCE çağırır',
    iVerify >= 0 && iAgent > iVerify, JSON.stringify({ iVerify, iAgent }));
  check('geçit: SSE başlığı doğrulamadan SONRA yazılır',
    iVerify >= 0 && iWrite > iVerify, JSON.stringify({ iVerify, iWrite }));
  check('geçit: ret gövdesi workspace_mismatch + reason',
    /code: 'workspace_mismatch'/.test(handler) && /reason,/.test(handler));
  check('geçit: HTTP 400/403 eşlemesi',
    /function workspaceClaimStatus/.test(src)
      && /not_exists' \|\| reason === 'not_dir' \|\| reason === 'not_a_repo'/.test(src));
  check('geçit: parent_workspace + expected_branch kabul edilir',
    /body\.parent_workspace/.test(src) && /body\.expected_branch/.test(src));
  check('geçit: kimliksiz kök koşu doğrulanmaz (mevcut yol)',
    /if \(!parentRunId && !rootRunId\) return null;/.test(src));
}

// ── temizlik ───────────────────────────────────────────────────────────────

for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await new Promise((r) => setTimeout(r, 300)); }
}
try { fs.rmdirSync(scratchBase); } catch { /* başka koşular varsa kalsın */ }

console.log(`\n${checks - failures}/${checks} geçti`);
process.exit(failures === 0 ? 0 : 1);
