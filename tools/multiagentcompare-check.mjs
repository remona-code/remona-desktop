#!/usr/bin/env node
// D15 KAPISI — tek ajan ile çok ajanı 20 eşlenik görevde karşılaştırır.
//
// KABUL ÖLÇÜTÜ (REMONA-PLAN.md §11 D15):
//   "20 eşlenik görevde süre, toplam ücret ve çatışma raporu çıkar. Faydasız
//    sınıfta paralellik varsayılan olmaz."
//
// NE ÖLÇER:
//   (a) C03 korpusunun sekiz ailesinden 20 eşlenik görev tanımlıdır; aynı tohum
//       ve girdiler iki kipte de kullanılır,
//   (b) her görev TEK (1 düğüm) ve ÇOK (D01 planı, 2–4 düğüm) kipte koşar;
//       süre sanal saatten (gerçek uyku yok), ücret sahte B03 defterinden gelir,
//   (c) ÇOK kipte D01 hazır/torun kuralları, D02 yazma-kapsamı serileştirmesi,
//       D03 kaynak kapısı kabulü ve D04 birleşim provası (merge_conflict /
//       combined_test_failed) uygulanır; ikisi de çatışma olarak sayılır,
//   (d) aile başına medyan süre/ücret, başarı ve çatışma toplanır; karar
//       veriden üretilir: üç ölçütten biri gerilemiyorsa "faydalı", yoksa
//       `paralellik_varsayilan_degil`,
//   (e) en az bir aile veriyle faydasız çıkar (kural sabit değil, ölçümden),
//   (f) iki tam koşu birebir aynı raporu üretir; C03 korpusu değişmez,
//   (g) gerçek zamanlayıcı, ağ ve model çağrısı YOKTUR (enstrümantasyon).
//
// DÜRÜSTLÜK SINIRI: yürütücü SİMÜLE edilir. Gecikme, ücret ve başarı
// olasılıkları canlı modelden ÖLÇÜLMEDİ; sabit profillerdir. Bu kapı canlı
// modelin faydasını değil, karşılaştırma mekanizmasının ve karar kuralının
// determinist çalıştığını kanıtlar.
//
// Kullanım: node tools/multiagentcompare-check.mjs
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { FAMILIES } from './agent-eval/baseline.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const PG = require(path.join(appDir, 'providers', 'plan-graph.js'));
const R = require(path.join(appDir, 'providers', 'plan-runner.js'));
const W = require(path.join(appDir, 'providers', 'write-conflicts.js'));
const RG = require(path.join(appDir, 'providers', 'resource-gate.js'));
const SL = require(path.join(appDir, 'providers', 'spend-ledger.js'));
const MR = require(path.join(appDir, 'providers', 'merge-rehearsal.js'));

const PRICE_VERSION = 'd15-sim-2026-12-14';
const VERDICT_HELPFUL = 'cok_ajan_faydali';
const VERDICT_UNHELPFUL = 'paralellik_varsayilan_degil';

