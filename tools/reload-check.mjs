#!/usr/bin/env node
// Sayfayı konsol dinleyicisiyle yeniden yükler; hata + UI durumu raporlar.
'use strict';

const PORT = Number(process.env.CDP_PORT || 9222);

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find((x) => x.type === 'page' && (x.url || '').startsWith('file://'));
if (!t) { console.error('page hedefi yok'); process.exit(1); }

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

const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    errors.push('console.error: ' + JSON.stringify(m.params.args.map((a) => a.value ?? a.description ?? '')));
  }
});

await send('Runtime.enable');
await send('Page.enable');
await send('Page.reload');
await new Promise((r) => setTimeout(r, 7000));

const expr = `JSON.stringify({
  connBadge: !!document.querySelector('#providerPill'),
  offlineBanner: (() => { const b = document.querySelector('#offlineBanner'); return b ? (b.hidden ? 'gizli' : 'görünür') : 'yok'; })(),
  chats: document.querySelectorAll('.chat-item').length,
  headerMenuItems: document.querySelectorAll('#headerMenu button').length,
  hasExport: !!document.querySelector('[data-act="export"]'),
  brandTitle: document.querySelector('.brand-tag')?.title || ''
})`;
const st = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
console.log('state:', st.result?.value);
console.log('errors:', errors.length ? errors : 'YOK');
process.exit(0);
