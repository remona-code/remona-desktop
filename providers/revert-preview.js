// reMona — "bu noktaya sıfırla" ÖNİZLEMESİ (B10, ANA SÜREÇ).
//
// NEDEN: `providers/revert.js` geri almayı yıkıcı olmayan (redo) hâle getirdi,
// ama yine de KÖR yazıyordu: kullanıcı ajan koşusundan SONRA bir satırı elle
// düzenlediyse geri alma o satırı sessizce siliyordu. B10'un kabul ölçütü net:
// "Sonradan düzenlenmiş kullanıcı satırı silinmez. Çakışma, ikili dosya ve
// geri alınamaz dış eylem ayrı listelenir."
//
// ÇÖZÜM: geri alma artık iki aşamalı. `previewRevert` SALT OKUR bir plan üretir:
// planlanan her dosya için hedef (sınır öncesi içerik), koşunun ürettiği içerik
// (defterden yeniden kurulur) ve ŞU ANKİ içerik karşılaştırılır. Dosya
// sınıfları:
//   · `clean`    — şu anki içerik koşunun ürettiğiyle aynı; hedefe dönmek güvenli
//   · `conflict` — koşudan SONRA değişmiş (kullanıcı ya da başka araç); satır
//                  farkı listelenir, varsayılan uygulama DOKUNMAZ
//   · `binary`   — metin değil (NUL ya da geçersiz UTF-8); ayrı liste, satır
//                  birleştirme yok, varsayılan dokunmaz
//   · `created`  — dosya koşuda oluştu; koşu çıktısıyla aynıysa silinir
//   · `deleted`  — dosyayı koşu sildi; hâlâ yoksa hedef geri getirilir
//   · `missing`  — dosya koşudan SONRA kayboldu; varsayılan yeniden oluşturmaz
//   · `external` — dosya anlık görüntüsü olmayan dış etki (kurulum, ağ çağrısı,
//                  tarayıcı/bilgisayar eylemi, MCP); "geri alınamaz dış eylem"
//
// KOŞU ÇIKTISI NEREDEN: anlık görüntü yalnız ÖNCEKİ içeriği saklar. Bir dosyanın
// koşudan sonraki hâli, o koşunun KALICI OLAY DEFTERİNDEN (B01/B02:
// `.remona/runs/<chat>/<run>.jsonl`) yeniden kurulur: başarılı `write_file`
// gövdeleri, `edit_file` eski→yeni metinleri ve `patch` yamaları. Defter yoksa
// (B02 öncesi eski kayıt) içerik doğrulanamaz: dosya `clean` sayılır ama
// `verified:false` taşır — eski davranış korunur, sınır açıkça belgelenir.
//
// YAZMA YOK: bu modül yalnız okur (readdir/readFile/stat). `revert.js` planı
// uygular. Böylece "önizleme hiçbir şey yazmaz" iddiası testle kanıtlanabilir.
//
// Sınırlar: dosya başına 1 MiB, geri alma başına 500 dosya (revert.js ile aynı
// tavanlar). Bayt karşılaştırması yalnız metin dosyalarında satır farkı üretir;
// ikili dosyada yalnız varlık/boyut. Kimlikler dosya adı güvenli karakterlerle
// sınırlıdır.
'use strict';

const fs = require('fs');
const path = require('path');
const appdir = require('./appdir');
const patch = require('./patch');
const runEvents = require('./run-events');

// revert.js ile AYNI tavanlar (tek kaynak revert.js; burada salt-okuma eşi).
const SNAPSHOT_DIRNAME = path.join(appdir.APP_DIR, 'snapshots');
const FILE_MAX_BYTES = 1024 * 1024;
const PLAN_MAX_FILES = 500;
const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
// Dış eylem listesinin kullanıcıya görünen etiketi (i18n anahtarı da budur).
const EXTERNAL_LABEL = 'geri alınamaz dış eylem';
// Defteri okunamayan koşuda "koşu çıktısı" kanıtsızdır; yine de görünür not.
const NO_LEDGER_NOTE = 'koşu defteri yok — koşu çıktısı doğrulanamadı (B02 öncesi kayıt)';
// mtime güven penceresi: formatter/üretici dosyayı anlık görüntü YAZILMADAN
// önce değiştirir; `at` bu yazımdan SONRA damgalanır. Bu yüzden güven için
// `mtime <= at` yeterlidir ve EK PAY VERİLMEZ: pay, koşudan hemen sonra
// yapılan gerçek bir kullanıcı düzenlemesini "formatter farkı" sayıp sessizce
// ezme riski taşır (kabul ölçütü bunu yasaklar). Kaba çözünürlüklü dosya
// sistemlerinde (FAT/SMB, 1 sn) sınır belgelenmiştir.
const MTIME_TRUST_MS = 0;
const DIFF_ROW_MAX = 120;

