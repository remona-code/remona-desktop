// browser-view-check — tarayıcı GÖRÜNÜM ÖLÇÜSÜ sözleşmesinin kapısı.
//
// Ürün kararı: çerçeve ölçüsü PANELE KIRPILMAZ. Panel en fazla 1100px, yani
// 1920'lik masaüstü yatay çerçeveye hiç sığmaz; kırpsak sayfa 1088px'te dizilir
// ve "1280 görünümü" yalanı olur. Doğrusu: çerçeve kendi ölçüsünde durur,
// WebContents zoom'u kadar küçültülür, misafir sayfa tam istenen CSS genişliğinde
// dizilir. Bu kapı ÜÇ şeyi doğrular:
//
//   1) Saf hesap: fitFrame + parseDeviceInput, renderer/browser.js'ten GERÇEK
//      metin çıkarılıp çalıştırılır (kopya değil — kaynak kırılırsa kapı kırılır).
//   2) Sözleşme: DEVICES ≡ DEVICE_ORDER ≡ index.html'deki <option> listesi.
//      Üçü ayrışırsa menüde seçilemeyen bir görünüm çöker.
//   3) Regresyon: eski kırpma deseni (Math.min(d.w, availW)) ve mobil varsayılanı
//      geri gelmesin; geniş çerçevede UA/dokunma AÇILMASIN.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
let failures = 0;
const ok = (name) => { checks++; console.log('  ok  ' + name); };
const bad = (name, detail) => { checks++; failures++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); };
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

const bjs = fs.readFileSync(path.join(ROOT, 'renderer', 'browser.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');

// ── 1) Saf kodu kaynaktan çıkarıp çalıştır ────────────────────────────────
// fitFrame + parseDeviceInput yalnız DEVICES/DEVICE_ORDER/clamp'a bağlı; bu
// dört taneyi alıp gerçek gövdeyi new Function'a veriyoruz.
const slice = (from, to) => {
  const a = bjs.indexOf(from);
  const b = bjs.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`kaynak dilimi bulunamadı: ${from} … ${to}`);
  return bjs.slice(a, b);
};

let mod;
try {
  const src = [
    'const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));',
    slice('const UA_IPHONE', 'const DEVICES = {'),
    slice('const DEVICES = {', '// Görünüm komutunun girdisini çözer'),
    slice('const DEVICE_ALIAS = {', 'function viewportOf'),
    'return { DEVICES, DEVICE_ORDER, DEVICE_ALIAS, FIT_MIN, fitFrame, parseDeviceInput, deviceSeed };',
  ].join('\n');
  mod = new Function(src)();
  ok('renderer/browser.js saf görünüm kodu yüklendi (DEVICES·fitFrame·parseDeviceInput)');
} catch (e) {
  bad('görünüm kodu yüklenemedi', String((e && e.message) || e));
  console.log(`\n0/${checks} geçti — görünüm kodu okunamadı`);
  process.exit(1);
}

const { DEVICES, DEVICE_ORDER, DEVICE_ALIAS, FIT_MIN, fitFrame, parseDeviceInput, deviceSeed } = mod;

// ── 2) fitFrame: GENİŞLİK ASLA kırpılmaz ─────────────────────────────────
// Sayfanın gerçek CSS genişliği = ekrandaki genişlik / zoom, zoom = fit.scale.
// Sözleşme: cssW === istenen w (her koşulda), cssH === min(h, availH/scale)
// (yükseklikte küçültme yok — telefon çerçevesi 1:1 kalır, taşan kaydırılır).
const CSS_OK = (w, h, availW, availH) => {
  const f = fitFrame(w, h, availW, availH);
  return { f, cssW: f.w / f.scale, cssH: f.h / f.scale };
};
const HEIGHT_OK = (h, availH, scale) => Math.min(h, Math.round(availH) / scale);

