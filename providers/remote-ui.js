// Uzaktan denetim — LAN'da GERÇEK masaüstü arayüzünü servis eder.
//
// Neden bu modül var: web'deki görünümün masaüstüyle "birebir" olması, ikinci
// bir arayüz yazmakla değil AYNI arayüzü servis etmekle olur. Buradan
// `renderer/index.html`, `renderer/styles.css` ve modüller tarayıcıya olduğu
// gibi gider; HTML/CSS/DOM üretimi iki yerde tutulmaz. Tarayıcıda olmayan tek
// şey Electron preload'udur — onun yerini `/__bridge.js` doldurur ve yüzeyi
// preload ile AYNI tablodan (shared/remona-api.js) üretir, yani web istemcisi
// masaüstünün bir eksiği olamaz.
//
// Tasarım sınırları (bilinçli):
//   • Statik beyaz liste index.html'in KENDİ referanslarından türetilir:
//     sabit liste tutulsaydı sayfaya eklenen her yeni modül uzak görünümde
//     sessizce eksik kalırdı; sayfadan türetmek hem kendini bakımlı tutar hem
//     yol kaçışını imkânsız kılar (yalnız sayfanın istediği dosyalar eşleşir).
//   • Köprü yalnız JETONLU oturumda konuşur (jeton kapısı remote.js'te, LAN
//     eş adresi kapısıyla birlikte). Bu modül kapı bilmez; saf Node'dur
//     (fs + path) ve Electron bilmez — tools/remote-check.mjs doğrudan sürer.
'use strict';

const fs = require('fs');
const path = require('path');
const { methods, events } = require('../shared/remona-api');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'renderer');
const BRIDGE_PATH = '/__bridge.js';
const CSS_PATH = '/__remote.css';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};
const TEXT_EXT = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.webmanifest', '.txt']);

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

