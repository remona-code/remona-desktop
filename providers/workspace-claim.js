// reMona — çalışma alanı SAHİPLİĞİ doğrulaması (ANA SÜREÇ, B05).
//
// Sorun (A04 raporundaki açık): geçit (gateway) `body.workspace` alanına
// güveniyordu. Bayat/kötü niyetli bir renderer bir çocuk koşuyu ilgisiz bir
// dizine ya da yanlış dala yönlendirebiliyordu. Bu modül, defter (ledger)
// açılmadan ve AJAN HİÇ ÇAĞRILMADAN önce iddiayı doğrular:
//
//   · kök koşu   → dizin var mı, gerçek yol (realpath) nedir; git deposu
//                  değilse depo denetimleri atlanır (`repo: null`).
//   · çocuk koşu → iddia YA üstün çalışma alanının AYNISI (miras) YA da üst
//                  deponun `git worktree list` kaydındaki, beklenen daldaki
//                  bir çalışma ağacı olmalı. İlgisiz dizin, başka deponun
//                  ağacı, bayat/kayıp kayıt ve yanlış dal REDDEDİLİR.
//
// KURAL: bu modül SALT OKUR. Hiçbir dosya/dizin oluşturmaz, silmez, taşımaz,
// `prune`/`repair` etmez ve çalışma alanına yazmaz. Kullandığı git komutları
// yalnız `rev-parse` ve `worktree list --porcelain`dir; geçit bunları
// `--no-optional-locks` ile çağırır. Kullanıcının commit edilmemiş işi bu
// yüzden kanıtlanabilir biçimde korunur (testler önce/sonra fotoğrafı alır).
//
// Bağımsızlık: npm/harici paket YOKTUR. Yalnız Node yerleşikleri (fs/path)
// kullanılır; testler bunları da enjekte edebilir. Git yardımcıları HER ZAMAN
// dışarıdan enjekte edilir; böylece mantık sahte yardımcılarla birim, gerçek
// geçici depolarla bütünleşme olarak sınanabilir.
//
// SÖZLEŞME
//   verify(claim, deps) → Promise<{
//     ok, reason, message, root, branch, worktreePath, realpath,
//     parentWorkspace, repo, inherited, worktree
//   }>
//
//   claim: { workspace, runId, rootRunId, parentRunId, parentWorkspace,
//            expectedBranch }
//   deps:  { fs?, path?, allowedRoots?,
//            git: { repoRoot(dir) → string (senkron),
//                   worktreeList(dir) → { ok, worktrees, root, message? },
//                   currentBranch(dir) → string (boş = ayrık HEAD),
//                   commonRoot(dir) → string },
//            findParentWorkspace?({ workspace, runId, rootRunId,
//                                  parentRunId }) → string }
//
//   reason ∈ { ok | not_exists | not_dir | outside_allowed | not_a_repo |
//             unrelated_dir | wrong_branch | stale_worktree | parent_mismatch }
//
// `findParentWorkspace` enjekte edilir çünkü ÜST kaydı kalıcı defterden okumak
// geçidin (run-events) işidir; bu modül yalnız sonucu kullanır. Üst çalışma
// alanı ne istekte ne defterde bulunamazsa doğrulama YAPILAMAZ: fail-closed
// olarak `parent_mismatch` döner (ilgisiz dizine sessiz düşüş yok).
'use strict';

const builtinFs = require('fs');
const builtinPath = require('path');

const IS_WIN = typeof process !== 'undefined' && process.platform === 'win32';

// Tanımlı ret sebepleri. Geçit bunları HTTP durumuna eşler; yeni bir sebep
// eklenirse docs/CALISMA-ALANI-SAHIPLIGI.md ve geçit eşlemesi birlikte güncellenir.
const REASONS = Object.freeze([
  'ok',
  'not_exists',
  'not_dir',
  'outside_allowed',
  'not_a_repo',
  'unrelated_dir',
  'wrong_branch',
  'stale_worktree',
  'parent_mismatch',
]);

const fail = (reason, message) => ({
  ok: false,
  reason,
  message: String(message || ''),
  root: '',
  branch: '',
  worktreePath: '',
  realpath: '',
  parentWorkspace: '',
  repo: null,
  inherited: false,
  worktree: false,
});

const pass = (extra) => ({
  ok: true,
  reason: 'ok',
  message: 'çalışma alanı doğrulandı',
  root: '',
  branch: '',
  worktreePath: '',
  realpath: '',
  parentWorkspace: '',
  repo: null,
  inherited: false,
  worktree: false,
  ...(extra || {}),
});

