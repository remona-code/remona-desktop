#!/usr/bin/env node
// computer-check - bilgisayar kullanımı modülünün saf Node sözleşmesi
// (Electron GEREKTİRMEZ; gerçek masaüstünde çalışır).
//
// Neden ayrı kapı: providers/computer.js canlı bir yardımcı süreç (PowerShell +
// USER32) konuşur. Yanlış bir P/Invoke imzası ya da kaçış hatası üretimde
// "fare çalışmıyor" diye ortaya çıkar; burada masayı OYNATAN eylemler
// (tıklama, yazma, imleç) BİLEREK çalıştırılmaz — yalnız okuma yüzeyi ve
// saf mantık sınanır. Gerçek girdi/çıktı doğrulaması `tools/desktop-e2e`
// adımında (elle, insan gözetiminde) yapılır.
//
// Kapsam:
//   1) Tuş eşlemesi (vkForName) — saf mantık, tuş haritası birebir doğrulanır
//   2) Argüntı/region/limit kuralları — 24 MP tavanı, negatif/boş region
//   3) Canlı yardımcı: screen_info, list_windows, screenshot (gerçek masaüstü)
//   4) Pano gidiş-dönüşü — Türkçe karakterler bozulmadan (kullanıcının
//      panosu test öncesi/sonrası AYNEN geri konur)
//   5) Kapatma: yardımcı süreç ikinci çağrıda yeniden doğar
//
// Kullanım: node tools/computer-check.mjs
//          COMPUTER_CHECK_NO_LIVE=1   (yalnız 1-2; canlı yüzeye dokunmaz)
'use strict';

import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const computer = require(path.join(appDir, 'providers', 'computer.js'));

let checks = 0;
let failures = 0;
const ok = (name) => { checks++; console.log('  ok  ' + name); };
const bad = (name, detail) => { checks++; failures++; console.log('  FAIL ' + name + (detail ? ' - ' + detail : '')); };
const eq = (name, got, want) => (got === want ? ok(name) : bad(name, `beklenen ${JSON.stringify(want)}, gelen ${JSON.stringify(got)}`));

const live = process.env.COMPUTER_CHECK_NO_LIVE !== '1';

console.log('computer-check');

// ── 1) tuş eşlemesi (saf) ──────────────────────────────────────────────────
{
  eq('vk: Enter', computer.vkForName('Enter'), 0x0d);
  eq('vk: enter (küçük harf)', computer.vkForName('enter'), 0x0d);
  eq('vk: Escape/eş adı', computer.vkForName('Escape'), computer.vkForName('esc'));
  eq('vk: F1', computer.vkForName('f1'), 0x70);
  eq('vk: F24', computer.vkForName('F24'), 0x87);
  eq('vk: harf (a)', computer.vkForName('a'), 0x41);
  eq('vk: rakam (7)', computer.vkForName('7'), 0x37);
  eq('vk: control/ctrl aynı', computer.vkForName('control'), computer.vkForName('ctrl'));
  eq('vk: cmd/meta/super aynı (win)', computer.vkForName('cmd'), computer.vkForName('win'));
  eq('vk: okunamayan tuş 0', computer.vkForName('FnoSuchKey'), 0);
  eq('vk: boş 0', computer.vkForName(''), 0);
  eq('vk: null 0', computer.vkForName(null), 0);
  // Tuş takımı tuşları basit İD harf eşlemesi olmamalı: VK kodları farklıdır.
  if (computer.vkForName('space') === computer.vkForName('a')) bad('vk: space != a');
  else ok('vk: space tuş kod olarak a’dan farklı');
  eq('tavan: yazma sınırı', computer.MAX_TYPED_CHARS, 2000);
  eq('tavan: görüntü sınırı 8 MB', computer.MAX_IMAGE_BYTES, 8 * 1024 * 1024);
}

// ── 1b) Codex (sky) sözleşmesi — saf mantık, masaüstüne DOKUNMAZ ───────────
// Kaynak: Codex bilgisayar-kullanımı plugin'i (skills/computer-use/SKILL.md +
// docs/api.md + docs/guidance.md + docs/confirmations.md). Buradaki iddialar
// iki şeyi kanıtlar: (a) keysym tuş adları yerel tabloya doğru çözülüyor,
// (b) Codex güvenlik yasakları GERÇEKTEN yürütücüde, model metninde değil.
{
  const chord = (s) => computer.parseKeyChord(s).names.join('+');
  eq('keysym: Return → enter', chord('Return'), 'enter');
  eq('keysym: space', chord('space'), 'space');
  eq('keysym: KP_0 → num0', chord('KP_0'), 'num0');
  eq('keysym: Numpad_Add → add', chord('Numpad_Add'), 'add');
  eq('keysym: Control_L + a', chord('Control_L+a'), 'ctrl+a');
  eq('keysym: boşluklu + yok sayılır', chord('Control_L + Shift_L + period'), 'ctrl+shift+period');
  eq('keysym: greater Shift ekler', chord('greater'), 'shift+period');
  eq('keysym: question Shift ekler', chord('question'), 'shift+slash');
  eq('keysym: Shift zaten varsa eklenmez', chord('Shift+greater'), 'shift+period');
  eq('keysym: boş chord', chord(''), '');
  eq('keysym: bilinmeyen ad korunur (yerel tabloya düşer)', chord('FnoSuchKey'), 'FnoSuchKey');

  const kind = (p) => computer.denyReasonForProcess(p);
  eq('güvenlik: terminal yasak', kind('WindowsTerminal.exe'), 'terminal');
  eq('güvenlik: powershell yasak', kind('powershell'), 'terminal');
  eq('güvenlik: parola yöneticisi yasak', kind('KeePassXC'), 'password-manager');
  eq('güvenlik: güvenlik ürünü yasak', kind('MsMpEng.exe'), 'security');
  eq('güvenlik: kendi arayüzümüz yasak', kind('remona.exe'), 'self-ui');
  eq('güvenlik: kilit ekranı ayrı kod', kind('LockApp.exe'), 'locked');
  eq('güvenlik: normal uygulama serbest', kind('notepad.exe'), '');
  eq('güvenlik: boş ad serbest', kind(''), '');

  const policy = require(path.join(appDir, 'providers', 'permission.js'));
  eq('izin: get_window_state okuma', JSON.stringify(policy.resourcesForTool('computer', { action: 'get_window_state' })), '["read"]');
  eq('izin: get_window okuma', JSON.stringify(policy.resourcesForTool('computer', { action: 'get_window' })), '["read"]');
  eq('izin: click yazan (ask/full kuralından geçer)', JSON.stringify(policy.resourcesForTool('computer', { action: 'click' })), '["click"]');

  // Şema: Codex adları `computer` enum'unda olmalı — yoksa model bunları hiç
  // çağıramaz ve port sessizce ölü kalır.
  const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  const enumBlock = agentSrc.slice(agentSrc.indexOf('const COMPUTER_SCHEMA'));
  for (const name of ['get_window_state', 'get_window', 'activate_window', 'launch_app',
    'click', 'press_key', 'type_text', 'drag', 'perform_secondary_action']) {
    if (enumBlock.includes("'" + name + "'")) ok(`şema: ${name}`);
    else bad(`şema: ${name}`, 'computer enum içinde yok');
  }
  for (const needle of ['SECURITY_DENIED', 'SCREEN_LOCKED', 'SCREENSHOT BINDING', 'CONFIRM IMMEDIATELY BEFORE']) {
    if (agentSrc.includes(needle)) ok(`doktrin: ${needle}`);
    else bad(`doktrin: ${needle}`, 'araç açıklamasında yok — model kapıya çarpmadan bilmeli');
  }
}

