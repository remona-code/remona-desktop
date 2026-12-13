#!/usr/bin/env node
// agentctx-check.mjs — coder tur bağlamı (geçmiş + "devam") doğrulaması.
//
//   node tools/agentctx-check.mjs
//
// Neden: coder koşuları (yerel döngü, uzak sağlayıcı) sunucu tarafında oturum
// tutmaz; modelin önceki turları görmesi tamamen istemcinin yolladığı geçmişe
// bağlıdır. Bu betik iki regresyonu sabitler:
//   A) durdurulan/hatalı turda metin yalnız `timeline`'da kalır — o turlar
//      bağlamdan DÜŞMEMELİ (eski hata: yalnız `content` dolu mesajlar gidiyordu);
//   B) "Devam" isteği kısmi işi (metin + araç izi) modele geri vermeli —
//      yoksa görev baştan koşar.
// Ayrıca yerel ajan döngüsünün geçmiş penceresi (eski 8 mesaj) genişledi mi?
// Bu, 127.0.0.1'deki mock OpenAI ucuyla uçtan uca ölçülür. Ağ/anahtar gerekmez.

import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const ctx = require(path.join(here, '..', 'renderer', 'agentctx.js'));
const { runLocalAgent } = require(path.join(here, '..', 'providers', 'agent.js'));

let failures = 0;
let checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL  ' + name + (detail ? '\n      ' + detail : ''));
  } else {
    console.log('ok    ' + name);
  }
}

// ── 1. Tur aynası ve araç izi (birim) ──────────────────────────────────────

{
  const done = { role: 'assistant', content: 'rapor hazır', timeline: [{ kind: 'text', text: 'yok sayılır' }] };
  check('tur aynası: content doluysa o kullanılır', ctx.turnText(done) === 'rapor hazır', ctx.turnText(done));

  const stopped = {
    role: 'assistant', content: '',
    timeline: [
      { kind: 'reasoning', text: 'düşün' },
      { kind: 'text', text: 'önce depoyu inceledim' },
      { kind: 'tool', name: 'read_file', args: JSON.stringify({ path: 'src/a.js' }), status: 'ok', output: 'içerik' },
      { kind: 'text', text: 'sonra testleri koştum' },
    ],
  };
  check('tur aynası: content boşsa zaman çizelgesinden kurtarılır',
    ctx.turnText(stopped) === 'önce depoyu inceledim\n\nsonra testleri koştum', JSON.stringify(ctx.turnText(stopped)));

  check('araç özeti: ad + sayı', ctx.toolCountLine(stopped) === '[araçlar: read_file]', ctx.toolCountLine(stopped));
  const multi = { timeline: [
    { kind: 'tool', name: 'read_file' }, { kind: 'tool', name: 'read_file' },
    { kind: 'tool', name: 'bash', args: '{"command":"npm test"}', status: 'err', output: '2 test başarısız\nayrıntı' },
  ] };
  check('araç özeti: çoklu sayım', ctx.toolCountLine(multi) === '[araçlar: read_file ×2, bash]', ctx.toolCountLine(multi));

  const trace = ctx.toolTrace(multi, { maxTools: 10, outChars: 40 });
  check('araç izi: argüman ve sonuç taşınır',
    trace.includes('bash(command=npm test) → HATA: 2 test başarısız ayrıntı'), JSON.stringify(trace));
  check('araç izi: başlık ve satır biçimi',
    trace.startsWith('[bu turda çalışan araçlar (eskiden yeniye):') && trace.includes('\n- read_file'), JSON.stringify(trace.slice(0, 90)));
  check('araç izi: boş tur → boş dize', ctx.toolTrace({ timeline: [] }) === '');

  const long = ctx.toolTrace({ timeline: [{ kind: 'tool', name: 'bash', args: {}, status: 'ok', output: 'x'.repeat(500) }] }, { outChars: 20 });
  check('araç izi: sonuç kırpılır', long.includes('x'.repeat(20) + '…') && !long.includes('x'.repeat(21)), JSON.stringify(long));
}

// ── 2. Geçmiş kurulumu ─────────────────────────────────────────────────────

