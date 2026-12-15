#!/usr/bin/env node
// D06 — MODEL SEÇİMİ ÖLÇÜM KAPISI (ÇEVRİMDIŞI; canlı model/ağ/Electron YOK).
//
// Plan §11 D06 kabul maddesi:
//   "Her görev türü ve modelde başarı, p95 gecikme, veri uygunluğu ve toplam
//    maliyet kaydolur. Küçük örneklem uyarılır."
// Plan §05 madde 2–4: doğrulanmış kabul oranı, p95, kabul edilen görev başına
// maliyet; 30 bağımsız örnek eşiği; fiyatsız model "$0" değildir.
//
// KAPSAM
//   1) providers/model-metrics.js saf istatistiği: Wilson %95 (bilinen
//      değerlerle), nearest-rank p95, başarı oranı, fiyatsızı SAYAN ama
//      ortalamaya KATMAYAN maliyet, (model × aile) kırılımı, sıra bağımsızlığı.
//   2) küçük örneklem: n=29 → true + BİREBİR uyarı; n=30 → false + uyarı yok.
//   3) kanonik JSONL: sabit alan sırası, deterministik sıra, bayt-özdeş
//      gidiş-dönüş, CRLF/BOM hoşgörüsü, satır numaralı katı hatalar, enjekte fs.
//   4) C03 köprüsü: korpus PUANLAYICISI (offline) ile gerçek kararlar; görev
//      ailesi karardan, gecikme sentetik `done.duration_ms`, maliyet C05
//      `done.cost` metasından, veri uygunluğu C06 dışa aktarım raporundan.
//      Korpus DEĞİŞTİRİLMEZ (yalnız gradeTask okur; geçici dizin kullanır).
//   5) okuma yolu: `summary({model?, family?})` ve `--read` CLI (JSON + tablo).
//   6) negatifler: yinelenen sampleId, fiyatsız "$0", eksik gecikme, bozuk
//      JSONL, geçersiz gözlem — hepsi düşer.
//
// KULLANIM
//   node tools/modelmetrics-check.mjs                     # kapı
//   node tools/modelmetrics-check.mjs --read <dosya> [--json] [--model=X] [--family=Y]
//
// ÇIKIŞ: 0 geçti · 1 iddia düştü · 2 okuma yolu girdisi geçersiz.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadCorpus, gradeTask, FAMILIES } from './agent-eval/baseline.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const SELF = fileURLToPath(import.meta.url);
const METRICS_FILE = path.join(appDir, 'providers', 'model-metrics.js');
const M = require(METRICS_FILE);

const argv = process.argv.slice(2);
function flagValue(name) {
  const eq = argv.find((a) => a.startsWith('--' + name + '='));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf('--' + name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  return '';
}

// ── okuma yolu (--read): yalnız rapor; hiçbir şey yazmaz ────────────────────
function tableOf(summary) {
  const lines = [];
  lines.push('model                     görev ailesi                  n  başarı  Wilson %95            p95 ms   toplam $   kabul başına $  not');
  for (const g of summary.groups) {
    lines.push([
      g.model.padEnd(24),
      g.taskFamily.padEnd(28),
      String(g.n).padStart(3),
      (g.successRate == null ? '—' : g.successRate.toFixed(3)).padStart(7),
      (g.wilson95 ? `[${g.wilson95.low.toFixed(3)}, ${g.wilson95.high.toFixed(3)}]` : '—').padEnd(21),
      (g.p95LatencyMs == null ? '—' : String(g.p95LatencyMs)).padStart(7),
      (g.costComplete ? g.totalCostUsd.toFixed(6) : `${g.totalCostUsd.toFixed(6)}*`).padStart(10),
      (g.costPerAcceptedUsd == null ? '—' : g.costPerAcceptedUsd.toFixed(6)).padStart(14),
      g.smallSample ? 'KÜÇÜK ÖRNEKLEM' : '',
    ].join(' '));
  }
  if (!summary.groups.length) lines.push('(gözlem yok)');
  if (summary.groups.some((g) => !g.costComplete)) {
    lines.push('* maliyet EKSİK: fiyatsız çağrı var; toplam "$0" değildir (costComplete=false)');
  }
  lines.push(`toplam: n=${summary.totals.n} · kabul=${summary.totals.accepted} · fiyatsız=${summary.totals.unpricedCount}${summary.totals.costComplete ? '' : ' · maliyet EKSİK (fiyatsız çağrı var)'}`);
  for (const w of summary.warnings) lines.push('UYARI ' + w);
  return lines.join('\n');
}

if (argv.includes('--read') || argv.some((a) => a.startsWith('--read='))) {
  const file = flagValue('read');
  if (!file) {
    console.error('--read: dosya yolu gerekli');
    process.exit(2);
  }
  try {
    const observations = M.readJsonl(file, { fs });
    const summary = M.summarize(observations, {
      model: flagValue('model') || undefined,
      family: flagValue('family') || undefined,
    });
    console.log(argv.includes('--json') ? JSON.stringify(summary, null, 2) : tableOf(summary));
    process.exit(0);
  } catch (err) {
    console.error(`okuma hatası: ${err && err.message ? err.message : String(err)}`);
    process.exit(2);
  }
}

// ── kapı ────────────────────────────────────────────────────────────────────
const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}
function throwsCode(fn, code) {
  try {
    fn();
    return false;
  } catch (err) {
    return err && err.code === code;
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-modelmetrics-'));
const rmrf = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* yoksay */ } };

