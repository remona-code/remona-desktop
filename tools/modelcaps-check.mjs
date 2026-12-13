#!/usr/bin/env node
// reMona — ETKİN MODEL SINIRLARI kapısı (Electron'suz, deterministik).
//
// NEDEN: "En çok çıktı token'ı" ayarı üç kaynaktan gelebiliyor (kullanıcı ayarı,
// model kuralı, ucun /v1/models metası) ve istek gövdesini üç ayrı adaptör
// kuruyor. Önceliğin koda gömülmesi, bir alanın sessizce yok sayılmasına yol
// açtı: kullanıcı 4096 yazıyordu, istekte hiçbir alan gitmiyordu.
//
// Kapsam:
//   1) providers/model-caps.js — öncelik (kullanıcı > kural > uç), protokol
//      tavanı, `defaultLevel` kabul/red kuralları,
//   2) adaptörler — gövdeye yazılan alanlar (responses `max_output_tokens`,
//      anthropic `max_tokens`) ve protokol tavanlarının AYNI sayı olması,
//   3) depo — `mset.defaultLevel` normalizasyonu (kayıt → disk),
//   4) kablolama — üç istek yolu da (düz sohbet, coder döngüsü, yerel arama)
//      aynı çözücüyü okuyor mu (kaynak düzeyi iddialar; dosya yolu
//      --app/--providers/--agent ile değiştirilebilir → duyarlılık kanıtı).
//
// Kullanım: node tools/modelcaps-check.mjs [--app=yol --providers=yol --agent=yol]
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');

const argv = process.argv.slice(2);
const flagOf = (name) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : '';
};

const FILE_APP = flagOf('app') || path.join(appDir, 'renderer', 'app.js');
const FILE_PROVIDERS = flagOf('providers') || path.join(appDir, 'renderer', 'providers.js');
const FILE_AGENT = flagOf('agent') || path.join(appDir, 'providers', 'agent.js');

const caps = require(flagOf('caps') || path.join(appDir, 'providers', 'model-caps.js'));
const responses = require(path.join(appDir, 'providers', 'responses.js'));
const anthropic = require(path.join(appDir, 'providers', 'anthropic.js'));
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));

const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const results = [];

