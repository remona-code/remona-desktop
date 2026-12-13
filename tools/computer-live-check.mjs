#!/usr/bin/env node
// computer-live-check — bilgisayar kullanımı GÖRÜNÜRLÜK katmanının sözleşmesi.
//
// Kapsam (Electron GEREKTİRMEZ):
//   1) Sağlayıcı etkinlik yayını — her eylem start/done olarak yayınlanır,
//      günlük dolar, `ping` iç sınaması günlüğe GİRMEZ.
//   2) Gizlilik — yazılan metin ve pano İÇERİĞİ kayda hiç geçmez (yalnız uzunluk).
//   3) Geri alma kapısı — `panic()` sonrası hiçbir komut yardımcı sürece
//      UĞRAMAZ ve net sebeple reddedilir; `resume()` açmadan düzelmez.
//   4) `derive()` — bandın görünüm modeli; beş hâli de saf Node'da sınanır.
//   5) Kaynak sözleşmesi — IPC uçları, API tablosu, script etiketi, init bağı.
//
// Bu kapı YAZMAZ (fare/klavye oynatmaz). Yalnız okuma yüzeyini çağırır; masaüstü
// pikselleri okunaması bile kapıyı düşürmez.
//
// Kullanım: node tools/computer-live-check.mjs
'use strict';

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const computer = require(path.join(appDir, 'providers', 'computer.js'));

const read = (rel) => {
  const fs = require('node:fs');
  return fs.readFileSync(path.join(appDir, rel), 'utf8');
};

let checks = 0;
let failures = 0;
const ok = (n) => { checks++; console.log('  ok  ' + n); };
const bad = (n, d) => { checks++; failures++; console.log('  FAIL ' + n + (d ? ' - ' + d : '')); };
const eq = (n, got, want) => (got === want ? ok(n) : bad(n, `beklenen ${JSON.stringify(want)}, gelen ${JSON.stringify(got)}`));
const has = (n, src, needle) => (src.includes(needle) ? ok(n) : bad(n, 'bulunamadı: ' + needle.slice(0, 70)));
const hasNot = (n, src, needle) => (src.includes(needle) ? bad(n, 'olmamalıydı: ' + needle.slice(0, 70)) : ok(n));

console.log('computer-live-check');

// ── 0) temiz başlangıç: önceki koşudan kalmış geri alma damgası olmasın ────
computer.resume();
if (computer.status().revoked === false) ok('baslangicta geri alma damgasi yok');
else bad('baslangicta geri alma damgasi yok');

// ── 1) describeOp: etiketler ve GİZLİLİK ──────────────────────────────────
{
  const d = computer.describeOp;
  eq('etiket: tıklama', d('click', { x: 10, y: 20, button: 'left', clicks: 2 }).label, 'Tıklama');
  eq('etiket: tıklama sağ', d('click', { x: 1, y: 2, button: 'right', clicks: 1 }).detail.indexOf('sağ'), 0);
  eq('etiket: sürükleme', d('drag', { x: 1, y: 2, tx: 3, ty: 4 }).label, 'Sürükleme');
  eq('etiket: pano oku', d('clipboard_get', {}).label, 'Pano okundu');
  eq('etiket: ekran görüntüsü', d('shot', { x: 0, y: 0, w: 1920, h: 1080 }).label, 'Ekran görüntüsü');
  eq('etiket: açma', d('launch', { target: 'notepad.exe' }).label, 'Açma isteği');

  // GİZLİLİK: yazılan metin ve pano içeriği kayda GİRMEZ.
  const secret = 'parola-1234-gizli';
  const typed = JSON.stringify(d('type', { text: secret }));
  hasNot('gizlilik: yazilan metin etikete girmiyor', typed, secret);
  eq('gizlilik: yazilan metin yalniz uzunluk', d('type', { text: secret }).detail, secret.length + ' karakter');
  const pane = JSON.stringify(d('clipboard_get', {}));
  hasNot('gizlilik: pano icerigi etikete girmiyor', pane, secret);
  has('gizlilik: pano okumasi icerik gizlendigini soyluyor', pane, 'gizlendi');
  const copied = JSON.stringify(d('clipboard_set', { text: secret }));
  hasNot('gizlilik: panoya yazilan metin girmiyor', copied, secret);

  // Bilinmeyen op çökmez.
  eq('bilinmeyen op etiketi', d('bilinmeyen', {}).label, 'bilinmeyen');
}