{
  // Sığan çerçeve: küçültme yok, ölçü birebir.
  const { f, cssW, cssH } = CSS_OK(390, 844, 900, 1200);
  f.scale === 1 && f.fits && !f.cropped && near(cssW, 390) && near(cssH, 844)
    ? ok('sığan çerçeve ölçeklenmiyor (390×844 @900px panel)')
    : bad('sığan çerçeve bozuldu', JSON.stringify(f));
}
{
  // DAR PANELDE TELEFON — 1:1 KALMALI. Yükseklik sığmıyorsa küçülmez, kırpılır
  // (eski davranış). Küçülseydi çerçeve bulanıklaşırdı.
  const { f, cssW, cssH } = CSS_OK(390, 844, 520, 700);
  f.scale === 1 && near(cssW, 390) && f.cropped && near(cssH, HEIGHT_OK(844, 700, 1))
    ? ok('dar panelde telefon 1:1 kalıyor (genişlik 390, yükseklik kaydırmalı kırpılıyor)')
    : bad('telefon çerçevesi gereksiz küçültülüyor', `scale=${f.scale} cssH=${cssH.toFixed(1)}`);
}
{
  // Panel genişse telefon çerçevesi TAM YÜKSEKLİKTE (kırpma yok).
  const { f, cssH } = CSS_OK(390, 844, 700, 1200);
  !f.cropped && near(cssH, 844) ? ok('geniş panelde telefon tam yükseklikte') : bad('telefon kırpıldı', `cssH=${cssH.toFixed(1)}`);
}
{
  // Masaüstü yatay — asıl istek: panel 700px olsa bile 1920 korunur.
  for (const [w, h] of [[1280, 800], [1440, 900], [1920, 1080]]) {
    const { f, cssW } = CSS_OK(w, h, 700, 1400);
    near(cssW, w, 2) && f.scale < 1 && f.scale >= FIT_MIN
      ? ok(`masaüstü yatay ${w}×${h}: 700px panelde CSS genişliği ${w} korunuyor (ölçek %${Math.round(f.scale * 100)})`)
      : bad(`masaüstü yatay ${w}×${h} bozuldu`, `cssW=${cssW.toFixed(1)} scale=${f.scale}`);
  }
}
{
  // Geniş çerçeve + kısa panel: çerçeve panele SIĞMALI (f.h ≤ panel), genişlik
  // yine 1920 kalmalı. Yükseklik gerekiyorsa kaydırmalı kırpılır.
  const { f, cssW, cssH } = CSS_OK(1920, 1080, 700, 500);
  near(cssW, 1920, 2) && f.h <= 500 && cssH <= 1080.5 && cssH > 0
    ? ok('geniş + kısa panelde çerçeve panele sığıyor (genişlik yine 1920)')
    : bad('kısa panelde hesap bozuk', `cssW=${cssW.toFixed(1)} cssH=${cssH.toFixed(1)} f.h=${f.h}`);
}
{
  // Kırpma GERÇEKTEN oluyor: 1920×2160 çerçeve 700×500 panelde taşar →
  // yükseklik panele kırpılır, sayfa 2160'da değil kalan yükseklikte dizilir.
  const { f, cssW, cssH } = CSS_OK(1920, 2160, 700, 500);
  f.cropped && f.h <= 500 && cssH < 2160 && near(cssH, HEIGHT_OK(2160, 500, f.scale), 2) && near(cssW, 1920, 2)
    ? ok('yüksek çerçeve kaydırmalı kırpılıyor (genişlik yine 1920)')
    : bad('kırpma hesabı bozuk', `cssW=${cssW.toFixed(1)} cssH=${cssH.toFixed(1)} f=${JSON.stringify(f)}`);
}
{
  // Geniş çerçeve, PANEL YÜKSEKSE çerçeve taşabilir ama genişlik doğru kalır.
  const { f, cssW } = CSS_OK(1920, 1080, 1200, 1400);
  f.scale < 1 && near(cssW, 1920, 2) ? ok('yüksek panelde geniş çerçeve yalnız genişlikten küçülüyor') : bad('yüksek panelde hata', JSON.stringify(f));
}
{
  // Ölçüsüz (desktop): çerçeve yok, panelin tamamı.
  const f = fitFrame(0, 0, 640, 800);
  f.scale === 1 && f.w === 640 && f.h === 800 && f.fits && !f.cropped
    ? ok('ölçüsüz masaüstü panele uyar (ölçek yok, kırpma yok)')
    : bad('ölçüsüz masaüstü bozuk', JSON.stringify(f));
}
{
  // FIT_MIN: aşırı küçük ölçek yazılmaz (Chromium zoom tabanı).
  const { f } = CSS_OK(3840, 2160, 200, 200);
  f.scale >= FIT_MIN
    ? ok(`aşırı küçük panelde ölçek tabana saplanıyor (>= ${FIT_MIN}, gerçek ${f.scale})`)
    : bad('FIT_MIN uygulanmıyor', 'scale=' + f.scale);
}
{
  // Ölçülemez alan: güvenli değer, çökme yok.
  const tiny = fitFrame(1920, 1080, 10, 10);
  tiny.scale >= FIT_MIN && tiny.w > 0 && tiny.h > 0
    ? ok('ölçülemez alanda fitFrame güvenli değer döndürüyor')
    : bad('ölçülemez alanda fitFrame çöktü', JSON.stringify(tiny));
}
{
  // Eski davranışla karşılaştırma: 520px panel + 1280 çerçeve → eski kod 520
  // kopyasını 520'ye küçültürdü (sayfa 520px'te dizilirdi). Yeni 1280 korur.
  const legacy = Math.min(1280, 520);
  const { cssW } = CSS_OK(1280, 800, 520, 1400);
  cssW > legacy * 2
    ? ok(`regresyon kanıtı: 520px panelde CSS genişliği ${cssW.toFixed(0)} (eskiden ${legacy})`)
    : bad('kırpma geri geldi', `cssW=${cssW.toFixed(0)}`);
}

