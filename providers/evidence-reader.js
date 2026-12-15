// reMona — ÇEVRİMDIŞI KANIT PAKETİ OKUYUCUSU (C08).
//
// Neden: paylaşılan paketi inceleyen taraf model çağırmadan, ağa çıkmadan ve
// çalışma alanına ihtiyaç duymadan paketin TAHRİF EDİLMEDİĞİNİ doğrulayabilmeli.
// Bu modül `providers/evidence-bundle.js`in ürettiği dizini (ya da tek JSON
// dosyasını) okur:
//
//   1. `manifest.json` biçim/sürüm ve yol güvenliği denetlenir.
//   2. Manifest'te yazılı HER dosyanın sha256'sı ve bayt sayısı yeniden
//      hesaplanır; tutmayan dosya TAM YOLUYLA `tampered`, eksik dosya
//      `missing` olarak işaretlenir.
//   3. Paket özeti (manifest dosya kayıtlarından, yola göre sıralı) yeniden
//      hesaplanır ve `bundleDigest` ile karşılaştırılır.
//   4. Doğrulanan bölümler rapor verisi olarak döner (criteria/evidence/
//      tests/timings/run/files/patch).
//
// ÇEVRİMDIŞI SÖZLEŞMESİ: bu dosya YALNIZ `node:fs`, `node:path` ve
// `node:crypto` yükler. Sağlayıcı, ajan, ağ geçidi, `fetch`, `http(s)`,
// `net`, `dns` YOKTUR; `read()` model/ağ çağrısı yapmaz (denetim bunu sahte
// sağlayıcı ve ağ casuslarıyla kanıtlar). Paket kendi kendine yeter: çalışma
// alanı silinse de okunur.
//
// Sınır: özet BÜTÜNLÜK sağlar, KİMLİK DOĞRULAMA (imza) sağlamaz. Özeti ve
// dosyaları birlikte yeniden yazan bilinçli biri tespit edilemez; imza zinciri
// bu iş paketinin dışındadır (docs/KANIT-PAKETI.md §7).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FORMAT = 'remona-evidence-bundle';
const VERSION = 1;
const MANIFEST = 'manifest.json';
const JSON_SECTIONS = ['criteria.json', 'evidence.json', 'files.json', 'tests.json', 'timings.json', 'run.json', 'logs.json'];

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function byteLen(text) {
  return Buffer.byteLength(String(text), 'utf8');
}