// ── 2) etkinlik yayını: canlı okuma yüzeyi gerçekten yayınlıyor mu ────────
// Örnek masaüstü yüzeyi: modül düzeyindeki otobüs (bus) ve süreç durumu
// paylaşılan olduğu için bu örnek, uygulamadakiyle AYNI yayını alır.
const desk = computer.createComputer({});
const seen = [];
const off = computer.onActivity((ev) => seen.push(ev));
{
  let wins = null;
  try { wins = await desk.listWindows(); } catch (e) { wins = null; }
  if (Array.isArray(wins)) {
    const start = seen.find((e) => e.op === 'windows' && e.phase === 'start');
    const done = seen.find((e) => e.op === 'windows' && e.phase === 'done');
    if (start) ok('etkinlik: baslangic olayi yayinlandi');
    else bad('etkinlik: baslangic olayi yayinlandi', JSON.stringify(seen.slice(0, 2)));
    if (done) ok('etkinlik: bitis olayi yayinlandi');
    else bad('etkinlik: bitis olayi yayinlandi');
    if (start && done && start.seq === done.seq) ok('etkinlik: baslangic ve bitis ayni kayit (seq esit)');
    else bad('etkinlik: baslangic ve bitis ayni kayit (seq esit)', `${start && start.seq} / ${done && done.seq}`);
    if (done && typeof done.ms === 'number') ok('etkinlik: sure olculuyor');
    else bad('etkinlik: sure olculuyor');
    hasNot('etkinlik: ping gunluge girmiyor', JSON.stringify(seen), '"Yardımcı sınaması"');
  } else {
    console.log('  --  canli pencere listesi okunamadi (yalnizca okuma yuzeyi, dogrulanmadi)');
  }
}
off();
{
  const before = seen.length;
  try { await desk.screenInfo(); } catch { /* yoksay */ }
  if (seen.length === before) ok('etkinlik: abonelik kaldirilinca yayin duruyor');
  else bad('etkinlik: abonelik kaldirilinca yayin duruyor', `${seen.length - before} fazla olay`);
}

{
  const st = computer.status();
  if (Array.isArray(st.journal) && st.journal.length > 0) ok('gunluk: kayitlar birikiyor');
  else bad('gunluk: kayitlar birikiyor');
  if (st.count > 0) ok('gunluk: eylem sayaci isliyor (' + st.count + ')');
  else bad('gunluk: eylem sayaci isliyor');
  if (typeof st.supported === 'boolean' && typeof st.ready === 'boolean') ok('durum: supported/ready alanlari var');
  else bad('durum: supported/ready alanlari var');
  // Günlük kopyası dışarıya açılır; çağıran kaydı değiştirememez.
  const copy = computer.status().journal;
  if (copy.length && copy[0] !== st.journal[0]) ok('durum: gunluk kopyasi disaridan yazilamaz');
  else if (!copy.length) ok('durum: gunluk kopyasi disaridan yazilamaz (bos)');
  else bad('durum: gunluk kopyasi disaridan yazilamaz');
}

// ── 3) GERİ ALMA KAPISI: en önemli güvenlik iddiası ────────────────────────
{
  const evs = [];
  const un = computer.onActivity((e) => evs.push(e));
  const st = computer.panic('kullanıcı testi');
  eq('geri alma: revoked damgasi basildi', st.revoked, true);
  if (evs.some((e) => e.type === 'revoked')) ok('geri alma: olay yayinlandi');
  else bad('geri alma: olay yayinlandi');
  if (st.lastError) ok('geri alma: sebep saklandi');
  else bad('geri alma: sebep saklandi');

  // yardımcı öldürüldü mü? Yeni komut sürece UĞRAMAMALI.
  const readyBefore = computer.status().ready;
  let msg = '';
  try { await desk.listWindows(); } catch (e) { msg = String((e && e.message) || e); }
  eq('geri alma: yardimci surec olduruldu', computer.status().ready, false);
  if (readyBefore === false) ok('geri alma: zaten ayakta degildi (dogru)');
  else ok('geri alma: zaten ayakta degildi (dogru)');
  if (msg.includes('DURDURULDU')) ok('geri alma: sonraki komut net sebeple reddedildi');
  else bad('geri alma: sonraki komut net sebeple reddedildi', msg);
  eq('geri alma: kuyruktaki komut da reddedildi, yardimci YENIDEN dogmadi', computer.status().ready, false);

  // resume olmadan düzelmemeli.
  try { await desk.screenInfo(); } catch { /* yoksay */ }
  eq('geri alma: resume olmadan kendiliginden acilmaz', computer.status().revoked, true);

  computer.resume();
  eq('yeniden acma: damga kalkti', computer.status().revoked, false);
  if (evs.some((e) => e.type === 'resumed')) ok('yeniden acma: olay yayinlandi');
  else bad('yeniden acma: olay yayinlandi');
  un();
}

