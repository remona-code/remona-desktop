// Sohbet yüzeyi sözleşmesi — mesaj balonları, besteci ve ek şeridi.
//
// Neden var: bu yüzeydeki kusurlar gözle görülmez, testle de düşmez.
//   · Kopyala / sıfırla / düzenle / araç aç-kapa düğmeleri `opacity: 0` ile
//     gizlenip YALNIZ `:hover` ile açılıyordu. Klavye kullanıcısı odaklanınca
//     düğme saydam kalıyordu ve `opacity: 0` odak çerçevesini (outline) da
//     gizlediği için hiçbir iz kalmıyordu (WCAG 2.4.7).
//   · Kopyalama geri bildirimi tek yol toast'tır; `#toasts` canlı bölge
//     olmadığı için ekran okuyucu hiçbir şey duymuyordu (WCAG 4.1.3).
//   · Ek kaldırma düğmeleri aynı erişilebilir adı ("Kaldır") taşıyordu ve
//     19×19px hedefle WCAG 2.5.8'in altındaydı.
//
// Koşu: node tools/chat-contract-check.mjs  → ihlalde çıkış 1.
// Duyarlılık: `--html`/`--css`/`--js` ile kopya dosya verilip ihlal enjekte
// edilebilir (gerçek dosyaya dokunmadan kapının yakaladığını kanıtlar).
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : path.join(root, fallback);
};
const htmlPath = arg('--html', 'renderer/index.html');
const cssPath = arg('--css', 'renderer/styles.css');
const jsPath = arg('--js', 'renderer/app.js');

const html = fs.readFileSync(htmlPath, 'utf8');
const css = fs.readFileSync(cssPath, 'utf8');
const appJs = fs.readFileSync(jsPath, 'utf8');

// Tüm renderer JS'i: sınıfın etkileşimli öğede kullanılıp kullanılmadığını
// aramak için (şablonlar app.js dışında da üretilebiliyor).
const jsFiles = fs.readdirSync(path.join(root, 'renderer')).filter((f) => f.endsWith('.js'));
const allJs = jsFiles.map((f) => fs.readFileSync(path.join(root, 'renderer', f), 'utf8')).join('\n');

let fail = 0;
const bad = (msg) => { console.log('FAIL ' + msg); fail++; };
const ok = (msg) => console.log('PASS ' + msg);

// ── CSS kural ayıklayıcı (düz; iç içe @media düzleştirilir) ────────────────
// Yorumlar ÖNCE silinir: aksi hâlde bir yorumun hemen ardından gelen kuralın
// seçicisi yorum metniyle birlikte yakalanır ve `startsWith('/*')` onu atlar —
// yani yorum eklenmiş her kural denetimden kaçar (kapı sessizce körleşir).
const cssRules = [];
{
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(bare))) {
    const sel = m[1].trim().replace(/\s+/g, ' ');
    if (sel.startsWith('@') || !sel || sel.startsWith('/*') || /^(from|to|\d+%)/.test(sel)) continue;
    cssRules.push({ sel, body: m[2].replace(/\s+/g, ' ') });
  }
}

// (1) Toast bölgesi canlı bölge olmalı: kopyalama/eylem geri bildirimi
//     odak taşımadan duyurulur (WCAG 4.1.3 Status Messages).
{
  const tag = /<[a-zA-Z][\w-]*\b[^>]*id="toasts"[^>]*>/.exec(html);
  if (!tag) bad('#toasts kabı bulunamadı');
  else {
    const t = tag[0];
    const hasRole = /role="status"|role="alert"|role="log"/.test(t);
    const hasLive = /aria-live="(polite|assertive)"/.test(t);
    if (hasRole && hasLive) ok('#toasts canlı bölge (role + aria-live)');
    else bad('#toasts canlı bölge değil — role=' + /role="([^"]*)"/.exec(t) + ' aria-live=' + /aria-live="([^"]*)"/.exec(t));
  }
}

