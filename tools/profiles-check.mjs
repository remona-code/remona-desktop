#!/usr/bin/env node
// Ajan profilleri denetimi (ağsız, Electron'suz).
//
// KAPSAM (B13):
//   · üç yerleşik profil (Yaz / Sor / Minimal) ve kimlik çözümleme
//   · profil MODUN İZİN SINIRINI GENİŞLETEMEZ (yalnız daraltır)
//   · `mcp: false` → mcp__ araçları düşer; question her profilde kalır
//   · araç şeması ile sistem istemi bölümü AYNI kaynaktan üretilir
//   · profil modeli sohbet modelini geçersiz kılar (boşsa sohbet modeli)
//   · normalize: bilinmeyen mod `plan`a düşer, uydurma araç adı atılır
//
// NEGATİF TEST: Minimal profilinde write_file görünürse düşer; `build`
// profilinde bash belirirse düşer; sistem istemi araç listesi ile şema
// listesi ayrışırsa düşer.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const PR = require(path.join(appDir, 'providers', 'profiles.js'));
const P = require(path.join(appDir, 'providers', 'presets.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. yerleşik profiller ───────────────────────────────────────────────────

{
  check('profil: üç yerleşik profil', PR.list().length === 3, PR.list().length);
  check('profil: kimlikler sabit', PR.ids().join(',') === 'write,ask,minimal', PR.ids().join(','));
  check('profil: adlar Türkçe', PR.list().map((p) => p.name).join(',') === 'Yaz,Sor,Minimal');
  check('profil: her profilin açıklaması var', PR.list().every((p) => p.description.length > 15));
  check('profil: varsayılan Yaz', PR.DEFAULT_ID === 'write' && PR.resolve().id === 'write');
  check('profil: boş kimlik varsayılana düşer', PR.resolve('').id === 'write');
  check('profil: bilinmeyen kimlik null', PR.byId('zzz') === null);
  check('profil: büyük harf kimlik çözülür', PR.byId('MINIMAL').id === 'minimal');

  // Kopya döner: çağıran yerleşik kaydı bozamaz.
  const first = PR.list()[0];
  first.tools = ['x'];
  check('profil: liste kopya döner', PR.list()[0].tools === null);
}

// ── 2. araç kümeleri ve mod sınırı ──────────────────────────────────────────

{
  const write = PR.resolve('write');
  const ask = PR.resolve('ask');
  const minimal = PR.resolve('minimal');

  const wNames = PR.toolNames(write);
  check('küme: Yaz dosya araçları var', wNames.includes('write_file') && wNames.includes('edit_file'));
  check('küme: Yaz kabuk YOK', !wNames.includes('bash'));
  check('küme: Yaz okuma var', wNames.includes('read_file') && wNames.includes('grep'));

  const aNames = PR.toolNames(ask);
  check('küme: Sor kabuk var', aNames.includes('bash'));
  check('küme: Sor yazma var', aNames.includes('write_file'));

  const mNames = PR.toolNames(minimal);
  check('küme: Minimal yazma YOK', !mNames.includes('write_file') && !mNames.includes('edit_file') && !mNames.includes('patch'));
  check('küme: Minimal kabuk YOK', !mNames.includes('bash'));
  check('küme: Minimal okuma var', mNames.includes('read_file') && mNames.includes('grep'));
  check('küme: Minimal soru sorabilir', mNames.includes('question'));

  // Her profilin her aracı kendi modunda İZİNLİ olmalı (profil modu genişletemez).
  for (const p of PR.list()) {
    const bad = PR.toolNames(p).filter((t) => !t.startsWith('mcp__') && !P.toolAllowedInMode(t, p.mode));
    check(`sınır: ${p.id} araçları modunda izinli`, bad.length === 0, bad.join(','));
  }

  check('kapı: isToolAllowed Yaz+write_file', PR.isToolAllowed(write, 'write_file') === true);
  check('kapı: isToolAllowed Minimal+write_file', PR.isToolAllowed(minimal, 'write_file') === false);
  check('kapı: isToolAllowed Yaz+bash', PR.isToolAllowed(write, 'bash') === false);
}

// ── 3. MCP süzgeci ─────────────────────────────────────────────────────────

{
  const minimal = PR.resolve('minimal');
  const extra = ['mcp__chrome__click', 'mcp__zotero__search_library'];

  const withMcp = PR.toolNames(minimal, { extraTools: extra });
  check('mcp: Minimal mcp kapalı → araç düşer', !withMcp.some((t) => t.startsWith('mcp__')), withMcp.filter((t) => t.startsWith('mcp__')).join(','));

  const write = PR.resolve('write');
  const writeWith = PR.toolNames(write, { extraTools: extra });
  check('mcp: Yaz mcp açık → araç eklenir', writeWith.includes('mcp__chrome__click'));

  // Kapalı MCP profili normalize edilirken de kapalı kalır.
  const norm = PR.normalize({ id: 'x', mode: 'ask', mcp: false, tools: ['bash', 'write_file'] });
  check('mcp: normalize kapalı tutar', norm.mcp === false);
  check('mcp: normalize mcp aracını listeden atar', !norm.tools.includes('mcp__a__b'));
}

// ── 4. normalize sınırları ─────────────────────────────────────────────────

{
  const bad = PR.normalize({ id: 'x', mode: 'uydurma', tools: ['write_file', 'bash', 'yok_boyle_arac', 'write_file'] });
  check('normalize: bilinmeyen mod plan olur', bad.mode === 'plan', bad.mode);
  check('normalize: plan modunda yazma atılır', !bad.tools.includes('write_file'), bad.tools.join(','));
  check('normalize: uydurma araç atılır', !bad.tools.includes('yok_boyle_arac'));
  check('normalize: tekrar atılır', bad.tools.length === 1, bad.tools.join(','));
  check('normalize: plan modunda bash kalır', bad.tools.includes('bash'), bad.tools.join(','));
  check('normalize: mod plan olduğu için yazma yok', PR.toolNames(bad).every((t) => t !== 'write_file'));

  const empty = PR.normalize(null);
  check('normalize: boş girdi güvenli', empty.mode === 'plan' && empty.tools === null);
  check('normalize: mcp varsayılan kapalı', empty.mcp === false);
}

// ── 5. sistem istemi bölümü ────────────────────────────────────────────────

{
  const sec = PR.systemSection(PR.resolve('minimal'));
  check('istem: profil adı yazılır', sec.includes('Minimal'));
  check('istem: araç listesi yazılır', sec.includes('read_file'));
  check('istem: yazma kısıtı AÇIKÇA yazılır', /dosya değiştirme YOK/.test(sec), sec.slice(0, 200));
  check('istem: kabuk kısıtı AÇIKÇA yazılır', /kabuk komutu YOK/.test(sec));
  check('istem: MCP kapalı yazılır', /MCP araçları kapalı/.test(sec));

  const wSec = PR.systemSection(PR.resolve('write'));
  check('istem: Yaz kabuk kısıtı yazar', /kabuk komutu YOK/.test(wSec));
  check('istem: Yaz yazma kısıtı YAZMAZ', !/dosya değiştirme YOK/.test(wSec));

  // Aynı kaynak kuralı: istemdeki her araç adı şema listesinde olmalı.
  const names = PR.toolNames(PR.resolve('write'));
  const listed = /Kullanılabilir araçlar \(\d+\): ([^.]+)\./.exec(wSec);
  check('istem: araç listesi ayrıştırılabilir', !!listed);
  if (listed) {
    const fromPrompt = listed[1].split(',').map((s) => s.trim()).filter(Boolean);
    check('istem: istem listesi = şema listesi', fromPrompt.join(',') === names.join(','), `${fromPrompt.length}/${names.length}`);
  }
}

// ── 6. model çözümleme + UI ────────────────────────────────────────────────

{
  check('model: profil modeli öncelikli', PR.resolveModel({ model: 'gpt-x' }, 'chat-y') === 'gpt-x');
  check('model: boşsa sohbet modeli', PR.resolveModel({ model: null }, 'chat-y') === 'chat-y');
  check('model: ikisi de boşsa boş', PR.resolveModel({}, '') === '');

  const rows = PR.describe();
  check('ui: üç satır', rows.length === 3);
  check('ui: her satırda mod etiketi var', rows.every((r) => typeof PR.modeLabel(r.mode) === 'string' && PR.modeLabel(r.mode).length > 3));
  check('ui: araç sayısı pozitif', rows.every((r) => r.toolCount > 0));
  check('ui: Minimal MCP kapalı görünür', rows.find((r) => r.id === 'minimal').mcp === false);
  check('ui: etiketler Türkçe', PR.modeLabel('build') === 'Otomatik düzenle' && PR.modeLabel('plan') === 'Yalnız plan');
  check('ui: bilinmeyen mod plan etiketi alır', PR.modeLabel('zzz') === 'Yalnız plan');
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== profiles-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
