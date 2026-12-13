// Sohbet deposu OKUMA önbelleği — ana süreçteki store.json okumalarının tek kapısı.
//
// Neden: depo araç çıktıları/düşünce metni yüzünden onlarca megabayta çıkar.
// Ölçüm (56 MB'lık depo): her okuma ~180 ms disk + ~100 ms `JSON.parse` — ikisi de
// SENKRON, yani ana iş parçacığı (dolayısıyla tüm IPC, sağlayıcı akışı ve kullanıcı
// etkileşimleri) o süre boyunca durur. `store:save` belgeyi BİRLEŞTİRMEK için her
// kayıtta okuduğundan, koşu sırasında saniyeler arayla ~0,3 s'lik bloklar doğuyordu.
//
// Kural: depo BU süreçte yaşadığı sürece bellekteki kopya geçerlidir; diskten
// yalnız dosya GERÇEKTEN değiştiyse okunur. Damga mtime + boyuttur ve tazeleme
// yazım yolundan gelir (seed) — dıştan bir yazım (store.json'u elle düzenlemek ya
// da `remona` komutu) damgayı değiştirdiği için önbellek kendini bırakır.
//
// Dönen nesne çağıranlarca DEĞİŞTİRİLMEZ: `store:load` onu IPC'ye klonlar,
// `store:save` yalnız okur (providers/store-merge.js YENİ belge kurar). Kopya
// çıkarmak 56 MB'lık ikinci bir ağaç demek olurdu; sözleşme bu yüzden dar.
//
// Saf Node (fs) — Electron'suz sınanır: tools/storecache-check.mjs.
'use strict';

const nodeFs = require('fs');

// Damga mtime + boyuttur. Kaba mtime çözünürlüğünde aynı boyutta bir yeniden
// yazım damgayı çakıştırabilir; kalan risk önemsizdir çünkü depoyu YAZAN tek yol
// bu sürecin kendi yazım yoludur ve o yol önbelleği `seed` ile damgaya hiç
// bakmadan tazeler. Dıştan yazım (elle düzenleme, `remona` komutu) mtime'ı
// değiştirir ve önbellek kendini bırakır.
function stampOf(file, io) {
  try {
    const st = io.statSync(file);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
}

// createStoreCache(file, io?) — `file` bir yol ya da yol dönen işlev olabilir
// (main.js yolun kendisini tembel çözer: `storeFile`). `io` yalnız denetim için
// verilir; üretimde gerçek fs kullanılır (okuma sayısı ölçülebilsin diye).
function createStoreCache(file, io) {
  const ioMod = io || nodeFs;
  const fileOf = typeof file === 'function' ? file : () => file;
  let cache = null; // { data, mtimeMs, size }

  return {
    read() {
      const f = fileOf();
      const stamp = stampOf(f, ioMod);
      if (!stamp) { cache = null; return null; }
      if (cache && cache.mtimeMs === stamp.mtimeMs && cache.size === stamp.size) {
        return cache.data;
      }
      let data;
      try {
        data = JSON.parse(ioMod.readFileSync(f, 'utf8'));
      } catch {
        cache = null; // bozuk/yarım dosya: bir sonraki okuma yeniden dener
        return null;
      }
      cache = { data, mtimeMs: stamp.mtimeMs, size: stamp.size };
      return data;
    },

    // seed — yazım yolundan çağrılır: diske inen içerik ve damgası önbelleğe
    // alınır, böylece hemen ardından gelen okuma (bir sonraki birleştirme,
    // `store:load`) diske hiç inmez.
    seed(data) {
      const stamp = stampOf(fileOf(), ioMod);
      cache = stamp ? { data, mtimeMs: stamp.mtimeMs, size: stamp.size } : null;
      return data;
    },

    drop() { cache = null; },
  };
}

module.exports = { createStoreCache, stampOf };
