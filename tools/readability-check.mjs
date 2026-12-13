#!/usr/bin/env node
// check:readability — S5 (gövde seçimi) + S6 (Markdown) sözleşmesi.
//
// Bu dosya AĞA ÇIKMAZ ve Electron başlatmaz: yalnız `providers/readability.js`
// ile `providers/search.js:buildPageResult` saf fonksiyonlarını sentetik
// fixture'lar üzerinde ölçer. (Ağa çıkan bir denetim CI'ya bağlanamaz.)
//
// Ölçülen iddialar (plan §6 S5/S6 kabul maddeleri):
//   (a) doküman sayfasında menü/çerez/ilgili-yazı metni ÇIKTIDA YOK
//   (b) kod bloğu birebir korunur (satır sayısı + ilk/son satır)
//   (c) tablo satır/sütun sayısı korunur
//   (d) SPA fixture'ında güvenli geri düşüş devreye girer, çıktı boş değil
//   (e) düz-metin karakteri azalır (gürültü dışlanır) — ölçülen değerler
//   (f) `fetchPage` dönüş şekli DEĞİŞMEZ (ok/url/title/host/text/truncated/chars)
// ve ek olarak: kesme güvenliği (yarım fence yok), göreli bağlantı çözümü,
// `javascript:` bağlantısının düz metne düşmesi, hoşgörülü ayrıştırma.
//
// Kullanım: node tools/readability-check.mjs   (bitince çıktı: PASS/FAIL)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const R = require(path.join(appDir, 'providers', 'readability.js'));
const search = require(path.join(appDir, 'providers', 'search.js'));

const FIXTURES = path.join(appDir, 'tools', 'fixtures', 'readability');
const BASE = 'https://ornek.test/docs/kurulum';
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

let pass = 0;
const failures = [];
function check(name, ok, detail) {
  if (ok) { pass++; return; }
  failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
}

