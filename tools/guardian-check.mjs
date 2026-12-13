#!/usr/bin/env node
// reMona — guardian onay denetçisi kapısı (ağsız çekirdek + sahte uçla uçtan uca).
//
// KAPSAM (Faz 1 · Codex `guardian-approvals` eşi):
//   1) ayar normalizasyonu (varsayılan AÇIK, model boş, zaman aşımı sınırları)
//   2) hedef çıkarma (bash / patch / dosya / MCP) + imza kararlılığı
//   3) istem kurucu (kırpma, alan taşıma, JSON sözleşmesi)
//   4) karar ayrıştırma (katı JSON, metin içinde JSON, bozuk yanıt → null)
//   5) denetim: allow / warn / deny, zaman aşımı → ASK (fail-closed)
//   6) karar: deny → ask (elevated), itiraz → allow (overridden)
//   7) itiraz defteri: ekle/ara, yineleme, tavan
//   8) uçtan uca: GERÇEK HTTP çağrısıyla sahte uçtan deny okunur
//   9) kablolama: agent.js kapısı, gateway meta, renderer rozeti/düğmesi
//
// NEGATİF TEST: deny sonrası effect 'allow' olursa; zaman aşımı 'allow'a
// düşerse; kural-allow yolu denetlenirse; itiraz defteri yok sayılırsa düşer.
//
// Kullanım: node tools/guardian-check.mjs        (bitince PASS/FAIL)

'use strict';

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const G = require(path.join(appDir, 'providers', 'guardian.js'));

const results = [];
const check = (name, cond, detail) => results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });

// ── 1. ayar ─────────────────────────────────────────────────────────────────
{
  const d = G.normalizeSettings(undefined);
  check('ayar: varsayılan AÇIK', d.enabled === true);
  check('ayar: varsayılan model boş (koşunun modeli)', d.model === '');
  check('ayar: varsayılan zaman aşımı 6000 ms', d.timeoutMs === 6000, d.timeoutMs);

  check('ayar: enabled:false kapatır', G.normalizeSettings({ enabled: false }).enabled === false);
  check('ayar: "false" metni kapatmaz (yalnız boolean)', G.normalizeSettings({ enabled: 'false' }).enabled === true);

  const lo = G.normalizeSettings({ timeout_ms: 1 }).timeoutMs;
  const hi = G.normalizeSettings({ timeout_ms: 999999 }).timeoutMs;
  check('ayar: zaman aşımı alt sınır', lo === G.MIN_TIMEOUT_MS, lo);
  check('ayar: zaman aşımı üst sınır', hi === G.MAX_TIMEOUT_MS, hi);
  check('ayar: bozuk zaman aşımı alt sınıra düşer', G.normalizeSettings({ timeout_ms: 'abc' }).timeoutMs === G.MIN_TIMEOUT_MS);

  const desc = G.describe({});
  check('ayar: describe anahtarı + etiket', desc.key === 'guardian' && typeof desc.label === 'string' && desc.label.length > 3);
  check('ayar: toStorePatch enabled', G.toStorePatch('enabled', false) && G.toStorePatch('enabled', false).guardian.enabled === false);
  check('ayar: toStorePatch geçersiz anahtar null', G.toStorePatch('nope', true) === null);
}

