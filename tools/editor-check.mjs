#!/usr/bin/env node
// Kod düzenleyici bileşeni denetimi (ağsız, Electron'suz).
//
// KAPSAM (B20):
//   · HTML KAÇIŞI: dosya içeriği `<script>`/`<img onerror>` taşısa bile kod
//     olarak basılmaz (XSS kapısı) — kaçışsız tek bir yol kalmaz
//   · dil tanıma: uzantı → dil; bilinmeyen uzantı null (UYDURMA YOK)
//   · sözcükleştirme: anahtar sözcük / dizgi / sayı / yorum ayrımı
//   · girinti matematiği: açılış ayracı sonrası birim, kapanışta yok,
//     python `:` sonrası 4 boşluk, boş satırda boş
//   · düzenleme matematiği: ekle/sil/sınır kırpma, çok satırlı girinti
//     (seçim korunur, TAB karakteri de geri alınır)
//   · FIM istemi: önek/sonek tavanı ve imleç işareti
//   · DOM'suz çağrı çökmez (create(null) → null)
//   · RENDERER BAĞLANTISI: index.html modülü app.js'ten ÖNCE yükler,
//     app.js düzenleyiciyi dosya modalında kurar, CSS sınıfları vardır
//
// NEGATİF TESTLER: Kaçış kaldırılırsa, bilinmeyen uzantı tahmin edilirse ya da
// index.html yükleme sırası bozulursa bu kapı kırmızıya düşer.

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const E = require(path.join(appDir, 'renderer', 'editor.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. HTML kaçışı ─────────────────────────────────────────────────────────

{
  check('escapeHtml: & < > " \' kaçışlanır',
    E.escapeHtml(`&<>"'`) === '&amp;&lt;&gt;&quot;&#39;', E.escapeHtml(`&<>"'`));
  check('escapeHtml: boş/null güvenli', E.escapeHtml(null) === '' && E.escapeHtml(undefined) === '');

  const evil = 'const a = "<script>alert(1)</script>";';
  const html = E.highlight(evil, 'js');
  check('XSS: ham <script> çıkmaz', html.indexOf('<script') === -1, html);
  check('XSS: ham </script> çıkmaz', html.indexOf('</script') === -1, html);
  check('XSS: kaçışlı biçim vardır', html.indexOf('&lt;script&gt;') >= 0, html);

  const evil2 = 'x = "<img src=x onerror=alert(1)>"';
  const html2 = E.highlight(evil2, 'js');
  check('XSS: <img onerror> ham basılmaz', html2.indexOf('<img') === -1, html2);

  // Kaçışsız tek bir KAYNAK `<` kalmamalı: kendi `<span>` etiketlerimizi
  // ayıklayıp geriye kaynak metinden gelen kaçışsız `<` kalmadığını görürüz.
  const withoutTags = html2.replace(/<\/?span[^>]*>/g, '');
  check('XSS: kaçışlanmamış kaynak < yok', withoutTags.indexOf('<') === -1, withoutTags);
}

// ── 2. dil tanıma ──────────────────────────────────────────────────────────

{
  const cases = [
    ['a.js', 'js'], ['a.mjs', 'js'], ['a.cjs', 'js'], ['a.jsx', 'js'],
    ['a.ts', 'ts'], ['a.tsx', 'ts'],
    ['a.py', 'py'], ['a.go', 'go'], ['a.rs', 'rs'],
    ['a.json', 'json'], ['a.css', 'css'], ['a.html', 'html'], ['a.md', 'md'],
  ];
  for (const [p, lang] of cases) check(`lang: ${p} → ${lang}`, E.langForPath(p) === lang, E.langForPath(p));
  check('lang: büyük harf uzantı', E.langForPath('A.JS') === 'js', E.langForPath('A.JS'));
  check('lang: uzantısız → null (uydurma yok)', E.langForPath('Makefile') === null, E.langForPath('Makefile'));
  check('lang: bilinmeyen uzantı → null', E.langForPath('a.zzz') === null, E.langForPath('a.zzz'));
  check('lang: boş → null', E.langForPath('') === null && E.langForPath(null) === null);
}

// ── 3. girinti birimi ──────────────────────────────────────────────────────

{
  check('birim: js 2 boşluk', E.indentUnitFor('js') === '  ', JSON.stringify(E.indentUnitFor('js')));
  check('birim: py 4 boşluk', E.indentUnitFor('py') === '    ', JSON.stringify(E.indentUnitFor('py')));
  check('birim: bilinmeyen dilde varsayılan', E.indentUnitFor(null) === '  ', JSON.stringify(E.indentUnitFor(null)));
}

// ── 4. sözcükleştirme ──────────────────────────────────────────────────────

{
  const t = E.tokenize('const a = 1; // c', 'js');
  const kinds = t.map((x) => x.t);
  check('token: anahtar sözcük', t.some((x) => x.t === 'kw' && x.v === 'const'));
  check('token: sayı', t.some((x) => x.t === 'num' && x.v === '1'));
  check('token: yorum', t.some((x) => x.t === 'com' && x.v.trim() === '// c'));
  check('token: tanımlayıcı', t.some((x) => x.t === 'id' && x.v === 'a'));
  check('token: türler sözleşmede', kinds.every((k) => ['kw', 'num', 'com', 'str', 'id', 'plain'].includes(k)), kinds.join(','));
  check('token: parçalar metni KAYIPSIZ birleştirir',
    t.map((x) => x.v).join('') === 'const a = 1; // c', t.map((x) => x.v).join(''));

  const py = E.tokenize('def f(): # c', 'py');
  check('token py: def anahtar sözcük', py.some((x) => x.t === 'kw' && x.v === 'def'));
  check('token py: # yorum', py.some((x) => x.t === 'com' && x.v.trim() === '# c'));

  const s = E.tokenize('x = "a b" + 2', 'js');
  check('token: dizgi tek parça', s.some((x) => x.t === 'str' && x.v === '"a b"'), JSON.stringify(s));
  check('token: dizgi içindeki boşluk bölünmez', s.filter((x) => x.t === 'str').length === 1);

  // Yorum içindeki tırnak yeni bir dizgi AÇMAMALI.
  const c = E.tokenize('// "başlamamış', 'js');
  check('token: yorumdaki tırnak dizgi açmaz', c.filter((x) => x.t === 'str').length === 0, JSON.stringify(c));
}

// ── 5. otomatik girinti ────────────────────────────────────────────────────

{
  check('girinti: { sonrası birim eklenir', E.autoIndent('if (x) {', 'js') === '  ');
  check('girinti: mevcut girinti korunur', E.autoIndent('  if (x) {', 'js') === '    ');
  check('girinti: ( sonrası birim', E.autoIndent('f(', 'js') === '  ');
  check('girinti: [ sonrası birim', E.autoIndent('a = [', 'js') === '  ');
  check('girinti: kapanışta EK YOK', E.autoIndent('}', 'js') === '', JSON.stringify(E.autoIndent('}', 'js')));
  check('girinti: düz satırda EK YOK', E.autoIndent('  x = 1;', 'js') === '  ', JSON.stringify(E.autoIndent('  x = 1;', 'js')));
  check('girinti: python : sonrası 4', E.autoIndent('def f():', 'py') === '    ', JSON.stringify(E.autoIndent('def f():', 'py')));
  check('girinti: js : sonrası EK YOK', E.autoIndent('a:', 'js') === '', JSON.stringify(E.autoIndent('a:', 'js')));
  check('girinti: boş satır → boş', E.autoIndent('', 'js') === '');
  check('girinti: null güvenli', E.autoIndent(null, 'js') === '');
  check('girinti: sekme girintisi korunur', E.autoIndent('\tif (x) {', 'js') === '\t  ', JSON.stringify(E.autoIndent('\tif (x) {', 'js')));
}

// ── 6. düzenleme matematiği ────────────────────────────────────────────────

{
  const ins = E.insertText({ text: 'abcd', start: 2, end: 2 }, 'XY');
  check('ekle: metin', ins.text === 'abXYcd', ins.text);
  check('ekle: imleç ekleme sonunda', ins.start === 4 && ins.end === 4);

  const rep = E.insertText({ text: 'abcd', start: 1, end: 3 }, 'Z');
  check('ekle: aralığı DEĞİŞTİRİR', rep.text === 'aZd', rep.text);

  check('ekle: sınır dışı start kırpılır',
    E.insertText({ text: 'ab', start: 99, end: 99 }, 'X').text === 'abX');
  check('ekle: end < start ise starta çekilir',
    E.insertText({ text: 'ab', start: 2, end: 0 }, 'X').text === 'abX',
    E.insertText({ text: 'ab', start: 2, end: 0 }, 'X').text);

  const del = E.deleteRange({ text: 'abcdef' }, 2, 5);
  check('sil: aralık', del.text === 'abf', del.text);
  check('sil: imleç silinen yerde', del.start === 2 && del.end === 2);

  check('satır başları', JSON.stringify(E.lineStarts('a\nbb\nccc')) === '[0,2,5]', JSON.stringify(E.lineStarts('a\nbb\nccc')));
  check('satır başları: boş metin', JSON.stringify(E.lineStarts('')) === '[0]');
}

// ── 7. çok satırlı girinti ─────────────────────────────────────────────────

{
  const all = E.indentLines({ text: 'a\nb\nc', start: 0, end: 5 }, 'js', false);
  check('girintile: tüm satırlar', all.text === '  a\n  b\n  c', JSON.stringify(all.text));
  check('girintile: seçim KORUNUR', all.start === 2 && all.end === 11, `${all.start}-${all.end}`);

  const mid = E.indentLines({ text: 'a\nb\nc', start: 2, end: 5 }, 'js', false);
  check('girintile: yalnız seçili satırlar', mid.text === 'a\n  b\n  c', JSON.stringify(mid.text));
  check('girintile: ilk satır dokunulmaz', mid.text.startsWith('a\n'));

  const out = E.indentLines({ text: '  a\n  b', start: 0, end: 7 }, 'js', true);
  check('geri al: birim kadar', out.text === 'a\nb', JSON.stringify(out.text));

  const part = E.indentLines({ text: ' a\n\tb', start: 0, end: 5 }, 'js', true);
  check('geri al: TAB karakteri de gider', part.text === ' a\nb', JSON.stringify(part.text));
  check('geri al: eksik girinti çökertmez', part.text.split('\n')[0] === ' a');

  const caret = E.indentLines({ text: 'a\nbb', start: 3, end: 3 }, 'js', false);
  check('girintile: imleç satırı seçilir', caret.text === 'a\n  bb', JSON.stringify(caret.text));
  check('girintile: imleç kaymaz', caret.start === 5, caret.start);

  // Boş belgede Tab = girinti ekleme (editör sözleşmesi: imleç satırı seçilir).
  const empty = E.indentLines({ text: '', start: 0, end: 0 }, 'js', false);
  check('girintile: boş belgede girinti eklenir', empty.text === '  ' && empty.start === 2, JSON.stringify(empty));
  // Geri girinti boş belgeyi BOZMAZ (negatif yönde ek yok).
  const emptyOut = E.indentLines({ text: '', start: 0, end: 0 }, 'js', true);
  check('geri al: boş belge bozulmaz', emptyOut.text === '' && emptyOut.start === 0, JSON.stringify(emptyOut));
}

// ── 8. FIM istemi ──────────────────────────────────────────────────────────

{
  const p = E.fimPrompt({ path: 'a.js', prefix: 'function f(){', suffix: '}' });
  check('fim: önek işareti', p.indexOf('<|fim_prefix|>') >= 0, p.slice(0, 80));
  check('fim: sonek işareti', p.indexOf('<|fim_suffix|>') >= 0);
  check('fim: orta işareti', p.indexOf('<|fim_middle|>') >= 0);
  check('fim: önek sonekten ÖNCE',
    p.indexOf('<|fim_prefix|>') < p.indexOf('<|fim_suffix|>'));
  check('fim: sonek ortadan ÖNCE',
    p.indexOf('<|fim_suffix|>') < p.indexOf('<|fim_middle|>'));
  check('fim: dosya yolu bağlamda', p.indexOf('a.js') >= 0);
  check('fim: açıklama yasağı yazılı', /açıklama ekleme/i.test(p), p.slice(-90));

  const long = E.fimPrompt({ path: 'x.py', prefix: 'p'.repeat(500), suffix: 's'.repeat(500), maxPrefix: 20, maxSuffix: 20 });
  check('fim: önek tavanı uygulanır', long.indexOf('p'.repeat(21)) === -1);
  check('fim: sonek tavanı uygulanır', long.indexOf('s'.repeat(21)) === -1);
  check('fim: tavanda metin yine var', long.indexOf('pppp') >= 0 && long.indexOf('ssss') >= 0);

  const empty = E.fimPrompt({});
  check('fim: boş girdi çökmez', typeof empty === 'string' && empty.length > 0);
}

// ── 9. DOM'suz davranış ────────────────────────────────────────────────────

{
  check('create(null) → null (çökme yok)', E.create(null, {}) === null, String(E.create(null, {})));
  check('create(undefined) → null', E.create(undefined, undefined) === null);
}

// ── 10. renderer bağlantısı ────────────────────────────────────────────────

{
  const html = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8');
  const iEditor = html.indexOf('src="editor.js"');
  const iApp = html.indexOf('src="app.js"');
  check('index.html: editor.js yükleniyor', iEditor >= 0);
  check('index.html: editor.js app.js\'ten ÖNCE', iEditor >= 0 && iApp >= 0 && iEditor < iApp, `${iEditor} < ${iApp}`);

  const app = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  check('app.js: RemonaEditor.create çağrılıyor',
    /window\.RemonaEditor/.test(app) && /\.create\(/.test(app));
  check('app.js: düzenleyici dosya modalında kurulur',
    /mountFileEditor/.test(app) && /paintFileModal[\s\S]{0,4000}mountFileEditor/.test(app));
  check('app.js: kapatmada düzenleyici yıkılır', /closeFileEditor/.test(app) && /\.destroy\(\)/.test(app));
  check('app.js: ikili içerik düzenleyiciye GİRMEZ', /indexOf\('\\u0000'\)/.test(app) , 'wantsEditor NUL kontrolü');
  check('app.js: Ctrl+K talimatı besteciye yazar', /onInlineInstruction/.test(app) && /#input/.test(app));

  const css = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  for (const cls of ['.ce {', '.ce-gutter', '.ce-hl', '.tk-kw', '.tk-str', '.tk-com', '.ce-inline', '.file-editor-host']) {
    check(`CSS: ${cls} tanımlı`, css.indexOf(cls) >= 0);
  }
  check('CSS: düzenleyici gizliyken görünmez', css.indexOf('.file-editor-host.hidden') >= 0);

  const src = fs.readFileSync(path.join(appDir, 'renderer', 'editor.js'), 'utf8');
  check('editor.js: dış script bağımlılığı YOK', !/<script\s+src=/i.test(src));
  check('editor.js: CDN/uzak adres YOK', !/https?:\/\//.test(src), 'ağ bağımlılığı olmamalı');
  check('editor.js: CommonJS dışa aktarımı var', /module\.exports\s*=/.test(src));
  check('editor.js: tarayıcı globali var', /RemonaEditor\s*=/.test(src));
  check('editor.js: Ctrl+K kısayolu tanımlı', /ctrlKey/.test(src) && /'k'/i.test(src));
  check('editor.js: sahte tamamlama yok (onComplete isteğe bağlı)',
    /onComplete/.test(src) && /typeof[\s\S]{0,80}onComplete/.test(src));
}

// ── rapor ──────────────────────────────────────────────────────────────────

let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== editor-check === ${pass}/${results.length} geçti`);
process.exit(pass === results.length ? 0 : 1);