// ── statik beyaz liste ──────────────────────────────────────────────────────
// URL yolu (tarayıcının isteyeceği biçim) → diskteki mutlak yol.
function buildAssets() {
  const html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  const map = new Map();
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const ref = m[1];
    if (/^(https?:|data:|mailto:|#)/.test(ref)) continue;
    const clean = ref.split('#')[0].split('?')[0];
    // Tarayıcı sayfayı `/` altında açar: göreli yol köküze göre çözülür.
    // (`../providers/quota.js` → `/providers/quota.js`)
    const urlPath = path.posix.normalize('/' + clean);
    const abs = path.resolve(RENDERER, clean.replace(/^\//, ''));
    // Kaçış kapısı: yalnız renderer/ ya da uygulama kökü altındaki dosyalar.
    if (abs !== RENDERER && !abs.startsWith(RENDERER + path.sep) && !abs.startsWith(ROOT + path.sep)) continue;
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    map.set(urlPath, abs);
  }
  return map;
}

let assetsCache = null;
function assets() {
  if (!assetsCache) assetsCache = buildAssets();
  return assetsCache;
}

// asset — beyaz listedeki bir yolun içeriği; eşleşme yoksa null (404).
function asset(urlPath) {
  const abs = assets().get(String(urlPath || ''));
  if (!abs) return null;
  const ext = path.extname(abs).toLowerCase();
  const body = TEXT_EXT.has(ext) ? fs.readFileSync(abs, 'utf8') : fs.readFileSync(abs);
  return { type: mimeFor(abs), body };
}

// ── tarayıcı köprüsü (/__bridge.js) ─────────────────────────────────────────
//
// preload.js'in tarayıcıdaki karşılığı. Aynı tablodan üretilir; taşıyıcı farkı
// yalnız şu: ipcRenderer.invoke → POST /__ipc, ipcRenderer.on → SSE /__events.
// `methods`/`events` tarayıcıya JSON olarak gömülür (fonksiyon taşımazlar).
function bridgeJs() {
  const table = {
    token: '__TOKEN__',
    // `localOnly` yöntemler BİLEREK gömülmez: pano okuma (clipboardReadText)
    // masaüstü penceresine özeldir; LAN'daki bir istemci masaüstünün panosunu
    // okuyabilmemeli. Geri kalan yüzey iki taşıyıcıda birebir aynıdır.
    methods: Object.fromEntries(Object.entries(methods)
      .filter(([, s]) => !s.localOnly)
      .map(([n, s]) => [n, [s.mode, s.channel, s.pack || '']])),
    events: Object.fromEntries(Object.entries(events).map(([n, s]) => [n, [s.channel, s.cast || '']])),
  };
  return `// reMona — uzaktan denetim köprüsü (tarayıcıda window.remona).
// Bu dosya providers/remote-ui.js tarafından ÜRETİLİR; elle düzenlenmez.
// Yüzey shared/remona-api.js'ten gelir: masaüstü preload'u ile aynı yöntemler.
(function () {
  'use strict';
  var T = ${JSON.stringify(table)};
  var token = '';
  try {
    var hm = /(?:^|[#&])t=([^&]+)/.exec(String(location.hash || ''));
    if (hm) token = decodeURIComponent(hm[1]);
  } catch (e) { /* yoksay */ }
  try {
    if (token && location.hash && history && typeof history.replaceState === 'function') {
      history.replaceState(null, '', location.pathname + (location.search || ''));
    }
  } catch (e) { /* yoksay */ }

  var profile = '';
  try { profile = new URLSearchParams(location.search).get('profile') || ''; } catch (e) { /* yoksay */ }
  var authReady = token ? fetch('/__auth', {
    method: 'POST',
    headers: profile ? { 'X-Remote-Token': token, 'X-Remote-Profile': profile } : { 'X-Remote-Token': token },
    credentials: 'same-origin',
    cache: 'no-store',
  }).then(function (r) {
    return r.json().catch(function () { return {}; });
  }).then(function (j) {
    // QR jetonu cihaz jetonuna döner; sonraki çağrılar bunu taşır.
    if (j && j.deviceToken) token = j.deviceToken;
    // Okuma profili tam masaüstü köprüsünü almaz: kompakt okuma sayfası.
    if (j && j.profile === 'read') location.replace('/phone#t=' + encodeURIComponent(token));
  }).catch(function () { /* çerez yoksa X-Remote-Token başlığı yedek kalır */ }) : Promise.resolve();

  function ipcHeaders() {
    var h = { 'Content-Type': 'application/json' };
    if (token) h['X-Remote-Token'] = token;
    return h;
  }

  function fail(error) { return Promise.reject(new Error(String(error || 'uzak çağrı başarısız'))); }

  // invoke yolu: istek/yanıt (preload ipcRenderer.invoke karşılığı).
  function invoke(channel, args) {
    return authReady.then(function () {
      return fetch('/__ipc', {
        method: 'POST',
        headers: ipcHeaders(),
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ channel: channel, args: args }),
      });
    }).then(function (res) {
      return res.json().catch(function () { return { ok: false, error: 'HTTP ' + res.status }; });
    }).then(function (r) {
      if (!r || r.ok !== true) return fail(r && r.error);
      return r.value;
    });
  }

  // send yolu: tek yön. Sıra KORUNUR (zincir): durum yayını gibi art arda gelen
  // çağrılar ters sırayla düşerse eski durum yeni durumun üstüne yazılırdı.
  var chain = Promise.resolve();
  function send(channel, args) {
    chain = chain.then(function () {
      return authReady.then(function () {
        return fetch('/__ipc', {
          method: 'POST',
          headers: ipcHeaders(),
          credentials: 'same-origin',
          cache: 'no-store',
          body: JSON.stringify({ channel: channel, args: args, oneway: true }),
        });
      }).catch(function () { /* tek yön: hata yutulur (ipcRenderer.send gibi) */ });
    });
    return chain;
  }

  // DIKKAT: buraya arguments NESNESİ gelir (dizi değil). Eskiden yalnız
  // Array.isArray kabul ediliyordu ve TÜM argümanlar sessizce düşüyordu:
  // store:save boş belgeyle gidiyor, hiçbir şey yazılmıyordu. Dizi benzeri
  // her değer diziye çevrilir.
  function packArgs(pack, args) {
    var a = (args && typeof args.length === 'number') ? Array.prototype.slice.call(args) : [];
    if (pack === 'pair') return [{ id: a[0], res: a[1] }];
    if (pack === 'cmd') return [String(a[0] || ''), a[1] || {}];
    if (pack === 'bool') return [a[0] === true];
    return a;
  }

  var surface = {};

  Object.keys(T.methods).forEach(function (name) {
    var spec = T.methods[name];
    var mode = spec[0];
    var channel = spec[1];
    var pack = spec[2];
    surface[name] = mode === 'send'
      ? function () { return send(channel, packArgs(pack, arguments)); }
      : function () { return invoke(channel, packArgs(pack, arguments)); };
  });

  // ── olaylar: tek SSE bağlantısı, kanal başına abone listesi ──
  var subs = {};      // kanal → [callback]
  var pending = [];   // bağlantı açılmadan gelen olaylar
  Object.keys(T.events).forEach(function (name) {
    var channel = T.events[name][0];
    var cast = T.events[name][1];
    surface[name] = function (cb) {
      if (typeof cb !== 'function') return;
      (subs[channel] = subs[channel] || []).push(cast === 'string' ? function (p) { cb(String(p)); } : cb);
    };
  });

  function deliver(channel, payload) {
    var list = subs[channel];
    if (!list || !list.length) { if (pending.length < 200) pending.push([channel, payload]); return; }
    for (var i = 0; i < list.length; i++) {
      try { list[i](payload); } catch (e) { /* abone hatası akışı bozmasın */ }
    }
  }

  function connect() {
    var es;
    try { es = new EventSource('/__events'); } catch (e) { return; }
    es.onmessage = function (ev) {
      var rec = null;
      try { rec = JSON.parse(ev.data); } catch (e) { return; }
      if (!rec || typeof rec.ch !== 'string') return;
      if (pending.length) { var q2 = pending; pending = []; for (var i = 0; i < q2.length; i++) deliver(q2[i][0], q2[i][1]); }
      deliver(rec.ch, rec.p);
    };
    es.onopen = function () {
      var q2 = pending; pending = [];
      for (var i = 0; i < q2.length; i++) deliver(q2[i][0], q2[i][1]);
    };
    // EventSource kendi yeniden bağlanmasını yapar; burada ek iş yok.
  }
  authReady.then(connect);

  // ── sağlayıcı ağ geçidi: taban adres bu kökenin proxy'sine çevrilir ──
  // Renderer ağ geçidi adresini 'providers:list' yanıtından okur
  // (renderer/providers.js). Ağ geçidi 127.0.0.1'de dinler ve uzak istemciye
  // kapalıdır; bu yüzden taban adres aynı kökenin /__gw yoluna çevrilir —
  // kimlik HttpOnly remona_remote çereziyle taşınır (URL yolunda jeton yok).
  var listInvoke = surface.providersList;
  if (typeof listInvoke === 'function') {
    surface.providersList = function () {
      return listInvoke.apply(null, arguments).then(function (r) {
        if (r && r.gateway && typeof r.gateway === 'object') {
          r.gateway = Object.assign({}, r.gateway, { base: location.origin + '/__gw' });
        }
        return r;
      });
    };
  }

  Object.defineProperty(window, 'remona', { value: surface, writable: false, configurable: false });
  window.__remonaRemote = { uzak: true, events: Object.keys(T.events).length, methods: Object.keys(T.methods).length };
})();
`;
}

// ── uzak görünüm için tek CSS düzeltmesi (/__remote.css) ────────────────────
//
// Arayüz dosyaları DEĞİŞTİRİLMEZ; burada yalnız tarayıcı bağlamında yanlış
// olan tek şey düzeltilir: `100vh`, mobil tarayıcılarda adres çubuğu payını da
// sayar ve besteciyi ekranın altına iter. Masaüstü penceresinde vh zaten doğru
// olduğu için bu düzeltme yalnız uzak sayfaya enjekte edilir.
function remoteCss() {
  return [
    '/* Uzaktan denetim: yalnız tarayıcı görüntü alanı düzeltmesi (tasarım aynı). */',
    '#app { height: 100vh; height: 100dvh; }',
    '/* Yerel (Electron) pencere sürükleme alanı tarayıcıda anlamsızdır. */',
    '#titlebar { -webkit-app-region: no-drag; }',
    '',
  ].join('\n');
}

// indexHtml — gerçek sayfa, köprüyü taşıyacak şekilde enjekte edilmiş hâliyle.
// Enjeksiyon <head> SONUNA yapılır: sayfanın kendi CSP metasından SONRA ve tüm
// modüllerden ÖNCE çalışır (`script-src 'self'` köprüye izin verir).
function indexHtml() {
  let html = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
  const inject = '  <link rel="stylesheet" href="' + CSS_PATH + '" />\n'
    + '  <script src="' + BRIDGE_PATH + '"></script>\n';
  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, inject + '</head>');
  else html = inject + html;
  return html;
}

module.exports = {
  indexHtml,
  bridgeJs,
  remoteCss,
  asset,
  BRIDGE_PATH,
  CSS_PATH,
  assetPaths: () => Array.from(assets().keys()),
  surfaceCounts: () => ({ methods: Object.keys(methods).length, events: Object.keys(events).length }),
  localOnlyMethods: () => Object.entries(methods).filter(([, s]) => s.localOnly).map(([n]) => n),
};
