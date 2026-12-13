#!/usr/bin/env node
// Özellik başına model seçimi denetimi (ağsız, Electron'suz).
//
// KAPSAM (B5):
//   · boş ayar = sohbet modeli (GERİYE UYUM: bugünkü davranış birebir aynı)
//   · tanınmayan özellik → sohbet modeli (hata değil)
//   · silinmiş/erişilemez model → sohbet modeline düşer + GEREKÇE verir
//   · normalize: yalnız bilinen özellikler, boş değerler atılır
//   · arayüz satırları (featureRows) ve "bu modeli kim kullanıyor" (featuresUsing)
//
// NEGATİF TEST: ayar boşken farklı model dönerse düşer; silinmiş model
// kullanılmaya devam ederse düşer.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const F = require(path.join(appDir, 'providers', 'feature-model.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. geriye uyum: ayar yoksa sohbet modeli ────────────────────────────────

{
  for (const f of F.FEATURES) {
    const r = F.resolveFeatureModel(f, 'zen/big', {});
    check(`uyum: ${f} ayarsız → sohbet modeli`, r.model === 'zen/big', `${r.model} (${r.source})`);
    check(`uyum: ${f} ayarsız → source chat`, r.source === 'chat', r.source);
    check(`uyum: ${f} ayarsız → gerekçe boş`, r.reason === '', r.reason);
  }

  const none = F.resolveFeatureModel('title', 'zen/big', null);
  check('uyum: featureModels null → sohbet', none.model === 'zen/big', none.model);
}

// ── 2. ayarlı özellik kendi modelini kullanır ──────────────────────────────

{
  const r = F.resolveFeatureModel('title', 'zen/big', { title: 'zen/small' });
  check('ayar: title kendi modelini alır', r.model === 'zen/small', r.model);
  check('ayar: source feature', r.source === 'feature', r.source);

  // Eksik alan sohbet modeline düşer, diğerleri etkilenmez.
  const r2 = F.resolveFeatureModel('compact', 'zen/big', { title: 'zen/small' });
  check('ayar: ayarlanmamış özellik sohbet modelinde', r2.model === 'zen/big', r2.model);

  // chat her zaman sohbet modelidir (featureModels.chat yok sayılır).
  const r3 = F.resolveFeatureModel('chat', 'zen/big', { chat: 'zen/other' });
  check('ayar: chat her zaman sohbet modeli', r3.model === 'zen/big', r3.model);
}

// ── 3. tanınmayan özellik ───────────────────────────────────────────────────

{
  const r = F.resolveFeatureModel('uydurma', 'zen/big', { uydurma: 'zen/x' });
  check('bilinmeyen: sohbet modeline düşer', r.model === 'zen/big', r.model);
  check('bilinmeyen: source chat', r.source === 'chat', r.source);
  check('bilinmeyen: hata fırlatmaz', typeof r.model === 'string', typeof r.model);
}

// ── 4. silinmiş model → geri düşüş (NEGATİF TEST) ──────────────────────────

{
  const r = F.resolveFeatureModel('title', 'zen/big', { title: 'silinmis/model' }, { knownModels: ['zen/big', 'zen/small'] });
  check('silinmiş: sohbet modeline döner', r.model === 'zen/big', r.model);
  check('silinmiş: source fallback', r.source === 'fallback', r.source);
  check('silinmiş: gerekçe yazılır', /artık kullanılamıyor/.test(r.reason), r.reason);

  // Katalog verilmezse doğrulama YAPILMAZ (varsayım üretmeyiz).
  const r2 = F.resolveFeatureModel('title', 'zen/big', { title: 'bilinmeyen/model' });
  check('silinmiş: katalog yoksa ayar korunur', r2.model === 'bilinmeyen/model', r2.model);
}

// ── 5. normalize ────────────────────────────────────────────────────────────

{
  const n = F.normalizeFeatureModels({ title: '  zen/small  ', bogus: 'x', compact: '' });
  check('normalize: kırpılır', n.title === 'zen/small', JSON.stringify(n));
  check('normalize: bilinmeyen anahtar atılır', !('bogus' in n), JSON.stringify(n));
  check('normalize: boş değer atılır', !('compact' in n), JSON.stringify(n));

  const arr = F.normalizeFeatureModels(['a']);
  check('normalize: dizi yok sayılır', Object.keys(arr).length === 0, JSON.stringify(arr));

  const long = F.normalizeFeatureModels({ title: 'x'.repeat(500) });
  check('normalize: uzun değer kırpılır', long.title.length === 200, long.title.length);
}

// ── 6. arayüz satırları ────────────────────────────────────────────────────

{
  const rows = F.featureRows('zen/big', { title: 'zen/small' });
  check('satır: beş özellik', rows.length === 5, rows.length);
  check('satır: sıra sabit (chat ilk)', rows[0].feature === 'chat', rows.map((r) => r.feature).join(','));
  const title = rows.find((r) => r.feature === 'title');
  check('satır: ayarlı değer görünür', title.value === 'zen/small', title.value);
  check('satır: ayarlı satır inherited değil', title.inherited === false, String(title.inherited));
  const compact = rows.find((r) => r.feature === 'compact');
  check('satır: ayarsız satır inherited', compact.inherited === true, String(compact.inherited));
  check('satır: varsayılan model taşınır', compact.defaultModel === 'zen/big', compact.defaultModel);
  check('satır: etiket ve ipucu dolu', !!compact.label && !!compact.hint, `${compact.label}|${compact.hint}`);
}

// ── 7. ters arama: bir modeli kim kullanıyor ───────────────────────────────

