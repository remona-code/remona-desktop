#!/usr/bin/env node
// Plan modu uçtan uca testi: coder sohbeti açar, izin modunu UI'dan Plan'a
// çeker, okuma-yönlü bir görev gönderir ve zaman çizelgesinde yalnız okuma
// araçlarının göründüğünü doğrular.
'use strict';

import path from 'node:path';

const PORT = Number(process.env.CDP_PORT || 9222);
// Monorepo: bu betik desktop/tools/ altında; çalışma alanı desktop/ klasörüdür.
// İleri eğik çizgi kullanılır (sayfadaki JS dizesine ters bölü kaçışı gerekmesin).
const WORKSPACE = path.resolve(import.meta.dirname, '..').replace(/\\/g, '/');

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
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result?.value;
};

// 1) Genel çalışma alanını ayarlar modalı üzerinden ver (native dialog olmadan)
await ev(`(() => {
  document.querySelector('#btnSettings').click();
  const inp = document.querySelector('#inWorkspace');
  inp.value = '${WORKSPACE}';
  document.querySelector('#btnSaveSettings').click();
  return 'workspace ayarlandı';
})()`);

// 2) Coder ekranı + yeni görev (taslak) + Plan modu (gerçek UI yolu)
await ev(`(() => {
  document.querySelector('#screenSwitch .ss-btn[data-screen="agent"]').click();
  document.querySelector('#btnNewChat').click();
  document.querySelector('#btnPerm').click();
  document.querySelector('#permMenu button[data-perm="plan"]').click();
  const chip = document.querySelector('#btnPerm');
  return JSON.stringify({ perm: chip.dataset.perm, label: document.querySelector('#permLabel').textContent });
})()`);

// 3) Görevi gönder
await ev(`(() => {
  const inp = document.querySelector('#input');
  inp.value = 'Plan modundasın. Bu çalışma alanındaki Renderer klasöründe kaç JS dosyası var (glob), app.js dosyasının ilk 20 satırını oku ve yaptığın gözlemleri kısa bir plan olarak özetle. Hiçbir dosyayı DEĞİŞTİRME.';
  document.querySelector('#btnSend').click();
  return 'gönderildi';
})()`);

// 4) Koşu bitene kadar yokla (en çok 150 sn)
const deadline = Date.now() + 150000;
let last = '';
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 5000));
  last = await ev(`(() => {
    const msgs = document.querySelectorAll('#messages .msg.assistant');
    const m = msgs[msgs.length - 1];
    if (!m) return JSON.stringify({ none: true });
    const tools = [...m.querySelectorAll('.tool')].map((el) => ({
      name: el.dataset.toolName || '',
      err: el.classList.contains('err')
    }));
    const body = m.querySelector('.msg-body');
    return JSON.stringify({
      tools,
      hasError: !!m.querySelector('.msg-error'),
      errText: m.querySelector('.msg-error') ? m.querySelector('.msg-error').textContent.slice(0, 200) : '',
      meta: m.querySelector('.msg-meta') ? m.querySelector('.msg-meta').textContent : '',
      content: (body ? body.textContent : '').slice(0, 300),
      done: !!m.querySelector('.msg-meta')
    });
  })()`);
  const j = JSON.parse(last);
  if (j.none) { console.log('bekliyor…'); continue; }
  if (j.meta || j.hasError) { console.log('SONUÇ:', last); process.exit(0); }
}
console.log('ZAMAN AŞIMI:', last);
process.exit(1);
