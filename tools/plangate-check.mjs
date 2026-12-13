#!/usr/bin/env node
// reMona — plan kapısı kontrolü (Electron'suz; ağ YALNIZ yerel sahte mağazaya).
//
// Kapsam (animasyonlu "Plan paketiniz yok/bitti" uyarısı):
//   1) kapı sözlüğü: providers/quota.js → blockedRunInfo kodları (no_plan,
//      token_exhausted, wallet_exhausted, premium_paused, model_excluded) ve
//      eski metin sözleşmesinin (blockedRunMessage/quotaErrorFrom) korunması
//   2) mağaza hata gövdeleri: 402/429/403 → YAPISAL kod (quotaErrorInfo) +
//      gateWire (mesaj taşınmaz, pencere taşınır)
//   3) modül: renderer/plangate.js saf dönüşümleri (başlık, tank, çipler,
//      metreler) — model kapsamı hatası modal AÇMAZ
//   4) bağlama: index.html modal + script sırası, styles.css animasyonları
//      (.pg-in kapsamı, prefers-reduced-motion), app.js gönderim kapısı +
//      koşu içi planGateShow, providers/agent.js `plan_gate` yayını
//   5) uçtan uca (sahte mağaza + ağ geçidi): Free plan ve dolu pencere
//      koşuları SSE karelerinde plan_gate taşır; sağlıklı koşu taşımaz
//
// Kullanım: node tools/plangate-check.mjs        (bitince PASS/FAIL)
'use strict';

import './lang-pin.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));
const quota = require(path.join(appDir, 'providers', 'quota.js'));
const planPanel = require(path.join(appDir, 'renderer', 'plan.js'));

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const check = (name, cond, extra = '') => (cond ? ok : bad)(name, extra);

const NOW = Date.now();
const KEY = 'sk-rmn-plangate-anahtar';

// ── hesap fikstürü (mağazanın /v1/account müşteri yüzü) ───────────────────

function windowsFixture({ rolling = {}, weekly = {}, monthly = {} } = {}) {
  return [
    {
      id: 'rolling', label: 'Rolling usage', limit: 5_000_000, used: 1_250_000, remaining: 3_750_000,
      percent: 25, active: true, exhausted: false, periodMs: 5 * 3600 * 1000,
      resetsAt: new Date(NOW + (4 * 3600 + 3 * 60) * 1000).toISOString(), ...rolling,
    },
    {
      id: 'weekly', label: 'Weekly usage', limit: 50_000_000, used: 18_000_000, remaining: 32_000_000,
      percent: 36, active: true, exhausted: false, anchor: 'week',
      resetsAt: new Date(NOW + (2 * 24 + 23) * 3600 * 1000).toISOString(), ...weekly,
    },
    {
      id: 'monthly', label: 'Monthly usage', limit: 200_000_000, used: 100_000_000, remaining: 100_000_000,
      percent: 50, active: true, exhausted: false, anchor: 'signup', scope: 'all',
      budgetUsd: 4, mainBudgetUsd: 2, usedUsd: 1, credits: 400, creditsUsed: 100,
      resetsAt: new Date(NOW + (24 * 24 + 19) * 3600 * 1000).toISOString(), ...monthly,
    },
  ];
}

function accountFixture(overrides = {}) {
  return Object.assign({
    object: 'account',
    email: 'plangate@remona.local',
    key: { id: 'key_1', name: 'default', prefix: 'sk-rmn-abc123' },
    plan: { id: 'coder', name: 'Coder', coder: true, since: new Date(NOW - 7200 * 1000).toISOString() },
    windows: windowsFixture(),
    usage: { windowDays: 30, totals: { requests: 2, totalTokens: 53, costUsd: 0.0004 } },
  }, overrides);
}