// (2) Mesaj kaydı: role="log" + aria-live, eklemeler duyurulur.
{
  const tag = /<[a-zA-Z][\w-]*\b[^>]*id="messages"[^>]*>/.exec(html);
  if (!tag) bad('#messages kabı bulunamadı');
  else {
    const t = tag[0];
    if (/role="log"/.test(t) && /aria-live="(polite|assertive)"/.test(t)) ok('#messages günlük bölgesi (role=log + aria-live)');
    else bad('#messages role="log" + aria-live taşımıyor');
  }
}

// (3) Ek şeridi: gruplama + ad. Tek tek "Kaldır" düğmeleri bağlamsız kalmasın.
{
  const tag = /<[a-zA-Z][\w-]*\b[^>]*id="attStrip"[^>]*>/.exec(html);
  if (!tag) bad('#attStrip kabı bulunamadı');
  else {
    const t = tag[0];
    const role = /role="([^"]*)"/.exec(t);
    const label = /aria-label="([^"]*)"/.exec(t);
    if (role && label && label[1].trim()) ok('#attStrip adlandırılmış grup (' + role[1] + ': "' + label[1] + '")');
    else bad('#attStrip rol/aria-label taşımıyor');
  }
}

// (4) Ek kaldırma düğmeleri hangi dosyayı kaldırdığını söylemeli. İki şablon
//     var (metin eki + görsel eki); ikisi de dosya adını ada katmalı.
{
  // Yalnız EK şablonları (`data-att-rm`): aynı sınıf süreç kartlarında da
  // kullanılıyor, onların kendi etiket sözleşmesi var.
  const tmpl = [...appJs.matchAll(/<button class="att-rm" data-att-rm[^>]*>/g)].map((m) => m[0]);
  if (tmpl.length < 2) bad('att-rm şablonu beklenenden az (' + tmpl.length + ')');
  else {
    const unnamed = tmpl.filter((t) => !/aria-label="[^"]*\$\{esc\(a\.name\)\}/.test(t));
    if (unnamed.length) bad('att-rm erişilebilir adı dosya adını taşımıyor — ' + unnamed.length + '/' + tmpl.length);
    else ok('att-rm adları benzersiz (' + tmpl.length + ' şablon, dosya adı katılmış)');
  }
}

// (5) Hedef boyut: WCAG 2.5.8 en az 24×24 CSS px.
{
  const rule = cssRules.find((r) => /^\.att-rm$/.test(r.sel) || /(^|[,\s])\.att-rm($|[\s,])/.test(r.sel));
  if (!rule) bad('.att-rm kuralı bulunamadı');
  else {
    const w = /width:\s*(\d+)px/.exec(rule.body);
    const h = /height:\s*(\d+)px/.exec(rule.body);
    if (w && h && Number(w[1]) >= 24 && Number(h[1]) >= 24) ok('.att-rm hedefi ' + w[1] + 'x' + h[1] + 'px (>=24)');
    else bad('.att-rm hedefi 24px altında — ' + (w ? w[1] : '?') + 'x' + (h ? h[1] : '?'));
  }
}

