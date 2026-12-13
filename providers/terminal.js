// reMona — tümleşik terminal: SOHBET BAŞINA kalıcı PTY oturumu.
//
// `node-pty` tabanlı yerel terminal servisi:
//
//   • Kabuk çözümü: Windows'ta pwsh → powershell → ComSpec → cmd; POSIX'te
//     $SHELL → /bin/zsh → /bin/bash → /bin/sh. Var olan ilk yürütülebilir
//     dosya seçilir.
//   • Ortam: TERM=xterm-256color, COLORTERM=truecolor; LANG/LC_CTYPE/LC_ALL
//     UTF-8'e tamamlanır; macOS'ta Homebrew yolları PATH'e eklenir.
//   • Windows'ta ConPTY kullanılır; `conpty.dll` yüklenemezse aynı süreç
//     DLL'siz ConPTY ile yeniden denenir.
//   • Gerçek PTY olduğu için kabuk kendi istemini basar, satır düzenlemesi
//     (geçmiş, tamamlama, Ctrl+C) kabuğun kendisindedir ve tam ekran TUI
//     uygulamaları çalışır.
//
// Süreç ANA SÜREÇTE yaşar: renderer yeniden yüklenirse (Ctrl+R) ya da panel
// kapanıp açılırsa kabuk, cwd'si ve ortam değişkenleri kaybolmaz. Çıktı ayrıca
// halka arabellekte (ring) tutulur: panel kapalıyken akan çıktı kaybolmaz,
// panel geri açıldığında replay edilir.
//
// Modül saf Node'dur (Electron gerektirmez); tools/terminal-check.mjs ile
// gerçek süreçler üzerinde sınanır.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const RING_CHARS = 200 * 1024; // oturum başına saklanan çıktı (karakter)
const FLUSH_MS = 16;           // IPC birleştirme penceresi (kare başına bir paket)
const FLUSH_CHARS = 8192;      // bu boyutu aşan çıktı beklemeden gider
const INPUT_MAX = 64 * 1024;   // tek seferde yazılabilecek girdi tavanı
const EXITED_LIMIT = 25;       // çıkmış oturumların saklanma tavanı
const KILL_REPORT_MS = 1500;   // PTY bitiş olayı gecikirse oturumu kapat
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

// ------------------------------------------------------------ node-pty ----

let ptyModule = null;

// loadPty — node-pty'yi TEMBEL yükler. Böylece terminal hiç açılmazsa yerel
// modül (ve ConPTY yardımcıları) yüklenmez; paketleme/dağıtım hataları da
// yalnız terminal açılışında görünür.
function loadPty() {
  if (ptyModule) return ptyModule;
  try {
    // @lydell/node-pty: node-pty'nin platforma özel ön-derlenmiş dağıtımı.
    // API ve davranış aynıdır (spawn/write/resize/kill/onData/onExit).
    ptyModule = require('@lydell/node-pty');
    return ptyModule;
  } catch (e) {
    throw new Error('node-pty yüklenemedi: ' + errText(e));
  }
}

function errText(e) {
  return e instanceof Error ? e.message : String(e);
}

// --------------------------------------------------------------- kabuklar ----

// POSIX ailesi kabuklar — `$SHELL` bu aileden değilse (fish/csh) yok sayılır:
// ajan istemi ve uygulamanın komut sözleşmesi POSIX sözdizimi varsayar.
const POSIX_SHELL_NAMES = ['sh', 'bash', 'zsh', 'ksh', 'dash', 'ash'];

function defaultExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isExecutable(file, io = {}) {
  if (!file) return false;
  const platform = io.platform || process.platform;
  const env = io.env || process.env;
  const exists = io.exists || defaultExists;
  if (/[\\/]/.test(file)) return exists(file);
  const exts = platform === 'win32'
    ? (() => {
      const list = String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
        .split(';').map((x) => x.trim().toLowerCase()).filter(Boolean);
      return list.includes('.exe') ? list : ['.exe', ...list];
    })()
    : [''];
  // Uzantı zaten verilmişse (`powershell.exe`) PATHEXT eklenmez; aksi hâlde
  // `powershell.exe.exe` aranır ve gerçek dosya bulunamaz.
  const names = path.extname(file) ? [file] : exts.map((ext) => file + ext);
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      if (exists(path.join(dir, name))) return true;
    }
  }
  return false;
}