function safeId(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s === '.' || s === '..' || !ID_RE.test(s)) return '';
  return s;
}

function snapshotRoot(workspace) {
  appdir.adoptWorkspace(workspace);
  return path.join(String(workspace || ''), SNAPSHOT_DIRNAME);
}

function chatDir(workspace, chatId) {
  const id = safeId(chatId);
  if (!id) throw new Error('geçersiz chat_id');
  return path.join(snapshotRoot(workspace), id);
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

// normalizeKey — anlık görüntü anahtarı: tek eğik çizgi, kök içi, kanonik.
function normalizeKey(workspace, raw) {
  let key = String(raw == null ? '' : raw).replace(/\\/g, '/').trim();
  if (!key) return '';
  try { key = path.posix.normalize(key); } catch { return ''; }
  if (!key || key === '.' || key.startsWith('../') || key.startsWith('/')) return '';
  try { withinWorkspace(workspace, key); } catch { return ''; }
  return key;
}

// relFromToolPath — araç argümanındaki yolu çalışma alanına göre çözer.
// Kök dışı ya da boş yol '' döner (o çağrı bu dosyayı etkilemez).
function relFromToolPath(workspace, raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const root = path.resolve(String(workspace || ''));
  let abs;
  try { abs = path.isAbsolute(s) ? path.resolve(s) : path.resolve(root, s); } catch { return ''; }
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return rel.replace(/\\/g, '/');
}

function readJson(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

// normalizeFiles — kayıttaki dosya haritası: yalnız kök içi göreli anahtarlar,
// yalnız string (koşu öncesi içerik) ya da null (dosya yoktu).
function normalizeFiles(workspace, files) {
  const out = {};
  if (!files || typeof files !== 'object') return out;
  for (const [raw, val] of Object.entries(files)) {
    const key = normalizeKey(workspace, raw);
    if (!key) continue;
    out[key] = typeof val === 'string' ? val : null;
  }
  return out;
}

// ── ikili metin denetimi ────────────────────────────────────────────────────
// NUL baytı ya da UTF-8 tur-gidiş uyuşmazlığı metin değildir. U+FFFD tek
// başına ikili sayılmaz: geçerli UTF-8'de kodlanan gerçek bir karakterdir.
function isBinaryBuffer(buf) {
  if (!buf || !buf.length) return false;
  if (buf.indexOf(0) >= 0) return true;
  const s = buf.toString('utf8');
  return Buffer.byteLength(s, 'utf8') !== buf.length || s.indexOf('\u0000') >= 0;
}

function isBinaryText(s) {
  if (typeof s !== 'string') return false;
  if (s.indexOf('\u0000') >= 0) return true;
  // Yalnız geçerli UTF-8: yalnız vekil (lone surrogate) taşıyan dizge yazılırken
  // U+FFFD'ye dönüşür — ikili say ve varsayılan dokunma.
  return Buffer.from(s, 'utf8').toString('utf8') !== s;
}

function bytesOf(s) {
  return typeof s === 'string' ? Buffer.byteLength(s, 'utf8') : 0;
}

// readCurrent — dosyanın şu anki hâli. Tavan üstü dosya ikili sayılır: satır
// farkı üretmek pahalı ve geri yazmak risklidir; varsayılan dokunulmaz.
function readCurrent(workspace, rel) {
  const abs = withinWorkspace(workspace, rel);
  let st = null;
  try { st = fs.lstatSync(abs); } catch { return { exists: false, content: null, binary: false, notFile: false, bytes: 0, mtimeMs: 0, note: '' }; }
  // Dizin/bağlantı: düzenli dosya DEĞİL. Bağlantı üzerinden kök dışına yazma
  // riski taşır → `binary` gibi korunur (varsayılan dokunmaz).
  if (!st.isFile()) return { exists: false, content: null, binary: false, notFile: true, bytes: 0, mtimeMs: Number(st.mtimeMs) || 0, note: 'dizin ya da bağlantı' };
  if (st.size > FILE_MAX_BYTES) return { exists: true, content: null, binary: true, bytes: st.size, mtimeMs: Number(st.mtimeMs) || 0, note: 'dosya boyutu tavanı aşıldı' };
  let buf = null;
  try { buf = fs.readFileSync(abs); } catch { return { exists: true, content: null, binary: true, bytes: st.size, mtimeMs: Number(st.mtimeMs) || 0, note: 'okunamadı' }; }
  if (isBinaryBuffer(buf)) return { exists: true, content: null, binary: true, bytes: buf.length, mtimeMs: Number(st.mtimeMs) || 0, note: '' };
  return { exists: true, content: buf.toString('utf8'), binary: false, bytes: buf.length, mtimeMs: Number(st.mtimeMs) || 0, note: '' };
}

// ── anlık görüntü kayıtları ─────────────────────────────────────────────────

// loadRange — sınır kaydı + ONDAN SONRAKİ (at artan) kayıtlar. revert.js'in
// plan kuralıyla birebir aynı: `at` eşitse sıra dosya adına düşer.
function loadRange(workspace, chatId, turnId) {
  const dir = chatDir(workspace, chatId);
  const boundaryFile = path.join(dir, turnId + '.json');
  const boundaryRaw = readJson(boundaryFile);
  if (!boundaryRaw || !boundaryRaw.files || typeof boundaryRaw.files !== 'object') return { dir, boundary: null, later: [] };
  const boundaryAt = Number(boundaryRaw.at) || 0;
  const boundary = {
    file: boundaryFile,
    at: boundaryAt,
    files: normalizeFiles(workspace, boundaryRaw.files),
  };
  const later = [];
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* yok */ }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.json') || e.name === turnId + '.json') continue;
    const j = readJson(path.join(dir, e.name));
    if (!j || !j.files || typeof j.files !== 'object') continue;
    const at = Number(j.at) || 0;
    if (at <= boundaryAt) continue;
    later.push({
      name: e.name,
      at,
      turnId: safeId(j.turnId) || e.name.replace(/\.json$/, ''),
      files: normalizeFiles(workspace, j.files),
      raw: j,
    });
  }
  later.sort((a, b) => a.at - b.at || String(a.name).localeCompare(String(b.name)));
  return { dir, boundary, later };
}

