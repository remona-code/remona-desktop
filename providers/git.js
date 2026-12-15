// reMona — Git katmanı: çalışma alanının deposunu OKU ve (kullanıcı isterse)
// YAZ. Yan panel (renderer/git.js) bu modülün üstünde durur; ajan isteminin
// `gitStatus` fotoğrafı da AYNI okumadan beslenir.
//
// Neden ayrı modül: git çağrısı iki yerde birden gerekiyor (üst çubuk klasör
// kartının dal satırı + yan panelin durum/diff/commit yüzeyi) ve her yerde
// elle `spawn('git', [...])` yazmak üç hatayı davet ediyor: kabuk enjeksiyonu
// (dosya adı `; rm -rf` içerebilir), askıda kalan süreç (git kimlik sorarsa
// ya da gpg bekçisi çalışırsa) ve bozuk çıktı ayrıştırma (Türkçe dosya adları
// quotepath ile kaçışlanır). Hepsi BURADA tek yerde çözülür.
//
// SÖZLEŞME (güvenlik):
//  1. Kabuk YOK: komutlar `spawn('git', args)` ile dizi olarak gider; dosya
//     adı ve dal adı ASLA bir kabuk tarafından yorumlanmaz.
//  2. Yol/yolcu argümanları `--` ayırıcısından SONRA verilir (git bunları
//     dosya adı sayar, seçenek değil). Böylece `--force` adlı bir dosya
//     kendini seçenek sanmaz.
//  3. Kimlik SORULMAZ: GIT_TERMINAL_PROMPT=0 — git parola beklerken asılı
//     kalmaz, hemen hata verir. Sayfalayıcı da kapatılır (GIT_PAGER=cat).
//  4. Her çağrı zaman aşımlıdır; süre dolunca süreç ÖLDÜRÜLÜR ve çağrı
//     `timedOut:true` ile döner (istek asla askıda kalmaz).
//  5. Dal adı beyaz listeyle doğrulanır (validateRef): başında `-` olan ya da
//     denetim karakteri/boşluk taşıyan ad geçmez.
//
// SALT OKUMA çağrıları (`--no-optional-locks`) dizin kilidini TUTMAZ: ajan ya
// da kullanıcı aynı anda commit ederken yan panel durumu okumaya devam eder.
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const READ_TIMEOUT_MS = 8000;    // status/diff/branch/log
const WRITE_TIMEOUT_MS = 30000;  // commit/checkout/add (kanca çalışabilir)
const NETWORK_TIMEOUT_MS = 60000; // fetch/pull/push: ağ gecikmesi yazma tavanını aşar
const DIFF_MAX_CHARS = 400 * 1024; // diff gövdesi tavanı (arayüz şişmesin)
const LOG_LIMIT = 30;
// commitShow yalnız KISALTILMIŞ kimlik (ya da tam 40'lık) kabul eder: serbest
// bir "revizyon ifadesi" (`HEAD~3`, `@{u}`) `--` ayırıcısı olmadan seçenek gibi
// okunabilir; burada yalnız hex gövde geçer.
const SHA_RE = /^[0-9a-fA-F]{4,40}$/;

// ---------------------------------------------------------------- süreç ----

// run — tek git çağrısı. Çıkış kodu 0 → ok:true. Bayat/eksik git (ENOENT),
// zaman aşımı ve sıfır olmayan çıkış kodları AYRI AYRI raporlanır ki arayüz
// "git kurulu değil" ile "depo değil" ile "komut düştü"yü karıştırmasın.
function run(dir, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || READ_TIMEOUT_MS;
  const cwd = String(dir || '').trim();
  return new Promise((resolve) => {
    if (!cwd) { resolve({ ok: false, code: null, out: '', err: 'çalışma alanı yok', error: 'nodir' }); return; }
    let child;
    try {
      child = spawn('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',   // parola/anahtar SORMA (asılı kalmaz)
          GIT_PAGER: 'cat',
          GIT_OPTIONAL_LOCKS: opts.locks === false ? '0' : (process.env.GIT_OPTIONAL_LOCKS || ''),
          // Kancalar (pre-commit) kullanıcının kendi ortamında koşar; onları
          // bloke etmiyoruz, yalnız bizi beklemeyecek kadar zaman veriyoruz.
        },
      });
    } catch (e) {
      resolve({ ok: false, code: null, out: '', err: String((e && e.message) || e), error: 'spawn' });
      return;
    }
    let out = '';
    let err = '';
    let done = false;
    const finish = (res) => { if (done) return; done = true; clearTimeout(timer); resolve(res); };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* yoksay */ }
      finish({ ok: false, code: null, out, err, error: 'timeout', timedOut: true });
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d.toString('utf8'); if (out.length > 8 * 1024 * 1024) out = out.slice(-4 * 1024 * 1024); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => {
      const missing = e && e.code === 'ENOENT';
      finish({ ok: false, code: null, out, err: err || String((e && e.message) || e), error: missing ? 'nogit' : 'spawn' });
    });
    child.on('close', (code) => {
      finish({ ok: code === 0, code, out, err: err.trim(), error: code === 0 ? null : 'exit' });
    });
  });
}

// ------------------------------------------------------------- depo kökü ----

