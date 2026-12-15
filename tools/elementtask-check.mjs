#!/usr/bin/env node
// D14 KAPISI — ekrandaki öğeyi göreve çevir (Electron'suz, ağsız, saf Node).
//
// NE ÖLÇER:
// 1. TAM SEÇİM — seçici, erişilebilir ad, rol ve görünümle tam kayıt üretilir;
//    adımlar sıralı/tekrarsızdır, `taskId` içerikten türetilir (deterministik).
// 2. EKSİK SEÇİM — ad/rol/seçici/görünüm/adım yoksa `incomplete` + gerekçe;
//    ASLA tahmin edilmiş görev kaydı yok.
// 3. HASSAS ALAN — password, hidden, cc-*/one-time-code ve adı sır desenine
//    uyan alan maskelenir; kayıt YALNIZ maskeli görüntü başvurusu taşır; ham
//    görüntü data URL'i, alan değeri ve SENTINEL kayıtta/dosyada YOKTUR.
// 4. ADIMLAR — sıra korunur, birebir tekrar atılır, bozuk adım reddedilir;
//    hassas hedefe yazılan değer [MASKED] olur.
// 5. C09 BAĞI — iki genişlik (390+1280) ve sourceHash birlikte bağlanır;
//    eksik/çelişkili bağ `incomplete`dır.
// 6. ARAYÜZ — seçim önizlemesi + "Seçimi göreve çevir" düğmesi (native
//    <button>), maskeli yakalama (canvas), mevcut görev yoluna teslim
//    (onElementTask / onSendToChat) ve `selection` metavar komutu kaynakta.
// 7. SINIR — provider yalnız yerleşik modüller + B08 yükler; ağ/model çağrısı
//    ve tarayıcı başlatma YOKTUR.
//
// Sentetik girdiler kullanılır; tarayıcı ÇALIŞTIRILMAZ.
// Kullanım: node tools/elementtask-check.mjs [--quiet]

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = process.argv.includes('--quiet');

const ET = require(path.join(ROOT, 'providers', 'element-task.js'));
const REDACT = require(path.join(ROOT, 'providers', 'redact.js'));
const OBS = require(path.join(ROOT, 'browser', 'observe.js'));
const TEAM = require(path.join(ROOT, 'providers', 'team-board.js'));

let pass = 0;
const fails = [];
function ok(cond, label, detail) {
  if (cond) {
    pass += 1;
    if (!quiet) console.log('  PASS  ' + label);
    return;
  }
  fails.push(label);
  console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + String(detail)));
}

const scenarios = [];
const scenario = (name, expected, actual) => scenarios.push({ name, expected, actual });

// ── ortak girdiler ─────────────────────────────────────────────────────────
const URL_CART = 'http://localhost:3000/cart';
const SENTINEL = 'S3NT1NEL-PAROLA-42';
const MASK = '[MASKED]';

function base(over) {
  return Object.assign({
    selector: '#checkout > button.pay',
    role: 'button',
    accessibleName: 'Ödemeyi tamamla',
    tag: 'button',
    viewport: { width: 1280, height: 800 },
    url: URL_CART,
    steps: [
      { action: 'goto', target: URL_CART },
      { action: 'click', target: '#remove-coupon' },
      { action: 'click', target: '#checkout > button.pay' },
    ],
    screenshot: { maskedRef: '/shots/element-task/pay.png', masked: false },
  }, over || {});
}

function passwordSelection(over) {
  return Object.assign(base({
    selector: '#card-password',
    role: 'textbox',
    accessibleName: 'Password',
    tag: 'input',
    type: 'password',
    autocomplete: 'current-password',
    viewport: { width: 390, height: 844 },
    steps: [
      { action: 'goto', target: URL_CART },
      { action: 'click', target: '#card-password' },
      { action: 'type', target: '#card-password', value: SENTINEL },
    ],
    screenshot: {
      maskedRef: '/shots/element-task/masked-' + SENTINEL + '.png',
      masked: true,
      dataUrl: 'data:image/png;base64,' + Buffer.from('ham kare ' + SENTINEL, 'utf8').toString('base64'),
    },
  }), over || {});
}

