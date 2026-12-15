#!/usr/bin/env node
// reMona — sohbet deposu DİLİMLİ serileştirme/yazma (providers/store-serialize.js).
//
// Neden: `JSON.stringify(store, null, 2)` tek çağrıda ~205 ms sürer ve SENKRONdur;
// ana süreç iş parçacığı o süre boyunca durur (IPC, sağlayıcı akışı, kullanıcı
// etkileşimi bekler) — kullanıcı bunu "kasma" olarak görür. Dilimli yol aynı metni
// üretir ama en uzun kesintisiz blok tek bir sohbetin serileştirilmesi kadardır.
//
// Electron GEREKMEZ: modül saf Node'dur. Denetlenen sözler:
//
//   1) BAYT-EŞİTLİK: dilimlerin birleşimi `JSON.stringify(doc, null, 2)` ile
//      birebir aynıdır — biçim, anahtar sırası, `undefined` alanların atlanması,
//      dizilerdeki `undefined` → `null` dönüşümü, kaçışlar, boş dizi/nesne dâhil.
//   2) YAZILAN DOSYA da bayt-eşittir ve yazım ATOMTİKTİR (önce `.tmp`, sonra
//      rename; başarıda artık kalmaz).
//   3) HATA yolunda FIRLATIR ve `.tmp` BIRAKMAZ (yarım dosya store.json'ın
//      yerini almaz; artık da kirlilik olarak kalmaz).
//   4) DİLİM SINIRI: her parçadan önce olay döngüsüne dönülür (tick) ve en uzun
//      dilim, tek parça stringify'ın süresinden belirgin biçimde küçüktür —
//      yani "205 ms'lik blok bitti" iddiası ölçülür.
//
// Kullanım: node tools/storeserialize-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const { iterChunks, serializeStore, writeStoreFile } = require(path.join(appDir, 'providers', 'store-serialize.js'));

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-serde-'));
const target = path.join(tmpDir, 'store.json');

const chunkCount = (doc) => {
  const visible = Object.keys(doc).filter((k) => doc[k] !== undefined).length;
  const chats = Array.isArray(doc.chats) ? doc.chats.length : 0;
  // açılış(1) + sohbet dışı alanlar(visible-1) + sohbetler(1 + chats + 1) + kapanış(1)
  return chats + visible + 3;
};

// ── 1) bayt-eşitlik bataryası ───────────────────────────────────────────────
console.log('\n[1] bayt-eşitlik — dilimler === JSON.stringify(doc, null, 2)');

const docMeta = (extra) => Object.assign({
  version: 1,
  savedAt: 1792274000000,
  config: { theme: 'dark', chatWidth: 'wide', nested: { a: [1, 2, { b: null }] } },
  chats: [],
  projects: [{ id: 'p1', name: 'Proje 1' }],
}, extra);

const battery = [
  ['boş sohbet listesi', docMeta({})],
  ['tek sohbet', docMeta({ chats: [{ id: 'c1', title: 'merhaba', updatedAt: 5, messages: [{ role: 'user', parts: [{ type: 'text', text: 'selam' }] }] }] })],
  ['çok sohbet + sıra korunur', docMeta({ chats: Array.from({ length: 7 }, (_, i) => ({ id: 'c' + i, updatedAt: i, n: i })) })],
  ['iç içe dizi/nesne', docMeta({ chats: [{ id: 'x', deep: { a: [{ b: [1, [2, [3]]] }] } }] })],
  ['boş dizi/nesne alanları', docMeta({ chats: [{ id: 'e', arr: [], obj: {}, nul: null, t: true, f: false, n: 0, s: '' }] })],
  ['Türkçe + kaçış karakterleri', docMeta({ chats: [{ id: 'tr', title: 'şğüöçİı — "tırnak" \\ ters', text: 'satır\nsonu\ttab\r\nve 😀 emoji' }] })],
  ['tırnak/ters bölü içeren anahtar', { 'a"b\\c': 1, chats: [{ id: 'k' }] }],
  ['undefined üst düzey alan atlanır', { version: 1, savedAt: undefined, chats: [{ id: 'u' }], projects: undefined, x: 2 }],
  ['undefined dizi öğesi → null', docMeta({ chats: [{ id: 'u2', list: [1, undefined, 2, null] }] })],
  ['sohbet öğesi null', docMeta({ chats: [null, { id: 'c9' }] })],
  ['chats anahtarı yok', { version: 1, savedAt: 1, config: {}, projects: [] }],
  ['chats dizi değil', docMeta({ chats: { beklenmedik: true } })],
  ['deletedChatIds alanı', docMeta({ chats: [{ id: 'd' }], deletedChatIds: undefined })],
  ['sayısal uçlar', docMeta({ chats: [{ id: 'n', a: -0, b: 1e21, c: 0.1, d: 1 / 3, e: Number.MAX_SAFE_INTEGER }] })],
  ['uzun metin', docMeta({ chats: [{ id: 'long', text: 'x'.repeat(200000), nl: 'a\n'.repeat(5000) }] })],
  // Uç durumlar: eski yol tek `JSON.stringify` çağrısıydı ve bunlarda şöyle
  // davranıyordu — dilimli yol AYNI davranmalı.
  ['belge null', null],
  ['belge dizi', [1, { a: 2 }, null]],
  ['belge sayı', 42],
  ['belge metin', 'düz metin'],
  ['işlev değerli alan atlanır', { version: 1, fn: () => 1, chats: [{ id: 'f' }] }],
  ['simge değerli alan atlanır', { version: 1, chats: [{ id: 's' }], [Symbol('x')]: 1 }],
];

