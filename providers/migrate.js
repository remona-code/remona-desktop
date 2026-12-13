// reMona — dış oturum ve MCP yapılandırması içe aktarıcısı (ANA SÜREÇ, saf ayrıştırıcı).
//
// SÖZLEŞME (dürüstlük ilkeleri):
//   · HİÇBİR ŞEY VARSAYILAN SEÇİLİ DEĞİL: `detect` yalnız listeler, seçim
//     kullanıcının. `selected:false` başlangıç değeridir.
//   · BİLİNMEYEN BİÇİM SESSİZCE YUTULMAZ: `formatKnown:false` + `note` ile
//     "desteklenmiyor" DENİR.
//   · BOZUK SATIR KOŞUYU ÖLDÜRMEZ: JSONL ayrıştırıcısı satır satır ilerler,
//     düşen satır sayısı raporlanır (`skippedLines`).
//   · ÇİFT KAYIT ENGELİ: kimlik `provider + sourcePath` çiftidir; mevcut
//     anahtarlarla çakışan kayıt ATLANIR.
//   · GERİ ALMA TEK KOMUT: içe alınan sohbetler `imported` alanı taşır;
//     `undoCandidates` yalnız onları döndürür (kullanıcının kendi sohbetleri
//     asla silinmez).
//
// Modül ağ/Electron bilmez; dosya sistemi enjekte edilebilir (test edilebilir).

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const IMPORT_LOG = path.join('.remona', 'import-log.json');

// ── kaynak tespiti ──────────────────────────────────────────────────────────

function safeStat(p) {
  try { return fs.statSync(p); } catch { return null; }
}

function fileSizeOk(p) {
  const st = safeStat(p);
  return !!st && st.isFile() && st.size > 0 && st.size <= MAX_FILE_BYTES;
}

function dirEntryCount(p, filter) {
  try {
    return fs.readdirSync(p).filter((n) => (filter ? filter(n) : true)).length;
  } catch { return 0; }
}

// detectSources — bilinen dış yapılandırma konumlarını listeler.
// Döner: { sources: [{ id, provider, kind, path, readable, formatKnown, note }] }
function detectSources(opts = {}) {
  const home = String(opts.home || os.homedir());
  const ws = String(opts.workspace || '');
  const sources = [];
  const add = (s) => sources.push(Object.assign({ readable: false, formatKnown: false, note: '' }, s));

  // 1) Kural dosyaları (reMona zaten okuyor — göç değil, BİLDİRİM).
  if (ws) {
    for (const [name, label] of [['AGENTS.md', 'rules'], ['REMONA.md', 'rules'], ['.rules', 'rules']]) {
      const f = path.join(ws, name);
      if (safeStat(f)) {
        add({
          id: `rules:${label}:${name}`, provider: 'external', kind: 'rules', path: f,
          readable: true, formatKnown: true,
          note: 'reMona bu kural dosyasını zaten okuyor; içe alma gerekmez.',
        });
      }
    }
  }

  // 2) Harici JSONL oturumları: ~/.remona/import/sessions/<oturum>.jsonl veya özel dizin
  const importDir = String(opts.sessionsDir || path.join(home, '.agents', 'sessions'));
  const nSessions = dirEntryCount(importDir, (n) => !n.startsWith('.'));
  if (nSessions > 0) {
    add({
      id: 'chats:jsonl', provider: 'jsonl', kind: 'chat', path: importDir,
      readable: true, formatKnown: true,
      note: 'JSONL sohbet oturumları — satır satır okunur.',
    });
  }

  // 3) Standart MCP sunucu yapılandırması: ~/.agents/mcp.json veya ~/.remona/mcp.json
  for (const cand of [path.join(home, '.agents', 'mcp.json')]) {
    if (fileSizeOk(cand)) {
      add({
        id: 'mcp:external', provider: 'mcp', kind: 'mcp', path: cand,
        readable: true, formatKnown: true,
        note: 'MCP sunucu tanımları (mcpServers) taşınabilir.',
      });
      break;
    }
  }

  return { sources };
}

// ── JSONL oturum ayrıştırma ────────────────────────────────────────────────

// textOf — içerik dizgesi ya da parça dizisi olabilir.
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const out = [];
  for (const p of content) {
    if (!p || typeof p !== 'object') continue;
    if (typeof p.text === 'string') out.push(p.text);
    else if (p.type === 'tool_use' && p.name) out.push(`[araç: ${p.name}]`);
  }
  return out.join('\n').trim();
}

