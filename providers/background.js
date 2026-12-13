// reMona — AJAN ARKA PLAN KOMUTLARI (ajan döngüsü `core/tool/plugin/shell.ts`
// `background: true` eşi + `core/job.ts` bildirim mantığı).
//
// SORUN: `bash` aracı tek seferlik ve BEKLEYEN bir komuttur. `npm run dev`,
// bir sunucu ya da uzun süren derleme için çağrıldığında ajan 120 saniye
// bekler, sonra "zaman aşımı" hatası alır ve elindeki gerçek işi yapamaz.
//
// ÇÖZÜM: `background: true` komutu ARKADA başlatır ve ANINDA döner:
//   · çıktı `.remona/background/<id>.log` dosyasına AKSIN (ajan `read_file` ile
//     okur — ayrı bir araç gerekmez),
//   · süreç ajan koşusundan BAĞIMSIZ yaşar (koşu iptal edilse bile sürer),
//   · bitince sohbete BİTİŞ BİLDİRİMİ girer ve ajan kaldığı yerden devam eder.
//
// ajan döngüsü en önemli kuralı burada da geçerli: model bitmeyi BEKLEMEZ,
// yoksa turunu boşa harcıyormuş gibi görünür ve "polling" yapmaya başlar.
// Bekleme yerine işe devam etmeli; sonuç gelince haber verilir.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const appdir = require('./appdir');

const RING_CHARS = 64 * 1024;    // canlı önizleme halkası
const TAIL_CHARS = 4000;          // bitiş bildiriminde gönderilen son çıktı
const LOG_CAP_BYTES = 8 * 1024 * 1024; // log dosyası tavanı
const MAX_JOBS = 50;              // aynı anda izlenen azami arka plan işi
const KEEP_DONE_MS = 30 * 60 * 1000;   // biten kayıt ne kadar tutulur
const BG_LOG_TTL_MS = 7 * 24 * 60 * 60 * 1000; // günlük DOSYASI diskte ne kadar tutulur

// Bildirim metni — ajan döngüsü `BACKGROUND_INSTRUCTION` eşi, reMona dilinde.
// Modelin turu burada BİTMESİ gerektiğini de söylüyoruz: iş bitince yeniden
// uyandırılacak, boşuna beklemenin anlamı yok.
function noticeText(job, tail) {
  return [
    `[arka plan komutu bitti] ${job.command}`,
    `  kimlik: ${job.id} · çıkış kodu: ${job.exitCode === null ? '—' : job.exitCode}`,
    `  günlük: ${job.logRel}`,
    '',
    tail ? 'Son çıktı:' : '(çıktı yok)',
    tail || '',
    '',
    'Bu komut ARKA PLANDA çalıştırılmıştı. Bittiği haber verildi.',
    'Bitmeyi BEKLEME, uyku ile tekrar tekrar günlük okuma — bu işe yaramaz ve zaman kaybıdır.',
    'Sonucu gerektiren işe devam et; gerektirmiyorsa başka işleri yap. Bir şey kalmadıysa turunu bitir.',
    'Bu komutu tekrar çalıştırma. Hata verdiyse çıktıyı oku ve nedenini düzelt.',
  ].join('\n');
}