// ── defterden koşu çıktısı ──────────────────────────────────────────────────

const MUTATING_TOOLS = new Set(['write_file', 'edit_file', 'patch']);

function parseArgs(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const j = JSON.parse(String(raw == null ? '' : raw));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

// ledgerFor — bir koşunun başarılı dosya değiştiren çağrıları. `incomplete`
// true ise defterde mutasyon izi var ama sonucu eşleştirilemedi; simülasyon
// güvenilmez sayılır (uydurma içerik ÜRETİLMEZ).
function ledgerFor(workspace, chatId, runId, cache) {
  const key = String(chatId) + '\u0000' + String(runId);
  if (cache.has(key)) return cache.get(key);
  const out = { ok: false, ops: [], incomplete: false, events: [], at: 0, missing: true };
  if (!runId) { cache.set(key, out); return out; }
  const replay = runEvents.replay({ root: workspace, chatId, runId });
  if (replay.missing || !Array.isArray(replay.events) || !replay.events.length) {
    cache.set(key, out);
    return out;
  }
  const pending = new Map();
  const ops = [];
  let incomplete = false;
  for (const ev of replay.events) {
    const p = ev && ev.payload ? ev.payload : {};
    if (ev.type === 'tool_call') {
      const id = String(p.id || '');
      const name = String(p.name || '');
      if (!id) { if (MUTATING_TOOLS.has(name)) incomplete = true; continue; }
      pending.set(id, { seq: Number(ev.seq) || 0, at: Number(ev.at) || 0, id, name, args: parseArgs(p.arguments) });
      continue;
    }
    if (ev.type === 'tool_result') {
      const id = String(p.id || '');
      const call = id ? pending.get(id) : null;
      if (!call) continue;
      pending.delete(id);
      // Başarısız çağrı diske yazmadı: simülasyona girmez.
      if (p.is_error === true) continue;
      if (MUTATING_TOOLS.has(call.name)) {
        if (!call.args) incomplete = true;
        else ops.push(call);
      }
    }
  }
  for (const call of pending.values()) if (MUTATING_TOOLS.has(call.name)) incomplete = true;
  out.ok = true;
  out.missing = false;
  out.ops = ops;
  out.incomplete = incomplete;
  out.events = replay.events;
  out.at = replay.events.length ? Number(replay.events[0].at) || 0 : 0;
  cache.set(key, out);
  return out;
}

// applyEdit — edit_file semantiğinin ÖLÇÜLÜ eşi. Ajan aracı satır sonu
// normalizasyonu ve çapa eşleştirmesi de yapabilir; burada yalnız birebir
// eşleşme uygulanır. Tutmazsa `known:false` döner — tahmin yürütülmez.
function applyEdit(cur, args) {
  const oldS = String(args.old_string == null ? '' : args.old_string);
  const newS = String(args.new_string == null ? '' : args.new_string);
  if (!oldS || cur == null) return { ok: false };
  if (args.replace_all === true) {
    if (!cur.includes(oldS)) return { ok: false };
    return { ok: true, text: cur.split(oldS).join(newS) };
  }
  const i = cur.indexOf(oldS);
  if (i < 0) return { ok: false };
  return { ok: true, text: cur.slice(0, i) + newS + cur.slice(i + oldS.length) };
}

// applyPatchFor — `patch` çağrısının bu dosyaya dokunan bölümünü uygular.
// Taşıma (Move to) hedefi: eski yol silinir, yeni yolun içeriği buradan
// kestirilemez → yeni yol için `known:false`. Yama ayrıştırılamazsa bilinmez.
function applyPatchFor(workspace, args, cur, rel) {
  const parsed = patch.parsePatch(String(args && args.patch_text == null ? '' : args.patch_text));
  if (!parsed || !parsed.ok) return { ok: false };
  let text = cur;
  let touched = false;
  for (const op of parsed.ops) {
    const p = normalizeKey(workspace, op.path);
    if (!p) continue;
    if (op.movePath) {
      const mv = normalizeKey(workspace, op.movePath);
      if (p === rel || mv === rel) return { ok: false }; // hedef/çift yol belirsiz
    }
    if (p !== rel) continue;
    touched = true;
    if (op.type === 'delete') { text = null; continue; }
    if (op.type === 'add') {
      if (text != null) return { ok: false };
      const lines = op.chunks && op.chunks[0] && Array.isArray(op.chunks[0].lines) ? op.chunks[0].lines : [];
      text = patch.joinLines(lines) + (lines.length ? '\n' : '');
      continue;
    }
    const applied = text == null ? { ok: false } : patch.applyChunks(text, op.chunks);
    if (!applied || !applied.ok) return { ok: false };
    text = patch.joinLines(applied.lines);
  }
  if (!touched) return { ok: true, text: cur };
  return { ok: true, text };
}

// simulate — koşunun defterdeki dosya işlemlerini sırayla uygulayıp koşu
// SONRASI beklenen içeriği kurar. null = dosya yok.
function simulate(workspace, ops, rel, state) {
  let cur = state;
  let known = true;
  for (const op of ops || []) {
    if (op.name === 'write_file') {
      const p = relFromToolPath(workspace, op.args && (op.args.path != null ? op.args.path : op.args.file_path));
      if (p !== rel) continue;
      cur = String(op.args.content == null ? '' : op.args.content);
      continue;
    }
    if (op.name === 'edit_file') {
      const p = relFromToolPath(workspace, op.args && (op.args.path != null ? op.args.path : op.args.file_path));
      if (p !== rel) continue;
      const r = applyEdit(cur, op.args || {});
      if (!r.ok) { known = false; break; }
      cur = r.text;
      continue;
    }
    if (op.name === 'patch') {
      const r = applyPatchFor(workspace, op.args || {}, cur, rel);
      if (!r.ok) { known = false; break; }
      cur = r.text;
    }
  }
  return { text: cur, known };
}

// ── satır farkı ─────────────────────────────────────────────────────────────
// Küçük bir LCS: ortak baş/son kırpılır, kalan blok hücre tavanına sığıyorsa
// tam LCS, sığmıyorsa kaba "hepsi değişti" listesi. Satır farkı KULLANICIYA
// gösterilir; tavan aşılırsa dürüstçe kırpılır (sessiz yanlış eşleşme yok).

function splitText(s) {
  return String(s == null ? '' : s) === '' ? [] : patch.lines(s);
}

function lineRows(a, b) {
  const A = splitText(a);
  const B = splitText(b);
  let head = 0;
  const min = Math.min(A.length, B.length);
  while (head < min && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < min - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const ar = A.slice(head, A.length - tail);
  const br = B.slice(head, B.length - tail);
  const rows = [];
  for (let i = 0; i < head; i++) rows.push({ op: ' ', text: A[i] });
  if (ar.length * br.length <= patch.DIFF_CELL_BUDGET) {
    const n = ar.length;
    const m = br.length;
    const W = m + 1;
    const dp = new Uint32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i * W + j] = ar[i] === br[j]
          ? dp[(i + 1) * W + j + 1] + 1
          : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (ar[i] === br[j]) { rows.push({ op: ' ', text: ar[i] }); i++; j++; }
      else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) { rows.push({ op: '-', text: ar[i] }); i++; }
      else { rows.push({ op: '+', text: br[j] }); j++; }
    }
    while (i < n) { rows.push({ op: '-', text: ar[i] }); i++; }
    while (j < m) { rows.push({ op: '+', text: br[j] }); j++; }
  } else {
    for (const line of ar) rows.push({ op: '-', text: line });
    for (const line of br) rows.push({ op: '+', text: line });
  }
  for (let k = A.length - tail; k < A.length; k++) rows.push({ op: ' ', text: A[k] });
  return rows;
}

