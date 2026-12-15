#!/usr/bin/env node
// D07 — KURALA BAĞLI MODEL YÖNLENDİRME KAPISI (ÇEVRİMDIŞI; canlı model/ağ/Electron YOK).
//
// Plan §11 D07 kabul maddesi:
//   "Önce izin ve yetenek elemesi, sonra maliyet ve başarı karşılaştırması
//    yapılır. Sabit model tercihi üstün gelir."
//
// KAPSAM (a–h zorunlu senaryolar):
//   a) İZİN ÖNCE: ucuz + yüksek başarılı model profil tarafından dışlanınca
//      SEÇİLMEZ; sıra `decision.stages` ve adayın `stage` alanında görünür,
//      elenen adayda skor (maliyet/başarı) HİÇ hesaplanmaz.
//   b) YETENEK: `none` elenir (bestEffort bile açmaz), `unknown` yalnız açık
//      bestEffort ile geçer.
//   c) SABİT MODEL: uygun olduğunda metrikleri ezer; profil/politika izin
//      vermezse `pinned_not_allowed` ile AÇIK ret — sessiz geçiş yok.
//   d) KÜÇÜK ÖRNEKLEM: n < 30 (ya da ölçüsüz) aday varken otomatik seçim
//      kapalı, adaylar öneri; sabit modelde kapı uygulanmaz.
//   e) SIRALAMA: yüksek Wilson alt sınırı → düşük kabul başına maliyet →
//      düşük p95 → kimlik. Fiyatsız model "$0" sayılmaz, sona düşer.
//   f) ADAY YOK: `no_candidate`, her adayın gerekçesi + son eleme aşaması.
//   g) DETERMİNİZM: iki koşu bayt-özdeş; sağlayıcı sırası sonucu değiştirmez.
//   h) POLİTİKA SÜRÜMÜ: `decision.policyVersion` daima 16 hex; C06 digest'i.
//
// KULLANIM
//   node tools/modelrouter-check.mjs                 # kapı
//   node tools/modelrouter-check.mjs --choose <json> # tek çağrı okuma yolu
//
// --choose girdisi `model-router.choose` ile aynıdır; çıktı JSON'dur.
// Çıkış: 0 seçim/ok · 1 iddia düştü · 2 girdi geçersiz · 3 açık ret (ok:false).
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const ROUTER_FILE = path.join(appDir, 'providers', 'model-router.js');
const R = require(ROUTER_FILE);
const M = require(path.join(appDir, 'providers', 'model-metrics.js'));
const O = require(path.join(appDir, 'providers', 'outbound.js'));

const argv = process.argv.slice(2);
function flagValue(name) {
  const eq = argv.find((a) => a.startsWith('--' + name + '='));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf('--' + name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return '';
}

// ── okuma yolu: --choose <dosya> — yalnız karar verir, yazmaz ───────────────
if (argv.includes('--choose') || argv.some((a) => a.startsWith('--choose='))) {
  const file = flagValue('choose');
  if (!file) {
    console.error('--choose: JSON dosya yolu gerekli');
    process.exit(2);
  }
  let input;
  try {
    input = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error('--choose: girdi okunamadı — ' + String((err && err.message) || err));
    process.exit(2);
  }
  const result = R.choose(input);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 3);
}

// ── kapı ────────────────────────────────────────────────────────────────────
let pass = 0;
let fail = 0;
const failures = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    console.log('  PASS  ' + label + (detail === undefined ? '' : '  — ' + String(detail)));
    return;
  }
  fail += 1;
  failures.push(label + (detail === undefined ? '' : ' — ' + String(detail)));
  console.log('  FAIL  ' + label + (detail === undefined ? '' : '  — ' + String(detail)));
}
function section(name) {
  console.log('\n— ' + name + ' —');
}

// ── fikstür yardımcıları (yalnız sentetik; canlı model yok) ─────────────────
const FAMILY = 'Hata düzeltme';
let sampleSeq = 0;

function provider(id, models, extra = {}) {
  return {
    id,
    name: extra.name || id,
    preset: extra.preset || 'custom',
    kind: extra.kind || 'openai',
    models: models.map((m) => (typeof m === 'string' ? { id: m } : m)),
  };
}

