// reMona — BrowserMCP köprüsü (main process).
//
// Neden: BrowserMCP (https://github.com/BrowserMCP/mcp) ajanların tarayıcıyı
// sürmesi için MCP sunucusu ile WebSocket köprüsü kullanır. Bu modül reMona'nın
// GÖMÜLÜ sekmeli tarayıcısını (renderer'daki RemonaBrowser) o protokole bağlar:
// BrowserMCP sunucusu 127.0.0.1:<port> üzerinde dinlerken köprü ona bir tarayıcı
// uç noktası olarak BAĞLANIR ve gelen browser_* eylemlerini `dispatch` üzerinden
// panelin yürütücüsüne (browserCall) yönlendirir. Yani dış ajan ile gömülü
// tarayıcı arasındaki tek çevirici burasıdır.
//
// TASARIM: her mesaj tipi tabloda bir satırdır — `run(dispatch, payload)`.
// Tek bir yerde tanımlı olması bilinçli: `handleSocketMessage` yalnız çeviriyi
// yapar, eşleme mantığı dağılmaz ve yeni bir eylem tek satır eklemekle girer.
// Her `run` ya `{ok:true, result}` ya `{ok:false, error}` döner; protokole
// yazılacak yanıt tek noktadan (handleSocketMessage) çıkar — böylece bir eylem
// yanıt yazmayı unutamaz.
//
// `ws` modülü yoksa köprü sessizce devre dışı kalır (status → ws_missing);
// ana süreç çökmez, gömülü tarayıcı çalışmaya devam eder.
'use strict';

let WebSocket = null;
try {
  const wsMod = require('ws');
  WebSocket = wsMod.WebSocket || wsMod;
} catch {
  // ws yok: köprü kurulmaz ama uygulama çalışır
}

const DEFAULT_PORT = 9009;
const RECONNECT_INTERVAL_MS = 3000;

function send(ws, requestId, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ type: 'messageResponse', payload: { requestId, ...payload } }));
}

function sendResponse(ws, requestId, result) {
  send(ws, requestId, { result: result === undefined ? null : result });
}

function sendError(ws, requestId, error) {
  send(ws, requestId, { error: String(error || 'Eylem başarısız') });
}

// activeTabOf — sekme listesinden aktif olanı (yoksa ilkini) seçer.
function activeTabOf(res) {
  const tabs = (res && res.tabs) || [];
  return tabs.find((t) => t.active) || tabs[0] || null;
}

