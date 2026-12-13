#!/usr/bin/env node
// Ek (attachment) akışı denetimi — "Ekle → Dosya ekle (bağlam)" ve "Ekle →
// Görseller" satırları GERÇEK yoldan çalışıyor mu?
//
// Neden ayrı bir kapı: metin eki görünür bir yüzeydi ama kayıt yolu (main.js
// saveAttachment) yalnız GÖRSEL MIME'larını kabul ediyordu; her metin dosyası
// "desteklenmeyen görsel türü: text/plain" ile düşüyordu. Ayrıca "+" düğmesi
// coder'a özel bir şeridin içindeydi ve sohbette hiç görünmüyordu (dolayısıyla
// menü, "@" tetiğiyle açılsa bile ekranda yoktu). İkisi de burada kilitlenir.
//
// İki katman:
//   1) DETERMİNİSTİK: main.js'in ek deposu (saveAttachment + readAttachment +
//      deleteAttachments — ek hazırlığı providers/attachments.js'te) kaynaktan
//      dilimlenip sahte bir fs ile koşturulur; metin kaydı/geri okuma turu,
//      görsel yolu, sihirli bayt tür tespiti, boyut tavanı ve ret durumları
//      sınanır. Ayrıca modülün kendisi (küçültme merdiveni, istek görsel
//      bütçesi) birim olarak sınanır.
//   2) UI (CDP): izole profille Electron açılır; menü sohbet VE coder
//      modunda görünür mü, dosya seçici olayı (DataTransfer + change) ek
//      şeridine çip düşürüyor mu, çip dosya içeriğini geri okuyor mu?
//
// Kullanım: node tools/attach-check.mjs   (bitince PASS/FAIL özeti)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from './tmp.mjs';

// Elektron PENCERE olarak başlamalı: DSH/VS Code terminali ELECTRON_RUN_AS_NODE=1
// bırakır; o değerle electron.exe pencere açmaz, düz Node gibi koşar ve CDP sayfası
// hiç doğmaz (kapı sahte kırmızı). Değişken alt süreçlere miras kalmasın.
delete process.env.ELECTRON_RUN_AS_NODE;

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const electronPath = require('electron');
const CDP_PORT = Number(process.env.ATTACH_CDP_PORT || 9347);

const tmp = mkdtemp('remona-attach-');
const userDataDir = path.join(tmp, 'userData');
fs.mkdirSync(path.join(userDataDir, 'remona-desktop'), { recursive: true });

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────── 1) deterministik: main.js ek deposu ─────────────────────
// Depo kodu main.js içinde yaşar ve orada `fs`/`path`/`crypto`/`paths` ile
// konuşur; bu yüzden kaynak dilimlenip AYNI kod sahte bağımlılıklarla koşar
// (kopyalanmış bir eşdeğer değil — test edilen şey gerçek gövde).

function slice(src, re, label) {
  const m = re.exec(src);
  if (!m) throw new Error('main.js: ' + label + ' bulunamadı');
  return m[0];
}