// modelsJson — mağaza /v1/models remona bloğu (coder sınıfı buradan okunur).
function modelsFixture() {
  const coder = (m, extra = {}) => ({ id: m, object: 'model', remona: { name: m, toolCall: true, coder: extra } });
  return {
    object: 'list',
    data: [
      coder('remona-normal', { blendedUsdPerM: 0.6 }),
      coder('remona-eco', { blendedUsdPerM: 0.6, eco: true }),
      coder('remona-zero', { blendedUsdPerM: 0 }),
      coder('remona-out', { excluded: true }),
    ],
  };
}

// ── 1. kapı sözlüğü (saf) ─────────────────────────────────────────────────

const good = quota.blockedRunInfo(accountFixture(), NOW, modelsFixture(), 'remona-normal');
check('sağlıklı paket + normal model: kapı yok', good === null, JSON.stringify(good));

const free = quota.blockedRunInfo(accountFixture({ plan: { id: 'free', name: 'Free', coder: false }, windows: [] }), NOW, null, 'remona-normal');
check('free plan → no_plan (modal başlığı "Plan paketiniz yok")',
  free && free.code === 'no_plan' && quota.GATE_TITLES[free.code] === 'Plan paketiniz yok' &&
  free.plan && free.plan.coder === false,
  free ? free.code + ' · ' + free.message.slice(0, 50) : 'kapı yok');
check('free plan mesajı eski sözleşmeyi korur (402 + satın alma CTA)',
  /Coder paketi kapalı/.test(free.message) && /402 payment_required/.test(free.message) &&
  /Ayarlar → İstatistik/.test(free.message));

const exhausted = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ rolling: { used: 5_000_000, remaining: 0, percent: 100, exhausted: true, resetsAt: new Date(NOW + 15 * 60 * 1000).toISOString() } }),
}), NOW, null, 'remona-normal');
check('token tavanı → token_exhausted (başlık "Plan paketiniz bitti")',
  exhausted && exhausted.code === 'token_exhausted' && quota.GATE_TITLES[exhausted.code] === 'Plan paketiniz bitti',
  exhausted ? exhausted.code : 'kapı yok');
check('token tavanı model sınıfı bilinmeden de kesin (sınıftan bağımsız)',
  exhausted && exhausted.modelClass == null && /Rolling \(5 saat\) penceresi doldu/.test(exhausted.message) &&
  /Sohbet bu pencereden etkilenmez/.test(exhausted.message));
check('token tavanı pencereyi YAPISAL taşır (geri sayım + yüzde)',
  exhausted.window && exhausted.window.id === 'rolling' && exhausted.window.exhausted === true &&
  exhausted.window.label === 'Rolling (5 saat)' && exhausted.window.countdown === '15 dk' &&
  exhausted.window.resetsInMs > 0,
  JSON.stringify(exhausted.window && { id: exhausted.window.id, countdown: exhausted.window.countdown }));

// Cüzdanın tamamı doldu (pencere kapanmadı ama bütçe bitti): aylık pencere
// upstream bütçe mesajıyla wallet_exhausted der.
const walletFull = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ monthly: { usedUsd: 4, remainingUsd: 0, percent: 100 } }),
}), NOW, modelsFixture(), 'remona-normal');
check('cüzdan tamamen doldu → wallet_exhausted (upstream bütçe mesajı)',
  walletFull && walletFull.code === 'wallet_exhausted' && /upstream bütçesi doldu \(\$4\.00 \/ \$4\.00\)/.test(walletFull.message),
  walletFull ? walletFull.code + ' · ' + walletFull.message.slice(0, 60) : 'kapı yok');
check('cüzdan doldu mesajı sıfır maliyetli yolu gösterir',
  /[Ss]ıfır maliyetli/.test(walletFull.message));
const walletFullExhausted = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ monthly: { usedUsd: 4, remainingUsd: 0, percent: 100, exhausted: true } }),
}), NOW, modelsFixture(), 'remona-normal');
check('pencere tamamen kapanınca kod token_exhausted olsa da mesaj BÜTÇEYİ söyler',
  walletFullExhausted && walletFullExhausted.code === 'token_exhausted' &&
  /upstream bütçesi doldu/.test(walletFullExhausted.message),
  walletFullExhausted ? walletFullExhausted.code + ' · ' + walletFullExhausted.message.slice(0, 50) : 'kapı yok');

