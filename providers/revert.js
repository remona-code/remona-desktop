// reMona — "bu noktaya sıfırla" (ANA SÜREÇ, dosya yanı).
//
// ajan döngüsü oturum geri almasının (packages/core/src/session/revert.ts) eşi:
// her coder koşusu değişim öncesi dosya içeriklerini kaydeder; kullanıcı bir
// yanıtı işaretleyip "bu noktaya sıfırla" derse o noktadan SONRAKİ koşuların
// dokunduğu her dosya, bu ilk dokunuşun ÖNCESİ haline döndürülür (sınırın
// kendi işi korunur — ajan döngüsü plan() aynısı) ve sohbet arayüzde o noktaya
// kırpılır (kırpma renderer tarafındadır).
//
// YİNELENEBİLİRLİK (ajan döngüsü clear() karşılığı — bu modülün ikinci yarısı):
// geri alma artık YIKICI değil. Uygulamadan ÖNCE (a) planlanan her dosyanın
// O ANKİ içeriği ve (b) silinecek sonraki kayıtların kendisi `redo/` altına
// kaydedilir. `revert:<turnId>` çağrısı geri alır; `redo:<turnId>` çağrısı
// ikisini de yerine koyar — yani undo→redo→undo zinciri tutarlıdır
// (ajan döngüsü "tekrar stage etmek sınırı kaydırır ama ORİJİNAL snapshot'ı
// yeniden kullanır" kuralının eşi). `redo:` kaydı yoksa çağrı hata vermez,
// `{empty:true}` döner: "yinelenecek bir şey yok" sessiz bir yazma değil,
// AÇIK bir sonuçtur.
//
// Yerleşim: `<çalışma alanı>/.remona/snapshots/<chatId>/<runId>.json` (bellek/
// beceri/MCP ile aynı katman — depoyla gezer, yerelde kalır) ve yineleme
// kaydı aynı sohbet klasörünün `redo/` alt klasöründe. `redo/` bir ALT
// KLASÖRDÜR, çünkü `listRunSnapshots`/`revertToSnapshot` sohbet klasörünü
// readdir edip yalnız `.json` DOSYALARINI okur — alt klasör oraya sızmaz.
// Dosya: {version, chatId, turnId, at, files: {göreliYol: içerik|null}}.
// `null` = koşu başında dosya yoktu (geri alırken silinir); yineleme kaydı
// ayrıca `records` taşır (silinecek kayıtların ham hâli).
//
// B10 — ÖNİZLEME VE ÇAKIŞMA KORUMASI: geri alma artık kör yazmaz. Aynı
// `snapshot_id` alanı iki ek anlam kazanır (ayrı uç AÇILMADI; `redo:` öneki
// kuralının devamı):
//   · `preview:<turnId>` — SALT OKUR plan döner (providers/revert-preview.js);
//     hiçbir dosya yazılmaz, hiçbir anlık görüntü silinmez,
//   · `apply:<turnId>?files=<url-kodlu satır listesi>` — kullanıcının
//     AÇIKÇA seçtiği çakışma/ikili/eksik dosyalar da uygulanır. Öneksiz
//     çağrı yalnız `clean`/`created`/`deleted` sınıflarını yazar; çakışma,
//     ikili ve eksik dosyalar VARSAYILAN OLARAK KORUNUR (`skipped`ta listelenir).
// Geçit sözleşmesi değişmedi (providers/gateway.js dondurulmuş): önizleme
// yanıtı `restored` alanında plan nesnesi olarak taşınır — nesnenin `length`
// alanı eski `restored.length` günlüğünü bozmaz.
//
// Sınırlar: yalnız write_file/edit_file hedefleri izlenir (bash'ın
// dokundukları kapsanmaz — önizleme bunları `external` listesinde gösterir);
// dosya başına 1 MiB, koşu başına 200 dosya, geri alma başına 500 dosya
// tavanlıdır. Kimlikler dosya adı güvenli karakterlerle sınırlıdır (yol
// kaçışı reddedilir).
'use strict';

const fs = require('fs');
const path = require('path');
const appdir = require('./appdir');
const patchDiff = require('./patch');
const revertPreview = require('./revert-preview');