// (6) KUSUR SINIFI: `opacity: 0` ile gizlenen etkileşimli yüzey odakla da
//     açılmalı. `opacity: 0` outline'ı da gizlediği için `:hover` tek başına
//     klavye kullanıcısına görünmez odak bırakır. Tab sırasına girmeyen
//     (tabindex="-1") düğmeler muaf: klavye yolu başka yerde (ör. Delete).
{
  const hidden = cssRules.filter((r) => /opacity:\s*0(?:;|\s|$)/.test(r.body) && !/hover|focus|active|disabled/.test(r.sel));
  const offenders = [];
  const exempt = [];
  for (const r of hidden) {
    const classes = [...r.sel.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((x) => x[1]);
    const target = classes[classes.length - 1];
    if (!target) continue;
    // Gizliyken tıklanabilir olmalı: aksi hâlde "görünmez tıklanabilir hedef"
    // değil, henüz etkinleşmemiş bir yüzeydir (ör. .boot-skip: pointer-events
    // none + .show durum sınıfı). Odak sorunu yalnız tıklanabilirken doğar.
    if (/pointer-events:\s*none|visibility:\s*hidden|display:\s*none/.test(r.body)) continue;
    const uses = [...allJs.matchAll(new RegExp('<(button|a)\\b[^>]*class="[^"]*\\b' + target + '\\b[^"]*"[^>]*>', 'g'))].map((m) => m[0]);
    const usesHtml = [...html.matchAll(new RegExp('<(button|a)\\b[^>]*class="[^"]*\\b' + target + '\\b[^"]*"[^>]*>', 'g'))].map((m) => m[0]);
    const all = uses.concat(usesHtml);
    if (!all.length) continue; // etkileşimli değil
    if (all.every((t) => /tabindex="-1"/.test(t))) { exempt.push(target); continue; }
    const reveal = cssRules.filter((x) => new RegExp('\\.' + target + '\\b').test(x.sel) && /opacity:\s*1(?:;|\s|$)/.test(x.body));
    // Kusur tam olarak şu: açılma YOLU yalnız :hover; odak hiç açmıyor.
    const hoverOnly = reveal.some((x) => /:hover/.test(x.sel)) && !reveal.some((x) => /:focus/.test(x.sel));
    if (hoverOnly) offenders.push(target);
  }
  if (offenders.length) bad('opacity:0 ile gizlenen ve odakla açılmayan etkileşimli sınıf: ' + offenders.join(', '));
  else ok('opacity:0 gizli yüzeyler odakla açılıyor (' + hidden.length + ' kural tarandı' + (exempt.length ? '; muaf: ' + exempt.join(', ') : '') + ')');
}

// (7) Besteci girdisi adlandırılmış olmalı (placeholder ada sayılmaz).
{
  const tag = /<textarea\b[^>]*id="input"[^>]*>/.exec(html);
  if (!tag) bad('besteci #input textarea bulunamadı');
  else if (/aria-label="[^"]+"/.test(tag[0])) ok('#input adlandırılmış (aria-label)');
  else bad('#input aria-label taşımıyor');
}

// (8) Gönder/Durdur düğmesi durum değişince erişilebilir adını da değiştirmeli
//     — aksi hâlde ekran okuyucu akış sürerken hâlâ "Gönder" der.
{
  const setsLabel = /setAttribute\('aria-label',\s*sendLbl\)/.test(appJs);
  const sendLbl = /const sendLbl\s*=|let sendLbl\s*=/.test(appJs);
  if (setsLabel && sendLbl) ok('#btnSend aria-label durumla güncelleniyor');
  else bad('#btnSend aria-label gönder/durdur durumunda güncellenmiyor');
}

// (9) IME koruması: Uzakdoğu/Türk klavyelerinde kompozisyonu onaylayan Enter
//     mesajı göndermemeli. Klasik sohbet girdisi hatası.
{
  const guard = /e\.key === 'Enter'[\s\S]{0,160}!e\.isComposing|!e\.isComposing[\s\S]{0,160}e\.key === 'Enter'/.test(appJs);
  if (guard) ok('besteci IME korumalı (isComposing)');
  else bad('besteci Enter yolunda isComposing koruması yok');
}

// (10) .att-rm yalnız EK rozetidir. Mutlak konumlu olduğu için başka bir
//      satırda düğme olarak kullanılırsa akıştan çıkar ve satırdan kaçar
//      (2026-10-20: "İzlenen süreçler" dört düğmesi tek noktada üst üste bindi).
{
  const all = (appJs.match(/class="att-rm"/g) || []).length;
  const attach = (appJs.match(/class="att-rm" data-att-rm/g) || []).length;
  if (all !== attach) bad('.att-rm ek rozeti dışında kullanılıyor — ' + all + ' kullanım, ' + attach + ' ek şablonu');
  else ok('.att-rm yalnız ek rozeti olarak kullanılıyor (' + all + ' şablon)');
}

console.log(fail ? `\n${fail} SOHBET SOZLESMESI IHLALI` : '\nSOHBET SOZLESMESI: tum iddialar gecti');
process.exit(fail ? 1 : 0);
