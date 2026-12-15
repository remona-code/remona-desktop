#!/usr/bin/env node
// A09 — CI kademe manifesti kapısı.
//
// NE ÖLÇER:
//   1) package.json'daki HER check:* betiği tools/ci-tiers.json içinde TAM BİR
//      kez vardır; manifestte package.json'da olmayan kayıt yoktur. (Tek istisna
//      `bootstrap`: package.json satırı bu paketle eklenecek kayıt; kayıt
//      gelince alan silinir. Böylece eşzamanlı kayıt sırasında kapı kilitlenmez.)
//   2) Her kaydın gösterdiği dosya diskte vardır ve package.json komutundaki
//      dosyayla aynıdır (yeniden adlandırılmış betiğe bakan ölü kayıt yok).
//   3) fast ve nightly kademelerinde Electron açan, CDP'ye bağlanan, süreç
//      öldüren ya da canlı sağlayıcı isteyen betik YOKTUR. Marker taraması
//      betiğin kendi kaynağını okur; yalnız yorum/metin yanlış-pozitifi için
//      yazılı `override` gerekçesi kabul edilir.
//   4) Her kritik denetim fast veya nightly'dedir ve karantinada değildir.
//   5) fast kademesinin ölçülen süre toplamı bütçesine sığar ve manifestte
//      yazan ölçümle birebir aynıdır.
//   6) knownFailing kayıtları manifestte vardır, karantina işaretlidir ve
//      fast'e alınmamıştır (alınırsa quarantine zorunlu).
//   7) live kayıtlarında requiresApp/paid mantıksaldır; nightly/manual/package
//      kayıtlarında yazılı gerekçe vardır.
//
// Kullanım: node tools/citiers-check.mjs
// Çıkış: PASS ise 0, herhangi bir ihlalde 1.
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const manifestPath = path.join(desktop, 'tools', 'ci-tiers.json');

const TIERS = ['fast', 'nightly', 'package', 'live', 'manual'];
const ROLES = ['Kalite', 'Platform', 'Güven', 'Deneyim', 'Ajan'];

// Güvenli kademelerde yasak kanıtlar. Her etiket ayrı raporlanır ki override
// gerekçesi hangi işarete karşı yazıldığı görülsün.
const MARKERS = [
  ['electron-launch', /\brequire\(\s*['"]electron['"]\s*\)|\bfrom\s+['"]electron['"]|import\(\s*['"]electron['"]\s*\)/],
  ['electron-exe', /electron\.exe/i],
  ['remona-exe', /reMona\.exe/i],
  ['cdp', /\bCDP\b/],
  ['cdp-port', /\b9222\b/],
  ['chrome-remote', /chrome-remote/i],
  ['taskkill', /taskkill/i],
  ['stop-process', /Stop-Process/i],
  ['live-env', /\.env\.live|REMONA_LIVE|live-provider|LIVE_PROVIDER/i],
  ['live-secret', /process\.env\.[A-Z_]*(?:KEY|TOKEN|SECRET|PASSWORD)/],
];

let pass = 0;
let fail = 0;
const ok = (label, detail = '') => { pass++; console.log('  ok  ' + label + (detail ? '  — ' + detail : '')); };
const bad = (label, detail = '') => { fail++; console.log('  FAIL ' + label + (detail ? '  — ' + detail : '')); };

const checkCount = () => pass + fail;

if (!fs.existsSync(manifestPath)) {
  console.log('  FAIL manifest yok: tools/ci-tiers.json');
  console.log('\n0/1 geçti');
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
} catch (e) {
  console.log('  FAIL manifest JSON okunamadı: ' + e.message);
  console.log('\n0/1 geçti');
  process.exit(1);
}

// ---- 0) şema ----
const docOk = typeof manifest._doc === 'string' && manifest._doc.length > 80;
docOk ? ok('manifest _doc açıklaması var') : bad('manifest _doc açıklaması yok/kısa');
(Array.isArray(manifest.roles) && ROLES.every((r) => manifest.roles.includes(r)))
  ? ok('roller plan §08 listesiyle aynı')
  : bad('roller eksik/farklı', JSON.stringify(manifest.roles));
(Array.isArray(manifest.checks) && manifest.checks.length > 0)
  ? ok('checks dizisi var', manifest.checks.length + ' kayıt')
  : bad('checks dizisi yok');
(manifest.budgets && typeof manifest.budgets.fast === 'object' && Number.isFinite(manifest.budgets.fast.targetMs))
  ? ok('fast bütçesi tanımlı', manifest.budgets.fast.targetMs + ' ms')
  : bad('fast bütçesi yok');
Array.isArray(manifest.knownFailing) ? ok('knownFailing listesi var', manifest.knownFailing.length + ' kayıt') : bad('knownFailing listesi yok');
if (fail) { console.log(`\n${checkCount() - fail}/${checkCount()} geçti`); process.exit(1); }