// ── 2) argümantürü kuralları (canlı yardımcı GEREKTİRMEZ) ─────────────────
// Yanlış/eksik argüman KONTROLÜ çalıştırılırsa erişilebilir yardımcı süreç
// doğardı; kural "eksik argümanda anlaşılır hata" olduğu için doğrulama
// doğrudan çağrıyla yapılır (süreç başlatmadan önce hata vermesi beklenir).
if (live && computer.IS_WIN) {
  const desk = computer.createComputer({});
  const rejects = async (name, fn, needle) => {
    try {
      await fn();
      bad(name, 'hata vermedi');
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (msg.toLowerCase().includes(needle)) ok(name + ' — ' + msg);
      else bad(name, `anlaşılır hata bekleniyordu ("${needle}"), gelen: ${msg}`);
    }
  };
  // Bu çağrılar yardımcı süreci BAŞLATIR (ekran bilgisi ister); yalnız
  // doğrulama değil, canlı yüzeyin sözleşmesi de sınanır.
  await rejects('mouse_move: x/y zorunlu', () => desk.mouseMove(undefined, undefined), 'x ve y');
  await rejects('mouse_drag: to_x/to_y zorunlu', () => desk.mouseDrag(1, 1, undefined, undefined), 'to_x');
  await rejects('type_text: metin zorunlu', () => desk.typeText(''), 'text gerekli');
  await rejects('type_text: tavan', () => desk.typeText('x'.repeat(computer.MAX_TYPED_CHARS + 1)), 'tavan');
  await rejects('key_press: bilinmeyen tuş', () => desk.keyPress('FnoSuchKey', 1), 'bilinmeyen tuş');
  await rejects('key_hotkey: tuş listesi zorunlu', () => desk.keyHotkey([]), 'keys gerekli');
  await rejects('key_hotkey: en fazla 4 tuş', () => desk.keyHotkey(['ctrl', 'a', 'b', 'c', 'd']), '4 tuş');
  await rejects('windowOp: geçersiz eylem', () => desk.windowOp('explode', { title: 'x' }), 'focus/minimize');
  await rejects('windowOp: hedefsiz', () => desk.windowOp('focus', {}), 'title');
  await rejects('mouseClick: geçersiz düğme', () => desk.mouseClick(1, 1, { button: 'tail' }), 'fare düğmesi');
  await rejects('launch: boş hedef', () => desk.launch(''), 'target gerekli');
  await rejects('launch: tehlikeli şema', () => desk.launch('file:///C:/Windows/System32'), 'yalnız http');
  await rejects('capture: aşırı bölge', () => desk.capture({ region: { x: 0, y: 0, width: 40000, height: 40000 } }), 'tavan');
  desk.stop();
} else {
  ok('canlı argüman kontrolleri atlandı (COMPUTER_CHECK_NO_LIVE)');
}