/** Markdown sözdizimi işaretlerini atıp yalnız metni sayar (belirteç göstergesi). */
const plainChars = (md) => String(md)
  .replace(/^[#>\-*|`~]+\s?/gm, '')
  .replace(/\|/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .length;

const FILES = ['docs-page.html', 'blog-post.html', 'forum-thread.html', 'spa-empty.html', 'table-heavy.html', 'code-page.html', 'news-noisy.html'];
const extracted = new Map();
for (const f of FILES) extracted.set(f, R.extractContent(read(f), { baseUrl: BASE }));

// ── (a) gürültü metni dışarıda ────────────────────────────────────────────
// Her fixture için O SAYFAYA ÖZEL gürültü ifadeleri: başlık/gövde metniyle
// yanlışlıkla örtüşmesin diye tam cümle seçildi.
const JUNK = {
  'docs-page.html': ['çerez kullanır', 'İlgili yazılar', 'Pro sürüme geçin', 'Tüm hakları saklıdır', 'Fiyatlandırma'],
  'blog-post.html': ['Yorumlar (3)', 'Bunları da okuyun', 'bültene abone olun', 'Çok faydalı oldu', 'Backend', 'performans ipuçları'],
  'forum-thread.html': ['Questions', 'How to debug fetch', 'JSON field naming', 'Related'],
  'news-noisy.html': ['Kabul ediyorum', 'İlgili haberler', 'Yorumlar (4)', 'Künye', 'Gündem Medya', 'sürdürülemez'],
  'table-heavy.html': ['>Docs<', '© 2026'],
  'code-page.html': ['Kod Sayfası'],
};
for (const [f, words] of Object.entries(JUNK)) {
  const md = extracted.get(f).markdown;
  const hit = words.filter((w) => md.includes(w));
  check(`(a) ${f}: gürültü dışlandı`, hit.length === 0, hit.join(' | '));
}
// MENÜ/gezinme bağlantıları hiç görünmemeli (bağlantı metni olarak da).
check('(a) menü bağlantıları yok', !/\[(Backend|DevOps|Fiyatlandırma|Destek|Questions|Tags)\]\(/.test(extracted.get('docs-page.html').markdown + extracted.get('blog-post.html').markdown + extracted.get('forum-thread.html').markdown));

// ── (b) kod bloğu birebir ────────────────────────────────────────────────
const codeMd = extracted.get('code-page.html').markdown;
const py = /```python\n([\s\S]*?)\n```/.exec(codeMd);
check('(b) kod bloğu dil etiketiyle geldi', !!py, py ? 'fence bulundu' : 'python fence yok');
if (py) {
  const srcBlock = /<pre><code class="language-python">([\s\S]*?)<\/code><\/pre>/.exec(read('code-page.html'))[1];
  const expect = R.decodeEntities(srcBlock).replace(/^\n+|\n+$/g, '');
  const got = py[1];
  check('(b) kod gövdesi BİREBİR', got === expect, got === expect ? `${got.split('\n').length} satır` : `fark: kaynak ${expect.length} / çıktı ${got.length} karakter`);
  check('(b) ilk satır korundu', got.split('\n')[0] === 'import re', JSON.stringify(got.split('\n')[0]));
  check('(b) son satır korundu', got.split('\n').slice(-1)[0] === '    print(tokenize("b = 34"))', JSON.stringify(got.split('\n').slice(-1)[0]));
  check('(b) girinti korundu', /\n    tokens = \[\]\n/.test(got));
  check('(b) kaçışlanmış `<` çözüldü', got.includes('(?P<name>') && got.includes('\\d+'), 'entity çözümü');
}
// İçinde ``` geçen kod bloğu dört tikle sarılmalı (yoksa blok erken kapanır).
check('(b) ters tik içeren blok 4 tikle sarıldı', /````bash\n[\s\S]*?```[\s\S]*?\n````/.test(codeMd), codeMd.match(/````bash/g) ? 'var' : 'yok');

// ── (c) tablo yapısı ─────────────────────────────────────────────────────
const tableMd = extracted.get('table-heavy.html').markdown;
const cfgBlock = tableMd.split('\n\n').find((b) => b.startsWith('| Alan |'));
check('(c) yapılandırma tablosu pipe biçiminde', !!cfgBlock);
if (cfgBlock) {
  const rows = cfgBlock.split('\n');
  check('(c) sütun sayısı 5', (rows[0].match(/\|/g) || []).length === 6, rows[0]);
  check('(c) başlık satırı doğru', rows[0] === '| Alan | Tür | Varsayılan | Aralık | Açıklama |', rows[0]);
  check('(c) ayırıcı satır var', /^\| --- \| --- \| --- \| --- \| --- \|$/.test(rows[1]), rows[1]);
  // 1 başlık + 1 ayırıcı + 6 veri satırı = 8
  check('(c) satır sayısı 8 (başlık+ayırıcı+6 veri)', rows.length === 8, String(rows.length));
  check('(c) hücre içeriği korundu', cfgBlock.includes('| zamanAsimi | sayı | 15000 | 1000–60000 | İstek zaman aşımı (ms) |'));
}
const errBlock = tableMd.split('\n\n').find((b) => b.startsWith('| Kod |'));
check('(c) ikinci tablo (th yok → ilk satır başlık) 2 sütun', !!errBlock && (errBlock.split('\n')[0].match(/\|/g) || []).length === 3, errBlock ? errBlock.split('\n')[0] : 'yok');

// ── (d) SPA geri düşüşü ──────────────────────────────────────────────────
const spa = extracted.get('spa-empty.html');
check('(d) SPA: geri düşüş devreye girdi', spa.fallback === true, `fallback=${spa.fallback}`);
check('(d) SPA: çıktı boş değil', spa.markdown.trim().length > 0, `${spa.markdown.length} karakter`);
check('(d) SPA: başlık <title>dan', spa.title === 'Uygulama — Yükleniyor…', spa.title);
check('(d) normal sayfada geri düşüş YOK', extracted.get('docs-page.html').fallback === false);
check('(d) kod sayfasında geri düşüş YOK', extracted.get('code-page.html').fallback === false);

// ── (e) karakter kazancı (ölçülen) ───────────────────────────────────────
let oldTotal = 0;
let plainTotal = 0;
for (const f of FILES) {
  oldTotal += search.htmlToText(read(f)).length;
  plainTotal += plainChars(extracted.get(f).markdown);
}
const savedPct = Math.round(100 - (100 * plainTotal) / oldTotal);
check('(e) düz-metin toplam azalma ≥ %20', savedPct >= 20, `ölçüldü %${savedPct} (eski ${oldTotal} → yeni ${plainTotal})`);
const noisy = extracted.get('news-noisy.html');
const noisyPct = Math.round(100 - (100 * plainChars(noisy.markdown)) / search.htmlToText(read('news-noisy.html')).length);
check('(e) gürültü-ağırlıklı sayfada azalma ≥ %55', noisyPct >= 55, `ölçüldü %${noisyPct}`);
check('(e) kod/tablo sayfasında şişme ≤ %20', extracted.get('table-heavy.html').markdown.length <= 1.2 * search.htmlToText(read('table-heavy.html')).length);

// ── (f) fetchPage dönüş şekli değişmedi ──────────────────────────────────
const html = read('docs-page.html');
const page = search.buildPageResult(html, 'text/html; charset=utf-8', BASE);
const KEYS = ['title', 'text', 'truncated', 'chars', 'fallback'];
check('(f) buildPageResult alanları sabit', Object.keys(page).sort().join(',') === KEYS.slice().sort().join(','), Object.keys(page).join(','));
check('(f) HTML yolu Markdown döndürüyor', page.text.includes('# Kurulum') && page.text.includes('```bash'));
check('(f) chars kesilmemiş uzunluk', page.chars === R.extractContent(html, { baseUrl: BASE }).markdown.length, String(page.chars));
check('(f) küçük sayfa truncated=false', page.truncated === false);
const clipped = search.buildPageResult(html, 'text/html', BASE, { maxChars: 200 });
check('(f) maxChars uygulanıyor', clipped.text.length <= 200, String(clipped.text.length));
check('(f) truncation dürüst', clipped.truncated === true);
check('(f) kesme sonrası fence dengeli', (() => {
  const n = (clipped.text.match(/^\s*(`{3,}|~{3,})/gm) || []).length;
  return n % 2 === 0;
})(), 'fence sayısı çift');
const jsonPage = search.buildPageResult('{"a":1}', 'application/json', 'https://a.test/x');
check('(f) JSON yolu ham gövde', jsonPage.text === '{"a":1}' && jsonPage.title === 'a.test');
const txtPage = search.buildPageResult('x'.repeat(500), 'text/plain', 'https://a.test/x', { maxChars: 100 });
check('(f) düz metin yolu eski davranış', txtPage.text.length === 100 && txtPage.truncated === true && txtPage.chars === 500);

// ── kesme (clipMarkdown) güvenliği ───────────────────────────────────────
const huge = `# Başlık\n\nKısa bir giriş paragrafı burada.\n\n\`\`\`js\n${Array.from({ length: 60 }, (_, i) => `console.log(${i});`).join('\n')}\n\`\`\`\n\nSon paragraf.`;
const cut = R.clipMarkdown(huge, 120);
check('kesme: truncated=true', cut.truncated === true);
check('kesme: yarım fence YOK', (cut.text.match(/^\s*`{3,}/gm) || []).length % 2 === 0, cut.text.slice(-40));
check('kesme: içerik korundu', cut.text.startsWith('# Başlık'));
// Tek bir dev blok tavana sığmazsa: sert kesim + fence DENGELENİR.
const giant = '```\n' + Array.from({ length: 400 }, (_, i) => `satır ${i} içerik metni`).join('\n') + '\n```';
const gcut = R.clipMarkdown(giant, 300);
check('kesme: dev blokta dahi fence dengeli', (gcut.text.match(/^\s*`{3,}/gm) || []).length % 2 === 0, String((gcut.text.match(/^\s*`{3,}/gm) || []).length));
check('kesme: tavan aşılmaz (dengelenmiş)', gcut.text.length <= 320, String(gcut.text.length));
check('kesme: sınır altı dokunulmaz', R.clipMarkdown('kısa metin', 100).truncated === false);
// Paragraf sınırı: sonu yarım cümleyle biten bir blok eklenmemeli.
const multi = Array.from({ length: 20 }, (_, i) => `## Başlık ${i}\n\nParagraf ${i} metni burada devam ediyor ve yeterince uzun.`).join('\n\n');
const mcut = R.clipMarkdown(multi, 200);
check('kesme: blok sınırında keser', mcut.text.endsWith('yeterince uzun.'), JSON.stringify(mcut.text.slice(-30)));
check('kesme: blok bütünlüğü (yarım başlık yok)', !/\n## Başlık \d+$/.test(mcut.text));

// ── bağlantı politikası ─────────────────────────────────────────────────
check('bağlantı: göreli adres mutlaklaşır', R.resolveHref('/docs/api', BASE) === 'https://ornek.test/docs/api');
check('bağlantı: javascript: reddedilir', R.resolveHref('javascript:alert(1)', BASE) === '');
check('bağlantı: data: reddedilir', R.resolveHref('data:text/html,x', BASE) === '');
check('bağlantı: mailto reddedilir', R.resolveHref('mailto:a@b.c', BASE) === '');
check('bağlantı: #fragment atılır', R.resolveHref('#install', BASE) === '');
check('bağlantı: http korunur', R.resolveHref('https://x.test/y#z', BASE) === 'https://x.test/y');
check('bağlantı: markdown çıktısında mutlak', extracted.get('docs-page.html').markdown.includes('(https://ornek.test/docs/api)'));

// ── hoşgörülü ayrıştırma ────────────────────────────────────────────────
const messy = '<div class="a > b"><p>bir<p>iki</div><script>if (a < b) { }</script><ul><li>x<li>y</ul>';
const mroot = R.parseHtml(messy);
const mtext = R.documentMarkdown(messy);
check('ayrıştırma: kapanmayan etiketler yutulur', mtext.includes('bir') && mtext.includes('iki'));
check('ayrıştırma: script içeriği çıkmaz', !mtext.includes('a < b') && !/if \(a/.test(mtext));
check('ayrıştırma: liste maddeleri ayrı', /- x\n- y/.test(mtext), JSON.stringify(mtext));
check('ayrıştırma: tırnak içi > etiketi bozmaz', R.parseHtml('<a title="x > y" href="/z">t</a>').children.length > 0 && mroot.children.length > 0);
check('ayrıştırma: yorum atlanır', !R.documentMarkdown('a<!-- gizli -->b').includes('gizli'));
check('ayrıştırma: boş girdi çökmez', R.extractContent('').markdown === '' && R.extractContent(null).markdown === '');
check('ayrıştırma: dengesiz etiket çökmez', typeof R.documentMarkdown('<div><span></p></div>') === 'string');

// ── gizli/gürültü etiketleri ────────────────────────────────────────────
check('gizli: display:none dışlanır', !R.documentMarkdown('<p>görünür</p><div style="display:none">gizli metin</div>').includes('gizli metin'));
check('gizli: aria-hidden dışlanır', !R.extractContent('<article><p>' + 'dolu '.repeat(120) + '</p><div aria-hidden="true">saklı</div></article>').markdown.includes('saklı'));
check('gizli: hidden dışlanır', !R.documentMarkdown('<p>a</p><span hidden>saklı2</span>').includes('saklı2'));
check('gürültü: script/style/svg dışarıda', !R.documentMarkdown('<style>p{color:red}</style><p>metin</p><svg><text>vektör</text></svg>').match(/color:red|vektör/));

// ── varlık çözümü ───────────────────────────────────────────────────────
// Boşluk sayımına bağlı tek dize karşılaştırması yerine parça parça: amaç
// `&nbsp;`in TEK boşluğa dönüştüğünü ölçmek (tam dizenin boşluk sayısı
// düzenleyicide kayabiliyor ve iddiayı yanlış kırmızıya düşürüyordu).
check('entity: adlandırılmış (kısa)', R.decodeEntities('&amp;') === '&' && R.decodeEntities('&lt;') === '<' && R.decodeEntities('&gt;') === '>');
check('entity: nbsp tek boşluk', R.decodeEntities('x&nbsp;y') === 'x y', JSON.stringify(R.decodeEntities('x&nbsp;y')));
check('entity: tipografik', R.decodeEntities('&hellip;') === '…' && R.decodeEntities('&mdash;') === '—');
check('entity: ondalık', R.decodeEntities('&#39;x&#39;') === "'x'");
check('entity: onaltılık', R.decodeEntities('&#x27;y&#x27;') === "'y'");
check('entity: geçersiz dokunulmaz', R.decodeEntities('&#0;') === '&#0;');

// ── forum: soru + cevap birlikte (climbSafe) ────────────────────────────
const forumMd = extracted.get('forum-thread.html').markdown;
check('forum: cevap gövdesi kaybolmadı', forumMd.includes('büyük-küçük harf'), forumMd.slice(0, 80));
check('forum: başlık h1den', extracted.get('forum-thread.html').title.startsWith('TypeError: Cannot read properties'), extracted.get('forum-thread.html').title);
check('forum: iki kod bloğu da var', (forumMd.match(/```/g) || []).length === 4, String((forumMd.match(/```/g) || []).length));

// ── blog: yorum ilgisiz bloklar dışında, yapı korunur ───────────────────
const blogMd = extracted.get('blog-post.html').markdown;
check('blog: alıntı > ile', blogMd.includes('> İyi bir çıkarıcı'));
check('blog: sıralı liste 1./2./3.', /\n1\. /.test(blogMd) && /\n2\. /.test(blogMd) && /\n3\. /.test(blogMd));
check('blog: başlık hiyerarşisi', blogMd.includes('# Neden Markdown?') && blogMd.includes('## Bağlam penceresi bir bütçedir'));
check('blog: bağlantı metni hedefiyle', blogMd.includes('[Ayşe Yılmaz](https://ornek.test/yazar/ayse)'));

// ── NEGATİF TEST: davranış kapatılınca iddialar kırmızıya düşer mi? ──────
// Bu bölüm kapının kendisini denetler. `documentMarkdown` = ana gövde SEÇİMİ
// YOK (tüm belge) yolu; puanlama devre dışı kaldığında çıktı tam olarak ona
// benzer. O durumda gürültü metni GÖRÜNMELİDİR — yoksa (a) iddiaları
// davranıştan bağımsız, boşuna yeşil olurdu.
// Türkçe karakterler kaçış dizisiyle yazıldı: kaynak dosya saf ASCII kalsın
// (konsol/kodlama farkları iddiayı yanlış kırmızıya düşürmesin).
const COOKIE_TXT = '\u00e7erez kullan\u0131r';       // "çerez kullanır"
const RELATED_TXT = '\u0130lgili yaz\u0131lar';      // "İlgili yazılar"
const noScore = R.documentMarkdown(read('docs-page.html'), BASE);
check('negatif: puanlama KAPALIyken çerez metni görünür', noScore.includes(COOKIE_TXT), `${noScore.length} karakter`);
check('negatif: puanlama KAPALIyken ilgili-yazılar görünür', noScore.includes(RELATED_TXT));
check('negatif: seçim gerçekten kısaltıyor', noScore.length > extracted.get('docs-page.html').markdown.length, `${noScore.length} → ${extracted.get('docs-page.html').markdown.length}`);
// Eski `htmlToText` kod bloğunu bozar: bu iddialar eski davranışta kırmızıdır.
const oldCode = search.htmlToText(read('code-page.html'));
check('negatif: eski htmlToText kod girintisini bozar', !/\n    tokens = \[\]\n/.test(oldCode));
// Kod bloğunda literal ters tik GEÇMEYEN bir fixture seçildi: code-page'in
// bash bloğu `sed 's/```//g'` içerdiği için o metin eski yolda da görünür ve
// iddiayı yanlış yeşil/kırmızı yapardı.
check('negatif: eski htmlToText kod bloğunu fence\'lemez', !search.htmlToText(read('docs-page.html')).includes('```'));
check('negatif: eski htmlToText tabloyu pipe yapmaz', !search.htmlToText(read('table-heavy.html')).includes('| Alan |'));

if (failures.length) for (const f of failures) console.log('FAIL ' + f);
console.log(`\n${pass}/${pass + failures.length} iddia geçti`);
process.exit(failures.length ? 1 : 0);