// obs — D06 dokuz alanlı gözlem üretir. `accepted` başarı sayısı, `cost`
// KABUL BAŞINA USD (toplam = cost × accepted), `p95` tüm gecikmeler sabit.
function obs(model, opts = {}) {
  const n = opts.n == null ? 30 : opts.n;
  const accepted = opts.accepted == null ? Math.min(n, 24) : opts.accepted;
  const priced = opts.priced !== false;
  const perCall = priced && accepted > 0 ? ((opts.cost == null ? 0.001 : opts.cost) * accepted) / n : 0;
  const list = [];
  for (let i = 0; i < n; i += 1) {
    sampleSeq += 1;
    list.push({
      model,
      provider: opts.provider || 'olcum',
      taskFamily: opts.family || FAMILY,
      success: i < accepted,
      latencyMs: opts.p95 == null ? 100 : opts.p95,
      costUsd: priced ? perCall : null,
      priced,
      dataClassOk: opts.dataClassOk !== false,
      sampleId: model + '#s' + sampleSeq,
    });
  }
  return list;
}

function summaryOf(...lists) {
  return M.summarize(lists.flat());
}

function byId(result, providerId, modelId) {
  return result.candidates.find((c) => c.provider === providerId && c.model === modelId);
}

const table = [];
function scenario(id, fixture, result, extra) {
  const chosen = result.chosen ? result.chosen.provider + '::' + result.chosen.model : '—';
  const excluded = (result.candidates || [])
    .filter((c) => c.status === 'excluded')
    .map((c) => c.provider + '::' + c.model + ' [' + (c.code || c.stage) + ']')
    .join(', ') || '—';
  const reason = result.reason || (result.candidates || []).find((c) => c.status === 'excluded')?.reason || '—';
  table.push({ id, fixture, chosen, excluded, stage: result.decision.stage, reason: reason + (extra ? ' · ' + extra : '') });
}

// ── a) izin önce, maliyet/başarı sonra ─────────────────────────────────────
section('a) izin elemesi maliyet/başarıdan ÖNCE');
{
  const ucuz = provider('ucuz', ['ucuz-sampiyon']);
  const pahali = provider('pahali', ['pahali-iyi']);
  // Ucuz model: 30/30 başarı, kabul başına 0.0001 USD. Pahalı: 18/30, 0.05 USD.
  const metrics = summaryOf(
    obs('ucuz-sampiyon', { accepted: 30, cost: 0.0001, p95: 50 }),
    obs('pahali-iyi', { accepted: 18, cost: 0.05, p95: 500 }),
  );
  const r = R.choose({
    providers: [ucuz, pahali],
    needs: { caps: ['tools'], taskFamily: FAMILY },
    profile: { id: 'edit', denyProviders: ['ucuz'] },
    metrics,
  });
  ok(r.ok === true && r.chosen && r.chosen.provider === 'pahali' && r.chosen.model === 'pahali-iyi',
    'a1: profil dışladığı ucuz/başarılı model SEÇİLMEZ', JSON.stringify(r.chosen));
  const u = byId(r, 'ucuz', 'ucuz-sampiyon');
  ok(u && u.status === 'excluded' && u.stage === 'permission' && u.code === 'profile_provider_denied',
    'a2: ucuz aday permission aşamasında elendi', u && (u.stage + '/' + u.code));
  ok(u && u.score === undefined && !Object.prototype.hasOwnProperty.call(u, 'score'),
    'a3: izinle elenen adayda skor YOK (maliyet/başarı hesaplanmadı)');
  ok(Array.isArray(r.decision.stages) && r.decision.stages[0] === 'permission'
    && r.decision.stages.indexOf('permission') < r.decision.stages.indexOf('capability')
    && r.decision.stages.indexOf('capability') < r.decision.stages.indexOf('policy')
    && r.decision.stages.indexOf('policy') < r.decision.stages.indexOf('ranking'),
    'a4: aşama sırası permission → capability → policy → ranking', r.decision.stages.join(' → '));
  ok(r.decision.stage === 'ranking', 'a5: karar sıralamada verildi (izin önce koştu)', r.decision.stage);
  ok(r.decision.metricsUsed.length === 1 && r.decision.metricsUsed[0].model === 'pahali-iyi',
    'a6: metricsUsed yalnız izinli adayı taşır (elenen ucuz ölçüme girmez)',
    JSON.stringify(r.decision.metricsUsed.map((m) => m.model)));
  scenario('a', 'ucuz 30/30 & 0.0001$ ama profil dışı; pahalı 18/30', r);
}

