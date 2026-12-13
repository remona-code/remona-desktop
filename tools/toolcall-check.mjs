#!/usr/bin/env node
// Araç çağrısı yakalama testi (CDP).
//
//   CDP_PORT=9223 node tools/toolcall-check.mjs            # canlı: modelden blok ister
//   CDP_PORT=9223 node tools/toolcall-check.mjs --inject   # modelsiz: mesajı store'a
//                                                          # enjekte eder (legacy/çekilen yol)
//
// Canlı mod: yeni sohbet → modele "şu bloğu aynen yaz" görevi → akış bitene kadar
// yokla → store'dan son mesajın zaman çizelgesini oku: en az bir {kind:'tool'}
// parçası OLMALI ve metin parçalarında ham '<tool_call>' KALMAMALI.
// Inject modu sağlayıcı/model gerektirmez; aynı sözleşmeyi deterministik doğrular.
'use strict';
const PORT = Number(process.env.CDP_PORT || 9222);
const INJECT = process.argv.includes('--inject');

const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find((x) => x.type === 'page' && (x.url || '').startsWith('file://'));
if (!t) { console.error('renderer hedefi yok (port ' + PORT + ')'); process.exit(1); }
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const send = (m, p = {}) => new Promise((res) => {
  const i = ++id;
  const h = (ev) => { const j = JSON.parse(ev.data); if (j.id === i) { ws.removeEventListener('message', h); res(j.result || {}); } };
  ws.addEventListener('message', h);
  ws.send(JSON.stringify({ id: i, method: m, params: p }));
});
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result?.value;
};

const ENVELOPE = '<tool_call>{"name":"bash","arguments":{"command":"ls -la"}}</tool_call>';
const PROMPT = 'Aşağıdaki bloğu AYNEN tekrarla; öncesinde ve sonrasında tek bir kelime bile yazma:\n' + ENVELOPE;

// ── inject modu: model/sağlayıcı olmadan legacy (çekilen mesaj) yolunu doğrular ──
if (INJECT) {
  const SAMPLE = [
    'İşte dört biçim:',
    ENVELOPE,
    'arada metin',
    '[TOOL_CALL]{"name":"grep","arguments":{"pattern":"TODO"}}[/TOOL_CALL]',
    '```json\n{"tool_calls":[{"name":"read_file","arguments":{"path":"a.js"}},{"name":"glob","arguments":{"pattern":"**/*.go"}}]}\n```',
    'son',
  ].join('\n');
  const chatId = await ev(`(async () => {
    const st = await window.remona.storeLoad();
    const id = 'tcc-' + Date.now().toString(36);
    st.chats.unshift({
      id, title: 'toolcall-check (inject)', mode: 'chat', model: st.config.defaultModel || '',
      workspace: '', maxSteps: 30, permMode: 'full', effort: '',
      createdAt: Date.now(), updatedAt: Date.now(),
      messages: [
        { role: 'user', content: 'dört biçim', ts: Date.now() },
        { role: 'assistant', content: ${JSON.stringify(SAMPLE)}, ts: Date.now(), meta: { doneAt: Date.now() } },
      ],
    });
    await window.remona.storeSave(st);
    return id;
  })()`);
  await ev('location.reload(); "reload"');
  await new Promise((r) => setTimeout(r, 2500));
  const res = JSON.parse(await ev(`(async () => {
    const id = ${JSON.stringify(chatId)};
    const item = [...document.querySelectorAll('.chat-item')].find(x => x.dataset.id === id);
    if (item) item.click();
    await new Promise(r => setTimeout(r, 800));
    const m = [...document.querySelectorAll('#messages .msg.assistant')].pop();
    const cards = [...m.querySelectorAll('.tool')].map(x => x.dataset.toolName || '');
    const txt = m.innerText || '';
    return JSON.stringify({
      cards,
      rawLeak: /<<<TOOL_CALL|<tool_call>|\\[TOOL_CALL\\]/.test(txt),
    });
  })()`));
  console.log('kartlar:', res.cards.join(' | ') || '(yok)');
  console.log('ham metin sızıntısı:', res.rawLeak ? 'VAR ✗' : 'yok ✓');
  const ok = res.cards.length === 4 && !res.rawLeak;
  console.log(ok ? 'SONUÇ: ✓ DÖRT BİÇİM DE KARTA ÇEVRİLDİ' : 'SONUÇ: ✗ eksik');
  process.exit(ok ? 0 : 1);
}

// ── canlı mod ───────────────────────────────────────────────────────────────
await ev(`(async () => {
  document.querySelector('#btnNewChat').click();
  await new Promise(r => setTimeout(r, 500));
  const inp = document.querySelector('#input');
  inp.value = ${JSON.stringify(PROMPT)};
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('#btnSend').click();
  return 'gönderildi';
})()`);

// store yazımı gecikmeli (debounce): sohbet görünene kadar bekle
let chatId = '';
for (let i = 0; i < 20 && !chatId; i++) {
  await new Promise((r) => setTimeout(r, 600));
  chatId = await ev(`(async () => {
    const st = await window.remona.storeLoad();
    const c = st.chats.find(x => (x.messages || []).some(m => m.role === 'user' && String(m.content || '').includes('tool_call')));
    return c ? c.id : '';
  })()`);
}
if (!chatId) { console.error('sohbet bulunamadı'); process.exit(1); }
console.log('sohbet:', chatId);

// 2) akış bitene kadar yokla
const deadline = Date.now() + 180000;
let last = null;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 4000));
  last = JSON.parse(await ev(`(async () => {
    const st = await window.remona.storeLoad();
    const c = st.chats.find(x => x.id === ${JSON.stringify(chatId)});
    if (!c) return JSON.stringify({ gone: true });
    const a = [...c.messages].reverse().find(m => m.role === 'assistant');
    if (!a) return JSON.stringify({ none: true });
    const tl = a.timeline || [];
    return JSON.stringify({
      done: !!(a.meta && a.meta.doneAt),
      err: (a.meta && a.meta.error) || '',
      parts: tl.map(p => p.kind),
      tools: tl.filter(p => p.kind === 'tool').map(p => ({ name: p.name, note: p.note || '' })),
      rawLeak: tl.filter(p => p.kind === 'text').some(p => /<tool_call>|<TOOL_CALL>|\\[TOOL_CALL\\]/.test(p.text || '')),
      body: String(a.content || '').slice(0, 160),
    });
  })()`));
  if (last.gone) { console.error('sohbet kayboldu'); break; }
  if (!last.none && last.done) break;
  if (last.err) { console.error('HATA:', last.err); break; }
}

console.log('sonuç:', JSON.stringify(last, null, 1));
const ok = last && !last.none && last.tools && last.tools.length > 0 && !last.rawLeak;
console.log(ok ? 'SONUÇ: ✓ ARAÇ ÇAĞRISI KARTA ÇEVRİLDİ' : 'SONUÇ: ✗ yakalanamadı');

// 3) temizlik: test sohbetini sil
await ev(`(async () => {
  const del = document.querySelector('.chat-item[data-id="' + ${JSON.stringify(chatId)} + '"] [data-act=delete]');
  if (del) { del.click(); await new Promise(r => setTimeout(r, 500)); const ok = document.querySelector('#askOk'); if (ok) ok.click(); }
  return 'ok';
})()`);
process.exit(ok ? 0 : 1);
