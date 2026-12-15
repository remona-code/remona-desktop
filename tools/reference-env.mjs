#!/usr/bin/env node
// Referans sürüm kaydı (A01 — REMONA-PLAN.md §11 A01, §02 "Yerel kontrol kaydı", §07 1–2. gün).
//
// NEDEN: planlama incelemesindeki bütün sayılar (critic 41/41, feature-parity
// 74/85, wiring PASS …) GELİŞTİRİCİ AĞACINDA, kirli bir node_modules ile
// ölçüldü. O ağaçta `npm ls --depth=0` çok sayıda "extraneous" paket gösteriyor
// (rea-agents artıkları: @babel/*, @xterm/*, @modelcontextprotocol/* …). Yani
// "bugün ölçülen sayı" ile "temiz kurulumda ölçülecek sayı" aynı şey değil;
// sayılar kıyaslanabilir değilse eşikler de anlamsızlaşır.
//
// Bu araç referans sürümü TEK bir kayda bağlar:
//   { kaynak özeti, kilit dosyası özeti, Node, npm, işletim sistemi, kurulum özeti }
// ve iki TEMİZ kurulumun aynı kaydı ürettiğini `--prove` ile sınar.
// Kabul ölçütü (plan §11 A01): "Kaynak özeti, kilit dosyası, Node ve işletim
// sistemi aynı kayıtla iki temiz kurulumda eşleşir."
//
// KULLANIM:
//   node tools/reference-env.mjs                  → kaydı hesapla (insan tablosu)
//   node tools/reference-env.mjs --json           → makine çıktısı (dosya tablosuz)
//   node tools/reference-env.mjs --root DIR       → başka bir ağaç için kayıt
//   node tools/reference-env.mjs --verify         → ağacı sabit kayıtla karşılaştır
//   node tools/reference-env.mjs --prove          → iki temiz kurulum + CI ölçümleri
//   node tools/reference-env.mjs --prove --pin    → ispat geçerse kaydı yaz
//   node tools/reference-env.mjs --audit-deps     → bağımlılık kapanışı denetimi
//
// Ek bayraklar:
//   --source DIR     --prove kaynağı (varsayılan: --root). Donmuş taban için kullanın.
//   --record FILE    sabit kayıt yolu (varsayılan: betiğin yanındaki reference-env.json)
//   --in-place FILE  yerinde (kirli node_modules'lu) ölçüm tablosu; --prove tabloya katar
//   --timeout-ms N   --prove'da ölçüm başına süre sınırı (varsayılan 180000)
//   --keep           --prove geçici kopyalarını silme (inceleme için)
//   --deep           kayıt modunda node_modules ağacı özetini de hesapla (yavaş)
//   --json           makine çıktısı
//
// ÇIKIŞ KODLARI
//   0  PASS / eşleşti
//   1  MISMATCH: kayıt veya ölçümler farklı (--verify'da ağaç kayıttan farklı)
//   2  DOĞRULANMADI: ağ/registry yok (npm ci ağ hatasıyla düştü)
//   3  DOĞRULANMADI: kurulum yapılamadı (npm ci başka bir nedenle düştü)
//   64 kullanım hatası
//
// SINIRLAR (dürüstçe):
//   · Kayıt TEK işletim sistemi + TEK Node/npm zinciri için doğrulanır. CI Node 22
//     kullanır; Node 22 ispatı ayrıca koşulmalıdır (bu araç yerel Node'u kaydeder).
//   · --prove Electron BAŞLATMAZ. Electron'u spawn eden betikler ATLANIR (aşağıda
//     ELECTRON_LAUNCH_EVIDENCE). electron@44.5.1'de `require('electron')` ikiliyi
//     tembel indirir ve install.js ELECTRON_SKIP_BINARY_DOWNLOAD'ı OKUMAZ; bu yüzden
//     env değişkeni güvence değildir, tek güvence betiği hiç koşmamaktır.
//   · Canlı model sağlayıcısı, ücretli API, Electron penceresi ve paketli uygulama
//     bu araç tarafından ASLA çalıştırılmaz.

'use strict';

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { builtinModules } from 'node:module';

const HERE = import.meta.dirname;
const DEFAULT_ROOT = path.resolve(HERE, '..');
const DEFAULT_RECORD = path.join(HERE, 'reference-env.json');
const RECORD_REL = 'tools/reference-env.json';

// Özet algoritması sürümü: algoritma değişirse özet de görünür biçimde değişsin.
const DIGEST_VERSION = 1;

// ── kaynak özetinden DIŞLANANLAR (doc: docs/REFERANS-KAYIT.md) ───────────────
// Derleme/bağımlılık/durum çıktıları kaynak sayılmaz: her kurulumda ve her
// çalıştırmada değişirler, kaynak kimliğine girmemelidirler.
//
// `node_modules` ve `dist*` YALNIZ ağaç kökünde dışlanır: kökteki node_modules
// kurulum dizinidir, dist* derleme çıktısıdır. Kaynak içinde (ör.
// tools/fixtures/repomap/node_modules) böyle bir dizin sürüme girmiş fikstür
// olabilir; onu dışlamak kaynak kimliğini körleştirirdi.
const ROOT_ONLY_SKIP_DIRS = new Set(['node_modules']);
const ROOT_ONLY_SKIP_PREFIXES = ['dist'];
const SKIP_DIR_NAMES = new Set(['out', 'artifacts', '.remona', '.git']);
const SKIP_DIR_PREFIXES = ['.tmp-'];
const SKIP_FILE_SUFFIXES = ['.log', '.blockmap'];

// ── CLI ─────────────────────────────────────────────────────────────────────

function usage() {
  console.log(`reference-env — referans sürüm kaydı (A01)

KULLANIM
  node tools/reference-env.mjs [--root DIR] [--json]
  node tools/reference-env.mjs --verify [--root DIR] [--record FILE] [--json]
  node tools/reference-env.mjs --prove [--source DIR] [--pin] [--keep] [--json]
  node tools/reference-env.mjs --audit-deps [--root DIR] [--json]

BAYRAMLAR
  --root DIR       incelenecek ağaç (varsayılan: depo kökü)
  --source DIR     --prove'un kopyalayacağı kaynak (varsayılan: --root)
  --record FILE    sabit kayıt dosyası (varsayılan: tools/reference-env.json)
  --in-place FILE  yerinde ölçüm tablosu (JSON; --prove karşılaştırmasına girer)
  --pin            --prove PASS ise kaydı --record yoluna yaz
  --timeout-ms N   ölçüm başına süre sınırı (varsayılan 180000)
  --keep           geçici kopyaları silme
  --deep           kayıt modunda node_modules ağaç özeti
  --json           makine çıktısı

ÇIKIŞ: 0 PASS · 1 MISMATCH · 2 DOĞRULANMADI (ağ) · 3 DOĞRULANMADI (npm ci) · 64 kullanım`);
}

function parseArgs(argv) {
  const o = {
    root: DEFAULT_ROOT,
    source: null,
    record: DEFAULT_RECORD,
    inPlaceFile: null,
    json: false,
    verify: false,
    prove: false,
    audit: false,
    pin: false,
    keep: false,
    deep: false,
    timeoutMs: 180000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--verify') o.verify = true;
    else if (a === '--prove') o.prove = true;
    else if (a === '--audit-deps') o.audit = true;
    else if (a === '--pin') o.pin = true;
    else if (a === '--keep') o.keep = true;
    else if (a === '--deep') o.deep = true;
    else if (a === '--root') o.root = path.resolve(need(argv, ++i, '--root'));
    else if (a === '--source') o.source = path.resolve(need(argv, ++i, '--source'));
    else if (a === '--record') o.record = path.resolve(need(argv, ++i, '--record'));
    else if (a === '--in-place') o.inPlaceFile = path.resolve(need(argv, ++i, '--in-place'));
    else if (a === '--timeout-ms') {
      const v = Number(need(argv, ++i, '--timeout-ms'));
      o.timeoutMs = Number.isFinite(v) && v >= 1000 ? v : 180000;
    }
    else if (a === '--help' || a === '-h') {
      usage();
      process.exit(0);
    } else {
      console.error(`reference-env: bilinmeyen bayrak: ${a}`);
      usage();
      process.exit(64);
    }
  }
  const modes = [o.verify, o.prove, o.audit].filter(Boolean).length;
  if (modes > 1) {
    console.error('reference-env: --verify, --prove ve --audit-deps aynı anda kullanılamaz');
    process.exit(64);
  }
  if (!fs.existsSync(o.root)) {
    console.error(`reference-env: kök bulunamadı: ${o.root}`);
    process.exit(64);
  }
  return o;
}

function need(argv, i, flag) {
  const v = argv[i];
  if (v == null || v.startsWith('--')) {
    console.error(`reference-env: ${flag} bir değer bekler`);
    process.exit(64);
  }
  return v;
}

// ── ortak yardımcılar ───────────────────────────────────────────────────────

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

const relOf = (root, p) => path.relative(root, p).replace(/\\/g, '/');

// Git `autocrlf` farkını özetten çıkarır: metin dosyalarında CRLF→LF.
// "Metin mi?" kararı git'in sezgisiyle aynı: ilk 8000 baytta NUL yoksa metin.
// (git de ilk ~8000 bayta bakar; .gitattributes yoksa bu sezgisel kural geçerli.)
function isBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function normalizedBytes(buf) {
  if (isBinary(buf)) return buf;
  if (buf.indexOf(13) === -1) return buf; // CR yok: dokunma
  const out = Buffer.allocUnsafe(buf.length);
  let j = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10) continue;
    out[j++] = buf[i];
  }
  return out.subarray(0, j);
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function skipDirName(name, atRoot = false) {
  if (atRoot && ROOT_ONLY_SKIP_DIRS.has(name)) return true;
  if (atRoot) {
    for (const pre of ROOT_ONLY_SKIP_PREFIXES) if (name.startsWith(pre)) return true;
  }
  if (SKIP_DIR_NAMES.has(name)) return true;
  for (const pre of SKIP_DIR_PREFIXES) if (name.startsWith(pre)) return true;
  return false;
}

function skipFileName(name) {
  return SKIP_FILE_SUFFIXES.some((suf) => name.endsWith(suf));
}

// ── kaynak özeti ────────────────────────────────────────────────────────────
//
// files: sıralı { göreli/yol → dosya özeti } haritası; digest: bu haritanın
// kanonik satırları üzerinden sha256. Böylece özet OS'e, checkout ayarına ve
// dosya okuma sırasına bağlı değildir. Boş dizinler sayılmaz (git de tutmaz).
function collectSource(root, extraSkip = new Set()) {
  const files = new Map();
  let bytes = 0;
  let skippedDirs = 0;
  let symlinks = 0;

  const walk = (dir, rel) => {
    let ents;
    try {
      ents = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      throw new Error(`dizin okunamadı: ${dir} (${(e && e.message) || e})`);
    }
    ents.sort(byName);
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skipDirName(e.name, rel === '')) {
          skippedDirs++;
          continue;
        }
        walk(full, r);
        continue;
      }
      if (!e.isFile() && !e.isSymbolicLink()) continue;
      if (skipFileName(e.name) || r === RECORD_REL || extraSkip.has(r)) continue;
      let raw;
      if (e.isSymbolicLink()) {
        // Sembolik bağ: hedef metni özetlenir (içerik okunmaz).
        raw = Buffer.from('link:' + fs.readlinkSync(full).replace(/\\/g, '/'), 'utf8');
        symlinks++;
      } else {
        raw = fs.readFileSync(full);
      }
      files.set(r, sha256(normalizedBytes(raw)));
      bytes += raw.length;
    }
  };

  walk(root, '');

  const h = crypto.createHash('sha256');
  h.update(`remona-reference-env/${DIGEST_VERSION}\n`);
  for (const rel of [...files.keys()].sort()) h.update(rel + '\0' + files.get(rel) + '\n');

  return { files, digest: h.digest('hex'), fileCount: files.size, bytes, skippedDirs, symlinks };
}

