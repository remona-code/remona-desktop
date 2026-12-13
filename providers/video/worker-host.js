// reMona — video render sürecinin yaşam döngüsü.
//
// Neden utilityProcess: Electron'da yardımcı süreç açmanın onaylı yolu budur;
// renderer'a IPC yüzeyi AÇMAZ (child_process ile açılan bir süreç, ana
// süreçteki gibi davranıp kazara arayüze bağlanabilirdi).
//
// Neden yedek yol var: aynı servis `check:vidrender` içinde ELECTRON OLMADAN
// koşuyor. Orada `electron` modülü yok, `utilityProcess` de yok — `fork`
// kullanılır. Worker iki taşıyıcıyı da desteklediği için (parentPort /
// process.send) tek kod yolu ikisinde de çalışır.
//
// Süreç ÖLÜRSE iş kaybolmaz: bekleyen iş `failed` olarak reddedilir. Sessizce
// "hâlâ render ediyor" göstermek, kullanıcıyı ilerleme çubuğunun başında
// bırakır — bu yüzden çıkış kodu her durumda ele alınır.
'use strict';

const path = require('path');

const VIDEO_ROOT = path.join(__dirname, '..', '..', 'video');

// Paketlenmiş uygulamada `video/node_modules` TAŞINMAZ (793 MiB): worker
// `video/worker-dist.mjs` olarak derlenmiş hâlde gelir ve
// `@remotion/renderer` içine gömülüdür.
//
// Pakette işçi `resources/video/` altında yaşar — `app.asar.unpacked` DEĞİL.
// Sebep: işçi `@remotion/compositor-*`'ı çalışma anında çözer ve Node yukarı
// doğru `node_modules` arar; `resources/video/node_modules` bu aramanın tam
// üstünde durur. Asar içinden çözümleme başarısız olur (ölçüldü), bu yüzden
// işçi de compositor de extraResources ile gerçek dizine taşınır.
function exists(p) {
  try { return require('fs').existsSync(p); } catch { return false; }
}

function pickWorker() {
  const packaged = process.resourcesPath
    ? path.join(process.resourcesPath, 'video', 'worker-dist.mjs')
    : null;
  if (packaged && exists(packaged)) return packaged;
  const built = path.join(VIDEO_ROOT, 'worker-dist.mjs');
  if (exists(built)) return built;
  return path.join(VIDEO_ROOT, 'worker', 'render.mjs');
}

const WORKER = pickWorker();

// Tembel `require('electron')`: bu dosya düz Node'da da yüklenebilmeli.
let cachedElectron;
function electronModules() {
  if (cachedElectron !== undefined) return cachedElectron;
  cachedElectron = null;
  try {
    // eslint-disable-next-line global-require
    const e = require('electron');
    if (e && typeof e === 'object' && e.app) cachedElectron = e;
  } catch { /* masaüstü yok: fork yolu kullanılır */ }
  return cachedElectron;
}

function createWorkerHost(options) {
  const o = options || {};
  const workerPath = o.workerPath || WORKER;

  let child = null;
  let transport = null; // 'utility' | 'fork'
  let pending = null;
  const listeners = new Set();

  function emit(evt) {
    for (const fn of listeners) {
      try { fn(evt); } catch { /* dinleyici hatası işi düşürmesin */ }
    }
  }

  function post(msg) {
    if (!child) return false;
    try {
      if (typeof child.postMessage === 'function') child.postMessage(msg);
      else if (typeof child.send === 'function') child.send(msg);
      else return false;
      return true;
    } catch {
      return false;
    }
  }

  function settle(type, m) {
    if (!pending) return;
    if (m.jobId && pending.jobId && String(m.jobId) !== pending.jobId) return;
    const p = pending;
    if (type === 'done') {
      pending = null;
      p.resolve({
        outFile: m.outFile,
        bytes: m.bytes ?? null,
        durationInFrames: m.durationInFrames ?? null,
        pid: m.pid ?? null,
      });
    } else if (type === 'cancelled') {
      pending = null;
      const err = new Error('iptal edildi');
      err.cancelled = true;
      p.reject(err);
    } else {
      pending = null;
      p.reject(new Error(m.message || 'render hatası'));
    }
  }

  function onMessage(m) {
    if (!m || typeof m !== 'object') return;
    emit(m);
    if (m.type === 'progress') {
      if (pending && (!m.jobId || String(m.jobId) === pending.jobId)) {
        try { pending.onProgress && pending.onProgress(m); } catch { /* yut */ }
      }
      return;
    }
    if (m.type === 'done' || m.type === 'error' || m.type === 'cancelled') settle(m.type, m);
  }

  function onExit(code) {
    const wasPending = pending;
    child = null;
    transport = null;
    pending = null;
    if (wasPending) {
      wasPending.reject(new Error(`render süreci beklenmedik şekilde kapandı (çıkış ${code})`));
    }
    emit({ type: 'exit', code });
  }

  function spawn() {
    const e = electronModules();
    if (e && e.utilityProcess && typeof e.utilityProcess.fork === 'function') {
      const c = e.utilityProcess.fork(workerPath, [], { serviceName: 'remona-video' });
      transport = 'utility';
      c.on('message', onMessage);
      c.on('exit', onExit);
      return c;
    }

    // eslint-disable-next-line global-require
    const cp = require('child_process');
    const env = { ...process.env };
    // Electron ana sürecinde `process.execPath` Electron'un kendisidir; bu
    // bayrak olmadan fork, uygulamayı ikinci kez açar.
    if (process.versions && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    const c = cp.fork(workerPath, [], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    transport = 'fork';
    if (c.stderr) c.stderr.on('data', (d) => emit({ type: 'stderr', text: String(d) }));
    c.on('message', onMessage);
    c.on('exit', onExit);
    return c;
  }

  function start(job, handlers) {
    const h = handlers || {};
    if (pending) return Promise.reject(new Error('render süreci meşgul'));
    if (!child) {
      child = spawn();
      if (!child) return Promise.reject(new Error('render süreci başlatılamadı'));
    }
    return new Promise((resolve, reject) => {
      pending = { jobId: String(job.id || ''), resolve, reject, onProgress: h.onProgress };
      if (!post({ type: 'start', job })) {
        pending = null;
        reject(new Error('render sürecine mesaj gönderilemedi'));
      }
    });
  }

  function cancel(jobId) {
    if (!child || !pending) return false;
    if (jobId && String(jobId) !== pending.jobId) return false;
    return post({ type: 'cancel', jobId });
  }

  function dispose() {
    const c = child;
    child = null;
    pending = null;
    if (!c) return;
    try {
      if (typeof c.kill === 'function') c.kill();
    } catch { /* zaten ölü */ }
  }

  return {
    start,
    cancel,
    dispose,
    onEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    status: () => ({ alive: child !== null, transport, busy: pending !== null }),
  };
}

module.exports = { createWorkerHost, WORKER };
