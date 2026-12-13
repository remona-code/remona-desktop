#!/usr/bin/env node
// Model kural motoru denetimi (ağsız, Electron'suz).
//
// KAPSAM: ZCode 3.16.2'nin "model option map" altyapısının reMona portu.
//   · Restricted CEL: sözcükleme → ayrıştırma → değerlendirme zinciri
//   · kök kuralı: harita yalnız JSON NESNESİ üretir (koşullunun iki dalı dahil)
//   · dilin kapalı kapıları: üye erişimi ve fonksiyon çağrısı YOK
//   · JSON-güvenli sayılar, derin eşitlik, katı tip denetimleri
//   · sıralı JSON merge patch: null siler, nesne özyinelemeli birleşir,
//     ÇAKIŞAN YOL hata (iki seçenek aynı alanı sessizce ezemez)
//   · kural çözümleme sırası ve overlay semantiği (undefined korur, null susturur)
//   · eşleşme: desen TAM eşleşmedir (`glm-5` deseni `glm-50`yu YAKALAMAZ)
//   · providers/model-rules.json: GLM aileleri + protokol haritaları
//   · kablolama: gateway efor/bağlam yedeği, anthropic adaptörü efor yaması
//
// NEGATİF TEST (duyarlılık): aşağıdaki bölümlerin her biri kasıtlı bir ihlali
// doğruluyor — kök nesne olmayan harita DERLENMEMELİ, çakışan yama DÜŞMELİ,
// geçersiz desen kural kümesi KURULURKEN düşmeli. Bir iddia bu yüzden
// yumuşatılırsa kapı anlamını yitirir.

'use strict';

import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const R = require(path.join(appDir, 'providers', 'model-rules.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}
function throws(fn, match) {
  try {
    fn();
    return { thrown: false };
  } catch (err) {
    const message = err && err.message ? String(err.message) : String(err);
    return { thrown: true, message, match: match === undefined ? true : message.includes(match), name: err && err.name };
  }
}
function plain(value) {
  // Kural motoru prototipsiz nesneler üretir; karşılaştırma için JSON'a indir.
  return JSON.parse(JSON.stringify(value));
}
function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ── 1. derleyici: dilin kapalı kapıları ─────────────────────────────────────

{
  let r = throws(() => R.compileOptionMap('', 'reasoningLevel'), 'expression must not be empty');
  check('boş ifade derlenmez', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('   ', 'reasoningLevel'), 'expression must not be empty');
  check('boşluktan ibaret ifade derlenmez', r.thrown && r.match, r.message);

  // Kök nesne olmak ZORUNDA.
  r = throws(() => R.compileOptionMap('reasoningLevel', 'reasoningLevel'), 'must return a JSON object');
  check('kök dize ifadesi derlenmez', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('[1, 2]', 'reasoningLevel'), 'must return a JSON object');
  check('kök dizi ifadesi derlenmez', r.thrown && r.match, r.message);

  // Koşullunun İKİ dalı da nesne olmalı.
  r = throws(
    () => R.compileOptionMap('reasoningLevel == "x" ? { "a": 1 } : 2', 'reasoningLevel'),
    'must return a JSON object',
  );
  check('koşullunun nesne olmayan dalı derlenmez', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": reasoningLevel.member }', 'reasoningLevel'), 'member access is not supported');
  check('üye erişimi reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": f(1) }', 'reasoningLevel'), 'function calls are not supported');
  check('fonksiyon çağrısı reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": gizli }', 'reasoningLevel'), 'unknown identifier');
  check('tanınmayan tanımlayıcı reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": 1, "a": 2 }', 'reasoningLevel'), 'duplicate object key');
  check('yinelenen nesne anahtarı reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": "bitmemis }', 'reasoningLevel'), 'unterminated string literal');
  check('kapanmayan dize reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": "\\q" }', 'reasoningLevel'), 'unsupported string escape');
  check('bilinmeyen kaçış reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": 1 } #', 'reasoningLevel'), 'unsupported token');
  check('bilinmeyen simge reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "a": 9999999999999999999999 }', 'reasoningLevel'), 'not JSON-safe');
  check('JSON-güvensiz sayı reddedilir', r.thrown && r.match, r.message);

  // Hata sınıfı ve ofset alanı sözleşmesi.
  try {
    R.compileOptionMap('{ "a": "\\q" }', 'reasoningLevel');
    check('hata sınıfı RestrictedCelError', false, 'hata fırlamadı');
  } catch (err) {
    check('hata sınıfı RestrictedCelError', err instanceof R.RestrictedCelError, err.name);
    check('hata ofseti sayı', Number.isFinite(err.offset), String(err.offset));
  }
}

