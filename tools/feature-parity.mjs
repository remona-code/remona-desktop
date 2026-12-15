#!/usr/bin/env node
// Özellik paritesi ölçüm kapısı (ağsız, Electron'suz, dış kaynak gerektirmez).
//
// NEDEN: yetenek iddiaları sohbet notu olarak kalırsa çürür.
// Bu kapı her konsepti reMona'nın KENDİ dosyalarında sayar ve tabanı
// (`min`) tutar: bir yetenek sessizce silinirse ya da taban güncellenmeden
// gerilerse kapı düşer. Faz tamamlandığında `--update` tabanı yeniler.
//
// KURAL: bu betik ve veri dosyası taramanın DIŞINDADIR (`scan.skipFiles`).
// Aksi hâlde dosyadaki konsept adları kendi kendini kanıt sayardı.
//
// KULLANIM:
//   node tools/feature-parity.mjs            → insan tablosu + kapı
//   node tools/feature-parity.mjs --json     → makine çıktısı
//   node tools/feature-parity.mjs --update   → tabanı bugünkü ölçümle yenile
//   node tools/feature-parity.mjs --list     → yalnız tablo (kapı düşmez)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_PATH = path.join(import.meta.dirname, 'feature-parity.json');
const requireCjs = createRequire(import.meta.url);
const argv = new Set(process.argv.slice(2));
const asJson = argv.has('--json');
const update = argv.has('--update');
const listOnly = argv.has('--list');

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── veri yükleme ────────────────────────────────────────────────────────────

let data = null;
try {
  data = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
} catch (e) {
  console.error(`feature-parity: veri dosyası okunamadı — ${(e && e.message) || e}`);
  process.exit(1);
}

const scan = data.scan || {};
const concepts = Array.isArray(data.concepts) ? data.concepts : [];

// ── veri bütünlüğü iddiaları ────────────────────────────────────────────────

check('veri: sürüm 1', data.version === 1, data.version);
check('veri: en az 30 konsept', concepts.length >= 30, concepts.length);
check('veri: kimlikler benzersiz', new Set(concepts.map((c) => c.id)).size === concepts.length);
check(
  'veri: her konseptte ad/desen/taban var',
  concepts.every((c) => typeof c.id === 'string' && c.id && typeof c.name === 'string' && c.name && typeof c.pattern === 'string' && c.pattern && Number.isFinite(c.min)),
  concepts.filter((c) => !(c.id && c.name && c.pattern && Number.isFinite(c.min))).map((c) => c.id).join(','),
);
check(
  'veri: taban taşma tavanını aşmaz',
  concepts.every((c) => !Number.isFinite(c.max) || c.min <= c.max),
  concepts.filter((c) => Number.isFinite(c.max) && c.min > c.max).map((c) => c.id).join(','),
);

// Her desen derlenebilmeli: bozuk regex kapıyı sessizce körleştirir.
const compiled = [];
const badPatterns = [];
for (const c of concepts) {
  try {
    compiled.push({ c, re: new RegExp(c.pattern, c.flags || 'i') });
  } catch (e) {
    badPatterns.push(`${c.id}: ${(e && e.message) || e}`);
  }
}
check('veri: tüm desenler derlenir', badPatterns.length === 0, badPatterns.join(' | '));
check('veri: tarama kökü tanımlı', Array.isArray(scan.dirs) && scan.dirs.length > 0);
check('veri: kendi dosyaları tarama dışında', (scan.skipFiles || []).some((f) => /feature-parity\.json$/.test(f)));

// ── tarama ──────────────────────────────────────────────────────────────────

const exts = new Set((scan.ext || ['js', 'mjs', 'cjs', 'json', 'html', 'css']).map((e) => '.' + e));
const skipDirs = new Set(scan.skipDirs || ['node_modules', 'vendor']);
const skipFiles = new Set((scan.skipFiles || []).map((f) => f.replace(/\\/g, '/')));

function walk(dir, out) {
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    if (skipDirs.has(e.name)) continue;
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (exts.has(path.extname(e.name).toLowerCase())) out.push(p);
  }
  return out;
}

const files = [];
for (const d of scan.dirs || []) files.push(...walk(path.join(ROOT, d), []));
for (const f of scan.top || []) {
  const p = path.join(ROOT, f);
  if (fs.existsSync(p)) files.push(p);
}

const cache = new Map();
function textOf(file) {
  if (!cache.has(file)) {
    try {
      cache.set(file, fs.readFileSync(file, 'utf8'));
    } catch {
      cache.set(file, '');
    }
  }
  return cache.get(file);
}

const rows = [];
for (const { c, re } of compiled) {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  let hits = 0;
  const where = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    if (skipFiles.has(rel)) continue;
    const t = textOf(file);
    if (!t) continue;
    const m = t.match(g);
    if (m && m.length) {
      hits += m.length;
      if (where.length < 3) where.push(rel);
    }
  }
  rows.push({ id: c.id, name: c.name, hits, files: where.length, where, min: c.min, max: c.max, gap: !!c.gap, target: c.target, phase: c.phase });
}

// ── taban iddiaları ─────────────────────────────────────────────────────────

// Her konsept için taban tutmalı: düşen sayı = silinmiş yetenek.
for (const r of rows) {
  const okMin = r.hits >= r.min;
  const okMax = !Number.isFinite(r.max) || r.hits <= r.max;
  check(`${r.id}: taban ${r.min}`, okMin, `bugün ${r.hits}`);
  if (Number.isFinite(r.max)) check(`${r.id}: tavan ${r.max}`, okMax, `bugün ${r.hits}`);
}