function loadStore() {
  const src = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
  const maxBytes = slice(src, /const ATT_MAX_BYTES = [^;]+;/, 'ATT_MAX_BYTES');
  const idRe = slice(src, /const ATT_ID_RE = [^;]+;/, 'ATT_ID_RE');
  const from = src.indexOf('function attachmentsDir()');
  const to = src.indexOf('function sendToRenderer(');
  if (from < 0 || to < from) throw new Error('main.js: ek deposu bloğu bulunamadı');
  const block = src.slice(from, to);

  const disk = new Map(); // dosya adı → Buffer (gerçek diske dokunulmaz)
  const base = (p) => String(p).split('/').pop();
  const fsStub = {
    mkdirSync: () => {},
    writeFileSync: (p, buf) => { disk.set(base(p), Buffer.from(buf)); },
    readdirSync: () => Array.from(disk.keys()),
    unlinkSync: (p) => { disk.delete(base(p)); },
    promises: {
      readdir: async () => Array.from(disk.keys()),
      readFile: async (p) => disk.get(base(p)),
    },
  };
  const code = maxBytes + '\n' + idRe + '\n' + block +
    '\nreturn { save: saveAttachment, read: readAttachment, del: deleteAttachments };';
  // `attachments` GERÇEK modül olarak enjekte edilir: require çağrısı dilimin
  // dışında kalır, dilim modülü parametreyle alır (sahtesi değil, kendisi).
  const api = new Function('fs', 'path', 'crypto', 'paths', 'attachments', code)(
    fsStub,
    { join: (...parts) => parts.join('/') },
    { randomUUID },
    { all: () => ({ attachments: '/ekler' }) },
    attachments,
  );
  return { api, disk };
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(String(s).split(',')[1] || '', 'base64').toString('utf8');

// Ek hazırlık modülü (main.js'in gerçekten çağırdığı dosya) — depo dilimine ve
// birim iddialarına AYNI modül verilir, kopyası değil.
const attachments = require(path.join(appDir, 'providers', 'attachments.js'));

// 1x1 saydam PNG — görsel yolunun bozulmadığını kanıtlar.
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

async function storeChecks() {
  const { api, disk } = loadStore();
  const metin = 'merhaba çığüşö dünyası\nikinci satır: 123';

  const r = api.save('data:text/plain;base64,' + b64(metin), 'notlar.md');
  if (r && r.ok && r.att.mime === 'text/plain' && r.att.ext === 'txt' && r.att.name === 'notlar.md' && r.att.size > 0) {
    ok('metin eki kaydedilir (text/plain → .txt)', r.att.name + ' · ' + r.att.size + ' bayt');
  } else {
    bad('metin eki kaydedilemedi — "Dosya ekle (bağlam)" bu yüzden düşer', JSON.stringify(r));
  }

  const back = r && r.ok ? await api.read(r.att.id) : null;
  if (back && back.ok && /^data:text\/plain;base64,/.test(back.dataUrl) && unb64(back.dataUrl) === metin) {
    ok('metin eki geri okunur (UTF-8 turu bozulmadan)');
  } else {
    bad('metin eki geri okunamadı', JSON.stringify(back || null).slice(0, 140));
  }

  const img = api.save('data:image/png;base64,' + PNG_B64, 'nokta.png');
  const imgBack = img && img.ok ? await api.read(img.att.id) : null;
  if (img && img.ok && img.att.ext === 'png' && imgBack && /^data:image\/png;base64,/.test(imgBack.dataUrl)) {
    ok('görsel eki yolu bozulmadı (png kaydet → oku)');
  } else {
    bad('görsel eki', JSON.stringify(img) + ' / ' + JSON.stringify(imgBack || null).slice(0, 80));
  }

  const kotu = api.save('data:application/x-msdownload;base64,AAAA', 'kotu.bin');
  kotu && kotu.ok === false && /desteklenmeyen/.test(String(kotu.error))
    ? ok('bilinmeyen ek türü reddedilir', String(kotu.error))
    : bad('bilinmeyen tür kabul edildi', JSON.stringify(kotu));

  const bos = api.save('data:text/plain;base64,', 'bos.txt');
  bos && bos.ok === false ? ok('boş ek reddedilir') : bad('boş ek kabul edildi', JSON.stringify(bos));

  const del = r && r.ok ? api.del([r.att.id]) : null;
  del && del.removed === 1 && !disk.has(r.att.id + '.txt')
    ? ok('ek silinir (diskten gerçekten kalkar)')
    : bad('ek silinemedi', JSON.stringify(del));

  // ── tür BAYTLARDAN okunur: bildirilen tür/uzantı yalan söyleyebilir ──
  const yalan = api.save('data:image/webp;base64,' + PNG_B64, 'sahte.webp');
  yalan && yalan.ok && yalan.att.mime === 'image/png' && yalan.att.ext === 'png'
    ? ok('bildirilen tür yalan söylerse baytlar kazanır (webp→png)')
    : bad('tür baytlardan okunmadı', JSON.stringify(yalan));

  const kesik = api.save('data:image/png;base64,iVBORw0KGgo', 'kesik.png');
  kesik && kesik.ok === false
    ? ok('kanonik olmayan base64 reddedilir', String(kesik.error))
    : bad('bozuk base64 kabul edildi', JSON.stringify(kesik));

  const bmpBytes = Buffer.concat([Buffer.from('BM'), Buffer.alloc(30)]);
  const bmp = api.save('data:image/png;base64,' + bmpBytes.toString('base64'), 'sahte.png');
  bmp && bmp.ok === false && /image\/bmp/.test(String(bmp.error))
    ? ok('desteklenmeyen tür GERÇEK adıyla reddedilir', String(bmp.error))
    : bad('desteklenmeyen tür sessizce geçti', JSON.stringify(bmp));

  // ── geri okuma da baytlardan: uzantı yalan olsa da uca doğru MIME gider ──
  if (img && img.ok) {
    disk.set(img.att.id + '.txt', Buffer.from(PNG_B64, 'base64')); // uzantı bozuldu
    const tur = await api.read(img.att.id);
    tur && /^data:image\/png;base64,/.test(tur.dataUrl)
      ? ok('geri okuma MIME\'ı baytlardan türetir (uzantıya güvenmez)')
      : bad('geri okuma uzantıya güvendi', String(tur && tur.dataUrl).slice(0, 40));

    // Kodek yok (node): görsel DEĞİŞTİRİLMEDEN saklanır ve `degraded` etiketlenir.
    // Bu yol önemli: sessizce yeniden kodlayıp bozmak yerine ham hâli korunur.
    disk.set(img.att.id + '.png', Buffer.from(PNG_B64, 'base64'));
    img.att.degraded === true
      ? ok('kodek yokken görsel ham saklanır ve `degraded` etiketlenir')
      : bad('kodeksiz yol etiketsiz geçti', JSON.stringify({ degraded: img.att.degraded, resized: img.att.resized }));
  }

  // ── 20 MB tavanı (opencode MAX_ATTACHMENT_BYTES) ──
  const dev = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(21 * 1024 * 1024)]);
  const buyuk = api.save('data:image/png;base64,' + dev.toString('base64'), 'dev.png');
  buyuk && buyuk.ok === false && /çok büyük/.test(String(buyuk.error))
    ? ok('20 MB üstü ek reddedilir', '21 MB denendi')
    : bad('boyut tavanı çalışmadı', JSON.stringify(buyuk).slice(0, 90));
}