// ── 3-5) canlı masaüstü yüzeyi ──────────────────────────────────────────────
if (!live) {
  console.log('canlı yüzey atlandı');
} else if (!computer.IS_WIN) {
  console.log('  --  canlı yüzey atlandı (yalnız Windows)');
} else {
  const desk = computer.createComputer({});
  const before = await desk.clipboardGet().catch(() => '');
  try {
    // 3) ekran bilgisi
    const info = await desk.screenInfo();
    if (info.screen.width > 0 && info.screen.height > 0) ok(`ekran: ${info.screen.width}x${info.screen.height} @${info.screen.x},${info.screen.y} (${info.screen.monitors.length} monitör)`);
    else bad('ekran çözünürlüğü', JSON.stringify(info.screen));
    if (Number.isFinite(info.cursor.x) && Number.isFinite(info.cursor.y)) ok(`imleç: ${info.cursor.x},${info.cursor.y}`);
    else bad('imleç konumu okunamadı', JSON.stringify(info.cursor));
    if (Array.isArray(info.screen.monitors) && info.screen.monitors.length >= 1) ok('monitör listesi okundu (JSON kaçışı geçerli)');
    else bad('monitör listesi boş — aygıt adı JSON kaçışı bozuk olabilir');

    // 4) pencereler
    const wins = await desk.listWindows();
    if (Array.isArray(wins)) ok(`pencereler: ${wins.length} görünür pencere`);
    else bad('pencere listesi dizi değil');
    if (wins.every((w) => w && typeof w.title === 'string' && Number.isFinite(w.handle))) ok('pencere kayıtları: handle + başlık okunur');
    else bad('pencere kaydı biçimi bozuk', JSON.stringify(wins[0] || null));

    // 5) ekran görüntüsü — PNG ve JPEG, ikisi de gerçek pikseller
    const png = await desk.capture({ format: 'png' });
    eq('görüntü: png mime', png.mime, 'image/png');
    eq('görüntü: png uzantısı', png.ext, 'png');
    if (png.width === info.screen.width && png.height === info.screen.height) ok(`görüntü: tam ekran ${png.width}x${png.height}`);
    else bad('görüntü boyutu ekranla uyuşmuyor', `${png.width}x${png.height}`);
    if (png.data.length > 1000 && png.data[1] === 0x50 && png.data[2] === 0x4e) ok(`görüntü: PNG imzası doğru (${Math.round(png.data.length / 1024)} KB)`);
    else bad('görüntü PNG imzası yanlış', png.data.slice(0, 4).toString('hex'));

    const jpg = await desk.capture({ format: 'jpeg', quality: 70 });
    eq('görüntü: jpeg mime', jpg.mime, 'image/jpeg');
    eq('görüntü: jpeg uzantısı', jpg.ext, 'jpg');
    if (jpg.data[0] === 0xff && jpg.data[1] === 0xd8) ok('görüntü: JPEG imzası doğru');
    else bad('görüntü JPEG imzası yanlış', jpg.data.slice(0, 4).toString('hex'));
    if (jpg.data.length < png.data.length) ok('görüntü: jpeg png\'den küçük (kalite ayarı işe yarıyor)');
    else console.log('  --  jpeg png\'den küçük değil (düz ekran görüntüsünde olağan)');

    // bölge kırpma
    const region = { x: info.screen.x, y: info.screen.y, width: 200, height: 120 };
    const crop = await desk.capture({ region, format: 'png' });
    eq('görüntü: bölge genişliği', crop.width, 200);
    eq('görüntü: bölge yüksekliği', crop.height, 120);
    if (crop.data.length < png.data.length) ok('görüntü: bölge tam ekrandan küçük');
    else bad('bölge kırpılmadı', `${crop.data.length} >= ${png.data.length}`);

    // 6) pano gidiş-dönüşü (Türkçe karakterler) — kullanıcının panosu geri konur
    const probe = 'reMona computer-check ğüşıöç — 0123456789';
    await desk.clipboardSet(probe);
    const back = await desk.clipboardGet();
    eq('pano: yazılan metin geri okundu', back, probe);
    // Çok satırlı pano: gerçek uygulamalar "satır sonu" içeren metin de
    // yapıştırır; satır sonları korunmalı.
    const multi = 'satır1\nsatır2';
    await desk.clipboardSet(multi);
    eq('pano: çok satırlı metin', await desk.clipboardGet(), multi);
    // Geri yükleme en SON yapılır: hata olursa da kullanıcının panosu düzelir.
    await desk.clipboardSet(before);

    // 7) Erişilebilirlik gözlem yüzeyi — varsayılanlar ve kare bağlaması
    // Bu blok YALNIZ okur: kare kimliği, ağaç varsayılanı ve bayat kimliğin
    // eylem GÖNDERMEDEN reddedildiği sınanır.
    {
      const procOf = (a) => String(a.bundle_id || '').replace(/\\/g, '/').split('/').pop().replace(/\.exe$/i, '');
      const apps = await desk.cua('list_apps', {});
      if (Array.isArray(apps.apps) && apps.apps.length) ok(`cua: list_apps ${apps.apps.length} uygulama`);
      else bad('cua: list_apps boş');
      const targetApp = (apps.apps || []).find((x) => x.pid && procOf(x) && !computer.denyReasonForProcess(procOf(x))) || null;
      if (!targetApp) {
        console.log('  --  cua gözlem yüzeyi atlandı (yasak olmayan uygulama yok)');
      } else {
        const gws = await desk.cua('get_window_state', {
          app_ref: { pid: targetApp.pid }, include_screenshot: false, include_text: false,
        });
        eq('cua: varsayılan ağaç YOK', gws.accessibility, null);
        eq('cua: varsayılan kare istenmedi', Array.isArray(gws.screenshots) ? gws.screenshots.length : -1, 0);
        if (gws.window && gws.window.id) ok(`cua: pencere nesnesi (id ${gws.window.id})`);
        else bad('cua: pencere nesnesi yok');
        if (typeof gws.screenshot_id === 'string' && gws.screenshot_id) ok(`cua: kare kimliği ${gws.screenshot_id}`);
        else bad('cua: kare kimliği yok');

        // Bayat kare kimliği: eylem GÖNDERİLMEDEN STALE_STATE ile düşmeli.
        let stale = '';
        try {
          await desk.cua('click', {
            app_ref: { pid: targetApp.pid }, x: 1, y: 1, screenshot_id: 'p-bogus',
          });
        } catch (e) { stale = String((e && e.cua && e.cua.code) || (e && e.message) || e); }
        eq('cua: bayat screenshot_id → STALE_STATE (giriş gönderilmedi)', stale, 'STALE_STATE');

        // Güvenlik yasakları YÜRÜTÜCÜDE: Win tuşu chord'u girdi
        // GÖNDERİLMEDEN reddedilmeli (model metnine bırakılmış olsaydı geçerdi).
        let winKey = '';
        try {
          await desk.cua('press_key', { app_ref: { pid: targetApp.pid }, key: 'win+d' });
        } catch (e) { winKey = String((e && e.cua && e.cua.code) || (e && e.message) || e); }
        eq('cua: Win tuşu yürütücüde yasak (giriş gönderilmedi)', winKey, 'SECURITY_DENIED');

        const withText = await desk.cua('get_window_state', {
          app_ref: { pid: targetApp.pid }, include_screenshot: false, include_text: true,
        });
        const acc = withText.accessibility || null;
        if (acc && typeof acc.tree === 'string') ok(`cua: ağaç istendi (${acc.tree.length} karakter)`);
        else bad('cua: include_text ağaç döndürmedi');
        if (acc && 'focused_element' in acc && 'selected_text' in acc && 'selected_elements' in acc && 'document_text' in acc) {
          ok('cua: focused_element/selected_text/selected_elements/document_text alanları var');
        } else bad('cua: yapısal erişilebilirlik alanları eksik');
      }
    }

    // 8) kapatma + yeniden doğma
    desk.stop();
    const again = await desk.screenInfo();
    if (again.screen.width > 0) ok('kapatma sonrası yardımcı yeniden doğdu');
    else bad('yardımcı yeniden doğmadı');
    desk.stop();
  } catch (e) {
    try { await desk.clipboardSet(before); } catch { /* pano geri konamadı */ }
    desk.stop();
    const msg = String((e && e.message) || e);
    // Bilinen çevresel kısıt: bu kabuk oturumu masaüstü piksellerini
    // okuyamıyorsa (kilitli oturum, ekran koruma, donanım ivmelenmiş/UAC
    // güvenli masaüstü) CopyFromScreen ArgumentException verir. Bu ürün
    // hatası değildir — hatanın NET raporlandığı doğrulanır, yakalama
    // iddiaları "atlandı" olarak işaretlenir (sahte geçme olmaz).
    const envLimited = /ekran yakalanamadı|masaüstü pikselleri okunamadı|İşleyici geçersiz/.test(msg);
    if (envLimited) {
      console.log('  --  canlı masaüstü yüzeyi: oturum masaüstü piksellerini okuyamıyor (çevresel kısıt)');
      console.log('      ' + msg.slice(0, 180));
    } else {
      bad('canlı masaüstü yüzeyi', msg);
    }
  }
}

