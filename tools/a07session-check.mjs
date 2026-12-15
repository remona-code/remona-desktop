#!/usr/bin/env node
// check:a07session — A07 oturum kaydedici/doğrulayıcının sözleşmesi.
//
// Bu kapı GERÇEK oturum sayısını ölçmez (A07 kapısı `status` ile insan
// yürütmesinden sonra okunur). Burada ölçülen: kayıt aracının boş, yarım,
// onamsız, iç ekip veya elle değiştirilmiş kayıtları ASLA geçerli saymadığı ve
// yalnız eksiksiz dış oturumları saydığıdır. Tüm senaryolar geçici dizinde
// sabit saatle koşar; depodaki artifacts/a07 durumuna dokunmaz.
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  startSession,
  markEvent,
  finishSession,
  validateRecord,
  loadRecord,
  status,
  canonical,
  sha256,
  STUCK_CATEGORIES,
} from './a07-session.mjs';

let pass = 0;
let fail = 0;
const failures = [];
const check = (name, ok, detail) => {
  if (ok) {
    pass++;
    console.log('  ok  ' + name + (detail ? '  — ' + detail : ''));
  } else {
    fail++;
    failures.push(name + (detail ? ' — ' + detail : ''));
    console.log('  FAIL ' + name + (detail ? '  — ' + detail : ''));
  }
};