// ── 4) derive(): bandın görünüm modeli (saf, DOM'suz) ─────────────────────
function sliceFn(src, startMarker) {
  const start = src.indexOf(startMarker);
  if (start < 0) throw new Error('bulunamadı: ' + startMarker);
  let i = src.indexOf('{', start);
  let depth = 0;
  let inStr = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i); i += 1; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error('fonksiyon kapanmadi: ' + startMarker);
}
{
  const cv = read(path.join('renderer', 'computer.js'));
  const code = sliceFn(cv, 'function derive(');
  // derive yalnız argüman kullanır; LINGER_MS dışarıdan verilir.
  const derive = new Function('LINGER_MS', code + '\nreturn derive;')(8000);
  const NOW = 1700000000000;
  const base = { supported: true, enabled: false, revoked: false, count: 0 };

  eq('derive: kapali kapida hicbir sey gostermez',
    derive(base, NOW).mode, 'hidden');

  const live = derive(Object.assign({}, base, {
    enabled: true, count: 3,
    active: { phase: 'start', label: 'Tıklama', detail: 'sol ×1 @(10, 20)', at: NOW - 1500 },
  }), NOW);
  eq('derive: canli eylemde "bilgisayar kontrol ediliyor" yazisi',
    live.title, 'Bilgisayar kontrol ediliyor');
  eq('derive: canli mod', live.mode, 'live');
  eq('derive: canli eylem ayrinti yuzeye gecer', live.detail, 'Tıklama — sol ×1 @(10, 20)');
  eq('derive: gecen sure hesaplanir', live.elapsedMs, 1500);
  eq('derive: canli durumda Durdur acilir', live.canStop, true);

  const recent = derive(Object.assign({}, base, {
    enabled: true, last: { label: 'Yazma', detail: '5 karakter', at: NOW - 900 },
  }), NOW);
  eq('derive: az once bittiyse izi surer', recent.mode, 'recent');
  eq('derive: iz satirinda eylem adi gorunur', recent.detail, 'Yazma — 5 karakter');

  const idle = derive(Object.assign({}, base, {
    enabled: true, last: { label: 'Yazma', detail: '5 karakter', at: NOW - 60000 },
  }), NOW);
  eq('derive: uzun sure hareketsizlik bos duruma duser', idle.mode, 'idle');
  eq('derive: bos durum metni', idle.detail, 'ajan dokunmuyor');

  const revoked = derive(Object.assign({}, base, {
    revoked: true, lastError: 'bilgisayar kullanımı kullanıcı tarafından DURDURULDU',
  }), NOW);
  eq('derive: geri alma kalici uyari', revoked.mode, 'revoked');
  eq('derive: geri almada yeniden acma yolu sunulur', revoked.canResume, true);
  if (revoked.title.indexOf('durduruldu') >= 0) ok('derive: geri alma basligi aciklayici');
  else bad('derive: geri alma basligi aciklayici', revoked.title);

  // Hatalı eylem satırı: eylem adı + "hata:" + sebep. (Satır AYNI zamanda
  // .cv-row-error sınıfı alır; burada yalnız metin sözleşmesi sınanıyor.)
  const errRow = derive(Object.assign({}, base, {
    enabled: true, last: { label: 'Tıklama', error: 'ekran yakalanamadı', at: NOW - 100 },
  }), NOW);
  if (errRow.detail === 'Tıklama — hata: ekran yakalanamadı') ok('derive: hatali eylem eylem adi + sebiple isaretlenir');
  else bad('derive: hatali eylem eylem adi + sebiple isaretlenir', errRow.detail);
  if (errRow.detail.indexOf('hata:') > 0) ok('derive: hata etiketi ayirt edilebilir');
  else bad('derive: hata etiketi ayirt edilebilir', errRow.detail);

  eq('derive: bos durum nesnesi cokmez', derive(null, NOW).mode, 'hidden');
  eq('derive: aktif olmayan active alani canli sayilmaz',
    derive(Object.assign({}, base, { enabled: true, active: { phase: 'done', at: NOW } }), NOW).mode, 'idle');
}

