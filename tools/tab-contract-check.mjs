// Sekme sözleşmesi — `role="tablist"` / `role="tab"` / `role="separator"`
// üçlüsünün ARIA ve klavye kurallarını statik olarak ölçer.
//
// Neden var: yan panel şeridi `role="tablist"` taşıyordu ama sekmeler bir kat
// derinde, iki düğme ise listenin İÇİNDEYDİ; tarayıcı sekmeleri `div role="tab"`
// idi ve `tabindex` taşımadığı için klavyeyle hiç odaklanamıyordu; kapatma
// düğmesi `role="tab"` içine gömülü olduğundan ekran okuyucuda okunmuyordu.
// Üçü de gözle görülmez, testle düşmez — bu yüzden kapı gerekiyor.
//
// Koşu: node tools/tab-contract-check.mjs  → ihlalde çıkış 1.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// `--html <yol>`: duyarlılık testi için başka bir işaretleme dosyası verilebilir
// (gerçek dosyaya dokunmadan ihlal enjekte edip kapının yakaladığını kanıtlar).
const htmlArgIdx = process.argv.indexOf('--html');
const htmlPath = htmlArgIdx > 0 && process.argv[htmlArgIdx + 1]
  ? path.resolve(process.argv[htmlArgIdx + 1])
  : path.join(root, 'renderer', 'index.html');

const html = fs.readFileSync(htmlPath, 'utf8');
const jsFiles = fs.readdirSync(path.join(root, 'renderer')).filter((f) => f.endsWith('.js'));
const js = Object.fromEntries(jsFiles.map((f) => [f, read('renderer/' + f)]));

let fail = 0;
const bad = (msg) => { console.log('FAIL ' + msg); fail++; };
const ok = (msg) => console.log('PASS ' + msg);

// ── yardımcı: bir açılış etiketinden dengeli kapanışa kadar inner HTML ──────
function inner(htmlText, startIdx) {
  const open = /^<([a-zA-Z][\w-]*)\b[^>]*>/.exec(htmlText.slice(startIdx));
  if (!open) return null;
  const tag = open[1];
  let i = startIdx + open[0].length;
  let depth = 1;
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'g');
  re.lastIndex = i;
  let m;
  while ((m = re.exec(htmlText))) {
    if (m[1] === '/') depth--;
    else if (!/\/>$/.test(m[0])) depth++;
    if (depth === 0) return { inner: htmlText.slice(i, m.index), text: htmlText.slice(startIdx, re.lastIndex) };
  }
  return { inner: htmlText.slice(i), text: htmlText.slice(startIdx) };
}

// (A) HTML'de her role="tablist" YALNIZ sekme barındırır.
//     Sekme olmayan düğme/girdi listenin içinde olamaz: ARIA tablist yalnız
//     role="tab" (ve group/presentation) çocuk kabul eder.
const lists = [...html.matchAll(/<[a-zA-Z][\w-]*\b[^>]*role="tablist"[^>]*>/g)];
if (!lists.length) bad('hiç role="tablist" bulunamadı (beklenen: yan panel + tarayıcı + çekmece)');
for (const L of lists) {
  const id = (L[0].match(/id="([\w-]+)"/) || [])[1] || '(id yok)';
  const b = inner(html, L.index);
  if (!b) { bad(`tablist ${id}: gövde okunamadı`); continue; }
  const tabs = (b.inner.match(/role="tab"/g) || []).length;
  const buttons = (b.inner.match(/<button\b/g) || []).length;
  const inputs = (b.inner.match(/<(input|select|textarea)\b/g) || []).length;
  if (tabs === 0 && buttons === 0 && inputs === 0) { ok(`tablist ${id}: boş kap (JS dolduruyor)`); continue; }
  if (buttons > tabs || inputs > 0) {
    bad(`tablist ${id}: içinde ${buttons} düğme / ${inputs} girdi var, ${tabs} sekme — sekme olmayan kontrol tablist içinde olamaz`);
  } else ok(`tablist ${id}: ${tabs} sekme, yabancı kontrol yok`);
}

// (B) Her role="tab" aria-selected taşır — HTML ve JS şablonları.
const tabSites = [
  ...[...html.matchAll(/<[a-zA-Z][\w-]*\b[^>]*role="tab"[^>]*>/g)].map((m) => ['index.html', m[0]]),
  ...Object.entries(js).flatMap(([f, s]) =>
    [...s.matchAll(/<[a-zA-Z][\w-]*\b[^>]*role="tab"[^>]*>/g)].map((m) => [f, m[0]])
  ),
];
for (const [file, tag] of tabSites) {
  const id = (tag.match(/id="([\w-]+)"/) || [])[1] || (tag.match(/class="([^"]*)"/) || [])[1] || '(adsız)';
  if (!/aria-selected/.test(tag)) bad(`${file}: role="tab" ${id} aria-selected taşımıyor`);
  else ok(`${file}: role="tab" ${id} aria-selected var`);
}

