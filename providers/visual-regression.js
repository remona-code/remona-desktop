#!/usr/bin/env node
// reMona — E13 görsel regresyon çekirdeği (SAF; ağ/Electron YOK).
//
// NE YAPAR:
//   Üç genişlikte (390/768/1280) önce/sonra RGBA bitmap'lerini karşılaştırır,
//   değişen hücreleri birleştirip bölge kutuları üretir; erişilebilirlik
//   ağacının eklenen/silinen/değişen düğümlerini çıkarır. Kayıt ve görüntüler
//   `<workspace>/.remona/visual-regression/<runId>/` altına yazılır.
//
// SÖZLEŞME:
//   · Bitmap {width,height,data}; data RGBA (veya BGRA) ve
//     width*height*4 bayt olmalı. Boyut uyuşmazlığı hata, tahmin yok.
//   · Değişim eşiği varsayılan 24 (kanal başına en büyük fark); hücre 16 px.
//   · Bölgeler deterministiktir: hücreler 4-komşu birleştirilir, y/x sırası.
//   · Kayıt kimliği içerikten türetilir (`vreg1-…`); saat yalnız verilirse girer.
'use strict';

const crypto = require('crypto');
const fsDefault = require('fs');
const path = require('path');

const SCHEMA = 1;
const WIDTHS = Object.freeze([390, 768, 1280]);
const PHASES = Object.freeze(['before', 'after']);
const CELL = 16;
const PIXEL_DELTA = 24;
const MAX_REGIONS = 40;
const MAX_A11Y = 100;
const ROOT_REL = '.remona/visual-regression';
const ID_PREFIX = 'vreg1-';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PATH_UNSAFE = /[<>:"/\\|?*\u0000-\u001f]/;

class VisualError extends Error {
  constructor(code, message, field) {
    super(message || code);
    this.code = code;
    this.field = field || '';
  }
}
const err = (code, field, message) => ({ ok: false, error: code, field: field || '', message: message || code });

function str(v) { return String(v == null ? '' : v); }

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
function sha256(text) { return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex'); }

function runDirName(runId) {
  const id = str(runId);
  return PATH_UNSAFE.test(id) ? encodeURIComponent(id) : id;
}
function runDirOf(workspace, runId) {
  return path.join(workspace, ROOT_REL, runDirName(runId));
}

function getBitmap(bm, field) {
  if (!bm || typeof bm !== 'object') throw new VisualError('bitmap_missing', '', field);
  const width = Number(bm.width);
  const height = Number(bm.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new VisualError('bitmap_bad_size', '', field);
  }
  const data = bm.data;
  if (!Buffer.isBuffer(data) && !(data instanceof Uint8Array)) throw new VisualError('bitmap_bad_data', '', field);
  const need = width * height * 4;
  if (data.length !== need) throw new VisualError('bitmap_bad_length', '', field);
  return { width, height, data };
}

// diffBitmaps — iki aynı boyutlu bitmap arasındaki değişen bölgeler.
function diffBitmaps(before, after, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  let b;
  let a;
  try {
    b = getBitmap(before, 'before');
    a = getBitmap(after, 'after');
  } catch (e) {
    return err(e.code, e.field, e.message);
  }
  if (b.width !== a.width || b.height !== a.height) {
    return err('dimension_mismatch', 'bitmap', `${b.width}x${b.height} ≠ ${a.width}x${a.height}`);
  }
  const delta = Number.isFinite(Number(o.threshold)) && Number(o.threshold) >= 0 ? Number(o.threshold) : PIXEL_DELTA;
  const cellSize = Number.isFinite(Number(o.cell)) && Number(o.cell) >= 1 ? Math.min(64, Math.round(Number(o.cell))) : CELL;
  const cols = Math.ceil(b.width / cellSize);
  const rows = Math.ceil(b.height / cellSize);
  const changed = new Uint8Array(cols * rows);
  let changedPixels = 0;
  for (let y = 0; y < b.height; y++) {
    for (let x = 0; x < b.width; x++) {
      const i = (y * b.width + x) * 4;
      const d = Math.max(
        Math.abs(b.data[i] - a.data[i]),
        Math.abs(b.data[i + 1] - a.data[i + 1]),
        Math.abs(b.data[i + 2] - a.data[i + 2]),
        Math.abs(b.data[i + 3] - a.data[i + 3]),
      );
      if (d > delta) {
        changedPixels++;
        changed[(Math.floor(y / cellSize) * cols) + Math.floor(x / cellSize)] = 1;
      }
    }
  }
  // 4-komşu bileşenler → dikdörtgen kutular.
  const seen = new Uint8Array(cols * rows);
  const regions = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!changed[idx] || seen[idx]) continue;
      const queue = [[c, r]];
      seen[idx] = 1;
      let minC = c;
      let maxC = c;
      let minR = r;
      let maxR = r;
      let cells = 0;
      while (queue.length) {
        const [cc, rr] = queue.pop();
        cells++;
        if (cc < minC) minC = cc;
        if (cc > maxC) maxC = cc;
        if (rr < minR) minR = rr;
        if (rr > maxR) maxR = rr;
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nc = cc + dc;
          const nr = rr + dr;
          if (nc < 0 || nc >= cols || nr < 0 || nr >= rows) continue;
          const ni = nr * cols + nc;
          if (changed[ni] && !seen[ni]) { seen[ni] = 1; queue.push([nc, nr]); }
        }
      }
      regions.push({
        x: minC * cellSize,
        y: minR * cellSize,
        w: Math.min(b.width, (maxC + 1) * cellSize) - minC * cellSize,
        h: Math.min(b.height, (maxR + 1) * cellSize) - minR * cellSize,
        cells,
      });
    }
  }
  regions.sort((x, y) => (x.y - y.y) || (x.x - y.x));
  return {
    ok: true,
    width: b.width,
    height: b.height,
    totalPixels: b.width * b.height,
    changedPixels,
    regions: regions.slice(0, MAX_REGIONS),
  };
}

