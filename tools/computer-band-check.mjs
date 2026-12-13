#!/usr/bin/env node
// computer-band-check — "bilgisayar kontrol ediliyor" YÜZEYİNİN uçtan uca
// kanıtı (Electron + CDP).
//
// computer-live-check saf mantığı sınar; bu kapı "gerçekten ekranda beliriyor
// mu, gerçekten tıklanıyor mu, gerçek IPC'ye bağlı mı" sorusunu yanıtlar:
//   1) modül yükleniyor ve bant/panel DOM'u kuruluyor
//   2) GERÇEK computer:setEnabled IPC'si bantı görünür kılıyor
//   3) canlı eylem durumunda bant tam olarak "Bilgisayar kontrol ediliyor"
//      yazısını, eylem ayrıntısını ve geçen süreyi gösteriyor
//   4) "Ayrıntı" paneli açılıyor, eylem satırlarını çiziyor
//   5) "Durdur" GERÇEK tıklaması computer:panic IPC'sini çağırıyor, bant
//      "durduruldu" durumuna geçiyor, rozet kapanıyor
//   6) ayrıntı paneli "süre" sayacı ilerletiyor (nabız)
//   7) renderer'da istisna yok
//
// NOT: Bu kapı masaüstünü OYNATMAZ — yalnız durum/IPC/DOM yüzeyini sınar.
// (Fare/klavye sınaması tools/computer-check.mjs'te; o da bilerek yazmaz.)
//
// Kullanım: node tools/computer-band-check.mjs
//          COMPUTER_BAND_PORT=9377   (CDP portu — paralel denetimlerde çakışmasın)
'use strict';

import fs from 'node:fs';
import path from 'node:path';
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
const PORT = Number(process.env.COMPUTER_BAND_PORT) || 9377;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const ok = (n, extra = '') => results.push({ name: n, pass: true, extra });
const bad = (n, extra = '') => results.push({ name: n, pass: false, extra });

// Uygulama günlüğü: Electron alt sürecinin stdout/stderr'ı DEĞİL, uygulamanın
// kendi günlük dosyası. Hata teşhisi buradan yapılır.
function appLogTail(userDataDir, lines = 25) {
  const dir = path.join(userDataDir, 'remona-desktop', 'logs');
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.log')).sort();
    if (!files.length) return '(günlük yok)';
    const txt = fs.readFileSync(path.join(dir, files[files.length - 1]), 'utf8');
    return txt.split(/\r?\n/).slice(-lines).join('\n');
  } catch (e) { return '(günlük okunamadı: ' + e.message + ')'; }
}

const tmp = mkdtemp('remona-computer-band-');
const userDataDir = path.join(tmp, 'userData');
fs.mkdirSync(userDataDir, { recursive: true });

