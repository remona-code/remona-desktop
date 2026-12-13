#!/usr/bin/env node
// UI üzerinden canlı sohbet testi: mesaj gönderir, streaming yanıtını bekler.
'use strict';

const PORT = Number(process.env.CDP_PORT || 9222);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find((x) => x.type === 'page' && (x.url || '').startsWith('file://'));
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
const evalJS = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result?.value;
};

// 1) yeni sohbet aç, mesaj yaz, gönder
await evalJS(`(async () => {
  document.querySelector('#btnNewChat').click();
  const inp = document.querySelector('#input');
  inp.value = 'Merhaba! Bu birSmoke testidir. Lütfen tek satırda, içinde bir GFM tablosu olacak şekilde şunu yaz: | a | b | satırlı minik bir tablo ve altına "TAMAM" yaz.';
  document.querySelector('#btnSend').click();
  return 'gönderildi';
})()`);

// 2) yanıt bitene kadar yokla (en çok 90 sn)
const deadline = Date.now() + 90000;
let last = '';
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 3000));
  last = await evalJS(`(() => {
    const msgs = document.querySelectorAll('#messages .msg.assistant');
    const m = msgs[msgs.length - 1];
    if (!m) return JSON.stringify({ none: true });
    const body = m.querySelector('.msg-body');
    return JSON.stringify({
      content: (body ? body.textContent : '').slice(0, 400),
      hasTable: !!m.querySelector('.msg-body table'),
      hasError: !!m.querySelector('.msg-error'),
      errText: m.querySelector('.msg-error') ? m.querySelector('.msg-error').textContent.slice(0, 160) : '',
      meta: m.querySelector('.msg-meta') ? m.querySelector('.msg-meta').textContent : ''
    });
  })()`);
  const j = JSON.parse(last);
  if (j.none) { console.log('bekliyor: asistan mesajı henüz yok'); continue; }
  if (j.hasTable || j.hasError || (j.content && !document.querySelector('#messages .spinner'))) {
    // spinner check yüzeysel; içerik durana dek bir tur daha bekle
    const settled = await new Promise((r) => setTimeout(r, 4000)).then(() => evalJS(`(() => {
      const msgs = document.querySelectorAll('#messages .msg.assistant');
      const m = msgs[msgs.length - 1];
      return JSON.stringify({ content: (m && m.querySelector('.msg-body') ? m.querySelector('.msg-body').textContent : '').slice(0, 400), hasTable: !!m.querySelector('table'), hasError: !!m.querySelector('.msg-error'), meta: m && m.querySelector('.msg-meta') ? m.querySelector('.msg-meta').textContent : '' });
    })()`));
    console.log('SONUÇ:', settled);
    process.exit(0);
  }
}
console.log('ZAMAN AŞIMI, son durum:', last);
process.exit(1);
