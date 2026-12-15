// reMona — PAYLAŞILABİLİR KANIT PAKETİ (C08, ANA SÜREÇ / Node).
//
// Neden: koşu kanıtı bugüne kadar defter, anlık görüntü ve ayrı raporlara
// dağılmıştı. Bir işi inceleyene "şu dosyaları, şu çıktıları ve şu sürümü
// gönder" demek hem sırları sızdırma hem de kanıtı elle yeniden toplama
// riskiydi. Bu modül TEK çağrıda TAŞINABİLİR bir paket üretir:
//
//   criteria.json   C01 ölçüt kümesi + küme sürümü + onay + rapor
//   evidence.json   C02 kanıt kayıtları + dört kapsam özeti + durumlar
//   files.json      değişen dosyalar: önce/sonra sha256 + +/- sayaçları
//   patch.diff      yama/fark metni (maskeli, kırpılmış)
//   tests.json      B02 test sonuçları + kırpılmış çıktı
//   timings.json    süreler + C05 harcama kayıtları
//   run.json        koşu kimliği/durumu/sayıları
//   logs.json       (varsa) son günlük satırları
//   raw/transcript  YALNIZ --include-raw: HAM istem/cevap (manifest'te etiketli)
//   manifest.json   dosya başına sha256 + paket özeti
//
// GİZLİLİK (varsayılan): her serbest metin `providers/redact.js`ten geçer
// (TEK redaksiyon modülü; burada ikinci desen listesi YOKTUR). `.env*`, anahtar/
// sertifika ve kimlik dosyaları ile eklerin ikili içeriği YAPISAL olarak
// dışarıda kalır: yol ve içerik pakete girmez. `redactions` sayacı ve
// `sections` listesi neyin girip neyin girmediğini paketin kendisinde yazar.
//
// BAĞIMSIZDIR: yalnız Node yerleşikleri (crypto) ve yerel modüller kullanılır;
// npm paketi, model, ağ yoktur. Dosya sistemi `writeBundle`a DIŞARIDAN
// verilebilir (denetimde sahte fs).
//
// Paket özeti KARARLIDIR: dosya kayıtları yola göre sıralanır ve özet yalnız
// (yol, bayt, sha256) üçlüsünden hesaplanır; zaman damgası özet TABANINA
// girmez. `manifest.generatedAt` yalnız bilgidir. Özet bütünlük sağlar;
// kriptografik İMZA değildir (sınır docs/KANIT-PAKETI.md §7).
'use strict';

const crypto = require('node:crypto');
const REDACT = require('./redact');
const C = require('./criteria');
const E = require('./evidence');
const RE = require('./run-events');

const FORMAT = 'remona-evidence-bundle';
const RAW_FORMAT = 'remona-evidence-raw';
const VERSION = 1;
const MANIFEST = 'manifest.json';

// Kırpma tavanları. Redaksiyon KIRPMADAN ÖNCE yapılır: kırpılmış bir sırrın
// yarısı desene uymayıp kaçabilirdi.
const PATCH_CLIP = 20000;
const OUTPUT_CLIP = 4000;
const FILE_CLIP = 4000;
const LOG_LINE_MAX = 2000;
const LOG_TAIL_MAX = 200;
const RAW_EVENTS_MAX = 1000;
const CLIP_SUFFIX = '\n… (kısaltıldı)';