// ── 8) çerçeve / imza / ref mantığı (saf, masaüstü GEREKTİRMEZ) ────────────
{
  // pickCaptureScale: en-boy oranına en yakın hedefe sığdırır, BÜYÜTMEZ.
  eq('çerçeve: 1920x1200 ölçeği (1280x800 hedefi)', Math.round(computer.pickCaptureScale(1920, 1200) * 1000), 667);
  const k4 = computer.pickCaptureScale(3840, 2160);
  const w4 = Math.round(3840 * k4);
  const h4 = Math.round(2160 * k4);
  if (w4 <= 1366 && h4 <= 768) ok(`çerçeve: 4K kare hedefe sığıyor (${w4}x${h4})`);
  else bad('çerçeve: 4K hedefi aştı', `${w4}x${h4}`);
  eq('çerçeve: küçük ekran büyütülmez', computer.pickCaptureScale(800, 600), 1);
  eq('çerçeve: geçersiz boyut → 1', computer.pickCaptureScale(0, 0), 1);
  eq('çerçeve: 1024x768 tam hedef → 1', computer.pickCaptureScale(1024, 768), 1);

  // shotToScreen: modele verilen kare koordinatı → fiziksel piksel.
  const c1 = computer.shotToScreen(640, 400, 0.5);
  eq('çerçeve: yarım ölçek x', c1.x, 1280);
  eq('çerçeve: yarım ölçek y', c1.y, 800);
  const c2 = computer.shotToScreen(0, 0, 0.667);
  eq('çerçeve: sıfır noktası sabit', c2.x + ',' + c2.y, '0,0');
  let noScale = '';
  try { computer.shotToScreen(1, 1, 0); } catch (e) { noScale = e.message; }
  if (/ölçeği bilinmiyor/.test(noScale)) ok('çerçeve: ölçek yoksa net hata');
  else bad('çerçeve: ölçeksiz dönüşüm sessiz geçti', noScale);

  // ── kare çerçevesinin KÖKENİ (konumlandırma) ────────────────────────────
  // Kare bir BÖLGEYLE alındıysa çerçevenin köşesi 0,0 değildir: dönüşüm ölçek
  // BÖLER, köken EKLER. Eskiden köken yok sayılıyordu ve bölge yakalanınca
  // her tıklama bölgenin genişliği kadar kayıyordu.
  const co = computer.shotToScreen(640, 400, 0.5, { x: 100, y: -50 });
  eq('köken: ölçek böler, köken ekler', co.x + ',' + co.y, '1380,750');
  eq('köken: verilmeyen köken 0,0 varsayılır', computer.shotToScreen(640, 400, 0.5).x, 1280);
  eq('köken: bozuk girdi 0,0', JSON.stringify(computer.normalizeOrigin('yok')), '{"x":0,"y":0}');
  eq('köken: ondalık yuvarlanır', JSON.stringify(computer.normalizeOrigin({ x: 12.6, y: -3.4 })), '{"x":13,"y":-3}');

  // ── çok monitörlü sanal ekran (negatif köşe) ────────────────────────────
  // Sol/üst monitörde sanal masaüstünün köşesi NEGATİFTİR. Kırpma [0..w]
  // aralığına yapılırsa o ekrandaki her bölge 0'a kayardı.
  const leftScreen = { x: -1920, y: 0, width: 3840, height: 1080 };
  const zl = computer.normalizeZoom([-1800, 100, -1600, 260], leftScreen, 'screen', 1);
  eq('çok monitör: sol ekran bölgesi negatif x korunur',
    zl.x + ',' + zl.y + ',' + zl.width + ',' + zl.height, '-1800,100,200,160');
  const zs = computer.normalizeZoom([100, 100, 300, 220], leftScreen, 'shot', 0.5, { x: -1920, y: 0 });
  eq('çok monitör: shot çerçevesinde köken eklenir',
    zs.x + ',' + zs.y + ',' + zs.width + ',' + zs.height, '-1720,200,400,240');
  // Aynı sanal ekranın SAĞ yarısı (0..1920) de doğru kalmalı: kırpma yalnız
  // sanal masaüstünün gerçek kenarlarında devreye girer.
  const rightHalf = computer.normalizeZoom([1000, 100, 1200, 260], leftScreen, 'screen', 1);
  eq('çok monitör: sağ yarı bölgesi korunur', rightHalf.x + ',' + rightHalf.width, '1000,200');
  let farClip = '';
  try { computer.normalizeZoom([2400, 100, 2600, 260], leftScreen, 'screen', 1); } catch (e) { farClip = e.message; }
  if (/çok küçük/.test(farClip)) ok('çok monitör: ekran dışı bölge net hata verir');
  else bad('çok monitör: ekran dışı bölge sessizce geçti', farClip);

  // ── gösterim geometrisi (panel işaret katmanının tek kaynağı) ────────────
  eq('geom: tıklama noktası',
    JSON.stringify(computer.geomOf('click', { x: 10, y: 20, button: 'left', clicks: 1 })),
    '{"kind":"point","x":10,"y":20,"act":"click","button":"left","clicks":1}');
  eq('geom: -1,-1 "nokta yok" demektir', computer.geomOf('click', { x: -1, y: -1 }), null);
  eq('geom: sol monitörde negatif x GERÇEK noktadır',
    computer.geomOf('move', { x: -1800, y: 300 }).x, -1800);
  eq('geom: sağ tık düğmesi taşınır', computer.geomOf('click', { x: 1, y: 2, button: 'right' }).button, 'right');
  eq('geom: uçsuz sürükleme yok', computer.geomOf('drag', { x: 1, y: 2 }), null);
  eq('geom: sürükleme iki uç', computer.geomOf('drag', { x: 1, y: 2, tx: 30, ty: 40 }).to.x, 30);
  eq('geom: kare dikdörtgeni', computer.geomOf('shot', { x: 5, y: 6, w: 100, h: 70 }).w, 100);
  eq('geom: sıfır boyutlu kare yok', computer.geomOf('shot', { x: 0, y: 0, w: 0, h: 0 }), null);
  eq('geom: bilinmeyen işlem null', computer.geomOf('nosuchop', {}), null);
  eq('geom: ping zaten gizli', computer.__test.beginActivity('ping', {}), null);
  {
    const params = { x: 7, y: 8, button: 'right', clicks: 2 };
    const entry = computer.__test.beginActivity('click', params);
    eq('geom: kayda yazıldı', entry.geom && entry.geom.x === 7 && entry.geom.y === 8, true);
    // Gösterim katmanı yürütmeyi KİRLETMEZ: parametre nesnesi değişmemeli.
    eq('geom: parametre nesnesi değişmez', Object.keys(params).length, 4);
    computer.__test.endActivity(entry, null);
    const dragged = computer.__test.beginActivity('drag', { x: 1, y: 2, tx: 3, ty: 4 });
    eq('geom: sürükleme kaydı', dragged.geom && dragged.geom.kind, 'drag');
    computer.__test.endActivity(dragged, null);
    // ZCode erişilebilirlik yolundan gelen geometri (4. argüman) parametreden
    // türetileni EZER: kutu bilgisi yalnız orada vardır.
    const hinted = computer.__test.beginActivity('uia_act', { index: 3 },
      { kind: 'element', x: 60, y: 40, rect: [40, 20, 40, 40], role: 'button', index: 3 });
    eq('geom: zcode ipucu öncelikli', hinted.geom && hinted.geom.kind, 'element');
    computer.__test.endActivity(hinted, null);
  }
  {
    const src = fs.readFileSync(path.join(appDir, 'providers', 'computer.js'), 'utf8');
    const runSig = /function run\(op, params, timeoutMs, geom\)/.test(src);
    const notSent = !/call\(op,\s*params,\s*(timeoutMs,\s*)?geom/.test(src);
    if (runSig && notSent) ok('geom: yardımcı sürece GÖNDERİLMEZ (yalnız gösterim)');
    else bad('geom: yardımcı sürece sızmış olabilir', 'run=' + runSig + ' notSent=' + notSent);
  }

  // ── panel işaret katmanı (renderer/computer.js, SAF kısım) ───────────────
  // Kare üzerindeki işaretin konumu, ajanın verdiği EKRAN koordinatından
  // türetilir. Bu eşleme yanlışsa panel yanlış yeri gösterir — yani kullanıcı
  // "ajan buraya tıkladı" diye YANLIŞ bir yere bakar.
  {
    const panel = require(path.join(appDir, 'renderer', 'computer.js'));
    const reg = { x: -1920, y: 0, width: 3840, height: 1080 };
    const mid = panel.mapPoint({ x: 0, y: 540 }, reg);
    eq('panel: ekran ortası → kare ortası',
      Math.round(mid.xPct) + ',' + Math.round(mid.yPct), '50,50');
    eq('panel: bölge içi nokta', mid.inside, true);
    const far = panel.mapPoint({ x: -2400, y: 540 }, reg);
    eq('panel: sol monitör dışı "dışarıda" der', far.inside === false && far.dx, -1);
    eq('panel: dışarıdaki nokta kenara yaslanır', panel.clampToRegion({ x: -2400, y: 540 }, reg).x, -1920);
    eq('panel: kökensiz bölgede yüzde', Math.round(panel.mapPoint({ x: 25, y: 50 }, { width: 100, height: 100 }).yPct), 50);
    eq('panel: bozuk bölge → ok:false', panel.mapPoint({ x: 1, y: 1 }, { width: 0, height: 0 }).ok, false);

    const rows = [
      { seq: 1, op: 'click', geom: { kind: 'point', x: -1900, y: 100, act: 'click', button: 'left', clicks: 1 } },
      { seq: 2, op: 'left_click', geom: { kind: 'element', x: 0, y: 60, rect: [-20, 40, 40, 40], role: 'button', index: 3 } },
    ];
    const marks = panel.marksFor(rows, reg);
    eq('panel: iki nokta işareti', marks.points.length, 2);
    eq('panel: son nokta en yeni eylem', marks.points[marks.points.length - 1].seq, 2);
    eq('panel: öğe kutusu taşınır', marks.rects[0].w, 40);
    eq('panel: öğe kutusu rolü', marks.rects[0].role, 'button');
    eq('panel: içerideyken dışarı oku YOK', marks.outside, null);
    const outMarks = panel.marksFor([{ seq: 9, op: 'click', geom: { kind: 'point', x: 3000, y: 20 } }], reg);
    eq('panel: dışarıdaki nokta kenar oku üretir', outMarks.outside && outMarks.outside.ex, 1920);
    eq('panel: dışarı oku yönü sağ', outMarks.outside && outMarks.outside.dx, 1);
    eq('panel: geom yoksa işaret yok', panel.marksFor([{ seq: 1, op: 'type' }], reg).points.length, 0);
    // Sürükleme TEK işaret üretir: çizgi zaten başlangıcı gösterir. Ayrıca
    // nokta olarak da eklenince aynı yerde hem halka hem koordinat etiketi
    // çıkıyor ve sahneyi kaplıyordu (görsel incelemede yakalandı).
    const dm = panel.marksFor([{ seq: 1, op: 'drag', geom: { kind: 'drag', from: { x: 1, y: 2 }, to: { x: 3, y: 4 } } }], reg);
    eq('panel: sürükleme çizgi olarak işaretlenir', dm.drags.length, 1);
    eq('panel: sürükleme AYRICA nokta üretmez', dm.points.length, 0);
  }

  // ref normalizasyonu
  eq('ref: "e7" → e7', computer.normalizeRef('e7'), 'e7');
  eq('ref: "7" → e7', computer.normalizeRef('7'), 'e7');
  eq('ref: " E07 " → e7', computer.normalizeRef(' E07 '), 'e7');
  eq('ref: "abc" → boş', computer.normalizeRef('abc'), '');
  eq('ref: null → boş', computer.normalizeRef(null), '');

  // imza (sig) ayrıştırma + fark
  const emit = (hash, mean, bytes) => hash + ',' + mean + ',' + Buffer.from(bytes).toString('hex');
  const flat = new Array(256).fill(120);
  const sigA = computer.parseSig(emit('0011223344556677', 120, flat));
  if (sigA && sigA.hash === '0011223344556677' && sigA.blocks.length === 256) ok('imza: geçerli imza ayrıştırıldı');
  else bad('imza: geçerli imza ayrıştırılamadı', JSON.stringify(sigA && sigA.hash));
  eq('imza: bozuk metin → null', computer.parseSig('bozuk'), null);
  eq('imza: eksik blok → null', computer.parseSig('0011223344556677,10'), null);
  eq('imza: kısa hash → null', computer.parseSig(emit('0011', 10, flat)), null);
  eq('imza: hamming aynı', computer.hammingHex('0011223344556677', '0011223344556677'), 0);
  eq('imza: hamming tek bit', computer.hammingHex('0011223344556677', '0011223344556676'), 1);
  const same = computer.diffState(sigA, sigA);
  eq('imza: aynı kare değişmedi', same.changed, false);
  const bumped = flat.slice();
  for (let i = 0; i < 40; i++) bumped[i * 3] = 200;
  const sigB = computer.parseSig(emit('ffeeddccbbaa9988', 150, bumped));
  const diff = computer.diffState(sigA, sigB);
  eq('imza: değişen kare yakalandı', diff.changed, true);
  if (diff.ratio > 0 && diff.ratio <= 1) ok(`imza: değişen blok oranı ölçüldü (%${Math.round(diff.ratio * 100)})`);
  else bad('imza: oran aralık dışı', String(diff.ratio));
  // Tek bir blok değişimi %0,5 eşiğinin ALTINDA kalır: gürültü "değişti" sanılmasın.
  const one = flat.slice();
  one[0] = 220;
  const sigOne = computer.parseSig(emit('0011223344556677', 121, one));
  eq('imza: tek blok eşik altı (gürültü)', computer.diffState(sigA, sigOne).changed, false);
}

// ── 9) yardımcı betik bütünlüğü (statik kaynak denetimi) ──────────────────
// C3'ün 36 KAT hız kazancı ölçüme dayanır: GetSupportedPatterns() ilk çağrıda
// 8248 ms, onu atlayınca 229 ms. Bu yüzden numaralandırmada desen sorgusu
// YASAK — birinin "iyileştirme" diye geri koyması kapıya takılır.
{
  const src = fs.readFileSync(path.join(appDir, 'providers', 'computer.js'), 'utf8');
  const has = (s) => src.includes(s);
  if (has('class RemonaUia')) ok('yardımcı: UIA okuyucusu gömülü');
  else bad('yardımcı: RemonaUia yok');
  if (has('class RemonaVision')) ok('yardımcı: imza + işaretleme sınıfı gömülü');
  else bad('yardımcı: RemonaVision yok');
  // Unicode yazma: vk==0 yolunda KEYEVENTF_UNICODE ŞART. Bayrak düşerse
  // SendInput wVk=0 görür ve tüm type/type_text sessizce hiçbir şey yazmaz.
  if (/if \(vk == 0\) flags \|= UNICODE;/.test(src) && /static void TypeText/.test(src)) {
    ok('yardımcı: Unicode yazma KEYEVENTF_UNICODE bayrağını kullanıyor');
  } else {
    bad('yardımcı: Unicode yazma bayrağı eksik (type sessizce no-op olur)');
  }
  // Yalnız KOD satırlarına bak: ölçüm notu (yorum) bu adı bilerek anar, onu
  // yasaklamak ölçümü belgeleyen satırı da silmeye zorlardı.
  const codeHits = src.split(/\r?\n/).filter((ln) => {
    const s = ln.trim();
    if (s.startsWith('//') || s.startsWith('*') || s.startsWith('/*')) return false;
    return ln.includes('GetSupportedPatterns');
  });
  if (codeHits.length) bad('yardımcı: GetSupportedPatterns geri gelmiş (ölçülen 36× yavaşlık)');
  else ok('yardımcı: numaralandırmada desen sorgusu YOK (ölçülen hız korunuyor)');
  if (has('SetProcessDpiAwarenessContext')) ok('yardımcı: Per-Monitor-V2 DPI bildirimi var');
  else bad('yardımcı: Per-Monitor-V2 DPI bildirimi yok');
  if (has('GetDpiForMonitor')) ok('yardımcı: monitör başına DPI ölçülüyor');
  else bad('yardımcı: monitör DPI ölçümü yok');
  for (const op of ['"uia"', '"sig"', '"shot_mark"']) {
    if (has(op + ' {')) ok('yardımcı: ' + op + ' op yönlendirmesi var');
    else bad('yardımcı: ' + op + ' op yönlendirmesi yok');
  }
  // UIA bloğu OPSİYONEL olmalı: yüklenemezse yardımcı süreç ölmemeli.
  if (/uiaOk = \$false/.test(src) && /catch \{ \$script:uiaOk = \$false \}/.test(src)) ok('yardımcı: UIA yüklenemezse süreç sağ kalır');
  else bad('yardımcı: UIA için koruma (uiaOk) eksik');
}

// ── 10) şema ↔ yürütücü ↔ izin birebirliği (C1) ───────────────────────────
// Ajanın görebildiği eylem kümesi, yürütücünün EYLEM ÜRETEN kümesi ve izin
// kapısı AYNI olmalıdır. Yeni bir eylem şemaya eklenip eylem-üreten kümesine
// yazılmazsa izin SORULMADAN çalışır — sessiz güvenlik açığı budur.
{
  const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  const permSrc = fs.readFileSync(path.join(appDir, 'providers', 'permission.js'), 'utf8');

  const enumMatch = /enum:\s*\[([^\]]*'screen_info'[^\]]*)\]/.exec(agentSrc);
  const schemaOps = enumMatch
    ? Array.from(enumMatch[1].matchAll(/'([a-z_]+)'/g), (m) => m[1])
    : [];
  const actMatch = /COMPUTER_ACTUATING\s*=\s*new Set\(\[([^\]]*)\]\)/.exec(agentSrc);
  const acting = actMatch ? Array.from(actMatch[1].matchAll(/'([a-z_]+)'/g), (m) => m[1]) : [];

  if (schemaOps.length >= 15) ok(`şema: ${schemaOps.length} eylem modelin görüşünde`);
  else bad('şema: eylem listesi okunamadı', String(schemaOps.length));
  if (new Set(schemaOps).size === schemaOps.length) ok('şema: yinelenen eylem yok');
  else bad('şema: yinelenen eylem var');

  // Okuma eylemleri: ne yaptıkları kendi çıktısında görünür, izin sormazlar.
  const READ_OPS = ['list_apps', 'list_windows', 'get_app_state', 'request_access',
    'stop_computer_control', 'screen_info', 'screenshot', 'clipboard_get',
    // Codex (sky) okuma araçları: ikisi de uygulamaya giriş GÖNDERMEZ.
    'get_window', 'get_window_state'];
  const unknownActing = acting.filter((op) => !schemaOps.includes(op));
  if (unknownActing.length === 0) ok('izin: eylem üretenlerin hepsi şemada');
  else bad('izin: şemada olmayan eylem üreten op', unknownActing.join(', '));
  const readInActing = acting.filter((op) => READ_OPS.includes(op));
  if (readInActing.length === 0) ok('izin: okuma eylemleri "eylem üreten" sayılmıyor');
  else bad('izin: okuma eylemi yanlışlıkla eylem üreten sayılmış', readInActing.join(', '));
  const unclassified = schemaOps.filter((op) => !acting.includes(op) && !READ_OPS.includes(op));
  if (unclassified.length === 0) ok('izin: şemadaki her eylem sınıflandırılmış (eylem ya da okuma)');
  else bad('izin: sınıflandırılmamış eylem (izinsiz çalışır)', unclassified.join(', '));

  // Yeni yürütücü yetenekleri henüz şemada değilse bu bir EKSİK olarak bildirilir
  // (sessizce yok sayılmaz): model onları göremez, dolayısıyla kullanamaz.
  const NOT_YET_EXPOSED = ['elements', 'sig'];
  const exposed = NOT_YET_EXPOSED.filter((op) => schemaOps.includes(op));
  if (exposed.length === NOT_YET_EXPOSED.length) ok('şema: elements/sig modele açık');
  else console.log('  --  şema: ' + NOT_YET_EXPOSED.filter((op) => !schemaOps.includes(op)).join(', ') +
    ' henüz modele açık değil (yürütücüde hazır; saysal sonraki adım)');

  // İzin kapısı: masaüstü eylemi 'ask', okuma 'allow' olmalı.
  if (/\{\s*action:\s*'computer',\s*resource:\s*'\*',\s*effect:\s*'ask'\s*\}/.test(permSrc)) ok('izin: masaüstü eylemleri "ask" kapısında');
  else bad('izin: masaüstü "ask" kuralı bulunamadı');
  if (/\{\s*action:\s*'computer',\s*resource:\s*'read',\s*effect:\s*'allow'\s*\}/.test(permSrc)) ok('izin: masaüstü okuma "allow" kapısında');
  else bad('izin: masaüstü okuma kuralı bulunamadı');
}

