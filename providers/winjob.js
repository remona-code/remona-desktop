// reMona — Windows Job Object katmanı (ANA SÜREÇ).
//
// NEDEN: `providers/agent.js` bash çocuğunu `spawn` + `taskkill /T` ile
// yönetiyordu. Bu iki şeyi KANITLAYAMAZ:
//   1. Komut kendi torununu doğurup ebeveynden KAÇARSA (ör. `start /b`,
//      detached alt süreç) `taskkill /T` onu göremez — süreç ağacı ilişkisi
//      koptuğunda ağaç yürüyüşü boş döner.
//   2. Bellek/süreç sayısı tavanı yoktur: tek bir komut makineyi boğabilir.
//
// Job Object ikisini de kapatır: `KILL_ON_JOB_CLOSE` ile handle kapandığında
// işteki HER süreç (torunlar dahil) ölür; `ProcessMemoryLimit` ve
// `ActiveProcessLimit` çekirdek düzeyinde uygulanır.
//
// MİMARİ: Node kendi API'siyle Job Object kuramaz. Bu yüzden küçük bir
// PowerShell broker süreci (tools/winjob-broker.ps1, P/Invoke) uygulama
// ömrü boyunca yaşar; atama istekleri satır başına JSON olarak gider.
// Broker süreç ölünce iş handle'ları kapanır → torunlar ölür.
//
// DÜRÜSTLÜK: Broker kurulamazsa komut ÇALIŞMAYA DEVAM EDER (fail-open) ama
// `detect()` bunu `jobObject:false` + neden olarak SÖYLER; sessiz düşüş yok.

'use strict';

const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';

const BROKER_SCRIPT = path.join(__dirname, '..', 'tools', 'winjob-broker.ps1');

// Limitler: 0 = sınırsız. Varsayılan bellek tavanı BİLEREK cömert (8 GiB):
// electron-builder / vite gibi meşru derlemeler 3-4 GiB'a çıkar; daha dar bir
// tavan ajanın kendi işini kırardı. Süreç sayısı tavanı ise fork bombasına
// karşı gerçek bir çit (512).
const DEFAULT_LIMITS = {
  memoryMB: 8192,
  maxProcs: 512,
  killOnClose: true,
};

function normalizeLimits(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const num = (v, lo, hi, dflt) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.max(lo, Math.min(hi, Math.round(n)));
  };
  return {
    memoryMB: num(src.memoryMB, 0, 262144, DEFAULT_LIMITS.memoryMB),
    maxProcs: num(src.maxProcs, 0, 8192, DEFAULT_LIMITS.maxProcs),
    killOnClose: src.killOnClose !== false,
  };
}

// ── broker ──────────────────────────────────────────────────────────────────

const state = {
  broker: null,
  ready: null,          // Promise<boolean>
  nextId: 1,
  waiting: new Map(),   // id → { resolve, timer }
  assigned: 0,
  failed: 0,
  lastError: '',
  scriptOk: false,
};

function brokerAvailable() {
  if (!IS_WIN) return { ok: false, reason: 'yalnız Windows' };
  try {
    state.scriptOk = fs.existsSync(BROKER_SCRIPT);
  } catch {
    state.scriptOk = false;
  }
  if (!state.scriptOk) return { ok: false, reason: 'broker betiği yok' };
  return { ok: true, reason: '' };
}

function settle(id, payload) {
  const w = state.waiting.get(id);
  if (!w) return;
  state.waiting.delete(id);
  clearTimeout(w.timer);
  w.resolve(payload);
}

function startBroker() {
  if (state.ready) return state.ready;
  const avail = brokerAvailable();
  if (!avail.ok) {
    state.ready = Promise.resolve(false);
    state.lastError = avail.reason;
    return state.ready;
  }
  state.ready = new Promise((resolve) => {
    let child;
    try {
      child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', BROKER_SCRIPT,
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      state.lastError = String((e && e.message) || e);
      resolve(false);
      return;
    }
    state.broker = child;
    let buf = '';
    let stderr = '';
    let done = false;
    const readyTimer = setTimeout(() => {
      if (done) return;
      done = true;
      state.lastError = 'broker 10 sn içinde hazır olmadı';
      try { child.kill(); } catch { /* yoksay */ }
      resolve(false);
    }, 10000);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg = null;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg && msg.ready) {
          if (!done) { done = true; clearTimeout(readyTimer); resolve(true); }
          continue;
        }
        if (msg && msg.id != null) settle(Number(msg.id), msg);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', (e) => {
      state.lastError = String((e && e.message) || e);
      if (!done) { done = true; clearTimeout(readyTimer); resolve(false); }
    });
    child.on('exit', () => {
      state.broker = null;
      state.ready = null;             // sonraki çağrı yeniden başlatır
      state.lastError = state.lastError || (stderr.trim() || 'broker çıktı');
      for (const id of Array.from(state.waiting.keys())) settle(id, { ok: false, error: 'broker kapandı' });
    });
  });
  return state.ready;
}

// assign — PID'i kendi job'ına atar. Döner: { ok, error }.
//
// Atama BAŞARISIZ olursa çağıran komutu yine çalıştırır (fail-open) ama sonuç
// `jobObject:false` olarak raporlanır: kullanıcı sandbox'ın gerçekten devrede
// olmadığını bilir.
async function assign(pid, rawLimits) {
  const id0 = Number(pid);
  if (!Number.isFinite(id0) || id0 <= 0) return { ok: false, error: 'geçersiz pid' };
  const ready = await startBroker();
  if (!ready || !state.broker) return { ok: false, error: state.lastError || 'broker hazır değil' };
  const limits = normalizeLimits(rawLimits);
  const id = state.nextId++;
  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      settle(id, { ok: false, error: 'atama zaman aşımı (5 sn)' });
    }, 5000);
    state.waiting.set(id, { resolve, timer });
    try {
      state.broker.stdin.write(JSON.stringify({
        id,
        pid: id0,
        memoryMB: limits.memoryMB,
        maxProcs: limits.maxProcs,
      }) + '\n');
    } catch (e) {
      settle(id, { ok: false, error: String((e && e.message) || e) });
    }
  });
  if (result && result.ok) {
    state.assigned++;
  } else {
    state.failed++;
    state.lastError = String((result && result.error) || 'atama başarısız');
  }
  return { ok: !!(result && result.ok), error: result && result.error ? String(result.error) : '' };
}

// detect — gerçek durum. `supported` broker'ın ŞU AN kurulabilir olduğunu
// söyler; `active` en az bir başarılı atama yapıldı mı.
function detect() {
  const avail = brokerAvailable();
  return {
    supported: avail.ok,
    active: state.assigned > 0,
    assigned: state.assigned,
    failed: state.failed,
    reason: avail.ok ? '' : avail.reason,
    lastError: state.lastError,
    limits: { ...DEFAULT_LIMITS },
  };
}

function shutdown() {
  if (state.broker) { try { state.broker.stdin.end(); state.broker.kill(); } catch { /* yoksay */ } }
  state.broker = null;
  state.ready = null;
}

module.exports = {
  IS_WIN,
  DEFAULT_LIMITS,
  normalizeLimits,
  assign,
  detect,
  shutdown,
};
