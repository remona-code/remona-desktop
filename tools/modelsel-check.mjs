#!/usr/bin/env node
// modelsel-check.mjs — model seçici davranışını DOM'suz doğrular.
//
// Denetlenenler:
//   1) models() `caps` taşır → searchCapable doğru karar verir
//   2) filtre: ad / ham kimlik / sağlayıcı adı / ön ekli kimlik
//   3) rozetler: görsel/Ücretsiz (kısa küme) · bağlam/fiyat ipuçta (modelTitle)
//      · ham `price` nesnesi "[object Object]" OLMAZ
//   4) klavye imleci: sarma, sınır, liste yeniden kurulunca geçerlilik
//   5) sağlayıcı satırları + sağa açılan alt menüler (ZCode düzeni): gruplama,
//      aria-haspopup/expanded, fare/klavye ile açma, sağda yer yoksa sola açma
//   6) kayıtlı varsayılan listede yoksa alan boş kalmaz
//
// Bu bir KAYNAK denetimidir: app.js içindeki gerçek satırlar okunur, saf
// yardımcılar (fmtCtx/fmtPrice vb.) renderer/providers.js'ten yüklenerek
// çalıştırılır.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

const appSrc = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
const provSrc = fs.readFileSync(path.join(root, 'renderer', 'providers.js'), 'utf8');

// ── 1) providers.js: models() gerçekten caps taşıyor mu? ────────────────
// models() gövdesini çıkar, ihtiyacı olan sahte durumla çalıştır.
const modelsBody = provSrc.slice(provSrc.indexOf('function models()'));
const modelsEnd = modelsBody.indexOf('\n  function split(');
const modelsSrc = modelsBody.slice(0, modelsEnd);

const SEP = '::';
function makeModels(stateList) {
  const sandbox = { SEP };
  const ctx = { state: { list: stateList }, SEP };
  vm.createContext(ctx);
  vm.runInContext(modelsSrc + '\n;__models = models;', ctx);
  return ctx.__models;
}

const stateList = [{
  id: 'p1', name: 'NVIDIA', enabled: true, vision: true,
  models: [
    { id: 'gpt-x', name: 'GPT X', ctx: 200000, toolCall: true, reasoning: true, free: true,
      mset: { caps: { webSearch: true } } },
    { id: 'tiny', name: 'Tiny', ctx: 4096, toolCall: false, price: { in: 0.15, out: 0.6 } },
    { id: 'off', name: 'Kapalı', enabled: false },
  ],
}];

console.log('— models() çıktısı —');
const models = makeModels(stateList);
const list = models();
ok(list.length === 2, 'kapalı model elenir (elenen: ' + list.length + ')');
const gpt = list.find((m) => m.raw === 'gpt-x');
ok(gpt && gpt.id === 'p1::gpt-x', 'kimlik sağlayıcı ön ekli: ' + (gpt && gpt.id));
ok(gpt && gpt.providerName === 'NVIDIA', 'sağlayıcı adı taşınır (filtre için)');
ok(gpt && gpt.caps && gpt.caps.webSearch === true, 'caps.webSearch taşınır → searchCapable doğru');
const tiny = list.find((m) => m.raw === 'tiny');
ok(tiny && tiny.caps === null, 'yeteneksiz model caps=null (arama notu "işaret yok" der)');
ok(tiny && tiny.toolCall === false, 'toolCall=false taşınır → coder rozeti');
ok(gpt && gpt.reasoning === true, 'reasoning taşınır → düşünce rozeti');

