#!/usr/bin/env node
// ARKA PLAN KOMUTLARI denetimi (opencode `core/tool/plugin/shell.ts`
// `background:true` + `core/job.ts` bildirim eşi).
//
// Doğrulanan sözleşmeler:
//   · `start` ANINDA döner (süreç bitmemiş olsa bile)
//   · çıktı `.remona/background/<id>.log` dosyasına aksın
//   · süreç koşu/koşu iptali KENDİ BAŞINA yaşamaya devam eder
//   · bitince `drain(runId)` bir kez bildirim verir (kuyruk boşalır)
//   · bildirim modeli "bekleme" değil "devam et" yönlendirir (polling yasağı)
//   · `kill` süreç AĞACINI keser
//   · koşu temizliği ÇALIŞAN işleri öldürmez (opencode recovery eşi)
//
// Kullanım: node tools/background-check.mjs
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createBackgrounds, noticeText, BG_LOG_TTL_MS } = require(path.join(appDir, 'providers', 'background.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const eq = (name, got, want) => check(name, JSON.stringify(got) === JSON.stringify(want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 20000) => {
  const t0 = Date.now();
  for (;;) { if (fn()) return true; if (Date.now() - t0 > ms) return false; await sleep(30); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-bg-'));
const logs = [];
const mk = () => createBackgrounds({ log: () => {}, onDone: (j) => logs.push(j) });

// ═══════════════ 1) hızlı komut: anında dönüş + günlük + bildirim ═══════════
{
  const B = mk();
  logs.length = 0;
  const t0 = Date.now();
  const job = B.start({ root: TMP, command: 'echo MERHABA-DUNYA', runId: 'r1' });
  const elapsed = Date.now() - t0;
  check('başlatma: anında döner (<1500 ms, komut bitmemiş olsa bile)', elapsed < 1500, `${elapsed} ms`);
  check('başlatma: kimlik verildi', /^bg\d+$/.test(job.id), job.id);
  check('başlatma: PID alındı', job.pid > 0, String(job.pid));
  check('başlatma: çalışıyor işaretlendi', job.running === true);
  check('başlatma: günlük yolu döndü', /^\.remona\/background\/bg\d+\.log$/.test(job.logRel), job.logRel);
  check('başlatma: komut kaydedildi', job.command === 'echo MERHABA-DUNYA', job.command);

  const got = await waitFor(() => B.get(job.id) && !B.get(job.id).running);
  check('bitiş: süreç bitti', got, JSON.stringify(B.get(job.id)));
  const fin = B.get(job.id);
  eq('bitiş: çıkış kodu 0', fin.exitCode, 0);
  eq('bitiş: çalışıyor değil', fin.running, false);
  check('bitiş: bitiş zamanı damgalandı', fin.endedAt >= fin.startedAt);

  const logText = fs.readFileSync(path.join(TMP, job.logRel.replace(/\//g, path.sep)), 'utf8');
  check('günlük: çıktı dosyaya yazıldı', /MERHABA-DUNYA/.test(logText), JSON.stringify(logText.slice(0, 80)));

  // onDone çağrısı
  check('bildirim: onDone tetiklendi', logs.some((l) => l.id === job.id), JSON.stringify(logs.map((l) => l.id)));
  const dl = logs.find((l) => l.id === job.id);
  check('bildirim: koşu kimliği taşındı', dl.runId === 'r1', String(dl.runId));

  // drain: kuyruktan alınır ve BOŞALIR
  const drained = B.drain('r1');
  check('drain: bir bildirim geldi', drained.length === 1, String(drained.length));
  const note = drained[0] || '';
  check('drain: komut adı geçiyor', /MERHABA-DUNYA/.test(note), note.slice(0, 120));
  check('drain: çıkış kodu geçiyor', /çıkış kodu: 0/.test(note), note.slice(0, 160));
  check('drain: günlük yolu geçiyor', /bg\d+\.log/.test(note));
  check('drain: son çıktı eşlik ediyor', /MERHABA-DUNYA/.test(note.slice(note.indexOf('Son çıktı'))), note.slice(0, 300));
  check('drain: BEKLEME yasağı var', /BEKLEME/.test(note) && /polling|tekrar tekrar günlük/i.test(note), note.slice(-320));
  eq('drain: ikinci çağrı boş (kuyruk boşaldı)', B.drain('r1').length, 0);
  eq('drain: başka koşunun kuyruğu boş', B.drain('r2').length, 0);
  check('peek: sayaç tutarlı', B.peek('r1') === 0, String(B.peek('r1')));

  B.shutdown();
}

// ═══════════════ 2) uzun süren komut: süreç yaşar, iptal etkilemez ════════
{
  const B = mk();
  const job = B.start({ root: TMP, command: 'ping -n 30 127.0.0.1 > nul', runId: 'r2' });
  check('uzun: çalışıyor', B.get(job.id).running === true);
  await sleep(1200);
  check('uzun: hâlâ çalışıyor (bitmedi)', B.get(job.id).running === true, JSON.stringify(B.get(job.id).running));
  check('uzun: kuyruk boş (henüz bildirim yok)', B.drain('r2').length === 0);
  // Ana süreçten bağımsızlık: görevin kapanması işi öldürmez. manager'ı
  // doğrudan kapatmayız, çünkü bu birim testinde "başka ajan koşusu bitti"
  // durumunu taklit ederiz — forgetRun çalışan işi öldürmez.
  B.forgetRun('r2');
  await sleep(400);
  check('uzun: koşu temizliği ÇALIŞAN işi öldürmez', B.get(job.id) && B.get(job.id).running === true,
    JSON.stringify(B.get(job.id) && B.get(job.id).running));
  const k = B.kill(job.id);
  check('kill: onay verdi', k.ok === true, JSON.stringify(k));
  const stopped = await waitFor(() => B.get(job.id) && !B.get(job.id).running, 12000);
  check('kill: süreç durdu', stopped, JSON.stringify(B.get(job.id)));
  B.shutdown();
}

// ═══════════════ 3) list / read / kill sözleşmeleri ═════════════════════════
{
  const B = mk();
  const j1 = B.start({ root: TMP, command: 'echo BIR', runId: 'r3' });
  const j2 = B.start({ root: TMP, command: 'echo IKI', runId: 'r3' });
  await waitFor(() => B.list('r3').every((j) => !j.running));
  const all = B.list('r3');
  eq('list: koşunun iki işi', all.length, 2);
  check('list: kimlikler doğru', all.some((j) => j.id === j1.id) && all.some((j) => j.id === j2.id));
  check('list: hepsi bitti', all.every((j) => j.running === false));
  check('list: günlük yolları dolu', all.every((j) => /bg\d+\.log/.test(j.logRel)));
  eq('list: diğer koşu boş', B.list('başka').length, 0);

  const r = B.read(j1.id);
  check('read: günlük okundu', r.ok === true && /BIR/.test(r.text), JSON.stringify(r.text || '').slice(0, 120));
  check('read: kırpma çalışıyor', B.read(j1.id, 1).ok === true);
  check('read: bilinmeyen kimlik hata verir', B.read('yok').ok === false);
  check('kill: bilinmeyen kimlik hata verir', B.kill('yok').ok === false);
  check('kill: bitmiş iş "zaten" der', B.kill(j1.id).already === true, JSON.stringify(B.kill(j1.id)));
  check('get: bilinmeyen null', B.get('yok') === null);
  B.shutdown();
}

// ═══════════════ 4) hatalı yollar ══════════════════════════════════════════
{
  const B = mk();
  let threw = '';
  try { B.start({ root: TMP, command: '   ', runId: 'r4' }); } catch (e) { threw = String(e.message || e); }
  check('boş komut reddedilir', /boş/.test(threw), threw);
  check('start: geçersiz komut istisna atar (koşu ölmez)', threw.length > 0);
  eq('drain: bilinmeyen koşu boş', B.drain('yok-boyle').length, 0);
  check('shutdown: çalışan iş kalmaz', (B.shutdown(), B.list().length === 0));
  check('shutdown: iki kez çağrılabilir', (B.shutdown(), true));
}

// ═══════════════ 5) aracın sözleşmesi ════════════════════════════════════
{
  const full = A.toolNamesForMode('full');
  check('araç: full modda background_process var', full.includes('background_process'), full.join(','));
  check('araç: build modda background_process var', A.toolNamesForMode('build').includes('background_process'));
  check('araç: plan modunda YOK (salt okunur)', !A.toolNamesForMode('plan').includes('background_process'));
  const bash = full.includes('bash');
  check('araç: full modda bash var (arka plan onun üzerinden)', bash);
}

// ═══════════════ 6) ajan uçtan uca: arka plan + tur başı bildirim ════════════
{
  const frames = [];
  const requests = [];
  let n = 0;
  // Sahte uç: 1) bash background:true  2) tur başında bildirimi gör → 3) final
  const plan = [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'b1', function: { name: 'bash', arguments: JSON.stringify({ command: 'echo ARKA-PLAN-ISARETI', background: true }) } }] } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'l1', function: { name: 'background_process', arguments: JSON.stringify({ action: 'list' }) } }] } }] },
    { choices: [{ index: 0, delta: { content: 'bitti' } }] },
  ];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      try { requests.push(JSON.parse(body)); } catch { /* boş */ }
      const idx = n++;
      const f = plan[Math.min(idx, plan.length - 1)];
      // İlk istekten SONRA kısa bir gecikme: arka plan komutunun bitmesi için
      // zaman bırakılır, böylece bildirimin tur başında modele girdiği
      // deterministik olarak sınanabilir.
      const reply = () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify(f) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: f.choices[0].delta.tool_calls ? 'tool_calls' : 'stop' }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      };
      if (idx === 0) reply();
      else setTimeout(reply, 400);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-bg-agent-'));
  const B2 = createBackgrounds({ log: () => {}, onDone: () => {} });
  const evs = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'm', ctx: 128000 }] },
    request: { model: 'm', task: 'arka plan başlat', workspace: ws2, mode: 'full', run_id: 'run-x' },
    signal: null,
    emit: (ev, p) => { evs.push([ev, p]); if (ev === 'background_done') { /* modele gitti */ } },
    log: () => {},
    backgrounds: B2,
  });
  await new Promise((r) => srv.close(r));

  const firstToolOut = (requests[1] && requests[1].messages || []).filter((m) => m.role === 'tool').map((m) => String(m.content || '')).join('\n');
  check('ajan: arka plan çağrısı ANINDA döndü', /ARKA PLANDA başlatıldı/.test(firstToolOut), firstToolOut.slice(0, 200));
  check('ajan: kimlik verildi', /kimlik: bg\d+/.test(firstToolOut), firstToolOut.slice(0, 200));
  check('ajan: günlük yolu verildi', /\.remona\/background\/bg\d+\.log/.test(firstToolOut));
  check('ajan: bekleme yasağı modele yazıldı', /BEKLEME/.test(firstToolOut), firstToolOut.slice(0, 300));

  // Model art arda list() çağırdı: bildirim kuyruğuna girmiş mi?
  const lastOut = (requests[requests.length - 1] && requests[requests.length - 1].messages || []).map((m) => String(m.content || '')).join('\n');
  check('ajan: bitiş bildirimi model bağlamına GİRDİ', /arka plan komutu bitti/.test(lastOut), lastOut.slice(-400));
  check('ajan: bildirimde komut adı var', /echo ARKA-PLAN-ISARETI/.test(lastOut));
  check('ajan: background_done olayı yayınlandı', evs.some(([e]) => e === 'background_done'), evs.map(([e]) => e).join(','));

  // list aracının çıktısı modele gitti mi?
  const listOut = (requests[2] && requests[2].messages || []).filter((m) => m.role === 'tool').map((m) => String(m.content || '')).join('\n');
  check('ajan: list çıktısı modele döndü', /bg\d+/.test(listOut), listOut.slice(0, 200));

  check('ajan: koşu finished', summary.reason === 'finished', JSON.stringify(summary));
  B2.shutdown();
  await sleep(600); // senkron taskkill'in çocuk süreçleri bırakmasını bekle
  for (let i = 0; i < 5; i++) {
    try { fs.rmSync(ws2, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
    catch { await sleep(400); }
  }
}

// ═══════════════ 6b) günlük saklama süresi (K11) ════════════════════════════
// Günlük DOSYALARI diskte sınırsız birikiyordu: `sweep()` yalnız bellekteki
// kaydı düşürür, dosya kalırdı; `seq` her uygulama açılışında sıfırlandığı için
// yeni koşular aynı adlara EKLEME yapardı. Süpürme yeni koşunun BAŞINDA koşar
// (ayrı zamanlayıcı yok) ve ÇALIŞAN işin günlüğüne dokunmaz.
{
  const B = mk();
  const bgDir = path.join(TMP, '.remona', 'background');
  fs.mkdirSync(bgDir, { recursive: true });
  const past = new Date(Date.now() - (BG_LOG_TTL_MS + 60 * 60 * 1000));
  const stale = path.join(bgDir, 'bg0901.log');
  fs.writeFileSync(stale, 'bayat günlük');
  fs.utimesSync(stale, past, past);
  const fresh = path.join(bgDir, 'bg0902.log');
  fs.writeFileSync(fresh, 'taze günlük');

  const job = B.start({ root: TMP, command: 'echo SUPURME-ISARETI', runId: 'rttl' });
  await waitFor(() => B.get(job.id) && !B.get(job.id).running);
  check('süpürme: bayat günlük diskten silindi', !fs.existsSync(stale), stale);
  check('süpürme: taze günlük korundu', fs.existsSync(fresh));
  check('süpürme: yeni işin günlüğü yazıldı',
    /SUPURME-ISARETI/.test(fs.readFileSync(path.join(bgDir, job.id + '.log'), 'utf8')));

  // Çalışan işin günlüğü yaşlı görünse bile silinmemeli: uzun süren bir sunucu
  // sessiz kaldığında mtime eskir ama iş hâlâ canlıdır.
  const slow = B.start({ root: TMP, command: 'ping -n 30 127.0.0.1 > nul', runId: 'rttl2' });
  const slowFile = path.join(bgDir, slow.id + '.log');
  await sleep(600);
  if (fs.existsSync(slowFile)) {
    fs.utimesSync(slowFile, past, past);
    const next = B.start({ root: TMP, command: 'echo IKINCI-SUPURME', runId: 'rttl3' });
    await waitFor(() => B.get(next.id) && !B.get(next.id).running);
    const alive = B.get(slow.id);
    check('süpürme: ÇALIŞAN işin günlüğüne dokunulmadı',
      !!(alive && alive.running) && fs.existsSync(slowFile),
      `koşuyor=${alive && alive.running} · dosya=${fs.existsSync(slowFile)}`);
  } else {
    check('süpürme: uzun işin günlüğü oluştu', false, slowFile);
  }
  B.kill(slow.id);
  B.shutdown();
}

// ═══════════════ 7) bağlantı sözleşmeleri (statik) ════════════════════════
{
  const fs2 = require('node:fs');
  const agentSrc = fs2.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  const mainSrc = fs2.readFileSync(path.join(appDir, 'main.js'), 'utf8');
  // Yüzey (window.remona) TEK kaynakta tanımlıdır: shared/remona-api.js.
// preload yalnız taşıyıcıdır; ad kontrolü iki dosyada birden yapılır.
const preloadSrc = fs2.readFileSync(path.join(appDir, 'preload.js'), 'utf8')
  + fs2.readFileSync(path.join(appDir, 'shared', 'remona-api.js'), 'utf8');
  const appSrc = fs2.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const gwSrc = fs2.readFileSync(path.join(appDir, 'providers', 'gateway.js'), 'utf8');

  check('bağlantı: bash şemasında background alanı', /background: \{ type: 'boolean'/.test(agentSrc));
  check('bağlantı: tur başında bildirim kuyruğu boşaltılıyor',
    /backgrounds\.drain\(String\(request\.run_id/.test(agentSrc));
  check('bağlantı: bildirim modele sistem turu olarak giriyor',
    /messages\.push\(\{ role: 'system', content: note \}\)/.test(agentSrc));
  check('bağlantı: background_done olayı yayınlanıyor',
    /emit\('background_done'/.test(agentSrc));
  check('bağlantı: koşu bitişinde süreçler öldürülmüyor (recovery)',
    /forgetRun\(/.test(fs2.readFileSync(path.join(appDir, 'providers', 'background.js'), 'utf8')));

  check('bağlantı: main yöneticisi oluşturuluyor', /createBackgrounds\(\{/.test(mainSrc));
  check('bağlantı: main bitişte arka planları kapatıyor', /backgrounds\.shutdown\(\)/.test(mainSrc));
  check('bağlantı: main renderer\'a bildiriyor', /sendToRenderer\('background:done'/.test(mainSrc));
  check('bağlantı: main tembel geçiş yapıyor', /backgroundsRef: \(\) => backgrounds/.test(mainSrc));
  check('bağlantı: gateway yöneticiyi koşuya veriyor',
    /backgroundsRef = null/.test(gwSrc) && /typeof backgroundsRef === 'function'/.test(gwSrc));

  check('bağlantı: preload olay + üç IPC', /onBackgroundDone/.test(preloadSrc)
    && /backgroundList/.test(preloadSrc) && /backgroundRead/.test(preloadSrc) && /backgroundKill/.test(preloadSrc));

  check('bağlantı: renderer bitiş olayını dinliyor', /case 'background_done'/.test(appSrc));
  check('bağlantı: renderer otomatik devamı YALNIZ boştayken yapıyor',
    /!isChatBusy\(target\.id\) && !card\.continued/.test(appSrc));
  check('bağlantı: renderer tekrarı engelliyor (döngü riski yok)', /card\.continued = true/.test(appSrc));
  check('bağlantı: renderer alt ajan sohbetlerini uyandırmıyor', /!target\.sub/.test(appSrc));
  check('bağlantı: kart çizimi var', /kind === 'background'/.test(appSrc));
  const css = fs2.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  check('bağlantı: kart stili var', /\.bg-card\s*\{/.test(css));
}

// ── rapor ─────────────────────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + String(r.extra).slice(0, 200) : '')); }
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
// Arka plan süreçleri çalışma dizinini tuttuğu için temizlik birkaç kez
// denenir; temizlik hatası TEST sonucunu bozmaz.
for (let i = 0; i < 5; i++) {
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); break; }
  catch { await sleep(400); }
}
await sleep(300);
process.exit(failed === 0 ? 0 : 1);