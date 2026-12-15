// reMona — gömülü tarayıcının GÖZLEM katmanı (main process).
//
// Neden: panel yalnız "sayfanın kendisini" bilir (DOM, konsol, ekran görüntüsü).
// Ajanın ve kullanıcının en sık sorduğu sorular ise sayfanın DIŞINDA kalır:
// "istek gitti mi, kaç döndü?", "çerez yazıldı mı?", "indirme nereye düştü?".
// Üçü de renderer'da görünmez: ağ istekleri oturum (session) katmanında akar,
// indirmeyi Electron main yakalar, çerez deposu yine main'dedir.
//
// KAPSAM SÖZLEŞMESİ: gözlem de sohbet başına yaşar — anahtar partition adıdır
// (`persist:remona-chat-<sohbet>`). Bir sohbetin istekleri/indirmeleri/çerezleri
// başka sohbetin listesinde GÖRÜNMEZ. Slot'lar partition ile anahtarlanır;
// hiçbir fonksiyon başka slot'un dizisine dokunmaz.
//
// Bu modül Electron'a BAĞIMLI DEĞİLDİR: eline verilen `session` benzeri nesneyi
// kullanır (webRequest · on('will-download') · cookies.get · clearStorageData).
// Bu yüzden kapı betiği (tools/browser-obs-check.mjs) sahte bir session ile
// ağ/indirme/çerez mantığını Electron açmadan sınar.
//
// İKİ SESSİZ TUZAK (ikisi de burada kapatılır):
//   1. `webRequest.onCompleted` oturum başına TEK dinleyici kabul eder; aynı
//      slot'u ikinci kez kurmak ilk kaydı sessizce silerdi → `netOn` bayrağı.
//   2. `will-download` de aynı şekilde tek dinleyicidir → `dlOn` bayrağı.
'use strict';

const fs = require('fs');
const path = require('path');
// B08 — metavarıdaki adres/öğe adı sır deseni taşıyabilir (ör. ?token=…):
// gözlem katmanı da aynı tek maskeleme kuralından geçirir.
const redact = require('../providers/redact');

const MAX_REQ = 400;   // partition başına tutulan istek satırı
const MAX_DL = 100;    // partition başına tutulan indirme kaydı
const URL_CHARS = 500; // kayıtta tutulan en uzun adres
const ERR_CHARS = 80;  // kayıtta tutulan en uzun hata metni

let reqSeq = 0;
let dlSeq = 0;

const slots = new Map(); // partition -> slot

// D14 — seçim METAVERİSİ. Gözlem katmanı ham seçim nesnesini saklamaz:
// görüntü data URL'i, alan DEĞERİ ve serbest metin burada tutulmaz. Yalnız
// görevin yeniden kurulması için gereken kimlik alanları geçer; sır taşıyan
// hiçbir dize kopyalanmaz (provider/element-task.js son kapıdır).
const SEL_TEXT_MAX = 300;
const SEL_STEPS_MAX = 100;

function clipText(v, n) {
  const s = redact.redactText(String(v == null ? '' : v).trim());
  return s.length > n ? s.slice(0, n) : s;
}