// posixShell — macOS/Linux'ta hangi kabuğun açılacağı.
//
// İki tuzak var ve ikisi de mac'te günlük hayatta oluyor:
//  1) `process.env.SHELL`, Finder'dan çift tıklayarak açılan .app uygulamalarında
//     genellikle BOŞTUR (launchd yalnız birkaç değişkeni dışa verir). Sırf bu
//     yüzden `/bin/bash`'a düşmek, mac'in gerçek varsayılanı olan zsh'yi (ve
//     kullanıcının kendi kabuğunu) atlamak demek; bash da 3.2 olduğu için
//     eski kalır.
//  2) `SHELL`, diskte olmayan bir yola işaret edebilir (ev dizini taşınmış,
//     Homebrew kaldırılmış) → spawn sessizce başarısız olur.
//
// Bu yüzden adaylar SIRAYLA denenir: geçerli SHELL → platform varsayılanları →
// /bin/sh. Bağımlılıklar (platform/ortam/dosya yoklaması) enjekte edilir:
// denetim mac yolunu KALICI makineyi değiştirmeden sınar.
function posixShell(io = {}) {
  const platform = io.platform || process.platform;
  const env = io.env || process.env;
  const exists = io.exists || defaultExists;
  const defaults = platform === 'darwin'
    ? ['/bin/zsh', '/bin/bash', '/bin/sh']   // macOS'un varsayılan kabuğu zsh
    : ['/bin/bash', '/bin/sh'];
  const candidates = [];
  const fromEnv = String(env.SHELL || '').trim();
  if (fromEnv) candidates.push(fromEnv);
  for (const d of defaults) candidates.push(d);
  for (const c of candidates) {
    if (!POSIX_SHELL_NAMES.includes(path.basename(c))) continue;
    if (exists(c)) return c;
  }
  return '/bin/sh';
}

// resolveTerminalShell — resmî servisin aday sırası: var olan ilk
// yürütülebilir dosya kazanır. Windows'ta PowerShell 7 → Windows PowerShell →
// ComSpec → cmd; POSIX'te $SHELL → zsh → bash → sh.
function resolveTerminalShell(io = {}) {
  const platform = io.platform || process.platform;
  const env = io.env || process.env;
  if (platform === 'win32') {
    const candidates = ['pwsh.exe', 'powershell.exe', env.ComSpec, 'cmd.exe'];
    for (const c of candidates) {
      if (c && isExecutable(c, io)) return c;
    }
    throw new Error('terminal için kullanılabilir Windows kabuğu bulunamadı');
  }
  const candidates = [env.SHELL, '/bin/zsh', '/bin/bash', '/bin/sh'];
  for (const c of candidates) {
    if (c && isExecutable(c, io)) return c;
  }
  throw new Error('terminal için kullanılabilir kabuk bulunamadı');
}

function labelForShell(file) {
  const base = path.basename(String(file || '')).toLowerCase();
  if (base === 'pwsh.exe' || base === 'pwsh') return 'PowerShell 7';
  if (base === 'powershell.exe' || base === 'powershell') return 'PowerShell 5.1';
  if (base === 'cmd.exe' || base === 'cmd') return 'cmd.exe';
  if (base === 'wsl.exe' || base === 'wsl') return 'WSL (Linux)';
  if (base === 'bash.exe' || base === 'bash') return 'bash (Git)';
  return path.basename(String(file || 'sh'));
}

function keyForShell(file) {
  const base = path.basename(String(file || '')).toLowerCase();
  if (base.startsWith('pwsh') || base.startsWith('powershell')) return 'powershell';
  if (base.startsWith('cmd')) return 'cmd';
  if (base.startsWith('wsl')) return 'wsl';
  if (base.startsWith('bash')) return 'bash';
  return 'sh';
}

function cmdShell(env = process.env) {
  // cmd'nin kendi çıktısı varsayılan kod sayfasında üretilir; `type` ile
  // okunan UTF-8 dosyalar bozulur. `chcp 65001` bunu düzeltir ve PTY'nin
  // UTF-8 çözücüsüyle eşleşir. /d AutoRun'ı, /q yankıyı kapatır.
  return {
    key: 'cmd',
    label: 'cmd.exe',
    file: env.ComSpec || 'cmd.exe',
    args: ['/d', '/q', '/k', 'chcp 65001>nul'],
  };
}