const SNAPSHOT_DIRNAME = path.join(appdir.APP_DIR, 'snapshots');
// Yineleme kaydı aynı sohbet klasöründe ayrı bir alt klasörde durur: sohbet
// klasörünün düz `.json` listesi (koşu kayıtları) ondan etkilenmez.
const REDO_DIRNAME = 'redo';
// snapshot_id öneki. Önek GEREKLİ: ağ geçidi `/v1/agent/revert` gövdesinde
// yalnız {workspace, chat_id, snapshot_id, conversation_only} taşır ve
// snapshot_id'yi olduğu gibi buraya geçirir — yineleme bu yüzden ayrı bir uç
// değil, AYNI ucun ikinci anlamıdır (bg. git'in `blob:`/`tree:` ad alanları).
const REDO_PREFIX = 'redo:';
const PREVIEW_PREFIX = 'preview:';
const APPLY_PREFIX = 'apply:';
const FILE_MAX_BYTES = 1024 * 1024;
const RUN_MAX_FILES = 200;
const REVERT_MAX_FILES = 500;
const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;

function safeId(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === '.' || s === '..' || !ID_RE.test(s)) return '';
  return s;
}

// parseSnapshotId — "redo:<turnId>" → {redo:true, id}, "preview:<turnId>" →
// {preview:true, id}, "apply:<turnId>?files=<liste>" → {apply:true, id, files}.
// Aksi hâlde {redo:false, id}. `files` yüzde-kodlu satır listesidir: arayüz
// seçimi geçidin (dondurulmuş) gövde alanlarından geçirebilmek için kimliğe
// gömülür; her yol yine plandan doğrulanır.
function parseSnapshotId(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (s.startsWith(REDO_PREFIX)) return { redo: true, id: s.slice(REDO_PREFIX.length).trim() };
  if (s.startsWith(PREVIEW_PREFIX)) return { redo: false, preview: true, id: s.slice(PREVIEW_PREFIX.length).trim() };
  if (s.startsWith(APPLY_PREFIX)) {
    const rest = s.slice(APPLY_PREFIX.length);
    const q = rest.indexOf('?');
    const id = (q < 0 ? rest : rest.slice(0, q)).trim();
    let files = null;
    if (q >= 0) {
      try {
        const got = new URLSearchParams(rest.slice(q + 1)).get('files');
        if (got != null) files = String(got).split('\n').map((x) => x.trim()).filter(Boolean);
      } catch { files = null; }
    }
    return { redo: false, apply: true, id, files };
  }
  return { redo: false, id: s };
}

function snapshotDir(workspace) {
  appdir.adoptWorkspace(workspace);
  return path.join(String(workspace || ''), SNAPSHOT_DIRNAME);
}

function chatDir(workspace, chatId) {
  const id = safeId(chatId);
  if (!id) throw new Error('geçersiz chat_id');
  return path.join(snapshotDir(workspace), id);
}

function redoDir(workspace, chatId) {
  return path.join(chatDir(workspace, chatId), REDO_DIRNAME);
}

// withinWorkspace — geri yazılacak yolun kök dışına kaçmadığının denetimi.
function withinWorkspace(workspace, rel) {
  const root = path.resolve(String(workspace || ''));
  const abs = path.resolve(root, String(rel || ''));
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new Error(`yol çalışma alanının dışında: ${rel}`);
  }
  return abs;
}

// cleanFiles — bir haritayı yazılabilir hâle getirir: göreli yol (eğik çizgi
// tek), kök içi, tavan aşılmamış. Her iki kayıt türü de aynı süzgeçten geçer.
function cleanFiles(workspace, filesMap, limit) {
  const files = {};
  let count = 0;
  if (!(filesMap instanceof Map)) return files;
  for (const [rel, content] of filesMap) {
    if (count >= limit) break;
    const key = String(rel || '').replace(/\\/g, '/');
    if (!key || key.startsWith('..')) continue;
    try { withinWorkspace(workspace, key); } catch { continue; }
    if (typeof content === 'string' && Buffer.byteLength(content, 'utf8') > FILE_MAX_BYTES) continue;
    files[key] = typeof content === 'string' ? content : null;
    count++;
  }
  return files;
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
  fs.renameSync(tmp, file);
}

