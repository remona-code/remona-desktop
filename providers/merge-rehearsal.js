// reMona — BİRLEŞTİRME PROVASI (D04, ANA SÜREÇ, MODEL/AĞ ÇAĞRISI YOK).
//
// Amaç (REMONA-PLAN.md §11 D04): "İki ayrı geçen yamanın birleşik testi
// bozulunca birleştirme durur ve sorunlu çift gösterilir." Plan §05 "Paralel
// yürütme": "Son yama hedef dalın güncel kopyasında birlikte sınanır."
//
// AKIŞ
//   1. İKİ DEĞİŞİKLİK KÜMESİ — her taraf açık `patch` (*** Begin Patch…),
//      açık `changes` (yol→içerik, null=sil), defter olayları (`events` ya da
//      `runId` + `chatId`) ve/veya koşu öncesi `snapshot` ile tanımlanır.
//      Plan düğümü (`node`) yalnız yazma alanını bildirir; gerçek değişiklik
//      yoksa provada "boş taraf" olarak görünür.
//   2. YAPISAL ÇAKIŞMA ÖNCE — D02 `write-conflicts` sınıfları (same_file,
//      moved_file, shared_schema, generated) iki tanım üzerinde çalıştırılır.
//      Çakışma varsa HİÇ KOPYA OLUŞTURULMAZ, komut koşmaz; birleştirme DURUR
//      ve `{ok:false, reason:'merge_conflict', pair, files, classes}` döner.
//   3. KOPYA + SIRA — taban çalışma alanı geçici dizine düz dosya kopyasıyla
//      alınır (`git` YOK, `.git` kopyalanmaz, sembolik bağ atlanır). A→B
//      sabit sırayla uygulanır; `probeOrder` açıksa B→A da ayrı kopyada
//      denenir, sonuç özetleri karşılaştırılır (`orderSensitive`).
//   4. HER TARAF TEK BAŞINA — A ve B ayrı taban kopyalarına uygulanır ve
//      İZİNLİ komutlar C07 `verify-clean` ile koşar (enjekte edilebilir
//      çalıştırıcı; ağ/model yok).
//   5. BİRLEŞİK — A→B kopyasındaki aynı komutlar C07 ile koşar. İki taraf tek
//      başına geçiyor ama birleşik koşu düşüyorsa `{ok:false,
//      reason:'combined_test_failed', pair, failures:[…]}` döner ve
//      birleştirme DURUR; yarım/yeşil bir birleşik çalışma alanı ÜRETİLMEZ.
//   6. TÜMÜ GEÇERSE — `{ok:true, mergedWorkspace, results}`. Geçici kopyalar
//      `keep` verilmedikçe silinir; özgün çalışma alanına YAZILMAZ.
//
// SINIRLAR (dürüstçe)
//   · `git` komutu çalıştırılmaz; hedef dal = çağıranın verdiği taban kopya.
//   · Yapısal çakışma D02'nin muhafazakâr sınıflarıdır: şüphede çakışma der.
//   · Uygulama hatası (bağlam uyuşmazlığı) ayrı `apply_failed` nedenidir;
//     metinsel çakışma sanılmaz, dosya ve hata mesajı açıkça raporlanır.
//   · Sıra duyarlılığı yalnız uygulanan dosyaların içerik özetleriyle
//     ölçülür; komutların sıraya göre farklı davranması ayrıca test edilmez.
//   · Komutlar C07'nin ortam kapısına ve B02 test sınıflandırmasına tabidir;
//     işletim sistemi düzeyinde ağ yalıtımı YOKTUR (sandbox ayrı iştir).
//
// SÖZLEŞME
//   rehearse(input, deps) → rapor
//     input: {workspace, a, b} | {workspace, sides:{a, b}} |
//            {workspace, pair:[a, b]}
//     taraf : {id?, patch?/patches?, changes?/files?, ops?, events?, runId?,
//              chatId?, snapshot?/snapshotPath?, node?}
//     giriş : {commands:[…], require?, timeoutMs?, tmpdir?, keep?,
//              probeOrder?, order?}
//     deps  : {fs?, path?, os?, verifyClean?, verifyDeps?, runCommand?,
//              readRun?, tmpdir?}
//   summary(report)     → deterministik okuma özeti (geçici yol taşımaz)
//   fingerprint(report) → summary'nin FNV-1a özeti
//   opsOfSide(side)     → yalnız değişiklik kümesini normalize eder (test/CLI)
//
//   Rapor alanları: ok, reason, stopped, pair, files, classes, order,
//   orders[{order, ok, files, digest, error}], orderSensitive, sides,
//   controls, merged, results, failures, controlFailures, error, workspace,
//   mergedWorkspace, limits.
'use strict';

const builtinFs = require('fs');
const builtinPath = require('path');
const builtinOs = require('os');

const W = require('./write-conflicts');
const VC = require('./verify-clean');

const LIMITS = Object.freeze({
  MAX_COPY_FILES: 200000,
  MAX_COPY_BYTES: 1024 * 1024 * 1024,
  MAX_COMMANDS: 50,
  DEFAULT_TIMEOUT_MS: 120000,
});

const REASONS = Object.freeze({
  OK: 'ok',
  MERGE_CONFLICT: 'merge_conflict',
  APPLY_FAILED: 'apply_failed',
  COMBINED_TEST_FAILED: 'combined_test_failed',
  CONTROL_FAILED: 'control_failed',
  WORKSPACE_MISSING: 'workspace_missing',
  WORKSPACE_NOT_DIR: 'workspace_not_dir',
  PAIR_INVALID: 'pair_invalid',
  SIDE_INVALID: 'side_invalid',
  RUN_MISSING: 'run_missing',
  NO_COMMANDS: 'no_commands',
  NO_CHANGES: 'no_changes',
  COPY_FAILED: 'copy_failed',
});