// ── 10b) ZCode Computer Use yüzeyi (birebir sözleşme) ─────────────────────
// Kaynak: zcode-cua-plugin (Apache-2.0). Model yüzeyi 14 aracın TAMAMINI
// görmeli; erişilebilirlik-önce öğretisi araç metninde olmalı; yürütücü
// `zcode(method, args)` girişini ve okuma kümesini dışa vermeli.
{
  const agentSrc = fs.readFileSync(path.join(appDir, 'providers', 'agent.js'), 'utf8');
  const ZTOOLS = ['list_apps', 'list_windows', 'get_app_state', 'left_click', 'left_click_drag',
    'scroll', 'type', 'set_value', 'select_text', 'key', 'perform_action', 'paste',
    'request_access', 'stop_computer_control'];
  const enumMatch = /enum:\s*\[([\s\S]*?'stop_computer_control'[\s\S]*?)\]/.exec(agentSrc);
  const ops = enumMatch ? Array.from(enumMatch[1].matchAll(/'([a-z_]+)'/g), (m) => m[1]) : [];
  const missing = ZTOOLS.filter((op) => !ops.includes(op));
  if (!missing.length) ok(`zcode: 14 araç şemada (${ZTOOLS.length}/${ZTOOLS.length})`);
  else bad('zcode: şemada eksik araç', missing.join(', '));
  if (/ACCESSIBILITY FIRST/.test(agentSrc) && /action_sent/.test(agentSrc)) ok('zcode: erişilebilirlik-önce + action_sent sözleşmesi araç metninde');
  else bad('zcode: araç metni ZCode sözleşmesini taşımıyor');
  const cSrc = fs.readFileSync(path.join(appDir, 'providers', 'computer.js'), 'utf8');
  for (const op of ['WindowsAll', 'WalkEx', 'static string Act', 'ActionsForRole']) {
    if (cSrc.includes(op)) ok('zcode: yardımcı ' + op + ' gömülü');
    else bad('zcode: yardımcı ' + op + ' yok');
  }
  for (const op of ['"windows_all"', '"uia_ex"', '"uia_act"', '"foreground_pid"', '"focus_handle"', '"hold"', '"paste"']) {
    if (cSrc.includes(op + ' {')) ok('zcode: ' + op + ' op yönlendirmesi var');
    else bad('zcode: ' + op + ' op yönlendirmesi yok');
  }
}

