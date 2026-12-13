#!/usr/bin/env node
// effort-chip-check.mjs — "Düşünme eforu"nun TEK yüzeyde yaşadığını doğrular.
//
// TARİHÇE: besteci çubuğunda ayrı bir efor çipi (#btnEffort: beyin ikonu +
// `.eff-bar`) ve ona bağlı ayrı metin listesi (#effortMenu) vardı; aynı seçim
// çalıştırma menüsündeki kaydırıcıda da durduğu için ekranda İKİ efor
// görünüyordu. Çip kaldırıldı — efor artık besteci çipinin İÇİNDEKİ ölçer
// (#runCfgEffort: seviye adı + dikey çubuk) + çalıştırma menüsündeki kaydırıcı
// (#rcEffortSlider) ile tek yüzeydir.
//
// Denetlenenler:
//   1) index.html: çip/menü YOK; ölçer çalıştırma çipinin içinde, kaydırıcı menüde
//   2) app.js: ayrı çip kodu YOK; `renderEffortSurfaces` iki yüzeyi tek yerden
//      tazeler; merdiven MODEL METASINDAN (`effortLadder`) gelir; tek yazma yolu
//      setEffort(); bildirilmeyen seçim SİLİNMEZ (istekte gönderilmez); Ctrl+T durur
//   3) styles.css: çip/menü kuralları YOK, ölçer + kaydırıcı kuralları VAR,
//      token dışı sabit renk yok (Tasarım Sistemi kuralı)
//   4) canlı testler (integration-check, agentload-check) yeni seçicileri kullanıyor
//   5) DESIGN.md tek yüzeyi tarif ediyor (belge-kod sözleşmesi)
//   6) Zen kayıtları + diyalog/telefon senkronu (çipten BAĞIMSIZ sözleşmeler)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require_ = createRequire(import.meta.url);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

// Windows'ta CRLF: çok satırlı eşleşmelerin satır sonuna takılmaması için
// kaynaklar \n'e normalize edilir.
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const html = read(path.join(root, 'renderer', 'index.html'));
const appSrc = read(path.join(root, 'renderer', 'app.js'));
const css = read(path.join(root, 'renderer', 'styles.css'));
const design = read(path.join(root, 'renderer', 'DESIGN.md'));

// ── 1) işaretleme: TEK yüzey ────────────────────────────────────────────
console.log('— index.html (tek yüzey) —');
ok(!/id="btnEffort"|id="effortMenu"|effort-chip|eff-bar|id="effortNote"/.test(html),
   'ayrı efor çipi/menüsü işaretlemeden KALDIRILDI (sağdaki eski yüzey)');
ok(/id="runCfgEffort" class="runcfg-effort" hidden/.test(html),
   'ölçer: besteci çipinin içinde #runCfgEffort (seviye adı + çubuk)');
ok(/id="runCfgEffortLabel"/.test(html) && /id="runCfgEffortFill"/.test(html),
   'ölçer etiketi + dolgusu ayrı düğümler (JS yazar)');
// Ölçer çalıştırma çipinin İÇİNDE olmalı: kendi başına bir çip değil.
ok(html.indexOf('id="btnRunCfg"') < html.indexOf('id="runCfgEffort"') &&
   html.indexOf('id="runCfgEffort"') < html.indexOf('id="runCfgMenu"'),
   'ölçer #btnRunCfg içinde (ayrı çip değil)');
ok(/id="rcEffortSlider" class="rc-slider" role="slider"/.test(html),
   'seçim: çalıştırma menüsündeki kaydırıcı (role=slider)');
ok(/id="rcEffortNote" class="rc-note dim"/.test(html), 'kaydırıcının açıklama notu (#rcEffortNote)');
ok(!/rc-effort-row|rc-effort-list/.test(html) && !/rc-effort-row/.test(appSrc),
   'eski efor satır listesi yok — kaydırıcı tek seçim yüzeyi');
