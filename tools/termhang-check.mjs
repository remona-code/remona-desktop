#!/usr/bin/env node
// Terminal TAKILMA düzeltmelerinin regresyon denetimi.
//
// NOT (2026-10-21): terminal artık gerçek PTY'de (node-pty) koşuyor. Boru
// modeline özgü killTree ve drain watchdog contaları kaldırıldı; kapanış
// node-pty `onExit` + KILL_REPORT_MS yedeğiyle garanti edilir. Aşağıdaki
// numaralı maddeler tarihsel kayıttır; static denetimler PTY sözleşmesini
// (kill/onExit/reported/EXITED_LIMIT) doğrular.
//
// Bulunan ve düzeltilen dört hata (opencode `core/pty.ts` eşi karşılaştırmasıyla):
//
//  1. RENDERER — `pendingSend` mandalı: kabuk istemi panel AÇILDIKTAN SONRA
//     basılırsa veya hiç basmazsa, 1,5 sn içinde yazılıp Enter'a basılan satır
//     `pendingSend`e düşüyor ve KİMSE onu göndermiyordu. Kullanıcı "Enter'a
//     bastım, hiçbir şey olmadı" diye kalıyordu.
//     Çözüm: `waitPrompt` kendini çözen bir zamanlayıcı kurar (`openGate`).
//
//  2. ANA — `killTree` yedeği hiç çalışmıyordu: `kill()` çağrısı `alive`'ı
//     önceden sıfırladığı için yedek kontrolü "zaten ölmüş" deyip geri dönüyor,
//     taskkill başarısız olduğunda süreç AĞACI sızıyordu.
//     Çözüm: yedek koşulu `s.alive` değil `s.reported` (gerçek bitiş).
//
//  3. ANA — `shutdown()` renderer'a bitiş BİLDİRMİYORDU: panel "çalışıyor"
//     görünümünde kalıyor, uygulama kapanırken donmuş terminal bırakıyordu.
//     Çözüm: her oturum için `onExit` çağrılır (opencode `teardown→notifyEnd`).
//
//  4. ANA — imleçsiz replay: renderer yenilenince (Ctrl+R) ya çıktı
//     TEKRARLANIYOR ya da başı düşüyordu; ekran kabuk istemiyle uyuşmuyor,
//     kullanıcı "terminal dondu" diye düşünüyordu.
//     Çözüm: opencode `Pty.attach` imleçli replay'i (`cursor` mutlak ofset).
//
// Ayrıca: çıkış sonrası BORU BEKLEME watchdog'u (torunlar boruları tutarsa
// 'close' hiç gelmez) ve ölü boruya sessiz yazma (B6).
//
// Kullanım: node tools/termhang-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = require(path.join(appDir, 'providers', 'terminal.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-termhang-'));

// cmd.exe /k sonsuza kadar açık kalır; test sonunda manager.shutdown() ile
// hepsi kapanır.
function makeManager(opts = {}) {
  const exits = [];
  const chunks = [];
  const m = T.createTerminals({
    log: opts.log || (() => {}),
    onData: (d) => chunks.push(d),
    onExit: (d) => exits.push(d),
  });
  return { m, exits, chunks };
}