// Değişmez kısım: ağaç kimliği + kilit dosyası + paket sürümü.
function invariantOf(root, src) {
  const pkg = readJson(path.join(root, 'package.json')) || {};
  const lockPath = path.join(root, 'package-lock.json');
  const lockBuf = fs.existsSync(lockPath) ? fs.readFileSync(lockPath) : null;
  const lockNorm = lockBuf ? normalizedBytes(lockBuf) : null;
  return {
    digestVersion: DIGEST_VERSION,
    packageName: pkg.name || null,
    packageVersion: pkg.version || null,
    sourceDigest: src.digest,
    sourceFileCount: src.fileCount,
    sourceBytes: src.bytes,
    // Kilit özeti = normalize edilmiş package-lock.json içeriğinin sha256'sı.
    // (Aynı değer kaynak özetindeki 'package-lock.json' satırıdır.)
    lockfileDigest: lockNorm ? sha256(lockNorm) : null,
    // Ham bayt özeti: `sha256sum package-lock.json` ile elle karşılaştırmak için.
    lockfileRawSha256: lockBuf ? sha256(lockBuf) : null,
  };
}

// package.json kök bağımlılıkları ile kilit dosyasının kök girdisi arasındaki
// kayma. `npm ci` kilitteki fazla kök bağımlılıklarını sessizce atar (ör. artık
// package.json'da olmayan bir devDependency), bu yüzden kayma bilgi olarak tutulur.
function lockSyncOf(root) {
  const pkg = readJson(path.join(root, 'package.json'));
  const lock = readJson(path.join(root, 'package-lock.json'));
  if (!pkg || !lock || !lock.packages) return null;
  const rootEntry = lock.packages[''] || {};
  const res = { onlyInPackageJson: [], onlyInLockfile: [], rangeMismatch: [] };
  for (const f of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const a = pkg[f] || {};
    const b = rootEntry[f] || {};
    for (const k of Object.keys(a).sort()) {
      if (!(k in b)) res.onlyInPackageJson.push(`${f}:${k}`);
      else if (a[k] !== b[k]) res.rangeMismatch.push(`${f}:${k} paket=${a[k]} kilit=${b[k]}`);
    }
    for (const k of Object.keys(b).sort()) if (!(k in a)) res.onlyInLockfile.push(`${f}:${k}`);
  }
  res.synced = !res.onlyInPackageJson.length && !res.onlyInLockfile.length && !res.rangeMismatch.length;
  return res;
}

// ── npm çağrıları ───────────────────────────────────────────────────────────

function npmCliPath() {
  const cands = [];
  if (process.env.npm_execpath) cands.push(process.env.npm_execpath);
  cands.push(path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  for (const c of cands) {
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* sonraki adaya bak */
    }
  }
  return null;
}

// npm'i doğrudan node ile koşar (Windows'ta npm.cmd kabuğuna gerek kalmaz).
function runNpmSync(args, cwd, env = process.env, timeout = 600000) {
  const cli = npmCliPath();
  const t0 = Date.now();
  const r = cli
    ? spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: 'utf8', timeout, windowsHide: true })
    : spawnSync('npm', args, { cwd, env, encoding: 'utf8', timeout, windowsHide: true, shell: true });
  return {
    status: r.status,
    signal: r.signal,
    error: r.error ? String(r.error.message) : null,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    ms: Date.now() - t0,
    via: cli ? 'node npm-cli.js' : 'npm (kabuk)',
  };
}

// ── ortam parçası ───────────────────────────────────────────────────────────

function installedInfo(root) {
  const hidden = path.join(root, 'node_modules', '.package-lock.json');
  if (!fs.existsSync(hidden)) return { installedDigest: null, installedPackages: null };
  const buf = fs.readFileSync(hidden);
  const j = readJson(hidden);
  return {
    installedDigest: sha256(buf),
    installedPackages: j && j.packages ? Object.keys(j.packages).length : null,
  };
}

function environmentOf(root, ctx, { deep = false } = {}) {
  const env = {
    node: process.versions.node,
    npm: ctx.npmVersion,
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    osVersion: typeof os.version === 'function' ? os.version() : null,
    npmRegistry: ctx.npmRegistry,
    ...installedInfo(root),
  };
  if (deep) {
    const nm = path.join(root, 'node_modules');
    if (fs.existsSync(nm)) env.installedTree = treeDigest(nm);
  }
  return env;
}

function npmContext(root) {
  const v = runNpmSync(['--version'], root);
  const reg = runNpmSync(['config', 'get', 'registry'], root);
  return {
    npmVersion: (v.stdout || '').trim() || null,
    npmRegistry: (reg.stdout || '').trim() || null,
    npmVia: v.via,
  };
}

// Kurulu ağacın dosya dosya özeti (sembolik bağlar hedef metniyle).
function treeDigest(dir) {
  const h = crypto.createHash('sha256');
  let fileCount = 0;
  let bytes = 0;
  const walk = (d, rel) => {
    const ents = fs.readdirSync(d, { withFileTypes: true }).sort(byName);
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(full, r);
        continue;
      }
      if (e.isSymbolicLink()) {
        h.update(r + '\0link:' + fs.readlinkSync(full).replace(/\\/g, '/') + '\n');
        fileCount++;
        continue;
      }
      if (!e.isFile()) continue;
      const buf = fs.readFileSync(full);
      bytes += buf.length;
      fileCount++;
      h.update(r + '\0' + sha256(buf) + '\n');
    }
  };
  walk(dir, '');
  return { fileCount, bytes, digest: h.digest('hex') };
}

// Dosya haritası (A↔B karşılaştırması için); treeDigest'in ayrıştırılabilir hâli.
function treeFiles(dir) {
  const map = new Map();
  let bytes = 0;
  const walk = (d, rel) => {
    const ents = fs.readdirSync(d, { withFileTypes: true }).sort(byName);
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name;
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(full, r);
        continue;
      }
      if (e.isSymbolicLink()) {
        map.set(r, 'link:' + fs.readlinkSync(full).replace(/\\/g, '/'));
        continue;
      }
      if (!e.isFile()) continue;
      const buf = fs.readFileSync(full);
      bytes += buf.length;
      map.set(r, sha256(buf));
    }
  };
  walk(dir, '');
  return { map, bytes };
}

// ── JavaScript belirteçleri: import/require çıkarımı ────────────────────────
//
// NEDEN tokenizer: düz regex, yorumdaki ve DİZE içindeki metni de eşliyordu
// (ör. bir istem metnindeki `from "state"` veya araç açıklamasındaki cümle
// "sahte bağımlılık" üretiyordu). Tokenizer yorumları atlar, dize/şablon/düzenli
// ifade sınırlarını bilir; böylece yalnız GERÇEK import/require görülür.

const REGEX_PREV_PUNCT = new Set([
  '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '~', '^', '<', '>', '/', '=>',
]);
const REGEX_PREV_WORDS = new Set([
  'return', 'case', 'typeof', 'void', 'delete', 'in', 'of', 'instanceof', 'new', 'do', 'else', 'yield', 'await', 'throw',
]);

function tokenize(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  let prev = null;
  const push = (t) => {
    tokens.push(t);
    prev = t;
  };
  while (i < n) {
    const c = src[i];
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const start = i;
      i++;
      let value = '';
      while (i < n) {
        const d = src[i];
        if (d === '\\') {
          value += src[i + 1] || '';
          i += 2;
          continue;
        }
        if (d === c) {
          i++;
          break;
        }
        if (d === '\n') break; // bozuk dize: satırda kes
        value += d;
        i++;
      }
      push({ type: 'string', value, start, end: i });
      continue;
    }
    if (c === '`') {
      const start = i;
      i++;
      let depth = 0;
      while (i < n) {
        const d = src[i];
        if (d === '\\') {
          i += 2;
          continue;
        }
        if (depth === 0 && d === '`') {
          i++;
          break;
        }
        if (d === '$' && src[i + 1] === '{') {
          depth++;
          i += 2;
          continue;
        }
        if (depth > 0 && d === '}') depth--;
        i++;
      }
      push({ type: 'template', value: src.slice(start, i), start, end: i });
      continue;
    }
    if (c === '/') {
      const exprStart =
        !prev ||
        (prev.type === 'punct' && REGEX_PREV_PUNCT.has(prev.value)) ||
        (prev.type === 'id' && REGEX_PREV_WORDS.has(prev.value));
      if (exprStart) {
        const start = i;
        i++;
        let inClass = false;
        while (i < n) {
          const d = src[i];
          if (d === '\\') {
            i += 2;
            continue;
          }
          if (d === '\n') break;
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) {
            i++;
            break;
          }
          i++;
        }
        while (i < n && /[a-z]/i.test(src[i])) i++;
        push({ type: 'regex', value: src.slice(start, i), start, end: i });
        continue;
      }
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const start = i;
      i++;
      while (i < n && /[0-9a-zA-Z_.]/.test(src[i])) i++;
      push({ type: 'number', value: src.slice(start, i), start, end: i });
      continue;
    }
    if (/[A-Za-z_$\u00C0-\uFFFF]/.test(c)) {
      const start = i;
      i++;
      while (i < n && /[A-Za-z0-9_$\u00C0-\uFFFF]/.test(src[i])) i++;
      push({ type: 'id', value: src.slice(start, i), start, end: i });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['=>', '?.', '==', '!=', '<=', '>=', '&&', '||', '??', '++', '--', '+=', '-=', '*=', '/=', '**'].includes(two)) {
      push({ type: 'punct', value: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    push({ type: 'punct', value: c, start: i, end: i + 1 });
    i++;
  }
  return tokens;
}

function scanSpecifiers(src) {
  const tokens = tokenize(src);
  const lineStarts = [0];
  for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineAt = (pos) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const isPunct = (t, v) => !!t && t.type === 'punct' && t.value === v;
  const isId = (t, v) => !!t && t.type === 'id' && t.value === v;
  const out = [];
  const add = (s) => out.push({ spec: s.value, line: lineAt(s.start) });

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== 'id') continue;

    if (t.value === 'import') {
      if (isPunct(tokens[i - 1], '.') || isPunct(tokens[i - 1], '?.')) continue;
      const a = tokens[i + 1];
      if (a && a.type === 'string') {
        add(a);
        continue;
      }
      if (isPunct(a, '(')) {
        const b = tokens[i + 2];
        if (b && b.type === 'string' && isPunct(tokens[i + 3], ')')) add(b);
        continue;
      }
      if (isPunct(a, '.')) continue; // import.meta
      for (let j = i + 1; j < Math.min(i + 200, tokens.length); j++) {
        const u = tokens[j];
        if (isPunct(u, ';') || isPunct(u, '=')) break;
        if (u.type === 'id' && u.value === 'from') {
          const s = tokens[j + 1];
          if (s && s.type === 'string') add(s);
          break;
        }
        if (u.type === 'id' && u.value === 'import') break;
      }
      continue;
    }

    if (t.value === 'export') {
      for (let j = i + 1; j < Math.min(i + 200, tokens.length); j++) {
        const u = tokens[j];
        if (isPunct(u, ';') || isPunct(u, '=')) break;
        if (u.type === 'id' && u.value === 'from') {
          const s = tokens[j + 1];
          if (s && s.type === 'string') add(s);
          break;
        }
        if (u.type === 'id' && (u.value === 'export' || u.value === 'import')) break;
      }
      continue;
    }

    if (t.value === 'require' || /require$/i.test(t.value)) {
      if (isPunct(tokens[i - 1], '.') || isPunct(tokens[i - 1], '?.')) continue;
      if (isId(tokens[i - 1], 'function')) continue;
      if (!isPunct(tokens[i + 1], '(')) continue;
      const s = tokens[i + 2];
      if (s && s.type === 'string' && (isPunct(tokens[i + 3], ')') || isPunct(tokens[i + 3], ','))) add(s);
    }
  }
  return out;
}

