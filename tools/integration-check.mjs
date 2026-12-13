#!/usr/bin/env node
// Entegrasyon paketi canlı testi: efor=max gönderimi ve parçalı düşünce
// render'ı. Çalışan uygulamaya (CDP) bağlanır; sağlayıcı/model uygulamada
// önceden ayarlı olmalıdır.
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
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result?.value;
};

await send('Runtime.enable');

// 1) yeni sohbet, efor = son seviye (gerçek UI yolu — birleşik menü → kaydırıcı)
console.log('kurulum:', await ev(`(() => {
  document.querySelector('#btnNewChat').click();
  document.querySelector('#btnRunCfg').click();
  const s = document.querySelector('#rcEffortSlider');
  if (!s) throw new Error('efor kaydırıcısı yok');
  s.focus();
  s.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  const val = s.getAttribute('aria-valuetext') || '(yok)';
  document.body.click();   // menüyü kapat
  return 'efor: ' + val;
})()`));

// 2) düşünme gerektiren kısa soru
await ev(`(() => {
  const inp = document.querySelector('#input');
  inp.value = '17 ile 23 carpiminin kac oldugunu once dusunerek bul, sonra sadece sonucu yaz.';
  document.querySelector('#btnSend').click();
  return 'gönderildi';
})()`);

// 3) yanıt bitene kadar yokla
const deadline = Date.now() + 120000;
let last = '';
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 4000));
  last = await ev(`(() => {
    const msgs = document.querySelectorAll('#messages .msg.assistant');
    const m = msgs[msgs.length - 1];
    if (!m) return JSON.stringify({ none: true });
    const reasonings = [...m.querySelectorAll(':scope > .reasoning')];
    const bodies = [...m.querySelectorAll(':scope > .msg-body')];
    return JSON.stringify({
      reasoningBlocks: reasonings.length,
      reasoningLens: reasonings.map((r) => (r.querySelector('.reasoning-body') || {}).textContent?.length || 0),
      bodyCount: bodies.length,
      bodyText: (bodies[bodies.length - 1] || {}).textContent?.slice(0, 80) || '',
      meta: m.querySelector('.msg-meta') ? m.querySelector('.msg-meta').textContent : '',
      hasError: !!m.querySelector('.msg-error')
    });
  })()`);
  const j = JSON.parse(last);
  if (j.none) { console.log('bekliyor…'); continue; }
  if (j.meta || j.hasError) { console.log('SONUÇ:', last); break; }
}

// sonuç yukarıda yazıldı (reasoning_effort kanıtı köprü günlüğüyle birlikte
// kaldırıldı: artık istek ana süreç ağ geçidinden sağlayıcıya gider).
process.exit(0);