// MESSAGES — BrowserMCP eylemleri. Her satır: panelin yürütücüsüne hangi
// parametrelerle gidilir + protokole dönen metin.
const MESSAGES = {
  getUrl: {
    run: async (dispatch) => {
      const t = activeTabOf(await dispatch('tabs', {}));
      return { ok: true, result: (t && t.url) || 'about:blank' };
    },
  },
  getTitle: {
    run: async (dispatch) => {
      const t = activeTabOf(await dispatch('tabs', {}));
      return { ok: true, result: (t && t.title) || '' };
    },
  },
  browser_snapshot: {
    run: async (dispatch) => {
      const r = await dispatch('snapshot', {});
      return { ok: true, result: (r && (r.snapshot || r.yaml)) || '' };
    },
  },
  browser_navigate: {
    run: async (dispatch, p) => {
      const url = String(p.url || '').trim();
      const r = await dispatch('goto', { url });
      if (r && r.ok === false) return { ok: false, error: r.error || 'Adrese gidilemedi' };
      return { ok: true, result: `Navigated to ${url}` };
    },
  },
  browser_go_back: {
    run: async (dispatch) => {
      const r = await dispatch('back', {});
      if (r && r.ok === false) return { ok: false, error: r.error || 'Geri gidilemedi' };
      return { ok: true, result: 'Navigated back' };
    },
  },
  browser_go_forward: {
    run: async (dispatch) => {
      const r = await dispatch('forward', {});
      if (r && r.ok === false) return { ok: false, error: r.error || 'İleri gidilemedi' };
      return { ok: true, result: 'Navigated forward' };
    },
  },
  browser_wait: {
    run: async (dispatch, p) => {
      const sec = Number(p.time) || 1;
      await dispatch('wait', { ms: Math.max(100, Math.round(sec * 1000)) });
      return { ok: true, result: `Waited for ${sec} seconds` };
    },
  },
  browser_press_key: {
    run: async (dispatch, p) => {
      const key = String(p.key || '');
      const r = await dispatch('press', { key });
      if (r && r.ok === false) return { ok: false, error: r.error || 'Tuşa basılamadı' };
      return { ok: true, result: `Pressed key ${key}` };
    },
  },
  browser_click: {
    target: (p) => ({ ref: p.ref, selector: p.selector, element: p.element }),
    run: async (dispatch, p) => {
      const r = await dispatch('click', MESSAGES.browser_click.target(p));
      if (r && r.ok === false) return { ok: false, error: r.error || 'Tıklanamadı' };
      return { ok: true, result: `Clicked "${p.element || p.ref || 'element'}"` };
    },
  },
  browser_hover: {
    run: async (dispatch, p) => {
      const r = await dispatch('hover', { ref: p.ref, selector: p.selector, element: p.element });
      if (r && r.ok === false) return { ok: false, error: r.error || 'Öğeye gelinemedi (hover)' };
      return { ok: true, result: `Hovered over "${p.element || p.ref || 'element'}"` };
    },
  },
  browser_type: {
    run: async (dispatch, p) => {
      const r = await dispatch('type', {
        ref: p.ref,
        selector: p.selector,
        element: p.element,
        text: p.text,
        submit: !!p.submit,
      });
      if (r && r.ok === false) return { ok: false, error: r.error || 'Metin yazılamadı' };
      return { ok: true, result: `Typed "${p.text}" into "${p.element || p.ref || 'element'}"` };
    },
  },
  browser_drag: {
    run: async (dispatch, p) => {
      const r = await dispatch('drag', {
        startRef: p.startRef,
        endRef: p.endRef,
        startElement: p.startElement,
        endElement: p.endElement,
      });
      if (r && r.ok === false) return { ok: false, error: r.error || 'Sürükleme başarısız' };
      return { ok: true, result: `Dragged "${p.startElement || p.startRef}" to "${p.endElement || p.endRef}"` };
    },
  },
  browser_select_option: {
    run: async (dispatch, p) => {
      const values = Array.isArray(p.values) ? p.values : (p.values ? [p.values] : []);
      const r = await dispatch('select_option', {
        ref: p.ref,
        selector: p.selector,
        element: p.element,
        values,
      });
      if (r && r.ok === false) return { ok: false, error: r.error || 'Seçenek seçilemedi' };
      return { ok: true, result: `Selected option in "${p.element || p.ref || 'element'}"` };
    },
  },
  browser_screenshot: {
    run: async (dispatch) => {
      const r = await dispatch('shot', { inline: true });
      let data = (r && r.dataUrl) || '';
      // Protokol saf base64 ister: data URL başlığı kırpılır.
      if (typeof data === 'string' && data.startsWith('data:image/')) {
        const comma = data.indexOf(',');
        if (comma > 0) data = data.slice(comma + 1);
      }
      return { ok: true, result: data };
    },
  },
  browser_get_console_logs: {
    run: async (dispatch) => {
      const r = await dispatch('console', {});
      return { ok: true, result: (r && r.messages) || [] };
    },
  },
};

