#!/usr/bin/env node
// F2 KAPISI — canlı araç çıktısı (Electron'suz, ağsız).
//
// NE ÖLÇER:
// 1. KANAL — `createToolProgress` eşikleri: ilk parça beklemeden, sonrakiler
//    250 ms'de birleşir, 8 KiB birikince beklemeden gider, tek olay 4 KiB'ı
//    aşmaz, `end()` kalanı yazar, `end()` sonrası push yok sayılır.
// 2. UÇTAN UCA — `executeTool('bash')` iki parçalı çıktıda İKİ ayrı canlı olay
//    üretir; canlı akış nihai sonucu DEĞİŞTİRMEZ (bütçe artmaz, döküm yolu
//    aynı kalır).
// 3. SÖZLEŞME — kanal GEÇİCİDİR: renderer olayı zaman çizelgesine yazmaz,
//    kalıcı kayda sokmaz; `tool_result` canlı alanı kapatır; kart her parçada
//    yeniden basılır (imza canlı sırayı taşır).
//
// Kullanım: node tools/toolprogress-check.mjs
//          node tools/toolprogress-check.mjs --app <dizin>   (kopya üzerinde)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const appFlag = argv.indexOf('--app');
const baseDir = appFlag >= 0 && argv[appFlag + 1]
  ? path.resolve(argv[appFlag + 1])
  : path.resolve(import.meta.dirname, '..');

// Tek dosya geçersiz kılmaları (`--agent=…` vb.) DUYARLILIK KANITI içindir:
// `.remona/rules/tooling-hazards.md` §5 — ihlali kopyaya enjekte edip kapının
// düştüğünü görmeden kapı güvenilir sayılmaz. Yürütücü modül KOPYA dizinden
// yüklenir; enjeksiyon dosyası `providers/` yanına yazılır ki göreli
// `require('./sandbox')` çözümlemesi bozulmasın.
const optPath = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return path.resolve(hit ? hit.slice(name.length + 3) : fallback);
};
const agentPath = optPath('agent', path.join(baseDir, 'providers', 'agent.js'));
const appPath = optPath('appjs', path.join(baseDir, 'renderer', 'app.js'));
const cssPath = optPath('css', path.join(baseDir, 'renderer', 'styles.css'));
const invPath = optPath('inventory', path.join(baseDir, 'tools', 'toolcall-events.json'));

const A = require(agentPath);
const appSrc = fs.readFileSync(appPath, 'utf8');
const cssSrc = fs.readFileSync(cssPath, 'utf8');
const agentSrc = fs.readFileSync(agentPath, 'utf8');

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-toolprogress-'));
const ws = path.join(tmp, 'ws');
fs.mkdirSync(ws, { recursive: true });
const sandbox = new A.Sandbox(ws);

// ── 1) kanal: eşikler ve tavan ────────────────────────────────────────────────
console.log('— kanal: zaman/bayt eşikleri —');
{
  const events = [];
  const p = A.createToolProgress((ev, payload) => events.push({ ev, ...payload }), 'call-1', 'bash');
  check('fabrika dışa açık', !!p && typeof p.push === 'function' && typeof p.end === 'function');

  p.push('stdout', 'ilk');
  check('ilk parça BEKLEMEDEN gider (sessiz komutta gecikme yok)',
    events.length === 1 && events[0].chunk === 'ilk', `olay=${events.length}`);

  p.push('stdout', 'a');
  p.push('stdout', 'b');
  check('250 ms dolmadan ikinci olay YOK (throttle)',
    events.length === 1, `olay=${events.length}`);
  await sleep(400);
  check('250 ms sonra biriken parça TEK olayda gider',
    events.length === 2 && events[1].chunk === 'ab', `olay=${events.length}`);
  check('sıra numarası çağrı başına monoton artar',
    events[0].seq === 1 && events[1].seq === 2, events.map((e) => e.seq).join(','));
  check('olay kimlik + araç adı taşır (paralel kartlar karışmasın)',
    events.every((e) => e.id === 'call-1' && e.name === 'bash'));

  // 8 KiB eşiği: biriken bayt eşiği geçince ZAMANLAYICI BEKLENMEZ.
  const big = 'x'.repeat(9 * 1024);
  p.push('stderr', big);
  check('8 KiB birikince beklemeden yayınlanır', events.length === 3, `olay=${events.length}`);
  check('akış adı taşınır (stdout/stderr)', events[2].stream === 'stderr');
  check('bytes alanı gerçek bayt sayısı', events[2].bytes >= 9 * 1024, String(events[2].bytes));

  // Tek olay tavanı: kanal GÖRÜNÜM içindir, SSE kuyruğunu şişirmez.
  const huge = 'y'.repeat(40 * 1024);
  p.push('stdout', huge);
  const capped = events[events.length - 1];
  const capBytes = Buffer.byteLength(capped.chunk, 'utf8');
  check('tek olay 4 KiB tavanını aşmaz', capBytes <= 4 * 1024, `${capBytes} bayt`);
  check('tavan aşılınca truncated işaretlenir (kesildiği gizlenmez)', capped.truncated === true);

  // end(): son parça kaybolmaz.
  const before = events.length;
  p.push('stdout', 'kuyruk');
  p.end();
  check('end() kalan parçayı HEMEN yazar', events.length === before + 1 && events[events.length - 1].chunk === 'kuyruk');
  p.push('stdout', 'geç');
  check('end() sonrası push yok sayılır (kapalı kanal)', events.length === before + 1);
}