// repoRoot — senkron kök arayışı (git ÇALIŞTIRMADAN). `.git` bir DİZİN
// (normal depo) ya da bir DOSYA olabilir (worktree/submodule işaretçisi);
// ikisi de kabul. Bulunamazsa '' döner — çağıran "depo değil" kararını verir.
function repoRoot(dir) {
  let cur = String(dir || '').trim();
  if (!cur) return '';
  try { cur = path.resolve(cur); } catch { return ''; }
  for (let i = 0; i < 40; i++) {
    try { if (fs.existsSync(path.join(cur, '.git'))) return cur; } catch { /* erişilemedi */ }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return '';
}

function isRepo(dir) { return !!repoRoot(dir); }

// ------------------------------------------------------------- ayrıştırma ----

// parsePorcelain — `status --porcelain=v1 -z --branch` çıktısını duruma çevirir.
// -z kipinde kayıtlar NUL ile ayrılır ve DOSYA ADLARI KAÇIŞLANMAZ (quotepath
// kapalı): Türkçe/boşluklu adlar olduğu gibi gelir. Yeniden adlandırmada git
// İKİ kayıt gönderir (hedef önce, kaynak sonra) — ikisi tek girdide birleşir.
function parsePorcelain(buf) {
  const text = String(buf || '');
  const parts = text.split('\0');
  const res = { branch: '', upstream: '', ahead: 0, behind: 0, detached: false, unborn: false, files: [] };
  let i = 0;
  // İlk kayıt başlıktır: "## dal...upstream [ahead N, behind M]"
  if (parts.length && parts[0].startsWith('## ')) {
    const head = parts[0].slice(3);
    i = 1;
    if (/^No commits yet on /.test(head)) {
      res.unborn = true;
      res.branch = head.replace(/^No commits yet on /, '').trim();
    } else if (/^HEAD \(no branch\)/.test(head)) {
      res.detached = true;
      res.branch = 'HEAD';
    } else {
      const m = head.match(/^([^\s.]+(?:\.[^\s.]+)*)(?:\.\.\.(\S+))?(?:\s+\[(.+)\])?$/);
      if (m) {
        res.branch = m[1];
        res.upstream = m[2] || '';
        const flags = m[3] || '';
        const a = flags.match(/ahead (\d+)/);
        const b = flags.match(/behind (\d+)/);
        if (a) res.ahead = Number(a[1]);
        if (b) res.behind = Number(b[1]);
      } else {
        res.branch = head.trim();
      }
    }
  }
  for (; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const x = rec[0];
    const y = rec[1];
    let p = rec.slice(3);
    let orig = '';
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      // Yeniden adlandırma: sıradaki kayıt KAYNAK yoldur.
      orig = parts[i + 1] || '';
      i += 1;
    }
    res.files.push(describeEntry(x, y, p, orig));
  }
  return res;
}

// describeEntry — iki harfli durum kodunu okunur alanlara açar. X = indeks
// (sahne), Y = çalışma ağacı. '??' tek başına izlenmeyen dosyadır.
function describeEntry(x, y, p, orig) {
  const untracked = x === '?' && y === '?';
  const ignored = x === '!' && y === '!';
  return {
    path: p,
    orig,
    index: x,
    worktree: y,
    untracked,
    ignored,
    staged: !untracked && !ignored && x !== ' ',
    unstaged: !untracked && !ignored && y !== ' ',
    renamed: x === 'R' || y === 'R',
    deleted: x === 'D' || y === 'D',
    label: statusLabel(x, y),
  };
}

// statusLabel — tek harfli gösterim: işaretli harf önce SAHNE, sonra çalışma
// ağacı; ikisi de boşsa dosya değişmemiştir.
function statusLabel(x, y) {
  if (x === '?' && y === '?') return 'izlenmeyen';
  if (x === '!') return 'yok sayılan';
  const names = {
    M: 'değişti', A: 'eklendi', D: 'silindi', R: 'adı değişti',
    C: 'kopyalandı', U: 'çakışma', T: 'tür değişti',
  };
  const xi = names[x] || '';
  const yi = names[y] || '';
  if (xi && yi && xi !== yi) return `sahne: ${xi} · çalışma: ${yi}`;
  return xi || yi || 'değişti';
}

// ----------------------------------------------------------------- okuma ----

async function status(dir) {
  const root = repoRoot(dir);
  if (!root) return { ok: true, repo: false, branch: '', files: [], counts: emptyCounts(), clean: true };
  const r = await run(root, ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all'], { timeoutMs: READ_TIMEOUT_MS, locks: false });
  if (!r.ok && r.error === 'nogit') return { ok: false, repo: false, error: 'nogit', message: 'git bulunamadı (PATH)', files: [], counts: emptyCounts() };
  if (!r.ok && r.error === 'exit') {
    // Çıkış 128 + "not a git repository" → depo değil (kök arayışı yanılmış olabilir).
    return { ok: false, repo: false, error: 'notrepo', message: (r.err || '').split('\n')[0] || 'git deposu değil', files: [], counts: emptyCounts() };
  }
  if (!r.ok) return { ok: false, repo: true, error: r.error || 'fail', message: r.err || 'git komutu başarısız', files: [], counts: emptyCounts() };
  const parsed = parsePorcelain(r.out);
  const counts = emptyCounts();
  for (const f of parsed.files) {
    if (f.untracked) counts.untracked += 1;
    else {
      if (f.staged) counts.staged += 1;
      if (f.unstaged) counts.unstaged += 1;
    }
  }
  return {
    ok: true,
    repo: true,
    root,
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    detached: parsed.detached,
    unborn: parsed.unborn,
    files: parsed.files,
    counts,
    clean: parsed.files.length === 0,
  };
}

function emptyCounts() { return { staged: 0, unstaged: 0, untracked: 0 }; }

// diff — belirli bir dosyanın (ya da tüm ağacın) farkı. `staged:true` sahne
// ile HEAD arasındaki farkı verir (commit'lenecek olan). İkisi de yoksa
// çalışma ağacı ile sahne arasındaki fark gelir.
async function diff(dir, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil', text: '' };
  const args = ['--no-optional-locks', 'diff', '--no-color', '--no-ext-diff', '--unified=3'];
  if (opts.staged) args.push('--cached');
  if (opts.stat) args.push('--stat');
  // "Boşluk farklarını gizle": girinti/satır sonu boşluğu değişikliklerini yok sayar.
  if (opts.ignoreWhitespace === true) args.push('-w');
  const p = String(opts.path || '').trim();
  const untracked = opts.untracked === true;
  if (p) args.push('--', p);
  const r = await run(root, args, { timeoutMs: READ_TIMEOUT_MS, locks: false });
  if (!r.ok) {
    if (r.error === 'nogit') return { ok: false, error: 'nogit', message: 'git bulunamadı (PATH)', text: '' };
    return { ok: false, error: r.error || 'fail', message: r.err || 'diff alınamadı', text: '' };
  }
  let text = r.out;
  let truncated = false;
  if (text.length > DIFF_MAX_CHARS) { text = text.slice(0, DIFF_MAX_CHARS); truncated = true; }
  // İzlenmeyen dosyada `git diff` BOŞ döner (git onları diff'e katmaz);
  // arayüz boş kutu göstermesin diye doğrudan dosya içeriğini okuyoruz.
  if (!text.trim() && p && untracked) {
    try {
      const full = path.resolve(root, p);
      const rel = path.relative(root, full);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
        const st = fs.statSync(full);
        if (st.isFile() && st.size <= 512 * 1024) {
          text = fs.readFileSync(full, 'utf8').split('\n').map((l) => '+' + l).join('\n');
          truncated = false;
        }
      }
    } catch { /* okunamadı: boş diff kalır */ }
  }
  return { ok: true, text, truncated, empty: !text.trim(), root };
}

