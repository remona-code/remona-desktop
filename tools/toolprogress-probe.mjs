#!/usr/bin/env node
// F2 KAPISI DUYARLILIK KANITI — `check:toolprogress` gerçekten düşüyor mu?
//
// Kural (`.remona/rules/tooling-hazards.md` §5): duyarlılığı enjeksiyonla
// kanıtlanmamış kapı güvenilir sayılmaz. Bu betik her ihlali KOPYA dosyaya
// enjekte eder ve kapının kırmızıya döndüğünü ölçer. Ürün dosyalarına YAZMAZ.
//
// Kopya `providers/` YANINA yazılır (nokta önekli): yürütücü modülün göreli
// `require('./sandbox')` çözümlemesi bozulmasın. Koşu sonunda silinir.
//
// Kullanım: npm run probe:toolprogress   (ya da node tools/toolprogress-probe.mjs)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'tools', 'toolprogress-check.mjs');
const AGENT = fs.readFileSync(path.join(ROOT, 'providers', 'agent.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8');
const INV = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'toolcall-events.json'), 'utf8'));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-progress-'));
// Kopyalar: `providers/` (yürütücü) ve serbest metin dosyaları tmp'de.
const agentDir = path.join(ROOT, 'providers');
const strays = [];
let agentSeq = 0;
function writeAgent(text) {
  const p = path.join(agentDir, `.tp-probe-${process.pid}-${++agentSeq}.js`);
  fs.writeFileSync(p, text, 'utf8');
  strays.push(p);
  return p;
}
const writeTmp = (name, text) => {
  const p = path.join(tmp, name);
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
  if (!text.includes(from)) throw new Error(`enjeksiyon çapası bulunamadı (${label}): ${from.slice(0, 60)}`);
  return text.split(from).join(to);
}

try {
  // 0) TEMİZ TABAN — enjeksiyonsuz koşu GEÇMELİ.
  {
    const r = run([]);
    out.push({ ok: r.code === 0, name: 'taban: enjeksiyonsuz koşu geçiyor', detail: r.code === 0 ? '' : (r.fails[0] || 'kod ' + r.code) });
  }

  // 1) THROTTLE kaldırıldı: her parça anında yayınlanır.
  {
    const p = writeAgent(must(AGENT,
      'else if (!timer) timer = setTimeout(send, BASH_PROGRESS_INTERVAL_MS);',
      'else send();', 'throttle'));
    expectFail('throttle kaldırıldı → eşik iddiası kırmızı', ['--agent=' + p], 'throttle');
  }

  // 2) Parça tavanı kaldırıldı: tek olay sınırsız büyür.
  {
    const p = writeAgent(must(AGENT,
      'if (bytes > TOOL_PROGRESS_MAX_BYTES) {',
      'if (false && bytes > TOOL_PROGRESS_MAX_BYTES) {', 'cap'));
    expectFail('parça tavanı kaldırıldı → tavan iddiası kırmızı', ['--agent=' + p], '4 KiB tavanını aşmaz');
  }

  // 3) end() kuyruğu bıraktı: son parça kaybolur.
  {
    const p = writeAgent(AGENT.replace(/closed = true;\r?\n\s*send\(\);/, 'closed = true;'));
    if (p && fs.readFileSync(p, 'utf8') === AGENT) throw new Error('enjeksiyon çapası bulunamadı (end)');
    expectFail('end() kuyruğu bıraktı → son parça iddiası kırmızı', ['--agent=' + p], 'end() kalan parçayı');
  }

  // 4) Renderer canlı alanı KAPATMIYOR: nihai çıktı canlı alanla çakışır.
  {
    const p = writeTmp('app-no-close.js', must(APP,
      "toolLive.delete(String(item.id || j.id || ''));",
      '/* kapatma kaldırıldı */;', 'close'));
    expectFail('tool_result canlı alanı kapatmıyor → kırmızı', ['--appjs=' + p], 'canlı alanı KAPATIR');
  }

  // 5) Renderer olayı hiç işlemiyor (case adı bozuldu).
  {
    const p = writeTmp('app-no-case.js', must(APP,
      "case 'tool_call_progress': {",
      "case 'tool_call_progress_REMOVED': {", 'case'));
    expectFail('renderer case silindi → işleyici iddiası kırmızı', ['--appjs=' + p], 'renderer olayı işler');
  }

  // 6) Olay KALICI yola sızdı: canlı parça zaman çizelgesine yazılıyor.
  {
    const p = writeTmp('app-leak.js', must(APP,
      "case 'tool_call_progress': {",
      "case 'tool_call_progress': {\n            msg.timeline.push({ kind: 'tool', live: j.chunk });", 'leak'));
    expectFail('canlı parça zaman çizelgesine sızdı → kırmızı', ['--appjs=' + p], 'zaman çizelgesine YAZILMAZ');
  }

  // 7) Kart imzası canlı sırayı taşımıyor: parça gelir, kart yeniden basılmaz.
  {
    const p = writeTmp('app-sig.js', must(APP, '(live ? live.seq : 0)', "''", 'sig'));
    expectFail('imza canlı sırayı taşımıyor → yeniden basım iddiası kırmızı', ['--appjs=' + p], 'canlı sırayı taşır');
  }

  // 8) CSS rozeti kaldırıldı: "canlı" durumu görsel olarak yok.
  {
    const p = writeTmp('styles-nobadge.css', must(CSS, '.tool-live-badge {', '.tool-live-badge-x {', 'css'));
    expectFail('CSS rozet kuralı silindi → kırmızı', ['--css=' + p], 'CSS: canlı gövde');
  }

  // 9) Envanterden olay silindi: F0 kapısıyla bağ koptu.
  {
    const j = JSON.parse(JSON.stringify(INV));
    delete j.events.tool_call_progress;
    const p = writeTmp('inv-missing.json', JSON.stringify(j, null, 2));
    expectFail('envanterden olay silindi → kayıt iddiası kırmızı', ['--inventory=' + p], 'envanterinde kayıtlı');
  }
} finally {
  for (const p of strays) { try { fs.unlinkSync(p); } catch { /* zaten yok */ } }
  fs.rmSync(tmp, { recursive: true, force: true });
}

let okCount = 0;
for (const r of out) {
  if (r.ok) okCount++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
}
console.log(`\n${okCount}/${out.length} geçti`);
console.log(`kalan kopya: ${strays.filter((p) => fs.existsSync(p)).length}`);
process.exit(okCount === out.length ? 0 : 1);