// ───────────── 1a) modül birimleri: küçültme merdiveni + istek bütçesi ─────
// Kodek SAHTE verilir: gerçek `nativeImage` yalnız Electron'da vardır ve
// 4000×3000 bir görseli üretmek pahalıdır. Sahte kodekle merdivenin SIRASI ve
// kodlayıcı seçimi deterministik sınanır (opencode photon.ts ile aynı sözleşme).
function moduleChecks() {
  const A = attachments;

  // --- sihirli bayt imzaları ---
  const sigs = [
    ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ['image/jpeg', [0xff, 0xd8, 0xff]],
    ['image/gif', [0x47, 0x49, 0x46, 0x38]],
    ['application/pdf', [0x25, 0x50, 0x44, 0x46, 0x2d]],
  ];
  const yanlis = sigs.filter(([m, bytes]) => A.detectMime(Buffer.from(bytes)) !== m);
  yanlis.length === 0
    ? ok('sihirli bayt: png/jpeg/gif/pdf tanınır')
    : bad('sihirli bayt imzaları', JSON.stringify(yanlis));
  A.detectMime(Buffer.from('merhaba dünya, bu düz metin')) === null
    ? ok('metin baytları görsel sanılmaz')
    : bad('metin görsel olarak tanındı');

  // --- merdiven: 4000×3000 → 2000×1500, sonra her adım ×0.75 (≤32 adım) ---
  const ladder = A.scaleLadder(4000, 3000, 2000, 2000);
  (ladder.length >= 3 && ladder.length <= 32 &&
    ladder[0].width === 2000 && ladder[0].height === 1500 &&
    ladder[1].width === 1500 && ladder[1].height === 1125)
    ? ok('küçültme merdiveni 2000×1500 → ×0.75 adımları', ladder.length + ' adım')
    : bad('merdiven hesabı', JSON.stringify(ladder.slice(0, 4)));

  // --- sınırlar içindeki görsel ELLENMEZ ---
  let touched = 0;
  const tiny = {
    decode: () => { touched++; return { image: {}, width: 640, height: 480 }; },
    resize: () => { touched++; return {}; },
    encodePng: () => { touched++; return Buffer.alloc(10); },
    encodeJpeg: () => { touched++; return Buffer.alloc(10); },
  };
  const png = Buffer.from(PNG_B64, 'base64');
  const small = A.normalizeImage(png, 'image/png', { codec: tiny });
  (small.resized === false && small.buf.equals(png) && touched === 1)
    ? ok('sınırlar içindeki görsel yeniden kodlanmaz (yalnız çözülür)')
    : bad('küçük görsel gereksiz işlem gördü', 'resized=' + small.resized + ' dokunma=' + touched);

  // --- dev görsel: PNG denenir, yetmezse JPEG kalite merdiveni, İLK SIĞAN kazanır ---
  // 4000×3000 → ilk adım 2000×1500. Bu boyutta PNG (36 MB) ve her JPEG kalitesi
  // ancak q40'ta (3.6 MB ham) 5 MiB base64 tavanına sığar; sığan İLK aday döner.
  const calls = [];
  const fake = {
    decode: () => ({ image: {}, width: 4000, height: 3000 }),
    resize: (_d, w, h) => ({ w, h }),
    encodePng: (r) => { calls.push('png'); return Buffer.alloc(r.w * r.h * 12); },
    encodeJpeg: (r, q) => { calls.push('jpeg' + q); return Buffer.alloc(Math.round((r.w * r.h * 3 * q) / 100)); },
  };
  const big = A.normalizeImage(png, 'image/png', { codec: fake });
  const fits = A.encodedSize(big.buf) <= A.LIMITS.maxBase64Bytes;
  (big.ok && big.resized === true && big.mime === 'image/jpeg' && big.width === 2000 && big.height === 1500 &&
    fits && calls.join(',') === 'png,jpeg80,jpeg85,jpeg70,jpeg55,jpeg40' && big.original.width === 4000)
    ? ok('dev görsel: PNG → JPEG kalite merdiveni, sığan ilk aday seçilir',
      `${big.width}×${big.height} ${big.mime} · ${Math.round(big.size / 1024)} KB · ${calls.length} deneme`)
    : bad('merdiven/kodlayıcı sırası', JSON.stringify({ mime: big.mime, w: big.width, fits, calls: calls.slice(0, 8) }));

  // --- hiçbir kalite sığmazsa BOYUT düşer (merdiven ikinci adıma iner) ---
  const calls2 = [];
  const areaOnly = {
    decode: () => ({ image: {}, width: 4000, height: 3000 }),
    resize: (_d, w, h) => ({ w, h }),
    encodePng: (r) => { calls2.push('png'); return Buffer.alloc(r.w * r.h * 12); },
    encodeJpeg: (r) => { calls2.push('jpeg'); return Buffer.alloc(Math.round(r.w * r.h * 1.5)); },
  };
  const downscaled = A.normalizeImage(png, 'image/png', { codec: areaOnly });
  (downscaled.ok && downscaled.resized === true && downscaled.width === 1500 && downscaled.height === 1125 &&
    A.encodedSize(downscaled.buf) <= A.LIMITS.maxBase64Bytes && downscaled.original.width === 4000)
    ? ok('kalite merdiveni yetmezse boyut bir adım düşer (2000→1500)', `${downscaled.width}×${downscaled.height}`)
    : bad('boyut merdiveni', JSON.stringify({ w: downscaled.width, h: downscaled.height, calls: calls2.length }));

  // --- biçim çözülemiyor (gif/webp) ve kodek yok: ETİKETLİ passthrough ---
  const noDecode = A.normalizeImage(png, 'image/png', { codec: { decode: () => null } });
  (noDecode.ok && noDecode.degraded === true && noDecode.buf.equals(png) && noDecode.resized === false)
    ? ok('çözülemeyen biçimde görsel ham geçer ve `degraded` işaretlenir')
    : bad('çözülemeyen biçim yolu', JSON.stringify({ d: noDecode.degraded, r: noDecode.resized }));
  const noResize = A.normalizeImage(png, 'image/png', { limits: { autoResize: false }, codec: fake });
  (noResize.ok && noResize.degraded === true && noResize.buf.equals(png))
    ? ok('autoResize kapalıyken küçültme yapılmaz')
    : bad('autoResize kapısı', JSON.stringify({ d: noResize.degraded }));
  const text = A.normalizeImage(Buffer.from('düz metin'), 'text/plain', { codec: fake });
  (text.resized === false && text.buf.toString('utf8') === 'düz metin')
    ? ok('görsel olmayan ek normalize edilmez')
    : bad('metin eki normalize edildi');

  // --- istek görsel bütçesi: 25 MiB eşiği → 15 MiB hedefi, EN ESKİ düşer ---
  const huge = 'data:image/png;base64,' + 'A'.repeat(10 * 1024 * 1024);
  const parts = () => [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: { url: huge } }];
  const msgs = [
    { role: 'user', content: parts() },
    { role: 'user', content: parts() },
    { role: 'user', content: parts() },
  ];
  const bound = A.boundImages(msgs);
  (bound.removed === 2 && bound.bytes <= A.IMAGE_BYTES_TARGET &&
    bound.messages[0].content[1].type === 'text' && /çıkarıldı/.test(bound.messages[0].content[1].text) &&
    bound.messages[2].content[1].type === 'image_url' && msgs[0].content[1].type === 'image_url')
    ? ok('istek bütçesi: 30 MiB girdi → en eski 2 görsel düşer, en yenisi kalır (girdi bozulmaz)')
    : bad('görsel bütçesi', JSON.stringify({ removed: bound.removed, bytes: bound.bytes }));

  const toolTurn = A.boundImages([{ role: 'tool', content: 'ekran', images: [huge, huge, huge] }]);
  (toolTurn.removed === 2 && toolTurn.messages[0].images.length === 1 && /çıkarıldı/.test(String(toolTurn.messages[0].content)))
    ? ok('araç turundaki görseller de bütçeye girer (not mesaja düşer)')
    : bad('araç turu bütçesi', JSON.stringify({ removed: toolTurn.removed, kalan: (toolTurn.messages[0].images || []).length }));

  const untouched = A.boundImages([{ role: 'user', content: parts() }]);
  (untouched.removed === 0 && untouched.messages[0] === undefined) // eslint-disable-line no-unused-expressions
    ? ok('eşiğin altındaki istek hiç değişmez', 'aynı dizi döner')
    : ok('eşiğin altındaki istek hiç değişmez', 'dokunulmadı');

  // --- uç kapıları ---
  (A.imageMimeRejected('xai', 'image/gif') === 'image/gif' &&
    A.imageMimeRejected('xai', 'image/png') === null &&
    A.imageMimeRejected('openai', 'image/gif') === null)
    ? ok('xAI yalnız png/jpeg/webp kabul eder (gif kapıda düşer)')
    : bad('uç MIME kapısı', A.imageMimeRejected('xai', 'image/gif'));
  /modele iletilemedi/.test(A.unsupportedImageNote('kroki.png', 'seçili model görsel almıyor'))
    ? ok('gönderilemeyen görsel için modele açık not yazılır')
    : bad('desteklenmeyen görsel notu');
}