// Bellek içi fs (disk yazımını yalıtır; sentinel taraması tüm dosyaları gezer).
function memFs() {
  const files = new Map();
  const dirs = new Set();
  return {
    files,
    dirs,
    mkdirSync(p) { dirs.add(String(p)); },
    writeFileSync(p, data) { files.set(String(p), String(data)); },
    readFileSync(p) {
      const k = String(p);
      if (!files.has(k)) { const e = new Error('ENOENT: ' + k); e.code = 'ENOENT'; throw e; }
      return files.get(k);
    },
    readdirSync(p) {
      const pre = String(p).endsWith(path.sep) ? String(p) : String(p) + path.sep;
      const names = new Set();
      for (const k of files.keys()) if (k.startsWith(pre)) names.add(k.slice(pre.length).split(path.sep)[0]);
      for (const d of dirs) if (d.startsWith(pre) && d.length > pre.length) names.add(d.slice(pre.length).split(path.sep)[0]);
      return Array.from(names);
    },
  };
}

// ── 1) tam seçim → tam kayıt ──────────────────────────────────────────────
const full = ET.buildTask(base());
ok(full.ok === true, 'tam seçim: buildTask başarılı', full.error);
ok(full.status === 'complete' && full.reasons.length === 0, 'tam seçim: complete · gerekçe yok',
  JSON.stringify(full.reasons));
const rec = full.record;
ok(!!rec && rec.schema === ET.SCHEMA, 'tam seçim: şema sürümü', rec && rec.schema);
ok(!!rec && /^etask1-[0-9a-f]{16}$/.test(rec.taskId), 'tam seçim: taskId etask1- biçiminde', rec && rec.taskId);
ok(!!rec && rec.element.selector === '#checkout > button.pay'
  && rec.element.role === 'button'
  && rec.element.accessibleName === 'Ödemeyi tamamla'
  && rec.element.tag === 'button',
  'tam seçim: element {selector, role, accessibleName, tag}');
ok(!!rec && rec.element.derived === false, 'tam seçim: sağlanan ad türetilmiş DEĞİL');
ok(!!rec && rec.viewport.width === 1280 && rec.viewport.height === 800,
  'tam seçim: görünüm ölçüsü kayıtta', rec && JSON.stringify(rec.viewport));
ok(!!rec && rec.steps.length === 3 && rec.steps[0].action === 'goto'
  && rec.steps[2].target === '#checkout > button.pay',
  'tam seçim: üç adım sırasıyla', rec && JSON.stringify(rec.steps.map((s) => s.action)));
ok(!!rec && rec.evidence.screenshotRef === '/shots/element-task/pay.png'
  && rec.evidence.masked === false && rec.evidence.twoWidths === null,
  'tam seçim: kanıt yalnız başvuru + maskesiz + iki genişlik yok', rec && JSON.stringify(rec.evidence));
ok(!!rec && rec.sourceHash === '' && !('chatId' in rec), 'tam seçim: kaynak bağı yoksa boş, chatId yoksa alan yok');
ok(!!rec && rec.title === 'Ödemeyi tamamla', 'tam seçim: başlık erişilebilir addan', rec && rec.title);
scenario('tam seçim (rol + ad + görünüm + 3 adım)', 'complete · kayıt · masked=[]',
  full.status + ' · ' + (rec && rec.taskId) + ' · masked=' + JSON.stringify(full.masked.map((m) => m.reason)));

// ── 2) erişilebilir ad önceliği ve türetme ────────────────────────────────
const offered = ET.buildTask(base({ accessibleName: 'Ödemeyi tamamla', text: 'Başka metin' }));
ok(offered.status === 'complete' && offered.record.element.accessibleName === 'Ödemeyi tamamla'
  && offered.record.element.derived === false,
  'ad önceliği: accessibleName metinden ÖNCE gelir');

const derived = ET.buildTask(base({ accessibleName: '', label: '', text: 'Gönder' }));
ok(derived.status === 'complete' && derived.derived === true
  && derived.record.element.accessibleName === 'Gönder'
  && derived.record.element.derived === true,
  'ad yedeği: metinden türetildi ve derived işaretlendi',
  derived.record && derived.record.element.accessibleName + ' derived=' + derived.derived);

// ── 3) eksik alan → incomplete + gerekçe (tahmin yok) ─────────────────────
const missingCases = [
  ['seçici', base({ selector: '' }), 'selector_missing'],
  ['rol', base({ role: '' }), 'role_missing'],
  ['erişilebilir ad', base({ accessibleName: '', text: '', label: '' }), 'name_missing'],
  ['görünüm', base({ viewport: null }), 'viewport_missing'],
  ['görünüm (geçersiz)', base({ viewport: { width: 0, height: 800 } }), 'viewport_invalid'],
  ['öğe türü', base({ tag: '' }), 'tag_missing'],
];
for (const [label, desc, reason] of missingCases) {
  const r = ET.buildTask(desc);
  ok(r.ok === true && r.status === 'incomplete' && r.record === null
    && r.reasons.indexOf(reason) >= 0,
    'eksik ' + label + ': incomplete · ' + reason + ' · kayıt YOK',
    JSON.stringify(r.reasons));
}
scenario('eksik alanlar (seçici/rol/ad/görünüm/tür)', 'incomplete · gerekçeli · record null',
  missingCases.map(([, d, r]) => ET.buildTask(d).reasons[0]).join('+'));