// ── envanter iddiaları ──────────────────────────────────────────────────────

const inv = data.inventory || {};
check('envanter: taranan dosya tabanı', files.length >= (inv.minScannedFiles || 200), files.length);
check('envanter: ajan dosyası var', !inv.requireAgentFile || fs.existsSync(path.join(ROOT, inv.requireAgentFile)), inv.requireAgentFile);

let checkCount = 0;
let handleCount = 0;
let skillDirs = 0;
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  checkCount = Object.keys(pkg.scripts || {}).filter((k) => k.startsWith('check:')).length;
} catch { /* sayı 0 kalır, iddia düşer */ }
check('envanter: check:* script tabanı', checkCount >= (inv.minCheckScripts || 150), checkCount);

try {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  handleCount = (mainSrc.match(/ipcMain\.(handle|on)\(/g) || []).length;
} catch { /* sayı 0 kalır */ }
check('envanter: IPC yüzeyi tabanı', handleCount >= (inv.minIpcHandles || 100), handleCount);

try {
  skillDirs = fs.readdirSync(path.join(ROOT, '.remona', 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).length;
} catch { /* temiz kurulum: 0 */ }

// Yerel beceri klasörü KULLANICI durumudur (`<kökte>/.remona/skills`, git'te yok):
// temiz kurulumda 0 olması normaldir ve kapı düşmemelidir. Bu yüzden iddia
// SAYIYA değil, yükleyicinin GEÇİCİ kökte bir SKILL.md bulmasına bakar; beceri
// yeteneği silinirse (providers/skills.js) bu iddia düşer. check:skills aynı
// yükleyiciyi 123 iddiayla ayrıca sınar; buradaki test envanterin kendisi için.
let skillLoaderOk = false;
let skillLoaderDetail = '';
try {
  process.env.REMONA_SKILLS_HOME = ''; // kullanıcı tercihleri izole
  const skillsMod = requireCjs(path.join(ROOT, inv.skillLoader || path.join('providers', 'skills.js')));
  const tmpSkillRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-parity-skills-'));
  try {
    const wsSkill = path.join(tmpSkillRoot, 'ws');
    const skillDir = path.join(wsSkill, '.remona', 'skills', 'parite-envanter');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'),
      '---\nname: parite-envanter\ndescription: envanter davranış testi\n---\n\ngövde', 'utf8');
    const found = skillsMod.loadSkills(wsSkill, { home: '' });
    skillLoaderOk = found.some((s) => s.name === 'parite-envanter' && s.source === 'workspace');
    skillLoaderDetail = `${found.length} beceri`;
  } finally {
    fs.rmSync(tmpSkillRoot, { recursive: true, force: true });
  }
} catch (e) {
  skillLoaderDetail = (e && e.message) || String(e);
}
check('envanter: beceri yükleyici davranışı (geçici kök)', skillLoaderOk, skillLoaderDetail);

// ── tablo ───────────────────────────────────────────────────────────────────

const pad = (s, n) => String(s).padEnd(n).slice(0, n);
const gaps = rows.filter((r) => r.gap);
const closed = gaps.filter((r) => r.hits > 0);

if (!asJson) {
  console.log(pad('KONSEPT', 44) + pad('HIT', 8) + pad('TABAN', 8) + 'DURUM');
  for (const r of rows) {
    const nerede = r.phase == null ? 'kapsam dışı' : `faz ${r.phase}`;
    const durum = r.gap ? (r.hits > 0 ? `KAPANDI (hedef ${r.target})` : `BOŞLUK (${nerede})`) : r.hits < r.min ? 'DÜŞTÜ' : 'var';
    console.log(pad(r.name, 44) + pad(r.hits, 8) + pad(r.min, 8) + durum);
  }
  console.log('\n--- özet ---');
  console.log(`konsept: ${rows.length} · boşluk: ${gaps.length - closed.length} · kapanan: ${closed.length} · taranan dosya: ${files.length}`);
  console.log(`check:* script: ${checkCount} · IPC: ${handleCount} · beceri klasörü: ${skillDirs}`);
}

if (update) {
  for (const c of data.concepts) {
    const r = rows.find((x) => x.id === c.id);
    if (!r) continue;
    c.min = r.hits;
    // Tavan yalnız taşma koruması: tabanın üstünde bol pay bırakılır.
    c.max = r.hits === 0 ? (Number.isFinite(c.max) ? c.max : 0) : Math.ceil(r.hits * 1.6) + 40;
    if (r.hits > 0 && c.gap) delete c.gap;
  }
  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
  if (!asJson) console.log(`\ntaban güncellendi: ${path.relative(ROOT, DATA_PATH)}`);
}

if (asJson) {
  console.log(JSON.stringify({ rows, summary: { concepts: rows.length, gaps: gaps.length - closed.length, closed: closed.length, files: files.length, checks: checkCount, handles: handleCount, skills: skillDirs } }, null, 2));
}

if (listOnly) process.exit(0);

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
if (!asJson) {
  for (const r of failed) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
  console.log(`\n=== feature-parity === ${results.length - failed.length}/${results.length} geçti`);
}
if (failed.length) process.exit(1);