async function branches(dir) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil', branches: [] };
  const r = await run(root, ['--no-optional-locks', 'for-each-ref', '--format=%(refname:short)%00%(HEAD)%00%(upstream:short)%00%(objectname:short)', 'refs/heads'], { locks: false });
  if (!r.ok) {
    if (r.error === 'nogit') return { ok: false, error: 'nogit', message: 'git bulunamadı (PATH)', branches: [] };
    return { ok: false, error: r.error || 'fail', message: r.err || 'dal listesi alınamadı', branches: [] };
  }
  const list = r.out.split('\n').map((l) => l.trimEnd()).filter(Boolean).map((line) => {
    const [name, head, upstream, sha] = line.split('\0');
    return { name, current: head === '*', upstream: upstream || '', sha: sha || '' };
  });
  return { ok: true, branches: list, root };
}

async function log(dir, n) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', commits: [] };
  const count = Math.min(Math.max(Number(n) || 10, 1), LOG_LIMIT);
  const r = await run(root, ['--no-optional-locks', 'log', `-n${count}`, '--pretty=format:%h%x1f%an%x1f%ar%x1f%s%x1e'], { locks: false });
  if (!r.ok) return { ok: r.error === 'exit', commits: [], error: r.error || 'fail', message: r.err || '' };
  const commits = r.out.split('\x1e').map((s) => s.replace(/^\n+/, '')).filter(Boolean).map((rec) => {
    const [sha, author, when, subject] = rec.split('\x1f');
    return { sha, author, when, subject: String(subject || '').trim() };
  });
  return { ok: true, commits };
}

// ----------------------------------------------------------------- yazma ----

// validateRef — dal adı doğrulaması. `git check-ref-format`'a güvenmek yerine
// (o da dış çağrıdır) sıkı bir beyaz liste: harf, rakam, `._/` ve `-`. Boşluk,
// `..`, baştaki `-` ve denetim karakterleri reddedilir. `--force` adlı bir dal
// asla seçenek sanılmaz.
function validateRef(name) {
  const s = String(name || '').trim();
  if (!s || s.length > 120) return '';
  if (!/^[A-Za-z0-9._][A-Za-z0-9._\/-]*$/.test(s)) return '';
  if (s.includes('..') || s.endsWith('/') || s.endsWith('.lock') || s.endsWith('.')) return '';
  return s;
}

function stage(dir, paths) {
  const root = repoRoot(dir);
  if (!root) return Promise.resolve({ ok: false, error: 'notrepo', message: 'git deposu değil' });
  const list = normPaths(paths);
  const args = ['add', '-A'];
  if (list.length) args.push('--', ...list);
  return run(root, args, { timeoutMs: WRITE_TIMEOUT_MS }).then(toResult('sahneye alındı'));
}

function unstage(dir, paths) {
  const root = repoRoot(dir);
  if (!root) return Promise.resolve({ ok: false, error: 'notrepo', message: 'git deposu değil' });
  const list = normPaths(paths);
  const args = ['reset', '-q', 'HEAD'];
  if (list.length) args.push('--', ...list);
  return run(root, args, { timeoutMs: WRITE_TIMEOUT_MS }).then(async (r) => {
    // Henüz commit'i olmayan (unborn) depoda `reset HEAD` çöker; izlenen
    // girişleri indeksten düşürmek için eşdeğer komut kullanılır.
    if (!r.ok && /HEAD|unknown revision|ambiguous argument/i.test(r.err || '')) {
      const alt = ['rm', '--cached', '-r', '-q', '--ignore-unmatch'];
      if (list.length) alt.push('--', ...list);
      const r2 = await run(root, alt, { timeoutMs: WRITE_TIMEOUT_MS });
      return toResult('sahneden çıkarıldı')(r2);
    }
    return toResult('sahneden çıkarıldı')(r);
  });
}

