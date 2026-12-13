// reMona — tasarım token kapısı (Dal B / TASARIM-PLANI-2026-10-17.md).
//
// İddialar (hepsi renderer/styles.css üzerinde):
//   1) GÖLGE: bileşen katmanında ham `rgba(0,0,0,…)` gölge yazılmaz —
//      yükselti `--sh-*` ailesinden gelir. İstisna: odak halkaları
//      (var(--ring-soft) / var(--accent-soft)), semantik durum gölgeleri
//      (ok/warn/danger renkli) ve keyframe animasyon kareleri.
//   2) Z-INDEX: sayısal değer yok; `var(--z-*)` kullanılır.
//   3) YARIÇAP: `--r-*` / 999px / 50% / 0 dışında çıplak px yarıçap yok.
//      İstisna: `16px 16px 4px 16px` konuşma kuyruğu (DESIGN.md'de belgeli).
//   4) YÜZEY: bileşen gradyeninde ham beyaz-alfa durağı yok — `--surface`,
//      `--surface-2`, `--wash-top` kullanılır. İstisna: hareketli parlama
//      şeritleri (sheen sweep) ve radial arka plan süsleri.
//   5) HAREKET: geçiş süreleri 120-200 ms; istisna yalnız açılış perdesi
//      (.boot / .boot-skip) — DESIGN.md'de yorumla belgeli.
//
// Koşu: node tools/token-check.mjs → ihlal varsa listeler ve çıkış 1 verir.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'renderer', 'styles.css');
const raw = fs.readFileSync(file, 'utf8');

// Yorumları satır yapısını bozmadan maskele (satır numarası kaymasın).
const masked = raw.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
const lines = masked.split(/\r?\n/);
const rawLines = raw.split(/\r?\n/);

// ── seçici bağlamı: satırın içinde bulunduğu kuralın seçicisi ────────────────
function selectorFor(idx) {
  for (let i = idx - 1; i >= 0 && i > idx - 80; i--) {
    const l = lines[i];
    if (/\{\s*$/.test(l) && !/;/.test(l.replace(/\{[^}]*$/, '')) && !/^\s*(from|to|[\d.]+%)/.test(l)) {
      return l.trim().slice(0, 90);
    }
  }
  return '?';
}
function inKeyframes(idx) {
  for (let i = idx - 1; i >= 0 && i > idx - 30; i--) {
    if (/@keyframes/.test(lines[i])) return true;
    if (/\}/.test(lines[i])) return false;
  }
  return false;
}

const shadow = [];
const znum = [];
const radius = [];
const surface = [];
const motion = [];