function sortByPath(records) {
  return records.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

// digestOf — manifest özetiyle AYNI kanonik taban: yola göre sıralı
// (path NUL bytes NUL sha256). Zaman damgası tabanda yoktur.
function digestOf(records) {
  const basis = sortByPath(records)
    .map((f) => [f.path, String(f.bytes), f.sha256].join('\u0000'))
    .join('\n');
  return 'sha256-' + sha256(basis);
}

// safeRel — manifest'teki yol paket dizinine göre GÜVENLİ olmalı: mutlak yol,
// sürücü harfi, ters eğik çizgi ve `..` reddedilir.
function safeRel(raw) {
  const p = String(raw == null ? '' : raw);
  if (!p || p.length > 400) return '';
  if (p.indexOf('\\') >= 0 || p.startsWith('/') || /^[A-Za-z]:/.test(p)) return '';
  const segs = p.split('/');
  if (segs.some((s) => s === '..' || s === '.' || s === '')) return '';
  return p;
}

function readText(deps, file) {
  try {
    return { ok: true, text: deps.fs.readFileSync(file, 'utf8') };
  } catch {
    return { ok: false };
  }
}

function parseJson(text) {
  try { return { ok: true, value: JSON.parse(text) }; } catch { return { ok: false }; }
}

function baseFailure(code, message, extra) {
  return Object.assign({
    ok: false,
    valid: false,
    error: message,
    code,
    errors: [{ code, path: '', message }],
    tampered: [],
    missing: [],
    unexpected: [],
    files: [],
    digest: { expected: '', actual: '', valid: false },
    report: null,
  }, extra || {});
}

function walkFiles(root, deps) {
  const out = [];
  const visit = (dir, relBase) => {
    let entries = [];
    try { entries = deps.fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = relBase ? relBase + '/' + e.name : e.name;
      const full = deps.path.join(dir, e.name);
      if (e.isDirectory()) visit(full, rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  visit(root, '');
  return out.sort();
}

// read — paketi okur ve doğrular. `bundlePath` bir DİZİN (manifest.json +
// bölüm dosyaları) ya da `bundleToJson` çıktısı TEK JSON dosyası olabilir.
// Dönen `valid` yalnız tüm dosyalar + paket özeti tuttuğunda true'dur.
function read(bundlePath, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  // Sağlayıcı/model/fs enjeksiyonu: yalnız fs/path denenir; `opts.provider`
  // gibi bilinmeyen bir alan BİLİNÇLİ olarak okunmaz (çağrı yapılmaz).
  const deps = {
    fs: o.fs || fs,
    path: o.path || path,
  };
  const target = String(bundlePath == null ? '' : bundlePath).trim();
  if (!target) return baseFailure('bad_path', 'paket yolu boş');
  const root = deps.path.resolve(target);
  let stat = null;
  try { stat = deps.fs.statSync(root); } catch {
    return baseFailure('not_found', 'paket bulunamadı: ' + root);
  }

  let manifest = null;
  let singleFiles = null;
  let bundleDir = root;
  const errors = [];
  const warnings = [];

  if (stat.isFile()) {
    const got = readText(deps, root);
    if (!got.ok) return baseFailure('read_error', 'paket okunamadı: ' + root);
    const doc = parseJson(got.text);
    if (!doc.ok || !doc.value || typeof doc.value !== 'object') {
      return baseFailure('bad_manifest', 'paket JSON çözülemedi: ' + root);
    }
    manifest = doc.value.manifest && typeof doc.value.manifest === 'object' ? doc.value.manifest : null;
    singleFiles = doc.value.files && typeof doc.value.files === 'object' ? doc.value.files : null;
    bundleDir = deps.path.dirname(root);
    if (!manifest) return baseFailure('bad_manifest', 'manifest alanı yok');
    if (!singleFiles) return baseFailure('bad_manifest', 'files haritası yok');
  } else if (stat.isDirectory()) {
    const manifestPath = deps.path.join(root, MANIFEST);
    const got = readText(deps, manifestPath);
    if (!got.ok) return baseFailure('manifest_missing', 'manifest.json yok: ' + manifestPath);
    const doc = parseJson(got.text);
    if (!doc.ok || !doc.value || typeof doc.value !== 'object') {
      return baseFailure('bad_manifest', 'manifest.json çözülemedi', { manifestPath });
    }
    manifest = doc.value;
  } else {
    return baseFailure('bad_path', 'paket yolu dosya ya da dizin değil: ' + root);
  }

  if (manifest.format !== FORMAT) {
    return baseFailure('bad_format', 'paket biçimi tanınmıyor: ' + String(manifest.format || ''));
  }
  if (Number(manifest.version) !== VERSION) {
    return baseFailure('bad_version', 'paket sürümü desteklenmiyor: ' + String(manifest.version || ''));
  }
  const declaredRaw = Array.isArray(manifest.files) ? manifest.files : null;
  if (!declaredRaw) return baseFailure('bad_manifest', 'manifest.files dizisi yok');
  if (!declaredRaw.length) return baseFailure('empty_bundle', 'paket hiç dosya bildirmiyor');

  // Bildirilen kayıtları doğrula: yol güvenliği, tekil yol.
  const declared = [];
  const seen = new Set();
  for (const raw of declaredRaw) {
    const rec = raw && typeof raw === 'object' ? raw : {};
    const rel = safeRel(rec.path);
    if (!rel) {
      errors.push({ code: 'bad_path', path: String(rec.path == null ? '' : rec.path), message: 'güvensiz dosya yolu' });
      continue;
    }
    if (seen.has(rel)) {
      errors.push({ code: 'duplicate_path', path: rel, message: 'aynı yol iki kez bildirilmiş' });
      continue;
    }
    seen.add(rel);
    const expectedSha = String(rec.sha256 == null ? '' : rec.sha256);
    const expectedBytes = Number(rec.bytes);
    if (!/^[0-9a-f]{64}$/.test(expectedSha) || !Number.isFinite(expectedBytes) || expectedBytes < 0) {
      errors.push({ code: 'bad_manifest', path: rel, message: 'sha256/bayt alanı geçersiz' });
      continue;
    }
    declared.push({ path: rel, sha256: expectedSha, bytes: expectedBytes });
  }

  const filesChecked = [];
  const tampered = [];
  const missing = [];
  const contents = new Map();
  for (const rec of sortByPath(declared)) {
    let text = null;
    if (singleFiles) {
      const value = singleFiles[rec.path];
      if (typeof value === 'string') text = value;
    } else {
      const full = deps.path.join(root, ...rec.path.split('/'));
      if (full !== root && !full.startsWith(root + deps.path.sep)) {
        errors.push({ code: 'bad_path', path: rec.path, message: 'yol paket dizininin dışında' });
        continue;
      }
      const got = readText(deps, full);
      if (got.ok) text = got.text;
    }
    if (text == null) {
      missing.push(rec.path);
      errors.push({ code: 'missing', path: rec.path, message: 'dosya pakette yok' });
      continue;
    }
    contents.set(rec.path, text);
    const actualBytes = byteLen(text);
    const actualSha = sha256(text);
    const sizeOk = actualBytes === rec.bytes;
    const shaOk = actualSha === rec.sha256;
    filesChecked.push({
      path: rec.path,
      ok: sizeOk && shaOk,
      bytes: actualBytes,
      expectedBytes: rec.bytes,
      sha256: actualSha,
      expectedSha256: rec.sha256,
    });
    if (!shaOk || !sizeOk) {
      tampered.push(rec.path);
      errors.push({
        code: 'tampered',
        path: rec.path,
        message: shaOk ? 'bayt sayısı tutmuyor' : 'sha256 tutmuyor',
        expected: rec.sha256,
        actual: actualSha,
        expectedBytes: rec.bytes,
        actualBytes,
      });
    }
  }

  // Özet: manifest'in DOSYA KAYITLARINDAN yeniden hesaplanır (dosyaların
  // kendisinden değil): böylece manifest'teki tek bir hashCode oynaması da
  // yakalanır.
  const expectedDigest = String(manifest.bundleDigest == null ? '' : manifest.bundleDigest);
  const actualDigest = digestOf(declared);
  const digestValid = !!expectedDigest && expectedDigest === actualDigest;
  if (!digestValid) {
    errors.push({
      code: 'bundle_digest_mismatch',
      path: MANIFEST,
      message: 'paket özeti tutmuyor',
      expected: expectedDigest,
      actual: actualDigest,
    });
  }

  // Bildirilmeyen dosyalar: bütünlüğü bozmaz, ama sessiz de kalmaz.
  const unexpected = [];
  if (!singleFiles) {
    for (const rel of walkFiles(root, deps)) {
      if (rel === MANIFEST || seen.has(rel)) continue;
      unexpected.push(rel);
      warnings.push({ code: 'unexpected_file', path: rel, message: 'manifest bu dosyayı bildirmiyor' });
    }
  }

  // Bölümleri rapora çöz.
  const sections = {};
  const readSection = (rel, json) => {
    if (!contents.has(rel)) return null;
    const text = contents.get(rel);
    if (!json) return text;
    const got = parseJson(text);
    if (!got.ok) {
      errors.push({ code: 'bad_json', path: rel, message: 'bölüm JSON çözülemedi' });
      return null;
    }
    return got.value;
  };
  sections.criteria = readSection('criteria.json', true);
  sections.evidence = readSection('evidence.json', true);
  sections.files = readSection('files.json', true);
  sections.tests = readSection('tests.json', true);
  sections.timings = readSection('timings.json', true);
  sections.run = readSection('run.json', true);
  sections.logs = readSection('logs.json', true);
  sections.patch = readSection('patch.diff', false);
  sections.raw = readSection('raw/transcript.json', true);

  const valid = errors.every((e) => e.code === 'unexpected_file')
    && tampered.length === 0
    && missing.length === 0
    && digestValid;
  return {
    ok: true,
    valid,
    path: bundleDir,
    manifestPath: singleFiles ? root : deps.path.join(root, MANIFEST),
    manifest,
    files: filesChecked,
    tampered,
    missing,
    unexpected,
    errors,
    warnings,
    digest: {
      expected: expectedDigest,
      actual: actualDigest,
      valid: digestValid,
      basis: String(manifest.digestBasis || ''),
    },
    report: {
      run: sections.run,
      criteria: sections.criteria,
      evidence: sections.evidence,
      files: sections.files,
      patch: sections.patch,
      tests: sections.tests,
      timings: sections.timings,
      logs: sections.logs,
      raw: sections.raw,
      sections: Array.isArray(manifest.sections) ? manifest.sections : [],
      redactions: Number(manifest.redactions) || 0,
      includeRaw: manifest.includeRaw === true,
      generatedAt: String(manifest.generatedAt || ''),
    },
  };
}

module.exports = {
  FORMAT,
  VERSION,
  MANIFEST,
  sha256,
  digestOf,
  safeRel,
  read,
};