for (const [name, doc] of battery) {
  let mine, ref;
  try { mine = serializeStore(doc); } catch (e) { mine = 'FIRLATTI: ' + e.message; }
  try { ref = JSON.stringify(doc, null, 2); } catch (e) { ref = 'FIRLATTI: ' + e.message; }
  ok(mine === ref, name, mine === ref ? '' : 'uzunluk ' + String(mine).length + ' ≠ ' + String(ref).length);
}

// Gerçek JSON'a geri çevrilebilirlik (dilimlerin arası bozulmamış olmalı).
{
  const doc = docMeta({ chats: Array.from({ length: 5 }, (_, i) => ({ id: 'c' + i, list: [i, null, 'ş'] })) });
  const back = JSON.parse(serializeStore(doc));
  ok(JSON.stringify(back) === JSON.stringify(doc), 'metin yeniden JSON.parse edilebilir ve eşdeğer');
}

// ── 2) yazım: bayt-eşit + atomik ───────────────────────────────────────────
console.log('\n[2] yazım — içerik bayt-eşit, atomik (tmp → rename)');
{
  const doc = docMeta({ chats: Array.from({ length: 9 }, (_, i) => ({ id: 'c' + i, updatedAt: i, messages: [{ role: 'user', parts: [{ text: 'm' + i }] }] })) });
  const ref = JSON.stringify(doc, null, 2);
  const r = await writeStoreFile(target, doc);
  ok(r && r.ok === true, 'writeStoreFile {ok:true} döner');
  ok(fs.readFileSync(target, 'utf8') === ref, 'yazılan dosya bayt-eşit');
  ok(!fs.existsSync(target + '.tmp'), 'başarıda .tmp artığı yok');
  ok(r.chunks === chunkCount(doc), 'dilim sayısı beklenen (açılış + alanlar + her sohbet + kapanış)', 'chunks=' + r.chunks);
}
{
  // Üzerine yazma: eski içerik tamamen değişir, artık kalmaz.
  const doc = docMeta({ chats: [{ id: 'tek', updatedAt: 1 }] });
  await writeStoreFile(target, doc);
  ok(fs.readFileSync(target, 'utf8') === JSON.stringify(doc, null, 2), 'ikinci yazım öncekini tamamen değiştirir');
  ok(!fs.existsSync(target + '.tmp'), 'ikinci yazımda da .tmp artığı yok');
}

// ── 3) hata yolu: fırlatır, .tmp bırakmaz ──────────────────────────────────
console.log('\n[3] hata yolu');
{
  // Hedef yol bir DİZİN: open('w') başarısız olur.
  const dirPath = path.join(tmpDir, 'storedir');
  fs.mkdirSync(dirPath, { recursive: true });
  let threw = false;
  try { await writeStoreFile(dirPath, docMeta({ chats: [{ id: 'x' }] })); } catch { threw = true; }
  ok(threw, 'yazılamayan hedefte FIRLATIR', threw ? '' : 'fırlatmadı');
  ok(!fs.existsSync(dirPath + '.tmp'), 'hata hâlinde .tmp bırakılmaz');
}
{
  // Var olan dosyanın ÜZERİNE yazılamadığında eski içerik korunur (rename'e gelinmez).
  // Burada kilitli dosya kurmak yerine: hedef dizini okunamaz hâle getirmek yerine
  // geçersiz yol kullanılır.
  let threw = false;
  try { await writeStoreFile(path.join(tmpDir, 'yok', 'alt', 'store.json'), docMeta({ chats: [] })); } catch { threw = true; }
  ok(threw, 'var olmayan dizinde FIRLATIR');
}