ok(ET.buildTask(null).ok === false && ET.buildTask(null).error === 'bad_selection',
  'bozuk girdi: nesne değilse bad_selection');

// Görüntü yoksa tam seçim de tamamlanmaz (kanıtsız görev yok).
const noShot = ET.buildTask(base({ screenshot: null }));
ok(noShot.status === 'incomplete' && noShot.reasons.indexOf('screenshot_missing') >= 0,
  'görüntüsüz seçim: incomplete · screenshot_missing', JSON.stringify(noShot.reasons));
scenario('görüntüsüz seçim', 'incomplete · screenshot_missing', noShot.reasons.join('+'));

// ── 4) hassas alan: maskeleme + sentinel ──────────────────────────────────
const pwdIncomplete = ET.buildTask(passwordSelection({ screenshot: { dataUrl: passwordSelection().screenshot.dataUrl } }));
ok(pwdIncomplete.status === 'incomplete'
  && pwdIncomplete.reasons.indexOf('screenshot_unmasked') >= 0
  && pwdIncomplete.record === null,
  'parola + ham görüntü: incomplete · screenshot_unmasked (ham kaydedilmez)',
  JSON.stringify(pwdIncomplete.reasons));
ok(pwdIncomplete.masked.some((m) => m.reason === 'password')
  && pwdIncomplete.masked.some((m) => m.reason === 'secret_name')
  && pwdIncomplete.masked.some((m) => /^autocomplete:/.test(m.reason)),
  'parola: masked[] password + secret_name + autocomplete adlandırdı',
  JSON.stringify(pwdIncomplete.masked));
scenario('parola alanı + maskesiz görüntü', 'incomplete · screenshot_unmasked · masked[] adlı',
  pwdIncomplete.reasons.join('+') + ' · masked=' + JSON.stringify(pwdIncomplete.masked.map((m) => m.reason)));

const pwd = ET.buildTask(passwordSelection());
ok(pwd.status === 'complete' && pwd.record !== null, 'parola + maskeli görüntü: complete', JSON.stringify(pwd.reasons));
const pwdJson = JSON.stringify(pwd.record);
ok(!pwdJson.includes(SENTINEL), 'SENTINEL kayıtta YOK (ham parola sızmadı)');
ok(pwd.record.steps[2].value === MASK, 'parola adımı değeri [MASKED]', pwd.record.steps[2].value);
ok(pwd.record.evidence.masked === true, 'parola: evidence.masked true');
ok(pwd.record.evidence.maskedFields.indexOf('password') >= 0
  && pwd.record.evidence.maskedFields.indexOf('value') >= 0,
  'parola: maskedFields neyin maskelendiğini adlandırıyor', JSON.stringify(pwd.record.evidence.maskedFields));
ok(!pwd.record.evidence.screenshotRef.includes(SENTINEL)
  && /^\/shots\/element-task\/masked-/.test(pwd.record.evidence.screenshotRef)
  && pwd.record.evidence.screenshotRef.endsWith('.png'),
  'görüntü başvurusundan sentinel temizlendi, biçim korundu', pwd.record.evidence.screenshotRef);
ok(pwd.record.element.selector === '#card-password', 'parola: seçici kayıtta');
scenario('parola alanı + maskeli görüntü', 'complete · SENTINEL yok · [MASKED]',
  'complete · masked=' + pwd.record.evidence.masked + ' · fields=' + JSON.stringify(pwd.record.evidence.maskedFields));

// cc-* ve one-time-code sınıfları da maskelenir.
const cc = ET.buildTask(base({
  selector: '#cc',
  role: 'textbox',
  accessibleName: 'Card number',
  tag: 'input',
  autocomplete: 'cc-number',
  screenshot: { maskedRef: '/shots/cc.png', masked: true },
}));
ok(cc.status === 'complete' && cc.masked.some((m) => m.reason === 'autocomplete:cc-number')
  && cc.record.evidence.masked === true,
  'cc-number alanı: maskeli görüntü zorunlu + masked[] adı', JSON.stringify(cc.masked));