function clipRows(rows) {
  const changed = [];
  for (let i = 0; i < rows.length; i++) if (rows[i].op !== ' ') changed.push(i);
  if (!changed.length) return { rows: [], truncated: false };
  // Değişen satırların ±2 bağlamı; aradaki uzun eşit bloklar tek "…" satırına
  // iner. Toplam satır tavanı aşılırsa kuyruk kesilir ve `truncated` işaretlenir.
  const keep = new Set();
  for (const i of changed) {
    for (let k = Math.max(0, i - 2); k <= Math.min(rows.length - 1, i + 2); k++) keep.add(k);
  }
  const out = [];
  let last = -1;
  for (let i = 0; i < rows.length; i++) {
    if (!keep.has(i)) continue;
    if (last >= 0 && i > last + 1) out.push({ op: '…', text: '' });
    out.push(rows[i]);
    last = i;
    if (out.length >= DIFF_ROW_MAX) break;
  }
  return { rows: out, truncated: out.length >= DIFF_ROW_MAX && last < rows.length - 1 };
}

function diffRows(a, b) {
  if (a == null || b == null) return { rows: [], truncated: false };
  return clipRows(lineRows(a, b));
}

// ── dış eylem sezgileri ─────────────────────────────────────────────────────
//
// Bash shell dili tam çözülemez; burada YALNIZ geri alınamaz etki olasılığı
// yüksek kalıplar sınıflandırılır. Yerel derleme, biçimlendirme ve test
// komutları dış sayılmaz (dosya etkileri zaten anlık görüntüdedir).

