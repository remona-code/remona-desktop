// Sohbet deposu (store.json) yedekleme — SIKIŞTIRILMIŞ anlık görüntüler.
//
// Neden ayrı modül: mantık saf Node'dur (Electron yok) ve `fs`/`zlib` üzerinde
// çalıştığı için temp dizinle sınanabilir (tools/storebackup-check.mjs). Ana
// süreç yalnız çağırır (main.js → writeBackup / compactLegacy).
//
// Neden sıkıştırma: yedek, kullanıcının tüm sohbet geçmişinin sigortasıdır ve
// depo araç çıktıları/düşünce metni yüzünden onlarca megabayta çıkar. Ham kopya
// tutulduğunda ölçüm şuydu: 58 MB'lık depo × 10 yedek = diskte 581 MB, yani
// userData'nın %96'sı — ve bu dosyaları KODUN HİÇBİR YERİ OKUMUYOR
// (providers/store.js'teki `readBackup` yalnız providers.json yedeklerine
// bakar). Ölçülen oran 3,2:1'dir (depo benzersiz metindir, tekrar eden değil):
// pencere (son KEEP anlık görüntü) ve kurtarma değeri değişmeden disk ~%70 küçülür.
//
// Sıkıştırma `pipeline` ile akış hâlinde yapılır: 57 MB tek tampona alınmaz ve
// zlib işi libuv yazma havuzunda (threadpool) koşar; ana iş parçacığı — dolayısıyla
// IPC ve arayüz — bu iş boyunca serbest kalır.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');

// Aynı dosya için en çok bu aralıkta bir anlık görüntü alınır: yedeğin amacı
// "bir süre önceki hâle dönebilmek"tir, her kaydın kopyası değil.
const MIN_INTERVAL_MS = 5 * 60 * 1000;
const KEEP = 10;
const MIN_STORE_BYTES = 200; // boş/anlamsız store'u yedeklemeye değmez

// Sıkıştırma seviyesi 1 — ÖLÇÜMLE seçildi (58,8 MB'lık gerçek depo, SIRALI tek
// koşu, en iyi süre): level 1 → 447 ms / 18,2 MB (3,2:1) · level 4 → 580 ms /
// 16,3 MB · level 6 → 1112 ms / 15,7 MB. Oran seviyeden neredeyse bağımsızdır
// (depo tekrar eden değil, benzersiz metindir: araç çıktısı + düşünce metni),
// ama süre 2,4 katına çıkar. Yedek yazımdan ÖNCE alındığı için bu süre kayıt
// yolunun gecikmesidir: %16 daha küçük dosya için yarım saniye kuyruk bekletmek
// yanlış olurdu.
const GZIP_LEVEL = 1;

// Geçerli yedek adı: store.json.bak-<damga>[.gz]. Damga dışındaki her şey
// (kısmi yazım artıkları) ayrı ele alınır — bkz. sweepPartials.
const BACKUP_RE = /^store\.json\.bak-(\d+)(\.gz)?$/;
const PARTIAL_RE = /^store\.json\.bak-\d+(\.gz)?\.(tmp|part)$/;

function backupName(ts) {
  return 'store.json.bak-' + ts + '.gz';
}

// listBackups — dizindeki GEÇERLİ yedekler, eskiden yeniye. Sıralama ada göre
// DEĞİL damgaya göredir: `.gz` uzantısı ad sıralamasını kaydırır ve (sürüm
// geçişinde) sıkıştırılmamış eski yedekler yeni `.gz` yedeklerle aynı listede
// yaşar.
async function listBackups(dir) {
  try {
    const files = await fs.promises.readdir(dir);
    return files
      .map((name) => ({ name, ts: Number((BACKUP_RE.exec(name) || [])[1] || 0) }))
      .filter((b) => b.ts > 0)
      .sort((a, b) => a.ts - b.ts);
  } catch {
    return [];
  }
}

