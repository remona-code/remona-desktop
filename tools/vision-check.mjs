#!/usr/bin/env node
// Görsel (vision) uçtan uca kontrolü — GERÇEK UI yolundan, CDP ile:
//   1) yeni sohbet (model görsel destekli olmalı: x-preview-l / GLM-5V-Turbo)
//   2) #input'a, panoya görsel koyulmuş gibi bir paste olayı gönder
//   3) ek şeridinde küçük resim belirdi mi doğrula
//   4) gönder → yanıt bitene kadar yokla
//   5) yanıt beklenen renkleri sayıyor mu kontrol et
//
// Uygulama --remote-debugging-port=9222 ile çalışıyor olmalı; görsel destekli
// bir model kayıtlı olmalı (uygulama içi sağlayıcı ayarlarından) ve koşu
// varsayılan model olarak o modeli seçmeli (görsel ekleme yalnız vision:true
// modellerde açılır).
//
// Kullanım: node tools/vision-check.mjs
'use strict';
import zlib from 'node:zlib';

const PORT = Number(process.env.CDP_PORT || 9222);

// ── ayırt edici test görseli (320x160): üst yarı kırmızı (ortada beyaz
// dikdörtgen), sol alt yeşil, sağ alt mavi ──
function makePng() {
  const W = 320, H = 160;
  const raw = Buffer.alloc(H * (W * 3 + 1));
  let o = 0;
  for (let y = 0; y < H; y++) {
    raw[o++] = 0; // filtre tipi
    for (let x = 0; x < W; x++) {
      let r, g, b;
      if (y < H / 2) { r = 220; g = 30; b = 30; }
      else if (x < W / 2) { r = 30; g = 180; b = 60; }
      else { r = 40; g = 60; b = 220; }
      if (x >= 120 && x < 200 && y >= 40 && y < 90) { r = 255; g = 255; b = 255; }
      raw[o++] = r; raw[o++] = g; raw[o++] = b;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(td) >>> 0 : crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// zlib.crc32 yoksa (eski Node): tablo tabanlı CRC32.
let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find((x) => x.type === 'page' && (x.url || '').startsWith('file://'));
if (!t) { console.error('renderer hedefi bulunamadı (uygulama 9222 ile çalışıyor mu?)'); process.exit(1); }
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

let id = 0;
const send = (method, params = {}) => new Promise((res) => {
  const i = ++id;
  const h = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id === i) { ws.removeEventListener('message', h); res(m.result); }
  };
  ws.addEventListener('message', h);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result?.value;
};

const pngB64 = makePng().toString('base64');
console.log('test görseli:', pngB64.length, 'b64 karakter');

// 1) yeni sohbet
console.log('kurulum:', await ev(`(() => {
  document.querySelector('#btnNewChat').click();
  return 'sohbet: ' + (document.querySelector('#btnTitle') || {}).textContent;
})()`));

// 2) paste olayı ile görseli ekle (gerçek UI yolu)
console.log('ekleme:', await ev(`(() => {
  const bytes = Uint8Array.from(atob('${pngB64}'), (c) => c.charCodeAt(0));
  const file = new File([bytes], 'vision-test.png', { type: 'image/png' });
  const dt = new DataTransfer();
  dt.items.add(file);
  const input = document.querySelector('#input');
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  return 'paste gönderildi';
})()`));

// ek şeridi doldu mu?
let strip = 0;
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 300));
  strip = await ev(`document.querySelectorAll('#attStrip .att-item').length`);
  if (strip > 0) break;
}
console.log('ek şeridi:', strip, 'görsel', strip > 0 ? '✓' : '✗');
if (!strip) { console.error('GÖRSEL EKLENEMEDİ'); process.exit(1); }

// 3) gönder
await ev(`(() => {
  const inp = document.querySelector('#input');
  inp.value = 'Bu görselde hangi renkler ve şekiller var? En fazla 20 kelimeyle yaz.';
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#btnSend').click();
  return 'gönderildi';
})()`);

// 4) yanıt bitene kadar yokla (görsel yükleme + üretim)
const deadline = Date.now() + 180000;
let done = false;
let body = '';
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 4000));
  const st = JSON.parse(await ev(`(() => {
    const msgs = document.querySelectorAll('#messages .msg.assistant');
    const m = msgs[msgs.length - 1];
    const streaming = document.querySelector('#btnSend').classList.contains('stop');
    return JSON.stringify({
      streaming,
      body: m ? (m.querySelector('.msg-body') || {}).textContent || '' : '',
      err: m && m.querySelector('.msg-error') ? m.querySelector('.msg-error').textContent : ''
    });
  })()`));
  if (st.err) { console.error('HATA:', st.err.slice(0, 200)); process.exit(1); }
  if (!st.streaming && st.body) { done = true; body = st.body; break; }
}
if (!done) { console.error('ZAMAN AŞIMI: yanıt gelmedi'); process.exit(1); }

// 5) renk iddiası
const low = body.toLowerCase();
const hits = ['kırmızı', 'red', 'yeşil', 'green', 'mavi', 'blue'].filter((c) => low.includes(c));
console.log('yanıt (kısalt.):', body.replace(/\s+/g, ' ').slice(0, 220));
console.log('renk isabetleri:', hits.join(', ') || '(yok)');
if (hits.length >= 2) { console.log('SONUÇ: ✓ GÖRSEL MODELE ULAŞTI'); process.exit(0); }
console.log('SONUÇ: ✗ yanıt görseli tarif etmiyor');
process.exit(1);