function commit(dir, message, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return Promise.resolve({ ok: false, error: 'notrepo', message: 'git deposu değil' });
  const msg = String(message || '').trim();
  if (!msg) return Promise.resolve({ ok: false, error: 'nomsg', message: 'Commit mesajı boş olamaz' });
  const args = ['commit', '-m', msg];
  // `--amend` SAHNEDEKİ hâli son commit'in yerine yazar (yeni commit doğurmaz):
  // kullanıcı "son commit'i düzelt" dediğinde geçmişe ek satır eklenmez.
  if (opts.amend === true) args.push('--amend');
  const list = normPaths(opts.paths);
  if (list.length) args.push('--', ...list);
  return run(root, args, { timeoutMs: WRITE_TIMEOUT_MS }).then((r) => {
    const res = toResult('commit oluşturuldu')(r);
    if (res.ok) {
      // `git commit` çıktısının SON satırı "create mode 100644 x" gibi bir
      // ayrıntıdır; kullanıcıya anlamlı olan değişiklik ÖZETİDİR.
      const stat = String(r.out || '').split('\n').reverse().find((l) => /\d+ files? changed|file changed/.test(l));
      if (stat) res.message = stat.trim();
      // `git commit` başarılı olup yine de "nothing to commit" diyebilir
      // (mesaj yazılıp değişiklik yoksa). Bunu ayrı işaretle.
      res.nothing = /nothing to commit|no changes added/i.test(r.out);
    } else if (/please tell me who you are|author identity unknown|unable to auto-detect email|empty ident name/i.test(r.err || '')) {
      // Git kimliği ayarlı değilse stderr'in İLK satırı çoğu zaman boş bir
      // başlık olur ("Author identity unknown"); asıl çare sonda yazar.
      // Kullanıcıya NE YAPACAĞINI söyleyen tek satır döndürülür.
      res.error = 'nouser';
      res.message = 'Git kimliği ayarlı değil — `git config user.email` ve `git config user.name` gerekli';
    }
    return res;
  });
}

async function switchBranch(dir, name, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const ref = validateRef(name);
  if (!ref) return { ok: false, error: 'badref', message: 'Geçersiz dal adı' };
  const args = opts.create ? ['checkout', '-b', ref] : ['checkout', ref];
  const r = await run(root, args, { timeoutMs: WRITE_TIMEOUT_MS });
  const res = toResult(opts.create ? 'dal oluşturuldu' : 'dal değiştirildi')(r);
  // Yerel değişiklik çakışması: git reddeder, kullanıcıya NET söylenir.
  if (!res.ok && /local changes|would be overwritten/i.test(r.err || '')) {
    res.error = 'dirty';
    res.message = 'Yerel değişiklikler çakışıyor — önce commit edin ya da bırakın';
  }
  return res;
}

async function init(dir) {
  const cwd = String(dir || '').trim();
  if (!cwd) return { ok: false, error: 'nodir', message: 'çalışma alanı yok' };
  if (repoRoot(cwd)) return { ok: true, already: true, message: 'Zaten bir git deposu' };
  const r = await run(cwd, ['init'], { timeoutMs: WRITE_TIMEOUT_MS });
  return toResult('depo oluşturuldu')(r);
}

// discard — dosyayı HEAD'deki hâline döndürür (sahne + çalışma ağacı).
// İZLENMEYEN dosyalara DOKUNMAZ (git restore onları bilmez): arayüz bunu
// "silme" diye sunmaz, yalnız geri alma olarak sunar.
async function discard(dir, paths) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const list = normPaths(paths);
  if (!list.length) return { ok: false, error: 'nopath', message: 'Dosya seçilmedi' };
  const r = await run(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...list], { timeoutMs: WRITE_TIMEOUT_MS });
  const res = toResult('değişiklikler geri alındı')(r);
  if (!res.ok && /unknown option|not a git command/i.test(r.err || '')) {
    // Eski git (<2.23) `restore` bilmez: eşdeğeri `checkout`.
    const r2 = await run(root, ['checkout', 'HEAD', '--', ...list], { timeoutMs: WRITE_TIMEOUT_MS });
    return toResult('değişiklikler geri alındı')(r2);
  }
  return res;
}

// normPaths — yolcu listesi: dizi/tek değer kabul, boşlar atılır, mutlak/
// üst dizin kaçışı (`..`) reddedilir (depo dışına dokunulmaz).
function normPaths(paths) {
  const arr = Array.isArray(paths) ? paths : (paths == null ? [] : [paths]);
  const out = [];
  for (const raw of arr) {
    const p = String(raw || '').trim().replace(/\\/g, '/');
    if (!p) continue;
    if (path.isAbsolute(p) || p.startsWith('/')) continue;
    if (p.split('/').includes('..')) continue;
    if (!out.includes(p)) out.push(p);
    if (out.length >= 500) break;
  }
  return out;
}

// toResult — git sonucunu arayüz sözleşmesine çevirir (ok/message/çıktı).
function toResult(okMessage) {
  return (r) => {
    if (r.ok) {
      const summary = String(r.out || '').trim().split('\n').filter(Boolean).slice(-1)[0] || okMessage;
      return { ok: true, message: summary, detail: String(r.out || '').trim() };
    }
    const first = String(r.err || '').split('\n').filter(Boolean)[0] || 'git komutu başarısız';
    return {
      ok: false,
      error: r.error === 'nogit' ? 'nogit' : (r.error || 'fail'),
      message: r.error === 'nogit' ? 'git bulunamadı (PATH)' : first,
      detail: String(r.err || '').trim(),
      timedOut: r.timedOut === true,
    };
  };
}

// ------------------------------------------------------------- uzak depo ----
//
// fetch/pull/push AĞ çağrılarıdır: kimlik SORULMAZ (GIT_TERMINAL_PROMPT=0).
// Bu bilinçli bir duruştur — panel parola toplamaz. Kimlik doğrulaması gereken
// uzakta git kimlik yardımcısı (credential helper) ya da SSH anahtarı devrededir;
// yoksa çağrı ASILI KALMAZ, hemen `auth` hatası döner ve kullanıcıya çare yazılır.