function a11yNode(raw) {
  const n = raw && typeof raw === 'object' ? raw : {};
  return {
    key: str(n.key || n.selector || ''),
    role: str(n.role || '').toLowerCase(),
    tag: str(n.tag || '').toLowerCase(),
    name: str(n.name || n.label || ''),
    interactive: n.interactive === true,
  };
}

function a11yId(n, i) {
  return n.key || `${n.role}|${n.tag}|${n.name}|${i}`;
}

// diffA11y — erişilebilirlik ağacı düğüm farkı. Anahtar `key` (DOM yolu);
// yoksa rol+etiket+tür. Sıra deterministiktir (ad/anahtar).
function diffA11y(before, after) {
  const bList = Array.isArray(before) ? before.map(a11yNode) : [];
  const aList = Array.isArray(after) ? after.map(a11yNode) : [];
  const bMap = new Map();
  const aMap = new Map();
  bList.forEach((n, i) => bMap.set(a11yId(n, i), n));
  aList.forEach((n, i) => aMap.set(a11yId(n, i), n));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [id, n] of aMap) {
    if (!bMap.has(id)) added.push(n);
    else {
      const old = bMap.get(id);
      const fields = ['role', 'tag', 'name', 'interactive'].filter((f) => old[f] !== n[f]);
      if (fields.length) changed.push({ key: id, fields, before: old, after: n });
    }
  }
  for (const [id, n] of bMap) if (!aMap.has(id)) removed.push(n);
  const sortBy = (x, y) => str(x.name || x.key).localeCompare(str(y.name || y.key), 'tr');
  added.sort(sortBy);
  removed.sort(sortBy);
  changed.sort((x, y) => str(x.key).localeCompare(str(y.key), 'tr'));
  return {
    added: added.slice(0, MAX_A11Y),
    removed: removed.slice(0, MAX_A11Y),
    changed: changed.slice(0, MAX_A11Y),
    counts: { added: added.length, removed: removed.length, changed: changed.length },
  };
}

// buildRecord — üç genişlik + iki faz + a11y farkından içerik kimlikli kayıt.
function buildRecord(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const runId = str(d.runId).trim();
  if (!SAFE_ID.test(runId)) return err('bad_run_id', 'runId');
  const url = str(d.url).trim().slice(0, 2000);
  const shots = Array.isArray(d.widths) ? d.widths : [];
  if (shots.length !== WIDTHS.length) return err('widths_incomplete', 'widths');
  const used = new Set();
  const widths = [];
  for (const item of shots) {
    const width = Number(item && item.width);
    if (WIDTHS.indexOf(width) < 0) return err('width_invalid', 'widths');
    if (used.has(width)) return err('width_duplicate', 'widths');
    used.add(width);
    const diff = diffBitmaps(item.before, item.after, d);
    if (!diff.ok) return Object.assign({}, diff, { width });
    widths.push({
      width,
      beforeRef: `${ROOT_REL}/${runDirName(runId)}/${width}-before.png`,
      afterRef: `${ROOT_REL}/${runDirName(runId)}/${width}-after.png`,
      regions: diff.regions,
      changedPixels: diff.changedPixels,
      totalPixels: diff.totalPixels,
    });
  }
  for (const width of WIDTHS) if (!used.has(width)) return err('width_missing', 'widths');
  widths.sort((a, b) => a.width - b.width);
  const a11y = diffA11y(d.a11yBefore, d.a11yAfter);
  const body = {
    v: SCHEMA,
    kind: 'visual-regression',
    runId,
    url,
    sourceHash: str(d.sourceHash).slice(0, 200),
    widths,
    a11y,
    recordedAt: Number.isFinite(Number(d.recordedAt)) ? Math.max(0, Math.round(Number(d.recordedAt))) : 0,
  };
  const visualId = ID_PREFIX + sha256(canonical(body)).slice(0, 16);
  return { ok: true, record: Object.assign({ visualId }, body) };
}