// Sır dosyası yolları: Varsayılan paket bu yolları GÖRMEZ (ne içerik ne yol).
// Desen geniştir çünkü yanlış dışarıda bırakmak yalnız bir dosyayı eksik
// gösterir; sızdırmak geri alınamaz.
const SECRET_BASENAME_RE = /^(?:\.env(?:\..+)?|\.npmrc|\.netrc|\.git-credentials|credentials(?:\..+)?|secrets?(?:\..+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$/i;
const SECRET_EXT_RE = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|gpg|asc)$/i;
const ATTACHMENT_RE = /(?:^|\/)(?:attachments?|uploads?)\//i;

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function byteLen(text) {
  return Buffer.byteLength(String(text), 'utf8');
}

function clip(text, max) {
  const s = String(text == null ? '' : text);
  const lim = Math.max(0, Number(max) || 0);
  return s.length > lim ? s.slice(0, lim) + CLIP_SUFFIX : s;
}

function normPath(raw) {
  let p = String(raw == null ? '' : raw).trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p;
}

function basenameOf(p) {
  return p.split('/').pop() || '';
}

// isSecretPath — pakete GİRMEYECEK yol. `attachments/` bir dizin adıdır:
// eklerin base64/ikili gövdesi taşınmaz (yalnız sayı/ad yeter).
function isSecretPath(raw) {
  const p = normPath(raw);
  if (!p) return false;
  const base = basenameOf(p);
  if (SECRET_BASENAME_RE.test(base)) return true;
  if (SECRET_EXT_RE.test(base)) return true;
  if (ATTACHMENT_RE.test('/' + p.toLowerCase() + '/')) return true;
  const segs = p.toLowerCase().split('/');
  return segs.includes('.git');
}

// isAttachmentPath — ek dizini ayrı sayılır (manifest'te "ekler dışarıda"
// bilgisi görünür kalsın). `isSecretPath` bunu da kapsar; sayaç ayrımı içindir.
function isAttachmentPath(raw) {
  const p = normPath(raw);
  return !!p && ATTACHMENT_RE.test('/' + p.toLowerCase() + '/');
}

// looksBinary — NUL ya da yoğun denetim karakteri ikili içeriktir; ikili
// gövde pakete girmez (metin katmanına çevirmek baytları da bozardı).
function looksBinary(text) {
  const s = String(text == null ? '' : text);
  if (!s) return false;
  if (s.indexOf('\u0000') >= 0) return true;
  let control = 0;
  const sample = s.length > 4096 ? s.slice(0, 4096) : s;
  for (let i = 0; i < sample.length; i += 1) {
    const c = sample.charCodeAt(i);
    if (c < 32 && c !== 9 && c !== 10 && c !== 13) control += 1;
  }
  return control > Math.max(8, sample.length * 0.05);
}

function normText(value) {
  return String(value == null ? '' : value).replace(/\r\n?/g, '\n');
}

// canon — anahtar sırasını sabitleyen derin biçim. JSON çıktısı aynı girdide
// BAYT BAYT aynı olsun diye bütün bölümler bundan geçer (dizinlerin sırası
// korunur; sıralar zaten modüller tarafından kanonikleştirilir).
function canon(value) {
  if (value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canon);
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = canon(value[key]);
  return out;
}

function stableJson(value) {
  return JSON.stringify(canon(value), null, 2) + '\n';
}

function parseArgs(payload) {
  const raw = payload && payload.arguments;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const got = JSON.parse(raw);
      return got && typeof got === 'object' && !Array.isArray(got) ? got : {};
    } catch { return {}; }
  }
  return {};
}

// ── fark metni ─────────────────────────────────────────────────────────────
// Kaba ama KARARLI bir birleşik fark: yalnız gösterim içindir; uygulanmaz.
// `before === null` = dosya koşu başında yoktu (created), `after === null` =
// silindi. Metinler buraya ZATEN maskelenmiş gelir.
function makeDiff(path, before, after) {
  const b = before == null ? null : String(before);
  const a = after == null ? null : String(after);
  if (b == null && a == null) return '';
  const oldLines = b == null ? [] : b.split('\n');
  const newLines = a == null ? [] : a.split('\n');
  const head = [
    '--- ' + (b == null ? '/dev/null' : 'a/' + path),
    '+++ ' + (a == null ? '/dev/null' : 'b/' + path),
    '@@ -1,' + oldLines.length + ' +1,' + newLines.length + ' @@',
  ];
  const body = [];
  for (const line of oldLines) body.push('-' + line);
  for (const line of newLines) body.push('+' + line);
  return head.concat(body).join('\n');
}

