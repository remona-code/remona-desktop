// reMona — menü sözleşmesi kapısı (check:menusem).
//
// NEDEN VAR: 11 popover üç ayrı dilde konuşuyordu — 4'ü ARIA rollü, 7'si rolsüz;
// ok tuşu gezinmesi yalnız 3'ünde vardı; `#accountMenu` `role="menu"` taşıyıp
// ok tuşuna hiç cevap vermiyordu (en yanıltıcı kombinasyon: ekran okuyucu menü
// duyurur, kullanıcı tuşa basar, hiçbir şey olmaz). Hiçbir kapı bunu görmüyordu
// çünkü menüler "görünüş" olarak kusursuzdu.
//
// KAPININ ÖLÇTÜĞÜ DÖRT ŞEY (her menü için):
//   (a) ROL      — kapsayıcıda role + erişilebilir ad (aria-label/labelledby);
//                  rol yalnız menu|listbox|dialog olabilir (rol farkı anlamlıdır).
//   (b) KAYIT    — menü `RemonaMenuNav.register(...)` ile tek sözleşmeye bağlı.
//                  Kayıtsız menü = klavyesiz menü.
//   (c) TUŞLAR   — sözleşme menunav.js'te TEK yerde uygulanmış olmalı:
//                  ↑ ↓ Home End Enter Escape Tab + aria-expanded senkronu.
//   (d) TETİK    — kayıtlı açan düğme DOM'da gerçekten var (yoksa Esc odağı
//                  hiçbir yere veremez) ve aria-expanded ondan geliyor.
//
// `--html <yol>`: duyarlılık testi için başka işaretleme (kapının kendi kopyası
// üzerinde "gerçekten yakalıyor mu" sınanabilsin).
//
// Koşu: node tools/menusem-check.mjs → ihlalde çıkış 1.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');
const RD = path.join(root, 'renderer');

const htmlArg = process.argv.indexOf('--html');
const htmlPath = htmlArg > 0 && process.argv[htmlArg + 1]
  ? path.resolve(process.argv[htmlArg + 1])
  : path.join(RD, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

const jsFiles = fs.readdirSync(RD).filter((f) => f.endsWith('.js'));
const blob = jsFiles.map((f) => fs.readFileSync(path.join(RD, f), 'utf8')).join('\n');
const menunav = fs.existsSync(path.join(RD, 'menunav.js'))
  ? fs.readFileSync(path.join(RD, 'menunav.js'), 'utf8')
  : '';

const ROLES = new Set(['menu', 'listbox', 'dialog']);
const fails = [];
const warn = [];
let menus = 0;

// ── 1. index.html'deki menü yüzeyleri ──────────────────────────────────────
// `class="menu …"` ya da `…-menu` taşıyan her öğe bir popover yüzeyidir
// (`.mkt-menu` gibi türev sınıflar da sayılır — kural sınıf adı değil, işlev).
// `.menu-sep` (ayırıcı) ve `.menu-item` (satır) yüzey değildir.
const isMenuToken = (t) => (t === 'menu' || t.endsWith('-menu'))
  && !t.endsWith('-sep') && !t.endsWith('-item');
const tagRe = /<([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)\/?>/g;
const surfaces = [];
let m;
while ((m = tagRe.exec(html))) {
  const tag = m[1].toLowerCase();
  const attrs = m[2];
  const cls = (attrs.match(/class="([^"]*)"/) || [, ''])[1].split(/\s+/).filter(Boolean);
  if (!cls.some(isMenuToken)) continue;
  const id = (attrs.match(/id="([^"]*)"/) || [, ''])[1];
  const role = (attrs.match(/role="([^"]*)"/) || [, ''])[1];
  const label = (attrs.match(/aria-label="([^"]*)"/) || [, ''])[1];
  const labelledby = /aria-labelledby="([^"]*)"/.test(attrs);
  surfaces.push({ tag, id, role, label, labelledby, line: html.slice(0, m.index).split('\n').length });
}
menus = surfaces.length;