// parseSessionJsonl — satır satır ilerler; bozuk satır SAYILIR, koşu ölmez.
// Döner: { messages: [{role, content, ts}], skippedLines, sawUser }
function parseSessionJsonl(text) {
  const messages = [];
  let skippedLines = 0;
  let sawUser = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let obj = null;
    try { obj = JSON.parse(line); } catch { skippedLines++; continue; }
    if (!obj || typeof obj !== 'object') { skippedLines++; continue; }
    const msg = obj.message && typeof obj.message === 'object' ? obj.message : null;
    const role = String((msg && msg.role) || obj.type || '').toLowerCase();
    if (role !== 'user' && role !== 'assistant') continue;
    const content = textOf(msg ? msg.content : obj.content);
    if (!content) continue;
    const ts = Date.parse(obj.timestamp || obj.ts || '') || Date.now();
    if (role === 'user') sawUser = true;
    messages.push({ role, content, ts });
  }
  return { messages, skippedLines, sawUser };
}

// chatKey — çift kayıt engelinin kimliği.
function chatKey(provider, sourcePath) {
  return `${String(provider || '')}::${String(sourcePath || '').replace(/\\/g, '/')}`;
}

// chatFromSession — bir JSONL oturum dosyasını reMona sohbet kaydına çevirir.
// Döner: { ok, chat?, error?, key, messages, skippedLines }
function chatFromSession({ file, provider = 'jsonl', now = Date.now() } = {}) {
  const src = String(file || '');
  const key = chatKey(provider, src);
  if (!src) return { ok: false, error: 'dosya yolu yok', key, messages: 0, skippedLines: 0 };
  const st = safeStat(src);
  if (!st || !st.isFile()) return { ok: false, error: 'dosya bulunamadı', key, messages: 0, skippedLines: 0 };
  if (st.size > MAX_FILE_BYTES) return { ok: false, error: `dosya çok büyük (${st.size} bayt)`, key, messages: 0, skippedLines: 0 };
  let text = '';
  try { text = fs.readFileSync(src, 'utf8'); } catch (e) {
    return { ok: false, error: 'okunamadı: ' + String((e && e.message) || e), key, messages: 0, skippedLines: 0 };
  }
  const parsed = parseSessionJsonl(text);
  if (!parsed.messages.length) {
    return { ok: false, error: 'tanınan mesaj yok', key, messages: 0, skippedLines: parsed.skippedLines };
  }
  const first = parsed.messages.find((m) => m.role === 'user');
  const title = (first ? first.content : parsed.messages[0].content).replace(/\s+/g, ' ').slice(0, 120);
  return {
    ok: true,
    key,
    messages: parsed.messages.length,
    skippedLines: parsed.skippedLines,
    chat: {
      id: 'imp_' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 16),
      title: title || 'İçe alınan sohbet',
      mode: 'chat',
      messages: parsed.messages,
      createdAt: parsed.messages[0].ts,
      updatedAt: parsed.messages[parsed.messages.length - 1].ts,
      imported: { provider, sourcePath: src, at: now },
    },
  };
}

// listSessions — bir klasördeki oturum dosyaları (en yeni önce, sınırlı).
function listSessions(dir, limit = 200) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const files = [];
  for (const n of names) {
    if (!n.endsWith('.jsonl')) continue;
    const f = path.join(dir, n);
    const st = safeStat(f);
    if (!st || !st.isFile() || st.size > MAX_FILE_BYTES) continue;
    files.push({ file: f, mtime: st.mtimeMs || 0 });
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, limit);
}

// ── MCP sunucu göçü ─────────────────────────────────────────────────────────