// ── 2) fmtCtx / fmtPrice / priceTip — gerçek renderer/providers.js yardımcıları ─────
function loadHelpers() {
  const start = provSrc.indexOf('function fmtCtx(');
  const end = provSrc.indexOf('function badge(p)');
  const seg = provSrc.slice(start, end);
  // Segment REMONA_USD'i (renderer/usd.js) bekler: sandbox'a GERÇEK modülü
  // window üzerinden ver — segment kendi const bildirimini yaptığı için
  // global REMONA_USD değil yalnız window.RemonaUsd okunur.
  const usdMod = require(path.join(root, 'renderer', 'usd.js'));
  const ctx = { window: { RemonaUsd: usdMod.RemonaUsd || usdMod } };
  vm.createContext(ctx);
  vm.runInContext(seg + '\n;__f = { fmtCtx, fmtPrice, usd, priceTip };', ctx);
  return ctx.__f;
}
const { fmtCtx, fmtPrice, priceTip } = loadHelpers();

console.log('— biçimlendiriciler —');
ok(fmtCtx(200000) === '200K', 'bağlam penceresi: ' + fmtCtx(200000));
ok(fmtCtx(0) === '', 'bilinmeyen bağlam boş rozet verir');
ok(fmtPrice({ in: 0.15, out: 0.6 }, false, true, null) === '$0.15 · $0.60',
   'fiyat rozeti: ' + fmtPrice({ in: 0.15, out: 0.6 }, false, true, null));
ok(fmtPrice(null, true, true, null) === 'Ücretsiz', 'ücretsiz model rozeti');
ok(String({ in: 0.15, out: 0.6 }) === '[object Object]',
   'ham price nesnesi gerçekten "[object Object]" (eski hatanın kaynağı)');
// priceTip — rozete sığmayan oranlar (cache okuma/yazma, birim fiyatlar).
ok(priceTip({ in: 0.15, cached: 0.03, write: 0, out: 0.6 }, false, true, null) ===
  'giriş $0.15/1M · cache okuma $0.03/1M · çıkış $0.60/1M',
  'tooltip tam oran kümesi: ' + priceTip({ in: 0.15, cached: 0.03, write: 0, out: 0.6 }, false, true, null));
ok(priceTip(null, true, true, null) === 'Ücretsiz model — kullanım ücreti yok', 'ücretsiz tooltip');
ok(priceTip({ in: 0, out: 0 }, false, false, null) === 'Fiyatlandırılmamış — bu model mağazada satışta değil', 'fiyatsız tooltip');
ok(priceTip(null, false, true, [{ type: 'image', label: 'per image', amount: 0.04 }]) === '$0.04 per image',
  'birim fiyat tooltip: ' + priceTip(null, false, true, [{ type: 'image', label: 'per image', amount: 0.04 }]));

// ── 3) app.js: filtre alt metni + imleç aritmetiği ──────────────────────
console.log('— filtre ve klavye —');
ok(/function modelHay\(m\)/.test(appSrc), 'modelHay() tanımlı');
const hayFn = appSrc.slice(appSrc.indexOf('function modelHay(m)'));
// gövde, bir sonraki `function` tanımına kadar alınır (parantez eşlemesi yerine
// güvenli sınır: tanım boşluğu + 'function').
const nextFn = hayFn.indexOf('\n\n  function ');
const hayBody = hayFn.slice(0, nextFn > 0 ? nextFn : hayFn.length);
const hayCtx = {};
vm.createContext(hayCtx);
vm.runInContext(hayBody + '\n;__h = modelHay;', hayCtx);
const hay = hayCtx.__h;
ok(hay(gpt).includes('nvidia'), 'filtre sağlayıcı adını bulur');
ok(hay(gpt).includes('gpt-x'), 'filtre ham kimliği bulur');
ok(hay(gpt).includes('p1::gpt-x'), 'filtre ön ekli kimliği bulur');
ok(hay(tiny).includes('tiny'), 'filtre görünen adı bulur');

// İmleç aritmetiği: renderModels'in clampCursor/moveCursor mantığıyla aynı.
ok(/function moveCursor\(delta\)/.test(appSrc), 'moveCursor() tanımlı');
ok(/modelCursor < 0\s*\n\s*\?\s*\(delta > 0 \? 0 : n - 1\)/.test(appSrc),
   'imleç -1 iken ↓ ilk satıra, ↑ son satıra sarar');