// countChanges — ekleme/silme sayacı (satır bazlı, önek/sonek ortak kısmı
// atlayan kaba ölçüm). Kart rozetiyle aynı sözlük: adds/dels.
function countChanges(before, after) {
  const a = before == null ? [] : String(before).split('\n');
  const b = after == null ? [] : String(after).split('\n');
  let head = 0;
  const min = Math.min(a.length, b.length);
  while (head < min && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < min - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  return {
    adds: Math.max(0, b.length - head - tail),
    dels: Math.max(0, a.length - head - tail),
  };
}

// filterPatchText — `patch` aracının metninden sır yollarına ait BLOKLARI
// çıkarır. Blok başlığı (`*** Add/Update/Delete File:`) ile başlar, sonraki
// başlığa kadar sürer; `*** Move to:` hedefi de denetlenir.
function filterPatchText(text, excluded) {
  const lines = normText(text).split('\n');
  const out = [];
  let block = null;
  const flush = () => {
    if (!block) return;
    if (!block.drop) out.push(...block.lines);
    block = null;
  };
  for (const line of lines) {
    const head = /^\*\*\*\s+(Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line);
    if (/^\*\*\*\s*Begin Patch\s*$/.test(line)) { flush(); out.push(line); continue; }
    if (/^\*\*\*\s*End Patch\s*$/.test(line)) { flush(); out.push(line); continue; }
    if (head) {
      flush();
      const drop = isSecretPath(head[2]);
      if (drop) excluded.secretPatchBlocks += 1;
      block = { drop, lines: drop ? [] : [line] };
      continue;
    }
    if (block) {
      const move = /^\*\*\*\s+Move to:\s*(.+?)\s*$/.exec(line);
      if (move && isSecretPath(move[1])) {
        if (!block.drop) excluded.secretPatchBlocks += 1;
        block.drop = true;
      }
      if (!block.drop) block.lines.push(line);
      continue;
    }
    // Blok dışı satır (patch zarfı desteklemiyorsa) aynen kalır.
    out.push(line);
  }
  flush();
  return out.join('\n');
}

// ── paket iskeleti ─────────────────────────────────────────────────────────

function emptyExcluded() {
  return { secretFiles: 0, binaryFiles: 0, attachmentFiles: 0, secretPatchBlocks: 0 };
}

function sectionList(opts) {
  const o = opts || {};
  const list = [
    { name: 'manifest', path: MANIFEST, included: true, description: 'Dosya başına sha256 + paket özeti (özet tabanında zaman damgası yok)' },
    { name: 'criteria', path: 'criteria.json', included: true, description: 'C01 kabul ölçütleri, küme sürümü, onay ve rapor' },
    { name: 'evidence', path: 'evidence.json', included: true, description: 'C02 kanıt kayıtları + kaynak/yama/ortam/test özetleri' },
    { name: 'files', path: 'files.json', included: true, description: 'Değişen dosyalar: önce/sonra sha256 ve +/- sayaçları (içerik yok)' },
    { name: 'patch', path: 'patch.diff', included: true, description: 'Yama/fark metni (maskeli, kırpılmış)' },
    { name: 'tests', path: 'tests.json', included: true, description: 'B02 test sonuçları + kırpılmış çıktı' },
    { name: 'timings', path: 'timings.json', included: true, description: 'Süreler, adımlar ve C05 harcama kayıtları' },
    { name: 'run', path: 'run.json', included: true, description: 'Koşu kimliği, durumu ve sayaçları' },
  ];
  if (o.logs === true) {
    list.push({ name: 'logs', path: 'logs.json', included: true, description: 'Son ' + LOG_TAIL_MAX + ' günlük satırı (maskeli, kırpılmış)' });
  } else {
    list.push({ name: 'logs', included: false, reason: 'günlük verilmedi' });
  }
  list.push(
    { name: 'prompts', included: false, reason: 'ham istem metni varsayılan olarak paket dışı' },
    {
      name: 'answers',
      path: o.includeRaw ? 'raw/transcript.json' : '',
      included: o.includeRaw === true,
      redacted: o.includeRaw === true ? false : true,
      reason: o.includeRaw === true
        ? '--include-raw ile açıldı: HAM cevap/düşünce (maskesiz)'
        : 'ham cevap/düşünce varsayılan olarak paket dışı',
    },
    { name: 'attachments', included: false, reason: 'eklerin ikili içeriği paket dışı' },
    { name: 'secretFiles', included: false, reason: '.env*, anahtar/sertifika ve kimlik dosyaları paket dışı' },
  );
  if (o.includeRaw === true) {
    list.push({
      name: 'raw',
      path: 'raw/transcript.json',
      included: true,
      redacted: false,
      label: 'HAM BÖLÜM — --include-raw ile açıkça istendi',
    });
  }
  return list;
}

// ── bölüm üreticileri ─────────────────────────────────────────────────────

function criteriaSectionOf(meta, stats, warnings) {
  const rawMeta = meta && typeof meta === 'object' ? meta : {};
  const recorded = rawMeta.criteria && typeof rawMeta.criteria === 'object' ? rawMeta.criteria : null;
  let list = recorded && Array.isArray(recorded.criteria) ? recorded.criteria : [];
  let retiredIds = recorded && Array.isArray(recorded.retiredIds) ? recorded.retiredIds : [];
  // `criteria` olayı yoksa `criterion_added` satırlarından kur (A08 köprüsü).
  if (!recorded && Array.isArray(rawMeta.criteriaEvents) && rawMeta.criteriaEvents.length) {
    list = rawMeta.criteriaEvents.filter((c) => c && c.criterionId);
    retiredIds = [];
  }
  const defined = C.defineSet(list, { retiredIds });
  let set = defined.ok ? defined.set : {
    criteria: [],
    retiredIds,
    criteriaVersion: recorded ? String(recorded.criteriaVersion || '') : '',
    requiredCount: 0,
    totalCount: 0,
  };
  if (!defined.ok) {
    warnings.push('criteria: ' + defined.error + (defined.field ? ' · ' + defined.field : ''));
  }
  const approval = rawMeta.criteriaApproval && typeof rawMeta.criteriaApproval === 'object'
    ? rawMeta.criteriaApproval : null;
  // Kanıt kayıtları: C02 doğrulaması kimliği yeniden hesaplar; bozuk kayıt
  // susturulmaz, `stale:tampered` olarak rapora girer.
  const records = Array.isArray(rawMeta.criteriaEvidence) ? rawMeta.criteriaEvidence : [];
  const evidenceMap = {};
  const statusMap = {};
  for (const raw of records) {
    const cid = String((raw && raw.criterionId) || '').trim();
    if (!cid) continue;
    const v = E.validate(raw);
    if (v.ok) {
      evidenceMap[cid] = v.record;
      statusMap[cid] = {
        status: String(raw.evidenceStatus || 'valid'),
        reasons: Array.isArray(raw.staleReasons) ? raw.staleReasons.map(String) : [],
      };
    } else {
      statusMap[cid] = { status: 'stale-tampered', reasons: ['tampered'] };
      warnings.push('evidence: ' + cid + ' · ' + v.error);
    }
  }
  const rep = C.report(set, evidenceMap, Object.assign({}, approval ? { approval } : {}, { evidenceStatus: statusMap }));
  const recordedVersion = recorded ? String(recorded.criteriaVersion || '') : '';
  return {
    criteriaVersion: set.criteriaVersion,
    recordedCriteriaVersion: recordedVersion,
    versionMatches: !recordedVersion || recordedVersion === set.criteriaVersion,
    requiredCount: set.requiredCount,
    totalCount: set.totalCount,
    criteria: set.criteria,
    retiredIds: set.retiredIds,
    approval,
    approvalCheck: C.checkApproval(set, approval),
    report: rep.ok ? rep : { ok: false, error: rep.error || 'criteria_report_failed' },
  };
}

function evidenceSectionOf(meta, stats, warnings) {
  const rawMeta = meta && typeof meta === 'object' ? meta : {};
  const scope = rawMeta.criteriaScope && typeof rawMeta.criteriaScope === 'object' ? rawMeta.criteriaScope : {};
  const rawRecords = Array.isArray(rawMeta.criteriaEvidence) ? rawMeta.criteriaEvidence : [];
  const records = [];
  const validated = [];
  for (const raw of rawRecords) {
    const v = E.validate(raw);
    if (v.ok) {
      validated.push(v.record);
      records.push(Object.assign({}, v.record, {
        recordedStatus: String(raw.evidenceStatus || 'valid'),
        recordedStaleReasons: Array.isArray(raw.staleReasons) ? raw.staleReasons.map(String) : [],
      }));
    } else {
      records.push({
        criterionId: String((raw && raw.criterionId) || ''),
        evidenceId: String((raw && raw.evidenceId) || ''),
        tampered: true,
        error: v.error,
        recordedStatus: 'stale:tampered',
        recordedStaleReasons: ['tampered'],
      });
    }
  }
  const current = {
    sourceHash: String(scope.sourceHash || ''),
    patchHash: String(scope.patchHash || ''),
    environmentHash: String(scope.environmentHash || ''),
    testHash: String(scope.testHash || ''),
  };
  const statuses = E.statuses(validated, current).map((st) => Object.assign({}, st, {
    statusText: E.describeStatus(st),
  }));
  const hashes = {
    sourceHash: current.sourceHash,
    patchHash: current.patchHash,
    environmentHash: current.environmentHash,
    testHash: current.testHash,
  };
  // Kapsam yolları da sır dosyası taşıyamaz: `.env` bağlanmışsa yol ADI bile
  // pakete girmez (içerik zaten defterde yok).
  let excludedSecretPath = 0;
  const safePaths = (value) => (Array.isArray(value) ? value.map(String) : [])
    .filter((p) => {
      if (isSecretPath(p)) { excludedSecretPath += 1; return false; }
      return true;
    });
  const paths = {
    sourcePaths: safePaths(scope.sourcePaths),
    testPaths: safePaths(scope.testPaths),
    patchPaths: safePaths(scope.patchPaths),
  };
  const digests = scope.digests && typeof scope.digests === 'object' ? {
    source: scope.digests.source === true,
    patch: scope.digests.patch === true,
    environment: scope.digests.environment === true,
    test: scope.digests.test === true,
  } : { source: false, patch: false, environment: false, test: false };
  const counts = { valid: 0, stale: 0, tampered: 0 };
  for (const rec of records) {
    if (rec.tampered) counts.tampered += 1;
    else if (String(rec.recordedStatus) === 'valid') counts.valid += 1;
    else counts.stale += 1;
  }
  if (counts.tampered) warnings.push('evidence: ' + counts.tampered + ' kayıt tahrif edilmiş');
  return {
    criteriaVersion: String(scope.criteriaVersion || ''),
    hashes,
    paths,
    excludedSecretPaths: excludedSecretPath,
    digests,
    environment: scope.environment && typeof scope.environment === 'object' ? scope.environment : {},
    records,
    statuses,
    counts,
  };
}

// collectChanges — defterdeki yazma çağrıları + anlık görüntüler. Snapshot
// dosyaları (`.files`) koşu BAŞINDAKİ içeriktir; `write_file` argümanı
// SONRAKİ içeriktir. Sır/ikili yollar burada elenir; içerik maskelenir.
function collectChanges(events, snapshots, stats, warnings, excluded) {
  const snap = new Map();
  const snapshotFiles = [];
  for (const s of Array.isArray(snapshots) ? snapshots : []) {
    const files = s && s.files && typeof s.files === 'object' ? s.files : null;
    if (!files) continue;
    for (const rawPath of Object.keys(files)) {
      const p = normPath(rawPath);
      if (!p) continue;
      const content = files[rawPath];
      if (isAttachmentPath(p)) { excluded.attachmentFiles += 1; continue; }
      if (isSecretPath(p)) { excluded.secretFiles += 1; continue; }
      if (typeof content === 'string' && looksBinary(content)) { excluded.binaryFiles += 1; continue; }
      if (!snap.has(p)) snap.set(p, content == null ? null : String(content));
      snapshotFiles.push({ path: p, turnId: String(s.turnId || ''), atRunStart: content == null });
    }
  }

  const changed = new Map();
  const patchTexts = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || (ev.type !== 'tool_call' && ev.type !== 'tool_call_start')) continue;
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    const name = String(p.name || '');
    const args = parseArgs(p);
    if (name === 'write_file') {
      const path = normPath(args.path);
      if (!path) continue;
      if (isAttachmentPath(path)) { excluded.attachmentFiles += 1; continue; }
      if (isSecretPath(path)) { excluded.secretFiles += 1; continue; }
      if (typeof args.content === 'string' && looksBinary(args.content)) { excluded.binaryFiles += 1; continue; }
      const beforeKnown = snap.has(path);
      const before = beforeKnown ? snap.get(path) : undefined;
      const entry = changed.get(path) || { path, status: '', source: [], before, after: null, edit: null };
      entry.source.push('write_file');
      entry.after = args.content == null ? '' : String(args.content);
      entry.status = !beforeKnown ? 'changed' : (before == null ? 'created' : 'modified');
      changed.set(path, entry);
      continue;
    }
    if (name === 'edit_file') {
      const path = normPath(args.path);
      if (!path) continue;
      if (isAttachmentPath(path)) { excluded.attachmentFiles += 1; continue; }
      if (isSecretPath(path)) { excluded.secretFiles += 1; continue; }
      const entry = changed.get(path) || { path, status: 'modified', source: [], before: snap.has(path) ? snap.get(path) : undefined, after: null, edit: null };
      entry.source.push('edit_file');
      entry.edit = {
        old: args.old_string == null ? (args.old_text == null ? '' : String(args.old_text)) : String(args.old_string),
        new: args.new_string == null ? (args.new_text == null ? '' : String(args.new_text)) : String(args.new_string),
      };
      changed.set(path, entry);
      continue;
    }
    if (name === 'patch') {
      const text = args.patch_text == null ? '' : String(args.patch_text);
      if (!text.trim()) continue;
      const filtered = filterPatchText(text, excluded);
      patchTexts.push(filtered);
      // Değişen yollar: başlıklardan (sır blokları zaten süzüldü).
      for (const line of filtered.split('\n')) {
        const head = /^\*\*\*\s+(Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line);
        if (!head) continue;
        const path = normPath(head[2]);
        if (!path || isSecretPath(path)) continue;
        const kind = head[1].toLowerCase();
        const entry = changed.get(path) || { path, status: '', source: [], before: snap.has(path) ? snap.get(path) : undefined, after: null, edit: null };
        entry.source.push('patch');
        entry.status = kind === 'add' ? 'created' : kind === 'delete' ? 'deleted' : (entry.status || 'modified');
        changed.set(path, entry);
      }
    }
  }

  // Yalnız anlık görüntüde görünen dosyalar: değişen listesine `snapshot-only`
  // olarak girer; paket "bu dosya koşu başında vardı" bilgisini taşır.
  for (const [path, before] of snap) {
    if (changed.has(path)) continue;
    changed.set(path, {
      path, status: 'snapshot-only', source: ['snapshot'], before, after: null, edit: null,
    });
  }

  const entries = [];
  const diffParts = [];
  for (const entry of changed.values()) {
    const beforeRed = entry.before == null ? null : REDACT.redactText(entry.before, stats);
    const afterRed = entry.after == null ? null : REDACT.redactText(entry.after, stats);
    const beforeFull = beforeRed == null ? '' : beforeRed;
    const afterFull = afterRed == null ? '' : afterRed;
    const counts = countChanges(beforeRed, afterRed);
    entries.push({
      path: entry.path,
      status: entry.status,
      sources: entry.source,
      beforeSha256: entry.before == null ? '' : sha256(beforeFull),
      beforeBytes: entry.before == null ? 0 : byteLen(beforeFull),
      afterSha256: entry.after == null ? '' : sha256(afterFull),
      afterBytes: entry.after == null ? 0 : byteLen(afterFull),
      adds: counts.adds,
      dels: counts.dels,
      clipped: false,
    });
    if (entry.after !== null) {
      const beforeClip = beforeRed == null ? null : clip(beforeRed, FILE_CLIP);
      const afterClip = afterRed == null ? null : clip(afterRed, FILE_CLIP);
      if ((beforeRed && beforeRed.length > FILE_CLIP) || (afterRed && afterRed.length > FILE_CLIP)) {
        const e = entries[entries.length - 1];
        e.clipped = true;
      }
      diffParts.push(makeDiff(entry.path, beforeClip, afterClip));
    } else if (entry.edit) {
      const oldRed = REDACT.redactText(entry.edit.old, stats);
      const newRed = REDACT.redactText(entry.edit.new, stats);
      diffParts.push(makeDiff(entry.path, oldRed, newRed));
    }
  }
  for (const text of patchTexts) {
    const masked = REDACT.redactText(text, stats);
    if (!masked.trim()) continue;
    // Aynı dosya için ikinci kez tüm gövde yazılmasın: blok metni bütün olarak
    // eklenir, tekrarlanan yol başlığı zararsızdır.
    diffParts.push(masked);
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let diff = diffParts.filter(Boolean).join('\n');
  let patchClipped = false;
  if (diff.length > PATCH_CLIP) {
    diff = diff.slice(0, PATCH_CLIP) + CLIP_SUFFIX;
    patchClipped = true;
  }
  return {
    entries,
    snapshotFiles: snapshotFiles.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    diff,
    clipped: patchClipped,
  };
}

