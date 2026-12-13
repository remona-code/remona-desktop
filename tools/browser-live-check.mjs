// browser-live-check — algı (perception) katmanının GERÇEK TARAYICIDA ölçümü.
//
// NEDEN AYRI: tools/browser-bench.mjs statik ayrıştırma yapar. Gölge kök,
// çerçeve, 5K liste ve takvim ızgarası çalışma anında <script> ile kurulur;
// statik ayrıştırma onları göremez ve dürüstçe `skipped` yazar. "Ölçemedim"
// ile "çalışıyor" aynı şey değildir — bu kapı o boşluğu kapatır.
//
// NASIL: renderer/browser.js içindeki SNAPSHOT_SRC metni GERÇEK dosyadan
// dilimlenip enterpolasyonları (çekirdek + sabitler) çözülür, sonra bir
// Electron BrowserWindow fixture'ı yükler ve TAM O İFADE sayfada koşar.
// Yani ölçülen şey ürünün kendi kodu; taklit bir yeniden yazım değil.
//
// SÖZLEŞME: gerçek tarayıcı gerektirir (Electron). Bulunamazsa kapı KIRMIZI
// demez, `atlandı` der ve 0 ile çıkar — ama o zaman ölçüm yapılmadığını
// yüksek sesle söyler.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(ROOT, 'tools', 'fixtures', 'browser');
const OUT = path.join(FIX, 'live-baseline.json');
const EXPR_FILE = path.join(FIX, '.live-expr.js');

let checks = 0;
let failures = 0;
const ok = (n) => { checks++; console.log('  ok  ' + n); };
const bad = (n, d) => { checks++; failures++; console.log('  FAIL ' + n + (d ? ' — ' + d : '')); };
const info = (n) => console.log('  ·   ' + n);

const argv = process.argv.slice(2);
const NO_WRITE = argv.includes('--no-write') || argv.includes('--json');
const DUMP = argv.includes('--dump');

// ── 1) SNAPSHOT_SRC'ı GERÇEK kaynaktan kur ─────────────────────────────────
const bjs = fs.readFileSync(path.join(ROOT, 'renderer', 'browser.js'), 'utf8');

// ── 0) ÖN KOŞUL: kaynak dosyanın KENDİSİ ayrıştırılabilir olmalı ────────────
// Neden ayrı bir kapı: bu sürücü metni DİLİMLER, JS olarak ayrıştırmaz.
// Şablon dizesinin içine kaçan tek bir backtick dosyayı bozar, ama
// dilimlenmiş ifade yine geçerli olur — yani kapı, ÇALIŞMAYAN bir dosyadan
// "ölçtüm, geçti" diyebilir. Bunu bir kez yaşadık (backtick'li yorum satırı
// renderer/browser.js'i bozdu, bu kapı yine de 15/16 yeşil verdi). Artık önce
// dosyanın kendisi ayrıştırılır; dilimler ondan SONRA güvenilirdir.
try {
  new vm.Script(bjs, { filename: 'renderer/browser.js' });
  ok('renderer/browser.js sözdizimi geçerli (dilimler güvenilir)');
} catch (e) {
  bad('renderer/browser.js sözdizimi BOZUK — bu kapının ölçümü geçersiz', String((e && e.message) || e));
  console.log(`\n0/${checks} geçti — kaynak ayrıştırılamıyor`);
  process.exit(1);
}

// keepTail: sonlandırıcının ŞABLON İÇİNDE kalan kısmı. Çekirdek düz bildirim
// listesidir ve kapanışı yoktur (keepTail 0). Sarmalayıcı ise bir IIFE'dir:
// kaynakta satır `  })()\`;` şeklindedir, yani `})()` hâlâ ŞABLONUN İÇİNDEDİR,
// yalnız backtick+noktalı virgül dışarıdadır. Kuyruğu dahil etmezsek dilim
// IIFE'yi kapatmadan biter ve ifade `Unexpected end of input` verir.
function sliceTemplate(src, header, terminator, keepTail = 0) {
  const start = src.indexOf(header);
  if (start < 0) throw new Error('bulunamadı: ' + header);
  const from = start + header.length;
  const end = src.indexOf(terminator, from);
  if (end < 0) throw new Error('kapanış bulunamadı: ' + header + ' (' + JSON.stringify(terminator) + ')');
  return src.slice(from, end + keepTail);
}