async function remoteInfo(dir) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil', remotes: [], default: '' };
  const r = await run(root, ['--no-optional-locks', 'remote', '-v'], { locks: false });
  if (!r.ok) {
    if (r.error === 'nogit') return { ok: false, error: 'nogit', message: 'git bulunamadı (PATH)', remotes: [], default: '' };
    return { ok: false, error: r.error || 'fail', message: r.err || 'uzak listesi alınamadı', remotes: [], default: '' };
  }
  const map = new Map();
  for (const line of r.out.split('\n')) {
    const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)\s*$/.exec(line.trim());
    if (!m) continue;
    const cur = map.get(m[1]) || { name: m[1], fetch: '', push: '' };
    if (m[3] === 'fetch') cur.fetch = m[2]; else cur.push = m[2];
    map.set(m[1], cur);
  }
  const remotes = [...map.values()];
  const def = remotes.some((x) => x.name === 'origin') ? 'origin' : (remotes[0] ? remotes[0].name : '');
  return { ok: true, remotes, default: def, root };
}

// pickRemote — istenen uzak adını (yoksa varsayılanı) doğrular. Var olmayan
// ad komut olarak ÇALIŞTIRILMAZ (git zaten hata verir, ama kullanıcıya doğru
// çareyi söylemek için burada kesilir).
function pickRemote(info, wanted) {
  const name = validateRef(wanted) || info.default;
  if (!name) return { error: 'noremote', message: 'Uzak depo tanımlı değil — `git remote add origin <adres>` gerekli' };
  if (!info.remotes.some((x) => x.name === name)) return { error: 'noremote', message: `Uzak depo yok: ${name}` };
  return { name };
}

// netResult — ağ çağrılarının hatalarını SINIFLANDIRIR: "kimlik", "ağ",
// "uzak iz yok" ve "zaman aşımı" apayrı çareler ister. toResult'un ilk-satır
// mesajı burada kullanıcıya NE YAPACAĞINI söyleyen tek satıra dönüşür.
function netResult(okMessage) {
  return (r) => {
    const res = toResult(okMessage)(r);
    if (res.ok) return res;
    const text = `${r.err || ''}\n${r.out || ''}`;
    if (r.timedOut === true) {
      res.error = 'timeout';
      res.message = `Uzak yanıt vermedi (${Math.round(NETWORK_TIMEOUT_MS / 1000)} sn) — ağ bağlantısını denetleyin`;
    } else if (/could not read Username|could not read Password|Authentication failed|Permission denied \(publickey\)|terminal prompts disabled|repository not found|Invalid username or password|Support for password authentication was removed/i.test(text)) {
      res.error = 'auth';
      res.message = 'Kimlik doğrulaması gerekiyor — panel parola SORMAZ; git kimlik yardımcısını (credential helper) kurun ya da SSH anahtarı ekleyin';
    } else if (/could not resolve host|unable to access|Connection (timed out|refused|reset)|network is unreachable|Could not read from remote/i.test(text)) {
      res.error = 'network';
      res.message = 'Uzağa ulaşılamadı — ağ bağlantısını denetleyin';
    } else if (/no tracking information|no upstream|has no upstream branch|does not have any commits yet/i.test(text)) {
      res.error = 'noupstream';
      res.message = 'Dalın uzak izi yok — önce "Gönder" ile dalı uzağa bağlayın';
    } else if (/Not possible to fast-forward|non-fast-forward|would be overwritten/i.test(text)) {
      res.error = 'behind';
      res.message = 'Uzak ileride ve hızlı-ileri alınamıyor — önce uzak değişiklikleri alın (Çek) ya da yerelde birleştirin';
    }
    return res;
  };
}

// remoteAdd — uzak depo tanımla (taze depoda ilk adım). Adres kullanıcıdan
// gelir ama KABUK YOK: argv öğesi olarak gider, `-` ile başlayan adres seçenek
// sanılmasın diye reddedilir.
async function remoteAdd(dir, url, wanted) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const name = validateRef(wanted) || 'origin';
  const address = String(url || '').trim();
  if (!address) return { ok: false, error: 'nourl', message: 'Uzak adres boş olamaz' };
  if (address.startsWith('-') || /[\r\n]/.test(address)) return { ok: false, error: 'badurl', message: 'Geçersiz uzak adres' };
  const info = await remoteInfo(root);
  if (info.ok && info.remotes.some((x) => x.name === name)) {
    return { ok: false, error: 'exists', message: `Bu adda uzak depo var: ${name}` };
  }
  const r = await run(root, ['remote', 'add', name, address], { timeoutMs: WRITE_TIMEOUT_MS });
  const res = toResult('uzak depo eklendi')(r);
  if (res.ok) res.remote = name;
  return res;
}

async function fetchRemote(dir, wanted) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const info = await remoteInfo(root);
  if (!info.ok) return { ok: false, error: info.error, message: info.message };
  const pick = pickRemote(info, wanted);
  if (pick.error) return { ok: false, error: pick.error, message: pick.message };
  // --prune: uzakta silinen dal izlerini de temizler (yerel liste çürümesin).
  const r = await run(root, ['fetch', '--prune', '--no-tags', pick.name], { timeoutMs: NETWORK_TIMEOUT_MS });
  return netResult('uzak güncellendi')(r);
}

