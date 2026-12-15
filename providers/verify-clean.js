// reMona — TEMİZ KOPYADA DOĞRULA (C07, ANA SÜREÇ, MODEL/AĞ ÇAĞRISI YOK).
//
// Amaç (REMONA-PLAN.md §11 C07): "Aynı yamayı yeni çalışma alanına uygulayıp
// yalnız izinli kontrolleri çalıştırır. Uyumsuz ortam açık sonuç verir."
//
// AKIŞ
//   1. TEMİZ KOPYA — taban çalışma alanının dosya ağacı geçici bir dizine
//      kopyalanır. `.git` iç içe DOSYA/DİZİN kopyalanmaz (gerekçe: doğrulama
//      komutları git internals'a ihtiyaç duymaz; kopya küçük ve yan etkisiz
//      kalır). Sembolik bağlar KOPYALANMAZ: kök dışına işaret eden bir bağ
//      üzerinden yazmak güvenlik sınırını aşardı; atlanan bağ sayısı raporda
//      açıkça yazılır. Düz dosya kopyası bilinçli tercihtir: `git` komutu
//      çalıştırılmaz (VCS güvenlik ağına güvenilmez).
//   2. YALNIZ KOŞUNUN DEĞİŞİKLİĞİ — iki yol vardır:
//        · koşu yolu (runId): defterdeki `tool_call` olaylarından write_file /
//          edit_file / patch işlemleri sırayla yeniden oynatılır. Koşu
//          başlangıç içerikleri `.remona/snapshots/<chat>/<run>.json`
//          anlık görüntüsünden geri konur; böylece kullanıcının koşudan SONRA
//          yaptığı kirli düzenleme kopyaya TAŞINMAZ (yarış yeniden uygulanır).
//          Hata vermiş araç çağrıları (tool_result.is_error) atlanır.
//        · açık değişiklik kümesi: `changes` (yol→içerik, null=sil) ve/veya
//          `patch` (*** Begin Patch… metni) doğrudan kopyaya uygulanır.
//      Ajan ÇALIŞTIRILMAZ; model çağrısı, formatter ve kanca yoktur.
//   3. İZİNLİ KONTROLLER — komut listesi ya çağırandan gelir (`commands`;
//      CLI `--command`) ya da KABUL ÖLÇÜTLERİNDEN türetilir: yalnız ilk
//      sözcüğü bilinen koşucu olan (node/npm/pnpm/yarn/bun/pytest/cargo/go/
//      dotnet/make…) testRef'ler komuttur. Test kimliği
//      (`tests/a.test.js::ad`) ve serbest metin koşum tarifi KOMUT SAYILMAZ;
//      komuta çevrilmez, sonuçta `not_a_command` olarak açıkça atlanır.
//      Her komut zaman aşımıyla koşar; modül kendisi AĞ KULLANMAZ ve alt
//      sürece sır taşıyan ortam değişkenleri geçirilmez.
//   4. KANIT — providers/evidence.js ile dört kapsam özeti (kaynak, yama,
//      test, ortam) hesaplanır; her koşan kontrol için kanıt kaydı üretilir
//      (`evidenceId` içerikten türetilir). Kayıt güncel kapsamla karşılaştırılır:
//      koşan kontrol `evidenceStatus: 'valid'`, koşmayan `missing` olur.
//   5. ORTAM — `require.files`, `require.tools` ve `require.environment`
//      eksik/uyumsuzsa `environment.mismatches` AÇIK nedenlerle dolar; hiçbir
//      komut koşmaz, hiçbir kanıt "geçti" görünmez (`ok:false`). Eksik araç
//      komut çalışırken de saptanırsa (ENOENT / exit 127) aynı açık hata
//      eklenir. Sessiz yeşil yoktur.
//
// GÜVENLİK
//   · Özgün çalışma alanına YAZILMAZ; yalnız okunur. Geçici kopya `--keep`
//     verilmedikçe silinir.
//   · Yollar çalışma alanı kökü içinde olmak zorundadır; `..`, mutlak yol,
//     sürücü harfi ve denetim karakteri reddedilir.
//   · Kopya dosya sayısı/baytı tavanlıdır: tavan aşılırsa yarım kopyayla
//     doğrulama YAPILMAZ (`copy_failed` + tavan gerekçesi).
//   · Saat/rastgelelik YOKTUR: aynı girdi aynı sonucu verir (rastgele geçici
//     dizin yolu tek istisnadır; raporda `workspace.copy` alanındadır).
//
// SÖZLEŞME
//   verifyClean(input, deps) → {
//     ok, reason,
//     run: {runId, chatId, file} | null,
//     environment: {digest, mismatches[], values},
//     changes: {files[], ops[], applied[], errors[], unreconstructed[],
//               warnings[], snapshot, strict},
//     results: [{criterionId, command, source, exitCode, timedOut,
//                testResult, evidenceStatus, evidenceId, skipped, reason}],
//     evidence: [C02 kaydı],
//     workspace: {source, copy, kept, cleaned, files, bytes, excluded[], symlinks},
//   }
//
//   input: {workspace, runId?, chatId?, meta?, filesChanged?, snapshot?,
//           snapshotPath?, changes?, files?, patch?, commands?, criteria?,
//           require?: {files?, tools?, environment?}, environment?,
//           strict?, keep?, timeoutMs?, tmpdir?, recordedAt?}
//   deps:  {fs?, path?, os?, runCommand?, which?, readRun?, tmpdir?}
//
//   `readRun(workspace, runId, chatId)` → {file, events, meta, run} | null;
//   varsayılanı providers/run-events.js'tir (salt okur). `runCommand(command,
//   {cwd, timeoutMs, env})` → {status|exitCode, stdout, stderr, timedOut,
//   error}; varsayılanı shell üzerinden spawnSync'tir (zaman aşımı zorunlu).
'use strict';

const builtinFs = require('fs');
const builtinPath = require('path');
const builtinOs = require('os');
const builtinChild = require('child_process');

const evidence = require('./evidence');
const patcher = require('./patch');
const testResultLib = require('./test-result');

const IS_WIN = typeof process !== 'undefined' && process.platform === 'win32';

const LIMITS = Object.freeze({
  MAX_COPY_FILES: 200000,
  MAX_COPY_BYTES: 1024 * 1024 * 1024,
  MAX_CHANGES: 500,
  MAX_COMMANDS: 50,
  MAX_COMMAND_CHARS: 4000,
  DEFAULT_TIMEOUT_MS: 120000,
  MAX_TIMEOUT_MS: 600000,
  MAX_SCOPE_FILE_BYTES: 2 * 1024 * 1024,
  MAX_RESULT_FILE: 4000,
});

// Bilinen komut koşucuları: testRef'in ilk sözcüğü bunlardan biriyse metin
// KOMUT sayılır. Aksi hâlde testRef bir KİMLİK/glob'dur; uydurma komut yok.
const RUNNERS = Object.freeze([
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno',
  'python', 'python3', 'py', 'pytest', 'tox',
  'cargo', 'go', 'dotnet', 'make', 'mvn', 'gradle', 'gradlew',
  'ruby', 'php', 'bash', 'sh', 'pwsh', 'powershell', 'cmd', 'git',
]);