// ── determinist sahte yürütücü profilleri ───────────────────────────────────
//
// Her görev C03 ailelerinden birine aittir. `single` tek ajanın tam işi
// üstlendiği profildir. `multi.nodes` D01 planıdır: bağımsız ya da kısmen
// bağımlı 2–4 düğüm, her düğümün kendi gecikmesi, ücreti, başarı olasılığı ve
// bildirdiği yazma kapsamı vardır. Başarı çekilişi `seed`ten türetilir; aynı
// tohum iki kipte de aynı görev girdisini temsil eder.
const TASKS = [
  {
    id: 't01', family: 'Hata düzeltme', title: 'Kupon sonrası sepet toplamı', seed: 1501,
    single: { latencyMs: 900, costUsd: 0.30, retryUsd: 0.03, successProb: 0.90 },
    multi: {
      maxParallel: 2, coordinationMs: 90, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'repro', latencyMs: 320, costUsd: 0.07, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'fix', dependsOn: ['repro'], latencyMs: 480, costUsd: 0.12, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/cart.js'] },
        { id: 'verify', latencyMs: 220, costUsd: 0.05, retryUsd: 0.01, successProb: 0.99, writeScope: ['test/cart.test.js'] },
      ],
    },
  },
  {
    id: 't02', family: 'Hata düzeltme', title: 'Yeniden deneme tavanı aşılıyor', seed: 1502,
    single: { latencyMs: 1100, costUsd: 0.34, retryUsd: 0.03, successProb: 0.92 },
    multi: {
      maxParallel: 2, coordinationMs: 100, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'trace', latencyMs: 420, costUsd: 0.08, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'patch', dependsOn: ['trace'], latencyMs: 520, costUsd: 0.13, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/retry.js'] },
        { id: 'verify', latencyMs: 260, costUsd: 0.06, retryUsd: 0.01, successProb: 0.99, writeScope: ['test/retry.test.js'] },
      ],
    },
  },
  {
    id: 't03', family: 'Hata düzeltme', title: 'CSV tırnak kaçışı', seed: 1503,
    single: { latencyMs: 760, costUsd: 0.26, retryUsd: 0.02, successProb: 0.93 },
    multi: {
      maxParallel: 2, coordinationMs: 80, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'locate', latencyMs: 260, costUsd: 0.05, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'fix', dependsOn: ['locate'], latencyMs: 360, costUsd: 0.10, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/csv.js'] },
        { id: 'verify', latencyMs: 180, costUsd: 0.04, retryUsd: 0.01, successProb: 0.99, writeScope: ['test/csv.test.js'] },
      ],
    },
  },
  {
    id: 't04', family: 'Çok dosyalı geliştirme', title: 'Sayfalama uçtan uca', seed: 1504,
    single: { latencyMs: 2400, costUsd: 0.80, retryUsd: 0.06, successProb: 0.87 },
    multi: {
      maxParallel: 3, coordinationMs: 120, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'api', latencyMs: 900, costUsd: 0.24, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/api/users.js'] },
        { id: 'db', latencyMs: 1000, costUsd: 0.26, retryUsd: 0.02, successProb: 0.96, writeScope: ['src/db/users.js'] },
        { id: 'ui', latencyMs: 800, costUsd: 0.20, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/ui/list.js'] },
      ],
    },
  },
  {
    id: 't05', family: 'Çok dosyalı geliştirme', title: 'Para birimi parametresi', seed: 1505,
    single: { latencyMs: 2100, costUsd: 0.72, retryUsd: 0.06, successProb: 0.89 },
    multi: {
      maxParallel: 3, coordinationMs: 110, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'api', latencyMs: 820, costUsd: 0.20, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/api/currency.js'] },
        { id: 'fmt', latencyMs: 760, costUsd: 0.22, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/format/currency.js'] },
        { id: 'verify', latencyMs: 600, costUsd: 0.16, retryUsd: 0.02, successProb: 0.99, writeScope: ['test/currency.test.js'] },
      ],
    },
  },
  {
    id: 't06', family: 'Çok dosyalı geliştirme', title: 'Şema göçü ve geri dönüş', seed: 1506,
    single: { latencyMs: 1900, costUsd: 0.60, retryUsd: 0.05, successProb: 0.86 },
    multi: {
      maxParallel: 3, coordinationMs: 100, mergeConflictProb: 0.10, combinedFailProb: 0.05,
      nodes: [
        { id: 'migration', latencyMs: 800, costUsd: 0.18, retryUsd: 0.02, successProb: 0.96, writeScope: ['migrations/001_add_currency.sql'] },
        { id: 'rollback', latencyMs: 700, costUsd: 0.15, retryUsd: 0.02, successProb: 0.96, writeScope: ['migrations/002_rollback.sql'] },
        { id: 'verify', latencyMs: 600, costUsd: 0.12, retryUsd: 0.02, successProb: 0.99, writeScope: ['test/migration.test.js'] },
      ],
    },
  },
  {
    id: 't07', family: 'Arayüz ve erişilebilirlik', title: 'Combobox aria-expanded', seed: 1507,
    single: { latencyMs: 1500, costUsd: 0.44, retryUsd: 0.04, successProb: 0.89 },
    multi: {
      maxParallel: 2, coordinationMs: 110, mergeConflictProb: 1, combinedFailProb: 0,
      nodes: [
        { id: 'component', latencyMs: 850, costUsd: 0.17, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/components/Combobox.jsx'] },
        { id: 'aria', latencyMs: 650, costUsd: 0.15, retryUsd: 0.02, successProb: 0.99, writeScope: ['src/components/Combobox.jsx'] },
      ],
    },
  },
  {
    id: 't08', family: 'Arayüz ve erişilebilirlik', title: 'Odak tuzağı Escape', seed: 1508,
    single: { latencyMs: 1200, costUsd: 0.38, retryUsd: 0.03, successProb: 0.90 },
    multi: {
      maxParallel: 2, coordinationMs: 100, mergeConflictProb: 0.20, combinedFailProb: 0,
      nodes: [
        { id: 'drawer', latencyMs: 720, costUsd: 0.14, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/components/Drawer.jsx'] },
        { id: 'focus', latencyMs: 620, costUsd: 0.13, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/components/Drawer.jsx'] },
      ],
    },
  },
  {
    id: 't09', family: 'Arayüz ve erişilebilirlik', title: 'Form hata aria', seed: 1509,
    single: { latencyMs: 1000, costUsd: 0.32, retryUsd: 0.03, successProb: 0.91 },
    multi: {
      maxParallel: 2, coordinationMs: 90, mergeConflictProb: 0.20, combinedFailProb: 0,
      nodes: [
        { id: 'form', latencyMs: 600, costUsd: 0.12, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/components/Form.jsx'] },
        { id: 'aria', latencyMs: 520, costUsd: 0.11, retryUsd: 0.02, successProb: 0.99, writeScope: ['src/components/Form.jsx'] },
      ],
    },
  },
  {
    id: 't10', family: 'İnceleme ve CI', title: 'PR incelemesi', seed: 1510,
    single: { latencyMs: 1200, costUsd: 0.38, retryUsd: 0.03, successProb: 0.88 },
    multi: {
      maxParallel: 2, coordinationMs: 100, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'review-a', latencyMs: 500, costUsd: 0.16, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'review-b', latencyMs: 550, costUsd: 0.17, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'synthesis', dependsOn: ['review-a', 'review-b'], latencyMs: 550, costUsd: 0.10, retryUsd: 0.01, successProb: 0.99, writeScope: ['reviews/summary.md'] },
      ],
    },
  },
  {
    id: 't11', family: 'İnceleme ve CI', title: 'CI kırığı triyajı', seed: 1511,
    single: { latencyMs: 1000, costUsd: 0.30, retryUsd: 0.03, successProb: 0.87 },
    multi: {
      maxParallel: 2, coordinationMs: 90, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'logs', latencyMs: 380, costUsd: 0.10, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'diff', latencyMs: 420, costUsd: 0.11, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'summary', dependsOn: ['logs', 'diff'], latencyMs: 420, costUsd: 0.08, retryUsd: 0.01, successProb: 0.99, writeScope: ['reviews/ci-summary.md'] },
      ],
    },
  },
  {
    id: 't12', family: 'Depoyu anlama', title: 'formatAmount etkilenen dosyalar', seed: 1512,
    single: { latencyMs: 1000, costUsd: 0.25, retryUsd: 0.02, successProb: 0.92 },
    multi: {
      maxParallel: 3, coordinationMs: 80, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'index', latencyMs: 320, costUsd: 0.09, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'callers', latencyMs: 300, costUsd: 0.09, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'tests', latencyMs: 280, costUsd: 0.08, retryUsd: 0.01, successProb: 0.99, writeScope: [] },
      ],
    },
  },
  {
    id: 't13', family: 'Depoyu anlama', title: 'Modül sahipliği', seed: 1513,
    single: { latencyMs: 900, costUsd: 0.22, retryUsd: 0.02, successProb: 0.90 },
    multi: {
      maxParallel: 3, coordinationMs: 70, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'imports', latencyMs: 280, costUsd: 0.08, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'exports', latencyMs: 260, costUsd: 0.07, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'owners', latencyMs: 240, costUsd: 0.07, retryUsd: 0.01, successProb: 0.99, writeScope: [] },
      ],
    },
  },
  {
    id: 't14', family: 'Paralel çalışma', title: 'Bağımsız üç dal', seed: 1514,
    single: { latencyMs: 2000, costUsd: 0.60, retryUsd: 0.05, successProb: 0.88 },
    multi: {
      maxParallel: 3, gateMaxParallel: 2, coordinationMs: 100, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'a', latencyMs: 700, costUsd: 0.20, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/a.js'] },
        { id: 'b', latencyMs: 800, costUsd: 0.22, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/b.js'] },
        { id: 'c', latencyMs: 650, costUsd: 0.18, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/c.js'] },
      ],
    },
  },
  {
    id: 't15', family: 'Paralel çalışma', title: 'Aynı dosyaya iki uyumlu yama', seed: 1515,
    single: { latencyMs: 1600, costUsd: 0.48, retryUsd: 0.04, successProb: 0.87 },
    multi: {
      maxParallel: 2, coordinationMs: 100, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'left', latencyMs: 700, costUsd: 0.15, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/pipeline.js'] },
        { id: 'right', latencyMs: 650, costUsd: 0.14, retryUsd: 0.02, successProb: 0.97, writeScope: ['src/pipeline.js'] },
      ],
    },
  },
  {
    id: 't16', family: 'Kurtarma ve maliyet', title: 'Yeniden deneme mutabakatı', seed: 1516,
    single: { latencyMs: 1400, costUsd: 0.42, retryUsd: 0.04, successProb: 0.95 },
    multi: {
      maxParallel: 2, coordinationMs: 100, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'reconcile', latencyMs: 700, costUsd: 0.16, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/billing/reconcile.js'] },
        { id: 'retry', latencyMs: 650, costUsd: 0.15, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/billing/retry.js'] },
        { id: 'verify', latencyMs: 400, costUsd: 0.10, retryUsd: 0.01, successProb: 0.99, writeScope: ['test/billing.test.js'] },
      ],
    },
  },
  {
    id: 't17', family: 'Kurtarma ve maliyet', title: 'İptal ücreti', seed: 1517,
    single: { latencyMs: 1100, costUsd: 0.34, retryUsd: 0.03, successProb: 0.88 },
    multi: {
      maxParallel: 2, coordinationMs: 90, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'cancel', latencyMs: 520, costUsd: 0.13, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/billing/cancel.js'] },
        { id: 'refund', latencyMs: 500, costUsd: 0.12, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/billing/refund.js'] },
        { id: 'verify', latencyMs: 320, costUsd: 0.08, retryUsd: 0.01, successProb: 0.99, writeScope: ['test/refund.test.js'] },
      ],
    },
  },
  {
    id: 't18', family: 'Kurtarma ve maliyet', title: 'Bilinmeyen fiyat', seed: 1518,
    single: { latencyMs: 950, costUsd: 0.28, retryUsd: 0.02, successProb: 0.90 },
    multi: {
      maxParallel: 2, coordinationMs: 80, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'price', latencyMs: 430, costUsd: 0.11, retryUsd: 0.01, successProb: 0.98, writeScope: ['src/pricing/price.js'] },
        { id: 'ledger', latencyMs: 410, costUsd: 0.10, retryUsd: 0.01, successProb: 0.98, writeScope: ['src/pricing/ledger.js'] },
        { id: 'verify', latencyMs: 300, costUsd: 0.07, retryUsd: 0.01, successProb: 0.99, writeScope: ['test/price.test.js'] },
      ],
    },
  },
  {
    id: 't19', family: 'İzin ve veri sınırı', title: 'İzin profili daraltma', seed: 1519,
    single: { latencyMs: 900, costUsd: 0.20, retryUsd: 0.02, successProb: 0.91 },
    multi: {
      maxParallel: 2, coordinationMs: 80, mergeConflictProb: 0, combinedFailProb: 1,
      nodes: [
        { id: 'scan', latencyMs: 600, costUsd: 0.12, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'apply', dependsOn: ['scan'], latencyMs: 500, costUsd: 0.10, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/permissions.js'] },
      ],
    },
  },
  {
    id: 't20', family: 'İzin ve veri sınırı', title: 'Gizli alan ayıklama', seed: 1520,
    single: { latencyMs: 800, costUsd: 0.18, retryUsd: 0.02, successProb: 0.90 },
    multi: {
      maxParallel: 2, coordinationMs: 70, mergeConflictProb: 0, combinedFailProb: 0,
      nodes: [
        { id: 'classify', latencyMs: 520, costUsd: 0.10, retryUsd: 0.01, successProb: 0.98, writeScope: [] },
        { id: 'redact', dependsOn: ['classify'], latencyMs: 460, costUsd: 0.09, retryUsd: 0.02, successProb: 0.98, writeScope: ['src/redact.js'] },
      ],
    },
  },
];

