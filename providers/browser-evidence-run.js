#!/usr/bin/env node
// reMona — C09 canlı kanıt üretiminin SAF yardımcıları.
//
// Bu modül ağ/Electron/açık saat kullanmaz; yalnız verilen baytları ve
// alanları doğrular. `providers/agent.js` (main) renderer'dan gelen iki
// genişlikli PNG'leri buradan geçirip `browser-evidence.saveEvidence`'a verir.
//
// SÖZLEŞME
//   · Görüntü data URL'i yalnız `data:image/png;base64,…` olabilir.
//   · PNG'nin GERÇEK genişliği (IHDR) istenen 390/1280 ile eşleşmek zorunda;
//     ölçeklenmiş bir kare "1280" diye kaydedilemez (fail-closed).
//   · Adım hedefi SIR TAŞIMAZ: yazılan metin, eval kaynağı ve URL sorgusu
//     kayda girmez; yalnız ref/selector/anahtar/kısa yol yazılır.
'use strict';

const fsDefault = require('fs');
const browserEvidence = require('./browser-evidence');

const REQUIRED_WIDTHS = browserEvidence.REQUIRED_WIDTHS; // [390, 1280]
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DATA_URL_RE = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/;
const STEP_ACTION_MAX = 40;
const STEP_TARGET_MAX = 200;
const DEFAULT_PAYLOAD_MAX = 8 * 1024 * 1024;

function err(code, field, extra) {
  return Object.assign({ ok: false, error: code, field: field || '' }, extra || {});
}

function clip(v, n) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) : s;
}

// pngWidth — PNG imzası + IHDR'dan piksel genişliği. Geçersizse 0.
function pngWidth(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return 0;
  if (!buffer.subarray(0, 8).equals(PNG_MAGIC)) return 0;
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return 0;
  return buffer.readUInt32BE(16) || 0;
}

// decodeShot — data:image/png;base64 → Buffer + gerçek genişlik.
function decodeShot(dataUrl) {
  const m = DATA_URL_RE.exec(String(dataUrl == null ? '' : dataUrl));
  if (!m) return err('shot_not_png', 'dataUrl');
  let data;
  try { data = Buffer.from(m[1].replace(/\s+/g, ''), 'base64'); } catch { return err('shot_not_png', 'dataUrl'); }
  const width = pngWidth(data);
  if (!width) return err('shot_not_png', 'dataUrl');
  return { ok: true, data, width };
}

// validateShots — tek fazın kareleri: her genişlik en çok bir kez, PNG
// gerçek genişliği istenenle aynı. Dönüş: {ok, shots:[{width,data}]}.
function validateShots(list) {
  if (!Array.isArray(list)) return err('images_missing');
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') return err('image_invalid');
    const width = Number(raw.width);
    if (REQUIRED_WIDTHS.indexOf(width) < 0) return err('width_invalid', '', { width });
    if (seen.has(width)) return err('width_duplicate', '', { width });
    seen.add(width);
    const dec = decodeShot(raw.dataUrl);
    if (!dec.ok) return err(dec.error, '', { width });
    if (dec.width !== width) return err('image_width_mismatch', '', { width, actual: dec.width });
    out.push({ width, data: dec.data });
  }
  return { ok: true, shots: out };
}

// buildImages — before/after ikişer kare; her genişlik tam bir kez ve PNG
// gerçek genişliği istenenle aynı olmalı. Dönüş: saveEvidence'ın beklediği dizi.
function buildImages(before, after) {
  const b = validateShots(before);
  if (!b.ok) return Object.assign({}, b, { field: b.field || 'before' });
  const a = validateShots(after);
  if (!a.ok) return Object.assign({}, a, { field: a.field || 'after' });
  const out = [];
  for (const width of REQUIRED_WIDTHS) {
    const bs = b.shots.find((s) => s.width === width);
    const as = a.shots.find((s) => s.width === width);
    if (!bs) return err('image_missing', 'before', { width });
    if (!as) return err('image_missing', 'after', { width });
    out.push({ width, phase: 'before', data: bs.data, mime: 'image/png' });
    out.push({ width, phase: 'after', data: as.data, mime: 'image/png' });
  }
  return { ok: true, images: out };
}

// stepOf — tarayıcı eylemini kanıt adımına çevirir; DEĞER/SIR taşımaz.
function stepOf(action, args) {
  const a = String(action == null ? '' : action).trim().toLowerCase();
  if (!a) return null;
  const p = args && typeof args === 'object' ? args : {};
  let target = '';
  switch (a) {
    case 'click':
    case 'hover':
    case 'select_option':
    case 'select':
    case 'type':
    case 'upload':
      target = p.ref || p.selector || '';
      if (!target && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) target = `${p.x},${p.y}`;
      break;
    case 'press':
      target = p.key || '';
      break;
    case 'goto':
    case 'tab_open':
      target = urlTarget(p.url);
      break;
    case 'scroll':
      target = p.ref || (p.dy != null ? String(p.dy) : '');
      break;
    case 'drag':
      target = `${p.startRef || '?'}→${p.endRef || '?'}`;
      break;
    case 'device':
      target = p.device || (p.width != null ? `${p.width}x${p.height != null ? p.height : ''}` : '');
      break;
    case 'tab_select':
    case 'tab_close':
      target = p.tab == null ? '' : String(p.tab);
      break;
    case 'storage':
      target = p.what || 'all';
      break;
    case 'back':
    case 'forward':
    case 'reload':
    case 'stop':
      target = 'sayfa';
      break;
    case 'eval':
      target = '(eval)';
      break;
    default:
      return null;
  }
  target = clip(target, STEP_TARGET_MAX);
  if (!target) return null;
  return { action: clip(a, STEP_ACTION_MAX), target };
}

// urlTarget — sorgu ve kimlik bilgisi adım hedefine girmez.
function urlTarget(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s);
    return clip((u.origin + u.pathname).replace(/\/$/, ''), STEP_TARGET_MAX);
  } catch {
    return clip(s.split(/[?#]/)[0], STEP_TARGET_MAX);
  }
}

// readForPayload — koşunun kanıt öğelerini karta verir. Görüntüler 8 MB
// tavanını aşarsa görüntüsüz (refs-only) okunur; kayıt yine görünür.
function readForPayload(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fsImpl = o.fs && typeof o.fs.existsSync === 'function' ? o.fs : fsDefault;
  const workspace = String(o.workspace || '').trim();
  const runId = String(o.runId || '').trim();
  if (!workspace || !runId) return err('bad_context');
  let dir = '';
  try { dir = browserEvidence.runDirOf(workspace, runId); } catch { return err('bad_context'); }
  if (!fsImpl.existsSync(dir)) return { ok: true, items: [], imagesDropped: false };
  const maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : DEFAULT_PAYLOAD_MAX;
  const read = (inline) => browserEvidence.readRun({ workspace, runId, inline });
  let r = read(true);
  if (!r || r.ok !== true) return err('read_failed', '', { detail: r && r.error });
  if (!r.total) return { ok: true, items: [], imagesDropped: false };
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(r.items), 'utf8'); } catch { size = maxBytes + 1; }
  if (size > maxBytes) {
    r = read(false);
    if (!r || r.ok !== true) return err('read_failed', '', { detail: r && r.error });
    return { ok: true, items: r.items, imagesDropped: true };
  }
  return { ok: true, items: r.items, imagesDropped: false };
}

module.exports = {
  REQUIRED_WIDTHS,
  DEFAULT_PAYLOAD_MAX,
  pngWidth,
  decodeShot,
  validateShots,
  buildImages,
  stepOf,
  urlTarget,
  readForPayload,
};