// saveRunSnapshots — koşu bitiminde anlık görüntü kalıcılaşır. Boş harita
// yazılmaz (dosya oluşmaz). Döner: {file, count} ya da null.
function saveRunSnapshots(workspace, chatId, turnId, filesMap) {
  const cid = safeId(chatId);
  const tid = safeId(turnId);
  if (!cid || !tid) return null;
  const files = cleanFiles(workspace, filesMap, RUN_MAX_FILES);
  const count = Object.keys(files).length;
  if (!count) return null;
  const file = path.join(chatDir(workspace, cid), tid + '.json');
  writeJsonAtomic(file, { version: 1, chatId: cid, turnId: tid, at: Date.now(), files });
  return { file, count };
}

// saveRedoSnapshot — geri almadan ÖNCEKİ durumu saklar: `files` = planlanan
// yolların o anki içeriği, `records` = silinecek sonraki kayıtların ham hâli
// ({dosyaAdı: kayıt}). Böylece yineleme hem dosyaları hem kayıt zincirini geri
// koyar; zincir olmadan redo sonrası ikinci bir geri alma boş plan üretirdi.
function saveRedoSnapshot(workspace, chatId, turnId, filesMap, records, binaryMap) {
  const cid = safeId(chatId);
  const tid = safeId(turnId);
  if (!cid || !tid) return null;
  const files = cleanFiles(workspace, filesMap, REVERT_MAX_FILES);
  const recs = {};
  if (records && typeof records === 'object') {
    for (const [name, j] of Object.entries(records)) {
      if (!/^[A-Za-z0-9_.-]{1,128}\.json$/.test(name)) continue;
      recs[name] = j;
    }
  }
  // İkili dosyalar metin haritasına KONMAZ: utf8'e çevirmek baytları
  // bozardı. Base64 ayrı alanda taşınır; eski yineleme kayıtlarında alan yok.
  const binary = {};
  if (binaryMap instanceof Map) {
    let n = 0;
    for (const [rel, b64] of binaryMap) {
      if (n >= REVERT_MAX_FILES) break;
      const key = String(rel || '').replace(/\\/g, '/');
      if (!key || key.startsWith('..')) continue;
      try { withinWorkspace(workspace, key); } catch { continue; }
      if (typeof b64 !== 'string' || b64.length > Math.ceil(FILE_MAX_BYTES * 4 / 3) + 8) continue;
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) continue;
      binary[key] = b64;
      n++;
    }
  }
  if (!Object.keys(files).length && !Object.keys(recs).length && !Object.keys(binary).length) return null;
  const file = path.join(redoDir(workspace, cid), tid + '.json');
  writeJsonAtomic(file, {
    version: 1,
    chatId: cid,
    turnId: tid,
    at: Date.now(),
    files,
    records: recs,
    ...(Object.keys(binary).length ? { binary } : {}),
  });
  return { file, count: Object.keys(files).length, binary: Object.keys(binary).length, records: Object.keys(recs).length };
}

// clearRedoSnapshots — aynı sohbette TAZE bir geri alma yapıldığında eski
// yineleme kayıtları geçersizdir (dosya durumu artık başka): korunan tek
// kayıt yeni olandır. Sohbet başına en fazla bir yineleme kaydı kalır.
function clearRedoSnapshots(workspace, chatId, keepTurnId) {
  const cid = safeId(chatId);
  if (!cid) return;
  const dir = redoDir(workspace, cid);
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;
    if (keepTurnId && e.name === keepTurnId + '.json') continue;
    try { fs.unlinkSync(path.join(dir, e.name)); } catch { /* yoksay */ }
  }
}

