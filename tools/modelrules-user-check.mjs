// reMona — KULLANICI kural katmanı kapısı (ZCode `manual-provider-model`).
//
// Neyi ölçer:
//   · `mset`/`ctx` → kural `config` eşlemesi (yalnız bildirilen alanlar),
//   · katman sırası: yerleşik → arayüz (türetilen) → kullanıcı dosyası,
//   · dosya okuma/yazma: bozuk dosya düşmez, atomik yazma, geçersiz kural reddi,
//   · motor entegrasyonu: `resolveModelSpec` kullanıcı katmanını görür.
//
// Tüm yazma testleri GEÇİCİ bir ev dizininde koşar (`~/.remona` kirlenmez);
// gerçek ev dizinine hiçbir şey yazılmaz.
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const R = require(path.join(appDir, 'providers', 'model-rules.js'));
const U = require(path.join(appDir, 'providers', 'model-rules-user.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── geçici ev dizini ───────────────────────────────────────────────────────
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-rules-'));
const rulesFile = U.userRulesPath(home);

// ── 1. mset → kural config eşlemesi ────────────────────────────────────────
{
  const cfg = U.ruleConfigFromModelSettings({
    ctx: 8192,
    inputs: { image: false, video: true, pdf: false },
    caps: { structured: true, webSearch: true, midSystem: false },
    levels: ['Low', 'HIGH', 'low', ' high ', 'xhigh'],
    maxOut: 4096,
  }, 0);
  check('config: contextWindow taşınır', cfg.properties && cfg.properties.contextWindow === 8192);
  check('config: görsel kapalı taşınır', cfg.properties.inputFormat.supportsImage === false);
  check('config: video açık taşınır', cfg.properties.inputFormat.supportsVideo === true);
  check('config: PDF kapalı taşınır', cfg.properties.inputFormat.supportsPdf === false);
  check('config: yapılandırılmış çıktı bayrağı', cfg.properties.supportsJsonSchemaOutput === true);
  check('config: yerleşik arama bayrağı', cfg.properties.supportsNativeWebSearch === true);
  check('config: midSystem false YAZILMAZ', cfg.properties.supportsMidConversationSystem === undefined);
  check('config: seviyeler küçük harf + tekrarsız', JSON.stringify(cfg.optionSpecs.reasoningLevel.values) === JSON.stringify(['low', 'high', 'xhigh']));
  check('config: en çok çıktı token', cfg.optionSpecs.maxOutputTokens.max === 4096);
}

// Üç durumlu sözleşme: bildirilmeyen alan YAZILMAZ (uydurma yasak).
{
  const cfg = U.ruleConfigFromModelSettings({}, 0);
  check('config: boş mset → boş config', Object.keys(cfg).length === 0);
  const onlyCtx = U.ruleConfigFromModelSettings({}, 200000);
  check('config: yalnız ctx verilirse pencere yazılır', onlyCtx.properties.contextWindow === 200000);
  check('config: ctx yoksa inputFormat da yok', onlyCtx.properties.inputFormat === undefined);
  const noImage = U.ruleConfigFromModelSettings({ inputs: { video: false } }, 0);
  check('config: yalnız video bildirilirse görsel yazılmaz', noImage.properties.inputFormat.supportsImage === undefined);
}

// Sınırlar: anlamsız değerler kurala girmez (store.js/gateway.js eşikleri).
{
  const tiny = U.ruleConfigFromModelSettings({ ctx: 100 }, 0);
  check('sınır: 100 token bağlam yazılmaz', tiny.properties === undefined);
  const huge = U.ruleConfigFromModelSettings({ ctx: 2e9 }, 0);
  check('sınır: 2e9 token bağlam yazılmaz', huge.properties === undefined);
  const maxOut = U.ruleConfigFromModelSettings({ maxOut: 5e6 }, 0);
  check('sınır: 5M çıktı sınırı yazılmaz', maxOut.optionSpecs === undefined);
  const many = U.ruleConfigFromModelSettings({ levels: Array.from({ length: 30 }, (_, i) => 'lv' + i) }, 0);
  check('sınır: seviye listesi 12 ile kırpılır', many.optionSpecs.reasoningLevel.values.length === 12);
  const long = U.ruleConfigFromModelSettings({ levels: ['x'.repeat(60)] }, 0);
  check('sınır: seviye 24 karaktere kırpılır', long.optionSpecs.reasoningLevel.values[0].length === 24);
}

// ── 2. model → kural (türetme) ─────────────────────────────────────────────
{
  const rule = U.ruleFromModelSettings('p1', 'remona-pro', { ctx: 200000 }, 0);
  check('türetme: tip manual-provider-model', rule.type === 'manual-provider-model');
  check('türetme: sağlayıcı + model kimliği', rule.providerId === 'p1' && rule.modelId === 'remona-pro');
  check('türetme: bildirilecek alan yoksa null', U.ruleFromModelSettings('p1', 'm', {}, 0) === null);
  check('türetme: kimliksiz model null', U.ruleFromModelSettings('', 'm', { ctx: 8192 }, 0) === null);
  const list = U.derivedRulesFromProviders([
    { id: 'p1', models: [{ id: 'a', mset: { ctx: 8192 } }, { id: 'b' }, { id: 'c', ctx: 32000 }] },
    { id: 'p2', models: [{ id: 'a', mset: { inputs: { image: false } } }] },
    null,
  ]);
  // Üç model bildirim taşıyor: p1/a (mset.ctx), p1/c (model düzeyi ctx),
  // p2/a (mset.inputs). p1/b hiçbir şey bildirmiyor → kural üretilmez.
  check('türetme: yalnız bildirim taşıyan modeller', list.length === 3, JSON.stringify(list.map((r) => r.modelId)));
  check('türetme: bildirimsiz model atlanır', !list.some((r) => r.modelId === 'b'));
  check('türetme: model düzeyi ctx kullanılır', list.some((r) => r.modelId === 'c'));
  check('türetme: bozuk sağlayıcı kaydı düşürmez', list.every((r) => r.type === 'manual-provider-model'));
}

// ── 3. dosya okuma/yazma ───────────────────────────────────────────────────
{
  const missing = U.readRulesFile(home);
  check('dosya yoksa hata DEĞİL', missing.ok === true && missing.exists === false);
  check('dosya yolu ~/.remona altında', /[\\/]\.remona[\\/]model-rules\.json$/.test(missing.path), missing.path);

  const w = U.writeRulesFile([{ type: 'model', modelMatch: '.*glm-5.*', config: { properties: { contextWindow: 8192 } } }], home);
  check('yazma başarılı', w.ok === true && w.written === 1);
  check('geçici dosya kalmadı', !fs.existsSync(rulesFile + '.tmp'));
  const back = U.readRulesFile(home);
  check('geri okuma: kural sayısı', back.ok === true && back.rules.length === 1);
  check('geri okuma: sürüm yazıldı', back.version === 1);
  check('geri okuma: içerik korunur', back.rules[0].config.properties.contextWindow === 8192);
}

// Bozuk dosya katmanı düşürmez; hata döner.
{
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-rules-bad-'));
  const badFile = U.userRulesPath(bad);
  fs.mkdirSync(path.dirname(badFile), { recursive: true });
  fs.writeFileSync(badFile, '{ bozuk json', 'utf8');
  const r = U.readRulesFile(bad);
  check('bozuk JSON ok:false döner', r.ok === false);
  check('bozuk JSON hatayı söyler', /geçersiz JSON/.test(r.error || ''), r.error);
  check('bozuk JSON kural döndürmez', r.rules.length === 0);

  const st = U.install([], bad);
  check('bozuk dosya kurulumu düşürmez', !!st && st.file === 0);
  check('bozuk dosya durumda raporlanır', (st.errors || []).length > 0);
  check('bozuk dosya: yerleşik kurallar yine yüklü', R.effectiveRules().rules().length > 0);
}

// Beklenmeyen biçim (dizi/rules yok) da hata döner ama düşmez.
{
  const weird = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-rules-weird-'));
  const wf = U.userRulesPath(weird);
  fs.mkdirSync(path.dirname(wf), { recursive: true });
  fs.writeFileSync(wf, JSON.stringify({ nope: 1 }), 'utf8');
  const r = U.readRulesFile(weird);
  check('biçim hatası ok:false', r.ok === false && /rules/.test(r.error || ''));
}

// ── 4. kural doğrulama (tek tek) ───────────────────────────────────────────
{
  const norm = U.normalizeRuleList([
    { type: 'model', modelMatch: '.*a.*', config: {} },
    { type: 'model' },                                  // modelMatch yok → reddet
    null,                                                // nesne değil
    { type: 'bilinmeyen-tip', config: {} },               // tip yok → reddet
    { type: 'manual-provider-model', providerId: 'p', modelId: 'm', config: { properties: { contextWindow: 8192 } } },
  ]);
  check('doğrulama: geçerli kurallar korunur', norm.rules.length === 2, JSON.stringify(norm.rules.map((r) => r.type)));
  check('doğrulama: reddedilenler raporlanır', norm.errors.length === 3, JSON.stringify(norm.errors));
  const w = U.writeRulesFile([{ type: 'model' }], home);
  check('geçersiz kural dosyaya YAZILMAZ', w.ok === false && /geçersiz kural/.test(w.error || ''));
  const after = U.readRulesFile(home);
  check('geçersiz yazma önceki dosyayı bozmaz', after.ok === true && after.rules.length === 1);
}

// ── 5. katman sırası ve motor entegrasyonu ─────────────────────────────────
// Yerleşik pencere değeri bölüm 6'da da ölçüt olduğu için dışarıda tutulur.
let baseCtx = 0;
{
  // Temiz taban: kullanıcı katmanı yokken yerleşik kural geçerli.
  R.setUserRules([]);
  const pro = { id: 'p_pro', baseUrl: 'https://remona.net/v1', preset: 'remona-platform' };
  const base = R.resolveModelSpec(pro, 'remona-pro');
  baseCtx = R.contextWindow(base);
  check('taban: yerleşik kural bağlam penceresi verir', baseCtx >= 1024, baseCtx);

  // Arayüzden türetilen kural yerleşiği EZER.
  const derived = [U.ruleFromModelSettings('p_pro', 'remona-pro', { ctx: 8192 }, 0)];
  const inst = R.setUserRules(derived, { derived: 1, file: 0 });
  check('kurulum: kullanıcı kuralı kabul edildi', inst.user === 1);
  const spec1 = R.resolveModelSpec(pro, 'remona-pro');
  check('katman: arayüz değeri yerleşiği ezer', R.contextWindow(spec1) === 8192, R.contextWindow(spec1));

  // Kullanıcı DOSYASI arayüzden türetileni de ezer (son katman).
  const fileRule = { type: 'manual-provider-model', providerId: 'p_pro', modelId: 'remona-pro', config: { properties: { contextWindow: 32000 } } };
  U.writeRulesFile([fileRule], home);
  const st = U.install([{ id: 'p_pro', models: [{ id: 'remona-pro', mset: { ctx: 8192 } }] }], home);
  check('kurulum: türetilen + dosya birlikte', st.derived === 1 && st.file === 1, JSON.stringify(st));
  const spec2 = R.resolveModelSpec(pro, 'remona-pro');
  check('katman: dosya kuralı türetileni ezer', R.contextWindow(spec2) === 32000, R.contextWindow(spec2));

  // Aynı kural BAŞKA modeli etkilemez (kimlik eşleşmesi tam).
  const other = R.resolveModelSpec(pro, 'remona-fast');
  check('katman: başka model etkilenmez', R.contextWindow(other) === 262144, R.contextWindow(other));

  // Yetenek katmanı kuralı görür: görsel kapalı kural → capabilities.vision false.
  U.writeRulesFile([{
    type: 'manual-provider-model', providerId: 'p_pro', modelId: 'remona-pro',
    config: { properties: { inputFormat: { supportsImage: false }, contextWindow: 16000 } },
  }], home);
  U.install([], home);
  const C = require(path.join(appDir, 'providers', 'capabilities.js'));
  const caps = C.normalizeCapabilities({ id: 'remona-pro' }, null, R.resolveModelSpec(pro, 'remona-pro'));
  check('yetenek: kural görseli kapatır', caps.vision === false, JSON.stringify(caps));
  check('yetenek: kural görsel kapısını kapatır', C.acceptsImages(caps) === false);
  check('yetenek: kural bağlamı yeteneğe taşınır', caps.context === 16000, caps.context);
  // Yerleşik kural bu modelde `supportsToolCall` ilan edebilir; ölçüt "kapı
  // AÇIK mı" — bildirim yoksa da açıktır (uydurma yasak), varsa değeri neyse o.
  check('yetenek: tools kapısı açık', C.toolsAllowed(caps) === true, JSON.stringify(caps));
}

// ── 6. bozuk kural katmanı düşürmez ────────────────────────────────────────
{
  R.setUserRules([]);
  const before = R.effectiveRules().rules().length;
  const r = R.setUserRules([{ type: 'model' }, { type: 'yok' }], { derived: 0, file: 2 });
  check('kurulum: bozuk kurallar reddedilir', r.user === 0 && r.rejected === 2, JSON.stringify(r));
  check('kurulum: yerleşik sayı korunur', r.builtin === before);
  check('kurulum: katman boş → çözüm yine çalışır', R.contextWindow(R.resolveModelSpec({ id: 'x' }, 'remona-pro')) === baseCtx);
}

// ── 7. dosya katmanı yokken davranış Faz 0 ile aynı ────────────────────────
{
  R.setUserRules([]);
  const spec = R.resolveModelSpec({ id: 'p' }, 'bilinmeyen-model-xyz');
  // Bilinmeyen modeli yalnız protokol düzeyi kurallar eşler (gövde eşlemesi);
  // bunlar YETENEK iddia etmez — `properties` yoksa model hakkında konuşulmuyor.
  check('kural yok: bilinmeyen model yetenek iddia etmez', !spec.properties, JSON.stringify(spec.properties));
}

// ── temizlik ───────────────────────────────────────────────────────────────
R.setUserRules([]);
try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* geçici dizin: kilitli olabilir */ }

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== modelrules-user-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
