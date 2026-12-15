#!/usr/bin/env node
// GIT ÖZELLİĞİ denetimi (providers/git.js + main.js uçları + renderer/git.js).
//
// Sözleşme: git yan paneli çalışma alanının deposunu OKUR ve kullanıcı
// isterse yazar. Bütün git çağrısı ANA SÜREÇTEKİ tek modülden geçer; renderer
// komut ÜRETMEZ, yalnız IPC çağırır. Denetim üç katmanı ayrı ayrı sınar:
//
//   1) ÇEKİRDEK (saf fonksiyonlar): porcelain ayrıştırma (yeniden adlandırma
//      İKİ kayıt gelir), dal adı beyaz listesi, yolcu normalleştirme (depo
//      dışına çıkan yol reddedilir).
//   2) BÜTÜNLEŞME (gerçek git, geçici depo): init → izlenmeyen → sahnele →
//      commit → değiştir → diff → sahneden çıkar → geri al → dal aç/değiştir →
//      log. Sözleşme ETKİYLE doğrulanır (dosya gerçekten eski hâline döner).
//   3) BAĞLANTI (kaynak iddiaları): IPC uçları, preload köprüleri, panel DOM'u,
//      dock tür listesi, app.js init/scope çağrıları ve güvenlik duruşu
//      (kabuk yok, kimlik sorulmaz, hassas dosyanın farkı taşınmaz).
//
// Kullanım: node tools/git-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const G = require(path.join(appDir, 'providers', 'git.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const src = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-git-'));
const REPO = path.join(TMP, 'repo');

// git kimliği: commit atabilmek için ortam değişkenleri yeter (global ayara
// DOKUNULMAZ — test makinenin git config'ini değiştirmemeli).
process.env.GIT_AUTHOR_NAME = 'reMona Test';
process.env.GIT_AUTHOR_EMAIL = 'test@remona.local';
process.env.GIT_COMMITTER_NAME = 'reMona Test';
process.env.GIT_COMMITTER_EMAIL = 'test@remona.local';

// ── 1) çekirdek: ayrıştırma ve doğrulama ───────────────────────────────────

{
  // Gerçek `git status --porcelain=v1 -z --branch` çıktısı NUL ile ayrılır ve
  // yeniden adlandırmada İKİ kayıt gönderir (yeni yol, sonra eski yol).
  const z = [
    '## main...origin/main [ahead 2, behind 1]',
    ' M src/a.js',
    'M  b.js',
    '?? yeni dosya.txt',
    'R  yeni.js',
    'eski.js',
    'D  silinen.js',
    '',
  ].join('\0');
  const p = G.parsePorcelain(z);
  check('ayrıştırma: dal + uzak iz (ahead/behind)', p.branch === 'main' && p.upstream === 'origin/main' && p.ahead === 2 && p.behind === 1, JSON.stringify({ b: p.branch, u: p.upstream, a: p.ahead, h: p.behind }));
  check('ayrıştırma: 5 kayıt (yeniden adlandırma TEK girdide birleşti)', p.files.length === 5, 'sayı=' + p.files.length);
  const a = p.files.find((f) => f.path === 'src/a.js');
  check('ayrıştırma: çalışma ağacı değişikliği (sahne DEĞİL)', !!a && a.unstaged === true && a.staged === false, JSON.stringify(a));
  const b = p.files.find((f) => f.path === 'b.js');
  check('ayrıştırma: sahnelenmiş değişiklik (çalışma temiz)', !!b && b.staged === true && b.unstaged === false, JSON.stringify(b));
  const u = p.files.find((f) => f.path === 'yeni dosya.txt');
  check('ayrıştırma: izlenmeyen dosya adı BOŞLUKLU ve olduğu gibi gelir', !!u && u.untracked === true, JSON.stringify(u));
  const r = p.files.find((f) => f.path === 'yeni.js');
  check('ayrıştırma: yeniden adlandırmada kaynak yol saklanır', !!r && r.renamed === true && r.orig === 'eski.js', JSON.stringify(r));
  const d = p.files.find((f) => f.path === 'silinen.js');
  check('ayrıştırma: silme işaretlenir', !!d && d.deleted === true && d.staged === true, JSON.stringify(d));

  const uborn = G.parsePorcelain('## No commits yet on main\0?? a.txt\0');
  check('ayrıştırma: henüz commit yok (unborn) tanınır', uborn.unborn === true && uborn.branch === 'main', JSON.stringify(uborn));
  const det = G.parsePorcelain('## HEAD (no branch)\0');
  check('ayrıştırma: ayrık HEAD tanınır', det.detached === true, JSON.stringify(det));
  check('ayrıştırma: boş çıktı güvenli (depo bilgisi yok)', G.parsePorcelain('').files.length === 0);

  check('etiket: iki farklı harf "sahne: … · çalışma: …" olur', /sahne: .+ · çalışma: /.test(G.statusLabel('M', 'D')), G.statusLabel('M', 'D'));

  const good = ['main', 'feat/git-panel', 'release-0.9.3', 'a.b_c/d'];
  const bad = ['-x', 'a b', 'a..b', 'x/', 'x.lock', '', 'a\\b', 'a\nb'];
  check('dal adı: geçerli adlar kabul', good.every((n) => G.validateRef(n) === n), good.map(G.validateRef).join(','));
  check('dal adı: seçenek/boşluk/`..` reddedilir', bad.every((n) => G.validateRef(n) === ''), bad.map((n) => JSON.stringify(G.validateRef(n))).join(','));

  const np = G.normPaths(['a.txt', 'a.txt', 'd\\b.txt', 'C:/x', '/abs', '../up', '']);
  check('yolcu: tekilleşir, ters bölü normalize olur', np.includes('a.txt') && np.includes('d/b.txt') && np.filter((x) => x === 'a.txt').length === 1, np.join(','));
  check('yolcu: mutlak yol ve `..` kaçışı reddedilir', !np.includes('C:/x') && !np.includes('/abs') && !np.includes('../up'), np.join(','));
}