async function pullRemote(dir, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const st = await status(root);
  if (!st.ok || !st.repo) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  if (st.detached) return { ok: false, error: 'detached', message: 'Ayrık HEAD çekilemez — önce bir dal seçin' };
  if (!st.upstream) return { ok: false, error: 'noupstream', message: 'Dalın uzak izi yok — önce "Gönder" ile dalı uzağa bağlayın' };
  // --ff-only: çekme ASLA habersiz bir birleştirme commit'i doğurmaz. Hızlı
  // ileri alınamıyorsa dürüstçe durur ve kullanıcı karar verir.
  const args = ['pull', '--ff-only'];
  if (opts.rebase === true) args.push('--rebase');
  const r = await run(root, args, { timeoutMs: NETWORK_TIMEOUT_MS });
  const res = netResult('uzaktan çekildi')(r);
  // Çekmenin stdout'u dosya listesidir; kullanıcıya söylenmesi gereken şey
  // "güncel miydi" bilgisidir.
  if (res.ok) res.message = /already up[ -]to[ -]date/i.test(r.out) ? 'Zaten güncel' : 'uzaktan çekildi';
  return res;
}

async function pushRemote(dir, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const st = await status(root);
  if (!st.ok || !st.repo) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  if (st.detached) return { ok: false, error: 'detached', message: 'Ayrık HEAD gönderilemez — önce bir dal seçin' };
  if (st.unborn) return { ok: false, error: 'unborn', message: 'Henüz commit yok — önce ilk commit\'i oluşturun' };
  const info = await remoteInfo(root);
  if (!info.ok) return { ok: false, error: info.error, message: info.message };
  const pick = pickRemote(info, opts.remote);
  if (pick.error) return { ok: false, error: pick.error, message: pick.message };
  // Uzak iz YOKSA dal uzağa bağlanır (-u): sonraki gönderimler tek tıkla,
  // dal barındaki ↑/↓ rozeti de anlam kazanır.
  const args = st.upstream ? ['push'] : ['push', '-u', pick.name, st.branch || 'HEAD'];
  const r = await run(root, args, { timeoutMs: NETWORK_TIMEOUT_MS });
  const res = netResult(st.upstream ? 'uzağa gönderildi' : `dal uzağa bağlandı (${pick.name})`)(r);
  if (res.ok) {
    res.upstream = st.upstream || `${pick.name}/${st.branch}`;
    if (/everything up[ -]to[ -]date/i.test(r.out)) res.message = 'Gönderilecek yeni commit yok';
  }
  return res;
}

// --------------------------------------------------------------- dallar ----
//
// Dal yaşam döngüsünün kalanı: silmek ve yeniden adlandırmak. Üzerinde
// bulunulan dal SİLİNMEZ (git de reddeder; hata metni yerine net çare yazılır).

async function branchDelete(dir, name, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const ref = validateRef(name);
  if (!ref) return { ok: false, error: 'badref', message: 'Geçersiz dal adı' };
  const st = await status(root);
  if (st.repo && st.branch === ref) {
    return { ok: false, error: 'current', message: 'Üzerinde bulunduğunuz dal silinemez — önce başka bir dala geçin' };
  }
  const args = ['branch', opts.force === true ? '-D' : '-d', ref];
  const r = await run(root, args, { timeoutMs: WRITE_TIMEOUT_MS });
  const res = toResult('dal silindi')(r);
  // -d birleştirilmemiş dalı korur; kullanıcı bunu "yine de sil" ile aşabilir.
  if (!res.ok && /not fully merged/i.test(r.err || '')) {
    res.error = 'unmerged';
    res.message = 'Dal birleştirilmedi — yine de silmek isterseniz "yine de sil" (commit\'ler kaybolur)';
  } else if (!res.ok && /not found|not a valid/i.test(r.err || '')) {
    res.error = 'nobranch';
    res.message = `Dal yok: ${ref}`;
  }
  return res;
}

async function branchRename(dir, from, to) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const next = validateRef(to);
  if (!next) return { ok: false, error: 'badref', message: 'Geçersiz yeni dal adı' };
  const cur = String(from || '').trim();
  const prev = cur ? validateRef(cur) : '';
  if (cur && !prev) return { ok: false, error: 'badref', message: 'Geçersiz dal adı' };
  if (prev && prev === next) return { ok: true, message: 'Ad değişmedi' };
  const args = prev ? ['branch', '-m', prev, next] : ['branch', '-m', next];
  const r = await run(root, args, { timeoutMs: WRITE_TIMEOUT_MS });
  const res = toResult('dal adı değişti')(r);
  if (!res.ok && /already exists/i.test(r.err || '')) {
    res.error = 'exists';
    res.message = `Bu adda bir dal zaten var: ${next}`;
  }
  return res;
}

// ------------------------------------------------------------ istatistik ----

// numstat — dosya başına eklenen/silinen satır sayısı (`--numstat`). İkili
// dosyada git `-` basar; 0'a çevrilir ve `binary` işaretlenir (arayüz "ikili"
// yazar, "0 + 0 −" gibi yanıltıcı bir sayı göstermez).
async function numstat(dir, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', files: [], add: 0, del: 0 };
  const args = ['--no-optional-locks', 'diff', '--numstat', '--no-color'];
  if (opts.staged) args.push('--cached');
  const r = await run(root, args, { timeoutMs: READ_TIMEOUT_MS, locks: false });
  if (!r.ok) return { ok: false, error: r.error === 'nogit' ? 'nogit' : (r.error || 'fail'), message: r.err || 'numstat alınamadı', files: [], add: 0, del: 0 };
  const files = [];
  let add = 0;
  let del = 0;
  for (const line of r.out.split('\n')) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const binary = parts[0] === '-' || parts[1] === '-';
    const av = binary ? 0 : (Number(parts[0]) || 0);
    const dv = binary ? 0 : (Number(parts[1]) || 0);
    add += av;
    del += dv;
    files.push({ path: parts.slice(2).join('\t'), add: av, del: dv, binary });
  }
  return { ok: true, files, add, del, root };
}