// ── 1) saf çözücü: öncelik + tavan ────────────────────────────────────────
{
  const chatProvider = (models) => ({ id: 'p-chat', kind: 'openai', baseUrl: 'https://api.example.com/v1', models: models || [] });
  const anthropicProvider = (models) => ({ id: 'p-ant', kind: 'anthropic', baseUrl: 'https://api.example.com/api/anthropic', models: models || [] });

  // Kullanıcı değeri her şeyi ezer (kural da bir tavan ilan etse).
  const userWins = caps.outputCeiling(
    chatProvider([{ id: 'remona-pro', mset: { maxOut: 4096 } }]), 'remona-pro');
  userWins && userWins.max === 4096 && userWins.source === 'user'
    ? ok('tavan: kullanıcı değeri kuralı ezer', JSON.stringify(userWins))
    : bad('tavan: kullanıcı değeri kuralı ezer', JSON.stringify(userWins));

  // Kullanıcı yoksa kural devreye girer (remona-pro kuralından 128000).
  const ruleCeil = caps.outputCeiling(chatProvider([{ id: 'remona-pro' }]), 'remona-pro');
  ruleCeil && ruleCeil.max === 128000 && ruleCeil.source === 'rule'
    ? ok('tavan: kullanıcı yoksa kural (128000)', JSON.stringify(ruleCeil))
    : bad('tavan: kullanıcı yoksa kural', JSON.stringify(ruleCeil));

  // Kural yoksa uç metası; hiçbiri yoksa null (alan gönderilmez).
  const epCeil = caps.outputCeiling(chatProvider([{ id: 'ozel-model', maxOutput: 16384 }]), 'ozel-model');
  epCeil && epCeil.max === 16384 && epCeil.source === 'endpoint'
    ? ok('tavan: kural yoksa uç metası', JSON.stringify(epCeil))
    : bad('tavan: kural yoksa uç metası', JSON.stringify(epCeil));
  caps.outputCeiling(chatProvider([{ id: 'bilinmeyen-model-xyz' }]), 'bilinmeyen-model-xyz') === null
    ? ok('tavan: bilgi yoksa null (alan gönderilmez)')
    : bad('tavan: bilgi yoksa null', JSON.stringify(caps.outputCeiling(chatProvider([{ id: 'bilinmeyen-model-xyz' }]), 'bilinmeyen-model-xyz')));

  // Protokol tavanı: anthropic 64000'i aşmaz (uç aşan değeri 400 ile reddediyor).
  const clamped = caps.outputCeiling(anthropicProvider([{ id: 'remona-reason', mset: { maxOut: 200000 } }]), 'remona-reason');
  clamped && clamped.max === 64000
    ? ok('tavan: anthropic protokol tavanı 64000', JSON.stringify(clamped))
    : bad('tavan: anthropic protokol tavanı', JSON.stringify(clamped));

  // Makulsüz değer (100 token) yok sayılır.
  caps.outputCeiling(chatProvider([{ id: 'm1', mset: { maxOut: 100 } }]), 'm1') === null
    ? ok('tavan: 256 altı değer yok sayılır')
    : bad('tavan: 256 altı değer yok sayılır', JSON.stringify(caps.outputCeiling(chatProvider([{ id: 'm1', mset: { maxOut: 100 } }]), 'm1')));

  // apiTypeOf: modelin kayıtlı yerli protokolü açık alandan önce gelir.
  caps.apiTypeOf({ id: 'z', kind: 'openai', models: [{ id: 'r1', protocol: 'responses' }] }, 'r1') === 'openai-responses'
    ? ok('protokol: model kaydı (responses) kazanır')
    : bad('protokol: model kaydı (responses)', caps.apiTypeOf({ id: 'z', kind: 'openai', models: [{ id: 'r1', protocol: 'responses' }] }, 'r1'));
  caps.apiTypeOf({ id: 'z', kind: 'anthropic', baseUrl: 'https://x/v1' }, 'a') === 'anthropic-messages'
    ? ok('protokol: kind anthropic → anthropic-messages')
    : bad('protokol: kind anthropic', caps.apiTypeOf({ id: 'z', kind: 'anthropic', baseUrl: 'https://x/v1' }, 'a'));

  // defaultLevel: ilan edilen merdivende kabul, dışında RED.
  const lvP = chatProvider([{ id: 'remona-pro', mset: { defaultLevel: 'HIGH' } }]);
  caps.defaultLevel(lvP, 'remona-pro') === 'high'
    ? ok('defaultLevel: normalleşir (HIGH → high)')
    : bad('defaultLevel: normalleşir', caps.defaultLevel(lvP, 'remona-pro'));
  caps.defaultLevel(chatProvider([{ id: 'remona-lite', mset: { defaultLevel: 'ultra' } }]), 'remona-lite') === ''
    ? ok('defaultLevel: ilan edilmeyen seviye reddedilir')
    : bad('defaultLevel: ilan edilmeyen seviye', caps.defaultLevel(chatProvider([{ id: 'remona-lite', mset: { defaultLevel: 'ultra' } }]), 'remona-lite'));

  // applyToChatBody: YALNIZ kullanıcı kaynaklı değer yazılır.
  const b1 = { model: 'remona-pro', messages: [] };
  caps.applyToChatBody(b1, chatProvider([{ id: 'remona-pro', mset: { maxOut: 4096 } }]), 'remona-pro') && b1.max_tokens === 4096
    ? ok('chat gövdesi: kullanıcı tavanı max_tokens olarak yazıldı')
    : bad('chat gövdesi: kullanıcı tavanı', JSON.stringify(b1));
  const b2 = { model: 'remona-fast', messages: [] };
  caps.applyToChatBody(b2, chatProvider([{ id: 'remona-fast' }]), 'remona-fast') === false && b2.max_tokens === undefined
    ? ok('chat gövdesi: kural/meta tavanı kendiliğinden yazılmaz (uç varsayılanı korunur)')
    : bad('chat gövdesi: kural tavanı sızdı', JSON.stringify(b2));
  const b3 = { model: 'm', max_tokens: 1234 };
  caps.applyToChatBody(b3, chatProvider([{ id: 'm', mset: { maxOut: 4096 } }]), 'm') === false && b3.max_tokens === 1234
    ? ok('chat gövdesi: çağıranın yazdığı tavan ezilmez')
    : bad('chat gövdesi: çağıranın tavanı', JSON.stringify(b3));
  const b4 = { model: 'r1', messages: [] };
  caps.applyToChatBody(b4, { id: 'z', kind: 'openai', models: [{ id: 'r1', protocol: 'responses', mset: { maxOut: 4096 } }] }, 'r1') === false
    ? ok('chat gövdesi: responses modelinde max_tokens yazılmaz')
    : bad('chat gövdesi: responses modeline max_tokens yazıldı', JSON.stringify(b4));
}

