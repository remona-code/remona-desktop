// Sohbet deposu (store.json) SERİLEŞTİRME ve YAZMA — dilimli (chunked) yol.
//
// Neden ayrı modül: `JSON.stringify(doc, null, 2)` tek çağrıda ~205 ms sürer ve
// SENKRONdur — ana iş parçacığı o süre boyunca durur; yani IPC (sağlayıcı akışı,
// model seçimi, pencere olayları) 205 ms boyunca servis edilemez. Ölçüm (49 MB'lık
// gerçek depo, Node 24): stringify 205 ms · yazım 49 MB · sohbet başına stringify
// en çok 13 ms. Kayıt yolunda bu, "model cevabı akmaya devam ederken arayüzün
// saniyede bir kez donması" demektir.
//
// Çözüm: belge, `JSON.stringify(doc, null, 2)` ile BİREBİR aynı metni üretecek
// biçimde parçalara ayrılır — en büyük parça tek bir sohbettir (≤ ~13 ms). Parçalar
// dosya tanıtıcısına tek tek yazılır; her parçadan ÖNCE olay döngüsüne dönülür
// (`setImmediate`) ve yazımın kendisi de asenkron G/Ç'dir. Böylece toplam CPU aynı
// kalırken ana iş parçacığındaki EN UZUN kesintisiz blok 205 ms'den ~15 ms'ye iner.
//
// Sözleşme:
//   • üretilen metin `JSON.stringify(doc, null, 2)` ile BAYT-EŞİTTİR (biçim, anahtar
//     sırası, `undefined` alanların atlanması, dizilerdeki `undefined`> `null`
//     dönüşümü dâhil). Denetim: tools/storeserialize-check.mjs
//   • yazım ATOMTİKTİR: önce `<file>.tmp`, sonra `rename` — yarım dosya store.json'ın
//     yerini almaz. Hata hâlinde `.tmp` bırakılmaz.
//   • FIRLATIR (çağıran yakalar): ana süreçte yazım hatası artık sessiz kalmaz.
//
// Saf Node (fs, stream yok) — Electron'suz sınanır.
'use strict';

const fs = require('fs');

// Bir değerin `JSON.stringify(v, null, 2)` çıktısını, verilen dolgu kadar
// içerlek biçimde döndürür. Tek satırlık değerler (sayı, `null`, `[]`, `{}`)
// dolgudan etkilenmez.
function indentBlock(text, pad) {
  return text.indexOf('\n') === -1 ? text : text.replace(/\n/g, '\n' + pad);
}

// iterChunks — belgeyi `JSON.stringify(doc, null, 2)` ile aynı metni üreten
// parçalara ayırır. YALNIZ üst düzey `chats` dizisi dilimlenir (deponun ~%97'si
// oradadır); diğer alanlar (config, projects) tek parçadır ve küçüktür.
//
// Ağır iş (bir sohbetin stringify'ı) parçayı ÜRETEN `next()` çağrısında olur;
// çağıran her `next()` öncesi döngüye dönerse en uzun blok tek sohbetle sınırlı
// kalır.
function* iterChunks(doc) {
  // Nesne olmayan belge (uç durum: boş depo + bozuk istek): tek parça yazılır —
  // `JSON.stringify(undefined, null, 2)` de `undefined` döner ve eski davranışla
  // (tek `JSON.stringify` çağrısı) birebir aynı olur.
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    yield JSON.stringify(doc, null, 2);
    return;
  }
  // JSON.stringify nesne düzeyinde `undefined` (ve işlev) değerli anahtarları
  // ATLAR; aynı davranış burada da kurulmalı yoksa çıktı ayrışırdı (IPC taşıyıcısı
  // structured clone olduğu için `undefined` alanlar gerçekten gelebilir).
  const keys = Object.keys(doc).filter((k) => doc[k] !== undefined && typeof doc[k] !== 'function');
  yield '{\n';
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = doc[key];
    const comma = i < keys.length - 1 ? ',' : '';
    if (key === 'chats' && Array.isArray(value) && value.length > 0) {
      yield '  "chats": [\n';
      for (let j = 0; j < value.length; j++) {
        const el = JSON.stringify(value[j], null, 2);
        // Dizi içindeki `undefined` öğe JSON'da `null` olur.
        const body = el === undefined ? 'null' : indentBlock(el, '    ');
        yield '    ' + body + (j < value.length - 1 ? ',\n' : '\n');
      }
      yield '  ]' + comma + '\n';
      continue;
    }
    const s = JSON.stringify(value, null, 2);
    const body = s === undefined ? 'null' : indentBlock(s, '  ');
    yield '  ' + JSON.stringify(key) + ': ' + body + comma + '\n';
  }
  yield '}';
}

// serializeStore — dilimleri birleştirip tek metin döndürür. Üretim yolu bunu
// KULLANMAZ (birleştirme 48 MB'da ~65 ms'lik tek bir blok olurdu); ölçüm ve
// bayt-eşitlik denetimi için buradadır.
function serializeStore(doc) {
  let out = '';
  for (const c of iterChunks(doc)) out += c;
  return out;
}

// writeStoreFile — `doc`u `file` yoluna atomik yazar. Fırlatır.
// `opts.tick` denetim içindir (olay döngüsüne dönüşü sayabilmek için); üretimde
// varsayılan `setImmediate` kullanılır.
async function writeStoreFile(file, doc, opts = {}) {
  const tick = typeof opts.tick === 'function'
    ? opts.tick
    : () => new Promise((r) => setImmediate(r));
  const tmp = file + '.tmp';
  const fh = await fs.promises.open(tmp, 'w');
  let chunks = 0;
  try {
    const it = iterChunks(doc);
    for (;;) {
      // CPU'dan (bir sonraki parçayı üretmekten) ÖNCE olay döngüsüne dön.
      if (chunks > 0) await tick();
      const step = it.next();
      if (step.done) break;
      await fh.write(step.value);
      chunks++;
    }
    await fh.close();
    await fs.promises.rename(tmp, file);
    return { ok: true, chunks };
  } catch (e) {
    await fh.close().catch(() => {});
    await fs.promises.unlink(tmp).catch(() => {});
    throw e;
  }
}

module.exports = { iterChunks, serializeStore, writeStoreFile };
