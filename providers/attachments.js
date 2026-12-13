'use strict';
// attachments — görsel/dosya ekinin MODELE hazırlanması.
//
// Dört temel parça tek modülde toplanır:
//   detectMime (sihirli bayt), normalizeImage (kademeli küçültme),
//   MAX_ATTACHMENT_BYTES / decodeDataURL, boundImages + desteklenmeyen MIME notu.
//
// Görselleri 2000×2000 / 5 MiB base64 tavanına indirger.
//
// TASARIM: görüntü kodeği ENJEKTE EDİLEBİLİR (`opts.codec`). Electron ana
// sürecinde varsayılan kodek `nativeImage`'dır; kodek yoksa ya da o biçimi
// çözemiyorsa görsel DEĞİŞTİRİLMEDEN geçer ve `degraded` işaretlenir.

const visionBridge = require('./vision-evidence');

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024; // azami ek boyutu
const LIMITS = {
  autoResize: true,
  maxWidth: 2000,
  maxHeight: 2000,
  maxBase64Bytes: 5 * 1024 * 1024,
};
const JPEG_QUALITIES = [80, 85, 70, 55, 40];
const SCALE_STEPS = 32;
const IMAGE_BYTES_TRIGGER = 25 * 1024 * 1024; // istek bu eşiği aşarsa kırpılır
const IMAGE_BYTES_TARGET = 15 * 1024 * 1024;  // bu bütçenin altına inene kadar kırp
const IMAGE_REMOVED_NOTE =
  '[Bu görsel istek boyutunu küçültmek için çıkarıldı ve artık görünmüyor. İçeriği hakkında ' +
  'ezberden konuşmayın; gerekirse dosyayı yeniden okuyun ya da kullanıcıdan tekrar eklemesini isteyin.]';

// ---------------------------------------------------------------- MIME -------
// Sihirli baytlar: bildirilen tür/uzantı YALAN söyleyebilir (kopyalanmış .png
// aslında WebP olabilir) ve uç gerçek türe göre karar verir.
const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'text/plain': 'txt',
};

function startsWith(buf, sig) {
  if (!buf || buf.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) if (buf[i] !== sig[i]) return false;
  return true;
}