// sanitizeRaw — `--include-raw` bölümü de İKİLİ gövde taşımaz: görsel/ek
// dizileri ve çok büyük dizeler düşer; ham istem/cevap metni bilinçli olarak
// maskelenmez (manifest bunu etiketler).
function sanitizeRaw(value, depth, key) {
  const d = depth || 0;
  if (value == null) return value;
  if (typeof value === 'string') return value.length > 200000 ? value.slice(0, 200000) : value;
  if (typeof value !== 'object') return value;
  if (d >= 8) return '[derin]';
  if (Array.isArray(value)) return value.slice(0, 500).map((v) => sanitizeRaw(v, d + 1, key));
  const drop = new Set(['images', 'attachments', 'image', 'dataUrl', 'data_url', 'binary', 'base64']);
  const out = {};
  for (const k of Object.keys(value)) {
    if (drop.has(k)) continue;
    out[k] = sanitizeRaw(value[k], d + 1, k);
  }
  return out;
}

// rawEventOf — HAM bölümde bile sır DOSYASI içeriği taşınmaz: `patch`
// aracının metninden sır yollarına ait bloklar süzülür, sır dosyasına yazan
// çağrının gövdesi `[DIŞARIDA]` ile değiştirilir. Diğer istem/cevap metni
// bilinçli olarak maskelenmez (`--include-raw` etiketi budur).
function rawEventOf(ev) {
  const type = String((ev && ev.type) || '');
  const payload = ev && ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
  let next = payload;
  if (type === 'tool_call') {
    const name = String(payload.name || '');
    let args = null;
    if (typeof payload.arguments === 'string') {
      try { const got = JSON.parse(payload.arguments); if (got && typeof got === 'object') args = got; } catch { args = null; }
    } else if (payload.arguments && typeof payload.arguments === 'object') {
      args = Object.assign({}, payload.arguments);
    }
    if (args) {
      if (name === 'patch' && typeof args.patch_text === 'string') {
        args.patch_text = filterPatchText(args.patch_text, { secretPatchBlocks: 0 });
      }
      if ((name === 'write_file' || name === 'edit_file') && isSecretPath(args.path)) {
        args = { path: '[DIŞARIDA]', redacted: true, reason: 'sır dosyası içeriği HAM bölüme de girmez' };
      }
      next = Object.assign({}, payload, { arguments: JSON.stringify(args) });
    }
  }
  return {
    seq: Number(ev && ev.seq) || 0,
    type,
    payload: sanitizeRaw(next, 0, ''),
  };
}