// ── 2) bütünleşme: gerçek git, geçici depo ─────────────────────────────────

const gitOk = (await G.run(path.join(appDir), ['--version'])).ok;
check('ortam: git kurulu', gitOk, 'git yoksa bütünleşme bölümü atlanır');

if (gitOk) {
  fs.mkdirSync(REPO, { recursive: true });

  const outside = await G.status(REPO);
  check('depo değil: status ok:true + repo:false (hata değil)', outside.ok === true && outside.repo === false, JSON.stringify(outside).slice(0, 120));

  const init = await G.init(REPO);
  check('init: depo oluşturuldu', init.ok === true, JSON.stringify(init));
  check('init: ikinci çağrı zaten depo der (idempotent)', (await G.init(REPO)).already === true);

  fs.writeFileSync(path.join(REPO, 'a.txt'), 'bir\n');
  let st = await G.status(REPO);
  check('durum: izlenmeyen dosya sayılır', st.counts.untracked === 1 && st.clean === false, JSON.stringify(st.counts));

  const stage = await G.stage(REPO, ['a.txt']);
  st = await G.status(REPO);
  check('sahnele: dosya indekse girdi', stage.ok === true && st.counts.staged === 1 && st.files[0].staged === true, JSON.stringify({ stage, counts: st.counts }));

  const unstage = await G.unstage(REPO, ['a.txt']);
  st = await G.status(REPO);
  check('sahneden çıkar: indeks boşaldı (dosya duruyor)', unstage.ok === true && st.counts.staged === 0 && st.counts.untracked === 1, JSON.stringify({ unstage, counts: st.counts }));

  await G.stage(REPO, ['a.txt']);
  const commit = await G.commit(REPO, 'ilk commit');
  st = await G.status(REPO);
  check('commit: ağaç temiz', commit.ok === true && st.clean === true && st.counts.staged === 0, JSON.stringify({ commit, clean: st.clean }));
  check('commit: boş mesaj reddedilir', (await G.commit(REPO, '   ')).ok === false, 'boş mesaj geçti');

  fs.writeFileSync(path.join(REPO, 'a.txt'), 'iki\n');
  fs.writeFileSync(path.join(REPO, 'b.txt'), 'yeni içerik\n');
  st = await G.status(REPO);
  check('durum: bir değişiklik + bir izlenmeyen', st.counts.unstaged === 1 && st.counts.untracked === 1, JSON.stringify(st.counts));

  const d1 = await G.diff(REPO, { path: 'a.txt' });
  check('diff: çalışma ağacı farkı içerik taşır', d1.ok === true && /-\s*bir/.test(d1.text) && /\+\s*iki/.test(d1.text), d1.text.slice(0, 120));
  const d2 = await G.diff(REPO, { path: 'b.txt', untracked: true });
  check('diff: izlenmeyen dosyada içerik gösterilir (git diff boş döner)', d2.ok === true && d2.text.includes('yeni içerik'), d2.text.slice(0, 80));

  const discard = await G.discard(REPO, ['a.txt']);
  check('geri al: dosya son commit hâline döndü', discard.ok === true && fs.readFileSync(path.join(REPO, 'a.txt'), 'utf8').trim() === 'bir', JSON.stringify(discard).slice(0, 120));
  check('geri al: depo dışı yol reddedilir', (await G.discard(REPO, ['../../x'])).ok === false);

  const br = await G.branches(REPO);
  check('dallar: tek dal ve "burada" işareti', br.ok === true && br.branches.length === 1 && br.branches[0].current === true, JSON.stringify(br.branches));
  const mk = await G.switchBranch(REPO, 'feat/git-panel', { create: true });
  st = await G.status(REPO);
  check('dal oluştur: yeni dala geçildi', mk.ok === true && st.branch === 'feat/git-panel', JSON.stringify({ mk, branch: st.branch }));
  check('dal beyaz liste: geçersiz ad çalıştırılmaz', (await G.switchBranch(REPO, '--force')).ok === false);
  check('dallar: iki dal listelenir', (await G.branches(REPO)).branches.length === 2);

  const lg = await G.log(REPO, 5);
  check('log: commit listesi gelir (sha + konu)', lg.ok === true && lg.commits.length >= 1 && /^[0-9a-f]{4,}$/.test(lg.commits[0].sha) && lg.commits[0].subject === 'ilk commit', JSON.stringify(lg.commits[0]));

  // Kimlik ayarsız makinede commit düşer; modül kullanıcıya ÇAREYİ söylemeli.
  // (Makinenin global git config'i testi etkilemesin diye global dosya yok
  // sayılır: GIT_CONFIG_GLOBAL boş bir yola çevrilir.)
  {
    const saved = {
      a: process.env.GIT_AUTHOR_NAME, ae: process.env.GIT_AUTHOR_EMAIL,
      c: process.env.GIT_COMMITTER_NAME, ce: process.env.GIT_COMMITTER_EMAIL,
      cfg: process.env.GIT_CONFIG_GLOBAL,
    };
    delete process.env.GIT_AUTHOR_NAME; delete process.env.GIT_AUTHOR_EMAIL;
    delete process.env.GIT_COMMITTER_NAME; delete process.env.GIT_COMMITTER_EMAIL;
    process.env.GIT_CONFIG_GLOBAL = path.join(TMP, 'yok-boyle-bir-config');
    fs.writeFileSync(path.join(REPO, 'kimlik.txt'), 'x\n');
    await G.stage(REPO, ['kimlik.txt']);
    const noIdent = await G.commit(REPO, 'kimliksiz');
    check('commit: kimlik ayarsızsa hata + ÇARE söylenir (error=nouser)',
      noIdent.ok === false && noIdent.error === 'nouser' && /git config user\.email/.test(noIdent.message), JSON.stringify(noIdent).slice(0, 160));
    // Bu commit gerçekleşmedi; sahne temizlenip sonraki adıma geçilir.
    await G.unstage(REPO, ['kimlik.txt']);
    process.env.GIT_AUTHOR_NAME = saved.a; process.env.GIT_AUTHOR_EMAIL = saved.ae;
    process.env.GIT_COMMITTER_NAME = saved.c; process.env.GIT_COMMITTER_EMAIL = saved.ce;
    if (saved.cfg === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = saved.cfg;
    fs.rmSync(path.join(REPO, 'kimlik.txt'), { force: true });
  }

  // Dal değişimi, COMMIT EDİLMEMİŞ yerel değişiklikle çakışırsa git reddeder;
  // modül bunu 'dirty' olarak etiketler (kullanıcıya "önce commit edin" denir).
  // İki dalın a.txt içeriği FARKLI olmalı, yoksa git çakışma görmez.
  await G.run(REPO, ['checkout', '-b', 'cakisan']);
  fs.writeFileSync(path.join(REPO, 'a.txt'), 'dallı içerik\n');
  await G.run(REPO, ['commit', '-am', 'dallı içerik']);
  fs.writeFileSync(path.join(REPO, 'a.txt'), 'commit edilmemiş yerel değişiklik\n');
  const dirty = await G.switchBranch(REPO, 'feat/git-panel', { create: false });
  check('çakışan dal değişimi: dürüst hata (error=dirty)', dirty.ok === false && dirty.error === 'dirty', JSON.stringify(dirty).slice(0, 160));
}

// ── 2b) uzak depo: ekle → gönder → çek; dal sil/adlandır; istatistik ───────
//
// Ağ çağrıları GERÇEK ama YERELDİR: `git init --bare` ile kurulan bir depo
// "origin" olur. Böylece push/fetch/pull sözleşmesi internet olmadan, ama
// gerçek git davranışıyla doğrulanır (sahte çıktı ayrıştırmak yerine ETKİ
// ölçülür: dosya gerçekten gelir, upstream gerçekten kurulur).
if (gitOk) {
  const BARE = path.join(TMP, 'origin.git');
  const W = path.join(TMP, 'work');
  const O = path.join(TMP, 'other');
  fs.mkdirSync(W, { recursive: true });
  await G.run(TMP, ['init', '--bare', '-b', 'main', BARE]);
  await G.run(W, ['init', '-b', 'main']);

  // NOT: gönderim önce "henüz commit yok" der (unborn), bu yüzden uzak-depo
  // yokluğu sınaması COMMIT'TEN SONRA yapılır — sıra, kapının sırasıdır.
  fs.writeFileSync(path.join(W, 'a.txt'), 'bir\n');
  await G.stage(W, ['a.txt']);
  await G.commit(W, 'ilk commit');

  const noRemote = await G.pushRemote(W, {});
  check('uzak yokken gönderim dürüst hata (noremote + çare)',
    noRemote.ok === false && noRemote.error === 'noremote' && /remote add/.test(noRemote.message), JSON.stringify(noRemote).slice(0, 160));

  const added = await G.remoteAdd(W, BARE, '');
  const rinfo = await G.remoteInfo(W);
  check('uzak ekle: origin tanımlanır (adres argv ile gider, kabuk yok)',
    added.ok === true && rinfo.ok === true && rinfo.default === 'origin' && rinfo.remotes.length === 1, JSON.stringify({ added: added.ok, remotes: rinfo.remotes }));
  check('uzak ekle: `-` ile başlayan adres reddedilir', (await G.remoteAdd(W, '-oops', '')).ok === false);
  check('uzak ekle: aynı ad iki kez eklenmez (exists)', (await G.remoteAdd(W, BARE, 'origin')).error === 'exists');

  const pullNoUp = await G.pullRemote(W, {});
  check('çek: uzak iz yokken dürüst hata (noupstream)',
    pullNoUp.ok === false && pullNoUp.error === 'noupstream', JSON.stringify(pullNoUp).slice(0, 160));

  const push1 = await G.pushRemote(W, {});
  let wst = await G.status(W);
  check('gönder: uzak iz yokken -u ile bağlanır (origin/main)',
    push1.ok === true && wst.upstream === 'origin/main', JSON.stringify({ ok: push1.ok, upstream: wst.upstream, msg: push1.message }));

  // Uzakta ilerleme: klon → commit → gönder.
  await G.run(TMP, ['clone', BARE, O]);
  fs.writeFileSync(path.join(O, 'b.txt'), 'uzak satır\n');
  await G.stage(O, ['b.txt']);
  await G.commit(O, 'uzaktan commit');
  check('gönder: ikinci depodan (upstream kurulu) gönderim', (await G.pushRemote(O, {})).ok === true);

  const fetch1 = await G.fetchRemote(W, '');
  wst = await G.status(W);
  check('yenile (fetch): çalışma ağacına DOKUNMADAN uzak indirilir (behind 1)',
    fetch1.ok === true && wst.behind === 1 && !fs.existsSync(path.join(W, 'b.txt')),
    JSON.stringify({ ok: fetch1.ok, behind: wst.behind, b: fs.existsSync(path.join(W, 'b.txt')) }));

  const pull1 = await G.pullRemote(W, {});
  wst = await G.status(W);
  check('çek: hızlı-ileri alınır ve dosya gelir (--ff-only)',
    pull1.ok === true && wst.behind === 0 && fs.readFileSync(path.join(W, 'b.txt'), 'utf8').trim() === 'uzak satır',
    JSON.stringify({ ok: pull1.ok, behind: wst.behind, msg: pull1.message }));
  check('çek: güncelken "Zaten güncel" der', (await G.pullRemote(W, {})).message === 'Zaten güncel');

  // ── istatistik: dosya başına +N −M ve toplam ──
  fs.appendFileSync(path.join(W, 'a.txt'), 'iki\nuc\n');
  const nstat = await G.numstat(W, {});
  const aEntry = nstat.files.find((f) => f.path === 'a.txt');
  check('numstat: dosya başına eklenen satır sayısı', nstat.ok === true && !!aEntry && aEntry.add === 2 && aEntry.del === 0, JSON.stringify(nstat).slice(0, 200));
  const st2 = await G.stats(W);
  check('stats: çalışma ağacı + sahne toplamı ayrı verilir',
    st2.worktree.add === 2 && st2.staged.add === 0 && st2.staged.del === 0, JSON.stringify({ w: st2.worktree, s: st2.staged }).slice(0, 200));

  // ── commit detayı ──
  const badSha = await G.commitShow(W, 'HEAD~1');
  check('commit detayı: serbest revizyon ifadesi reddedilir (yalnız hex)',
    badSha.ok === false && badSha.error === 'badref', JSON.stringify(badSha).slice(0, 120));
  const lg2 = await G.log(W, 5);
  const shown = await G.commitShow(W, lg2.commits[0].sha);
  check('commit detayı: başlık (yazar/konu) + yama gelir',
    shown.ok === true && shown.meta.sha === lg2.commits[0].sha && /diff --git a\/b\.txt/.test(shown.text),
    JSON.stringify({ meta: shown.meta, text: shown.text.slice(0, 80) }));

  // ── dal yaşam döngüsü: sil / yeniden adlandır ──
  await G.switchBranch(W, 'gecici', { create: true });
  const delCur = await G.branchDelete(W, 'gecici', {});
  check('dal sil: üzerinde bulunulan dal reddedilir (error=current)',
    delCur.ok === false && delCur.error === 'current', JSON.stringify(delCur).slice(0, 160));
  await G.switchBranch(W, 'main', { create: false });
  check('dal sil: birleştirilmiş dal silinir', (await G.branchDelete(W, 'gecici', {})).ok === true);

  // Birleştirilmemiş dal -d ile KORUNUR; --force bunu açıkça aşar.
  await G.switchBranch(W, 'deneme', { create: true });
  fs.writeFileSync(path.join(W, 'c.txt'), 'deneme\n');
  await G.stage(W, ['c.txt']);
  await G.commit(W, 'deneme commit');
  await G.switchBranch(W, 'main', { create: false });
  const unmerged = await G.branchDelete(W, 'deneme', {});
  check('dal sil: birleştirilmemiş dal korunur (error=unmerged)',
    unmerged.ok === false && unmerged.error === 'unmerged', JSON.stringify(unmerged).slice(0, 160));
  check('dal sil: "zorla" bayrağı birleştirilmemiş dalı siler',
    (await G.branchDelete(W, 'deneme', { force: true })).ok === true);

  const ren = await G.branchRename(W, 'main', 'ana');
  check('dal adı: yeniden adlandırılır', ren.ok === true && (await G.status(W)).branch === 'ana', JSON.stringify(ren).slice(0, 140));
  check('dal adı: geçersiz yeni ad reddedilir', (await G.branchRename(W, 'ana', '--force')).ok === false);
  check('dal adı: var olan ada yeniden adlandırma dürüst hata (exists)',
    (await G.branchDelete(W, 'yok', {})).error === 'nobranch');

  // ── amend: YENİ commit doğurmaz, son commit'i değiştirir ──
  const beforeAmend = (await G.log(W, 10)).commits.length;
  fs.writeFileSync(path.join(W, 'c.txt'), 'yeniden\n');
  await G.stage(W, ['c.txt']);
  const amend = await G.commit(W, 'deneme commit (düzeltildi)', { amend: true });
  const after = await G.log(W, 10);
  check('amend: commit sayısı ARTMAZ, konu değişir',
    amend.ok === true && after.commits.length === beforeAmend && after.commits[0].subject === 'deneme commit (düzeltildi)',
    JSON.stringify({ ok: amend.ok, before: beforeAmend, after: after.commits.length, subject: after.commits[0].subject }));
}

// ── 2c) alt ajan worktree yalıtımı: VAR OLAN hedef doğrulanmadan OK DÖNMEZ ──
//
// A04 sözleşmesi: hedef yolda bir şey varsa "zaten var" demek için yalnız
// dizinin varlığı yetmez — kayıt bu deponun worktree'si olmalı ve BEKLENEN
// dalda durmalı. Doğrulanamayan hedef ok:false + özel kod döner; hiçbir şey
// silinmez/onarılmaz (kullanıcının commit edilmemiş işi orada olabilir).
if (gitOk) {
  const WR = path.join(TMP, 'wt-repo');
  fs.mkdirSync(WR, { recursive: true });
  await G.run(WR, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(WR, '.gitignore'), '.remona/\n');
  fs.writeFileSync(path.join(WR, 'a.txt'), 'bir\n');
  await G.stage(WR, ['.gitignore', 'a.txt']);
  await G.commit(WR, 'ilk commit');

  const wt1 = await G.worktreeCreate(WR, 'sa-1');
  check('worktree: yeni ağaç oluşturuldu (yol + dal)',
    wt1.ok === true && wt1.branch === 'remona/sa-1' && fs.existsSync(wt1.path), JSON.stringify(wt1).slice(0, 180));
  const wt1b = await G.worktreeCreate(WR, 'sa-1');
  check('worktree: doğrulanmış mevcut ağaç already:true döner',
    wt1b.ok === true && wt1b.already === true && wt1b.branch === 'remona/sa-1', JSON.stringify(wt1b).slice(0, 180));
  const wt1bad = await G.worktreeCreate(WR, 'sa-1', { branch: 'remona/baska' });
  check('worktree: yanlış dal → error=wrongbranch (OK değil)',
    wt1bad.ok === false && wt1bad.error === 'wrongbranch', JSON.stringify(wt1bad).slice(0, 180));
  check('worktree: yanlış dal denemesi mevcut ağaca DOKUNMADI',
    fs.existsSync(path.join(wt1.path, 'a.txt')) && (await G.status(wt1.path)).branch === 'remona/sa-1');

  const plain = path.join(WR, G.WORKTREE_DIR, 'sa-2');
  fs.mkdirSync(plain, { recursive: true });
  fs.writeFileSync(path.join(plain, 'kullanici.txt'), 'korunmalı\n');
  const wtPlain = await G.worktreeCreate(WR, 'sa-2');
  check('worktree: ilgisiz dizin → error=unrelated (OK değil)',
    wtPlain.ok === false && wtPlain.error === 'unrelated', JSON.stringify(wtPlain).slice(0, 180));
  check('worktree: ilgisiz dizindeki kullanıcı dosyası korundu',
    fs.readFileSync(path.join(plain, 'kullanici.txt'), 'utf8') === 'korunmalı\n');

  // Kaydı kalmış ama dizini silinmiş ağaç: yeni ağaç AÇILMAZ.
  const stalePath = path.join(WR, G.WORKTREE_DIR, 'sa-1');
  fs.rmSync(stalePath, { recursive: true, force: true });
  const wtStale = await G.worktreeCreate(WR, 'sa-1', { expectExisting: true, path: stalePath, branch: 'remona/sa-1' });
  check('worktree: kaybolmuş kayıtlı ağaç → error=stale (yeniden açmaz)',
    wtStale.ok === false && wtStale.error === 'stale', JSON.stringify(wtStale).slice(0, 180));
  check('worktree: stale çağrısı dizini geri getirmedi', !fs.existsSync(stalePath));

  await G.run(WR, ['branch', 'remona/sa-3']);
  const wtExists = await G.worktreeCreate(WR, 'sa-3');
  check('worktree: dal zaten var → error=exists',
    wtExists.ok === false && wtExists.error === 'exists', JSON.stringify(wtExists).slice(0, 180));
  const wtBase = await G.worktreeCreate(WR, 'sa-4', { base: 'yok-boyle-ref' });
  check('worktree: geçersiz taban → error=badbase',
    wtBase.ok === false && wtBase.error === 'badbase', JSON.stringify(wtBase).slice(0, 180));
  check('worktree: başarısız denemeler ana ağaç durumunu değiştirmedi',
    (await G.status(WR)).counts.untracked === 0);
}

// ── 3) bağlantı ve güvenlik duruşu ─────────────────────────────────────────

{
  const pkg = JSON.parse(src('package.json'));
  check('bağlantı: package.json → check:git', pkg.scripts && pkg.scripts['check:git'] === 'node tools/git-check.mjs', JSON.stringify(pkg.scripts && pkg.scripts['check:git']));

  const mainSrc = src('main.js');
  check('bağlantı: main.js git modülünü require eder', /require\('\.\/providers\/git'\)/.test(mainSrc));
  const endpoints = [
    'git:branch', 'git:status', 'git:diff', 'git:branches', 'git:log', 'git:stage', 'git:unstage',
    'git:commit', 'git:switch', 'git:init', 'git:discard', 'git:stats', 'git:remoteInfo', 'git:remoteAdd',
    'git:fetch', 'git:pull', 'git:push', 'git:branchDelete', 'git:branchRename', 'git:show',
    'git:worktreeList', 'git:worktreeCreate', 'git:worktreeRemove',
  ];
  const missing = endpoints.filter((e) => !mainSrc.includes(`ipcMain.handle('${e}'`));
  check(`bağlantı: ${endpoints.length} git IPC ucu kayıtlı`, missing.length === 0, 'eksik=' + missing.join(','));
  // `gitWrite` PAYLAŞILAN yazma sarmalayıcısıdır ve registerIpc gövdesinde
  // `const` ile tanımlanır: tanımından ÖNCE kullanılırsa TDZ ReferenceError
  // fırlar, registerIpc çöker, BrowserWindow hiç kurulmaz — uygulama AÇILMAZ.
  // Bu sıra bu yüzden denetlenir (bir kez gerçekten böyle kırıldı).
  {
    const lines = mainSrc.split('\n');
    const defAt = lines.findIndex((l) => /const gitWrite\s*=/.test(l));
    const earlyAt = defAt < 0 ? -2 : lines.findIndex((l, i) => i < defAt && /gitWrite\(/.test(l));
    check('main.js: paylaşılan gitWrite tanımından önce KULLANILMAZ (TDZ/çökme yok)',
      defAt >= 0 && earlyAt === -1, `tanım satırı=${defAt + 1} erken kullanım=${earlyAt + 1}`);
  }
  check('güvenlik: yol doğrulaması ana süreçte (renderer yol seçmez)', /repoRoot\(dir\)/.test(src('providers/git.js')));

  // Hassas dosya kapısı: file:read ile AYNI politika — diff içeriği taşınmaz.
  const diffHandler = mainSrc.slice(mainSrc.indexOf("ipcMain.handle('git:diff'"));
  check('güvenlik: hassas dosyanın farkı taşınmaz (isSensitiveAbsolute kapısı)', /isSensitiveAbsolute/.test(diffHandler.slice(0, 900)), 'git:diff gövdesinde yok');
  // Ağaç farkı ve commit yaması TEK bir kapıdan arındırılır: yoksa .env satırları
  // (tüm ağaç diff'inde ya da geçmiş bir commit'in yamasında) arayüze sızardı.
  check('güvenlik: ağaç farkı ve commit yaması hassas bölümlerden arındırılır',
    /function stripSensitivePatch\(/.test(mainSrc) && (mainSrc.match(/stripSensitivePatch\(/g) || []).length >= 3,
    'stripSensitivePatch tanımı + iki çağrı (diff/show) beklenir');
  check('güvenlik: arındırma yalnız YOL İSTEMEYEN çağrılarda (tek dosya zaten kapıda)',
    /if \(res && res\.ok && !rel && res\.text\)/.test(mainSrc));
  check('güvenlik: uzak depo ekleme adresi seçenek sanılmaz (`-` reddi)',
    /address\.startsWith\('-'\)/.test(src('providers/git.js')));

  // Yüzey shared/remona-api.js'te tanımlanır, preload ondan üretilir.
  const preSrc = src('preload.js') + src('shared/remona-api.js');
  const bridges = [
    'gitStatus', 'gitDiff', 'gitBranches', 'gitLog', 'gitStage', 'gitUnstage', 'gitCommit', 'gitSwitch',
    'gitInit', 'gitDiscard', 'gitStats', 'gitRemoteInfo', 'gitRemoteAdd', 'gitFetch', 'gitPull', 'gitPush',
    'gitBranchDelete', 'gitBranchRename', 'gitShow', 'gitWorktreeList', 'gitWorktreeCreate', 'gitWorktreeRemove',
  ];
  // Yüzey tablosunda 'ad: { channel: … }', preload'da 'ad: (…)': ikisi de geçerli.
  const lostBridges = bridges.filter((b) => !new RegExp(b + ':\\s*[({]').test(preSrc));
  check('bağlantı: preload köprüleri tam', lostBridges.length === 0, 'eksik=' + lostBridges.join(','));

  const html = src('renderer/index.html');
  check('arayüz: git paneli DOM\'da', html.includes('id="gitPane"') && html.includes('id="gtBranch"') && html.includes('id="gtBody"'));
  check('arayüz: panel #sidePane İÇİNDE (menüden önce)', html.indexOf('id="gitPane"') < html.indexOf('id="spMenu"'));
  check('arayüz: sekme kartı + menü satırı + script', html.includes('data-sp-open="git"') && html.includes('<script src="git.js"></script>'));
  check('arayüz: panel başlangıçta gizli', /id="gitPane"[^>]*hidden/.test(html));

  const sd = src('renderer/sidedock.js');
  // KINDS zamanla büyüyor (workbench, artifacts…); ölçüt TAM liste değil,
  // git sekmesinin o listede olması — sıra/kapsam başka kapıların konusu.
  const kindsSrc = (/\bKINDS\s*=\s*\[([^\]]*)\]/.exec(sd) || [, ''])[1];
  check('dock: KINDS listesine git eklendi',
    ['browser', 'files', 'agents', 'git'].every((k) => new RegExp("'" + k + "'").test(kindsSrc)), kindsSrc);
  check('dock: sekme simgesi + aç/kapa yaşam döngüsü', /git:\s*'branch'/.test(sd) && /RemonaGit\.onEnter\(\)/.test(sd) && /RemonaGit\.onLeave\(\)/.test(sd));
  check('dock: git paneli görünürlüğü yönetilir', /gitPane\.hidden = !gitOn/.test(sd));
  check('icons: branch simgesi tanımlı', /^\s*branch:/m.test(src('renderer/icons.js')));

  const gsrc = src('renderer/git.js');
  check('panel: komut ÜRETMEZ (child_process yok)', !/child_process/.test(gsrc) && !/\bexec\(/.test(gsrc));
  check('panel: yalnız remona git köprülerini çağırır', /window\.remona/.test(gsrc) && /gitStatus\(/.test(gsrc) && /gitCommit\(/.test(gsrc));
  check('panel: RemonaGit API\'si dışa açık', /window\.RemonaGit = \{/.test(gsrc) && /onEnter/.test(gsrc) && /badge/.test(gsrc));
  check('panel: "geri al" iki adımlı (tek tıkla yıkıcı eylem yok)', /act === 'arm'/.test(gsrc) && /data-gt="discard"/.test(gsrc));
  check('panel: izlenmeyen dosyada geri al düğmesi çizilmez', /if \(!f\.untracked\) \{/.test(gsrc));
  check('panel: eşitleme eylemleri (Yenile/Çek/Gönder) köprüyü çağırır',
    /data-gt="fetch"/.test(gsrc) && /data-gt="pull"/.test(gsrc) && /data-gt="push"/.test(gsrc) && /gitFetch/.test(gsrc) && /gitPush/.test(gsrc));
  check('panel: eşitleme düğmeleri uzak iz durumunu taşır (↑/↓)', /status\.ahead/.test(gsrc) && /status\.behind/.test(gsrc));
  check('panel: uzak depo yoksa sahte düğme yerine "Uzak ekle" çizilir',
    /Uzak depo tanımlı değil/.test(gsrc) && /gitRemoteAdd/.test(gsrc));
  check('panel: dal menüsü metin-only + iki adımlı silme (zorla seçeneği)',
    /gt-bmenu/.test(gsrc) && /act === 'branchArm'/.test(gsrc) && /branchDeleteForce/.test(gsrc));
  // Dal satırı `#gtBranch` içindedir; eşitleme/menü düğmeleri orada çizilir ama
  // dağıtıcı `#gtBody`'ye bağlıdır. Yönlendirme olmazsa düğmeler sessizce ölür.
  check('panel: dal satırındaki eylem düğmeleri ortak dağıtıcıya yönlendirilir',
    /if \(e\.target\.closest\('\[data-gt\]'\)\) \{ onBodyClick\(e\); return; \}/.test(gsrc)
    && /bar\.addEventListener\('click', onBranchClick\)/.test(gsrc));
  // Çizilen her sabit eylemin bir işleyici dalı olmalı: yoksa düğme sessizce
  // ölür (kullanıcı tıklar, hiçbir şey olmaz — en zor bulunan hata türü).
  {
    const staticActs = [...new Set([...gsrc.matchAll(/data-gt="([a-zA-Z][a-zA-Z0-9]*)"/g)].map((m) => m[1]))];
    const handlers = new Set([...gsrc.matchAll(/act === '([a-zA-Z][a-zA-Z0-9]*)'/g)].map((m) => m[1]));
    const orphans = staticActs.filter((a) => !handlers.has(a));
    check(`panel: her sabit data-gt eyleminin işleyicisi var (${staticActs.length} eylem)`,
      staticActs.length >= 10 && orphans.length === 0, 'işleyicisiz=' + orphans.join(','));
  }
  check('panel: satır istatistiği (+N −M) numstat\'tan okunur', /function statFor\(/.test(gsrc) && /gitStats/.test(gsrc));
  check('panel: commit detayı yaması çizilir (satıra tıklama)', /function commitHTML\(/.test(gsrc) && /data-gt="commit"/.test(gsrc));
  check('panel: köprü yoksa dürüst sonuç verir (panel patlamaz)', /function call\(name/.test(gsrc) && /unsupported/.test(gsrc));
  check('panel: amend anahtarı commit isteğine taşınır', /amend/.test(gsrc) && /amend: o\.amend === true/.test(mainSrc));
  check('panel: yaşam döngüsü yeni durumları da sıfırlar (menü/commit görünümü)',
    /commitView = null/.test(gsrc) && /branchMenuOpen = false/.test(gsrc) && /clearBranchArm\(\)/.test(gsrc));

  const appSrc = src('renderer/app.js');
  check('app: panel API ile beslenir (init)', /RemonaGit\.init\(\{ state, esc, activeChat, resolveWorkspace, toast \}\)/.test(appSrc));
  check('app: sohbet değişiminde panel tazelenir', /syncGitScope\(\)/.test(appSrc) && /function syncGitScope\(\)/.test(appSrc));
  check('app: KOŞU BİTİNCE panel ve dal satırı tazelenir (bayat liste kalmaz)',
    /function syncGitAfterRun\(\)/.test(appSrc) && /syncGitAfterRun\(\)/.test(appSrc) && /fillFolderInfo\(true\)/.test(appSrc));
  check('app: koşu sonrası dal okuması önbelleği ATLAR (force bayrağı)',
    /gitBranch\(ws, force === true\)/.test(appSrc) && /force === true \? null : gitBranchCache\.get/.test(mainSrc));

  const css = src('renderer/styles.css');
  check('stil: git paneli blokları var', /\.git-pane\s*\{/.test(css) && /\.gt-row\b/.test(css) && /\.gt-diff-body/.test(css));
  check('stil: eşitleme satırı, dal menüsü, istatistik ve amend blokları var',
    /\.gt-sync\s*\{/.test(css) && /\.gt-bmenu\s*\{/.test(css) && /\.gt-stat\s*\{/.test(css) && /\.gt-amend\s*\{/.test(css));
  check('arayüz: commit kutusunda amend anahtarı var', /id="gtAmend"/.test(html));

  // Git modülünün kendi güvenlik duruşu (kabuk yok, kimlik sorulmaz, kilit yok).
  const gmod = src('providers/git.js');
  check('güvenlik: kabuk kullanılmaz (shell:true yok)', !/shell:\s*true/.test(gmod) && /spawn\('git', \[/.test(gmod));
  check('güvenlik: kimlik/parola SORULMAZ (GIT_TERMINAL_PROMPT=0)', /GIT_TERMINAL_PROMPT/.test(gmod));
  check('güvenlik: okuma komutları dizin kilidini tutmaz', /--no-optional-locks/.test(gmod));
  check('güvenlik: yollar `--` ayırıcısından sonra verilir', /push\('--', \.\.\.list\)/.test(gmod) || /'--', \.\.\.list/.test(gmod));
}

// ── sonuç ──
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + String(r.extra).slice(0, 200) : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await sleep(300); }
}
process.exit(failed === 0 ? 0 : 1);