// ── b) yetenek: none / unknown / bestEffort ────────────────────────────────
section('b) yetenek elemesi (C12)');
{
  const capsiz = provider('p', [{ id: 'aracsiz', toolCall: false }]);
  const metrics = summaryOf(obs('aracsiz', { accepted: 30 }));
  const r1 = R.choose({ providers: [capsiz], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics });
  ok(r1.ok === false && r1.reason === 'no_candidate' && r1.decision.stage === 'capability',
    'b1: toolCall:false + tools → capability aşamasında ret', r1.reason + '/' + r1.decision.stage);
  ok(/desteklenmiyor/.test(r1.candidates[0].reason), 'b1b: gerekçe "desteklenmiyor" der', r1.candidates[0].reason);
  const r1b = R.choose({ providers: [capsiz], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics, bestEffort: true });
  ok(r1b.ok === false && r1b.candidates[0].status === 'excluded',
    'b2: bestEffort `none`u AÇMAZ (yetenek yok)');

  const gizem = { id: 'gizem', name: 'Gizem', models: [{ id: 'bilinmeyen-model' }] };
  const metricsG = summaryOf(obs('bilinmeyen-model', { accepted: 30 }));
  const r2 = R.choose({ providers: [gizem], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: metricsG });
  ok(r2.ok === false && r2.decision.stage === 'capability'
    && r2.candidates[0].status === 'excluded' && /bilinmiyor/.test(r2.candidates[0].reason),
    'b3: unknown yetenek bestEffort YOKKEN elenir', r2.candidates[0].reason);
  const r3 = R.choose({ providers: [gizem], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: metricsG, bestEffort: true });
  ok(r3.ok === true && r3.chosen && r3.chosen.provider === 'gizem' && r3.candidates[0].status === 'eligible',
    'b4: bestEffort:true unknown yeteneği geçirir', JSON.stringify(r3.chosen));
  ok(r3.decision.bestEffort === true && /bestEffort/.test(r3.candidates[0].reason),
    'b5: bestEffort kararı ve gerekçesi görünür', r3.candidates[0].reason);
  scenario('b', 'toolCall:false / bilinmeyen uç + bestEffort', r3, 'unknown kabul');
}

