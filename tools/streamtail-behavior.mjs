// streamtail davranış testi — GERÇEK kaynak metni sahte DOM'a karşı koşar.
//
// Kopyalanmış bir uygulama değil, renderer/app.js içindeki flushTextParts'ın
// kendisi: sözleşme değişirse test de onunla birlikte değişir. Kapı
// (tools/streamtail-check.mjs) bu betiği alt süreç olarak koşar.
//
// Kusurun özü (f): metin parçası son parça olmaktan çıkınca (araya araç kartı
// girince) yazılmamış kuyruk hiçbir yol tarafından yazılmıyordu.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');

// Bildirimin TAMAMINI (ad + parametreler + gövde) süslü parantez eşleyerek alır.
function declOf(text, header) {
  const at = text.indexOf(header);
  if (at < 0) return null;
  const open = text.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (!depth) return text.slice(at, i + 1); }
  }
  return null;
}

const decl = declOf(src, 'function flushTextParts(');
if (!decl) { console.log('FAIL flushTextParts gövdesi çıkarılamadı'); process.exit(1); }

let bad = 0;
const ok = (m) => console.log('PASS ' + m);
const fail = (m) => { console.log('FAIL ' + m); bad++; };

// Sahte DOM: yalnız flushTextParts'ın dokunduğu yüzey (querySelector, dataset,
// innerHTML) + oran sınırı için enjekte edilen saat.
function harness() {
  const nodes = new Map();
  const state = { scheduled: 0, at: 0, now: 1000 };
  const node = { querySelector: (sel) => nodes.get(sel) || null };
  const add = (key, tlen) => {
    const bodyEl = { dataset: { tlen: String(tlen) }, innerHTML: '<eski>' };
    nodes.set('[data-tbody="' + key + '"]', bodyEl);
    return bodyEl;
  };
  const fn = new Function('paint', 'md', 'citesOf', 'scheduleTailFlush', 'Date', 'return (' + decl + ');');
  const run = fn(
    { get at() { return state.at; }, set at(v) { state.at = v; } },
    (t) => '<md:' + t.length + '>',
    () => [],
    () => { state.scheduled++; },
    { now: () => state.now },
  );
  return { add, state, node, run };
}

// (a) Kuyruk GERİDE: cümlenin tamamı yazılmalı, damga güncellenmeli.
{
  const h = harness();
  const text = 'Ekran görüntüsündeki satırı üreten kodu bulup okuyacağım, sonra düzeltiyorum.';
  const el = h.add('0:0', 30); // DOM'da yalnız ilk 30 karakter var
  const r = h.run({ timeline: [{ kind: 'text', text }] }, 0, h.node);
  if (r !== true) fail('kuyruk geride: beklenen true, gelen ' + r);
  else if (el.innerHTML !== '<md:' + text.length + '>') fail('kuyruk geride: gövde tam yazılmadı — ' + el.innerHTML);
  else if (el.dataset.tlen !== String(text.length)) fail('kuyruk geride: damga güncellenmedi — ' + el.dataset.tlen);
  else ok('geride kalan kuyruk tamamlandı (' + text.length + ' karakter)');
}

// (b) Oran sınırı: yazım ERTELENİR ama yeniden deneme kurulur (kuyruk düşmez).
{
  const h = harness();
  h.state.at = 990; // son yazımdan 10 ms geçti
  const el = h.add('0:0', 3);
  const r = h.run({ timeline: [{ kind: 'text', text: 'Kısa bir cümle.' }] }, 0, h.node);
  if (r !== true) fail('oran sınırı: beklenen true, gelen ' + r);
  else if (el.dataset.tlen !== '3') fail('oran sınırı: yazım beklenmedik biçimde yapıldı');
  else if (h.state.scheduled !== 1) fail('oran sınırı: yeniden deneme kurulmadı — kuyruk düşer');
  else ok('oran sınırı yalnız geciktiriyor (yeniden deneme kuruldu)');
}

// (c) Ertelenen kuyruk, zaman geçince YAZILIR (düşmez).
{
  const h = harness();
  h.state.at = 990;
  const text = 'Kısa bir cümle.';
  const el = h.add('0:0', 3);
  h.run({ timeline: [{ kind: 'text', text }] }, 0, h.node);
  h.state.now = 1200; // zamanlayıcı ateşledi
  const r = h.run({ timeline: [{ kind: 'text', text }] }, 0, h.node);
  if (r !== true || el.dataset.tlen !== String(text.length)) fail('ertelenen kuyruk ikinci denemede yazılmadı — ' + el.dataset.tlen);
  else ok('ertelenen kuyruk ikinci denemede yazıldı');
}

// (d) Düğüm yoksa tam boyama istenir (sessiz atlama yok).
{
  const h = harness();
  const r = h.run({ timeline: [{ kind: 'text', text: 'gövde var' }] }, 0, h.node);
  if (r !== false) fail('düğüm yokken false beklenirdi, gelen ' + r);
  else ok('düğüm yoksa tam boyama isteniyor');
}

// (e) Kaynak kısaldıysa tam boyama istenir (bayat uzun metin ekranda kalmasın).
{
  const h = harness();
  h.add('0:0', 90); // DOM'da 90 karakter yazılı, kaynak 15
  const r = h.run({ timeline: [{ kind: 'text', text: 'kısa metin' }] }, 0, h.node);
  if (r !== false) fail('kaynak kısalırken false beklenirdi, gelen ' + r);
  else ok('kaynak kısalınca tam boyama isteniyor');
}

// (f) Yalnız SON parça değil: mesajdaki TÜM geride metinler tamamlanır.
//     Kusurun kendisi buradaydı — metin araç kartının arkasında kalınca
//     kuyruğu hiçbir yol yazmıyordu ve cümlenin sonu ekranda eksik kalıyordu.
{
  const h = harness();
  const a = h.add('0:0', 5);
  const b = h.add('0:2', 7);
  const ta = 'Birinci metin parçası.';
  const tb = 'İkinci metin parçası.';
  const tl = [{ kind: 'text', text: ta }, { kind: 'tool', id: 'x' }, { kind: 'text', text: tb }];
  const r = h.run({ timeline: tl }, 0, h.node);
  if (r !== true) fail('çok parçalı: beklenen true, gelen ' + r);
  else if (a.dataset.tlen !== String(ta.length) || b.dataset.tlen !== String(tb.length)) {
    fail('çok parçalı: geride kalan metinler tamamlanmadı — ' + a.dataset.tlen + '/' + b.dataset.tlen);
  } else ok('araç kartından ÖNCEKİ metin de tamamlandı (' + a.dataset.tlen + ' + ' + b.dataset.tlen + ')');
}

console.log(bad ? bad + ' davranış kusuru' : 'Davranış: tüm senaryolar geçti');
process.exit(bad ? 1 : 0);