const BUILTINS = new Set(builtinModules.map((m) => m.replace(/^node:/, '')));

function packageNameOf(spec) {
  if (!spec || spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:') || spec.startsWith('data:')) return null;
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  if (!name || BUILTINS.has(name) || name === 'electron') return null; // çalışma zamanı sağlar
  return name;
}

// ── kilit dosyası kapanışı ──────────────────────────────────────────────────
//
// Kapanış, package.json kök bağımlılıklarından başlar (temiz `npm ci`'ın
// kuracağı küme). Kilit dosyasının kök girdisi DEĞİL: kilitte fazladan duran
// bir kök bağımlılık (ör. rea-agents) npm ci tarafından kurulmaz, dolayısıyla
// onun alt ağacı "bugün yalnız artık kurulumla çalışan" paketlerdir.
function lockClosure(root) {
  const pkg = readJson(path.join(root, 'package.json'));
  const lock = readJson(path.join(root, 'package-lock.json'));
  if (!pkg || !lock || !lock.packages) return null;
  const locations = new Set(); // erişilebilir kilit konumları (node_modules/... yolları)
  const names = new Set();
  const unresolved = new Set(); // kilitte hiç bulunamayan adlar (ör. isteğe bağlı eş bağımlılık)

  const resolveFrom = (fromLoc, name) => {
    let loc = fromLoc;
    for (;;) {
      const cand = (loc ? loc + '/' : '') + 'node_modules/' + name;
      if (lock.packages[cand]) return cand;
      if (!loc) return null;
      const i = loc.lastIndexOf('/node_modules/');
      loc = i === -1 ? '' : loc.slice(0, i);
    }
  };

  const queue = [];
  for (const f of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const n of Object.keys(pkg[f] || {})) queue.push(['', n]);
  }
  while (queue.length) {
    const [from, name] = queue.pop();
    const loc = resolveFrom(from, name);
    if (!loc) {
      if (!unresolved.has(name)) unresolved.add(name);
      continue;
    }
    if (locations.has(loc)) continue;
    locations.add(loc);
    const entry = lock.packages[loc] || {};
    for (const f of ['dependencies', 'optionalDependencies']) {
      for (const d of Object.keys(entry[f] || {})) queue.push([loc, d]);
    }
    // Zorunlu eş bağımlılıklar npm 7+ tarafından kurulur; kilitte varsa izle.
    for (const d of Object.keys(entry.peerDependencies || {})) {
      const meta = (entry.peerDependenciesMeta || {})[d];
      if (!(meta && meta.optional) && lock.packages['node_modules/' + d]) queue.push([loc, d]);
    }
  }
  return { locations, names, unresolved: [...unresolved].sort() };
}

// Kurulu ağaç: node_modules içindeki her paket dizini (iç içe olanlar dâhil).
function installedPackages(root) {
  const base = path.join(root, 'node_modules');
  const out = [];
  if (!fs.existsSync(base)) return out;
  const walkNodeModules = (nmDir, keyPrefix) => {
    let ents;
    try {
      ents = fs.readdirSync(nmDir, { withFileTypes: true });
    } catch {
      return;
    }
    ents.sort(byName);
    const dirs = [];
    for (const e of ents) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      if (e.name.startsWith('@')) {
        const scope = e.name;
        let subs = [];
        try {
          subs = fs.readdirSync(path.join(nmDir, scope), { withFileTypes: true });
        } catch {
          /* boş/okunamaz ölçek */
        }
        for (const s of subs.sort(byName)) if (s.isDirectory()) dirs.push(scope + '/' + s.name);
      } else {
        dirs.push(e.name);
      }
    }
    for (const name of dirs) {
      const dir = path.join(nmDir, name);
      const key = keyPrefix + name;
      const manifest = readJson(path.join(dir, 'package.json'));
      if (manifest) out.push({ key, name: manifest.name || name, version: manifest.version || null });
      const nested = path.join(dir, 'node_modules');
      if (fs.existsSync(nested)) walkNodeModules(nested, key + '/node_modules/');
    }
  };
  walkNodeModules(base, 'node_modules/');
  return out;
}

// ── build.files: hangi dosyalar ürüne/dağıtıma girer ───────────────────────
//
// package.json `build.files` sıralı bir beyaz liste; son eşleşen kural kazanır
// (electron-builder semantiği). tools/pkgscope-check.mjs ile aynı yaklaşım.
function globToRe(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        re += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = g.indexOf('}', i);
      if (end < 0) {
        re += '\\{';
        continue;
      }
      const inner = g.slice(i + 1, end).split(',');
      re += '(?:' + inner.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')';
      i = end;
    } else if ('.+^[]()|\\$'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp('^' + re + '$');
}

function walkTree(dir, rel, out) {
  let ents;
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  ents.sort(byName);
  for (const e of ents) {
    const r = rel ? rel + '/' + e.name : e.name;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (skipDirName(e.name, rel === '')) continue;
      walkTree(full, r, out);
      continue;
    }
    if (!e.isFile() && !e.isSymbolicLink()) continue;
    if (skipFileName(e.name)) continue;
    out.push(r);
  }
  return out;
}

function shippedCodeFiles(root, pkg) {
  const all = walkTree(root, '', []);
  const patterns = pkg && pkg.build && Array.isArray(pkg.build.files) ? pkg.build.files : null;
  if (!patterns) return { files: [], patterns: null };
  const compiled = patterns.map((p) => ({ neg: p.startsWith('!'), re: globToRe(p.startsWith('!') ? p.slice(1) : p), src: p }));
  const decide = (f) => {
    let state = false;
    for (const c of compiled) {
      if (c.neg) {
        if (c.re.test(f)) state = false;
      } else if (c.re.test(f)) state = true;
    }
    return state;
  };
  return { files: all.filter((f) => decide(f) && /\.(js|mjs|cjs)$/.test(f)), patterns };
}

// ── mod: kayıt ──────────────────────────────────────────────────────────────

function cmdRecord(o) {
  const src = collectSource(o.root, skipUnder(o.root, o.record));
  const inv = invariantOf(o.root, src);
  const ctx = npmContext(o.root);
  const env = environmentOf(o.root, ctx, { deep: o.deep });
  const drift = lockSyncOf(o.root);

  const out = {
    schema: 1,
    tool: 'tools/reference-env.mjs',
    mode: 'kayıt',
    generatedAt: new Date().toISOString(),
    root: o.root,
    invariant: inv,
    lockSync: drift,
    environment: env,
    implementationHashes: implementationHashes(o.root),
    notes: DEFAULT_NOTES,
  };

  if (o.json) {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return 0;
  }

  console.log('=== reference-env · kayıt ===');
  console.log(`kök:            ${o.root}`);
  console.log(`paket:          ${inv.packageName} ${inv.packageVersion}`);
  console.log(`kaynak özeti:   ${inv.sourceDigest}`);
  console.log(`                ${inv.sourceFileCount} dosya · ${fmtBytes(inv.sourceBytes)} · dışlanan dizin: ${src.skippedDirs}${src.symlinks ? ' · sembolik bağ: ' + src.symlinks : ''}`);
  console.log(`kilit özeti:    ${inv.lockfileDigest}`);
  console.log(`                ham sha256: ${inv.lockfileRawSha256}`);
  console.log(`özüt tutarlı:   ${src.files.get('package-lock.json') === inv.lockfileDigest ? 'evet (kilit özeti kaynak özetindeki satırla aynı)' : 'HAYIR'}`);
  console.log(`ortam:          Node ${env.node} · npm ${env.npm} · ${env.platform} ${env.arch} · ${env.osRelease} (${env.osVersion})`);
  console.log(`npm registry:   ${env.npmRegistry}`);
  console.log(`kurulum özeti:  ${env.installedDigest || 'yok (node_modules/.package-lock.json bulunamadı)'}`);
  if (env.installedPackages != null) console.log(`                ${env.installedPackages} paket (kurulu ağaçta)`);
  if (env.installedTree) console.log(`kurulum ağacı:  ${env.installedTree.fileCount} dosya · ${fmtBytes(env.installedTree.bytes)} · ${env.installedTree.digest}`);
  if (drift) {
    if (drift.synced) console.log('kilit eşitleme: package.json ↔ kilit kökü aynı');
    else {
      console.log('kilit eşitleme: package.json ↔ kilit kökü FARKLI (npm ci kilitten gelen fazlalığı sessizce atar)');
      if (drift.onlyInPackageJson.length) console.log('                yalnız package.json: ' + drift.onlyInPackageJson.join(', '));
      if (drift.onlyInLockfile.length) console.log('                yalnız kilit:        ' + drift.onlyInLockfile.join(', '));
      if (drift.rangeMismatch.length) console.log('                aralık farkı:        ' + drift.rangeMismatch.join(', '));
    }
  }
  console.log('\nNot: dosya dosya tablo yalnız sabit kayıtta ve --verify çıktısında tutulur.');
  console.log('Kaydı sabitlemek için: node tools/reference-env.mjs --prove --pin');
  return 0;
}

function skipUnder(root, absPath) {
  const set = new Set();
  const rel = path.relative(root, absPath);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) set.add(rel.replace(/\\/g, '/'));
  return set;
}

// Aracın kendisi ve sabit kayıt, "kaynak mı değişti" sorusunu yanıtlamak için
// kendi özetlerini taşımalı: yoksa araç değişip özet aynı kalabilir.
function implementationHashes(root) {
  const out = {};
  for (const rel of ['tools/reference-env.mjs']) {
    const p = path.join(root, rel);
    if (fs.existsSync(p)) out[rel] = sha256(normalizedBytes(fs.readFileSync(p)));
  }
  return out;
}

const fmtBytes = (n) => {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
};

// ── mod: --verify ───────────────────────────────────────────────────────────

function diffTrees(recordFiles, currentFiles) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [k, v] of currentFiles) {
    if (!(k in recordFiles)) added.push(k);
    else if (recordFiles[k] !== v) changed.push(k);
  }
  for (const k of Object.keys(recordFiles)) if (!currentFiles.has(k)) removed.push(k);
  added.sort();
  removed.sort();
  changed.sort();
  return { added, removed, changed };
}