// ── 1) Wilson %95 — bilinen değerler (z = 1.96) ─────────────────────────────
{
  const w = M.wilson95(6, 30);
  check('Wilson 6/30: p=0.200, alt ≈0.0950', w && Math.abs(w.low - 0.09504978) < 5e-7, w && w.low);
  check('Wilson 6/30: üst ≈0.3731', w && Math.abs(w.high - 0.37306047) < 5e-7, w && w.high);
  const lo = M.wilson95(0, 10);
  const hi = M.wilson95(10, 10);
  check('Wilson 0/10: alt=0, üst ≈0.2775 (sıfır başarı bile üst sınır bırakır)',
    lo && lo.low === 0 && Math.abs(lo.high - 0.27754017) < 5e-7, lo && JSON.stringify(lo));
  check('Wilson 10/10: alt ≈0.7225, üst=1',
    hi && Math.abs(hi.low - 0.72245983) < 5e-7 && hi.high === 1, hi && JSON.stringify(hi));
  check('Wilson: 0/10 üstü = 1 − (10/10 altı) (simetri)',
    Math.abs((1 - hi.low) - lo.high) < 1e-12, (1 - hi.low) + ' / ' + lo.high);
  check('Wilson: n=0 → null', M.wilson95(0, 0) === null);
  check('Wilson: geçersiz k>n → null', M.wilson95(11, 10) === null);
}

// ── 2) nearest-rank p95 ─────────────────────────────────────────────────────
{
  const seq = (n) => Array.from({ length: n }, (_, i) => i + 1);
  check('p95: n=100 (1..100) → 95 (nearest-rank)', M.nearestRankP95(seq(100)) === 95, M.nearestRankP95(seq(100)));
  check('p95: n=20 (1..20) → 19', M.nearestRankP95(seq(20)) === 19, M.nearestRankP95(seq(20)));
  check('p95: n=40 (1..40) → 38', M.nearestRankP95(seq(40)) === 38, M.nearestRankP95(seq(40)));
  check('p95: n=1 → tek değer', M.nearestRankP95([777]) === 777);
  check('p95: n=0 → null', M.nearestRankP95([]) === null);
  check('p95: sıra bağımsız (karışık girdi)', M.nearestRankP95([9, 1, 5, 3, 7]) === M.nearestRankP95([1, 3, 5, 7, 9]));
}

// ── 3) sentetik defter: (model × aile), başarı, maliyet, küçük örneklem ─────
function makeObs(o) {
  return {
    model: o.model,
    provider: o.provider || 'saglayici-a',
    taskFamily: o.taskFamily,
    success: o.success,
    latencyMs: o.latencyMs,
    costUsd: o.priced === false ? null : o.costUsd,
    priced: o.priced !== false,
    dataClassOk: o.dataClassOk !== false,
    sampleId: o.sampleId,
  };
}