{
  const msgs = [
    { role: 'user', content: 'ilk görev' },
    { role: 'assistant', content: '', timeline: [{ kind: 'text', text: 'kısmi iş' }, { kind: 'tool', name: 'glob', args: '{"pattern":"**/*.js"}', status: 'ok', output: '12 dosya' }] },
    { role: 'assistant', content: 'kopya', meta: { consumed: true } },
    { role: 'user', content: '', attachments: [{ id: 'a1', name: 'notlar.txt' }] },
    { role: 'user', content: 'devam' },
  ];
  const h = ctx.buildHistory(msgs, { exclude: null });
  check('geçmiş: görev (son kullanıcı mesajı) tarihçeye konmaz', !h.some((m) => m.content === 'devam'), JSON.stringify(h.map((m) => m.content.slice(0, 30))));
  check('geçmiş: sıra korunur (kullanıcı → asistan → kullanıcı)',
    h.map((m) => m.role).join(',') === 'user,assistant,user', h.map((m) => m.role).join(','));
  check('geçmiş: durdurulan tur (content boş) DÜŞMEZ — metin aynası taşınır',
    h.some((m) => m.role === 'assistant' && m.content.includes('kısmi iş')),
    JSON.stringify(h.map((m) => m.content.slice(0, 40))));
  check('geçmiş: en yeni asistan turu ayrıntılı araç izini taşır',
    h.some((m) => m.content.includes('glob(pattern=**/*.js) → ok')), JSON.stringify(h.map((m) => m.content.slice(0, 80))));
  check('geçmiş: tüketilmiş kopya atlanır', !h.some((m) => m.content === 'kopya'), JSON.stringify(h));
  check('geçmiş: metinsiz ek mesajı ek adıyla taşınır',
    h.some((m) => m.role === 'user' && m.content === '[ekler: notlar.txt]'), JSON.stringify(h));
  check('geçmiş: exclude edilen mesaj tarihçeye girmez', (() => {
    const h2 = ctx.buildHistory(msgs, { exclude: msgs[1] });
    return !h2.some((m) => m.content.includes('kısmi iş'));
  })());

  // Ardışık aynı-rol mesajları (içeriksiz düşen turların bıraktığı diziler)
  // tek mesaja iner: katı roller-değişmeli uçlar bunu 400 ile reddeder.
  const dup = ctx.buildHistory([
    { role: 'user', content: 'birinci' },
    { role: 'user', content: 'ikinci' },
    { role: 'assistant', content: 'yanıt' },
    { role: 'assistant', content: 'ikinci yanıt' },
    { role: 'user', content: 'görev' },
  ], {});
  check('geçmiş: ardışık aynı-rol mesajları birleşir (roller değişmeli)',
    dup.map((m) => m.role).join(',') === 'user,assistant' && /birinci[\s\S]*ikinci/.test(dup[0].content) && /yanıt[\s\S]*ikinci yanıt/.test(dup[1].content),
    JSON.stringify(dup.map((m) => m.role + ':' + m.content.slice(0, 30))));

  // Bütçe: eskiler düşer, en yeni bağlam kalır (geçmiş değişmeli kurulur —
  // ardışık aynı rol tek mesaja iner, tek mesaj bütçesi testi bozardı).
  const many = [];
  for (let i = 0; i < 40; i++) {
    many.push({ role: 'user', content: 'U' + i + ' ' + 'x'.repeat(400) });
    many.push({ role: 'assistant', content: 'A' + i + ' ' + 'y'.repeat(400) });
  }
  many.push({ role: 'user', content: 'görev' });
  const hb = ctx.buildHistory(many, { budgetChars: 5000, turnChars: 12000 });
  check('bütçe: toplam sınır aşılmaz', hb.reduce((s, m) => s + m.content.length, 0) <= 5000, String(hb.reduce((s, m) => s + m.content.length, 0)));
  check('bütçe: en yeni turlar korunur', hb[hb.length - 1].content.startsWith('A39'), hb[hb.length - 1].content.slice(0, 12));
  check('bütçe: eskiler düşer', !hb.some((m) => m.content.startsWith('U0 ')), String(hb.length));

  const clipped = ctx.buildHistory([{ role: 'assistant', content: 'BAŞ' + 'z'.repeat(20000) + 'SON' }], { turnChars: 1000, budgetChars: 5000 });
  check('tek mesaj tavanı: baş ve son korunur (orta kırpılır)',
    clipped[0].content.startsWith('BAŞ') && clipped[0].content.endsWith('SON') && clipped[0].content.includes('kısaltıldı'),
    clipped[0].content.slice(0, 20) + ' … ' + clipped[0].content.slice(-12));
}

// ── 3. "Devam" bağlamı (kabul senaryosu) ───────────────────────────────────
//
// Kullanıcının yaşadığı durum: coder koşusu durduruldu → metin yalnız
// timeline'da, `content` boş. "Devam et" denince model ne yaptığını görmeli.