// ── 2. değerlendirme ────────────────────────────────────────────────────────

{
  const eval1 = (src, value) => plain(R.compileOptionMap(src, 'reasoningLevel').evaluate(value));

  check('girdi değeri yerine yazılır', sameJson(eval1('{ "v": reasoningLevel }', 'high'), { v: 'high' }), '');
  check('sayı girdisi kabul edilir', sameJson(eval1('{ "v": reasoningLevel + 1 }', 41), { v: 42 }), '');
  check('koşullu dal seçilir', sameJson(
    eval1('reasoningLevel == "disabled" ? { "k": 1 } : { "k": 2 }', 'disabled'),
    { k: 1 },
  ));
  check('koşullunun öteki dalı', sameJson(
    eval1('reasoningLevel == "disabled" ? { "k": 1 } : { "k": 2 }', 'high'),
    { k: 2 },
  ));
  check('öncelik: 1 + 2 * 3 = 7', sameJson(eval1('{ "v": 1 + 2 * 3 }', 'x'), { v: 7 }), '');
  check('parantez önceliği ezer', sameJson(eval1('{ "v": (1 + 2) * 3 }', 'x'), { v: 9 }), '');
  check('dize birleştirme', sameJson(eval1('{ "v": "a" + "b" }', 'x'), { v: 'ab' }), '');
  check('dize karşılaştırması', sameJson(eval1('{ "v": "abc" < "abd" }', 'x'), { v: true }), '');
  check('derin eşitlik (dizi)', sameJson(eval1('{ "v": [1, 2] == [1, 2] }', 'x'), { v: true }), '');
  check('derin eşitlik (nesne)', sameJson(eval1('{ "v": { "a": 1 } == { "a": 1 } }', 'x'), { v: true }), '');
  check('eşitsizlik', sameJson(eval1('{ "v": 1 != 2 }', 'x'), { v: true }), '');
  check('mantıksal kısa devre', sameJson(eval1('{ "v": false && true }', 'x'), { v: false }), '');
  check('tekli olumsuzlama', sameJson(eval1('{ "v": !false }', 'x'), { v: true }), '');
  check('iç içe nesne ve dizi', sameJson(
    eval1('{ "a": { "b": [reasoningLevel, 2] } }', 'z'),
    { a: { b: ['z', 2] } },
  ));

  // Katı tipler: sessizce 0/"" uydurmak yerine düşer.
  let r = throws(() => eval1('{ "v": reasoningLevel && true }', 'metin'), 'boolean operand required');
  check('mantıksal işlenen boolean olmalı', r.thrown && r.match, r.message);

  r = throws(() => eval1('{ "v": reasoningLevel - 1 }', 'metin'), 'numeric operand required');
  check('aritmetik işlenen sayı olmalı', r.thrown && r.match, r.message);

  r = throws(() => eval1('{ "v": 1 < "2" }', 'x'), 'same numeric or string type');
  check('karşılaştırma tipleri eşleşmeli', r.thrown && r.match, r.message);

  r = throws(() => eval1('{ "v": 1 / 0 }', 'x'), 'not JSON-safe');
  check('sonsuz sonuç reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "v": reasoningLevel }', 'reasoningLevel').evaluate({}), 'must be a string or number');
  check('nesne girdisi reddedilir', r.thrown && r.match, r.message);

  r = throws(() => R.compileOptionMap('{ "v": reasoningLevel }', 'reasoningLevel').evaluate(undefined), 'must be a string or number');
  check('tanımsız girdi reddedilir', r.thrown && r.match, r.message);

  // Sonuç DONMUŞ: kural sonucu sonradan değiştirilemez.
  const frozen = R.compileOptionMap('{ "a": { "b": 1 } }', 'reasoningLevel').evaluate('x');
  check('sonuç dondurulmuş', Object.isFrozen(frozen) && Object.isFrozen(frozen.a), '');

  // Prototip zehirlenmesi: "__proto__" anahtarı prototipi değiştirmez.
  const poisoned = R.compileOptionMap('{ "__proto__": { "kirli": true } }', 'reasoningLevel').evaluate('x');
  check('__proto__ prototipi değiştirmez', ({}).kirli === undefined, String(({}).kirli));
  check('__proto__ veri olarak taşınır', JSON.stringify(plain(poisoned)) === '{"__proto__":{"kirli":true}}', JSON.stringify(plain(poisoned)));

  // Derleme önbelleği: aynı kaynak aynı derlenmiş nesneyi döndürür.
  const a = R.compileOptionMap('{ "v": 1 }', 'reasoningLevel');
  const b = R.compileOptionMap(' { "v": 1 } ', 'reasoningLevel');
  check('aynı ifade önbellekten gelir', a === b, '');
}