const otp = ET.buildTask(base({
  selector: '#otp',
  role: 'textbox',
  accessibleName: 'Doğrulama kodu',
  tag: 'input',
  autocomplete: 'one-time-code',
  screenshot: { maskedRef: '/shots/otp.png', masked: true },
}));
ok(otp.status === 'complete' && otp.masked.some((m) => m.reason === 'autocomplete:one-time-code'),
  'one-time-code alanı: maskelendi', JSON.stringify(otp.masked));
const hidden = ET.buildTask(base({
  selector: '#csrf',
  role: 'textbox',
  accessibleName: 'csrf',
  tag: 'input',
  type: 'hidden',
  screenshot: { maskedRef: '/shots/hidden.png', masked: true },
}));
ok(hidden.status === 'complete' && hidden.masked.some((m) => m.reason === 'hidden'),
  'gizli alan (type=hidden): maskelendi', JSON.stringify(hidden.masked));

// Hassas alanın adı gövde metninden türetilirse metin değer olabilir: maske.
const textName = ET.buildTask(base({
  selector: '#pw2',
  role: 'textbox',
  accessibleName: '',
  label: '',
  text: SENTINEL,
  tag: 'input',
  type: 'password',
  steps: [{ action: 'goto', target: URL_CART }, { action: 'click', target: '#pw2' }],
  screenshot: { maskedRef: '/shots/pw2.png', masked: true },
}));
ok(textName.status === 'complete' && textName.record.element.accessibleName === MASK
  && !JSON.stringify(textName.record).includes(SENTINEL),
  'hassas alanda metinden türetilen ad [MASKED] oldu (ham metin kayıtta yok)',
  textName.record && textName.record.element.accessibleName);
scenario('parola + metinden türetilen ad', 'complete · ad [MASKED] · sentinel yok',
  textName.status + ' · ' + (textName.record && textName.record.element.accessibleName));

// Sır desenli ad: parola türü olmasa da maskelenir.
const named = ET.buildTask(base({
  accessibleName: 'API key',
  type: 'text',
  screenshot: { maskedRef: '/shots/key.png', masked: true },
}));
ok(named.status === 'complete' && named.masked.some((m) => m.reason === 'secret_name'),
  'adı sır desenine uyan alan (API key): maskelendi', JSON.stringify(named.masked));

// Depoya yazılan HER dosyada sentinel yok (yol + içerik).
const mfs = memFs();
const saved = ET.saveTask(pwd, { fs: mfs, workspace: 'C:\\bellek-d14' });
ok(saved.ok === true && /^\.remona\/element-tasks\/etask1-[0-9a-f]{16}\.json$/.test(saved.ref),
  'saveTask: göreli ref + kimlik dosyası', JSON.stringify(saved).slice(0, 160));
let sentinelHits = 0;
for (const [file, content] of mfs.files.entries()) {
  if (file.includes(SENTINEL) || String(content).includes(SENTINEL)) sentinelHits += 1;
}
ok(sentinelHits === 0, 'SENTINEL diske yazılan hiçbir yolda/içerikte YOK', sentinelHits);
ok(mfs.files.size === 1, 'saveTask: tek yan dosya yazıldı', mfs.files.size);
scenario('maskeli kayıt → disk', '1 dosya · SENTINEL 0', sentinelHits + ' isabet');

// ── 5) adım normalleştirme ────────────────────────────────────────────────
const dup = ET.buildTask(base({
  steps: [
    { action: 'goto', target: URL_CART },
    { action: 'click', target: '#pay' },
    { action: 'click', target: '#pay' },
    { action: 'type', target: '#qty', value: '2' },
  ],
}));
ok(dup.status === 'complete' && dup.record.steps.length === 3
  && dup.record.steps[1].action === 'click' && dup.record.steps[2].value === '2',
  'adımlar: birebir tekrar atıldı, sıra korundu', dup.record && JSON.stringify(dup.record.steps));

const badStep = ET.buildTask(base({ steps: [{ action: 'goto', target: URL_CART }, { action: 'click', target: '' }] }));
ok(badStep.status === 'incomplete' && badStep.reasons.some((r) => /^step_invalid:1$/.test(r)),
  'bozuk adım (target yok): incomplete · step_invalid:1', JSON.stringify(badStep.reasons));
const emptySteps = ET.buildTask(base({ steps: [] }));
ok(emptySteps.status === 'incomplete' && emptySteps.reasons.indexOf('steps_empty') >= 0,
  'boş adımlar: incomplete · steps_empty', JSON.stringify(emptySteps.reasons));