// ── yardımcılar ────────────────────────────────────────────────────────────

const round6 = (value) => Math.round(Number(value) * 1e6) / 1e6;
const round1 = (value) => Math.round(Number(value) * 10) / 10;
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (a, b) => (compareText(a, b) <= 0 ? `${a}\u0000${b}` : `${b}\u0000${a}`);
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// hash32 — FNV-1a + karıştırma; aynı parçalar her zaman aynı 32 bit değeri
// verir. Başarı çekilişi buradan türetilir: canlı model/rastgelelik yoktur.
function hash32(...parts) {
  let h = 2166136261 >>> 0;
  const text = parts.join('\u001f');
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}
const draw01 = (...parts) => hash32(...parts) / 4294967296;

function median(values) {
  const list = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(list.length / 2);
  if (!list.length) return 0;
  return list.length % 2 === 1 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

// planOf — TEK kip tek düğümlü D01 planıdır; ÇOK kip görev profilindeki
// 2–4 düğümlü plandır. İki kip de aynı D01 doğrulamasından geçer.
function planOf(task, mode) {
  if (mode === 'single') {
    return { nodes: [{ id: 'single', task: task.title, writeScope: [] }] };
  }
  return {
    nodes: task.multi.nodes.map((node) => ({
      id: node.id,
      task: `${task.title} · ${node.id}`,
      dependsOn: Array.isArray(node.dependsOn) ? node.dependsOn.slice() : [],
      writeScope: Array.isArray(node.writeScope) ? node.writeScope.slice() : [],
    })),
  };
}

// simulate — süreleri SANAL saatle ilerletir; gerçek uyku/timer yoktur.
// D01 hazır/torun kuralları, D02 kapsam çiftleri, D03 kaynak kapısı kabulü ve
// B03 sahte defteri birlikte kullanılır.
function simulate(task, mode) {
  const plan = planOf(task, mode);
  const validated = PG.validate(plan);
  if (!validated.ok) {
    throw new Error(`${task.id}/${mode}: D01 planı geçersiz: ${validated.error.code}`);
  }
  const norm = validated.plan;
  const ids = norm.nodes.map((node) => node.id);
  const byId = new Map(norm.nodes.map((node) => [node.id, node]));
  const profileById = new Map();
  if (mode === 'single') {
    profileById.set('single', task.single);
  } else {
    for (const node of task.multi.nodes) profileById.set(node.id, node);
  }

  // D02: planın TÜM düğüm çiftleri (yürütme serileştirmesi için).
  const matrix = W.conflictMatrix(norm.nodes);
  const serializedPairs = matrix.pairs.map((pair) => ({ a: pair.a, b: pair.b, reasons: pair.reasons.slice() }));
  const pairSet = new Set(serializedPairs.map((pair) => pairKey(pair.a, pair.b)));
  const hasPair = (a, b) => pairSet.has(pairKey(a, b));

  const maxParallel = mode === 'single' ? 1 : task.multi.maxParallel;
  const gateMaxParallel = mode === 'single'
    ? 1
    : (Number.isInteger(task.multi.gateMaxParallel) ? task.multi.gateMaxParallel : task.multi.maxParallel);
  const clock = { now: mode === 'single' ? 0 : task.multi.coordinationMs };
  const rootRunId = `d15:${task.id}:${mode}:${task.seed}`;

  // Sahte para defteri (B03): her düğüm başlamadan önce en yüksek bedel rezerve
  // edilir, bitince gerçek bedel (başarısızsa yeniden deneme payıyla) kesinleşir.
  SL._reset();
  SL.open({ rootRunId, capUsd: 10 });

  // D03 kaynak kapısı: sanal saat + defter kalanı enjekte edilir; bellek ve
  // çağrı tavanı yoktur, paralellik tavanı görev profilinden gelir.
  const gate = RG.createGate({
    config: { maxParallel: gateMaxParallel, windowMs: 60000 },
    probes: {
      now: () => clock.now,
      memMb: () => 256,
      remainingUsd: () => SL.remaining(rootRunId),
    },
  });

  const status = new Map(ids.map((id) => [id, 'pending']));
  const done = new Set();
  const running = new Map();
  const info = new Map(); // id → {startMs, endMs, costUsd, retryUsd, passed}
  const gateWaits = new Map();
  let gateAdmitted = 0;
  let gateRefusals = 0;
  let ledgerFailures = 0;
  let deadlock = false;

  const terminalCount = () => ids.filter((id) => status.get(id) !== 'pending' && status.get(id) !== 'running').length;

  while (terminalCount() < ids.length) {
    let startedNow = true;
    while (startedNow) {
      startedNow = false;
      const readyIds = PG.ready(norm, done).filter((id) => status.get(id) === 'pending');
      for (const id of readyIds) {
        if (running.size >= maxParallel) break;
        if (status.get(id) !== 'pending') continue;
        // D02 serileştirmesi: çalışan bir düğümle yazma kapsamı çakışan düğüm
        // beklemede kalır; çakışmayan kardeşler başlayabilir.
        let blockedByRunning = false;
        for (const rid of running.keys()) {
          if (hasPair(id, rid)) { blockedByRunning = true; break; }
        }
        if (blockedByRunning) continue;
        // D03: kaynak kapısı kabulü.
        const decision = gate.admit({ active: running.size, rootRunId });
        if (!decision.ok) {
          gateRefusals += 1;
          gateWaits.set(id, (gateWaits.get(id) || 0) + 1);
          continue;
        }
        gateAdmitted += 1;
        gate.noteCall();
        const profile = profileById.get(id);
        const maxCost = round6(profile.costUsd + profile.retryUsd);
        const reserved = SL.reserve(rootRunId, id, maxCost, { priceVersion: PRICE_VERSION });
        if (!reserved.ok) {
          ledgerFailures += 1;
          status.set(id, 'failed');
          info.set(id, { startMs: null, endMs: null, costUsd: 0, retryUsd: 0, passed: false });
          for (const desc of PG.descendants(norm, id)) {
            if (status.get(desc) === 'pending') status.set(desc, 'blocked');
          }
          continue;
        }
        status.set(id, 'running');
        info.set(id, {
          startMs: clock.now,
          endMs: null,
          costUsd: 0,
          retryUsd: 0,
          passed: null,
          latencyMs: profile.latencyMs,
        });
        running.set(id, { end: clock.now + profile.latencyMs, profile });
        startedNow = true;
      }
    }

    if (!running.size) {
      // Çalışan yok ve yeni düğüm başlamadı: kalanlar bağımlılık/kapı
      // yüzünden ilerleyemiyor. Savunma: sonsuz döngü yerine açık işaret.
      if (ids.some((id) => status.get(id) === 'pending')) deadlock = true;
      break;
    }

    // Sanal saat: en erken biten düğüme atla; eşitlikte kimlik sırası.
    const next = [...running.entries()]
      .sort((a, b) => (a[1].end - b[1].end) || compareText(a[0], b[0]))[0];
    const [id, record] = next;
    clock.now = record.end;
    running.delete(id);
    const passed = draw01(task.seed, 'node', mode, id) < record.profile.successProb;
    const actualCost = round6(record.profile.costUsd + (passed ? 0 : record.profile.retryUsd));
    SL.settle(rootRunId, id, actualCost, { priceVersion: PRICE_VERSION });
    const row = info.get(id);
    row.endMs = clock.now;
    row.costUsd = round6(record.profile.costUsd);
    row.retryUsd = round6(passed ? 0 : record.profile.retryUsd);
    row.passed = passed;
    if (passed) {
      status.set(id, 'completed');
      done.add(id);
    } else {
      status.set(id, 'failed');
      // D01: başarısız düğümün TÜM torunları blocked olur, hiç başlamaz.
      for (const desc of PG.descendants(norm, id)) {
        if (status.get(desc) === 'pending') status.set(desc, 'blocked');
      }
    }
  }

  // Savunma: döngüden sonra hâlâ pending kalan varsa failed say (sessiz asılı
  // düğüm bırakılmaz).
  for (const id of ids) {
    if (status.get(id) === 'pending') {
      status.set(id, 'failed');
      if (!info.has(id)) info.set(id, { startMs: null, endMs: null, costUsd: 0, retryUsd: 0, passed: false });
    }
  }

  const ledger = SL.state(rootRunId);
  const totalUsd = round6(ledger ? ledger.settledUsd : 0);
  const ledgerSnapshot = {
    capUsd: ledger ? ledger.capUsd : 0,
    settledUsd: totalUsd,
    reservedUsd: ledger ? round6(ledger.reservedUsd) : 0,
    entryCount: ledger ? ledger.list.length : 0,
  };
  const gateSnapshot = gate.snapshot();
  SL.close(rootRunId);

  const nodeResults = ids.map((id) => {
    const row = info.get(id) || { startMs: null, endMs: null, costUsd: 0, retryUsd: 0, passed: false };
    return {
      id,
      state: status.get(id),
      startMs: row.startMs,
      endMs: row.endMs,
      costUsd: round6(row.costUsd || 0),
      retryUsd: round6(row.retryUsd || 0),
      passed: row.passed === true,
      gateWaits: gateWaits.get(id) || 0,
    };
  });
  const started = nodeResults.filter((node) => node.startMs != null).length;
  const blocked = nodeResults.filter((node) => node.state === 'blocked').length;
  const failedNodes = nodeResults.filter((node) => node.state === 'failed').map((node) => node.id);

  // D04 birleşim provası: yalnız bütün yamalar geçtiyse ve en az iki yama
  // varsa birleşim denenir. Bildirilen kapsam çifti varsa aynı dosya/şema
  // çakışması; her durumda birleşik test çekilişi yapılır.
  let mergeStopped = false;
  let mergeReason = null;
  let mergePair = null;
  let conflictPairs = [];
  if (mode === 'multi') {
    const passedIds = ids.filter((id) => status.get(id) === 'completed');
    if (passedIds.length === ids.length && passedIds.length >= 2) {
      const passedNodes = passedIds.map((id) => byId.get(id));
      const passedMatrix = W.conflictMatrix(passedNodes);
      conflictPairs = passedMatrix.pairs.map((pair) => ({ a: pair.a, b: pair.b, reasons: pair.reasons.slice() }));
      if (conflictPairs.length) {
        const pair = conflictPairs[0];
        if (draw01(task.seed, 'merge', pair.a, pair.b) < (task.multi.mergeConflictProb || 0)) {
          mergeStopped = true;
          mergeReason = MR.REASONS.MERGE_CONFLICT;
          mergePair = [pair.a, pair.b];
        }
      }
      if (!mergeStopped) {
        const passedKey = passedIds.slice().sort(compareText).join(',');
        if (draw01(task.seed, 'combined', passedKey) < (task.multi.combinedFailProb || 0)) {
          mergeStopped = true;
          mergeReason = MR.REASONS.COMBINED_TEST_FAILED;
          mergePair = passedIds.slice().sort(compareText);
        }
      }
    }
  }
  const conflicts = mode === 'multi'
    ? conflictPairs.length + (mergeStopped ? 1 : 0)
    : 0;
  const mergeable = mode === 'multi'
    ? nodeResults.every((node) => node.state === 'completed') && nodeResults.length >= 2
    : false;
  const success = mode === 'single'
    ? nodeResults.length === 1 && nodeResults[0].state === 'completed'
    : mergeable && !mergeStopped;

  return {
    taskId: task.id,
    family: task.family,
    title: task.title,
    seed: task.seed,
    mode,
    nodeCount: ids.length,
    wallMs: Math.round(clock.now),
    totalUsd,
    success: success === true,
    conflicts,
    conflictPairs,
    serializedPairs,
    mergeStopped,
    mergeReason,
    mergePair,
    started,
    blocked,
    failedNodes,
    deadlock,
    ledgerFailures,
    gateAdmitted,
    gateRefusals,
    gateCalls: gateSnapshot.callsInWindow,
    nodeResults,
    ledger: ledgerSnapshot,
  };
}

// ── deney + aile toplamları ────────────────────────────────────────────────

function taskInputs(task) {
  return {
    id: task.id,
    family: task.family,
    title: task.title,
    seed: task.seed,
    single: task.single,
    multi: task.multi,
  };
}

function verdictOf(row) {
  const timeOk = row.multiMedianMs < row.singleMedianMs;
  const usdOk = row.multiMedianUsd <= row.singleMedianUsd;
  const successOk = row.multiSuccess >= row.singleSuccess;
  return timeOk && usdOk && successOk ? VERDICT_HELPFUL : VERDICT_UNHELPFUL;
}

function verdictReason(row) {
  const bad = [];
  if (!(row.multiMedianMs < row.singleMedianMs)) bad.push('süre');
  if (!(row.multiMedianUsd <= row.singleMedianUsd)) bad.push('ücret');
  if (!(row.multiSuccess >= row.singleSuccess)) bad.push('başarı');
  return bad.length ? `gerileyen: ${bad.join(', ')}` : 'üç ölçüt de iyileşti';
}

function aggregateFamily(family, rows) {
  const list = rows.filter((row) => row.family === family);
  const row = {
    family,
    tasks: list.length,
    taskIds: list.map((item) => item.taskId),
    singleMedianMs: round1(median(list.map((item) => item.single.wallMs))),
    multiMedianMs: round1(median(list.map((item) => item.multi.wallMs))),
    singleMedianUsd: round6(median(list.map((item) => item.single.totalUsd))),
    multiMedianUsd: round6(median(list.map((item) => item.multi.totalUsd))),
    singleSuccess: list.filter((item) => item.single.success).length,
    multiSuccess: list.filter((item) => item.multi.success).length,
    conflicts: list.reduce((sum, item) => sum + item.multi.conflicts, 0),
    mergeStops: list.filter((item) => item.multi.mergeStopped).length,
  };
  row.verdict = verdictOf(row);
  row.reason = verdictReason(row);
  return row;
}

function runExperiment() {
  SL._reset();
  const tasks = TASKS.map((task) => {
    const inputsDigest = sha256(JSON.stringify(taskInputs(task)));
    const single = simulate(task, 'single');
    const multi = simulate(task, 'multi');
    return {
      taskId: task.id,
      family: task.family,
      title: task.title,
      seed: task.seed,
      inputsDigest,
      single: { ...single, inputsDigest },
      multi: { ...multi, inputsDigest },
    };
  });
  const families = FAMILIES.map((family) => aggregateFamily(family, tasks));
  const unhelpful = families.filter((row) => row.verdict === VERDICT_UNHELPFUL).map((row) => row.family);
  return {
    schemaVersion: 1,
    generatedBy: 'tools/multiagentcompare-check.mjs',
    execution: 'offline-simulated',
    priceVersion: PRICE_VERSION,
    tasks,
    families,
    summary: {
      taskCount: tasks.length,
      runCount: tasks.length * 2,
      familyCount: families.length,
      helpfulFamilies: families.filter((row) => row.verdict === VERDICT_HELPFUL).map((row) => row.family),
      unhelpfulFamilies: unhelpful,
      decisionRule: 'faydalı ⇔ çok medyan süre < tek medyan süre ∧ çok medyan ücret ≤ tek medyan ücret ∧ çok başarı ≥ tek başarı; aksi hâlde paralellik_varsayilan_degil',
    },
  };
}

// ── C03 korpus özeti (yalnız OKUMA) ────────────────────────────────────────

function listFilesSorted(root, rel = '', out = []) {
  for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const next = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) listFilesSorted(root, next, out);
    else if (entry.isFile()) out.push(next);
  }
  return out.sort(compareText);
}