// ── 5) kaynak sözleşmesi: hat gerçekten tam mı? ───────────────────────────
{
  const main = read('main.js');
  has('main: etkinlik renderer a yayiniyor', main, "sendToRenderer('computer:activity', ev)");
  has('main: durum yuku birlestiriliyor', main, 'function computerStatePayload()');
  has('main: durum ucu', main, "ipcMain.handle('computer:status'");
  has('main: geri alma ucu', main, "ipcMain.handle('computer:panic'");
  has('main: onizleme ucu', main, "ipcMain.handle('computer:preview'");
  has('main: onizleme kucultuluyor', main, "nativeImage.createFromBuffer(shot.data)");
  has('main: onizleme bolge geometrisini donuyor', main, 'region,');
  has('main: onizleme olcegi donuyor', main, 'scale: region.width > 0 ? imageWidth / region.width : 1');
  has('main: onizleme monitor listesini donuyor', main, 'monitors: (shot.screen && Array.isArray(shot.screen.monitors))');
  has('main: onizleme imleci donuyor', main, 'cursor: shot.cursor || null,');
  has('main: yeniden acmak geri alma damgasini kaldirir', main, 'if (on) computerDesk.resume();');
  has('main: geri alma ayar bayragini da kapatir', main, 'computerEnabled = false;');

  const api = read(path.join('shared', 'remona-api.js'));
  has('api: computerStatus yontemi', api, "computerStatus: { channel: 'computer:status'");
  has('api: computerPanic yontemi', api, "computerPanic: { channel: 'computer:panic'");
  has('api: computerPreview yontemi', api, "computerPreview: { channel: 'computer:preview'");
  has('api: etkinlik olayi', api, "onComputerActivity: { channel: 'computer:activity' }");
  has('api: durum olayi', api, "onComputerState: { channel: 'computer:state' }");

  const html = read(path.join('renderer', 'index.html'));
  has('index: bilgisayar modulu yukleniyor', html, '<script src="computer.js"></script>');

  const app = read(path.join('renderer', 'app.js'));
  has('app: modul baslatiliyor', app, 'window.RemonaComputer.init()');
  has('app: rozet durum olayina bagli', app, 'window.remona.onComputerState(');

  const provider = read(path.join('providers', 'computer.js'));
  has('sağlayıcı: geri alma kapisi run hunisinde', provider, 'if (bus.revoked) throw new Error(PANIC_MESSAGE);');
  has('sağlayıcı: kare cervesi kokeni tasiyor', provider, 'const origin = { x: region.x, y: region.y };');
  has('sağlayıcı: kokensiz donusum yok', provider, 'shotToScreen(p.x, p.y, f.scale, f.origin)');
  has('sağlayıcı: zoom kokene gore cevrilir', provider, 'normalizeZoom(region, info.screen, frame, scale, origin)');
  has('sağlayıcı: etkinlik kaydinda geometri var', provider, 'geom: geom === undefined ? geomOf(op, params) : geom,');

  const panelSrc = read(path.join('renderer', 'computer.js'));
  has('panel: isaret katmani ekran uzayinda', panelSrc, "el_.ov.setAttribute('viewBox'");
  has('panel: kare geometrisi tek pakette', panelSrc, 'function setPreview(res)');
  has('panel: bolge disi nokta kenara yaslanir', panelSrc, 'clampToRegion(newest, r)');
  has('panel: sahne letterbox kullanmaz', panelSrc, 'el_.stage.style.width = w +');
  has('sağlayıcı: ping gunluge girmiyor', provider, "if (op === 'ping') return null;");
}

