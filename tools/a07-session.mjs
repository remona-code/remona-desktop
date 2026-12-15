#!/usr/bin/env node
// A07 — oturum kaydedici ve kayıt doğrulayıcı.
//
// NE YAPAR / NE YAPMAZ:
//   Bu araç bir oturumu YÜRÜTMEZ ve katılımcı/onam bilgisi UYDURMAZ. Yalnız
//   yürütücünün (facilitator) oturum sırasında işaretlediği olayları makine
//   saatiyle, hash zincirli bir günlüğe yazar; oturum sonunda kaydı üretir ve
//   doğrular. Kayıt, yürütücünün beyanıdır (onam imzası, dış geliştirici
//   olduğu); araç imza doğrulamaz.
//
//   A07 kapısı yalnızca `status` çıktısındaki GEÇERLİ DIŞ oturum sayısıyla
//   ölçülür. Boş şablon, yarım oturum, iç ekip oturumu veya elle değiştirilmiş
//   kayıt sayılmaz.
//
// KULLANIM:
//   node tools/a07-session.mjs start  --id P1 [--dir artifacts/a07]
//   node tools/a07-session.mjs mark   --id P1 --event task_start|first_change|first_pass|help|stuck|result_card|data_permission|feedback [...]
//   node tools/a07-session.mjs finish --id P1 --consent --consent-file "..." --external --quote "..." [--card-found|--card-not-found] [--shared "..."] [--withheld "..."]
//   node tools/a07-session.mjs status [--dir artifacts/a07] [--require 5] [--json]
//   node tools/a07-session.mjs validate <record.json>
//
// KAYIT YERİ: <dir>/sessions/<P#>/events.jsonl (hash zinciri) ve record.json;
// oturum sonunda <dir>/OTURUM-KAYDI-<P#>.md üretilir.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const PARTICIPANT_RE = /^P[0-9]{1,2}$/;
export const STUCK_CATEGORIES = [
  'sağlayıcı/anahtar',
  'klasör seçimi',
  'izin modu',
  'bütçe sınırı',
  'plan onayı',
  'sonuç kartı/kanıt',
  'diğer',
];
export const MARKS = [
  'task_start',
  'first_change',
  'first_pass',
  'help',
  'stuck',
  'result_card',
  'data_permission',
  'feedback',
];
const EVENT_ALLOWED = new Set(['start', 'finish', ...MARKS]);
const GENESIS = 'genesis';

class SessionError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// ── yardımcılar ──────────────────────────────────────────────────────────────

export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

export function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function nowIso(now) {
  return new Date(typeof now === 'function' ? now() : now == null ? Date.now() : now).toISOString();
}