const throws = (fn, code) => {
  try {
    fn();
    return false;
  } catch (e) {
    return e && e.code === code;
  }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a07-check-'));
const T0 = Date.parse('2026-12-14T10:00:00.000Z');
const t = (sec) => T0 + sec * 1000;
let seq = 0;
const newDir = () => {
  seq++;
  return path.join(root, 'd' + seq);
};

function makeSession(dir, id, opts = {}) {
  const base = opts.base || 0;
  startSession({ dir, participant: id, now: t(base) });
  markEvent({ dir, participant: id, event: 'task_start', now: t(base + 60) });
  if (opts.change !== false) markEvent({ dir, participant: id, event: 'first_change', now: t(base + (opts.changeAt || 180)) });
  if (opts.help) for (let i = 0; i < opts.help; i++) markEvent({ dir, participant: id, event: 'help', now: t(base + 200 + i) });
  if (opts.stuck) markEvent({ dir, participant: id, event: 'stuck', category: opts.stuck, note: opts.stuckNote || 'menüyü bulamadı', now: t(base + 210) });
  markEvent({ dir, participant: id, event: 'first_pass', now: t(base + (opts.passAt || 240)) });
  markEvent({
    dir,
    participant: id,
    event: 'data_permission',
    now: t(base + 250),
    shared: opts.shared === undefined ? 'src/, test/' : opts.shared,
    withheld: opts.withheld === undefined ? '.env, müşteri kodu' : opts.withheld,
  });
  markEvent({ dir, participant: id, event: 'result_card', now: t(base + 255), found: opts.card !== false });
  return finishSession({
    dir,
    participant: id,
    now: t(base + 300),
    consent: opts.consent !== false,
    consentFile: opts.consentFile === undefined ? 'ONAM-FORMU-' + id + '.pdf' : opts.consentFile,
    external: opts.external !== false,
    quote: opts.quote === undefined ? 'İlk denemede testi gördüm.' : opts.quote,
    provider: 'katılımcı anahtarı',
    model: 'test-model',
  });
}

// ── 1. başlatma ve günlük ────────────────────────────────────────────────────
{
  const dir = newDir();
  const res = startSession({ dir, participant: 'P1', now: t(0) });
  const lp = path.join(dir, 'sessions', 'P1', 'events.jsonl');
  check('start günlük oluşturur', fs.existsSync(lp), path.relative(root, lp));
  check('start kaydı henüz üretmez', !fs.existsSync(path.join(dir, 'sessions', 'P1', 'record.json')));
  const ev = JSON.parse(fs.readFileSync(lp, 'utf8').trim());
  check('ilk olay hash zinciri başlatır', ev.seq === 1 && ev.prev === 'genesis' && /^[0-9a-f]{64}$/.test(ev.hash));
  check('aynı kimlikle ikinci start reddedilir',
    throws(() => startSession({ dir, participant: 'P1', now: t(1) }), 'E_ALREADY_STARTED'));
  check('kimlik biçimi zorunlu',
    throws(() => startSession({ dir: newDir(), participant: 'Ahmet', now: t(0) }), 'E_BAD_PARTICIPANT'));
}

// ── 2. kapatma ön koşulları ──────────────────────────────────────────────────
{
  const dir = newDir();
  startSession({ dir, participant: 'P1', now: t(0) });
  check('görev başlamadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(10), consent: true, consentFile: 'x.pdf', external: true, quote: 'abc' }), 'E_NO_TASK_START'));
  markEvent({ dir, participant: 'P1', event: 'task_start', now: t(60) });
  check('ilk doğrulanmış değişiklik olmadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(70), consent: true, consentFile: 'x.pdf', external: true, quote: 'abc' }), 'E_NO_FIRST_PASS'));
  markEvent({ dir, participant: 'P1', event: 'first_pass', now: t(120) });
  check('onam beyanı olmadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(130), consent: false, consentFile: 'x.pdf', external: true, quote: 'abc' }), 'E_CONSENT_REQUIRED'));
  check('onam dosyası referansı olmadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(130), consent: true, consentFile: '', external: true, quote: 'abc' }), 'E_NO_CONSENT_FILE'));
  check('dış geliştirici beyanı olmadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(130), consent: true, consentFile: 'x.pdf', external: false, quote: 'abc' }), 'E_EXTERNAL_REQUIRED'));
  check('veri izni seçimi olmadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(130), consent: true, consentFile: 'x.pdf', external: true, quote: 'abc', cardFound: true }), 'E_NO_DATA_PERMISSION'));
  check('sonuç kartı beyanı olmadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(130), consent: true, consentFile: 'x.pdf', external: true, quote: 'abc', shared: 'src/', withheld: '' }), 'E_NO_CARD'));
  check('alıntı olmadan kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(130), consent: true, consentFile: 'x.pdf', external: true, quote: '', cardFound: true, shared: 'src/', withheld: '' }), 'E_NO_QUOTE'));
  check('geçersiz takılma kategorisi reddedilir',
    throws(() => markEvent({ dir, participant: 'P1', event: 'stuck', category: 'keyfi', note: 'x', now: t(140) }), 'E_BAD_CATEGORY'));
  check('takılma notu zorunlu',
    throws(() => markEvent({ dir, participant: 'P1', event: 'stuck', category: 'izin modu', now: t(140) }), 'E_NO_NOTE'));
}

// ── 3. eksiksiz oturum ───────────────────────────────────────────────────────
{
  const dir = newDir();
  const res = makeSession(dir, 'P1', { help: 2, stuck: 'izin modu', stuckNote: 'okuma iznini anlamadı' });
  check('eksiksiz oturum geçerli', res.valid, res.errors.map((e) => e.code).join(','));
  check('ilk doğrulanmış değişiklik süresi olaylardan hesaplanır', res.record.measures.timeToFirstVerifiedSec === 180, String(res.record.measures.timeToFirstVerifiedSec));
  check('ilk değişiklik süresi ayrıca kaydedilir', res.record.measures.timeToFirstChangeSec === 120, String(res.record.measures.timeToFirstChangeSec));
  check('yardım sayısı işaretlerle sayılır', res.record.measures.helpCount === 2, String(res.record.measures.helpCount));
  check('takılma kategorisi/notu kayda geçer', res.record.measures.stuck.length === 1 && res.record.measures.stuck[0].category === 'izin modu');
  check('veri izni iki tarafıyla kaydedilir',
    canonical(res.record.measures.dataPermission.shared) === canonical(['src/', 'test/']) &&
    canonical(res.record.measures.dataPermission.withheld) === canonical(['.env', 'müşteri kodu']));
  check('sonuç kartı değeri kayda geçer', res.record.measures.resultCardFound === true);
  check('kayıt dosyası yazıldı', fs.existsSync(res.file), path.relative(root, res.file));
  check('markdown kaydı üretildi', fs.existsSync(res.markdown) && fs.readFileSync(res.markdown, 'utf8').includes('3 dk 00 sn'));
  const reloaded = loadRecord(res.file);
  check('yeniden yüklenen kayıt doğrulanır', validateRecord(reloaded).valid);
  check('kayıt dış geliştirici işaretini taşır', reloaded.external === true);
  check('kapatılmış oturuma işaret eklenemez',
    throws(() => markEvent({ dir, participant: 'P1', event: 'help', now: t(400) }), 'E_ALREADY_FINISHED'));
  check('ikinci kapatma reddedilir',
    throws(() => finishSession({ dir, participant: 'P1', now: t(400), consent: true, consentFile: 'x', external: true, quote: 'abc' }), 'E_ALREADY_FINISHED'));
}

// ── 4. oynanmış kayıtlar geçersiz ────────────────────────────────────────────
{
  const dir = newDir();
  const res = makeSession(dir, 'P1');
  const tampered = JSON.parse(JSON.stringify(res.record));
  tampered.measures.timeToFirstVerifiedSec = 30;
  const v1 = validateRecord(tampered);
  check('kayıt alanı elle değiştirilirse geçersiz', !v1.valid && v1.errors.some((e) => e.code === 'E_RECORD_HASH'), v1.errors.map((e) => e.code).join(','));

  const res2 = makeSession(newDir(), 'P2');
  const eventsTampered = JSON.parse(JSON.stringify(res2.record));
  const idx = eventsTampered.events.findIndex((e) => e.event === 'stuck' || e.event === 'data_permission');
  eventsTampered.events[idx].data.note = 'sonradan eklendi';
  delete eventsTampered.recordHash;
  eventsTampered.recordHash = sha256(canonical(eventsTampered));
  const v2 = validateRecord(eventsTampered);
  check('olay notu değiştirilirse zincir yakalar', !v2.valid && v2.errors.some((e) => e.code === 'E_LOG_HASH'), v2.errors.map((e) => e.code).join(','));

  const res3 = makeSession(newDir(), 'P3');
  const rec3 = JSON.parse(JSON.stringify(res3.record));
  rec3.consent = { signed: false, file: '', at: null };
  delete rec3.recordHash;
  rec3.recordHash = sha256(canonical(rec3));
  const v3 = validateRecord(rec3);
  check('onamsız kayıt geçersiz', !v3.valid && v3.errors.some((e) => e.code === 'E_CONSENT'));

  const v4 = validateRecord({});
  check('boş nesne geçersiz', !v4.valid && v4.errors.length > 0);
}

// ── 5. durum sayımı ──────────────────────────────────────────────────────────
{
  const dir = newDir();
  makeSession(dir, 'P1', { help: 1 });
  makeSession(dir, 'P2', { help: 0 });
  // Yarım oturum: yalnız start.
  startSession({ dir, participant: 'P3', now: t(0) });
  const st = status({ dir });
  check('yarım oturum sayılmaz', st.counted === 2, String(st.counted));
  check('yarım oturum YARIM olarak listelenir', st.rows.find((r) => r.participant === 'P3')?.state === 'YARIM');
  check('beş oturum dolmadan kapı kapalı', st.gateOpen === false);

  makeSession(dir, 'P4');
  makeSession(dir, 'P5');
  makeSession(dir, 'P6');
  const st2 = status({ dir });
  check('beş geçerli dış oturumda kapı açılır', st2.counted === 5 && st2.gateOpen === true, String(st2.counted));

  // Geçersiz kayıt dosyası sayıma girmez.
  const badDir = path.join(dir, 'sessions', 'P7');
  fs.mkdirSync(badDir, { recursive: true });
  const bad = JSON.parse(JSON.stringify(st2.rows && makeSession(newDir(), 'P8').record));
  bad.participant = 'P7';
  fs.writeFileSync(path.join(badDir, 'record.json'), JSON.stringify(bad));
  const st3 = status({ dir });
  check('geçersiz kayıt sayıma girmez', st3.counted === 5, String(st3.counted));
  check('geçersiz kayıt GEÇERSİZ olarak listelenir', st3.rows.find((r) => r.participant === 'P7')?.state === 'GEÇERSİZ');
}

// ── 6. hedef aşımı uyarısı (geçerliliği bozmaz) ──────────────────────────────
{
  const dir = newDir();
  const res = makeSession(dir, 'P1', { passAt: 400 });
  check('5 dk üzeri süre geçerli kalır', res.valid, res.errors.map((e) => e.code).join(','));
  check('5 dk üzeri süre uyarı üretir', res.warnings.some((w) => w.code === 'W_OVER_TARGET'));
}

// ── 7. doğrulama hata kodları listesi ────────────────────────────────────────
{
  const dir = newDir();
  const res = makeSession(dir, 'P1');
  const errs = validateRecord(res.record).errors;
  check('geçerli kayıtta hata yok', errs.length === 0);
  check('takılma kategorileri plandaki listeyle aynı', STUCK_CATEGORIES.length === 7);
}

fs.rmSync(root, { recursive: true, force: true });
console.log('\n' + pass + '/' + (pass + fail) + ' denetim geçti');
if (fail) {
  for (const f of failures) console.log('  ✗ ' + f);
  process.exit(1);
}