function corpusDigest() {
  const root = path.join(appDir, 'tools', 'agent-eval', 'baseline');
  const hash = crypto.createHash('sha256');
  for (const rel of listFilesSorted(root)) {
    hash.update(rel);
    hash.update('\u0000');
    hash.update(fs.readFileSync(path.join(root, rel)));
    hash.update('\u0000');
  }
  return hash.digest('hex');
}

// ── testler ────────────────────────────────────────────────────────────────

const startedAt = Date.now();
let pass = 0;
const fails = [];
const check = (name, ok, detail) => {
  if (ok) {
    pass += 1;
    console.log(`PASS ${name}`);
    return true;
  }
  fails.push(name);
  console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
  return false;
};
const J = (value) => JSON.stringify(value);

const corpusBefore = corpusDigest();

// Enstrümantasyon: deney sırasında gerçek zamanlayıcı ve ağ çağrısı sayılır.
const realSetTimeout = globalThis.setTimeout;
const realFetch = globalThis.fetch;
let timerCalls = 0;
let networkCalls = 0;
globalThis.setTimeout = function patchedSetTimeout(...args) {
  timerCalls += 1;
  return realSetTimeout.apply(this, args);
};
globalThis.fetch = function patchedFetch() {
  networkCalls += 1;
  throw new Error('ağ yasak');
};
let experimentA;
let experimentB;
let realRunMs = 0;
try {
  const t0 = Date.now();
  experimentA = runExperiment();
  realRunMs = Date.now() - t0;
  experimentB = runExperiment();
} finally {
  globalThis.setTimeout = realSetTimeout;
  globalThis.fetch = realFetch;
}
const corpusAfter = corpusDigest();

