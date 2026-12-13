#!/usr/bin/env node
// ACP istemcisi + CLI thread denetimi (ağsız, Electron'suz).
//
// KAPSAM (B15):
//   · çerçeveleme: ndjson ve lsp (Content-Length BAYT uzunluğu), kısmi parça
//   · bozuk çerçeve oturumu düşürmez, `errors`'a yazılır
//   · tavan: aşırı büyük çerçeve REDDEDİLİR
//   · JSON-RPC: id eşleştirme, hata yanıtı, zaman aşımı, dispose
//   · sunucudan gelen istek: işleyici varsa yanıt yazılır, yoksa -32601
//   · normalizeUpdate: metin/düşünce/araç/plan/bitti + tanınmayan → null
//   · createSession: initialize → session/new → prompt/cancel
//   · CLI thread: metin ve JSON çıktısı, hata kodu, iptal, çift koşum
//
// NEGATİF TESTLER: her "yapmamalı" kuralı ayrı sınanır.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const ACP = require(path.join(appDir, 'providers', 'acp.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. çerçeveleme: encode ─────────────────────────────────────────────────

{
  const f = ACP.encodeFrame({ jsonrpc: '2.0', id: 1, method: 'x' }, 'ndjson');
  check('encode: ndjson tek satır', f.endsWith('\n') && !f.slice(0, -1).includes('\n'), JSON.stringify(f));
  check('encode: ndjson geri okunur', JSON.parse(f.trim()).id === 1);

  const lsp = ACP.encodeFrame({ a: 'ğ' }, 'lsp');
  const m = /^Content-Length: (\d+)\r\n\r\n/.exec(lsp);
  const body = lsp.slice(lsp.indexOf('\r\n\r\n') + 4);
  check('encode: lsp başlık var', !!m, lsp.slice(0, 30));
  check('encode: lsp BAYT uzunluğu', m && Number(m[1]) === Buffer.byteLength(body, 'utf8'), `${m && m[1]} vs ${Buffer.byteLength(body, 'utf8')}`);
  check('encode: lsp gövde JSON', JSON.parse(body).a === 'ğ');
}

// ── 2. çözücü: ndjson ─────────────────────────────────────────────────────

{
  const d = ACP.createDecoder({ framing: 'ndjson' });
  const a = d.push('{"a":1}\n{"b":2}\n');
  check('ndjson: iki ileti tek parçada', a.messages.length === 2, a.messages.length);
  check('ndjson: içerik doğru', a.messages[0].a === 1 && a.messages[1].b === 2);

  const b = d.push('{"c":');
  check('ndjson: kısmi parça beklemede', b.messages.length === 0 && d.pending > 0, d.pending);
  const c = d.push('3}\n');
  check('ndjson: kısmi parça tamamlanır', c.messages.length === 1 && c.messages[0].c === 3, JSON.stringify(c.messages));

  const blank = d.push('\n  \n{"d":4}\r\n');
  check('ndjson: boş satırlar atlanır', blank.messages.length === 1 && blank.messages[0].d === 4, JSON.stringify(blank.messages));
}

{
  const d = ACP.createDecoder({ framing: 'ndjson' });
  const r = d.push('{bozuk}\n{"iyi":1}\n');
  check('ndjson: bozuk ileti hata verir', r.errors.length === 1, JSON.stringify(r.errors));
  check('ndjson: bozuk ileti sonrası devam eder', r.messages.length === 1 && r.messages[0].iyi === 1, JSON.stringify(r.messages));
  check('ndjson: hata nedeni yazılır', /bozuk JSON/.test(r.errors[0].reason), r.errors[0].reason);
}

// ── 3. çözücü: lsp ────────────────────────────────────────────────────────

{
  const d = ACP.createDecoder({ framing: 'lsp' });
  const msg = ACP.encodeFrame({ lsp: 'ğğ' }, 'lsp');
  const half = msg.slice(0, 10);
  const r1 = d.push(half);
  check('lsp: yarım başlık beklemede', r1.messages.length === 0);
  const r2 = d.push(msg.slice(10));
  check('lsp: tamamlanınca çözülür', r2.messages.length === 1 && r2.messages[0].lsp === 'ğğ', JSON.stringify(r2.messages));

  const d2 = ACP.createDecoder({ framing: 'lsp' });
  const two = ACP.encodeFrame({ n: 1 }, 'lsp') + ACP.encodeFrame({ n: 2 }, 'lsp');
  const r3 = d2.push(two);
  check('lsp: arka arkaya iki ileti', r3.messages.length === 2 && r3.messages[1].n === 2, r3.messages.length);
}