// detectMime - baytlardan tür. Tanınmayan biçimde null döner (çağıran bildirilen
// MIME'a düşer). ajan döngüsü `Mime.detect` ile aynı imzalar.
function detectMime(buf) {
  if (!buf || !buf.length) return null;
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(buf, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (startsWith(buf, [0x42, 0x4d])) return 'image/bmp';
  if (buf.length >= 12 && startsWith(buf, [0x52, 0x49, 0x46, 0x46]) &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
  if (buf.length >= 12 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = buf.slice(8, 12).toString('latin1');
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
  return null;
}

function extForMime(mime) {
  return MIME_EXT[String(mime || '').toLowerCase()] || '';
}

// mimeForExt - uzantıdan tür (salt YEDEK yol: baytlar tanınmadığında kullanılır).
function mimeForExt(ext) {
  const e = String(ext || '').toLowerCase().replace(/^\./, '');
  return Object.keys(MIME_EXT).find((k) => MIME_EXT[k] === e) || '';
}

function isImageMime(mime) {
  return /^image\//i.test(String(mime || ''));
}

// encodedSize - kodlanmış baytların base64'e döndüğünde kaplayacağı yer
// (3 bayt → 4 karakter, dolgu dahil). ajan döngüsü aynı formülü kullanır ve bütçeyi
// ÇÖZÜLMÜŞ baytla değil base64 UZUNLUĞUYLA ölçer — ölçü bu yüzden aynı.
function encodedSize(buf) {
  const n = Buffer.isBuffer(buf) ? buf.length : Buffer.byteLength(String(buf || ''));
  return Math.ceil(n / 3) * 4;
}

// ------------------------------------------------------------- data URL ------
// decodeDataUrl - `data:` URL → { ok, mime, buf, error }. base64 dışı gövde
// yüzde-kodlu metin sayılır (ajan döngüsü decodeDataURL). Kanonik olmayan base64
// (boşluk, eksik dolgu, çöp karakter) REDDEDİLİR: sessizce kırpılmış görsel
// göndermektense kullanıcıya hata dönmek doğrudur.
function decodeDataUrl(url) {
  const s = String(url || '');
  if (!/^data:/i.test(s)) return { ok: false, error: 'data URL bekleniyordu' };
  const comma = s.indexOf(',');
  if (comma < 0) return { ok: false, error: 'geçersiz data URL' };
  const meta = s.slice(5, comma);
  const payload = s.slice(comma + 1);
  const mime = String(meta.split(';')[0] || '').toLowerCase();
  const parts = meta.split(';').map((p) => p.trim().toLowerCase());
  if (!parts.includes('base64')) {
    let text = '';
    try { text = decodeURIComponent(payload); } catch { return { ok: false, error: 'data URL gövdesi çözülemedi' }; }
    return { ok: true, mime: mime || 'text/plain', buf: Buffer.from(text, 'utf8') };
  }
  const clean = payload.replace(/\s+/g, '');
  const buf = Buffer.from(clean, 'base64');
  if (!buf.length) return { ok: false, error: 'boş ya da geçersiz base64 gövdesi' };
  if (buf.toString('base64') !== clean) return { ok: false, error: 'geçersiz base64 gövdesi' };
  return { ok: true, mime, buf };
}

function toDataUrl(mime, buf) {
  return `data:${mime};base64,${Buffer.from(buf).toString('base64')}`;
}

// ---------------------------------------------------------------- codec ------
// codecFor - varsayılan kodek: Electron `nativeImage`. Modül node'da (denetim
// betiği, CLI) yüklendiğinde `require('electron')` modül DEĞİL yol dizesi verir →
// nativeImage yok → codec null → görsel değiştirilmeden geçer (ajan döngüsü
// "resizer yoksa passthrough" kararı).
let cachedCodec;
function codecFor() {
  if (cachedCodec !== undefined) return cachedCodec;
  cachedCodec = null;
  try {
    // eslint-disable-next-line global-require
    const electron = require('electron');
    const ni = electron && electron.nativeImage;
    if (ni && typeof ni.createFromBuffer === 'function') {
      cachedCodec = {
        name: 'nativeImage',
        decode(buf) {
          let img = null;
          try { img = ni.createFromBuffer(buf); } catch { return null; }
          if (!img || img.isEmpty()) return null; // bu biçimi çözemiyor (gif/webp/bmp)
          const size = img.getSize();
          return { image: img, width: size.width, height: size.height };
        },
        resize(decoded, width, height) {
          return decoded.image.resize({ width, height, quality: 'good' });
        },
        encodePng(img) { return img.toPNG(); },
        encodeJpeg(img, quality) { return img.toJPEG(quality); },
        free() { /* nativeImage GC'ye bırakır */ },
      };
    }
  } catch { /* modül yok: passthrough */ }
  return cachedCodec;
}

// scaleLadder - hedef ölçekten başlayıp her adımda ×0.75 küçülen boyut merdiveni
// (ajan döngüsü photon.ts ile aynı: en fazla 32 adım, 1 px'in altına inmez).
function scaleLadder(width, height, maxWidth, maxHeight, steps = SCALE_STEPS) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  const out = [];
  for (let i = 0; i < steps; i++) {
    const previous = out[out.length - 1] || {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
    const next = out.length === 0
      ? previous
      : {
        width: previous.width === 1 ? 1 : Math.max(1, Math.floor(previous.width * 0.75)),
        height: previous.height === 1 ? 1 : Math.max(1, Math.floor(previous.height * 0.75)),
      };
    if (out.some((item) => item.width === next.width && item.height === next.height)) break;
    out.push(next);
  }
  return out.filter((s) => s.width > 0 && s.height > 0);
}

// normalizeImage - görseli sınırlara sığdırır.
// Döner: { ok, buf, mime, width, height, size, resized, degraded, original? }
//   resized  : gerçekten yeniden kodlandı mı
//   degraded : kodek yok/biçim çözülemedi — görsel OLDUĞU GİBİ gönderiliyor
function normalizeImage(buf, mime, opts = {}) {
  const limits = { ...LIMITS, ...(opts.limits || {}) };
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || '');
  const type = String(mime || '').toLowerCase();
  const same = (extra = {}) => ({ ok: true, buf: raw, mime: type, resized: false, size: raw.length, ...extra });
  if (!isImageMime(type)) return same();
  if (!limits.autoResize) return same({ degraded: true });

  const codec = opts.codec !== undefined ? opts.codec : codecFor();
  if (!codec) return same({ degraded: true });

  let decoded = null;
  try {
    decoded = codec.decode(raw);
    if (!decoded) return same({ degraded: true });
    const { width, height } = decoded;
    if (width <= limits.maxWidth && height <= limits.maxHeight && encodedSize(raw) <= limits.maxBase64Bytes) {
      return same({ width, height });
    }
    // Kademeli küçültme: her boyutta PNG, yetmezse artan sıkıştırmayla JPEG
    // denenir (ajan döngüsü photon.ts ile aynı sıra ve kalite merdiveni).
    for (const size of scaleLadder(width, height, limits.maxWidth, limits.maxHeight)) {
      let resized = null;
      try {
        resized = codec.resize(decoded, size.width, size.height);
        const candidates = [
          ['image/png', () => codec.encodePng(resized)],
          ...JPEG_QUALITIES.map((q) => ['image/jpeg', () => codec.encodeJpeg(resized, q)]),
        ];
        for (const [outMime, encode] of candidates) {
          const candidate = encode();
          if (!candidate || !candidate.length) continue;
          if (encodedSize(candidate) <= limits.maxBase64Bytes) {
            const out = Buffer.from(candidate);
            return {
              ok: true,
              buf: out,
              mime: outMime,
              width: size.width,
              height: size.height,
              size: out.length,
              resized: true,
              degraded: false,
              original: { width, height, size: raw.length },
            };
          }
        }
      } finally {
        if (resized && typeof codec.free === 'function') codec.free(resized);
      }
    }
  } catch { /* kodlama hatası: aşağıdaki etiketli passthrough'a düşer */ }

  // Merdiven tükendi: açık hata yerine ETİKETLİ passthrough. Sessizce dev boyutlu
  // base64 göndermek yanlış olurdu; çağıran `degraded` görüp kullanıcıyı uyarır.
  return same({ degraded: true });
}

// ------------------------------------------------------ istek görsel bütçesi --
// boundImages - istekteki toplam görsel baytı eşiği aşarsa, EN ESKİ görselleri
// nota çevirerek hedefin altına iner (ajan döngüsü boundImages: 25 → 15 MiB).
// Mesajların KOPYASI döner; girdi dokunulmaz.
function imageBytesOf(message) {
  let total = 0;
  if (message && Array.isArray(message.images)) {
    for (const u of message.images) total += Buffer.byteLength(String(u || ''));
  }
  const content = message && message.content;
  if (Array.isArray(content)) {
    for (const p of content) {
      if (!p || typeof p !== 'object') continue;
      if (p.type === 'image_url') total += Buffer.byteLength(String((p.image_url && p.image_url.url) || ''));
      else if (p.type === 'image' && p.source && p.source.type === 'base64') total += Buffer.byteLength(String(p.source.data || ''));
    }
  }
  return total;
}

function totalImageBytes(messages) {
  return (Array.isArray(messages) ? messages : []).reduce((n, m) => n + imageBytesOf(m), 0);
}

function boundImages(messages, opts = {}) {
  const trigger = opts.trigger === undefined ? IMAGE_BYTES_TRIGGER : opts.trigger;
  const target = opts.target === undefined ? IMAGE_BYTES_TARGET : opts.target;
  const note = opts.note || IMAGE_REMOVED_NOTE;
  const list = Array.isArray(messages) ? messages : [];
  const total = totalImageBytes(list);
  if (total <= trigger) return { messages: list, removed: 0, bytes: total };

  let left = total;
  let removed = 0;
  const out = list.map((m) => {
    if (!m || left <= target) return m;
    let next = m;
    // Karar PARÇA bazında: bütçe dolana kadar en eski görsel düşer, bütçe
    // dolduktan sonraki görseller KORUNUR (ajan döngüsü replaceMedia aynı sırayı
    // izler; bir mesajın tüm görselleri birden atılmaz).
    let changed = false;
    if (Array.isArray(next.images) && next.images.length) {
      const keep = [];
      for (const u of next.images) {
        const n = Buffer.byteLength(String(u || ''));
        if (left > target) { left -= n; removed++; changed = true; continue; }
        keep.push(u);
      }
      if (changed) {
        next = {
          ...next,
          images: keep.length ? keep : undefined,
          content: `${String(next.content == null ? '' : next.content)}\n${note}`.trim(),
        };
      }
    }
    if (Array.isArray(next.content)) {
      let partsChanged = false;
      const parts = next.content.map((p) => {
        if (left <= target || !p || typeof p !== 'object') return p;
        if (p.type === 'image_url') {
          left -= Buffer.byteLength(String((p.image_url && p.image_url.url) || ''));
          removed++;
          partsChanged = true;
          return { type: 'text', text: note };
        }
        if (p.type === 'image' && p.source && p.source.type === 'base64') {
          left -= Buffer.byteLength(String(p.source.data || ''));
          removed++;
          partsChanged = true;
          return { type: 'text', text: note };
        }
        return p;
      });
      if (partsChanged) next = { ...next, content: parts };
    }
    return next;
  });
  return { messages: out, removed, bytes: left };
}

// --------------------------------------------------- uç yetenek kapıları ------
// harici sağlayıcı yalnız png/jpeg/webp kabul eder (gif → invalid_image, kalıcı hata).
const XAI_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

// imageMimeRejected - bu uç bu MIME'ı reddeder mi? null = kabul.
function imageMimeRejected(providerId, mime) {
  const type = String(mime || '').toLowerCase();
  if (!isImageMime(type)) return null;
  if (String(providerId || '').toLowerCase() === 'xai' && !XAI_IMAGE_MIMES.has(type)) return type;
  return null;
}

// unsupportedImageNote - görsel modele gönderilemiyorsa mesaja düşülecek not
// (ajan döngüsü model-request.ts `unsupportedMedia` metninin karşılığı). Modelin
// görmediği bir şeyi "gördüm" dememesi için ad ve sebep açıkça yazılır.
function unsupportedImageNote(name, reason) {
  const label = name ? `"${name}"` : 'ekli görsel';
  return `[${label} modele iletilemedi: ${reason}. İçeriği hakkında yorum yapmayın; ` +
    'kullanıcıya görsel destekleyen bir model seçmesini söyleyin ya da görseli tarif etmesini isteyin.]';
}

// ------------------------------------- görüntü → kanıt köprüsü (D2) ----------
// bridgeImages - metin-only modele GİTMEDEN ÖNCE görsel parçaları yapılandırılmış
// kanıta çevirir (modlens deseni; asıl iş `providers/vision-evidence.js`'te).
// SAF dönüşüm: girdi dizi/mesajları DEĞİŞTİRİLMEZ; görsel taşımayan mesajlar ve
// görsel olmayan içerik parçaları REFERANS olarak korunur (metin/araç parçaları
// aynı nesnedir — panel ve testler bunu görebilir).
//
// Köprü yok / kapalı / `call` yoksa davranış DEĞİŞMEZ: `messages` girdinin
// kendisidir (bugünkü dürüst "model göremiyor" akışı çağıranda aynen sürer).
//
// Aktifken her görsel için üç sonuçtan biri yazılır:
//   · kanıt üretildi  → parça `<vision-evidence>` çerçeveli METNE dönüşür
//   · üretilemedi     → `unsupportedImageNote` dürüst notu (base64 KALMAZ:
//                       metin-only modele ham görsel göndermek 400 riskidir)
//   · bütçe doldu     → bütçe notu (`config.maxImages`); sessiz atma yok
// Döner: { messages, bridged, failed, skipped }
const BRIDGE_BUDGET_NOTE = (name, max) =>
  `[${name} için görüntü köprüsü bütçesi doldu (istek başına en çok ${max} görsel ` +
  'kanıta çevrilir). İçeriği hakkında ezberden yorum yapmayın; gerekirse kullanıcıdan ' +
  'görseli tek tek göndermesini isteyin.]';

// imageOfPart - içerik parçası görsel mi? Görselse kanala verilecek veri.
// `remote:true`: adres gömülü değil (http/file) — köprü çevrimdışı çalıştığı
// için kanıt üretilemez, dürüst not yazılır.
function imageOfPart(part) {
  if (!part || typeof part !== 'object') return null;
  if (part.type === 'image_url') {
    const url = String((part.image_url && part.image_url.url) || '');
    const m = /^data:([^;,]+)/i.exec(url);
    return { dataUrl: url, mime: m ? String(m[1]).toLowerCase() : '', remote: !/^data:/i.test(url) };
  }
  if (part.type === 'image' && part.source && typeof part.source === 'object') {
    if (part.source.type === 'base64' && String(part.source.data || '')) {
      const media = String(part.source.media_type || part.source.mime_type || 'image/png');
      return { dataUrl: 'data:' + media + ';base64,' + String(part.source.data), mime: media.toLowerCase(), remote: false };
    }
    return { dataUrl: '', mime: '', remote: true };
  }
  return null;
}

function imageLabel(order) {
  return 'görsel #' + order;
}

function shortError(e) {
  const s = String((e && e.message) || e || '').replace(/\s+/g, ' ').trim();
  return (s || 'bilinmeyen hata').slice(0, 160);
}

// bridgeImages — ASENKRON: kanıt üretimi sağlayıcı çağrısıdır. Çağıran
// (agent.js model turu) bekler; hata koşuyu düşürmez, not yazılır.
async function bridgeImages(messages, opts = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const bridgeOpt = opts && opts.evidence;
  const link = bridgeOpt && typeof bridgeOpt === 'object' ? bridgeOpt : null;
  const hasCall = !!(link && typeof link.call === 'function');
  const config = visionBridge.readEvidenceConfig(
    opts && opts.config !== undefined ? opts.config : (link && link.config));
  let totalImages = 0;
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    if (Array.isArray(m.images)) totalImages += m.images.length;
    if (Array.isArray(m.content)) {
      for (const p of m.content) if (imageOfPart(p)) totalImages++;
    }
  }
  if (!totalImages) return { messages: list, bridged: 0, failed: 0, skipped: 0 };
  if (config.enabled !== true || !hasCall) {
    // Köprü etkin değil: BUGÜNKÜ davranış korunur (görseller yerinde kalır;
    // çağıran zaten "model göremiyor" notunu/davranışını uygular).
    return { messages: list, bridged: 0, failed: 0, skipped: totalImages };
  }

  const log = typeof (opts && opts.log) === 'function' ? opts.log
    : (typeof link.log === 'function' ? link.log : () => {});
  let budgetLeft = Math.max(1, Number(config.maxImages) || 4);
  let bridged = 0;
  let failed = 0;
  let skipped = 0;
  let order = 0;

  // bridgeOne - tek görsel → { ok, text } | { ok:false, reason }.
  const bridgeOne = async (img, name) => {
    if (img.remote || !/^data:/i.test(String(img.dataUrl || ''))) {
      return { ok: false, reason: 'uzak/gömülü olmayan görüntü adresi köprülenemez (data URL gerekli)' };
    }
    let res = null;
    try {
      res = await visionBridge.evidenceForImage(
        { dataUrl: img.dataUrl, mime: img.mime },
        { call: link.call, config, log });
    } catch (e) {
      return { ok: false, reason: shortError(e) };
    }
    if (!res || res.ok !== true || !res.evidence) {
      return { ok: false, reason: shortError(res && res.error) || 'kanıt üretilemedi' };
    }
    return {
      ok: true,
      text: visionBridge.frame(res.evidence, { source: name, sha256: res.sha256 }),
    };
  };

  const out = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') { out.push(m); continue; }
    const contentParts = Array.isArray(m.content) ? m.content : null;
    const msgImages = Array.isArray(m.images) ? m.images : null;
    if (!contentParts && !msgImages) { out.push(m); continue; }

    let changed = false;
    let nextContent = m.content;
    if (contentParts) {
      const parts = [];
      for (const p of contentParts) {
        const img = imageOfPart(p);
        if (!img) { parts.push(p); continue; } // metin/araç parçası: AYNI nesne
        order++;
        changed = true;
        if (budgetLeft <= 0) {
          parts.push({ type: 'text', text: BRIDGE_BUDGET_NOTE(imageLabel(order), config.maxImages) });
          skipped++;
          continue;
        }
        budgetLeft--;
        const r = await bridgeOne(img, imageLabel(order));
        if (r.ok) { parts.push({ type: 'text', text: r.text }); bridged++; }
        else {
          parts.push({ type: 'text', text: unsupportedImageNote(imageLabel(order), 'görüntü köprüsü kanıt üretemedi: ' + r.reason) });
          failed++;
          log('görüntü köprüsü: ' + imageLabel(order) + ' düştü — ' + r.reason);
        }
      }
      if (changed) nextContent = parts;
    }

    let nextImages = msgImages;
    if (msgImages && msgImages.length) {
      const texts = [];
      for (const url of msgImages) {
        order++;
        changed = true;
        if (budgetLeft <= 0) {
          texts.push(BRIDGE_BUDGET_NOTE(imageLabel(order), config.maxImages));
          skipped++;
          continue;
        }
        budgetLeft--;
        const raw = String(url || '');
        const r = await bridgeOne({ dataUrl: raw, mime: '', remote: !/^data:/i.test(raw) }, imageLabel(order));
        if (r.ok) { texts.push(r.text); bridged++; }
        else {
          texts.push(unsupportedImageNote(imageLabel(order), 'görüntü köprüsü kanıt üretemedi: ' + r.reason));
          failed++;
          log('görüntü köprüsü: ' + imageLabel(order) + ' düştü — ' + r.reason);
        }
      }
      nextImages = undefined; // ham base64 metin-only istekte kalırsa 400 riski
      const joined = texts.join('\n\n');
      if (typeof nextContent === 'string') nextContent = nextContent ? nextContent + '\n\n' + joined : joined;
      else if (Array.isArray(nextContent)) nextContent = nextContent.concat([{ type: 'text', text: joined }]);
      else nextContent = joined;
    }

    if (!changed) { out.push(m); continue; }
    const next = { ...m, content: nextContent };
    if (msgImages && nextImages === undefined) next.images = undefined;
    out.push(next);
  }
  return { messages: out, bridged, failed, skipped };
}