// ── 11) canlı: elements / ref / işaretli kare sözleşmesi ──────────────────
if (live && computer.IS_WIN) {
  const desk = computer.createComputer({});
  try {
    const info = await desk.screenInfo();
    const mon = info.screen.monitors[0] || {};
    if (Number.isFinite(mon.dpi) && mon.dpi >= 96) ok(`dpi: monitör ${mon.dpi} dpi (%${Math.round((mon.scale || 1) * 100)})`);
    else console.log('  --  dpi: monitör DPI raporlanmadı (eski Windows olabilir)');

    const tree = await desk.elements({ scope: 'all', limit: 40 });
    if (Array.isArray(tree.items) && tree.items.length > 0) {
      ok(`elements: ${tree.items.length} öğe, ${tree.visited} düğüm gezildi, ${tree.ms} ms`);
      const first = tree.items[0];
      const shapeOk = first && typeof first.ref === 'string' && Array.isArray(first.rect)
        && first.rect.length === 4 && first.rect.every((v) => Number.isFinite(v))
        && typeof first.role === 'string' && typeof first.password === 'boolean';
      if (shapeOk) ok('elements: ref + rect + rol + parola bayrağı biçimi doğru');
      else bad('elements: öğe biçimi bozuk', JSON.stringify(first).slice(0, 160));
      const negative = tree.items.filter((it) => it.rect[2] < 0 || it.rect[3] < 0);
      if (negative.length === 0) ok('elements: negatif genişlik/yükseklik yok');
      else bad('elements: negatif dikdörtgen', String(negative.length));
      if (tree.ms < 2500) ok(`elements: gecikme kabul edilebilir (${tree.ms} ms / ${tree.visited} düğüm)`);
      else console.log(`  --  elements yavaş: ${tree.ms} ms (ilk çağrı UIA başlatması olabilir)`);
    } else {
      console.log('  --  elements: görünür pencere yok (headless oturum) — ref sınamaları atlandı');
    }

    // ref → bayat
    if (tree.items && tree.items.length > 0) {
      const anyRef = tree.items[0].ref;
      const r = computer.__test.resolveRef(anyRef);
      if (r && Number.isFinite(r.cx) && Number.isFinite(r.cy)) ok(`ref: ${anyRef} merkeze çözüldü (${r.cx},${r.cy})`);
      else bad('ref: merkez hesaplanamadı', JSON.stringify(r));
      computer.__test.bumpRefs();
      let stale = '';
      try { computer.__test.resolveRef(anyRef); } catch (e) { stale = e.message; }
      if (/bayat/.test(stale)) ok('ref: eylemden sonra bayat ref REDDEDİLDİ');
      else bad('ref: bayat ref kabul edildi', stale || '(hata yok)');
      let missing = '';
      try { computer.__test.resolveRef('e999'); } catch (e) { missing = e.message; }
      if (/yok/.test(missing)) ok('ref: hiç görülmemiş ref "yok" diyor (bayattan ayrı)');
      else bad('ref: bilinmeyen ref ayrımı kayboldu', missing || '(hata yok)');
    }

    // çerçeve + işaretli kare
    await desk.elements({ scope: 'foreground', limit: 40 });
    const scaled = await desk.capture({ scale: 'auto', format: 'jpeg', quality: 60 });
    if (scaled.frame && scaled.frame.scale > 0 && scaled.frame.scale <= 1) {
      ok(`çerçeve: kare %${Math.round(scaled.frame.scale * 100)} (${scaled.width}x${scaled.height})`);
      if (scaled.width === scaled.frame.w && scaled.height === scaled.frame.h) ok('çerçeve: dönen boyut frame ile tutarlı');
      else bad('çerçeve: boyut/frame tutarsız', `${scaled.width}x${scaled.height} vs ${scaled.frame.w}x${scaled.frame.h}`);
    } else bad('çerçeve: scale auto geçersiz', JSON.stringify(scaled.frame));

    const marked = await desk.capture({ scale: 'auto', mark: true, format: 'png' });
    if (typeof marked.marked === 'number' && marked.marked > 0) ok(`işaret: ${marked.marked} numaralı kutu çizildi (ref ${marked.refs})`);
    else console.log('  --  işaret: çizilecek kutu yok (ön planda pencere öğesi bulunamadı)');
    // signature() PARSE EDİLMİŞ nesne döndürür; parseSig yalnız ham metin içindir
    // (bir kez daha çağırmak nesneyi metne çevirip null üretiyordu).
    const sig = await desk.signature();
    if (sig && sig.hash) ok(`imza: canlı imza okundu (${sig.hash})`);
    else bad('imza: canlı imza ayrıştırılamadı', JSON.stringify(sig).slice(0, 80));
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/ekran yakalanamadı|masaüstü pikselleri okunamadı/.test(msg)) {
      console.log('  --  canlı elements/işaret: oturum pikselleri okuyamıyor (çevresel kısıt)');
    } else bad('canlı elements/işaret', msg.slice(0, 180));
  } finally {
    desk.stop();
  }
} else if (live) {
  console.log('  --  canlı elements sınaması atlandı (yalnız Windows)');
}