const waitFor = async (fn, ms = 15000) => {
  const t0 = Date.now();
  for (;;) {
    if (fn()) return true;
    if (Date.now() - t0 > ms) return false;
    await sleep(25);
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// 1) İMLEÇLİ REPLAY — çıktı ne tekrarlanır ne kaybolur
// ═══════════════════════════════════════════════════════════════════════════
{
  const { m, chunks } = makeManager();
  m.open('r1', { cwd: TMP, shell: 'cmd' });
  await waitFor(() => chunks.length > 0);
  chunks.length = 0;

  m.input('r1', 'echo ALFA-BET-GAMA\r\n');
  await waitFor(() => chunks.some((c) => c.chunk.includes('ALFA-BET-GAMA')));
  chunks.length = 0;

  m.input('r1', 'echo DELTA\r\n');
  await waitFor(() => chunks.some((c) => c.chunk.includes('DELTA')));
  await sleep(150);

  // (a) imleç verilmez → saklanan tüm çıktı
  const full = m.tail('r1');
  check('replay: imleçsiz istekte tüm arabellek döner', full.ok && full.text.includes('ALFA-BET-GAMA') && full.text.includes('DELTA'), String(full.text && full.text.length));
  const end = full.cursor;
  check('replay: mutlak imleç döndü', typeof end === 'number' && end > 0, String(end));

  // (b) ARA OFSETTEN devam — parça tam olarak O OFSETTEN başlar (tekrar yok)
  // PTY'de çıktı ANSI dizileri içerir; bu yüzden "metin ALFA ile başlamalı"
  // yerine KESİN dilim eşitliği sınanır: dönen parça, arabelleğin o ofsetten
  // sonraki bayt-bayt aynısı olmalı.
  const alphaAt = full.text.indexOf('ALFA-BET-GAMA');
  const mid = m.tail('r1', { cursor: alphaAt });
  check('replay: ofsetten sonrası döner', mid.ok && mid.text.includes('DELTA'), mid.text.slice(0, 120));
  check('replay: parça tam olarak ofsetten başlar',
    mid.text === full.text.slice(alphaAt),
    `slice=${JSON.stringify(mid.text.slice(0, 40))}`);
  check('replay: ofsetten ÖNCEKİ veri yok',
    !mid.text.startsWith(full.text.slice(Math.max(0, alphaAt - 12), alphaAt)),
    mid.text.slice(0, 60));
  // Bir sonraki ofsetten istenirse ALFA'nın kendisi de gelmez
  const afterAlpha = m.tail('r1', { cursor: alphaAt + 'ALFA-BET-GAMA'.length });
  check('replay: ofset ilerletilince veri atlanmaz (yalnız o parça gelir)',
    afterAlpha.text === full.text.slice(alphaAt + 'ALFA-BET-GAMA'.length) && afterAlpha.text.includes('DELTA'),
    afterAlpha.text.slice(0, 80));

  // (c) BUGÜNÜN SONUNDAKİ imleç → boş (yeni veri yok)
  const none = m.tail('r1', { cursor: end });
  check('replay: güncel imleçte yeni veri yok → boş', none.ok && none.text === '', JSON.stringify(none.text));

  // (d) -1 = sadece sona bağlan (opencode `cursor: -1`)
  const tailOnly = m.tail('r1', { cursor: -1 });
  check('replay: cursor -1 boş döner (yeni çıktı yok)', tailOnly.ok && tailOnly.text === '', JSON.stringify(tailOnly.text));

  // (e) geçmişte kalmayan ofset → saklanan her şey döner, hata vermez
  const ancient = m.tail('r1', { cursor: 0 });
  check('replay: ofset 0 → arabelleğin tamamı', ancient.ok && ancient.text.includes('ALFA-BET-GAMA'), String(ancient.text.length));

  // (f) karakter tavanı kısaltır ama hata vermez
  const capped = m.tail('r1', { max: 1000 });
  check('replay: karakter tavanı uygulanır', capped.ok && capped.text.length <= 1000, String(capped.text.length));

  // (g) eski sayısal imza geriye uyumlu (mobil uç kullanıyor)
  const legacy = m.tail('r1', 2000);
  check('replay: eski sayısal imza çalışır', legacy.ok && typeof legacy.text === 'string' && legacy.text.length <= 2000, String(legacy.text.length));

  // (h) yok oturum
  const none2 = m.tail('yok-boyle-sohbet', { cursor: 0 });
  check('replay: yok oturum hata döner', none2.ok === false && typeof none2.cursor === 'number', JSON.stringify(none2));

  m.shutdown();
}

// ═══════════════════════════════════════════════════════════════════════════
// 2) ÖLÜ KABUĞA YAZMA — sessiz kaybolma yok, açık hata var
// ═══════════════════════════════════════════════════════════════════════════
{
  const { m } = makeManager();
  m.open('w1', { cwd: TMP, shell: 'cmd' });
  m.input('w1', 'echo ilk\r\n');
  await sleep(400);

  m.kill('w1');
  await sleep(900);
  const after = m.input('w1', 'echo ikinci\r\n');
  check('yazma: ölü oturum reddeder', after.ok === false, JSON.stringify(after));
  check('yazma: hata metni var', typeof after.error === 'string' && after.error.length > 0, String(after.error));
  check('yazma: yok oturum reddeder', m.input('yok-sohbet', 'x').ok === false);
  check('yazma: ölü oturumda boş girdi de reddedilir (sessiz "başarılı" yok)',
    m.input('w1', '').ok === false, JSON.stringify(m.input('w1', '')));
  check('yazma: tavan aşan girdi reddedilir', m.input('w1', 'x'.repeat(200000)).ok === false);
  m.shutdown();
}

// ═══════════════════════════════════════════════════════════════════════════
// 3) SHUTDOWN renderer'ı BİLDİRİR (donmuş terminal bırakmaz)
// ═══════════════════════════════════════════════════════════════════════════
{
  const { m, exits } = makeManager();
  m.open('s1', { cwd: TMP, shell: 'cmd' });
  m.open('s2', { cwd: TMP, shell: 'cmd' });
  await sleep(500);
  eq('shutdown: önce bildirim yok', exits.length, 0);
  m.shutdown();
  eq('shutdown: her oturum için bitiş bildirildi', exits.length, 2);
  check('shutdown: bildirimde alive=false', exits.every((e) => e.alive === false), JSON.stringify(exits.map((e) => e.alive)));
  check('shutdown: bildirim sohbet kimliği taşıyor', exits.every((e) => !!e.chatId), JSON.stringify(exits.map((e) => e.chatId)));
  eq('shutdown: oturumlar silindi', m.list().length, 0);
  // İkinci çağrı çift bildirim üretmemeli (idempotent)
  m.shutdown();
  eq('shutdown: ikinci çağrı çift bildirim yapmaz', exits.length, 2);
}

// ═══════════════════════════════════════════════════════════════════════════
// 4) ÇIKIŞ SONRASI BORU BEKLEME WATCHDOG'U
//    Gerçek senaryo: kabuk çıkar, torun (node) boruları tutmaya devam eder →
//    'close' HİÇ gelmez. Önceden arayüz "çalışıyor" görünümünde kalıyordu.
// ═══════════════════════════════════════════════════════════════════════════
{
  const { m, exits } = makeManager();
  m.open('d1', { cwd: TMP, shell: 'cmd' });
  await sleep(300);
  m.input('d1', 'start /b node -e "setTimeout(()=>{},60000)"\r\n');
  m.input('d1', 'exit\r\n');
  // `exit` sonrası kabuk kapanır; torun yüzünden 'close' gecikir/hiç gelmez.
  const closed = await waitFor(() => exits.length >= 1, 20000);
  check('watchdog: çıkış bildirimi yine de ulaştı', closed, `exits=${exits.length}`);
  if (closed) check('watchdog: bildirimde alive=false', exits[0].alive === false, JSON.stringify(exits[0].alive));
  m.shutdown();
}

// ═══════════════════════════════════════════════════════════════════════════
// 5) ÖLMÜŞ OTURUM SAKLAMA TAVANI (opencode EXITED_LIMIT eşi)
// ═══════════════════════════════════════════════════════════════════════════
{
  const { m } = makeManager();
  // 30 oturum aç ve HEPPSİNİ öldür (çıkış bildirimiyle evicted olurlar).
  for (let i = 0; i < 30; i++) {
    m.open('ev' + i, { cwd: TMP, shell: 'cmd' });
    m.kill('ev' + i);
  }
  await sleep(2500);
  const n = m.list().length;
  check('evict: tavan uygulanır', n <= 25, `oturum sayısı=${n}`);
  check('evict: yeni oturumlar korunur', m.list().some((s) => s.chatId === 'ev29'), 'ev29 yok');
  m.shutdown();
}

// ═══════════════════════════════════════════════════════════════════════════
// 6) RENDERER SÖZLEŞME TELLERİ (statik)
// ═══════════════════════════════════════════════════════════════════════════
{
  const r = fs.readFileSync(path.join(appDir, 'renderer', 'terminal.js'), 'utf8');

  // Süzülü bir fonksiyonun gövdesini süslü eşleşmesiyle döndürür. Neden
  // gerekli: "feedX içinde openGate var" iddiası iki fonksiyon arasındaki
  // YAKINLIĞA değil gövdeye bağlı olmalı. Önceki sürüm `feed` ile `openGate`
  // arasındaki karakter penceresini ({0,220}) ölçüyordu; araya port-tespiti
  // bloğu girince pencere taştı ve kapı ÜRÜN DOĞRUYKEN kızardı — sözleşme
  // değil, denetim kaydı. Gövde taraması o çeşiden sürüklenmeyi bitirir.
  const fnBody = (src, name) => {
    const start = src.indexOf('function ' + name);
    if (start < 0) return '';
    let depth = 0, seen = false;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
      const ch = src[i];
      if (ch === '{') { depth++; seen = true; }
      else if (ch === '}') { depth--; if (seen && depth === 0) return src.slice(start, i + 1); }
    }
    return '';
  };


  check('renderer: istem kapısı tek giriş noktasından açılıyor',
    /function openGate\(v\)/.test(r));
  check('renderer: waitPrompt kendini çözen zamanlayıcı kuruyor',
    /v\.promptTimer = setTimeout/.test(r) && /openGate\(v\)/.test(r.slice(r.indexOf('function waitPrompt'), r.indexOf('function waitPrompt') + 700)),
    (r.match(/function waitPrompt[\s\S]{0,420}/) || [''])[0]);
  check('renderer: feedScope openGate kullanıyor',
    /openGate\(v\)/.test(fnBody(r, 'feedScope')),
    (fnBody(r, 'feedScope') || 'feedScope gövdesi yok').slice(0, 300));
  check('renderer: feedReplay openGate kullanıyor',
    /openGate\(v\)/.test(fnBody(r, 'feedReplay')),
    (fnBody(r, 'feedReplay') || 'feedReplay gövdesi yok').slice(0, 300));

  check('renderer: eski "yalnız feedScope açar" kalıbı GÖTTÜ',
    !/if \(!v\.prompted\) \{\s*\n\s*v\.prompted = true;/.test(r));
  check('renderer: imleçli replay isteniyor',
    /termTail\([^,]+, \{ cursor: v\.cursor/.test(r));
  check('renderer: imleç gelen çıktıyla ilerliyor',
    /v\.cursor \+= String\(chunk\)\.length/.test(r)
    && /v\.cursor = t\.cursor/.test(r)
    && /v\.cursor \+= tailText\.length/.test(r));
  check('renderer: PROMPT_WAIT_MS sabiti tanımlı', /PROMPT_WAIT_MS = \d+/.test(r));
  check('renderer: view() anahtarını taşıyor (zamanlayıcı doğru görünüme yazmalı)',
    /v\.key = scope/.test(r));
}

// ═══════════════════════════════════════════════════════════════════════════
// 7) ANA SÜREÇ SÖZLEŞME TELLERİ (statik)
// ═══════════════════════════════════════════════════════════════════════════
{
  const p = fs.readFileSync(path.join(appDir, 'providers', 'terminal.js'), 'utf8');
  // PTY modelinde boru (stdin/stdout) yok: kapanış node-pty'nin onExit
  // olayından gelir; kill sonrası olay gecikirse KILL_REPORT_MS yedeği
  // devreye girer. Eski killTree/DRAIN_GRACE_MS contaları bu yüzden kalktı.
  check('ana: PTY kill kullanılıyor', /s\.pty\.kill\(\)/.test(p));
  check('ana: bitiş olayı onExit ile bağlanıyor',
    /proc\.onExit\(/.test(p) && /function finish\(info\)/.test(p) && /if \(s\.reported\) return;/.test(p));
  check('ana: kill sonrası bitiş yedeği tanımlı',
    /KILL_REPORT_MS = \d+/.test(p) && /s\.killTimer = setTimeout/.test(p));
  check('ana: EXITED_LIMIT tanımlı ve kullanılıyor', /EXITED_LIMIT = \d+/.test(p) && /function evictExited/.test(p) && /evictExited\(\);/.test(p));
  check('ana: PTY girdisi doğrudan yazılıyor',
    /s\.pty\.write\(text\)/.test(p) && /INPUT_MAX/.test(p));
  check('ana: ölü oturum tavanı sadece ÖLÜ olanları atıyor',
    /filter\(\(x\) => !x\.alive\)/.test(p));
}

// ── rapor ─────────────────────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra.slice(0, 220) : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);

// Geçici klasörü sil: öldürülen kabuklar hâlâ cwd olarak tutuyor olabilir,
// bu yüzden birkaç kez denenir. Temizlik hatası TEST sonucunu bozmaz.
for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await sleep(400); }
}
process.exit(failed === 0 ? 0 : 1);