// ── 3) parseDeviceInput: ön ayar, aday, serbest ölçü ───────────────────────
const P = (raw, w, h, on = false) => parseDeviceInput(raw, w, h, on);
{
  const a = P('wide1440');
  a.ok && a.id === 'wide1440' && DEVICES[a.id].w === 1440 && DEVICES[a.id].h === 900
    ? ok('ön ayar: wide1440 → 1440×900')
    : bad('ön ayar wide1440 bozuk', JSON.stringify(a));
}
{
  const a = P('laptop');
  a.ok && a.id === 'wide1280' ? ok('aday: laptop → wide1280') : bad('aday laptop bozuk', JSON.stringify(a));
}
{
  const a = P('1440x900');
  a.ok && a.id === 'custom' && a.width === 1440 && a.height === 900
    ? ok('serbest ölçü: "1440x900" → custom 1440×900')
    : bad('serbest ölçü kısayolu bozuk', JSON.stringify(a));
}
{
  const a = P('390×844');
  a.ok && a.id === 'custom' && a.width === 390 && a.height === 844
    ? ok('serbest ölçü: "390×844" (unicode ayraç)')
    : bad('unicode ölçü kısayolu bozuk', JSON.stringify(a));
}
{
  const a = P('', 1366, 768);
  a.ok && a.id === 'custom' && a.width === 1366 && a.height === 768
    ? ok('serbest ölçü: width/height alanları')
    : bad('width/height ölçüsü bozuk', JSON.stringify(a));
}
{
  // REGRESYON: serbest genişlik iPhone UA'sı almamalı (eski hata buydu).
  const a = P('', 1440, 900);
  DEVICES[a.id].ua === ''
    ? ok('serbest ölçü mobil UA taşımıyor (dokunma emülasyonu da kapalı)')
    : bad('serbest ölçü UA taşıyor', DEVICES[a.id].ua);
}
{
  const a = P('off');
  a.ok && a.id === 'desktop' && a.width === 0 && a.height === 0
    ? ok('off → masaüstü (panelin tamamı)')
    : bad('off bozuk', JSON.stringify(a));
}
{
  const a = P('', 0, 0, false);
  a.ok && a.id === 'iphone12' ? ok('düz çağrı çerçevesizken iPhone açar') : bad('düz çağrı bozuk', JSON.stringify(a));
}
{
  const a = P('', 0, 0, true);
  a.ok && a.id === 'desktop' ? ok('düz çağrı çerçeve açıkken kapatır') : bad('çerçeve kapatma bozuk', JSON.stringify(a));
}
{
  const a = P('bulamıyorum');
  !a.ok && /bilinmeyen görünüm/.test(a.error || '') && /wide1920/.test(a.error || '')
    ? ok('bilinmeyen ad hata verir ve geçerli adları listeler')
    : bad('bilinmeyen ad yanlış davranıyor', JSON.stringify(a));
}
{
  const bad2 = DEVICE_ALIAS.off === 'desktop' && DEVICE_ALIAS.on === 'iphone12';
  bad2 ? ok('aday tablosu off/on tutarlı') : bad('aday tablosu off/on tutarsız', JSON.stringify(DEVICE_ALIAS));
}