// ── 2. hedef + imza ─────────────────────────────────────────────────────────
{
  check('hedef: bash komutu', G.targetOf('bash', { command: 'npm test' }) === 'npm test');
  check('hedef: dosya yolu', G.targetOf('write_file', { path: 'src/a.js' }) === 'src/a.js');
  check('hedef: patch ilk dosya', G.targetOf('patch', { patch_text: '*** Begin Patch\n*** Update File: src/b.js\n@@\n-x\n+y\n*** End Patch' }) === 'src/b.js');
  check('hedef: MCP ilk dize argümanı', G.targetOf('mcp__chrome__click', { selector: '#go' }) === '#go');
  check('hedef: bilinmeyen araç boş', G.targetOf('read_file', { path: 'a' }) === 'a' && G.targetOf('x', {}) === '');

  const s1 = G.signature({ tool: 'bash', args: { command: 'npm test' }, workspace: 'C:/w' });
  const s2 = G.signature({ tool: 'bash', args: { command: 'npm test' }, workspace: 'C:/w' });
  const s3 = G.signature({ tool: 'bash', args: { command: 'npm test' }, workspace: 'C:/other' });
  const s4 = G.signature({ tool: 'bash', args: { command: 'rm -rf /' }, workspace: 'C:/w' });
  check('imza: aynı eylem aynı imza', s1 === s2, s1);
  check('imza: çalışma alanı imzayı değiştirir', s1 !== s3);
  check('imza: hedef imzayı değiştirir', s1 !== s4);
  check('imza: 16 karakter hex', /^[0-9a-f]{16}$/.test(s1), s1);
}

// ── 3. istem ────────────────────────────────────────────────────────────────
{
  const msgs = G.buildMessages({ tool: 'bash', args: { command: 'x'.repeat(4000) }, category: 'terminal', workspace: 'C:/w', mode: 'full' });
  check('istem: iki mesaj (system + user)', Array.isArray(msgs) && msgs.length === 2);
  check('istem: sistem JSON sözleşmesi istiyor', msgs[0].content.includes('{"verdict"'));
  check('istem: kategori + çalışma alanı taşınır', msgs[1].content.includes('kategori: terminal') && msgs[1].content.includes('C:/w'));
  check('istem: argüman kırpılır (2000 + işaret)', msgs[1].content.includes('kırpıldı') && msgs[1].content.length < 2600, msgs[1].content.length);
}

// ── 4. ayrıştırma ───────────────────────────────────────────────────────────
{
  const a = G.parseVerdict('{"verdict":"deny","reasons":["disk biçimlendirme"]}');
  check('ayrıştırma: düz JSON deny', a && a.verdict === 'deny' && a.reasons[0] === 'disk biçimlendirme');

  const b = G.parseVerdict('Kararım: {"verdict":"warn","reasons":["ağ indirmesi"]} — umarım yardımcı olur.');
  check('ayrıştırma: metin içinde JSON', b && b.verdict === 'warn');

  check('ayrıştırma: bilinmeyen karar null', G.parseVerdict('{"verdict":"belki"}') === null);
  check('ayrıştırma: boş metin null', G.parseVerdict('') === null && G.parseVerdict(null) === null);

  const c = G.parseVerdict('{"verdict":"deny","reason":"tek gerekçe alanı"}');
  check('ayrıştırma: reason (tekil) alanı kabul', c && c.reasons[0] === 'tek gerekçe alanı');

  const many = G.parseVerdict(JSON.stringify({ verdict: 'warn', reasons: ['1', '2', '3', '4', '5'] }));
  check('ayrıştırma: gerekçe en fazla 3', many && many.reasons.length === 3, many && many.reasons.length);

  const long = G.parseVerdict(JSON.stringify({ verdict: 'deny', reasons: ['y'.repeat(500)] }));
  check('ayrıştırma: gerekçe kırpılır', long && long.reasons[0].length <= 200, long && long.reasons[0].length);

  const broken = G.parseVerdict('{"verdict":"deny","reasons":["kesik');
  check('ayrıştırma: kesik JSON kurtarılır', broken && broken.verdict === 'deny' && broken.reasons.length === 1);
}