// normPath — yol karşılaştırma anahtarı: çözülmüş, ayraçları tekilleşmiş,
// Windows'ta küçük harfli (git `worktree list` yerel biçimi yazar).
function normPath(pathMod, p) {
  let s = String(p || '').trim();
  if (!s) return '';
  try { s = pathMod.resolve(s); } catch { /* ham değer kalsın */ }
  s = s.replace(/[\\/]+/g, '/').replace(/\/+$/, '');
  return IS_WIN ? s.toLowerCase() : s;
}

function samePath(pathMod, a, b) {
  const x = normPath(pathMod, a);
  return !!x && x === normPath(pathMod, b);
}

// isInside — çocuk, üstün ALTINDA mı (eşitlik dahil). Yalnız `/` sonrası
// sınırıyla: `/a/bc` dizini `/a/b` içinde sayılmaz.
function isInside(pathMod, child, parent) {
  const c = normPath(pathMod, child);
  const p = normPath(pathMod, parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(p + '/');
}

// realOf — var olan yolun GERÇEK yolu. Sembolik bağlantı başka ağaca
// işaret ediyorsa denetimler hedef ağaç üzerinde yapılır. Çözülemezse ''.
function realOf(fsMod, p) {
  try { return String(fsMod.realpathSync(p) || ''); } catch { return ''; }
}

// branchFromRunId — koşu kimliği A04 slug biçimini taşıyorsa beklenen dalı
// türet: `sa-<id>` (isteğe bağlı `remona/` öneki, `:`, `/`, `@` sonrası).
// Opak kimliklerde (UUID, `run-…`, `üst:sub1@damga`) türetme YAPILMAZ: uydurma
// bir dal adı meşru çocuğu yanlışlıkla reddederdi.
function branchFromRunId(runId) {
  const s = String(runId || '').trim();
  if (!s) return '';
  const m = /(?:^|[:/@])(?:remona\/)?sa-([A-Za-z0-9._-]+)$/.exec(s);
  return m ? 'remona/sa-' + m[1] : '';
}

// branchFromPath — A04 yerleşimi (`…/.remona/worktrees/sa-<id>`) ise beklenen
// dal `remona/sa-<id>`dir. Kaydedilmiş yol yerleşim dışındaysa türetme yoktur.
function branchFromPath(worktreePath) {
  const parts = String(worktreePath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  const n = parts.length;
  if (n >= 3 && parts[n - 3] === '.remona' && parts[n - 2] === 'worktrees') {
    const m = /^sa-([A-Za-z0-9._-]+)$/.exec(parts[n - 1]);
    if (m) return 'remona/sa-' + m[1];
  }
  return '';
}

async function callGit(git, fn, arg) {
  if (!git || typeof git[fn] !== 'function') return '';
  try { return String((await git[fn](arg)) || '').trim(); } catch { return ''; }
}

// currentBranchOf — canlı worktree HEAD'i. Ayrık HEAD ya da okuma hatasında ''.
async function currentBranchOf(git, dir) {
  return callGit(git, 'currentBranch', dir);
}

// commonRootOf — üst deponun ANA çalışma ağacı (linked worktree'den ortak
// .git dizinine çıkılır). Bilinemiyorsa '' döner; ana ağaç denetimi atlanır.
async function commonRootOf(git, dir) {
  const common = await callGit(git, 'commonRoot', dir);
  return common ? String(common).trim() : '';
}

// verify — TEK karar noktası. Ayrıntılar dosya başındaki sözleşmede.
async function verify(claim, deps) {
  const c = claim || {};
  const d = deps || {};
  const fsMod = d.fs || builtinFs;
  const pathMod = d.path || builtinPath;
  const git = d.git || {};
  if (!fsMod || !pathMod) return fail('not_exists', 'doğrulama bağımlılıkları eksik (fs/path)');

  const workspace = String(c.workspace || '').trim();
  if (!workspace) return fail('not_exists', 'çalışma alanı belirtilmedi');
  const isChild = !!String(c.parentRunId || '').trim();

  // Kayıtlı ama DİZİNİ YOK worktree: "not_exists" yerine dürüst "bayat" kodu.
  // (A04 `stale`: kayıt var, dizin yok.) Yalnız açık `parentWorkspace` ile
  // yapılır; defter yedeği zaten var olan bir kök üzerinden aranır.
  if (!fsMod.existsSync(workspace)) {
    if (isChild) {
      const pp = String(c.parentWorkspace || '').trim();
      const pr = pp && fsMod.existsSync(pp) ? realOf(fsMod, pp) : '';
      const prepo = pr && git.repoRoot ? String(git.repoRoot(pr) || '').trim() : '';
      if (prepo) {
        let lst = null;
        try { lst = await git.worktreeList(prepo); } catch { lst = null; }
        const hit = lst && lst.ok === true && Array.isArray(lst.worktrees)
          ? lst.worktrees.find((w) => samePath(pathMod, String((w && w.path) || ''), workspace))
          : null;
        if (hit) return fail('stale_worktree', 'çalışma ağacı kaydı var, dizin yok (bayat/prunable)');
      }
    }
    return fail('not_exists', `çalışma alanı yok: ${workspace}`);
  }

  let st = null;
  try { st = fsMod.statSync(workspace); } catch { /* aşağıda reddedilir */ }
  if (!st) return fail('not_exists', `çalışma alanı okunamadı: ${workspace}`);
  if (!st.isDirectory()) return fail('not_dir', `çalışma alanı dizin değil: ${workspace}`);

  // Sembolik bağlantı başka ağaca işaret ediyorsa denetimler HEDEF üzerinde
  // yapılır (iddia edilen yol değil).
  let realpath = realOf(fsMod, workspace);
  if (!realpath) return fail('not_exists', `gerçek yol çözülemedi: ${workspace}`);
  try { realpath = String(pathMod.resolve(realpath)); } catch { /* kalsın */ }

  // İsteğe bağlı izinli kök listesi (gelecekteki ayar/politika): dışına çıkan
  // gerçek yol reddedilir. Liste boşsa bu denetim yoktur.
  const allowed = Array.isArray(d.allowedRoots) ? d.allowedRoots.map((x) => String(x || '').trim()).filter(Boolean) : [];
  if (allowed.length && !allowed.some((root) => isInside(pathMod, realpath, realOf(fsMod, root) || root))) {
    return fail('outside_allowed', `çalışma alanı izinli köklerin dışında: ${realpath}`);
  }

  const parentWs = String(c.parentWorkspace || '').trim();

  // ── kök koşu ───────────────────────────────────────────────────────────
  // Kök koşu YALNIZ `parent_run_id` yokluğuyla belirlenir: `root_run_id`
  // taşımak onu çocuk yapmaz (kök koşu kendi kök kimliğini bildirebilir).
  // Depo şartı yoktur: kök koşu git deposu olmayan bir dizini hedefleyebilir.
  if (!isChild) {
    const repoRoot = String(git.repoRoot ? git.repoRoot(realpath) || '' : '').trim();
    if (!repoRoot) {
      return pass({ root: realpath, realpath, repo: null });
    }
    const branch = await currentBranchOf(git, realpath);
    const expected = String(c.expectedBranch || '').trim();
    if (expected && branch !== expected) {
      return fail('wrong_branch', `çalışma alanı yanlış dalda: ${branch || 'HEAD yok'} (beklenen: ${expected})`);
    }
    return pass({ root: repoRoot, branch, realpath, repo: { root: repoRoot, branch } });
  }

  // ── çocuk koşu: önce ÜST çalışma alanını güvenilir biçimde bul ─────────
  let parent = parentWs;
  if (!parent && typeof d.findParentWorkspace === 'function') {
    try {
      parent = String(await d.findParentWorkspace({
        workspace,
        runId: String(c.runId || ''),
        rootRunId: String(c.rootRunId || ''),
        parentRunId: String(c.parentRunId || ''),
      }) || '').trim();
    } catch { parent = ''; }
  }
  if (!parent) {
    return fail('parent_mismatch', 'üst koşunun çalışma alanı doğrulanamadı (parent_workspace yok, defter kaydı bulunamadı)');
  }
  if (!fsMod.existsSync(parent)) {
    return fail('parent_mismatch', `üst çalışma alanı yok: ${parent}`);
  }
  const parentReal = realOf(fsMod, parent);
  if (!parentReal) return fail('parent_mismatch', `üst çalışma alanının gerçek yolu çözülemedi: ${parent}`);
  let parentSt = null;
  try { parentSt = fsMod.statSync(parentReal); } catch { /* reddedilir */ }
  if (!parentSt || !parentSt.isDirectory()) return fail('parent_mismatch', `üst çalışma alanı dizin değil: ${parent}`);

  // (a) MİRAS: iddia üstün çalışma alanının aynısı (gerçek yol karşılaştırması;
  // üstün alanına sembolik bağla işaret eden iddia da mirastır).
  if (samePath(pathMod, realpath, parentReal)) {
    const repoRoot = String(git.repoRoot ? git.repoRoot(parentReal) || '' : '').trim();
    if (!repoRoot) {
      return pass({ root: parentReal, realpath, repo: null, parentWorkspace: parentReal, inherited: true });
    }
    const branch = await currentBranchOf(git, parentReal);
    return pass({ root: repoRoot, branch, realpath, repo: { root: repoRoot, branch }, parentWorkspace: parentReal, inherited: true });
  }

  // (b) AYRI ÇALIŞMA AĞACI: üst deponun kaydında olmalı, dizin durmalı ve
  // dal beklenenle eşleşmeli (beklenen türetilebiliyorsa).
  const parentRepo = String(git.repoRoot ? git.repoRoot(parentReal) || '' : '').trim();
  if (!parentRepo) {
    return fail('not_a_repo', 'üst çalışma alanı git deposu değil; ayrı çalışma ağacı sahipliği doğrulanamaz');
  }
  let listing = null;
  try { listing = await git.worktreeList(parentRepo); } catch { listing = null; }
  if (!listing || listing.ok !== true || !Array.isArray(listing.worktrees)) {
    const why = String((listing && (listing.message || listing.error)) || 'worktree listesi okunamadı');
    return fail('not_a_repo', `üst deponun çalışma ağacı listesi alınamadı: ${why}`);
  }

  // ANA çalışma ağacı (depo kökü) alt koşuya VERİLMEZ: kullanıcının ana
  // kontrolü ayrı bir ağaç değildir; çocuk oraya yazarsa ana dizin kirlenir.
  const mainRoot = await commonRootOf(git, parentReal);
  if (mainRoot && samePath(pathMod, realpath, mainRoot)) {
    return fail('unrelated_dir', 'ana çalışma ağacı alt koşunun çalışma alanı olamaz');
  }

  let entry = null;
  for (const w of listing.worktrees) {
    const wp = String((w && w.path) || '').trim();
    if (!wp) continue;
    // Kayıttaki yol sembolik bağ olabilir: iddia ile HEDEF üzerinden eşleştir.
    const wReal = fsMod.existsSync(wp) ? (realOf(fsMod, wp) || wp) : wp;
    if (samePath(pathMod, wReal, realpath)) { entry = w; break; }
  }
  if (!entry) {
    return fail('unrelated_dir', `çalışma alanı üst deponun çalışma ağacı kaydında yok: ${realpath}`);
  }
  if (entry.prunable === true || !fsMod.existsSync(entry.path)) {
    return fail('stale_worktree', 'çalışma ağacı kaydı bayat: dizin yok (prune kullanıcı kararıdır)');
  }
  if (entry.detached === true || !String(entry.branch || '').trim()) {
    return fail('wrong_branch', 'çalışma ağacı ayrık HEAD durumunda; beklenen dal doğrulanamaz');
  }
  // Kayıt ile GERÇEK HEAD kopmuş olabilir: canlı dal ayrıca okunur.
  const live = await currentBranchOf(git, realpath);
  const registered = String(entry.branch || '').trim();
  if (!live || live !== registered) {
    return fail('wrong_branch', `çalışma ağacı dalı tutarsız: kayıt ${registered}, canlı ${live || 'ayrık HEAD'}`);
  }

  // Beklenen dal: açık alan > koşu kimliğinden türetme > yerleşimden türetme.
  // Hiçbiri yoksa dal EŞLEŞTİRİLMEZ (kayıt + canlı HEAD denetimi yeterli);
  // uydurma bir dal adı üretilmez.
  const expected = String(c.expectedBranch || '').trim()
    || branchFromRunId(c.runId)
    || branchFromPath(entry.path || realpath);
  if (expected && live !== expected) {
    return fail('wrong_branch', `çalışma ağacı yanlış dalda: ${live} (beklenen: ${expected})`);
  }

  return pass({
    root: parentRepo,
    branch: live,
    worktreePath: String(entry.path || realpath),
    realpath,
    parentWorkspace: parentReal,
    repo: { root: parentRepo, branch: live },
    worktree: true,
  });
}

module.exports = {
  REASONS,
  verify,
  samePath,
  branchFromRunId,
  branchFromPath,
};