// ── küçük yardımcılar ──────────────────────────────────────────────────────

function errText(e) {
  return String((e && (e.message || e.error)) || e || '');
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function uniqueSorted(list) {
  const out = [];
  const seen = new Set();
  for (const value of list) {
    if (value == null) continue;
    const s = String(value);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out.sort(compareText);
}

function dedupePathList(list) {
  // Windows'ta büyük/küçük harf aynı dosyadır: rapor listesi de tekilleşir.
  const seen = new Set();
  const out = [];
  for (const value of uniqueSorted(list)) {
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function clipText(text, max) {
  const s = String(text == null ? '' : text);
  return s.length > max ? s.slice(0, max) : s;
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function allPaths(desc) {
  const out = new Set();
  for (const p of desc && Array.isArray(desc.paths) ? desc.paths : []) out.add(p);
  for (const p of desc && Array.isArray(desc.deletes) ? desc.deletes : []) out.add(p);
  for (const move of desc && Array.isArray(desc.moves) ? desc.moves : []) {
    if (move.from) out.add(move.from);
    if (move.to) out.add(move.to);
  }
  return [...out].sort(compareText);
}

// ── bağımlılıklar ──────────────────────────────────────────────────────────

function defaultReadRun(workspace, runId, chatId) {
  let runEvents = null;
  try { runEvents = require('./run-events'); } catch { return null; }
  const hit = runEvents.findRun(String(workspace || ''), String(runId || ''), String(chatId || ''));
  if (!hit) return null;
  const replay = runEvents.replay({ file: hit.file });
  return { file: hit.file, events: replay.events };
}

function resolveDeps(deps) {
  const d = deps && typeof deps === 'object' ? deps : {};
  const verifyDeps = d.verifyDeps && typeof d.verifyDeps === 'object'
    ? d.verifyDeps
    : (typeof d.runCommand === 'function' ? { runCommand: d.runCommand } : undefined);
  return {
    fs: d.fs || builtinFs,
    path: d.path || builtinPath,
    os: d.os || builtinOs,
    verifyClean: typeof d.verifyClean === 'function' ? d.verifyClean : VC.verifyClean,
    verifyDeps,
    readRun: typeof d.readRun === 'function' ? d.readRun : defaultReadRun,
    tmpdir: typeof d.tmpdir === 'function' ? d.tmpdir : () => d.tmpdirRoot || builtinOs.tmpdir(),
  };
}

// ── sonuç iskeleti ─────────────────────────────────────────────────────────

function baseReport() {
  return {
    ok: false,
    reason: '',
    stopped: true,
    pair: [],
    files: [],
    classes: [],
    order: [],
    orders: [],
    orderSensitive: null,
    sides: {},
    controls: { a: null, b: null },
    merged: null,
    results: [],
    failures: [],
    controlFailures: [],
    error: null,
    workspace: {
      source: '',
      root: '',
      copy: '',
      kept: false,
      cleaned: true,
      files: 0,
      bytes: 0,
    },
    mergedWorkspace: '',
    limits: LIMITS,
  };
}

// ── yol / kopya ────────────────────────────────────────────────────────────

function resolveInside(D, root, rel) {
  const safe = VC.safeRel(rel);
  if (!safe) return '';
  const base = D.path.resolve(String(root || ''));
  const abs = D.path.resolve(base, safe);
  if (abs !== base && !abs.startsWith(base + D.path.sep)) return '';
  return abs;
}

// copyTree — düz dosya kopyası. `.git` ve sembolik bağlar KOPYALANMAZ (kök
// dışına yazma riski; doğrulama git internals'a ihtiyaç duymaz).
function copyTree(D, srcRoot, dstRoot, stats) {
  const fsMod = D.fs;
  const pathMod = D.path;
  const walk = (rel) => {
    const srcDir = rel ? pathMod.join(srcRoot, rel) : srcRoot;
    let entries = [];
    try {
      entries = fsMod.readdirSync(srcDir, { withFileTypes: true });
    } catch (e) {
      throw new Error('dizin okunamadı: ' + (rel || '.') + ' — ' + errText(e));
    }
    entries.sort((a, b) => compareText(String(a.name), String(b.name)));
    for (const ent of entries) {
      const name = String(ent.name);
      const r = rel ? rel + '/' + name : name;
      const srcAbs = pathMod.join(srcRoot, r);
      if (name === '.git') continue;
      let st = null;
      try { st = fsMod.lstatSync(srcAbs); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        fsMod.mkdirSync(pathMod.join(dstRoot, r), { recursive: true });
        walk(r);
        continue;
      }
      if (!st.isFile()) continue;
      stats.files += 1;
      stats.bytes += Number(st.size) || 0;
      if (stats.files > LIMITS.MAX_COPY_FILES || stats.bytes > LIMITS.MAX_COPY_BYTES) {
        throw new Error('kopya tavanı aşıldı (' + stats.files + ' dosya, ' + stats.bytes + ' bayt)');
      }
      fsMod.mkdirSync(pathMod.dirname(pathMod.join(dstRoot, r)), { recursive: true });
      const dstAbs = pathMod.join(dstRoot, r);
      fsMod.copyFileSync(srcAbs, dstAbs);
      try { fsMod.chmodSync(dstAbs, st.mode & 0o777); } catch { /* yoksay */ }
    }
  };
  walk('');
  return stats;
}

function removeTree(D, root) {
  if (!root) return;
  try { D.fs.rmSync(root, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── değişiklik kümesi ──────────────────────────────────────────────────────

function hashOfBase(D, baseRoot, rel) {
  const abs = resolveInside(D, baseRoot, rel);
  if (!abs) return '';
  try {
    const st = D.fs.statSync(abs);
    if (!st.isFile()) return '';
    return W.hashText(D.fs.readFileSync(abs, 'utf8'));
  } catch {
    return '';
  }
}

function pushPatchText(list, value) {
  if (typeof value === 'string') {
    if (value.trim()) list.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) pushPatchText(list, item);
    return;
  }
  if (isObject(value)) {
    const text = value.patch_text != null ? value.patch_text
      : (value.text != null ? value.text : value.patch);
    if (typeof text === 'string' && text.trim()) list.push(text);
  }
}

function patchTextsOf(source, target) {
  if (!isObject(source)) return target;
  for (const key of ['patch_text', 'patchText', 'patch', 'patches']) {
    if (source[key] != null) pushPatchText(target, source[key]);
  }
  return target;
}

function changesInputOf(side) {
  if (side.changes != null) return side.changes;
  if (side.files != null && !isObject(side.node)) return side.files;
  if (isObject(side.node)) {
    if (side.node.changes != null) return side.node.changes;
    if (side.node.files != null && !Array.isArray(side.node.files)) return side.node.files;
  }
  return null;
}

function changeRecordOf(kind, path, content, hashOf) {
  const rel = VC.safeRel(path);
  if (!rel) return null;
  const k = String(kind || 'write').toLowerCase();
  if (k === 'delete' || k === 'remove') return { kind: 'delete', path: rel, contentHash: hashOf(rel) };
  if (k === 'edit' || k === 'update') return { kind: 'edit', path: rel };
  return { kind: 'write', path: rel, contentHash: W.hashText(String(content == null ? '' : content)) };
}

function opsToChanges(ops, targetChanges, targetPatches, hashOf) {
  for (const op of Array.isArray(ops) ? ops : []) {
    if (!op || typeof op !== 'object') continue;
    if (op.kind === 'patch') {
      if (typeof op.text === 'string' && op.text.trim()) targetPatches.push(op.text);
      continue;
    }
    const rec = changeRecordOf(op.kind, op.path, op.content, hashOf);
    if (rec) targetChanges.push(rec);
  }
}

function normalizeDirectOps(list) {
  const ops = [];
  const errors = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!isObject(raw)) {
      errors.push({ seq: i, path: '', error: 'işlem nesne değil' });
      continue;
    }
    const kind = String(raw.kind || raw.type || '').trim().toLowerCase();
    if (kind === 'patch') {
      const text = String(raw.text == null ? (raw.patch_text == null ? '' : raw.patch_text) : raw.text);
      if (!text.trim()) { errors.push({ seq: i, path: '', error: 'yama metni boş' }); continue; }
      ops.push({ kind: 'patch', tool: 'direct', text, seq: i, paths: [] });
      continue;
    }
    if (kind === 'write' || kind === 'add' || kind === 'create') {
      const rel = VC.safeRel(raw.path);
      if (!rel) { errors.push({ seq: i, path: String(raw.path || ''), error: 'geçersiz yol' }); continue; }
      ops.push({ kind: 'write', tool: 'direct', path: rel, content: String(raw.content == null ? '' : raw.content), seq: i });
      continue;
    }
    if (kind === 'delete' || kind === 'remove') {
      const rel = VC.safeRel(raw.path);
      if (!rel) { errors.push({ seq: i, path: String(raw.path || ''), error: 'geçersiz yol' }); continue; }
      ops.push({ kind: 'delete', tool: 'direct', path: rel, seq: i });
      continue;
    }
    if (kind === 'edit' || kind === 'update') {
      const rel = VC.safeRel(raw.path);
      const oldS = String(raw.oldString != null ? raw.oldString : (raw.old_string == null ? '' : raw.old_string));
      const newS = String(raw.newString != null ? raw.newString : (raw.new_string == null ? '' : raw.new_string));
      if (!rel) { errors.push({ seq: i, path: String(raw.path || ''), error: 'geçersiz yol' }); continue; }
      ops.push({ kind: 'edit', tool: 'direct', path: rel, oldString: oldS, newString: newS, replaceAll: raw.replaceAll === true || raw.replace_all === true, seq: i });
      continue;
    }
    errors.push({ seq: i, path: String(raw.path || ''), error: 'bilinmeyen işlem türü: ' + kind });
  }
  return { ops, errors };
}

// snapshotFilesFor — koşu öncesi içerikler. Sıra C07 ile aynıdır: önce
// snapshot geri konur, sonra açık değişiklik/yama/defter işlemleri uygulanır.
function snapshotFilesFor(D, side, baseRoot) {
  if (isObject(side.snapshot)) {
    const normalized = VC.normalizeSnapshot(side.snapshot);
    if (!normalized.valid) return { files: {}, error: 'snapshot biçimi geçersiz' };
    return { files: normalized.files };
  }
  let file = typeof side.snapshotPath === 'string' ? side.snapshotPath : '';
  if (!file && side.runId && side.chatId) {
    let dirname = builtinPath.join('.remona', 'snapshots');
    try {
      const revert = require('./revert');
      if (revert.SNAPSHOT_DIRNAME) dirname = revert.SNAPSHOT_DIRNAME;
    } catch { /* varsayılan */ }
    const safeChat = String(side.chatId).replace(/[^\w.@-]+/g, '_').slice(0, 80) || '_';
    const safeRun = String(side.runId).replace(/[^\w.@-]+/g, '_').slice(0, 80) || '_';
    file = D.path.join(baseRoot, dirname, safeChat, safeRun + '.json');
  }
  if (!file) return { files: {} };
  const abs = resolveInside(D, baseRoot, file) || file;
  try {
    if (!D.fs.existsSync(abs)) return { files: {} };
    const normalized = VC.normalizeSnapshot(JSON.parse(D.fs.readFileSync(abs, 'utf8')));
    return { files: normalized.files, file: abs };
  } catch (e) {
    return { files: {}, error: 'snapshot okunamadı: ' + errText(e) };
  }
}

function eventsForSide(D, side, baseRoot) {
  if (Array.isArray(side.events)) return { events: side.events };
  if (!side.runId) return { events: [] };
  let hit = null;
  try { hit = D.readRun(baseRoot, String(side.runId), String(side.chatId || '')); } catch { hit = null; }
  if (!hit || !Array.isArray(hit.events)) return { error: 'koşu defterde bulunamadı: ' + side.runId };
  return { events: hit.events };
}

function makeChangeOps(changes, hashOf) {
  const ops = [];
  const records = [];
  for (const change of changes) {
    if (change.content === null) {
      ops.push({ kind: 'delete', tool: 'change', path: change.path, seq: 0 });
      records.push({ kind: 'delete', path: change.path, contentHash: hashOf(change.path) });
      continue;
    }
    ops.push({ kind: 'write', tool: 'change', path: change.path, content: change.content, seq: 0 });
    records.push({ kind: 'write', path: change.path, contentHash: W.hashText(change.content) });
  }
  return { ops, records };
}

// prepareSide — tarafı SALT OKUYARAK çözer: uygulama işlemleri, D02 tanımı ve
// görünen dosya listesi. Hiçbir çalışma alanına yazmaz.
function prepareSide(D, side, baseRoot, fallbackId) {
  const errors = [];
  const ops = [];
  const changes = [];
  const patches = [];
  const id = String(side && side.id != null && side.id !== '' ? side.id : fallbackId);

  const snap = snapshotFilesFor(D, side, baseRoot);
  if (snap.error) errors.push({ path: '', error: snap.error });
  for (const rel of Object.keys(snap.files || {}).sort(compareText)) {
    const before = snap.files[rel];
    if (before === null) {
      ops.push({ kind: 'delete', tool: 'snapshot', path: rel, seq: 0 });
      changes.push({ kind: 'delete', path: rel, contentHash: hashOfBase(D, baseRoot, rel) });
      continue;
    }
    ops.push({ kind: 'write', tool: 'snapshot', path: rel, content: before, seq: 0 });
    changes.push({ kind: 'write', path: rel, contentHash: W.hashText(before) });
  }

  const rawChanges = changesInputOf(side);
  if (rawChanges != null) {
    const normalized = VC.normalizeChanges(rawChanges);
    for (const e of normalized.errors) errors.push({ path: String(e.path || ''), error: String(e.error || 'geçersiz değişiklik') });
    const made = makeChangeOps(normalized.changes, (rel) => hashOfBase(D, baseRoot, rel));
    ops.push(...made.ops);
    changes.push(...made.records);
  }

  patchTextsOf(side, patches);
  if (isObject(side.node)) patchTextsOf(side.node, patches);
  for (let i = 0; i < patches.length; i++) {
    ops.push({ kind: 'patch', tool: 'patch', text: patches[i], seq: i, paths: [] });
  }

  if (Array.isArray(side.ops)) {
    const direct = normalizeDirectOps(side.ops);
    errors.push(...direct.errors);
    ops.push(...direct.ops);
    opsToChanges(direct.ops, changes, patches, (rel) => hashOfBase(D, baseRoot, rel));
  }

  const ev = eventsForSide(D, side, baseRoot);
  if (ev.error) {
    errors.push({ path: '', error: ev.error, code: REASONS.RUN_MISSING });
  } else if (ev.events.length) {
    const parsed = VC.opsFromEvents(ev.events);
    for (const e of parsed.errors) errors.push({ path: String(e.path || ''), error: String(e.error || 'olay işlemi geçersiz') });
    ops.push(...parsed.ops);
    opsToChanges(parsed.ops, changes, patches, (rel) => hashOfBase(D, baseRoot, rel));
  }

  const own = W.normalizeDescriptor({
    id,
    paths: side.paths != null ? side.paths : (side.writeScope != null ? side.writeScope : undefined),
    deletes: side.deletes,
    moves: side.moves,
    sharedSchema: side.sharedSchema,
    changes,
    patches,
  }, { hashOf: (rel) => hashOfBase(D, baseRoot, rel) });
  const nodeDesc = isObject(side.node) ? W.descriptorOf(side.node, { hashOf: (rel) => hashOfBase(D, baseRoot, rel) }) : null;
  const descriptor = nodeDesc ? W.mergeDescriptors(nodeDesc, own) : own;
  descriptor.id = id;

  const runMissing = errors.some((e) => e.code === REASONS.RUN_MISSING);
  return {
    id,
    ok: errors.length === 0,
    reason: runMissing ? REASONS.RUN_MISSING : (errors.length ? REASONS.SIDE_INVALID : ''),
    ops,
    descriptor,
    changes,
    patches,
    errors,
    files: dedupePathList(allPaths(descriptor)),
  };
}

// ── çakışma ────────────────────────────────────────────────────────────────

function overlappingFiles(descA, descB, classes) {
  const A = allPaths(descA);
  const B = allPaths(descB);
  const out = [];
  for (const p of A) {
    for (const q of B) {
      if (W.pathPatternIntersects(p, q)) { out.push(p, q); break; }
    }
  }
  for (const q of B) {
    for (const p of A) {
      if (W.pathPatternIntersects(p, q)) { out.push(q); break; }
    }
  }
  if (!out.length && (classes.length || descA.unknown.length || descB.unknown.length)) {
    out.push(...A, ...B);
  }
  return dedupePathList(out);
}

// ── uygulama ───────────────────────────────────────────────────────────────

function applyOpsOnCopy(D, root, ops, sideId) {
  const holder = { changes: { errors: [] } };
  const res = VC.applyOps(D, root, ops, holder);
  const errors = holder.changes.errors.map((e) => ({
    path: String((e && e.path) || ''),
    error: String((e && e.error) || 'uygulama hatası'),
  }));
  const ok = res.ok && errors.length === 0;
  return {
    ok,
    applied: uniqueSorted((res.applied || []).map((p) => VC.safeRel(p)).filter(Boolean)),
    errors,
    error: ok ? null : {
      side: sideId,
      path: errors[0] ? errors[0].path : '',
      message: clipText(errors[0] ? errors[0].error : 'uygulama başarısız', 600),
    },
  };
}

// digestFiles — yalnız uygulanan dosyaların içerik özetleri. Sıra duyarlılığı
// "aynı dosya kümesi, farklı bayt" sorusunu yanıtlar. Eksik dosya işaretlidir.
function digestFiles(D, root, files) {
  const parts = [];
  for (const rel of uniqueSorted(files)) {
    const abs = resolveInside(D, root, rel);
    let content = '\u0000eksik';
    if (abs) {
      try {
        const st = D.fs.statSync(abs);
        if (st.isFile()) content = D.fs.readFileSync(abs, 'utf8');
      } catch { /* eksik kalır */ }
    }
    parts.push(rel + '\u0001' + W.hashText(content));
  }
  return 'tree1-' + W.hashText(parts.join('\u0002'));
}

function applyOrder(D, baseRoot, scratch, label, first, second) {
  const root = D.fs.mkdtempSync(D.path.join(scratch, label + '-'));
  const stats = { files: 0, bytes: 0 };
  copyTree(D, baseRoot, root, stats);
  const r1 = applyOpsOnCopy(D, root, first.ops, first.id);
  let r2 = { ok: true, applied: [], errors: [], error: null };
  if (r1.ok) r2 = applyOpsOnCopy(D, root, second.ops, second.id);
  const ok = r1.ok && r2.ok;
  const files = uniqueSorted([...r1.applied, ...r2.applied]);
  return {
    root,
    order: [first.id, second.id],
    ok,
    error: r1.error || r2.error,
    applied: { first: r1.applied, second: r2.applied },
    files,
    digest: ok ? digestFiles(D, root, files) : '',
    copy: stats,
  };
}

function orderEntry(result) {
  return {
    order: result.order,
    ok: result.ok,
    files: result.files,
    digest: result.digest,
    error: result.error,
  };
}

function orderSensitivity(forward, reverse) {
  if (!forward || !reverse) return null;
  if (forward.ok && reverse.ok) return forward.digest !== reverse.digest;
  if (forward.ok !== reverse.ok) return true;
  return null;
}

// ── doğrulama ──────────────────────────────────────────────────────────────

function pickResult(r) {
  return {
    command: String((r && r.command) || ''),
    criterionId: String((r && r.criterionId) || ''),
    exitCode: r && Number.isInteger(r.exitCode) ? r.exitCode : null,
    timedOut: !!(r && r.timedOut),
    testResult: (r && r.testResult) || null,
    skipped: !!(r && r.skipped),
    reason: String((r && r.reason) || ''),
    evidenceStatus: String((r && r.evidenceStatus) || ''),
  };
}

function pickResults(list) {
  return (Array.isArray(list) ? list : []).map(pickResult);
}

function failingResults(list) {
  return (Array.isArray(list) ? list : []).filter((r) => {
    if (!r) return false;
    if (r.skipped) return true;
    if (r.reason === 'timeout' || r.reason === 'spawn_error') return true;
    if (r.exitCode !== 0) return true;
    if (r.testResult && r.testResult.kind === 'test' && r.testResult.evidence !== 'pass') return true;
    return false;
  }).map(pickResult);
}

function verifyOn(D, root, input, commands, scratch) {
  return D.verifyClean({
    workspace: root,
    commands,
    require: input.require,
    timeoutMs: input.timeoutMs,
    tmpdir: scratch,
  }, D.verifyDeps);
}

function controlFor(D, prep, baseRoot, input, commands, scratch) {
  const root = D.fs.mkdtempSync(D.path.join(scratch, 'control-' + prep.id + '-'));
  const stats = { files: 0, bytes: 0 };
  try {
    copyTree(D, baseRoot, root, stats);
    const applied = applyOpsOnCopy(D, root, prep.ops, prep.id);
    if (!applied.ok) {
      return {
        ok: false,
        reason: REASONS.APPLY_FAILED,
        results: [],
        applied,
        environment: null,
      };
    }
    const report = verifyOn(D, root, input, commands, scratch);
    return {
      ok: report.ok === true,
      reason: report.reason || REASONS.CONTROL_FAILED,
      results: pickResults(report.results),
      applied,
      environment: report.environment || null,
    };
  } finally {
    removeTree(D, root);
  }
}

// ── ana giriş ──────────────────────────────────────────────────────────────

function sideOf(input, key) {
  if (isObject(input.sides) && isObject(input.sides[key])) return input.sides[key];
  if (key === 'a' && isObject(input.a)) return input.a;
  if (key === 'b' && isObject(input.b)) return input.b;
  if (Array.isArray(input.pair) && input.pair.length === 2) {
    return isObject(input.pair[key === 'a' ? 0 : 1]) ? input.pair[key === 'a' ? 0 : 1] : null;
  }
  return null;
}

function normalizeCommandList(input) {
  const list = Array.isArray(input.commands) ? input.commands : [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const cmd = String(raw == null ? '' : raw).trim();
    if (!cmd) continue;
    if (cmd.length > 4000 || /[\u0000-\u001f]/.test(cmd)) continue;
    if (seen.has(cmd)) continue;
    seen.add(cmd);
    out.push(cmd);
  }
  out.sort(compareText);
  return out.slice(0, LIMITS.MAX_COMMANDS);
}

function rehearse(input, deps) {
  const inp = isObject(input) ? input : {};
  const D = resolveDeps(deps);
  const report = baseReport();
  const workspace = String(inp.workspace == null ? '' : inp.workspace).trim();
  report.workspace.source = workspace;
  const keep = inp.keep === true;
  const probeOrder = inp.probeOrder !== false;
  let scratch = '';
  let forwardRoot = '';
  let reverseRoot = '';

  const finish = () => {
    // Geçici alan temizliği: başarısız birleştirmede birleşik kopya ÜRÜN
    // DEĞİLDİR; `keep` verilse bile silinir. Yalnız başarılı + keep korunur.
    if (reverseRoot) removeTree(D, reverseRoot);
    if (forwardRoot && (!report.ok || !keep)) removeTree(D, forwardRoot);
    if (scratch) {
      const keepMerged = report.ok && keep && forwardRoot;
      if (!keepMerged) removeTree(D, scratch);
      // keepMerged ise scratch içindeki birleşik kopya KORUNUR; yan kopyalar
      // yukarıda tek tek silindi. Test/çağıran kendi geçici tabanını temizler.
    }
    report.workspace.kept = !!(report.ok && keep && forwardRoot);
    report.workspace.cleaned = !report.workspace.kept;
    report.mergedWorkspace = report.ok ? forwardRoot : '';
    report.stopped = report.ok !== true;
    return report;
  };

  if (!workspace) {
    report.reason = REASONS.WORKSPACE_MISSING;
    report.error = { message: 'çalışma alanı belirtilmedi' };
    return finish();
  }
  if (!D.fs.existsSync(workspace)) {
    report.reason = REASONS.WORKSPACE_MISSING;
    report.error = { message: 'çalışma alanı yok: ' + workspace };
    return finish();
  }
  try {
    if (!D.fs.statSync(workspace).isDirectory()) {
      report.reason = REASONS.WORKSPACE_NOT_DIR;
      report.error = { message: 'çalışma alanı dizin değil: ' + workspace };
      return finish();
    }
  } catch (e) {
    report.reason = REASONS.WORKSPACE_MISSING;
    report.error = { message: errText(e) };
    return finish();
  }

  const sideA = sideOf(inp, 'a');
  const sideB = sideOf(inp, 'b');
  if (!sideA || !sideB) {
    report.reason = REASONS.PAIR_INVALID;
    report.error = { message: 'iki değişiklik kümesi gerekli (a ve b)' };
    return finish();
  }

  const prepA = prepareSide(D, sideA, workspace, 'a');
  const prepB = prepareSide(D, sideB, workspace, 'b');
  report.pair = [prepA.id, prepB.id];
  report.order = [prepA.id, prepB.id];
  if (prepA.id === prepB.id) {
    report.reason = REASONS.PAIR_INVALID;
    report.error = { message: 'iki tarafın kimliği aynı: ' + prepA.id };
    return finish();
  }
  if (!prepA.ok || !prepB.ok) {
    const bad = !prepA.ok ? prepA : prepB;
    report.reason = bad.reason || REASONS.SIDE_INVALID;
    report.error = { side: bad.id, errors: bad.errors };
    report.sides = {
      a: { id: prepA.id, ok: prepA.ok, errors: prepA.errors, files: prepA.files },
      b: { id: prepB.id, ok: prepB.ok, errors: prepB.errors, files: prepB.files },
    };
    return finish();
  }

  report.sides = {
    a: { id: prepA.id, files: prepA.files, ops: prepA.ops.length },
    b: { id: prepB.id, files: prepB.files, ops: prepB.ops.length },
  };

  // 1) YAPISAL ÇAKIŞMA — D02 sınıfları. Çakışma varsa kopya/komut YOK.
  const classes = W.conflicts(prepA.descriptor, prepB.descriptor);
  if (classes.length) {
    report.reason = REASONS.MERGE_CONFLICT;
    report.classes = classes;
    report.files = overlappingFiles(prepA.descriptor, prepB.descriptor, classes);
    if (probeOrder) {
      try {
        scratch = D.fs.mkdtempSync(D.path.join(
          String(inp.tmpdir || D.tmpdir() || builtinOs.tmpdir()), 'remona-merge-rehearsal-'));
        report.workspace.root = scratch;
        const forward = applyOrder(D, workspace, scratch, 'probe-ab', prepA, prepB);
        forwardRoot = forward.root;
        const reverse = applyOrder(D, workspace, scratch, 'probe-ba', prepB, prepA);
        reverseRoot = reverse.root;
        report.orders = [orderEntry(forward), orderEntry(reverse)];
        report.orderSensitive = orderSensitivity(forward, reverse);
      } catch (e) {
        report.orders = [];
        report.orderSensitive = null;
        report.error = { message: 'sıra denemesi yapılamadı: ' + errText(e) };
        if (scratch) { removeTree(D, scratch); scratch = ''; forwardRoot = ''; reverseRoot = ''; }
      }
    }
    return finish();
  }

  if (!prepA.ops.length && !prepB.ops.length) {
    report.reason = REASONS.NO_CHANGES;
    report.error = { message: 'iki tarafta da uygulanabilir değişiklik yok' };
    return finish();
  }

  const commands = normalizeCommandList(inp);
  if (!commands.length) {
    report.reason = REASONS.NO_COMMANDS;
    report.error = { message: 'izinli doğrulama komutu yok' };
    return finish();
  }

  // 2) KOPYA + A→B (sabit sıra) + isteğe bağlı B→A sıra denemesi.
  const tempBase = String(inp.tmpdir || D.tmpdir() || builtinOs.tmpdir());
  try {
    D.fs.mkdirSync(tempBase, { recursive: true });
    scratch = D.fs.mkdtempSync(D.path.join(tempBase, 'remona-merge-rehearsal-'));
  } catch (e) {
    report.reason = REASONS.COPY_FAILED;
    report.error = { message: 'geçici alan açılamadı: ' + errText(e) };
    return finish();
  }
  report.workspace.root = scratch;

  try {
    const forward = applyOrder(D, workspace, scratch, 'merged', prepA, prepB);
    forwardRoot = forward.root;
    report.workspace.copy = forward.root;
    report.workspace.files = forward.copy.files;
    report.workspace.bytes = forward.copy.bytes;
    report.orders = [orderEntry(forward)];
    report.merged = {
      ok: forward.ok,
      applied: uniqueSorted([...forward.applied.first, ...forward.applied.second]),
      files: forward.files,
    };
    if (!forward.ok) {
      report.reason = REASONS.APPLY_FAILED;
      const failedSideFiles = forward.error && forward.error.side === prepA.id ? prepA.files : prepB.files;
      let failedPath = forward.error && forward.error.path ? forward.error.path : '';
      if (!failedPath && forward.error && forward.error.message) {
        // Yama hatası yol alanı taşımaz: mesajdaki göreli yolu tanımla.
        const candidates = failedSideFiles.slice().sort((a, b) => b.length - a.length);
        failedPath = candidates.find((rel) => forward.error.message.includes(rel)) || '';
      }
      report.error = Object.assign({}, forward.error, failedPath ? { path: failedPath } : {});
      report.files = failedPath ? [failedPath] : uniqueSorted([...forward.files, ...failedSideFiles]);
      if (probeOrder) {
        const reverse = applyOrder(D, workspace, scratch, 'probe-ba', prepB, prepA);
        reverseRoot = reverse.root;
        report.orders.push(orderEntry(reverse));
        report.orderSensitive = orderSensitivity(forward, reverse);
      }
      return finish();
    }

    if (probeOrder) {
      const reverse = applyOrder(D, workspace, scratch, 'probe-ba', prepB, prepA);
      reverseRoot = reverse.root;
      report.orders.push(orderEntry(reverse));
      report.orderSensitive = orderSensitivity(forward, reverse);
    }

    // 3) HER TARAF TEK BAŞINA (kontrol) — C07 ortam kapısı ve izinli komutlar.
    const controlA = controlFor(D, prepA, workspace, inp, commands, scratch);
    const controlB = controlFor(D, prepB, workspace, inp, commands, scratch);
    report.controls = { a: controlA, b: controlB };

    // 4) BİRLEŞİK KOŞU — A→B kopyası C07 ile doğrulanır.
    const mergedVerify = verifyOn(D, forward.root, inp, commands, scratch);
    report.results = pickResults(mergedVerify.results);

    if (!controlA.ok || !controlB.ok) {
      report.reason = REASONS.CONTROL_FAILED;
      report.controlFailures = failingResults(
        (controlA.ok ? [] : controlA.results).concat(controlB.ok ? [] : controlB.results));
      report.files = uniqueSorted(forward.files);
      return finish();
    }

    if (mergedVerify.ok !== true) {
      report.reason = REASONS.COMBINED_TEST_FAILED;
      report.files = uniqueSorted(forward.files);
      const failures = failingResults(mergedVerify.results);
      report.failures = failures.length ? failures : [{
        command: '',
        criterionId: '',
        exitCode: null,
        timedOut: false,
        testResult: null,
        skipped: false,
        reason: mergedVerify.reason || REASONS.COMBINED_TEST_FAILED,
        evidenceStatus: '',
      }];
      report.error = {
        reason: mergedVerify.reason,
        environmentMismatches: Array.isArray(mergedVerify.environment && mergedVerify.environment.mismatches)
          ? mergedVerify.environment.mismatches
          : [],
      };
      return finish();
    }

    report.ok = true;
    report.reason = REASONS.OK;
    report.files = uniqueSorted(forward.files);
    // Başarıda birleşik çalışma alanı `mergedWorkspace` alanındadır; keep yoksa
    // finish() temizler ve `workspace.cleaned` bunu açıkça söyler.
    return finish();
  } catch (e) {
    report.reason = REASONS.COPY_FAILED;
    report.error = { message: errText(e) };
    return finish();
  }
}

// ── deterministik okuma özeti (yan yol taşımaz) ────────────────────────────

function controlSummary(control) {
  if (!control) return null;
  return {
    ok: control.ok === true,
    reason: String(control.reason || ''),
    results: pickResults(control.results),
  };
}

function summary(report) {
  const r = isObject(report) ? report : {};
  const orderSensitive = r.orderSensitive === true ? true : (r.orderSensitive === false ? false : null);
  return {
    ok: r.ok === true,
    reason: String(r.reason || ''),
    stopped: r.stopped !== false,
    pair: Array.isArray(r.pair) ? r.pair.map(String) : [],
    files: Array.isArray(r.files) ? r.files.map(String) : [],
    classes: Array.isArray(r.classes) ? r.classes.map(String) : [],
    order: Array.isArray(r.order) ? r.order.map(String) : [],
    orderSensitive,
    orders: (Array.isArray(r.orders) ? r.orders : []).map((o) => ({
      order: Array.isArray(o && o.order) ? o.order.map(String) : [],
      ok: !!(o && o.ok),
      files: Array.isArray(o && o.files) ? o.files.map(String) : [],
      digest: String((o && o.digest) || ''),
      error: o && o.error
        ? { side: String(o.error.side || ''), path: String(o.error.path || ''), message: String(o.error.message || '') }
        : null,
    })),
    controls: { a: controlSummary(r.controls && r.controls.a), b: controlSummary(r.controls && r.controls.b) },
    results: pickResults(r.results),
    failures: pickResults(r.failures),
    controlFailures: pickResults(r.controlFailures),
    error: r.error ? {
      side: String(r.error.side || ''),
      path: String(r.error.path || ''),
      message: String(r.error.message || r.error.reason || ''),
    } : null,
  };
}

function fingerprint(report) {
  return W.hashText(JSON.stringify(summary(report)));
}

module.exports = {
  LIMITS,
  REASONS,
  rehearse,
  summary,
  fingerprint,
  prepareSide,
  applyOrder,
  orderSensitivity,
  overlappingFiles,
};

// ── küçük CLI (liste/okuma yolu) ───────────────────────────────────────────

function cliParseSpec(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;
  let text = raw;
  let file = '';
  if (raw.startsWith('@')) file = raw.slice(1);
  else if (builtinFs.existsSync(raw) && builtinFs.statSync(raw).isFile()) file = raw;
  if (file) {
    try { text = builtinFs.readFileSync(file, 'utf8'); } catch { return null; }
  }
  try { return JSON.parse(text); } catch { return null; }
}

function cliHelp() {
  return [
    'Kullanım: node providers/merge-rehearsal.js --workspace <dizin> --a <json|@dosya> --b <json|@dosya> --command <komut>... [--json] [--keep] [--no-order-probe]',
    '         node providers/merge-rehearsal.js --workspace <dizin> --plan <plan.json> --pair <idA>,<idB> --command <komut>... [--json]',
    '',
    'Taraf JSON biçimi: {"id":"a","patch":"*** Begin Patch…"} ya da {"changes":{"src/a.js":"içerik"}}',
    '                   {"events":[…]} · {"runId":"…","chatId":"…"} · {"snapshot":{"files":{…}}} · {"node":{…}}',
    'Çıkış: --json tam rapor; aksi hâlde deterministik okuma özeti.',
  ].join('\n');
}

function cliMain(argv) {
  const args = { commands: [] };
  const list = Array.isArray(argv) ? argv.slice() : [];
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (arg === '--help' || arg === '-h') { args.help = true; continue; }
    if (arg === '--json') { args.json = true; continue; }
    if (arg === '--keep') { args.keep = true; continue; }
    if (arg === '--no-order-probe') { args.probeOrder = false; continue; }
    const take = (key) => {
      const value = list[i + 1];
      if (value == null || String(value).startsWith('--')) return '';
      i += 1;
      args[key] = value;
      return value;
    };
    if (arg === '--workspace' || arg === '--dir') { take('workspace'); continue; }
    if (arg === '--a') { take('a'); continue; }
    if (arg === '--b') { take('b'); continue; }
    if (arg === '--plan') { take('plan'); continue; }
    if (arg === '--pair') { take('pair'); continue; }
    if (arg === '--command' || arg === '--cmd') {
      const value = take('_command');
      if (value) args.commands.push(value);
      continue;
    }
  }
  if (args.help) { process.stdout.write(cliHelp() + '\n'); return 0; }
  if (!args.workspace) { process.stderr.write('hata: --workspace gerekli\n' + cliHelp() + '\n'); return 2; }

  let sideA = args.a ? cliParseSpec(args.a) : null;
  let sideB = args.b ? cliParseSpec(args.b) : null;
  if (args.plan && args.pair) {
    let plan = null;
    try { plan = JSON.parse(builtinFs.readFileSync(String(args.plan), 'utf8')); } catch (e) {
      process.stderr.write('hata: plan okunamadı — ' + errText(e) + '\n');
      return 2;
    }
    const nodes = plan && Array.isArray(plan.nodes) ? plan.nodes : [];
    const ids = String(args.pair).split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length !== 2) { process.stderr.write('hata: --pair iki kimlik almalı (ör. a,b)\n'); return 2; }
    const nodeA = nodes.find((n) => n && String(n.id) === ids[0]);
    const nodeB = nodes.find((n) => n && String(n.id) === ids[1]);
    if (!nodeA || !nodeB) { process.stderr.write('hata: plan düğümü bulunamadı: ' + ids.join(',') + '\n'); return 2; }
    sideA = { id: ids[0], node: nodeA };
    sideB = { id: ids[1], node: nodeB };
  }
  if (!sideA || !sideB) {
    process.stderr.write('hata: --a ve --b (ya da --plan + --pair) gerekli\n' + cliHelp() + '\n');
    return 2;
  }

  const report = rehearse({
    workspace: args.workspace,
    a: sideA,
    b: sideB,
    commands: args.commands,
    keep: args.keep === true,
    probeOrder: args.probeOrder !== false,
  });
  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return report.ok ? 0 : 1;
  }
  const s = summary(report);
  process.stdout.write([
    'birleştirme provası: ' + s.pair.join(' + '),
    'karar: ' + (s.ok ? 'ok' : s.reason),
    'sınıflar: ' + (s.classes.length ? s.classes.join(',') : '-'),
    'dosyalar: ' + (s.files.length ? s.files.join(', ') : '-'),
    'sıra duyarlı: ' + (s.orderSensitive == null ? 'bilinmiyor' : (s.orderSensitive ? 'evet' : 'hayır')),
    'birleşik sonuç: ' + (s.results.length ? s.results.map((r) => (r.command || '-') + '=' + (r.exitCode == null ? '?' : r.exitCode)).join(', ') : '-'),
    'hatalar: ' + (s.failures.length ? s.failures.map((f) => (f.command || f.reason) + '=' + (f.exitCode == null ? '?' : f.exitCode)).join(', ') : '-'),
  ].join('\n') + '\n');
  return report.ok ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = cliMain(process.argv.slice(2));
}