// sweepPartials — sıkıştırma sırasında uygulama kapanırsa kalan `.tmp` artığını
// siler. Geçerli bir yedeği ASLA silmez (desen yalnız kısmi adları yakalar).
async function sweepPartials(dir) {
  try {
    const files = await fs.promises.readdir(dir);
    await Promise.all(files.filter((f) => PARTIAL_RE.test(f))
      .map((f) => fs.promises.unlink(path.join(dir, f)).catch(() => {})));
  } catch { /* yoksay */ }
}

async function prune(dir, keep = KEEP) {
  const all = await listBackups(dir);
  const stale = all.slice(0, Math.max(0, all.length - keep));
  await Promise.all(stale.map((b) => fs.promises.unlink(path.join(dir, b.name)).catch(() => {})));
  await sweepPartials(dir);
  return stale.map((b) => b.name);
}

// writeBackup — `file` (store.json) için sıkıştırılmış anlık görüntü alır.
// FIRLATMAZ: yedek alınamazsa çağıranın yazımı sürer (yedek bir kolaylıktır,
// kaydın kendisi değil). Dönen nesne teşhis/ölçüm içindir:
//   { ok:true, name, pruned } | { ok:false, skipped:'aralık'|'boş'|'var' } | { ok:false, error }
async function writeBackup(file, opts = {}) {
  try {
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat || stat.size < MIN_STORE_BYTES) return { ok: false, skipped: 'boş' };
    const dir = path.dirname(file);
    const now = Number(opts.now) || Date.now();
    if (!opts.force) {
      const existing = await listBackups(dir);
      const newest = existing[existing.length - 1];
      if (newest && now - newest.ts < MIN_INTERVAL_MS) return { ok: false, skipped: 'aralık' };
    }
    const name = backupName(now);
    const out = path.join(dir, name);
    if (fs.existsSync(out)) return { ok: false, skipped: 'var' };
    // Önce `.tmp`, sonra rename: yarı yazılmış bir .gz, listeye geçerli yedek
    // gibi girip sonraki 5 dakikalık pencereyi kilitlerdi.
    const part = out + '.tmp';
    try {
      await pipeline(fs.createReadStream(file), zlib.createGzip({ level: GZIP_LEVEL }), fs.createWriteStream(part));
      await fs.promises.rename(part, out);
    } catch (e) {
      await fs.promises.unlink(part).catch(() => {});
      throw e;
    }
    const pruned = await prune(dir, opts.keep);
    return { ok: true, name, pruned };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// compactLegacy — sıkıştırmadan önceki sürümlerin HAM yedeklerini
// (store.json.bak-<ts>) bir kez `.gz`e çevirir. Açılışta arka planda koşar;
// dönüştürülecek dosya kalmazsa tek bir `readdir` ile biter (idempotent).
// Yedeğin kimliği — yani dosya adındaki damga — korunur; içerik kaybı yoktur.
//   { converted, removed, failed }
async function compactLegacy(dir) {
  const out = { converted: 0, removed: 0, failed: 0 };
  for (const b of await listBackups(dir)) {
    if (/\.gz$/.test(b.name)) continue;
    const src = path.join(dir, b.name);
    const dst = src + '.gz';
    try {
      if (fs.existsSync(dst)) { await fs.promises.unlink(src); out.removed++; continue; }
      const part = dst + '.tmp';
      await pipeline(fs.createReadStream(src), zlib.createGzip({ level: GZIP_LEVEL }), fs.createWriteStream(part));
      await fs.promises.rename(part, dst);
      await fs.promises.unlink(src);
      out.converted++;
    } catch {
      out.failed++;
    }
  }
  await sweepPartials(dir);
  return out;
}

module.exports = {
  MIN_INTERVAL_MS,
  KEEP,
  BACKUP_RE,
  backupName,
  listBackups,
  writeBackup,
  compactLegacy,
};
