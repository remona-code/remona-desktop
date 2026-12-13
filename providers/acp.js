// reMona — ACP (Agent Client Protocol) istemcisi ve çerçeveleme (ANA SÜREÇ).
//
// NEDEN: reMona yalnız kendi arayüzünden sürülebiliyordu. Editörler (Zed,
// Neovim eklentileri) ajanı ACP ile çağırıyor; ayrıca başsız (headless) bir
// CLI thread'i CI/terminal için gerekiyor. Bu modül protokolün İSTEMCİ
// tarafını kurar: çerçeveleme, JSON-RPC eşleştirme, oturum akışı ve olay
// normalizasyonu.
//
// SÖZLEŞME:
//   · İki çerçeveleme desteklenir:
//       ndjson — satır başına bir JSON nesnesi (ACP varsayılanı)
//       lsp    — `Content-Length: N\r\n\r\n<body>` (LSP uyumluluğu)
//   · Kısmi çerçeve tamponlanır: mesaj parçalar arasında bölünebilir.
//   · BOZUK çerçeve oturumu düşürmez: `errors` içinde bildirilir.
//   · Tavan: tek çerçeve `maxBytes`'ı aşarsa REDDEDİLİR (bellek savunması).
//   · İstek kimlikleri ARTAN tamsayıdır; yanıt eşleştirmesi kimlikledir.
//   · Süre tavanı: yanıtsız istek `timeoutMs` sonunda REDDEDİLİR (asılı kalma yok).
//   · Sunucudan gelen İSTEKLER (fs/terminal) sağlayıcıya devredilir; sağlayıcı
//     yoksa JSON-RPC "method not found" döner (sessiz yutma yok).
//
// Yan etki: yalnız verilen `write` işlevini çağırır (gerçek stdio çağıranın işi).

'use strict';

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120000;

// ── çerçeveleme ─────────────────────────────────────────────────────────────

// encodeFrame — nesneyi çerçeveye çevirir.
function encodeFrame(obj, framing) {
  const body = JSON.stringify(obj);
  if (framing === 'lsp') {
    return `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`;
  }
  return `${body}\n`;
}

// createDecoder — akış çözücü.
//
// push(chunk) → { messages, errors }. Kısmi veri içeride tamponlanır.
function createDecoder(opts = {}) {
  const framing = opts.framing === 'lsp' ? 'lsp' : 'ndjson';
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : DEFAULT_MAX_BYTES;
  let buf = '';

  function parseNdjson() {
    const messages = [];
    const errors = [];
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      if (Buffer.byteLength(line, 'utf8') > maxBytes) {
        errors.push({ reason: 'çerçeve tavanı aşıldı', bytes: Buffer.byteLength(line, 'utf8') });
        continue;
      }
      try {
        messages.push(JSON.parse(line));
      } catch (e) {
        errors.push({ reason: `bozuk JSON: ${(e && e.message) || e}`, sample: line.slice(0, 120) });
      }
    }
    // Tavan: satır sonu gelmeden tampon şişerse boşalt.
    if (Buffer.byteLength(buf, 'utf8') > maxBytes) {
      errors.push({ reason: 'tampon tavanı aşıldı (satır sonu yok)', bytes: Buffer.byteLength(buf, 'utf8') });
      buf = '';
    }
    return { messages, errors };
  }

  function parseLsp() {
    const messages = [];
    const errors = [];
    for (;;) {
      const sep = buf.indexOf('\r\n\r\n');
      if (sep === -1) {
        if (Buffer.byteLength(buf, 'utf8') > maxBytes) {
          errors.push({ reason: 'başlık tavanı aşıldı', bytes: Buffer.byteLength(buf, 'utf8') });
          buf = '';
        }
        break;
      }
      const header = buf.slice(0, sep);
      const m = /content-length:\s*(\d+)/i.exec(header);
      if (!m) {
        errors.push({ reason: 'Content-Length başlığı yok', header: header.slice(0, 120) });
        buf = buf.slice(sep + 4);
        continue;
      }
      const len = Number(m[1]);
      if (!Number.isFinite(len) || len < 0) {
        errors.push({ reason: 'geçersiz Content-Length', value: m[1] });
        buf = buf.slice(sep + 4);
        continue;
      }
      if (len > maxBytes) {
        errors.push({ reason: 'çerçeve tavanı aşıldı', bytes: len });
        buf = buf.slice(sep + 4);
        continue;
      }
      // Gövde karakter değil BAYT uzunluğunda: UTF-8 için bayt say.
      const rest = buf.slice(sep + 4);
      const restBytes = Buffer.from(rest, 'utf8');
      if (restBytes.length < len) break; // gövde henüz tamam değil
      const bodyBuf = restBytes.subarray(0, len);
      const body = bodyBuf.toString('utf8');
      // Tüketilen karakter sayısını bul (bayt → karakter).
      let consumed = 0;
      let bytes = 0;
      for (const ch of rest) {
        if (bytes >= len) break;
        bytes += Buffer.byteLength(ch, 'utf8');
        consumed += ch.length;
      }
      buf = rest.slice(consumed);
      try {
        messages.push(JSON.parse(body));
      } catch (e) {
        errors.push({ reason: `bozuk JSON: ${(e && e.message) || e}`, sample: body.slice(0, 120) });
      }
    }
    return { messages, errors };
  }

  return {
    framing,
    push(chunk) {
      buf += typeof chunk === 'string' ? chunk : String(chunk);
      return framing === 'lsp' ? parseLsp() : parseNdjson();
    },
    get pending() { return buf.length; },
    reset() { buf = ''; },
  };
}