{
  const d = ACP.createDecoder({ framing: 'lsp' });
  // Önce BOZUK başlık, ardından GEÇERLİ çerçeve: bozuk olan oturumu düşürmemeli.
  const r = d.push(`X-Başka: 1\r\n\r\n${ACP.encodeFrame({ a: 1 }, 'lsp')}`);
  check('lsp: Content-Length yoksa hata', r.errors.length === 1, JSON.stringify(r.errors));
  check('lsp: hata sonrası devam', r.messages.length === 1 && r.messages[0].a === 1, JSON.stringify(r.messages));
  // Başlıksız gövde çerçeve DEĞİLDİR: sessizce JSON sayılmaz.
  const r2 = d.push('{"basliksiz":1}');
  check('lsp: başlıksız gövde çerçeve sayılmaz', r2.messages.length === 0, JSON.stringify(r2.messages));
}

// ── 4. tavan ──────────────────────────────────────────────────────────────

{
  const d = ACP.createDecoder({ framing: 'ndjson', maxBytes: 20 });
  const r = d.push(`${JSON.stringify({ big: 'x'.repeat(100) })}\n`);
  check('tavan: büyük çerçeve reddedilir', r.messages.length === 0 && r.errors.length === 1, JSON.stringify(r.errors));
  check('tavan: nedeni bildirilir', /tavan/.test(r.errors[0].reason), r.errors[0].reason);
}

{
  const d = ACP.createDecoder({ framing: 'lsp', maxBytes: 20 });
  const r = d.push('Content-Length: 9999\r\n\r\n{"a":1}');
  check('tavan: lsp büyük gövde reddedilir', r.messages.length === 0 && r.errors.length === 1, JSON.stringify(r.errors));
}

// ── 5. JSON-RPC: istek / yanıt ────────────────────────────────────────────

{
  const out = [];
  const c = ACP.createClient({ write: (s) => out.push(s), timeoutMs: 2000 });
  const p = c.request('initialize', { a: 1 });
  check('rpc: istek yazıldı', out.length === 1, out.length);
  const sent = JSON.parse(out[0].trim());
  check('rpc: jsonrpc 2.0', sent.jsonrpc === '2.0', sent.jsonrpc);
  check('rpc: kimlik 1', sent.id === 1, sent.id);
  check('rpc: yöntem', sent.method === 'initialize', sent.method);
  check('rpc: bekleyen sayısı 1', c.pendingCount === 1, c.pendingCount);

  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } })}\n`);
  const r = await p;
  check('rpc: yanıt çözülür', r.ok === true, JSON.stringify(r));
  check('rpc: bekleyen temizlendi', c.pendingCount === 0, c.pendingCount);
}

{
  const out = [];
  const c = ACP.createClient({ write: (s) => out.push(s), timeoutMs: 2000 });
  const p = c.request('x');
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'reddedildi' } })}\n`);
  let err = null;
  try { await p; } catch (e) { err = e; }
  check('rpc: hata yanıtı reddeder', !!err && /reddedildi/.test(err.message), err && err.message);
  check('rpc: hata kodu taşınır', err && err.code === -32000, err && err.code);
}

{
  const c = ACP.createClient({ write: () => {}, timeoutMs: 60 });
  let err = null;
  try { await c.request('yavas'); } catch (e) { err = e; }
  check('rpc: zaman aşımı reddeder', !!err && err.code === 'TIMEOUT', err && err.code);
  check('rpc: zaman aşımı sonrası bekleme yok', c.pendingCount === 0, c.pendingCount);
}

{
  const out = [];
  const c = ACP.createClient({ write: (s) => out.push(s) });
  const ok = c.notify('session/cancel', { sessionId: 's1' });
  const sent = JSON.parse(out[0].trim());
  check('rpc: notify kimlik taşımaz', ok === true && sent.id === undefined, JSON.stringify(sent));
  check('rpc: notify yöntem', sent.method === 'session/cancel', sent.method);
}