console.log('— kanal: hata yalıtımı —');
{
  let boom = 0;
  const p = A.createToolProgress(() => { boom++; throw new Error('istemci gitti'); }, 'call-2', 'bash');
  let threw = false;
  try { p.push('stdout', 'metin'); p.end(); } catch { threw = true; }
  check('emit hatası koşuyu BOZMAZ (yayın best-effort)', !threw && boom > 0, `çağrı=${boom}`);
  check('emitFn yoksa kanal null döner (davranış eskisiyle aynı)', A.createToolProgress(null, 'x', 'bash') === null);
}

// ── 2) uçtan uca: executeTool('bash') ────────────────────────────────────────
console.log('— uçtan uca: bash çıktısı üretilirken akar —');
function testCtx(extra = {}) {
  return {
    sandbox,
    mode: 'full',
    allowed: new Set(['bash', 'read_file']),
    log: () => {},
    runState: {},
    ...extra,
  };
}
{
  const events = [];
  const prog = A.createToolProgress((ev, payload) => events.push({ ev, ...payload }), 'call-e2e', 'bash');
  const r = await A.executeTool('bash', {
    command: 'node -e "console.log(\'ilk\'); setTimeout(()=>console.log(\'son\'), 400)"',
  }, testCtx({ progress: prog }));

  const joined = events.map((e) => e.chunk).join('');
  check('iki parçalı çıktı İKİ ayrı canlı olay üretir', events.length >= 2, `olay=${events.length}`);
  check('ilk parça akış SÜRERKEN gelir (nihai sonuçtan önce)', joined.includes('ilk'));
  check('son parça da canlı kanaldan geçer (end kuyruğu)', joined.includes('son'));
  check('canlı akış nihai sonucu DEĞİŞTİRMEZ', String(r.output).includes('ilk') && String(r.output).includes('son'));
  check('canlı olaylar tool_call_progress adını taşır', events.every((e) => e.ev === 'tool_call_progress'));
}

console.log('— uçtan uca: canlı kanal bütçeyi ARTIRMAZ —');
{
  const events = [];
  const prog = A.createToolProgress((ev, payload) => events.push({ ev, ...payload }), 'call-big', 'bash');
  const big = "node -e \"for(let i=0;i<6000;i++)console.log('satir-'+i+'-zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz')\"";
  const r = await A.executeTool('bash', { command: big }, testCtx({ progress: prog }));

  check('büyük çıktı yine gösterim tavanında kırpılır', String(r.output).length < 200 * 1024,
    `gösterilen=${String(r.output).length}`);
  check('bütçe aşımında döküm yolu YİNE yazılır', /\.remona\/tool-output\/bash-[^ ]+\.log/.test(String(r.output)));
  check('sonuç outputFile taşır', typeof r.outputFile === 'string' && r.outputFile.startsWith('.remona/tool-output/'));
  const liveBytes = events.reduce((n, e) => n + Buffer.byteLength(e.chunk, 'utf8'), 0);
  check('canlı kanal toplamı dökümden KÜÇÜK (görünüm, kopya değil)',
    liveBytes > 0 && liveBytes < 2 * 1024 * 1024, `${liveBytes} bayt`);
  check('her canlı parça kendi tavanında', events.every((e) => Buffer.byteLength(e.chunk, 'utf8') <= 4 * 1024));
}