// listRunSnapshots — sohbetin kayıtları (at artan).
function listRunSnapshots(workspace, chatId) {
  const out = [];
  let dir = '';
  try { dir = chatDir(workspace, chatId); } catch { return out; }
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.json')) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, e.name), 'utf8'));
      if (!j || typeof j !== 'object' || !j.files || typeof j.files !== 'object') continue;
      out.push({ turnId: String(j.turnId || e.name.replace(/\.json$/, '')), at: Number(j.at) || 0, files: Object.keys(j.files) });
    } catch { /* bozuk kayıt atlanır */ }
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

// applyFiles — haritayı çalışma alanına birebir yazar: içerik → yaz, `null` →
// sil. Döner: yazılan/silinen yolların sıralı listesi (yazılamayan atlanır ama
// listede görünür: kullanıcı "geri yüklendi" sanmasın).
function applyFiles(workspace, files, limit) {
  const restored = [];
  let n = 0;
  for (const [rel, content] of Object.entries(files)) {
    if (n >= limit) break;
    n++;
    let abs = '';
    try { abs = withinWorkspace(workspace, rel); } catch { continue; }
    try {
      if (content === null) {
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
      } else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
      }
      restored.push(rel);
    } catch { /* yazılamayan atlanır */ }
  }
  restored.sort();
  return restored;
}

// captureCurrent — planlanan her yolun ŞU ANKİ içeriği (yoksa null). Okunamayan
// ya da tavanı aşan dosya haritaya girmez ve `skipped` sayılır: yineleme o
// dosyayı geri getiremez, ama uydurma içerik de yazmaz.
function captureCurrent(workspace, rels) {
  const files = new Map();
  const binary = new Map();
  let skipped = 0;
  for (const rel of rels) {
    let abs = '';
    try { abs = withinWorkspace(workspace, rel); } catch { skipped++; continue; }
    try {
      if (!fs.existsSync(abs)) { files.set(rel, null); continue; }
      // Düzenli dosya DEĞİL (dizin/bağlantı): yineleme bu yolu yazmaz —
      // bağlantı üzerinden kök dışına yazma riski kapalı kalır.
      if (!fs.lstatSync(abs).isFile()) { skipped++; continue; }
      const buf = fs.readFileSync(abs);
      if (buf.length > FILE_MAX_BYTES) { skipped++; continue; }
      // İkili içerik base64 ayrı haritada: yineleme baytları birebir geri
      // koyar, metin sanıp utf8'e çevirmez.
      if (revertPreview.isBinaryBuffer(buf)) { binary.set(rel, buf.toString('base64')); continue; }
      files.set(rel, buf.toString('utf8'));
    } catch { skipped++; }
  }
  return { files, binary, skipped };
}

// redoRevert — geri almayı geri alır (ajan döngüsü clear()): dosyalar revert
// ÖNCESİ hâline döner, silinen kayıtlar zincire geri konur, yineleme kaydı
// tükenir. Kayıt yoksa `{empty:true}` döner (sessiz başarı YOK).
function redoRevert(workspace, chatId, turnId) {
  const cid = safeId(chatId);
  const tid = safeId(turnId);
  if (!cid || !tid) throw new Error('geçersiz chat_id ya da snapshot_id');
  const file = path.join(redoDir(workspace, cid), tid + '.json');
  let j = null;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* yok */ }
  if (!j || typeof j !== 'object' || (!j.files && !j.records)) {
    // HATA, boş başarı DEĞİL: ağ geçidi yanıtta yalnız {ok, restored,
    // deletedSnapshots} taşır, yani "kayıt yok" hâlini `restored: []`dan
    // ayırt edemez. Kullanıcı "geri geldi" sanmasın diye açıkça düşer.
    throw new Error('yinelenecek geri alma kaydı yok (geri alma kesinleşmiş ya da başka bir istemci tüketmiş olabilir)');
  }
  const restored = applyFiles(workspace, j.files && typeof j.files === 'object' ? j.files : {}, REVERT_MAX_FILES);
  // İkili dosyalar base64 alanından BAYT olarak geri yazılır (metin haritasına
  // karıştırılmaz; bkz. saveRedoSnapshot gerekçesi).
  if (j.binary && typeof j.binary === 'object') {
    let n = 0;
    for (const [rel, b64] of Object.entries(j.binary)) {
      if (n >= REVERT_MAX_FILES) break;
      let abs = '';
      try { abs = withinWorkspace(workspace, rel); } catch { continue; }
      if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) continue;
      try {
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > FILE_MAX_BYTES) continue;
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, buf);
        restored.push(String(rel).replace(/\\/g, '/'));
        n++;
      } catch { /* yazılamayan atlanır */ }
    }
    restored.sort();
  }
  // Kayıt zinciri geri: silinen sonraki kayıtlar aynı adla geri yazılır, yoksa
  // redo sonrası ikinci bir "bu noktaya sıfırla" boş plan üretirdi.
  let recordsBack = 0;
  if (j.records && typeof j.records === 'object') {
    const dir = chatDir(workspace, cid);
    for (const [name, rec] of Object.entries(j.records)) {
      if (!/^[A-Za-z0-9_.-]{1,128}\.json$/.test(name)) continue;
      try {
        writeJsonAtomic(path.join(dir, name), rec);
        recordsBack++;
      } catch { /* yoksay */ }
    }
  }
  try { fs.unlinkSync(file); } catch { /* yoksay */ }
  return { restored, deletedSnapshots: 0, recordsRestored: recordsBack, empty: false };
}