const SECRET_ENV_RE = /(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|_KEY$|^KEY_|CREDENTIAL|AUTH)/i;
const ENV_KEEP = new Set([
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP',
  'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'PROGRAMDATA', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LANG', 'LC_ALL',
  'TERM', 'SHELL', 'PWD', 'CD', 'USERNAME', 'USER', 'COMPUTERNAME', 'HOSTNAME',
]);

// ── küçük yardımcılar ──────────────────────────────────────────────────────

function errText(e) {
  return String((e && (e.message || e.error)) || e || '');
}

// safeRel — göreli, kök içi yol. Mutlak yol, sürücü harfi, `..` segmenti,
// NUL/denetim karakteri ve boş yol REDDEDİLİR ('' döner).
function safeRel(raw) {
  let p = String(raw == null ? '' : raw).trim();
  if (!p || /[\u0000-\u001f]/.test(p)) return '';
  p = p.replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  if (!p || p === '.') return '';
  if (/^[A-Za-z]:/.test(p) || p.startsWith('/')) return '';
  const parts = p.split('/');
  if (parts.some((s) => s === '..')) return '';
  const clean = parts.filter((s) => s && s !== '.').join('/');
  if (!clean || clean.startsWith('../')) return '';
  return clean;
}

function isDir(fsMod, p) {
  try { return fsMod.statSync(p).isDirectory(); } catch { return false; }
}

function isFile(fsMod, p) {
  try {
    const st = fsMod.statSync(p);
    return st.isFile();
  } catch { return false; }
}

function readTextLimit(fsMod, abs, max) {
  try {
    const st = fsMod.statSync(abs);
    if (!st.isFile()) return null;
    if (st.size > max) return { missing: false, tooBig: true, content: '' };
    return { missing: false, tooBig: false, content: fsMod.readFileSync(abs, 'utf8') };
  } catch {
    return null;
  }
}

function firstToken(command) {
  const parts = String(command || '').trim().split(/\s+/).filter(Boolean);
  let first = parts[0] || '';
  // `FOO=bar node x` biçiminde ortam öneki komut adı değildir.
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first) && parts.length > 1) first = parts[1];
  const base = first.replace(/\\/g, '/').split('/').pop() || '';
  return base.replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
}

function commandOfCriterion(c) {
  if (!c || typeof c !== 'object') return '';
  const ref = String(c.testRef == null ? '' : c.testRef).trim();
  if (!ref || ref.length > LIMITS.MAX_COMMAND_CHARS || /[\u0000-\u001f]/.test(ref)) return '';
  // Serbest metin "koşum tarifi" KOMUT SAYILMAZ: yalnız ilk sözcüğü bilinen
  // bir koşucu olan testRef koşar. Uydurma komut yoktur; gerekirse `--command`.
  return RUNNERS.indexOf(firstToken(ref)) >= 0 ? ref : '';
}

function normalizeCommands(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const cmd = String(raw == null ? '' : raw).trim();
    if (!cmd || cmd.length > LIMITS.MAX_COMMAND_CHARS || /[\u0000-\u001f]/.test(cmd)) continue;
    if (seen.has(cmd)) continue;
    seen.add(cmd);
    out.push(cmd);
  }
  return out;
}

// ── bağımlılıklar ──────────────────────────────────────────────────────────

function defaultWhich(name) {
  const wanted = String(name == null ? '' : name).trim();
  if (!wanted) return '';
  const base = wanted.replace(/\\/g, '/').split('/').pop().toLowerCase();
  if (base === 'node' || base === 'node.exe') return process.execPath;
  if (/[\\/]/.test(wanted)) {
    try { if (builtinFs.statSync(wanted).isFile()) return builtinPath.resolve(wanted); } catch { /* yok */ }
    return '';
  }
  const pathEnv = process.env.PATH || process.env.Path || '';
  const exts = IS_WIN
    ? (String(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean))
    : [''];
  for (const dir of pathEnv.split(builtinPath.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const cand = builtinPath.join(dir, wanted + ext);
      try {
        if (builtinFs.statSync(cand).isFile()) return cand;
      } catch { /* sonraki */ }
    }
    try {
      const cand = builtinPath.join(dir, wanted);
      if (builtinFs.statSync(cand).isFile()) return cand;
    } catch { /* sonraki */ }
  }
  return '';
}

// sanitizedEnv — alt sürece sır taşıyan değişkenler GEÇMEZ (ajan kabuğunun
// `sanitizedEnv` eşi). `NODE_OPTIONS` taşınmaz: alt süreç davranışı bozulmasın.
function sanitizedEnv() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (ENV_KEEP.has(k.toUpperCase())) { out[k] = v; continue; }
    if (SECRET_ENV_RE.test(k)) continue;
    out[k] = v;
  }
  delete out.NODE_OPTIONS;
  out.CI = '1';
  out.NO_COLOR = '1';
  out.REMONA_VERIFY_CLEAN = '1';
  return out;
}

