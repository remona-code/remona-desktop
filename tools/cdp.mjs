#!/usr/bin/env node
// Küçük CDP (Chrome DevTools Protocol) yardımcısı — uygulamayı
// --remote-debugging-port=9222 ile başlattıktan sonra renderer'ı incelemek
// ve sürmek için. Skill notu: Electron'da UIA yerine CDP/browser otomasyonu.
//
// Kullanım:
//   node tools/cdp.mjs targets
//   node tools/cdp.mjs eval "document.title"
//   node tools/cdp.mjs shot artifacts/ekran.png
'use strict';

const PORT = Number(process.env.CDP_PORT || 9222);

async function listTargets() {
  const r = await fetch(`http://127.0.0.1:${PORT}/json`);
  return r.json();
}

function pickPage(list) {
  const pages = list.filter((t) => t.type === 'page');
  return pages.find((t) => (t.url || '').startsWith('file://')) || pages[0];
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('websocket bağlanamadı')), { once: true });
    });
    return new CDP(ws);
  }
}

const cmd = process.argv[2] || 'targets';
const list = await listTargets();

if (cmd === 'targets') {
  console.log(JSON.stringify(list.map((t) => ({ id: t.id, type: t.type, title: t.title, url: t.url })), null, 2));
  process.exit(0);
}

const target = pickPage(list);
if (!target) { console.error('uygun page hedefi yok'); process.exit(1); }
const cdp = await CDP.connect(target.webSocketDebuggerUrl);

if (cmd === 'eval') {
  const expr = process.argv.slice(3).join(' ');
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    console.error(JSON.stringify(r.exceptionDetails, null, 2));
    process.exit(1);
  }
  const v = r.result && r.result.value;
  console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
} else if (cmd === 'evalfile') {
  // Uzun/çok satırlı ifadeleri dosyadan çalıştır (bash kaçış derdi olmadan).
  const fs = await import('node:fs');
  const expr = fs.readFileSync(process.argv[3], 'utf8');
  const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    console.error(JSON.stringify(r.exceptionDetails, null, 2));
    process.exit(1);
  }
  const v = r.result && r.result.value;
  console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
} else if (cmd === 'text') {
  // Odaklı alana metin yaz (contenteditable editörler dahil).
  const text = process.argv.slice(3).join(' ');
  await cdp.send('Input.insertText', { text });
  console.log('yazıldı: ' + text.length + ' karakter');
} else if (cmd === 'key') {
  // Tek tuş gönder (ör. Enter). İsteğe bağlı: modifiyeler virgülle.
  const spec = String(process.argv[3] || 'Enter');
  const parts = spec.split('+');
  const key = parts.pop();
  const modifiers = parts.reduce((m, p) => m | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[p.toLowerCase()] || 0), 0);
  const codes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, ArrowDown: 40, ArrowUp: 38, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
  const vk = codes[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
  for (const type of ['rawKeyDown', 'char', 'keyUp']) {
    if (type === 'char' && key.length !== 1 && key !== 'Enter') continue;
    await cdp.send('Input.dispatchKeyEvent', {
      type, key, code: key, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
      text: type === 'char' ? (key === 'Enter' ? '\r' : key) : undefined,
    });
  }
  console.log('tuş: ' + spec);
} else if (cmd === 'media') {
  const value = String(process.argv[3] || 'reduce');
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  console.log('medya: prefers-reduced-motion=' + value);
} else if (cmd === 'mouse') {
  // Gerçek fare tıklaması: x y [left|right]
  const x = Number(process.argv[3] || 0);
  const y = Number(process.argv[4] || 0);
  const button = process.argv[5] || 'left';
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  console.log('tıklandı: ' + x + ',' + y);
} else if (cmd === 'front') {
  await cdp.send('Page.bringToFront');
  console.log('öne getirildi');
} else if (cmd === 'file') {
  // Gizli <input type=file> alanına dosya ata (native diyalog açmadan).
  const file = process.argv[3];
  await cdp.send('DOM.enable');
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
  if (!nodeId) { console.error('girdi yok'); process.exit(1); }
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
  console.log('dosya atandı: ' + file);
} else if (cmd === 'shot') {
  const out = process.argv[3] || 'shot.png';
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const fs = await import('node:fs');
  fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
  console.log('yazıldı: ' + out);
} else {
  console.error('bilinmeyen komut: ' + cmd);
  process.exit(1);
}
process.exit(0);