// ── 5. denetim (enjekte model çağrısı) ──────────────────────────────────────
async function unitReview() {
  const okAllow = await G.review({
    tool: 'write_file', args: { path: 'a.js' }, category: 'edits', workspace: 'C:/w', mode: 'full',
    timeoutMs: 500, complete: async () => '{"verdict":"allow","reasons":["normal düzenleme"]}',
  });
  check('denetim: allow geçer', okAllow.verdict === 'allow' && okAllow.error === '', JSON.stringify(okAllow));

  const deny = await G.review({
    tool: 'bash', args: { command: 'format C:' }, category: 'terminal', workspace: 'C:/w', mode: 'full',
    timeoutMs: 500, complete: async () => '{"verdict":"deny","reasons":["disk biçimlendirme"]}',
  });
  check('denetim: deny okunur', deny.verdict === 'deny' && deny.reasons[0] === 'disk biçimlendirme');

  const unparsable = await G.review({
    tool: 'bash', args: { command: 'x' }, category: 'terminal', workspace: 'C:/w', mode: 'full',
    timeoutMs: 500, complete: async () => 'bilemedim',
  });
  check('denetim: çözümlenemez yanıt ASK (fail-closed)', unparsable.verdict === 'ask' && unparsable.error === 'unparsable', JSON.stringify(unparsable));

  const thrown = await G.review({
    tool: 'bash', args: { command: 'x' }, category: 'terminal', workspace: 'C:/w', mode: 'full',
    timeoutMs: 500, complete: async () => { throw new Error('ağ koptu'); },
  });
  check('denetim: hata ASK', thrown.verdict === 'ask' && thrown.error === 'error');

  // Zaman aşımı: complete iptal sinyaline uyar, süre dolunca reddeder.
  const t0 = Date.now();
  const timed = await G.review({
    tool: 'bash', args: { command: 'x' }, category: 'terminal', workspace: 'C:/w', mode: 'full',
    timeoutMs: G.MIN_TIMEOUT_MS,
    complete: ({ signal }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve('{"verdict":"allow"}'), 5000);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); });
    }),
  });
  const spent = Date.now() - t0;
  check('denetim: zaman aşımı ASK (allow DEĞİL)', timed.verdict === 'ask' && timed.error === 'timeout', JSON.stringify(timed));
  check('denetim: zaman aşımı erken döner (<3 sn)', spent < 3000, spent + ' ms');

  const noComplete = await G.review({
    tool: 'bash', args: { command: 'x' }, category: 'terminal', workspace: 'C:/w', timeoutMs: 500, complete: null,
  });
  check('denetim: model çağrısı yoksa ASK', noComplete.verdict === 'ask' && noComplete.error === 'no-complete');
}

// ── 6. karar ────────────────────────────────────────────────────────────────
{
  const allow = G.decide({ verdict: 'allow', reasons: [] }, false);
  check('karar: allow → allow/via guardian', allow.effect === 'allow' && allow.via === 'guardian');
  const warn = G.decide({ verdict: 'warn', reasons: ['geniş silme'] }, false);
  check('karar: warn → allow (dururmaz)', warn.effect === 'allow' && warn.guardian.verdict === 'warn');
  const deny = G.decide({ verdict: 'deny', reasons: ['sır sızdırma'] }, false);
  check('karar: deny → ASK (elevated)', deny.effect === 'ask' && deny.guardian.elevated === true);
  const overridden = G.decide({ verdict: 'deny', reasons: ['sır sızdırma'] }, true);
  check('karar: deny + itiraz → allow (overridden)', overridden.effect === 'allow' && overridden.guardian.overridden === true);
  const ask = G.decide({ verdict: 'ask', reasons: ['kararsız'] }, false);
  check('karar: ask → ask (fail-closed işareti)', ask.effect === 'ask' && ask.guardian.failClosed === true);
  const junk = G.decide({ verdict: 'saçma' }, false);
  check('karar: geçersiz karar ASK', junk.effect === 'ask' && junk.guardian.verdict === 'ask');
}