function isoMs(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function sessionDir(dir, participant) {
  if (!PARTICIPANT_RE.test(String(participant || ''))) {
    throw new SessionError('E_BAD_PARTICIPANT', 'katılımcı kimliği P1…P99 biçiminde olmalı: ' + participant);
  }
  return path.join(dir, 'sessions', participant);
}

function logPath(dir, participant) {
  return path.join(sessionDir(dir, participant), 'events.jsonl');
}

function recordPath(dir, participant) {
  return path.join(sessionDir(dir, participant), 'record.json');
}

function readLog(dir, participant) {
  const p = logPath(dir, participant);
  if (!fs.existsSync(p)) throw new SessionError('E_NOT_STARTED', 'oturum başlatılmamış: ' + participant);
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(Boolean);
  const events = [];
  let prev = GENESIS;
  for (let i = 0; i < lines.length; i++) {
    let ev;
    try {
      ev = JSON.parse(lines[i]);
    } catch (e) {
      throw new SessionError('E_LOG_CORRUPT', 'günlük satırı JSON değil (satır ' + (i + 1) + ')');
    }
    if (ev.seq !== i + 1) throw new SessionError('E_LOG_CORRUPT', 'olay sırası bozuk (satır ' + (i + 1) + ')');
    if (ev.prev !== prev) throw new SessionError('E_LOG_CORRUPT', 'hash zinciri kopuk (satır ' + (i + 1) + ')');
    const expect = eventHash(ev, prev);
    if (ev.hash !== expect) throw new SessionError('E_LOG_CORRUPT', 'olay özeti uyuşmuyor (satır ' + (i + 1) + ')');
    if (!EVENT_ALLOWED.has(ev.event)) throw new SessionError('E_LOG_CORRUPT', 'bilinmeyen olay: ' + ev.event);
    events.push(ev);
    prev = ev.hash;
  }
  return { events, head: events.length ? events[events.length - 1].hash : GENESIS };
}

function eventHash(ev, prev) {
  return sha256('a07|' + prev + '|' + ev.seq + '|' + ev.at + '|' + ev.event + '|' + canonical(ev.data || {}));
}

function appendEvent(dir, participant, event, data, now) {
  const { events, head } = readLog(dir, participant);
  if (fs.existsSync(recordPath(dir, participant))) {
    throw new SessionError('E_ALREADY_FINISHED', 'oturum kapatılmış; yeni işaret eklenemez: ' + participant);
  }
  const ev = { seq: events.length + 1, at: nowIso(now), event, data: data || {}, prev: head };
  ev.hash = eventHash(ev, head);
  fs.appendFileSync(logPath(dir, participant), JSON.stringify(ev) + '\n', 'utf8');
  return ev;
}

function num(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new SessionError('E_BAD_NUMBER', name + ' negatif/geçersiz: ' + value);
  return n;
}

function splitList(value) {
  if (value == null) return null;
  return String(value)
    .split(/[;,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeStuckCategory(category) {
  const c = String(category || '').trim().toLocaleLowerCase('tr');
  const hit = STUCK_CATEGORIES.find((x) => x === c || (c.startsWith('diğer') && x === 'diğer'));
  return hit || null;
}

// ── başlat / işaretle ────────────────────────────────────────────────────────

export function startSession({ dir, participant, now, meta } = {}) {
  if (!dir) throw new SessionError('E_BAD_DIR', 'kayıt dizini yok');
  const p = sessionDir(dir, participant);
  const lp = logPath(dir, participant);
  if (fs.existsSync(lp)) throw new SessionError('E_ALREADY_STARTED', 'oturum zaten başlatılmış: ' + participant);
  ensureDir(p);
  const at = nowIso(now);
  const data = {
    participant,
    appVersion: meta && meta.appVersion ? String(meta.appVersion) : null,
    os: (meta && meta.os) || process.platform + ' ' + os.release() + ' ' + os.arch(),
    node: process.version,
  };
  const ev = { seq: 1, at, event: 'start', data, prev: GENESIS };
  ev.hash = eventHash(ev, GENESIS);
  fs.writeFileSync(lp, JSON.stringify(ev) + '\n', 'utf8');
  return { participant, at, path: lp };
}

export function markEvent({ dir, participant, event, now, note, category, found, shared, withheld } = {}) {
  if (!dir) throw new SessionError('E_BAD_DIR', 'kayıt dizini yok');
  if (!MARKS.includes(event)) {
    throw new SessionError('E_BAD_EVENT', 'bilinmeyen işaret: ' + event + ' (izinli: ' + MARKS.join(', ') + ')');
  }
  const data = {};
  if (note != null && String(note).trim()) data.note = String(note).trim();
  if (event === 'help') data.help = true;
  if (event === 'stuck') {
    const c = normalizeStuckCategory(category);
    if (!c) {
      throw new SessionError('E_BAD_CATEGORY', 'takılma kategorisi geçersiz: ' + category + ' (izinli: ' + STUCK_CATEGORIES.join(' · ') + ')');
    }
    if (!data.note) throw new SessionError('E_NO_NOTE', 'takılma kaydı tek cümlelik not ister (--note)');
    data.category = c;
  }
  if (event === 'result_card') {
    if (typeof found !== 'boolean') throw new SessionError('E_NO_FOUND', 'result_card için --found veya --not-found gerekir');
    data.found = found;
  }
  if (event === 'data_permission') {
    const sh = splitList(shared);
    const wh = splitList(withheld);
    if (sh == null && wh == null) {
      throw new SessionError('E_NO_DATA_CHOICE', 'veri izni kaydı --shared ve/veya --withheld ister (boş liste için "" verin)');
    }
    data.shared = sh || [];
    data.withheld = wh || [];
  }
  return appendEvent(dir, participant, event, data, now);
}

// ── kapat / kayıt üret ───────────────────────────────────────────────────────

export function finishSession(opts = {}) {
  const { dir, participant, now, consent, consentFile, external, quote, cardFound, provider, model, screenRecorded, shared, withheld } = opts;
  if (!dir) throw new SessionError('E_BAD_DIR', 'kayıt dizini yok');
  const rp = recordPath(dir, participant);
  if (fs.existsSync(rp)) throw new SessionError('E_ALREADY_FINISHED', 'kayıt zaten üretilmiş: ' + participant);

  const { events } = readLog(dir, participant);
  const has = (name) => events.some((e) => e.event === name);
  if (!has('task_start')) throw new SessionError('E_NO_TASK_START', 'görev başlangıcı işaretlenmemiş (mark --event task_start)');
  if (!has('first_pass')) throw new SessionError('E_NO_FIRST_PASS', 'ilk doğrulanmış değişiklik işaretlenmemiş (mark --event first_pass)');
  if (consent !== true) throw new SessionError('E_CONSENT_REQUIRED', 'onam imzalandı beyanı olmadan kayıt kapatılamaz (--consent)');
  if (!consentFile || !String(consentFile).trim()) throw new SessionError('E_NO_CONSENT_FILE', 'imzalı onam formu referansı gerekli (--consent-file)');
  if (external !== true) throw new SessionError('E_EXTERNAL_REQUIRED', 'katılımcı dış geliştirici olarak beyan edilmeli (--external)');
  if (!quote || String(quote).trim().length < 3) throw new SessionError('E_NO_QUOTE', 'geri bildirim alıntısı gerekli (--quote)');

  // Eksik kart/veri izni işaretleri bayraklardan tamamlanır (yürütücü beyanı).
  if (!has('data_permission')) {
    if (shared == null && withheld == null) {
      throw new SessionError('E_NO_DATA_PERMISSION', 'veri izni seçimi kaydedilmemiş (mark --event data_permission veya --shared/--withheld)');
    }
    markEvent({ dir, participant, event: 'data_permission', now, shared, withheld });
  }
  if (!has('result_card')) {
    if (typeof cardFound !== 'boolean') {
      throw new SessionError('E_NO_CARD', 'sonuç kartı bulundu/bulunamadı beyanı gerekli (--card-found/--card-not-found)');
    }
    markEvent({ dir, participant, event: 'result_card', now, found: cardFound });
  }

  const lastConsentAt = nowIso(now);
  const finishEv = appendEvent(dir, participant, 'finish', {
    consent: true,
    consentFile: String(consentFile).trim(),
    external: true,
    quote: String(quote).trim(),
    provider: provider == null ? null : String(provider),
    model: model == null ? null : String(model),
    screenRecorded: screenRecorded === true,
    consentAt: lastConsentAt,
  }, now);

  const after = readLog(dir, participant);
  const latest = after.events;
  const by = (name) => latest.filter((e) => e.event === name);
  const taskStart = by('task_start')[0];
  const firstPass = by('first_pass')[0];
  const firstChange = by('first_change')[0] || null;
  const t0 = isoMs(taskStart.at);
  const tPass = isoMs(firstPass.at);
  if (tPass < t0) throw new SessionError('E_ORDER', 'first_pass, task_start öncesinde olamaz');
  const startEv = latest[0];
  const finishData = latest[latest.length - 1].data;

  const record = {
    v: 1,
    kind: 'a07-session',
    participant,
    external: true,
    startedAt: startEv.at,
    finishedAt: finishEv.at,
    appVersion: startEv.data.appVersion,
    os: startEv.data.os,
    node: startEv.data.node,
    provider: finishData.provider,
    model: finishData.model,
    screenRecorded: finishData.screenRecorded === true,
    consent: { signed: true, file: finishData.consentFile, at: finishData.consentAt },
    measures: {
      timeToFirstChangeSec: firstChange ? Math.round((isoMs(firstChange.at) - t0) / 1000) : null,
      timeToFirstVerifiedSec: Math.round((tPass - t0) / 1000),
      helpCount: by('help').length,
      stuck: by('stuck').map((e) => ({ category: e.data.category, note: e.data.note || '' })),
      resultCardFound: by('result_card')[0].data.found === true,
      dataPermission: {
        shared: by('data_permission')[0].data.shared || [],
        withheld: by('data_permission')[0].data.withheld || [],
      },
      quote: finishData.quote,
    },
    eventCount: latest.length,
    logHash: after.head,
    events: latest,
  };
  record.recordHash = sha256(canonical(record));

  fs.writeFileSync(rp, JSON.stringify(record, null, 2) + '\n', 'utf8');
  const md = renderMarkdown(record);
  fs.writeFileSync(path.join(dir, 'OTURUM-KAYDI-' + participant + '.md'), md, 'utf8');

  const verdict = validateRecord(record);
  return { record, file: rp, markdown: path.join(dir, 'OTURUM-KAYDI-' + participant + '.md'), ...verdict };
}

function fmtDuration(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return m + ' dk ' + String(s).padStart(2, '0') + ' sn';
}

export function renderMarkdown(record) {
  const m = record.measures;
  const lines = [];
  lines.push('# A07 · Oturum kaydı — ' + record.participant);
  lines.push('');
  lines.push('> Bu dosya `tools/a07-session.mjs` tarafından üretildi. Elle düzenlenmez;');
  lines.push('> kaydın makine okunur hâli `sessions/' + record.participant + '/record.json` dosyasıdır.');
  lines.push('> Kayıt, yürütücünün beyanıdır; onam imzası ayrıca saklanır.');
  lines.push('');
  lines.push('| Alan | Değer |');
  lines.push('|---|---|');
  lines.push('| Katılımcı kimliği | ' + record.participant + ' (dış geliştirici: evet) |');
  lines.push('| Tarih / uygulama sürümü | ' + record.startedAt + ' · ' + (record.appVersion || '—') + ' |');
  lines.push('| Sağlayıcı / model | ' + (record.provider || '—') + ' · ' + (record.model || '—') + ' |');
  lines.push('| İlk doğrulanmış değişikliğe süre | **' + fmtDuration(m.timeToFirstVerifiedSec) + '** |');
  lines.push('| İlk değişikliğe süre (varsa) | ' + fmtDuration(m.timeToFirstChangeSec) + ' |');
  lines.push('| Yardım isteği sayısı | ' + m.helpCount + ' |');
  lines.push('| Sonuç kartını yardımsız buldu mu? | ' + (m.resultCardFound ? 'Evet' : 'Hayır') + ' |');
  lines.push('| Veri izni (paylaştığı) | ' + (m.dataPermission.shared.length ? m.dataPermission.shared.join('; ') : '—') + ' |');
  lines.push('| Veri izni (paylaşmadığı) | ' + (m.dataPermission.withheld.length ? m.dataPermission.withheld.join('; ') : '—') + ' |');
  lines.push('| Alıntı | "' + m.quote.replace(/\|/g, '\\|') + '" |');
  lines.push('| Onam formu | ' + record.consent.file + ' (beyan: ' + record.consent.at + ') |');
  lines.push('');
  lines.push('## Takılma noktaları');
  lines.push('');
  if (!m.stuck.length) {
    lines.push('- Kayıt yok.');
  } else {
    for (const s of m.stuck) lines.push('- **' + s.category + '** — ' + s.note);
  }
  lines.push('');
  lines.push('## Olay zaman çizelgesi');
  lines.push('');
  lines.push('| # | Saat | Olay | Not |');
  lines.push('|---:|---|---|---|');
  for (const e of record.events) {
    const d = e.data || {};
    const extra = [d.category, d.note, d.found != null ? (d.found ? 'kart: bulundu' : 'kart: bulunamadı') : '', d.shared ? 'paylaştı: ' + (d.shared.join('; ') || '—') : '', d.withheld ? 'paylaşmadı: ' + (d.withheld.join('; ') || '—') : '']
      .filter(Boolean)
      .join(' · ');
    lines.push('| ' + e.seq + ' | ' + e.at + ' | ' + e.event + ' | ' + extra.replace(/\|/g, '\\|') + ' |');
  }
  lines.push('');
  lines.push('## Bütünlük');
  lines.push('');
  lines.push('- Olay sayısı: ' + record.eventCount + ' · günlük ucu: `' + record.logHash.slice(0, 16) + '…`');
  lines.push('- Kayıt özeti: `' + record.recordHash.slice(0, 16) + '…`');
  lines.push('');
  return lines.join('\n');
}

// ── doğrulama ────────────────────────────────────────────────────────────────

export function validateRecord(record) {
  const errors = [];
  const warnings = [];
  const err = (code, message) => errors.push({ code, message });
  const warn = (code, message) => warnings.push({ code, message });

  if (!record || typeof record !== 'object') {
    return { valid: false, errors: [{ code: 'E_NOT_OBJECT', message: 'kayıt nesne değil' }], warnings };
  }
  if (record.v !== 1 || record.kind !== 'a07-session') err('E_VERSION', 'kayıt sürümü/türü tanınmıyor');
  if (!PARTICIPANT_RE.test(String(record.participant || ''))) err('E_BAD_PARTICIPANT', 'katılımcı kimliği geçersiz');

  // Kayıt özeti: recordHash alanı dışındaki her şeyi kapsar.
  if (typeof record.recordHash !== 'string') {
    err('E_NO_RECORD_HASH', 'kayıt özeti yok');
  } else {
    const copy = { ...record };
    delete copy.recordHash;
    if (sha256(canonical(copy)) !== record.recordHash) err('E_RECORD_HASH', 'kayıt elle değiştirilmiş (özet uyuşmuyor)');
  }

  // Günlük zinciri.
  const events = Array.isArray(record.events) ? record.events : [];
  if (!events.length) {
    err('E_NO_EVENTS', 'olay günlüğü boş');
  } else {
    let prev = GENESIS;
    let chainOk = true;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || ev.seq !== i + 1 || ev.prev !== prev || ev.hash !== eventHash(ev, prev)) {
        chainOk = false;
        err('E_LOG_HASH', 'olay günlüğü zinciri kopuk/uyuşmuyor (olay ' + (i + 1) + ')');
        break;
      }
      prev = ev.hash;
    }
    if (chainOk && record.logHash !== prev) err('E_LOG_HASH', 'günlük ucu kayıttaki özetle uyuşmuyor');
    if (chainOk && record.eventCount !== events.length) err('E_EVENT_COUNT', 'olay sayısı kayıtla uyuşmuyor');
  }

  if (record.external !== true) err('E_EXTERNAL', 'katılımcı dış geliştirici olarak işaretlenmemiş');
  if (!record.consent || record.consent.signed !== true || !String(record.consent.file || '').trim()) {
    err('E_CONSENT', 'imzalı onam beyanı/referansı yok');
  }

  const m = record.measures || {};
  const by = (name) => events.filter((e) => e.event === name);
  const taskStart = by('task_start')[0];
  const firstPass = by('first_pass')[0];
  if (!taskStart) err('E_NO_TASK_START', 'görev başlangıcı işareti yok');
  if (!firstPass) err('E_NO_FIRST_PASS', 'ilk doğrulanmış değişiklik işareti yok');
  if (taskStart && firstPass) {
    const a = isoMs(taskStart.at);
    const b = isoMs(firstPass.at);
    if (a == null || b == null) err('E_BAD_TIME', 'olay zamanı okunamıyor');
    else if (b < a) err('E_ORDER', 'first_pass, task_start öncesinde');
    else {
      const computed = Math.round((b - a) / 1000);
      if (m.timeToFirstVerifiedSec !== computed) err('E_DURATION', 'süre olaylarla uyuşmuyor (' + m.timeToFirstVerifiedSec + ' ≠ ' + computed + ')');
      if (computed > 5 * 60) warn('W_OVER_TARGET', 'ilk doğrulanmış değişiklik 5 dk hedefinin üzerinde (' + fmtDuration(computed) + ')');
    }
  }
  const firstChange = by('first_change')[0];
  if (firstChange && taskStart) {
    const c = isoMs(firstChange.at);
    const a = isoMs(taskStart.at);
    if (c != null && a != null) {
      const computed = Math.round((c - a) / 1000);
      if (m.timeToFirstChangeSec !== computed) err('E_DURATION', 'ilk değişiklik süresi uyuşmuyor');
    }
  }

  const helps = by('help').length;
  if (m.helpCount !== helps) err('E_HELP_COUNT', 'yardım sayısı olaylarla uyuşmuyor (' + m.helpCount + ' ≠ ' + helps + ')');

  const stuckEvents = by('stuck');
  if (!Array.isArray(m.stuck)) err('E_STUCK', 'takılma listesi yok');
  else {
    if (m.stuck.length !== stuckEvents.length) err('E_STUCK', 'takılma listesi olaylarla uyuşmuyor');
    for (const s of stuckEvents) {
      if (!normalizeStuckCategory(s.data.category)) err('E_STUCK_CATEGORY', 'geçersiz takılma kategorisi: ' + s.data.category);
      if (!String(s.data.note || '').trim()) err('E_STUCK_NOTE', 'takılma notu boş');
    }
  }

  const card = by('result_card')[0];
  if (!card) err('E_NO_CARD', 'sonuç kartı işareti yok');
  else if (typeof m.resultCardFound !== 'boolean' || m.resultCardFound !== (card.data.found === true)) {
    err('E_CARD_MISMATCH', 'sonuç kartı değeri işaretle uyuşmuyor');
  }

  const perm = by('data_permission')[0];
  if (!perm) err('E_NO_DATA_PERMISSION', 'veri izni seçimi kaydedilmemiş');
  else {
    const dp = m.dataPermission || {};
    if (!Array.isArray(dp.shared) || !Array.isArray(dp.withheld)) err('E_DATA_PERMISSION', 'veri izni listeleri eksik');
    else {
      if (canonical(dp.shared) !== canonical(perm.data.shared || []) || canonical(dp.withheld) !== canonical(perm.data.withheld || [])) {
        err('E_DATA_PERMISSION', 'veri izni kaydı işaretle uyuşmuyor');
      }
      if (!dp.shared.length && !dp.withheld.length) warn('W_EMPTY_DATA_CHOICE', 'hiçbir paylaşım seçimi kaydedilmemiş (iki liste de boş)');
    }
  }

  if (!m.quote || String(m.quote).trim().length < 3) err('E_NO_QUOTE', 'geri bildirim alıntısı yok');

  const started = isoMs(record.startedAt);
  const finished = isoMs(record.finishedAt);
  if (started == null || finished == null) err('E_BAD_TIME', 'oturum başlangıç/bitiş zamanı okunamıyor');
  else if (finished < started) err('E_ORDER', 'bitiş, başlangıçtan önce');
  else {
    const total = (finished - started) / 1000;
    if (total > 6 * 3600) warn('W_LONG_SESSION', 'oturum 6 saatten uzun; kayıt gözden geçirilmeli');
  }

  return { valid: errors.length === 0, errors, warnings };
}

export function loadRecord(file) {
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new SessionError('E_RECORD_JSON', 'kayıt JSON değil: ' + e.message);
  }
}

// ── durum ────────────────────────────────────────────────────────────────────

export function status({ dir } = {}) {
  if (!dir) throw new SessionError('E_BAD_DIR', 'kayıt dizini yok');
  const root = path.join(dir, 'sessions');
  const rows = [];
  if (fs.existsSync(root)) {
    for (const name of fs.readdirSync(root).sort()) {
      const p = path.join(root, name);
      if (!fs.statSync(p).isDirectory()) continue;
      const rp = path.join(p, 'record.json');
      if (!fs.existsSync(rp)) {
        let events = 0;
        const lp = path.join(p, 'events.jsonl');
        if (fs.existsSync(lp)) events = fs.readFileSync(lp, 'utf8').split(/\r?\n/).filter(Boolean).length;
        rows.push({ participant: name, state: 'YARIM', counted: false, detail: 'record.json yok (' + events + ' olay)' });
        continue;
      }
      let rec;
      try {
        rec = loadRecord(rp);
      } catch (e) {
        rows.push({ participant: name, state: 'GEÇERSİZ', counted: false, detail: e.code + ': ' + e.message });
        continue;
      }
      const v = validateRecord(rec);
      if (!v.valid) {
        rows.push({ participant: name, state: 'GEÇERSİZ', counted: false, detail: v.errors.map((e) => e.code).join(', ') });
      } else if (rec.external !== true) {
        rows.push({ participant: name, state: 'İÇ', counted: false, detail: 'dış geliştirici değil — sayılmaz' });
      } else {
        rows.push({
          participant: name,
          state: 'GEÇERLİ',
          counted: true,
          detail: fmtDuration(rec.measures.timeToFirstVerifiedSec) + ' · yardım ' + rec.measures.helpCount + ' · kart ' + (rec.measures.resultCardFound ? 'E' : 'H'),
        });
      }
    }
  }
  const counted = rows.filter((r) => r.counted).length;
  return { rows, counted, gateOpen: counted >= 5, required: 5 };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function repoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

function appVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(repoRoot(), 'package.json'), 'utf8')).version || null;
  } catch {
    return null;
  }
}

