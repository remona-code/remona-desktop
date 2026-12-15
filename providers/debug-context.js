#!/usr/bin/env node
// reMona — E12 hata ayıklama bağlamı (SAF çekirdek; ağ/Electron YOK).
//
// E12 kabulü: "Seçilen yığın izi, ilgili simge ve başarısız test bir araya
// gelir. Değişken değerleri varsayılan kapalıdır."
//
// NE YAPAR:
//   JS/TS (`at fn (file:line:col)`) ve Python (`File "x.py", line N, in fn`)
//   yığın izlerini ayrıştırır; çalışma alanı içi kareleri işaretler. Çağıranın
//   verdiği D11 simge bağları + B02 başarısız test özetiyle içerik kimlikli
//   bir bağlam kaydı üretir ve `.remona/debug-context/<runId>/` altına yazar.
//
// DEĞİŞKEN KURALI:
//   `includeVariables` açıkça true değilse kayıt YALNIZ `{included:false}`
//   taşır; çağıran değer göndermiş olsa bile hiçbir değer kayda/ID'ye girmez.
//   Açıksa yalnız ilkel değerler (string/number/boolean/null) ve sınırlı
//   sayıda anahtar alınır; nesne/dizi değerleri alınmaz.
'use strict';

const crypto = require('crypto');
const fsDefault = require('fs');
const path = require('path');