// revertToSnapshot — sınır koşunun SONRASINDAKİ her değişimi geri alır:
// sonraki kayıtlarda geçen her dosya, İLK dokunuşun öncesi haline döner
// (sınırın kendi değişikliği korunur; ajan döngüsü plan() kuralı). Sonraki kayıt
// dosyaları silinir. `snapshot_id` "redo:" önekliyse geri alma değil YİNELEME
// yapılır (bkz. redoRevert); "preview:" önekliyse SALT OKUR plan döner;
// "apply:<id>?files=…" ise kullanıcının seçtiği korumalı dosyalar da yazılır.
//
// B10 kuralı: varsayılan uygulama yalnız `clean`/`created`/`deleted` sınıflarını
// yazar. `conflict` (koşudan sonra değişmiş), `binary` ve `missing` dosyalar
// AÇIKÇA seçilmedikçe DOKUNULMAZ ve `skipped`ta raporlanır. Böylece sonradan
// düzenlenmiş kullanıcı satırı sessizce silinmez.
//
// Döner: {restored, deletedSnapshots, redo, redoSkipped, skipped, applied,
// protected, planSummary} — `redo` true ise aynı snapshot_id "redo:" önekiyle
// çağrılarak durum geri getirilebilir. İkinci uygulama boş plandır (idempotent).
function revertToSnapshot(workspace, chatId, turnId, opts = {}) {
  const parsed = parseSnapshotId(turnId);
  if (parsed.redo) return redoRevert(workspace, chatId, parsed.id);
  const conversationOnly = Boolean(opts && opts.conversationOnly === true);
  const cid = safeId(chatId);
  const requestedId = parsed.preview || parsed.apply ? parsed.id : turnId;
  const tid = safeId(requestedId);
  if (!cid || !tid) throw new Error('geçersiz chat_id ya da snapshot_id');

  // `preview:` — hiçbir şey yazılmaz, hiçbir kayıt silinmez. Geçit yanıtı
  // yalnız restored/deletedSnapshots taşıdığı için plan `restored` nesnesine
  // sarılır; `length` alanı eski günlük satırını bozmaz.
  if (parsed.preview) {
    const p = revertPreview.previewRevert({ workspace, chatId: cid, turnId: tid });
    return {
      ...p,
      restored: Object.assign({ length: p.files.length, preview: true }, p),
      deletedSnapshots: p.laterSnapshots,
    };
  }

  let plan = null;
  try {
    plan = revertPreview.buildRevertPlan({
      workspace,
      chatId: cid,
      turnId: tid,
      conversationOnly,
      withDiff: false,
      withExternal: false,
    });
  } catch (e) {
    if (conversationOnly && /anlık görüntü bulunamadı/.test(String((e && e.message) || e))) {
      return { restored: [], deletedSnapshots: 0, conversationOnly: true };
    }
    throw e;
  }

  // Kullanıcı seçimi: yalnız planda GERÇEKTEN olan yollar kabul edilir (yol
  // kaçışı ve uydurma ad reddedilir). Kaynak: `apply:…?files=` ya da doğrudan
  // API çağrısındaki `opts.files`.
  const requested = parsed.apply && Array.isArray(parsed.files) ? parsed.files : opts.files;
  const chosen = new Set();
  const rejected = [];
  if (Array.isArray(requested)) {
    const known = new Set(plan.files.map((f) => f.path));
    for (const raw of requested) {
      const key = revertPreview.normalizeKey(workspace, raw);
      if (key && known.has(key)) chosen.add(key);
      else rejected.push(String(raw));
    }
  }

  const laterFiles = plan.later.map((r) => r.name);
  const laterRecords = {};
  for (const rec of plan.later) laterRecords[rec.name] = rec.raw;

  // Uygulamadan ÖNCE: şu anki hâl (metin + ikili) + silinecek kayıtlar
  // yineleme için saklanır. Yineleme, seçilmeyen dosyaların içeriğini de
  // korur; ikinci uygulama zaten yazmaz.
  let redoSkipped = 0;
  if (laterFiles.length) {
    const captured = conversationOnly
      ? { files: new Map(), binary: new Map(), skipped: 0 }
      : captureCurrent(workspace, plan.files.map((f) => f.path));
    redoSkipped = captured.skipped;
    saveRedoSnapshot(workspace, cid, tid, captured.files, laterRecords, captured.binary);
    clearRedoSnapshots(workspace, cid, tid);
  }

  const writeMap = {};
  const skipped = [];
  for (const f of plan.files) {
    const allowed = f.safe || chosen.has(f.path);
    if (!allowed) { skipped.push({ path: f.path, status: f.status }); continue; }
    if (conversationOnly) continue;
    writeMap[f.path] = f.targetContent;
  }
  const restored = conversationOnly ? [] : applyFiles(workspace, writeMap, REVERT_MAX_FILES);
  for (const name of laterFiles) {
    try { fs.unlinkSync(path.join(chatDir(workspace, cid), name)); } catch { /* yoksay */ }
  }
  return {
    restored,
    deletedSnapshots: laterFiles.length,
    redo: laterFiles.length > 0,
    redoSkipped,
    skipped,
    rejected,
    applied: restored.length,
    protected: skipped.length,
    planSummary: plan.summary,
    ...(conversationOnly ? { conversationOnly: true } : {}),
  };
}