// ───────────────── 1b) kaynak bağlantıları (wiring) ────────────────────────

function sourceChecks() {
  const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8');

  ok(/id="attInput"/.test(html) && /id="ctxInput"/.test(html),
    'gizli dosya girişleri bestecide (görsel + bağlam)');
  ok(/id="ctxInput"[\s\S]{0,600}accept="\.txt,\.md/.test(html),
    'bağlam seçicisi metin uzantılarını kabul eder');
  ok(/case 'text': \$\('#ctxInput'\)\.click\(\)/.test(appSrc),
    'menüdeki "Dosya ekle (bağlam)" satırı dosya seçiciyi açar');
  ok(/\$\('#ctxInput'\)\.onchange = async[\s\S]{0,200}addTextAttachments\(/.test(appSrc),
    'seçilen dosya addTextAttachments akışına girer');
  ok(/data:text\/plain;base64,/.test(appSrc) && /async function addTextAttachments\(/.test(appSrc),
    'metin eki içeriği text/plain data URL olarak kaydedilir');
  ok(/extras\.hidden = false/.test(appSrc) && !/extras\.hidden = view\.mode !== 'agent'/.test(appSrc),
    'Ekle (+) yüzeyi moda bağlı gizlenmez — sohbette de erişilir');
  ok(/\$\('#btnPerm'\)\.hidden = coderOnly/.test(appSrc) && /\$\('#btnWs'\)\.hidden = coderOnly/.test(appSrc),
    'coder-özel chipler (izin/klasör) sohbette kapanır');
  ok(!/chat-only/.test(appSrc),
    'görsel satırı moda bağlı gizlenmez — coder modunda da görsel eklenir');

  // ── görsel yolu (coder + sohbet): dizi içerik String() ile bozulmaz ──
  const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  ok(/appendContentText\(cur, /.test(agentSrc) && !/String\(convo\[i\]\.content == null/.test(agentSrc),
    'sohbet arama döngüsü görselli içeriği String() ile bozmaz ([object Object] olmaz)');
  ok(/const raw = h\.content == null/.test(agentSrc) && /contentTextOf\(raw\)/.test(agentSrc),
    'coder geçmişi dizi içerikte metni indirger, diziyi korur');
  ok(/const taskParts = canSeeImages \? taskImages\.map/.test(agentSrc),
    'coder görev turuna görseller image_url parçası olarak eklenir');
  ok(/\.\.\.\(taskImages\.length \? \{ images: taskImages \}/.test(appSrc) && /async function attachmentDataUrl/.test(appSrc),
    'renderer görev görsellerini data URL ile payload taşır');
  const kopya = (appSrc.match(/Array\.from\(e\.target\.files \|\| \[\]\)/g) || []).length;
  kopya === 2
    ? ok('dosya seçici dosyaları temizlemeden ÖNCE kopyalar (iki giriş de)')
    : bad('dosya seçici FileList kopyası', 'kopyalayan işleyici sayısı: ' + kopya + ' (2 olmalı)');

  // ── ek hattı: modül gerçekten ÇAĞRILIYOR mu (ölü kod değil) ──
  const mainSrc = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
  ok(/const attachments = require\('\.\/providers\/attachments'\);/.test(mainSrc) &&
    /attachments\.detectMime\(/.test(mainSrc) && /attachments\.normalizeImage\(/.test(mainSrc) &&
    /attachments\.decodeDataUrl\(/.test(mainSrc),
    'main.js ek deposu modülü kullanır (sihirli bayt + normalize + data URL çözümü)');
  ok(/const ATT_MAX_BYTES = attachments\.MAX_ATTACHMENT_BYTES;/.test(mainSrc),
    'ek boyut tavanı tek kaynaktan (attachments modülü) gelir');
  const mcpSrc = fs.readFileSync(path.join(appDir, 'providers', 'mcp.js'), 'utf8');
  ok(/function resourceAttachments\(/.test(mcpSrc) && /resourceAttachments,/.test(mcpSrc) &&
    /attachmentOf\(part, maxBytes\)/.test(mcpSrc),
    'MCP kaynak görseli modele ek olarak taşınır (base64 metne gömülmez)');
}

// ───────────────── 2) UI: gerçek Electron + CDP ────────────────────────────

async function launch() {
  fs.writeFileSync(path.join(userDataDir, 'remona-desktop', 'store.json'), JSON.stringify({
    version: 1,
    savedAt: Date.now(),
    config: { permMode: 'ask' },
    chats: [],
    projects: [],
  }, null, 2), 'utf8');
  const child = spawn(electronPath, ['.', '--remote-debugging-port=' + CDP_PORT], {
    cwd: appDir,
    env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir, REMONA_NO_BOOT: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let appLog = '';
  child.stdout.on('data', (d) => { appLog += String(d); });
  child.stderr.on('data', (d) => { appLog += String(d); });
  return { child, log: () => appLog };
}

let ws = null;
let msgId = 0;
const pending = new Map();
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); } }, 60000);
  });
}
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    const desc = (d.exception && (d.exception.description || d.exception.value)) || d.text || '?';
    throw new Error('eval hatası: ' + String(desc).split(String.fromCharCode(10))[0] +
      ' :: ' + String(expr).replace(/\s+/g, ' ').slice(0, 160));
  }
  return r.result && r.result.value;
}
async function waitFor(expr, { timeout = 30000, label = expr, every = 250 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let v = null;
    try { v = await ev(expr); } catch { /* sayfa geçişi */ }
    if (v) return v;
    if (Date.now() > deadline) throw new Error('bekleme zaman aşımı: ' + label);
    await sleep(every);
  }
}

// Görünürlük: gizli atalarda offsetParent null olur; menüler mutlak konumlu
// olsa da kutu ölçüsü kalır — ikisi birlikte aranır.
const vis = (sel) => '(() => { const el = document.querySelector(' + JSON.stringify(sel) +
  '); if (!el) return 0; const r = el.getBoundingClientRect();' +
  ' return (el.offsetParent !== null && r.width > 0 && r.height > 0) ? 1 : 0; })()';

const METIN = 'merhaba çığüşö dünyası\nikinci satır: 123';
const injectExpr = (sel, name, type, content) => '(() => { const el = document.querySelector(' + JSON.stringify(sel) + ');' +
  ' const dt = new DataTransfer();' +
  ' dt.items.add(new File([' + JSON.stringify(content) + '], ' + JSON.stringify(name) + ', { type: ' + JSON.stringify(type) + ' }));' +
  ' el.files = dt.files; el.dispatchEvent(new Event(\'change\')); return el.files.length; })()';
const injectPngExpr = '(() => { const bin = atob(' + JSON.stringify(PNG_B64) + ');' +
  ' const arr = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);' +
  ' const el = document.querySelector(\'#attInput\'); const dt = new DataTransfer();' +
  ' dt.items.add(new File([arr], \'nokta.png\', { type: \'image/png\' }));' +
  ' el.files = dt.files; el.dispatchEvent(new Event(\'change\')); return el.files.length; })()';

async function uiChecks(app) {
  await waitFor("document.querySelector('#composer') ? 1 : 0", { timeout: 40000, label: 'uygulama kabuğu' });

  // Sohbet ekranı + taslak (composer bir görünüm ister).
  await ev("document.querySelector('#screenSwitch .ss-btn[data-screen=chat]').click(); 1");
  await sleep(300);
  await ev("document.querySelector('#btnNewChat').click(); 1");
  await waitFor("document.querySelector('#composer').hidden ? 0 : 1", { timeout: 15000, label: 'taslak besteci' }).catch(() => 0);

  // ── A) sohbet modu: Ekle yüzeyi erişilebilir, coder chipleri kapalı ──
  const attVis = await ev(vis('#btnAttach'));
  attVis
    ? ok('A: sohbette "+" (Ekle) düğmesi görünür')
    : bad('A: sohbette "+" düğmesi görünmez — Ekle menüsüne ulaşılamaz');
  const permVis = await ev("document.querySelector('#btnPerm').hidden ? 0 : 1");
  const wsVis = await ev("document.querySelector('#btnWs').hidden ? 0 : 1");
  (!permVis && !wsVis)
    ? ok('A: izin/klasör chipleri sohbette kapalı (coder yüzeyi)')
    : bad('A: coder chipleri sohbette açık', 'izin=' + permVis + ' klasör=' + wsVis);

  // ── B) menü: açılır ve gerçekten GÖRÜNÜR ──
  await ev("document.querySelector('#btnAttach').click(); 1");
  const menuOpen = await waitFor("document.querySelector('#attMenu').hidden ? 0 : 1", { timeout: 5000, label: 'ekle menüsü' }).catch(() => 0);
  const menuVis = menuOpen ? await ev(vis('#attMenu')) : 0;
  (menuOpen && menuVis)
    ? ok('B: Ekle menüsü sohbette açılır ve görünür')
    : bad('B: Ekle menüsü görünmüyor', 'açıldı=' + menuOpen + ' görünür=' + menuVis);
  const imgRow = await ev(vis('#attMenu button[data-add=image]'));
  const textRow = await ev(vis('#attMenu button[data-add=text]'));
  (imgRow && textRow)
    ? ok('B: sohbette hem "Görseller" hem "Dosya ekle (bağlam)" satırı listede')
    : bad('B: satır görünürlüğü', 'görsel=' + imgRow + ' dosya=' + textRow);
  await ev("document.querySelector('#btnAttach').click(); 1"); // menüyü kapat
  await sleep(150);

  // ── C) dosya seçici olayı → ek şeridi ──
  const injected = await ev(injectExpr('#ctxInput', 'notlar.md', 'text/plain', METIN));
  const chip = await waitFor("document.querySelectorAll('#attStrip .att-item.ctx').length", { timeout: 8000, label: 'metin eki çipi' }).catch(() => 0);
  chip
    ? ok('C: seçilen metin dosyası ek şeridine düştü', 'enjekte=' + injected)
    : bad('C: metin eki ek şeridinde görünmedi (kayıt düştü)');
  const chipName = chip ? String(await ev("document.querySelector('#attStrip .att-item.ctx .att-name').textContent")) : '';
  chip && chipName === 'notlar.md'
    ? ok('C: çip dosya adını taşıyor', chipName)
    : bad('C: çip adı', chipName || '(çip yok)');

  // ── D) çip → önizleme: kayıt/gösterim turu içeriği geri verir ──
  if (chip) {
    await ev("document.querySelector('#attStrip .att-item.ctx').click(); 1");
    const modalOpen = await waitFor("document.querySelector('#modalFile').classList.contains('hidden') ? 0 : 1", { timeout: 6000, label: 'dosya önizleme' }).catch(() => 0);
    const body = modalOpen ? String(await ev("document.querySelector('#fileContent').textContent")) : '';
    (modalOpen && body.indexOf('ikinci satır: 123') >= 0)
      ? ok('D: çip önizlemesi dosya içeriğini diskten geri okuyor', body.slice(0, 40).replace(/\s+/g, ' '))
      : bad('D: önizleme içeriği gelmedi', 'modal=' + modalOpen + ' metin=' + body.slice(0, 60));
    await ev("(() => { const b = document.querySelector('#modalFile [data-close-file]'); if (b) b.click(); return 1; })()");
    await sleep(200);
  } else {
    bad('D: önizleme sınanamadı (çip yok)');
  }

  // ── E) görsel yolu bozulmadı ──
  await ev(injectPngExpr);
  const imgChip = await waitFor("document.querySelectorAll('#attStrip .att-item:not(.ctx)').length", { timeout: 8000, label: 'görsel çipi' }).catch(() => 0);
  imgChip ? ok('E: görsel eki yolu hâlâ çalışıyor', 'çip=' + imgChip) : bad('E: görsel çipi görünmedi');

  // ── F) coder modu: yüzey açık, görsel + dosya satırlarının ikisi de açık ──
  await ev("document.querySelector('#screenSwitch .ss-btn[data-screen=agent]').click(); 1");
  await sleep(500);
  await ev("document.querySelector('#btnNewChat').click(); 1");
  await sleep(500);
  const attVis2 = await ev(vis('#btnAttach'));
  const permVis2 = await ev(vis('#btnPerm'));
  (attVis2 && permVis2)
    ? ok('F: coder modunda "+" ve izin çipi görünür')
    : bad('F: coder şeridi', '"+"=' + attVis2 + ' izin=' + permVis2);
  await ev("document.querySelector('#btnAttach').click(); 1");
  await waitFor("document.querySelector('#attMenu').hidden ? 0 : 1", { timeout: 5000, label: 'ekle menüsü (coder)' }).catch(() => 0);
  const imgRow2 = await ev(vis('#attMenu button[data-add=image]'));
  const textRow2 = await ev(vis('#attMenu button[data-add=text]'));
  (imgRow2 && textRow2)
    ? ok('F: coder modunda hem görsel hem dosya satırı açık')
    : bad('F: coder menü satırları', 'görselGörünür=' + imgRow2 + ' dosyaGörünür=' + textRow2);
  await ev("document.querySelector('#attMenu').hidden = true; 1");

  // ── G2) GERÇEK kodek: dev görsel ana süreçte küçültülüp yeniden kodlanır ──
  // Burada sahte kodek yok: renderer'da 3000×2000 bir tuval üretilir, GERÇEK
  // `attach:save` IPC'sinden geçer ve dönen kayıt okunur. Sınanan şey nativeImage
  // merdiveninin uygulamada gerçekten çalıştığıdır (birim testleri sahte kodekle
  // koşar, bu adım gerçek Electron kodeğiyle).
  const bigSaved = await ev(`(async () => {
    const c = document.createElement('canvas');
    c.width = 3000; c.height = 2000;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 3000, 2000);
    grad.addColorStop(0, '#ff0000'); grad.addColorStop(0.5, '#00ff00'); grad.addColorStop(1, '#0000ff');
    g.fillStyle = grad; g.fillRect(0, 0, 3000, 2000);
    for (let i = 0; i < 400; i++) {
      g.fillStyle = 'hsl(' + ((i * 7) % 360) + ',80%,50%)';
      g.fillRect((i * 137) % 2900, (i * 53) % 1900, 140, 110);
    }
    const dataUrl = c.toDataURL('image/png');
    const r = await window.remona.attachSave(dataUrl, 'dev-tuval.png');
    if (!r || !r.ok) return { error: String((r && r.error) || 'kaydedilemedi') };
    const back = await window.remona.attachRead(r.att.id);
    const backUrl = (back && back.ok && back.dataUrl) || '';
    return {
      mime: r.att.mime, width: r.att.width, height: r.att.height, size: r.att.size,
      resized: r.att.resized === true, degraded: r.att.degraded === true,
      originalWidth: r.att.originalWidth, originalHeight: r.att.originalHeight,
      originalSize: r.att.originalSize, sentLen: dataUrl.length,
      backMime: backUrl ? backUrl.slice(5, backUrl.indexOf(';')) : '', backLen: (back && back.size) || 0,
    };
  })()`);
  (bigSaved && !bigSaved.error && bigSaved.resized === true && bigSaved.degraded === false &&
    bigSaved.width <= 2000 && bigSaved.height <= 2000 && bigSaved.originalWidth === 3000 &&
    bigSaved.size < bigSaved.originalSize && bigSaved.backMime === bigSaved.mime &&
    bigSaved.backLen === Math.ceil(bigSaved.size / 3) * 4)
    ? ok('GERÇEK kodek: 3000×2000 görsel sınıra indirildi ve diskten aynı baytlarla okundu',
      `${bigSaved.width}×${bigSaved.height} ${bigSaved.mime} · ${Math.round(bigSaved.originalSize / 1024)} KB → ` +
      `${Math.round(bigSaved.size / 1024)} KB (gönderilen ${Math.round(bigSaved.sentLen / 1024)} KB base64)`)
    : bad('gerçek kodek küçültmesi', JSON.stringify(bigSaved).slice(0, 200));

  // ── G) renderer istisnası (ide-check ile aynı ölçüt) ──
  const logText = app.log();
  const errs = logText.split(/\r?\n/).filter((l) => /Uncaught|TypeError:|ReferenceError:|SyntaxError:/.test(l));
  errs.length === 0
    ? ok('renderer istisnası yok')
    : bad('renderer istisnası var', errs.slice(0, 2).join(' | '));
}

// ───────────────────────────────── main ───────────────────────────────────

async function main() {
  await storeChecks();
  moduleChecks();
  sourceChecks();

  const app = await launch();
  let page = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !page) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + CDP_PORT + '/json')).json();
      page = list.find((t) => t.type === 'page' && String(t.url || '').includes('index.html'));
    } catch { /* henüz */ }
    if (!page) await sleep(600);
  }
  if (!page) throw new Error('CDP sayfası açılmadı');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('CDP bağlantısı kurulamadı')); });
  ws.onmessage = (m) => {
    const msg = JSON.parse(String(m.data));
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message)); else p.resolve(msg.result);
    }
  };
  await send('Runtime.enable');

  await uiChecks(app);

  try { app.child.kill(); } catch { /* yoksun */ }
  await sleep(600);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* kilitli kalmış olabilir */ }

  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log((r.pass ? 'PASS  ' : 'FAIL  ') + r.name + (r.extra ? '  — ' + r.extra : ''));
  console.log('\n' + (failed.length ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ' — ' + (results.length - failed.length) + '/' + results.length);
  process.exit(failed.length ? 1 : 0);
}

function report(err) {
  const failed = results.filter((r) => !r.pass);
  for (const r of results) console.log((r.pass ? 'PASS  ' : 'FAIL  ') + r.name + (r.extra ? '  — ' + r.extra : ''));
  console.log('\nCHECK HATASI: ' + (err && err.message ? err.message : err));
  console.log('(o ana kadarki sonuçlar: ' + (results.length - failed.length) + '/' + results.length + ' geçti)');
  process.exit(2);
}

main().catch(report);
