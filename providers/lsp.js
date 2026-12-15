#!/usr/bin/env node
// reMona — E09 dil sunucusu (LSP) istemcisi ve sunucu çözümleyici.
//
// KAPSAM: Ajan tarafı pilot. Editör UI'sına/preload yüzeyine DOKUNMAZ; ana
// süreçte çalışır. Sunucular kullanıcının kurduğu gerçek LSP süreçleridir;
// kurulu değilse araç açık "sunucu yok" hatası döndürür, editör/ajan çalışmaya
// devam eder. Sahte sunucuyla protokol kapısı ağsız sınanır.
//
// SÖZLEŞME:
//   · Yalnız stdio JSON-RPC; Content-Length çerçevesi.
//   · Her istek zaman aşımlıdır; sunucu çökerse bekleyen istekler reddedilir.
//   · Dosya yolu çalışma alanına hapsedilir (çağıran doğrular; istemci
//     file:// URI üretir).
//   · Sunucu çözümleme kanıt kapısıdır: config/PATH/node_modules yoksa süreç
//     BAŞLATILMAZ (yanlış sunucu denemesi yok).
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL, fileURLToPath } = require('url');

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_HEADER = 64 * 1024;
const MAX_MESSAGE = 16 * 1024 * 1024;

const KINDS = Object.freeze({
  typescript: {
    languageIds: ['typescript', 'typescriptreact'],
    extensions: ['.ts', '.tsx', '.mts', '.cts'],
    candidates: [
      { command: 'typescript-language-server', args: ['--stdio'] },
    ],
  },
  python: {
    languageIds: ['python'],
    extensions: ['.py'],
    candidates: [
      { command: 'pyright-langserver', args: ['--stdio'] },
      { command: 'pylsp' },
    ],
  },
});

class LspError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function kindForFile(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  for (const [kind, spec] of Object.entries(KINDS)) {
    if (spec.extensions.indexOf(ext) >= 0) return kind;
  }
  return '';
}

function languageIdFor(file) {
  const kind = kindForFile(file);
  if (kind === 'typescript') {
    const ext = path.extname(String(file || '')).toLowerCase();
    return ext === '.tsx' ? 'typescriptreact' : 'typescript';
  }
  return kind === 'python' ? 'python' : '';
}

function fileUri(file) {
  return pathToFileURL(path.resolve(String(file))).href;
}

function uriToFile(uri) {
  try {
    if (!/^file:/i.test(String(uri))) return '';
    return fileURLToPath(String(uri));
  } catch { return ''; }
}