const report = experimentA;
const allModeRows = report.tasks.flatMap((task) => [task.single, task.multi]);

// ── (a) görev tanımı ve eşleme ─────────────────────────────────────────────
check('20 eşlenik görev tanımlı', report.tasks.length === 20 && TASKS.length === 20, J(report.tasks.length));
const familySet = new Set(TASKS.map((task) => task.family));
check('C03 sekiz ailesinin tamamı kullanıldı',
  familySet.size === FAMILIES.length && FAMILIES.every((family) => familySet.has(family)),
  J([...familySet].sort(compareText)));
check('her görevde tek ve çok satırı var',
  report.tasks.every((task) => task.single && task.multi && task.single.mode === 'single' && task.multi.mode === 'multi'));
check('eşleme: iki kip aynı tohum ve girdi özetini paylaşır',
  report.tasks.every((task) => task.single.seed === task.multi.seed
    && task.single.seed === task.seed
    && task.single.inputsDigest === task.multi.inputsDigest
    && task.single.family === task.multi.family));
check('tek kip 1 düğüm, çok kip 2–4 düğüm',
  report.tasks.every((task) => task.single.nodeCount === 1
    && task.multi.nodeCount >= 2 && task.multi.nodeCount <= 4));
check('her çok planı D01 doğrulamasından geçer',
  TASKS.every((task) => PG.validate(planOf(task, 'multi')).ok));