// mcpServersFrom — dış yapılandırma dosyasından mcpServers haritasını çıkarır.
// Döner: { servers: [{ name, command, args, env, url }], error }
function mcpServersFrom(file) {
  const out = [];
  const src = String(file || '');
  if (!src) return { servers: out, error: 'dosya yolu yok' };
  let raw = '';
  try { raw = fs.readFileSync(src, 'utf8'); } catch (e) {
    return { servers: out, error: 'okunamadı: ' + String((e && e.message) || e) };
  }
  let json = null;
  try { json = JSON.parse(raw); } catch { return { servers: out, error: 'JSON ayrıştırılamadı' }; }
  // Alan iki yerde olabilir: kök `mcpServers` ya da proje kaydının içinde.
  const maps = [];
  if (json && json.mcpServers && typeof json.mcpServers === 'object') maps.push(json.mcpServers);
  if (json && json.projects && typeof json.projects === 'object') {
    for (const v of Object.values(json.projects)) {
      if (v && v.mcpServers && typeof v.mcpServers === 'object') maps.push(v.mcpServers);
    }
  }
  const seen = new Set();
  for (const map of maps) {
    for (const [name, def] of Object.entries(map)) {
      if (seen.has(name) || !def || typeof def !== 'object') continue;
      seen.add(name);
      out.push({
        name,
        command: typeof def.command === 'string' ? def.command : '',
        args: Array.isArray(def.args) ? def.args.map(String) : [],
        env: def.env && typeof def.env === 'object' ? Object.fromEntries(Object.entries(def.env).map(([k, v]) => [k, String(v)])) : {},
        url: typeof def.url === 'string' ? def.url : '',
      });
    }
  }
  return { servers: out, error: maps.length ? '' : 'mcpServers alanı yok' };
}

// ── içe alma planı + kayıt defteri ──────────────────────────────────────────

// planImport — dosya listesini mevcut anahtarlara göre süzer.
// Döner: { plan: [...], skipped: [{key, reason}], errors: [...] }
function planImport({ files = [], provider = 'jsonl', existingKeys = [], now = Date.now() } = {}) {
  const have = new Set((existingKeys || []).map(String));
  const plan = [];
  const skipped = [];
  const errors = [];
  for (const f of files) {
    const r = chatFromSession({ file: f, provider, now });
    if (!r.ok) { errors.push({ file: String(f), error: r.error, skippedLines: r.skippedLines }); continue; }
    if (have.has(r.key)) { skipped.push({ key: r.key, reason: 'zaten içe alınmış' }); continue; }
    plan.push({ key: r.key, chat: r.chat, messages: r.messages, skippedLines: r.skippedLines });
  }
  return { plan, skipped, errors };
}

// importedKeys — mevcut sohbetlerden içe alma anahtarlarını toplar.
function importedKeys(chats) {
  const out = [];
  for (const c of Array.isArray(chats) ? chats : []) {
    if (!c || !c.imported) continue;
    out.push(chatKey(c.imported.provider, c.imported.sourcePath));
  }
  return out;
}

// ── göç günlüğü (recordHistory eşi) ─────────────────────────────────────────

function logPath(workspace) {
  const ws = String(workspace || '');
  if (!ws) return '';
  return path.join(ws, IMPORT_LOG);
}

function readImportLog(workspace) {
  const p = logPath(workspace);
  if (!p) return { entries: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { entries: Array.isArray(raw && raw.entries) ? raw.entries : [] };
  } catch { return { entries: [] }; }
}

// recordImport — tür bazında başarı/başarısızlık kaydı. AYNI anahtar ikinci kez
// yazılmaz (tekrar denemede günlük şişmez); sonuç GÜNCELLENİR.
function recordImport(workspace, entries = []) {
  const p = logPath(workspace);
  if (!p) return { ok: false, error: 'çalışma alanı yok', entries: [] };
  const current = readImportLog(workspace).entries;
  const byKey = new Map(current.map((e) => [String(e.key || ''), e]));
  for (const e of entries) {
    const key = String((e && e.key) || '');
    if (!key) continue;
    byKey.set(key, {
      key,
      kind: String(e.kind || 'chat'),
      provider: String(e.provider || ''),
      status: e.status === 'ok' ? 'ok' : 'error',
      detail: String(e.detail || ''),
      at: Number(e.at) || Date.now(),
    });
  }
  const merged = [...byKey.values()].slice(-2000);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = p + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries: merged }, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e), entries: merged };
  }
  return { ok: true, entries: merged };
}

// undoCandidates — geri alma YALNIZ içe alınanları hedefler.
function undoCandidates(chats) {
  const ids = [];
  for (const c of Array.isArray(chats) ? chats : []) {
    if (c && c.imported && c.id) ids.push(String(c.id));
  }
  return ids;
}

module.exports = {
  MAX_FILE_BYTES,
  IMPORT_LOG,
  detectSources,
  parseSessionJsonl,
  textOf,
  chatKey,
  chatFromSession,
  listSessions,
  mcpServersFrom,
  planImport,
  importedKeys,
  logPath,
  readImportLog,
  recordImport,
  undoCandidates,
};