const unordered = ET.buildTask(base({
  steps: [
    { action: 'click', target: '#pay' },
    { action: 'goto', target: URL_CART },
  ],
}));
ok(unordered.status === 'complete' && unordered.record.steps[0].action === 'click'
  && unordered.record.steps[1].action === 'goto',
  'adımlar: verilen sıra KORUNUR (yeniden sıralanmaz)');
scenario('adım normalleştirme', 'tekrar atılır · bozuk reddedilir', 'dup=3 · step_invalid:1 · steps_empty');

// ── 6) C09 iki genişlik + sourceHash bağı ─────────────────────────────────
const SRC_A = 'src1-aaaabbbbccccdddd';
const two = ET.buildTask(base({ twoWidths: { widths: [1280, 390], sourceHash: SRC_A, evidenceId: 'bev1-0123456789abcdef' } }));
ok(two.status === 'complete' && two.record.sourceHash === SRC_A
  && JSON.stringify(two.record.evidence.twoWidths) === '[390,1280]',
  'iki genişlik: sourceHash + sıralı [390,1280] bağlandı', JSON.stringify(two.record && two.record.evidence));
const twoBad = ET.buildTask(base({ twoWidths: { widths: [390], sourceHash: SRC_A } }));
ok(twoBad.status === 'incomplete' && twoBad.reasons.indexOf('two_widths_invalid') >= 0,
  'tek genişlik: incomplete · two_widths_invalid', JSON.stringify(twoBad.reasons));
const twoNoSource = ET.buildTask(base({ twoWidths: { widths: [390, 1280] } }));
ok(twoNoSource.status === 'incomplete' && twoNoSource.reasons.indexOf('source_unbound') >= 0,
  'iki genişlik kaynak bağsız: incomplete · source_unbound', JSON.stringify(twoNoSource.reasons));
const mismatch = ET.buildTask(base({
  sourceHash: 'src1-ffffffffffffffff',
  twoWidths: { widths: [390, 1280], sourceHash: SRC_A },
}));
ok(mismatch.status === 'incomplete' && mismatch.reasons.indexOf('source_mismatch') >= 0,
  'çelişkili kaynak: incomplete · source_mismatch', JSON.stringify(mismatch.reasons));
scenario('C09 iki genişlik bağı', '390+1280 + sourceHash', two.record && two.record.sourceHash);

// ── 7) determinizm ────────────────────────────────────────────────────────
const a1 = ET.buildTask(base());
const a2 = ET.buildTask(base());
ok(a1.record.taskId === a2.record.taskId && JSON.stringify(a1.record) === JSON.stringify(a2.record),
  'determinizm: aynı girdi → aynı taskId + aynı kayıt');
const a3 = ET.buildTask(base({ accessibleName: 'Ödemeyi tamamla (2)' }));
ok(a3.record.taskId !== a1.record.taskId, 'determinizm: değişen ad → farklı taskId',
  a1.record.taskId + ' ≠ ' + a3.record.taskId);
ok(ET.buildTask(base({ chatId: 'chat-d14' })).record.taskId !== a1.record.taskId,
  'determinizm: chatId kimliğe girer');
scenario('determinizm', 'aynı girdi aynı kimlik', JSON.stringify([a1.record.taskId, a2.record.taskId, a3.record.taskId]));

// ── 8) enjekte redact + kayıt okuma ───────────────────────────────────────
const stats = { redactions: 0 };
const injected = ET.buildTask(base({
  accessibleName: 'token: abcdef',
  screenshot: { maskedRef: '/shots/x.png', masked: true },
}), { redact: REDACT, stats });
ok(injected.status === 'complete' && !injected.record.element.accessibleName.includes('abcdef'),
  'enjekte redact: B08 masked[] adı sırrı taşımıyor', injected.record && injected.record.element.accessibleName);
const readBack = ET.readTask({ fs: mfs, workspace: 'C:\\bellek-d14', taskId: pwd.record.taskId });
ok(readBack.ok === true && readBack.record.taskId === pwd.record.taskId
  && readBack.record.steps[2].value === MASK,
  'readTask: yan dosya kimliği doğrulandı, maskeli değer korundu');