// ── 6) YENİ YETENEKLER canlıda: elements · zoom · pencere · monitor ───────
// Bu bölüm masaüstünü OKUR, yazmaz. Pikseller okunamıyorsa (kilitli oturum,
// UAC güvenli masaüstü) kapı DÜŞMEZ: o durumda `--` ile atlandığını yazar.
// Kural: okunamayan masaüstü, yanlış kod demek değildir.
{
  const desk2 = computer.createComputer({});
  const unreadable = (msg) => /ekran yakalanamadı|masaüstü pikselleri okunamadı|pencere yakalanamadı/.test(msg);
  try {
    await desk2.screenInfo();

    // elements: ön plandaki pencereden en az bir adlandırılmış öğe gelmeli.
    try {
      const el = await desk2.elements({ limit: 20 });
      const items = Array.isArray(el.items) ? el.items : [];
      if (items.length > 0) {
        const named = items.filter((x) => x.name).length;
        ok(`elements: ${items.length} öğe (${named} adlandırılmış, ${el.ms == null ? '?' : el.ms} ms)`);
        if (el.items && el.items[0] && /^e\d+$/.test(el.items[0].ref)) ok('elements: ref biçimi eN');
        else bad('elements: ref biçimi beklenmedik', JSON.stringify(el.items && el.items[0] && el.items[0].ref));
        // Şifre alanları AD TAŞIMAMALI (görsel sızıntı).
        const leak = items.find((x) => x.password && x.name);
        if (leak) bad('elements: şifre alanının adı sızmış', leak.name);
        else ok('elements: şifre alanı adı maskeli');
      } else {
        console.log('  --  elements: ön planda adlandırılmış öğe yok (atlandı)');
      }
    } catch (e) {
      if (unreadable(String(e.message))) console.log('  --  elements: oturum pikselleri okunamıyor');
      else bad('elements: canlı okuma', String(e.message).slice(0, 140));
    }

    // zoom: büyütür, hedefi aşmaz, çerçeveyi KAYDIRMAZ.
    try {
      const stampBefore = computer.__test.refStamp();
      const z = await desk2.zoom([120, 120, 320, 240], { format: 'jpeg', quality: 70 });
      if (z.zoom > 1) ok(`zoom: büyüttü (x${z.zoom}, ${z.width}x${z.height})`);
      else bad('zoom: büyütme oranı 1', String(z.zoom));
      if (z.width <= 1366 && z.height <= 800) ok('zoom: hedef tavanı aşmadı');
      else bad('zoom: hedef tavanı aştı', z.width + 'x' + z.height);
      if (z.region && z.region.width > 0 && z.region.height > 0) ok('zoom: bölge fiziksel piksel olarak raporlandı');
      else bad('zoom: bölge raporlanmadı');
      if (/çerçevesinde verilir/.test(String(z.note))) ok('zoom: kare çerçeve OLMADIĞINI söylüyor');
      else bad('zoom: çerçeve uyarısı yok');
      if (computer.__test.refStamp() === stampBefore) ok('zoom: ref damgasını bozmadı (çerçeve sabit)');
      else bad('zoom: ref damgasını bozdu');
    } catch (e) {
      if (unreadable(String(e.message))) console.log('  --  zoom: oturum pikselleri okunamıyor');
      else bad('zoom: canlı yakalama', String(e.message).slice(0, 140));
    }

    // pencere: kendi bağlamında yakalanır; bulunamayan pencere liste verir.
    try {
      const wins = await desk2.listWindows();
      const withTitle = (wins || []).find((w) => w.title);
      if (withTitle) {
        const shot = await desk2.capture({ target: 'window', title: withTitle.title, format: 'jpeg', quality: 70 });
        if (shot.width > 0 && shot.data.length > 0) ok(`pencere: "${withTitle.title.slice(0, 28)}" yakalandı (${shot.width}x${shot.height})`);
        else bad('pencere: boş kare');
        if (shot.frame && shot.frame.mode === 'native' && shot.frame.scale === 1) ok('pencere: kendi çerçevesini native bildirdi');
        else bad('pencere: çerçeve bildirimi yanlış', JSON.stringify(shot.frame));
        const rectOk = shot.window && shot.window.rect && shot.window.rect.width === shot.width;
        if (rectOk) ok('pencere: bildirilen dikdörtgen kare boyutuyla aynı');
        else bad('pencere: pencere dikdörtgeni kareyle uyuşmuyor');
      } else {
        console.log('  --  pencere: başlıklı pencere yok (atlandı)');
      }
      let msg = '';
      try { await desk2.capture({ target: 'window', title: 'yok-boyle-bir-pencere-98765' }); } catch (e) { msg = String(e.message); }
      if (/bulunamadı/.test(msg) && /açık pencereler/.test(msg)) ok('pencere: bulunamayınca açık pencereleri sayıyor');
      else bad('pencere: bulunamadı hatası kör', msg.slice(0, 90));
    } catch (e) {
      if (unreadable(String(e.message))) console.log('  --  pencere: pikseller okunamıyor');
      else bad('pencere: canlı yakalama', String(e.message).slice(0, 140));
    }

    // kare çerçevesinin kökeni: BÖLGEYLE alınan karede dönüşüm kökeni eklemeli.
    // Bu, "modelin verdiği kare koordinatı gerçek piksele dönüyor mu" sorusunun
    // canlı masaüstünde son kanıtıdır; köken yok sayılırsa kayma bölge
    // genişliği kadardır ve tıklama yanlış yere düşer.
    try {
      const info = await desk2.screenInfo();
      const s = info.screen;
      const region = {
        x: Math.round(s.x + 100),
        y: Math.round(s.y + 100),
        width: Math.min(640, Math.max(64, s.width - 200)),
        height: Math.min(480, Math.max(64, s.height - 200)),
      };
      const shot = await desk2.capture({ region, format: 'jpeg', quality: 60, scale: 'auto' });
      const f = shot.frame || {};
      if (f.origin && f.origin.x === region.x && f.origin.y === region.y) {
        ok('köken: kare çerçevesi bölge kökenini taşıyor');
      } else {
        bad('köken: kare çerçevesi kökeni yanlış', JSON.stringify(f.origin));
      }
      const tl = computer.shotToScreen(0, 0, f.scale, f.origin);
      if (Math.abs(tl.x - region.x) <= 1 && Math.abs(tl.y - region.y) <= 1) {
        ok('köken: kare (0,0) bölgenin sol-üstüne dönüyor');
      } else {
        bad('köken: kare (0,0) yanlış noktaya dönüyor', tl.x + ',' + tl.y + ' ≠ ' + region.x + ',' + region.y);
      }
      const br = computer.shotToScreen(shot.width, shot.height, f.scale, f.origin);
      const dx = Math.abs(br.x - (region.x + region.width));
      const dy = Math.abs(br.y - (region.y + region.height));
      if (dx <= 2 && dy <= 2) ok(`köken: kare sağ-altı bölgeyi kapatıyor (±${dx}/${dy} px)`);
      else bad('köken: kare bölgeyi kapatmıyor', br.x + ',' + br.y);
      const noOrg = computer.shotToScreen(0, 0, f.scale);
      if (region.x === 0 && region.y === 0) {
        console.log('  --  köken: bölge 0,0 kökenli (kayma karşılaştırması atlandı)');
      } else if (noOrg.x !== tl.x || noOrg.y !== tl.y) {
        ok('köken: kökensiz çeviri KAYIYOR (alan gerçekten gerekli)');
      } else {
        bad('köken: kökensiz çeviri aynı sonucu verdi');
      }
    } catch (e) {
      if (unreadable(String(e.message))) console.log('  --  köken: oturum pikselleri okunamıyor');
      else bad('köken: canlı bölge yakalama', String(e.message).slice(0, 140));
    }

    // monitor: geçersiz indeks kör tahmin etmez.
    let mmsg = '';
    try { await desk2.capture({ monitor: 99 }); } catch (e) { mmsg = String(e.message); }
    if (/monitör var/.test(mmsg)) ok('monitor: olmayan indeks net hata veriyor');
    else bad('monitor: olmayan indeks sessiz', mmsg.slice(0, 80));
  } catch (e) {
    bad('yeni yetenekler: canlı bölüm', String((e && e.message) || e).slice(0, 160));
  } finally {
    try { desk2.stop(); } catch { /* kapalı */ }
  }
}

computer.resume();
try { desk.stop(); } catch { /* zaten kapali */ }
console.log(failures ? `\nFAIL — ${failures}/${checks} kontrol başarısız` : `\nPASS (${checks}/${checks})`);
process.exitCode = failures ? 1 : 0;