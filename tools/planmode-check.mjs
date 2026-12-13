#!/usr/bin/env node
// Plan modu + izin modu ZCode paritesi kapısı.
//
// NE ÖLÇER: bestecideki izin modu menüsünün ve plan→onay akışının ZCode
// kaynağıyla birebir hizada kalıp kalmadığını. Üç katman ayrı ayrı sınanır:
//
//   1) YÜZEY (index.html + app.js): menü satırları ZCode'un `Yr` listesiyle
//      aynı sırada ve aynı ad/açıklamayla mı; ZCode'un listelemediği `edit`
//      karşılığı (bizde `build`) menüde YANLIŞLIKLA görünmüyor mu.
//   2) MOTOR (presets.js + permission.js): `guarded` (Otonom mod) modu var mı,
//      araç kümesi `full` ile aynı mı, kural tablosu "her şey serbest + kabuk
//      sor" diyor mu; kabuk kapısı eşik altını `allow`a indiriyor mu.
//   3) PLAN DOSYASI (agent.js): plan turunun çıktısı sohbet kimliğine bağlı
//      `.remona/plans/plan-<sohbet>.md` dosyasına yazılıyor mu, sonraki koşuya
//      ZCode'nun referans METNİYLE mi geri veriliyor.
//
// Elektron/CDP GEREKTİRMEZ: saf modüller + kaynak metni okunur. Onay kartının
// gerçekten çalıştığını `tools/plan-mode-check.mjs` (canlı koşu) ölçer; bu kapı
// sözleşmeyi ölçer.
//
// Koşu: node tools/planmode-check.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

// Sağlayıcı modülleri CJS: kök dizinden require edilir.
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const results = [];
const ok = (name, extra = '') => results.push({ name, pass: true, extra });
const bad = (name, extra = '') => results.push({ name, pass: false, extra });
const eq = (name, got, want) => (got === want ? ok(name, String(got)) : bad(name, `beklenen=${JSON.stringify(want)} gelen=${JSON.stringify(got)}`));
const truthy = (name, v, extra = '') => (v ? ok(name, extra) : bad(name, extra));

// ── ZCode kaynağından gelen TEK doğru (kaynak: ZCode renderer IntlProvider) ──
//
// ZCode `Yr` listesi:
//   build   "Ask before changes"  "Ask before each file changes."
//   guarded "Autonomous mode"     "Ask when there's risk"
//   plan    "Plan mode"           "Inspect the code and present a plan before editing."
//   yolo    "Full access"         "Edit and run commands with fewer confirmations."
//
// Bizim kimlikler bilinçli olarak farklı (store.json sözleşmesi): sıra KORUNUR.
const ZCODE_ROWS = [
  { perm: 'ask', label: 'Değişiklikten önce sor', desc: 'Her dosya değişikliğinden önce sorar' },
  { perm: 'guarded', label: 'Otonom mod', desc: 'Risk olduğunda sorar' },
  { perm: 'plan', label: 'Plan modu', desc: 'Düzenlemeden önce kodu inceler ve plan sunar' },
  { perm: 'full', label: 'Full access', desc: 'Daha az onayla düzenler ve komut çalıştırır' },
];

// ── 1) yüzey: index.html permMenu ───────────────────────────────────────────
const html = read('renderer/index.html');

function permMenuBlock(src) {
  const start = src.indexOf('id="permMenu"');
  if (start < 0) return '';
  const end = src.indexOf('</div>', start);
  return end < 0 ? '' : src.slice(start, end);
}

const menu = permMenuBlock(html);
truthy('yüzey: #permMenu var', !!menu);

const rows = [...menu.matchAll(/<button data-perm="([a-z]+)"[^>]*>([\s\S]*?)<\/button>/g)]
  .map((m) => {
    const body = m[2];
    const label = (body.match(/<b>([^<]*)<\/b>/) || [])[1] || '';
    const desc = (body.match(/<small>([^<]*)<\/small>/) || [])[1] || '';
    return { perm: m[1], label, desc };
  });

eq('yüzey: menüde 4 satır (ZCode listesi)', rows.length, 4);
eq('yüzey: satır sırası ZCode ile aynı', rows.map((r) => r.perm).join(','), ZCODE_ROWS.map((r) => r.perm).join(','));
for (const want of ZCODE_ROWS) {
  const got = rows.find((r) => r.perm === want.perm);
  if (!got) { bad('yüzey: ' + want.perm + ' satırı var', 'yok'); continue; }
  eq('yüzey: ' + want.perm + ' adı', got.label, want.label);
  eq('yüzey: ' + want.perm + ' açıklaması', got.desc, want.desc);
}
// ZCode `edit` modunu menüde listelemez; bizim karşılığımız `build`.
truthy('yüzey: listelenmeyen `build` menüde YOK (ZCode `edit` gibi)', !rows.some((r) => r.perm === 'build'));