const walletZero = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ monthly: { usedUsd: 4, remainingUsd: 0, percent: 100 } }),
}), NOW, modelsFixture(), 'remona-zero');
check('cüzdan doldu ama model SIFIR maliyetli: kapı yok', walletZero === null);

const walletPremium = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ monthly: { usedUsd: 2.5, percent: 62 } }),
}), NOW, modelsFixture(), 'remona-normal');
check('serbest (premium) bütçe bitti + normal model → wallet_exhausted',
  walletPremium && walletPremium.code === 'wallet_exhausted' &&
  /[Ss]ıfır maliyetli bir model seçerek/.test(walletPremium.message),
  walletPremium ? walletPremium.code : 'kapı yok');
const walletEco = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ monthly: { usedUsd: 2.5, percent: 62 } }),
}), NOW, modelsFixture(), 'remona-eco');
check('serbest bütçe bitti ama model EKONOMİK: kapı yok (eco yedeği)', walletEco === null);

const rateWindow = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ rolling: { premiumBlocked: true, used: 3_000_000, percent: 60 } }),
}), NOW, modelsFixture(), 'remona-normal');
check('hız perdesi (rolling premiumBlocked) + normal model → premium_paused',
  rateWindow && rateWindow.code === 'premium_paused' && /ekonomik \(düşük maliyetli\) bir model seçin/.test(rateWindow.message),
  rateWindow ? rateWindow.code : 'kapı yok');
const rateEco = quota.blockedRunInfo(accountFixture({
  windows: windowsFixture({ rolling: { premiumBlocked: true, used: 3_000_000, percent: 60 } }),
}), NOW, modelsFixture(), 'remona-eco');
check('hız perdesi eco modele dokunmaz (kapı yok)', rateEco === null);

const excluded = quota.blockedRunInfo(accountFixture(), NOW, modelsFixture(), 'remona-out');
check('kapsam dışı model → model_excluded ve PLAN kapısı DEĞİL',
  excluded && excluded.code === 'model_excluded' && quota.isPlanGate(excluded.code) === false,
  excluded ? excluded.code : 'kapı yok');
check('plan kapısı kodları: dört kod modal açar, model kapsamı açmaz',
  ['no_plan', 'token_exhausted', 'wallet_exhausted', 'premium_paused'].every((c) => quota.isPlanGate(c)) &&
  quota.isPlanGate('model_excluded') === false && quota.isPlanGate('') === false);

check('eski sözleşme: blockedRunMessage = blockedRunInfo.message',
  quota.blockedRunMessage(accountFixture({ plan: { id: 'free', coder: false }, windows: [] })) === free.message &&
  quota.blockedRunMessage(accountFixture(), NOW, null, 'remona-normal') === null);

// ── 2. mağaza hata gövdeleri (402/429/403) ────────────────────────────────

const bodyPayment = JSON.stringify({
  error: {
    message: 'Bu anahtar etkin bir pakete bağlı değil.', code: 'payment_required',
    payment: { priceText: '₺349,00', periodDays: 30, testMode: true },
  },
});
const pay = quota.quotaErrorInfo(402, bodyPayment, { who: 'Platform' });
check('402 payment_required → no_plan + fiyat çipi (test modu)',
  pay && pay.code === 'no_plan' && pay.serverCode === 'payment_required' &&
  pay.payment && pay.payment.priceText === '₺349,00' && pay.payment.testMode === true &&
  /Platform: /.test(pay.message),
  pay ? pay.code + ' · ' + (pay.message || '').slice(0, 50) : 'null');
check('402 mesajı eski metinle aynı (quotaErrorFrom köprüsü)',
  quota.quotaErrorFrom(402, bodyPayment, { who: 'Platform' }) === pay.message &&
  /etkin bir pakete bağlı değil/.test(pay.message));