// ── c) sabit model: üstünlük + açık ret ────────────────────────────────────
section('c) sabit model tercihi');
{
  const p = provider('p', ['ucuz-sampiyon', 'pahali-iyi']);
  const metrics = summaryOf(
    obs('ucuz-sampiyon', { accepted: 30, cost: 0.0001, p95: 50 }),
    obs('pahali-iyi', { accepted: 18, cost: 0.05, p95: 500 }),
  );
  const r1 = R.choose({
    providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics,
    pinnedModel: { provider: 'p', model: 'pahali-iyi' },
  });
  ok(r1.ok === true && r1.chosen && r1.chosen.model === 'pahali-iyi',
    'c1: sabit model (18/30, pahalı) metrikleri EZER', JSON.stringify(r1.chosen));
  ok(r1.decision.stage === 'pinned' && r1.decision.stages.indexOf('ranking') < 0
    && r1.decision.stages.indexOf('small_sample') < 0,
    'c2: sabit modelde ranking/small_sample KOŞMAZ', r1.decision.stages.join(' → '));
  scenario('c1', 'sabit 18/30 pahalı model; ucuz 30/30', r1);

  const small = summaryOf(obs('pahali-iyi', { n: 10, accepted: 6, cost: 0.05 }));
  const r2 = R.choose({
    providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: small,
    pinnedModel: 'p::pahali-iyi',
  });
  ok(r2.ok === true && r2.chosen && r2.chosen.model === 'pahali-iyi',
    'c3: sabit model küçük örneklem kapısını da ezer (n=10)');

  const r3 = R.choose({
    providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics,
    profile: { id: 'edit', denyModels: ['pahali-iyi'] },
    pinnedModel: { provider: 'p', model: 'pahali-iyi' },
  });
  ok(r3.ok === false && r3.reason === 'pinned_not_allowed' && r3.chosen === null,
    'c4: profil sabit modeli reddederse pinned_not_allowed — başka modele GEÇİLMEZ',
    r3.reason + '/' + r3.decision.stage);
  ok(r3.decision.stage === 'permission' && r3.candidates.some((c) => c.model === 'ucuz-sampiyon'
    && c.status === 'eligible' && c.stage === 'policy'),
    'c5: ret sırasında uygun başka aday olsa bile seçilmez; aday sıralamaya GİRMEZ', JSON.stringify(r3.chosen));

  const q = provider('q', ['serbest-model']);
  const metricsQ = summaryOf(obs('serbest-model', { accepted: 30 }), obs('pahali-iyi', { accepted: 30 }));
  const r4 = R.choose({
    providers: [p, q],
    needs: { caps: ['tools'], taskFamily: FAMILY },
    policy: { providers: ['p'] },
    metrics: metricsQ,
    pinnedModel: { provider: 'q', model: 'serbest-model' },
  });
  ok(r4.ok === false && r4.reason === 'pinned_not_allowed' && r4.decision.stage === 'policy',
    'c6: politika sabit sağlayıcıyı reddederse pinned_not_allowed (policy aşaması)',
    r4.reason + '/' + r4.decision.stage);

  const r5 = R.choose({
    providers: [provider('p', [{ id: 'aracsiz', toolCall: false }])],
    needs: { caps: ['tools'] },
    pinnedModel: 'p::aracsiz',
  });
  ok(r5.ok === false && r5.reason === 'pinned_capability_missing',
    'c7: sabit model yeteneksizse pinned_capability_missing', r5.reason);

  const r6 = R.choose({
    providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics,
    pinnedModel: { provider: 'p', model: 'yok-boyle-model' },
  });
  ok(r6.ok === false && r6.reason === 'pinned_not_found', 'c8: bulunmayan sabit model pinned_not_found', r6.reason);
  scenario('c4', 'sabit model profil dışı; ucuz aday uygun', r3);
}

// ── d) küçük örneklem → otomatik seçim kapalı ──────────────────────────────
section('d) küçük örneklem');
{
  const p = provider('p', ['kucuk-ama-iyi']);
  const metrics = summaryOf(obs('kucuk-ama-iyi', { n: 10, accepted: 10, cost: 0.001 }));
  const r = R.choose({ providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics });
  const c = r.candidates[0];
  ok(r.ok === false && r.reason === 'small_sample' && r.chosen === null,
    'd1: n=10 → otomatik seçim KAPALI', r.reason + '/' + r.decision.stage);
  ok(c.status === 'eligible' && c.score && c.score.smallSample === true && c.score.n === 10,
    'd2: aday öneri olarak eligible, skor smallSample=true', JSON.stringify(c.score));
  ok(typeof c.score.warning === 'string'
    && c.score.warning === 'küçük örneklem: kucuk-ama-iyi × Hata düzeltme: n=10 < 30; otomatik seçim kapalı',
    'd3: D06 uyarı metni BİREBİR taşınır', c.score.warning);
  ok(r.decision.suggested && r.decision.suggested.provider === 'p' && r.decision.suggested.model === 'kucuk-ama-iyi'
    && Array.isArray(r.decision.blocking) && r.decision.blocking.length === 1,
    'd4: öneri + engel listesi raporda', JSON.stringify(r.decision.suggested));

  const r2 = R.choose({
    providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics,
    pinnedModel: { provider: 'p', model: 'kucuk-ama-iyi' },
  });
  ok(r2.ok === true && r2.chosen && r2.chosen.model === 'kucuk-ama-iyi' && r2.decision.stage === 'pinned',
    'd5: sabit model küçük örneklemde yine seçilir', JSON.stringify(r2.chosen));
  scenario('d', 'tek aday n=10, 10/10', r, 'öneri kucuk-ama-iyi');
}