function rawSectionOf(events) {
  const list = (Array.isArray(events) ? events : []).slice(0, RAW_EVENTS_MAX).map(rawEventOf);
  return {
    format: RAW_FORMAT,
    version: VERSION,
    note: 'HAM bölüm: yalnız --include-raw ile üretildi; sır desenleri maskelenmedi. Sır dosyası içeriği yine dışarıdadır.',
    events: list,
  };
}

function testsSectionOf(events, stats) {
  const calls = new Map();
  const results = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev) continue;
    const p = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    if (ev.type === 'tool_call') {
      const args = parseArgs(p);
      calls.set(String(p.id || ''), {
        name: String(p.name || ''),
        command: String(args.command == null ? '' : args.command),
      });
      continue;
    }
    if (ev.type !== 'tool_result') continue;
    if (!p.testResult || typeof p.testResult !== 'object' || Array.isArray(p.testResult)) continue;
    const call = calls.get(String(p.id || '')) || { name: String(p.name || ''), command: '' };
    const tr = REDACT.redactDeep(p.testResult, stats);
    results.push({
      id: String(p.id || ''),
      tool: REDACT.redactText(call.name, stats),
      command: REDACT.redactText(call.command, stats),
      output: clip(REDACT.redactText(p.output == null ? '' : p.output, stats), OUTPUT_CLIP),
      isError: p.is_error === true,
      testResult: tr,
    });
  }
  const totals = { results: results.length, testsRun: 0, passed: 0, failed: 0, skipped: 0, pass: 0, fail: 0, unverified: 0 };
  for (const r of results) {
    const tr = r.testResult || {};
    totals.testsRun += Number(tr.testsRun) || 0;
    totals.passed += Number(tr.passed) || 0;
    totals.failed += Number(tr.failed) || 0;
    totals.skipped += Number(tr.skipped) || 0;
    if (tr.evidence === 'pass') totals.pass += 1;
    else if (tr.evidence === 'fail') totals.fail += 1;
    else totals.unverified += 1;
  }
  return { results, totals };
}