const list = ET.listTasks({ fs: mfs, workspace: 'C:\\bellek-d14' });
ok(list.ok && list.tasks.indexOf(pwd.record.taskId) >= 0, 'listTasks: kayıt listelendi', JSON.stringify(list.tasks));
// Oynanmış yan dosya sessiz kalmaz.
const file = Array.from(mfs.files.keys())[0];
const tampered = JSON.parse(mfs.files.get(file));
tampered.title = 'başka başlık';
mfs.files.set(file, JSON.stringify(tampered));
const tamperRead = ET.readTask({ fs: mfs, workspace: 'C:\\bellek-d14', taskId: pwd.record.taskId });
ok(tamperRead.ok === false && tamperRead.error === 'tampered', 'readTask: oynanmış yan dosya tampered');
scenario('kayıt okuma/oynama', 'readTask ok · tampered', tamperRead.error);

// ── 9) mevcut pano API'sine kayıt sığar ───────────────────────────────────
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-d14-'));
const boardWs = path.join(tmpRoot, 'ws');
fs.mkdirSync(boardWs, { recursive: true });
let boardOut = null;
let boardErr = '';
try {
  const board = TEAM.createBoard(boardWs, { now: () => 1700000000000 });
  const description = JSON.stringify(two.record);
  const created = board.create({
    subject: two.record.title,
    description,
    writeScopes: [],
  }, { by: 'chat-d14' });
  boardOut = { created, description };
} catch (e) {
  boardErr = String((e && e.message) || e);
}
ok(!boardErr && boardOut && /^task-[1-9][0-9]*$/.test(boardOut.created.id),
  'pano API: kayıt team_task_create yoluyla açılabilir', boardErr || (boardOut && boardOut.created.id));
ok(boardOut && boardOut.description.length <= 4000 && boardOut.created.subject === two.record.title,
  'pano API: başlık/açıklama sınırlarına sığar', boardOut && boardOut.description.length);
scenario('mevcut pano API (team-board.create)', 'task-N · açıklama ≤4000',
  boardOut ? boardOut.created.id + ' · ' + boardOut.description.length : boardErr);

// ── 10) gözlem katmanı YALNIZ metavar geçirir ─────────────────────────────
OBS._resetAll();
const rawSel = {
  selector: '#card-password',
  role: 'textbox',
  accessibleName: 'Password',
  tag: 'input',
  viewport: { width: 390, height: 844 },
  url: 'http://localhost:3000/cart?token=SENTINEL',
  steps: [{ action: 'type', target: '#card-password', value: SENTINEL }],
  screenshot: { dataUrl: 'data:image/png;base64,' + Buffer.from(SENTINEL).toString('base64') },
  text: SENTINEL,
  field: { type: 'password' },
};
const stored = OBS.recordSelection('persist:remona-chat-d14', rawSel);
const got = OBS.selection('persist:remona-chat-d14');
const gotJson = JSON.stringify(got);
ok(stored.ok === true && got && got.selector === '#card-password' && got.accessibleName === 'Password',
  'gözlem: seçim metavarısı saklandı');
ok(!gotJson.includes(SENTINEL), 'gözlem: SENTINEL metavarıda YOK');
ok(got && got.steps.length === 1 && !('value' in got.steps[0]),
  'gözlem: adımda YALNIZ action+target (değer yok)', JSON.stringify(got && got.steps));
ok(got && !('screenshot' in got) && !('dataUrl' in got) && !('text' in got),
  'gözlem: görüntü data URL\'i ve serbest metin saklanmaz');
ok(got && typeof got.url === 'string', 'gözlem: adres metavarı korunur (B08 redaksiyonu kayıt katmanında)');
OBS.reset('persist:remona-chat-d14', 'selection');
ok(OBS.selection('persist:remona-chat-d14') === null, 'gözlem: reset(selection) temizledi');
scenario('gözlem katmanı', 'metavar · değer/dataUrl yok', got ? 'steps=' + got.steps.length : 'yok');

// ── 11) arayüz sözleşmesi (kaynak) ────────────────────────────────────────
const appSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'browser.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8');
const ctlSrc = fs.readFileSync(path.join(ROOT, 'browser', 'control.js'), 'utf8');
const obsSrc = fs.readFileSync(path.join(ROOT, 'browser', 'observe.js'), 'utf8');
const dynSrc = fs.readFileSync(path.join(ROOT, 'shared', 'locales', 'en--dynamic.js'), 'utf8');

ok(/Seçimi göreve çevir/.test(appSrc) && /id="bpElemTask"[^>]*type="button"/.test(appSrc),
  'arayüz: "Seçimi göreve çevir" native <button> (Tab/Enter/Space)');