{
  const map = { title: 'zen/small', compact: 'zen/small', commit: 'zen/mid' };
  const using = F.featuresUsing('zen/small', map);
  check('ters arama: iki özellik', using.length === 2, using.join(','));
  check('ters arama: title içeride', using.includes('title'), using.join(','));
  check('ters arama: kullanılmayan model boş', F.featuresUsing('zen/yok', map).length === 0);
  check('ters arama: boş kimlik boş', F.featuresUsing('', map).length === 0);
}

// ── alt ajan model/efor çözümleme (B14) ─────────────────────────────────────

{
  const levels = ['low', 'medium', 'high'];

  check('efor: boş ad devral', F.normalizeEffort('', levels).effort === null);
  check('efor: geçerli seviye kabul', F.normalizeEffort('High', levels).effort === 'high');
  check('efor: bilinmeyen seviye reddedilir', F.normalizeEffort('turbo', levels).effort === null);
  check('efor: ret gerekçesi yazar', /turbo/.test(F.normalizeEffort('turbo', levels).reason));
  check('efor: seviye listesi yoksa kısıt yok', F.normalizeEffort('turbo', null).effort === 'turbo');
  check('efor: boş liste kısıt sayılmaz', F.normalizeEffort('turbo', []).effort === 'turbo');

  // Profil modeli sohbet modelini geçersiz kılar.
  const own = F.resolveSubagentModel({ model: 'profil/model', effort: 'low' }, {
    chatModel: 'sohbet/model', featureModels: {}, knownModels: ['profil/model', 'sohbet/model'], effortLevels: levels,
  });
  check('alt ajan: profil modeli kazanır', own.model === 'profil/model', own.model);
  check('alt ajan: kaynak profile', own.source === 'profile', own.source);
  check('alt ajan: efor profilden', own.effort === 'low' && own.effortSource === 'profile');

  // Profil modeli yoksa Özellik modelleri ("subagent") devreye girer.
  const fromFeature = F.resolveSubagentModel({ model: '', effort: '' }, {
    chatModel: 'sohbet/model', featureModels: { subagent: 'alt/ucuz' }, knownModels: ['sohbet/model', 'alt/ucuz'],
  });
  check('alt ajan: özellik modeli devreye girer', fromFeature.model === 'alt/ucuz', fromFeature.model);
  check('alt ajan: kaynak feature', fromFeature.source === 'feature', fromFeature.source);
  check('alt ajan: efor devralınır', fromFeature.effort === null && fromFeature.effortSource === 'inherit');

  // Hiçbiri yoksa sohbet modeli.
  const fallback = F.resolveSubagentModel({}, { chatModel: 'sohbet/model', featureModels: {} });
  check('alt ajan: son çare sohbet modeli', fallback.model === 'sohbet/model' && fallback.source === 'chat');

  // Katalogdan düşmüş profil modeli koşuyu öldürmez: yedeğe inilir, gerekçe döner.
  const stale = F.resolveSubagentModel({ model: 'silinmis/model' }, {
    chatModel: 'sohbet/model', featureModels: { subagent: 'alt/ucuz' }, knownModels: ['sohbet/model', 'alt/ucuz'],
  });
  check('alt ajan: eski model yedeğe düşer', stale.model === 'alt/ucuz', stale.model);
  check('alt ajan: eski model gerekçesi yazılır', /artık kullanılamıyor/.test(stale.reason), stale.reason);

  // Geçersiz efor: efor devralınır ama model kararı bozulmaz.
  const badEffort = F.resolveSubagentModel({ model: 'profil/model', effort: 'turbo' }, {
    chatModel: 'sohbet/model', knownModels: ['profil/model'], effortLevels: levels,
  });
  check('alt ajan: geçersiz efor devral', badEffort.effort === null);
  check('alt ajan: model yine profilden', badEffort.model === 'profil/model');
  check('alt ajan: geçersiz efor gerekçesi', /efor/.test(badEffort.reason), badEffort.reason);

  check('alt ajan: boş bağlam güvenli', F.resolveSubagentModel(null, null).model === '');
}

// ── katalog: efor alanı (B14) ───────────────────────────────────────────────

{
  const SC = require(path.join(appDir, 'providers', 'subagent-catalog.js'));
  const builtin = SC.loadAgentProfiles('');
  check('katalog: yerleşiklerde effort alanı var', builtin.every((p) => typeof p.effort === 'string'));
  check('katalog: yerleşik efor boş (devral)', builtin.every((p) => p.effort === ''));

  const parsed = SC.parseAgentFile(['---', 'description: Ucuz keşif', 'mode: plan', 'model: mini', 'effort: low', '---', 'Oku.'].join('\n'), 'ucuz');
  check('katalog: model okunur', parsed.model === 'mini', parsed.model);
  check('katalog: efor okunur', parsed.effort === 'low', parsed.effort);
  check('katalog: mod okunur', parsed.mode === 'plan');

  const noEffort = SC.parseAgentFile(['---', 'description: Sade', '---', 'Oku.'].join('\n'), 'sade');
  check('katalog: efor yoksa boş', noEffort.effort === '');

  // Efor, katalog metninde gösterilmez (araç açıklaması şişmesin) — model ve
  // izin tavanı görünür kalır.
  const text = SC.catalogText([{ id: 'ucuz', description: 'Ucuz', model: 'mini', effort: 'low', mode: 'plan' }]);
  check('katalog: metinde model var', /model: mini/.test(text));
  check('katalog: metinde efor yok', !/efor/i.test(text), text);
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== featuremodel-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