const BASH_EXTERNAL = [
  [/(?:^|[\s;&|])(?:npm|pnpm|yarn|bun)\s+(?:install|i|add)\b|\bpip3?\s+install\b|\bpython\s+-m\s+pip\s+install\b|\bapt(?:-get)?\s+(?:install|upgrade|update)\b|\bbrew\s+(?:install|upgrade|update)\b|\bchoco\s+install\b|\bwinget\s+install\b|\bgem\s+install\b|\bcargo\s+install\b|\bgo\s+install\b|\bcomposer\s+(?:require|install)\b|\bdotnet\s+tool\s+install\b/i, 'install', 'paket/kurulum'],
  [/\bgit\s+(?:push|clone|fetch|pull|remote)\b|\bcurl\b|\bwget\b|\bssh\b|\bscp\b|\brsync\b|\bgh\s+|\bdocker\s+(?:push|login|pull)\b|\bkubectl\b|\baws\b|\bgcloud\b|\baz\s+|\bterraform\s+(?:apply|destroy)\b|\bvercel\b|\bnetlify\b|\bflyctl\b/i, 'network', 'ağ/uzak sistem'],
  [/(?:^|[\s;&|])(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:dev|start|serve)\b|\bpython\s+-m\s+http\.server\b|\buvicorn\b|\bflask\s+run\b|\bnode\s+[^\n]*server\b/i, 'process', 'süreç sunucusu'],
  [/(?:^|[\s;&|])(?:cd|pushd)\s+\.\.|--out(?:put)?[= ]\s*["']?(?:\/|[A-Za-z]:[\\/])|(?:>|>>)\s*["']?(?:\/|[A-Za-z]:[\\/])/i, 'outside', 'çalışma alanı dışı yol'],
];

const TOOL_EXTERNAL = {
  web_search: ['network', 'ağ araması'],
  web_fetch: ['network', 'ağ getirmesi'],
  browser: ['ui', 'tarayıcı eylemi'],
  computer: ['ui', 'bilgisayar kullanımı'],
  generate_image: ['media', 'görsel üretim çağrısı'],
  video_render: ['media', 'video oluşturma'],
  video_still: ['media', 'video kare üretimi'],
  design_preview: ['media', 'tasarım önizlemesi'],
};

function bashExternal(command) {
  const cmd = String(command == null ? '' : command).replace(/\s+/g, ' ').trim();
  if (!cmd) return null;
  for (const [re, kind, label] of BASH_EXTERNAL) {
    if (re.test(cmd)) return { kind, label };
  }
  return null;
}

function clipLine(s, max) {
  const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return v.length > max ? v.slice(0, max) + '…' : v;
}

// collectExternal — sınır koşudan SONRAKİ koşuların defterlerinden dış
// eylemler. Kapsam: (a) sonraki anlık görüntü kayıtlarının koşuları,
// (b) `.remona/runs` içinde sınır kaydından sonra oluşmuş diğer koşular
// (dosya yazmayan salt-bash koşusu da dış etki bırakabilir).
function collectExternal(workspace, chatId, boundaryAt, later, boundaryTurnId) {
  const cache = new Map();
  const runs = [];
  const seen = new Set();
  const add = (runId) => {
    // Kimlik burada `safeId` ile KIRPILMAZ: alt ajan koşuları `:sub1@x1` gibi
    // iki nokta/@ taşır ve defter dosyası `run-events.safeName` ile güvenli
    // ada çevrilir. Yalnız boş/sınır koşusu atlanır.
    const id = String(runId == null ? '' : runId).trim();
    if (!id || seen.has(id) || id === boundaryTurnId) return;
    seen.add(id);
    runs.push(id);
  };
  for (const rec of later) add(rec.turnId);
  let listed = [];
  try { listed = runEvents.listRuns(workspace, chatId); } catch { listed = []; }
  for (const r of listed) {
    if (!r || !r.runId) continue;
    if (!((Number(r.mtime) || 0) > boundaryAt)) continue;
    add(r.runId);
  }
  const actions = [];
  let truncated = false;
  let ledgerRuns = 0;
  for (const runId of runs) {
    const led = ledgerFor(workspace, chatId, runId, cache);
    if (!led.ok) continue;
    ledgerRuns += 1;
    if (!later.some((r) => r.turnId === runId) && led.at && led.at <= boundaryAt) continue;
    const results = new Map();
    for (const ev of led.events) {
      if (ev.type === 'tool_result') {
        const id = String((ev.payload && ev.payload.id) || '');
        if (id) results.set(runId + '\u0000' + id, ev.payload && ev.payload.is_error === true ? false : true);
      }
    }
    for (const ev of led.events) {
      if (ev.type !== 'tool_call') continue;
      const p = ev.payload || {};
      const name = String(p.name || '');
      const id = String(p.id || '');
      const args = parseArgs(p.arguments) || {};
      const ok = id ? results.get(runId + '\u0000' + id) : undefined;
      let kind = '';
      let label = '';
      let detail = '';
      if (name === 'bash' || name === 'shell') {
        const hit = bashExternal(args.command != null ? args.command : args.cmd);
        if (!hit) continue;
        kind = hit.kind;
        label = hit.label;
        detail = clipLine(args.command != null ? args.command : args.cmd, 240);
      } else if (/^mcp__[A-Za-z0-9_-]+__/.test(name)) {
        kind = 'mcp';
        label = 'MCP dış çağrısı';
        detail = clipLine(name + ' · ' + JSON.stringify(args), 240);
      } else if (TOOL_EXTERNAL[name]) {
        kind = TOOL_EXTERNAL[name][0];
        label = TOOL_EXTERNAL[name][1];
        detail = name === 'web_fetch' || name === 'web_search'
          ? clipLine(args.url || args.query || name, 240)
          : clipLine(name + ' · ' + JSON.stringify(args), 240);
      } else {
        continue;
      }
      if (actions.length >= 50) { truncated = true; break; }
      actions.push({
        runId,
        step: Number(ev.seq) || 0,
        at: Number(ev.at) || 0,
        tool: name,
        kind,
        label,
        detail,
        ok: ok !== false,
        reversible: false,
        note: EXTERNAL_LABEL,
      });
    }
    if (truncated) break;
  }
  return {
    actions,
    truncated,
    ledgerRuns,
    scannedRuns: runs.length,
    note: 'Dış eylemler defterdeki araç çağrılarından SEZGİYLE çıkarılır; yerel derleme/biçimlendirme/test komutları dış sayılmaz. Bu liste geri alınamaz.',
  };
}

// ── plan ────────────────────────────────────────────────────────────────────

function textEqual(a, b) {
  return a === b;
}

// buildRevertPlan — geri almanın TEK plan üreticisi: hem önizleme hem uygulama
// aynı sınıflandırmayı görür. Dosyalarda `targetContent` plan içinde kalır
// (uygulama için); `previewRevert` bunu dışarı vermez.
function buildRevertPlan(opts) {
  const o = opts || {};
  const workspace = String(o.workspace || '');
  const chatId = safeId(o.chatId);
  const turnId = safeId(o.turnId);
  if (!workspace) throw new Error('workspace gerekli');
  if (!chatId || !turnId) throw new Error('geçersiz chat_id ya da snapshot_id');
  const { boundary, later } = loadRange(workspace, chatId, turnId);
  if (!boundary) {
    throw new Error('anlık görüntü bulunamadı (koşu dosya değiştirmediyse kayıt oluşmaz)');
  }
  if (later.length > 0 && !o.conversationOnly) {
    // Planlama yalnız dosya yanı: konuşma kırpması renderer'dadır.
  }
  const cache = new Map();
  const infos = new Map();
  for (const rec of later) {
    for (const [rel, content] of Object.entries(rec.files)) {
      let info = infos.get(rel);
      if (!info) {
        if (infos.size >= PLAN_MAX_FILES) continue;
        info = { path: rel, targetContent: content, recs: [] };
        infos.set(rel, info);
      }
      info.recs.push(rec);
    }
  }
  const files = [];
  for (const info of infos.values()) {
    const rel = info.path;
    const target = info.targetContent;
    const targetBinary = isBinaryText(target) || bytesOf(target) > FILE_MAX_BYTES;
    let state = target;
    let stepKnown = true;
    let simReliable = true;
    let lastAt = 0;
    let lastRun = '';
    let ledgerMissing = false;
    for (const rec of info.recs) {
      const pre = rec.files[rel];
      // Anlık görüntü ÖNCEKİ hâli söyler: bir sonraki koşunun kaydı, önceki
      // koşunun gerçekten ürettiği hâli doğrular. Simülasyon tutmuyorsa
      // (formatter/side effect) bu dosya için güvenilirlik düşer.
      if (simReliable && stepKnown && state !== pre) simReliable = false;
      // Yeni kayıt önceki belirsizliği RESETLER: `pre` gerçek disk hâlidir.
      state = pre;
      stepKnown = true;
      lastAt = Math.max(lastAt, Number(rec.at) || 0);
      lastRun = rec.turnId;
      const led = ledgerFor(workspace, chatId, rec.turnId, cache);
      if (!led.ok) { ledgerMissing = true; stepKnown = false; continue; }
      if (led.incomplete) { stepKnown = false; continue; }
      const sim = simulate(workspace, led.ops, rel, state);
      if (!sim.known) { stepKnown = false; continue; }
      state = sim.text;
    }
    // Beklenen içerik ancak SON koşunun çıktısı güvenilirse bilinir; aradaki
    // bir defter boşluğu sonraki anlık görüntüyle doğrulanmış olabilir.
    const expectedKnown = stepKnown && simReliable;
    const expected = expectedKnown ? state : undefined;
    const cur = readCurrent(workspace, rel);
    const current = cur.exists ? cur.content : null;
    const curBinary = cur.binary || isBinaryText(current);
    const expectedBinary = expected !== undefined && isBinaryText(expected);
    let status = 'clean';
    let action = target === null ? 'delete' : 'restore';
    let verified = expectedKnown;
    let note = '';
    if (curBinary || cur.notFile || targetBinary || expectedBinary) {
      status = 'binary';
      verified = expectedKnown && !curBinary && !cur.notFile && !expectedBinary && textEqual(current, expected);
      if (cur.note) note = cur.note;
      else if (targetBinary || expectedBinary) note = 'anlık görüntü metin değil — ikili içerik birebir saklanmaz';
    } else if (!cur.exists) {
      if (expectedKnown && expected !== null) {
        status = 'missing';
        action = 'restore';
        note = 'koşudan sonra silinmiş — varsayılan yeniden oluşturmaz';
      } else if (expectedKnown && expected === null) {
        status = 'deleted';
        action = 'restore';
      } else {
        // Defter yok: eski davranış (hedef null ise sil, değilse geri yükle).
        status = target === null ? 'created' : 'clean';
        action = target === null ? 'delete' : 'restore';
        verified = false;
        note = NO_LEDGER_NOTE;
      }
    } else if (!expectedKnown) {
      status = target === null ? 'created' : 'clean';
      action = target === null ? 'delete' : 'restore';
      verified = false;
      note = ledgerMissing ? NO_LEDGER_NOTE : 'koşu çıktısı defterden birebir kurulamadı — doğrulanamadı';
    } else if (expected === null) {
      // Koşu dosyayı sildi ama şimdi var: sonradan oluşturulmuş.
      status = 'conflict';
      action = 'restore';
      note = 'koşu bu dosyayı silmiş; sonradan yeniden oluşturulmuş — varsayılan dokunmaz';
    } else if (textEqual(current, expected)) {
      status = target === null ? 'created' : 'clean';
      action = target === null ? 'delete' : 'restore';
      verified = true;
    } else {
      // İçerik koşu çıktısından farklı. mtime koşu penceresindeyse fark
      // büyük olasılıkla formatter/üreticidir; pencere dışındaysa çakışma.
      const runWindowEnd = lastAt + MTIME_TRUST_MS;
      if (cur.mtimeMs > 0 && lastAt > 0 && cur.mtimeMs <= runWindowEnd) {
        status = target === null ? 'created' : 'clean';
        action = target === null ? 'delete' : 'restore';
        verified = 'mtime';
        note = 'koşu penceresinde değişmiş (biçimlendirici/üretici farkı olabilir)';
      } else {
        status = 'conflict';
        action = 'restore';
        note = `koşudan sonra değişmiş (${lastRun || 'koşu'}) — varsayılan dokunmaz`;
      }
    }
    // Fark listeleri: çakışmada koşu çıktısı ↔ şu anki hâl (kullanıcı satırı
    // `+` tarafındadır); ayrıca uygulanırsa neyin yazılacağı.
    let diff = { rows: [], truncated: false };
    let restoreDiff = { rows: [], truncated: false };
    if (o.withDiff !== false && !curBinary && status !== 'binary') {
      if (expected !== undefined) diff = diffRows(expected, current);
      if (current != null || target != null) restoreDiff = diffRows(current, target);
    }
    files.push({
      path: rel,
      status,
      action,
      safe: status === 'clean' || status === 'created' || status === 'deleted',
      verified,
      binary: status === 'binary',
      targetContent: target,
      expectedContent: expected,
      currentContent: current,
      target: { exists: target !== null, bytes: bytesOf(target) },
      expected: { exists: expectedKnown && expected !== null, known: expectedKnown, bytes: bytesOf(expected) },
      current: { exists: cur.exists, bytes: cur.bytes },
      diff: diff.rows,
      diffTruncated: diff.truncated,
      restoreDiff: restoreDiff.rows,
      restoreDiffTruncated: restoreDiff.truncated,
      note,
    });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  const external = o.withExternal === false
    ? { actions: [], truncated: false, ledgerRuns: 0, scannedRuns: 0, note: '' }
    : collectExternal(workspace, chatId, boundary.at, later, turnId);
  const summary = {
    files: files.length,
    clean: files.filter((f) => f.status === 'clean').length,
    conflict: files.filter((f) => f.status === 'conflict').length,
    binary: files.filter((f) => f.status === 'binary').length,
    missing: files.filter((f) => f.status === 'missing').length,
    created: files.filter((f) => f.status === 'created').length,
    deleted: files.filter((f) => f.status === 'deleted').length,
    external: external.actions.length,
    restorable: files.filter((f) => f.safe).length,
    protected: files.filter((f) => !f.safe).length,
  };
  return {
    workspace,
    chatId,
    turnId,
    boundaryAt: boundary.at,
    laterSnapshots: later.length,
    later,
    files,
    external: external.actions,
    externalTruncated: external.truncated,
    externalNote: external.note,
    externalScannedRuns: external.scannedRuns,
    externalLedgerRuns: external.ledgerRuns,
    summary,
    empty: files.length === 0,
  };
}

// publicFile — önizleme girdisi: dosya İÇERİĞİ taşınmaz (plan büyümesin ve
// arayüze 1 MiB'lik gövde düşmesin); yalnız sınıf, boyut ve satır farkı.
function publicFile(f) {
  return {
    path: f.path,
    status: f.status,
    action: f.action,
    safe: f.safe,
    verified: f.verified,
    binary: f.binary,
    target: f.target,
    expected: f.expected,
    current: f.current,
    diff: f.diff,
    diffTruncated: f.diffTruncated,
    restoreDiff: f.restoreDiff,
    restoreDiffTruncated: f.restoreDiffTruncated,
    note: f.note,
  };
}

// previewRevert — SALT OKUR önizleme. Hiçbir dosya/dizin yazılmaz; yalnız
// okuma ve hesaplama. Dönen nesne arayüz/sözleşme yüzeyidir (docs/
// GERI-ALMA-ONIZLEME.md).
function previewRevert(opts) {
  const plan = buildRevertPlan(opts);
  const files = plan.files.map(publicFile);
  const groups = {
    clean: files.filter((f) => f.status === 'clean').map((f) => f.path),
    conflict: files.filter((f) => f.status === 'conflict').map((f) => f.path),
    binary: files.filter((f) => f.status === 'binary').map((f) => f.path),
    missing: files.filter((f) => f.status === 'missing').map((f) => f.path),
    created: files.filter((f) => f.status === 'created').map((f) => f.path),
    deleted: files.filter((f) => f.status === 'deleted').map((f) => f.path),
  };
  return {
    version: 1,
    preview: true,
    applied: false,
    workspace: plan.workspace,
    chatId: plan.chatId,
    turnId: plan.turnId,
    boundaryAt: plan.boundaryAt,
    laterSnapshots: plan.laterSnapshots,
    empty: plan.empty,
    files,
    groups,
    external: plan.external,
    externalTruncated: plan.externalTruncated,
    externalNote: plan.externalNote,
    externalScannedRuns: plan.externalScannedRuns,
    externalLedgerRuns: plan.externalLedgerRuns,
    summary: plan.summary,
    note: 'Önizleme salt okurdur: hiçbir dosya yazılmadı. Çakışma/ikili/eksik dosyalar varsayılan olarak korunur.',
  };
}

module.exports = {
  SNAPSHOT_DIRNAME,
  FILE_MAX_BYTES,
  PLAN_MAX_FILES,
  EXTERNAL_LABEL,
  MTIME_TRUST_MS,
  safeId,
  previewRevert,
  buildRevertPlan,
  // Testler ve revert.js için yardımcılar (saf fonksiyonlar; yazma yok).
  normalizeKey,
  relFromToolPath,
  isBinaryBuffer,
  isBinaryText,
  diffRows,
  lineRows,
};