function cmdVerify(o) {
  const rec = readJson(o.record);
  if (!rec || !rec.invariant || !rec.files) {
    console.error(`reference-env: sabit kayıt okunamadı veya dosya tablosu yok: ${o.record}`);
    console.error('İlk sabitleme: node tools/reference-env.mjs --prove --pin');
    return 1;
  }
  const src = collectSource(o.root, skipUnder(o.root, o.record));
  const inv = invariantOf(o.root, src);
  const env = environmentOf(o.root, npmContext(o.root));
  const diff = diffTrees(rec.files, src.files);
  const invSame =
    rec.invariant.sourceDigest === inv.sourceDigest &&
    rec.invariant.lockfileDigest === inv.lockfileDigest &&
    rec.invariant.packageVersion === inv.packageVersion;
  const ok = invSame && !diff.added.length && !diff.removed.length && !diff.changed.length;

  const envDiff = [];
  for (const k of ['node', 'npm', 'platform', 'arch', 'osRelease', 'npmRegistry', 'installedDigest']) {
    const a = rec.environment ? rec.environment[k] : undefined;
    const b = env[k];
    if (a !== b) envDiff.push(`${k}: kayıt=${a == null ? '—' : a} şimdi=${b == null ? '—' : b}`);
  }

  if (o.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok,
          root: o.root,
          record: o.record,
          recordPinnedAt: rec.pinnedAt || null,
          invariant: { record: rec.invariant, current: inv },
          diff,
          environment: { record: rec.environment || null, current: env, differences: envDiff },
        },
        null,
        2,
      ) + '\n',
    );
    return ok ? 0 : 1;
  }

  const pad = (s, n) => String(s).padEnd(n);
  console.log('=== reference-env · --verify ===');
  console.log(`kök:    ${o.root}`);
  console.log(`kayıt:  ${o.record}${rec.pinnedAt ? ' (sabitlenme: ' + rec.pinnedAt + ')' : ''}`);
  console.log('');
  console.log(pad('DEĞİŞMEZ', 22) + pad('KAYIT', 22) + 'ŞİMDİ');
  const row = (label, a, b) => console.log(pad(label, 22) + pad(short(a), 22) + short(b) + (a === b ? '  ✓' : '  ✗'));
  row('kaynak özeti', rec.invariant.sourceDigest, inv.sourceDigest);
  row('kilit özeti', rec.invariant.lockfileDigest, inv.lockfileDigest);
  row('paket sürümü', rec.invariant.packageVersion, inv.packageVersion);
  row('dosya sayısı', rec.invariant.sourceFileCount, inv.sourceFileCount);
  console.log('');
  console.log(`eklenen:  ${diff.added.length}`);
  printList(diff.added);
  console.log(`silinen:  ${diff.removed.length}`);
  printList(diff.removed);
  console.log(`değişen:  ${diff.changed.length}`);
  printList(diff.changed);
  console.log('');
  if (envDiff.length) {
    console.log('— ortam (bilgi: çıkış kodunu değiştirmez) —');
    for (const d of envDiff) console.log('  · ' + d);
    if (env.installedDigest && rec.environment && env.installedDigest !== rec.environment.installedDigest) {
      console.log('  · not: yerinde node_modules temiz kurulum değil; kurulum özeti bu yüzden farklı olabilir.');
    }
  } else {
    console.log('— ortam: kayıtla aynı (Node, npm, platform, mimari, OS, registry, kurulum özeti) —');
  }
  console.log('');
  console.log(ok ? 'PASS — ağaç sabit kaynakla birebir aynı' : 'MISMATCH — ağaç sabit kayıttan farklı (yukarıdaki dosyalar)');
  return ok ? 0 : 1;
}

const short = (s) => {
  const v = s == null ? '—' : String(s);
  return v.length > 20 ? v.slice(0, 12) + '…' : v;
};

function printList(list, cap = 40) {
  for (const f of list.slice(0, cap)) console.log('  ' + f);
  if (list.length > cap) console.log(`  … ve ${list.length - cap} tane daha (tam liste: --json)`);
}

// ── mod: --audit-deps ───────────────────────────────────────────────────────

function cmdAudit(o) {
  const pkg = readJson(path.join(o.root, 'package.json'));
  const lock = readJson(path.join(o.root, 'package-lock.json'));
  if (!pkg || !lock || !lock.packages) {
    console.error('reference-env: package.json veya package-lock.json okunamadı: ' + o.root);
    return 1;
  }
  const closure = lockClosure(o.root);
  const shipped = shippedCodeFiles(o.root, pkg);
  const toolsDir = path.join(o.root, 'tools');
  const toolFiles = fs.existsSync(toolsDir)
    ? fs.readdirSync(toolsDir, { withFileTypes: true }).filter((e) => e.isFile() && /\.(mjs|cjs)$/.test(e.name)).map((e) => 'tools/' + e.name).sort()
    : [];

  // 1) belirteçler
  const imports = new Map(); // paket adı → [{ file, line, spec, scope }]
  const scanFile = (rel, scope) => {
    let src;
    try {
      src = fs.readFileSync(path.join(o.root, rel), 'utf8');
    } catch {
      return;
    }
    for (const s of scanSpecifiers(src)) {
      const name = packageNameOf(s.spec);
      if (!name) continue;
      if (!imports.has(name)) imports.set(name, []);
      imports.get(name).push({ file: rel, line: s.line, spec: s.spec, scope });
    }
  };
  for (const f of shipped.files) scanFile(f, 'shipped');
  for (const f of toolFiles) scanFile(f, 'tools');

  // 2) kurulu ağaç (varsa) — artık/sürüm farkı sınıflandırması
  const installed = installedPackages(o.root);
  const installedByName = new Map();
  for (const p of installed) {
    if (!installedByName.has(p.name)) installedByName.set(p.name, []);
    installedByName.get(p.name).push(p);
  }
  const classifyInstalled = (p) => {
    const entry = lock.packages[p.key];
    if (!entry) return { state: 'kilitte yok', detail: '' };
    if (!closure.locations.has(p.key)) return { state: 'kilitte var, package.json kökünden ulaşılamaz', detail: 'artık' };
    if (entry.version && p.version && entry.version !== p.version) return { state: 'sürüm farklı', detail: `kilit ${entry.version}` };
    return { state: 'uyumlu', detail: '' };
  };
  const extraneous = installed.filter((p) => classifyInstalled(p).state !== 'uyumlu');

  // 3) sınıflandırma
  const rows = [];
  for (const [name, uses] of [...imports].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const lockLoc = 'node_modules/' + name;
    const satisfiable = closure.locations.has(lockLoc);
    const inst = installedByName.get(name) || [];
    const top = inst.find((x) => x.key === lockLoc) || inst[0] || null;
    const cls = top ? classifyInstalled(top) : null;
    rows.push({
      name,
      satisfiable,
      installed: top ? { version: top.version, key: top.key, state: cls.state, detail: cls.detail } : null,
      uses,
      shippedUses: uses.filter((u) => u.scope === 'shipped'),
      toolUses: uses.filter((u) => u.scope === 'tools'),
    });
  }
  const missing = rows.filter((r) => !r.satisfiable);
  const extraneousImported = rows.filter((r) => !r.satisfiable && r.installed);
  const shipMissing = missing.filter((r) => r.shippedUses.length);
  const nonClosureAll = missing.filter((r) => r.shippedUses.length || r.toolUses.length);

  // Gönderilen kod yalnız devDependencies'te olan bir paketi içe aktarıyor mu?
  // (electron-builder pakete yalnız `dependencies` koyar; dev paket pakette eksik kalır.)
  const devOnly = rows.filter(
    (r) =>
      r.shippedUses.length &&
      pkg.dependencies &&
      !(r.name in pkg.dependencies) &&
      pkg.devDependencies &&
      r.name in pkg.devDependencies,
  );

  if (o.json) {
    process.stdout.write(
      JSON.stringify(
        {
          root: o.root,
          scope: { shippedFiles: shipped.files.length, shippedPatterns: shipped.patterns ? shipped.patterns.length : 0, toolFiles: toolFiles.length, closurePackages: closure.locations.size, unresolved: closure.unresolved },
          specifiers: rows,
          missingClosure: missing.map((r) => ({ name: r.name, shipped: r.shippedUses, tools: r.toolUses, installed: r.installed })),
          extraneousImported: extraneousImported.map((r) => r.name),
          devOnlyInShipped: devOnly.map((r) => r.name),
          extraneousInstalled: extraneous.map((p) => ({ name: p.name, version: p.version, key: p.key, ...classifyInstalled(p) })),
          lockSync: lockSyncOf(o.root),
        },
        null,
        2,
      ) + '\n',
    );
    return nonClosureAll.length ? 1 : 0;
  }

  const pad = (s, n) => String(s).padEnd(n);
  console.log('=== reference-env · --audit-deps (bağımlılık kapanışı) ===');
  console.log(`kök:            ${o.root}`);
  console.log(`gönderilen kod: ${shipped.files.length} dosya (package.json build.files: ${shipped.patterns ? shipped.patterns.length + ' kalıp' : 'YOK'})`);
  console.log(`tools kodu:     ${toolFiles.length} dosya (tools/*.mjs|cjs)`);
  console.log(`kilit kapanışı: ${closure.locations.size} paket konumu${closure.unresolved.length ? ' · çözülemeyen ad: ' + closure.unresolved.join(', ') : ''}`);
  console.log(`kurulu ağaç:    ${installed.length} paket${installed.length ? ' · artık/farklı: ' + extraneous.length : ' (node_modules yok)'}`);
  const drift = lockSyncOf(o.root);
  if (drift && !drift.synced) {
    console.log('kilit eşitleme: package.json ↔ kilit kökü FARKLI');
    if (drift.onlyInPackageJson.length) console.log('                yalnız package.json: ' + drift.onlyInPackageJson.join(', '));
    if (drift.onlyInLockfile.length) console.log('                yalnız kilit:        ' + drift.onlyInLockfile.join(', '));
    if (drift.rangeMismatch.length) console.log('                aralık farkı:        ' + drift.rangeMismatch.join(', '));
  }

  console.log('\n— çıplak belirteçler (kaynakta import/require) —');
  console.log(pad('PAKET', 34) + pad('KAPSAM', 14) + pad('KAPANIŞ', 10) + 'KURULU');
  for (const r of rows) {
    const scope = [r.shippedUses.length ? 'shipped' : '', r.toolUses.length ? 'tools' : ''].filter(Boolean).join('+');
    const inst = r.installed ? `${r.installed.version} · ${r.installed.state}` : installed.length ? 'kurulu değil' : 'node_modules yok';
    console.log(pad(r.name, 34) + pad(scope, 14) + pad(r.satisfiable ? 'var' : 'YOK', 10) + inst);
    for (const u of r.uses.slice(0, 3)) console.log('    ' + u.file + ':' + u.line + '  ' + u.spec);
    if (r.uses.length > 3) console.log(`    … ve ${r.uses.length - 3} kullanım daha`);
  }

  console.log('\n(i) KAPANIŞTA OLMAYAN BELİRTEÇLER (temiz `npm ci` bunları kurmaz)');
  if (!nonClosureAll.length) console.log('    yok — kaynakta kullanılan her çıplak belirteç kilit kapanışında.');
  for (const r of nonClosureAll) {
    const nerede = [...r.shippedUses, ...r.toolUses].map((u) => `${u.file}:${u.line}`).join(', ');
    const durum = r.installed
      ? `BUGÜN YALNIZ ARTIK KURULUMLA ÇALIŞIYOR (${r.installed.version} · ${r.installed.state})`
      : 'kurulu değil (çalışma zamanında çözülemez)';
    console.log(`    ✗ ${r.name}  →  ${durum}`);
    console.log(`      kullanan: ${nerede}`);
  }

  console.log('\n(ii) GÖNDERİLEN KODUN İÇE AKTARDIĞI ARTIK PAKETLER');
  if (!extraneousImported.length) console.log('    yok — gönderilen kodun içe aktardığı hiçbir paket artık/erişilemez değil.');
  for (const r of extraneousImported) {
    console.log(`    ✗ ${r.name} ${r.installed.version} (${r.installed.state})`);
    for (const u of r.shippedUses) console.log(`      ${u.file}:${u.line}  ${u.spec}`);
  }
  if (shipMissing.length && !extraneousImported.length) {
    for (const r of shipMissing) console.log(`    ✗ ${r.name} gönderilen kodda kullanılıyor ama kapanışta yok`);
  }

  console.log('\n(iii) GÖNDERİLEN KODDA YALNIZ devDependencies PAKETLERİ (paket çıktısında eksik kalır)');
  if (!devOnly.length) console.log('    yok.');
  for (const r of devOnly) {
    console.log(`    ✗ ${r.name}`);
    for (const u of r.shippedUses) console.log(`      ${u.file}:${u.line}  ${u.spec}`);
  }

  if (installed.length) {
    console.log('\n— artık kurulu paketler (kaynakta import edilmese de kapanış dışı) —');
    const grouped = new Map();
    for (const p of extraneous) {
      const n = p.name;
      if (!grouped.has(n)) grouped.set(n, []);
      grouped.get(n).push(p);
    }
    const names = [...grouped.keys()].sort();
    // Kök düzeyi (node_modules/<ad>) ile iç içe yinelenen kopyaları ayır:
    // yalnız kök düzeyi olanlar gerçekten "kurulumda fazladan duran" paketlerdir.
    const topLevel = extraneous.filter((p) => p.key.split('/node_modules/').length === 2);
    const nested = extraneous.length - topLevel.length;
    console.log(`    ${names.length} paket adı · ${extraneous.length} konum (kök düzeyi ${topLevel.length} · iç içe kopya ${nested})`);
    const shown = names.slice(0, 48);
    console.log('    ' + wrapList(shown, 100) + (names.length > shown.length ? ` … (+${names.length - shown.length}, tam liste: --json)` : ''));
  }

  console.log('');
  const fail = nonClosureAll.length + devOnly.length;
  console.log(
    `=== özet: kapanış dışı belirteç ${nonClosureAll.length} · artık ve içe aktarılan ${extraneousImported.length} · devDependency ${devOnly.length} · artık kurulu konum ${extraneous.length} ===`,
  );
  console.log(fail ? 'DÜŞTÜ — temiz kurulumda çözülemeyecek belirteç var' : 'PASS — kaynakta kullanılan her belirteç kilit kapanışında');
  return fail ? 1 : 0;
}