function costOf(payload, stats) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const clean = REDACT.redactDeep(p, stats);
  // C05 sözleşme alanları önce; bilinmeyen alanlar da maskelenmiş olarak kalır
  // (paket harcama kaydını olduğu gibi inceleyebilsin).
  return clean;
}

function timingsSectionOf(events, stats) {
  let donePayload = null;
  const costs = [];
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev) continue;
    if (ev.type === 'done') donePayload = ev.payload && typeof ev.payload === 'object' ? ev.payload : null;
    else if (ev.type === 'cost') costs.push(costOf(ev.payload, stats));
  }
  const done = donePayload ? {
    reason: REDACT.redactText(String(donePayload.reason || ''), stats),
    steps: Number(donePayload.steps) || 0,
    toolCalls: Number(donePayload.tool_calls != null ? donePayload.tool_calls : donePayload.toolCalls) || 0,
    durationMs: Number(donePayload.duration_ms != null ? donePayload.duration_ms : donePayload.durationMs) || 0,
  } : null;
  const steps = RE.stepsOf(events).map((s) => Object.assign({}, s, {
    tool: REDACT.redactText(String(s.tool || ''), stats),
  }));
  const last = costs.length ? costs[costs.length - 1] : null;
  return {
    done,
    steps,
    costs,
    totals: last ? {
      usd: last.usd == null ? null : Number(last.usd),
      priced: last.priced === true,
      priceVersion: last.price_version || null,
      calls: Number(last.calls_total) || 0,
      unpriced: Number(last.unpriced_calls) || 0,
      pending: Number(last.pending_calls) || 0,
      budgetUsd: last.budget_usd == null ? null : Number(last.budget_usd),
      over: last.over === true,
    } : null,
  };
}