// ── 10) zoom (C9): bölge büyütme — çerçeveyi KAYDIRMAZ ────────────────────
{
  // Hedef boyut: küçük bölge büyür, hedef tavanı aşılmaz.
  const t1 = computer.zoomTargetSize(200, 120);
  eq('zoom: 200x120 → 1280x768 (x6.4)', `${t1.width}x${t1.height}`, '1280x768');
  eq('zoom: büyütme oranı bildirilir', Math.round(t1.zoom * 10) / 10, 6.4);
  const t2 = computer.zoomTargetSize(100, 50);
  if (t2.width <= 1366 && t2.height <= 768 && t2.zoom > 10) {
    ok(`zoom: geniş bölge hedefe sığıyor (${t2.width}x${t2.height}, x${Math.round(t2.zoom)})`);
  } else bad('zoom: geniş bölge hedefi aştı', `${t2.width}x${t2.height} x${t2.zoom}`);

  // Hiçbir oran SEÇİLEN HEDEFİ aşmamalı (taşma = model var olmayan satırı okur).
  // Sabit 768 sınırı yanlış olurdu: 1280x800 de meşru bir hedef boyuttur.
  let over = 0;
  let worst = '';
  for (let w = 40; w <= 3000; w += 37) {
    const z = computer.zoomTargetSize(w, Math.round(w * 0.6));
    if (z.width > z.target[0] || z.height > z.target[1]) {
      over++;
      worst = w + ' -> ' + z.width + 'x' + z.height + ' / ' + z.target.join('x');
    }
  }
  eq('zoom: seçilen hedef hiçbir oranda aşılmıyor', over, 0);
  if (over) bad('zoom: hedefi aşan oran', worst);
  let threw = false;
  try { computer.zoomTargetSize(0, 0); } catch { threw = true; }
  eq('zoom: geçersiz boyut net hata', threw, true);

  // Bölge normalleştirme: ters köşeler, w/h kısayolu, kırpma.
  const r1 = computer.normalizeZoom([300, 220, 100, 100], { width: 1920, height: 1200 }, 'screen', 1);
  eq('zoom: ters köşeler düzeltildi', `${r1.x},${r1.y},${r1.width},${r1.height}`, '100,100,200,120');
  const r2 = computer.normalizeZoom({ x: 100, y: 100, w: 200, h: 120 }, { width: 1920, height: 1200 }, 'screen', 1);
  eq('zoom: {x,y,w,h} kabul edildi', `${r2.x},${r2.y},${r2.width},${r2.height}`, '100,100,200,120');
  const r3 = computer.normalizeZoom([100, 100, 300, 220], { width: 1920, height: 1200 }, 'shot', 0.5);
  eq('zoom: shot çerçevesi fiziksel piksele çevrildi', `${r3.x},${r3.y},${r3.width},${r3.height}`, '200,200,400,240');
  const r4 = computer.normalizeZoom([1880, 1160, 3000, 3000], { width: 1920, height: 1200 }, 'screen', 1);
  eq('zoom: ekran dışı kırpıldı', `${r4.x},${r4.y},${r4.width},${r4.height}`, '1880,1160,40,40');
  let small = false;
  try { computer.normalizeZoom([5, 5, 8, 8], { width: 1920, height: 1200 }, 'screen', 1); } catch { small = true; }
  eq('zoom: çok küçük bölge reddedildi', small, true);
  let noScale = false;
  try { computer.normalizeZoom([10, 10, 60, 60], { width: 1920, height: 1200 }, 'shot', 0); } catch { noScale = true; }
  eq('zoom: shot çerçevesi ölçeksiz reddedildi', noScale, true);

  // DEĞİŞMEZ: zoom yeni bir koordinat çerçevesi kurmaz. Metot gövdesi
  // state.frame'e YAZMAMALI; yazarsa sonraki tıklama yanlış çerçeveye düşer.
  const srcAll = fs.readFileSync(path.join(appDir, 'providers', 'computer.js'), 'utf8');
  const zi = srcAll.indexOf('async zoom(region');
  if (zi < 0) bad('zoom: metot bulunamadı');
  else {
    const ci = srcAll.indexOf('async capture(opts = {})', zi);
    const body = ci > zi ? srcAll.slice(zi, ci) : '';
    if (/state\.frame\s*=/.test(body)) bad('zoom: çerçeveyi değiştiriyor (yasak)', 'state.frame ataması var');
    else ok('zoom: çerçeveyi değiştirmiyor (değişmez korunuyor)');
    if (/YALNIZ okumak|çerçevesinde verilir/.test(body)) ok('zoom: kullanıcıya çerçeve kuralını söylüyor');
    else bad('zoom: çerçeve kuralı metinde yok');
  }

  // Yardımcı tarafı: yakalama + ölçekleme gerçekten var mı.
  if (srcAll.includes('public static string GrabScaled(')) ok('zoom: yardımcı GrabScaled gömülü');
  else bad('zoom: GrabScaled yok');
  if (srcAll.includes('"shot_zoom" {')) ok('zoom: yardımcı "shot_zoom" op yönlendirmesi var');
  else bad('zoom: "shot_zoom" op yönlendirmesi yok');
  // İki kodlayıcı BİLEREK ayrı: RemonaShot ve RemonaVision farklı 'Add-Type'
  // birimleri. Çapraz çağrı dinamik derlenmiş assembly'ye referans ister ve
  // PS 5.1'de kırılgan; ikisi de kalite parametresini aynı yerden alıyor.
  eq('zoom: kodlayıcı sayısı bilinen 2 (ayrı derleme birimi)', srcAll.split('Convert.ToBase64String(ms.ToArray())').length - 1, 2);
  eq('zoom: her iki kodlayıcı da jpeg kalitesini kullanıyor', srcAll.split('Encoder.Quality').length - 1, 2);
}