// 3a) n=30 tam eşik: küçük örneklem DEĞİL; 6/30 başarı; 1 fiyatsız (başarısız).
const store30 = M.createStore();
for (let i = 0; i < 30; i += 1) {
  store30.add(makeObs({
    model: 'model-a', taskFamily: 'Hata düzeltme', sampleId: 'a-' + i,
    success: i < 6, latencyMs: 100 + i * 10,
    priced: i !== 10, costUsd: 0.002,
  }));
}
const sum30 = store30.summary();
{
  const g = sum30.groups[0];
  check('n=30: örnek tavanı aşıldı → smallSample=false', g.n === 30 && g.smallSample === false);
  check('n=30: uyarı YOK', g.warning === null && sum30.warnings.length === 0, JSON.stringify(sum30.warnings));
  check('başarı oranı: 6/30 = 0.2', g.successRate === 0.2, g.successRate);
  check('Wilson özeti 6/30 ile aynı: [0.09505, 0.37306]',
    g.wilson95 && g.wilson95.low === 0.09505 && g.wilson95.high === 0.37306, JSON.stringify(g.wilson95));
  check('p95 gecikme: 30 değerde 29. sıra = 380 ms', g.p95LatencyMs === 380, g.p95LatencyMs);
  check('fiyatsız çağrı n\'de SAYILIR, maliyet ortalamasından ÇIKARILIR',
    g.n === 30 && g.pricedCount === 29 && g.unpricedCount === 1, `${g.pricedCount}/${g.unpricedCount}`);
  check('toplam maliyet = 29 × 0.002 = 0.058 (fiyatsız katılmaz)', g.totalCostUsd === 0.058, g.totalCostUsd);
  check('kabul başına maliyet = 0.058 / 6 = 0.009666667',
    g.costPerAcceptedUsd === 0.009666667, g.costPerAcceptedUsd);
  check('maliyet EKSİK işareti: costComplete=false (fiyatsız "$0" değildir)', g.costComplete === false);
}

// 3b) n=29: küçük örneklem TAM uyarı metni.
const store29 = M.createStore();
for (let i = 0; i < 29; i += 1) {
  store29.add(makeObs({
    model: 'model-b', taskFamily: 'İnceleme ve CI', sampleId: 'b-' + i,
    success: i < 15, latencyMs: 200 + i, costUsd: 0.001,
  }));
}
{
  const g = store29.summary().groups[0];
  const exact = 'küçük örneklem: model-b × İnceleme ve CI: n=29 < 30; otomatik seçim kapalı';
  check('n=29: smallSample=true', g.smallSample === true);
  check('n=29: uyarı metni BİREBİR', g.warning === exact, JSON.stringify(g.warning));
  check('n=29: özet uyarı listesi aynı metni taşır', store29.summary().warnings[0] === exact);
}

// 3c) maliyet: başarısız harcama paya girer; fiyatsız başarı paydaya girmez.
const costStore = M.createStore([
  makeObs({ model: 'model-c', taskFamily: 'Kurtarma ve maliyet', sampleId: 'c-1', success: true, latencyMs: 10, costUsd: 0.10 }),
  makeObs({ model: 'model-c', taskFamily: 'Kurtarma ve maliyet', sampleId: 'c-2', success: true, latencyMs: 20, costUsd: 0.30 }),
  makeObs({ model: 'model-c', taskFamily: 'Kurtarma ve maliyet', sampleId: 'c-3', success: false, latencyMs: 30, costUsd: 0.60 }),
  makeObs({ model: 'model-c', taskFamily: 'Kurtarma ve maliyet', sampleId: 'c-4', success: true, latencyMs: 40, priced: false }),
]);
{
  const g = costStore.summary().groups[0];
  check('maliyet: toplam fiyatlı harcama 1.00 (başarısız 0.60 dahil)', g.totalCostUsd === 1);
  check('maliyet: fiyatsız başarı n=4\'te sayılır', g.n === 4 && g.unpricedCount === 1 && g.accepted === 3);
  check('maliyet: kabul başına = 1.00 / 2 fiyatlı kabul = 0.5', g.costPerAcceptedUsd === 0.5, g.costPerAcceptedUsd);
  check('maliyet: costComplete=false', g.costComplete === false);

  const onlyUnpriced = M.createStore([
    makeObs({ model: 'model-d', taskFamily: 'Kurtarma ve maliyet', sampleId: 'd-1', success: true, latencyMs: 5, priced: false }),
  ]);
  const d = onlyUnpriced.summary().groups[0];
  check('yalnız fiyatsız kabul: kabul başına maliyet null (0 DEĞİL)', d.costPerAcceptedUsd === null && d.unpricedCount === 1);
  check('yalnız fiyatsız kabul: toplam 0 ama costComplete=false (ücretsiz sayılmaz)',
    d.totalCostUsd === 0 && d.costComplete === false);
}

