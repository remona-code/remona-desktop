#!/usr/bin/env node
// conn-check.mjs — bağlantı yaşam döngüsü modülü (renderer/conn.js) doğrulaması.
//
//   node tools/conn-check.mjs
//
// Neden: opencode'un bağlantı yöneticisi tarayıcı yaşam döngüsü sinyallerini
// (online/offline, gizlenme, pagehide/pageshow, focus) ve akışın SESSİZLİĞİNİ
// tek yerde işler; reMona bu parçayı hiç taşımıyordu, yarı-açık bağlantı ancak
// 30 dakikalık boşluk dedektörüyle yakalanıyordu. Bu betik modülün SAF karar
// çekirdeğini sabitler (tarayıcı/Electron gerekmez):
//
//   A) evaluate(): sinyal × bağlam → eylem (resync / wake / hold / none)
//   B) GİZLİLİK DEFTERİ: pagehide açtığı pencere pageshow'da doğru ölçülür
//   C) UYGULAMA KÖPRÜSÜ: resync/onAction geri çağrıları, held bayrağı
//   D) ATTACH: sahte window/document ile dinleyici bağlama ve çözme
//
// Amaç yalnız "yeşil yanıyor" değil: her kararın GEREKÇESİ (reason) de
// okunabilir kalmalı — kullanıcıya gösterilecek durum satırı oradan gelir.

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const C = require(path.join(here, '..', 'renderer', 'conn.js'));

let failures = 0, checks = 0;
function check(name, cond, detail) {
  checks++;
  if (!cond) { failures++; console.error('FAIL  ' + name + (detail ? '\n      ' + detail : '')); }
  else console.log('ok    ' + name);
}

const STALE = C.STALE_MS;
const HIDDEN = C.HIDDEN_RESYNC_MS;

// Saat enjekte edilir: gizlilik penceresi ölçümü deterministik olsun.
let clock = 1000000;
let busy = false;
let silent = Infinity;
const actions = [];
const resyncs = [];
const initDeps = () => C.init({
  now: () => clock,
  isBusy: () => busy,
  silentMs: () => silent,
  onAction: (d) => actions.push(d),
  resync: (reason, ev) => resyncs.push({ reason, type: ev && ev.type }),
});
const reset = () => { C._reset(); clock = 1000000; busy = false; silent = Infinity; actions.length = 0; resyncs.length = 0; };

// ─── A. Saf karar çekirdeği: evaluate(sinyal, bağlam) ─────────────────────
{
  const ev = (type, hidden) => ({ type, hidden: hidden === true });
  const ctx = (o) => ({ online: true, busy: false, silentMs: Infinity, hiddenMs: 0, ...o });

  const off = C.evaluate(ev('offline'), ctx({ online: false, busy: true, silentMs: 100 }));
  check('evaluate: ağ yokken yeniden deneme BEKLETİLİR', off.action === 'hold', off.reason);

  const onStale = C.evaluate(ev('online'), ctx({ busy: true, silentMs: STALE }));
  check('evaluate: ağ geri geldi + sessiz akış → RESYNC', onStale.action === 'resync', onStale.reason);
  check('evaluate: resync gerekçesi sessizliği yazar', /sn sessiz/.test(onStale.reason), onStale.reason);

  const onFresh = C.evaluate(ev('online'), ctx({ busy: true, silentMs: 200 }));
  check('evaluate: ağ geri geldi + akış üretiyor → yalnız WAKE', onFresh.action === 'wake', onFresh.reason);

  const onIdle = C.evaluate(ev('online'), ctx({ busy: false, silentMs: Infinity }));
  check('evaluate: akan tur yoksa dokunulmaz', onIdle.action === 'none', onIdle.reason);

  const unknownSilence = C.evaluate(ev('online'), ctx({ busy: true, silentMs: Infinity }));
  check('evaluate: sessizlik bilinmiyorsa temkinli RESYNC', unknownSilence.action === 'resync', unknownSilence.reason);

  const hid = C.evaluate(ev('visibilitychange', true), ctx({ busy: true, silentMs: 999999, hiddenMs: 999999 }));
  check('evaluate: sayfa gizlenirken tur KESİLMEZ (opencode sapması)', hid.action === 'none', hid.reason);

  const short = C.evaluate(ev('visibilitychange', false), ctx({ busy: true, silentMs: 999999, hiddenMs: HIDDEN - 1 }));
  check('evaluate: kısa gizlenmede dokunulmaz', short.action === 'none', short.reason);

  const longStale = C.evaluate(ev('visibilitychange', false), ctx({ busy: true, silentMs: STALE, hiddenMs: HIDDEN }));
  check('evaluate: uzun gizlenme + sessiz akış → RESYNC', longStale.action === 'resync', longStale.reason);

  const longFresh = C.evaluate(ev('visibilitychange', false), ctx({ busy: true, silentMs: 10, hiddenMs: HIDDEN }));
  check('evaluate: uzun gizlenme + akış üretiyor → WAKE', longFresh.action === 'wake', longFresh.reason);

  const ph = C.evaluate(ev('pagehide'), ctx({ busy: true, silentMs: 999999 }));
  check('evaluate: pagehide akışı kesmez', ph.action === 'none', ph.reason);

  const psShort = C.evaluate(ev('pageshow'), ctx({ busy: true, silentMs: STALE, hiddenMs: 0 }));
  check('evaluate: başlangıç pageshow\'u boşuna yenilemez', psShort.action === 'none', psShort.reason);

  const bad = C.evaluate(ev('bilinmeyen'), ctx({ busy: true, silentMs: STALE }));
  check('evaluate: bilinmeyen sinyal yok sayılır', bad.action === 'none', bad.reason);

  check('sabitler: boşluk penceresi boşluk-dedektöründen çok küçük', STALE > 0 && STALE < 60000, 'STALE_MS=' + STALE);
}