// ── e) sıralama: başarı → maliyet → p95 → kimlik ───────────────────────────
section('e) sıralama kuralları');
{
  const both = provider('p', ['a-model', 'b-model']);
  const e1 = summaryOf(
    obs('a-model', { accepted: 27, cost: 0.01, p95: 100 }),
    obs('b-model', { accepted: 24, cost: 0.001, p95: 50 }),
  );
  const r1 = R.choose({ providers: [both], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: e1 });
  ok(r1.ok && r1.chosen.model === 'a-model', 'e1: yüksek Wilson alt sınırı ucuzluktan önce gelir', JSON.stringify(r1.chosen));

  const e2 = summaryOf(
    obs('a-model', { accepted: 24, cost: 0.002, p95: 50 }),
    obs('b-model', { accepted: 24, cost: 0.001, p95: 50 }),
  );
  const r2 = R.choose({ providers: [both], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: e2 });
  ok(r2.ok && r2.chosen.model === 'b-model', 'e2: eşit başarıda ucuz kazanır', JSON.stringify(r2.chosen));

  const e3 = summaryOf(
    obs('a-model', { accepted: 24, cost: 0.001, p95: 500 }),
    obs('b-model', { accepted: 24, cost: 0.001, p95: 100 }),
  );
  const r3 = R.choose({ providers: [both], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: e3 });
  ok(r3.ok && r3.chosen.model === 'b-model', 'e3: eşit başarı+maliyette düşük p95 kazanır', JSON.stringify(r3.chosen));

  const e4 = summaryOf(
    obs('aaa', { accepted: 24, cost: 0.001, p95: 100 }),
    obs('bbb', { accepted: 24, cost: 0.001, p95: 100 }),
  );
  const r4 = R.choose({
    providers: [provider('p2', ['bbb']), provider('p1', ['aaa'])],
    needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: e4,
  });
  ok(r4.ok && r4.chosen.model === 'aaa', 'e4: tam eşitlikte model kimliği (asc) kazanır', JSON.stringify(r4.chosen));

  // Fiyatsız model "$0" DEĞİLDİR: kabul başına maliyet bilinmiyor → sona düşer.
  const e5 = summaryOf(
    obs('bedava-gorunen', { accepted: 24, priced: false, p95: 100 }),
    obs('fiyatli', { accepted: 24, cost: 0.05, p95: 500 }),
  );
  const r5 = R.choose({ providers: [provider('p', ['bedava-gorunen', 'fiyatli'])], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: e5 });
  ok(r5.ok && r5.chosen.model === 'fiyatli', 'e5: fiyatsız model "$0" sayılmaz — bilinen maliyetli kazanır', JSON.stringify(r5.chosen));
  const bed = byId(r5, 'p', 'bedava-gorunen');
  ok(bed && bed.score && bed.score.costPerAcceptedUsd === null && bed.score.costComplete === false,
    'e6: fiyatsız adayda maliyet null + costComplete=false', JSON.stringify(bed && bed.score));
  scenario('e', 'e1 27/30 vs 24/30; e2/e3 eşitlik', r1, 'e2-e5 ayrı fikstür');
}

// ── f) aday yok ────────────────────────────────────────────────────────────
section('f) aday yok');
{
  const r1 = R.choose({
    providers: [provider('p', [{ id: 'aracsiz', toolCall: false }])],
    needs: { caps: ['tools'] },
  });
  ok(r1.ok === false && r1.reason === 'no_candidate' && r1.decision.stage === 'capability',
    'f1: tüm adaylar yeteneksiz → no_candidate + capability', r1.reason + '/' + r1.decision.stage);
  ok(r1.candidates.length === 1 && r1.candidates.every((c) => c.status === 'excluded' && c.reason && c.stage),
    'f2: her aday gerekçe + aşama taşır', JSON.stringify(r1.candidates));
  const r2 = R.choose({
    providers: [provider('p', ['m'])],
    needs: { caps: ['tools'] },
    profile: { id: 'read', denyProviders: ['p'] },
  });
  ok(r2.ok === false && r2.reason === 'no_candidate' && r2.decision.stage === 'permission',
    'f3: tüm adaylar profille elenirse stage=permission', r2.decision.stage);
  const metricsBad = summaryOf(obs('m', { accepted: 30, dataClassOk: false }));
  const r3 = R.choose({
    providers: [provider('p', ['m'])], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics: metricsBad,
  });
  ok(r3.ok === false && r3.reason === 'no_candidate' && r3.decision.stage === 'ranking'
    && r3.candidates[0].code === 'data_class_unfit',
    'f4: veri sınıfı uygunsuz tek aday → no_candidate (ranking)', r3.decision.stage + '/' + r3.candidates[0].code);
  scenario('f', 'tek aday toolCall:false / veri sınıfı uygunsuz', r3);
}

