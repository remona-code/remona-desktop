// Akışta metin kuyruğu sözleşmesi — yazılmamış son sözcükler ekranda kalmalı.
//
// Neden var: model bir cümle yazıp HEMEN araç çağırıyor. Metin parçasının imzası
// uzunluk taşımaz (partSig → 't'), bu yüzden yeni bir parça (araç kartı, araç
// sonucu) geldiğinde artımlı yol metni "değişmedi" sayıp atlıyor. Metin kuyruğu
// yalnız "son parça" olduğu sürece yazıldığı için, kuyruk bir sonraki karede
// otomatik olarak yazılmıyordu: cümle ekranda yarım kalıyor, sohbeti yeniden
// açınca (depodan tam basım) düzeliyordu. Disk kaydı hep TAM olduğu için hiçbir
// içerik kapısı bunu görmüyordu.
//
// Sözleşme: yazılmış uzunluk DOM'da (data-tlen) durur ve tamamlama TEK yerde
// (flushTextParts) yapılır; hem canlı kuyruk yolundan (patchLive) hem yapı
// değişimi yolundan (reconcileChat) çağrılır.
//
// Koşu: node tools/streamtail-check.mjs → ihlalde çıkış 1.
// Duyarlılık: `--js <kopya>` ile kopyaya ihlal enjekte edilip kapının düştüğü
// kanıtlanır (gerçek dosyaya dokunmadan).
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : path.join(root, fallback);
};
const jsPath = arg('--js', 'renderer/app.js');
const src = fs.readFileSync(jsPath, 'utf8');

let fail = 0;
const bad = (msg) => { console.log('FAIL ' + msg); fail++; };
const ok = (msg) => console.log('PASS ' + msg);