function powershellShell(io = {}) {
  const file = isExecutable('pwsh.exe', io) ? 'pwsh.exe'
    : isExecutable('powershell.exe', io) ? 'powershell.exe'
      : 'powershell.exe';
  return { key: 'powershell', label: labelForShell(file), file, args: [] };
}

// shellFor — kabuk seçimini somut süreç tanımına çevirir. İstenen kabuk bu
// makinede yoksa sessizce varsayılana düşülür (kullanıcıya hata yerine
// gerçek kabuk adı gösterilir; `fallbackFrom` ile not düşülür).
function shellFor(kind, io = {}) {
  const want = ['auto', 'cmd', 'powershell', 'bash', 'wsl'].includes(kind) ? kind : 'auto';
  const platform = io.platform || process.platform;
  const env = io.env || process.env;
  if (platform !== 'win32') {
    const sh = posixShell(io);
    const label = path.basename(sh) || 'sh';
    if (want === 'cmd' || want === 'powershell') {
      return { key: 'sh', label, file: sh, args: [], fallbackFrom: want };
    }
    return { key: want === 'auto' ? 'sh' : want, label, file: sh, args: [] };
  }
  if (want === 'wsl') {
    return { key: 'wsl', label: 'WSL (Linux)', file: 'wsl.exe', args: [], sandboxed: true };
  }
  if (want === 'bash') {
    if (isExecutable('bash.exe', io) || isExecutable('bash', io)) {
      const b = isExecutable('bash.exe', io) ? 'bash.exe' : 'bash';
      return { key: 'bash', label: 'bash (Git)', file: b, args: [] };
    }
    return { ...cmdShell(env), fallbackFrom: 'bash' };
  }
  if (want === 'cmd') return cmdShell(env);
  if (want === 'powershell') return powershellShell(io);
  // auto — resmî sıra: pwsh → powershell → ComSpec → cmd.
  const file = resolveTerminalShell(io);
  return { key: keyForShell(file), label: labelForShell(file), file, args: [] };
}

// --------------------------------------------------------------- yardımcı ----

// resolveCwd — çalışma dizini doğrulanır: klasör yoksa (proje taşınmış /
// silinmiş) ev dizinine düşülür ve bu durum çağırana BİLDİRİLİR; sessizce
// yanlış yerde kabuk açmak, kullanıcının komutlarını yanlış klasörde
// çalıştırması demek olurdu.
function resolveCwd(dir) {
  const raw = String(dir || '').trim();
  if (raw) {
    try { if (fs.statSync(raw).isDirectory()) return { dir: raw, fallback: false }; } catch { /* yok */ }
  }
  return { dir: os.homedir(), fallback: !!raw };
}

function isUtf8Locale(value) {
  return /utf-?8/i.test(String(value || ''));
}

function isMissingOrCLocale(value) {
  const t = String(value || '').trim().toUpperCase();
  return t === '' || t === 'C' || t === 'POSIX';
}

function mergePathEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    for (const part of String(entry || '').split(path.delimiter)) {
      const p = part.trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push(p);
    }
  }
  return out.join(path.delimiter);
}