// ── 7. itiraz defteri ───────────────────────────────────────────────────────
{
  const sig = 'abc123abc123abc1';
  let list = G.normalizeOverrides(null);
  check('defter: boş normalizesi', Array.isArray(list) && list.length === 0);
  check('defter: başta kayıt yok', G.hasOverride(list, sig) === false);

  list = G.addOverride(list, { sig, tool: 'bash', target: 'npm test', workspace: 'C:/w', at: 1 });
  check('defter: kayıt eklendi', list.length === 1 && G.hasOverride(list, sig) === true);

  list = G.addOverride(list, { sig, tool: 'bash', target: 'npm test', workspace: 'C:/w', at: 2 });
  check('defter: aynı imza yinelenmez', list.length === 1);
  check('defter: son kayıt kazanır', list[0].at === 2, list[0].at);

  const flood = Array.from({ length: G.MAX_OVERRIDES + 25 }, (_, i) => ({ sig: 's' + i, tool: 'bash', target: 't' + i, workspace: 'C:/w', at: i }));
  const capped = G.addOverride(flood, { sig: 'last', tool: 'bash', target: 'x', workspace: 'C:/w', at: 99 });
  check('defter: tavan uygulanır', capped.length === G.MAX_OVERRIDES, capped.length);
  check('defter: tavan son kaydı korur', capped[capped.length - 1].sig === 'last');
  check('defter: bozuk kayıtsız imza atlanır', G.normalizeOverrides([{ sig: '' }, null, 5]).length === 0);
}

// ── 8. uçtan uca: gerçek HTTP + sahte uç ────────────────────────────────────
async function e2e() {
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seen.push({ url: (req.url || '').split('?')[0], headers: req.headers, body: raw });
      let body = {};
      try { body = JSON.parse(raw); } catch { /* boş */ }
      const userText = body && Array.isArray(body.messages) ? String(body.messages[1] && body.messages[1].content || '') : '';
      // Sahte denetçi: tehlikeli komut → deny, diğerleri → allow.
      const verdict = /format|rd \/s|del \/f/i.test(userText) ? 'deny' : 'allow';
      const content = JSON.stringify({ verdict, reasons: verdict === 'deny' ? ['yıkıcı komut'] : ['rutin'] });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content } }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  // agent.js'teki guardianComplete ile aynı sözleşme: OpenAI uyumlu,
  // akışsız, `choices[0].message.content` okunur.
  // `fetch` YERİNE `http.request`: undici'nin keep-alive soketi süreç çıkışında
  // libuv kapanış iddiasını düşürüyordu (Windows, exit 3221226505). `agent:false`
  // her istekte yeni bağlantı açar ve iş bitince soket kalmaz.
  const postJson = (payload, signal) => new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = http.request({
      hostname: '127.0.0.1', port, path: '/chat/completions', method: 'POST', agent: false,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Authorization: 'Bearer test-key',
      },
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('guardian HTTP ' + res.statusCode));
        try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    if (signal) signal.addEventListener('abort', () => req.destroy(new Error('aborted')), { once: true });
    req.end(body);
  });

  const complete = async ({ messages, model, signal, maxTokens }) => {
    const j = await postJson({ model: model || 'guardian-test', messages, max_tokens: maxTokens, stream: false }, signal);
    return String((j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '');
  };

  try {
    const dangerous = await G.review({
      tool: 'bash', args: { command: 'format C: /q' }, category: 'terminal', workspace: 'C:/w', mode: 'full',
      model: 'guardian-test', timeoutMs: 3000, complete,
    });
    check('uçtan uca: deny gerçek HTTP üzerinden okunur', dangerous.verdict === 'deny', JSON.stringify(dangerous));

    const harmless = await G.review({
      tool: 'bash', args: { command: 'npm test' }, category: 'terminal', workspace: 'C:/w', mode: 'full',
      model: 'guardian-test', timeoutMs: 3000, complete,
    });
    check('uçtan uca: allow gerçek HTTP üzerinden okunur', harmless.verdict === 'allow', JSON.stringify(harmless));

    const req0 = seen[0];
    check('uçtan uca: istek /chat/completions yoluna gider', req0 && req0.url === '/chat/completions', req0 && req0.url);
    check('uçtan uca: istek guardian istemini taşır', req0 && req0.body.includes('ikinci göz'));
    check('uçtan uca: istek akışsız (stream:false)', req0 && req0.body.includes('"stream":false'));
    check('uçtan uca: model adı taşınır', req0 && req0.body.includes('guardian-test'));

    // Akış: deny → ask; itiraz defteri → ikinci kez sorulmaz.
    const sig = G.signature({ tool: 'bash', args: { command: 'format C: /q' }, workspace: 'C:/w' });
    let overrides = G.normalizeOverrides(null);
    const first = G.decide(dangerous, G.hasOverride(overrides, sig));
    check('uçtan uca: deny ilk seferde kullanıcıya sorar', first.effect === 'ask');
    overrides = G.addOverride(overrides, { sig, tool: 'bash', target: 'format C: /q', workspace: 'C:/w', at: Date.now() });
    const second = G.decide(await G.review({
      tool: 'bash', args: { command: 'format C: /q' }, category: 'terminal', workspace: 'C:/w', mode: 'full',
      timeoutMs: 3000, complete,
    }), G.hasOverride(overrides, sig));
    check('uçtan uca: itiraz sonrası aynı eylem geçer', second.effect === 'allow' && second.guardian.overridden === true);
  } finally {
    // Windows'ta hâlâ açık keep-alive soketi varken kapanan sunucu, çıkışta
    // libuv kapanış iddiasını düşürür (exit 3221226505). Önce bağlantılar
    // kesilir, sonra kapanış beklenir.
    try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch { /* yoksay */ }
    await new Promise((resolve) => { try { server.close(() => resolve()); } catch { resolve(); } });
  }
}