const bodyWindow = (reason, extra = {}) => JSON.stringify({
  error: {
    message: 'pencere doldu', code: 'usage_window_exhausted',
    window: Object.assign({
      id: 'rolling', label: 'Rolling usage', limit: 5_000_000, used: 5_000_000, remaining: 0, percent: 100,
      resetsAt: new Date(NOW + 15 * 60 * 1000).toISOString(), resetsInMs: 15 * 60 * 1000, exhausted: true, reason,
    }, extra),
  },
});
const wToken = quota.quotaErrorInfo(429, bodyWindow('token'));
const wBudget = quota.quotaErrorInfo(429, bodyWindow('budget'));
const wPremium = quota.quotaErrorInfo(429, bodyWindow('premium_budget'));
check('429 usage_window_exhausted: neden koda çevrilir (token/budget/premium)',
  wToken.code === 'token_exhausted' && wBudget.code === 'wallet_exhausted' && wPremium.code === 'premium_paused',
  [wToken.code, wBudget.code, wPremium.code].join(','));
check('429 mesajları eski sözleşmeyi korur (geri sayım + eco önerisi)',
  /1[0-9] dk içinde yenilenir/.test(wToken.message) &&
  /Pencere yenilenince ücretli modeller yeniden açılır/.test(wBudget.message) &&
  /ekonomik \(düşük maliyetli\) bir modelle değiştirerek/.test(wPremium.message),
  wToken.message.slice(0, 80));
check('429 pencere nesnesi tel üzerinde taşınır (gateWire)',
  (() => {
    const wire = quota.gateWire(wToken);
    return !!wire && wire.code === 'token_exhausted' && !('message' in wire) &&
      wire.window && wire.window.id === 'rolling' && /1[0-9] dk/.test(wire.window.countdown);
  })(), JSON.stringify(quota.gateWire(wToken) || {}).slice(0, 120));

const bodyPlanRequired = JSON.stringify({ error: { message: 'kapalı', code: 'coder_plan_required' } });
const bodyModelOut = JSON.stringify({ error: { message: 'kapsam dışı', code: 'model_not_in_plan', model: 'remona-out' } });
check('403 coder_plan_required → no_plan; model_not_in_plan → model_excluded',
  quota.quotaErrorInfo(403, bodyPlanRequired).code === 'no_plan' &&
  quota.quotaErrorInfo(403, bodyModelOut).code === 'model_excluded' &&
  quota.isPlanGate(quota.quotaErrorInfo(403, bodyModelOut).code) === false);
check('tanınmayan gövde kapı üretmez (çağıran genel mesajı kullanır)',
  quota.quotaErrorInfo(500, '{"error":{"message":"iç hata"}}') === null &&
  quota.quotaErrorInfo(0, 'düz metin') === null);

// ── 3. modül: renderer/plangate.js (saf dönüşümler) ───────────────────────
//
// Tarayıcı modülü Node'da `window` sahteleyerek yüklenir (platform-check'in
// plan.js için kullandığı yol): kapı sözlüğü ve panel üreticisi pencereye
// takılır — modal görünümü GERÇEK kaynaklardan çizilir.
global.window = global.window || {};
window.RemonaQuota = quota;
window.RemonaPlan = planPanel;
window.RemonaIcons = { svg: () => '' };
let gateMod = null;
try {
  gateMod = require(path.join(appDir, 'renderer', 'plangate.js'));
} catch (e) {
  bad('modül: renderer/plangate.js yüklendi', String((e && e.message) || e));
}

