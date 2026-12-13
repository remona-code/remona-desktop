// reMona — boşluk ölçeği kapısı (check:spacing).
//
// NEDEN VAR: 4px ızgarası DESIGN.md'de yazılı bir sözleşmeydi ama hiçbir kapı
// ölçmüyordu. Ölçüm: 1.168 boşluk bildiriminin ~%70'i ızgara dışıydı
// (7px, 9px, 11px, 18px, 22px, 30px, 34px, 38px…). Izgara dışı değer iki
// bileşeni yan yana koyunca 1-2px kayma üretir; kimse fark etmez, birikir.
//
// ÜÇ SERT İDDİA (ihlalde çıkış 1):
//   1. SABİT satır içi ölçü yasağı — index.html'de style="…" içinde
//      padding/margin/gap/font-size/width/height/border-radius varsa ihlal.
//      Değeri çalışma zamanında hesaplanan satır içi ölçü (style="width:${pct}%")
//      yalnız JS şablonlarında meşrudur; işaretlemede sabit ölçü yazılmaz.
//   2. YARDIMCI SINIF sözleşmesi — HTML'de kullanılan her yardımcı sınıf
//      CSS'te tanımlı olmalı. Satır içinden sınıfa taşınan kalıp stilsiz
//      kalırsa sessizce ölçüsüz bir öğe doğar.
//   3. TOKEN bütünlüğü — referans verilen her var(--sp-N) tanımlı olmalı.
//
// YUMUŞAK EKSEN (uyarı, kırmızı DEĞİL): ızgara dışı px değerleri sayılır ve
// ilk 10 tanesi listelenir. Kademeli geçiş sürerken kapı kırmızı olmasın;
// hedef sıfıra indirmek, ama ölçüyü görünür tutmak.
//
// Koşu: node tools/spacing-check.mjs → sert ihlalde çıkış 1.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const RD = path.join(root, 'renderer');
const css = fs.readFileSync(path.join(RD, 'styles.css'), 'utf8');
// `--html <yol>`: duyarlılık testi için başka bir işaretleme dosyası taranır
// (kapının gerçekten yakaladığını kanıtlamanın yolu: sahte bir sınıf enjekte et).
const htmlArg = process.argv.indexOf('--html');
const html = fs.readFileSync(htmlArg > -1 ? process.argv[htmlArg + 1] : path.join(RD, 'index.html'), 'utf8');

const BOX_PROPS = /(?:^|[\s;])(padding|padding-[a-z]+|margin|margin-[a-z]+|gap|row-gap|column-gap|inset)\s*:/;

let bad = 0;
const fail = (msg) => { bad++; console.log('FAIL ' + msg); };
const pass = (msg) => console.log('PASS ' + msg);

// ── 1. sabit satır içi ölçü ────────────────────────────────────────────────
const inline = [...html.matchAll(/\sstyle="([^"]*)"/g)].map((m) => m[1]);
const offenders = inline.filter((v) => BOX_PROPS.test(v) || /(?:^|[\s;])(?:font-size|width|height|border-radius)\s*:/.test(v));
if (offenders.length) fail(`sabit satır içi ölçü: ${offenders.length} yerde (ilk: ${offenders[0].slice(0, 60)})`);
else pass('sabit satır içi ölçü: işaretlemede yok (0)');

// ── 2. sınıf sözleşmesi: HTML'de yazılan her sınıf ya CSS'te ya da izinli ───
//
// ESKİDEN burada sabit bir `HELPERS` listesi vardı: yalnız listedeki sınıflar
// denetleniyordu. Sonuç: listede olmayan bir sınıf HİÇ BAKILMADAN geçiyordu —
// `.text-input` ve `.relay-input` tam bu yüzden aylarca stilsiz kaldı; iki
// girdi kutusu koyu arayüzün ortasında tarayıcı varsayılanıyla (açık zeminli)
// çiziliyordu. Artık TÜM sınıflar taranır; stil taşımayanlar tek tek gerekçesiyle
// burada listelenir. Yeni bir "süs" sınıfı eklemek bu satıra gerekçe yazmayı
// gerektirir — sessizce stilsiz sınıf eklenemez.
const NO_STYLE_INTENTIONAL = new Set([
  // Yalnız JS'in durum işaretlediği kancalar (CSS'te kural gerektirmez).
  'ob-imode', 'ob-theme',
  // Kabı değil çocukları biçimlenen bağlama noktaları.
  'pg-meters',            // içine plangate.js `.plan-meter` HTML'i yazıyor
  // Üst öğesinden miras alan düz metin sarmalayıcıları.
  'art-fb-text', 'sa-signin-label',
]);
const cssHasClass = (name) => new RegExp('\\.' + name.replace(/-/g, '\\-') + '(?![-\\w])').test(css);
const usedClasses = new Set();
for (const m of html.matchAll(/class="([^"]*)"/g)) {
  for (const c of m[1].split(/\s+/)) if (c) usedClasses.add(c);
}
const styleless = [...usedClasses].filter((c) => !cssHasClass(c) && !NO_STYLE_INTENTIONAL.has(c));
if (styleless.length) fail(`stilsiz sınıf: ${styleless.join(', ')}`);
else pass(`sınıf sözleşmesi: HTML'deki ${usedClasses.size} sınıfın hepsi CSS'te ya da gerekçeli istisnada`);
for (const dead of NO_STYLE_INTENTIONAL) {
  if (!usedClasses.has(dead)) fail(`istisna listesinde artık kullanılmayan sınıf: ${dead}`);
}

// ── 3. token bütünlüğü ─────────────────────────────────────────────────────
const defined = new Set([...css.matchAll(/^\s*--sp-(\d+)\s*:/gm)].map((m) => m[1]));
const refs = new Set([...css.matchAll(/var\(--sp-(\d+)\)/g)].map((m) => m[1]));
const missing = [...refs].filter((n) => !defined.has(n));
if (missing.length) fail(`tanımsız boşluk tokenı: ${missing.map((n) => '--sp-' + n).join(', ')}`);
else pass(`boşluk tokenı: ${refs.size} referansın hepsi tanımlı (${defined.size} token)`);

// ── yumuşak: ızgara dışı px değerleri ──────────────────────────────────────
const SCALE = new Set(['0', '2', '4', '6', '8', '10', '12', '14', '16', '20', '24', '32', '40', '48']);
const off = new Map();
for (const m of css.matchAll(/(?:^|[\s{])((?:padding|margin|gap|row-gap|column-gap)(?:-[a-z]+)?)\s*:\s*([^;{}]+);/g)) {
  for (const token of m[2].split(/\s+/)) {
    const px = /^(-?\d+(?:\.\d+)?)px$/.exec(token);
    if (!px) continue;
    const abs = px[1].replace(/^-/, '');
    if (!SCALE.has(abs)) off.set(token, (off.get(token) || 0) + 1);
  }
}
const top = [...off.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
if (top.length) {
  console.log(`UYARI ızgara dışı boşluk: ${top.reduce((s, [, n]) => s + n, 0)} bildirim · ` +
    top.map(([v, n]) => `${v}×${n}`).join(' '));
  console.log('      (kademeli geçiş — hedef 0; bu satır kapıyı DÜŞÜRMEZ)');
} else pass('ızgara dışı boşluk: yok');

if (bad) { console.log(`\nBAŞARISIZ — ${bad} sert ihlal`); process.exit(1); }
console.log('\nBOŞLUK SÖZLEŞMESİ TAM — 3 sert iddia sağlandı');