// ── JSON-RPC istemcisi ──────────────────────────────────────────────────────

// createClient — ACP istemcisi.
//
// opts: { write(str), framing, timeoutMs, handlers, maxBytes }
//   handlers — sunucudan gelen istekler için { 'fs/read_text_file': fn, ... }
function createClient(opts = {}) {
  const write = typeof opts.write === 'function' ? opts.write : () => {};
  const framing = opts.framing === 'lsp' ? 'lsp' : 'ndjson';
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const handlers = opts.handlers || {};
  const decoder = createDecoder({ framing, maxBytes: opts.maxBytes });

  let nextId = 1;
  const pending = new Map(); // id → { resolve, reject, timer, method }
  const events = [];         // denetim/teşhis için son olaylar
  const errors = [];
  let disposed = false;

  function record(kind, payload) {
    events.push({ kind, payload, at: Date.now() });
    if (events.length > 500) events.shift();
  }

  function send(obj) {
    if (disposed) return false;
    try {
      write(encodeFrame(obj, framing));
      return true;
    } catch (e) {
      errors.push({ reason: `yazma hatası: ${(e && e.message) || e}` });
      return false;
    }
  }

  function request(method, params) {
    if (disposed) return Promise.reject(new Error('istemci kapandı'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        const err = new Error(`istek zaman aşımı: ${method} (${timeoutMs} ms)`);
        err.code = 'TIMEOUT';
        errors.push({ reason: err.message });
        reject(err);
      }, timeoutMs);
      // NOT: sayaç `unref` EDİLMEZ. Unref edilirse süreç boştayken sayaç hiç
      // tetiklenmez ve istek sonsuza kadar asılı kalır (sessiz kilit).
      pending.set(id, { resolve, reject, timer, method });
      if (!send({ jsonrpc: '2.0', id, method, params: params || {} })) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error(`istek gönderilemedi: ${method}`));
      }
    });
  }

  function notify(method, params) {
    return send({ jsonrpc: '2.0', method, params: params || {} });
  }

  // handleMessage — tek bir JSON-RPC iletisini yönlendirir.
  function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') {
      errors.push({ reason: 'ileti nesne değil' });
      return null;
    }
    record('in', msg);

    // Yanıt (id + result/error)
    if (msg.id != null && (Object.prototype.hasOwnProperty.call(msg, 'result') || Object.prototype.hasOwnProperty.call(msg, 'error'))) {
      const p = pending.get(msg.id);
      if (!p) {
        errors.push({ reason: `eşleşmeyen yanıt kimliği: ${msg.id}` });
        return null;
      }
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) {
        const err = new Error(String((msg.error && msg.error.message) || 'ACP hatası'));
        err.code = msg.error && msg.error.code;
        err.data = msg.error && msg.error.data;
        p.reject(err);
      } else {
        p.resolve(msg.result);
      }
      return { kind: 'response', id: msg.id, method: p.method };
    }

    // Sunucudan bildirim
    if (msg.method && msg.id == null) {
      return { kind: 'notification', method: msg.method, params: msg.params || {} };
    }

    // Sunucudan İSTEK (id + method) → yerel işleyici
    if (msg.method && msg.id != null) {
      const fn = handlers[msg.method];
      if (typeof fn !== 'function') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `yöntem yok: ${msg.method}` } });
        errors.push({ reason: `işleyici yok: ${msg.method}` });
        return { kind: 'request-unhandled', method: msg.method };
      }
      let out;
      try {
        out = fn(msg.params || {});
      } catch (e) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String((e && e.message) || e) } });
        return { kind: 'request-error', method: msg.method };
      }
      if (out && typeof out.then === 'function') {
        out.then(
          (v) => send({ jsonrpc: '2.0', id: msg.id, result: v == null ? {} : v }),
          (e) => send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String((e && e.message) || e) } }),
        );
      } else {
        send({ jsonrpc: '2.0', id: msg.id, result: out == null ? {} : out });
      }
      return { kind: 'request', method: msg.method };
    }

    errors.push({ reason: 'tanınmayan ileti' });
    return null;
  }

  // handleChunk — gelen baytları çözer ve yönlendirir.
  function handleChunk(chunk) {
    const { messages, errors: parseErrors } = decoder.push(chunk);
    for (const e of parseErrors) errors.push(e);
    const out = [];
    for (const m of messages) {
      const r = handleMessage(m);
      if (r) out.push(r);
    }
    return { handled: out, errors: parseErrors };
  }

  function dispose(reason) {
    if (disposed) return;
    disposed = true;
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      const err = new Error(`istemci kapandı: ${p.method}${reason ? ` (${reason})` : ''}`);
      err.code = 'DISPOSED';
      p.reject(err);
      pending.delete(id);
    }
  }

  return {
    framing,
    encoder: (o) => encodeFrame(o, framing),
    write: send,
    request,
    notify,
    handleChunk,
    handleMessage,
    dispose,
    get disposed() { return disposed; },
    get pendingCount() { return pending.size; },
    get nextId() { return nextId; },
    events,
    errors,
  };
}