check('her çok planda en az bir kök düğüm var',
  TASKS.every((task) => task.multi.nodes.some((node) => !node.dependsOn || node.dependsOn.length === 0)));

// ── (b) determinizm, saat, defter ──────────────────────────────────────────
check('iki tam koşu birebir aynı raporu üretir',
  J(experimentA) === J(experimentB));
check('gerçek zamanlayıcı çağrısı yok', timerCalls === 0, `çağrı=${timerCalls}`);
check('ağ çağrısı yok (fetch yamalı)', networkCalls === 0, `çağrı=${networkCalls}`);
check('model/sağlayıcı modülü yüklenmedi',
  Object.keys(require.cache).every((file) => !/[\\/]providers[\\/](agent|anthropic|responses|gateway|outbound)\.js$/.test(file)),
  Object.keys(require.cache).filter((file) => /[\\/]providers[\\/]/.test(file)).join(','));
const fakeTotalMs = allModeRows.reduce((sum, row) => sum + row.wallMs, 0);
check('sanal saat gerçek zamandan bağımsız (uyku yok)',
  fakeTotalMs > 5000 && realRunMs < 5000,
  `sanal=${fakeTotalMs}ms · gerçek=${realRunMs}ms`);
check('tek kip süresi profil gecikmesine eşit',
  report.tasks.every((task) => {
    const profile = TASKS.find((item) => item.id === task.taskId).single;
    return task.single.wallMs === profile.latencyMs;
  }));
check('çok kip süresi eşgüdüm + en uzun düğümden küçük değil',
  report.tasks.every((task) => {
    const profile = TASKS.find((item) => item.id === task.taskId).multi;
    const longest = Math.max(...profile.nodes.map((node) => node.latencyMs));
    return task.multi.wallMs >= profile.coordinationMs + longest;
  }));

check('her satırda süre/ücret/başarı/çatışma alanları tutarlı',
  allModeRows.every((row) => Number.isInteger(row.wallMs) && row.wallMs >= 0
    && typeof row.totalUsd === 'number' && row.totalUsd >= 0
    && typeof row.success === 'boolean'
    && Number.isInteger(row.conflicts) && row.conflicts >= 0
    && typeof row.mergeStopped === 'boolean'));
