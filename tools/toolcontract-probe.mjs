#!/usr/bin/env node
// F1 KAPISI DUYARLILIK KANITI — `check:toolcontract` gerçekten düşüyor mu?
//
// Kayıt defterinin KOPYASI `providers/` içine yazılır: dosya `./permission.js`
// göreli olarak yüklediği için kopya başka dizinde çalışmaz. Kopya her denemeden
// sonra silinir; ürün dosyalarına dokunulmaz.
//
// Kullanım: npm run probe:toolcontract
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'tools', 'toolcontract-check.mjs');
const SRC = fs.readFileSync(path.join(ROOT, 'providers', 'tool-contract.js'), 'utf8');
const PROBE_REL = path.join('providers', '.tc-probe.js');
const PROBE_ABS = path.join(ROOT, PROBE_REL);

const out = [];
function run(regRel) {
  const r = spawnSync(process.execPath, [GATE, '--registry=' + regRel], { encoding: 'utf8', timeout: 240000, cwd: ROOT });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  return { code: r.status, fails: (text.match(/^FAIL.*$/gm) || []) };
}
function expectFail(name, mutate, needle) {
  const mutated = mutate(SRC);
  if (mutated === SRC) {
    out.push({ ok: false, name, detail: 'enjeksiyon uygulanamadı (desen eşleşmedi) — kapı kanıtlanmadı' });
    return;
  }
  fs.writeFileSync(PROBE_ABS, mutated, 'utf8');
  try {
    const r = run(PROBE_REL);
    const hit = r.fails.some((f) => f.includes(needle));
    out.push({ ok: r.code !== 0 && hit, name, detail: r.code !== 0 && hit ? r.fails[0] : 'beklenen kırmızı gelmedi: ' + (r.fails[0] || 'kod ' + r.code) });
  } finally {
    try { fs.unlinkSync(PROBE_ABS); } catch { /* yoksay */ }
  }
}

// 0) TEMİZ TABAN
{
  const r = run(path.join('providers', 'tool-contract.js'));
  out.push({ ok: r.code === 0, name: 'taban: enjeksiyonsuz koşu geçiyor', detail: r.code === 0 ? '' : r.fails[0] || 'kod ' + r.code });
}

// 1) KAPSAM — sunulan bir aracın kaydı silinir (ad bozulur).
expectFail('kayıttan araç silindi → kapsam kırmızı', (s) => s.replace('  read_file: {', '  read_fileX: {'), 'kapsam');

// 2) ŞEMA (enum) — geçersiz risk seviyesi.
expectFail('enum dışı değer → şema kırmızı', (s) => s.replace("riskLevel: 'low',", "riskLevel: 'trivial',"), 'şema');

// 3) ŞEMA (eksik alan) — bash kaydından pathScope çıkarılır.
expectFail('zorunlu alan eksik → şema kırmızı', (s) => s.replace(/(  bash: \{[\s\S]*?)    pathScope: 'workspace',/, '$1'), 'şema');

// 4) ÜYELİK — read_file plan modundan çıkarılmış gibi kayıt bozulur.
expectFail(
  'mod üyeliği koptu → kırmızı',
  (s) => s.replace(/(  read_file: \{[\s\S]*?)modes: \['plan', 'build', 'ask', 'full'\],/, "$1modes: ['build', 'ask', 'full'],"),
  'mod üyeliği',
);

// 5) İZİN — salt-okuma aracı yazan gibi işaretlenir.
expectFail('readOnly çelişkisi → izin kırmızı', (s) => s.replace('    readOnly: true,\n', '    readOnly: false,\n'), 'izin tutarlılığı');

// 6) ARTIFACT — döküm yolu olmayan araca artifact stratejisi verilir.
expectFail(
  'artifact yanlış araca → kırmızı',
  (s) => s.replaceAll("budget('truncate', 65536, 65536, 'head')", "budget('artifact', 65536, 65536, 'head')"),
  'artifact stratejisi',
);

// 7) PARALELLİK — yazan araç eşzamanlı güvenli işaretlenir.
expectFail(
  'write_file eşzamanlı güvenli → kırmızı',
  (s) => s.replace(
    /destructive: 'yes', \/\/ dosyanın tamamını değiştirir\s*concurrentSafe: false,/,
    "destructive: 'yes', // dosyanın tamamını değiştirir\n    concurrentSafe: true,",
  ),
  'paralellik politikası',
);

let okCount = 0;
for (const r of out) {
  if (r.ok) okCount++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
}
console.log(`\n${okCount}/${out.length} geçti`);
process.exit(okCount === out.length ? 0 : 1);