// ── 4) DEVICES ≡ DEVICE_ORDER ≡ index.html <option> ────────────────────────
{
  const missing = DEVICE_ORDER.filter((id) => !DEVICES[id]);
  missing.length === 0
    ? ok(`DEVICE_ORDER'daki ${DEVICE_ORDER.length} ön ayar DEVICES'te var`)
    : bad('DEVICE_ORDER DEVICES dışında ad içeriyor', missing.join(', '));
}
{
  const extra = Object.keys(DEVICES).filter((id) => !DEVICE_ORDER.includes(id));
  extra.length === 0
    ? ok('DEVICES\'teki her ön ayar menü sırasında')
    : bad('DEVICES\'te menüde olmayan ön ayar var', extra.join(', '));
}
{
  const sel = /<select id="bpDevice"[\s\S]*?<\/select>/.exec(html);
  const opts = sel ? [...sel[0].matchAll(/value="([^"]+)"/g)].map((m) => m[1]) : [];
  const same = opts.length === DEVICE_ORDER.length && DEVICE_ORDER.every((id, i) => opts[i] === id);
  same
    ? ok(`index.html menüsü DEVICE_ORDER ile birebir aynı (${opts.length} seçenek)`)
    : bad('index.html menüsü DEVICE_ORDER ile uyuşmuyor', `html=[${opts.join(',')}] js=[${DEVICE_ORDER.join(',')}]`);
}
{
  // Masaüstü yatay seçenekleri gerçekten menüde görünüyor mu (etiket kontrolü).
  const labels = ['1280×800', '1440×900', '1920×1080', '800×1100', 'Özel boyut'];
  const miss = labels.filter((l) => !html.includes(l));
  miss.length === 0 ? ok('masaüstü yatay/dikey + özel boyut etiketleri menüde')
    : bad('menüde eksik etiket', miss.join(', '));
}
{
  const w = DEVICES.wide1920.w; const h = DEVICES.wide1920.h;
  html.includes(w + '×' + h)
    ? ok('1920 seçeneğinin ölçüsü DEVICES ile aynı')
    : bad('1920 ölçüsü DEVICES ile farklı', `DEVICES=${w}×${h}`);
}
{
  const hasSize = /id="bpSize"[\s\S]*id="bpW"[\s\S]*id="bpH"/.test(html);
  hasSize ? ok('özel ölçü girişleri index.html\'de (bpSize/bpW/bpH)') : bad('özel ölçü girişleri yok');
}

// ── 5) Ön ayar sözleşmeleri ────────────────────────────────────────────────
const WIDE = DEVICE_ORDER.filter((id) => /^wide|^tall/.test(id));
const MOBILE = ['iphone12', 'iphone-se', 'pixel5', 'galaxy-s20', 'ipad', 'tablet820'];
{
  const badUA = WIDE.filter((id) => DEVICES[id].ua !== '');
  badUA.length === 0
    ? ok('masaüstü ölçüleri mobil UA taşımıyor (' + WIDE.join(', ') + ')')
    : bad('masaüstü ölçüsü mobil UA taşıyor', badUA.join(', '));
}
{
  const badW = WIDE.filter((id) => !(DEVICES[id].w > 0 && DEVICES[id].h > 0));
  badW.length === 0 ? ok('masaüstü ölçülerinin tamamı gerçek ölçü taşıyor') : bad('ölçüsüz masaüstü ön ayarı var', badW.join(', '));
}
{
  // Geniş masaüstü çerçevesi panele sığmaz → ölçek zorunlu. Paneli 1100
  // (panelMaxWidth tavanı) ve yüksekliği 900 kabul edip kontrol et.
  const anyShrunk = WIDE.some((id) => fitFrame(DEVICES[id].w, DEVICES[id].h, 1088, 900).scale < 1);
  anyShrunk
    ? ok('geniş ön ayarlar panele sığmadığında küçültme devreye giriyor (kritik yol test edildi)')
    : bad('geniş ön ayarlar hiç küçülmüyor — sığdırma yolu ölü');
}
{
  const bad2 = MOBILE.filter((id) => !DEVICES[id].ua);
  bad2.length === 0 ? ok('telefon/tablet ön ayarlarının UA\'sı var') : bad('UA\'sız mobil ön ayar', bad2.join(', '));
}
{
  DEVICES.desktop.w === 0 && DEVICES.desktop.h === 0
    ? ok('desktop ölçüsüz (panelin tamamı)')
    : bad('desktop ölçü taşıyor', `${DEVICES.desktop.w}×${DEVICES.desktop.h}`);
}
{
  DEVICES.custom.w === 0 && DEVICES.custom.ua === ''
    ? ok('custom ölçüyü kullanıcıdan alıyor, UA taşımıyor')
    : bad('custom tanımı bozuk', JSON.stringify(DEVICES.custom));
}

