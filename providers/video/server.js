// reMona — Player panelinin yerel sunucusu.
//
// Neden sunucu: Player bir React uygulaması ve `<webview>` onu `file:` ile de
// yükleyebilirdi; ama tarayıcı paneli `file:` şemasını bilerek yasaklıyor
// (`renderer/browser.js:257`) ve aynı istisnayı video için açmak, protokol
// politikasını iki ayrı yerde tutmak olurdu. `127.0.0.1` zaten serbest.
//
// Neden rastgele port: sabit port, ikinci bir reMona penceresi ya da başka bir
// uygulamayla çakışır. `listen(0)` çakışmayı imkânsız kılar; portu dinledikten
// sonra `server.address()` ile öğreniyoruz.
//
// Neden yalnız `player-dist`: kök dizin olarak `video/` verilseydi
// `node_modules` ve kaynak TSX de servis edilirdi. Sunucunun gördüğü ağaç,
// panelin gerçekten ihtiyaç duyduğu üç dosyayla sınırlı.
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.vtt': 'text/vtt; charset=utf-8',
};

// Panel tek sayfa; bilinmeyen yol index.html'e düşer (ileride derin bağlantı
// gerekirse hazır olsun diye).
const SPA_FALLBACK = 'index.html';

let current = null; // { server, port, root, token }

const VTOKEN_COOKIE = 'remona-vtoken';

// K7a — Host kapısı: geri döngü dışında kalan bir Host başlığı (DNS yeniden
// bağlama ya da LAN'dan zorla girme girişimi) hiç dosyaya ulaşamaz.
function loopbackHost(header) {
  const h = String(header || '').toLowerCase();
  return /^127\.0\.0\.1(:\d+)?$/.test(h) || /^localhost(:\d+)?$/.test(h);
}

function contentType(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

// Yol çözümü: `path.normalize` tek başına yetmez — `%2e%2e%2f` çözülmüş URL'de
// hâlâ `..` olabilir. Kökün kendisiyle karşılaştırma tek güvenilir kapı.
function resolveInside(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const rel = decoded.replace(/^\/+/, '');
  const full = path.resolve(root, rel);
  const normRoot = path.resolve(root);
  if (full !== normRoot && !full.startsWith(normRoot + path.sep)) return null;
  return full;
}

async function isFile(p) {
  try {
    const s = await fsp.stat(p);
    return s.isFile();
  } catch {
    return false;
  }
}

function startPanel(opts) {
  const o = opts || {};
  const root = path.resolve(o.root);
  // Jeton kapanış (closure) henüz yazılmadan epey önce üretilir; handler'ın
  // bildirimden önce çalışması mümkün (listen ile ilk istek arasındaki tolâs).
  const token = crypto.randomBytes(16).toString('base64url');
  // Zaten çalışan bir sunucu varsa aynısı döner: panel açma düğmesine iki kez
  // basmak yeni port ve yeni süreç üretmemeli.
  if (current && current.root === root && current.server.listening) {
    return Promise.resolve({ url: current.url, port: current.port, token: current.token, reused: true });
  }

  if (!fs.existsSync(path.join(root, SPA_FALLBACK))) {
    return Promise.reject(new Error(
      'player-derlemesi yok: ' + path.join(root, SPA_FALLBACK) + ' — `npm --prefix video run player` çalıştırılmalı',
    ));
  }

  const server = http.createServer(async (req, res) => {
    if (!loopbackHost(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('yanlış Host başlığı');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('yalnız GET');
    }

    let u = null;
    try {
      u = new URL(req.url, 'http://127.0.0.1');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end();
    }
    const pathname = u.pathname;

    // K7a — jeton kapısı: üç eşdeğer kanal. (a) `?t=` giriş yüklemesinde,
    // doğrulanınca çereze yazılır; (b) aynı çerez alt kaynak isteklerini taşır;
    // (c) doğrudan istekte `x-remona-token` başlığı. Jeton disk ve günlüğe
    // yazılmaz; pencere başına rastgeledir.
    const qt = String(u.searchParams.get('t') || '');
    const cm = new RegExp('(?:^|;\\s*)' + VTOKEN_COOKIE + '=([^;]+)').exec(String(req.headers.cookie || ''));
    const ht = String(req.headers['x-remona-token'] || '');
    if (!((qt && qt === token) || (cm && cm[1] === token) || (ht && ht === token))) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('yetkisiz');
    }

    let file = resolveInside(root, pathname === '/' ? '/' + SPA_FALLBACK : pathname);
    if (!file) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('yol kök dışında');
    }
    if (!(await isFile(file))) {
      file = path.join(root, SPA_FALLBACK);
      if (!(await isFile(file))) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('bulunamadı');
      }
    }

    let body;
    try {
      body = await fsp.readFile(file);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('okunamadı');
    }

    res.writeHead(200, {
      'Content-Type': contentType(file),
      // Geliştirme sırasında derleme değişir; önbellek panelin eski sürümü
      // göstermesine yol açardı.
      'Cache-Control': 'no-store',
      // Panel yalnız yerel; dışarıya bağlantı ve çerçeveleme kapalı.
      'Content-Security-Policy': [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "frame-ancestors 'self'",
      ].join('; '),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      // Sorgu jetonu doğrulanınca çerez aynı yanıt başlıklarındayazılır
      // (writeHead sonrası setHeader ERR_HTTP_HEADERS_SENT düşürür — kapı
      // yakaladı); webview sonraki isteklerini çerezle taşır.
      ...(qt === token
        ? { 'Set-Cookie': VTOKEN_COOKIE + '=' + token + '; HttpOnly; SameSite=Lax; Path=/' }
        : {}),
    });
    if (req.method === 'HEAD') return res.end();
    res.end(body);
  });

  return new Promise((resolve, reject) => {
    const onError = (e) => {
      reject(new Error('video panel sunucusu açılamadı: ' + String((e && e.message) || e)));
    };
    server.once('error', onError);
    // Yalnız geri döngü arayüzü: LAN'dan erişilemez.
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onError);
      const port = server.address().port;
      const entry = { server, port, root, token, url: `http://127.0.0.1:${port}/?t=${token}` };
      current = entry;
      resolve({ url: entry.url, port, reused: false });
    });
  });
}

function stopPanel() {
  const entry = current;
  current = null;
  if (!entry) return Promise.resolve({ stopped: false });
  return new Promise((resolve) => {
    // `close` beklenmezse süreç kapanışı asılı kalır; ama açık keep-alive
    // bağlantıları yüzünden sonsuza kadar da beklemeyiz.
    const timer = setTimeout(() => resolve({ stopped: true, forced: true }), 1500);
    try {
      entry.server.close(() => { clearTimeout(timer); resolve({ stopped: true, forced: false }); });
      if (typeof entry.server.closeAllConnections === 'function') entry.server.closeAllConnections();
    } catch {
      clearTimeout(timer);
      resolve({ stopped: true, forced: true });
    }
  });
}

function panelStatus() {
  if (!current || !current.server.listening) return { running: false };
  return { running: true, url: current.url, port: current.port, root: current.root };
}

module.exports = { startPanel, stopPanel, panelStatus, resolveInside };