// ── g) determinizm ─────────────────────────────────────────────────────────
section('g) determinizm');
{
  const providers = [
    provider('ucuz', ['ucuz-sampiyon']),
    provider('pahali', ['pahali-iyi', 'zayif']),
    provider('gizem', [{ id: 'bilinmeyen-model' }]),
  ];
  const metrics = summaryOf(
    obs('ucuz-sampiyon', { accepted: 30, cost: 0.0001 }),
    obs('pahali-iyi', { accepted: 27, cost: 0.01 }),
    obs('zayif', { accepted: 15, cost: 0.02 }),
    obs('bilinmeyen-model', { accepted: 30, cost: 0.001 }),
  );
  const input = {
    providers,
    needs: { caps: ['tools'], taskFamily: FAMILY },
    policy: { providers: ['pahali', 'gizem'] },
    profile: { id: 'edit', denyProviders: ['ucuz'] },
    metrics,
  };
  const a = R.choose(input);
  const b = R.choose(input);
  ok(JSON.stringify(a) === JSON.stringify(b), 'g1: aynı girdi iki koşuda bayt-özdeş');
  const reversed = R.choose({ ...input, providers: providers.slice().reverse() });
  ok(JSON.stringify(a.chosen) === JSON.stringify(reversed.chosen)
    && JSON.stringify(a.candidates) === JSON.stringify(reversed.candidates),
    'g2: sağlayıcı sırası sonucu/aday sırasını değiştirmez', JSON.stringify(a.chosen));
  const src = fs.readFileSync(ROUTER_FILE, 'utf8');
  ok(!/Date\.now|Math\.random|new Date/.test(src), 'g3: router saat/rastgelelik kullanmaz');
  scenario('g', 'aynı girdi ×2 + ters sağlayıcı sırası', a);
}

// ── h) politika sürümü + sağlayıcı allowlist sırası ────────────────────────
section('h) politika sürümü ve allowlist');
{
  const p = provider('p', ['m']);
  const metrics = summaryOf(obs('m', { accepted: 30 }));
  const raw = { providers: ['p'] };
  const r = R.choose({ providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, policy: raw, metrics });
  ok(r.ok === true, 'h1: izinli politika ile seçim yapılır');
  ok(typeof r.decision.policyVersion === 'string' && /^[0-9a-f]{16}$/.test(r.decision.policyVersion),
    'h2: policyVersion 16 hex (C06 digest)', r.decision.policyVersion);
  ok(r.decision.policyVersion === O.normalizePolicy(raw).version,
    'h3: policyVersion C06 normalizePolicy ile AYNI', r.decision.policyVersion);
  const rdef = R.choose({ providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics });
  ok(rdef.decision.policyVersion === O.normalizePolicy(null).version && /^[0-9a-f]{16}$/.test(rdef.decision.policyVersion),
    'h4: politika yokken de varsayılan sürüm yazılır', rdef.decision.policyVersion);
  const r2 = R.choose({ providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, policy: { providers: ['baska'] }, metrics });
  ok(r2.ok === false && r2.reason === 'no_candidate' && r2.decision.stage === 'policy'
    && r2.candidates[0].stage === 'policy',
    'h5: allowlist dışı sağlayıcı policy aşamasında elenir', r2.decision.stage);

  const ucuz = provider('ucuz', ['ucuz-sampiyon']);
  const pahali = provider('pahali', ['pahali-iyi']);
  const metrics2 = summaryOf(
    obs('ucuz-sampiyon', { accepted: 30, cost: 0.0001 }),
    obs('pahali-iyi', { accepted: 18, cost: 0.05 }),
  );
  const r3 = R.choose({
    providers: [ucuz, pahali],
    needs: { caps: ['tools'], taskFamily: FAMILY },
    policy: { providers: ['pahali'] },
    metrics: metrics2,
  });
  ok(r3.ok && r3.chosen.provider === 'pahali' && byId(r3, 'ucuz', 'ucuz-sampiyon').stage === 'policy',
    'h6: politika allowlist\'i ucuz/başarılı modeli maliyetten ÖNCE eler', JSON.stringify(r3.chosen));
  ok(byId(r3, 'ucuz', 'ucuz-sampiyon').score === undefined,
    'h7: politika ile elenen adayda skor YOK (maliyet/başarı hesaplanmadı)');
  const r4 = R.choose({
    providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, policy: 'bozuk-politika', metrics,
  });
  ok(r4.ok === false && r4.reason === 'no_candidate' && r4.decision.stage === 'policy'
    && /politika/i.test(r4.candidates[0].reason),
    'h8: nesne olmayan politika fail-closed (sessiz izin YOK)', r4.candidates[0].reason);
  scenario('h', 'politika [pahali]; ucuz 30/30 dışarıda', r3);
}

