// reMona — terminal süreci takipçisi (arka plan izleyici).
//
// Neden ayrı modül: kod tabanında bash aracı tek seferlik komut çalıştırır ve
// süreç kapanınca hiçbir iz kalmaz. Uzun süren ya da süresiz çalışan bir
// uygulamayı (geliştirme sunucusu, test koşucusu, toplu iş, izleme aracı)
// "bu sohbette arka planda takip et" diyerek başlatıp, terminalde bir şey
// olduğunda (yeni çıktı, hata, süreç çıkışı) sohbeti KENDİSİNİN YENİDEN
// BAŞLATIP sürdürmesini sağlayan bir katman gerekiyor.
//
// TASARIM KARARLARI
//  1. Süreç ana süreçte yaşar (Electron renderer'ı kapatılsa da süreç ölmez),
//     ama kayıt verisi JSON dosyasına yazılır: uygulama yeniden açıldığında
//     "izlenen süreç" kartları geri gelir (ölü olanlar "bitti" olarak işaretli).
//  2. Çıktı halka arabellekte (ring buffer) tutulur: sonsuza dek akan bir
//     süreç belleği şişirmez, ama son N satır her zaman okunabilir.
//  3. "Bir şey olduğunda sohbeti sürdür" davranışı KURAL tabanlıdır: kullanıcı
//     bir desen (hata kalıbı, çıkış kodu, sadece "çıktı geldi") tanımlar.
//     Desen tutunca main bir olay yayar; renderer bağlı sohbeti kaldığı yerden
//     sürdürür. Bu, modele "terminali izle" diye güvenmekten çok daha güvenilir
//     ve öngörülebilirdir.
//  4. Her süreç kendi kural kümesini taşır; birden çok sohbet aynı süreci
//     izleyebilir (olay tüm bağlı sohbetlere yayılır).
//
// Modül saf Node'dur (Electron gerektirmez); tools/procwatch-check.mjs ile
// gerçek süreçler üzerinde test edilir.
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const RING_MAX = 4000;          // süreç başına saklanan çıktı satırı
const RING_CHARS = 400 * 1024;  // ring'in karakter tavanı (~400 KB)
const PERSIST_DEBOUNCE_MS = 1500;
const STATE_FILE = 'procwatch.json';
const EXIT_GRACE_MS = 250;      // son çıktıdan sonra "bitti" sayma payı

// ---------------------------------------------------------------- kalıcılık ----

function normalizeRule(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pattern = String(raw.pattern || '').trim().slice(0, 200);
  const type = ['error', 'exit', 'any'].includes(raw.type) ? raw.type : 'error';
  // 'any' dışında desen zorunlu: kuralın neye bakacağı belli olmalı.
  if (type !== 'any' && !pattern) return null;
  let re = null;
  if (pattern) {
    try { re = new RegExp(pattern, 'i'); } catch { return null; } // geçersiz regex → kural yok
  }
  return {
    id: String(raw.id || 'r' + Date.now().toString(36)),
    type,
    pattern,
    re,
    // Kural tetiklendiğinde sohbete gönderilecek ek yönlendirme (boş = olay
    // metnini olduğu gibi gönder).
    note: String(raw.note || '').trim().slice(0, 300),
    once: raw.once !== false, // varsayılan: kural bir kez ateşler, sonra susar
    fired: false,
  };
}

function normalizeRules(list) {
  const out = [];
  const seen = new Set();
  for (const r of Array.isArray(list) ? list : []) {
    const n = normalizeRule(r);
    if (!n || seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
  }
  return out;
}

function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '');
  const command = String(raw.command || '').trim();
  if (!id || !command) return null;
  return {
    id,
    label: String(raw.label || '').trim().slice(0, 60) || oneLine(command, 60),
    command,
    cwd: String(raw.cwd || '').trim(),
    chatIds: Array.isArray(raw.chatIds) ? raw.chatIds.map(String).filter(Boolean).slice(0, 12) : [],
    rules: normalizeRules(raw.rules),
    enabled: raw.enabled !== false,
    createdAt: Number(raw.createdAt) || Date.now(),
    // Çalışma durumu bellekte yaşar; kalıcı kayıt yalnız kimlik/ayar tutar.
    status: 'stopped',
    pid: 0,
    exitCode: null,
    startedAt: 0,
    endedAt: 0,
    matched: [],  // son tetiklenen kural kimlikleri
  };
}

// ---------------------------------------------------------------- yardımcılar ----

function oneLine(s, max) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

function clipChars(s, max) {
  const str = String(s == null ? '' : s);
  return str.length > max ? str.slice(-max) : str; // sondan koru: hata genelde sonda
}

// -------------------------------------------------------------------- takipçi ----