const SCHEMA = 1;
const ROOT_REL = '.remona/debug-context';
const ID_PREFIX = 'dbg1-';
const MAX_FRAMES = 50;
const MAX_STACK_CHARS = 20000;
const MAX_LINKS = 8;
const MAX_VARS = 50;
const VAR_KEY_MAX = 80;
const VAR_TEXT_MAX = 300;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@#-]{0,119}$/;
const PATH_UNSAFE = /[<>:"/\\|?*\u0000-\u001f]/;

function str(v) { return String(v == null ? '' : v); }
function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}
function sha256(text) { return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex'); }
function runDirName(runId) { const id = str(runId); return PATH_UNSAFE.test(id) ? encodeURIComponent(id) : id; }
function runDirOf(workspace, runId) { return path.join(workspace, ROOT_REL, runDirName(runId)); }

function relInside(root, file) {
  const abs = path.resolve(str(file).replace(/^file:\/\//i, '').replace(/^"|"$/g, ''));
  const base = path.resolve(root);
  const rel = path.relative(base, abs);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  return '';
}

// parseStack — JS/TS ve Python yığın izleri. Bilinmeyen satırlar atlanır;
// hiç kare yoksa ok:false. `external` kareler çalışma alanı dışındadır.
function parseStack(text, root) {
  const source = str(text);
  if (!source.trim()) return { ok: false, error: 'stack_empty', frames: [] };
  const frames = [];
  const seen = new Set();
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let fn = '';
    let file = '';
    let lineNo = 1;
    let colNo = 1;
    let py = /^File\s+"(.+?)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?$/.exec(line);
    if (py) {
      file = py[1];
      lineNo = Number(py[2]) || 1;
      fn = str(py[3]).trim();
    } else {
      const js = /^at\s+(?:(.*?)\s+\()?(.+):(\d+):(\d+)\)?\s*$/.exec(line);
      if (!js) continue;
      fn = str(js[1]).replace(/^async\s+/, '').trim();
      file = js[2];
      lineNo = Number(js[3]) || 1;
      colNo = Number(js[4]) || 1;
    }
    const rel = relInside(root, file);
    const key = (rel || file) + ':' + lineNo + ':' + colNo;
    if (seen.has(key)) continue;
    seen.add(key);
    frames.push({
      fn,
      file: rel || file.replace(/\\/g, '/'),
      line: Math.max(1, lineNo),
      col: Math.max(1, colNo),
      external: !rel,
    });
    if (frames.length >= MAX_FRAMES) break;
  }
  if (!frames.length) return { ok: false, error: 'stack_unparsed', frames: [] };
  return { ok: true, frames };
}

function sanitizeVariables(vars) {
  const out = {};
  if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return out;
  for (const key of Object.keys(vars).sort().slice(0, MAX_VARS)) {
    const k = str(key).slice(0, VAR_KEY_MAX);
    const v = vars[key];
    if (v === null || typeof v === 'boolean' || typeof v === 'number') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, VAR_TEXT_MAX);
    // nesne/dizi/function değerleri varsayılan kapalı politikanın parçası:
    // yapısal değerler kayda alınmaz (sır sızma yüzeyi büyümesin).
  }
  return out;
}

function normalizeLinks(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const file = str(raw.file || raw.rel).replace(/\\/g, '/').slice(0, 300);
    if (!file) continue;
    out.push({
      file,
      line: Math.max(1, Number(raw.line) || 1),
      kind: str(raw.kind).slice(0, 40),
      ...(raw.score != null ? { score: Number(raw.score) } : {}),
    });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

function buildRecord(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const runId = str(d.runId).trim();
  if (!SAFE_ID.test(runId)) return { ok: false, error: 'bad_run_id', field: 'runId' };
  const parsed = parseStack(d.stack, d.root);
  if (!parsed.ok) return { ok: false, error: parsed.error, field: 'stack' };
  const symbolRaw = d.symbol && typeof d.symbol === 'object' ? d.symbol : null;
  const symbol = symbolRaw ? {
    name: str(symbolRaw.name).slice(0, 200),
    file: str(symbolRaw.file).replace(/\\/g, '/').slice(0, 300),
    line: Math.max(1, Number(symbolRaw.line) || 1),
    links: normalizeLinks(symbolRaw.links),
  } : null;
  if (!symbol || !symbol.name) return { ok: false, error: 'symbol_missing', field: 'symbol' };
  const ft = d.failingTest && typeof d.failingTest === 'object' ? d.failingTest : null;
  if (!ft || !(Number(ft.failed) > 0)) return { ok: false, error: 'failing_test_missing', field: 'failingTest' };
  const failingTest = {
    runner: str(ft.runner).slice(0, 40),
    testsRun: Number(ft.testsRun) || 0,
    passed: Number(ft.passed) || 0,
    failed: Number(ft.failed) || 0,
    skipped: Number(ft.skipped) || 0,
    evidence: str(ft.evidence).slice(0, 40),
    reason: str(ft.reason).slice(0, 120),
  };
  const includeVariables = d.includeVariables === true;
  const variables = includeVariables
    ? { included: true, values: sanitizeVariables(d.variables) }
    : { included: false };
  // Ham yığın metni de kök yolu taşımasın: kareler göreli, metindeki mutlak
  // kök '.' ile değiştirilir (kullanıcı adı/dizin sızmasın).
  const rootAbs = d.root ? path.resolve(str(d.root)) : '';
  let stackText = str(d.stack).slice(0, MAX_STACK_CHARS);
  if (rootAbs) {
    stackText = stackText.split(rootAbs).join('.');
    stackText = stackText.split(rootAbs.replace(/\\/g, '/')).join('.');
  }
  const body = {
    v: SCHEMA,
    kind: 'debug-context',
    runId,
    stack: {
      text: stackText,
      frames: parsed.frames,
      internal: parsed.frames.filter((f) => !f.external).length,
    },
    symbol,
    failingTest,
    variables,
    recordedAt: Number.isFinite(Number(d.recordedAt)) ? Math.max(0, Math.round(Number(d.recordedAt))) : 0,
  };
  const contextId = ID_PREFIX + sha256(canonical(body)).slice(0, 16);
  return { ok: true, record: Object.assign({ contextId }, body) };
}

function saveContext(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fs = o.fs || fsDefault;
  const workspace = o.workspace ? path.resolve(str(o.workspace)) : '';
  if (!workspace) return { ok: false, error: 'bad_workspace' };
  const record = o.record;
  if (!record || record.kind !== 'debug-context' || !new RegExp('^' + ID_PREFIX + '[0-9a-f]{16}$').test(str(record.contextId))) {
    return { ok: false, error: 'bad_record' };
  }
  const dir = runDirOf(workspace, record.runId);
  try { fs.mkdirSync(dir, { recursive: true }); } catch { return { ok: false, error: 'mkdir_failed' }; }
  const file = path.join(dir, record.contextId + '.json');
  try { fs.writeFileSync(file, JSON.stringify(record, null, 2), 'utf8'); } catch { return { ok: false, error: 'write_failed' }; }
  return { ok: true, record, file, ref: ROOT_REL + '/' + runDirName(record.runId) + '/' + record.contextId + '.json' };
}

function readContext(opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const fs = o.fs || fsDefault;
  const workspace = o.workspace ? path.resolve(str(o.workspace)) : '';
  const runId = str(o.runId).trim();
  const contextId = str(o.contextId).trim();
  if (!workspace) return { ok: false, error: 'bad_workspace' };
  if (!SAFE_ID.test(runId)) return { ok: false, error: 'bad_run_id' };
  if (!new RegExp('^' + ID_PREFIX + '[0-9a-f]{16}$').test(contextId)) return { ok: false, error: 'bad_context_id' };
  try {
    const rec = JSON.parse(fs.readFileSync(path.join(runDirOf(workspace, runId), contextId + '.json'), 'utf8'));
    return { ok: true, record: rec };
  } catch { return { ok: false, error: 'context_not_found' }; }
}

module.exports = {
  SCHEMA, ROOT_REL, ID_PREFIX, MAX_FRAMES, MAX_STACK_CHARS, MAX_LINKS,
  parseStack, sanitizeVariables, buildRecord, saveContext, readContext, runDirOf,
};
