// reMona — ölü CSS sınıf denetimi (Dal C / TASARIM-PLANI-2026-10-17.md).
//
// Yöntem: styles.css'teki sınıf seçicilerini toplar; renderer/ altındaki
// HTML ve JS dosyalarında şu biçimlerde arar:
//   class="a b c" · classList.add/remove/toggle/contains('a') ·
//   className = 'a' · querySelector('.a') · getElementById (id'ler ayrıca) ·
//   şablon birleştirme ('x-' + var, `x-${…}`, `${a}-b`) → önek olarak aranır.
//
// Uyarı: şablonla üretilen adlar (ör. `ms-${kind}`) yanlış "ölü" verebilir;
// bu yüzden betik ÖNEK EŞLEŞMESİNİ de kabul eder (`.bp-` gibi kök parçalar).
// Çıktı bir ADAY listesidir — silmeden önce elle doğrulanmalıdır.
//
// SİLME YÖNTEMİ (2026-10-18’de uygulandı; 80 sınıf / 188 satır silindi):
//   1) Havuz TÜM depodur (renderer + providers + kök), dist*/out/artifacts ve
//      .tmp-*/_* geçici dosyalar HARİÇ — mobil arayüzün HTML’i
//      providers/mobile-page.js içinde yaşar, yalnız renderer/ taramak yanıltır.
//   2) Kanıt SINIF TOKEN’ı düzeyinde aranır: class="…" (kaçışlı tırnak dahil),
//      className=, setAttribute(‘class’,…), classList.*, querySelector(‘.x’) ve
//      şablon öneki (`x-${v}` → x-). Kök eşleşmesi (substring) KULLANILMAZ:
//      "hook" kökü runBeforeHooks fonksiyon adında geçtiği için yanlış "canlı" der.
//   3) Bir kural ancak seçicisinin HER bileşik parçası en az bir ölü sınıf
//      taşıyorsa silinebilir (`.rc-chip.on`, `.prov-head .grow` gibi).
//      Sınıf içermeyen parça (`span:last-child`) kanıtsız sayılır → atlanır.
//   4) Silinecek kural kendi satırının BAŞINDA başlamalı ve kapanış `}`
//      sonrası aynı satırda başka kural olmamalı (komşu kuralı götürmemek için).
//   5) Uygulama sonrası üç kanıt zorunlu: süslü parantez dengesi 0, em dash/tırnak
//      sayısı korunmuş, ve "kalan her satır eski dosyada sırayla var" (yalnız silme).
//   Ölçüm: 938 sınıf → 80 doğrulanmış ölü → 93 erişilemez kural / 188 satır;
//   aday listesi 109 → 54. Kalan adaylar karma seçici artıklarıdır.
// Koşu: node tools/deadcss-check.mjs [--json]
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const renderer = path.join(root, 'renderer');

// ── 1) CSS'ten sınıf adlarını topla ─────────────────────────────────────────
const css = fs.readFileSync(path.join(renderer, 'styles.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, ' ');
const cssClasses = new Set();
for (const m of css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) cssClasses.add(m[1]);

// ── 2) Kaynak havuzu: TÜM depo (renderer + providers + kök), node_modules hariç ──
// Önemli: mobil arayüzün HTML'i providers/mobile-page.js içinde yaşar (masaüstü
// arayüzünün sunucu tarafından servis edilen eşi). Yalnız renderer/ taramak
// canlı sınıfları "ölü" gösterir.
const SKIP_DIR = new Set(['node_modules', '.git', 'dist', 'dist_build', 'dist_fixed', 'dist_new', 'out', 'artifacts', '.remona']);
const sources = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name) && !/^dist_/.test(e.name)) walk(path.join(dir, e.name)); continue; }
    if (/\.(html|js|mjs|cjs)$/.test(e.name) && !/^\.tmp-/.test(e.name) && !/^_/.test(e.name)) sources.push(path.join(dir, e.name));
  }
}
walk(root);

// İkon/asset dosyaları: SVG içindeki class adları da "kullanım" sayılır.
const pool = [];
for (const f of sources) {
  const rel = path.relative(root, f).replace(/\\/g, '/');
  let txt = fs.readFileSync(f, 'utf8');
  pool.push({ rel, txt });
}
// assets/*.svg (ikon içi sınıflar)
const assets = path.join(root, 'assets');
if (fs.existsSync(assets)) {
  for (const e of fs.readdirSync(assets)) {
    if (!/\.svg$/i.test(e)) continue;
    pool.push({ rel: 'assets/' + e, txt: fs.readFileSync(path.join(assets, e), 'utf8') });
  }
}

