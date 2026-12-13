#!/usr/bin/env node
// F1 KAPISI — araç sözleşmesi kayıt defteri mutabakatı.
//
// NE ÖLÇER:
//   1. ŞEMA      — her kayıt zorunlu alanları taşır, enum alanları kapalı kümede.
//   2. KAPSAM    — mod setlerinde SUNULAN her araç kayıtlı (ya da dinamik desen).
//   3. ÜYELİK    — kaydın `modes` alanı ile gerçekten sunulan modlar AYNI.
//   4. İZİN      — kaydın `readOnly`/`approval` dediği ile `permission.js`in
//                  ask modundaki kararı çelişmiyor (yalnız izin motorunun
//                  yetkili olduğu dosya araçlarında; kapsam raporda yazılır).
//   5. ÖLÜ KAYIT — kayıttaki hiçbir profilde sunulmayan araç yok.
//   6. ARTIFACT  — `artifact` stratejisi yalnız gerçekten döküm yazan araçta
//                  (bugün: bash → .remona/tool-output/).
//
// NEDEN: kayıt defteri "tek kaynak" olacaksa, kaynağın kendisi sessizce
// ayrışmamalı. Ürün koduna dokunmaz; yalnız okur.
//
// Kullanım: node tools/toolcontract-check.mjs [--registry=<yol>] [--write]
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const rel = (p) => path.resolve(ROOT, p);
const argOf = (n, d) => {
  const hit = process.argv.find((a) => a.startsWith('--' + n + '='));
  return hit ? hit.slice(n.length + 3) : d;
};

const REGISTRY = argOf('registry', path.join('providers', 'tool-contract.js'));
const MODES = ['plan', 'build', 'ask', 'full'];

const results = [];
const pass = (name, extra = '') => results.push({ ok: true, name, extra });
const fail = (name, extra = '') => results.push({ ok: false, name, extra });

const contract = require(rel(REGISTRY));
const permission = require(rel(path.join('providers', 'permission.js')));
const agent = require(rel(path.join('providers', 'agent.js')));

const TOOLS = contract.TOOLS || {};
const FIXED = Object.keys(TOOLS);

// ── 1) şema ────────────────────────────────────────────────────────────────
const ENUMS = {
  readOnly: [true, false, 'by-action', 'by-command', 'by-server'],
  destructive: ['no', 'yes', 'conditional'],
  approval: ['never', 'write', 'always'],
  riskLevel: ['low', 'medium', 'high'],
  sideEffectScope: ['none', 'session', 'workspace', 'local-temp', 'process', 'network', 'desktop', 'external'],
  pathScope: ['none', 'args.path', 'args.paths', 'args.save_path', 'workspace'],
};
const REQUIRED = [
  'family', 'modes', 'readOnly', 'destructive', 'concurrentSafe', 'pathScope',
  'approval', 'riskLevel', 'sideEffectScope', 'timeoutMs', 'maxOutputBytes',
  'resultBudget', 'cancellation', 'defer',
];
const FAMILIES = new Set(Object.values(contract.FAMILIES || {}));

const schemaBad = [];
for (const name of FIXED) {
  const rec = TOOLS[name];
  for (const k of REQUIRED) {
    if (!(k in rec)) schemaBad.push(`${name}.${k} eksik`);
  }
  if (!FAMILIES.has(rec.family)) schemaBad.push(`${name}.family tanımsız: ${rec.family}`);
  for (const [k, allowed] of Object.entries(ENUMS)) {
    if (k in rec && !allowed.includes(rec[k])) schemaBad.push(`${name}.${k} = ${JSON.stringify(rec[k])} geçersiz`);
  }
  if (Array.isArray(rec.modes)) {
    for (const m of rec.modes) if (!MODES.includes(m)) schemaBad.push(`${name}.modes içinde bilinmeyen mod: ${m}`);
  } else {
    schemaBad.push(`${name}.modes dizi değil`);
  }
  if (typeof rec.concurrentSafe !== 'boolean') schemaBad.push(`${name}.concurrentSafe boolean değil`);
  if (typeof rec.defer !== 'boolean') schemaBad.push(`${name}.defer boolean değil`);
  const rb = rec.resultBudget || {};
  if (!['inline', 'truncate', 'artifact'].includes(rb.strategy)) schemaBad.push(`${name}.resultBudget.strategy geçersiz`);
  if (!rb.preview || !['head', 'tail'].includes(rb.preview.direction)) schemaBad.push(`${name}.resultBudget.preview.direction geçersiz`);
  if (!rb.preview || !(rb.preview.maxBytes >= 0)) schemaBad.push(`${name}.resultBudget.preview.maxBytes sayı değil`);
  const c = rec.cancellation || {};
  if (typeof c.cleanup !== 'boolean') schemaBad.push(`${name}.cancellation.cleanup boolean değil`);
  if (typeof c.userVisibleMessage !== 'string' || !c.userVisibleMessage.trim()) {
    schemaBad.push(`${name}.cancellation.userVisibleMessage boş`);
  }
  if (rec.timeoutMs != null) {
    if (!(rec.timeoutMs.default > 0) || !(rec.timeoutMs.max >= rec.timeoutMs.default)) {
      schemaBad.push(`${name}.timeoutMs {default,max} tutarsız`);
    }
  }
}
if (schemaBad.length) fail('şema', schemaBad.slice(0, 8).join(' · '));
else pass('şema', `${FIXED.length} kayıt · zorunlu ${REQUIRED.length} alan · enum kapalı kümelerde`);