// ─── B. Gizlilik defteri: pagehide → pageshow ölçümü ──────────────────────
{
  reset(); initDeps();
  clock = 5000; busy = true; silent = 9000;
  const a = C.signal('pagehide');
  check('defter: pagehide kararı none', a.action === 'none', a.reason);
  clock = 5000 + HIDDEN + 5000;
  const b = C.signal('pageshow');
  check('defter: uzun gizlenme ölçülür → RESYNC', b.action === 'resync', b.reason);

  reset(); initDeps();
  clock = 9000; busy = true; silent = 9000;
  C.signal('pagehide');
  clock = 9000 + 3000;
  const c = C.signal('pageshow');
  check('defter: kısa gizlenme ölçülür → none', c.action === 'none', c.reason);
}

// ─── C. Uygulama köprüsü: held, sayaçlar, geri çağrılar ───────────────────
{
  reset(); initDeps();
  const early = C.signal('online');
  check('köprü: init sonrası sinyal işlenir', early.action === 'none' && early.reason === 'akan tur yok', early.reason);

  busy = true; silent = 60000;
  const hold = C.signal('offline');
  check('köprü: offline → held', hold.action === 'hold' && C.held() === true, hold.reason);

  const back = C.signal('online');
  check('köprü: online → resync', back.action === 'resync', back.reason);
  check('köprü: held çözüldü', C.held() === false);
  check('köprü: resync geri çağrısı koştu', resyncs.length === 1 && resyncs[0].type === 'online', JSON.stringify(resyncs));
  // onAction yalnız EYLEM varken çağrılır: 'none' kararı app.js'i meşgul etmez.
  check('köprü: onAction yalnız eylemlerde çağrıldı', actions.length === 2, 'adet: ' + actions.length);
  check('köprü: state resync sayacını taşır', C.state().resyncs === 1 && C.state().lastSignal.type === 'online');

  reset();
  const off = C.signal('online');
  check('köprü: init edilmeden sinyal yok sayılır', off.action === 'none' && /bağlanmadı/.test(off.reason), off.reason);
}

// ─── D. attach: dinleyiciler bağlanır ve çözülür ──────────────────────────
{
  reset(); initDeps();
  const listeners = new Map();
  const fakeDoc = {
    hidden: false,
    addEventListener: (t, fn) => { listeners.set('doc:' + t, fn); },
    removeEventListener: (t) => { listeners.delete('doc:' + t); },
  };
  const fakeWin = {
    document: fakeDoc,
    navigator: { onLine: true },
    addEventListener: (t, fn) => { listeners.set('win:' + t, fn); },
    removeEventListener: (t) => { listeners.delete('win:' + t); },
  };
  const detach = C.attach({ window: fakeWin, document: fakeDoc });
  check('attach: online/offline bağlandı', listeners.has('win:online') && listeners.has('win:offline'));
  check('attach: pagehide/pageshow bağlandı', listeners.has('win:pagehide') && listeners.has('win:pageshow'));
  check('attach: focus bağlandı', listeners.has('win:focus'));
  check('attach: visibilitychange document üzerinde', listeners.has('doc:visibilitychange'));

  busy = true; silent = 99999;
  listeners.get('win:offline')();
  check('attach: olay gerçekten sinyale dönüşür', C.held() === true);
  listeners.get('win:online')();
  check('attach: online olayı resync üretir', C.state().resyncs === 1);

  detach();
  check('attach: detach dinleyicileri çözer', listeners.size === 0, 'kalan: ' + listeners.size);
}

console.log(`\n${checks - failures}/${checks} geçti`);
if (failures) process.exit(1);