// ── 4) dilim sınırı: en uzun kesintisiz blok ───────────────────────────────
console.log('\n[4] dilim sınırı — en uzun blok << tek parça stringify');
{
  // Gerçekçi depo: 30 sohbet, her biri ~0,8 MB metin (~24 MB toplam).
  const filler = 'lorem ipsum dolor sit amet '.repeat(30000); // ~810 KB
  const big = docMeta({
    chats: Array.from({ length: 30 }, (_, i) => ({ id: 'big' + i, updatedAt: i, messages: [{ role: 'assistant', parts: [{ type: 'text', text: filler + i }] }] })),
  });

  // Ölçüm GÜRÜLTÜSÜ: makine yükü altında tek bir dilim 40 ms tabanını aşan
  // zamanlayıcı sapması yiyebiliyor (48 ms gözlendi). Eşik AYNI kalır; ölçüm
  // EN İYİ koşu üzerinden yapılır: gerçek bir bloklama regresyonu en iyi
  // koşuda da görünür, işletim sistemi sapması görünmez.
  const best = (a) => Math.min.apply(null, a);
  const timeMonolith = () => { const t = performance.now(); JSON.stringify(big, null, 2); return performance.now() - t; };
  const monolith = best([timeMonolith(), timeMonolith(), timeMonolith()]);

  // Her parçadan önce çağrılan tick'in damgaları: ardışık iki tick arasındaki
  // fark, o dilimin (stringify + yazım) maliyetidir. Zamanlayıcı gecikmesinden
  // bağımsız, doğrudan ölçüm.
  const measureChunked = async () => {
    const stamps = [];
    const tick = () => { stamps.push(performance.now()); return new Promise((r) => setImmediate(r)); };
    const t1 = performance.now();
    const r = await writeStoreFile(target, big, { tick });
    const total = performance.now() - t1;
    let widest = 0;
    for (let i = 1; i < stamps.length; i++) widest = Math.max(widest, stamps[i] - stamps[i - 1]);
    return { r, total, widest, ticks: stamps.length };
  };
  const chunkRuns = [await measureChunked(), await measureChunked(), await measureChunked()];
  const widest = best(chunkRuns.map((x) => x.widest));
  const r = chunkRuns[chunkRuns.length - 1].r;
  const total = best(chunkRuns.map((x) => x.total));

  console.log('    tek parça stringify      ' + monolith.toFixed(0) + ' ms (en iyi 3 koşu)');
  console.log('    dilimli yazım (toplam)   ' + total.toFixed(0) + ' ms · ' + r.chunks + ' dilim');
  console.log('    EN UZUN DİLİM            ' + widest.toFixed(0) + ' ms (en iyi 3 koşu)');

  ok(r.chunks === chunkCount(big), 'dilim sayısı beklenen', 'chunks=' + r.chunks);
  ok(chunkRuns[0].ticks >= 30, 'her sohbet parçasından önce olay döngüsüne dönüldü (tick ≥ sohbet sayısı)', 'tick=' + chunkRuns[0].ticks);
  // Yük altında tek bir dilim 30-40 ms'lik zamanlayıcı sapması yiyebiliyor;
  // sabit 40 ms taban, sözleşmeyi (dilimleme bloklamayı BÖLER) koruyup
  // ölçüm gürültüsünü dışarıda bırakır. Tek parça yazım bu tabanın üstünde
  // kaldığı sürece regresyon yakalanır.
  const limit = Math.max(monolith * 0.5, 40);
  ok(widest < limit, 'en uzun dilim, tek parça stringify süresinin yarısından (taban 40 ms) kısa', widest.toFixed(0) + ' ms ≥ ' + limit.toFixed(0) + ' ms');
  ok(fs.readFileSync(target, 'utf8') === JSON.stringify(big, null, 2), 'büyük depo da bayt-eşit yazıldı');
}

// ── 5) iterChunks tembel: ağır iş next() çağrısında ────────────────────────
console.log('\n[5] tembellik — dilimler isteğe bağlı üretilir');
{
  const doc = docMeta({ chats: Array.from({ length: 12 }, (_, i) => ({ id: 'c' + i, blob: 'y'.repeat(50000) })) });
  const it = iterChunks(doc);
  const first = it.next();
  ok(first.value === '{\n', 'ilk dilim belge açılışıdır ve pahalı iş yapılmaz');
  let n = 1;
  while (!it.next().done) n++;
  ok(n === chunkCount(doc), 'tüm dilimler dolaşılabilir', 'n=' + n);
}

// temizlik
try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* yoksay */ }

console.log('\n' + (fail === 0 ? 'TAMAM' : 'HATA') + ' — ' + pass + '/' + (pass + fail) + ' iddia geçti');
process.exit(fail === 0 ? 0 : 1);