// ── satır farkı sayacı ───────────────────────────────────────────────────────
// Koşu alt bilgisi ("değişen dosyalar") her dosyanın yanında +eklenen/−silinen
// satır sayısını yazar. Sayı GERÇEK önce/sonra içeriğinden çıkar: anlık görüntü
// zaten elimizde.
//
// Sayaç BURADA YENİDEN YAZILMAZ: tek uygulama `patch.js`tedir ve araç
// satırındaki +/− rozeti de onu kullanır. Ayrı uygulamalar aynı dosya için iki
// farklı sayı üretiyordu (biri baş/son kırpıp aradaki bloğu sayıyor, diğeri
// LCS) — kullanıcı aynı koşuda üstte +11/−11, altta +2/−2 görüyordu.
// Ad alanı farkı tarihseldir: bu modül {add, del}, `patch.js` {adds, dels}
// döndürür (çağıranlar kendi sözleşmesini korur).
const LCS_CELL_BUDGET = patchDiff.DIFF_CELL_BUDGET;

function diffStats(before, after) {
  const s = patchDiff.diffStats(before, after);
  return { add: s.adds, del: s.dels };
}

module.exports = {
  SNAPSHOT_DIRNAME,
  REDO_DIRNAME,
  REDO_PREFIX,
  PREVIEW_PREFIX,
  APPLY_PREFIX,
  LCS_CELL_BUDGET,
  parseSnapshotId,
  saveRunSnapshots,
  saveRedoSnapshot,
  listRunSnapshots,
  redoRevert,
  // B10: salt okur önizleme (revert-preview.js) — arayüz/CLI yüzeyi.
  previewRevert: revertPreview.previewRevert,
  revertToSnapshot,
  diffStats,
};