// Süslü parantez eşleyerek bir fonksiyonun gövdesini çıkarır. Kaynak metninde
// regex ile "fonksiyonun içinde mi" sorusu güvenilir değil (aynı ad başka
// bağlamda geçebilir); gövde sınırı tek kez, doğru yerde hesaplanır.
function bodyOf(header) {
  const at = src.indexOf(header);
  if (at < 0) return null;
  const open = src.indexOf('{', at);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

// ── (1) Yazılmış uzunluk damgası: metin gövdesi data-tlen taşımalı ──────────
{
  const tag = /<div class="msg-body" data-tbody="\$\{idx\}:\$\{tIdx\}"[^>]*>/.exec(src);
  if (!tag) bad('metin gövdesi şablonu (data-tbody) bulunamadı');
  else if (!/data-tlen="\$\{String\(p\.text \|\| ''\)\.length\}"/.test(tag[0])) {
    bad('metin gövdesi data-tlen taşımıyor — yazılmış uzunluk DOM\'dan okunamaz: ' + tag[0]);
  } else ok('metin gövdesi data-tlen damgası taşıyor');
}

// ── (2) Tamamlama tek yerde: flushTextParts ────────────────────────────────
const flush = bodyOf('function flushTextParts(');
if (!flush) bad('flushTextParts tanımı yok');
else {
  if ((src.match(/function flushTextParts\(/g) || []).length !== 1) bad('flushTextParts birden çok kez tanımlı');
  else ok('flushTextParts tek tanım');
  if (!/dataset\.tlen/.test(flush)) bad('flushTextParts yazılmış uzunluğu DOM\'dan (dataset.tlen) okumuyor');
  else ok('flushTextParts damgayı DOM\'dan okuyor');
  if (/paint\.len/.test(flush)) bad('flushTextParts harita (paint.len) kullanıyor — düğüm yeniden kurulunca damga bayatlar');
  else ok('flushTextParts haritaya bağlı değil');
  if (!/if \(!bodyEl\) return false/.test(flush)) bad('flushTextParts düğüm yoksa tam boyaya dönmüyor (sessiz atlama)');
  else ok('düğüm yoksa tam boyama isteniyor');
  if (!/text\.length < shown/.test(flush)) bad('flushTextParts kaynak KISALDIĞINDA tam boyaya dönmüyor (bayat uzun metin kalır)');
  else ok('kaynak kısalınca tam boyama isteniyor');
  if (!/scheduleTailFlush\(/.test(flush)) bad('flushTextParts hız sınırına takılınca yeniden denemiyor — kuyruk düşer');
  else ok('hız sınırı yalnız geciktiriyor (yeniden deneme var)');
  if (!/bodyEl\.dataset\.tlen = String\(text\.length\)/.test(flush)) {
    bad('flushTextParts yazdıktan sonra damgayı güncellemiyor — her karede yeniden basar');
  } else ok('damga yazımdan sonra güncelleniyor');
}

// ── (3) Canlı kuyruk yolu: patchLive önce metni tamamlar ───────────────────
const patch = bodyOf('function patchLive(');
if (!patch) bad('patchLive tanımı yok');
else {
  const callAt = patch.indexOf('flushTextParts(');
  const branchAt = patch.indexOf("p.kind === 'reasoning'");
  if (callAt < 0) bad('patchLive metni tamamlamıyor — kuyruk son parça değilse hiç yazılmaz');
  else if (branchAt > 0 && callAt > branchAt) bad('patchLive metni dallanmadan SONRA tamamlıyor');
  else ok('patchLive metni kuyruk türüne bakmadan tamamlıyor');

  // Metin yazımı patchLive'da OLMAMALI: ikinci bir yol = çift kaynak, biri
  // kaçınılmaz olarak bayatlar. Tek yol flushTextParts.
  if (/md\(text/.test(patch)) bad('patchLive metni kendisi markdown\'a çeviriyor (çift yol)');
  else ok('patchLive metni kendisi basmıyor (tek yol: flushTextParts)');
}

// ── (4) Yapı değişimi yolu: reconcileChat de tamamlamalı ───────────────────
const rec = bodyOf('function reconcileChat(');
if (!rec) bad('reconcileChat tanımı yok');
else if (!/flushTextParts\(chat\.messages\[i\], i, node\)/.test(rec)) {
  bad('reconcileChat metin kuyruğunu tamamlamıyor — yeni araç kartı gelince cümle sonu kaybolur');
} else ok('reconcileChat metin kuyruğunu tamamlıyor');

// ── (5) Metin kuyruğu yazımı BAŞKA yerde olmamalı (tek yol kanıtı) ─────────
{
  const total = (src.match(/bodyEl\.innerHTML = md\(text/g) || []).length;
  const inFlush = (flush && (flush.match(/bodyEl\.innerHTML = md\(text/g) || []).length) || 0;
  if (total !== inFlush) bad('metin gövdesi flushTextParts DIŞINDA da yazılıyor (' + (total - inFlush) + ' yer)');
  else ok('metin kuyruğu tek yoldan yazılıyor (' + inFlush + ')');
}

// ── (6) Davranış: dosyadaki fonksiyonun KENDİSİ sahte DOM'a karşı koşar ───
{
  const r = spawnSync(process.execPath, [path.join(root, 'tools', 'streamtail-behavior.mjs')], { encoding: 'utf8' });
  const out = String(r.stdout || '') + String(r.stderr || '');
  const lines = out.split(/\r?\n/).filter(Boolean);
  const seen = lines.filter((l) => l.startsWith('PASS') || l.startsWith('FAIL'));
  for (const l of seen) {
    const msg = 'davranış: ' + l.slice(5);
    if (l.startsWith('PASS')) ok(msg); else bad(msg);
  }
  if (!seen.length) bad('davranış testi koşmadı (çıkış ' + r.status + '): ' + out.slice(0, 200));
}

console.log(fail ? `\n${fail} ihlal` : '\nTamam: akış metni kuyruğu sözleşmesi sağlanıyor');
process.exit(fail ? 1 : 0);