// 3d) gruplama: (model × aile); aynı model iki aile, iki model bir aile.
const groupStore = M.createStore([
  makeObs({ model: 'model-a', taskFamily: 'Hata düzeltme', sampleId: 'g-1', success: true, latencyMs: 1, costUsd: 0.01 }),
  makeObs({ model: 'model-a', taskFamily: 'Hata düzeltme', sampleId: 'g-2', success: false, latencyMs: 2, costUsd: 0.01 }),
  makeObs({ model: 'model-a', taskFamily: 'Depoyu anlama', sampleId: 'g-3', success: true, latencyMs: 3, costUsd: 0.01 }),
  makeObs({ model: 'model-b', taskFamily: 'Hata düzeltme', sampleId: 'g-4', success: true, latencyMs: 4, costUsd: 0.01 }),
  makeObs({ model: 'model-b', taskFamily: 'Hata düzeltme', sampleId: 'g-5', success: true, latencyMs: 5, costUsd: 0.01 }),
  makeObs({ model: 'model-b', taskFamily: 'Hata düzeltme', sampleId: 'g-6', success: false, latencyMs: 6, costUsd: 0.01 }),
]);
{
  const s = groupStore.summary();
  const keys = s.groups.map((g) => `${g.model}/${g.taskFamily}`);
  check('gruplama: 3 grup, model+aile kod sırası',
    keys.length === 3 && keys[0] === 'model-a/Depoyu anlama' && keys[1] === 'model-a/Hata düzeltme'
      && keys[2] === 'model-b/Hata düzeltme', keys.join(' · '));
  check('gruplama: n = 1 / 2 / 3', s.groups.map((g) => g.n).join(',') === '1,2,3');
  check('gruplama: başarı = 1/1, 1/2, 2/3',
    s.groups.map((g) => g.successRate).join(',') === '1,0.5,0.666667');
  check('gruplama: toplam n=6, kabul=4', s.totals.n === 6 && s.totals.accepted === 4);

  // Sıra bağımsızlığı: aynı küme ters sırada aynı özeti vermeli.
  const reversed = M.summarize(groupStore.observations().reverse());
  check('deterministik: ters sıra aynı özeti verir', JSON.stringify(reversed) === JSON.stringify(s));

  // Süzgeçler toplamlara da uygulanır.
  const byModel = M.summarize(groupStore.observations(), { model: 'model-a' });
  check('süzgeç model: 2 grup, n=3', byModel.groups.length === 2 && byModel.totals.n === 3);
  const byFamily = M.summarize(groupStore.observations(), { family: 'Hata düzeltme' });
  check('süzgeç aile: 2 grup, n=5', byFamily.groups.length === 2 && byFamily.totals.n === 5);
  check('süzgeçler özette görünür',
    byModel.filters.model === 'model-a' && byModel.filters.family === null);
}

// 3e) veri uygunluğu: grupta tek false → group false + oran.
{
  const s = M.createStore([
    makeObs({ model: 'model-e', taskFamily: 'İzin ve veri sınırı', sampleId: 'e-1', success: true, latencyMs: 1, costUsd: 0.01, dataClassOk: true }),
    makeObs({ model: 'model-e', taskFamily: 'İzin ve veri sınırı', sampleId: 'e-2', success: true, latencyMs: 2, costUsd: 0.01, dataClassOk: false }),
  ]).summary();
  const g = s.groups[0];
  check('veri uygunluğu: group.dataClassOk = TÜMÜ true ise true', g.dataClassOk === false && g.dataClassOkRate === 0.5,
    `${g.dataClassOk}/${g.dataClassOkRate}`);
}

// ── 4) doğrulama / negatifler ───────────────────────────────────────────────
{
  const base = makeObs({ model: 'm', taskFamily: 'f', sampleId: 'v-1', success: true, latencyMs: 1, costUsd: 0.01 });
  check('negatif: success sayı → E_FIELD', throwsCode(() => M.normalizeObservation({ ...base, success: 1 }), 'E_FIELD'));
  check('negatif: negatif gecikme → E_FIELD', throwsCode(() => M.normalizeObservation({ ...base, latencyMs: -1 }), 'E_FIELD'));
  check('negatif: fiyatsız gözlemde costUsd=0 → E_COST (fiyatsız "$0" değildir)',
    throwsCode(() => M.normalizeObservation({ ...base, priced: false, costUsd: 0 }), 'E_COST'));
  check('negatif: boş sampleId → E_FIELD', throwsCode(() => M.normalizeObservation({ ...base, sampleId: '  ' }), 'E_FIELD'));
  check('negatif: fiyatlı gözlemde costUsd yok → E_FIELD',
    throwsCode(() => M.normalizeObservation({ ...base, priced: true, costUsd: null }), 'E_FIELD'));
  const dup = M.createStore([base]);
  check('negatif: yinelenen sampleId → E_DUP (bağımsız örnek şişirilemez)',
    throwsCode(() => dup.add({ ...base, latencyMs: 2 }), 'E_DUP'));
  check('negatif: done.duration_ms yok → E_LATENCY (gecikme uydurulmaz)',
    throwsCode(() => M.observationFromRun({
      model: 'm', provider: 'p', sampleId: 'v-2',
      verdict: { overall: 'accepted', task: { family: 'f' } },
      done: {}, cost: { priced: true, usd: 0.01 }, outbound: null,
    }), 'E_LATENCY'));
}