function collectShots(images) {
  const out = [];
  for (const it of Array.isArray(images) ? images : []) {
    if (!it || typeof it !== 'object') continue;
    const width = Number(it.width);
    const phase = str(it.phase || it.stage).toLowerCase();
    if (WIDTHS.indexOf(width) < 0 || PHASES.indexOf(phase) < 0) continue;
    const data = it.data || it.buffer || it.bytes;
    if (!Buffer.isBuffer(data) || data.length < 8 || !data.subarray(0, 8).equals(PNG_MAGIC)) continue;
    out.push({ width, phase, data });
  }
  return out;
}

function saveVisual(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fs = o.fs || fsDefault;
  const workspace = o.workspace ? path.resolve(str(o.workspace)) : '';
  if (!workspace) return err('bad_workspace', 'workspace');
  const record = o.record;
  if (!record || typeof record !== 'object' || record.kind !== 'visual-regression') return err('bad_record', 'record');
  if (!SAFE_ID.test(str(record.runId))) return err('bad_run_id', 'runId');
  if (!new RegExp('^' + ID_PREFIX + '[0-9a-f]{16}$').test(str(record.visualId))) return err('bad_visual_id', 'visualId');
  const shots = collectShots(o.images);
  if (shots.length !== WIDTHS.length * PHASES.length) return err('images_incomplete', 'images');
  const dir = runDirOf(workspace, record.runId);
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return err('mkdir_failed', 'workspace'); }
  try {
    for (const s of shots) {
      fs.writeFileSync(path.join(dir, s.width + '-' + s.phase + '.png'), s.data);
    }
    fs.writeFileSync(path.join(dir, record.visualId + '.json'), JSON.stringify(record, null, 2), 'utf8');
  } catch (e) {
    return err('write_failed', 'fs', str(e && e.message));
  }
  return { ok: true, record, dir, sidecar: path.join(dir, record.visualId + '.json') };
}

function loadShot(fs, workspace, ref) {
  const clean = str(ref).replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean) || clean.split('/').some((p) => !p || p === '.' || p === '..')) {
    return { ok: false, code: 'ref_invalid' };
  }
  const file = path.join(workspace, clean.split('/').join(path.sep));
  try {
    const data = fs.readFileSync(file);
    if (data.length < 8 || !data.subarray(0, 8).equals(PNG_MAGIC)) return { ok: false, code: 'not_png' };
    return { ok: true, data };
  } catch {
    return { ok: false, code: 'image_missing' };
  }
}

function readVisual(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fs = o.fs || fsDefault;
  const workspace = o.workspace ? path.resolve(str(o.workspace)) : '';
  if (!workspace) return err('bad_workspace', 'workspace');
  const runId = str(o.runId).trim();
  if (!SAFE_ID.test(runId)) return err('bad_run_id', 'runId');
  const dir = runDirOf(workspace, runId);
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /^vreg1-[0-9a-f]{16}\.json$/.test(n)).sort(); } catch { names = []; }
  const items = [];
  for (const name of names) {
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch { continue; }
    const images = {};
    for (const w of rec.widths || []) {
      for (const phase of PHASES) {
        const hit = loadShot(fs, workspace, w[phase + 'Ref']);
        if (hit.ok && o.inline === true) {
          images[w.width + ':' + phase] = 'data:image/png;base64,' + hit.data.toString('base64');
        }
      }
    }
    items.push({
      visualId: rec.visualId,
      runId: rec.runId,
      url: rec.url,
      record: rec,
      ...(o.inline === true ? { images } : {}),
    });
  }
  return { ok: true, runId, total: items.length, items };
}

function readForPayload(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fs = o.fs || fsDefault;
  const workspace = str(o.workspace || '');
  const runId = str(o.runId || '');
  if (!workspace || !runId) return err('bad_context');
  let dir = '';
  try { dir = runDirOf(workspace, runId); } catch { return err('bad_context'); }
  if (!fs.existsSync(dir)) return { ok: true, items: [], imagesDropped: false };
  const maxBytes = Number(o.maxBytes) > 0 ? Number(o.maxBytes) : 8 * 1024 * 1024;
  let r = readVisual({ workspace, runId, inline: true });
  if (!r || r.ok !== true) return err('read_failed');
  if (!r.total) return { ok: true, items: [], imagesDropped: false };
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(r.items), 'utf8'); } catch { size = maxBytes + 1; }
  if (size > maxBytes) {
    r = readVisual({ workspace, runId, inline: false });
    if (!r || r.ok !== true) return err('read_failed');
    return { ok: true, items: r.items, imagesDropped: true };
  }
  return { ok: true, items: r.items, imagesDropped: false };
}

module.exports = {
  SCHEMA, WIDTHS, PHASES, ROOT_REL, ID_PREFIX, CELL, PIXEL_DELTA,
  canonical, sha256, diffBitmaps, diffA11y, buildRecord, saveVisual, readVisual, readForPayload, runDirOf,
};