{
  const c = ACP.createClient({ write: () => {} });
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 99, result: {} })}\n`);
  check('rpc: eşleşmeyen yanıt hata yazar', c.errors.some((e) => /eşleşmeyen/.test(e.reason)), JSON.stringify(c.errors));
}

{
  const c = ACP.createClient({ write: () => {}, timeoutMs: 5000 });
  const p = c.request('uzun');
  p.catch(() => {});
  c.dispose('test');
  let err = null;
  try { await p; } catch (e) { err = e; }
  check('rpc: dispose bekleyeni reddeder', !!err && err.code === 'DISPOSED', err && err.code);
  check('rpc: dispose sonrası istek reddedilir', await c.request('yeni').then(() => false, () => true));
  check('rpc: dispose bayrağı', c.disposed === true);
}

// ── 6. sunucudan gelen istek ──────────────────────────────────────────────

{
  const out = [];
  const c = ACP.createClient({
    write: (s) => out.push(s),
    handlers: { 'fs/read_text_file': (p) => ({ content: `ok:${p.path}` }) },
  });
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'fs/read_text_file', params: { path: 'a.js' } })}\n`);
  const resp = JSON.parse(out[0].trim());
  check('sunucu isteği: yanıt yazıldı', resp.id === 7 && resp.result.content === 'ok:a.js', JSON.stringify(resp));
}

{
  const out = [];
  const c = ACP.createClient({ write: (s) => out.push(s) });
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'bilinmeyen/yontem', params: {} })}\n`);
  const resp = JSON.parse(out[0].trim());
  check('sunucu isteği: işleyici yoksa -32601', resp.error && resp.error.code === -32601, JSON.stringify(resp));
  check('sunucu isteği: hata kaydı', c.errors.some((e) => /işleyici yok/.test(e.reason)), JSON.stringify(c.errors));
}

{
  const out = [];
  const c = ACP.createClient({
    write: (s) => out.push(s),
    handlers: { 'fs/write_text_file': () => { throw new Error('disk dolu'); } },
  });
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'fs/write_text_file', params: {} })}\n`);
  const resp = JSON.parse(out[0].trim());
  check('sunucu isteği: işleyici hatası -32603', resp.error && resp.error.code === -32603, JSON.stringify(resp));
  check('sunucu isteği: hata iletisi taşınır', resp.error && /disk dolu/.test(resp.error.message), resp.error && resp.error.message);
}

// ── 7. normalizeUpdate ────────────────────────────────────────────────────

{
  const t = ACP.normalizeUpdate({ update: { sessionUpdate: 'agent_message_chunk', content: { text: 'merhaba' } } });
  check('olay: metin', t && t.type === 'text' && t.text === 'merhaba', JSON.stringify(t));

  const th = ACP.normalizeUpdate({ update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'düşünüyorum' } } });
  check('olay: düşünce', th && th.type === 'thought' && th.text === 'düşünüyorum', JSON.stringify(th));

  const tool = ACP.normalizeUpdate({ update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'grep', status: 'running' } });
  check('olay: araç', tool && tool.type === 'tool' && tool.id === 't1' && tool.title === 'grep', JSON.stringify(tool));

  const tu = ACP.normalizeUpdate({ update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' } });
  check('olay: araç güncellemesi', tu && tu.type === 'tool-update' && tu.status === 'completed', JSON.stringify(tu));

  const plan = ACP.normalizeUpdate({ update: { sessionUpdate: 'plan', entries: [{ a: 1 }, { b: 2 }] } });
  check('olay: plan', plan && plan.type === 'plan' && plan.entries.length === 2, JSON.stringify(plan));

  const done = ACP.normalizeUpdate({ update: { sessionUpdate: 'stop', reason: 'tamam' } });
  check('olay: bitti', done && done.type === 'done' && done.reason === 'tamam', JSON.stringify(done));

  check('olay: tanınmayan → null', ACP.normalizeUpdate({ update: { sessionUpdate: 'zzz' } }) === null);
  check('olay: boş → null', ACP.normalizeUpdate({}) === null);
  check('olay: null → null', ACP.normalizeUpdate(null) === null);
}

// ── 8. oturum ─────────────────────────────────────────────────────────────

{
  const out = [];
  const c = ACP.createClient({ write: (s) => out.push(s), timeoutMs: 500 });
  const s = ACP.createSession(c, { cwd: 'C:/is' });

  const startP = s.start();
  check('oturum: initialize gönderildi', JSON.parse(out[0].trim()).method === 'initialize', out[0] && out[0].slice(0, 40));
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })}\n`);

  // initialize yanıtı gelince session/new yazılır.
  await new Promise((r) => setTimeout(r, 20));
  check('oturum: session/new gönderildi', JSON.parse(out[1].trim()).method === 'session/new', out[1] && out[1].slice(0, 40));
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S-1' } })}\n`);
  const started = await startP;
  check('oturum: kimlik alındı', started.sessionId === 'S-1', started.sessionId);
  check('oturum: id erişilebilir', s.id === 'S-1', s.id);

  const promptP = s.prompt('test');
  const sent = JSON.parse(out[2].trim());
  check('oturum: prompt sessionId taşır', sent.params.sessionId === 'S-1', JSON.stringify(sent.params));
  check('oturum: prompt metni', sent.params.prompt[0].text === 'test', JSON.stringify(sent.params.prompt));
  c.handleChunk(`${JSON.stringify({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end' } })}\n`);
  await promptP;

  s.cancel();
  const cancel = JSON.parse(out[3].trim());
  check('oturum: iptal bildirimi', cancel.method === 'session/cancel' && cancel.params.sessionId === 'S-1', JSON.stringify(cancel));
}