// ── ölçüm: gerçekten sunulan setler ────────────────────────────────────────
const PROFILES = {
  plain: {},
  all: {
    computer: true, imageGen: true, collab: true, delegate: true,
    pluginTools: ['plug_demo'], mcpTools: ['mcp__demo__ping'], mcpLazy: true,
    vision: true, video: true, memoryMode: 'on',
  },
};
const offered = {};
for (const [pname, opts] of Object.entries(PROFILES)) {
  offered[pname] = {};
  for (const m of MODES) offered[pname][m] = (agent.toolNamesForMode(m, opts) || []).slice();
}

// ── 2) kapsam ──────────────────────────────────────────────────────────────
// Dinamik ad uzayları (mcp__…) kayıt defterinde desenle temsil edilir; eklenti
// araçları önek taşımadığı için kapsam denetimi YALNIZ `plain` profilinde
// yapılır (eklenti/MCP adları oraya girmez).
const isPluginHint = new Set(PROFILES.all.pluginTools || []);
const missing = [];
for (const m of MODES) {
  for (const t of offered.plain[m]) {
    if (isPluginHint.has(t)) continue;
    if (!contract.resolve(t)) missing.push(`${m}:${t}`);
  }
}
if (missing.length) fail('kapsam', `kayıtsız sunulan araç: ${[...new Set(missing)].join(', ')}`);
else pass('kapsam', `${MODES.map((m) => m + '=' + offered.plain[m].length).join(' ')} · hepsi kayıtlı`);

// ── 3) üyelik mutabakatı ───────────────────────────────────────────────────
// `modes` = araç ETKİNLEŞTİRİLDİĞİNDE hangi modlarda sunulur. Bu yüzden
// karşılaştırma profillerin BİRLEŞİMİNE yapılır: isteğe bağlı araçlar
// (computer, design_preview, video_*) yalnız `all` profilinde açılır, `plain`
// onları hiç görmez — `plain`e bakmak yanlış kırmızı üretirdi.
const anyOffered = {};
for (const m of MODES) {
  anyOffered[m] = new Set();
  for (const pname of Object.keys(offered)) for (const t of offered[pname][m]) anyOffered[m].add(t);
}
const membership = [];
for (const name of FIXED) {
  const declared = TOOLS[name].modes;
  for (const m of MODES) {
    const isOffered = anyOffered[m].has(name);
    const saysOffered = declared.includes(m);
    if (isOffered !== saysOffered) {
      membership.push(`${name}.${m}: kayıt ${saysOffered ? 'sunulur' : 'sunulmaz'} diyor, gerçek ${isOffered ? 'sunulur' : 'sunulmaz'}`);
    }
  }
}
if (membership.length) fail('mod üyeliği', membership.slice(0, 8).join(' · '));
else pass('mod üyeliği', `${FIXED.length} araç × ${MODES.length} mod kayıtla aynı`);