// ---- 1) kapsam: package.json ↔ manifest ----
const scriptChecks = Object.keys(pkg.scripts || {}).filter((k) => k.startsWith('check:')).sort();
const entries = manifest.checks;
const byName = new Map();
let duplicate = 0;
for (const e of entries) {
  if (!e || typeof e.name !== 'string') { bad('isimsiz kayıt', JSON.stringify(e)); continue; }
  if (byName.has(e.name)) { duplicate++; bad('çift kayıt', e.name); }
  byName.set(e.name, e);
}
duplicate === 0 ? ok('manifestte çift kayıt yok', entries.length + ' kayıt') : null;

const missing = scriptChecks.filter((n) => !byName.has(n));
missing.length === 0
  ? ok('her package.json check:* manifestte', scriptChecks.length + '/' + scriptChecks.length)
  : bad('manifestte eksik check:*', missing.join(', '));

// Manifestte olup package.json'da olmayan kayıt yalnız bootstrap olabilir.
const bootstrap = entries.filter((e) => !scriptChecks.includes(e.name));
const staleProblems = bootstrap.filter((e) => !(typeof e.bootstrap === 'string' && e.bootstrap.length >= 20));
staleProblems.length === 0
  ? ok('bayat kayıt yok', bootstrap.length ? bootstrap.length + ' bekleyen kayıt: ' + bootstrap.map((e) => e.name).join(', ') : '')
  : bad('package.json dışı kayıt bootstrap gerekçesiz', staleProblems.map((e) => e.name).join(', '));
bootstrap.length > 1 ? bad('birden çok bootstrap kaydı', bootstrap.map((e) => e.name).join(', ')) : null;
for (const e of bootstrap) {
  console.log('  bilgi  bekleyen kayıt: ' + e.name + ' — ' + e.bootstrap);
}

// ---- 2) dosya ve komut eşleşmesi ----
let fileProblems = 0;
for (const name of scriptChecks) {
  const e = byName.get(name);
  if (!e) continue;
  const cmd = String(pkg.scripts[name] || '');
  const m = /^node\s+(tools\/[\w.\-/]+\.(?:mjs|cjs))(?:\s+.*)?$/.exec(cmd.trim());
  if (!m) { fileProblems++; bad('komut çözümlenemedi', name + ' → ' + cmd); continue; }
  if (e.file !== m[1]) { fileProblems++; bad('dosya komutla eşleşmiyor', name + ' → manifest ' + e.file + ', komut ' + m[1]); continue; }
  if (!fs.existsSync(path.join(desktop, m[1]))) { fileProblems++; bad('dosya diskte yok', name + ' → ' + m[1]); }
}
for (const e of bootstrap) {
  if (!e.file || !fs.existsSync(path.join(desktop, e.file))) { fileProblems++; bad('bootstrap dosyası yok', e.name + ' → ' + e.file); }
}
fileProblems === 0 ? ok('her kayıt gerçek ve eşleşen dosyaya bakıyor', entries.length + ' kayıt') : null;

// ---- 3) alan doğrulaması + marker taraması ----
let fieldProblems = 0;
let markerProblems = 0;
let overrides = 0;
let safeScanned = 0;
for (const e of entries) {
  if (!TIERS.includes(e.tier)) { fieldProblems++; bad('geçersiz kademe', e.name + ' → ' + e.tier); }
  if (!ROLES.includes(e.owner)) { fieldProblems++; bad('geçersiz sahip', e.name + ' → ' + e.owner); }
  if (typeof e.critical !== 'boolean') { fieldProblems++; bad('critical mantıksal değil', e.name); }
  if (e.tier !== 'fast' && e.tier !== undefined && typeof e.reason !== 'string') {
    fieldProblems++; bad('gerekçe yok', e.name + ' (' + e.tier + ')');
  } else if (typeof e.reason === 'string' && e.reason.length < 10) {
    fieldProblems++; bad('gerekçe çok kısa', e.name);
  }
  if (e.tier === 'live') {
    if (typeof e.requiresApp !== 'boolean' || typeof e.paid !== 'boolean') {
      fieldProblems++; bad('live alanları eksik', e.name + ' (requiresApp/paid)');
    }
  }
  if (!e.file) { fieldProblems++; bad('file alanı yok', e.name); continue; }
  if (e.tier !== 'fast' && e.tier !== 'nightly') continue;
  safeScanned++;

  const src = fs.readFileSync(path.join(desktop, e.file), 'utf8').split(/\r?\n/);
  const hits = [];
  for (const [label, re] of MARKERS) {
    const line = src.findIndex((l) => re.test(l));
    if (line >= 0) hits.push(label + '@' + (line + 1));
  }
  if (hits.length === 0) continue;
  if (typeof e.override === 'string' && e.override.length >= 20) {
    overrides++;
    console.log('  bilgi  override: ' + e.name + ' [' + hits.join(', ') + '] — ' + e.override);
  } else {
    markerProblems++;
    bad('güvenli kademede yasak kanıt', e.name + ' (' + e.tier + '): ' + hits.join(', ') + ' — yazılı override gerekli');
  }
}
fieldProblems === 0 ? ok('kademe/sahip/critical/gerekçe alanları geçerli') : null;
markerProblems === 0
  ? ok('fast+nightly marker taraması temiz', overrides + ' yazılı override')
  : null;