function defaultRunCommand(command, opts) {
  const o = opts || {};
  let res = null;
  try {
    res = builtinChild.spawnSync(command, {
      shell: true,
      cwd: o.cwd,
      env: o.env,
      timeout: o.timeoutMs,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (e) {
    return { exitCode: null, stdout: '', stderr: '', timedOut: false, error: errText(e) };
  }
  const errorObj = res && res.error ? res.error : null;
  const timedOut = !!(errorObj && (errorObj.code === 'ETIMEDOUT' || /timed?\s*out/i.test(errText(errorObj))));
  return {
    exitCode: typeof res.status === 'number' ? res.status : (typeof res.signal === 'string' ? null : null),
    stdout: String((res && res.stdout) || ''),
    stderr: String((res && res.stderr) || ''),
    timedOut,
    error: errorObj ? String(errorObj.code || errText(errorObj)) : '',
  };
}

// defaultReadRun — providers/run-events.js ile SALT OKUR defter okuması.
// `replay` olay listesini, `project` meta'yı (criteria/criteriaScope…),
// `describeRun` kimlik + done yükünü verir. Ajan çalışmaz, ağ yoktur.
function defaultReadRun(workspace, runId, chatId) {
  let runEvents = null;
  try { runEvents = require('./run-events'); } catch { return null; }
  const hit = runEvents.findRun(workspace, String(runId || ''), String(chatId || ''));
  if (!hit) return null;
  const replay = runEvents.replay({ file: hit.file });
  const project = runEvents.project(replay.events);
  const run = runEvents.describeRun(replay.events, { project });
  return {
    file: hit.file,
    events: replay.events,
    meta: project.meta,
    run,
    skippedLines: replay.skippedLines,
    duplicates: replay.duplicates || 0,
  };
}

function resolveDeps(deps) {
  const d = deps && typeof deps === 'object' ? deps : {};
  return {
    fs: d.fs || builtinFs,
    path: d.path || builtinPath,
    os: d.os || builtinOs,
    runCommand: typeof d.runCommand === 'function' ? d.runCommand : defaultRunCommand,
    which: typeof d.which === 'function' ? d.which : defaultWhich,
    readRun: typeof d.readRun === 'function' ? d.readRun : defaultReadRun,
    tmpdir: typeof d.tmpdir === 'function' ? d.tmpdir : () => d.tmpdirRoot || builtinOs.tmpdir(),
  };
}

// ── sonuç iskeleti ─────────────────────────────────────────────────────────

function baseReport() {
  return {
    ok: false,
    reason: '',
    run: null,
    environment: { digest: '', mismatches: [], values: {} },
    changes: {
      files: [],
      ops: [],
      applied: [],
      errors: [],
      unreconstructed: [],
      warnings: [],
      snapshot: '',
      strict: true,
    },
    results: [],
    evidence: [],
    workspace: {
      source: '',
      copy: '',
      kept: false,
      cleaned: false,
      files: 0,
      bytes: 0,
      excluded: [],
      symlinks: 0,
    },
  };
}

function mismatch(code, detail, extra) {
  return Object.assign({ code: String(code || ''), detail: String(detail || '') }, extra || {});
}

function mismatchKey(m) {
  return [m.code, m.detail, m.path || '', m.tool || '', m.key || ''].join('\u0001');
}

function sortMismatches(list) {
  const seen = new Set();
  const out = [];
  for (const m of list) {
    const k = mismatchKey(m);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  out.sort((a, b) => (mismatchKey(a) < mismatchKey(b) ? -1 : mismatchKey(a) > mismatchKey(b) ? 1 : 0));
  return out;
}

// ── kopya ──────────────────────────────────────────────────────────────────

function copyTree(D, srcRoot, dstRoot, report) {
  const fsMod = D.fs;
  const pathMod = D.path;
  let files = 0;
  let bytes = 0;
  const excluded = [];
  let symlinks = 0;
  const walk = (rel) => {
    const srcDir = rel ? pathMod.join(srcRoot, rel) : srcRoot;
    let entries = [];
    try { entries = fsMod.readdirSync(srcDir, { withFileTypes: true }); } catch (e) {
      throw new Error('dizin okunamadı: ' + (rel || '.') + ' — ' + errText(e));
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      const name = String(ent.name);
      const r = rel ? rel + '/' + name : name;
      const srcAbs = pathMod.join(srcRoot, r);
      // `.git` (dosya ya da dizin) kopyalanmaz: doğrulama komutları git
      // internals'a ihtiyaç duymaz; kopya küçük ve yazma etkisiz kalır.
      if (name === '.git') { excluded.push(r); continue; }
      let st = null;
      try { st = fsMod.lstatSync(srcAbs); } catch { continue; }
      if (st.isSymbolicLink()) {
        // Kök dışına işaret eden bağ üzerinden yazma riski: bağ atlanır.
        symlinks += 1;
        continue;
      }
      if (st.isDirectory()) {
        fsMod.mkdirSync(pathMod.join(dstRoot, r), { recursive: true });
        walk(r);
        continue;
      }
      if (!st.isFile()) continue;
      files += 1;
      bytes += Number(st.size) || 0;
      if (files > LIMITS.MAX_COPY_FILES || bytes > LIMITS.MAX_COPY_BYTES) {
        throw new Error('kopya tavanı aşıldı (' + files + ' dosya, ' + bytes + ' bayt)');
      }
      fsMod.mkdirSync(pathMod.dirname(pathMod.join(dstRoot, r)), { recursive: true });
      const dstAbs = pathMod.join(dstRoot, r);
      fsMod.copyFileSync(srcAbs, dstAbs);
      // Çalıştırma biti korunur (POSIX'te test betikleri doğrudan koşabilir);
      // Windows'ta chmod kısıtlıdır — başarısızlık kopyayı düşürmez.
      try { fsMod.chmodSync(dstAbs, st.mode & 0o777); } catch { /* yoksay */ }
    }
  };
  if (!isDir(fsMod, dstRoot)) fsMod.mkdirSync(dstRoot, { recursive: true });
  walk('');
  report.workspace.files = files;
  report.workspace.bytes = bytes;
  report.workspace.excluded = excluded.sort();
  report.workspace.symlinks = symlinks;
}

function resolveInside(D, root, rel) {
  const safe = safeRel(rel);
  if (!safe) return '';
  const base = D.path.resolve(String(root || ''));
  const abs = D.path.resolve(base, safe);
  if (abs !== base && !abs.startsWith(base + D.path.sep)) return '';
  return abs;
}

function writeFileInside(D, root, rel, content) {
  const abs = resolveInside(D, root, rel);
  if (!abs) return { ok: false, error: 'yol çalışma alanı dışında: ' + rel };
  try {
    D.fs.mkdirSync(D.path.dirname(abs), { recursive: true });
    D.fs.writeFileSync(abs, String(content == null ? '' : content), 'utf8');
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

function deleteInside(D, root, rel, lenient) {
  const abs = resolveInside(D, root, rel);
  if (!abs) return { ok: false, error: 'yol çalışma alanı dışında: ' + rel };
  try {
    if (D.fs.existsSync(abs)) {
      if (D.fs.lstatSync(abs).isDirectory()) return { ok: false, error: 'dizin silinemez: ' + rel };
      D.fs.unlinkSync(abs);
    } else if (!lenient) {
      return { ok: false, error: 'silinecek dosya yok: ' + rel };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

// ── değişiklik kümesi ──────────────────────────────────────────────────────

// parseArgs — defterdeki tool_call `arguments` alanı dize (JSON) ya da nesne.
// Ayrıştırılamayan gövde SESSİZCE atlanmaz: null döner ve çağıran hata yazar.
function argumentsOf(payload) {
  const a = payload && typeof payload === 'object' ? payload.arguments : null;
  if (a && typeof a === 'object' && !Array.isArray(a)) return a;
  if (typeof a === 'string' && a.trim()) {
    try {
      const j = JSON.parse(a);
      return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
    } catch { return null; }
  }
  return {};
}

// opsFromEvents — defterdeki yazma araçlarını SIRAYLA işlem listesine çevirir.
// Yalnız write_file / edit_file / patch; okuma ve kabuk YOKTUR. `tool_result`
// is_error olan çağrılar atlanır (koşu onları uygulamadı).
function opsFromEvents(events) {
  const list = Array.isArray(events) ? events.slice() : [];
  list.sort((a, b) => (Number(a && a.seq) || 0) - (Number(b && b.seq) || 0));
  const failedIds = new Set();
  for (const ev of list) {
    if (!ev || ev.type !== 'tool_result') continue;
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    if (p.is_error === true && p.id) failedIds.add(String(p.id));
  }
  const ops = [];
  const errors = [];
  const warnings = [];
  let skippedFailed = 0;
  for (const ev of list) {
    if (!ev || ev.type !== 'tool_call') continue;
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    const name = String(p.name || '');
    if (name !== 'write_file' && name !== 'edit_file' && name !== 'patch') continue;
    const id = String(p.id || '');
    if (id && failedIds.has(id)) { skippedFailed += 1; continue; }
    const a = argumentsOf(p);
    if (!a) {
      errors.push({ seq: Number(ev.seq) || 0, tool: name, path: '', error: 'araç argümanları ayrıştırılamadı' });
      continue;
    }
    if (name === 'write_file') {
      const rel = safeRel(a.path);
      if (!rel) { errors.push({ seq: Number(ev.seq) || 0, tool: name, path: String(a.path || ''), error: 'geçersiz yol' }); continue; }
      ops.push({ kind: 'write', tool: name, path: rel, content: String(a.content == null ? '' : a.content), seq: Number(ev.seq) || 0 });
      continue;
    }
    if (name === 'edit_file') {
      const rel = safeRel(a.path);
      if (!rel) { errors.push({ seq: Number(ev.seq) || 0, tool: name, path: String(a.path || ''), error: 'geçersiz yol' }); continue; }
      const oldS = String(a.old_string == null ? '' : a.old_string);
      const newS = String(a.new_string == null ? '' : a.new_string);
      if (!oldS) { errors.push({ seq: Number(ev.seq) || 0, tool: name, path: rel, error: 'old_string boş' }); continue; }
      ops.push({ kind: 'edit', tool: name, path: rel, oldString: oldS, newString: newS, replaceAll: a.replace_all === true, seq: Number(ev.seq) || 0 });
      continue;
    }
    const text = String(a.patch_text == null ? (a.text == null ? '' : a.text) : a.patch_text);
    if (!text.trim()) { errors.push({ seq: Number(ev.seq) || 0, tool: name, path: '', error: 'patch_text boş' }); continue; }
    const parsed = patcher.parsePatch(text);
    if (!parsed.ok) { errors.push({ seq: Number(ev.seq) || 0, tool: name, path: '', error: 'yama ayrıştırılamadı: ' + parsed.error }); continue; }
    ops.push({ kind: 'patch', tool: name, text, seq: Number(ev.seq) || 0, paths: patchPathsOf(parsed.ops) });
  }
  return { ops, errors, warnings, skippedFailed };
}

function patchPathsOf(parsedOps) {
  const out = [];
  for (const op of Array.isArray(parsedOps) ? parsedOps : []) {
    if (op && op.path) out.push(String(op.path).replace(/\\/g, '/'));
    if (op && op.movePath) out.push(String(op.movePath).replace(/\\/g, '/'));
  }
  out.sort();
  return out;
}

// editBody — edit_file yeniden oynatması. Araç semantiğiyle aynı çekirdek:
// boş/eşit metin reddedilir; replace_all yoksa old_string BENZERSİZ olmalı.
// CRLF/LF uyuşmazlığı için dosyanın satır sonu biçimine çevirme denenir.
function editBody(before, oldS, newS, replaceAll) {
  if (!oldS) return { ok: false, error: 'old_string boş' };
  if (oldS === newS) return { ok: false, error: 'old_string ile new_string aynı' };
  const count = before.split(oldS).length - 1;
  if (count > 0) {
    if (count > 1 && !replaceAll) {
      return { ok: false, error: `old_string ${count} kez geçiyor — benzersiz olmalı` };
    }
    return { ok: true, body: replaceAll ? before.split(oldS).join(newS) : before.replace(oldS, newS) };
  }
  // Satır sonu biçimi farkı: dosyadaki biçime çevirip yeniden dene.
  const crlf = before.indexOf('\r\n') >= 0;
  const toFileEol = (s) => String(s).replace(/\r\n?|\n/g, '\n').replace(/\n/g, crlf ? '\r\n' : '\n');
  const oldEol = toFileEol(oldS);
  const newEol = toFileEol(newS);
  const count2 = before.split(oldEol).length - 1;
  if (count2 > 0) {
    if (count2 > 1 && !replaceAll) {
      return { ok: false, error: `old_string ${count2} kez geçiyor — benzersiz olmalı` };
    }
    return { ok: true, body: replaceAll ? before.split(oldEol).join(newEol) : before.replace(oldEol, newEol) };
  }
  return { ok: false, error: 'eşleşme yok: old_string dosyada bulunamadı' };
}

// applyOps — işlemleri geçici kopyaya uygular. Yama ATOMİKTİR (ajan aracıyla
// aynı): bir bölüm tutmazsa o yama hiç yazılmaz. İlk hatada DURULUR: sonraki
// işlemler önceki değişikliğe dayanabilir, yarım zincir yanıltıcı olurdu.
function applyOps(D, root, ops, report) {
  const applied = [];
  for (const op of ops) {
    if (op.kind === 'write') {
      const r = writeFileInside(D, root, op.path, op.content);
      if (!r.ok) { report.changes.errors.push({ seq: op.seq, tool: op.tool, path: op.path, error: r.error }); return { ok: false, applied }; }
      applied.push(op.path);
      continue;
    }
    if (op.kind === 'delete') {
      const r = deleteInside(D, root, op.path, true);
      if (!r.ok) { report.changes.errors.push({ seq: op.seq, tool: op.tool, path: op.path, error: r.error }); return { ok: false, applied }; }
      applied.push(op.path);
      continue;
    }
    if (op.kind === 'edit') {
      const abs = resolveInside(D, root, op.path);
      if (!abs) { report.changes.errors.push({ seq: op.seq, tool: op.tool, path: op.path, error: 'yol çalışma alanı dışında' }); return { ok: false, applied }; }
      let before = '';
      try { before = D.fs.readFileSync(abs, 'utf8'); } catch {
        report.changes.errors.push({ seq: op.seq, tool: op.tool, path: op.path, error: 'dosya yok' });
        return { ok: false, applied };
      }
      const edit = editBody(before, op.oldString, op.newString, op.replaceAll);
      if (!edit.ok) { report.changes.errors.push({ seq: op.seq, tool: op.tool, path: op.path, error: edit.error }); return { ok: false, applied }; }
      const w = writeFileInside(D, root, op.path, edit.body);
      if (!w.ok) { report.changes.errors.push({ seq: op.seq, tool: op.tool, path: op.path, error: w.error }); return { ok: false, applied }; }
      applied.push(op.path);
      continue;
    }
    if (op.kind === 'patch') {
      const r = applyPatch(D, root, op.text);
      if (!r.ok) {
        report.changes.errors.push({ seq: op.seq, tool: op.tool, path: '', error: r.error });
        return { ok: false, applied };
      }
      for (const p of r.paths) applied.push(p);
      continue;
    }
  }
  return { ok: true, applied };
}

// applyPatch — `*** Begin Patch` metnini kopyaya uygular (providers/patch.js
// ayrıştırıcı + bağlam eşleştirici). Add/Delete/Update/Move semantiği ajan
// aracının aynısıdır; tüm bölümler ÖNCE doğrulanır, sonra yazılır.
function applyPatch(D, root, text) {
  const parsed = patcher.parsePatch(text);
  if (!parsed.ok) return { ok: false, error: 'yama ayrıştırılamadı: ' + parsed.error };
  const prepared = [];
  for (const op of parsed.ops) {
    const rel = safeRel(op.path);
    if (!rel) return { ok: false, error: 'yama yolu reddedildi: ' + op.path };
    const moveRel = op.movePath ? safeRel(op.movePath) : '';
    if (op.movePath && !moveRel) return { ok: false, error: 'taşıma yolu reddedildi: ' + op.movePath };
    const abs = resolveInside(D, root, rel);
    const moveAbs = moveRel ? resolveInside(D, root, moveRel) : '';
    const exists = isFile(D.fs, abs);
    if (op.type === 'add') {
      if (exists) return { ok: false, error: `Add File: ${rel} zaten var` };
      const lines = op.chunks[0] ? op.chunks[0].lines : [];
      prepared.push({ op, rel, abs, moveAbs, before: null, after: patcher.joinLines(lines) + (lines.length ? '\n' : '') });
      continue;
    }
    if (op.type === 'delete') {
      if (!exists) return { ok: false, error: `Delete File: ${rel} yok` };
      prepared.push({ op, rel, abs, moveAbs, before: null, after: null, deleteOnly: true });
      continue;
    }
    if (!exists) return { ok: false, error: `Update File: ${rel} yok` };
    let before = '';
    try { before = D.fs.readFileSync(abs, 'utf8'); } catch { return { ok: false, error: `Update File: ${rel} okunamadı` }; }
    const applied = patcher.applyChunks(before, op.chunks);
    if (!applied.ok) return { ok: false, error: `${rel}: ${applied.error}` };
    prepared.push({ op, rel, abs, moveAbs, before, after: patcher.joinLines(applied.lines) });
  }
  const paths = [];
  for (const p of prepared) {
    if (p.deleteOnly) {
      try { D.fs.unlinkSync(p.abs); } catch (e) { return { ok: false, error: 'silinemedi: ' + errText(e) }; }
      paths.push(p.rel);
      continue;
    }
    const w = writeFileInside(D, root, p.rel, p.after);
    if (!w.ok) return { ok: false, error: w.error };
    paths.push(p.rel);
    if (p.moveAbs) {
      try {
        D.fs.mkdirSync(D.path.dirname(p.moveAbs), { recursive: true });
        D.fs.renameSync(p.abs, p.moveAbs);
      } catch (e) {
        return { ok: false, error: 'taşınamadı: ' + errText(e) };
      }
      paths.push(safeRel(p.op.movePath));
    }
  }
  paths.sort();
  return { ok: true, paths };
}

// normalizeChanges — açık değişiklik kümesi: [{path, content|null}] ya da
// yol→içerik nesnesi. Yol güvenliği burada da geçerlidir.
function normalizeChanges(input) {
  const out = [];
  const errors = [];
  const push = (path, content) => {
    const rel = safeRel(path);
    if (!rel) { errors.push({ path: String(path || ''), error: 'geçersiz yol' }); return; }
    if (content != null && typeof content !== 'string') {
      errors.push({ path: rel, error: 'içerik metin değil' });
      return;
    }
    out.push({ path: rel, content: content == null ? null : content });
  };
  if (Array.isArray(input)) {
    for (const raw of input) {
      if (raw == null) continue;
      if (Array.isArray(raw) && raw.length >= 2) { push(raw[0], raw[1]); continue; }
      if (typeof raw === 'object') { push(raw.path != null ? raw.path : raw.file, raw.content); continue; }
      errors.push({ path: String(raw), error: 'değişiklik biçimi geçersiz' });
    }
  } else if (input && typeof input === 'object') {
    for (const k of Object.keys(input)) push(k, input[k]);
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { changes: out, errors };
}

function filesFromChanges(D, root, changes) {
  const entries = [];
  for (const c of changes) {
    if (c.content === null) { entries.push({ path: c.path, content: '' }); continue; }
    const abs = resolveInside(D, root, c.path);
    const got = abs ? readTextLimit(D.fs, abs, LIMITS.MAX_SCOPE_FILE_BYTES) : null;
    if (!got || got.missing) entries.push({ path: c.path, content: '\u0000eksik:' + c.path });
    else if (got.tooBig) entries.push({ path: c.path, content: '\u0000büyük:' + c.path });
    else entries.push({ path: c.path, content: got.content });
  }
  return entries;
}

// ── anlık görüntü ──────────────────────────────────────────────────────────

function normalizeSnapshot(raw) {
  const files = {};
  if (!raw || typeof raw !== 'object' || !raw.files || typeof raw.files !== 'object') {
    return { files, valid: false };
  }
  for (const [k, v] of Object.entries(raw.files)) {
    const rel = safeRel(k);
    if (!rel) continue;
    if (v === null) files[rel] = null;
    else if (typeof v === 'string') files[rel] = v;
  }
  return { files, valid: true };
}

function readSnapshotFile(D, file) {
  try {
    const j = JSON.parse(D.fs.readFileSync(file, 'utf8'));
    return normalizeSnapshot(j);
  } catch {
    return { files: {}, valid: false };
  }
}

// snapshotDirName — yerleşim TEK kaynaktan: providers/revert.js
// (`SNAPSHOT_DIRNAME`). Modül yüklenemezse belgelenmiş varsayılana düşülür.
function snapshotDirName() {
  try {
    const revert = require('./revert');
    return revert.SNAPSHOT_DIRNAME || builtinPath.join('.remona', 'snapshots');
  } catch {
    return builtinPath.join('.remona', 'snapshots');
  }
}

function snapshotCandidates(inp, D, run) {
  const out = [];
  if (inp.snapshotPath) out.push(String(inp.snapshotPath));
  if (inp.snapshot && typeof inp.snapshot === 'object') return out;
  const ws = String(inp.workspace || '');
  const chatId = String(inp.chatId || (run && run.chatId) || '');
  const runId = String(inp.snapshotRunId || inp.runId || (run && run.runId) || '');
  if (ws && chatId && runId) {
    const safeChat = chatId.replace(/[^\w.@-]+/g, '_').slice(0, 80) || '_';
    const safeRun = runId.replace(/[^\w.@-]+/g, '_').slice(0, 80) || '_';
    out.push(D.path.join(ws, snapshotDirName(), safeChat, safeRun + '.json'));
  }
  return out;
}

// ── ortam ──────────────────────────────────────────────────────────────────

function resolveEnvironment(D, inp, copyRoot, mismatches) {
  const req = inp.require && typeof inp.require === 'object' ? inp.require : {};
  const values = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
  };
  if (inp.environment && typeof inp.environment === 'object' && !Array.isArray(inp.environment)) {
    for (const [k, v] of Object.entries(inp.environment)) {
      if (k === 'tools') continue;
      values[k] = v;
    }
  }
  const reqFiles = Array.isArray(req.files) ? req.files.map(String).filter(Boolean).sort() : [];
  for (const raw of reqFiles) {
    const rel = safeRel(raw);
    const abs = rel ? resolveInside(D, copyRoot, rel) : '';
    if (!abs || !isFile(D.fs, abs)) {
      mismatches.push(mismatch('file_missing', 'gerekli dosya kopyada yok: ' + (rel || raw), { path: rel || String(raw) }));
    }
  }
  const reqTools = Array.isArray(req.tools) ? req.tools.map(String).filter(Boolean).sort() : [];
  const tools = {};
  for (const name of reqTools) {
    let found = '';
    try { found = String(D.which(name) || ''); } catch { found = ''; }
    tools[name] = found ? 'found' : 'missing';
    if (!found) mismatches.push(mismatch('tool_missing', 'gerekli araç PATH üzerinde yok: ' + name, { tool: name }));
    else {
      // Yol makineye özgüdür ve özete girmemeli: varlık + sürüm alanı yeter.
      tools[name] = 'found';
    }
  }
  values.tools = tools;
  const expected = (req.environment && typeof req.environment === 'object' && !Array.isArray(req.environment))
    ? req.environment
    : {};
  for (const key of Object.keys(expected).sort()) {
    const have = values[key];
    const want = expected[key];
    if (String(have) !== String(want)) {
      mismatches.push(mismatch('environment_mismatch', 'ortam değeri uyuşmuyor: ' + key, {
        key,
        expected: String(want),
        actual: String(have),
      }));
    }
  }
  return values;
}

function environmentDigest(values) {
  const r = evidence.hashEnvironment(values && typeof values === 'object' ? values : {});
  return r.ok ? r.hash : '';
}

// ── komut planı ve koşum ───────────────────────────────────────────────────

function planChecks(inp, meta) {
  const rawCommands = Array.isArray(inp.commands) ? inp.commands : [];
  // Geçersiz komut SESSİZCE atlanmaz: kullanıcı "koştu" sanmasın.
  const invalid = rawCommands.some((raw) => {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return false;
    return s.length > LIMITS.MAX_COMMAND_CHARS || /[\u0000-\u001f]/.test(s);
  });
  if (invalid) return { entries: [], error: 'bad_command' };
  const explicit = normalizeCommands(rawCommands);
  if (explicit.length) {
    if (explicit.length > LIMITS.MAX_COMMANDS) return { entries: [], error: 'too_many_commands' };
    const entries = explicit.map((command) => ({ command, criterionId: '', criterionVersion: 1, source: 'explicit', skipped: false, reason: '' }));
    // Deterministik çıktı: komut sırası da sıralıdır (aynı girdi aynı sıra).
    entries.sort((a, b) => (a.command < b.command ? -1 : a.command > b.command ? 1 : 0));
    return { entries, error: '' };
  }
  const set = meta && meta.criteria && typeof meta.criteria === 'object' ? meta.criteria : null;
  let list = [];
  if (Array.isArray(inp.criteria)) list = inp.criteria;
  else if (set && Array.isArray(set.criteria)) list = set.criteria;
  const entries = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || raw.required !== true) continue;
    const criterionId = String(raw.criterionId == null ? '' : raw.criterionId).trim();
    if (!criterionId) continue;
    const version = Number.isInteger(Number(raw.version)) && Number(raw.version) >= 1 ? Number(raw.version) : 1;
    const command = commandOfCriterion(raw);
    if (command) {
      entries.push({ command, criterionId, criterionVersion: version, source: 'criterion', skipped: false, reason: '' });
    } else {
      entries.push({ command: '', criterionId, criterionVersion: version, source: 'criterion', skipped: true, reason: 'not_a_command' });
    }
  }
  entries.sort((a, b) => (a.criterionId < b.criterionId ? -1 : a.criterionId > b.criterionId ? 1 : 0));
  if (entries.filter((e) => e.command).length > LIMITS.MAX_COMMANDS) return { entries: [], error: 'too_many_commands' };
  return { entries, error: '' };
}

function clipResult(text) {
  const s = String(text == null ? '' : text);
  return s.length > LIMITS.MAX_RESULT_FILE ? s.slice(0, LIMITS.MAX_RESULT_FILE) : s;
}

function normalizeCommandResult(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const exitCode = Number.isInteger(r.exitCode) ? r.exitCode
    : Number.isInteger(r.status) ? r.status : null;
  return {
    exitCode,
    stdout: clipResult(r.stdout),
    stderr: clipResult(r.stderr),
    timedOut: r.timedOut === true || r.timeout === true,
    error: String(r.error == null ? '' : r.error),
  };
}

function resultOk(r) {
  if (!r || r.skipped) return false;
  if (r.reason === 'spawn_error' || r.reason === 'timeout') return false;
  if (r.exitCode !== 0) return false;
  // Test komutu tanındıysa B02 kararı ZORUNLUDUR: sıfır test, atlanan test
  // ve ayrıştırılamayan çıktı çıkış kodu 0 olsa bile "geçti" sayılmaz.
  if (r.testResult && r.testResult.kind === 'test') return r.testResult.evidence === 'pass';
  return true;
}

function skippedResultOf(entry, reason) {
  return {
    criterionId: entry.criterionId || '',
    command: entry.command || '',
    source: entry.source || '',
    exitCode: null,
    timedOut: false,
    testResult: null,
    evidenceStatus: 'missing',
    evidenceId: '',
    skipped: true,
    reason: entry.command ? reason : (entry.reason || reason),
  };
}

// ── ana giriş ──────────────────────────────────────────────────────────────

function verifyClean(input, deps) {
  const inp = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const D = resolveDeps(deps);
  const fsMod = D.fs;
  const pathMod = D.path;
  const report = baseReport();
  const mismatches = [];
  report.changes.strict = inp.strict !== false;

  // 1) Çalışma alanı
  const workspace = String(inp.workspace == null ? '' : inp.workspace).trim();
  report.workspace.source = workspace;
  if (!workspace) {
    mismatches.push(mismatch('workspace_missing', 'çalışma alanı belirtilmedi'));
    report.environment.mismatches = sortMismatches(mismatches);
    report.reason = 'workspace_missing';
    return report;
  }
  if (!fsMod.existsSync(workspace)) {
    mismatches.push(mismatch('workspace_missing', 'çalışma alanı yok: ' + workspace));
    report.environment.mismatches = sortMismatches(mismatches);
    report.reason = 'workspace_missing';
    return report;
  }
  if (!isDir(fsMod, workspace)) {
    mismatches.push(mismatch('workspace_not_dir', 'çalışma alanı dizin değil: ' + workspace));
    report.environment.mismatches = sortMismatches(mismatches);
    report.reason = 'workspace_not_dir';
    return report;
  }

  // 2) Koşu defteri (isteğe bağlı) — SALT OKUR
  let run = null;
  let events = [];
  let meta = inp.meta && typeof inp.meta === 'object' ? inp.meta : {};
  if (inp.runId) {
    let hit = null;
    try { hit = D.readRun(workspace, String(inp.runId), String(inp.chatId || '')); } catch { hit = null; }
    if (!hit) {
      mismatches.push(mismatch('run_missing', 'koşu defterde bulunamadı: ' + inp.runId, { key: String(inp.runId) }));
      report.environment.mismatches = sortMismatches(mismatches);
      report.reason = 'run_missing';
      return report;
    }
    run = {
      runId: String((hit.run && hit.run.runId) || inp.runId),
      chatId: String((hit.run && hit.run.chatId) || inp.chatId || ''),
      file: String(hit.file || ''),
    };
    events = Array.isArray(hit.events) ? hit.events : [];
    if (hit.meta && typeof hit.meta === 'object') meta = hit.meta;
  }
  report.run = run;

  // 3) Değişiklik kümesi
  const opsResult = opsFromEvents(events);
  const declared = [];
  const declaredSeen = new Set();
  const addDeclared = (list) => {
    for (const raw of Array.isArray(list) ? list : []) {
      const rel = safeRel(raw);
      if (!rel || declaredSeen.has(rel)) continue;
      declaredSeen.add(rel);
      declared.push(rel);
    }
  };
  if (inp.meta && inp.meta.agent && Array.isArray(inp.meta.agent.files_changed)) addDeclared(inp.meta.agent.files_changed);
  addDeclared(inp.filesChanged);
  if (meta && meta.agent && Array.isArray(meta.agent.files_changed)) addDeclared(meta.agent.files_changed);
  if (run && events.length) {
    // Koşunun `done` yükü files_changed taşır (ajan.js collectRunDiff).
    let done = null;
    for (const ev of events) {
      if (ev && ev.type === 'done') done = ev.payload || null;
    }
    if (done && Array.isArray(done.files_changed)) addDeclared(done.files_changed);
  }
  declared.sort();

  const explicitChanges = normalizeChanges(inp.changes != null ? inp.changes : inp.files);
  const explicitOps = [];
  if (inp.patch != null) {
    const text = String(inp.patch);
    if (text.trim()) {
      const parsed = patcher.parsePatch(text);
      if (!parsed.ok) {
        report.changes.errors.push({ tool: 'patch', path: '', error: 'yama ayrıştırılamadı: ' + parsed.error });
      } else {
        explicitOps.push({ kind: 'patch', tool: 'patch', text, seq: 0, paths: patchPathsOf(parsed.ops) });
      }
    }
  }
  const changes = explicitChanges.changes;
  const changeOps = changes.map((c) => ({
    kind: c.content === null ? 'delete' : 'write',
    tool: 'change',
    path: c.path,
    content: c.content,
    seq: 0,
  }));
  // Sıra: açık değişiklik kümesi → açık yama → defterdeki koşu işlemleri.
  const allOps = changeOps.concat(explicitOps, opsResult.ops);
  for (const e of errorsOf(explicitChanges.errors)) report.changes.errors.push(e);
  for (const e of opsResult.errors) report.changes.errors.push(e);
  for (const w of opsResult.warnings) report.changes.warnings.push(w);
  if (opsResult.skippedFailed) report.changes.warnings.push('hatalı araç çağrıları atlandı: ' + opsResult.skippedFailed);
  // Rapor için kısa işlem listesi (içerik taşınmaz: kanıt özeti yeter).
  report.changes.ops = allOps.map((op) => ({
    seq: Number(op.seq) || 0,
    tool: String(op.tool || ''),
    kind: String(op.kind || ''),
    path: op.kind === 'patch' ? (op.paths || []).join(',') : String(op.path || ''),
  }));

  // 4) Anlık görüntü (koşu öncesi içerik)
  let snapshot = { files: {}, valid: false };
  let snapshotPath = '';
  if (inp.snapshot && typeof inp.snapshot === 'object') {
    snapshot = normalizeSnapshot(inp.snapshot);
  } else {
    for (const cand of snapshotCandidates(inp, D, run)) {
      if (!cand) continue;
      if (!fsMod.existsSync(cand)) continue;
      snapshotPath = cand;
      snapshot = readSnapshotFile(D, cand);
      if (snapshot.valid) break;
    }
  }
  report.changes.snapshot = snapshotPath || (snapshot.valid ? 'inline' : 'missing');

  // 5) Komut planı (kanıt kapsamı için önce karar verilir)
  const plan = planChecks(inp, meta);

  // 6) Geçici kopya
  let copyRoot = '';
  let tempRoot = '';
  let copyOk = false;
  let applyOk = false;
  let early = '';
  try {
    tempRoot = String(inp.tmpdir || D.tmpdir() || builtinOs.tmpdir());
    fsMod.mkdirSync(tempRoot, { recursive: true });
    copyRoot = fsMod.mkdtempSync(pathMod.join(tempRoot, 'remona-verify-clean-'));
    report.workspace.copy = copyRoot;
    copyTree(D, workspace, copyRoot, report);
    copyOk = true;
  } catch (e) {
    mismatches.push(mismatch('copy_failed', 'temiz kopya oluşturulamadı: ' + errText(e)));
    early = 'copy_failed';
  }

  if (copyOk) {
    // 6a) Koşu öncesi anlık görüntüyü geri koy: yalnız koşunun dokunduğu
    // dosyalar. Kullanıcının sonradan yaptığı kirli düzenleme böylece kopyaya
    // taşınmaz; ardından yarış (ops) yeniden uygulanır.
    for (const rel of Object.keys(snapshot.files).sort()) {
      const before = snapshot.files[rel];
      if (before === null) {
        const del = deleteInside(D, copyRoot, rel, true);
        if (!del.ok) report.changes.warnings.push('anlık görüntü sıfırlanamadı: ' + rel + ' — ' + del.error);
        continue;
      }
      const w = writeFileInside(D, copyRoot, rel, before);
      if (!w.ok) report.changes.warnings.push('anlık görüntü sıfırlanamadı: ' + rel + ' — ' + w.error);
    }

    // 6b) Yalnız koşunun/açık kümenin değişikliği. İşlem/argüman hatası varsa
    // yarım yamayla doğrulama YAPILMAZ (fail-closed).
    const applyRes = applyOps(D, copyRoot, allOps, report);
    applyOk = applyRes.ok && report.changes.errors.length === 0;
    if (!applyOk) early = 'apply_failed';
    const appliedSeen = new Set();
    const applied = [];
    for (const p of applyRes.applied) {
      const rel = safeRel(p);
      if (rel && !appliedSeen.has(rel)) { appliedSeen.add(rel); applied.push(rel); }
    }
    report.changes.applied = applied.sort();

    // 6d) Kapsanan yollar: değişiklik kümesi + anlık görüntü + yama hedefleri
    const covered = new Set(Object.keys(snapshot.files));
    for (const p of report.changes.applied) covered.add(p);
    for (const d of declared) {
      if (!covered.has(d)) report.changes.unreconstructed.push(d);
    }
    report.changes.unreconstructed.sort();
    report.changes.files = Array.from(new Set(declared.concat(report.changes.applied))).sort();
    if (report.changes.files.length > LIMITS.MAX_CHANGES) {
      report.changes.warnings.push('değişiklik listesi kırpıldı (' + report.changes.files.length + ')');
      report.changes.files = report.changes.files.slice(0, LIMITS.MAX_CHANGES);
    }

    // 7) Ortam (dosya/araç/sürüm) — komutlardan ÖNCE
    const envValues = resolveEnvironment(D, inp, copyRoot, mismatches);
    report.environment.values = envValues;
    const blocked = early === 'apply_failed'
      || (report.changes.strict && report.changes.unreconstructed.length > 0);
    const envOk = mismatches.length === 0;

    // 8) İzinli kontroller — yalnız plan listesi; başka komut ÇALIŞMAZ.
    const plannedAll = plan.entries;
    const plannedRun = plannedAll.filter((p) => p.command);
    if (early || !envOk || blocked) {
      report.results = plannedAll.map((p) => skippedResultOf(
        p,
        early === 'apply_failed' ? 'apply_failed' : (blocked ? 'unreconstructed_changes' : 'environment_mismatch'),
      ));
    } else if (!plannedRun.length) {
      report.results = plannedAll.map((p) => skippedResultOf(p, p.reason || 'no_commands'));
    } else {
      const timeoutMs = Math.min(
        LIMITS.MAX_TIMEOUT_MS,
        Math.max(1000, Number(inp.timeoutMs) || LIMITS.DEFAULT_TIMEOUT_MS),
      );
      const commandEnv = sanitizedEnv();
      for (const p of plannedAll) {
        if (!p.command) {
          // Test kimliği komut değildir: uydurma komut çalıştırılmaz.
          report.results.push(skippedResultOf(p, 'not_a_command'));
          continue;
        }
        let raw = null;
        try { raw = D.runCommand(p.command, { cwd: copyRoot, timeoutMs, env: commandEnv }); } catch (e) {
          raw = { exitCode: null, stdout: '', stderr: '', timedOut: false, error: errText(e) };
        }
        const res = normalizeCommandResult(raw);
        const testResult = testResultLib.classify({
          command: p.command,
          exitCode: res.exitCode,
          stdout: res.stdout,
          stderr: res.stderr,
          timedOut: res.timedOut,
        });
        // Alt süreç aracı bulamadıysa AÇIK ortam hatası: sessiz "komut düştü"
        // ile geçiştirilmez. ENOENT / 127 / "command not found" aynı sınıftır.
        const err = String(res.error || '');
        const notFound = /^ENOENT$/i.test(err)
          || res.exitCode === 127
          || /is not recognized as an internal|command not found|no such file or directory/i.test(res.stderr || '');
        if (notFound) {
          const tool = firstToken(p.command) || p.command;
          mismatches.push(mismatch('tool_missing', 'komutun aracı bulunamadı: ' + tool, { tool }));
          report.environment.values.tools = Object.assign({}, report.environment.values.tools, { [tool]: 'missing' });
        }
        report.results.push({
          criterionId: p.criterionId || '',
          command: p.command,
          source: p.source || '',
          exitCode: res.exitCode,
          timedOut: res.timedOut,
          testResult,
          evidenceStatus: 'missing',
          evidenceId: '',
          skipped: false,
          reason: res.timedOut ? 'timeout' : (res.error ? 'spawn_error' : ''),
        });
      }
    }

    // 9) Kapsam özetleri + kanıt kayıtları
    report.environment.values = report.environment.values && typeof report.environment.values === 'object'
      ? report.environment.values : {};
    report.environment.digest = environmentDigest(report.environment.values);

    // Kaynak kapsamı: kopyadaki NİHAİ içerikler. Dosya yoksa/silindiyse
    // `\u0000eksik:` işareti girer (boş içerikle karışmaz).
    const realSource = filesFromChanges(D, copyRoot, report.changes.files.map((p) => ({ path: p })));
    const srcHash = evidence.hashSource(realSource);
    const patchText = serializeOps(allOps);
    const patchHash = evidence.hashPatch(patchText);
    const testPaths = [];
    if (meta && meta.criteriaScope && Array.isArray(meta.criteriaScope.testPaths)) {
      for (const raw of meta.criteriaScope.testPaths) {
        const rel = safeRel(raw);
        if (rel && testPaths.indexOf(rel) < 0) testPaths.push(rel);
      }
    }
    testPaths.sort();
    const testEntries = [];
    for (const rel of testPaths) {
      const abs = resolveInside(D, copyRoot, rel);
      const got = abs ? readTextLimit(fsMod, abs, LIMITS.MAX_SCOPE_FILE_BYTES) : null;
      if (!got || got.missing) testEntries.push({ path: rel, content: '\u0000eksik:' + rel });
      else if (got.tooBig) testEntries.push({ path: rel, content: '\u0000büyük:' + rel });
      else testEntries.push({ path: rel, content: got.content });
    }
    const tstHash = evidence.hashTest(testEntries);
    const current = {
      sourceHash: srcHash.ok ? srcHash.hash : '',
      patchHash: patchHash.ok ? patchHash.hash : '',
      environmentHash: report.environment.digest,
      testHash: tstHash.ok ? tstHash.hash : '',
    };
    const records = [];
    for (const r of report.results) {
      if (r.skipped || r.exitCode === null) continue;
      const criterionId = r.criterionId || ('cmd-' + evidence.hash64(r.command).slice(0, 24));
      const version = r.criterionId
        ? (plan.entries.find((p) => p.criterionId === r.criterionId && p.command) || {}).criterionVersion
        : 0;
      // Kanıt sürümü ZORUNLU ≥ 1: koşu ölçütüne bağlıysa maddenin sürümü,
      // açık komutsa 1. `0`/boş, `evidence.validate` tarafından reddedilir
      // (kayıt yeniden doğrulanabilir olmalı — kendi ürettiğimiz kayıt dahil).
      const mapped = evidence.fromTestResult(r.testResult, {
        criterionId,
        criterionVersion: version || 1,
        sourceHash: current.sourceHash,
        patchHash: current.patchHash,
        environmentHash: current.environmentHash,
        testHash: current.testHash,
        result: r.exitCode === 0 ? 'passed' : 'failed',
        ...(inp.recordedAt !== undefined ? { recordedAt: inp.recordedAt } : {}),
      });
      if (!mapped.ok) { r.reason = r.reason || ('evidence_invalid:' + mapped.error); continue; }
      const rec = mapped.record;
      const cmp = evidence.compare(rec, current);
      r.evidenceId = rec.evidenceId;
      r.evidenceStatus = cmp.ok ? cmp.status : 'missing';
      if (!cmp.ok) r.reason = r.reason || ('evidence_compare:' + cmp.error);
      records.push(rec);
    }
    records.sort((a, b) => (a.criterionId < b.criterionId ? -1 : a.criterionId > b.criterionId ? 1 : 0));
    report.evidence = records;
  } else {
    // Kopya yok: plan varsa her kontrol açıkça atlanır.
    report.results = plan.entries.map((p) => skippedResultOf(p, 'copy_failed'));
    report.environment.digest = environmentDigest(report.environment.values || {});
  }

  // 10) Karar — ortam uyumsuzluğu ve atlanan kontrol ASLA yeşil değildir.
  report.environment.mismatches = sortMismatches(mismatches);
  const plannedRunCount = plan.entries.filter((p) => p.command).length;
  const skippedCriteria = plan.entries.some((p) => p.skipped && p.reason === 'not_a_command');
  const allOk = report.results.length > 0
    && report.results.filter((r) => r.command).every(resultOk)
    && !report.results.some((r) => r.skipped);
  if (!copyOk) report.reason = early || 'copy_failed';
  else if (!applyOk) report.reason = 'apply_failed';
  else if (report.changes.strict && report.changes.unreconstructed.length) report.reason = 'unreconstructed_changes';
  else if (report.environment.mismatches.length) report.reason = 'environment_mismatch';
  else if (!plannedRunCount) report.reason = plan.error || 'no_commands';
  else if (skippedCriteria) report.reason = 'incomplete';
  else if (!allOk) report.reason = 'check_failed';
  else report.reason = 'ok';
  report.ok = report.reason === 'ok';

  // 11) Geçici kopya temizliği (--keep hariç)
  report.workspace.kept = inp.keep === true;
  if (copyRoot && !report.workspace.kept) {
    try {
      fsMod.rmSync(copyRoot, { recursive: true, force: true });
      report.workspace.cleaned = true;
    } catch {
      report.workspace.cleaned = false;
      report.changes.warnings.push('geçici kopya silinemedi: ' + copyRoot);
    }
  }
  return report;
}

// errorsOf — açık değişiklik normalizasyonu hatalarını ortak biçime çevirir.
function errorsOf(list) {
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    out.push({ tool: 'change', path: String((e && e.path) || ''), error: String((e && e.error) || 'geçersiz değişiklik') });
  }
  return out;
}

// serializeOps — yama kapsamının KARARLI metni. Sıra işlem sırasıdır (yama
// sıra duyarlıdır); aynı operasyon dizisi aynı özeti verir.
function serializeOps(ops) {
  const body = (Array.isArray(ops) ? ops : []).map((op, i) => {
    if (op.kind === 'patch') return ['patch', i, String(op.text || '')].join('\u0001');
    if (op.kind === 'edit') return ['edit', i, op.path, op.oldString, op.newString, op.replaceAll ? '1' : '0'].join('\u0001');
    if (op.kind === 'delete') return ['delete', i, op.path].join('\u0001');
    return ['write', i, op.path, String(op.content == null ? '' : op.content)].join('\u0001');
  }).join('\u0002');
  return body;
}

module.exports = {
  LIMITS,
  RUNNERS,
  safeRel,
  firstToken,
  commandOfCriterion,
  normalizeCommands,
  normalizeChanges,
  normalizeSnapshot,
  opsFromEvents,
  applyOps,
  applyPatch,
  editBody,
  planChecks,
  verifyClean,
  // Masaüstü IPC kancası: aynı giriş/çıkış sözleşmesi (docs/TEMIZ-KOPYA.md §6).
};