// ── 3) Kullanım kanıtı: sınıf TOKEN'ı düzeyinde ─────────────────────────────
// Yalnız sınıf TOKEN'ı olarak geçen adlar canlı sayılır:
//   class="a b c" (HTML/şablon) · className = 'a b' · setAttribute('class', 'a b')
//   classList.add|remove|toggle|contains('a') · querySelector/closest/matches('.a')
// Böylece 'hook' kökünün runBeforeHooks gibi fonksiyon adlarında geçmesi yanlış
// "canlı" saymaz. Şablonla üretilen adlar (`x-${v}`, 'x-' + v) önek olarak kabul
// edilir — silme kararında güvenli taraf.
const usedTokens = new Set();
const prefixUsed = new Set();
for (const { txt } of pool) {
  for (const m of txt.matchAll(/class\s*=\s*["'`]([^"'`]*)["'`]/g)) {
    for (const tok of m[1].split(/\s+/)) if (tok && !/[$\\{}]/.test(tok)) usedTokens.add(tok);
  }
  for (const m of txt.matchAll(/className\s*=\s*["'`]([^"'`]*)["'`]/g)) {
    for (const tok of m[1].split(/\s+/)) if (tok && !/[$\\{}]/.test(tok)) usedTokens.add(tok);
  }
  for (const m of txt.matchAll(/setAttribute\(\s*["'`]class["'`]\s*,\s*["'`]([^"'`]*)["'`]/g)) {
    for (const tok of m[1].split(/\s+/)) if (tok && !/[$\\{}]/.test(tok)) usedTokens.add(tok);
  }
  for (const m of txt.matchAll(/(?:classList\.(?:add|remove|toggle|contains)|querySelector(?:All)?|closest|matches)\(\s*["'`]\.?([\w-]+)["'`]/g)) usedTokens.add(m[1]);
  // şablon önekleri: `gt-code c-${code}` gibi tırnaksız birleştirmeler de sayılır
  // ÖNEMLİ (ölü CSS tuzağı): önek TAMPER yakalanmalı. Tembel nicelik
  // 'md-alert-' + k ifadesinde yalnız 'alert-' alır ve beş canlı
  // `md-alert-*` sınıfını yanlışlıkla 'ölü' listesine koyar. Önek, tırnaktan
  // hemen önceki tam sınıf öneğidir.
  for (const m of txt.matchAll(/([_a-zA-Z][\w-]*?)-\$\{/g)) prefixUsed.add(m[1] + '-');
  for (const m of txt.matchAll(/['"`]([A-Za-z][\w-]*[-_])['"`]\s*\+/g)) prefixUsed.add(m[1]);
}

function used(name) {
  if (usedTokens.has(name)) return true;
  for (const pre of prefixUsed) if (name.startsWith(pre)) return true;
  return false;
}

const dead = [];
for (const c of [...cssClasses].sort()) {
  if (!used(c)) dead.push(c);
}

// ── 4) Bilinen canlı istisnalar (elle doğrulanmış; gerekçesiyle) ────────────
const KNOWN_LIVE = new Set([
  // JS'te dinamik durum sınıfları (veri ile kurulur, harf dizesi olarak geçer)
  'open', 'on', 'active', 'selected', 'cursor', 'done', 'err', 'ok', 'warn',
  'in', 'out', 'show', 'hide', 'live', 'off', 'bad', 'new', 'now', 'held',
  'dragging', 'armed', 'sens', 'stale', 'missing', 'secure', 'insecure',
  'healthy', 'blocked', 'disabled', 'running', 'idle', 'pending', 'zoomed',
  'collapsible', 'draft', 'signed-in', 'office-mode', 'settings-open',
  'col-resize', 'row-resize', 'light', 'dark', 'main', 'madd', 'add',
  'primary', 'deny', 'timeout', 'sensitive', 'cont', 'stop', 'sample',
  'vision', 'price', 'ctx', 'reason', 'free', 'oauth', 'test', 'now',
  'anim-in', 'boot-done', 'anim', 'mounted', 'spin', 'open', 'cmd',
]);

const realDead = dead.filter((c) => !KNOWN_LIVE.has(c));

// ── 5) sunum ────────────────────────────────────────────────────────────────
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ total: cssClasses.size, candidates: realDead }, null, 2));
} else {
  console.log('— ölü CSS adayı taraması (renderer + assets) —');
  console.log('CSS sınıf sayısı      : ' + cssClasses.size);
  console.log('kaynak dosya sayısı   : ' + pool.length);
  console.log('bilinen canlı istisna : ' + KNOWN_LIVE.size);
  console.log('ADAY (elle doğrulanmalı): ' + realDead.length);
  for (const c of realDead) console.log('   .' + c);
  console.log('\nNot: şablonla üretilen adlar (ör. `ms-${kind}`) önek eşleşmesiyle');
  console.log('canlı sayılır; aday listesi silme değil İNCELEME listesidir.');
}
// Kapı DEĞİL: çıkış kodu her zaman 0 (aday listesi bilgilendirme amaçlı).
process.exit(0);