// ── 6) Regresyon kapıları (kaynak metin) ──────────────────────────────────
{
  /Math\.min\(\s*d\.w\s*,\s*avail/.test(bjs)
    ? bad('ESKİ KIRPMA GERİ GELDİ: Math.min(d.w, availW)')
    : ok('eski kırpma deseni yok (genişlik panele kırpılmıyor)');
}
{
  /setDevice\(DEVICES\[id\]\s*\?\s*id\s*:\s*'iphone12'/.test(bjs)
    ? bad("ESKİ VARSAYILAN GERİ GELDİ: bilinmeyen ölçü → iphone12")
    : ok('bilinmeyen ölçü iphone12 tabanına düşmüyor');
}
{
  /setTouch\(t,\s*!!d\.on\)/.test(bjs)
    ? bad('dokunma yine çerçeveden türüyor (geniş masaüstü çerçevesi dokunma açardı)')
    : ok('dokunma UA\'ya bağlı (geniş masaüstü çerçevesinde kapalı)');
}
{
  /v\.setZoomFactor\(zoomOf\(t\)\)/.test(bjs)
    ? bad('zoom sığdırma oranını yok sayıyor')
    : ok('zoom, kullanıcı zoomu × sığdırma oranı olarak uygulanıyor');
}
{
  /setZoomFactor\(effectiveZoom\(t\)\)/.test(bjs) && /function effectiveZoom/.test(bjs)
    ? ok('effectiveZoom tanımlı ve applyZoom onu kullanıyor')
    : bad('effectiveZoom bağlı değil');
}
{
  /setStatus\(`görünüm:/.test(bjs)
    ? ok('durum metni "mobil görünüm" değil, ölçüyü söylüyor')
    : bad('durum metni güncellenmemiş');
}

// ── 7) KALICILIK: "tarayıcı hangi boyutta açılsın" hatırlanıyor mu ─────────
// Sözleşme iki katmanlı: (a) panelden seçilen ölçü cfg'ye yazılır (pencere
// varsayılanı, diskte yaşar), (b) sohbetin kendi kaydı varsa o kazanır, yoksa
// yeni sohbet cfg'den tohumlanır. Tohum SAF (deviceSeed) → aşağıda gerçekten
// çalıştırılır; cfg'ye yazan taraf kaynak metinle doğrulanır.
{
  const S = deviceSeed;
  // (b) sohbet kaydı kazanır.
  const a = S({ device: 'iphone12' }, { device: 'wide1920' });
  a.id === 'iphone12'
    ? ok('tohum: sohbetin kendi görünümü cfg varsayılanını EZER')
    : bad('tohum önceliği ters', JSON.stringify(a));
}
{
  // (a) kayıtsız (yeni) sohbet cfg'den tohumlanır — "ilk açıldığında aynı ölçü".
  const a = deviceSeed({}, { device: 'wide1440' });
  a.id === 'wide1440'
    ? ok('tohum: seçim kaydı olmayan sohbet kalıcı varsayılanı alır (yeni sohbet)')
    : bad('yeni sohbet kalıcı varsayılanı almıyor', JSON.stringify(a));
}
{
  const a = deviceSeed({}, {});
  a.id === 'desktop' && !a.width && !a.height
    ? ok('tohum: hiçbir kayıt yoksa ölçüsüz masaüstü')
    : bad('varsayılan masaüstü değil', JSON.stringify(a));
}
{
  // Bozuk alan adı çökmeye değil, GEÇERLİ varsayılana düşmeye yol açar.
  const a = deviceSeed({ device: 'nope' }, { device: 'pixel5' });
  a.id === 'pixel5' ? ok('tohum: bozuk görünüm adı reddedilir, cfg devreye girer') : bad('bozuk ad kaçtı', JSON.stringify(a));
}
{
  // Serbest ölçü KAYDININ İÇİNDEN gelir (cfg de olabilir) — aksi hâlde uygulama
  // her açılışta özel boyutu unuturdu.
  const a = deviceSeed({}, { device: 'custom', deviceWidth: 1440, deviceHeight: 900 });
  a.id === 'custom' && a.width === 1440 && a.height === 900
    ? ok('tohum: serbest ölçü kalıcı (1440×900 sonraki açılışta duruyor)')
    : bad('serbest ölçü kalıcı değil', JSON.stringify(a));
}
{
  const a = deviceSeed({ device: 'custom', deviceWidth: 390, deviceHeight: 844 }, { device: 'custom', deviceWidth: 1440, deviceHeight: 900 });
  a.width === 390 && a.height === 844
    ? ok('tohum: sohbetin kendi serbest ölçüsü cfg\'yi ezer (390×844)')
    : bad('serbest ölçü çakışması', JSON.stringify(a));
}
{
  // Hazır ön ayarın ölçüsü DEVICES'ten gelir; kayıttaki bayat ölçü yutturulmaz
  // (aksi hâlde "iPhone 12 · 1440×900" gibi saçma bir çerçeve doğardı).
  const a = deviceSeed({ device: 'iphone12', deviceWidth: 1440, deviceHeight: 900 }, {});
  a.id === 'iphone12' && !a.width && !a.height
    ? ok('tohum: hazır ön ayarda bayat kayıt ölçüsü yok sayılıyor (DEVICES tek kaynak)')
    : bad('bayat ölçü hazır ön ayara sızıyor', JSON.stringify(a));
}
{
  // cfg'ye yazan yol: kalıcılık sessizce ölmemeli.
  const hasFn = /function rememberDevice\(/.test(bjs);
  const saves = /state\.hooks\.saveCfg\(patch\)/.test(bjs);
  hasFn && saves
    ? ok('kalıcılık: rememberDevice cfg\'yi saveCfg ile diske yazıyor')
    : bad('cfg diske yazılmıyor — ölçü her açılışta unutulur', `fn=${hasFn} save=${saves}`);
}
{
  /if \(remember\) rememberDevice\(after\);/.test(bjs)
    ? ok('kalıcılık: setDevice kalıcı yazma yolunu görünür bir bayrakla çalıştırıyor')
    : bad('setDevice kalıcılığı çağırmıyor');
}
{
  // AJAN komutu kalıcı görünümü çalmamalı: responsive ölçüm yapan ajan, bir
  // kez iPhone'a geçip kullanıcının kalıcı ölçüsünü değiştirmemeli (K6).
  /remember:\s*false/.test(bjs)
    ? ok('kalıcılık: ajan /device komutu remember:false ile varsayılanı değiştirmiyor')
    : bad('ajan komutu kalıcı görünümü değiştiriyor (remember:false yok)');
}
{
  /const seed = deviceSeed\(sp, state\.cfg\);/.test(bjs)
    ? ok('kalıcılık: ensureScope tohumu deviceSeed\'den alıyor')
    : bad('ensureScope deviceSeed kullanmıyor — yeni sohbet kalıcı ölçüyü görmez');
}
{
  // Bozuk/yarım disk kaydı paneli kırmaz: custom ama ölçüsüz ya da serseri
  // ölçü → ölçüsüz masaüstü; hazır ön ayarda ölçü alanları temizlenir.
  const inits = /if \(!DEVICES\[state\.cfg\.device\]\) state\.cfg\.device = 'desktop';/.test(bjs)
    && /w >= 240 && w <= 3840 && h >= 240 && h <= 2160/.test(bjs);
  inits
    ? ok('kalıcılık: init bozuk cfg alanlarını doğruluyor (yarım serbest ölçü → masaüstü)')
    : bad('init cfg alanlarını doğrulamıyor');
}
{
  // Zoom KALICI DEĞİL: cfg'ye yazılmamalı (sohbet başına kalır, K6).
  /cfg:\s*\{[^}]*zoom/.test(bjs)
    ? bad('zoom cfg\'ye sızdı — yakınlaştırma sohbet başına kalmalı')
    : ok('kalıcılık: zoom cfg\'de değil (yakınlaştırma hâlâ sohbet başına)');
}

console.log('');
if (failures) {
  console.log(`${checks - failures}/${checks} geçti — ${failures} ihlal`);
  process.exit(1);
}
console.log(`${checks}/${checks} geçti — görünüm ölçüsü sözleşmesi sağlam`);