function wrapList(items, width) {
  const lines = [];
  let line = '';
  for (const it of items) {
    if ((line + (line ? ', ' : '') + it).length > width) {
      lines.push(line);
      line = it;
    } else line += (line ? ', ' : '') + it;
  }
  if (line) lines.push(line);
  return lines.join('\n    ');
}

// ── mod: --prove ────────────────────────────────────────────────────────────

// Electron BAŞLATAN betikler: --prove bunları KOŞMAZ (kural: Electron asla
// başlatılmaz). Kanıt, betiğin kendi metninde ve göreli import kapanışında aranır.
// `require('electron')` tek başına başlatma değildir (yol döndürür) ve bu yüzden
// tek başına atlama nedeni sayılmaz; yalnız spawn/CDP kanıtı atlatır.
// `electron.exe`/`reMona.exe` metni TEK BAŞINA yetmez: bir sınıflandırma iddiası
// da olabilir (ör. computer-check'te `kind('remona.exe')`). Başlatma için aynı
// dosyada bir süreç başlatıcısı da bulunmalıdır.
const ELECTRON_LAUNCH_EVIDENCE = [
  ['spawn(electronPath/electron)', /(?:spawn|spawnSync|execFile|execFileSync|fork)\s*\(\s*(?:electronPath\b|['"`]electron['"`])/],
  ['electronPath', /\belectronPath\b/],
  ['remote-debugging-port', /remote-debugging-port/],
  ['connectOverCDP', /connectOverCDP/],
  ['tools/cdp.mjs importu', /['"`][^'"`]*\/cdp\.mjs['"`]/],
];
const SPAWNER_RE = /(?:spawn|spawnSync|execFile|execFileSync|child_process|taskkill|Stop-Process|process\.kill)\b/;
const EXE_RE = /electron\.exe|reMona\.exe/i;

function electronEvidence(copyDir, scriptRel) {
  const hits = [];
  const seen = new Set();
  const visit = (rel, depth) => {
    if (depth > 6 || seen.has(rel)) return;
    seen.add(rel);
    const full = path.join(copyDir, rel);
    let src;
    try {
      src = fs.readFileSync(full, 'utf8');
    } catch {
      return;
    }
    // Yorumları sıyır: yorumdaki "9222"/"cdp" kanıt sayılmaz.
    const code = stripComments(src);
    for (const [name, re] of ELECTRON_LAUNCH_EVIDENCE) if (re.test(code) && !hits.includes(name)) hits.push(name);
    if (EXE_RE.test(code) && SPAWNER_RE.test(code) && !hits.includes('electron.exe/reMona.exe + süreç başlatıcı')) {
      hits.push('electron.exe/reMona.exe + süreç başlatıcı');
    }
    for (const s of scanSpecifiers(code)) {
      if (!s.spec.startsWith('.')) continue;
      if (seen.size > 200) break;
      let target = path.resolve(path.dirname(full), s.spec);
      if (!fs.existsSync(target)) {
        target = [target + '.js', target + '.mjs', target + '.cjs', path.join(target, 'index.js')].find((c) => fs.existsSync(c));
      }
      if (!target) continue;
      const trel = relOf(copyDir, target);
      if (trel.startsWith('..') || path.isAbsolute(trel)) continue;
      visit(trel, depth + 1);
    }
  };
  visit(scriptRel, 0);
  return { hits, filesScanned: seen.size };
}

// Yalnız yorumları boşluğa çevirir (satır numaraları korunur). Dize içeriği
// korunur; import/require belirteçleri tokenizer'dan geçtiği için yanlış
// pozitif üretmez.
function stripComments(src) {
  let out = '';
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += '  ';
      i += 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      out += c;
      i++;
      while (i < n) {
        const d = src[i];
        if (d === '\\') {
          out += src.slice(i, i + 2);
          i += 2;
          continue;
        }
        out += d;
        i++;
        if (d === q) break;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 20000 });
    } catch {
      /* süreç zaten kapanmış olabilir */
    }
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* yut */
  }
}

const OUTPUT_CAP = 256 * 1024;

function runCheck(copyDir, scriptRel, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const env = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' };
    delete env.ELECTRON_OVERRIDE_DIST_PATH;
    let child;
    try {
      child = spawn(process.execPath, [scriptRel], { cwd: copyDir, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ exit: null, error: String((e && e.message) || e), out: '', ms: 0, timedOut: false });
      return;
    }
    let out = '';
    const cap = (d) => {
      if (out.length < OUTPUT_CAP) out += d.toString('utf8');
    };
    child.stdout.on('data', cap);
    child.stderr.on('data', cap);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMs);
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...r, out, ms: Date.now() - t0, timedOut });
    };
    child.on('error', (e) => done({ exit: null, error: String((e && e.message) || e) }));
    child.on('close', (code, signal) => done({ exit: code, signal }));
  });
}

function tallyOf(run) {
  const out = run.out || '';
  const g = [...out.matchAll(/(\d+)\s*\/\s*(\d+)\s*geçti/g)];
  let tally = g.length ? `${g[g.length - 1][1]}/${g[g.length - 1][2]}` : null;
  if (!tally) {
    const p = [...out.matchAll(/PASS\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\)/g)];
    if (p.length) tally = `${p[p.length - 1][1]}/${p[p.length - 1][2]}`;
  }
  if (!tally && run.exit === 0) tally = /(^|\n)\s*(PASS|TÜMÜ GEÇTİ|GEÇTİ)\b/.test(out) ? 'PASS' : 'çıkış 0';
  if (!tally) tally = '—';
  return tally;
}

const failsOf = (out) => (out.match(/^\s*FAIL\b.*$/gm) || []).map((s) => s.trim());

// Çökme satırı: FAIL üretmeden düşen betiklerde (ReferenceError/TypeError …)
// tabloda "DÜŞTÜ —" görünmesin diye ilk ÇÖKME satırı saklanır. FAIL satırları
// BİLEREK alınmaz: içlerinde feature-parity sayaç adları geçer ve kayıt dosyası
// tools/ altında tarandığı için sayaçlara sahte hit eklerdi.
function errorLineOf(out) {
  const lines = String(out || '').split(/\r?\n/);
  const hit = lines.find((l) => /^(ReferenceError|TypeError|RangeError|SyntaxError|Error)\b/.test(l.trim()));
  return hit ? hit.trim().slice(0, 200) : null;
}

function cellOf(r) {
  if (!r) return '—';
  if (r.missing) return 'YOK';
  if (r.skipped) return 'ATLANDI';
  if (r.timedOut) return 'ZAMAN AŞIMI';
  const t = r.tally || '—';
  if (r.exit === 0) return t === 'PASS' ? 'GEÇTİ' : 'geçti ' + t;
  if (r.exit == null) return 'BAŞLATILAMADI';
  return 'DÜŞTÜ ' + t;
}

function runsEqual(a, b) {
  if (!a || !b) return false;
  if (a.missing || b.missing) return !!a.missing && !!b.missing;
  if (a.skipped || b.skipped) return !!a.skipped && !!b.skipped && a.evidence.join('|') === b.evidence.join('|');
  return a.exit === b.exit && a.tally === b.tally && a.timedOut === b.timedOut && failsOf(a.out || '').join('\n') === failsOf(b.out || '').join('\n');
}

function normalizeOut(out, dirs) {
  let s = String(out || '').replace(/\r\n/g, '\n');
  for (const d of dirs) {
    if (!d) continue;
    s = s.split(d).join('<KÖK>');
    s = s.split(d.replace(/\\/g, '/')).join('<KÖK>');
  }
  s = s.replace(/remona-[a-z0-9-]*[A-Za-z0-9]{6}/gi, '<GEÇİCİ>');
  s = s.replace(/[A-Za-z]:\\\\?[^\s'"]*/g, (m) => (m.includes('<KÖK>') ? m : m));
  return s;
}

function firstDiffLines(a, b, cap = 3) {
  const la = a.split('\n');
  const lb = b.split('\n');
  const out = [];
  for (let i = 0; i < Math.max(la.length, lb.length) && out.length < cap; i++) {
    if (la[i] !== lb[i]) out.push(`A: ${trim60(la[i])} | B: ${trim60(lb[i])}`);
  }
  return out;
}

const trim60 = (s) => {
  const v = s == null ? '' : String(s).trim();
  return v.length > 60 ? v.slice(0, 57) + '…' : v;
};

// CI'daki electron'suz ölçüm listesi (ci.yml'den okunur) + wiring-check.
// Plan §02'deki ek ölçümler ayrıca koşulur; amaç yerinde tabanla kıyaslamak.
const EXTRA_CHECKS = [
  'tools/critic-check.mjs',
  'tools/featuremodel-check.mjs',
  'tools/review-check.mjs',
  'tools/ctxproviders-check.mjs',
  'tools/contextbudget-check.mjs',
  'tools/toolcontract-check.mjs',
  'tools/feature-parity.mjs',
];

function ciCheckList(copyDir) {
  const ciPath = path.join(copyDir, '.github', 'workflows', 'ci.yml');
  const ci = fs.existsSync(ciPath) ? fs.readFileSync(ciPath, 'utf8') : '';
  const fromCi = [];
  for (const m of ci.matchAll(/^\s*node\s+(tools\/[\w.-]+\.(?:mjs|cjs))\s*$/gm)) {
    if (!fromCi.includes(m[1])) fromCi.push(m[1]);
  }
  const list = [...fromCi];
  for (const extra of ['tools/wiring-check.mjs', ...EXTRA_CHECKS]) if (!list.includes(extra)) list.push(extra);
  return { list, fromCi };
}

function copySource(srcRoot, src, destDir) {
  for (const rel of src.files.keys()) {
    const from = path.join(srcRoot, rel.replace(/\//g, path.sep));
    const to = path.join(destDir, rel.replace(/\//g, path.sep));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
}

// Ağ hatası sınıflandırması: YALNIZ ağ/registry erişimini gösteren belirteçler.
// Çıplak "registry.npmjs.org" bilerek YOK: kilit dosyası hatası da registry URL'si
// alıntılayabilir ve yanlışlıkla "ağ yok" sınıfına düşerdi.
const NET_FAIL_RE =
  /(EAI_AGAIN|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EPIPE|ERR_SOCKET_TIMEOUT|socket hang up|network error|fetch failed|Tunnel connection failed|403 Forbidden|407 |getaddrinfo)/i;

function tail(s, lines = 25) {
  const arr = String(s || '').split(/\r?\n/).filter((l) => l.trim());
  return arr.slice(-lines).join('\n');
}

async function cmdProve(o) {
  const source = o.source || o.root;
  if (!fs.existsSync(source)) {
    console.error(`reference-env: kaynak bulunamadı: ${source}`);
    return 3;
  }
  const t0 = Date.now();
  const src = collectSource(source, skipUnder(source, o.record));
  const inv = invariantOf(source, src);
  const ctx = npmContext(source);
  const rec = readJson(o.record);
  const inPlace = loadInPlace(o.inPlaceFile);

  if (!o.json) {
    console.log('=== reference-env · --prove ===');
    console.log(`kaynak:        ${source}`);
    console.log(`sabit kayıt:   ${rec ? o.record + (rec.pinnedAt ? ' (sabitlenme: ' + rec.pinnedAt + ')' : '') : 'yok — --pin ile yazılacak'}`);
    console.log(`kaynak özeti:  ${inv.sourceDigest}`);
    console.log(`               ${inv.sourceFileCount} dosya · ${fmtBytes(inv.sourceBytes)}`);
    console.log(`kilit özeti:   ${inv.lockfileDigest}`);
    console.log(`paket:         ${inv.packageName} ${inv.packageVersion}`);
    console.log(`araç zinciri:  Node ${process.versions.node} · npm ${ctx.npmVersion} · ${process.platform} ${process.arch} · ${os.release()} (${typeof os.version === 'function' ? os.version() : '—'})`);
    console.log(`npm registry:  ${ctx.npmRegistry}`);
  }

  // 1) Kaynak sabit kayıtla aynı mı? Fark varsa: --pin değilse MISMATCH (çıkış 1),
  //    --pin ise uyarı (kayıt bilerek yenilenir) — sessizce yeniden sabitlemeyiz.
  if (rec && rec.invariant && rec.files) {
    const diff = diffTrees(rec.files || {}, src.files);
    const invSame =
      rec.invariant.sourceDigest === inv.sourceDigest &&
      rec.invariant.lockfileDigest === inv.lockfileDigest &&
      rec.invariant.packageVersion === inv.packageVersion;
    if (!invSame || diff.added.length || diff.removed.length || diff.changed.length) {
      if (!o.json) {
        console.log('\n— kaynak, sabit kayıttan FARKLI —');
        console.log(`  kaynak özeti: kayıt=${short(rec.invariant.sourceDigest)} şimdi=${short(inv.sourceDigest)}`);
        console.log(`  eklenen ${diff.added.length} · silinen ${diff.removed.length} · değişen ${diff.changed.length}`);
        printList([...diff.added.map((f) => '+' + f), ...diff.removed.map((f) => '-' + f), ...diff.changed.map((f) => '~' + f)]);
        if (o.pin) console.log('  (--pin verildi: ispat geçerse kayıt bu kaynakla YENİDEN sabitlenecek)');
      }
      if (!o.pin) {
        if (!o.json) {
          console.log('\nMISMATCH — ispat kaynağı sabit kayıtla aynı değil (önce --pin ile yeniden sabitleyin veya --source ile doğru kaynağı verin)');
        } else {
          process.stdout.write(JSON.stringify({ verdict: 'MISMATCH', reason: 'kaynak sabit kayıttan farklı', diff }, null, 2) + '\n');
        }
        return 1;
      }
    } else if (!o.json) {
      console.log('\nsabit kayıt:   kaynakla AYNI (değişmez kısım eşleşti)');
    }
  }

  // 2) iki taze geçici dizin + kaynak kopyası
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-refenv-'));
  const copies = { A: path.join(workRoot, 'A'), B: path.join(workRoot, 'B') };
  try {
    for (const k of ['A', 'B']) {
      fs.mkdirSync(copies[k], { recursive: true });
      copySource(source, src, copies[k]);
    }
    // Kopya sadakati: kopyaların kaynak özeti de aynı olmalı.
    const copyInv = {};
    for (const k of ['A', 'B']) copyInv[k] = invariantOf(copies[k], collectSource(copies[k], skipUnder(copies[k], o.record)));

    // 3) npm ci
    const installEnv = { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: '1' };
    delete installEnv.ELECTRON_OVERRIDE_DIST_PATH;
    const npmCi = {};
    for (const k of ['A', 'B']) {
      const r = runNpmSync(['ci', '--no-audit', '--no-fund'], copies[k], installEnv, 30 * 60 * 1000);
      npmCi[k] = {
        exit: r.status,
        signal: r.signal,
        ms: r.ms,
        added: (/(?:added|eklenen)\s+(\d+)\s+packages?/.exec(r.stdout + r.stderr) || [])[1] || null,
        stdoutTail: tail(r.stdout, 8),
        stderrTail: tail(r.stderr, 20),
        error: r.error,
      };
    }
    const installFailed = ['A', 'B'].filter((k) => npmCi[k].exit !== 0);
    if (installFailed.length) {
      const anyNet = installFailed.some((k) => NET_FAIL_RE.test((npmCi[k].stderr || '') + (npmCi[k].stdout || '') + (npmCi[k].error || '')));
      if (!o.json) {
        console.log('\n— kurulum —');
        for (const k of installFailed) {
          console.log(`kopya ${k}: npm ci BAŞARISIZ (çıkış ${npmCi[k].exit}, ${(npmCi[k].ms / 1000).toFixed(1)} sn)`);
          console.log('  --- stdout (son satırlar) ---');
          console.log(indent(npmCi[k].stdoutTail));
          console.log('  --- stderr (son satırlar) ---');
          console.log(indent(npmCi[k].stderrTail));
          if (npmCi[k].error) console.log('  hata: ' + npmCi[k].error);
        }
        console.log(
          anyNet
            ? '\nDOĞRULANMADI — ağ/registry ulaşılamıyor (npm ci ağ hatasıyla düştü); kayıt ÖLÇÜLMEDİ.'
            : '\nDOĞRULANMADI — kurulum yapılamadı (npm ci hata verdi); kayıt ÖLÇÜLMEDİ.',
        );
      } else {
        process.stdout.write(
          JSON.stringify({ verdict: 'NOT_VERIFIED', reason: anyNet ? 'network' : 'npm-ci', npmCi }, null, 2) + '\n',
        );
      }
      return anyNet ? 2 : 3;
    }

    // 4) kayıtlar ve kurulum ağacı
    const envA = environmentOf(copies.A, ctx, { deep: true });
    const envB = environmentOf(copies.B, ctx, { deep: true });
    const treeA = treeFiles(path.join(copies.A, 'node_modules'));
    const treeB = treeFiles(path.join(copies.B, 'node_modules'));
    const treeDiff = { onlyA: [], onlyB: [], differ: [] };
    for (const [k, v] of treeA.map) {
      if (!treeB.map.has(k)) treeDiff.onlyA.push(k);
      else if (treeB.map.get(k) !== v) treeDiff.differ.push(k);
    }
    for (const k of treeB.map.keys()) if (!treeA.map.has(k)) treeDiff.onlyB.push(k);

    const absA = absolutePathScan(path.join(copies.A, 'node_modules', '.package-lock.json'), copies.A);
    const absB = absolutePathScan(path.join(copies.B, 'node_modules', '.package-lock.json'), copies.B);

    const ENV_KEYS = ['node', 'npm', 'platform', 'arch', 'osRelease', 'osVersion', 'npmRegistry', 'installedDigest', 'installedPackages'];
    const envDiff = ENV_KEYS.filter((k) => envA[k] !== envB[k]);
    const invSame = inv.sourceDigest === copyInv.A.sourceDigest && inv.sourceDigest === copyInv.B.sourceDigest;

    // 5) ölçümler: A sonra B (paralel DEĞİL: sabit portlar/geçici dizinler çakışmasın)
    const { list, fromCi } = ciCheckList(copies.A);
    const measured = { A: {}, B: {} };
    // Electron ikilisi gözlemi: `require('electron')` çağıran bir betik ikiliyi
    // TEMBEL indirebilir (electron@44.5.1). Hangi betiğin indirdiğini kaydet:
    // ikili indirilmesi başlatma DEĞİLDİR, ama kayıtta açıkça görünmelidir.
    const electronWatch = {};
    for (const k of ['A', 'B']) {
      const probe = (p) => fs.existsSync(path.join(copies[k], 'node_modules', 'electron', p));
      electronWatch[k] = { presentBefore: probe('path.txt') || probe('dist'), downloadedBy: null };
    }
    for (const k of ['A', 'B']) {
      for (const script of list) {
        const full = path.join(copies[k], script);
        if (!fs.existsSync(full)) {
          measured[k][script] = { missing: true };
          continue;
        }
        const ev = electronEvidence(copies[k], script);
        if (ev.hits.length) {
          measured[k][script] = { skipped: true, evidence: ev.hits };
          continue;
        }
        const r = await runCheck(copies[k], script, o.timeoutMs);
        measured[k][script] = {
          exit: r.exit,
          signal: r.signal,
          timedOut: r.timedOut,
          ms: r.ms,
          tally: tallyOf(r),
          fails: failsOf(r.out).slice(0, 30),
          errorLine: errorLineOf(r.out),
          out: r.out,
          error: r.error || null,
        };
        if (!electronWatch[k].downloadedBy && !electronWatch[k].presentBefore) {
          const probe = (p) => fs.existsSync(path.join(copies[k], 'node_modules', 'electron', p));
          if (probe('path.txt') || probe('dist')) electronWatch[k].downloadedBy = script;
        }
      }
    }

    // A≠B olan betikleri bir kez daha koş: sabit port/geçici dizin çakışması
    // (başka ajanlar da aynı anda ölçüm koşuyor olabilir) gerçek fark sanılmasın.
    const differing = list.filter((s) => !runsEqual(measured.A[s], measured.B[s]));
    const retried = {};
    for (const script of differing) {
      const a = measured.A[script];
      const b = measured.B[script];
      if (!a || !b || a.skipped || b.skipped || a.missing || b.missing) continue;
      const a2 = await runCheck(copies.A, script, o.timeoutMs);
      const b2 = await runCheck(copies.B, script, o.timeoutMs);
      const ra = { exit: a2.exit, timedOut: a2.timedOut, tally: tallyOf(a2), fails: failsOf(a2.out).slice(0, 30), out: a2.out };
      const rb = { exit: b2.exit, timedOut: b2.timedOut, tally: tallyOf(b2), fails: failsOf(b2.out).slice(0, 30), out: b2.out };
      retried[script] = { equal: runsEqual(ra, rb), a: ra, b: rb };
    }

    const realDiffs = differing.filter((s) => !(retried[s] && retried[s].equal));
    const transient = differing.filter((s) => retried[s] && retried[s].equal);

    // 6) yerinde taban karşılaştırması
    const inPlaceRows = [];
    if (inPlace && inPlace.checks) {
      for (const [script, v] of Object.entries(inPlace.checks)) {
        if (!list.includes(script)) continue;
        const a = measured.A[script];
        const same = a && !a.skipped && !a.missing && !a.timedOut && String(v.tally) === String(a.tally) && Number(v.exit) === Number(a.exit);
        inPlaceRows.push({ script, inPlace: { exit: v.exit, tally: v.tally }, clean: a ? { exit: a.exit, tally: a.tally } : null, same: !!same });
      }
    }

    // 7) sonuç
    const mismatches = [];
    if (!invSame) mismatches.push('kopya kaynağı kaynaktan farklı');
    if (envDiff.length) mismatches.push('ortam farkı: ' + envDiff.join(', '));
    if (treeDiff.onlyA.length || treeDiff.onlyB.length || treeDiff.differ.length) {
      mismatches.push(`kurulum ağacı farkı: ${treeDiff.onlyA.length + treeDiff.onlyB.length + treeDiff.differ.length} dosya`);
    }
    if (absA.hits.length || absB.hits.length) mismatches.push('kurulum özetinde mutlak yol');
    if (realDiffs.length) mismatches.push('ölçüm farkı: ' + realDiffs.join(', '));
    const verdict = mismatches.length ? 'MISMATCH' : 'PASS';
    const cleanChecks = list.filter((s) => measured.A[s] && !measured.A[s].skipped && !measured.A[s].missing);
    const passA = cleanChecks.filter((s) => measured.A[s].exit === 0);
    const passB = cleanChecks.filter((s) => measured.B[s] && measured.B[s].exit === 0);
    const skipped = list.filter((s) => (measured.A[s] && measured.A[s].skipped) || (measured.B[s] && measured.B[s].skipped));
    const failingInBoth = cleanChecks.filter((s) => measured.A[s].exit !== 0 && measured.B[s] && measured.B[s].exit !== 0);

    const output = {
      verdict,
      source,
      invariant: inv,
      npmCi,
      copies: { A: { sourceDigest: copyInv.A.sourceDigest, installedDigest: envA.installedDigest, tree: envA.installedTree }, B: { sourceDigest: copyInv.B.sourceDigest, installedDigest: envB.installedDigest, tree: envB.installedTree } },
      compare: {
        invariantSame: invSame,
        environmentDiff: envDiff,
        installedTree: { filesA: treeA.map.size, filesB: treeB.map.size, bytesA: treeA.bytes, bytesB: treeB.bytes, onlyA: treeDiff.onlyA.length, onlyB: treeDiff.onlyB.length, differ: treeDiff.differ.length, examples: [...treeDiff.onlyA, ...treeDiff.onlyB, ...treeDiff.differ].slice(0, 20) },
        absolutePathScan: { A: absA, B: absB },
        electron: electronWatch,
        skipped,
        checks: { total: list.length, fromCi: fromCi.length, skipped, failingInBoth, passedA: passA.length, passedB: passB.length },
        realDiffs,
        transient,
        inPlace: inPlaceRows,
      },
      measurements: { A: stripOut(measured.A), B: stripOut(measured.B), retried },
    };

    if (o.json) {
      process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    } else {
      printProveReport(o, output, { copies, list, measured, retried, inPlace, inPlaceRows, envA, envB, treeA, treeB, treeDiff, absA, absB, inv, copyInv, npmCi, mismatches, verdict, skipped, failingInBoth, passA, passB, cleanChecks, source });
    }

    // 8) sabitleme
    if (verdict === 'PASS' && o.pin) {
      const record = buildRecord({ o, source, src, inv, ctx, envA, npmCi, output, inPlace, rec });
      fs.mkdirSync(path.dirname(o.record), { recursive: true });
      fs.writeFileSync(o.record, JSON.stringify(record, null, 2) + '\n', 'utf8');
      if (!o.json) console.log(`\nsabit kayıt yazıldı: ${o.record} (${fmtBytes(fs.statSync(o.record).size)})`);
    } else if (verdict === 'PASS' && !o.pin && !o.json) {
      console.log('\nSabitlemek için: node tools/reference-env.mjs --prove --pin');
    }
    if (!o.json) console.log(`\ntoplam süre: ${((Date.now() - t0) / 1000).toFixed(1)} sn`);
    return verdict === 'PASS' ? 0 : 1;
  } finally {
    if (!o.keep) {
      // Yalnız kendi oluşturduğumuz remona-refenv-* dizinini sil.
      const safePrefix = path.join(os.tmpdir(), 'remona-refenv-');
      if (workRoot.startsWith(safePrefix)) {
        try {
          fs.rmSync(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
        } catch (e) {
          console.error(`reference-env: geçici dizin silinemedi (elle silinebilir): ${workRoot} — ${(e && e.message) || e}`);
        }
      }
    } else if (!o.json) {
      console.log(`\ngeçici kopyalar korundu: ${workRoot}`);
    }
  }
}

const indent = (s) => String(s || '').split('\n').map((l) => '  ' + l).join('\n');

// Kayda yazılan ölçüm satırı: ham çıktı ve FAIL METİNLERİ yazılmaz. NEDEN:
// kayıt dosyası da tools/ altında ve tools/feature-parity.mjs tarafından
// taranıyor; ham FAIL satırları (sayaç adları içerirler) konsept sayaçlarına
// sahte hit ekliyordu (ölçüm verisi ürün kodu gibi sayılıyordu). Sayı
// (tally/exit) kanıt olarak yeter; FAIL ayrıntısı konsolda ve
// docs/REFERANS-KAYIT.md'de (taranmayan dizin) durur.
function stripOut(map) {
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    const c = { ...v };
    delete c.out;
    c.failCount = Array.isArray(v.fails) ? v.fails.length : 0;
    delete c.fails;
    out[k] = c;
  }
  return out;
}

// Yerinde ölçüm bloğunu kayda uygun hâle getirir (sayaç adları taşıyan serbest
// metin `detail` düşer; sayı ve çıkış kodu kalır).
function sanitizeInPlace(inPlace) {
  if (!inPlace) return null;
  const checks = {};
  for (const [script, v] of Object.entries(inPlace.checks || {})) {
    checks[script] = { exit: v.exit, tally: v.tally };
  }
  return { source: inPlace.source || null, checks };
}

function absolutePathScan(hiddenPath, copyDir) {
  if (!fs.existsSync(hiddenPath)) return { exists: false, hits: [], backslashPairs: 0 };
  const text = fs.readFileSync(hiddenPath, 'utf8');
  const hits = [];
  const roots = [copyDir, os.tmpdir(), os.homedir()].map((r) => r.replace(/\\/g, '/').toLowerCase());
  const walk = (v, p) => {
    if (typeof v === 'string') {
      const norm = v.replace(/\\/g, '/');
      const low = norm.toLowerCase();
      if (/^[A-Za-z]:\//.test(norm)) hits.push(`${p} = ${trim60(v)}`);
      else if (low.startsWith('file:')) hits.push(`${p} = ${trim60(v)}`);
      else if (roots.some((r) => r && low.includes(r))) hits.push(`${p} = ${trim60(v)}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
    else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], `${p}.${k}`);
  };
  try {
    walk(JSON.parse(text), '$');
  } catch {
    /* JSON değilse ham metin taramasıyla yetin */
  }
  return { exists: true, bytes: text.length, hits: hits.slice(0, 20), hitCount: hits.length, backslashPairs: (text.match(/\\\\/g) || []).length };
}

function printProveReport(o, out, ctx) {
  const pad = (s, n) => String(s).padEnd(n).slice(0, Math.max(n, 1));
  const { envA, envB, treeA, treeB, treeDiff, absA, absB, inv, copyInv, npmCi, list, measured, retried, inPlace, inPlaceRows, skipped, failingInBoth, passA, passB, cleanChecks, mismatches } = ctx;

  console.log('\n— kurulum —');
  for (const k of ['A', 'B']) {
    console.log(
      `kopya ${k}: npm ci --no-audit --no-fund → çıkış ${npmCi[k].exit}${npmCi[k].added ? ', ' + npmCi[k].added + ' paket' : ''}, ${(npmCi[k].ms / 1000).toFixed(1)} sn`,
    );
  }
  const eWatch = out.compare.electron || {};
  const eA = eWatch.A || {};
  const eB = eWatch.B || {};
  const eLine = (w) => (w.presentBefore ? 'başlangıçta VAR' : w.downloadedBy ? `\`${w.downloadedBy}\` çağrısıyla indi` : 'inmedi');
  console.log(`electron ikilisi: A: ${eLine(eA)} · B: ${eLine(eB)} · BAŞLATILMADI (başlatan betikler atlandı)`);
  console.log('not: electron@44.5.1 npm ci sırasında betik çalıştırmaz; ikili İLK `require(\'electron\')` çağrısında tembel iner ve install.js ELECTRON_SKIP_BINARY_DOWNLOAD\'ı okumaz. İndirme başlatma değildir; --prove Electron BAŞLATAN betikleri koşmaz.');

  console.log('\n— kayıt karşılaştırması (A ↔ B) —');
  const okLine = (label, ok, detail) => console.log(pad(label, 20) + (ok ? 'AYNI' : 'FARKLI') + (detail ? '  · ' + detail : ''));
  okLine('kaynak özeti', inv.sourceDigest === copyInv.A.sourceDigest && inv.sourceDigest === copyInv.B.sourceDigest, short(inv.sourceDigest));
  okLine('kilit özeti', copyInv.A.lockfileDigest === inv.lockfileDigest && copyInv.B.lockfileDigest === inv.lockfileDigest, short(inv.lockfileDigest));
  okLine('ortam', out.compare.environmentDiff.length === 0, ['node', 'npm', 'platform', 'arch', 'osRelease', 'osVersion', 'npmRegistry'].map((k) => k + '=' + envA[k]).join(' · '));
  okLine('kurulum özeti', envA.installedDigest === envB.installedDigest, `${short(envA.installedDigest)} · ${envA.installedPackages} paket (A ve B)`);
  okLine(
    'kurulum ağacı',
    !treeDiff.onlyA.length && !treeDiff.onlyB.length && !treeDiff.differ.length,
    `${treeA.map.size} / ${treeB.map.size} dosya · ${fmtBytes(treeA.bytes)} / ${fmtBytes(treeB.bytes)} · fark ${treeDiff.onlyA.length + treeDiff.onlyB.length + treeDiff.differ.length}`,
  );
  for (const ex of [...treeDiff.onlyA.map((f) => 'yalnız A: ' + f), ...treeDiff.onlyB.map((f) => 'yalnız B: ' + f), ...treeDiff.differ.map((f) => 'içerik farkı: ' + f)].slice(0, 6)) {
    console.log('  ' + ex);
  }
  okLine('mutlak yol', !absA.hits.length && !absB.hits.length, `A ${absA.hitCount || 0} · B ${absB.hitCount || 0} isabet · ters bölü çifti ${absA.backslashPairs}/${absB.backslashPairs}`);
  for (const h of [...absA.hits.slice(0, 3), ...absB.hits.slice(0, 3)]) console.log('  ' + h);

  console.log(`\n— ölçüm tablosu (${out.compare.checks.fromCi} CI + wiring + ${EXTRA_CHECKS.length} plan §02 eki = ${list.length} komut) —`);
  console.log(pad('BETİK', 42) + pad('KOPYA A', 18) + pad('KOPYA B', 18) + pad('A=B', 8) + pad('YERİNDE', 13) + 'NOT');
  for (const script of list) {
    const a = measured.A[script];
    const b = measured.B[script];
    const eq = runsEqual(a, b);
    const ip = inPlace && inPlace.checks ? inPlace.checks[script] : null;
    const notes = [];
    if (a && a.skipped) notes.push('Electron kanıtı: ' + a.evidence.join(', '));
    if (a && a.missing) notes.push('betik yok');
    if (transientNote(retried, script)) notes.push(transientNote(retried, script));
    if (ip && a && !a.skipped && !a.missing) {
      const same = String(ip.tally) === String(a.tally) && Number(ip.exit) === Number(a.exit);
      if (!same) {
        notes.push(`YERİNDE TABANDAN FARKLI (yerinde ${ip.tally}, çıkış ${ip.exit})`);
        if (ip.detail) notes.push(ip.detail);
      }
    }
    if (a && a.timedOut) notes.push('süre aşımı');
    const ipCell = ip ? String(ip.tally) : 'ölçülmedi';
    console.log(pad(script.replace('tools/', ''), 42) + pad(cellOf(a), 18) + pad(cellOf(b), 18) + pad(eq ? 'evet' : transientNote(retried, script) ? 'geçici' : 'HAYIR', 8) + pad(ipCell, 13) + notes.join(' · '));
  }

  // Çıktı karşılaştırması: yol ve geçici dizin adları normalleştirildikten sonra
  // iki kopyanın çıktısı birebir aynı mı? (Sayı eşitliğinden daha güçlü bir sinyal.)
  let sameOut = 0;
  let diffOut = 0;
  const outDiffs = [];
  for (const script of list) {
    const a = measured.A[script];
    const b = measured.B[script];
    if (!a || !b || a.skipped || b.skipped || a.missing || b.missing) continue;
    const na = normalizeOut(a.out, [ctx.copies.A]);
    const nb = normalizeOut(b.out, [ctx.copies.B]);
    if (na === nb) sameOut++;
    else {
      diffOut++;
      if (outDiffs.length < 5) outDiffs.push(script);
    }
  }
  console.log(`çıktı: ${sameOut} komutta birebir aynı · ${diffOut} komutta metin farkı${outDiffs.length ? ' (' + outDiffs.join(', ') + ')' : ''} (yol/geçici ad normalleştirildi; sayı eşitliği ayrıca yukarıda)`);

  const failA = cleanChecks.filter((s) => measured.A[s].exit !== 0);
  const failB = cleanChecks.filter((s) => measured.B[s] && measured.B[s].exit !== 0);
  console.log(
    `\nölçüm özeti: ${list.length} komut · atlandı ${skipped.length} (Electron) · A ${passA.length}/${cleanChecks.length} geçti · B ${passB.length}/${cleanChecks.length} geçti · iki kopyada da düşen ${failingInBoth.length}`,
  );
  if (failingInBoth.length) {
    console.log('iki kopyada da düşenler (kayıt eşitliğini bozmaz, ama CI listesi kırmızı):');
    for (const s of failingInBoth) {
      const r = measured.A[s];
      const why = r.fails.length ? r.fails[0] : r.errorLine || '';
      console.log(`  · ${s} — ${cellOf(r)}${why ? ' | ' + why : ''}`);
    }
    if (failA.length !== failingInBoth.length) console.log(`  · (A'da düşen ${failA.length} · B'de düşen ${failB.length})`);
  }
  if (inPlaceRows.length) {
    const same = inPlaceRows.filter((r) => r.same).length;
    console.log(`yerinde taban: ${same}/${inPlaceRows.length} komut aynı${inPlace && inPlace.source ? ' · kaynak: ' + inPlace.source : ''}`);
    for (const r of inPlaceRows.filter((x) => !x.same)) {
      console.log(`  · ${r.script}: yerinde ${r.inPlace.tally} (çıkış ${r.inPlace.exit}) · temiz ${r.clean ? r.clean.tally + ' (çıkış ' + r.clean.exit + ')' : 'ölçülmedi'}${r.inPlace.detail ? ' — ' + r.inPlace.detail : ''}`);
    }
    if (same === inPlaceRows.length) console.log('  (temiz kurulum, yerinde ölçülen sayıları birebir üretti)');
  } else {
    console.log('yerinde taban: verilmedi (--in-place FILE ya da sabit kayıttaki measurements.inPlace)');
  }

  if (out.compare.realDiffs.length) {
    console.log('\nGERÇEK ölçüm farkları (yeniden koşumda da eşitlenmedi — kayıt eşitliğini bozar):');
    for (const script of out.compare.realDiffs) {
      const a = retried[script] ? retried[script].a : measured.A[script];
      const b = retried[script] ? retried[script].b : measured.B[script];
      console.log(`  · ${script}: A ${cellOf(a)} · B ${cellOf(b)}`);
      const why = (b && (b.fails[0] || errorLineOf(b.out))) || (a && (a.fails[0] || errorLineOf(a.out)));
      if (why) console.log('      ' + String(why).slice(0, 180));
    }
  }

  console.log('\n— sonuç —');
  if (mismatches.length) {
    console.log('MISMATCH — ' + mismatches.join(' · '));
  } else {
    console.log('PASS — iki temiz kurulum aynı kaydı üretti');
    console.log(`  kaynak özeti ${short(inv.sourceDigest)} · kilit ${short(inv.lockfileDigest)} · Node ${envA.node} · npm ${envA.npm} · ${envA.platform} ${envA.arch} · ${envA.osRelease}`);
    console.log(`  kurulum özeti ${short(envA.installedDigest)} (${envA.installedPackages} paket) iki kopyada aynı`);
  }
}

function transientNote(retried, script) {
  if (!retried[script]) return null;
  return retried[script].equal ? 'ilk koşumda fark, yeniden koşumda eşit' : null;
}

function loadInPlace(file) {
  if (!file) return null;
  const j = readJson(file);
  if (!j || !j.checks) {
    console.error(`reference-env: --in-place dosyası okunamadı veya "checks" yok: ${file}`);
    process.exit(64);
  }
  return j;
}

function buildRecord({ o, source, src, inv, ctx, envA, npmCi, output, inPlace, rec }) {
  const preservedNotes = rec && typeof rec.notes === 'string' && rec.notes.trim() ? rec.notes : DEFAULT_NOTES;
  const preservedInPlace = sanitizeInPlace(inPlace || (rec && rec.measurements && rec.measurements.inPlace) || null);
  return {
    schema: 1,
    pinnedAt: new Date().toISOString(),
    pinnedBy: 'tools/reference-env.mjs --prove --pin',
    reference: {
      kind: 'donmuş taban',
      description:
        'A01 referans sürümü: REMONA-PLAN.md §11 A01. Kaynak, planlama incelemesi öncesi donmuş ağaçtır (530 dosya, node_modules yok).',
      sourcePath: source,
      note: 'sourcePath bilgi amaçlıdır (makineye özgü); kimlik sourceDigest ile taşınır.',
    },
    invariant: inv,
    lockSync: lockSyncOf(source),
    environment: envA,
    proof: {
      date: new Date().toISOString(),
      verdict: output.verdict,
      npmCi: { A: { exit: npmCi.A.exit, ms: npmCi.A.ms, added: npmCi.A.added }, B: { exit: npmCi.B.exit, ms: npmCi.B.ms, added: npmCi.B.added } },
      electron: {
        binaryPresentAfterChecks: !!(output.compare.electron.A.presentBefore || output.compare.electron.A.downloadedBy),
        downloadedByCheck: output.compare.electron.A.downloadedBy,
        launched: false,
        skipBinaryDownloadEnvSet: true,
        note: 'electron@44.5.1 npm ci sırasında betik çalıştırmaz; ikili ilk require(\'electron\') çağrısında TEMBEL iner (install.js ELECTRON_SKIP_BINARY_DOWNLOAD env değişkenini okumaz). İndirme başlatma değildir; --prove Electron BAŞLATAN betikleri (spawn/CDP kanıtı) koşmaz.',
      },
      skippedChecks: output.compare.skipped.map((s) => ({ script: s, reason: 'Electron başlatma kanıtı' })),
      compare: output.compare,
    },
    measurements: {
      inPlace: preservedInPlace,
      cleanA: output.measurements.A,
      cleanB: output.measurements.B,
      transient: output.compare.transient,
      realDiffs: output.compare.realDiffs,
    },
    excluded: {
      rootOnlyDirNames: [...ROOT_ONLY_SKIP_DIRS],
      rootOnlyDirPrefixes: ROOT_ONLY_SKIP_PREFIXES,
      anyDepthDirNames: [...SKIP_DIR_NAMES],
      anyDepthDirPrefixes: SKIP_DIR_PREFIXES,
      fileSuffixes: SKIP_FILE_SUFFIXES,
      recordFile: RECORD_REL,
      note: 'Kaynak özetinde kökteki node_modules ve dist*; her derinlikte out, artifacts, .remona, .git, .tmp-*; *.log ve *.blockmap; ve kayıt dosyası yoktur. Sembolik bağ hedefi metin olarak özetlenir; metin dosyalarında CRLF→LF.',
    },
    files: Object.fromEntries([...src.files].sort()),
    notes: preservedNotes,
  };
}

const DEFAULT_NOTES =
  'Kapsam: bu kayıt TEK işletim sisteminde (win32 x64, Windows 11 10.0.26300) ve tek araç zinciriyle (Node 24.16.0 / npm 11.13.0) doğrulandı. ' +
  'CI Node 22 kullanır; Node 22 ile ikinci bir ispat bu kayıtta YOKTUR. Linux/macOS doğrulanmadı. ' +
  'installedDigest node_modules/.package-lock.json dosyasının ham sha256 özetidir; geliştirici ağacındaki node_modules temiz olmadığı için oradaki özet farklıdır (measurements.inPlace bu yüzden yalnız ölçüm sayılarını taşır, kurulum özetini taşımaz). ' +
  'Kaynak özeti metin dosyalarında CRLF→LF normalizasyonu yapar (git autocrlf farkı özete girmez); ilk 8000 baytta NUL içeren dosyalar ikili sayılır ve ham özetlenir. ' +
  'Ölçüm listesindeki computer-check canlı masaüstü yakalamasına bağlıdır ve OYNAKTIR (aynı gün bir koşumda 224/224, başka bir koşumda görüntü 8.1 MB > 8 MB tavanı); kayıt düzeyi eşitliği bundan etkilenmez ama ölçüm karşılaştırması bu betik yüzünden aralıklı MISMATCH verebilir. ' +
  'Doğrulanmayan: ikinci işletim sistemi, Node 22, canlı model sağlayıcısı, Electron penceresi, paketli uygulama (electron-builder).';

// ── main ────────────────────────────────────────────────────────────────────

async function main() {
  const o = parseArgs(process.argv.slice(2));
  let code;
  if (o.verify) code = cmdVerify(o);
  else if (o.audit) code = cmdAudit(o);
  else if (o.prove) code = await cmdProve(o);
  else code = cmdRecord(o);
  process.exit(code);
}

main().catch((e) => {
  console.error('reference-env: beklenmeyen hata — ' + ((e && e.stack) || e));
  process.exit(1);
});