// ── 3. sıralı JSON merge patch ──────────────────────────────────────────────

{
  const base = { keep: 1, nested: { a: 1, b: 2 }, list: [1, 2] };

  const merged = R.mergeObject(base, { nested: { b: 9, c: 3 }, list: [7] });
  check('nesne özyinelemeli birleşir', sameJson(plain(merged), { keep: 1, nested: { a: 1, b: 9, c: 3 }, list: [7] }), '');
  check('taban değişmez', sameJson(plain(base), { keep: 1, nested: { a: 1, b: 2 }, list: [1, 2] }), '');

  const deleted = R.mergeObject(base, { keep: null });
  check('null anahtarı siler', !Object.hasOwn(deleted, 'keep'), Object.keys(deleted).join(','));

  const ordered = R.applyOrderedJsonMergePatches({}, [
    { option: 'reasoningLevel', patch: { thinking: { type: 'adaptive' } } },
    { option: 'maxOutputTokens', patch: { max_tokens: 4096 } },
  ]);
  check('sıralı yamalar birleşir', sameJson(plain(ordered), { thinking: { type: 'adaptive' }, max_tokens: 4096 }), '');

  // ÇAKIŞMA: iki seçenek aynı yolu yazıyor → yapılandırma hatası.
  let r = throws(
    () => R.applyOrderedJsonMergePatches({}, [
      { option: 'reasoningLevel', patch: { a: { b: 1 } } },
      { option: 'maxOutputTokens', patch: { a: 2 } },
    ]),
    'conflicting JSON path',
  );
  check('çakışan yol düşer', r.thrown && r.match && r.name === 'ModelOptionMapError', `${r.name}: ${r.message}`);
  check('çakışma iki seçeneği adlandırır', /reasoningLevel and maxOutputTokens/.test(r.message), r.message);
  check('çakışma yolu $. biçiminde', r.message.includes('$.a'), r.message);

  // Aynı önek ama farklı alt yol çakışmaz.
  r = throws(
    () => R.applyOrderedJsonMergePatches({}, [
      { option: 'a', patch: { x: { p: 1 } } },
      { option: 'b', patch: { y: { q: 2 } } },
    ]),
  );
  check('farklı yollar çakışmaz', !r.thrown, r.message);

  check('collectWrittenPaths derin yaprak döner', sameJson(
    R.collectWrittenPaths({ a: { b: 1 }, c: 2 }),
    [['a', 'b'], ['c']],
  ));
  check('formatPath kökü $ yazar', R.formatPath([]) === '$', R.formatPath([]));
  check('pathsOverlap kardeş yolları ayırır', R.pathsOverlap(['a', 'b'], ['a', 'c']) === false, '');
}

// ── 4. seçenek haritaları ───────────────────────────────────────────────────