// ── 9. CLI thread ─────────────────────────────────────────────────────────

{
  const buf = [];
  const t = ACP.createCliThread({
    write: (s) => buf.push(s),
    runner: async (task, emit) => {
      emit({ type: 'text', text: `görev: ${task}` });
      emit({ type: 'tool', title: 'grep', status: 'running' });
      emit({ type: 'thought', text: 'düşünüyorum' });
      return { ok: true, summary: 'bitti' };
    },
  });
  const r = await t.run('abc');
  const text = buf.join('');
  check('cli: ok', r.ok === true && r.code === 0, JSON.stringify({ ok: r.ok, code: r.code }));
  check('cli: metin yazıldı', text.includes('görev: abc'), text.slice(0, 60));
  check('cli: araç satırı', text.includes('[araç] grep'), text.slice(0, 120));
  check('cli: düşünce satırı', text.includes('… düşünüyorum'), text);
  check('cli: bitiş satırı', /\[bitti\] bitti/.test(text), text);
  check('cli: olaylar birikti', t.events.length === 4, t.events.length);
}

{
  const buf = [];
  const t = ACP.createCliThread({
    json: true,
    write: (s) => buf.push(s),
    runner: async (task, emit) => { emit({ type: 'text', text: 'x' }); return { ok: true, summary: 'ok' }; },
  });
  await t.run('j');
  const lines = buf.join('').trim().split('\n');
  check('cli json: her olay ayrı satır', lines.length === 2, lines.length);
  check('cli json: satırlar geçerli JSON', lines.every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), lines[0]);
  check('cli json: tür alanı', JSON.parse(lines[0]).type === 'text', lines[0]);
}

{
  const buf = [];
  const t = ACP.createCliThread({
    write: (s) => buf.push(s),
    runner: async () => ({ ok: false, code: 7 }),
  });
  const r = await t.run('x');
  check('cli: başarısız kod taşınır', r.ok === false && r.code === 7, JSON.stringify({ ok: r.ok, code: r.code }));
}

{
  const buf = [];
  const t = ACP.createCliThread({
    write: (s) => buf.push(s),
    runner: async () => { throw new Error('patladı'); },
  });
  const r = await t.run('x');
  check('cli: istisna yakalanır', r.ok === false && r.code === 1, JSON.stringify({ ok: r.ok, code: r.code }));
  check('cli: hata yazılır', buf.join('').includes('HATA: patladı'), buf.join(''));
  check('cli: çökme yok', typeof r === 'object');
}

{
  const buf = [];
  let emitRef = null;
  const t = ACP.createCliThread({
    write: (s) => buf.push(s),
    runner: async (task, emit) => {
      emitRef = emit;
      emit({ type: 'text', text: 'ilk' });
      t.cancel();
      emit({ type: 'text', text: 'sonra' });
      return { ok: true, summary: 'ok' };
    },
  });
  const r = await t.run('x');
  const text = buf.join('');
  check('cli: iptal sonrası olay yazılmaz', !text.includes('sonra'), text);
  check('cli: iptal bildirilir', r.cancelled === true && /iptal/.test(text), text);
  check('cli: emit referansı alındı', typeof emitRef === 'function');
}

{
  const t = ACP.createCliThread({ write: () => {}, runner: async () => { await new Promise((r) => setTimeout(r, 30)); return { ok: true }; } });
  const first = t.run('a');
  const second = await t.run('b');
  check('cli: çift koşum reddedilir', second.ok === false && second.code === 2, JSON.stringify(second));
  await first;
}

{
  const t = ACP.createCliThread({ write: () => {} });
  const r = await t.run('x');
  check('cli: runner yoksa hata', r.ok === false && /runner yok/.test(r.error), r.error);
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log(`\n=== acp-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