// ── 2) adaptörler: alan adları ve tavanların AYNI olması ──────────────────
{
  const capChat = caps.PROTOCOL_CAP['openai-chat-completions'];
  const capResp = caps.PROTOCOL_CAP['openai-responses'];
  const capAnt = caps.PROTOCOL_CAP['anthropic-messages'];

  // responses: chat gövdesindeki max_tokens → max_output_tokens.
  const rq = responses.buildRequest({ model: 'm', messages: [{ role: 'user', content: 'selam' }], max_tokens: 4096 }, 'm');
  rq && rq.max_output_tokens === 4096
    ? ok('responses: max_tokens → max_output_tokens')
    : bad('responses: max_tokens çevirisi', JSON.stringify(rq && rq.max_output_tokens));

  // responses tavanı: adaptör sabiti ile çözücünün tavanı AYNI olmalı.
  const rqBig = responses.buildRequest({ model: 'm', messages: [{ role: 'user', content: 'x' }], max_tokens: capResp * 4 }, 'm');
  rqBig && rqBig.max_output_tokens === capResp
    ? ok('responses: protokol tavanı kırpılıyor (' + capResp + ')')
    : bad('responses: protokol tavanı', JSON.stringify(rqBig && rqBig.max_output_tokens));

  // anthropic: gövde max_tokens'ı olduğu gibi taşır (tavan adaptörde).
  const aq = anthropic.buildRequest({ model: 'msg-test', messages: [{ role: 'user', content: 'selam' }], max_tokens: 32000 }, 'msg-test');
  aq && aq.max_tokens === 32000
    ? ok('anthropic: gövde max_tokens taşınıyor')
    : bad('anthropic: max_tokens', JSON.stringify(aq && aq.max_tokens));
  const aqBig = anthropic.buildRequest({ model: 'msg-test', messages: [{ role: 'user', content: 'x' }], max_tokens: capAnt * 3 }, 'msg-test');
  aqBig && aqBig.max_tokens === capAnt
    ? ok('anthropic: protokol tavanı kırpılıyor (' + capAnt + ')')
    : bad('anthropic: protokol tavanı', JSON.stringify(aqBig && aqBig.max_tokens));

  capChat > capResp && capResp === capAnt
    ? ok('protokol tavanları tutarlı (chat > responses = anthropic)')
    : bad('protokol tavanları tutarsız', JSON.stringify(caps.PROTOCOL_CAP));
}