function usage() {
  console.log(`A07 oturum aracı — oturum YÜRÜTMEZ, yalnız kayıt tutar ve doğrular.

  node tools/a07-session.mjs start  --id P1 [--dir artifacts/a07]
  node tools/a07-session.mjs mark   --id P1 --event task_start|first_change|first_pass|help|stuck|result_card|data_permission|feedback
                                    [--note "..."] [--category "..."] [--found|--not-found] [--shared "a;b"] [--withheld "c"]
  node tools/a07-session.mjs finish --id P1 --consent --consent-file "ONAM-P1.pdf" --external --quote "..."
                                    [--card-found|--card-not-found] [--shared "a;b"] [--withheld "c"] [--provider "..."] [--model "..."] [--screen]
  node tools/a07-session.mjs status [--dir artifacts/a07] [--require 5] [--json]
  node tools/a07-session.mjs validate <record.json>

Takılma kategorileri: ${STUCK_CATEGORIES.join(' · ')}
A07 kapısı yalnız GEÇERLİ ve DIŞ oturumları sayar; boş/yarım/iç kayıt sayılmaz.`);
}

export function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  const args = parseArgs(argv.slice(1));
  const dir = path.resolve(args.dir || path.join(repoRoot(), 'artifacts', 'a07'));
  try {
    if (cmd === 'start') {
      const res = startSession({
        dir,
        participant: args.id,
        meta: { appVersion: appVersion() },
      });
      console.log('BAŞLADI ' + res.participant + ' — ' + res.at);
      console.log('Günlük: ' + path.relative(repoRoot(), res.path));
      return 0;
    }
    if (cmd === 'mark') {
      const found = args.found === true ? true : args['not-found'] === true ? false : undefined;
      const ev = markEvent({
        dir,
        participant: args.id,
        event: args.event,
        note: typeof args.note === 'string' ? args.note : undefined,
        category: typeof args.category === 'string' ? args.category : undefined,
        found,
        shared: typeof args.shared === 'string' ? args.shared : args.shared === true ? '' : undefined,
        withheld: typeof args.withheld === 'string' ? args.withheld : args.withheld === true ? '' : undefined,
      });
      console.log('İŞARET #' + ev.seq + ' ' + ev.event + ' — ' + ev.at);
      return 0;
    }
    if (cmd === 'finish') {
      const found = args['card-found'] === true ? true : args['card-not-found'] === true ? false : undefined;
      const res = finishSession({
        dir,
        participant: args.id,
        consent: args.consent === true,
        consentFile: typeof args['consent-file'] === 'string' ? args['consent-file'] : null,
        external: args.external === true,
        quote: typeof args.quote === 'string' ? args.quote : null,
        cardFound: found,
        shared: typeof args.shared === 'string' ? args.shared : args.shared === true ? '' : undefined,
        withheld: typeof args.withheld === 'string' ? args.withheld : args.withheld === true ? '' : undefined,
        provider: typeof args.provider === 'string' ? args.provider : null,
        model: typeof args.model === 'string' ? args.model : null,
        screenRecorded: args.screen === true,
      });
      console.log('KAYIT ' + (res.valid ? 'GEÇERLİ' : 'GEÇERSİZ') + ' — ' + path.relative(repoRoot(), res.file));
      console.log('Markdown: ' + path.relative(repoRoot(), res.markdown));
      for (const e of res.errors) console.log('  ✗ ' + e.code + ': ' + e.message);
      for (const w of res.warnings) console.log('  ! ' + w.code + ': ' + w.message);
      return res.valid ? 0 : 1;
    }
    if (cmd === 'status') {
      const st = status({ dir });
      if (args.json === true) {
        console.log(JSON.stringify(st, null, 2));
      } else {
        console.log('— A07 oturum durumu · ' + path.relative(repoRoot(), dir) + ' —');
        if (!st.rows.length) console.log('  (kayıt yok)');
        for (const r of st.rows) console.log('  ' + r.participant + '  ' + r.state.padEnd(8) + ' ' + r.detail);
        console.log('Geçerli dış oturum: ' + st.counted + '/' + st.required + ' — A07 kapısı ' + (st.gateOpen ? 'AÇIK' : 'KAPALI'));
      }
      const need = args.require === undefined ? null : Number(args.require);
      if (need != null && Number.isFinite(need) && st.counted < need) return 1;
      return 0;
    }
    if (cmd === 'validate') {
      const file = args._[0];
      if (!file) {
        console.error('kullanım: validate <record.json>');
        return 2;
      }
      const rec = loadRecord(path.resolve(file));
      const v = validateRecord(rec);
      console.log((v.valid ? 'GEÇERLİ' : 'GEÇERSİZ') + ' — ' + file);
      for (const e of v.errors) console.log('  ✗ ' + e.code + ': ' + e.message);
      for (const w of v.warnings) console.log('  ! ' + w.code + ': ' + w.message);
      return v.valid ? 0 : 1;
    }
    usage();
    return cmd ? 2 : 0;
  } catch (e) {
    console.error('HATA ' + (e.code || '') + ': ' + e.message);
    return 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exitCode = main();