// ── ACP oturumu ─────────────────────────────────────────────────────────────

// ACP_METHODS — protokol yöntem adları tek yerde.
const ACP_METHODS = {
  initialize: 'initialize',
  sessionNew: 'session/new',
  sessionPrompt: 'session/prompt',
  sessionCancel: 'session/cancel',
  sessionUpdate: 'session/update',
  fsRead: 'fs/read_text_file',
  fsWrite: 'fs/write_text_file',
  terminalCreate: 'terminal/create',
  terminalOutput: 'terminal/output',
  terminalRelease: 'terminal/release',
};

// createSession — istemci üzerinde ACP oturumu açar.
//
// Döner: { id, client, prompt(text), cancel(), updates }
function createSession(client, opts = {}) {
  const cwd = String(opts.cwd || process.cwd());
  const updates = [];

  async function open() {
    const init = await client.request(ACP_METHODS.initialize, {
      protocolVersion: opts.protocolVersion || 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: true },
    });
    const session = await client.request(ACP_METHODS.sessionNew, {
      cwd,
      mcpServers: Array.isArray(opts.mcpServers) ? opts.mcpServers : [],
    });
    return { init, session };
  }

  function prompt(text) {
    return client.request(ACP_METHODS.sessionPrompt, {
      sessionId: sessionId,
      prompt: [{ type: 'text', text: String(text == null ? '' : text) }],
    });
  }

  function cancel() {
    return client.notify(ACP_METHODS.sessionCancel, { sessionId: sessionId });
  }

  let sessionId = '';
  return {
    client,
    updates,
    async start() {
      const r = await open();
      sessionId = String((r.session && (r.session.sessionId || r.session.id)) || '');
      return { sessionId, init: r.init, session: r.session };
    },
    get id() { return sessionId; },
    prompt,
    cancel,
  };
}