// ── 3) depo: mset.defaultLevel diske kanonik yazılır ──────────────────────
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-modelcaps-'));
  try {
    const store = new ProviderStore({ dir, log: () => {} });
    const rec = store.create({ presetId: 'custom', name: 'Mock', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-x' });
    const pid = rec.provider.id;
    store.setModels(pid, [{ id: 'm1' }]);
    const w = store.update(pid, { modelSettings: { id: 'm1', mset: { defaultLevel: ' HIGH ', maxOut: 4096, bilinmeyenAlan: 1 } } });
    const m = ((store.get(pid) || {}).models || []).find((x) => x.id === 'm1') || {};
    w && w.ok !== false && m.mset && m.mset.defaultLevel === 'high'
      ? ok('depo: defaultLevel küçük harfe indirildi')
      : bad('depo: defaultLevel', JSON.stringify(m.mset));
    m.mset && m.mset.maxOut === 4096 && m.mset.bilinmeyenAlan === undefined
      ? ok('depo: maxOut korunur, bilinmeyen alan atılır')
      : bad('depo: mset temizliği', JSON.stringify(m.mset));
    store.save();
    const reload = new ProviderStore({ dir, log: () => {} });
    const m2 = ((reload.get(pid) || {}).models || []).find((x) => x.id === 'm1') || {};
    m2.mset && m2.mset.defaultLevel === 'high' && m2.mset.maxOut === 4096
      ? ok('depo: yeniden yüklemede ayarlar kalıcı')
      : bad('depo: yeniden yükleme', JSON.stringify(m2.mset));
    // Taşkın değer sınırlanır (2e6).
    store.update(pid, { modelSettings: { id: 'm1', mset: { maxOut: 9e6 } } });
    const m3 = ((store.get(pid) || {}).models || []).find((x) => x.id === 'm1') || {};
    m3.mset && m3.mset.maxOut === 2e6
      ? ok('depo: maxOut üst sınırı (2e6)')
      : bad('depo: maxOut üst sınırı', JSON.stringify(m3.mset));
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksun */ }
  }
}

// ── 4) kablolama: üç istek yolu da aynı çözücüyü okuyor ───────────────────
{
  const app = fs.readFileSync(FILE_APP, 'utf8');
  const providersUi = fs.readFileSync(FILE_PROVIDERS, 'utf8');
  const agent = fs.readFileSync(FILE_AGENT, 'utf8');

  app.includes('PROV().applyModelCaps(bodyObj, pickModel(chat))')
    ? ok('kablolama: düz sohbet gövdesine tavan yazılıyor')
    : bad('kablolama: düz sohbet gövdesi tavan yazmıyor');
  app.includes('pickEffort(chat) || modelDefaultLevel(modelId)')
    ? ok('kablolama: "Otomatik" modelin varsayılan seviyesine düşüyor')
    : bad('kablolama: varsayılan seviye düşüşü yok');
  app.includes('EFFORT_NOTES') && app.includes('effortNoteText(want)')
    ? ok('kablolama: efor seviyesi açıklaması menüde gösteriliyor')
    : bad('kablolama: efor açıklaması yok');

  providersUi.includes('applyModelCaps, defaultLevelFor,') && providersUi.includes('function defaultLevelFor(')
    ? ok('kablolama: renderer model ayarları çözücüyü dışa açıyor')
    : bad('kablolama: renderer dışa aktarımı eksik');
  providersUi.includes("mmDefaultLevelId = 'mmDefaultLevel'") && providersUi.includes('mset.defaultLevel = defLevel')
    ? ok('kablolama: diyalog varsayılan seviyeyi kaydediyor')
    : bad('kablolama: diyalog varsayılan seviye alanı yok');

  agent.includes('modelCaps.applyToChatBody(body, provider, model)')
    ? ok('kablolama: coder döngüsü chat gövdesine tavan yazıyor')
    : bad('kablolama: coder döngüsü chat tavanı yok');
  agent.includes('max_tokens: modelCaps.userMaxTokens(provider, model) || MAX_TOKENS_ANTHROPIC')
    ? ok('kablolama: anthropic gövdesi tavanı okuyor')
    : bad('kablolama: anthropic tavanı yok');
  agent.includes('const rcMax = modelCaps.userMaxTokens(provider, model);')
    ? ok('kablolama: responses gövdesi tavanı okuyor')
    : bad('kablolama: responses tavanı yok');
}

// ── sonuç ─────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
for (const r of results) console.log(`${r.pass ? '  ok  ' : ' FAIL '} ${r.name}${r.extra ? '  — ' + r.extra : ''}`);
console.log(failed.length ? `\nFAIL (${failed.length}/${results.length})` : `\nPASS (${results.length}/${results.length})`);
process.exit(failed.length ? 1 : 0);