ok(!/id="inEffort"/.test(html), 'eski #inEffort kaldırıldı');
ok(/title="Çalıştırma ayarları — model · efor · arama/.test(html), 'çalıştırma çipi başlığı eforu sayar');
// Ayarlar'daki efor varsayılanı da sabit liste taşımamalı (app.js toplar).
const effortDefault = html.slice(html.indexOf('id="inEffortDefault"'),
  html.indexOf('</select>', html.indexOf('id="inEffortDefault"')));
ok(/<option value="">\(model varsayılanı\)<\/option>/.test(effortDefault) &&
   !/value="low"/.test(effortDefault),
   'Ayarlar efor varsayılanı: yalnız kabuk (seçenekler app.js fillEffortDefault)');

// ── 2) canlı testler yeni seçicileri kullanıyor ─────────────────────────
console.log('— canlı test uyumu —');
const live = read(path.join(root, 'tools', 'integration-check.mjs'));
ok(/querySelector\('#btnRunCfg'\)\.click\(\)/.test(live), 'canlı test birleşik menüyü açıyor');
ok(/querySelector\('#rcEffortSlider'\)/.test(live), 'canlı test efor kaydırıcısını kullanıyor');
ok(/key: 'End'/.test(live), 'canlı test kaydırıcıda son seviyeye gidiyor (klavye yolu)');
ok(!/#btnEffort|#effortMenu/.test(live), 'canlı testte kaldırılan çip seçicisi kalmadı');
ok(!/#inEffort/.test(live), 'canlı testte ölü #inEffort seçicisi kalmadı');

// ── 3) app.js ───────────────────────────────────────────────────────────
console.log('— app.js —');
ok(!/#btnEffort|#effortMenu|effortChip|renderEffortMenu|closeEffortMenu|onEffortListKey|EFFORT_BAR_STEPS/.test(appSrc),
   'ayrı çip/menü kodu YOK (tek yüzey sözleşmesi)');
ok(/function renderEffortSurfaces\(view\) \{[\s\S]{0,200}renderRunCfgEffort\(view\);[\s\S]{0,120}renderRunCfgEffortBadge\(view\);/.test(appSrc),
   'renderEffortSurfaces: ölçer + kaydırıcı TEK yerden tazelenir');
ok(/function renderRunCfgEffortBadge\(chat\)/.test(appSrc) &&
   /if \(at < 0\) \{\n\s+wrap\.hidden = true;/.test(appSrc),
   'ölçer "otomatik"te gizlenir (seçim yoksa gösterilecek seviye yok)');
ok(/renderModels\(\);\n\s+renderEffortSurfaces\(view\);/.test(appSrc), 'renderChat efor yüzeylerini tazeliyor');
ok(!/renderEffortMeter|rc-wave|inEffort'/.test(appSrc), 'dalga ölçeri kod kalıntısı yok');
ok(/function setEffort\(v\)/.test(appSrc), 'setEffort() tek yazma yolu');
ok(!appSrc.includes("$('#inEffort')"), '$("#inEffort") bağlantısı kalmamış');
// Merdiven: sabit dörtlü liste DEĞİL — model metası, yoksa yedek merdiven.
ok(/function effortLadder\(meta\)/.test(appSrc), 'effortLadder(meta): kaydırıcı merdiveni tek kaynaktan');
ok(/if \(meta\.supported === false\) return \[\];/.test(appSrc), 'efor bildirmeyen modelde merdiven boş');
ok(/Array\.isArray\(meta\.levels\) && meta\.levels\.length\) return meta\.levels\.slice\(0, EFFORT_MAX\)/.test(appSrc),
   'uç liste bildirdiyse merdiven ODUR (xhigh/medium dahil)');
ok(/const EFFORT_FALLBACK = \['low', 'medium', 'high', 'xhigh', 'max'\];/.test(appSrc),
   'bilinen eforlar yedek merdiven: orta + çok yüksek dahil (uç liste vermezse)');
ok(/xhigh: 'çok yüksek'/.test(appSrc), 'xhigh gibi seviyelerin Türkçe etiketi var');
ok(/function effortTitleLabel\(v\)/.test(appSrc) && /return EFFORT_LABELS\[v\] \|\| v;/.test(appSrc),
   'tanınmayan seviye ham adıyla görünür (kaybolmaz)');
ok(/function normEffort\(v\)/.test(appSrc) && /    return normEffort\(v\);\n  \}/.test(appSrc),
   'pickEffort jetonu normalize eder ama bilinmeyen seviyeyi ATMAZ');
// Kaydırıcının kendi konsolu: değer adı + ARIA, tek yazma yolu.
ok(/const val = \$\('#rcEffortVal'\);/.test(appSrc) && /effortTitleLabel\(want\)/.test(appSrc),
   'kaydırıcı değer adını (#rcEffortVal) başlık biçiminde yazar');
ok(/box\.setAttribute\('aria-valuetext', want \? effortTitleLabel\(want\) : 'Otomatik'\)/.test(appSrc),
   'kaydırıcı ARIA değeri "Otomatik" ile son seviye arasında');
ok(/meta\.supported === false\n\s+\? 'Bu model düşünme eforu bildirmiyor\.'/.test(appSrc),
   '#rcEffortNote eforu OLMAYAN modeli açıklar (kilitli satır kavramı yok)');
ok(/Seçili efor \(' \+ effortLabel\(chosen\) \+ '\) bu modelin bildirdiği seviyelerde yok/.test(appSrc),
   '#rcEffortNote: bildirilmeyen seçimi de notla açıklar');
// Seçim SİLİNMEZ: kullanıcının tercihi (Ayarlar varsayılanı dahil) bir model
// yüzünden yok edilmez — istek efor alanı olmadan gider.
ok(/function effectiveEffort\(chat\) \{/.test(appSrc),
   'effectiveEffort(chat): istek için geçerli efor tek noktadan süzülür');
ok(/return effortOptionSupported\(effortMetaFor\((?:pickModel\(chat\)|modelId)\), v\) \? v : '';/.test(appSrc),
   'bildirilmeyen seviye istekte GÖNDERİLMEZ (boş döner)');
ok(/const chosen = pickEffort\(view\);\n\s+const want = chosen && effortOptionSupported\(meta, chosen\) \? chosen : '';/.test(appSrc),
   'kaydırıcı seçimi kırpar, kaydı DEĞİŞTİRMEZ');
ok(!/state\.config\.effort = '';/.test(appSrc),
   'bir modelin desteklememesi Ayarlar varsayılanını silmez');
ok(!/Seçili efor bu modelde yok — varsayılana alındı/.test(appSrc),
   'seçim sessizce varsayılana çekilmiyor (not ile açıklanır)');
ok(/const lv = effectiveEffort\(chat\);/.test(appSrc) && /const effort = effectiveEffort\(chat\);/.test(appSrc),
   'sohbet + ajan istek yolları etkin eforu taşır');
// Efor kararı AÇIK GÖRÜNÜMÜN modeline bakar (pickModel() = aktif sohbet ya da
// taslak): başlamış sohbette kendi modeli, taze görünümde son seçilen.
ok(/effortOptionSupported\(effortMetaFor\(pickModel\(c\)\), v\)/.test(appSrc), 'setEffort desteklenmeyeni reddeder');
ok(/\(\) => setEffort\(k\), 'efor reasoning düşünme'/.test(appSrc), 'komut paleti aynı yolu kullanıyor');
ok(/const ladder = effortLadder\(effortMetaFor\(pickModel\(\)\)\);\n\s+for \(const k of \[''\]\.concat\(ladder\)\)/.test(appSrc),
   'komut paleti efor bölümü de model merdiveninden');
// Kısayol: Ctrl+T eforu döndürür ve yazma yolunu paylaşır.
ok(/function cycleEffort\(\)/.test(appSrc) && /e\.key\.toLowerCase\(\) === 't'\) \{[\s\S]{0,120}cycleEffort\(\);/.test(appSrc),
   'Ctrl+T eforu döndürür (cycleEffort → setEffort)');
ok(/const next = at < 0 \? ladder\[0\] : \(at \+ 1 >= ladder\.length \? '' : ladder\[at \+ 1\]\);/.test(appSrc),
   'Ctrl+T otomatik → ilk → … → son → otomatik zincirini izler');
// Alt ajan merdivenin en alt basamağında koşar ('low' varsa 'low').
ok(/effortOptionSupported\(meta, 'low'\)\) return 'low';/.test(appSrc) &&
   /const ladder = effortLadder\(meta\);\n\s+return ladder\.length \? ladder\[0\] : '';/.test(appSrc),
   'pickSubEffort: en düşük bildirilen seviye (yoksa efor gönderilmez)');
// Ayarlar: varsayılan efor seçenekleri modellerin bildirdiği seviyelerden toplanır.
ok(/function fillEffortDefault\(\)/.test(appSrc), 'fillEffortDefault() tanımlı');
ok(/for \(const m of state\.models\) for \(const lv of effortLadder\(effortMetaFor\(m\.id\)\)\) add\(lv\);/.test(appSrc),
   'seçenekler modelin ETKİN merdiveninden toplanır (kalem diyaloğu listesi dahil)');
ok(!/for \(const m of state\.models\) for \(const lv of effortLadder\(m\.effort\)\) add\(lv\);/.test(appSrc),
   'seçiciler aynı kaynağı okur: m.effort (ham meta) DEĞİL effortMetaFor');
ok(/for \(const lv of EFFORT_FALLBACK\) add\(lv\);\n\s+add\(cur\);/.test(appSrc),
   'kayıtlı varsayılan + yedek merdiven listede kalır (sessizce düşmez)');

// ── senkronizasyon: eforun yazıldığı her yol yüzeyleri tazeler ───────────────
// setEffort hem sohbete hem varsayılana yazar; tazeleme yalnız kaydırıcıyı
// hedeflerse besteci çipindeki ölçer ve Ayarlar seçicisi ESKİ değeri gösterir.
console.log('— senkronizasyon (efor yüzeyleri) —');
{
  ok(/function syncEffortSurfaces\(view\) [\s\S]{0,400}fillEffortDefault\(\);[\s\S]{0,160}renderEffortSurfaces\(view\);/.test(appSrc),
     'syncEffortSurfaces: ölçer + kaydırıcı + Ayarlar seçicisi tek noktadan tazelenir');
  const setEffort = appSrc.slice(appSrc.indexOf('function setEffort(v)'),
    appSrc.indexOf('function setEffort(v)') + 900);
  ok(/syncEffortSurfaces\(c\);/.test(setEffort) && !/renderEffortSurfaces\(c\);\n\s+toast/.test(setEffort),
     'setEffort yazma yolunda yüzeyler VE ayarlar seçicisi tazelenir');
  // Pencere 6000: iki çağrı arasına davranışı açıklayan uzun yorum bloğu girebilir;
  // ölçüt çağrıların ARDIŞIKLIĞIDIR, aralarındaki karakter sayısı değil.
  const save = appSrc.slice(appSrc.indexOf('async function saveSettings()'),
    appSrc.indexOf('async function saveSettings()') + 6000);
  ok(/renderModels\(\);[\s\S]{0,900}syncEffortSurfaces\(viewOf\(\)\);/.test(save),
     'saveSettings: model listesi yenilenince efor yüzeyleri de yeniden çizilir');
  const remoteStart = appSrc.indexOf('function publishRemoteState()');
  const remote = appSrc.slice(remoteStart,
    appSrc.indexOf('window.remona.remotePublish(', remoteStart));
  ok(/const models = \(state\.models \|\| \[\]\)\.map\(\(m\) => \(\{[\s\S]{0,900}effort: \(\(\) => \{/.test(remote),
     'telefon yayını: model nesnesi efor merdiveni taşır (sabit liste değil)');
  ok(/effortMetaFor\(m\.id\)/.test(remote) && /effortLadder\(meta\)/.test(remote),
     'telefon yayını: merdiven sohbet kaydırıcısıyla aynı kaynaktan (effortMetaFor)');
}
// ── senkronizasyon: telefon ekranı aynı merdiveni sunar ───────────────────────
console.log('— senkronizasyon (telefon ekranı) —');
{
  const rem = read(path.join(root, 'providers', 'remote.js'));
  ok(/const models = \(Array\.isArray\(s\.models\) \? s\.models : \[\]\)\.slice\(0, 400\)\.map\(\(m\) => \{[\s\S]{0,500}effort,\n      \};/.test(rem),
     'remote.js: model nesnesi efor seviyelerini taşır');
  const mob = read(path.join(root, 'providers', 'mobile-page.js'));
  ok(/function effortPairs\(\)/.test(mob) && !/openPickSheet\('Efor', \[\['', 'varsayılan'\], \['low', 'düşük'\], \['high', 'yüksek'\], \['max', 'maks'\]\]/.test(mob),
     'mobile-page.js: efor seçicisi sabit low/high/max listesine bağlı DEĞİL');
  ok(/const EFFORT_FALLBACK = \['low', 'medium', 'high', 'xhigh', 'max'\];/.test(mob),
     'mobile-page.js: yedek merdiven app.js ile aynı jeton kümesi');
  ok(/openPickSheet\('Efor', effortPairs\(\)/.test(mob),
     'mobile-page.js: efor seçici effortPairs() ile beslenir');
  ok(/const EFFORT_LABELS = \{[\s\S]{0,120}xhigh: 'çok yüksek'/.test(mob),
     'mobile-page.js: etiketler masaüstü etiketleriyle aynı');
}
// ── senkronizasyon: seviye jetonu iki ekranda da normalize edilir ─────────────
console.log('— senkronizasyon (seviye jetonu) —');
{
  const prov = read(path.join(root, 'renderer', 'providers.js'));
  ok(/const v = String\(inp\.value \|\| ''\)\.trim\(\)\.toLowerCase\(\)\.slice\(0, 24\);/.test(prov),
     'mmLevelAdd: elle yazılan seviye jetonu normalize edilir');
  const md = prov.slice(prov.indexOf('function metaDefaults('), prov.indexOf('function metaDefaults(') + 1800);
  ok(/String\(lv == null \? '' : lv\)\.trim\(\)\.toLowerCase\(\)\.slice\(0, 24\)/.test(md),
     'metaDefaults: ucun bildirdiği seviyeler de normalize edilir');
}
ok(/syncEffortSurfaces\(c\);\n\s+toast\('Düşünme eforu: '/.test(appSrc), 'setEffort yüzeyleri tazeleyip bildirir');
// ── senkronizasyon: model ayarları / model listesi yenilendiğinde efor yüzeyi
//    de tazelenir. Aksi halde "Akıl yürütme seviyeleri"nden seviye eklenip
//    çıkarılınca sohbet ekranındaki kaydırıcı ESKİ merdivenle kalırdı
//    (yalnız sohbet değiştirip dönünce düzelliyordu).
console.log('— senkronizasyon (app.js tazeleme yolları) —');
{
  const onChanged = appSrc.slice(appSrc.indexOf('PROV().setOnChanged('),
    appSrc.indexOf('PROV().setOnChanged(') + 1500);
  ok(/renderModels\(\);[\s\S]{0,500}renderEffortSurfaces\(viewOf\(\)\);/.test(onChanged),
     'setOnChanged: model ayarları kaydedilince efor yüzeyleri de tazenir');
  // Tazeleme TEK yoldan yürür (`refreshProvidersPanel`): ana süreç olayı ve
  // başlıktaki yenile düğmesi aynı işlevi çağırır — bu yüzden ölçüt çağrı
  // yerinde değil, işlevin GÖVDESİNDE aranır.
  const onRefresh = appSrc.slice(appSrc.indexOf('const refreshProvidersPanel ='),
    appSrc.indexOf('const refreshProvidersPanel =') + 900);
  ok(/renderModels\(\);[\s\S]{0,500}renderEffortSurfaces\(viewOf\(\)\);/.test(onRefresh),
     'model listesi yenilenince efor yüzeyleri de tazenir (refreshProvidersPanel)');
  ok(/onProvidersRefresh\(\(\) => \{ refreshProvidersPanel\(\); \}\)/.test(appSrc),
     'onProvidersRefresh aynı tazeleme yolunu çağırır');
}
// ── providers.js: "bilinen eforlar" yedek merdiveni kaydırıcıyla AYNI jeton kümesi ──
// Diyaloğun yedek listesi (uç seviye bildirmediğinde) sohbet kaydırıcısının yedek
// merdiveninden farklıysa iki ekran farklı seviyeler gösterir.
console.log('— senkronizasyon (providers.js MM_LEVELS) —');
{
  const prov = read(path.join(root, 'renderer', 'providers.js'));
  const mm = /const MM_LEVELS = \[([^\]]*)\];/.exec(prov);
  ok(mm && mm[1].replace(/['"\s]/g, '') === 'low,medium,high,xhigh,max',
     'providers.js MM_LEVELS = app.js EFFORT_FALLBACK (medium + xhigh dahil)');
}
// Model çipi: eforu ETİKETSİZ çoğaltmaz — ölçer ayrı düğüme yazar, tek kaynak.
const rcChip = appSrc.slice(appSrc.indexOf('function updateRunCfgChip('),
  appSrc.indexOf('function updateRunCfgChip(') + 700);
ok(/renderRunCfgEffortBadge\(chat\);/.test(rcChip) && !/lbl\.textContent = .*effort/.test(rcChip),
   'model çipi eforu kendi etiketine YAZMAZ (ölçer ayrı düğümde)');

// ── 4) CSS ──────────────────────────────────────────────────────────────
console.log('— styles.css —');
ok(!/\.effort-chip|\.eff-bar|\.effort-menu|\.ef-check|\.ef-main|\.ef-note/.test(css),
   'çip/menü kuralları SİLİNDİ (ölü CSS yok)');
ok(/\.runcfg-effort \{[\s\S]{0,200}display: inline-flex/.test(css), '.runcfg-effort: çip içi ölçer');
ok(/\.runcfg-effort\[hidden\] \{ display: none; \}/.test(css), 'otomatikte ölçer gizlenir');
ok(/\.runcfg-effort-meter > i \{[\s\S]{0,160}background/.test(css), 'ölçer dolgusu token tabanlı');
ok(/\.rc-slider \{[\s\S]{0,160}cursor: pointer/.test(css), '.rc-slider: kaydırıcı kuralı');
ok(/\.rc-slider-fill \{[\s\S]{0,200}--effort-grad/.test(css), 'kaydırıcı dolgusu gradyan tokenından');
ok(!/\.rc-wave|\.rc-wave-head/.test(css), 'dalga ölçeri CSS kalıntısı yok');
const effCss = css.slice(css.indexOf('.rc-eff-val {'), css.indexOf('.runcfg-chip { position: relative; }'));
const hexInEff = effCss.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
ok(effCss.length > 200, 'efor CSS dilimi bulundu (' + effCss.length + ' kr)');
ok(hexInEff.length === 0, 'efor bileşeninde sabit renk yok: ' + (hexInEff.join(' ') || '—'));

// ── 4b) kaydırıcı DURAKLARI ve NOKTA hizası ─────────────────────────────
//
// Kaydırıcının durakları = "Otomatik" + merdiven ("Otomatik" ilk duraktır,
// steps = [''].concat(ladder)). Nokta sayısı durak sayısına EŞİT olmalıdır:
// eskiden noktalar yalnız seviyeler için (n) basılıyor ve space-between ile
// n-1 aralığa yayılıyordu; tutamaç ise n aralıkta durduğu için noktalar
// uçlarda ~2,5px kayıyordu (ölçüldü). Nokta konumu artık yüzdeyle yazılır ve
// konteyner tutamacın iziyle aynı genişliktedir → sapma yok.
console.log('— kaydırıcı durakları ve noktalar —');
ok(/steps: \[''\]\.concat\(ladder\)/.test(appSrc),
   'duraklar: "Otomatik" + merdiven (otomatik ilk durak)');
ok(/function renderEffortStops\(steps, at\)/.test(appSrc),
   'noktalar DURAK listesinden basılır (ladder değil) → otomatik de nokta alır');
ok(/renderEffortStops\(steps, at\);/.test(appSrc),
   'çağrı da durak listesini geçirir');
{
  // Gövde sözleşmesi: nokta fonksiyonu MERDİVENİ değil DURAKLARI dolaşır.
  const body = appSrc.slice(appSrc.indexOf('function renderEffortStops(steps, at)'),
    appSrc.indexOf('function renderRunCfgEffort(view)'));
  ok(body.length > 200 && !/ladder/.test(body),
     'nokta fonksiyonunun gövdesinde merdiven (ladder) geçmez — kaynak daima steps');
}
ok(/const sig = steps\.join\('|'\);/.test(appSrc),
   'nokta imzası durak listesi (merdiven değişince yeniden basılır)');
ok(/const last = Math\.max\(1, steps\.length - 1\);/.test(appSrc) &&
   /'<i style="left:' \+ \(i \/ last\) \* 100 \+ '%"><\/i>'/.test(appSrc),
   'nokta konumu yüzdeyle yazılır (i / (durak-1))');
ok(/dots\[i\]\.dataset\.filled = String\(i <= at\);/.test(appSrc),
   'dolu nokta = seçili durağa KADAR (i <= at)');
const stopsCss = css.slice(css.indexOf('.rc-slider-stops {'), css.indexOf('.rc-slider-knob {'));
ok(/\.rc-slider-stops > i \{[\s\S]{0,160}position: absolute/.test(stopsCss),
   'CSS: noktalar mutlak konumlu (space-between kayması yok)');
ok(/transform: translate\(-50%, -50%\)/.test(stopsCss),
   'CSS: nokta merkezi yüzde konumuna oturur (translate -50%)');
ok(!/justify-content: space-between/.test(stopsCss),
   'CSS: eski space-between dağıtımı kalmadı');

// ── 5) DESIGN.md ────────────────────────────────────────────────────────
console.log('— DESIGN.md —');
ok(!/#btnEffort|#effortMenu|eff-bar/.test(design), 'belgede kaldırılan çip izi yok');
ok(/TEK yüzeydir/.test(design) && /#runCfgEffort/.test(design) && /#rcEffortSlider/.test(design),
   'belge tek yüzeyi tarif ediyor (ölçer + kaydırıcı)');
ok(/effort\.levels/.test(design) && /SABİT DEĞİLDİR/.test(design),
   'dinamik merdiven sözleşmesi belgede (seviyeler model metasından)');
ok(/Otomatik · düşük · orta ·[\s\S]{0,30}çok yüksek · maks/.test(design),
   'bilinen efor merdiveni belgede (orta + çok yüksek dahil)');
ok(/UYDURULMAZ/.test(design), 'belge: kayıt için uydurma "efor yok" kilidi yasak');

// ── 6) Efor merdiveni sözleşmesi (yerel/özel kayıtlar için uydurma kilit yok) ──
console.log('— catalog/providers (uydurma kilit yok) —');
{
  const catMod = require_(path.join(root, 'providers', 'catalog.js'));
  const plat = catMod.getPreset('remona-platform');
  const rec = (plat && Array.isArray(plat.models) ? plat.models : []).find((m) => m && m.id);
  ok(rec && rec.effort === undefined,
     'katalog modeli uydurma efor kilidi taşımaz → merdiven bilinen eforlarla çizilir');
  ok(rec && !!String(rec.name || '').trim(),
     'katalog modeli görünen adını korur');
}

// ── senkronizasyon: "efor yok" (supported:false) iki ekranda da aynı ────────
//
// Uç açıkça efor bildirmediğinde (gateway effortMeta → {supported:false}) sohbet
// kaydırıcısı BOŞ merdivenle yalnız "Otomatik" gösterir (app.js effortLadder).
// Diyalog yedek 5'li listeye düşerse kullanıcı ayarlarda seviye görüp sohbette
// seçemez — iki ekran çelişir. Ayrıca aynı seviye iki ekranda farklı adla
// yazılmamalı.
console.log('— senkronizasyon (efor yok + etiket) —');
{
  const prov = read(path.join(root, 'renderer', 'providers.js'));
  const md = prov.slice(prov.indexOf('function metaDefaults('), prov.indexOf('function metaDefaults(') + 1600);
  ok(/if \(meta && meta\.supported === false\) \{[\s\S]{0,260}levels: \[\],\n\s+noEffort: true,/.test(md),
     'metaDefaults: supported:false → boş liste + noEffort (yedek merdivene DÜŞMEZ)');
  const render = prov.slice(prov.indexOf('function mmLevelsRender()'), prov.indexOf('function mmLevelsRender()') + 1200);
  ok(/if \(d && d\.noEffort\) \{[\s\S]{0,200}Otomatik/.test(render),
     'mmLevelsRender: efor yok modelinde liste yerine "Otomatik" notu çizilir');
  ok(/esc\(mmEffortLabel\(lv\)\)/.test(render),
     'diyalog çipi görünen adı yazar (ham jeton title\'da)');
  const open = prov.slice(prov.indexOf('function openModelDialog('), prov.indexOf('function openModelDialog(') + 2600);
  ok(/mmLevels = d\.noEffort \? \[\] :/.test(open),
     'openModelDialog: supported:false → bayat mset.levels yok sayılır');
  // Diyalog etiketleri sohbet kaydırıcısıyla AYNI olmalı (xhigh = "çok yüksek").
  const appLbl = /const EFFORT_LABELS = \{([\s\S]*?)\};/.exec(appSrc);
  const provLbl = /const MM_EFFORT_LABELS = \{([\s\S]*?)\};/.exec(prov);
  const norm = (s) => (s || '').replace(/[\s'"]/g, '');
  ok(appLbl && provLbl && norm(appLbl[1]) === norm(provLbl[1]),
     'MM_EFFORT_LABELS = app.js EFFORT_LABELS (aynı seviye iki ekranda aynı ad)');
}

// ── senkronizasyon: kayıtlı seviye jetonu küçük harfe iner ──────────────────
//
// Diyalog jetonu kaydederken, mağaza da AYNI biçime indirmeli: kayıtta "High"
// kalırsa diyalog onu ham gösterirken sohbet 'high' okur.
console.log('— senkronizasyon (store.js seviye jetonu) —');
{
  const store = read(path.join(root, 'providers', 'store.js'));
  const mset = store.slice(store.indexOf('function sanitizeMSet('), store.indexOf('function sanitizeMSet(') + 2200);
  ok(/Array\.isArray\(raw\.levels\)[\s\S]{0,500}String\(v == null \? '' : v\)\.trim\(\)\.toLowerCase\(\)\.slice\(0, 24\)/.test(mset),
     'sanitizeMSet: kayıtlı seviye küçük harfe indirilir (sohbet normEffort paritesi)');
}

console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass} geçti, ${fail} kaldı`);
process.exit(fail ? 1 : 0);