function metadataOnly(selection) {
  const sel = selection && typeof selection === 'object' && !Array.isArray(selection) ? selection : null;
  if (!sel) return null;
  const vp = sel.viewport && typeof sel.viewport === 'object' ? sel.viewport : null;
  const out = {
    selector: clipText(sel.selector, SEL_TEXT_MAX),
    role: clipText(sel.role, 60),
    accessibleName: clipText(sel.accessibleName, 200),
    tag: clipText(sel.tag, 40),
    viewport: vp ? { width: Number(vp.width) || 0, height: Number(vp.height) || 0 } : null,
    url: clipText(sel.url, 2000),
    sensitive: Array.isArray(sel.sensitive)
      ? sel.sensitive.map((r) => clipText(r, 60)).filter(Boolean).slice(0, 8) : [],
    steps: [],
  };
  // Adımlar: yalnız action + target. `value` BİLEREK dışarıda — alana yazılan
  // metin sır olabilir; değer görev kaydında maskelenir, gözlemde yaşamaz.
  if (Array.isArray(sel.steps)) {
    for (const s of sel.steps.slice(0, SEL_STEPS_MAX)) {
      if (!s || typeof s !== 'object') continue;
      const action = clipText(s.action, 40);
      const target = clipText(s.target, SEL_TEXT_MAX);
      if (action && target) out.steps.push({ action, target });
    }
  }
  if (sel.twoWidths && typeof sel.twoWidths === 'object') {
    const widths = Array.isArray(sel.twoWidths.widths)
      ? sel.twoWidths.widths.map((w) => Number(w)).filter((w) => Number.isInteger(w) && w > 0).slice(0, 4)
      : [];
    out.twoWidths = {
      widths,
      sourceHash: clipText(sel.twoWidths.sourceHash, 200),
      evidenceId: clipText(sel.twoWidths.evidenceId, 120),
    };
  }
  if (sel.screenshotRef) out.screenshotRef = clipText(sel.screenshotRef, SEL_TEXT_MAX);
  if (sel.masked === true) out.masked = true;
  return out;
}

function slotOf(name) {
  const key = String(name || '');
  let s = slots.get(key);
  if (!s) {
    s = {
      partition: key,
      requests: [],
      downloads: [],
      droppedRequests: 0,
      netOn: false,
      dlOn: false,
      selection: null,
    };
    slots.set(key, s);
  }
  return s;
}