// normalizeUpdate — ACP `session/update` bildirimini reMona olayına çevirir.
//
// Döner: { type, text?, id?, status?, raw } veya null (tanınmayan).
function normalizeUpdate(params) {
  const p = params || {};
  const u = p.update || p;
  const kind = String(u.sessionUpdate || u.type || p.type || '');
  switch (kind) {
    case 'agent_message_chunk':
    case 'agent_message':
      return { type: 'text', text: String((u.content && (u.content.text || u.content)) || ''), raw: u };
    case 'agent_thought_chunk':
    case 'agent_thought':
      return { type: 'thought', text: String((u.content && (u.content.text || u.content)) || ''), raw: u };
    case 'tool_call':
      return {
        type: 'tool',
        id: u.toolCallId || u.id || '',
        title: u.title || u.kind || 'araç',
        status: u.status || 'running',
        raw: u,
      };
    case 'tool_call_update':
      return {
        type: 'tool-update',
        id: u.toolCallId || u.id || '',
        status: u.status || '',
        raw: u,
      };
    case 'plan':
      return { type: 'plan', entries: Array.isArray(u.entries) ? u.entries : [], raw: u };
    case 'stop':
    case 'done':
      return { type: 'done', reason: u.reason || '', raw: u };
    default:
      return null;
  }
}

// ── CLI thread (başsız koşum) ───────────────────────────────────────────────

// createCliThread — terminal/CI için başsız thread.
//
// runner(task, emit) → Promise<{ ok, summary? }>
// emit(event) — 'text' | 'tool' | 'thought' | 'error' | 'done'
//
// Döner: { run(task), cancel(), events }
function createCliThread(opts = {}) {
  const write = typeof opts.write === 'function' ? opts.write : (s) => process.stdout.write(s);
  const json = opts.json === true;
  const runner = opts.runner;
  const events = [];
  let cancelled = false;
  let running = false;

  function emit(ev) {
    const e = ev && typeof ev === 'object' ? ev : { type: 'text', text: String(ev == null ? '' : ev) };
    events.push({ ...e, at: Date.now() });
    if (json) {
      write(`${JSON.stringify({ ...e, at: Date.now() })}\n`);
      return;
    }
    switch (e.type) {
      case 'text': write(String(e.text || '')); break;
      case 'thought': write(`… ${String(e.text || '').trim()}\n`); break;
      case 'tool': write(`[araç] ${e.title || e.id || ''}${e.status ? ` (${e.status})` : ''}\n`); break;
      case 'tool-update': write(`[araç] ${e.id || ''} → ${e.status || ''}\n`); break;
      case 'plan': write(`[plan] ${(e.entries || []).length} adım\n`); break;
      case 'error': write(`HATA: ${e.text || ''}\n`); break;
      case 'done': write(`\n[bitti] ${e.reason || 'tamam'}\n`); break;
      default: break;
    }
  }

  async function run(task) {
    if (running) return { ok: false, code: 2, error: 'thread zaten çalışıyor' };
    if (typeof runner !== 'function') return { ok: false, code: 2, error: 'runner yok' };
    running = true;
    cancelled = false;
    const started = Date.now();
    try {
      const r = await runner(String(task == null ? '' : task), (ev) => {
        if (cancelled && ev && ev.type !== 'done') return;
        emit(ev);
      });
      const ok = !!(r && r.ok !== false);
      const code = ok ? 0 : (Number.isFinite(r && r.code) ? r.code : 1);
      emit({ type: 'done', reason: cancelled ? 'iptal' : (r && r.summary) || (ok ? 'tamam' : 'başarısız') });
      return { ok, code, summary: (r && r.summary) || '', ms: Date.now() - started, cancelled, events };
    } catch (e) {
      const msg = String((e && e.message) || e);
      emit({ type: 'error', text: msg });
      emit({ type: 'done', reason: 'hata' });
      return { ok: false, code: 1, error: msg, ms: Date.now() - started, cancelled, events };
    } finally {
      running = false;
    }
  }

  function cancel() {
    cancelled = true;
    return true;
  }

  return { run, cancel, events, get running() { return running; }, get cancelled() { return cancelled; } };
}

module.exports = {
  DEFAULT_MAX_BYTES,
  DEFAULT_TIMEOUT_MS,
  ACP_METHODS,
  encodeFrame,
  createDecoder,
  createClient,
  createSession,
  normalizeUpdate,
  createCliThread,
};