{
  const specs = {
    reasoningLevel: {
      values: ['disabled', 'high'],
      map: 'reasoningLevel == "disabled" ? { "thinking": { "type": "disabled" } } : { "thinking": { "type": "adaptive" }, "output_config": { "effort": reasoningLevel } }',
    },
    maxOutputTokens: { max: 8192, map: '{ "max_tokens": maxOutputTokens }' },
  };
  const maps = R.compileOptionMaps(specs);

  const on = plain(maps.apply({ model: 'm' }, { reasoningLevel: 'high', maxOutputTokens: 4096 }));
  check('efor yaması düzgün', sameJson(on, {
    model: 'm',
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
    max_tokens: 4096,
  }), JSON.stringify(on));

  const off = plain(maps.apply({}, { reasoningLevel: 'disabled' }));
  check('disabled dalı output_config yazmaz', sameJson(off, { thinking: { type: 'disabled' } }), JSON.stringify(off));

  let r = throws(() => maps.apply({}, {}), 'reasoningLevel requires an effective value');
  check('katı apply seviyesiz düşer', r.thrown && r.match && r.name === 'ModelOptionMapError', r.message);

  const partial = plain(maps.applyPartial({ model: 'm' }, { maxOutputTokens: 100 }));
  check('applyPartial seçilmeyen seçeneği atlar', sameJson(partial, { model: 'm', max_tokens: 100 }), JSON.stringify(partial));

  const none = plain(maps.applyPartial({ model: 'm' }, {}));
  check('yama yoksa taban kopyası döner', sameJson(none, { model: 'm' }), JSON.stringify(none));

  // İki harita AYNI alanı yazarsa bu yapılandırma hatasıdır.
  const clash = R.compileOptionMaps({
    reasoningLevel: { map: '{ "max_tokens": 1 }' },
    maxOutputTokens: { map: '{ "max_tokens": 2 }' },
  });
  r = throws(() => clash.apply({}, { reasoningLevel: 'high', maxOutputTokens: 2 }), 'conflicting JSON path');
  check('iki harita aynı alanı yazamaz', r.thrown && r.match, r.message);

  // Haritası olmayan spec sessizce no-op.
  const empty = R.compileOptionMaps({});
  check('haritasız spec no-op', sameJson(plain(empty.apply({ a: 1 }, { reasoningLevel: 'x' })), { a: 1 }), '');
  check('haritasız spec bayrakları false', empty.hasReasoningMap === false && empty.hasMaxOutputTokensMap === false, '');
}

// ── 5. kural çözümleme ──────────────────────────────────────────────────────