// (C) JS'in ÜRETTİĞİ sekmeler: aria-controls + tabindex + roving tabindex.
for (const [f, s] of Object.entries(js)) {
  if (!/role="tab"/.test(s)) continue;
  const missing = ['aria-selected', 'aria-controls', 'tabindex'].filter((a) => !s.includes(a));
  if (missing.length) bad(`${f}: üretilen sekmelerde eksik: ${missing.join(', ')}`);
  else ok(`${f}: üretilen sekmelerde aria-selected + aria-controls + tabindex var`);
  // Klavye sözleşmesi: şeridi üreten/dinleyen dosya ok tuşlarını da bilmeli.
  if (!/ArrowRight/.test(s) || !/ArrowLeft/.test(s)) bad(`${f}: sekme şeridinde ok tuşu gezinmesi yok`);
  else ok(`${f}: ok tuşu gezinmesi var`);
}

// (D) Hiçbir role="tab" İÇİNDE odaklanabilir öğe yok (iç içe düğme/dialog).
//     Tarayıcı şablonu kapatma düğmesini içerir ama tabindex="-1" ile sekme
//     sırasının dışında tutar; bu §E'de doğrulanır.
for (const [file, tag] of tabSites) {
  const idx = file === 'index.html' ? html.indexOf(tag) : js[file].indexOf(tag);
  const src = file === 'index.html' ? html : js[file];
  const tail = src.slice(idx, idx + tag.length + 600);
  const end = tail.indexOf('</' + (/^<([a-zA-Z][\w-]*)/.exec(tag) || [])[1] + '>');
  if (end < 0) continue;
  const body = tail.slice(tag.length, end);
  if (/<button\b/.test(body) && !/tabindex="-1"/.test(body)) {
    bad(`${file}: role="tab" ${tag.slice(0, 40)}… içinde sekme sırasına giren düğme var`);
  }
}

// (E) Kapatma düğmeleri tabindex="-1" taşımalı: role="tab" içindeki odak
//     durağı ekran okuyucuda okunmaz, sekme sırasını da bozar.
for (const [f, s] of Object.entries(js)) {
  const closes = [...s.matchAll(/<button[^>]*class="[^"]*tab-x[^"]*"[^>]*>/g)].map((m) => m[0]);
  for (const c of closes) {
    if (!/tabindex="-1"/.test(c)) bad(`${f}: sekme kapatma düğmesi tabindex="-1" taşımıyor`);
    else ok(`${f}: sekme kapatma düğmesi sekme sırası dışında`);
  }
}

