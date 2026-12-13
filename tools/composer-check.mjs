#!/usr/bin/env node
// Besteci (composer) ölçülendirme kapısı.
//
// NEDEN VAR: besteci 2026-10-22'ye kadar TEK SATIRA kilitliydi ve bunu hiçbir
// kapı ölçmüyordu. Sebep bir CSS kısaltmasıydı: sütun yönlü flex kabuğunda
// `flex: 1` = `1 1 0%` demektir ve `flex-basis: 0%` ana eksende `height`
// özelliğini ezer; autoGrow() her tuşta `style.height` yazsa da kullanılan
// yükseklik `min-height`ta (24px) kalıyordu. Sonuç: çok satırlı istemin %73'ü ve
// koşu ipucunun yarısı kırpılıyordu — gözle görülür, kapıdan kaçtı.
//
// Bu kapı kusur SINIFINI ölçer: (1) textarea'nın tabanı içerik olsun, (2) tavan
// pencereyle ölçeklensin ve içeride kaydırılsın, (3) yer tutucu değişiminde
// yükseklik yenilensin, (4) yer tutucu tek kaynaktan yazılsın, (5) Enter ile
// kuyruğa alma başarısızsa metin kaybolmasın.
//
// Duyarlılık: `--css`, `--html`, `--js` ile kopya dosya verilip ihlal enjekte
// edilerek kanıtlanır (aşağıdaki "Kullanım").
//
// Kullanım:
//   node tools/composer-check.mjs [--css <yol>] [--html <yol>] [--js <yol>] [--quiet]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(process.argv[1], '..', '..');
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const quiet = args.includes('--quiet');

const CSS_PATH = path.resolve(ROOT, flag('css', 'renderer/styles.css'));
const HTML_PATH = path.resolve(ROOT, flag('html', 'renderer/index.html'));
const JS_PATH = path.resolve(ROOT, flag('js', 'renderer/app.js'));

const css = fs.readFileSync(CSS_PATH, 'utf8');
const html = fs.readFileSync(HTML_PATH, 'utf8');
const js = fs.readFileSync(JS_PATH, 'utf8');

let pass = 0;
const failures = [];
function ok(cond, label) {
  if (cond) {
    pass++;
    if (!quiet) console.log('ok    ' + label);
  } else {
    failures.push(label);
    console.log('FAIL  ' + label);
  }
}

// CSS kural gövdesini seçiciyle çıkarır. Yorumlar ÖNCE silinir: bir yorumun
// hemen ardından gelen kuralın seçicisi yorum metniyle yakalanır ve kontrol
// o kuralı sessizce atlar (bilinen tuzak, bkz. rules/tooling-hazards.md).
function ruleBody(source, selector) {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const at = clean.indexOf(selector + ' {');
  if (at < 0) return '';
  const open = clean.indexOf('{', at);
  const close = clean.indexOf('}', open);
  return open >= 0 && close > open ? clean.slice(open + 1, close) : '';
}

const taBody = ruleBody(css, '.composer-box textarea');
ok(taBody.trim().length > 0, 'CSS: `.composer-box textarea` kuralı bulundu');

// (1) TABAN İÇERİK OLMALI. `flex: 1` (= 1 1 0%) sütun ekseninde height'ı ezer.
const flexDecl = (taBody.match(/flex:\s*([^;]+);/) || [])[1] || '';
ok(/^\s*1\s+1\s+auto\s*$/.test(flexDecl),
  'CSS: textarea tabanı içerik (`flex: 1 1 auto`) — okunan: "' + flexDecl.trim() + '"');

// (2) Tavan pencereyle ölçeklenir ve sınırı aşan metin içeride kaydırılır.
ok(/max-height:\s*min\(\s*220px\s*,\s*32vh\s*\)/.test(taBody),
  'CSS: tavan pencereyle ölçeklenir (`max-height: min(220px, 32vh)`)');
ok(/overflow-y:\s*auto/.test(taBody), 'CSS: taşan metin içeride kaydırılır');

// (3) Yer tutucuyu YAZAN tek yol var ve o yol yüksekliği yeniler. Yer tutucu
// `input` olayı üretmediği için autoGrow çağrılmazsa ipucu kırpılır.
const setter = (() => {
  const at = js.indexOf('function setComposerPlaceholder(');
  return at < 0 ? '' : js.slice(at, js.indexOf('function updateSendButton(', at));
})();
ok(/inp\.placeholder\s*=\s*next/.test(setter) && /autoGrow\(\)/.test(setter),
  'JS: yer tutucu yazma yolu yüksekliği yeniler (setComposerPlaceholder + autoGrow)');
ok(!/\$\('#input'\)\.placeholder\s*=/.test(js),
  'JS: `#input`.placeholder doğrudan yazılmıyor (tek yol)');

// (4) İki çağrı yolu da bu tek yolu kullanır (gönder/durdur + ekran değişimi).
ok(/function composerPlaceholder\(/.test(js) && /function setComposerPlaceholder\(/.test(js),
  'JS: yer tutucu tek kaynaktan türetilir (composerPlaceholder)');
const setterCalls = (js.match(/setComposerPlaceholder\(/g) || []).length;
ok(setterCalls >= 3, 'JS: iki yazma yolunun ikisi de tek yolu çağırır (' + (setterCalls - 1) + ' çağrı)');
ok(!/\$\('#input'\)\.placeholder\s*=\s*view\.mode/.test(js),
  'JS: ekran değişimi yer tutucuyu kendi başına yazmaz (koşu ipucu korunur)');

// (5) Enter ile kuyruğa alma: async sonuç beklenmeden metin SİLİNMEZ.
ok(/enqueueFollowUp\(cur,\s*pending\)\.then\(/.test(js),
  'JS: kuyruğa alınamayan metin geri konur (sonuç beklenir)');
ok(!/enqueueFollowUp\(cur,\s*input\.value\);\s*input\.value\s*=\s*''/.test(js),
  'JS: eski "sonucu beklemeden temizle" deseni kalmadı');

// (6) Kuyruk şeridi canlı bölge: ekran okuyucu yeni kuyruk kaydını duyar.
ok(/id="queueStrip"[^>]*aria-live="polite"/.test(html),
  'HTML: #queueStrip canlı bölge (aria-live=polite)');

const total = pass + failures.length;
console.log('\nBESTECİ: ' + (failures.length ? 'KIRMIZI — ' + failures.length + ' iddia düştü' : 'tamam') +
  ' · ' + pass + '/' + total + ' geçti');
if (failures.length) {
  for (const f of failures) console.log('  · ' + f);
  process.exit(1);
}
