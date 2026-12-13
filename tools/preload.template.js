// reMona — preload: renderer'a güvenli, küçük bir API yüzeyi açar.
//
// Ana pencere `sandbox: true` çalışır; sandbox'lı preload'da YEREL require
// YOKTUR (yalnız `electron` ve birkaç Node çekirdeği). Bu yüzden yüzey tablosu
// preload'a GÖMÜLÜR. Tablonun tek kaynağı yine shared/remona-api.js'tir:
// `node tools/build-preload.mjs` tabloyu oradan okuyup bu dosyayı üretir;
// kopyanın bayatlamasını `check:sandboxwindow` engeller.
//
// YÜZEY TANIMI BURADA DEĞİL: shared/remona-api.js. Aynı tablo LAN uzaktan
// denetim taşıyıcısını da üretir (providers/remote-ui.js), böylece web istemcisi
// masaüstü yüzeyinden ayrışamaz — "her şey aynı" sözü yöntem listesi düzeyinde
// yapısal olarak tutulur. Burada yalnız TAŞIYICI var:
//   invoke → ipcRenderer.invoke · send → ipcRenderer.send · olay → ipcRenderer.on
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// ── GÖMÜLÜ YÜZEY TABLOSU (shared/remona-api.js'ten üretildi) ──────────────
const API = /*__REMONA_API_TABLE__*/;
const { methods, events } = API;
const packArgs = /*__REMONA_PACK_ARGS__*/;

// Platform rozeti → <html data-os="...">. Renderer CSS'i buna göre dallanır
// (renderer/mac.css: macOS'ta sol üstteki üç renkli pencere düğmesinin altına
// girmemesi için başlık çubuğu sola ötelenir). Değer ana süreçten
// `--remona-os=<platform>` argümanıyla gelir: SENKRON, ağ/IPC turu yok.
// Geç uygulanması görünmez — açılış perdesi (`.boot`, opak ve tam ekran) sayfa
// hazır olana dek arayüzün tamamını örter.
const OS_FLAG = '--remona-os=';
const osArg = process.argv.find((a) => a.startsWith(OS_FLAG));
const osName = (osArg ? osArg.slice(OS_FLAG.length) : process.platform) || process.platform;

function markOs() {
  try {
    if (document.documentElement) document.documentElement.setAttribute('data-os', osName);
  } catch { /* stil yalnız görsel; yoklaması başarısızsa sayfa yine çalışır */ }
}
if (document.documentElement) markOs();
else document.addEventListener('DOMContentLoaded', markOs, { once: true });

// Arayüz dili ipucu — YALNIZ AÇIK İSTEK İÇİN.
// Dil tercihi normalde renderer'da (localStorage) ve ana süreçte
// (userData/ui-language.json) durur; burada okunan değer yalnız bir ipucudur:
//   • REMONA_UI_LANG=tr   → arayüz denetimleri kaynak dili (Türkçe) sabitler,
//   • --remona-lang=de    → uygulama belirli bir dille açılır.
// Değişken/argüman yoksa hiçbir şey açılmaz: üretim yüzeyi değişmez.
const LANG_FLAG = '--remona-lang=';
const langArg = process.argv.find((a) => a.startsWith(LANG_FLAG));
const langHint = String(
  (langArg ? langArg.slice(LANG_FLAG.length) : '') || process.env.REMONA_UI_LANG || '',
).trim();
if (langHint) contextBridge.exposeInMainWorld('__remonaLangHint', langHint);


// Denetim kancası: gerçek uygulamayı izole userData ile koşan testler
// (tools/*-check.mjs) native klasör seçiciyi açamaz. `window.remona` contextBridge
// tarafından DONDURULDUĞU için picker'ı doğrudan ezmek sessizce başarısız olur;
// bu yüzden o dağıtım yolu değiştirilmeden, yalnız REMONA_TEST_PICK_DIRS
// tanımlıysa renderer'a ayrı bir kanca açılır. Kanca listeden sırayla yol
// döndürür, liste bitince null verir (kullanıcının iptali gibi).
// Ortam değişkeni yoksa remonaTest hiç açılmaz — üretim yüzeyi değişmez.
// Not: sandbox'lı preload'da `process.env` KISITLI bir kopyadır; bu kanca
// yalnız test koşucusunun açıkça verdiği değişkenle devreye girer.
if (process.env.REMONA_TEST_PICK_DIRS) {
  const dirs = String(process.env.REMONA_TEST_PICK_DIRS).split('|').filter(Boolean);
  let n = 0;
  contextBridge.exposeInMainWorld('remonaTest', {
    pickFolder: () => (n < dirs.length ? Promise.resolve(dirs[n++]) : Promise.resolve(null)),
  });
}

const surface = {};

for (const [name, spec] of Object.entries(methods)) {
  surface[name] = spec.mode === 'send'
    ? (...args) => ipcRenderer.send(spec.channel, ...packArgs(spec, args))
    : (...args) => ipcRenderer.invoke(spec.channel, ...args);
}

for (const [name, spec] of Object.entries(events)) {
  surface[name] = (cb) => ipcRenderer.on(spec.channel, (_e, payload) => {
    cb(spec.cast === 'string' ? String(payload) : payload);
  });
}

contextBridge.exposeInMainWorld('remona', surface);