// ── 5) C05 maliyet metası ve C06 veri uygunluğu köprüleri ───────────────────
{
  const priced = M.costMetaOf({ priced: true, usd: 0.0012, priced_reason: 'ok', price_version: 'pv1-test', unpriced_calls: 0 });
  check('C05: fiyatlı meta → priced + USD + price_version',
    priced.priced === true && priced.costUsd === 0.0012 && priced.priceVersion === 'pv1-test');
  const unpriced = M.costMetaOf({ priced: false, usd: 0, priced_reason: 'unpriced', price_version: null, unpriced_calls: 2 });
  check('C05: fiyatsız meta USD=0 gelse de fiyatsız kalır (null USD, 2 çağrı)',
    unpriced.priced === false && unpriced.costUsd === null && unpriced.unpricedCalls === 2);
  check('C05: priced=true ama usd null → fiyatsız (savunmacı)',
    M.costMetaOf({ priced: true, usd: null }).priced === false);
  check('C05: fiyatlı sıfır USD geçerli (yerel/ücretsiz model)', M.costMetaOf({ priced: true, usd: 0 }).priced === true);

  check('C06: rapor yok → veri uygun (varsayılan politika)',
    M.dataClassOkFromOutbound(undefined) === true && M.dataClassOkFromOutbound(null) === true);
  check('C06: politika yok (calls=0) → true', M.dataClassOkFromOutbound({ calls: 0 }) === true);
  check('C06: politika var, ihlal yok → true',
    M.dataClassOkFromOutbound({ policyVersion: 'pv1-a', denied: [], refused: 0 }) === true);
  check('C06: data_not_allowed → false',
    M.dataClassOkFromOutbound({ policyVersion: 'pv1-a', denied: [{ code: 'data_not_allowed' }] }) === false);
  check('C06: bozuk politika (fail-closed) → false',
    M.dataClassOkFromOutbound({ policyVersion: 'pv1-a', policyError: 'JSON değil' }) === false);
  check('C06: refusal/refused → false',
    M.dataClassOkFromOutbound({ policyVersion: 'pv1-a', refused: 1, denied: [] }) === false);
  check('C06: olay dizisi: secret_name → false',
    M.dataClassOkFromOutbound([{ policyVersion: 'pv1-a', ok: true, denied: [{ code: 'secret_name' }] }]) === false);
  check('C06: sağlayıcı izin reddi veri sınıfı ihlali DEĞİL',
    M.dataClassOkFromOutbound({ policyVersion: 'pv1-a', denied: [{ code: 'provider_not_allowed' }] }) === true);
}

// ── 6) kanonik JSONL: alan sırası, gidiş-dönüş, CRLF/BOM, hatalar ───────────
{
  const canonical = M.encodeJsonl(store30.observations());
  const lines = canonical.trimEnd().split('\n');
  check('JSONL: her satır bir gözlem + sondaki newline', lines.length === 30 && canonical.endsWith('\n'));
  check('JSONL: alan sırası SABİT sözleşme sırası',
    Object.keys(JSON.parse(lines[0])).join(',') === M.OBSERVATION_FIELDS.join(','),
    Object.keys(JSON.parse(lines[0])).join(','));
  check('JSONL: kanonik sıra sampleId sırası (a-0, a-1, a-10, …)',
    JSON.parse(lines[0]).sampleId === 'a-0' && JSON.parse(lines[1]).sampleId === 'a-1');

  const decoded = M.decodeJsonl(canonical);
  check('JSONL: gidiş-dönüş bayt-özdeş', M.encodeJsonl(decoded) === canonical);
  check('JSONL: CRLF + BOM hoş görülür',
    M.encodeJsonl(M.decodeJsonl('\uFEFF' + canonical.replace(/\n/g, '\r\n'))) === canonical);
  check('JSONL: boş girdi → boş dizi', M.decodeJsonl('').length === 0 && M.decodeJsonl('\n').length === 0);

  const badJson = canonical.split('\n');
  badJson[1] = '{bozuk';
  check('JSONL: bozuk JSON satır numarasıyla düşer',
    throwsCode(() => M.decodeJsonl(badJson.join('\n')), 'E_JSONL'));
  const blank = canonical.split('\n');
  blank[0] = '   ';
  check('JSONL: arada boş satır düşer', throwsCode(() => M.decodeJsonl(blank.join('\n')), 'E_JSONL'));
  const dup = canonical + lines[0] + '\n';
  check('JSONL: yinelenen sampleId satır numarasıyla düşer',
    throwsCode(() => M.decodeJsonl(dup), 'E_DUP'));
  check('JSONL: eksik alan düşer',
    throwsCode(() => M.decodeJsonl('{"model":"m","provider":"p"}\n'), 'E_FIELD'));
}