function clip(v, n) {
  const s = String(v == null ? '' : v);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// safeName — indirme dosya adı: yol ayırıcıları ve denetim karakterleri
// temizlenir. Sayfanın önerdiği ad diske yazılan ad olur; sayfa DİZİN SEÇEMEZ
// (önce basename, sonra denetim karakterleri `_`). Boş/anlamsız ad güvenli
// varsayılana düşer.
function safeName(name) {
  const base = String(name || '').split(/[\\/]/).pop() || 'indirilen';
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  return clean && clean !== '.' && clean !== '..' ? clip(clean, 120) : 'indirilen';
}

// freeName — aynı ada sahip dosya varsa "ad (2).uzantı" üretir: sessiz üzerine
// yazma YOK (kullanıcının eski indirmesi kaybolmasın). 500 denemede boş yer
// bulunamazsa son adayı döndürür (çağıran yine de yazar, sonsuz döngü olmaz).
function freeName(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let target = path.join(dir, name);
  for (let i = 2; fs.existsSync(target) && i < 500; i += 1) {
    target = path.join(dir, `${stem} (${i})${ext}`);
  }
  return target;
}

function pushRequest(s, rec) {
  s.requests.push(rec);
  if (s.requests.length > MAX_REQ) {
    s.droppedRequests += s.requests.length - MAX_REQ;
    s.requests.splice(0, s.requests.length - MAX_REQ);
  }
}

// attachNetwork — oturumun ağ isteklerini izlemeye başlar (idempotent).
// `netOn` bayrağı şarttır: ikinci `onCompleted` çağrısı birincisini EZER.
function attachNetwork(sess, name) {
  const s = slotOf(name);
  if (s.netOn) return s;
  s.netOn = true;
  try {
    sess.webRequest.onCompleted({ urls: ['*://*/*'] }, (d) => {
      const status = Number(d.statusCode) || 0;
      pushRequest(s, {
        id: ++reqSeq,
        ts: Date.now(),
        method: String(d.method || 'GET'),
        url: clip(d.url, URL_CHARS),
        type: String(d.resourceType || 'other'),
        status,
        fromCache: !!d.fromCache,
        // 3xx de başarı sayılır: istek gitti ve yanıt geldi (yönlendirme).
        ok: status > 0 && status < 400,
      });
    });
    sess.webRequest.onErrorOccurred({ urls: ['*://*/*'] }, (d) => {
      pushRequest(s, {
        id: ++reqSeq,
        ts: Date.now(),
        method: String(d.method || 'GET'),
        url: clip(d.url, URL_CHARS),
        type: String(d.resourceType || 'other'),
        status: 0,
        error: clip(d.error, ERR_CHARS),
        ok: false,
      });
    });
  } catch {
    s.netOn = false; // kurulamadıysa sonraki ensure yeniden dener
  }
  return s;
}

// attachDownloads — indirmeleri uygulamanın indirme klasörüne yönlendirir
// (idempotent). `notify(kind, payload)` her durum değişiminde çağrılır: panel
// yalnız kendi partition'ının kaydını işler (kapsam sızıntısı olmaz).
function attachDownloads(sess, name, dir, notify) {
  const s = slotOf(name);
  if (s.dlOn) return s;
  s.dlOn = true;
  const ping = (kind, payload) => {
    if (typeof notify !== 'function') return;
    try { notify(kind, payload); } catch { /* panel hatası indirmeyi bozmaz */ }
  };
  try {
    sess.on('will-download', (_event, item) => {
      let target = '';
      try { target = freeName(dir, safeName(item.getFilename())); } catch { target = ''; }
      if (target) { try { item.setSavePath(target); } catch { target = ''; } }
      const rec = {
        id: ++dlSeq,
        ts: Date.now(),
        name: target ? path.basename(target) : safeName(item.getFilename()),
        path: target,
        url: clip(item.getURL(), URL_CHARS),
        mime: String(item.getMimeType() || ''),
        total: Number(item.getTotalBytes()) || 0,
        received: 0,
        state: 'progressing',
      };
      s.downloads.push(rec);
      if (s.downloads.length > MAX_DL) s.downloads.splice(0, s.downloads.length - MAX_DL);
      ping('start', { partition: name, download: rec });
      item.on('updated', (_e, state) => {
        rec.received = Number(item.getReceivedBytes()) || 0;
        rec.total = Number(item.getTotalBytes()) || rec.total;
        rec.state = String(state || rec.state);
      });
      item.once('done', (_e, state) => {
        rec.received = Number(item.getReceivedBytes()) || rec.received;
        rec.state = String(state || 'done');
        rec.done = true;
        rec.endedAt = Date.now();
        ping('done', { partition: name, download: rec });
      });
    });
  } catch {
    s.dlOn = false;
  }
  return s;
}

// ensure — partition için gözlemi kurar (ağ + indirme). Aynı ad tekrar
// çağrılırsa yalnız EKSİK kanal kurulur; birikmiş kayıtlar silinmez.
function ensure(sess, name, opts = {}) {
  if (!sess) return slotOf(name);
  const dir = opts.downloadsDir;
  attachNetwork(sess, name);
  if (dir) {
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* klasör açılamazsa indirme yolu boş kalır */ }
    attachDownloads(sess, name, dir, opts.notify);
  }
  return slotOf(name);
}

// network — son istekler (varsayılan 60). `total`/`failed` TÜM tamponu sayar,
// `dropped` tavan yüzünden düşen eski kayıtları söyler (sessiz kayıp yok).
function network(name, opts = {}) {
  const s = slotOf(name);
  const limit = Math.max(1, Math.min(MAX_REQ, Number(opts.limit) || 60));
  let rows = s.requests;
  if (opts.failedOnly) rows = rows.filter((r) => !r.ok);
  if (opts.type) rows = rows.filter((r) => r.type === String(opts.type));
  if (opts.contains) {
    const needle = String(opts.contains).toLowerCase();
    rows = rows.filter((r) => r.url.toLowerCase().includes(needle));
  }
  return {
    partition: s.partition,
    total: s.requests.length,
    dropped: s.droppedRequests,
    failed: s.requests.filter((r) => !r.ok).length,
    requests: rows.slice(-limit),
  };
}

function downloads(name, opts = {}) {
  const s = slotOf(name);
  const limit = Math.max(1, Math.min(MAX_DL, Number(opts.limit) || 50));
  return { partition: s.partition, total: s.downloads.length, downloads: s.downloads.slice(-limit) };
}