{
  const stopped = {
    role: 'assistant', content: '',
    timeline: [
      { kind: 'text', text: 'store.js dosyasını okudum.' },
      { kind: 'tool', name: 'read_file', args: '{"path":"desktop/providers/store.js"}', status: 'ok', output: '…sanitizeModels…' },
      { kind: 'tool', name: 'edit_file', args: '{"path":"desktop/providers/store.js"}', status: 'ok', output: 'değişiklik uygulandı' },
      { kind: 'text', text: 'Şimdi testleri koşuyorum.' },
      { kind: 'tool', name: 'bash', args: '{"command":"npm run check:providers"}', status: 'ok', output: '21 kontrol geçti' },
    ],
  };
  const c = ctx.continueContext(stopped);
  check('devam: yazılan metin bağlama girer',
    c.includes('store.js dosyasını okudum.') && c.includes('Şimdi testleri koşuyorum.'), JSON.stringify(c.slice(0, 120)));
  check('devam: araç izi (yol/komut/sonuç) bağlama girer',
    c.includes('read_file(path=desktop/providers/store.js) → ok') && c.includes('bash(command=npm run check:providers) → ok: 21 kontrol geçti'),
    JSON.stringify(c.slice(0, 400)));
  check('devam: boş tur → boş bağlam', ctx.continueContext({ role: 'assistant', content: '', timeline: [] }) === '');
}

// ── 4. Yerel ajan döngüsü: geçmiş penceresi ───────────────────────────────
//
// Eski pencere son 8 mesajdı; coder sohbetinde önceki turlar modele hiç
// ulaşmıyordu. Şimdi istemci geçmişi olduğu gibi geçmeli (güvenlik tavanı
// içinde) ve görev EN SONDA yer almalı.

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const textFrame = (t) => ({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] });

/** Mock uç: tek istek yanıtlar, gövdeyi kaydeder (agentprompt-check ile aynı düzen). */
async function runMockAgent({ task, history }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { requests.push(JSON.parse(raw)); } catch { requests.push(null); }
      // Connection: close — keep-alive soketi kapatma yarışı Windows'ta
      // libuv assertion'ı tetikliyor (iki ardışık mock koşuda üreme noktası).
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
      res.write(sse(textFrame('bitti')));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  await runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }] },
    request: { model: 'mock-model', task, workspace: path.join(here, '..'), mode: 'plan', history },
    signal: null,
    emit: () => {},
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  return { requests, sent: ((requests[0] && requests[0].messages) || []).filter((m) => m.role !== 'system') };
}

const history = [];
for (let i = 0; i < 10; i++) {
  history.push({ role: 'user', content: 'eski kullanıcı ' + i });
  history.push({ role: 'assistant', content: '[araçlar: bash] iş ' + i + ' tamam' });
}
const first = await runMockAgent({ task: 'şimdi devam', history });
const nonSystem = first.sent;
check('yerel döngü: 8 mesajlık pencere kalktı (20 geçmiş mesajı ulaşır)',
  nonSystem.length === 21, 'gelen=' + nonSystem.length + ' roller=' + nonSystem.map((m) => m.role[0]).join(''));
check('yerel döngü: en eski tur modele ulaşır', nonSystem.some((m) => m.content === 'eski kullanıcı 0'));
check('yerel döngü: görev en sonda', nonSystem[nonSystem.length - 1].content === 'şimdi devam', JSON.stringify(nonSystem[nonSystem.length - 1]));
check('yerel döngü: araç özetleri bağlamda taşınır', nonSystem.some((m) => m.content.includes('[araçlar: bash] iş 9 tamam')));

// Geçmiş kullanıcı mesajıyla bitiyorsa görev onunla BİRLEŞİR: ardışık iki
// `user` mesajı katı roller-değişmeli uçlarda 400 demektir.
const second = await runMockAgent({
  task: 'yeni görev',
  history: [{ role: 'user', content: 'eski soru' }, { role: 'assistant', content: 'eski yanıt' }, { role: 'user', content: 'peki' }],
});
const sent2 = second.sent;
check('yerel döngü: geçmiş user ile bitiyorsa görev birleşir (ardışık user yok)',
  sent2.map((m) => m.role).join(',') === 'user,assistant,user' && sent2[2].content === 'peki\n\nyeni görev',
  JSON.stringify(sent2.map((m) => m.role + ':' + m.content.slice(0, 24))));

console.log('');
console.log(failures === 0 ? `TÜMÜ GEÇTİ (${checks} kontrol)` : `${failures}/${checks} KONTROL BAŞARISIZ`);
process.exit(failures === 0 ? 0 : 1);
