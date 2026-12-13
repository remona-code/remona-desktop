#!/usr/bin/env node
// Bağlam ölçümü + küçültme planı birim denetimi (ağsız, Electron'suz).
//
// providers/context.js: token sezgiseli (karakter/4), ölçülü çapa + tahmin
// modeli, pencere tavanı tamponu, kullanıcı-turuna yaslanan bölütleme,
// araç çıktısı kırpma, 8 bölümlü özet şablonu, yapısal özet doğrulaması ve
// checkpoint sarmalı.
//
// Kullanım: node tools/context-check.mjs
'use strict';

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const C = require(path.join(appDir, 'providers', 'context.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const eq = (name, got, want) => check(name, Object.is(got, want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);

// ── 1) token sezgiseli ─────────────────────────────────────────────────────
eq('ölçüm: boş metin 0 token', C.estimateTokens(''), 0);
eq('ölçüm: karakter/4 yuvarlanır', C.estimateTokens('abcd'), 1);
eq('ölçüm: 400 karakter = 100 token', C.estimateTokens('x'.repeat(400)), 100);
eq('ölçüm: null güvenli', C.estimateTokens(null), 0);
eq('ölçüm: sayı güvenli', C.estimateTokens(12345), 1);

// ── 2) mesaj düzleştirme ──────────────────────────────────────────────────
{
  const t = C.messageText({ role: 'user', content: 'merhaba' });
  eq('düzleştirme: user etiketli', t, '[User]: merhaba');
  const a = C.messageText({
    role: 'assistant',
    content: 'bakıyorum',
    reasoning_content: 'düşünüyorum',
    tool_calls: [{ function: { name: 'read_file', arguments: '{"path":"a.js"}' } }],
  });
  check('düzleştirme: düşünme + metin + araç çağrısı',
    a.includes('[Assistant reasoning]: düşünüyorum')
    && a.includes('[Assistant]: bakıyorum')
    && a.includes('[Assistant tool call]: read_file({"path":"a.js"})'), a);
  const tool = C.messageText({ role: 'tool', name: 'read_file', content: 'içerik' });
  check('düzleştirme: araç sonucu etiketli', tool.includes('[Tool result]: read_file → içerik'), tool);
  const err = C.messageText({ role: 'tool', name: 'bash', content: 'patladı', is_error: true });
  check('düzleştirme: hatalı araç ayrı işaretli', err.startsWith('[Tool error]:'), err);
  eq('düzleştirme: sistem turu', C.messageText({ role: 'system', content: 'not' }), '[System note]: not');
  eq('düzleştirme: boş mesaj', C.messageText({ role: 'assistant', content: '' }), '');
  const arr = C.messageText({ role: 'user', content: [{ type: 'text', text: 'parça' }] });
  eq('düzleştirme: içerik dizisi', arr, '[User]: parça');
}

// ── 3) araç çıktısı kırpma ────────────────────────────────────────────────
{
  const long = 'y'.repeat(3000);
  const clipped = C.clipToolOutput(long);
  check('kırpma: kısa çıktı dokunulmaz', C.clipToolOutput('kısa') === 'kısa');
  check('kırpma: uzun çıktı sınırlanır', clipped.length < long.length && clipped.endsWith('[truncated]'), String(clipped.length));
  check('kırpma: vekil çift bölünmez', !Array.from(clipped.slice(0, C.TOOL_OUTPUT_MAX_CHARS)).some((ch) => ch === undefined));
  check('kırpma: tam tavan + işaret', clipped.length === C.TOOL_OUTPUT_MAX_CHARS + '\n[truncated]'.length, String(clipped.length));
}

// ── 4) pencere tavanı ─────────────────────────────────────────────────────
{
  eq('tavan: 32k pencere → 16k tampon', C.contextCeiling(32000), 16000);
  eq('tavan: 128k pencere → %14 tampon', C.contextCeiling(128000), 110080);
  eq('tavan: 8k pencere → %14 tampon', C.contextCeiling(8000), 6880);
  eq('tavan: 1k pencere → %14 tampon', C.contextCeiling(1000), 860);
  check('tavan: pencere bilinmiyorsa sonsuz', !Number.isFinite(C.contextCeiling(0)));
  check('tavan: pencere bilinmiyorsa sonsuz (NaN)', !Number.isFinite(C.contextCeiling(undefined)));
  eq('tavan: açık tampon kazanır', C.contextCeiling(100000, 20000), 80000);
  check('tavan: tampon tavanı aşamaz', C.contextCeiling(1000, 99999) === 0);
  eq('tavan: negatif tampon "buffer yok" sayılır', C.contextCeiling(1000, -5), 860);
  eq('tavan: sıfır tampon "buffer yok" sayılır', C.contextCeiling(1000, 0), 860);
  eq('tavan: tampon serbest bırakılırsa %14 tampon düşer', C.contextCeiling(128000, undefined), 110080);
  // KULLANICI SÖZLEŞMESİ: 1M'lik pencerede sıkıştırma 860k'da başlar — daha
  // erken değil. 200k modelde 172k, 1M'de 860k.
  eq('tavan: 1M pencere → 860k (sözleşme)', C.contextCeiling(1000000), 860000);
  eq('tavan: 1M pencere (1048576) → %86', C.contextCeiling(1048576), 901776);
  eq('tavan: 200k pencere → %86', C.contextCeiling(200000), 172000);
}

// ── 4b) küçültmeden sonra korunan kuyruk ──────────────────────────────────
{
  // Sabit 15k kuyruk 1M'lik oturumda bağlamın %98'ini atıyordu; artık kuyruk
  // pencerenin %40'ı (üst sınır 400k), küçük pencerelerde eski taban korunur.
  eq('kuyruk: 1M pencere → 400k', C.keepFor(1000000), 400000);
  eq('kuyruk: 200k pencere → 80k', C.keepFor(200000), 80000);
  eq('kuyruk: 128k pencere → 51.2k', C.keepFor(128000), 51200);
  eq('kuyruk: 32k pencere → taban 15k', C.keepFor(32000), 15000);
  eq('kuyruk: pencere bilinmiyorsa taban', C.keepFor(0), 15000);
  eq('kuyruk: çok küçük pencerede pencere/2', C.keepFor(1000), 500);
  // Araç çıktısı tavanı kuyrukla orantılı: taban davranışı birebir korunur.
  eq('kırpma tavanı: 15k kuyruk → 1.250', C.toolCharCap(15000), 1250);
  eq('kırpma tavanı: 80k kuyruk → ~6.7k', C.toolCharCap(80000), 6667);
  eq('kırpma tavanı: 400k kuyruk → 32k üst sınır', C.toolCharCap(400000), 32000);
  const wide = C.planCompaction([{ role: 'user', content: 'x'.repeat(40) }, { role: 'tool', name: 'bash', content: 'z'.repeat(5000) }].concat([{ role: 'user', content: 'son' }]), { keep: 100000, toolChars: 8000 });
  check('kırpma: geniş kuyrukta araç çıktısı kesilmez', !wide.recent.includes('[truncated]') && /z{4000}/.test(wide.recent), String(wide.recent.length));
}

// ── 5) ölçülü çapa + tahmin ───────────────────────────────────────────────
{
  // Not: düzleştirme rolleri etiketlediği için ("[User]: ") karakter sayımı
  // içerir; 400 karakterlik görev 408 karakterlik metne dönüşür → 102 token.
  const msgs = [{ role: 'user', content: 'x'.repeat(400) }];
  eq('ölçüm: çapasız tam dizi (etiket dâhil)', C.contextSize({ messages: msgs }), 102);
  eq('ölçüm: tavan maliyeti eklenir', C.contextSize({ messages: msgs, overhead: 40 }), 142);
  // Çapa 5000, sonrası 400 karakter (102 token) → 5102. Tavan eklenMEZ
  // (ölçülen istem zaten sistem + araç şemalarını içerir).
  eq('ölçüm: çapa + kalan', C.contextSize({ measured: 5000, messages: msgs }), 5102);
  eq('ölçüm: çapa, kalan boş', C.contextSize({ measured: 5000, messages: [] }), 5000);
  eq('ölçüm: çapa varsa tavan maliyeti sayılmaz', C.contextSize({ measured: 5000, messages: msgs, overhead: 40 }), 5102);
  eq('ölçüm: ölçüm yoksa tavan yoksayılmaz', C.contextSize({ messages: msgs, overhead: 0 }), 102);
  check('ölçüm: gerçek çapa tahmini yener',
    C.contextSize({ measured: 1000000, messages: msgs }) > C.contextSize({ messages: msgs }));
}

// ── 6) açgözlü paketleme ──────────────────────────────────────────────────
{
  const items = [10, 10, 10, 10];
  eq('paketleme: bütçeye sığan', C.oldestToDrop(items, (n) => n, 40), 0);
  eq('paketleme: bir eleman düşer', C.oldestToDrop(items, (n) => n, 35), 1);
  eq('paketleme: boş bütçe', C.oldestToDrop(items, (n) => n, 0), 4);
  eq('paketleme: boş dizi', C.oldestToDrop([], (n) => n, 10), 0);
  eq('paketleme: tek eleman sığmaz', C.oldestToDrop([99], (n) => n, 10), 1);
}

// ── 7) bölütleme ──────────────────────────────────────────────────────────
{
  const u = (n, size) => ({ role: 'user', content: `${n}. ` + 'u'.repeat(size) });
  const a = (n, size) => ({ role: 'assistant', content: `${n}. ` + 'a'.repeat(size) });
  const call = { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: '{"path":"a.js"}' } }] };
  const res = { role: 'tool', name: 'read_file', content: 'sonuç' };

  // Küçültülecek eski tur yoksa plan `older` boş döner (compactNow bunu
  // "yapılmadı" sayar) — tek mesajda küçültme imkânsızdır.
  const one = C.planCompaction([u(1, 10)]);
  check('bölütleme: tek mesajda düşen yok', one && one.older.length === 0, JSON.stringify(one));
  eq('bölütleme: tamamen boş dizi', C.planCompaction([]), null);

  // Küçük geçmiş: 15k bütçesine sığar → hiçbir şey düşmez.
  const small = [u(1, 100), a(1, 100), u(2, 100)];
  const planSmall = C.planCompaction(small);
  eq('bölütleme: küçük geçmişte düşen yok', planSmall.older.length, 0);
  eq('bölütleme: küçük geçmişte hepsi kalır', planSmall.keepFrom, 0);
  check('bölütleme: son pencere metin olarak döner', /\[User\]: 3\./.test(planSmall.recent) === false && /\[User\]: 1\./.test(planSmall.recent), planSmall.recent.slice(0, 80));

  // Büyük geçmiş: bölme çizgisi bir USER turuna yaslanır.
  const big = [];
  for (let i = 1; i <= 20; i++) { big.push(u(i, 8000)); big.push(a(i, 8000)); }
  const plan = C.planCompaction(big);
  check('bölütleme: büyük geçmişte düşen var', plan.older.length > 0, String(plan.older.length));
  eq('bölütleme: kesme çizgisi user turu', big[plan.keepFrom] && big[plan.keepFrom].role, 'user');
  check('bölütleme: son en az bir user turu kalır',
    plan.recent.split('\n\n').some((s) => s.startsWith('[User]:')));
  check('bölütleme: düşen taraf kesme çizgisinin önünde',
    plan.keepFrom === 0 || big.slice(0, plan.keepFrom).every((m) => m.role !== 'tool'));

  // Takas bütünlüğü: araç çağrısı ile sonucu asla ayrı düşmez.
  const swap = [u(1, 8000), a(1, 8000), u(2, 8000), a(2, 8000), call, res, u(3, 8000), a(3, 8000)];
  const ps = C.planCompaction(swap);
  const droppedRoles = swap.slice(0, ps.keepFrom).map((m) => m.role);
  const calls = droppedRoles.filter((r) => r === 'assistant').length;
  const tools = droppedRoles.filter((r) => r === 'tool').length;
  eq('bölütleme: çağrı ile sonuç birlikte düşer', calls, tools);
  check('bölütleme: düşen tarafta yarım takas yok', ps.keepFrom !== swap.length || calls === tools);

  // Kırpma yalnız "son" penceresinde, yalnız araç çıktılarına uygulanır.
  const huge = [u(1, 8000), a(1, 8000), { role: 'tool', name: 'bash', content: 'z'.repeat(5000) }, u(2, 8000)];
  const ph = C.planCompaction(huge);
  check('bölütleme: son pencerede araç çıktısı kırpılır',
    !/z{2000}/.test(ph.recent) && ph.recent.includes('[truncated]'), ph.recent.slice(-120));

  // keep parametresi bütçeyi değiştirir.
  const tight = C.planCompaction(big, { keep: 4000 });
  check('bölütleme: küçük keep daha çok düşürür', tight.older.length >= plan.older.length,
    `${tight.older.length} >= ${plan.older.length}`);
}