// resolveTerminalEnv — resmî servisin ortam hazırlığı. Kabuk renkleri ve
// UTF-8, kabuk açılmadan ÖNCE sabitlenir; aksi hâlde Türkçe karakterler
// bozulur.
function resolveTerminalEnv(env = process.env) {
  const out = { ...env };
  const platform = process.platform;
  if (platform === 'darwin') {
    out.PATH = mergePathEntries([env.PATH,
      '/opt/homebrew/bin', '/opt/homebrew/sbin',
      '/usr/local/bin', '/usr/local/sbin',
      '/usr/bin', '/bin', '/usr/sbin', '/sbin']);
  }
  const fallback = [env.LC_ALL, env.LC_CTYPE, env.LANG].find(isUtf8Locale)
    || (platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8');
  out.TERM = 'xterm-256color';
  out.COLORTERM = String(env.COLORTERM || '').trim() || 'truecolor';
  if (env.CI === '1' && env.TERM === 'dumb') delete out.CI;
  if (isMissingOrCLocale(out.LANG)) out.LANG = fallback;
  if (isMissingOrCLocale(out.LC_CTYPE)) out.LC_CTYPE = fallback;
  if (out.LC_ALL !== undefined && isMissingOrCLocale(out.LC_ALL)) out.LC_ALL = fallback;
  return out;
}

function parseWindowsBuildNumber(release) {
  const part = String(release || '').split('.')[2];
  if (!part) return undefined;
  const n = Number.parseInt(part, 10);
  return Number.isFinite(n) ? n : undefined;
}

// resolveTerminalWindowsPtyInfo — arayüz ConPTY'nin hangi arka uçta
// çalıştığını gösterebilsin diye (teşhis bilgisi).
function resolveTerminalWindowsPtyInfo(platform = process.platform, release = os.release()) {
  if (platform === 'win32') return { backend: 'conpty', buildNumber: parseWindowsBuildNumber(release) };
  return undefined;
}

function shouldFallbackFromConptyDll(error) {
  return /conpty\.node module handle|conpty\.node module file name|cannot find conpty\.dll|error code:\s*126/i
    .test(errText(error));
}

// spawnTerminalProcess — ConPTY (Windows) / PTY (POSIX). Windows'ta önce
// paketle gelen `conpty.dll` denenir; yüklenemezse aynı ayarlarla DLL'siz
// ConPTY'ye düşülür (resmî servisin birebir davranışı).
//
// `spawnPty`, node-pty'nin kendi spawn yöntemidir; argümanlar DİZİ olarak
// geçirilir (kabuk komutu metin olarak birleştirilmez). Yöntem bir kez
// bağlanır ki çağrı yeri tek ve okunur kalsın.
function spawnTerminalProcess({ nodePty, shell, args, cols, rows, cwd, env }) {
  const spawnPty = nodePty.spawn.bind(nodePty);
  const argv = Array.isArray(args) ? args : [];
  const size = {
    cols: Math.max(2, Number(cols) || DEFAULT_COLS),
    rows: Math.max(2, Number(rows) || DEFAULT_ROWS),
  };
  if (process.platform !== 'win32') {
    return spawnPty(shell, argv, {
      name: 'xterm-256color',
      cols: size.cols,
      rows: size.rows,
      cwd,
      env,
      encoding: 'utf8',
    });
  }
  const base = {
    useConpty: true,
    name: 'xterm-256color',
    cols: size.cols,
    rows: size.rows,
    cwd,
    env,
  };
  try {
    return spawnPty(shell, argv, { ...base, useConptyDll: true });
  } catch (e) {
    if (!shouldFallbackFromConptyDll(e)) throw e;
    return spawnPty(shell, argv, { ...base, useConptyDll: false });
  }
}

// ---------------------------------------------------------------- yönetici ----

function createTerminals({ log = () => {}, onData = () => {}, onExit = () => {} } = {}) {
  const sessions = new Map(); // chatId -> oturum (canlı alanlarla)
  const pending = new Map();  // chatId -> birleştirilmeyi bekleyen çıktı
  let flushTimer = null;

  function describe(s) {
    return {
      chatId: s.chatId,
      alive: s.alive,
      shell: s.shell.key,
      label: s.shell.label,
      sandboxed: !!s.shell.sandboxed,
      fallbackFrom: s.shell.fallbackFrom || '',
      cwd: s.cwd,
      cwdFallback: s.cwdFallback,
      pid: (s.pty && s.pty.pid) || s.pid || 0,
      cols: s.cols,
      rows: s.rows,
      pty: true,
      exitCode: s.exitCode,
      signal: s.signal || '',
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      error: s.error || '',
      bytes: s.total,
    };
  }

  // ---- çıktı akışı: kare başına TEK IPC paketi -----------------------------
  // Hızlı akan çıktıda (npm install, derleyici) her bayt için ayrı IPC mesajı
  // göndermek renderer'ı boğar; parçalar kısa pencerede birleştirilir.
  function flush() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    for (const [chatId, chunk] of pending) {
      onData({ chatId, chunk });
    }
    pending.clear();
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => { flushTimer = null; flush(); }, FLUSH_MS);
  }

  function push(s, chunk) {
    if (!chunk) return;
    // Halka arabellek: panel kapalıyken akan çıktı geri dönünce replay edilir.
    // `cursor` MUTLAK ofset (ajan döngüsü `session.cursor` eşi): baştan üretilen
    // tüm karakter sayısı. `ringStart` arabelleğin başladığı mutlak ofset.
    s.ring.push(chunk);
    s.ringChars += chunk.length;
    s.cursor += chunk.length;
    s.total += chunk.length;
    // Arabellek tavanı aşınca BAŞTAN düşür ve mutlak ofseti ilerlet.
    while (s.ringChars > RING_CHARS && s.ring.length > 1) {
      const dropped = s.ring.shift();
      s.ringChars -= dropped.length;
      s.ringStart += dropped.length;
    }
    const prev = pending.get(s.chatId) || '';
    const next = prev + chunk;
    pending.set(s.chatId, next);
    if (next.length >= FLUSH_CHARS) flush();
    else scheduleFlush();
  }

  function replayText(s) {
    return s.ring.join('');
  }

  // replayFrom — `from` mutlak ofsetinden sonuncu kadar çıktı.
  //   from === -1        → "sadece sona bağlan" (yeni veri yok → boş)
  //   from undefined/NaN → saklanan tüm arabellek
  //   from < ringStart   → saklanan her şey (ofset çok eskide kaldı)
  function replayFrom(s, from) {
    const text = replayText(s);
    const end = s.cursor;
    if (!text) return { text: '', cursor: end };
    // ajan döngüsü `AttachInput.cursor === -1` → canlı akışa bağlan, geçmişi atla.
    if (typeof from === 'number' && from < 0) return { text: '', cursor: end };
    if (typeof from !== 'number' || !Number.isSafeInteger(from)) return { text, cursor: end };
    if (from >= end) return { text: '', cursor: end };      // zaten sonundayız
    const offset = from - s.ringStart;
    if (offset <= 0) return { text, cursor: end };          // saklanan daha fazlası yok
    if (offset >= text.length) return { text: '', cursor: end };
    return { text: text.slice(offset), cursor: end };
  }

  // ---- oturum açma --------------------------------------------------------
  function open(chatIdRaw, opts = {}) {
    const chatId = String(chatIdRaw || '');
    if (!chatId) return { ok: false, error: 'sohbet kimliği yok' };

    const existing = sessions.get(chatId);
    // Yalnız ölçü güncellemesi: oturum yoksa/ölmüşse YENİ kabuk AÇILMAZ.
    // (Panel yeniden boyutlandığında yanlış cwd'de sessizce kabuk doğmasın.)
    if (opts.resizeOnly && (!existing || !existing.alive)) {
      return { ok: false, error: 'oturum yok' };
    }
    if (existing && existing.alive) {
      // Yüzey tavanı (≤150 yöntem) için ayrı bir `term:resize` kanalı yok:
      // idempotent açma çağrısı yeni ölçüyü de taşır ve çalışan PTY'ye uygular.
      if (opts.cols || opts.rows) resize(chatId, opts.cols, opts.rows);
      return { ok: true, session: describe(existing), replay: '', existed: true };
    }
    // Ölü kayıt: yenisi kurulmadan önce kapatılır (eski çıktı yeni oturuma
    // karışmasın; görünümün geçmişi renderer'da zaten duruyor).
    if (existing) {
      sessions.delete(chatId);
    }

    const cwdInfo = resolveCwd(opts.cwd);
    const shell = shellFor(opts.shell);
    const cols = Math.max(2, Number(opts.cols) || DEFAULT_COLS);
    const rows = Math.max(2, Number(opts.rows) || DEFAULT_ROWS);
    let proc;
    try {
      const nodePty = loadPty();
      proc = spawnTerminalProcess({
        nodePty,
        shell: shell.file,
        args: shell.args,
        cols,
        rows,
        cwd: cwdInfo.dir,
        env: resolveTerminalEnv(process.env),
      });
    } catch (e) {
      const msg = errText(e);
      log('açılamadı (' + shell.label + '): ' + msg);
      return { ok: false, error: msg };
    }

    const s = {
      chatId,
      shell,
      cwd: cwdInfo.dir,
      cwdFallback: cwdInfo.fallback,
      pty: proc,
      pid: proc.pid || 0,
      cols,
      rows,
      alive: true,
      exitCode: null,
      signal: '',
      startedAt: Date.now(),
      endedAt: 0,
      error: '',
      reported: false,
      closed: false,
      killTimer: null,
      ring: [],
      ringChars: 0,
      ringStart: 0,   // arabellekteki ilk karakterin MUTLAK ofseti
      cursor: 0,      // baştan üretilen toplam karakter
      total: 0,
    };
    sessions.set(chatId, s);
    log('açıldı: ' + shell.label + ' · ' + cwdInfo.dir + (cwdInfo.fallback ? ' (klasör yok → ev dizini)' : ''));

    proc.onData((d) => push(s, d));

    // finish — oturumun SONU tek kapıdan geçer. node-pty `onExit` bir kez
    // yayınlar; kill sonrası olay gecikirse zamanlayıcı kapıyı kapatır.
    function finish(info) {
      if (s.reported) return;
      s.reported = true;
      s.alive = false;
      if (s.killTimer) { clearTimeout(s.killTimer); s.killTimer = null; }
      if (info.error) s.error = info.error;
      if (info.code !== undefined) s.exitCode = typeof info.code === 'number' ? info.code : null;
      if (info.signal !== undefined) s.signal = info.signal == null ? '' : String(info.signal);
      if (!s.endedAt) s.endedAt = Date.now();
      flush();
      // `close` oturumu defterden çoktan düşürdüyse geç gelen bitiş olayı
      // yeni bir "kapandı" bildirimi üretmemeli.
      if (s.closed) return;
      log('kapandı: ' + shell.label
        + (info.code === undefined ? '' : ' (kod ' + (info.code == null ? '—' : info.code) + ')')
        + (info.error ? ' — ' + info.error : ''));
      onExit(describe(s));
      evictExited();
    }

    proc.onExit(({ exitCode, signal } = {}) => finish({ code: exitCode, signal }));

    return { ok: true, session: describe(s), replay: '', existed: false };
  }

  function input(chatIdRaw, data) {
    const s = sessions.get(String(chatIdRaw || ''));
    if (!s) return { ok: false, error: 'oturum yok' };
    if (!s.alive) return { ok: false, error: 'süreç bitti' };
    const text = typeof data === 'string' ? data : String(data == null ? '' : data);
    if (!text) return { ok: true };
    if (text.length > INPUT_MAX) return { ok: false, error: 'girdi çok uzun' };
    try {
      s.pty.write(text);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  }

  // resize — PTY'nin sütun/satır sayısı. Kabuklar ve TUI uygulamaları
  // (vim, top, PSReadLine) yerleşimi buna göre çizer; renderer panel
  // ölçüsü değiştikçe çağırır.
  function resize(chatIdRaw, cols, rows) {
    const s = sessions.get(String(chatIdRaw || ''));
    if (!s) return { ok: false, error: 'oturum yok' };
    if (!s.alive) return { ok: false, error: 'süreç bitti' };
    const c = Math.max(2, Math.min(1000, Number(cols) || s.cols));
    const r = Math.max(2, Math.min(1000, Number(rows) || s.rows));
    if (c === s.cols && r === s.rows) return { ok: true, cols: c, rows: r };
    try {
      s.pty.resize(c, r);
      s.cols = c;
      s.rows = r;
      return { ok: true, cols: c, rows: r };
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  }

  function kill(chatIdRaw) {
    const chatId = String(chatIdRaw || '');
    const s = sessions.get(chatId);
    if (!s) return { ok: false, error: 'oturum yok' };
    if (s.alive) {
      try { s.pty.kill(); } catch { /* yoksay */ }
      s.alive = false;
      s.endedAt = Date.now();
      flush();
      // node-pty'nin bitiş olayı gelmezse arayüz "çalışıyor" görünümünde
      // kalmasın: resmî servis de oturumu hemen defterden düşürür.
      s.killTimer = setTimeout(() => {
        s.killTimer = null;
        if (!s.reported) {
          s.reported = true;
          if (s.closed) return;
          onExit(describe(s));
          evictExited();
        }
      }, KILL_REPORT_MS);
    }
    return { ok: true, session: describe(s) };
  }

  function close(chatIdRaw) {
    const chatId = String(chatIdRaw || '');
    const s = sessions.get(chatId);
    if (!s) return { ok: true };
    s.closed = true;
    if (s.killTimer) { clearTimeout(s.killTimer); s.killTimer = null; }
    if (s.alive) {
      try { s.pty.kill(); } catch { /* yoksay */ }
    }
    s.alive = false;
    pending.delete(chatId);
    sessions.delete(chatId);
    return { ok: true };
  }

  function restart(chatIdRaw, opts = {}) {
    const chatId = String(chatIdRaw || '');
    const prev = sessions.get(chatId);
    const cwd = (opts.cwd || (prev && prev.cwd) || '');
    close(chatId);
    return open(chatId, { ...opts, cwd });
  }

  function tail(chatIdRaw, maxChars = 20000) {
    const s = sessions.get(String(chatIdRaw || ''));
    if (!s) return { ok: false, error: 'oturum yok', text: '', cursor: 0 };
    // `cursor` verilirse imleçli replay (ajan döngüsü `Pty.attach` eşi): kuyruğun
    // son N'i değil, "istemcinin gördüğü ofsetten bugüne" KESİN parça.
    const hasCursor = maxChars && typeof maxChars === 'object';
    const from = hasCursor ? maxChars.cursor : undefined;
    const limit = hasCursor ? Number(maxChars.max) || 0 : Number(maxChars) || 20000;
    const r = replayFrom(s, from);
    if (!limit || r.text.length <= limit) return { ok: true, text: r.text, cursor: r.cursor, alive: s.alive };
    // Karakter tavanı istendiğinde son N karakter verilir; imleç KAYDIRILIR ki
    // istemci "bana bundan sonrası lazım" derse kopya almayı sürdürsün.
    const trimmed = r.text.slice(-Math.max(1000, limit));
    return { ok: true, text: trimmed, cursor: r.cursor, alive: s.alive };
  }

  function list() {
    return [...sessions.values()].map(describe);
  }

  // evictExited — ölmüş oturumlar görünür kalmaya devam eder (durum, çıkış
  // kodu, saklanan çıktı) ama tavanı aşınca EN ESKİSİ atılır. ajan döngüsü
  // `EXITED_LIMIT` eşi: uzun oturumda her sohbetin kabuğu sonsuza dek birikirse
  // bellek şişer.
  function evictExited() {
    if (sessions.size <= EXITED_LIMIT) return;
    const dead = [...sessions.values()]
      .filter((x) => !x.alive)
      .sort((a, b) => (a.endedAt || 0) - (b.endedAt || 0));
    let excess = sessions.size - EXITED_LIMIT;
    for (const s of dead) {
      if (excess <= 0) break;
      if (s.killTimer) { clearTimeout(s.killTimer); s.killTimer = null; }
      s.closed = true;
      pending.delete(s.chatId);
      sessions.delete(s.chatId);
      excess--;
    }
  }

  function shutdown() {
    // Renderer'a bitişi BİLDİR: bildirim gitmezse panel "çalışıyor" görünümünde
    // kalır ve uygulama kapanırken donmuş bir terminal bırakır (ajan döngüsü
    // `teardown` → `notifyEnd` eşi).
    for (const s of sessions.values()) {
      if (s.killTimer) { clearTimeout(s.killTimer); s.killTimer = null; }
      if (s.alive) {
        try { s.pty.kill(); } catch { /* yoksay */ }
        s.alive = false;
        s.reported = true;
        s.endedAt = s.endedAt || Date.now();
        onExit(describe(s));
      }
      s.closed = true;
    }
    flush();
    sessions.clear();
    pending.clear();
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  }

  return { open, input, resize, kill, close, restart, tail, list, shutdown, shellFor, resolveCwd };
}

module.exports = {
  createTerminals,
  shellFor,
  resolveCwd,
  posixShell,
  POSIX_SHELL_NAMES,
  resolveTerminalShell,
  resolveTerminalEnv,
  resolveTerminalWindowsPtyInfo,
  spawnTerminalProcess,
};
