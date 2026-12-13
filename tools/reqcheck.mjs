// reqcheck — göreli require/inject yollarının HEPSİ çözülebiliyor mu?
//
// Neden var: çekirdek katman taşındığında (ör. legacy.js kökte, paths.js
// providers/ altında) bir `require('./legacy')` sessizce kırılır. CLI bunu
// try/catch içinde yuttuğu için denetimler yeşil kalırken uygulama açılışta
// "Cannot find module './legacy'" ile çöker. Bu kapı, kaymanın kaynağını
// yakalar: dosya taşınsa da göreli yol unutulmaz.
//
// Kapsam: depo kökündeki tüm .js/.mjs (node_modules, dist, .remona, artifacts
// ve geçici denetimler hariç). Yalnız GÖRELİ belirteçler denetlenir
// (paketler node_modules'tan gelir, taşınmaz).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// Bu dosya ESM; CommonJS yüklemek için köprü gerekir.
const require = createRequire(import.meta.url);

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
// `reference/` ve `build/` kaynak ağacı sayılmaz.
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'dist_build', 'release', '.remona', 'artifacts', '.runall', 'coverage', 'reference', 'build', 'nm', 'primary-runtime', 'dependencies']);
const SKIP_FILES = new Set(['_runall.mjs', 'reqcheck.mjs']);

let pass = 0;
let fail = 0;
const problems = [];

function check(name, ok, detail) {
  if (ok) { pass += 1; return; }
  fail += 1;
  problems.push(name + (detail ? ' — ' + detail : ''));
  console.log('FAIL ' + name + (detail ? '  (' + detail + ')' : ''));
}

function walk(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else if (/\.(js|mjs|cjs)$/.test(entry.name)) {
      if (SKIP_FILES.has(entry.name)) continue;
      out.push(full);
    }
  }
  return out;
}

// require.resolve yalnız gerçek dosya sistemine bakar; burada dosyayı AÇIP
// yüklemeden, verilen adayların var olup olmadığına bakıyoruz (yan etkisiz).
function resolves(fromDir, spec) {
  const base = path.resolve(fromDir, spec);
  const candidates = [base, base + '.js', base + '.mjs', base + '.cjs', base + '.json', path.join(base, 'index.js')];
  return candidates.some((c) => {
    try { return fs.statSync(c).isFile(); } catch { return false; }
  });
}

// Konumdan önceki tırnaklar dengeli mi? Dengesizse konum bir string
// literal'in İÇİNDEDİR (kapatılmamış ya da kapanmamış tırnak). Yorumlar ve
// şablonlar kabaca ele alınır — amaç yanlış pozitifi kesmek, JS ayrıştırıcısı
// değil. Kaçışlı tırnaklar (\\') atlanır.
// Yorum İÇİNDEKİ `require('./x')` metni import değildir: denetimler kendi
// açıklamalarında bu dizgeyi anıyor (ör. "göreli `require('./sandbox')`
// çözümlemesi bozulmasın"). Satır ve blok yorumları kabaca ayıklanır.
function insideComment(src, index) {
  const lineStart = src.lastIndexOf('\n', index - 1) + 1;
  const linePrefix = src.slice(lineStart, index);
  const slashes = linePrefix.indexOf('//');
  if (slashes >= 0) {
    // `http://…` gibi dizge içi çift eğik çizgi yanlış pozitif üretmesin:
    // satır yorumundan önce tırnak dengesi bozuksa yorum sayılmaz.
    const before = linePrefix.slice(0, slashes);
    const quotes = (before.match(/(['"`])/g) || []).length;
    if (quotes % 2 === 0) return true;
  }
  const open = src.lastIndexOf('/*', index);
  if (open < 0) return false;
  const close = src.lastIndexOf('*/', index);
  return close < open;
}

function insideStringLiteral(src, index) {  let quote = null;
  for (let i = 0; i < index; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue; }
    // Yorum satırları: kapatılmamış tırnak taşımasın.
    if (ch === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl === -1 ? src.length : nl; continue; }
    if (ch === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end === -1 ? src.length : end + 1; continue; }
  }
  return quote !== null;
}

const files = walk(ROOT, []);
check('dosya taraması boş değil', files.length > 20, String(files.length));

let totalSpecs = 0;
let dynamic = 0;

for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const dir = path.dirname(file);

  // `require('...')` ve `require.resolve('...')` çağrıları. Yalnız tam sabit
  // belirteçler denetlenir; birleştirme/şablon içeren yollar dinamiktir.
  const re = /\brequire(?:\.resolve)?\(\s*(['"])([^'"\n]+)\1/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    // Denetimler kaynak metni ararken `require('./x')` DIZGİSİ yazabilir
    // (örn. `has(mainSrc, "require('./browser/observe')")`). Böyle bir
    // eşleşme gerçek bir import değildir; çağrının kendisi bir string
    // literal içindeyse atlanır — yoksa yanlış dizinden çözülüp kırık
    // görünür (denetimin kendi klasörü çözüm tabanı olur).
    if (insideComment(src, m.index)) continue;
    if (insideStringLiteral(src, m.index)) continue;
    const spec = m[2];
    if (!/^\.\.?\//.test(spec)) continue;
    totalSpecs += 1;
    if (spec.includes('${') || /\+\s*['"]/.test(spec) || spec.includes(' + ')) { dynamic += 1; continue; }
    const line = src.slice(0, m.index).split('\n').length;
    check('göreli yol çözülüyor: ' + rel + ':' + line, resolves(dir, spec), spec);
  }
}

console.log('taranan dosya: ' + files.length + ' · denetlenen göreli yol: ' + totalSpecs + ' (dinamik atlanan: ' + dynamic + ')');

// migrate() gerçekten çalışıyor mu? Yanlış dizinden require edilen legacy.js
// yüzünden bozulan tek yol bu; isim denetimi yetmez, ÇAĞIRILMASI gerekir.
{
  const sandbox = fs.mkdtempSync(path.join(ROOT, '.reqcheck-'));
  process.env.REMONA_USER_DATA = sandbox;
  try {
    const mod = require(path.join(ROOT, 'providers', 'paths.js'));
    const notes = mod.migrate();
    check('paths.migrate() çalışıyor', Array.isArray(notes), JSON.stringify(notes));
  } catch (e) {
    check('paths.migrate() çalışıyor', false, String((e && e.message) || e));
  } finally {
    delete process.env.REMONA_USER_DATA;
    try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch { /* yoksay */ }
  }
}

console.log('\nreqcheck: ' + pass + '/' + (pass + fail) + ' geçti');
if (fail) {
  console.log('kırık yollar:\n  ' + problems.join('\n  '));
  process.exit(1);
}
console.log('PASS');