// ── 4) izin tutarlılığı ────────────────────────────────────────────────────
// Yalnız izin motorunun YETKİLİ olduğu dosya araçları: READ_ACTIONS/WRITE_ACTIONS
// dışındaki araçlarda `permission.decide` kaynak üretmediği için 'ask' döner ve
// o karar ajanın kendi yolundan geçer (yanlış pozitif olurdu).
const SAMPLES = {
  read_file: { path: 'orn.txt' }, glob: { pattern: '*' }, grep: { pattern: 'x', path: '.' },
  list_dir: { path: '.' }, diagnostics: {}, codebase: {},
  web_fetch: { url: 'https://example.com' }, web_search: { query: 'x' },
  list_mcp_resources: {}, read_mcp_resource: { uri: 'x://y' },
  write_file: { path: 'orn.txt', content: 'x' }, edit_file: { path: 'orn.txt' },
  patch: {}, generate_image: { prompt: 'x' }, diagram: { source: 'graph LR; A-->B' },
};
const sandbox = { resolve: (p) => String(p), rel: (p) => String(p).replace(/\\/g, '/') };
const authoritative = new Set([...permission.READ_ACTIONS, ...permission.WRITE_ACTIONS]);
const permBad = [];
let permChecked = 0;
for (const name of FIXED) {
  if (!authoritative.has(name)) continue;
  if (!offered.plain.ask.includes(name)) continue;
  permChecked++;
  const action = permission.actionForTool(name);
  const resources = permission.resourcesForTool(name, SAMPLES[name] || {}, sandbox);
  const effect = permission.decide({ action, resources }, permission.rulesForMode('ask'), []).effect;
  const rec = TOOLS[name];
  const expect = rec.readOnly === true ? 'allow' : 'ask';
  if (effect !== expect) permBad.push(`${name}: kayıt ${rec.readOnly === true ? 'salt-okuma' : 'yazan'} → beklenen ${expect}, motor ${effect}`);
}
if (permBad.length) fail('izin tutarlılığı', permBad.join(' · '));
else pass('izin tutarlılığı', `${permChecked} dosya aracı ask modunda kayıtla aynı`);

// bash ayrı kapıdan geçer: plan modu salt-okunur zorunluluğu.
if (TOOLS.bash) {
  const planWrite = permission.shellGate('git commit -m x', { mode: 'plan' });
  const askWrite = permission.shellGate('git commit -m x', { mode: 'ask' });
  const okPlan = planWrite.effect === 'deny';
  const okAsk = askWrite.effect === 'ask' || askWrite.effect === 'allow';
  if (okPlan && okAsk) pass('bash mod kapısı', 'plan→deny, ask→ask/allow (kayıt: modes plan+ask+full, readOnly by-command)');
  else fail('bash mod kapısı', `plan=${planWrite.effect} ask=${askWrite.effect}`);
}

// ── 5) ölü kayıt ───────────────────────────────────────────────────────────
const reachable = new Set();
for (const pname of Object.keys(offered)) for (const m of MODES) for (const t of offered[pname][m]) reachable.add(t);
const dead = FIXED.filter((n) => !reachable.has(n));
if (dead.length) fail('ölü kayıt', `hiçbir profilde sunulmuyor: ${dead.join(', ')}`);
else pass('ölü kayıt', `${FIXED.length} kaydın hepsi en az bir profilde sunuluyor`);

// ── 6) artifact stratejisi ─────────────────────────────────────────────────
// `artifact` = tavan aşılırsa TAM çıktı dosyaya yazılır. Bunu bugün yalnız
// bash yapıyor (agent.js: .remona/tool-output/). Başka bir araç iddia ederse
// ya yürütücü yazılmalı ya da kayıt düzeltilmeli.
const artifacts = FIXED.filter((n) => TOOLS[n].resultBudget.strategy === 'artifact').sort();
if (artifacts.join(',') === 'bash') pass('artifact stratejisi', 'yalnız bash (döküm yolu var)');
else fail('artifact stratejisi', `döküm yolu olmayan araçlar: ${artifacts.filter((n) => n !== 'bash').join(', ') || '(bash eksik)'}`);

// ── 7) paralellik politikası (F5 hazırlığı) ────────────────────────────────
const p1 = contract.parallelSafe({ name: 'read_file' }, { name: 'grep' }, false);
const p2 = contract.parallelSafe({ name: 'write_file' }, { name: 'read_file' }, false);
const p3 = contract.parallelSafe({ name: 'read_file' }, { name: 'list_dir' }, true);
if (p1.ok && !p2.ok && !p3.ok) pass('paralellik politikası', 'okuma+arama paralel, yazan araç değil, aynı yol paylaşılmaz');
else fail('paralellik politikası', `okuma/arama=${p1.ok} yazan=${p2.ok} aynı-yol=${p3.ok} (beklenen true/false/false)`);

// ── rapor ──────────────────────────────────────────────────────────────────
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
const okCount = results.filter((r) => r.ok).length;
console.log(`\n${okCount}/${results.length} geçti`);
process.exit(okCount === results.length ? 0 : 1);
