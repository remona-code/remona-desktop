#!/usr/bin/env node
// F0 KAPISI DUYARLILIK KANITI — `check:toolcall-events` gerçekten düşüyor mu?
//
// Kural (`.remona/rules/tooling-hazards.md` §5): duyarlılığı enjeksiyonla
// kanıtlanmamış kapı güvenilir sayılmaz. Bu betik her ihlali KOPYA dosyaya
// enjekte eder ve kapının kırmızıya döndüğünü ölçer. Ürün dosyalarına YAZMAZ.
//
// Kullanım: npm run probe:toolcall-events   (ya da node tools/toolcall-events-probe.mjs)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-events-'));
const GATE = path.join(ROOT, 'tools', 'toolcall-events-check.mjs');
const AGENT = fs.readFileSync(path.join(ROOT, 'providers', 'agent.js'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
const INV = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'toolcall-events.json'), 'utf8'));

const out = [];
function run(args) {
  const r = spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8', timeout: 240000, cwd: ROOT });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  return { code: r.status, fails: (text.match(/^FAIL.*$/gm) || []) };
}
function expectFail(name, args, needle) {
  const r = run(args);
  const hit = needle ? r.fails.some((f) => f.includes(needle)) : r.fails.length > 0;
  out.push({
    ok: r.code !== 0 && hit,
    name,
    detail: r.code !== 0 && hit ? r.fails[0] : 'beklenen kırmızı gelmedi: ' + (r.fails[0] || '(FAIL yok, kod ' + r.code + ')'),
  });
}
function writeInv(name, mutate) {
  const j = JSON.parse(JSON.stringify(INV));
  mutate(j);
  const p = path.join(tmp, name);
  fs.writeFileSync(p, JSON.stringify(j, null, 2), 'utf8');
  return p;
}

// 0) TEMİZ TABAN — enjeksiyonsuz koşu GEÇMELİ.
{
  const r = run([]);
  out.push({ ok: r.code === 0, name: 'taban: enjeksiyonsuz koşu geçiyor', detail: r.code === 0 ? '' : r.fails[0] || 'kod ' + r.code });
}

// 1) Kodda FAZLA olay: yeni emit envanterde yok.
{
  const p = path.join(tmp, 'agent-extra.js');
  fs.writeFileSync(p, AGENT.replace("emit('step'", "emit('bogus_event', { x: 1 }); emit('step'"), 'utf8');
  expectFail('kodda yeni emit → olay kümesi kırmızı', ['--agent=' + p], 'olay kümesi');
}

// 2) Kodda EKSİK olay: emit adı bozulur, envanterde eski ad kalır.
{
  const p = path.join(tmp, 'agent-missing.js');
  fs.writeFileSync(p, AGENT.replace(/emit\(\s*'guardian_warn'/g, "emit('guardian_warn_typo'"), 'utf8');
  expectFail('kodda emit adı bozuldu → olay kümesi kırmızı', ['--agent=' + p], 'olay kümesi');
}

// 3) Sabit değişti: paralellik 8 → 9.
{
  const p = path.join(tmp, 'agent-const.js');
  fs.writeFileSync(p, AGENT.replace(/const TOOL_PARALLEL_LIMIT = 8/, 'const TOOL_PARALLEL_LIMIT = 9'), 'utf8');
  expectFail('bütçe sabiti değişti → sabit kapısı kırmızı', ['--agent=' + p], 'bütçe sabitleri');
}

// 4) Tüketici kayboldu: renderer'dan bir case silinir.
{
  const p = path.join(tmp, 'app-no-case.js');
  fs.writeFileSync(p, APP.replace(/case\s+'tool_result'\s*:/, "case 'tool_result_REMOVED':"), 'utf8');
  expectFail('renderer case silindi → tüketici kırmızı', ['--app=' + p], 'olay tüketicisi');
}

// 5) Envanterden olay silindi: kodda var, kayıtta yok.
{
  const p = writeInv('inv-missing.json', (j) => { delete j.events.tool_batch; });
  expectFail('envanterden olay silindi → küme kırmızı', ['--inventory=' + p], 'olay kümesi');
}

// 6) Araç seti kaydı koptu: olmayan araç kayda eklenir.
{
  const p = writeInv('inv-tool.json', (j) => { j.tools.sets.plain.plan.push('ghost_tool'); });
  expectFail('araç seti kaydı koptu → araç setleri kırmızı', ['--inventory=' + p], 'araç setleri');
}

// 7) İstisna listesi bayat: artık tüketilen bir olay listede kalır.
{
  const p = writeInv('inv-stale-orphan.json', (j) => { j.orphansAllowed = [...j.orphansAllowed, 'tool_result']; });
  expectFail('istisna listesi bayatladı → kırmızı', ['--inventory=' + p], 'tüketicisiz olay');
}

// 8) Gerekçesiz ölü olay: istisna listesinden gerçek bir ölü olay çıkarılır.
{
  const p = writeInv('inv-new-orphan.json', (j) => { j.orphansAllowed = ['fs_changed']; });
  expectFail('gerekçesiz yeni ölü olay → kırmızı', ['--inventory=' + p], 'tüketicisiz olay');
}

let okCount = 0;
for (const r of out) {
  if (r.ok) okCount++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
}
console.log(`\n${okCount}/${out.length} geçti`);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(okCount === out.length ? 0 : 1);