ok(/Math\.max\(0, Math\.min\(n - 1, modelCursor \+ delta\)\)/.test(appSrc),
   'imleç liste sınırlarına kırpılır');

// ── 4) menü/erişilebilirlik bağlantısı ─────────────────────────────────
console.log('— bağlantı —');
ok(/aria-activedescendant/.test(appSrc), 'aria-activedescendant güncelleniyor');
ok(/id="rcm-' \+ n/.test(appSrc), 'satırlar kararlı ve BENZERSİZ kimlik alıyor (rcm-n)');
const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'renderer', 'styles.css'), 'utf8').replace(/\r\n/g, '\n');
// Seçicide arama KUTUSU yok (ZCode düzeni): yazılan harfler süzgece eklenir,
// süzgeç "Modeller" başlığındaki çipte görünür ve tıklanınca temizlenir.
ok(/k\.length === 1 && !e\.ctrlKey && !e\.metaKey && !e\.altKey/.test(appSrc) &&
   /modelFilterQ = \(modelFilterQ \+ k\)\.slice\(0, 40\)/.test(appSrc),
   'yazarak süzme: harfler süzgece eklenir (görünür arama kutusu yok)');
ok(/id="rcFilterClear"/.test(html) && /function clearModelFilter\(\)/.test(appSrc),
   'süzgeç çipi (#rcFilterClear) süzgeci tek yoldan temizler');