for (const s of surfaces) {
  const at = 'index.html:' + s.line + ' #' + (s.id || '(id yok)');
  if (!s.id) fails.push(at + ' — menü yüzeyinin id\'si yok (kayıt edilemez)');
  if (!s.role) fails.push(at + ' — role yok (ekran okuyucu bunu menü olarak duyurmaz)');
  else if (!ROLES.has(s.role)) fails.push(at + ' — geçersiz rol "' + s.role + '" (menu|listbox|dialog)');
  if (!s.label && !s.labelledby) fails.push(at + ' — erişilebilir ad yok (aria-label/aria-labelledby)');
}

// ── 2. her yüzey kayıtlı mı? ───────────────────────────────────────────────
// İki kayıt biçimi kabul: app.js'teki `reg('menuId', 'triggerId', …)` yardımcısı
// ve modüllerin doğrudan `RemonaMenuNav.register({ menu: $('#id') … })` çağrısı.
for (const s of surfaces) {
  if (!s.id) continue;
  const byHelper = new RegExp("reg\\('" + s.id + "'").test(blob);
  let byRegister = false;
  const regRe = /register\s*\(/g;
  let r;
  while ((r = regRe.exec(blob))) {
    const win = blob.slice(r.index, r.index + 420);
    // `$('#id')` biçimi: tırnak # işaretinden ÖNCE gelir.
    if (win.includes("'#" + s.id + "'") || win.includes("'" + s.id + "'")) { byRegister = true; break; }
  }
  if (!byHelper && !byRegister) {
    fails.push('#' + s.id + ' — RemonaMenuNav.register ile kayıtlı değil (klavye sözleşmesi yok)');
  }
}

// ── 3. sözleşme tek yerde mi uygulanmış? ──────────────────────────────────
if (!menunav) {
  fails.push('renderer/menunav.js yok — menü sözleşmesinin tek uygulaması bulunamadı');
} else {
  for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', 'Escape', 'Tab']) {
    if (!menunav.includes("'" + k + "'")) fails.push('menunav.js — "' + k + '" tuşu sözleşmede yok');
  }
  if (!/aria-expanded/.test(menunav)) fails.push('menunav.js — aria-expanded senkronu yok');
  if (!/MutationObserver/.test(menunav)) {
    warn.push('menunav.js — aria-expanded `hidden` gözlemcisiyle değil, elle senkronlanıyor');
  }
  // Sözleşme kendiliğinden çalışmaz: bir klavye zinciri `key(e)` çağırmalı.
  // (Bu satır olmadan menüler yine klavyesiz kalır — fikstür testinde tam bu
  // unutulmuştu ve 14 iddia birden düştü.)
  if (!/RemonaMenuNav\.key\s*\(/.test(blob)) {
    fails.push('çağrı noktası yok — RemonaMenuNav.key(e) hiçbir klavye zincirine bağlı değil');
  }
}

// ── 4. tetikler gerçek mi? ────────────────────────────────────────────────
// `reg('menu','trigger'` biçiminden tetik kimlikleri toplanır; hepsi DOM'da
// bulunmalı. Noktasal açılan menülerin (sağ tık) tetiği yoktur — onlar için
// aria-expanded hedefi aranmaz, sözleşme yine de geçerlidir.
const helperRe = /reg\('([^']+)'\s*,\s*'([^']+)'/g;
let hm;
while ((hm = helperRe.exec(blob))) {
  const [, menuId, trigId] = hm;
  if (!new RegExp('id="' + trigId + '"').test(html)) {
    fails.push('#' + menuId + ' → tetik #' + trigId + ' DOM\'da yok (Esc odak veremez)');
  }
}
const trigRe = /trigger:\s*\$\('#([^']+)'\)/g;
let tm;
while ((tm = trigRe.exec(blob))) {
  if (!new RegExp('id="' + tm[1] + '"').test(html)) {
    fails.push('tetik #' + tm[1] + ' DOM\'da yok');
  }
}

// ── rapor ─────────────────────────────────────────────────────────────────
for (const w of warn) console.log('UYARI  ' + w);
for (const f of fails) console.log('FAIL   ' + f);
if (fails.length) {
  console.log('\ncheck:menusem — ' + fails.length + ' ihlal (' + menus + ' menü yüzeyi)');
  process.exit(1);
}
console.log('PASS   check:menusem — ' + menus + ' menü yüzeyi: rol + kayıt + tuş sözleşmesi + tetik');