if (gateMod) {
  const noPlanView = gateMod.gateView(free, { now: NOW });
  check('görünüm: başlık/etiket Free planda doğru',
    noPlanView.title === 'Plan paketiniz yok' && noPlanView.tag === 'reMona Platform · Ücretsiz plan' &&
    /Coder paketi kapalı/.test(noPlanView.message),
    noPlanView.title + ' · ' + noPlanView.tag);
  check('görünüm: paket yokken tank BOŞ (kırmızı nabız) ve çip paketi söyler',
    noPlanView.tank.empty === true && noPlanView.tank.percent === 0 &&
    noPlanView.chips.some((c) => /Ücretsiz plan/.test(c.text) && c.tone === 'err'),
    JSON.stringify(noPlanView.tank));

  const winView = gateMod.gateView(exhausted, { now: NOW, account: accountFixture({
    windows: windowsFixture({ rolling: { used: 5_000_000, remaining: 0, percent: 100, exhausted: true } }),
  }) });
  check('görünüm: dolan pencere tankı %100 ve geri sayım çipi taşır',
    winView.title === 'Plan paketiniz bitti' && winView.tank.percent === 100 && winView.tank.empty === false &&
    /Rolling \(5 saat\)/.test(winView.tank.label) && /%\d+ kullanıldı/.test(winView.tank.label) &&
    winView.chips.some((c) => /yenilenme/.test(c.text)) &&
    winView.chips.some((c) => c.text === 'Rolling (5 saat) · token tavanı' && c.tone === 'err'),
    winView.tank.label + ' | ' + winView.chips.map((c) => c.text).join(' / '));
  check('görünüm: metreler panel üreticisinden gelir (üç pencere)',
    /Rolling \(5 saat\)/.test(winView.metersHTML) && /Haftalık/.test(winView.metersHTML) &&
    /Aylık/.test(winView.metersHTML) && /plan-meter/.test(winView.metersHTML));
  check('görünüm: paket yokken metre çizilmez (panel de çizmez)',
    noPlanView.metersHTML === '');

  const ecoView = gateMod.gateView(walletPremium, { now: NOW, account: accountFixture() });
  check('görünüm: premium bitti → ekonomik modeller açık çipi (ok tonu)',
    ecoView.chips.some((c) => /ekonomik/i.test(c.text)) &&
    ecoView.title === 'Plan paketiniz bitti',
    ecoView.chips.map((c) => c.tone + ':' + c.text).join(' / '));
  check('görünüm: sıfır/eko model sınıfı çip olarak eklenir',
    gateMod.gateView(Object.assign({}, walletPremium, { model_class: 'zero' }), { now: NOW })
      .chips.some((c) => c.text === 'sıfır maliyetli model açık' && c.tone === 'ok'));

  check('görünüm: model kapsamı hatası modal AÇMAZ (isPlanGate false)',
    gateMod.isPlanGate('model_excluded') === false && gateMod.isPlanGate('no_plan') === true);

  const wireView = gateMod.gateView({ code: 'token_exhausted', message: 'kota doldu', window: quota.windowWire(exhausted.window, NOW) }, { now: NOW });
  check('görünüm: SSE kablosu (message + window) modale çevrilir',
    wireView.title === 'Plan paketiniz bitti' && wireView.tank.percent === 100 &&
    wireView.message === 'kota doldu', wireView.title);
}

// ── 4. bağlama: HTML/CSS/JS statik kapıları ───────────────────────────────

const html = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
const appJs = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
const agentJs = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');

check('html: plan kapısı modali (dialog + başlık + kapat + CTA)',
  /id="modalPlanGate"/.test(html) && /role="dialog" aria-modal="true" aria-labelledby="pgTitle"/.test(html) &&
  /id="pgTitle"/.test(html) && /data-pg-close/.test(html) && /id="pgBuy"/.test(html) &&
  /id="pgClose"/.test(html) && /id="pgTank"/.test(html) && /id="pgChips"/.test(html) && /id="pgMeters"/.test(html));
check('html: script sırası (quota → plan → plangate → app)',
  html.indexOf('src="../providers/quota.js"') > 0 &&
  html.indexOf('src="../providers/quota.js"') < html.indexOf('src="plan.js"') &&
  html.indexOf('src="plan.js"') < html.indexOf('src="plangate.js"') &&
  html.indexOf('src="plangate.js"') < html.indexOf('src="app.js"'));