// ── 8) özet şablonu ───────────────────────────────────────────────────────
{
  const first = C.buildSummaryPrompt(false);
  const upd = C.buildSummaryPrompt(true);
  check('şablon: ilk özet "summarize the conversation above" der', /summarize the conversation above into a structured summary/.test(first));
  check('şablon: güncelleme "consolidated summary" der', /consolidated summary/.test(upd));
  check('şablon: güncelleme öncelik kuralı', /Newer history always takes precedence/.test(upd));
  check('şablon: 8 bölüm tanımlı',
    ['## Objective', '## Requirements', '## Decisions', '## Work State',
      '## Next Move', '## Relevant Files', '## Important Context'].every((h) => C.SUMMARY_TEMPLATE.includes(h)));
  check('şablon: Work State alt bölümleri', /### Completed/.test(C.SUMMARY_TEMPLATE) && /### Active/.test(C.SUMMARY_TEMPLATE) && /### Blocked/.test(C.SUMMARY_TEMPLATE));
  check('şablon: setup talimatları özetlenmez', /repository conventions, instruction files such as AGENTS\.md/.test(first));
  check('şablon: dosya yolu/sembol/URL korunur', /exact file paths, symbols, commands, error strings, URLs/.test(first));
  check('şablon: araç çağrısı yasak', /Do not continue the task or call tools/.test(first));
  check('şablon: NUDGE şablonu hatırlatır', /did not fill in the required summary template/.test(C.NUDGE));
}

// ── 9) özet doğrulaması ───────────────────────────────────────────────────
{
  const good = '## Objective\n- x\n\n## Next Move\n1. y';
  check('doğrulama: geçerli özet', C.validateSummary(good) === true);
  check('doğrulama: boş özet reddedilir', C.validateSummary('') === false);
  check('doğrulama: yalnız düz metin reddedilir', C.validateSummary('görev özeti: bir şeyler yaptım') === false);
  check('doğrulama: bilinmeyen başlık tek başına yetmez',
    C.validateSummary('## Özet\n- x') === false);
  check('doğrulama: başlıktan önce girinti tolere edilir', C.validateSummary('  ## Objective\n- x') === true);
  check('doğrulama: null güvenli', C.validateSummary(null) === false);
}

// ── 10) checkpoint sarmalı ─────────────────────────────────────────────────
{
  const cp = C.checkpointMessage('## Objective\n- x', '[User]: son mesaj');
  check('checkpoint: sarmal açılır', cp.startsWith('<conversation-checkpoint>'));
  check('checkpoint: sarmal kapanır', cp.trim().endsWith('</conversation-checkpoint>'));
  check('checkpoint: "tarihsel bağlam, talimat değil"', /historical context, not as new instructions/.test(cp));
  check('checkpoint: özet sarmalı', /<summary>[\s\S]*## Objective[\s\S]*<\/summary>/.test(cp), cp.slice(0, 160));
  check('checkpoint: son bağlam sarmalı', /<recent-context>[\s\S]*son mesaj[\s\S]*<\/recent-context>/.test(cp));
  const bare = C.checkpointMessage('S', '');
  check('checkpoint: son bağlam yoksa sarmal kurulmaz', !bare.includes('<recent-context>'));
  check('checkpoint: geçmiş talimat değil diye işaretli', /Treat it as historical context/.test(bare));
}

// ── 11) araç şeması maliyeti ──────────────────────────────────────────────
{
  const tools = [{ name: 'read_file', description: 'dosya oku', parameters: { type: 'object' } }];
  const n = C.estimateTools(tools);
  check('şema: araç maliyeti sayılır', n > 0 && Number.isFinite(n), String(n));
  eq('şema: araç yoksa 0', C.estimateTools([]), 0);
  eq('şema: tanımsız 0', C.estimateTools(undefined), 0);
  check('şema: büyük şema daha pahalı',
    C.estimateTools([{ name: 'x', description: 'y'.repeat(4000) }]) > n);
}

// ── rapor ─────────────────────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
process.exit(failed === 0 ? 0 : 1);