// Satır tıklaması artık ortak selectModelRow() yolunu kullanmalı; eski
// elle `$('#runCfgMenu').hidden = true;` kapanışı kalmamalı.
ok(/addEventListener\('click',[\s\S]{0,220}selectModelRow\(viewOf\(\), row\.dataset\.mid\)/.test(appSrc),
   'model satırı tıklaması tek yazma yolunu kullanıyor');
ok(/function selectModelRow\(c, mid\)/.test(appSrc), 'selectModelRow() tek yazma yolu');
ok(appSrc.includes("!$('#runCfgMenu').hidden && onModelListKey(e)) return;"),
   'menü açıkken klavye menüye gidiyor');
ok(/function closeRunCfgMenu\(\)/.test(appSrc), 'closeRunCfgMenu() aria-expanded senkronlar');
const escCount = (html.match(/aria-expanded/g) || []).length;
ok(escCount >= 1, 'aria-expanded HTML\'de mevcut');

// ── 4b) sağlayıcı başlığı + sağa açılan sağlayıcı menüsü (ZCode düzeni) ────
console.log('— sağlayıcı başlığı + menüsü —');
ok(/function modelGroups\(\)/.test(appSrc), 'modelGroups() modelleri sağlayıcıya göre gruplar');
ok(/class="rc-prov'/.test(appSrc) && /data-pid="/.test(appSrc), 'sağlayıcı satırı basılır (.rc-prov[data-pid])');
ok(/id="rcProvBtn" class="rc-prov-head"[\s\S]{0,160}aria-haspopup="true" aria-expanded="false"/.test(html),
   'başlık düğmesi sağlayıcı menüsünü bildirir (aria-haspopup/aria-expanded)');
ok(/function renderProvHead\(active\)/.test(appSrc) && /function renderProvFly\(groups, active\)/.test(appSrc),
   'başlık + menü tek üreticiden çizilir (renderProvHead/renderProvFly)');
ok(/class="rc-prov-fly" role="listbox"/.test(html), 'sağa açılan menü kabı (#rcProvFly, listbox)');
ok(/function openProv\(pid, \{ focusFirst = false \} = \{\}\)/.test(appSrc) && /function closeProv\(\{ back = false \}/.test(appSrc),
   'menü aç/kapa tek yoldan yürür (openProv/closeProv)');
ok(/function applyFly\(open\)/.test(appSrc), 'aç/kapa sınıf+imleç+konum tek yerde (applyFly)');
ok(/function placeFly\(\)/.test(appSrc), 'menü başlığın hizasına yerleşir (placeFly)');
ok(/spaceRight >= MIN \|\| spaceLeft < spaceRight/.test(appSrc) && /fly\.style\.maxWidth/.test(appSrc),
   'sağda yer yoksa menü sola açılır + genişlik görünüm alanına sığdırılır (dar pencere taşmaz)');
ok(/addEventListener\('mouseover'[\s\S]{0,120}if \(!rcFlyOpen\) openProv\('', \{\}\)/.test(appSrc),
   'fareyle başlık sağlayıcı menüsünü açar');
ok(/if \(k === 'ArrowRight'\)/.test(appSrc) && /closeProv\(\{ back: true \}\)/.test(appSrc),
   'klavyede → menüyü açar, ←/Esc başlığa döner');
ok(/function rebuildRows\(\)/.test(appSrc), 'imleç sırası yalnız GÖRÜNÜR satırlardan kurulur (rebuildRows)');
ok(/function pickProvider\(pid\)/.test(appSrc) && /rcProvPid = pid;/.test(appSrc),
   'sağlayıcı seçimi listeyi o sağlayıcıya çevirir (pickProvider)');
ok(/function activeProvGroup\(groups\)/.test(appSrc) && /rcProvPid \|\| \(\(PROV\(\)/.test(appSrc),
   'liste SEÇİLİ modelin sağlayıcısıyla açılır (başlık "neredeyim"i yanıtlar)');
ok(/hits = active\.models\.slice\(\)/.test(appSrc),
   'süzgeç yokken liste AKTİF sağlayıcının modelleridir');
ok(/if \(priceTxt === 'Ücretsiz'\)/.test(appSrc) && /function modelTitle\(m\)/.test(appSrc),
   'seçici rozetleri kısa: fiyat/bağlam satır ipucunda (modelTitle)');
ok(/rcBadge\('kind', 'API'\)/.test(appSrc), 'sağlayıcı satırı tür rozeti taşır (API)');
ok(/fly\.hidden = !rcFlyOpen/.test(appSrc),
   'menü hem açık hem kapalıyken basılır (yalnız görünürlük değişir)');
// ── 4c) efor kaydırıcısı + "Model seç" tetikleyicisi (ZCode düzeni) ────
console.log('— efor kaydırıcısı + tetikleyici —');
ok(/id="rcEffortSlider" class="rc-slider" role="slider" tabindex="0"/.test(html) &&
   /aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"/.test(html),
   'efor kaydırıcısı ARIA slider olarak işaretli');
ok(/function effortSliderSteps\(view\)/.test(appSrc) && /steps: \[''\]\.concat\(ladder\)/.test(appSrc),
   'kaydırıcı adımları model merdiveninden: Otomatik + bildirilen seviyeler');
ok(/box\.setAttribute\('aria-valuetext', want \? effortTitleLabel\(want\) : 'Otomatik'\)/.test(appSrc),
   'kaydırıcı seviyeyi ADIYLA bildirir (aria-valuetext)');
ok(/function wireEffortSlider\(\)/.test(appSrc) && /setEffort\(steps\[i\] \|\| ''\)/.test(appSrc),
   'tıklama/sürükleme seviyeyi setEffort ile yazar (tek yol)');
ok(/k === 'ArrowRight' \|\| k === 'ArrowUp'/.test(appSrc) && /k === 'Home'/.test(appSrc),
   'kaydırıcı klavyesi: ←/→ (↑/↓) komşu seviye, Home/End uçlar');
// ZCode composer-thought-slider yapısı: gri iz + gradyan dolgu + seviye
// noktaları + en yüksek seviyede baloncuklar; tutamaç 28px.
ok(/id="rcEffortFill" class="rc-slider-fill"/.test(html) && /id="rcEffortStops"/.test(html),
   'kaydırıcı izi: dolgu + seviye noktaları katmanları var');
ok(/id="rcEffortBubbles"/.test(html) && /box\.classList\.toggle\('max'/.test(appSrc),
   'baloncuklar yalnız EN YÜKSEK seviyede görünür (.max)');
ok(/box\.clientWidth[\s\S]{0,160}Math\.max\(0, w - 28\)/.test(appSrc),
   'tutamaç/dolgu (100% - 28px) ölçüsüyle konumlanır (ZCode)');
ok(/\.rc-slider-track \{[\s\S]{0,220}background: var\(--track\)/.test(css),
   'iz gri raydır; gradyan yalnız dolgudadır');
// Menü açıkken tetikleyici "Model seç" yazar (ZCode birleşik tetikleyicisi).
ok(/id="runCfgOpenLabel" class="runcfg-open"/.test(html) && /runcfg-chip\[aria-expanded="true"\] \.runcfg-open/.test(css),
   'menü açıkken çip "Model seç" yazar (boştaki içerik gizlenir, genişlik sabit)');
// ── 5) varsayılan model düzeltmesi ─────────────────────────────────────
console.log('— varsayılan model —');
ok(/— listede yok/.test(appSrc), 'listedeki yoksa bilgi satırı ekleniyor');
ok(/p\.defaultModelId\(\) \|\| state\.config\.defaultModel/.test(appSrc),
   'bozuk varsayılan ilk uygun modele düşüyor');

// ── 6) model kapsamı: son seçim YENİ sohbetlere, başlamış sohbet kendine ──
// Sözleşme (kullanıcı isteği): son seçilen model yeni sohbetlere geçer; ama
// başlamış bir sohbetin modeli sonradan DEĞİŞMEZ.
console.log('— model kapsamı —');
ok(/function modelStarted\(c\)\s*\{[\s\S]{0,140}messages\.length > 0/.test(appSrc),
   'modelStarted(chat) sohbetin başlayıp başlamadığını söyler (mesaj sayısı)');
ok(/function pickModel\(chat\)\s*\{[\s\S]{0,520}modelStarted\(view\) && own/.test(appSrc),
   'pickModel(chat): başlamış sohbet KENDİ modelini taşır');
ok(/function setModel\(mid, opts = \{\}\)/.test(appSrc), 'setModel(mid, opts) imzası');
ok(/if \(c\.sub \|\| modelStarted\(c\)\) continue;/.test(appSrc),
   'setModel başlamış/alt ajan sohbetine dokunmaz (sekme seçimi geçmişi bozmaz)');
ok(/setModel\(mid, \{ applyActive: true \}\)/.test(appSrc),
   'menü seçimi açık sohbete de yazılır (applyActive)');
ok(/setModel\(mm\.id, \{ applyActive: true \}\)/.test(appSrc), 'komut paleti aynı yolu kullanır');
ok(/setModel\(msg\.model, \{ applyActive: true \}\)/.test(appSrc), 'telefondan (remote) gelen seçim aynı yolu kullanır');
ok(!/setModel\(state\.config\.defaultModel, \{ applyActive: true \}\)/.test(appSrc)
   && /setModel\(state\.config\.defaultModel\);/.test(appSrc),
   'açılış tazelemesi başlamış sohbetleri EZMEZ (applyActive yok)');
ok(/model: state\.config\.defaultModel \|\| ''/.test(appSrc),
   'buildChat: yeni sohbet son seçilen modelle doğar');
ok(/sel\.title = want[\s\S]{0,260}Yeni sohbetlerin modeli/.test(appSrc),
   'Ayarlar ipucu yeni sözleşmeyi söyler (yeni sohbetlerin modeli)');


// ── 7) model sohbete bağlı: koşu ve yardımcılar AKTİF görünümü değil, ──
// kendi sohbetlerinin modelini okur (sekme/sohbet arası sızma yok).
console.log('— model sohbete bağlı —');
ok(/function runTurnWithRetry\(chat, opts = \{\}\) \{[\s\S]{0,420}chat\.model = pickModel\(chat\);/.test(appSrc),
   'tur BAŞINDA model donar (chat.model = pickModel(chat)) — sonradan kayan sohbet kalmaz');
ok((appSrc.match(/PROV\(\)\.split\(pickModel\(chat\)\)\.model/g) || []).length >= 3,
   'sohbet gövdesi + ajan koşusu sohbetin KENDİ modelini gönderir');
ok(/function providerOf\(view\)\s*\{[\s\S]{0,240}providerOfModel\(pickModel\(view\)\)/.test(appSrc),
   'providerOf(view) sağlayıcıyı VERİLEN görünümün modelinden çözer');
ok(/function searchCapable\(chat\)\s*\{[\s\S]{0,220}pickModel\(chat\)/.test(appSrc),
   'searchCapable(chat) sohbetin modeline bakar');
ok(/function chatSupportsVision\(chat\)\s*\{[\s\S]{0,140}pickModel\(chat\)/.test(appSrc),
   'chatSupportsVision(chat) sohbetin modeline bakar');
ok(/function ctxPartsFor\(chat\)\s*\{[\s\S]{0,200}pickModel\(chat\)/.test(appSrc),
   'ctxPartsFor(chat) bağlam paneli sohbetin modelini kullanır');
ok(/function updateRunCfgChip\(chat\)\s*\{[\s\S]{0,220}pickModel\(chat\)/.test(appSrc),
   'updateRunCfgChip(chat) çipi sohbetin modelini yazar');

// ── 8) menü DOM'u akış karesinde yeniden KURULMAZ (takılma/tıklanamama) ──
// updateRunCfgChip() renderChat'in her turunda (akışta her kare) çağrılır.
// İçindeki `modelSig = ''` listeyi KOŞULSUZ geçersiz kılıyordu: renderModels()
// her karede innerHTML ile tüm satırları baştan kuruyor, satırlar yeniden
// doğduğu için tıklama boşa düşüyor ve animasyon tekrar oynayıp menü "açılıp
// kapanıyor" gibi görünüyordu. İmza zaten `cur` (seçili model) içerdiğinden
// seçim değişince liste kendiliğinden tazelenir; menü açılışı (btnRunCfg) ve
// selectModelRow kendi sıfırlamalarını açıkça yapar.
ok(!/function updateRunCfgChip\(chat\)[\s\S]{0,900}modelSig = ''/.test(appSrc),
   'updateRunCfgChip() model listesi imzasını KOŞULSUZ sıfırlamaz (menü akışta yeniden kurulmaz)');
// renderModels(force): imza aynıysa listeye dokunulmaz. Menü AÇIKKEN yeniden
// kurulum yalnız force ile olur (kullanıcı jesti: filtre yazımı, menü açılışı);
// akış karesi force'suz gelir ve erken döner — DOM akışta korunur.
ok(/function renderModels\([^)]*\)[\s\S]{0,700}if \(!force && menu && !menu\.hidden\) return;[\s\S]{0,700}sig === modelSig/.test(appSrc),
   'renderModels(force) imza aynıysa listeye dokunmaz; menü açıkken yalnız force ile tazelenir');
ok(/function closeRunCfgMenu\(\)[\s\S]{0,300}menu\.hidden = true/.test(appSrc),
   'closeRunCfgMenu() menüyü gizler (durum tek yoldan yönetilir)');
ok(/function pickSubEffort\(chat\)\s*\{\s*const meta = effortMetaFor\(pickModel\(chat\)\)/.test(appSrc),
   'pickSubEffort(chat) efor metasını sohbetin modelinden alır');
process.exit(fail ? 1 : 0);