// handleSocketMessage — tek bir BrowserMCP iletisini yürütür, sonucu döner ve
// (soket verildiyse) yanıtı da yazar. Hata ASLA exception olarak dışarı çıkmaz:
// protokol her isteğe bir messageResponse bekler.
async function handleSocketMessage(dispatch, msg, ws = null) {
  if (!msg || typeof msg !== 'object') return { ok: false, error: 'geçersiz ileti' };
  const { id, type, payload = {} } = msg;
  if (!id || !type) return { ok: false, error: 'id ve type gerekli' };

  const spec = MESSAGES[type];
  if (!spec) {
    const error = `Bilinmeyen BrowserMCP komutu: ${type}`;
    sendError(ws, id, error);
    return { ok: false, error };
  }
  try {
    const out = await spec.run(dispatch, payload || {});
    if (out && out.ok === false) sendError(ws, id, out.error);
    else sendResponse(ws, id, out ? out.result : null);
    return out;
  } catch (err) {
    const error = String((err && err.message) || err);
    sendError(ws, id, error);
    return { ok: false, error };
  }
}

// createBrowserMcpBridge — köprüyü kurar ve yönetir.
//   dispatch(cmd, params) → RemonaBrowser yürütücüsü (Promise)
//   log(line)             → panel/günlüğe bilgi satırı
//   port                  → BrowserMCP sunucu portu (BROWSERMCP_PORT ezer)
//   autoConnect           → start() ile hemen bağlan
// Sunucu henüz ayakta değilse bağlantı reddi sessizce yutulur ve
// RECONNECT_INTERVAL_MS aralığıyla yeniden denenir (kullanıcı sunucuyu sonra
// başlatabilir; köprünün bunu hata olarak bağırması gürültüdür).
function createBrowserMcpBridge({ dispatch, log = () => {}, port = DEFAULT_PORT, autoConnect = true }) {
  if (!WebSocket) {
    return {
      start() {},
      stop() {},
      connect() {},
      get isConnected() { return false; },
      get targetUrl() { return ''; },
      get port() { return 0; },
      status() { return { connected: false, port: 0, url: '', active: false, error: 'ws_missing' }; },
    };
  }

  const targetPort = Number(process.env.BROWSERMCP_PORT) || Number(port) || DEFAULT_PORT;
  const targetUrl = `ws://127.0.0.1:${targetPort}`;
  let ws = null;
  let active = false;
  let connected = false;
  let reconnectTimer = null;

  function scheduleReconnect() {
    if (!active || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (active) connect();
    }, RECONNECT_INTERVAL_MS);
    if (reconnectTimer.unref) reconnectTimer.unref();
  }

  function connect() {
    if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
    try {
      ws = new WebSocket(targetUrl);
    } catch (e) {
      log(`[browsermcp-bridge] bağlantı başlatılamadı: ${String((e && e.message) || e)}`);
      scheduleReconnect();
      return;
    }
    ws.on('open', () => {
      connected = true;
      log(`[browsermcp-bridge] Browser MCP sunucusuna bağlandı (${targetUrl})`);
    });
    ws.on('message', async (data) => {
      try {
        await handleSocketMessage(dispatch, JSON.parse(data.toString('utf8')), ws);
      } catch (e) {
        log(`[browsermcp-bridge] ileti işleme hatası: ${String((e && e.message) || e)}`);
      }
    });
    ws.on('close', () => {
      if (connected) log(`[browsermcp-bridge] bağlantı kesildi (${targetUrl})`);
      connected = false;
      ws = null;
      if (active) scheduleReconnect();
    });
    ws.on('error', () => {
      // Bağlantı reddi = sunucu henüz yok; sessizce yeniden dene.
      connected = false;
      if (active) scheduleReconnect();
    });
  }

  function start() {
    if (active) return;
    active = true;
    if (autoConnect) connect();
  }

  function stop() {
    active = false;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (ws) {
      try { ws.close(); } catch { /* yoksay */ }
      ws = null;
    }
    connected = false;
  }

  return {
    start,
    stop,
    connect,
    get isConnected() { return connected; },
    get targetUrl() { return targetUrl; },
    get port() { return targetPort; },
    status() {
      return { connected, port: targetPort, url: targetUrl, active };
    },
  };
}

module.exports = {
  createBrowserMcpBridge,
  handleSocketMessage,
  sendResponse,
  sendError,
  DEFAULT_PORT,
};