function constNum(src, name) {
  const m = new RegExp('const ' + name + '\\s*=\\s*(\\d+)').exec(src);
  if (!m) throw new Error('sabit bulunamadı: ' + name);
  return m[1];
}

let expr;
try {
  const core = sliceTemplate(bjs, 'const SNAPSHOT_CORE_SRC = `', '\n  `;');
  const wrap = sliceTemplate(bjs, 'const SNAPSHOT_SRC = `', '\n  })()`;', '\n  })()'.length);
  // Değiştirme FONKSİYON biçiminde: dize verilirse `$&`, `$'`, `$`` gibi diziler
  // değiştirme metni olarak yorumlanır ve çekirdeği sessizce bozardı.
  expr = wrap
    .replace('${SNAPSHOT_CORE_SRC}', () => core)
    .replace(/\$\{MAX_ELEMENTS\}/g, () => constNum(bjs, 'MAX_ELEMENTS'))
    .replace(/\$\{SNAP_TEXT_CHARS\}/g, () => constNum(bjs, 'SNAP_TEXT_CHARS'));
  const left = expr.match(/\$\{[A-Za-z_]/);
  if (left) throw new Error('çözülmemiş enterpolasyon kaldı: ' + left[0]);
  // Erken doğrulama: dilim bozuksa Electron hiç başlamadan burada patlasın.
  // (Aksi hâlde hata, sayfanın kendi konsol hatası gibi görünür — yanıltıcı.)
  try {
    new Function('return (' + expr + ')');
  } catch (e) {
    throw new Error('dilimlenen ifade sözdizimi bozuk: ' + String((e && e.message) || e));
  }
  fs.writeFileSync(EXPR_FILE, expr, 'utf8');
  ok(`SNAPSHOT_SRC GERÇEK kaynaktan kuruldu (çekirdek ${core.length} + sarmalayıcı ${wrap.length} karakter)`);
} catch (e) {
  bad('anlık görüntü ifadesi kurulamadı', String((e && e.message) || e));
  console.log(`\n0/${checks} geçti — ifade kurulamadı`);
  process.exit(1);
}

// ── 2) Electron'u bul ve koştur ────────────────────────────────────────────
let electronPath = null;
try { electronPath = require('electron'); } catch { electronPath = null; }
if (!electronPath || !fs.existsSync(electronPath)) {
  console.log('  ·   Electron bulunamadı — canlı ölçüm YAPILMADI (atlandı, kırmızı değil).');
  console.log('\nATLANDI: canlı ölçüm yapılamadı (Electron yok)');
  process.exit(0);
}

const report = { generatedAt: new Date().toISOString(), source: 'renderer/browser.js::SNAPSHOT_SRC', fixtures: [] };

function runHarness() {
  return new Promise((resolve) => {
    const child = spawn(electronPath, [
      path.join(FIX, 'live-harness.cjs'),
      '--expr', EXPR_FILE,
      '--dir', FIX,
      '--out', OUT,
      '--width', '1440',
      '--height', '900',
    ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => { log += String(d); });
    child.stderr.on('data', (d) => { log += String(d); });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* bitti */ } }, 120000);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, log }); });
  });
}

console.log('— canlı ölçüm (gerçek Chromium) —');
const run = await runHarness();
if (!fs.existsSync(OUT)) {
  bad('canlı ölçüm çıktısı yok', `exit=${run.code} ${run.log.trim().slice(0, 300)}`);
  console.log(`\n${checks - failures}/${checks} geçti`);
  process.exit(1);
}
const live = JSON.parse(fs.readFileSync(OUT, 'utf8'));
report.fixtures = live.fixtures;
const by = (name) => live.fixtures.find((f) => f.fixture === name) || null;