// ── veri sınıfı süzgeci (needs.dataClasses) ────────────────────────────────
section('veri sınıfı süzgeci');
{
  const p = provider('p', ['m']);
  const metrics = summaryOf(obs('m', { accepted: 30 }));
  const r1 = R.choose({
    providers: [p], needs: { caps: ['tools'], dataClasses: ['gizli'], taskFamily: FAMILY },
    policy: { providers: ['p'], dataClasses: ['genel'] }, metrics,
  });
  ok(r1.ok === false && r1.reason === 'no_candidate' && r1.decision.stage === 'permission'
    && r1.candidates[0].code === 'data_class_not_allowed',
    'v1: politika veri sınıfı listesi dışındaki sınıf permission aşamasında elenir', r1.candidates[0].reason);
  const r2 = R.choose({
    providers: [p], needs: { caps: ['tools'], dataClasses: ['genel'], taskFamily: FAMILY },
    policy: { providers: ['p'], dataClasses: ['genel'] }, metrics,
  });
  ok(r2.ok === true && r2.chosen.model === 'm', 'v2: izinli veri sınıfı geçer');
  const r3 = R.choose({
    providers: [p], needs: { caps: ['tools'], dataClasses: ['gizli'], taskFamily: FAMILY },
    profile: { id: 'read', dataClasses: ['genel'] }, metrics,
  });
  ok(r3.ok === false && r3.candidates[0].code === 'data_class_not_allowed'
    && /profil/.test(r3.candidates[0].reason),
    'v3: profil veri sınıfı listesi de daraltır', r3.candidates[0].reason);
  const r4 = R.choose({
    providers: [p], needs: { caps: ['tools'], dataClasses: ['gizli'], taskFamily: FAMILY }, metrics,
    profile: { id: 'read', dataClasses: ['genel'] },
    pinnedModel: { provider: 'p', model: 'm' },
  });
  ok(r4.ok === false && r4.reason === 'pinned_not_allowed',
    'v4: veri sınıfı sabit modeli de reddeder (pinned_not_allowed)', r4.reason);
}

// ── çıktı sözleşmesi ───────────────────────────────────────────────────────
section('çıktı sözleşmesi');
{
  const p = provider('p', ['m']);
  const metrics = summaryOf(obs('m', { accepted: 30 }));
  const r = R.choose({ providers: [p], needs: { caps: ['tools'], taskFamily: FAMILY }, metrics });
  ok(['ok', 'reason', 'detail', 'chosen', 'candidates', 'decision'].every((k) => Object.prototype.hasOwnProperty.call(r, k)),
    'o1: üst düzey alanlar tam', Object.keys(r).join(','));
  ok(r.decision && ['stage', 'stages', 'policyVersion', 'metricsUsed'].every((k) => Object.prototype.hasOwnProperty.call(r.decision, k)),
    'o2: decision zorunlu alanları tam', Object.keys(r.decision).join(','));
  ok(r.candidates.every((c) => typeof c.provider === 'string' && typeof c.model === 'string'
    && ['eligible', 'excluded'].includes(c.status) && typeof c.reason === 'string' && c.reason.length > 0),
    'o3: her adayda provider/model/status/reason dolu');
  ok(r.decision.metricsUsed.length === 1 && r.decision.metricsUsed[0].model === 'm'
    && r.decision.metricsUsed[0].n === 30,
    'o4: metricsUsed sıralamada kullanılan ölçümü taşır', JSON.stringify(r.decision.metricsUsed));
  const bad = R.choose({ providers: 'yok', needs: { caps: ['tools'] } });
  ok(bad.ok === false && bad.reason === 'invalid_input' && bad.chosen === null,
    'o5: geçersiz providers açık ret verir', bad.reason);
  const badMetrics = R.choose({
    providers: [provider('p', ['m'])], needs: { caps: ['tools'] }, metrics: 'bozuk',
  });
  ok(badMetrics.ok === false && badMetrics.reason === 'small_sample'
    && badMetrics.decision.metricsErrors.length === 1,
    'o6: bozuk ölçüm sessizce yok sayılmaz — hata görünür + otomatik seçim kapalı',
    JSON.stringify(badMetrics.decision.metricsErrors));
}