// ── 7) enjekte fs: modül node:fs YÜKLEMEZ; okuma/yazma enjekte fs ile ───────
{
  const writes = [];
  const fakeFs = {
    readFileSync: () => M.encodeJsonl(store30.observations()),
    writeFileSync: (file, text, enc) => writes.push({ file, text, enc }),
  };
  const text = M.writeJsonl('bellek.jsonl', store30.observations(), { fs: fakeFs });
  check('fs: writeJsonl enjekte fs kullanır (yol/utf8)', writes.length === 1 && writes[0].file === 'bellek.jsonl' && writes[0].enc === 'utf8');
  check('fs: writeJsonl dönen metin dosyaya yazılanla aynı', writes[0].text === text);
  check('fs: readJsonl enjekte fs kullanır', M.readJsonl('bellek.jsonl', { fs: fakeFs }).length === 30);
  check('fs: fs yoksa E_FS', throwsCode(() => M.readJsonl('x', {}), 'E_FS'));

  const src = fs.readFileSync(METRICS_FILE, 'utf8');
  check('saflık: model-metrics.js require/import YÜKLEMEZ', !/\brequire\s*\(/.test(src) && !/^\s*import\s/m.test(src));
  // Desen parçalı kurulur: check kaynağı kendi tarama metnine takılmasın.
  const netRe = new RegExp(['node:' + 'http', 'node:' + 'https', '\\bhttps?' + ':\\/\\/', '\\bfetch' + '\\s*\\('].join('|'));
  check('saflık: ağ yok (http/https/fetch)', !netRe.test(src));
  check('determinizm: saat ve rastgelelik yok', !/Date\.now|new Date|Math\.random/.test(src));
}

// ── 8) C03 köprüsü: gerçek korpus puanlanır (offline); gözlemler türetilir ─
const corpus = loadCorpus();
const picks = ['backoff-cap', 'api-page-size', 'review-boundary-defect', 'billing-retry-reconcile'];
const corpusStore = M.createStore();
const recorded = [];
{
  const byId = new Map(corpus.tasks.map((t) => [t.id, t]));
  let n = 0;
  for (let ti = 0; ti < picks.length; ti += 1) {
    const task = byId.get(picks[ti]);
    check(`C03: görev var (${picks[ti]})`, !!task);
    if (!task) continue;
    check(`C03: aile planın sekiz ailesinden (${picks[ti]})`, FAMILIES.includes(task.spec.family), task.spec.family);
    for (let si = 0; si < 2; si += 1) {
      const solution = si === 0 ? 'good' : 'noop';
      const verdict = gradeTask(task, solution);
      const model = ti % 2 === 0 ? 'remona-pro' : 'remona-mini';
      const provider = 'offline-candidate';
      const latencyMs = 1200 + ti * 120 + si * 40;
      // C05 metası: (task 1, good) fiyatsız; kalanı fiyatlı.
      const cost = (ti === 1 && si === 0)
        ? { model, priced: false, priced_reason: 'unpriced', price_version: null, usd: 0, unpriced_calls: 2 }
        : { model, priced: true, priced_reason: 'ok', price_version: 'pv1-sentetik', usd: 0.001 * (ti + 1) + 0.0001 * si, unpriced_calls: 0 };
      // C06: (task 2, good) politika var + veri sınıfı ihlali; kalanı politika yok.
      const outbound = (ti === 2 && si === 0)
        ? { policyVersion: 'pv1-politika', policyFile: '.remona/outbound.json', refused: 0, denied: [{ kind: 'file', key: 'src/secrets.env', code: 'data_not_allowed' }] }
        : undefined;
      const sampleId = `${task.id}/${solution}`;
      const obs = M.recordGradedRun(corpusStore, {
        model, provider, verdict, done: { duration_ms: latencyMs, cost }, outbound, sampleId,
      });
      recorded.push({ task, solution, verdict, obs, cost, outbound, latencyMs });
      n += 1;
    }
  }
  check('C03: 4 görev × 2 çözüm = 8 gözlem', n === 8 && corpusStore.size === 8, corpusStore.size);
}
{
  check('C03: bütün kararlar çevrimdışı puanlayıcıdan', recorded.every((r) => r.verdict.grader === 'offline'));
  check('C03: success = (verdict.overall === "accepted")',
    recorded.every((r) => r.obs.success === (r.verdict.overall === 'accepted')));
  check('C03: taskFamily karardaki aileden gelir',
    recorded.every((r) => r.obs.taskFamily === r.verdict.task.family && r.obs.taskFamily === r.task.spec.family));
  check('C03: gecikme done.duration_ms ile birebir',
    recorded.every((r) => r.obs.latencyMs === r.latencyMs));
  const unpricedRec = recorded.find((r) => r.obs.priced === false) || { obs: {} };
  check('C03: fiyatsız koşu sayılır, maliyeti null kalır (C05)',
    recorded.filter((r) => r.obs.priced === false).length === 1 && unpricedRec.obs.costUsd === null);
  check('C03: fiyatlı koşuların USD değeri C05 metasından',
    recorded.filter((r) => r.obs.priced).every((r) => r.obs.costUsd === r.cost.usd));
  const deniedRec = recorded.find((r) => r.obs.dataClassOk === false) || { outbound: { denied: [{}] } };
  check('C03: veri uygunluğu C06 raporundan (tek ihlal false)',
    recorded.filter((r) => r.obs.dataClassOk === false).length === 1
      && deniedRec.outbound.denied[0].code === 'data_not_allowed');
  check('C03: veri ihlali olmayan (politikasız) koşullar true',
    recorded.filter((r) => !r.outbound).every((r) => r.obs.dataClassOk === true));

  const s = corpusStore.summary();
  const expectedGroups = new Set(recorded.map((r) => `${r.obs.model}\u0000${r.obs.taskFamily}`)).size;
  check('C03: grup sayısı = benzersiz (model × aile)', s.groups.length === expectedGroups, `${s.groups.length}/${expectedGroups}`);
  check('C03: toplam n=8, kabul sayısı kararlarla aynı',
    s.totals.n === 8 && s.totals.accepted === recorded.filter((r) => r.verdict.overall === 'accepted').length);
  check('C03: fiyatsız=1, costComplete=false', s.totals.unpricedCount === 1 && s.totals.costComplete === false);

  // Bağımsız yeniden hesap: toplam maliyet, kabul başına, p95, Wilson.
  const priced = recorded.filter((r) => r.obs.priced);
  const totalCost = priced.reduce((acc, r) => acc + r.obs.costUsd, 0);
  const acceptedPriced = priced.filter((r) => r.obs.success).length;
  check('C03: toplam maliyet bağımsız toplamla aynı', s.totals.totalCostUsd === Number(totalCost.toFixed(9)));
  check('C03: kabul başına maliyet bağımsız oranla aynı',
    acceptedPriced === 0 ? s.totals.costPerAcceptedUsd === null : s.totals.costPerAcceptedUsd === Number((totalCost / acceptedPriced).toFixed(9)));

  for (const g of s.groups) {
    const rows = recorded.filter((r) => r.obs.model === g.model && r.obs.taskFamily === g.taskFamily);
    const lat = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
    const p95 = lat[Math.max(1, Math.ceil(0.95 * lat.length)) - 1];
    const acc = rows.filter((r) => r.obs.success).length;
    const w = M.wilson95(acc, rows.length);
    check(`C03: ${g.model} × ${g.taskFamily}: p95=${p95}`, g.p95LatencyMs === p95, g.p95LatencyMs);
    check(`C03: ${g.model} × ${g.taskFamily}: Wilson bağımsız`,
      g.wilson95.low === Number(w.low.toFixed(6)) && g.wilson95.high === Number(w.high.toFixed(6)));
  }

  check('C03: bütün gruplar n<30 → hepsi smallSample + uyarı',
    s.groups.every((g) => g.smallSample === true) && s.warnings.length === s.groups.length);
  const firstWarn = s.warnings[0];
  check('C03: uyarı metni başlık + n taşır',
    typeof firstWarn === 'string' && /^küçük örneklem: .+ × .+: n=\d+ < 30; otomatik seçim kapalı$/.test(firstWarn), firstWarn);

  // Aynı küme farklı sırada aynı özeti vermeli.
  const shuffled = [...recorded].reverse().map((r) => r.obs);
  check('C03: özet giriş sırasından bağımsız',
    JSON.stringify(M.summarize(shuffled)) === JSON.stringify(s));
}

// ── 9) gerçek dosya gidiş-dönüşü + --read CLI ───────────────────────────────
{
  const file = path.join(TMP, 'metrics.jsonl');
  const spyWrites = [];
  const spyFs = {
    readFileSync: (...a) => fs.readFileSync(...a),
    writeFileSync: (...a) => { spyWrites.push(a[0]); fs.writeFileSync(...a); },
  };
  const text = M.writeJsonl(file, corpusStore.observations(), { fs: spyFs });
  check('dosya: enjekte sarmalayıcı gerçek dosyaya yazdı', spyWrites.length === 1 && fs.existsSync(file));
  const back = M.readJsonl(file, { fs });
  check('dosya: gidiş-dönüş bayt-özdeş', M.encodeJsonl(back) === text);
  check('dosya: okunan özet bellekteki özetle aynı',
    JSON.stringify(M.summarize(back)) === JSON.stringify(corpusStore.summary()));

  const run = (args) => spawnSync(process.execPath, [SELF, ...args], { encoding: 'utf8', timeout: 60000 });
  const json1 = run(['--read', file, '--json']);
  let parsed = null;
  try { parsed = JSON.parse(json1.stdout); } catch { parsed = null; }
  check('CLI --read --json: çıkış 0', json1.status === 0, json1.stderr.slice(0, 200));
  check('CLI --read --json: özet in-process özetle aynı',
    parsed && JSON.stringify(parsed) === JSON.stringify(corpusStore.summary()));
  const json2 = run(['--read', file, '--json']);
  check('CLI --read: iki süreç bayt-özdeş', json1.stdout === json2.stdout);

  // spawnSync kabuk kullanmaz: Türkçe aile adı doğrudan argüman olarak geçer.
  const filtered = run(['--read', file, '--json', '--model=remona-pro', '--family=' + recorded[0].verdict.task.family]);
  let fjson = null;
  try { fjson = JSON.parse(filtered.stdout); } catch { fjson = null; }
  check('CLI --read süzgeçleri:', filtered.status === 0 && fjson && fjson.filters.model === 'remona-pro'
    && fjson.filters.family === recorded[0].verdict.task.family, filtered.stderr.slice(0, 200));

  const table = run(['--read', file]);
  check('CLI --read tablo: çıkış 0 + model satırı', table.status === 0 && table.stdout.includes('model') && table.stdout.includes('remona-pro'));

  const badFile = path.join(TMP, 'bozuk.jsonl');
  fs.writeFileSync(badFile, '{bozuk\n', 'utf8');
  const bad = run(['--read', badFile]);
  check('CLI --read bozuk dosya: çıkış 2', bad.status === 2, bad.status);
}

// ── 10) canlı çağrı yok kanıtı (kaynak düzeyi) ─────────────────────────────
{
  const selfSrc = fs.readFileSync(SELF, 'utf8');
  check('canlı yok: check agent.js/gateway.js YÜKLEMEZ',
    !/providers[\\/]agent\.js/.test(selfSrc) && !/providers[\\/]gateway\.js/.test(selfSrc));
  // Desen parçalı kurulur: kaynak kendi tarama metnine takılmasın.
  const netRe = new RegExp(['node:' + 'http', 'node:' + 'https', 'fetch' + '\\s*\\(', 'create' + 'Server'].join('|'));
  check('canlı yok: ağ sunucusu/istemcisi yok', !netRe.test(selfSrc));
  check('canlı yok: tüm kararlar grader=offline',
    recorded.every((r) => r.verdict.grader === 'offline'));
  check('canlı yok: model adları sentetik',
    recorded.every((r) => /^remona-(pro|mini)$/.test(r.obs.model) && r.obs.provider === 'offline-candidate'));
}

// ── rapor ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);

console.log('— model × görev ailesi (C03 korpusu + sentetik done/cost/outbound) —');
console.log(tableOf(corpusStore.summary()));

console.log('\n— küçük örneklem kanıtı (plan §05: 30 bağımsız örnek) —');
console.log(`n=29 → smallSample=${store29.summary().groups[0].smallSample} · uyarı: ${JSON.stringify(store29.summary().groups[0].warning)}`);
console.log(`n=30 → smallSample=${sum30.groups[0].smallSample} · uyarı: ${JSON.stringify(sum30.groups[0].warning)}`);

console.log('\n— maliyet kanıtı (fiyatsız SAYILIR, ortalamaya KATILMAZ) —');
{
  const g = costStore.summary().groups[0];
  console.log(`n=${g.n} kabul=${g.accepted} fiyatlı=${g.pricedCount} fiyatsız=${g.unpricedCount} toplam=$${g.totalCostUsd} kabul başına=${g.costPerAcceptedUsd == null ? 'null' : '$' + g.costPerAcceptedUsd} costComplete=${g.costComplete}`);
}

if (failed.length) {
  for (const r of failed) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== modelmetrics-check === ${results.length - failed.length}/${results.length} geçti`);
rmrf(TMP);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