{
  // Eşleşme TAM olmalı: `glm-5` deseni `glm-50`yu yakalamaz.
  check('desen çapalı (glm-5 ≠ glm-50)', R.matchesRule('glm-5', 'glm-50') === false, '');
  check('desen çapalı (glm-5 = glm-5)', R.matchesRule('glm-5', 'glm-5') === true, '');
  check('model deseni büyük/küçük harf duyarsız', R.matchesRule('.*glm-5.*', 'GLM-5.3', true) === true, '');
  check('model deseni duyarlı modda eşleşmez', R.matchesRule('.*glm-5.*', 'GLM-5.3', false) === false, '');

  check('baseUrl sondaki / atılır', R.normalizeBaseUrl('https://a.example/v1/') === 'https://a.example/v1', R.normalizeBaseUrl('https://a.example/v1/'));
  check('baseUrl sorgu korunur', R.normalizeBaseUrl('https://a.example/v1/?x=1') === 'https://a.example/v1?x=1', R.normalizeBaseUrl('https://a.example/v1/?x=1'));
  check('geçersiz baseUrl undefined', R.normalizeBaseUrl('bu bir url değil') === undefined, String(R.normalizeBaseUrl('bu bir url değil')));

  // Overlay semantiği.
  const ov = R.overlayConfig(
    { a: 1, nested: { x: 1, y: 2 }, arr: [1] },
    { b: 2, nested: { y: 9 }, arr: [2, 3], drop: null },
  );
  check('overlay: tanımsız alan korunur', ov.a === 1, String(ov.a));
  check('overlay: nesne özyinelemeli birleşir', sameJson(plain(ov.nested), { x: 1, y: 9 }), JSON.stringify(ov.nested));
  check('overlay: dizi değeri değiştirir', sameJson(plain(ov.arr), [2, 3]), '');
  check('overlay: null dalı susturur', Object.hasOwn(ov, 'drop') && ov.drop === null, '');
  check('overlay: null önceki değeri null yapar', R.overlayConfig(5, null) === null, String(R.overlayConfig(5, null)));

  // Sıra: model → model-api → provider-site.
  const rules = R.createModelRules([
    { type: 'model', modelMatch: '.*glm.*', config: { properties: { contextWindow: 200000, supportsToolCall: true } } },
    { type: 'model-api', modelMatch: '.*', apiTypeMatch: 'anthropic-messages', config: { properties: { contextWindow: 1000000 } } },
    { type: 'provider-site', modelMatch: '.*glm.*', baseUrlMatch: 'https://z\\.example', config: { properties: { contextWindow: 400000 } } },
  ]);

  const anthropicHit = rules.resolve({ modelId: 'glm-5.3', apiType: 'anthropic-messages', baseUrl: 'https://z.example' });
  check('sıra: model-api modeli ezer', R.contextWindow(anthropicHit) === 400000, String(R.contextWindow(anthropicHit)));
  check('sıra: model kuralı korunan alan', anthropicHit.properties.supportsToolCall === true, '');

  const chatOnly = rules.resolve({ modelId: 'glm-5.3', apiType: 'openai-chat-completions' });
  check('apiType kısıtı uygulanır', R.contextWindow(chatOnly) === 200000, String(R.contextWindow(chatOnly)));

  const noBase = rules.resolve({ modelId: 'glm-5.3', apiType: 'anthropic-messages' });
  check('baseUrl yoksa provider-site uygulanmaz', R.contextWindow(noBase) === 1000000, String(R.contextWindow(noBase)));

  const otherBase = rules.resolve({ modelId: 'glm-5.3', apiType: 'anthropic-messages', baseUrl: 'https://baska.example' });
  check('farklı taban adres kuralı atlar', R.contextWindow(otherBase) === 1000000, String(R.contextWindow(otherBase)));

  // provider-model TAM eşleşme.
  const exact = R.createModelRules([
    { type: 'provider-model', providerId: 'p1', modelId: 'GLM-5.3', config: { properties: { contextWindow: 1234 } } },
  ]);
  check('provider-model tam eşleşme', R.contextWindow(exact.resolve({ providerId: 'p1', modelId: 'GLM-5.3' })) === 1234, '');
  check('provider-model providerId şart', R.contextWindow(exact.resolve({ providerId: 'p2', modelId: 'GLM-5.3' })) === 0, '');
  check('provider-model modelId şart', R.contextWindow(exact.resolve({ providerId: 'p1', modelId: 'glm-5.3' })) === 0, '');

  // template-model.
  const tpl = R.createModelRules([
    { type: 'template-model', templateId: 't1', modelId: 'm', config: { enabled: true, properties: { contextWindow: 4242 } } },
  ]);
  check('template-model eşleşir', R.contextWindow(tpl.resolve({ templateId: 't1', modelId: 'm' })) === 4242, '');
  check('template-model şablon şart', R.contextWindow(tpl.resolve({ templateId: 't2', modelId: 'm' })) === 0, '');

  // composeEffective: yerleşik önce, kullanıcı sonra (kullanıcı kazanır).
  const composed = R.composeEffective(rules, R.createModelRules([
    { type: 'model', modelMatch: '.*glm.*', config: { properties: { contextWindow: 7777 } } },
  ]));
  check('composeEffective kullanıcı kuralı sonra', R.contextWindow(composed.resolve({ modelId: 'glm-5.3' })) === 7777, '');

  // Yapılandırma hataları KURULUŞTA düşer.
  let r = throws(() => R.createModelRules([{ type: 'model', modelMatch: '([', config: {} }]), 'invalid modelMatch pattern');
  check('geçersiz desen kuruluşta düşer', r.thrown && r.match, r.message);

  r = throws(() => R.createModelRules([{ type: 'model', config: {} }]), 'needs a modelMatch pattern');
  check('desensiz kural kuruluşta düşer', r.thrown && r.match, r.message);

  r = throws(() => R.createModelRules([{ type: 'provider-model', providerId: 'p', config: {} }]), 'needs providerId and modelId');
  check('eksik tam kural alanı düşer', r.thrown && r.match, r.message);

  check('boş kural listesi boş config', sameJson(plain(R.createModelRules([]).resolve({})), {}), '');
  check('bozuk girdi boş kural listesi', R.createModelRules(null).rules().length === 0, '');
}