// uriKey — tanılama eşleştirme anahtarı. TS sunucusu `file:///c%3A/...`
// (küçük sürücü, yüzde-kodlu) yayınlarken açtığımız URI `file:///C:/...`
// olabilir; Windows'ta sürücü harfi büyük/küçük duyarsızdır. Aynı dosya iki
// farklı URI ile gelirse tanılama sessizce kaybolurdu.
function uriKey(uri) {
  const abs = uriToFile(uri);
  if (!abs) return String(uri || '');
  const resolved = path.resolve(abs);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// ── sunucu çözümleme ─────────────────────────────────────────────────────────

function readConfig(root) {
  const file = path.join(root, '.remona', 'lsp.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}

function commandExists(command) {
  const cmd = String(command || '').trim();
  if (!cmd) return false;
  if (cmd.includes('/') || cmd.includes('\\')) {
    try { return fs.statSync(cmd).isFile(); } catch { return false; }
  }
  const probe = process.platform === 'win32' ? 'where' : 'which';
  try {
    const r = spawnSync(probe, [cmd], { encoding: 'utf8', timeout: 3000, windowsHide: true });
    return r.status === 0 && Boolean(String(r.stdout || '').trim());
  } catch { return false; }
}

function localBin(root, name) {
  const dirs = [path.join(root, 'node_modules', '.bin')];
  for (const dir of dirs) {
    const exts = process.platform === 'win32' ? ['', '.cmd', '.bat', '.exe'] : [''];
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try { if (fs.statSync(file).isFile()) return file; } catch { /* yok */ }
    }
  }
  return '';
}

// resolveServer — kind için kanıtlı sunucu komutu. Config > node_modules/.bin
// > PATH. Hiçbiri yoksa {ok:false,error:'server_missing'}.
function resolveServer(kind, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const root = path.resolve(String(o.root || process.cwd()));
  const spec = KINDS[kind];
  if (!spec) return { ok: false, error: 'unknown_language', kind: kind || '' };
  const cfg = readConfig(root);
  const configured = cfg && cfg[kind] && typeof cfg[kind] === 'object' ? cfg[kind] : null;
  if (configured && configured.command) {
    const command = String(configured.command);
    const args = Array.isArray(configured.args) ? configured.args.map(String) : [];
    if (!commandExists(command)) return { ok: false, error: 'configured_server_missing', kind, command };
    return { ok: true, kind, command, args, source: 'config' };
  }
  for (const cand of spec.candidates) {
    const local = localBin(root, cand.command);
    if (local) return { ok: true, kind, command: local, args: cand.args.slice(), source: 'node_modules' };
    if (commandExists(cand.command)) {
      return { ok: true, kind, command: cand.command, args: cand.args.slice(), source: 'path' };
    }
  }
  return { ok: false, error: 'server_missing', kind, candidates: spec.candidates.map((c) => c.command) };
}

// ── JSON-RPC istemcisi ───────────────────────────────────────────────────────

function createLspClient(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const command = String(o.command || '').trim();
  if (!command) throw new LspError('bad_command', 'LSP komutu yok');
  const args = Array.isArray(o.args) ? o.args.map(String) : [];
  const root = path.resolve(String(o.root || process.cwd()));
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const log = typeof o.log === 'function' ? o.log : () => {};
  let child = null;
  let nextId = 1;
  let buffer = Buffer.alloc(0);
  let closed = false;
  let shuttingDown = false;
  const pending = new Map();
  const latestDiagnostics = new Map();
  const diagnosticsWaiters = new Map();
  let exited = null;
  let exitResolve = null;

  function failAll(e) {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    pending.clear();
    for (const [, list] of diagnosticsWaiters) {
      for (const w of list) { clearTimeout(w.timer); w.resolve({ ok: true, diagnostics: latestDiagnostics.get(w.uri) || [], timedOut: true }); }
    }
    diagnosticsWaiters.clear();
  }

  function sendRaw(obj) {
    if (shuttingDown) throw new LspError('server_gone', 'LSP sunucusu kapanıyor');
    if (!child || !child.stdin || child.stdin.destroyed || child.stdin.writableEnded) {
      throw new LspError('server_gone', 'LSP sunucusu kapalı');
    }
    const body = Buffer.from(JSON.stringify(obj), 'utf8');
    child.stdin.write('Content-Length: ' + body.length + '\r\n\r\n');
    child.stdin.write(body);
  }

  function reply(id, result) {
    try { sendRaw({ jsonrpc: '2.0', id, result: result === undefined ? null : result }); } catch { /* yoksay */ }
  }

  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.id != null && (msg.result !== undefined || msg.error !== undefined)) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new LspError('lsp_error', String((msg.error && msg.error.message) || 'LSP hatası')));
      else p.resolve(msg.result);
      return;
    }
    if (msg.id != null && msg.method) {
      if (shuttingDown) return;
      // Sunucu isteği: pilot yalnız bilinen yapılandırma/senkron isteklerini
      // null ile yanıtlar; bilinmeyeni de null (sessiz asılı kalma yok).
      if (msg.method === 'workspace/configuration') {
        const n = Array.isArray(msg.params && msg.params.items) ? msg.params.items.length : 0;
        reply(msg.id, Array.from({ length: n }, () => ({})));
      } else {
        reply(msg.id, null);
      }
      return;
    }
    if (!msg.method) return;
    if (msg.method === 'textDocument/publishDiagnostics') {
      const uri = String((msg.params && msg.params.uri) || '');
      if (!uri) return;
      const list = Array.isArray(msg.params && msg.params.diagnostics) ? msg.params.diagnostics : [];
      const key = uriKey(uri);
      latestDiagnostics.set(key, list);
      const waiters = diagnosticsWaiters.get(key) || [];
      diagnosticsWaiters.delete(key);
      for (const w of waiters) { clearTimeout(w.timer); w.resolve({ ok: true, diagnostics: list, timedOut: false }); }
      return;
    }
    if (msg.method === 'window/logMessage' || msg.method === 'window/showMessage') {
      try { log('LSP: ' + String((msg.params && msg.params.message) || '')); } catch { /* yoksay */ }
    }
  }

  function feed(chunk) {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const end = buffer.indexOf('\r\n\r\n');
      if (end < 0) {
        if (buffer.length > MAX_HEADER) { try { child.kill(); } catch { /* yoksay */ } failAll(new LspError('bad_frame', 'LSP başlığı çok büyük')); }
        return;
      }
      const header = buffer.subarray(0, end).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        buffer = buffer.subarray(end + 4);
        continue;
      }
      const len = Number(m[1]);
      if (!Number.isFinite(len) || len < 0 || len > MAX_MESSAGE) {
        try { child.kill(); } catch { /* yoksay */ }
        failAll(new LspError('bad_frame', 'LSP gövdesi geçersiz'));
        return;
      }
      const start = end + 4;
      if (buffer.length < start + len) return;
      const body = buffer.subarray(start, start + len).toString('utf8');
      buffer = buffer.subarray(start + len);
      let msg = null;
      try { msg = JSON.parse(body); } catch { continue; }
      handleMessage(msg);
    }
  }

  function start() {
    if (child) return;
    const env = Object.assign({}, process.env, o.env && typeof o.env === 'object' ? o.env : {});
    // .cmd/.bat dosyaları Windows'ta doğrudan çalışmaz. Node'un kendi
    // argüman kaçırma katmanı ile cmd.exe arasında çift kaçış oluşmaması için
    // batch dosyalarını shell üzerinden başlat (yerel/güvenilir yapılandırma).
    const isBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command);
    child = spawn(command, args, {
      cwd: root, env,
      shell: isBatch,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stdout.on('data', feed);
    child.stderr.on('data', (d) => { try { log('LSP stderr: ' + String(d).trim().slice(0, 400)); } catch { /* yoksay */ } });
    child.stdin.on('error', () => { /* kapanışta EPIPE/ERR_STREAM_WRITE_AFTER_END */ });
    child.stdout.on('error', () => { /* yoksay */ });
    exited = new Promise((resolve) => { exitResolve = resolve; });
    child.on('error', (e) => failAll(new LspError('spawn_failed', String((e && e.message) || e))));
    child.on('exit', () => {
      closed = true;
      failAll(new LspError('server_exited', 'LSP sunucusu kapandı'));
      if (exitResolve) exitResolve();
    });
  }

  function request(method, params, ms) {
    if (closed || !child) return Promise.reject(new LspError('server_gone', 'LSP sunucusu kapalı'));
    const id = nextId++;
    const wait = Number(ms) > 0 ? Number(ms) : timeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new LspError('timeout', `LSP isteği zaman aşımı: ${method}`));
      }, wait);
      pending.set(id, { resolve, reject, timer });
      try { sendRaw({ jsonrpc: '2.0', id, method, params: params || {} }); } catch (e) {
        pending.delete(id);
        clearTimeout(timer);
        reject(e);
      }
    });
  }

  function notify(method, params) {
    sendRaw({ jsonrpc: '2.0', method, params: params || {} });
  }

  async function initialize() {
    start();
    const result = await request('initialize', {
      processId: process.pid,
      clientInfo: { name: 'reMona', version: '0.9.22' },
      rootUri: fileUri(root),
      workspaceFolders: [{ uri: fileUri(root), name: path.basename(root) || 'workspace' }],
      capabilities: {
        textDocument: {
          synchronization: { dynamicRegistration: false, didSave: false },
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false },
          publishDiagnostics: {
            relatedInformation: true,
            versionSupport: true,
            codeDescriptionSupport: true,
            dataSupport: true,
            tagSupport: { valueSet: [1, 2] },
          },
        },
        workspace: { workspaceFolders: true, configuration: false },
      },
    }, timeoutMs);
    notify('initialized', {});
    return result;
  }

  function open(file, text, languageId) {
    const uri = fileUri(file);
    notify('textDocument/didOpen', {
      textDocument: { uri, languageId: languageId || languageIdFor(file) || 'plaintext', version: 1, text: String(text == null ? '' : text) },
    });
    return uri;
  }

  // change — tam metin didChange. Bazı sunucular (TS) tanılamayı yalnız
  // değişiklikten sonra yayınlar; ajan dosyayı açtıktan sonra aynı içerikle
  // bir sürüm artışı göndermek güvenli bir tetikleyicidir.
  function change(uri, text, version) {
    notify('textDocument/didChange', {
      textDocument: { uri, version: Number(version) > 1 ? Number(version) : 2 },
      contentChanges: [{ text: String(text == null ? '' : text) }],
    });
  }

  function save(uri, text) {
    notify('textDocument/didSave', { textDocument: { uri }, text: String(text == null ? '' : text) });
  }

  function waitDiagnostics(uri, ms) {
    const key = uriKey(uri);
    if (latestDiagnostics.has(key)) {
      return Promise.resolve({ ok: true, diagnostics: latestDiagnostics.get(key), timedOut: false });
    }
    const wait = Number(ms) > 0 ? Number(ms) : timeoutMs;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const list = diagnosticsWaiters.get(key) || [];
        diagnosticsWaiters.set(key, list.filter((w) => w.resolve !== resolve));
        resolve({ ok: true, diagnostics: latestDiagnostics.get(key) || [], timedOut: true });
      }, wait);
      const list = diagnosticsWaiters.get(key) || [];
      list.push({ resolve, timer, uri: key });
      diagnosticsWaiters.set(key, list);
    });
  }

  async function shutdown() {
    if (!child) return;
    const waitExit = (ms) => Promise.race([
      exited || Promise.resolve(),
      new Promise((r) => setTimeout(r, ms)),
    ]);
    try { await request('shutdown', null, 1500); } catch { /* yoksay */ }
    shuttingDown = true;
    try { notify('exit', {}); } catch { /* yoksay */ }
    try { child.stdin.end(); } catch { /* yoksay */ }
    await waitExit(600);
    if (!closed) { try { child.kill(); } catch { /* yoksay */ } }
    await waitExit(400);
  }

  return {
    initialize, open, change, save, waitDiagnostics, request, notify, shutdown,
    get closed() { return closed; },
    get pid() { return child && child.pid; },
  };
}

module.exports = {
  KINDS,
  DEFAULT_TIMEOUT_MS,
  kindForFile,
  languageIdFor,
  fileUri,
  uriToFile,
  uriKey,
  resolveServer,
  createLspClient,
  LspError,
};