// cookies — ÇEREZ DEĞERİ DIŞARI VERİLMEZ. Değer oturum jetonudur; panel onu
// ekrana basmaz, ajan modele taşımaz. Dışarı çıkan: ad, alan adı, yol, bayraklar
// ve yalnızca değerin UZUNLUĞU (teşhis için yeter, sır taşımaz).
async function cookies(sess, name, opts = {}) {
  const s = slotOf(name);
  if (!sess || !sess.cookies || typeof sess.cookies.get !== 'function') {
    return { partition: s.partition, ok: false, error: 'çerez deposuna erişilemedi' };
  }
  const filter = {};
  if (opts.domain) filter.domain = String(opts.domain);
  const list = await sess.cookies.get(filter);
  const rows = (Array.isArray(list) ? list : []).map((c) => ({
    name: String(c.name || ''),
    domain: String(c.domain || ''),
    path: String(c.path || '/'),
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    session: !!c.session,
    expires: Number(c.expirationDate) || 0,
    valueLength: String(c.value || '').length,
  }));
  return { partition: s.partition, ok: true, total: rows.length, cookies: rows };
}

// clearStorage — seçmeli temizlik. Oturumun KENDİ partition'ında çalışır: bir
// sohbetin verisini silmek başka sohbetin profilini etkilemez.
const STORAGE_MAP = {
  cookies: ['cookies'],
  cache: ['cache'],
  storage: ['localstorage', 'indexdb', 'websql'],
  all: ['cookies', 'localstorage', 'indexdb', 'websql', 'cache'],
};

async function clearStorage(sess, name, what) {
  const s = slotOf(name);
  const storages = STORAGE_MAP[String(what || 'all').toLowerCase()] || STORAGE_MAP.all;
  if (!sess || typeof sess.clearStorageData !== 'function') {
    return { partition: s.partition, ok: false, error: 'oturum deposu temizlenemedi' };
  }
  await sess.clearStorageData({ storages });
  return { partition: s.partition, ok: true, cleared: storages };
}

// recordSelection — renderer'ın "öğe seç" sonucunu YALNIZ metavarıyla saklar.
// Sır taşıyan alanlar (dataUrl, value, text) buraya hiç girmez; ikinci savunma
// `metadataOnly` beyaz listesidir.
function recordSelection(name, selection) {
  const s = slotOf(name);
  s.selection = metadataOnly(selection);
  return { partition: s.partition, ok: true, selection: s.selection };
}

// selection — son seçim metavarısı (yoksa null). Ham görüntü/değer dönmez.
function selection(name) {
  const s = slotOf(name);
  return s.selection ? JSON.parse(JSON.stringify(s.selection)) : null;
}

// reset — liste sıfırlama (kullanıcı "Temizle" dediğinde). Kayıt tutan kanallar
// SÖKÜLMEZ (webRequest dinleyicisi yeniden bağlanamaz): yalnız tampon boşalır,
// sonraki istek yine kaydedilir.
function reset(name, what) {
  const s = slotOf(name);
  const w = String(what || 'all');
  if (w === 'all' || w === 'network') { s.requests.length = 0; s.droppedRequests = 0; }
  if (w === 'all' || w === 'downloads') s.downloads.length = 0;
  if (w === 'all' || w === 'selection') s.selection = null;
  return { partition: s.partition, ok: true, cleared: what || 'all' };
}

// dropSlot — sohbet silinince kayıtları unut (canlı dinleyiciler oturumla
// birlikte gider; slot yalnız tampondu).
function dropSlot(name) {
  slots.delete(String(name || ''));
}

// _resetAll — kapı/test için modül durumunu sıfırlar.
function _resetAll() {
  slots.clear();
}

module.exports = {
  MAX_REQ,
  MAX_DL,
  ensure,
  network,
  downloads,
  cookies,
  clearStorage,
  reset,
  dropSlot,
  recordSelection,
  selection,
  metadataOnly,
  safeName,
  freeName,
  _resetAll,
};