// stats — sahne ve çalışma ağacı istatistiklerini TEK çağrıda verir: panel
// satır başına rozeti ve alt çubuktaki toplamı buradan okur.
async function stats(dir) {
  const [worktree, staged] = await Promise.all([
    numstat(dir, { staged: false }),
    numstat(dir, { staged: true }),
  ]);
  return { ok: worktree.ok || staged.ok, worktree, staged };
}

// ---------------------------------------------------------- commit detayı ---

// commitShow — tek commit'in başlığı + yaması. Yalnız hex kimlik kabul edilir
// (SHA_RE); birleştirme commit'inde yama boş olabilir (git varsayılanı) ve bu
// geçerli bir sonuçtur. Gövde tavanı diff ile aynıdır.
async function commitShow(dir, sha) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil', text: '' };
  const ref = String(sha || '').trim();
  if (!SHA_RE.test(ref)) return { ok: false, error: 'badref', message: 'Geçersiz commit kimliği', text: '' };
  const r = await run(root, ['--no-optional-locks', 'show', '--no-color', '--no-ext-diff', '--patch', '--unified=3', '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%ar%x1f%s', ref], { timeoutMs: READ_TIMEOUT_MS, locks: false });
  if (!r.ok) {
    if (r.error === 'nogit') return { ok: false, error: 'nogit', message: 'git bulunamadı (PATH)', text: '' };
    return { ok: false, error: r.error || 'fail', message: r.err || 'commit okunamadı', text: '' };
  }
  const full = r.out;
  const nl = full.indexOf('\n');
  const head = nl >= 0 ? full.slice(0, nl) : full;
  let text = nl >= 0 ? full.slice(nl + 1) : '';
  const [fullSha, shortSha, author, email, when, subject] = head.split('\x1f');
  let truncated = false;
  if (text.length > DIFF_MAX_CHARS) { text = text.slice(0, DIFF_MAX_CHARS); truncated = true; }
  return {
    ok: true,
    root,
    text,
    truncated,
    empty: !text.trim(),
    meta: { sha: shortSha || ref, full: fullSha || '', author: author || '', email: email || '', when: when || '', subject: subject || '' },
  };
}

// ------------------------------------------------------------- worktree ----
//
// Alt ajan yalıtımı (Subagents 2.0 `workspace: "worktree"`): her alt ajan
// ana çalışma ağacını kirletmeden kendi dalında, ayrı bir klasörde çalışır.
// Klasör `<depo>/.remona/worktrees/<ad>` altındadır (depoyla gezmez —
// `.remona/` gitignore'dadır); dal adı `remona/<ad>`.
//
// SÖZLEŞME (fail-closed): hedef yolda bir şey VARSA "zaten var" demek için
// yalnız dizinin varlığı YETMEZ. Kayıt `git worktree list --porcelain` ile bu
// depoya ait olmalı, dizin gerçekten durmalı ve worktree BEKLENEN DALDA
// olmalıdır. Doğrulanamayan hedef OK dönmez; hiçbir durumda silinmez,
// taşınmaz, `prune`/`repair` edilmez — kullanıcının commit edilmemiş işi
// orada olabilir. (Bkz. REMONA-PLAN.md · A04.)
const WORKTREE_DIR = path.join('.remona', 'worktrees');

// samePath — worktree yollarını karşılaştırır (Windows'ta büyük/küçük harf
// duyarsız, ayraçlar normalize). Git `worktree list` yerel yol biçimini yazar.
function samePath(a, b) {
  const norm = (p) => {
    let s = String(p || '').trim();
    if (!s) return '';
    try { s = path.resolve(s); } catch { /* ham değer kalsın */ }
    s = s.replace(/[\\/]+/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? s.toLowerCase() : s;
  };
  return !!norm(a) && norm(a) === norm(b);
}

async function worktreeList(dir) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil', worktrees: [] };
  const r = await run(root, ['--no-optional-locks', 'worktree', 'list', '--porcelain'], { locks: false });
  if (!r.ok) return { ok: false, error: r.error || 'fail', message: r.err || 'worktree listesi alınamadı', worktrees: [] };
  const list = [];
  let cur = null;
  for (const line of r.out.split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9).trim(), branch: '', head: '', prunable: false, detached: false }; list.push(cur); }
    else if (cur && line.startsWith('HEAD ')) cur.head = line.slice(5).trim();
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).trim().replace(/^refs\/heads\//, '');
    else if (cur && /^prunable(?: |$)/.test(line)) cur.prunable = true;
    else if (cur && line === 'detached') cur.detached = true;
  }
  return { ok: true, worktrees: list, root };
}

// verifyWorktree — VAR OLAN hedefin bu deponun, beklenen daldaki worktree'si
// olduğunu doğrular. Yalnız okur: hiçbir onarım/temizlik yapmaz.
async function verifyWorktree(root, target, branch) {
  const listing = await worktreeList(root);
  if (!listing.ok) return { ok: false, error: 'checkfailed', message: 'worktree listesi alınamadı' };
  const entry = listing.worktrees.find((w) => samePath(w.path, target));
  if (!entry) return { ok: false, error: 'unrelated', message: 'Hedef dizin bu deponun worktree listesinde yok' };
  if (entry.prunable || !fs.existsSync(target)) return { ok: false, error: 'stale', message: 'Worktree kaydı bayat: dizin yok' };
  if (entry.detached || !entry.branch) return { ok: false, error: 'wrongbranch', message: 'Worktree ayrık HEAD durumunda (beklenen dal: ' + branch + ')' };
  if (entry.branch !== branch) return { ok: false, error: 'wrongbranch', message: `Worktree yanlış dalda: ${entry.branch} (beklenen: ${branch})` };
  // `worktree list` kaydına ek olarak worktree'nin KENDİ HEAD'i de okunur:
  // kayıt ile gerçek dal birbirinden kopmuş olabilir.
  const head = await run(target, ['--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'], { locks: false });
  if (!head.ok) return { ok: false, error: 'checkfailed', message: 'worktree HEAD okunamadı' };
  const cur = String(head.out || '').trim();
  if (cur !== branch) return { ok: false, error: 'wrongbranch', message: `Worktree HEAD yanlış dalda: ${cur} (beklenen: ${branch})` };
  return { ok: true, head: entry.head };
}