function createWatcher({ dir, log = () => {}, onEvent = () => {} }) {
  const sessions = new Map();  // id -> session (canlı alanlarla)
  let persistTimer = null;

  function statePath() { return path.join(dir, STATE_FILE); }

  function serializable(s) {
    return {
      id: s.id, label: s.label, command: s.command, cwd: s.cwd,
      chatIds: s.chatIds, enabled: s.enabled, createdAt: s.createdAt,
      rules: s.rules.map((r) => ({ id: r.id, type: r.type, pattern: r.pattern, note: r.note, once: r.once, fired: r.fired })),
    };
  }

  function persistNow() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const list = [...sessions.values()].map(serializable);
      const tmp = statePath() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: list }, null, 2), 'utf8');
      fs.renameSync(tmp, statePath());
    } catch (e) {
      log('procwatch: kayıt yazılamadı — ' + String((e && e.message) || e));
    }
  }

  function schedulePersist() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistNow, PERSIST_DEBOUNCE_MS);
  }

  function load() {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
      for (const s of Array.isArray(raw && raw.sessions) ? raw.sessions : []) {
        const n = normalizeSession(s);
        if (n) {
          // Yeniden açılışta süreç YOKTUR (önceki Electron oturumuyla birlikte
          // öldü). Kart geri gelir ama "durduruldu" durumundadır; kullanıcı
          // isterse komutu yeniden başlatır.
          n.status = 'stopped';
          sessions.set(n.id, n);
        }
      }
    } catch { /* ilk açılış: dosya yok */ }
  }

  // ring — çıktı halka arabelleği (satır tabanlı, sondan dolu).
  function makeRing() {
    const lines = [];
    let chars = 0;
    return {
      push(line) {
        lines.push(line);
        chars += line.length + 1;
        while (lines.length > RING_MAX || chars > RING_CHARS) {
          const drop = lines.shift();
          chars -= drop.length + 1;
        }
      },
      tail(n) { return lines.slice(-Math.max(1, n | 0)); },
      size() { return lines.length; },
    };
  }

  function emit(s, type, payload) {
    const ev = { sessionId: s.id, label: s.label, type, ts: Date.now(), ...payload };
    try { onEvent(ev); } catch (e) { log('procwatch: olay dinleyicisi hata verdi — ' + String((e && e.message) || e)); }
  }

  // checkRules — yeni satırları kurallara karşı sınar. Tetiklenen kural varsa
  // bağlı sohbetlere olay yayar (renderer sohbeti sürdürür).
  function checkRules(s, chunkText) {
    if (!s.enabled || !s.chatIds.length) return;
    const text = String(chunkText || '');
    if (!text.trim()) return;
    for (const rule of s.rules) {
      if (rule.once && rule.fired) continue;
      let hit = false;
      if (rule.type === 'error') hit = rule.re ? rule.re.test(text) : false;
      if (hit) {
        rule.fired = true;
        s.matched = [...new Set([...s.matched, rule.id])].slice(-10);
        emit(s, 'matched', {
          ruleId: rule.id, ruleType: rule.type, pattern: rule.pattern,
          note: rule.note || '',
          snippet: clipChars(oneLine(text, 800), 800),
          chatIds: s.chatIds.slice(),
        });
        schedulePersist(); // "fired" kalıcı olsun (bir kez ateşleyen kural susar)
      }
    }
  }

  // start — komutu kabukta çalıştırır ve izlemeye başlar. Aynı id ile zaten
  // çalışan bir süreç varsa onu ÖLDÜRMEZ; hata döner (çift başlatma hatası).
  function start(id, opts) {
    const o = opts || {};
    const existing = sessions.get(id);
    if (existing && existing.status === 'running') {
      return { ok: false, error: `"${existing.label}" zaten çalışıyor (PID ${existing.pid})` };
    }
    const command = String(o.command || (existing && existing.command) || '').trim();
    if (!command) return { ok: false, error: 'komut boş' };
    const cwd = String(o.cwd || (existing && existing.cwd) || '').trim();
    const s = existing || normalizeSession({ id, command, cwd });
    if (!s) return { ok: false, error: 'geçersiz kayıt' };
    s.command = command;
    s.cwd = cwd;
    if (o.label) s.label = String(o.label).trim().slice(0, 60);
    if (Array.isArray(o.chatIds)) s.chatIds = o.chatIds.map(String).filter(Boolean).slice(0, 12);
    s.rules = normalizeRules(o.rules != null ? o.rules : s.rules);
    s.enabled = o.enabled !== false;

    const ring = makeRing();
    s._ring = ring;
    s.matched = [];
    s.exitCode = null;
    s.startedAt = Date.now();
    s.endedAt = 0;

    const isWin = process.platform === 'win32';
    const shell = isWin ? (process.env.COMSPEC || 'cmd.exe') : '/bin/sh';
    const args = isWin ? ['/d', '/s', '/c', command] : ['-c', command];

    let child;
    try {
      child = spawn(shell, args, {
        cwd: cwd || process.cwd(),
        env: process.env,
        windowsHide: true,
        detached: !isWin,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      s.status = 'stopped';
      return { ok: false, error: 'süreç başlatılamadı: ' + String((e && e.message) || e) };
    }

    s.status = 'running';
    s.pid = child.pid || 0;
    s._child = child; // stop() ağacı sonlandırmak için elde tutar
    sessions.set(id, s);

    const onChunk = (which) => (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) if (line.trim()) ring.push(line);
      emit(s, 'output', { stream: which, chars: text.length });
      checkRules(s, text);
    };
    child.stdout.on('data', onChunk('stdout'));
    child.stderr.on('data', onChunk('stderr'));

    child.on('error', (e) => {
      s.status = 'stopped';
      s.endedAt = Date.now();
      ring.push('[hata] ' + String((e && e.message) || e));
      emit(s, 'exit', { code: null, error: String((e && e.message) || e), chatIds: s.chatIds.slice() });
    });

    child.on('close', (code, signal) => {
      s.status = 'stopped';
      s.pid = 0;
      s.exitCode = code == null ? null : code;
      s.endedAt = Date.now();
      setTimeout(() => {
        // Çıkış kuralı: süreç kapanınca bağlı sohbetlere haber ver — "terminalde
        // bir şey oldu"nun en belirgin hâli budur.
        const exitRule = s.rules.find((r) => r.type === 'exit' && !(r.once && r.fired));
        if (s.enabled && s.chatIds.length) {
          if (exitRule) exitRule.fired = true;
          emit(s, 'exit', { code, signal: signal || '', chatIds: s.chatIds.slice() });
        }
        schedulePersist();
      }, EXIT_GRACE_MS);
    });

    log(`procwatch: "${s.label}" başladı (PID ${s.pid}) — ${command}`);
    emit(s, 'start', { pid: s.pid, chatIds: s.chatIds.slice() });
    schedulePersist();
    return { ok: true, id, pid: s.pid, status: s.status };
  }

  // stop — süreci sonlandırır. Windows'ta ağaç (child) birlikte öldürülür.
  function stop(id) {
    const s = sessions.get(id);
    if (!s) return { ok: false, error: 'kayıt yok' };
    const child = s._child;
    if (child && s.status === 'running') {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch { try { child.kill('SIGKILL'); } catch { /* yoksay */ } }
    }
    s.status = 'stopped';
    s.endedAt = Date.now();
    s.pid = 0;
    schedulePersist();
    return { ok: true, id, status: s.status };
  }

  function tail(id, n) {
    const s = sessions.get(id);
    if (!s || !s._ring) return { ok: false, error: 'kayıt yok', lines: [] };
    return { ok: true, id, lines: s._ring.tail(Number(n) || 120), status: s.status, exitCode: s.exitCode };
  }

  function describe(id) {
    const s = sessions.get(id);
    if (!s) return null;
    return {
      ...serializable(s),
      status: s.status, pid: s.pid, exitCode: s.exitCode,
      startedAt: s.startedAt, endedAt: s.endedAt,
      matched: s.matched.slice(),
      lines: s._ring ? s._ring.size() : 0,
    };
  }

  function list() {
    return [...sessions.values()].map((s) => describe(s.id));
  }

  function remove(id) {
    const s = sessions.get(id);
    if (!s) return { ok: false, error: 'kayıt yok' };
    if (s.status === 'running') stop(id);
    sessions.delete(id);
    schedulePersist();
    return { ok: true };
  }

  // setChats — bir süreci izleyen sohbetleri günceller (sohbet açıldığında
  // "bu süreci izle" işaretlenir).
  function setChats(id, chatIds) {
    const s = sessions.get(id);
    if (!s) return { ok: false, error: 'kayıt yok' };
    s.chatIds = (Array.isArray(chatIds) ? chatIds : []).map(String).filter(Boolean).slice(0, 12);
    schedulePersist();
    return { ok: true, chatIds: s.chatIds.slice() };
  }

  function shutdown() {
    for (const s of sessions.values()) if (s.status === 'running') stop(s.id);
    clearTimeout(persistTimer);
    persistNow();
  }

  return { load, start, stop, tail, list, describe, remove, setChats, shutdown, sessions };
}

module.exports = { createWatcher, normalizeRule, normalizeSession, normalizeRules, RING_MAX, RING_CHARS };