// ── 6. varsayılan kural seti (providers/model-rules.json) ───────────────────

{
  const file = path.join(appDir, 'providers', 'model-rules.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  check('kural dosyası sürümlü', raw.schemaVersion === 1, String(raw.schemaVersion));
  // Temiz reMona kural seti: 12 reMona model kuralı + 4 model-api (protokol efor haritası) = 16.
  const kindCount = (t) => raw.rules.filter((r) => r.type === t).length;
  check('kural sayısı 16', Array.isArray(raw.rules) && raw.rules.length === 16, String(raw.rules && raw.rules.length));
  check('kural dağılımı 12/4/0', kindCount('model') === 12 && kindCount('model-api') === 4 && kindCount('provider-site') === 0,
    kindCount('model') + '/' + kindCount('model-api') + '/' + kindCount('provider-site'));
  // Catch-all `.*` model kuralı alınmaz: bilinmeyen modelde uydurma bağlam olmaz.
  check('catch-all kural yok (.* ilk kural değil)', !raw.rules.some((r) => r.type === 'model' && r.modelMatch === '.*'),
    String(raw.rules[0] && raw.rules[0].modelMatch));

  // Her kuralın config'i ve bir eşleşme anahtarı var.
  const broken = raw.rules.filter((rule) => !rule.config || typeof rule.config !== 'object'
    || (rule.modelMatch === undefined && rule.modelId === undefined));
  check('her kuralın config ve anahtarı var', broken.length === 0, broken.length ? `bozuk: ${broken.length}` : '');

  // Yerleşik kural kümesi derlenebiliyor (map ifadeleri dahil).
  let r = throws(() => {
    const engine = R.createModelRules(raw.rules);
    const spec = engine.resolve({ modelId: 'remona-pro', apiType: 'anthropic-messages', baseUrl: 'https://remona.net/api/anthropic' });
    R.compileOptionMaps(spec.optionSpecs);
  });
  check('yerleşik kurallar derlenir', !r.thrown, r.message);

  // remona-pro yeteneği.
  const pro = R.resolveModelSpec({ id: 'remona-platform', baseUrl: 'https://remona.net/api/anthropic' }, 'remona-pro');
  check('remona-pro bağlamı 1M', R.contextWindow(pro) === 1000000, String(R.contextWindow(pro)));
  check('remona-pro efor seviyeleri', sameJson(R.effortValues(pro), ['low', 'high', 'max']), R.effortValues(pro).join(','));
  check('remona-pro efor metası', sameJson(R.effortMeta(pro), { supported: true, levels: ['low', 'high', 'max'] }), '');
  check('remona-pro çıktı tavanı 128K', R.maxOutputTokensOf(pro) === 128000, String(R.maxOutputTokensOf(pro)));

  const caps = R.capabilitiesFor(pro);
  check('yetenek: araç çağırma engellenmiyor', caps.tools !== false, String(caps.tools));
  check('yetenek: görsel yok', caps.vision === false, String(caps.vision));
  check('yetenek: context taşınır', caps.context === 1000000, String(caps.context));
  check('yetenek: reasoning açık', caps.reasoning === true, String(caps.reasoning));

  // anthropic-messages haritası: efor → thinking + output_config.
  const onPatch = plain(R.effortFor({ id: 'remona-platform', baseUrl: 'https://remona.net/api/anthropic' }, 'remona-pro', 'high'));
  check('anthropic efor yaması (high)', sameJson(onPatch, {
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
  }), JSON.stringify(onPatch));

  const offPatch = plain(R.effortFor({ id: 'remona-platform', baseUrl: 'https://remona.net/api/anthropic' }, 'remona-reason', 'disabled'));
  check('anthropic efor yaması (disabled)', sameJson(offPatch, { thinking: { type: 'disabled' } }), JSON.stringify(offPatch));
  check('disabled dalı output_config taşımaz', !Object.hasOwn(offPatch, 'output_config'), Object.keys(offPatch).join(','));

  const enabledPatch = plain(R.effortFor({ id: 'remona-platform', baseUrl: 'https://remona.net/api/anthropic' }, 'remona-lite', 'enabled'));
  check('enabled seviyesi high olur', enabledPatch.output_config && enabledPatch.output_config.effort === 'high', JSON.stringify(enabledPatch));

  // chat-completions haritası: efor → reasoning_effort.
  const chatPatch = plain(R.effortFor({ id: 'remona-platform', baseUrl: 'https://remona.net/v1' }, 'remona-pro', 'max'));
  check('chat efor yaması reasoning_effort', sameJson(chatPatch, { reasoning_effort: 'max' }), JSON.stringify(chatPatch));

  // remona-vision: görsel/pdf/json şema + 1M.
  const vis = R.resolveModelSpec({ id: 'remona-platform', baseUrl: 'https://remona.net/v1' }, 'remona-vision');
  const visCaps = R.capabilitiesFor(vis);
  check('remona-vision: bağlam 1M', visCaps.context === 1000000, String(visCaps.context));
  check('remona-vision: görsel var', visCaps.vision === true, String(visCaps.vision));
  check('remona-vision: pdf var', visCaps.pdf === true, String(visCaps.pdf));
  check('remona-vision: json şema var', visCaps.structuredOutput === true, String(visCaps.structuredOutput));

  // ── aile tavanları ───────────────────────────────────────────────────
  const fam = (baseUrl, id) => R.capabilitiesFor(R.resolveModelSpec({ id: 'p', baseUrl }, id));
  const BASE_A = 'https://remona.net/api/anthropic';
  const BASE_V = 'https://remona.net/v1';

  check('remona-free bağlamı 131072 / 16384 çıktı',
    fam(BASE_V, 'remona-free').context === 131072
      && R.maxOutputTokensOf(R.resolveModelSpec({ id: 'p', baseUrl: BASE_V }, 'remona-free')) === 16384, '');
  check('remona-lite bağlamı 131072 / 32768 çıktı',
    fam(BASE_V, 'remona-lite').context === 131072
      && R.maxOutputTokensOf(R.resolveModelSpec({ id: 'p', baseUrl: BASE_V }, 'remona-lite')) === 32768, '');
  check('remona-fast bağlamı 262144 / 65536 çıktı',
    fam(BASE_V, 'remona-fast').context === 262144
      && R.maxOutputTokensOf(R.resolveModelSpec({ id: 'p', baseUrl: BASE_V }, 'remona-fast')) === 65536, '');
  check('remona-vision-fast görsel + 262144 / 32768 çıktı',
    fam(BASE_V, 'remona-vision-fast').vision === true
      && R.maxOutputTokensOf(R.resolveModelSpec({ id: 'p', baseUrl: BASE_V }, 'remona-vision-fast')) === 32768, '');
  check('remona-pro-v1 alias 1M/128K',
    fam(BASE_V, 'remona-pro-v1').context === 1000000
      && R.maxOutputTokensOf(R.resolveModelSpec({ id: 'p', baseUrl: BASE_V }, 'remona-pro-v1')) === 128000, '');
  check('remona-code bağlamı 400000', fam(BASE_V, 'remona-code').context === 400000, String(fam(BASE_V, 'remona-code').context));
  check('remona-max bağlamı 1050000', fam(BASE_V, 'remona-max').context === 1050000, String(fam(BASE_V, 'remona-max').context));
  check('remona-ultra görsel + 1M/64K',
    fam(BASE_A, 'remona-ultra').vision === true && fam(BASE_A, 'remona-ultra').context === 1000000
      && R.maxOutputTokensOf(R.resolveModelSpec({ id: 'p', baseUrl: BASE_A }, 'remona-ultra')) === 64000, '');

  // Eşleşmeyen model: kural yok → nötr yetenek, uydurma yok.
  const unknown = R.resolveModelSpec({ id: 'x', baseUrl: 'https://api.example/v1' }, 'ozel-model-1');
  check('bilinmeyen modelde bağlam 0', R.contextWindow(unknown) === 0, String(R.contextWindow(unknown)));
  const stranger = R.resolveModelSpec({ id: 'x', baseUrl: 'https://api.example/v1' }, 'benim-ozel-modelim');
  check('aile dışı modelde de bağlam 0 (catch-all yok)', R.contextWindow(stranger) === 0, String(R.contextWindow(stranger)));
  check('bilinmeyen modelde efor metası null', R.effortMeta(unknown) === null, String(R.effortMeta(unknown)));
  check('bilinmeyen modelde yetenek null', R.capabilitiesFor(unknown).vision === null, String(R.capabilitiesFor(unknown).vision));

  // Boş seviye → yama istenmez.
  check('seviyesiz efor yaması yok', R.effortFor({ id: 'z', baseUrl: BASE_A }, 'remona-pro', '') === null, '');

  // İLAN EDİLMEYEN model/seviye için yama YOK — 400 korumasının dayanağı.
  check('ilan edilmeyen modelde yama yok', R.effortForDeclared({ apiType: 'anthropic-messages' }, 'remona-free', 'high') === null, '');
  check('ilan edilmeyen seviyede yama yok', R.effortForDeclared({ apiType: 'anthropic-messages' }, 'remona-pro', 'medium') === null, '');
  check('ilan edilen seviyede yama var', sameJson(plain(R.effortForDeclared({ apiType: 'anthropic-messages' }, 'remona-pro', 'high')), { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } }), '');
  check('disabled ilan edilen seviye', sameJson(plain(R.effortForDeclared({ apiType: 'anthropic-messages' }, 'remona-lite', 'disabled')), { thinking: { type: 'disabled' } }), '');
}