async function worktreeCreate(dir, name, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const slug = String(name || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  if (!slug) return { ok: false, error: 'badname', message: 'Geçersiz worktree adı' };
  const branch = validateRef(String(opts.branch || ('remona/' + slug)));
  if (!branch) return { ok: false, error: 'badref', message: 'Geçersiz dal adı' };
  const target = path.join(root, WORKTREE_DIR, slug);
  // Kayıtlı worktree yolu beklentisi (sürdürülen oturum): yol uyuşmuyorsa
  // başka bir ağacı "bulundu" saymayız.
  const expectPath = String(opts.path || '').trim();
  if (expectPath && !samePath(expectPath, target)) {
    return { ok: false, error: 'unrelated', message: 'Beklenen worktree yolu bu hedefle eşleşmiyor', path: target, branch };
  }
  if (fs.existsSync(target)) {
    const v = await verifyWorktree(root, target, branch);
    if (!v.ok) return { ok: false, error: v.error, message: v.message, path: target, branch };
    return { ok: true, already: true, path: target, branch, head: v.head, message: 'worktree doğrulandı (zaten var)' };
  }
  // Sürdürülen oturumun kayıtlı ağacı artık yoksa YENİ ağaç açmayız:
  // kayıp/eski durum dürüstçe raporlanır (fail-closed).
  if (opts.expectExisting === true) {
    return { ok: false, error: 'stale', message: 'Kayıtlı worktree artık yok', path: target, branch };
  }
  const parent = path.dirname(target);
  const grand = path.dirname(parent);
  const createdParent = !fs.existsSync(parent);
  const createdGrand = !fs.existsSync(grand);
  fs.mkdirSync(parent, { recursive: true });
  const base = validateRef(String(opts.base || '')) || 'HEAD';
  const r = await run(root, ['worktree', 'add', '-b', branch, target, base], { timeoutMs: WRITE_TIMEOUT_MS });
  const res = toResult('worktree oluşturuldu')(r);
  if (res.ok) return { ...res, path: target, branch };
  // Yalnız KENDİ açtığımız boş üst klasörü geri al (kullanıcı verisi yok):
  // başarısız deneme ana dizinde kalıntı bırakmasın.
  if (createdParent) {
    try { fs.rmdirSync(target); } catch { /* dolu ya da yok */ }
    try { fs.rmdirSync(parent); } catch { /* dolu ya da yok: DOKUNMA */ }
    if (createdGrand) { try { fs.rmdirSync(grand); } catch { /* dolu ya da yok */ } }
  }
  // Sık hatalar ayrı kodlarla döner: çağıran (kart) hangi çarenin gerektiğini
  // makine okunur biçimde bilir.
  if (/missing but already registered worktree/i.test(r.err || '')) {
    res.error = 'stale';
    res.message = 'Worktree kaydı bayat (dizin yok) — `git worktree prune` kullanıcı kararıdır';
  } else if (/a branch named .* already exists|is already checked out|is already registered/i.test(r.err || '')) {
    res.error = 'exists';
    res.message = 'Bu ada ait dal/worktree zaten var';
  } else if (/invalid reference|not a valid object name/i.test(r.err || '')) {
    res.error = 'badbase';
    res.message = `Geçersiz başlangıç sürümü: ${base}`;
  }
  return res;
}

async function worktreeRemove(dir, name, opts = {}) {
  const root = repoRoot(dir);
  if (!root) return { ok: false, error: 'notrepo', message: 'git deposu değil' };
  const slug = String(name || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  if (!slug) return { ok: false, error: 'badname', message: 'Geçersiz worktree adı' };
  const target = path.join(root, WORKTREE_DIR, slug);
  const args = ['worktree', 'remove'];
  if (opts.force === true) args.push('--force');
  args.push(target);
  const r = await run(root, args, { timeoutMs: WRITE_TIMEOUT_MS });
  const res = toResult('worktree kaldırıldı')(r);
  if (res.ok && opts.deleteBranch === true) {
    const branch = validateRef('remona/' + slug);
    if (branch) await run(root, ['branch', '-D', branch], { timeoutMs: WRITE_TIMEOUT_MS });
  }
  return res;
}

module.exports = {
  READ_TIMEOUT_MS,
  WRITE_TIMEOUT_MS,
  NETWORK_TIMEOUT_MS,
  DIFF_MAX_CHARS,
  WORKTREE_DIR,
  run,
  repoRoot,
  isRepo,
  parsePorcelain,
  describeEntry,
  statusLabel,
  validateRef,
  normPaths,
  status,
  diff,
  branches,
  log,
  stage,
  unstage,
  commit,
  switchBranch,
  init,
  discard,
  remoteInfo,
  remoteAdd,
  fetchRemote,
  pullRemote,
  pushRemote,
  branchDelete,
  branchRename,
  numstat,
  stats,
  commitShow,
  worktreeList,
  worktreeCreate,
  worktreeRemove,
};
