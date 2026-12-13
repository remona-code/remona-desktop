#!/usr/bin/env node
// F3 KAPISI DUYARLILIK KANITI — `check:runevents` gerçekten düşüyor mu?
//
// Kural (`.remona/rules/tooling-hazards.md` §5): duyarlılığı enjeksiyonla
// kanıtlanmamış kapı güvenilir sayılmaz. Bu betik her ihlali KOPYA dosyaya
// enjekte eder ve kapının kırmızıya döndüğünü ölçer. Ürün dosyalarına YAZMAZ.
//
// Kullanım: npm run probe:runevents   (ya da node tools/runevents-probe.mjs)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'tools', 'runevents-check.mjs');
// Çapalar satır sonundan BAĞIMSIZ olmalı: dosya LF'e de CRLF'e de geçebilir
// (editör/build) ve o zaman enjeksiyon sessizce "çapa bulunamadı" ile düşerdi.
const lf = (s) => s.replace(/\r\n/g, '\n');
const RE = lf(fs.readFileSync(path.join(ROOT, 'providers', 'run-events.js'), 'utf8'));
const APP = lf(fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8'));
const HTML = lf(fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8'));
const GW = lf(fs.readFileSync(path.join(ROOT, 'providers', 'gateway.js'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-runevents-'));
let seq = 0;
const writeTmp = (name, text) => {
  const p = path.join(tmp, `${++seq}-${name}`);
  fs.writeFileSync(p, text, 'utf8');
  return p;
};

const out = [];
function run(args) {
  const r = spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8', timeout: 240000, cwd: ROOT });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  return { code: r.status, fails: (text.match(/^\s*FAIL.*$/gm) || []) };
}
function expectFail(name, args, needle) {
  const r = run(args);
  const hit = needle ? r.fails.some((f) => f.includes(needle)) : r.fails.length > 0;
  out.push({
    ok: r.code !== 0 && hit,
    name,
    detail: r.code !== 0 && hit ? r.fails[0].trim() : 'beklenen kırmızı gelmedi: ' + (r.fails[0] || '(FAIL yok, kod ' + r.code + ')'),
  });
}
// Enjeksiyon metni bulunamazsa bu bir HATA'dır: kapı sessizce yeşil kalırdı.
function must(text, from, to, label) {
  if (!text.includes(from)) throw new Error(`enjeksiyon çapası bulunamadı (${label}): ${from.slice(0, 70)}`);
  return text.split(from).join(to);
}
// Yalnız İLK eşleşmeyi değiştirir (sayıya duyarlı iddialar için).
function mustFirst(text, from, to, label) {
  const i = text.indexOf(from);
  if (i < 0) throw new Error(`enjeksiyon çapası bulunamadı (${label}): ${from.slice(0, 70)}`);
  return text.slice(0, i) + to + text.slice(i + from.length);
}

try {
  // 0) TEMİZ TABAN — enjeksiyonsuz koşu GEÇMELİ.
  {
    const r = run([]);
    out.push({ ok: r.code === 0, name: 'taban: enjeksiyonsuz koşu geçiyor', detail: r.code === 0 ? '' : (r.fails[0] || 'kod ' + r.code) });
  }

  // 1) `reasoning` yeniden GEÇİCİ sayıldı: defter düşünce bloğunu kaybeder.
  {
    const p = writeTmp('re-reasoning.js', must(RE,
      "const TRANSIENT_TYPES = ['tool_call_delta', 'tool_call_progress', 'usage'];",
      "const TRANSIENT_TYPES = ['tool_call_delta', 'tool_call_progress', 'usage', 'reasoning'];",
      'reasoning-transient'));
    expectFail('reasoning geçici sayıldı → satır sayısı iddiası kırmızı', ['--revents=' + p], 'satır sayısı');
  }

  // 2) Geçici olay `seq` tüketmiyor: boşluk kaybolur, olay sessizce düşebilir.
  {
    const p = writeTmp('re-seq.js', must(RE,
      '          // Diske DEĞİL: aynı süreçte yeniden bağlanan pencere okuyabilsin.\n          seq += 1;',
      '          // Diske DEĞİL: aynı süreçte yeniden bağlanan pencere okuyabilsin.',
      'seq-transient'));
    expectFail('geçici olay seq tüketmiyor → tüm-olay seq iddiası kırmızı', ['--revents=' + p], 'seq KOŞUNUN TÜM');
  }

  // 3) Kırpma yapışkanlığı kaldırıldı: replay metni ikinci kez kırpılır.
  {
    const p = writeTmp('re-clip.js', must(RE,
      'if (str.endsWith(OUTPUT_SUFFIX) && str.length <= OUTPUT_CLIP + OUTPUT_SUFFIX.length) return str;',
      'if (str.endsWith(OUTPUT_SUFFIX)) return str;', 'clip-bound'));
    expectFail('yapışkanlık tavandan kurtarıldı → uzun içerik kırpmayı atlar', ['--revents=' + p], 'kırpmayı ATLAMAZ');
  }

  // 4) Defter çıktı alanını GENEL tavanla saklıyor: replay metni canlıdan ayrışır.
  {
    const p = writeTmp('re-outkey.js', must(RE,
      "      if (key === 'output') return clipOutput(payload);",
      '', 'output-key'));
    expectFail('çıktı alanı canlı kırpmayla saklanmıyor → iddia kırmızı', ['--revents=' + p], 'canlı kırpmayla saklanır');
  }

  // 5) Görseller deftere sızdı: base64 dosyaya yazılır.
  {
    const p = writeTmp('re-images.js', must(RE,
      '    if (Array.isArray(payload.images) && payload.images.length) {',
      '    if (false) {', 'images'));
    expectFail('görseller deftere sızdı → base64 iddiası kırmızı', ['--revents=' + p], 'görsel kareler');
  }

  // 6) Ayrıştırıcı `seq`'e göre sıralamıyor: karışık dosya yanlış çizelge kurar.
  {
    const p = writeTmp('re-sort.js', must(RE,
      '    events.sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));',
      '', 'sort'));
    expectFail('seq sıralaması kaldırıldı → karışık satır iddiası kırmızı', ['--revents=' + p], 'karışık satır');
  }

  // 7) Renderer çizelgeyi `reduce` ile kurmuyor (ayrık mutasyona dönüş).
  {
    const p = writeTmp('app-noreduce.js', mustFirst(APP,
      '            runEvents.reduce(msg, rv, { live: true });\n            const card = (j.id ?',
      '            const card = (j.id ?', 'reduce-covered'));
    expectFail('tool_result reduce çağrısı kaldırıldı → kapsam iddiası kırmızı', ['--appjs=' + p], 'tek uygulamadan');
  }

  // 8) Script sırası bozuldu: run-events.js app.js'ten SONRA yükleniyor.
  {
    let html = HTML.split('<script src="../providers/run-events.js"></script>').join('');
    html = html.split('<script src="app.js"></script>')
      .join('<script src="app.js"></script><script src="../providers/run-events.js"></script>');
    const p = writeTmp('index-order.html', html);
    expectFail('script sırası bozuldu → yükleme sırası iddiası kırmızı', ['--html=' + p], 'ÖNCE yüklenir');
  }

  // 9) Gateway deftere yazmıyor: SSE var, kalıcı kayıt yok.
  {
    const p = writeTmp('gw-noledger.js', must(GW,
      '        try { ledger.emit(event, payload); } catch { /* yoksay */ }',
      '', 'gw-ledger'));
    expectFail('gateway deftere yazmıyor → bağlama iddiası kırmızı', ['--gw=' + p], 'send deftere');
  }

  // 10) Açılış kurtarması kaldırıldı: defter yazılır ama çökme sonrası kimse
  //     okumaz — kalıcılık kullanıcıya ulaşmaz.
  {
    const p = writeTmp('app-norestore.js', mustFirst(APP,
      '      restoreInterruptedFromLedger().catch(',
      '      void 0; // kurtarma kaldırıldı\n      (() => {})(', 'restore-call'));
    expectFail('açılış kurtarması kaldırıldı → kurtarma iddiası kırmızı', ['--appjs=' + p], 'açılış kurtarması');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

let okCount = 0;
for (const r of out) {
  if (r.ok) okCount++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
}
console.log(`\n${okCount}/${out.length} geçti`);
process.exit(okCount === out.length ? 0 : 1);