const errors = live.fixtures.filter((f) => f.status !== 'measured');
errors.length === 0
  ? ok(`canlı ölçüm tamamlandı: ${live.fixtures.length} fixture, hata yok`)
  : bad('canlı ölçümde hata', errors.map((e) => `${e.fixture}: ${e.error}`).join(' | '));

// ── 3) ÇEKİRDEK SÖZLEŞMESİ: statikte "skipped" olanlar burada ÖLÇÜLÜR ──────

// (a) GÖLGE DOM — açık kök taranmalı.
{
  const f = by('shadow-form');
  if (!f || f.status !== 'measured') bad('gölge form ölçülemedi');
  else {
    f.shadowNodes > 0
      ? ok(`gölge DOM: açık kök taranıyor (${f.shadowNodes} düğüm shadow=open)`)
      : bad('gölge DOM: açık kök taranmıyor', `shadowNodes=${f.shadowNodes} interactive=${f.interactive}`);
    const email = f.names.find((n) => n.tag === 'input' && /gölge e-posta/i.test(n.name || ''));
    email
      ? ok(`gölge DOM: e-posta alanı bulundu (${email.ref}, shadow=${email.shadow})`)
      : bad('gölge DOM: içerideki e-posta alanı bulunamadı', JSON.stringify(f.names.map((n) => n.name).slice(0, 12)));
    const submit = f.names.find((n) => /gölge gönder/i.test(n.name || ''));
    submit
      ? ok(`gölge DOM: gönder düğmesi bulundu (${submit.ref}, shadow=${submit.shadow})`)
      : bad('gölge DOM: gönder düğmesi bulunamadı');
    // KAPALI kök: API'da okunamaz. GÖRÜYORMUŞ GİBİ YAPMAMALIYIZ.
    const claimedClosed = f.names.some((n) => n.shadow === 'closed');
    !claimedClosed
      ? ok('gölge DOM: kapalı kök için UYDURMA yok (okunamayan kök görüldü denmiyor)')
      : bad('gölge DOM: kapalı kök okunmuş gibi gösteriliyor');
  }
}

// (b) AYNI KÖKEN ÇERÇEVE — içeriği taranmalı.
{
  const f = by('iframe-same');
  if (!f || f.status !== 'measured') bad('aynı köken çerçeve ölçülemedi');
  else {
    f.frameNodes > 0
      ? ok(`çerçeve (aynı köken): içerik tarandı (${f.frameNodes} düğüm frame etiketli)`)
      : bad('çerçeve (aynı köken): içerik taranmıyor', `frameNodes=${f.frameNodes}`);
    const inner = f.names.find((n) => /çerçeve düğmesi/i.test(n.name || ''));
    inner
      ? ok(`çerçeve (aynı köken): iç düğme bulundu (${inner.ref}, frame="${inner.frame}")`)
      : bad('çerçeve (aynı köken): iç düğme bulunamadı', JSON.stringify(f.names.map((n) => n.name).slice(0, 12)));
    const field = f.names.find((n) => /çerçeve içi arama/i.test(n.name || ''));
    field
      ? ok('çerçeve (aynı köken): iç arama alanı bulundu')
      : bad('çerçeve (aynı köken): iç arama alanı bulunamadı');
  }
}

// (c) ÇAPRAZ KÖKEN ÇERÇEVE — okunamadığı DÜRÜSTÇE bildirilmeli.
{
  const f = by('iframe-cross');
  if (!f || f.status !== 'measured') bad('çapraz köken çerçeve ölçülemedi');
  else {
    const cross = (f.unreadable || []).some((u) => u.reason === 'cross-origin');
    cross
      ? ok(`çerçeve (çapraz köken): okunamadığı bildiriliyor (${(f.unreadable || []).map((u) => u.frame + ':' + u.reason).join(', ')})`)
      : bad('çerçeve (çapraz köken): sessizce yutuluyor', JSON.stringify(f.unreadable));
    const leaked = f.names.some((n) => /erişilemez/i.test(n.name || ''));
    !leaked
      ? ok('çerçeve (çapraz köken): erişilemez içerik UYDURULMUYOR')
      : bad('çerçeve (çapraz köken): erişilemez içerik varmış gibi listeleniyor');
    const main = f.names.find((n) => /ana sayfa düğmesi/i.test(n.name || ''));
    main
      ? ok('çerçeve (çapraz köken): ana sayfanın kendi öğeleri yine görünüyor')
      : bad('çapraz köken çerçeve ana sayfa öğelerini de düşürdü');
  }
}