function runSectionOf(events, desc, stats) {
  const d = desc && typeof desc === 'object' ? desc : {};
  return {
    runId: REDACT.redactText(String(d.runId || ''), stats),
    chatId: REDACT.redactText(String(d.chatId || ''), stats),
    taskId: REDACT.redactText(String(d.taskId || ''), stats),
    rootRunId: REDACT.redactText(String(d.rootRunId || ''), stats),
    parentRunId: REDACT.redactText(String(d.parentRunId || ''), stats),
    attempt: Number(d.attempt) || 1,
    legacy: d.legacy === true,
    state: String(d.state || 'unknown'),
    reason: REDACT.redactText(String(d.reason || ''), stats),
    events: Number(d.events) || 0,
    steps: Array.isArray(d.steps) ? d.steps.length : 0,
    tools: Number(d.tools) || 0,
    parts: Number(d.parts) || 0,
    error: REDACT.redactText(String(d.error || ''), stats),
  };
}

function logSectionOf(logTail, stats) {
  const rows = Array.isArray(logTail) ? logTail.slice(-LOG_TAIL_MAX) : [];
  const lines = [];
  for (const row of rows) {
    if (typeof row === 'string') {
      lines.push(clip(REDACT.redactText(row, stats), LOG_LINE_MAX));
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const kind = String(row.kind || 'main').slice(0, 40);
    const text = clip(REDACT.redactText(row.text == null ? '' : row.text, stats), LOG_LINE_MAX);
    lines.push('[' + kind + '] ' + text);
  }
  return { lines };
}

// ── paket üretimi ─────────────────────────────────────────────────────────

function digestOf(records) {
  const sorted = records.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const basis = sorted.map((f) => [f.path, String(f.bytes), f.sha256].join('\u0000')).join('\n');
  return 'sha256-' + sha256(basis);
}

// buildBundle — SAF üretim (fs/ağ/model YOK). Girdi: koşu olayları ve isteğe
// bağlı anlık görüntüler/günlük. Dönen `files` göreli yol → metin haritasıdır;
// `writeBundle` bunu diske yazar.
function buildBundle(input) {
  const src = input && typeof input === 'object' ? input : {};
  const stats = REDACT.createStats();
  const warnings = [];
  const excluded = emptyExcluded();
  let events = Array.isArray(src.events) ? src.events.slice() : [];
  if (!events.length && typeof src.ledgerText === 'string' && src.ledgerText.trim()) {
    events = RE.parseLines(src.ledgerText).events;
  }
  const proj = RE.project(events);
  const desc = RE.describeRun(events, { project: proj });
  const meta = proj.meta || {};
  const includeRaw = src.includeRaw === true;

  const criteriaSec = criteriaSectionOf(meta, stats, warnings);
  const evidenceSec = evidenceSectionOf(meta, stats, warnings);
  const changeSec = collectChanges(events, src.snapshots, stats, warnings, excluded);
  const testsSec = testsSectionOf(events, stats);
  const timingsSec = timingsSectionOf(events, stats);
  const runSec = runSectionOf(events, desc, stats);
  const hasLogs = Array.isArray(src.logTail) && src.logTail.length > 0;
  const logSec = hasLogs ? logSectionOf(src.logTail, stats) : null;

  const files = {};
  // Bölümler yazılmadan ÖNCE derin redaksiyondan geçer: serbest metin taşıyan
  // her alan (ölçüt metni, artifactRef, yol adları, test komutu) tek modülden
  // maskelenir. `patch.diff` kendi üretiminde zaten maskelendi; HAM bölüm
  // bilinçli olarak maskelenmez ve manifest'te etiketlenir.
  files['criteria.json'] = stableJson(REDACT.redactDeep(criteriaSec, stats));
  files['evidence.json'] = stableJson(REDACT.redactDeep(evidenceSec, stats));
  files['files.json'] = stableJson(REDACT.redactDeep({
    files: changeSec.entries,
    snapshots: changeSec.snapshotFiles,
    excluded: {
      secretFiles: excluded.secretFiles,
      binaryFiles: excluded.binaryFiles,
      attachmentFiles: excluded.attachmentFiles,
      secretPatchBlocks: excluded.secretPatchBlocks,
    },
  }, stats));
  files['patch.diff'] = changeSec.diff.endsWith('\n') ? changeSec.diff : changeSec.diff + (changeSec.diff ? '\n' : '');
  files['tests.json'] = stableJson(REDACT.redactDeep(testsSec, stats));
  files['timings.json'] = stableJson(REDACT.redactDeep(timingsSec, stats));
  files['run.json'] = stableJson(REDACT.redactDeep(runSec, stats));
  if (logSec) files['logs.json'] = stableJson(logSec);
  if (includeRaw) files['raw/transcript.json'] = stableJson(rawSectionOf(events));

  const records = Object.keys(files).sort().map((p) => ({
    path: p,
    bytes: byteLen(files[p]),
    sha256: sha256(files[p]),
  }));
  const bundleDigest = digestOf(records);
  const now = Number(src.now);
  let generatedAt = '';
  try {
    generatedAt = new Date(Number.isFinite(now) && now > 0 ? now : Date.now()).toISOString();
  } catch { generatedAt = ''; }
  const manifest = {
    format: FORMAT,
    version: VERSION,
    generatedAt,
    digestBasis: 'sha256(path NUL bytes NUL sha256, yola göre sıralı); zaman damgası tabanda YOK',
    bundleDigest,
    run: {
      runId: REDACT.redactText(String(runSec.runId || ''), stats),
      chatId: REDACT.redactText(String(runSec.chatId || ''), stats),
      taskId: REDACT.redactText(String(runSec.taskId || ''), stats),
      rootRunId: REDACT.redactText(String(runSec.rootRunId || ''), stats),
      attempt: runSec.attempt,
    },
    includeRaw,
    redactions: Number(stats.redactions) || 0,
    files: records,
    sections: sectionList({ includeRaw, logs: hasLogs }),
    notes: [
      'Paket çevrimdışıdır: okuyucu model/ağ çağırmaz.',
      'Özet bütünlük sağlar; kriptografik imza değildir.',
      includeRaw
        ? 'raw/transcript.json HAM bölümdür (maskesiz); --include-raw olmadan üretilmez.'
        : 'Ham istem/cevap, ekler ve sır dosyaları varsayılan olarak dışarıdadır.',
    ],
  };
  return {
    ok: true,
    manifest,
    files,
    digest: bundleDigest,
    redactions: manifest.redactions,
    excluded,
    warnings,
    stats,
  };
}

function bundleToJson(built) {
  if (!built || built.ok === false) return null;
  return { manifest: built.manifest, files: built.files };
}

// writeBundle — paketi dizine yazar (manifest EN SON; yarım paket manifest'siz
// kalır ve okuyucu onu geçersiz sayar). Dosya sistemi enjekte edilebilir:
// denetim gerçek diske yazmadan da çağırabilir.
function writeBundle(input, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  let fs = o.fs;
  let path = o.path;
  try {
    if (!fs) fs = require('node:fs');
    if (!path) path = require('node:path');
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
  const outDir = String((input && input.outDir) || o.outDir || '');
  if (!outDir || typeof outDir !== 'string' || !path.isAbsolute(outDir)) {
    return { ok: false, error: 'mutlak çıktı yolu gerekli' };
  }
  const built = buildBundle(input);
  if (!built.ok) return built;
  const root = path.resolve(outDir);
  try {
    fs.mkdirSync(root, { recursive: true });
    for (const rel of Object.keys(built.files).sort()) {
      const full = path.join(root, ...rel.split('/'));
      if (full !== root && !full.startsWith(root + path.sep)) {
        return { ok: false, error: 'paket yolu çıktı dizininin dışında: ' + rel };
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      const tmp = full + '.tmp';
      fs.writeFileSync(tmp, built.files[rel], { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, full);
    }
    const manifestPath = path.join(root, MANIFEST);
    const manifestBody = stableJson(built.manifest);
    const tmp = manifestPath + '.tmp';
    fs.writeFileSync(tmp, manifestBody, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, manifestPath);
    return {
      ok: true,
      dir: root,
      digest: built.digest,
      redactions: built.redactions,
      files: built.manifest.files.slice(),
      manifest: built.manifest,
      excluded: built.excluded,
      warnings: built.warnings,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

module.exports = {
  FORMAT,
  RAW_FORMAT,
  VERSION,
  MANIFEST,
  PATCH_CLIP,
  OUTPUT_CLIP,
  FILE_CLIP,
  isSecretPath,
  isAttachmentPath,
  looksBinary,
  makeDiff,
  countChanges,
  filterPatchText,
  canon,
  stableJson,
  digestOf,
  buildBundle,
  bundleToJson,
  writeBundle,
};