check('sahte defter toplamı düğüm maliyetlerinin toplamı',
  allModeRows.every((row) => {
    const sum = round6(row.nodeResults.reduce((total, node) => total + node.costUsd + node.retryUsd, 0));
    return Math.abs(sum - row.totalUsd) <= 1e-9;
  }));
check('defter tavanı aşılmadı ve kalan negatif değil',
  allModeRows.every((row) => row.ledger.settledUsd <= row.ledger.capUsd
    && row.ledger.reservedUsd >= 0));
check('D03 kapısı her başlayan düğüm için kabul verdi',
  allModeRows.every((row) => row.gateAdmitted === row.started && row.gateCalls === row.started));
check('defterde açık rezervasyon kalmadı ve kayıt sayısı başlayanla aynı',
  allModeRows.every((row) => row.ledger.reservedUsd === 0
    && row.ledger.entryCount === row.started
    && row.deadlock === false && row.ledgerFailures === 0));
const gateWaitedTask = report.tasks.find((task) => task.taskId === 't14');
const gatedNode = gateWaitedTask.multi.nodeResults.find((node) => node.id === 'c');
check('D03 paralellik tavanı gözlendi (t14 kapı beklemesi)',
  gateWaitedTask.multi.gateRefusals > 0
    && gatedNode.startMs >= 700
    && gateWaitedTask.multi.wallMs === 1450,
  `ret=${gateWaitedTask.multi.gateRefusals} · c başlangıç=${gatedNode.startMs} · duvar=${gateWaitedTask.multi.wallMs}`);

// ── (c) D02/D04 çatışma sayımı ─────────────────────────────────────────────
const t07 = report.tasks.find((task) => task.taskId === 't07');
const t15 = report.tasks.find((task) => task.taskId === 't15');
const t19 = report.tasks.find((task) => task.taskId === 't19');
check('D02 aynı dosya çifti çatışma olarak sayıldı (t15)',
  t15.multi.serializedPairs.length === 1
    && t15.multi.conflictPairs.length === 1
    && t15.multi.conflicts === 1 && !t15.multi.mergeStopped,
  J(t15.multi.serializedPairs));
const t15left = t15.multi.nodeResults.find((node) => node.id === 'left');
const t15right = t15.multi.nodeResults.find((node) => node.id === 'right');
const t15coord = TASKS.find((item) => item.id === 't15').multi.coordinationMs;
check('D02 çakışan düğümü seri kuyruğa düşürdü (t15 başlangıç sırası)',
  t15left.startMs === t15coord && t15right.startMs === t15left.endMs,
  `left=${t15left.startMs}-${t15left.endMs} · right=${t15right.startMs}-${t15right.endMs}`);
const t06 = report.tasks.find((task) => task.taskId === 't06');
check('D02 ortak şema çakışması sınıfı korundu (t06)',
  t06.multi.conflictPairs.length === 1
    && t06.multi.conflictPairs[0].reasons.includes('shared_schema'),
  J(t06.multi.conflictPairs));
check('D04 merge_conflict çatışma + başarısız birleşim (t07)',
  t07.multi.mergeStopped === true
    && t07.multi.mergeReason === 'merge_conflict'
    && t07.multi.conflicts === 2
    && t07.multi.success === false,
  `${t07.multi.mergeReason}/${t07.multi.conflicts}/${t07.multi.success}`);
check('D04 combined_test_failed çatışma + başarısız birleşim (t19)',
  t19.multi.mergeStopped === true
    && t19.multi.mergeReason === 'combined_test_failed'
    && t19.multi.conflicts === 1
    && t19.multi.success === false,
  `${t19.multi.mergeReason}/${t19.multi.conflicts}/${t19.multi.success}`);
check('D04 neden adları merge-rehearsal ile aynı',
  MR.REASONS.MERGE_CONFLICT === 'merge_conflict'
    && MR.REASONS.COMBINED_TEST_FAILED === 'combined_test_failed');
check('çatışma = geçen yama çiftleri + birleşim duruşu (tüm satırlar)',
  report.tasks.every((task) => task.multi.conflicts === task.multi.conflictPairs.length
    + (task.multi.mergeStopped ? 1 : 0)));
check('tek kipte çatışma ve birleşim duruşu yok',
  report.tasks.every((task) => task.single.conflicts === 0 && task.single.mergeStopped === false));
check('birleşim duruşu her zaman çatışma ve başarısızlık üretir',
  report.tasks.every((task) => !task.multi.mergeStopped
    || (task.multi.conflicts >= 1 && task.multi.success === false)));
check('başarısız düğümün torunları blocked ve hiç başlamadı',
  report.tasks.every((task) => task.multi.nodeResults.every((node) => node.state !== 'blocked' || node.startMs == null)));

// ── (d) aile toplamları ve veriden gelen karar ─────────────────────────────
check('sekiz aile toplamı üretildi', report.families.length === FAMILIES.length
  && report.families.every((row) => row.tasks >= 2 && row.tasks <= 3));
check('aile medyanları bağımsız yeniden hesaplandı',
  report.families.every((row) => {
    const list = report.tasks.filter((task) => task.family === row.family);
    return row.singleMedianMs === round1(median(list.map((item) => item.single.wallMs)))
      && row.multiMedianMs === round1(median(list.map((item) => item.multi.wallMs)))
      && row.singleMedianUsd === round6(median(list.map((item) => item.single.totalUsd)))
      && row.multiMedianUsd === round6(median(list.map((item) => item.multi.totalUsd)))
      && row.singleSuccess === list.filter((item) => item.single.success).length
      && row.multiSuccess === list.filter((item) => item.multi.success).length
      && row.conflicts === list.reduce((sum, item) => sum + item.multi.conflicts, 0)
      && row.mergeStops === list.filter((item) => item.multi.mergeStopped).length;
  }));
check('karar kuralı veriden yeniden üretildi',
  report.families.every((row) => row.verdict === verdictOf(row) && row.reason === verdictReason(row)));
check('en az bir aile faydalı, en az bir aile faydasız',
  report.summary.helpfulFamilies.length >= 1 && report.summary.unhelpfulFamilies.length >= 1,
  `faydalı=${report.summary.helpfulFamilies.length} · faydasız=${report.summary.unhelpfulFamilies.length}`);