// Ayarlar seçicisi: aynı adlar + listelenmeyen build satırı (tek kaynak kuralı).
const sel = (html.match(/<select id="inPermMode"[\s\S]*?<\/select>/) || [''])[0];
truthy('yüzey: #inPermMode var', !!sel);
const opts = [...sel.matchAll(/<option value="([a-z]+)">([^<]*)<\/option>/g)].map((m) => ({ v: m[1], t: m[2] }));
for (const want of ZCODE_ROWS) {
  const got = opts.find((o) => o.v === want.perm);
  eq('ayarlar: ' + want.perm + ' satırı aynı adı taşır', got ? got.t : '(yok)', want.label);
}
truthy('ayarlar: listelenmeyen build satırı erişilebilir', opts.some((o) => o.v === 'build'));

// ── 2) yüzey: app.js PERM_MODES tek kaynak ──────────────────────────────────
let appSrc = '';
try { appSrc = read('renderer/app.js'); } catch { /* aşağıda raporlanır */ }
truthy('app.js okunabildi', !!appSrc);
if (appSrc) {
  const block = (appSrc.match(/const PERM_MODES = \{([\s\S]*?)\n  \};/) || [])[1] || '';
  truthy('app.js: PERM_MODES var', !!block);
  for (const want of ZCODE_ROWS) {
    const re = new RegExp(want.perm + "\\s*:\\s*\\{[^}]*label:\\s*'([^']*)'");
    const got = (block.match(re) || [])[1] || '';
    eq('app.js: PERM_MODES.' + want.perm + '.label menüyle aynı', got, want.label);
  }
  truthy('app.js: guarded modu tanımlı', /guarded\s*:\s*\{/.test(block));
}

// ── 3) motor: presets + permission ──────────────────────────────────────────
const P = require(path.join(root, 'providers/permission.js'));
const PR = require(path.join(root, 'providers/presets.js'));

truthy('motor: presets.MODE_TOOLS.guarded var', !!PR.MODE_TOOLS.guarded);
truthy('motor: permission.MODE_RULES.guarded var', !!P.MODE_RULES.guarded);
eq('motor: araç kümesi full ile aynı',
  JSON.stringify(PR.toolsForMode('guarded')), JSON.stringify(PR.toolsForMode('full')));
eq('motor: normalizeMode guarded', P.normalizeMode('guarded'), 'guarded');

const gr = P.rulesForMode('guarded');
eq('motor: guarded dosya yazımına izin', P.decide({ action: 'edit', resources: ['src/a.js'] }, gr, []).effect, 'allow');
eq('motor: guarded okumaya izin', P.decide({ action: 'read', resources: ['src/a.js'] }, gr, []).effect, 'allow');
eq('motor: guarded kabuğu SORAR (kural katmanı)', P.decide({ action: 'shell', resources: ['npm run build'] }, gr, []).effect, 'ask');

// Kabuk kapısı eşiği: tek karar noktası cmd-parse.
// Otonom mod: "risk olduğunda sorar" — orta risk SORULUR, düşük risk geçer.
eq('motor: otonom modda salt-okunur komut sorulmaz', P.shellGate('git status', { mode: 'guarded' }).effect, 'allow');
eq('motor: otonom modda orta risk SORULUR', P.shellGate('npm run build', { mode: 'guarded' }).effect, 'ask');
// Full access: "daha az onayla" — orta risk sorulmadan geçer.
eq('motor: full modda orta risk sorulmaz', P.shellGate('npm run build', { mode: 'full' }).effect, 'allow');
// İki mod GERÇEKTEN ayrışıyor mu (aynı komut, farklı karar)?
truthy('motor: guarded ile full aynı komutta AYRIŞIR',
  P.shellGate('npm run build', { mode: 'guarded' }).effect !== P.shellGate('npm run build', { mode: 'full' }).effect);
// Tavan korunur: yüksek risk HER modda reddedilir, sınıflandırılamayan SORULUR.
eq('motor: yüksek risk guarded\'da reddedilir', P.shellGate('git push --force origin main', { mode: 'guarded' }).effect, 'deny');
eq('motor: yüksek risk full\'da reddedilir', P.shellGate('git push --force origin main', { mode: 'full' }).effect, 'deny');
eq('motor: sınıflandırılamayan komut guarded\'da SORULUR', P.shellGate('bcdedit /set safeboot minimal', { mode: 'guarded' }).effect, 'ask');
eq('motor: sınıflandırılamayan komut full\'da da SORULUR', P.shellGate('bcdedit /set safeboot minimal', { mode: 'full' }).effect, 'ask');
// Plan modu hâlâ salt-okunur (regresyon).
eq('motor: plan modu kabuğu reddeder (yazan)', P.shellGate('npm run build', { mode: 'plan' }).effect, 'deny');
// full modu değişmedi: kabuk kuralı yok → shellGate kararı neyse o.
const agentSrc = read('providers/agent.js');
truthy('motor: hassas dosya kapısı yalnız full istisnasına bağlı (guarded açık)',
  /sensitiveAsk\s*=\s*!!sensitive && \(mode !== 'full' \|\| fullAccessAsk\)/.test(agentSrc));
truthy('motor: masaüstü denetimi full + guarded',
  /\(mode === 'full' \|\| mode === 'guarded'\)/.test(agentSrc));
truthy('motor: otonom mod istem notu var', /PERMISSION MODE: AUTONOMOUS/.test(agentSrc));

// ── 4) plan dosyası (ZCode `resolveApprovedPlanFilePath` paritesi) ──────────
const A = require(path.join(root, 'providers/agent.js'));
eq('plan: dosya adı temizlenir (ayraç yok)', A.planFileName('c abc/../x'), 'plan-c-abc-..-x.md');
eq('plan: kimlik boşsa dosya adı yok', A.planFileName('  '), '');
eq('plan: yol .remona/plans altında',
  A.planFilePath(path.join(root, 'ws'), 'chat1').replace(/\\/g, '/').endsWith('/ws/.remona/plans/plan-chat1.md'), true);

const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-planmode-'));
try {
  const wrote = A.writePlanFile(tmpWs, 'chat1', '1) a.js düzenle\n2) `npm test` çalıştır');
  truthy('plan: dosya yazıldı', wrote && wrote.ok === true, wrote && wrote.reason);
  const ref = A.readPlanFileReference(tmpWs, 'chat1');
  truthy('plan: referans metni var', !!ref);
  truthy('plan: referans ZCode metniyle başlar', /^A plan file exists from plan mode at: /.test(ref));
  truthy('plan: referans plan içeriğini taşır', ref.includes('a.js düzenle'));
  truthy('plan: referans "continue working on it" kapanışı',
    ref.trim().endsWith('If this plan is relevant to the current work and not already complete, continue working on it.'));
  // Yok olan plan referans ÜRETMEZ (modele olmayan söz verilmez).
  eq('plan: başka sohbette referans yok', A.readPlanFileReference(tmpWs, 'baska'), '');
  // Boş plan yazılmaz.
  const empty = A.writePlanFile(tmpWs, 'chat2', '   ');
  eq('plan: boş plan yazılmaz', empty.ok, false);
  // Tavan: PLAN_FILE_MAX_BYTES aşılırsa yazılmaz.
  const big = 'x'.repeat(A.PLAN_FILE_MAX_BYTES + 8);
  eq('plan: tavan aşılırsa yazılmaz', A.writePlanFile(tmpWs, 'chat3', big).ok, false);
  // Üzerine yazma: plan yenilenince dosya tazelenir, eskisi kalmaz.
  A.writePlanFile(tmpWs, 'chat1', 'yeni plan');
  truthy('plan: yeniden yazma içeriği tazeler',
    A.readPlanFileReference(tmpWs, 'chat1').includes('yeni plan')
    && !A.readPlanFileReference(tmpWs, 'chat1').includes('a.js düzenle'));
} finally {
  try { fs.rmSync(tmpWs, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// agent.js gerçekten yazıyor/geri veriyor mu (sözleşme metni)?
truthy('plan: plan turu bitince dosya yazılır', /if \(mode === 'plan' && !errMsg[\s\S]{0,120}writePlanFile\(/.test(agentSrc));
truthy('plan: plan dışı koşuda dosya bağlama katılır', /const planFileRef = mode === 'plan' \? '' : readPlanFileReference\(/.test(agentSrc));

// ── 5) plan onay kartı (ZCode ExitPlanMode akışı) ──────────────────────────
if (appSrc) {
  truthy('onay: kart ZCode başlığını taşır', /Plan\b[\s\S]{0,80}incele/.test(appSrc));
  truthy('onay: tek onay düğmesi (data-plan-approve)', /data-plan-approve="1"/.test(appSrc));
  truthy('onay: geri bildirim alanı var (ZCode serbest metin)',
    /data-plan-feedback|plan-feedback/.test(appSrc));
  truthy('onay: "Yalnız plan" reddi korunur', /data-plan-dismiss="1"/.test(appSrc));
  truthy('onay: onaylanan plan modele geri verilir (## Onaylanan plan)', /## Onaylanan plan/.test(appSrc));
  truthy('onay: geri bildirim plan modunda sürdürür', /approvePlan|planFeedback/.test(appSrc));
  // ZCode ExitPlanMode'dan SONRA mod ÖNCEKİ moda döner.
  truthy('onay: önceki izin moduna dönüş kaydı var', /planPrevMode/.test(appSrc));
}

// ── 6) belge: eşleme DESIGN.md'de ──────────────────────────────────────────
const design = read('renderer/DESIGN.md');
for (const want of ZCODE_ROWS) {
  truthy('belge: DESIGN.md ' + want.perm + ' eşlemesini yazar',
    new RegExp('`' + want.perm + '` ← ZCode').test(design));
}
truthy('belge: listelenmeyen edit/build notu var', /listelenmez/.test(design));

// ── rapor ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.pass);
for (const r of results) {
  if (!r.pass) console.log('  FAIL ' + r.name + (r.extra ? '  — ' + r.extra : ''));
}
console.log(`\n=== planmode-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
console.log('TÜMÜ GEÇTİ');