// evidenceForImage — TEK görseli (data URL + mime) yapılandırılmış KANITA
// çevirir. `bridgeImages` toplu istek dönüşümü içindir; bu yardımcı tek
// görselin (ör. `read_file` ile açılan görsel dosyası) köprülenmesi içindir — D2.
// Köprü kapalı ya da `call` yoksa `{ok:false}` döner: çağıran mevcut DÜRÜST
// nota düşer (davranış sessizce değişmez). SAF: ağ çağrısı enjekte edilir.
async function evidenceForImage(dataUrl, mime, opts = {}) {
  const link = opts && opts.evidence;
  const hasCall = !!(link && typeof link.call === 'function');
  const config = visionBridge.readEvidenceConfig(
    opts && opts.config !== undefined ? opts.config : (link && link.config));
  if (config.enabled !== true || !hasCall) return { ok: false, reason: 'köprü kapalı' };
  const url = String(dataUrl || '');
  if (!/^data:/i.test(url)) return { ok: false, reason: 'gömülü data URL gerekli (uzak adres köprülenemez)' };
  const log = typeof (opts && opts.log) === 'function' ? opts.log
    : (link && typeof link.log === 'function' ? link.log : () => {});
  let res = null;
  try {
    res = await visionBridge.evidenceForImage(
      { dataUrl: url, mime: String(mime || '') },
      { call: link.call, config, log });
  } catch (e) {
    return { ok: false, reason: shortError(e) };
  }
  if (!res || res.ok !== true || !res.evidence) {
    return { ok: false, reason: shortError(res && res.error) || 'kanıt üretilemedi' };
  }
  return {
    ok: true,
    text: visionBridge.frame(res.evidence, { source: String((opts && opts.source) || 'görsel'), sha256: res.sha256 }),
    sha256: String(res.sha256 || ''),
    cached: res.cached === true,
  };
}

module.exports = {
  MAX_ATTACHMENT_BYTES,
  LIMITS,
  JPEG_QUALITIES,
  MIME_EXT,
  IMAGE_BYTES_TRIGGER,
  IMAGE_BYTES_TARGET,
  IMAGE_REMOVED_NOTE,
  detectMime,
  extForMime,
  mimeForExt,
  isImageMime,
  encodedSize,
  decodeDataUrl,
  toDataUrl,
  codecFor,
  scaleLadder,
  normalizeImage,
  totalImageBytes,
  boundImages,
  imageMimeRejected,
  unsupportedImageNote,
  // D2 — görüntü → kanıt köprüsü (metin-only model): saf/asenkron dönüşüm.
  BRIDGE_BUDGET_NOTE,
  bridgeImages,
  evidenceForImage,
};