ok(/function showElementTask\(/.test(appSrc) && /id="bpElemPreview"/.test(appSrc)
  && /erişilebilir ad/.test(appSrc) && /görünüm/.test(appSrc) && /adımlar/.test(appSrc),
  'arayüz: önizleme seçici + erişilebilir ad + görünüm + adımlar çiziyor');
ok(/function maskDataUrl\(/.test(appSrc) && /g\.fillRect\(/.test(appSrc)
  && /sel\.sensitive\.length \? await maskDataUrl/.test(appSrc),
  'arayüz: hassas seçimde kare canvas ile KARARTILIR (fillRect)');
ok(/browserSaveShot\(maskedUrl/.test(appSrc) && /screenshot: \{ maskedRef: screenshotRef, masked \}/.test(appSrc),
  'arayüz: kayda yalnız maskeli görüntü BAŞVURUSU girer');
ok(/state\.hooks\.onElementTask/.test(appSrc) && /state\.hooks\.onSendToChat\(elementTaskText/.test(appSrc),
  'arayüz: görev mevcut yola teslim (pano kancası → besteci yedeği)');
// D14 canlı kayıt: panel kancası app.js'te bağlı, IPC ana süreçte doğrular ve
// sohbetin çalışma alanına yazar; preload yüzeyi tek kaynaktan üretilir.
const mainSrc = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8');
const uiAppSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'app.js'), 'utf8');
const apiSrc = fs.readFileSync(path.join(ROOT, 'shared', 'remona-api.js'), 'utf8');
const preloadSrc = fs.readFileSync(path.join(ROOT, 'preload.js'), 'utf8');
ok(/ipcMain\.handle\('elementTask:save'/.test(mainSrc) && /elementTask\.buildTask/.test(mainSrc)
  && /elementTask\.saveTask/.test(mainSrc),
  'IPC: elementTask:save kaydı buildTask + saveTask ile doğrular');
ok(/onElementTask: async \(task\)/.test(uiAppSrc) && /window\.remona\.elementTaskSave/.test(uiAppSrc),
  'arayüz: onElementTask kancası kayıt kanalına bağlı');
ok(/elementTaskSave: \{ channel: 'elementTask:save'/.test(apiSrc) && /"elementTaskSave"/.test(preloadSrc),
  'API: elementTaskSave tek kaynaktan preload yüzeyine taşındı');
ok(/Görev kaydedildi:/.test(appSrc) && /hooked\.taskId/.test(appSrc),
  'arayüz: kayıt kimliği dönerse "Görev kaydedildi" durumu');
ok(/case 'selection':/.test(appSrc) && /function selectionMetadata\(/.test(appSrc)
  && /steps: sel\.steps\.map\(\(s\) => \(\{ action: s\.action, target: s\.target \}\)\)/.test(appSrc),
  'arayüz: selection komutu yalnız metavar döndürür (değer yok)');
ok(/getItem\(r\.type\)|roleOf|secretOf/.test(appSrc) && /type === 'password'/.test(appSrc)
  && /cc-\|one-time-code/.test(appSrc),
  'arayüz: sayfa seçici rol/erişilebilir ad + hassas sınıf toplar');
ok(!/innerText \|\| t\.value/.test(appSrc), 'arayüz: seçici alan DEĞERİNİ ad sanmaz (password value okunmaz)');
ok(/'GET \/selection'/.test(ctlSrc) && /METAVERİSİ/.test(ctlSrc),
  'kontrol ucu: GET /selection metavar rotası');
ok(/function metadataOnly\(/.test(obsSrc) && /`value` BİLEREK dışarıda|value.*dışarıda/.test(obsSrc),
  'gözlem: beyaz liste + adım değeri dışarıda');
ok(/\.bp-elem \{/.test(cssSrc) && /\.bp-elem #bpElemTask:focus-visible/.test(cssSrc),
  'CSS: önizleme + görünür odak halkası');

const NEEDED = [
  'Seçilen öğe', 'Seçimi göreve çevir', 'seçici', 'erişilebilir ad', 'erişilebilir ad yok',
  'görünüm', 'adımlar', 'yeniden üretim adımı yok', 'görev için eksik:',
  'seçim eksik — görev kurulmaz', 'görev kurulamadı:', 'görev taslağı hazır',
  'Seçim görüntüsü alınamadı; görev oluşturulmadı', ' · görüntü maskeli',
  'hassas alan:', ' — görüntü maskelenecek', 'otomatik doldurma:',
];
const missingKeys = NEEDED.filter((k) => !new RegExp('"' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"').test(dynSrc));
ok(missingKeys.length === 0, 'i18n: D14 anahtarları en--dynamic.js\'te', missingKeys.join(' | '));
const TR = /[çğıöşüÇĞİÖŞ]/;
const mod = { exports: {} };
new Function('module', 'exports', 'globalThis', dynSrc + '\n;return module.exports;')(mod, mod.exports, globalThis);
const en = mod.exports || {};
ok(NEEDED.every((k) => k in en && !TR.test(String(en[k])) && String(en[k]) !== k),
  'i18n: İngilizce değerler çevrilmiş (Türkçe harf/kimlik yok)');
ok(NEEDED.every((k) => appSrc.includes(k) || ctlSrc.includes(k)),
  'i18n: anahtarlar kaynakta geçiyor (bayat anahtar yok)');

// ── 12) sıfır ağ/model + bağımlılık sınırı ────────────────────────────────
let netCalls = 0;
const origFetch = globalThis.fetch;
globalThis.fetch = () => { netCalls += 1; throw new Error('ağ kapalı (kapı)'); };
try {
  ET.buildTask(base());
  ET.buildTask(passwordSelection());
  ET.buildTask(base({ twoWidths: { widths: [390, 1280], sourceHash: SRC_A } }));
  ET.saveTask(pwd, { fs: memFs(), workspace: 'C:\\bellek-d14b' });
  OBS.recordSelection('p', rawSel);
  OBS.selection('p');
} finally {
  globalThis.fetch = origFetch;
}
ok(netCalls === 0, 'sıfır ağ: fetch casusu hiç çağrılmadı', netCalls);
const etSrc = fs.readFileSync(path.join(ROOT, 'providers', 'element-task.js'), 'utf8');
const badRequire = /require\(\s*['"](?:node:)?(?:http|https|net|tls|dgram|dns|electron|child_process)['"]\s*\)/.test(etSrc);
ok(!badRequire, 'kaynak: ağ/Electron/alt süreç modülü require ETMİYOR');
ok(!/\bfetch\s*\(/.test(etSrc) && !/puppeteer|playwright/i.test(etSrc),
  'kaynak: fetch/otomasyon kütüphanesi yok (tarayıcı başlatılmaz)');
const reqList = Array.from(etSrc.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)).map((m) => m[1]);
ok(reqList.every((id) => id === 'crypto' || id === 'fs' || id === 'path' || id === './redact'),
  'kaynak: yalnız yerleşik modüller + B08 redact', reqList.join(', '));
ok(!/Date\.now|new Date\(/.test(etSrc), 'kaynak: saat modüle girmez (deterministik kimlik)');

// ── 13) belge ─────────────────────────────────────────────────────────────
const docPath = path.join(ROOT, 'docs', 'EKRANDAN-GOREV.md');
ok(fs.existsSync(docPath), 'belge: docs/EKRANDAN-GOREV.md var');
if (fs.existsSync(docPath)) {
  const doc = fs.readFileSync(docPath, 'utf8');
  ok(/390/.test(doc) && /1280/.test(doc) && /sourceHash/.test(doc) && /maskel/i.test(doc)
    && /incomplete/.test(doc) && /SENTINEL|sentinel/.test(doc),
    'belge: iki genişlik + kaynak bağı + maskeleme + tamamlanmamış + sentinel yazılı');
}

// ── 14) maskeli kare kanıtı (görünür kanıt) ───────────────────────────────
if (!quiet) {
  console.log('');
  console.log('  — maskeli kayıt kanıtı (parola seçimi) —');
  console.log('    ham adım değeri      : ' + SENTINEL);
  console.log('    kayıt adım değeri    : ' + pwd.record.steps[2].value);
  console.log('    görüntü başvurusu    : ' + pwd.record.evidence.screenshotRef);
  console.log('    masked[]             : ' + JSON.stringify(pwd.masked));
  console.log('    kayıtta sentinel     : ' + (JSON.stringify(pwd.record).includes(SENTINEL) ? 'VAR (KIRMIZI)' : 'yok'));
  console.log('');
}

// ── temizlik ──────────────────────────────────────────────────────────────
try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }

// ── senaryo tablosu + özet ────────────────────────────────────────────────
console.log('');
console.log('— senaryolar (senaryo → beklenen → gerçek) —');
for (const s of scenarios) console.log(`  ${s.name} → ${s.expected} → ${s.actual}`);

const total = pass + fails.length;
console.log('');
if (fails.length) {
  console.log(`=== ${pass}/${total} geçti — KIRMIZI: ${fails.join(' · ')} ===`);
  process.exit(1);
}
console.log(`=== ${pass}/${total} geçti ===`);