// ── 9. kablolama (kaynak sözleşmesi) ────────────────────────────────────────
function read(rel) {
  try { return fs.readFileSync(path.join(appDir, rel), 'utf8'); } catch { return ''; }
}
{
  const agent = read('providers/agent.js');
  check('kablolama: agent guardian modülünü yükler', agent.includes("require('./guardian')"));
  check('kablolama: guardian YALNIZ kategori yolunda', agent.includes('if (!denied && autoCategory && guardianCfg.enabled'));
  check('kablolama: plan modunda çağrılmaz', agent.includes("guardianCfg.enabled && mode !== 'plan'"));
  check('kablolama: itiraz defteri okunur', agent.includes('guardianLib.hasOverride(guardianOverrides, guardianSig)'));
  check('kablolama: itiraz yazılır (guardian-overrides.json)', agent.includes("GUARDIAN_FILE = 'guardian-overrides.json'"));
  check('kablolama: yükseltme onay kartına taşınır', agent.includes('guardian: guardianEscalated || undefined'));
  check('kablolama: warn olayı yayınlanır', agent.includes("emit('guardian_warn'"));

  const gw = read('providers/gateway.js');
  check('kablolama: gateway kart meta guardian taşır', gw.includes('guardian: meta && meta.guardian ? meta.guardian : null'));
  check('kablolama: gateway guardian_override okur', gw.includes('guardian_override: body.guardian_override === true'));
  check('kablolama: gateway karar nesnesi itirazı taşır', gw.includes('guardianOverride: allow && !!(decision && decision.guardian_override === true)'));

  const app = read('renderer/app.js');
  check('kablolama: istek gövdesi guardian ayarı taşır', app.includes('guardian: {') && app.includes('enabled: !state.config.guardian'));
  check('kablolama: kart itiraz düğmesi', app.includes('data-approval-override="1"'));
  check('kablolama: itiraz gönderilir', app.includes('guardian_override: override === true'));
  check('kablolama: warn satırı çizilir', app.includes("case 'guardian_warn'") && app.includes('gx-line'));

  const html = read('renderer/index.html');
  check('kablolama: ayar kutusu var', html.includes('id="inGuardian"') && html.includes('id="inGuardianModel"'));

  const css = read('renderer/styles.css');
  check('kablolama: rozet + satır stilleri', css.includes('.ac-guardian') && css.includes('.gx-line'));
}

await unitReview();
await e2e();

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '  ok  ' : ' FAIL '} ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