// (F) role="separator" sözleşmesi: yön + değer + odaklanabilirlik.
const seps = [...html.matchAll(/<[a-zA-Z][\w-]*\b[^>]*role="separator"[^>]*>/g)].map((m) => m[0]);
if (!seps.length) console.log('INFO role="separator" yok (kontrol edilecek yüzey yok)');
for (const tag of seps) {
  const id = (tag.match(/id="([\w-]+)/) || [])[1] || '(adsız)';
  const need = ['aria-orientation', 'aria-valuenow', 'aria-valuemin', 'aria-valuemax', 'tabindex'];
  const miss = need.filter((a) => !tag.includes(a));
  if (miss.length) bad(`separator ${id}: eksik ${miss.join(', ')}`);
  else ok(`separator ${id}: yön + değer + odaklanabilirlik tam`);
}

// (G) Klavye değeri: ayırıcıyı taşıyan JS dosyası ok tuşuyla genişlik değiştirmeli.
const sepOwner = Object.entries(js).filter(([, s]) => /browserSplit/.test(s)).map(([f]) => f);
for (const f of sepOwner) {
  const s = js[f];
  if (/browserSplit/.test(s) && !(/ArrowLeft/.test(s) && /ArrowRight/.test(s) && /keydown/.test(s))) {
    bad(`${f}: ayırıcı yalnız sürüklemeyle çalışıyor (WCAG 2.5.7 klavye yolu yok)`);
  } else if (/keydown/.test(s)) ok(`${f}: ayırıcıda klavye yolu var`);
}

// (H) Statik sekme PANEL gösterir: `aria-controls` → var olan öğe → role="tabpanel".
// Ölçülen boşluk: geliştirici çekmecesinin üç sekmesi ve mağazanın iki sekmesi
// `aria-controls` taşımıyordu, panel öğelerinde `role="tabpanel"` yoktu. Ekran
// okuyucu sekmeyi hiçbir içerikle eşleştiremiyordu; hiçbir test bunu görmez.
const tagOf = (id) => {
  const m = new RegExp('<[a-zA-Z][\\w-]*\\b[^>]*\\bid="' + id + '"[^>]*>').exec(html);
  return m ? m[0] : null;
};
for (const [file, tag] of tabSites) {
  if (file !== 'index.html') continue; // JS şablonları §C'de ölçülür
  const id = (tag.match(/id="([\w-]+)"/) || [])[1] || '(adsız)';
  const controls = (tag.match(/aria-controls="([\w-]+)"/) || [])[1];
  if (!controls) { bad(`index.html: sekme ${id} aria-controls taşımıyor (panel bağı yok)`); continue; }
  const target = tagOf(controls);
  if (!target) { bad(`index.html: sekme ${id} → #${controls} HEDEF YOK`); continue; }
  if (!/role="tabpanel"/.test(target)) { bad(`index.html: #${controls} role="tabpanel" taşımıyor`); continue; }
  if (!/aria-labelledby="[\w-]+"/.test(target) && !/aria-label="/.test(target)) {
    bad(`index.html: #${controls} panelinin erişilebilir adı yok`);
    continue;
  }
  ok(`index.html: sekme ${id} → #${controls} paneli bağlı`);
}

// (I) Şerit başına TEK odak durağı (roving tabindex): şerit, sekme sırasında
// bir duraktır; her sekme ayrı durak olursa Tab tuşu şeritte takılır.
for (const L of lists) {
  const id = (L[0].match(/id="([\w-]+)"/) || [])[1] || (L[0].match(/class="([^"]+)"/) || [])[1] || '(adsız)';
  const b = inner(html, L.index);
  if (!b) continue;
  const total = (b.inner.match(/role="tab"/g) || []).length;
  if (!total) continue; // JS dolduruyor → §C
  const zeros = (b.inner.match(/tabindex="0"/g) || []).length;
  const minus = (b.inner.match(/tabindex="-1"/g) || []).length;
  if (zeros === 1 && minus === total - 1) ok(`tablist ${id}: roving tabindex doğru (1 durak / ${total} sekme)`);
  else bad(`tablist ${id}: roving tabindex bozuk — ${zeros} × "0", ${minus} × "-1", ${total} sekme`);
}

// (J) Görünüm seçici TAB DEĞİLDİR: ekran anahtarı (Sohbet|Coder) ve alt-ajan
// kapsamı AYNI bölgenin içeriğini süzer, ayrı panel açmaz — bu yüzden
// `radiogroup`/`radio` + `aria-checked` olmalı. `radio` üzerinde `aria-selected`
// geçersizdir; ikisi bir arada yazılırsa ekran okuyucu durumu okuyamaz.
const radios = [...html.matchAll(/<[a-zA-Z][\w-]*\b[^>]*role="radio"[^>]*>/g)].map((m) => m[0]);
const groups = [...html.matchAll(/<[a-zA-Z][\w-]*\b[^>]*role="radiogroup"[^>]*>/g)].map((m) => m[0]);
if (!radios.length) bad('hiç role="radio" yok (görünüm seçicileri sahte tablist olabilir)');
for (const g of groups) {
  if (!/aria-label="|aria-labelledby="/.test(g)) bad(`radiogroup ${g.slice(0, 44)}…: erişilebilir ad yok`);
}
for (const r of radios) {
  const label = r.replace(/\s+/g, ' ').slice(0, 52);
  if (!/aria-checked/.test(r)) bad(`radio ${label}… aria-checked taşımıyor`);
  else if (/aria-selected/.test(r)) bad(`radio ${label}… hâlâ aria-selected taşıyor (radio'da geçersiz)`);
}
if (radios.length && radios.every((r) => /aria-checked/.test(r) && !/aria-selected/.test(r))) {
  ok(`${radios.length} görünüm seçici radio doğru (aria-checked, aria-selected yok)`);
}

// (K) Seçiciyi güncelleyen JS de aynı özniteliği yazmalı. Ölçülen bug: HTML
// `role="tab"` + `aria-selected` derken `subagents-admin.js` `aria-pressed`
// yazıyordu — iki taraf hiç buluşmuyordu ve seçim ekran okuyucuda donuk kalıyordu.
const setterPairs = [
  ['app.js', '#screenSwitch .ss-btn', 'aria-checked'],
  ['subagents-admin.js', 'data-sa-scope', 'aria-checked'],
];
for (const [f, needle, attr] of setterPairs) {
  const s = js[f];
  if (!s) continue;
  if (s.includes(needle) && s.includes(`setAttribute('${attr}'`)) ok(`${f}: ${needle} → ${attr} yazıyor`);
  else bad(`${f}: ${needle} için ${attr} yazımı yok (ARIA durumu güncellenmiyor)`);
}

console.log(fail ? `\n${fail} sekme sözleşmesi ihlali` : '\nSekme sözleşmesi: tüm iddialar geçti');
process.exit(fail ? 1 : 0);
