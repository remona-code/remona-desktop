// reMona — gömülü tarayıcı için yerel kontrol API'si (main process).
//
// Neden: coder ajanının araçları köprüde (Go) çalışır; oradan Electron'daki
// tarayıcıya erişim yoktur. Bu yüzden uygulama, 127.0.0.1'e bağlı küçük bir
// HTTP kontrol ucu açar; ajan bunu kendi `bash` aracıyla, tools/browser-cli.mjs
// üzerinden sürer. Böylece köprü tarafında hiçbir değişiklik gerekmez.
//
// Güvenlik: yalnız loopback'e bağlanır, her açılışta rastgele token üretilir,
// token userData altındaki browser-control.json'da tutulur (ajan sistem
// istemine ASLA yazılmaz — görev metni z.ai'ye yansıtılıyor).
//
// Akış:  HTTP isteği → dispatch(cmd, params) → renderer'daki <webview> →
//        sonuç JSON olarak geri döner.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const MAX_BODY = 1024 * 1024; // 1 MB — eval/type gövdeleri için fazlasıyla yeter
const CMD_TIMEOUT_MS = 30000;

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { req.destroy(); resolve(null); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) return resolve({});
      try { resolve(JSON.parse(text)); } catch { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

// createBrowserControl — sunucuyu kurar ve { info, close } döndürür.
//   dispatch(cmd, params) → renderer'da çalıştırılır (Promise)
//   log(line)             → panele/günlüğe bilgi satırı
function createBrowserControl({ dir, dispatch, log = () => {} }) {
  const token = crypto.randomBytes(24).toString('hex');
  let server = null;
  let port = 0;

  const send = (res, status, obj) => {
    const body = JSON.stringify(obj, null, 2);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  };

  const HELP = {
    ok: true,
    usage: 'curl -H "Authorization: Bearer <token>" http://127.0.0.1:<port>/<cmd>',
    tabs: 'sekmeler arka planda yaşar; `tab` parametresi kimlik (t2) ya da 1 tabanlı sıra (2) alır; boşsa aktif sekme',
    chat: 'her sohbetin kendi tarayıcı sandbox\'ı vardır (ayrı sekmeler + ayrı kalıcı profil); `chat` parametresi hedef sohbeti seçer, boşsa görünen sohbet kullanılır',
    commands: {
      'GET /': 'bu yardım',
      'GET /state': 'sayfa + etkileşimli öğeler (ref: e1, e2 …) — ?tab= ile hedef sekme',
      'GET /text': 'sayfanın görünür metni (?tab=)',
      'GET /console': 'sekmenin son konsol iletileri (?tab=)',
      'GET /selection': 'son öğe seçiminin METAVERİSİ (seçici, rol, erişilebilir ad, görünüm, adımlar) — görüntü ve alan değeri dönmez',
      'GET /tabs': 'sekme listesi (id, sıra, adres, başlık, aktif, yükleniyor)',
      'POST /shot {tab, name}': 'ekran görüntüsü al (dosya yolu döner; sekme öne alınır)',
      'POST /goto {url, tab, newTab, timeoutMs}': 'adrese git (newTab: yeni sekmede)',
      'POST /back {tab}': 'geri',
      'POST /forward {tab}': 'ileri',
      'POST /reload {tab}': 'yenile',
      'POST /stop {tab}': 'yüklemeyi durdur',
      'POST /click {ref|selector|x,y, tab}': 'öğeye tıkla',
      'POST /type {ref|selector, text, submit, clear, tab}': 'yaz',
      'POST /press {key, tab}': 'klavye tuşu (Enter, Tab, Escape, Control+A …)',
      'POST /scroll {dy|ref, tab}': 'kaydır',
      'POST /eval {js, tab}': 'sayfada JS çalıştır (JSON sonuç)',
      'POST /wait {ms}': 'bekle (100–10000)',
      'POST /waitfor {selector, timeoutMs, tab}': 'öğe görünene kadar bekle',
      'POST /tab_open {url, active, timeoutMs}': 'yeni sekme aç',
      'POST /tab_select {tab}': 'sekmeyi öne al',
      'POST /tab_close {tab}': 'sekmeyi kapat',
      'POST /device {device|on, width, height, ua, reload}': 'görünüm ölçüsü: desktop, wide1280/1440/1920, tall800, custom, tablet820, ipad, iphone12, iphone-se, pixel5, galaxy-s20 — ya da serbest ölçü "1440x900"',
      'POST /panel {open}': 'paneli aç/kapat (açarken pencere öne gelir)',
    },
  };

  const ROUTES = {
    'GET /': () => HELP,
    'GET /state': (p, cmd) => dispatch(cmd, p),
    'GET /text': (p, cmd) => dispatch(cmd, p),
    'GET /console': (p, cmd) => dispatch(cmd, p),
    // D14: seçim METAVERİSİ. Yönlendirme aynıdır; renderer `exec('selection')`
    // yalnız beyaz listeli alanları döndürür (görüntü/değer YOK).
    'GET /selection': (p, cmd) => dispatch(cmd, p),
    'GET /tabs': (p, cmd) => dispatch(cmd, p),
    'GET /shot': (p, cmd) => dispatch(cmd, p),
    'POST /shot': (p, cmd) => dispatch(cmd, p),
    'POST /goto': (p, cmd) => dispatch(cmd, p),
    'POST /back': (p, cmd) => dispatch(cmd, p),
    'POST /forward': (p, cmd) => dispatch(cmd, p),
    'POST /reload': (p, cmd) => dispatch(cmd, p),
    'POST /stop': (p, cmd) => dispatch(cmd, p),
    'POST /click': (p, cmd) => dispatch(cmd, p),
    'POST /type': (p, cmd) => dispatch(cmd, p),
    'POST /press': (p, cmd) => dispatch(cmd, p),
    'POST /scroll': (p, cmd) => dispatch(cmd, p),
    'POST /eval': (p, cmd) => dispatch(cmd, p),
    'POST /wait': (p, cmd) => dispatch(cmd, p),
    'POST /waitfor': (p, cmd) => dispatch(cmd, p),
    'POST /tab_open': (p, cmd) => dispatch(cmd, p),
    'POST /tab_select': (p, cmd) => dispatch(cmd, p),
    'POST /tab_close': (p, cmd) => dispatch(cmd, p),
    'GET /snapshot': (p, cmd) => dispatch(cmd, p),
    'POST /snapshot': (p, cmd) => dispatch(cmd, p),
    'POST /hover': (p, cmd) => dispatch(cmd, p),
    'POST /drag': (p, cmd) => dispatch(cmd, p),
    'POST /select_option': (p, cmd) => dispatch(cmd, p),
    'POST /device': (p, cmd) => dispatch(cmd, p),
    'POST /panel': (p, cmd) => dispatch(cmd, p),
  };

  async function handle(req, res) {
    const u = new URL(req.url, 'http://127.0.0.1');
    const key = req.method + ' ' + u.pathname.replace(/\/+$/, '') || '/';
    const route = ROUTES[key] || ROUTES[req.method + ' ' + u.pathname];

    // Auth: Authorization başlığı ya da ?token= (kısa curl'ler için).
    const auth = String(req.headers.authorization || '');
    const bearer = /^Bearer\s+(.+)$/i.exec(auth);
    const given = bearer ? bearer[1] : String(u.searchParams.get('token') || '');
    if (!safeEqual(given, token)) {
      return send(res, 401, { ok: false, error: 'yetkisiz — token geçersiz' });
    }
    if (!route) {
      return send(res, 404, { ok: false, error: 'bilinmeyen uç: ' + key, help: HELP.commands });
    }

    const params = req.method === 'POST' ? await readBody(req) : {};
    if (params === null) return send(res, 400, { ok: false, error: 'geçersiz JSON gövde' });
    // GET uçlarında hedef/parametreler sorgudan gelir (örn. ?tab=t2).
    if (req.method === 'GET') {
      for (const [k, v] of u.searchParams) params[k] = v;
    }

    try {
      const out = await route(params, key.replace(/^(GET|POST) \//, ''));
      const status = out && out.ok === false ? 400 : 200;
      send(res, status, out || { ok: true });
    } catch (e) {
      const msg = String((e && e.message) || e);
      log('[browser-ctl] ' + key + ' hata: ' + msg);
      send(res, 500, { ok: false, error: msg });
    }
  }

  function start() {
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        handle(req, res).catch((e) => send(res, 500, { ok: false, error: String((e && e.message) || e) }));
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        port = server.address().port;
        const info = {
          url: `http://127.0.0.1:${port}`,
          token,
          pid: process.pid,
          startedAt: Date.now(),
        };
        try {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, 'browser-control.json'), JSON.stringify(info, null, 2), 'utf8');
        } catch (e) {
          log('[browser-ctl] yapılandırma yazılamadı: ' + String((e && e.message) || e));
        }
        log(`[browser-ctl] kontrol ucu hazır: ${info.url} (token dosyası: ${path.join(dir, 'browser-control.json')})`);
        resolve({ url: info.url, port, token });
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      if (!server) return resolve();
      try { server.close(() => resolve()); } catch { resolve(); }
      server = null;
    });
  }

  return { start, close, get port() { return port; }, get token() { return token; }, CMD_TIMEOUT_MS };
}

module.exports = { createBrowserControl, CMD_TIMEOUT_MS };