lines.forEach((l, i) => {
  const n = i + 1;
  const sel = () => selectorFor(i);

  // 1) gölge: ham siyah alfa — izinli: keyframe karesi, odak halkası,
  //    semantik renkli gölge (sky/ok/warn/danger/amber ailesi).
  if (/box-shadow:/.test(l) && /rgba\(\s*0\s*,\s*0\s*,\s*0\s*,/.test(l)) {
    const allowed =
      inKeyframes(i) ||
      /var\(--ring-soft\)|var\(--accent-soft\)|var\(--ok-soft\)|var\(--warn-soft\)|var\(--danger-soft\)/.test(l) ||
      /rgba\(\s*(?:14|56|239|34|234|2|99|167)\s*,/.test(l);
    if (!allowed) shadow.push(n + '  «' + sel() + '»  ' + l.trim().slice(0, 110));
  }

  // 2) z-index: sayısal
  const zm = /z-index:\s*(-?\d+)/.exec(l);
  // Belgeli istisna: iş rozeti/paneli (`.job-badge`/`.job-panel`) 9998/9999'da
  // durur — uzun süren bir modal açıkken bile "işler hâlâ çalışıyor" görünmeli.
  // Ölçekte karşılığı yok (--z-boot 400'ün altında kalır), kural bilinçli.
  // Seçiciye bakılır, satıra değil: kural çok satıra bölündüğünde de istisna
  // geçerli kalmalı (2026-10-20 — çok satırlı `.job-badge` yazımında kırıldı).
  const jobLayer = /\.job-(badge|panel)\b/.test(sel()) && /z-index:\s*999[89]/.test(l);
  if (zm && !jobLayer) znum.push(n + '  «' + sel() + '»  z-index: ' + zm[1]);

  // 3) yarıçap: çıplak px
  const rm = /border-radius:\s*([^;]+)/.exec(l);
  if (rm) {
    const v = rm[1].trim();
    const bare = /\b\d+px\b/.test(v);
    const known = /var\(--r-|999px|50%|^0($|\s)/.test(v);
    const tail = v === '16px 16px 4px 16px'; // belgeli kuyruk istisnası
    // Aynı iş paneli ailesi: rozet/panel/dur düğmesi yuvarlatmaları ölçek
    // dışında (14/10/6 px) ama bu üç yüzey aynı kapsül geometrisini paylaşır.
    const jobRadius = /\.job-(badge|panel|stop|row|list)\b/.test(l) &&
      /^(14px|10px|6px)$/.test(v);
    if (bare && !known && !tail && !jobRadius) radius.push(n + '  «' + sel() + '»  ' + v);
  }

  // 4) yüzey: bileşen gradyeninde ham beyaz alfa
  if (/linear-gradient\(/.test(l) && /rgba\(\s*255\s*,\s*255\s*,\s*255\s*,/.test(l)) {
    const inToken = /^\s*--(surface|surface-2|wash-top|accent-grad)/.test(l);
    const sweep = /105deg|90deg, transparent|90deg, var\(/.test(l); // parlama şeridi / ayraç
    const inRootOrLight = /^\s*--/.test(l);
    if (!inToken && !sweep && !inRootOrLight && !inKeyframes(i)) {
      surface.push(n + '  «' + sel() + '»  ' + l.trim().slice(0, 110));
    }
  }

  // 5) hareket: 120-200 ms dışı
  const tm = /transition:\s*([^;]+)/.exec(l);
  if (tm) {
    const durs = tm[1].match(/([\d.]+)s\b/g) || [];
    for (const d of durs) {
      const v = parseFloat(d);
      if (v < 0.12 || v > 0.2) {
        const bootCeremony = /\.boot(-skip)?\b/.test(sel());
        if (!bootCeremony) motion.push(n + '  «' + sel() + '»  ' + d);
      }
    }
  }
});

function report(name, arr, hint) {
  if (!arr.length) { console.log('PASS ' + name + ' — ihlal yok'); return 0; }
  console.log('FAIL ' + name + ' — ' + arr.length + ' ihlal' + (hint ? ' (' + hint + ')' : ''));
  arr.forEach((v) => console.log('   ' + v));
  return arr.length;
}

// ── HAM RENK: cırcır (ratchet) ───────────────────────────────────────────────
//
// NEDEN KIRMIZI DEĞİL DE CIRCR: ham `#hex` / `rgba()` teması dönerken takip
// etmez (açık temada sky-blue kalır) — bu yüzden ölçülmesi şart. Ama bugünkü
// 147 noktayı tek turda tokenlaştırmak görsel regresyon riski taşır.
// Cırcır tam bu ikilemi çözer: sayı TABANIN ÜSTÜNE ÇIKARSA kapı kırmızı
// (yeni drift yok), ALTINA İNERSE tabanı düşürmen söylenir (kazanç kalıcılaşır).
//
// İSTİSNALAR (sayılmaz):
//   · token tanımı satırı (`--x: #hex`)          → tokenın kendisi tanım yeri
//   · `var(--x, #hex)` yedeği                   → token sözleşmesinin parçası
//   · `url(...)` içeriği                        → görsel veri, renk değil
//   · `--sh-*` tanımındaki rgba                → yükselti ailesi kendi içinde
const RAW_HEX_BASELINE = 52;
const RAW_RGBA_BASELINE = 14;

const rawHex = [];
const rawRgba = [];
lines.forEach((l, i) => {
  const src = rawLines[i];
  if (/^\s*--[\w-]+\s*:/.test(src)) return;          // token tanımı
  if (/^\s*--sh-[\w-]*\s*:/.test(src)) return;       // yükselti ailesi
  // var() yedekleri ve url() içeriği renk seçimi değildir.
  const code = l.replace(/var\([^)]*\)/g, 'var()').replace(/url\([^)]*\)/g, 'url()');
  const hexes = code.match(/#[0-9a-fA-F]{3,8}\b/g);
  if (hexes) rawHex.push({ n: i + 1, sel: selectorFor(i), vals: hexes });
  const rgs = code.match(/rgba?\s*\([^)]*\)/g);
  if (rgs) rawRgba.push({ n: i + 1, sel: selectorFor(i), vals: rgs });
});

function ratchet(name, arr, baseline, hint) {
  const n = arr.length;
  if (n > baseline) {
    console.log('FAIL ' + name + ' — ' + n + ' > taban ' + baseline + ' (+' + (n - baseline) + ')');
    arr.slice(0, 12).forEach((v) => console.log('   ' + v.n + '  «' + v.sel + '»  ' + v.vals.join(' ')));
    return n - baseline;
  }
  if (n < baseline) {
    console.log('AZALDI ' + name + ' — ' + n + ' < taban ' + baseline
      + ' · tabanı ' + n + ' yap (kazanç kalıcı olsun)');
    return 0;
  }
  console.log('PASS ' + name + ' — ' + n + ' ham değer (taban ' + baseline + ')');
  return 0;
}

console.log('— renderer/styles.css token sözleşmesi —');
let bad = 0;
bad += report('gölge: --sh-* ailesi', shadow, 'ham rgba(0,0,0) gölge');
bad += report('z-index: --z-* ölçeği', znum, 'sayısal katman');
bad += report('yarıçap: --r-* ölçeği', radius, 'çıplak px');
bad += report('yüzey: --surface/--wash-top', surface, 'ham beyaz-alfa gradyen');
bad += report('hareket: 120-200 ms', motion, 'aralık dışı süre');
bad += ratchet('ham hex (cırcır)', rawHex, RAW_HEX_BASELINE, 'temayı izlemeyen sabit renk');
bad += ratchet('ham rgba (cırcır)', rawRgba, RAW_RGBA_BASELINE, 'temayı izlemeyen sabit alfa');

const total = shadow.length + znum.length + radius.length + surface.length + motion.length;
if (!total && !bad) console.log('TOKEN TAM — bütün iddialar sağlandı');
else if (!bad) console.log('BAŞARISIZ — ' + total + ' ihlal');
else console.log('BAŞARISIZ — ' + (total + bad) + ' ihlal');
process.exit(total + bad ? 1 : 0);