// (d) TARİH SEÇİCİ — kapalıyken gün ızgarası GÖRÜNMEMELİ (gizli = tıklanamaz).
{
  const f = by('date-picker');
  if (!f || f.status !== 'measured') bad('tarih seçici ölçülemedi');
  else {
    const trigger = f.names.find((n) => /tarih seç/i.test(n.name || ''));
    trigger
      ? ok(`tarih seçici: tetik düğmesi bulundu (${trigger.ref})`)
      : bad('tarih seçici: tetik düğmesi bulunamadı');
    const day = f.names.find((n) => /\d+ Ekim 2026/.test(n.name || ''));
    !day
      ? ok('tarih seçici: KAPALI panelin 31 gün düğmesi listelenmiyor (gizli = tıklanamaz)')
      : bad('tarih seçici: gizli gün düğmeleri listeye sızmış', day.name);
    info(`tarih seçici: kapalıyken ${f.interactive} etkileşimli öğe (31 gün gizli)`);
  }
}

// (e) 5K SAYFA — tavan TUTMALI ve ölçüm makul sürede bitmeli.
{
  const f = by('huge-5k');
  if (!f || f.status !== 'measured') bad('5K sayfa ölçülemedi');
  else {
    f.interactive <= 140
      ? ok(`5K sayfa: etkileşimli öğe tavanı tutuyor (${f.interactive} ≤ 140)`)
      : bad('5K sayfa: tavan aşıldı', String(f.interactive));
    f.ms < 5000
      ? ok(`5K sayfa: anlık görüntü ${f.ms} ms (tavan 5000)`)
      : bad('5K sayfa: anlık görüntü çok yavaş', f.ms + ' ms');
    // BULGU (kapı değil): 5000 bağlantı tavana dayanınca sayfanın SONUNDAKİ
    // hedef düğme listeye hiç giremiyor. Sessiz budama ajanı kör bırakır.
    const hedef = f.names.find((n) => /hedef düğme/i.test(n.name || ''));
    info(hedef
      ? `5K sayfa: sayfa sonundaki "Hedef düğme" de listeye girdi (${hedef.ref})`
      : '5K sayfa BULGU: 5000 bağlantı tavana dayanıyor ve sayfa SONUNDAKİ "Hedef düğme" hiç listelenmiyor — budama sessiz (P5: önem sıralaması / bölge taraması gerekir)');
  }
}

if (DUMP) {
  for (const f of live.fixtures) {
    if (f.status !== 'measured') continue;
    console.log(`\n─── ${f.fixture} — kök ${f.roots}, düğüm ${f.nodes}, etkileşimli ${f.interactive}, derinlik ${f.maxDepth} ───`);
    console.log(f.tree.split('\n').slice(0, 24).join('\n'));
    if (f.unreadable && f.unreadable.length) console.log('okunamayan: ' + JSON.stringify(f.unreadable));
  }
}

console.log('— canlı ölçüm özeti —');
for (const f of live.fixtures) {
  if (f.status !== 'measured') { console.log(`  ${f.fixture}: HATA`); continue; }
  console.log(`  ${f.fixture}: kök ${f.roots}, ${f.nodes} düğüm, ${f.interactive} etkileşimli, derinlik ${f.maxDepth}, ` +
    `shadow ${f.shadowNodes}, frame ${f.frameNodes}, ${f.ms} ms` +
    (f.unreadable && f.unreadable.length ? `, okunamayan ${f.unreadable.length}` : ''));
}

if (!NO_WRITE) {
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('  taban yazıldı: tools/fixtures/browser/live-baseline.json');
}

console.log(`\n${checks - failures}/${checks} geçti${failures ? ` — ${failures} KIRMIZI` : ''}`);
process.exit(failures ? 1 : 0);