check('css: animasyonlar .pg-in kapsamında (her açılışta yeniden oynar)',
  /#modalPlanGate\.pg-in \.pg-mark/.test(css) && /#modalPlanGate\.pg-in \.pg-tank-bar i/.test(css) &&
  /#modalPlanGate\.pg-in \.pg-chip/.test(css) && /#modalPlanGate\.pg-in \.plan-meter/.test(css) &&
  /#modalPlanGate\.pg-in \.modal\.pg-modal/.test(css));
check('css: keyframe sözlüğü (pop/halka/tank/şerit/boş nabız)',
  ['pgPop', 'pgHalo', 'pgFill', 'pgSheen', 'pgEmpty', 'pgHeadIco'].every((k) => new RegExp('@keyframes ' + k + '\\b').test(css)));
check('css: hareket tercihi kapısı tüm animasyonları sıfırlar',
  /@media \(prefers-reduced-motion: reduce\)/.test(css) && /animation-duration: 0\.01ms !important/.test(css));
check('css: renkler tokenlardan (sabit tema yok)',
  /\.pg-chip\.err \{ color: var\(--danger-fg\)/.test(css) && /\.pg-tank-bar \{\s*[\s\S]*?var\(--hover-3\)/.test(css));

// Sınıf adı çakışması: modalın KENDİ sınıfları `pg-` ön ekli olmalı. Çıplak
// `empty` uygulamanın global boş-sohbet kuralına (.empty { display: grid;
// place-items: center }) bağlanıyor ve tankı ortalanmış bir grid kutusuna
// çeviriyordu — bu kapı o regresyonu yakalar.
const pgBlock = html.slice(html.indexOf('id="modalPlanGate"'), html.indexOf('<script src="../providers/quota.js">'));
const SHARED = new Set(['modal-mask', 'hidden', 'modal', 'pg-modal', 'modal-head', 'icon-btn', 'modal-close', 'modal-body', 'modal-foot', 'btn-ghost', 'btn-primary', 'grow']);
const pgClasses = [...new Set((pgBlock.match(/class="([^"]+)"/g) || []).flatMap((m) => m.slice(7, -1).split(/\s+/)))];
const stray = pgClasses.filter((c) => c && !SHARED.has(c) && !c.startsWith('pg-'));
check('html: plan kapısı sınıfları `pg-` ön ekli (global çakışma yok)',
  stray.length === 0 && pgClasses.includes('pg-empty') === false, stray.join(',') || 'temiz');
check('css+js: boş tank sınıfı `pg-empty` (çıplak `empty` DEĞİL)',
  /\.pg-tank\.pg-empty \.pg-tank-bar/.test(css) && !/\.pg-tank\.empty\b/.test(css) &&
  /classList\.toggle\('pg-empty'/.test(fs.readFileSync(path.join(appDir, 'renderer', 'plangate.js'), 'utf8')) &&
  !/classList\.toggle\('empty'/.test(fs.readFileSync(path.join(appDir, 'renderer', 'plangate.js'), 'utf8')));
check('html+css: ikinci halka `pg-d2` (çıplak `d2` çakışabilir)',
  /class="pg-halo pg-d2"/.test(html) && /\.pg-halo\.pg-d2/.test(css));

check('app.js: gönderim öncesi kapı YALNIZ platform + coder modunda',
  /view\.mode === 'agent' && window\.RemonaPlanGate/.test(appJs) &&
  /gateProv\.platform === true/.test(appJs) &&
  /RemonaPlanGate\.check\(gateProv/.test(appJs));
check('app.js: koşu içi plan_gate iki karede de modale çevrilir (error + done)',
  (appJs.match(/planGateShow\(j\.plan_gate/g) || []).length === 2 &&
  /quiet \|\| !wire \|\| !window\.RemonaPlanGate/.test(appJs));
check('app.js: kapatma yolları (Esc zinciri + modül close)',
  /\(window\.RemonaPlanGate && !\$\('#modalPlanGate'\)\.classList\.contains\('hidden'\)\) \{ window\.RemonaPlanGate\.close\(\); return; \}/.test(appJs));
// Sözleşme "hata olayı plan_gate TAŞIR"dır; olay gövdesine sonradan eklenen
// alanlar (service_down, budget_stop) sözleşmeyi bozmaz — bu yüzden kalıp
// gate'ten sonra virgül ya da kapanış kabul eder. (2026-10-20: service_down
// eklenince toleranssız kalıp bayatladı ve doğru kodu kırmızı gösterdi.)
check('agent.js: ön kontrol ve tur hatası plan_gate yayar',
  /emit\('error', \{ message: blocked\.message, plan_gate: gate \}\)/.test(agentJs) &&
  /finish\('error', '', blocked\.message, gate\)/.test(agentJs) &&
  /err\.plan_gate = quota\.gateWire\(quotaInfo\)/.test(agentJs) &&
  /emit\('error', \{ message: msg, plan_gate: gate[,}]/.test(agentJs));

// ── 5. uçtan uca: sahte mağaza → ağ geçidi → SSE plan_gate ────────────────

function startMockStore() {
  const seen = { mode: 'coder' };
  const server = http.createServer((req, res) => {
    const url = (req.url || '').split('?')[0];
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const json = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (url.endsWith('/v1/account')) {
        if (seen.mode === 'free') return json(accountFixture({ plan: { id: 'free', name: 'Free', coder: false }, windows: [] }));
        if (seen.mode === 'exhausted') {
          return json(accountFixture({
            windows: windowsFixture({ rolling: { used: 5_000_000, remaining: 0, percent: 100, exhausted: true, resetsAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() } }),
          }));
        }
        return json(accountFixture());
      }
      if (url.endsWith('/v1/models')) return json(modelsFixture());
      if (url.endsWith('/v1/chat/completions')) {
        const body = (() => { try { return JSON.parse(raw); } catch { return null; } })();
        const answered = (body && body.messages || []).some((m) => m && m.role === 'tool');
        const frames = answered
          ? ['data: {"choices":[{"index":0,"delta":{"content":"bitti"}}]}\n\n',
             'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}\n\n',
             'data: [DONE]\n\n']
          : ['data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"list_dir","arguments":"{\\"path\\":\\".\\"}"}}]}}]}\n\n',
             'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
             'data: [DONE]\n\n'];
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        return res.end(frames.join(''));
      }
      json({ error: { message: 'yok: ' + url } }, 404);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: 'http://127.0.0.1:' + server.address().port, seen, close: () => server.close(),
  })));
}

// framesOf — SSE gövdesini olay adı + JSON gövdesine çözer.
function framesOf(text) {
  return text.split('\n\n').filter((f) => f.trim()).map((f) => {
    const ev = (/event: (\w+)/.exec(f) || [])[1] || '';
    const data = (/data: (.*)/.exec(f) || [])[1] || '';
    let json = null;
    try { json = JSON.parse(data); } catch { /* [DONE] vb. */ }
    return { ev, json };
  });
}

async function runE2E() {
  const mock = await startMockStore();
  const dir = mkdtemp('remona-plangate-check-');
  const store = new ProviderStore({ dir, log: () => {} });
  const rec = store.create({ presetId: 'remona-platform', name: 'Platform (sahte mağaza)', baseUrl: mock.url + '/v1', apiKey: KEY });
  if (!rec.ok) { bad('e2e: sağlayıcı kaydı', rec.error); mock.close(); return; }
  const id = rec.provider.id;
  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  const call = (p, opts = {}) => fetch(base + p, {
    ...opts, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const ws = mkdtemp('remona-plangate-ws-');
  try {
    // Free plan: koşu tek kare bile model turu atmadan durur; hata + done
    // karelerinin İKİSİ de yapısal kodu taşır (masaüstü modalden çizer).
    mock.seen.mode = 'free';
    const freeRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-normal', task: 'kısa bir iş', mode: 'plan', workspace: ws }),
    });
    const freeFrames = framesOf(await freeRes.text());
    const errFrame = freeFrames.find((f) => f.ev === 'error');
    const doneFrame = freeFrames.find((f) => f.ev === 'done');
    check('e2e: free plan → error karesi plan_gate taşır (no_plan + plan bilgisi)',
      freeRes.status === 200 && !!errFrame && errFrame.json && errFrame.json.plan_gate &&
      errFrame.json.plan_gate.code === 'no_plan' && errFrame.json.plan_gate.plan &&
      errFrame.json.plan_gate.plan.coder === false &&
      !('message' in errFrame.json.plan_gate),
      errFrame ? JSON.stringify(errFrame.json.plan_gate || {}) : 'error karesi yok');
    check('e2e: free plan → done karesi de aynı kodu taşır (modal tek karar)',
      !!doneFrame && doneFrame.json && doneFrame.json.plan_gate &&
      doneFrame.json.plan_gate.code === 'no_plan' && /Coder paketi kapalı/.test(doneFrame.json.error || ''),
      doneFrame ? String(doneFrame.json.error || '').slice(0, 60) : 'done karesi yok');

    // Dolu pencere: token tavanı kodu + pencere nesnesi (geri sayım) taşınır.
    mock.seen.mode = 'exhausted';
    const exRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-normal', task: 'kısa bir iş', mode: 'plan', workspace: ws }),
    });
    const exFrames = framesOf(await exRes.text());
    const exErr = exFrames.find((f) => f.ev === 'error');
    check('e2e: dolu pencere → token_exhausted + pencere (geri sayım) tel üzerinde',
      !!exErr && exErr.json.plan_gate && exErr.json.plan_gate.code === 'token_exhausted' &&
      exErr.json.plan_gate.window && exErr.json.plan_gate.window.id === 'rolling' &&
      !!exErr.json.plan_gate.window.countdown && exErr.json.plan_gate.window.exhausted === true &&
      /Rolling \(5 saat\) penceresi doldu/.test(exErr.json.message || ''),
      exErr ? JSON.stringify(exErr.json.plan_gate && exErr.json.plan_gate.window || {}) : 'error karesi yok');
    check('e2e: dolu pencerede mağazaya model turu GİTMEDİ (koşu başlamadı)',
      !exFrames.some((f) => f.ev === 'tool_call'), exFrames.map((f) => f.ev).join(','));

    // Sağlıklı paket: koşu normal akar, plan_gate YOK (yanlış pozitif olmasın).
    mock.seen.mode = 'coder';
    const okRes = await call(`/v1/p/${id}/v1/agent/run`, {
      method: 'POST',
      body: JSON.stringify({ model: 'remona-normal', task: 'kısa bir iş', mode: 'plan', workspace: ws }),
    });
    const okFrames = framesOf(await okRes.text());
    check('e2e: sağlıklı pakette plan_gate yok, koşu normal biter',
      okRes.status === 200 && okFrames.some((f) => f.ev === 'done') &&
      !okFrames.some((f) => f.json && f.json.plan_gate) &&
      okFrames.some((f) => f.ev === 'tool_call'),
      okFrames.map((f) => f.ev).join(','));
  } finally {
    await gw.stop();
    mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await runE2E();

// ── Rapor ─────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.pass);
for (const r of results) console.log((r.pass ? 'PASS ' : 'FAIL ') + r.name + (r.extra ? '  [' + r.extra + ']' : ''));
console.log(`[plangate-check] ${results.length - failed.length}/${results.length} iddia geçti`);
// Süreç doğal olarak boşalsın (Windows'ta process.exit libuv tutamaçlarıyla
// yarışır) — platform-check ile aynı desen.
process.exitCode = failed.length ? 1 : 0;
// BEKÇİ: ağ geçidinin keep-alive soketleri olay döngüsünü açık tutabiliyor ve
// süreç askıda kalıyordu (sıralı toplu koşu burada takılıyordu). Rapor
// yazıldıktan sonra kalan tutamaçlar süreci kilitlemesin: unref edilmiş kısa
// bir zamanlayıcı, döngü hâlâ açıksa süreci temiz çıkış koduyla kapatır.
const hardStop = setTimeout(() => process.exit(failed.length ? 1 : 0), 800);
hardStop.unref();