// ── CLI --choose (okuma yolu) ──────────────────────────────────────────────
section('CLI --choose');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-modelrouter-'));
  try {
    const input = {
      providers: [provider('p', ['m'])],
      needs: { caps: ['tools'], taskFamily: FAMILY },
      policy: { providers: ['p'] },
      metrics: summaryOf(obs('m', { accepted: 30, cost: 0.001 })),
    };
    const file = path.join(dir, 'girdi.json');
    fs.writeFileSync(file, JSON.stringify(input), 'utf8');
    const good = spawnSync(process.execPath, [process.argv[1], '--choose', file], { encoding: 'utf8', timeout: 20000 });
    let parsed = null;
    try { parsed = JSON.parse(String(good.stdout || '').trim()); } catch { parsed = null; }
    ok(good.status === 0 && parsed && parsed.ok === true && parsed.chosen && parsed.chosen.model === 'm',
      'cli1: --choose seçim yapar ve JSON döker', 'exit=' + good.status + ' ' + String(good.stderr || '').slice(0, 120));

    const smallFile = path.join(dir, 'kucuk.json');
    fs.writeFileSync(smallFile, JSON.stringify({
      ...input, metrics: summaryOf(obs('m', { n: 10, accepted: 10 })),
    }), 'utf8');
    const refused = spawnSync(process.execPath, [process.argv[1], '--choose', smallFile], { encoding: 'utf8', timeout: 20000 });
    let rparsed = null;
    try { rparsed = JSON.parse(String(refused.stdout || '').trim()); } catch { rparsed = null; }
    ok(refused.status === 3 && rparsed && rparsed.ok === false && rparsed.reason === 'small_sample',
      'cli2: ret çıkış kodu 3 + reason small_sample', 'exit=' + refused.status);

    const broken = path.join(dir, 'bozuk.json');
    fs.writeFileSync(broken, '{bozuk', 'utf8');
    const bad = spawnSync(process.execPath, [process.argv[1], '--choose', broken], { encoding: 'utf8', timeout: 20000 });
    ok(bad.status === 2, 'cli3: bozuk girdi çıkış kodu 2', 'exit=' + bad.status);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksun */ }
  }
}

// ── canlı/ağ yok kanıtı (kaynak düzeyi) ────────────────────────────────────
section('sınırlar');
{
  const src = fs.readFileSync(ROUTER_FILE, 'utf8');
  const netRe = new RegExp(['node:' + 'http', 'node:' + 'https', 'fetch' + '\\s*\\(', 'create' + 'Server'].join('|'));
  ok(!netRe.test(src), 's1: router ağ istemcisi/sunucusu yüklemez');
  ok(!/require\(\s*['"]fs['"]\s*\)|require\(\s*['"]node:fs['"]\s*\)/.test(src),
    's2: router fs yüklemez (politika/ölçüm dışarıdan gelir)');
  ok(/now:\s*0/.test(src), 's3: outbound.evaluate sabit now ile çağrılır (saat bağımsız)');
}

// ── senaryo tablosu + sayaç ────────────────────────────────────────────────
console.log('\n── senaryo tablosu ──');
console.log('senaryo | fikstür | seçilen | elenen | aşama | neden');
for (const row of table) {
  console.log([row.id, row.fixture, row.chosen, row.excluded, row.stage, row.reason].join(' | '));
}

if (failures.length) {
  console.log('\nyeşil olmayan: ' + failures.join(' · '));
}
console.log('\n=== modelrouter-check === ' + pass + '/' + (pass + fail) + ' geçti');
process.exit(fail ? 1 : 0);