// ── 7. protokol çıkarımı ────────────────────────────────────────────────────

{
  check('apiType: açık alan kazanır', R.apiTypeFor({ apiType: 'openai-responses' }) === 'openai-responses', '');
  check('apiType: /api/anthropic yolundan', R.apiTypeFor({ baseUrl: 'https://remona.net/api/anthropic' }) === 'anthropic-messages', '');
  check('apiType: /responses yolundan', R.apiTypeFor({ baseUrl: 'https://api.example.com/v1/responses' }) === 'openai-responses', '');
  check('apiType: varsayılan chat', R.apiTypeFor({ baseUrl: 'https://remona.net/v1' }) === 'openai-chat-completions', '');
  check('apiType: boş kayıt chat', R.apiTypeFor(null) === 'openai-chat-completions', '');

  const q = R.queryFor({ id: 'p', baseUrl: 'https://remona.net/api/anthropic' }, 'remona-pro');
  check('queryFor alanları', q.providerId === 'p' && q.modelId === 'remona-pro' && q.apiType === 'anthropic-messages', JSON.stringify(q));
}

// ── 8. kablolama (kaynak düzeyi) ────────────────────────────────────────────

{
  const gw = fs.readFileSync(path.join(appDir, 'providers', 'gateway.js'), 'utf8');
  check('gateway: kural motorunu yükler', gw.includes("require('./model-rules')"), '');
  check('gateway: efor yedeği kurar', gw.includes('modelRules.effortMeta'), '');
  check('gateway: bağlam yedeği kurar', gw.includes('modelRules.contextWindow'), '');

  const an = fs.readFileSync(path.join(appDir, 'providers', 'anthropic.js'), 'utf8');
  check('anthropic: kural motorunu yükler', an.includes("require('./model-rules')"), '');
  check('anthropic: efor yamasını uygular', an.includes('modelRules.effortFor') || an.includes('modelRules.effortPatch'), '');
  check('anthropic: yama SEVİYE İLANINA bağlı (400 koruması)', an.includes('modelRules.effortForDeclared'), '');
  // Mevcut Claude yolu (thinking + budget_tokens) korunmalı: kural onu EZMEMELİ.
  check('anthropic: Claude thinking yolu korunur', an.includes("budget_tokens"), '');
  check('anthropic: yama yalnız thinking yokken', /!out\.thinking|out\.thinking === undefined/.test(an), '');
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== modelrules-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