// ── 11) pencere yakalama + monitor (C11b) ────────────────────────────────
// Gerekçe: örtük pencerenin içeriği ekran kopyasıyla OKUNAMAZ; PrintWindow
// pencereyi kendi bağlamında çizer. Sessiz siyah kare dönmek yasak — başarısızsa
// ekran kopyasına düşer ve bunu SÖYLER.
{
  const src = fs.readFileSync(path.join(appDir, 'providers', 'computer.js'), 'utf8');
  const has = (s) => src.includes(s);

  if (has('public static string GrabWindow(')) ok('pencere: yardımcı GrabWindow gömülü');
  else bad('pencere: GrabWindow yok');
  if (has('PrintWindow(h, hdc, 2)')) ok('pencere: PW_RENDERFULLCONTENT (2) ile çiziliyor');
  else bad('pencere: PrintWindow bayrağı yok (DirectComposition pencereler boş çıkar)');
  if (has('public static string WindowRect(')) ok('pencere: konum okuyucusu gömülü');
  else bad('pencere: WindowRect yok');

  for (const op of ['"shot_window" {', '"window_rect" {', '"find_window" {']) {
    if (has(op)) ok('pencere: ' + op.slice(0, -2) + ' op yönlendirmesi var');
    else bad('pencere: ' + op + ' op yönlendirmesi yok');
  }

  // capture() hedefi ayırmalı; monitor:N tek ekranı almalı.
  if (/target === 'window'\)\s*return await this\.captureWindow\(o\)/.test(src)) {
    ok('pencere: capture() target:"window" dalını ayırıyor');
  } else bad('pencere: capture() pencere dalı yok');
  if (/monIdx\s*>=\s*0/.test(src) && /info\.screen\.monitors/.test(src)) {
    ok('pencere: monitor:N tek monitörü alıyor');
  } else bad('pencere: monitor dalı yok');

  // Pencere karesi koordinat çerçevesi DEĞİL: state.frame'e yazmamalı.
  const wi = src.indexOf('async captureWindow(o)');
  if (wi < 0) bad('pencere: captureWindow bulunamadı');
  else {
    const end = src.indexOf('    // capture - ekranı PNG/JPEG', wi);
    const body = end > wi ? src.slice(wi, end) : '';
    if (/state\.frame\s*=/.test(body)) bad('pencere: çerçeveyi değiştiriyor (yasak)');
    else ok('pencere: koordinat çerçevesi kurmuyor');
    if (/açık pencereler/.test(body)) ok('pencere: bulunamayınca açık pencereleri sayıyor');
    else bad('pencere: pencere bulunamadı hatası kör (liste yok)');
    if (/PrintWindow başarısız/.test(body)) ok('pencere: ekran kopyasına düşerken SEBEBİ söylüyor');
    else bad('pencere: sessiz geri düşüş (sebep yok)');
  }
}

console.log(failures ? `\nFAIL — ${failures}/${checks} kontrol başarısız` : `\nPASS (${checks}/${checks})`);
// process.exit() yerine çıkış kodu: yardımcı PowerShell süreci kapanırken
// zorla çıkmak Windows'ta libuv assertion tetikliyor. `stop()` zaten çağrıldı.
process.exitCode = failures ? 1 : 0;