function createBackgrounds({ log = () => {}, onDone = () => {} } = {}) {
  const jobs = new Map();       // id -> iş
  const byRun = new Map();     // runId -> Set(id)  (koşu bitince temizlik)
  const notices = new Map();   // runId -> string[] (bitiş bildirimleri)
  let seq = 0;

  function dir(root) {
    appdir.adoptWorkspace(root);
    return appdir.appPath(root, 'background');
  }

  function safeTail(file, max = TAIL_CHARS) {
    try {
      const st = fs.statSync(file);
      if (!st.size) return '';
      const start = Math.max(0, st.size - max);
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(Math.min(max, st.size - start));
        fs.readSync(fd, buf, 0, buf.length, start);
        return buf.toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch { return ''; }
  }

  function describe(j) {
    return {
      id: j.id,
      runId: j.runId,
      chatId: j.chatId,
      command: j.command,
      pid: j.pid,
      startedAt: j.startedAt,
      endedAt: j.endedAt,
      exitCode: j.exitCode,
      running: j.running,
      logFile: j.logFile,
      logRel: j.logRel,
      logBytes: j.logBytes,
      preview: j.preview.slice(-600),
    };
  }

  // pruneLogs — bayat günlük DOSYALARINI diskten siler. `sweep()` yalnız
  // BELLEKTEKİ kaydı düşürür; dosya diskte kalır ve `seq` her uygulama
  // açılışında sıfırlandığı için yeni koşular aynı adlara EKLEME yapar
  // (append) — yani günlükler sınırsız birikiyordu. Süpürme yeni koşunun
  // BAŞINDA koşar (ayrı zamanlayıcı yok; agent.js'teki toolOutputPrune()
  // deseninin eşi) ve ÇALIŞAN işin günlüğüne dokunmaz.
  function pruneLogs(d) {
    let removed = 0;
    let names;
    try { names = fs.readdirSync(d); } catch { return 0; }
    const live = new Set();
    for (const j of jobs.values()) if (j.running) live.add(path.basename(j.logFile));
    const now = Date.now();
    for (const name of names) {
      if (!name.endsWith('.log') || live.has(name)) continue;
      const file = path.join(d, name);
      try {
        if (now - fs.statSync(file).mtimeMs < BG_LOG_TTL_MS) continue;
        fs.unlinkSync(file);
        removed++;
      } catch { /* yoksay */ }
    }
    if (removed) log(`arka plan: ${removed} bayat günlük silindi`);
    return removed;
  }

  function sweep() {
    const now = Date.now();
    for (const [id, j] of jobs) {
      if (j.running || !j.endedAt) continue;
      if (now - j.endedAt < KEEP_DONE_MS) continue;
      const set = byRun.get(j.runId);
      if (set) set.delete(id);
      if (!set || !set.size) byRun.delete(j.runId);
      jobs.delete(id);
    }
    // Tavan: en eski biten işi düşür (çalışanlara dokunma).
    if (jobs.size <= MAX_JOBS) return;
    const done = [...jobs.values()].filter((j) => !j.running).sort((a, b) => a.endedAt - b.endedAt);
    let excess = jobs.size - MAX_JOBS;
    for (const j of done) {
      if (excess <= 0) break;
      jobs.delete(j.id);
      const set = byRun.get(j.runId);
      if (set) set.delete(j.id);
      excess--;
    }
  }

  // start — komutu arka planda başlatır ve ANINDA kimlik + günlük yolunu
  // döndürür. Hata durumunda çağıran hata görür (koşu ölmez).
  function start({ root, command, runId = '', chatId = '', env = null, onLine = null }) {
    sweep();
    const text = String(command == null ? '' : command).trim();
    if (!text) throw new Error('komut boş');
    const isWin = process.platform === 'win32';
    const shell = isWin ? (process.env.COMSPEC || 'cmd.exe') : '/bin/sh';
    // chcp 65001: cmd'in kendi Türkçe çıktısı UTF-8'e çevrilsin (öneki `&`
    // ile ekliyoruz ki `exit 5` gibi komutlar çıkış kodunu kaybetmesin).
    const args = isWin ? ['/d', '/s', '/c', 'chcp 65001>nul & ' + text] : ['-c', text];

    const d = dir(root);
    fs.mkdirSync(d, { recursive: true });
    pruneLogs(d);
    const id = 'bg' + (++seq);
    const logFile = path.join(d, id + '.log');
    const logRel = path.join(appdir.APP_DIR, 'background', id + '.log').replace(/\\/g, '/');

    const child = spawn(shell, args, {
      cwd: root,
      env: env || process.env,
      windowsHide: true,
      windowsVerbatimArguments: isWin,
      // POSIX'te kendi grubunda doğar: ajan koşusu bitse de sürecek.
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const job = {
      id,
      runId: String(runId || ''),
      chatId: String(chatId || ''),
      command: text,
      pid: child.pid || 0,
      startedAt: Date.now(),
      endedAt: 0,
      exitCode: null,
      running: true,
      logFile,
      logRel,
      logBytes: 0,
      preview: '',
      child,
    };
    jobs.set(id, job);
    if (job.runId) {
      if (!byRun.has(job.runId)) byRun.set(job.runId, new Set());
      byRun.get(job.runId).add(id);
    }

    // Çıktıyı dosyaya yaz + canlı önizleme halkasını besle.
    const stream = fs.createWriteStream(logFile, { flags: 'a' });
    const absorb = (buf) => {
      const s = buf.toString('utf8');
      try { stream.write(buf); } catch { /* yoksay */ }
      job.logBytes += buf.length;
      job.preview = (job.preview + s).slice(-RING_CHARS);
      if (job.logBytes > LOG_CAP_BYTES) job.logBytes = LOG_CAP_BYTES;
      if (typeof onLine === 'function') { try { onLine(s); } catch { /* yoksay */ } }
    };
    child.stdout.on('data', absorb);
    child.stderr.on('data', absorb);

    const finish = (code) => {
      if (!job.running) return;
      job.running = false;
      job.endedAt = Date.now();
      job.exitCode = code == null ? null : Number(code);
      try { stream.end(); } catch { /* yoksay */ }
      const tail = safeTail(logFile);
      const text2 = noticeText(job, tail);
      if (job.runId) {
        if (!notices.has(job.runId)) notices.set(job.runId, []);
        notices.get(job.runId).push(text2);
      }
      log(`arka plan ${id} bitti (kod ${job.exitCode === null ? '—' : job.exitCode}) — ${text.slice(0, 80)}`);
      // Çağıran tarafa (gateway → renderer) anında bildir: koşu bitmiş olsa
      // bile kullanıcı sonucu görür ve — renderer boştaysa — sohbet modeli
      // uyandırarak işi kapatır (ajan döngüsü `sessions.synthetic` eşi). `note`
      // modele giden metindir; elle üretmek zorunda kalmayalım diye taşınır.
      try { onDone(Object.assign(describe(job), { note: text2 })); }
      catch (e) { log('arka plan bildirimi hata verdi: ' + String((e && e.message) || e)); }
    };
    child.on('error', (e) => {
      job.error = String((e && e.message) || e);
      log('arka plan ' + id + ' başlatılamadı: ' + job.error);
      finish(null);
    });
    child.on('close', (code) => finish(code));

    log(`arka plan ${id} başladı (PID ${job.pid}) — ${text.slice(0, 80)} → ${logRel}`);
    return describe(job);
  }

  // drain — çalışan koşunun bitiş bildirimlerini alır ve kuyruğu boşaltır.
  // Ajan döngüsü her tur başında bunu çağırır: model biten işi GÖRÜP devam eder.
  function drain(runId) {
    const key = String(runId || '');
    const list = notices.get(key);
    if (!list || !list.length) return [];
    notices.delete(key);
    return list.slice();
  }

  function peek(runId) {
    const list = notices.get(String(runId || ''));
    return list ? list.length : 0;
  }

  function list(runId) {
    const all = [...jobs.values()];
    const key = runId == null ? null : String(runId);
    return all.filter((j) => (key === null ? true : j.runId === key)).map(describe);
  }

  function get(id) {
    const j = jobs.get(String(id || ''));
    return j ? describe(j) : null;
  }

  function read(id, max = 20000) {
    const j = jobs.get(String(id || ''));
    if (!j) return { ok: false, error: 'bilinmeyen arka plan işi' };
    return { ok: true, id: j.id, text: safeTail(j.logFile, Math.max(500, Number(max) || 20000)), cursor: j.logBytes };
  }

// kill — süreç AĞACINI keser (cmd/npm torun bırakır; yalnız kabuğu
// öldürmek sunucuyu arka planda bırakırdı).
// `sync:true` Windows'ta taskkill'i SENKRON çalıştırır: uygulama kapanırken
// çağrılır, asenkron görev süreç kapanana kadar çalışmaz ve kullanıcının
// "kapat dedim ama sunucu hâlâ çalışıyor" durumuna düşmesini önler.
function kill(id, opts = {}) {
    const j = jobs.get(String(id || ''));
    if (!j) return { ok: false, error: 'bilinmeyen arka plan işi' };
    if (!j.running) return { ok: true, id: j.id, already: true };
    const child = j.child;
    try {
      if (process.platform === 'win32') {
        if (opts.sync) {
          try {
            spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
          } catch { /* yoksay */ }
        } else {
          spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true, stdio: 'ignore' })
            .on('error', () => { try { child.kill('SIGKILL'); } catch { /* yoksay */ } });
        }
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* yoksay */ } }
        setTimeout(() => {
          if (!j.running) return;
          try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* yoksay */ } }
        }, 1500);
      }
    } catch { /* yoksay */ }
    log(`arka plan ${j.id} durduruldu`);
    return { ok: true, id: j.id };
  }

  // forgetRun — koşu bittiğinde bildirim kuyruğu ve sahipsiz kayıtlar temizlenir.
  // ÇALIŞAN işler öldürülmez: onlar başka bir işin parçası olabilir ve
  // kullanıcı onları kapatmadı (ajan döngüsü recovery eşi).
  function forgetRun(runId) {
    notices.delete(String(runId || ''));
    const set = byRun.get(String(runId || ''));
    if (set) byRun.delete(String(runId || ''));
    return set ? set.size : 0;
  }

  // backgroundAll — bir koşunun TÜM arka plan işlerini arka plana alır.
  // ajan döngüsü `jobs.backgroundAll({ sessionID })` eşi: model "arka planda iş
  // var" diyebilir ve bu fonksiyonla tüm işler tek seferde arka plana alınır.
  // Sadece ÇALIŞAN işler etkilenir; zaten bitmiş olanlar notify kuyruğundan
  // drain edilmeyi bekler.
  function backgroundAll(runId) {
    const key = String(runId || '');
    const set = byRun.get(key);
    if (!set) return [];
    const moved = [];
    for (const id of set) {
      const j = jobs.get(id);
      if (!j || !j.running) continue;
      j.backgrounded = true;
      moved.push(id);
    }
    return moved;
  }

  // completeBackground — bildirimi tamamlanmış olarak işaretler ve kuyruktan
  // temizler. ajan döngüsü `jobs.completeBackground(notificationID)` eşi.
  // drain() ile ters iş yapar: drain okumak isteyenlere VERİR, bu da
  // "tamamlandı, kuyrukta bekletme" der.
  function completeBackground(runId, id) {
    const key = String(runId || '');
    const list = notices.get(key);
    if (list) {
      const idx = list.findIndex((n) => n.id === id);
      if (idx >= 0) {
        list.splice(idx, 1);
        if (!list.length) notices.delete(key);
      }
    }
    const j = jobs.get(String(id || ''));
    if (j) j.backgrounded = false;
    return { ok: true };
  }

  // pendingRecovery — uygulama yeniden açıldığında kurtarılabilir işleri
  // listeler. ajan döngüsü `jobs.pendingBackground()` eşi: süreçler zaten ölmüş
  // olur ama kimlik/ayar bilgisi diskten yüklenebilir; kullanıcı "süreç ölmüş"
  // görür ama geçmiş erişilebilir.
  function pendingRecovery() {
    return [...jobs.values()].map((j) => ({
      id: j.id,
      runId: j.runId,
      chatId: j.chatId,
      command: j.command,
      cwd: '',
      pid: 0,
      startedAt: j.startedAt,
      endedAt: 0,
      exitCode: null,
      running: false,
      logFile: j.logFile,
      logRel: j.logRel,
      logBytes: j.logBytes,
      preview: '',
      recovered: true,
    }));
  }

  function shutdown() {
    // Senkron kesme: uygulama kapanırken çağrılır, asenkron taskkill süreç
    // kapanana kadar tamamlanmaz ve kullanıcının sunucusu arkada kalırdı.
    for (const j of jobs.values()) {
      if (j.running) kill(j.id, { sync: true });
    }
    jobs.clear();
    byRun.clear();
    notices.clear();
  }

  return { start, drain, peek, list, get, read, kill, forgetRun, shutdown, describe, backgroundAll, completeBackground, pendingRecovery };
}

module.exports = { createBackgrounds, noticeText, MAX_JOBS, TAIL_CHARS, BG_LOG_TTL_MS, KEEP_DONE_MS };