console.log('— geriye uyum: progress yoksa davranış aynı —');
{
  const r = await A.executeTool('bash', { command: 'node -e "console.log(\'duz\')"' }, testCtx());
  check('progress bağlamı olmadan bash çalışır', r && r.isError === false && String(r.output).includes('duz'));
  check('yürütücü kanalı ÇAĞRI BAŞINA kurar (kimlik + sıra taşınır)',
    /createToolProgress\(\s*\(ev, payload\) => \{ try \{ emit\(ev, payload\); \}/.test(agentSrc) && /it\.tc\.id, it\.toolName/.test(agentSrc));
}

// ── 3) sözleşme: geçici olay, kalıcı değil ───────────────────────────────────
console.log('— sözleşme: canlı olay GEÇİCİ —');
{
  const caseAt = appSrc.indexOf("case 'tool_call_progress':");
  check('renderer olayı işler', caseAt > 0);
  const block = caseAt > 0 ? appSrc.slice(caseAt, caseAt + 900) : '';
  check('olay zaman çizelgesine YAZILMAZ (timeline.push yok)', block.length > 0 && !/timeline\.push/.test(block));
  check('olay kalıcı kayda sokulmaz (saveDuringStream yok)', block.length > 0 && !/saveDuringStream/.test(block));
  check('olay yalnız geçici haritaya ve yeniden çizime bağlanır',
    /toolLivePush\(/.test(block) && /scheduleRender\(\)/.test(block));

  const resultAt = appSrc.indexOf("case 'tool_result':");
  const resultBlock = resultAt > 0 ? appSrc.slice(resultAt, resultAt + 1600) : '';
  check('tool_result canlı alanı KAPATIR', /toolLive\.delete\(/.test(resultBlock));
  check('kart imzası canlı sırayı taşır (her parçada yeniden basım)',
    /const live = toolLiveOf\(p\.id\);/.test(appSrc) && /\(live \? live\.seq : 0\)/.test(appSrc));
  check('kart canlı gövdeyi çizer', /tool-body-live/.test(appSrc) && /toolLiveTail\(liveEntry\.text\)/.test(appSrc));
  check('kartta "canlı" rozeti var (metin-only)', /tool-live-badge/.test(appSrc) && !/tool-live-badge[^>]*ICON\(/.test(appSrc));
  check('harita sınırlı (koşu çökerse bayat parça birikmez)',
    /TOOL_LIVE_MAX_CALLS/.test(appSrc) && /toolLive\.size > TOOL_LIVE_MAX_CALLS/.test(appSrc));

  check('CSS: canlı gövde + rozet kuralları var', /\.tool-body-live pre\.tool-live-out\s*\{/.test(cssSrc) && /\.tool-live-badge\s*\{/.test(cssSrc));
  // Ayrı bir reduced-motion bloğu AÇILMAZ (check:motion blok sayısını tabanda
  // tutar): genel zırh `*::before` dahil tüm animasyonları söndürür — nabız
  // noktası da onun kapsamında.
  check('CSS: hareket azaltma tercihi genel zırhla karşılanır',
    /prefers-reduced-motion: reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{/.test(cssSrc)
    && !/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.tool-live-badge/.test(cssSrc));

  if (fs.existsSync(invPath)) {
    const inv = JSON.parse(fs.readFileSync(invPath, 'utf8'));
    const rec = inv.events && inv.events.tool_call_progress;
    check('olay envanterinde kayıtlı (F0 kapısı yeşil kalsın)', !!rec);
    check('envanter tüketicisi renderer', !!rec && rec.consumer === 'renderer',
      rec ? String(rec.consumer) : '-');
  }
}

fs.rmSync(tmp, { recursive: true, force: true });

// ── rapor ──
console.log('');
let pass = 0;
let fail = 0;
for (const r of results) {
  if (r.pass) { pass++; console.log('  PASS  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
  else { fail++; console.log('  FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
console.log(fail ? `BAŞARISIZ — ${pass} geçti, ${fail} kaldı` : `TÜM TESTLER GEÇTİ — ${pass} geçti, 0 kaldı`);
process.exit(fail ? 1 : 0);