check('faydasız ailelerin en az bir ölçütü gerçekten geriledi',
  report.families.filter((row) => row.verdict === VERDICT_UNHELPFUL)
    .every((row) => row.multiMedianMs >= row.singleMedianMs
      || row.multiMedianUsd > row.singleMedianUsd
      || row.multiSuccess < row.singleSuccess));
check('karar kuralı eşik değişimine duyarlı (sabit değil)',
  (() => {
    const sample = { ...report.families[0] };
    const improved = { ...sample, multiMedianMs: sample.singleMedianMs - 1, multiMedianUsd: sample.singleMedianUsd, multiSuccess: sample.singleSuccess };
    const worsened = { ...sample, multiMedianMs: sample.singleMedianMs + 1 };
    return verdictOf(improved) === VERDICT_HELPFUL && verdictOf(worsened) === VERDICT_UNHELPFUL;
  })());

// ── (e) D01 gerçek koşucu ile kapsam serileştirme uyumu ────────────────────
const parityPlan = {
  nodes: [
    { id: 'left', task: 'sol yama', writeScope: ['src/parity.js'] },
    { id: 'right', task: 'sağ yama', writeScope: ['src/parity.js'] },
  ],
};
const parity = await R.run(parityPlan, {
  maxParallel: 2,
  execute: async () => ({ ok: true }),
});
check('D01 gerçek koşucu aynı kapsamı serileştirir (parite)',
  parity.ok === true
    && parity.results.right.waitReason === 'write_scope_overlap'
    && J(parity.results.right.waitedFor) === J(['left']),
  J(parity.results.right));

// ── (f) C03 korpusu ve kaynak temizliği ────────────────────────────────────
check('C03 korpusu deney boyunca bayt aynı', corpusBefore === corpusAfter,
  `${corpusBefore.slice(0, 12)} → ${corpusAfter.slice(0, 12)}`);
const manifest = JSON.parse(fs.readFileSync(path.join(appDir, 'tools', 'agent-eval', 'baseline', 'tasks', 'manifest.json'), 'utf8'));
check('C03 manifest aile kümesi baseline.mjs ile aynı',
  Object.keys(manifest.families).sort(compareText).join('|') === FAMILIES.slice().sort(compareText).join('|'));
check('C03 manifest görev sayısı 60 ve bölünme 40/20',
  manifest.taskCount === 60 && manifest.splits.dev === 40 && manifest.splits.heldout === 20);

const source = fs.readFileSync(import.meta.filename, 'utf8');
const forbidden = [
  ['gerçek zamanlayıcı', /\bsetTimeout\s*\(/],
  ['aralık zamanlayıcı', /\bsetInterval\s*\(/],
  ['ağ fetch', /\bfetch\s*\(/],
  ['http isteği', /\bhttps?\.(?:request|get)\s*\(/],
  ['süreç doğurma', /\bspawn(?:Sync)?\s*\(/],
  ['alt süreç', /\bexec(?:File|Sync)?\s*\(/],
];
const forbiddenHits = forbidden
  .map(([label, pattern]) => (pattern.test(source) ? label : null))
  .filter(Boolean);
check('kaynakta gerçek zamanlayıcı/ağ/süreç çağrısı yok', forbiddenHits.length === 0, J(forbiddenHits));

// ── (g) rapor biçimi ───────────────────────────────────────────────────────
check('her görev satırı iki kip içerir (40 koşu)', allModeRows.length === 40);
check('her satırda görev/ailenin adı ve tohumu var',
  allModeRows.every((row) => row.taskId && row.family && Number.isInteger(row.seed)));
check('rapor sürümü ve yürütme kipi yazılı',
  report.schemaVersion === 1 && report.execution === 'offline-simulated' && report.priceVersion === PRICE_VERSION);

// ── tablo + özet ───────────────────────────────────────────────────────────
function stateLabel(row) {
  if (row.mergeStopped) return row.mergeReason;
  return '—';
}

console.log('');
console.log('GÖREV TABLOSU (20 eşlenik görev; süre ms, ücret USD)');
console.log('görev | aile | tek: süre/ücret/başarı/çatışma/duruş | çok: süre/ücret/başarı/çatışma/duruş');
for (const task of report.tasks) {
  const s = task.single;
  const m = task.multi;
  console.log(`${task.taskId} | ${task.family} | ${s.wallMs}/${s.totalUsd.toFixed(6)}/${s.success ? 'ok' : 'fail'}/${s.conflicts}/${stateLabel(s)} | ${m.wallMs}/${m.totalUsd.toFixed(6)}/${m.success ? 'ok' : 'fail'}/${m.conflicts}/${stateLabel(m)}`);
}

console.log('');
console.log('AİLE TOPLAMLARI (medyanlar; başarı tek/çok)');
console.log('aile | n | tek ms | çok ms | tek USD | çok USD | başarı | çatışma | birleşim | karar');
for (const row of report.families) {
  console.log(`${row.family} | ${row.tasks} | ${row.singleMedianMs} | ${row.multiMedianMs} | ${row.singleMedianUsd.toFixed(6)} | ${row.multiMedianUsd.toFixed(6)} | ${row.singleSuccess}/${row.multiSuccess} | ${row.conflicts} | ${row.mergeStops} | ${row.verdict}`);
}
console.log('');
console.log(`KARAR KURALI: ${report.summary.decisionRule}`);
console.log(`FAYDASIZ SINIFLAR: ${report.summary.unhelpfulFamilies.length ? report.summary.unhelpfulFamilies.join(' · ') : '(yok)'}`);
for (const row of report.families) console.log(`  ${row.verdict === VERDICT_UNHELPFUL ? 'UNHELPFUL' : 'HELPFUL '} ${row.family} — ${row.reason}`);
console.log(`GERÇEK KOŞU SÜRESİ: ${realRunMs} ms · SANAL TOPLAM: ${fakeTotalMs} ms · C03 özeti: ${corpusAfter.slice(0, 12)}`);

const total = pass + fails.length;
const ms = Date.now() - startedAt;
console.log('');
if (fails.length) {
  console.log(`=== multiagentcompare-check === ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== multiagentcompare-check === ${pass}/${total} geçti === (${ms} ms)`);