const child = spawn(electronPath, ['.', `--remote-debugging-port=${PORT}`], {
  cwd: appDir,
  env: { ...process.env, REMONA_UI_SURFACE: 'classic', REMONA_USER_DATA: userDataDir },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let procOut = '';
child.stdout.on('data', (d) => { procOut += String(d); });
child.stderr.on('data', (d) => { procOut += String(d); });

let page = null;
const findDeadline = Date.now() + 45000;
while (Date.now() < findDeadline && !page) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
    page = list.find((t) => t.type === 'page' && String(t.url || '').includes('index.html'));
    if (!page) page = list.find((t) => t.type === 'page' && String(t.url || '').startsWith('file://'));
  } catch { /* henüz açılmadı */ }
  if (!page) await sleep(150);
}
if (!page) {
  console.log('FAIL — CDP sayfası açılmadı');
  console.log('--- süreç çıktısı ---\n' + procOut.slice(-1500));
  console.log('--- uygulama günlüğü ---\n' + appLogTail(userDataDir));
  try { child.kill('SIGKILL'); } catch { /* yoksay */ }
  process.exitCode = 1;
} else {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket yok')), { once: true });
  });
  let msgId = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (m) => {
    let msg;
    try { msg = JSON.parse(m.data); } catch { return; }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails || {};
      const t = String((d.exception && (d.exception.description || d.exception.value)) || d.text || '');
      if (t.indexOf('favicon') < 0) pageErrors.push(t.slice(0, 200));
    }
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); reject(new Error('CDP zaman aşımı: ' + method)); }
    }, 30000);
  });
  await send('Runtime.enable');
  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval hatası: ' + JSON.stringify(r.exceptionDetails).slice(0, 260));
    return r.result && r.result.value;
  };
  const waitFor = async (expr, timeout = 20000) => {
    const end = Date.now() + timeout;
    for (;;) {
      let v = false;
      try { v = await ev(expr); } catch { /* değerlendirilemedi, tekrar dene */ }
      if (v) return v;
      if (Date.now() > end) return false;
      await sleep(200);
    }
  };

  // ── 1) açılış + modül ────────────────────────────────────────────────────
  const booted = await waitFor('document.readyState === "complete" && document.querySelector("#boot") && document.querySelector("#boot").hidden === true', 40000);
  if (booted) ok('uygulama açıldı (yükleme perdesi kapandı)');
  else bad('uygulama açıldı (yükleme perdesi kapandı)', appLogTail(userDataDir, 8));
  // Bu kapı bant metinlerini KAYNAK DİLDE (Türkçe) doğrular. Uygulamanın
  // varsayılan dili artık İngilizce olduğu için önce Türkçeye sabitle:
  // aksi hâlde doğru çalışan çeviri "yanlış metin" gibi görünür.
  await ev('window.RemonaI18N && typeof window.RemonaI18N.setLang === "function" ? (window.RemonaI18N.setLang("tr"), true) : false');
  await sleep(150);

  const hasModule = await ev('!!window.RemonaComputer && typeof window.RemonaComputer.init === "function"');
  if (hasModule) ok('bilgisayar modülü yüklendi (window.RemonaComputer)');
  else bad('bilgisayar modülü yüklendi (window.RemonaComputer)');

  const hasBridge = await ev('!!window.remona && typeof window.remona.computerStatus === "function" && typeof window.remona.computerPanic === "function"');
  if (hasBridge) ok('köprü yüzeyleri hazır (computerStatus/computerPanic)');
  else bad('köprü yüzeyleri hazır (computerStatus/computerPanic)');

  const mounted = await ev('!!document.querySelector(".cv-band") && !!document.querySelector(".cv-panel")');
  if (mounted) ok('bant ve panel DOM\'a kuruldu');
  else bad('bant ve panel DOM\'a kuruldu');

  // ── 2) GERÇEK IPC ile kapıyı aç: bant görünür olmalı ────────────────────
  const opened = await ev('window.remona.computerSetEnabled(true).then((s) => !!s && s.enabled === true)');
  if (opened) ok('GERÇEK computer:setEnabled(true) kapıyı açtı');
  else bad('GERÇEK computer:setEnabled(true) kapıyı açtı');

  const bandVisible = await waitFor('(() => { const b = document.querySelector(".cv-band"); return !!(b && !b.hidden); })()', 15000);
  if (bandVisible) ok('kapı açılınca bant görünür oldu');
  else bad('kapı açılınca bant görünür oldu');

  const idleText = await ev('document.querySelector(".cv-title").textContent');
  if (idleText === 'Bilgisayar kullanımı açık') ok('açık durumda bant "Bilgisayar kullanımı açık" diyor');
  else bad('açık durumda bant "Bilgisayar kullanımı açık" diyor', String(idleText));

  // ── 3) canlı eylem: tam istenen yazı ─────────────────────────────────────
  // Durum, ana sürecin yayınladığı olayın renderer'daki karşılığıdır
  // (RemonaComputer.onActivity → setStatus yolu). Masaüstü oynatılmadan
  // bant metninin DOĞRU olduğu kanıtlanır.
  await ev(`window.RemonaComputer.setStatus({
    supported: true, enabled: true, revoked: false, count: 1,
    active: { type: 'activity', seq: 1, op: 'click', phase: 'start',
              label: 'Tıklama', detail: 'sol ×1 @(10, 20)', at: Date.now() - 900 }
  })`);
  await sleep(350);
  const liveTitle = await ev('document.querySelector(".cv-title").textContent');
  if (liveTitle === 'Bilgisayar kontrol ediliyor') ok('canlı eylemde bant "Bilgisayar kontrol ediliyor" yazısını basıyor');
  else bad('canlı eylemde bant "Bilgisayar kontrol ediliyor" yazısını basıyor', String(liveTitle));

  const liveDetail = await ev('document.querySelector(".cv-detail").textContent');
  if (liveDetail === 'Tıklama — sol ×1 @(10, 20)') ok('canlı eylem ayrıntısı yüzeye işliyor');
  else bad('canlı eylem ayrıntısı yüzeye işliyor', String(liveDetail));

  const liveMode = await ev('document.querySelector(".cv-band").className');
  if (liveMode.indexOf('cv-live') >= 0) ok('canlı sınıfı uygulandı (nabız)');
  else bad('canlı sınıfı uygulandı (nabız)', String(liveMode));

  const clock1 = await ev('document.querySelector(".cv-clock").textContent');
  await sleep(900);
  const clock2 = await ev('document.querySelector(".cv-clock").textContent');
  if (/\d\.\d sn/.test(clock1) && /\d\.\d sn/.test(clock2) && clock1 !== clock2) {
    ok('geçen süre sayacı ilerliyor (' + clock1 + ' → ' + clock2 + ')');
  } else {
    bad('geçen süre sayacı ilerliyor', clock1 + ' → ' + clock2);
  }

  const stopBtn = await ev('!!document.querySelector(".cv-band .cv-stop")');
  if (stopBtn) ok('bantta "Durdur" düğmesi var');
  else bad('bantta "Durdur" düğmesi var');

  // Katman kuralı: "Durdur" bir bildirim değil ACİL DENETİM aracıdır. Modal
  // maskesinin (--z-overlay) altında kalırsa, bir modal açıkken ajan masaüstünü
  // sürerken kullanıcı durdurma düğmesini GÖREMEZ. Ölçüm, gerçek bir
  // .modal-mask düğümü eklenip hesaplanmış z-index'ler karşılaştırılarak yapılır.
  const layering = await ev(`(() => {
    const z = (n) => Number(getComputedStyle(n).zIndex) || 0;
    const band = document.querySelector('.cv-band');
    const panel = document.querySelector('.cv-panel');
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    document.body.appendChild(mask);
    const out = { band: z(band), panel: z(panel), mask: z(mask) };
    mask.remove();
    return out;
  })()`);
  if (layering && layering.band > layering.mask && layering.panel > layering.mask) {
    ok('"Durdur" bandı modal maskesinin ÜSTÜNDE (' + layering.band + ' > ' + layering.mask + ')');
  } else {
    bad('"Durdur" bandı modal maskesinin ÜSTÜNDE', JSON.stringify(layering));
  }

  // ── 4) ayrıntı paneli: eylem satırları ───────────────────────────────────
  // seq 9001: uygulamanın kendi gerçek eylemleri (önizleme karesi) seq 1'den
  // başlar; çakışma olursa sentetik kaydı gerçek kayın üstüne yazardı.
  await ev(`window.RemonaComputer.onActivity({
    type: 'activity', seq: 9001, op: 'click', phase: 'done',
    label: 'Tıklama', detail: 'sol ×1 @(10, 20)', at: Date.now() - 900, ms: 42
  })`);
  await ev('document.querySelector(".cv-more").click()');
  await sleep(500);
  const panelOpen = await ev('(() => { const p = document.querySelector(".cv-panel"); return !!(p && !p.hidden); })()');
  if (panelOpen) ok('"Ayrıntı" paneli açıldı');
  else bad('"Ayrıntı" paneli açıldı');

  const rows = await ev('document.querySelectorAll(".cv-list .cv-row").length');
  if (rows >= 1) ok('panelde eylem satırı çizildi (' + rows + ')');
  else bad('panelde eylem satırı çizildi');

  // Satır listenin İÇİNDE aranır: panelde gerçek eylemler de var (önizleme
  // karesi gerçekten yakalandı) ve listenin sırası ona bağlıdır.
  const rowHit = await ev(`(() => {
    const rows = Array.from(document.querySelectorAll('.cv-list .cv-row'));
    const hit = rows.map((r) => r.textContent || '')
      .find((t) => t.indexOf('Tıklama') >= 0 && t.indexOf('42 ms') >= 0);
    return hit || '';
  })()`);
  if (rowHit) ok('satır eylem adını ve süreyi gösteriyor');
  else bad('satır eylem adını ve süreyi gösteriyor', 'satirlar: ' + rows + ' | eslesen yok');

  const countText = await ev('document.querySelector(".cv-p-count").textContent');
  if (/\d+ eylem/.test(countText)) ok('panel eylem sayacını gösteriyor ("' + countText + '")');
  else bad('panel eylem sayacını gösteriyor', countText);

  // ── 4b) kare üzerindeki İŞARET KATMANI (konumlandırma) ───────────────────
  // Sentetik geometri: kare sanal ekranın tamamı ve kökeni NEGATİF (-1920).
  // Çift monitör kurulumu beklemeden, kökenli dönüşümün doğru olduğu ve
  // işaretin GÖRÜNTÜDE tam o yere düştüğü kanıtlanır. Bütün okumalar TEK
  // değerlendirmede yapılır: araya giren bir IPC yanıtı sentetik kareyi
  // değiştiremez.
  const DATAURL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const PREVIEW = {
    ok: true, dataUrl: DATAURL,
    width: 3840, height: 1080, imageWidth: 960, imageHeight: 270,
    region: { x: -1920, y: 0, width: 3840, height: 1080 }, scale: 0.25,
    monitors: [
      { name: 'DISPLAY2', x: -1920, y: 0, width: 1920, height: 1080, primary: false, dpi: 96, scale: 1 },
      { name: 'DISPLAY1', x: 0, y: 0, width: 1920, height: 1080, primary: true, dpi: 144, scale: 1.5 },
    ],
    cursor: { x: -900, y: 600 },
    virtualScreen: { x: -1920, y: 0, width: 3840, height: 1080 },
    at: Date.now(),
  };

  const geo1 = await ev(`(() => {
    const R = window.RemonaComputer;
    R.setPreview(${JSON.stringify(PREVIEW)});
    R.onActivity({ type: 'activity', seq: 9101, op: 'click', phase: 'done',
      label: 'Tıklama', detail: 'sol ×1 @(0, 540)', at: Date.now(), ms: 21,
      geom: { kind: 'point', x: 0, y: 540, act: 'click', button: 'left', clicks: 1 } });
    const ov = document.querySelector('.cv-ov');
    const stage = document.querySelector('.cv-stage');
    const circ = document.querySelector('.cv-pt-last');
    const lab = document.querySelector('.cv-lab-pt');
    const box = ov.getBoundingClientRect();
    const sb = stage.getBoundingClientRect();
    const at = R.screenAt({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 });
    let mapped = null;
    try {
      const m = ov.getScreenCTM();
      const p = ov.createSVGPoint(); p.x = 0; p.y = 540;
      const q = p.matrixTransform(m);
      mapped = { x: Math.round(q.x), y: Math.round(q.y) };
    } catch (e) { mapped = null; }
    return {
      hidden: stage.hidden,
      viewBox: ov.getAttribute('viewBox'),
      cx: circ && circ.getAttribute('cx'), cy: circ && circ.getAttribute('cy'),
      label: lab ? lab.textContent : '',
      left: lab ? lab.style.left : '', top: lab ? lab.style.top : '',
      ratio: sb.height ? sb.width / sb.height : 0,
      mapX: at ? at.x : null, mapY: at ? at.y : null,
      mapped,
      boxCx: Math.round(box.left + box.width / 2), boxCy: Math.round(box.top + box.height / 2),
      mons: document.querySelectorAll('.cv-mon').length,
      cursor: document.querySelectorAll('.cv-cur').length,
      note: document.querySelector('.cv-shot-note').textContent,
    };
  })()`);

  if (geo1 && geo1.hidden === false) ok('kare sahnesi görünür oldu (geometri geldi)');
  else bad('kare sahnesi görünür oldu (geometri geldi)');
  if (geo1 && geo1.viewBox === '-1920 0 3840 1080') ok('işaret katmanı EKRAN uzayında (viewBox = bölge)');
  else bad('işaret katmanı EKRAN uzayında (viewBox = bölge)', String(geo1 && geo1.viewBox));
  if (geo1 && Math.abs(geo1.ratio - 3840 / 1080) < 0.02) ok('sahne en-boy oranı bölgeyle aynı (letterbox yok)');
  else bad('sahne en-boy oranı bölgeyle aynı (letterbox yok)', String(geo1 && geo1.ratio));
  if (geo1 && geo1.cx === '0' && geo1.cy === '540') ok('tıklama noktası EKRAN koordinatıyla çizildi (0, 540)');
  else bad('tıklama noktası EKRAN koordinatıyla çizildi', String(geo1 && geo1.cx + ',' + geo1.cy));
  if (geo1 && geo1.label === '0, 540') ok('nokta etiketi koordinatı yazıyor');
  else bad('nokta etiketi koordinatı yazıyor', String(geo1 && geo1.label));
  if (geo1 && geo1.left === '50%' && geo1.top === '50%') ok('etiket kare ortasına oturdu (%50, %50)');
  else bad('etiket kare ortasına oturdu (%50, %50)', String(geo1 && (geo1.left + ' ' + geo1.top)));
  if (geo1 && geo1.mapX === 0 && geo1.mapY === 540) ok('fare okuması EKRAN koordinatını veriyor (negatif kökenli bölgede)');
  else bad('fare okuması EKRAN koordinatını veriyor', String(geo1 && (geo1.mapX + ',' + geo1.mapY)));
  if (geo1 && geo1.mapped
      && Math.abs(geo1.mapped.x - geo1.boxCx) <= 2 && Math.abs(geo1.mapped.y - geo1.boxCy) <= 2) {
    ok('çizilen nokta görüntüde tam ortaya düşüyor (dönüşüm tutarlı)');
  } else {
    bad('çizilen nokta görüntüde tam ortaya düşüyor',
      geo1 ? JSON.stringify({ mapped: geo1.mapped, box: [geo1.boxCx, geo1.boxCy] }) : '');
  }
  if (geo1 && geo1.mons === 2) ok('iki monitörün sınırı çizildi');
  else bad('iki monitörün sınırı çizildi', String(geo1 && geo1.mons));
  if (geo1 && geo1.cursor === 1) ok('karedeki gerçek imleç işaretlendi');
  else bad('karedeki gerçek imleç işaretlendi', String(geo1 && geo1.cursor));
  if (geo1 && geo1.note.indexOf('%25') >= 0 && geo1.note.indexOf('2 monitör') >= 0) {
    ok('kare notu ölçek ve monitör sayısını yazıyor ("' + geo1.note + '")');
  } else {
    bad('kare notu ölçek ve monitör sayısını yazıyor', String(geo1 && geo1.note));
  }

  const geo2 = await ev(`(() => {
    const R = window.RemonaComputer;
    R.setPreview(${JSON.stringify(PREVIEW)});
    R.onActivity({ type: 'activity', seq: 9102, op: 'left_click', phase: 'done',
      label: 'Tıklama', detail: 'öğe #3', at: Date.now(), ms: 12,
      geom: { kind: 'element', x: 100, y: 200, rect: [60, 160, 80, 80], role: 'button', index: 3 } });
    R.onActivity({ type: 'activity', seq: 9103, op: 'drag', phase: 'done',
      label: 'Sürükleme', detail: 'iki uç', at: Date.now(), ms: 44,
      geom: { kind: 'drag', from: { x: -800, y: 300 }, to: { x: -400, y: 700 } } });
    const b = document.querySelector('.cv-box-element');
    const line = document.querySelector('.cv-drag');
    const head = document.querySelector('.cv-arrowhead');
    return {
      box: b ? [b.getAttribute('x'), b.getAttribute('y'), b.getAttribute('width')].join(',') : '',
      elLabel: (document.querySelector('.cv-lab-el') || {}).textContent || '',
      drag: line ? [line.getAttribute('x1'), line.getAttribute('y1'), line.getAttribute('x2'), line.getAttribute('y2')].join(',') : '',
      arrow: !!head,
    };
  })()`);
  if (geo2 && geo2.box === '60,160,80') ok('hedef öğenin kutusu çizildi (60,160 80×80)');
  else bad('hedef öğenin kutusu çizildi', String(geo2 && geo2.box));
  if (geo2 && geo2.elLabel.indexOf('button') >= 0 && geo2.elLabel.indexOf('#3') >= 0) {
    ok('öğe etiketi rol + indeks yazıyor ("' + geo2.elLabel + '")');
  } else {
    bad('öğe etiketi rol + indeks yazıyor', String(geo2 && geo2.elLabel));
  }
  if (geo2 && geo2.drag === '-800,300,-400,700') ok('sürükleme yolu iki uç arasında çizildi');
  else bad('sürükleme yolu iki uç arasında çizildi', String(geo2 && geo2.drag));
  if (geo2 && geo2.arrow === true) ok('sürükleme ok ucu var');
  else bad('sürükleme ok ucu var');

  const geo3 = await ev(`(() => {
    const R = window.RemonaComputer;
    R.setPreview(${JSON.stringify(PREVIEW)});
    R.onActivity({ type: 'activity', seq: 9104, op: 'click', phase: 'done',
      label: 'Tıklama', detail: 'ekran dışı', at: Date.now(), ms: 9,
      geom: { kind: 'point', x: 3000, y: 20, act: 'click', button: 'left', clicks: 1 } });
    const o = document.querySelector('.cv-out');
    return {
      out: !!o, cx: o && o.getAttribute('cx'), cy: o && o.getAttribute('cy'),
      lab: (document.querySelector('.cv-lab-out') || {}).textContent || '',
      arrow: document.querySelectorAll('.cv-arrow-out').length,
    };
  })()`);
  if (geo3 && geo3.out && geo3.cx === '1920') ok('bölge dışı nokta kenara yaslandı (1920)');
  else bad('bölge dışı nokta kenara yaslandı (1920)', String(geo3 && (geo3.cx + ',' + geo3.cy)));
  if (geo3 && geo3.lab.indexOf('ekran dışı') >= 0 && geo3.lab.indexOf('3000') >= 0) {
    ok('bölge dışı etiketi koordinatı söylüyor ("' + geo3.lab + '")');
  } else {
    bad('bölge dışı etiketi koordinatı söylüyor', String(geo3 && geo3.lab));
  }
  if (geo3 && geo3.arrow >= 1) ok('bölge dışı için yön oku çizildi');
  else bad('bölge dışı için yön oku çizildi');

  // ── 4c) GERÇEK IPC: kare paketi geometri taşıyor mu ──────────────────────
  // Sentetik testler renderer'ı doğrular; bu adım zincirin son halkasını
  // (main.js → preload → renderer) doğrular: geometri olmadan işaret katmanı
  // hiç kurulamaz.
  const realPreview = await ev(`window.remona.computerPreview({ width: 900, force: true }).then((r) => ({
    ok: r && r.ok === true,
    region: !!(r && r.region && r.region.width > 0 && r.region.height > 0),
    scale: !!(r && r.scale > 0),
    image: !!(r && r.imageWidth > 0 && r.imageHeight > 0),
    monitors: r && Array.isArray(r.monitors) ? r.monitors.length : -1,
    cursor: !!(r && r.cursor && typeof r.cursor.x === 'number'),
    err: r && r.error ? String(r.error) : '',
  })).catch((e) => ({ ok: false, err: String(e && e.message) }))`);
  if (realPreview && realPreview.ok) {
    ok('GERÇEK kare paketi geldi');
    if (realPreview.region) ok('gerçek pakette bölge geometrisi var');
    else bad('gerçek pakette bölge geometrisi var');
    if (realPreview.scale && realPreview.image) ok('gerçek pakette ölçek + görüntü boyutu var');
    else bad('gerçek pakette ölçek + görüntü boyutu var');
    if (realPreview.cursor) ok('gerçek pakette imleç konumu var');
    else bad('gerçek pakette imleç konumu var');
    if (realPreview.monitors >= 1) ok('gerçek pakette monitör listesi var (' + realPreview.monitors + ')');
    else bad('gerçek pakette monitör listesi var', String(realPreview.monitors));
  } else {
    console.log('  --  gerçek kare: pikseller okunamıyor (' + String(realPreview && realPreview.err).slice(0, 80) + ')');
  }

  // paneli kapat (dışarı tıklama yolu)
  await ev('window.RemonaComputer.setPanel(false)');
  await sleep(250);
  const panelClosed = await ev('document.querySelector(".cv-panel").hidden === true');
  if (panelClosed) ok('panel kapatılabiliyor');
  else bad('panel kapatılabiliyor');

  // ── 5) "Durdur" GERÇEK tıklaması → panic IPC + rozet senkronu ────────────
  await ev('window.RemonaComputer.setStatus({ supported: true, enabled: true, revoked: false, count: 1, active: null })');
  await sleep(200);
  await ev('document.querySelector(".cv-band .cv-stop").click()');
  const revoked = await waitFor('window.remona.computerState().then((s) => !!s && s.revoked === true)', 15000);
  if (revoked) ok('"Durdur" GERÇEK tıklama computer:panic IPC\'sini çağırdı');
  else bad('"Durdur" GERÇEK tıklama computer:panic IPC\'sini çağırdı');

  const enabledOff = await ev('window.remona.computerState().then((s) => s.enabled === false)');
  if (enabledOff) ok('geri alındıktan sonra ayar bayrağı da kapandı');
  else bad('geri alındıktan sonra ayar bayrağı da kapandı');

  const revokedTitle = await ev('document.querySelector(".cv-title").textContent');
  if (String(revokedTitle).indexOf('durduruldu') >= 0) ok('bant "durduruldu" durumuna geçti ("' + revokedTitle + '")');
  else bad('bant "durduruldu" durumuna geçti', String(revokedTitle));

  const badgeSynced = await waitFor('(() => { const b = document.querySelector("#btnComputerUse"); return !!(b && b.hidden === true); })()', 15000);
  if (badgeSynced) ok('rozet kapıyla birlikte kapandı (durum olayı app.js\'e bağlı)');
  else bad('rozet kapıyla birlikte kapandı (durum olayı app.js\'e bağlı)');

  const resumeBtn = await ev('!!document.querySelector(".cv-panel .cv-resume")');
  if (resumeBtn) ok('panelde "Yeniden aç" yolu var');
  else bad('panelde "Yeniden aç" yolu var');

  // yeniden aç: damga kalkmalı
  const reopened = await ev('window.remona.computerSetEnabled(true).then((s) => !!s && s.revoked === false)');
  if (reopened) ok('yeniden açmak geri alma damgasını kaldırdı');
  else bad('yeniden açmak geri alma damgasını kaldırdı');

  // ── 6) temizlik + istisna yok ────────────────────────────────────────────
  await ev('window.remona.computerSetEnabled(false)').catch(() => {});
  if (pageErrors.length === 0) ok('renderer\'da istisna yok');
  else bad('renderer\'da istisna yok', pageErrors.slice(0, 3).join(' || '));

  try { ws.close(); } catch { /* yoksay */ }
  try { child.kill('SIGKILL'); } catch { /* yoksay */ }
  await sleep(400);
}

// ── özet ───────────────────────────────────────────────────────────────────
const passed = results.filter((r) => r.pass).length;
for (const r of results) console.log((r.pass ? '  ok   ' : '  FAIL ') + r.name + (r.extra ? ' - ' + r.extra : ''));
if (passed !== results.length) {
  console.log('\n--- uygulama günlüğü (son satırlar) ---');
  console.log(appLogTail(userDataDir, 20));
}
console.log(passed === results.length ? `\nPASS (${passed}/${results.length})` : `\nFAIL — ${results.length - passed}/${results.length}`);
process.exitCode = passed === results.length ? 0 : 1;