ok('taranan güvenli kademe kaydı', safeScanned + ' betik');

// ---- 4) kritik denetimler ----
const critical = entries.filter((e) => e.critical === true);
const criticalOutside = critical.filter((e) => e.tier !== 'fast' && e.tier !== 'nightly');
criticalOutside.length === 0
  ? ok('her kritik denetim fast veya nightly', critical.length + ' kritik')
  : bad('kritik denetim güvenli kademe dışında', criticalOutside.map((e) => e.name + '/' + e.tier).join(', '));
const criticalQuarantine = critical.filter((e) => e.quarantine === true);
criticalQuarantine.length === 0
  ? ok('kritik denetim karantinada değil')
  : bad('kritik denetim karantinada', criticalQuarantine.map((e) => e.name).join(', '));

// ---- 5) fast bütçesi ----
const fast = entries.filter((e) => e.tier === 'fast');
const fastUnmeasured = fast.filter((e) => typeof e.measuredMs !== 'number' && !e.bootstrap);
fastUnmeasured.length === 0
  ? ok('her fast kaydı ölçülü')
  : bad('fast kaydı ölçümsüz', fastUnmeasured.map((e) => e.name).join(', '));
const fastSum = fast.reduce((s, e) => s + (typeof e.measuredMs === 'number' ? e.measuredMs : 0), 0);
const target = manifest.budgets.fast.targetMs;
fastSum <= target
  ? ok('fast ölçülen süre bütçeye sığdı', fastSum + ' / ' + target + ' ms')
  : bad('fast bütçesi aşıldı', fastSum + ' > ' + target + ' ms');
const claimed = manifest.budgets.fast.measuredMs;
if (claimed !== fastSum) {
  bad('manifest fast ölçümü güncel değil', 'yazan ' + claimed + ', hesaplanan ' + fastSum);
} else {
  ok('manifest fast ölçümü hesapla aynı', String(fastSum));
}
const claimedCount = manifest.budgets.fast.checks;
if (claimedCount !== fast.length) {
  bad('manifest fast sayısı güncel değil', 'yazan ' + claimedCount + ', bulunan ' + fast.length);
} else {
  ok('manifest fast sayısı doğru', String(fast.length));
}

// ---- 6) knownFailing karantinası ----
let knownProblems = 0;
const knownNames = new Set();
for (const k of manifest.knownFailing) {
  if (!k || typeof k.name !== 'string') { knownProblems++; bad('knownFailing isimsiz kayıt'); continue; }
  if (knownNames.has(k.name)) { knownProblems++; bad('knownFailing çift kayıt', k.name); }
  knownNames.add(k.name);
  const e = byName.get(k.name);
  if (!e) { knownProblems++; bad('knownFailing manifestte yok', k.name); continue; }
  if (e.quarantine !== true) { knownProblems++; bad('knownFailing karantina işaretsiz', k.name); }
  if (e.critical === true) { knownProblems++; bad('knownFailing kritik olamaz', k.name); }
  if (e.tier === 'fast' && e.quarantine !== true) { knownProblems++; bad('knownFailing fast kademesinde', k.name); }
  if (typeof k.note !== 'string' || k.note.length < 10) { knownProblems++; bad('knownFailing gerekçesi kısa', k.name); }
  if (k.tier !== e.tier) { knownProblems++; bad('knownFailing kademesi kayıtla uyuşmuyor', k.name + ': ' + k.tier + ' ≠ ' + e.tier); }
}
knownProblems === 0 ? ok('knownFailing kayıtları tutarlı', knownNames.size + ' kayıt') : null;
const quarantineNotKnown = entries.filter((e) => e.quarantine === true && !knownNames.has(e.name));
quarantineNotKnown.length === 0
  ? ok('karantina işaretleri knownFailing ile aynı')
  : bad('karantina kaydı knownFailing listesinde yok', quarantineNotKnown.map((e) => e.name).join(', '));

// ---- 7) özet ----
const counts = {};
for (const e of entries) counts[e.tier] = (counts[e.tier] || 0) + 1;
console.log('\n  kademe: ' + TIERS.map((t) => t + '=' + (counts[t] || 0)).join(' · ') + ' · toplam=' + entries.length);
console.log('  fast bütçe: ' + fastSum + ' / ' + target + ' ms · kritik=' + critical.length + ' · karantina=' + knownNames.size + ' · override=' + overrides);

if (fail) {
  console.log(`\n${pass}/${pass + fail} geçti · ${fail} ihlal`);
  process.exit(1);
}
console.log(`\n${pass}/${pass + fail} geçti`);
