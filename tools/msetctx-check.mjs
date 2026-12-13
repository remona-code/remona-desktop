#!/usr/bin/env node
// reMona — model ayarlarındaki BAĞLAM PENCERESİ denetimi (Electron'suz, ağsız).
//
// Kullanıcı sözleşmesi: "Model ayarlarında bağlamlar değiştirilebilecek. Elle
// değiştirdiysem model çek yaptığımda o değiştirilenler korunacak, model çek
// ile güncellenmeyecek."
//
// Bu denetim üç katmanı birlikte ölçer:
//   1) depo (providers/store.js): elle verilen bağlam penceresi "Modelleri çek"
//      sonrası (uy farklı/büyük/eksik değer bildirse de) korunur; elle ayar
//      yokken değer uçtan izlenir,
//   2) renderer (renderer/providers.js): bağlam alanı akıllı yapılandırma
//      AÇIKKEN de düzenlenebilir ve uçtan türetilenden farklı değer "elle
//      ayar" sayılır,
//   3) işaretleme/yardım metinleri (renderer/index.html) bu davranışı söyler.
//
// Kullanım: node tools/msetctx-check.mjs        (bitince PASS/FAIL)
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { ProviderStore } = require_(path.join(appDir, 'providers', 'store.js'));

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

// Windows'ta CRLF: çok satırlı eşleşmeler satır sonuna takılmasın.
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const MID = 'm1';

// ── 1) depo: elle verilen bağlam penceresi çekimde korunur ──────────────
console.log('— providers/store.js (davranış) —');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-msetctx-'));
try {
  const store = new ProviderStore({ dir, log: () => {} });
  const created = store.create({ presetId: 'custom', baseUrl: 'https://probe.test/v1', apiKey: 'sk-test-123' });
  if (!created || !created.ok) {
    ok(false, 'deneme sağlayıcısı kurulamadı: ' + JSON.stringify(created));
  } else {
    const pid = created.provider.id;
    // Uçtan gelen liste: ctx bildirir ya da hiç bildirmez (eski sağlayıcılar).
    const fetched = (ctx) => [{ id: MID, name: 'Probe Model', ...(ctx ? { ctx } : {}) }];
    const model = () => store.get(pid).models.find((x) => x.id === MID) || {};

    store.setModels(pid, fetched(200000));
    ok(model().ctx === 200000 && !model().mset, 'tohum: uç 200.000 bildiriyor, elle ayar yok');

    // Elle ayar (akıllı yapılandırma KAPALI): 300.000
    const w = store.update(pid, { modelSettings: { id: MID, ctx: 300000, mset: { smart: false, ctx: 300000 } } });
    ok(w && w.ok && model().ctx === 300000 && model().mset.ctx === 300000,
      'elle 300.000 yazıldı → kayıt ctx + mset.ctx işareti (smart:false)');

    store.setModels(pid, fetched(200000));
    ok(model().ctx === 300000, 'model çek (uç 200.000) → elle verilen 300.000 KORUNUR');

    store.setModels(pid, fetched(400000));
    ok(model().ctx === 300000, 'model çek (uç pencereyi 400.000 yaptı) → elle verilen korunur');

    store.setModels(pid, fetched(0));
    ok(model().ctx === 300000, 'model çek (uç artık ctx bildirmiyor) → elle verilen korunur');

    // (1b) Aynı sözleşme akıllı yapılandırma AÇIKKEN de geçerli: işaret
    // (mset.ctx) yalnız smart:false ile değil, kendi başına da korunur.
    store.update(pid, { modelSettings: { id: MID, ctx: 300000, mset: { ctx: 300000 } } });
    ok(model().mset && model().mset.ctx === 300000 && model().mset.smart === undefined,
      'akıllı yapılandırma açıkken elle verilen değer de işaretlenir (smart bayrağı yok)');
    store.setModels(pid, fetched(400000));
    ok(model().ctx === 300000, 'akıllı yapılandırma açıkken de çek elle verilen değeri EZMEZ');

    // (2) Kalıcılık: kapanıp açılan uygulama (diskten yeniden yükleme).
    store.flushSave();
    const reloaded = new ProviderStore({ dir, log: () => {} });
    const rm = reloaded.get(pid).models.find((x) => x.id === MID);
    ok(rm && rm.ctx === 300000 && rm.mset && rm.mset.ctx === 300000,
      'diskten okunan kayıt elle ayarı korur (yeniden başlatma)');

    // (3) Elle ayar KALDIRILINCA değer yeniden uçtan izlenir (Formu sıfırla).
    const rst = store.update(pid, { modelSettings: { id: MID, ctx: 400000, mset: {} } });
    ok(rst && rst.ok && !model().mset, 'formu sıfırla → mset tamamen düşer');
    store.setModels(pid, fetched(64000));
    ok(model().ctx === 64000, 'elle ayar yokken değer uçtan izlenir (uç 64.000)');

    // (4) Sınır: 1024 altı bağlam penceresi makulsüzdür — işaret yazılmaz.
    store.update(pid, { modelSettings: { id: MID, ctx: 512, mset: { smart: false, ctx: 512 } } });
    ok(model().ctx === undefined && !(model().mset || {}).ctx,
      '1024 altı değer kayda geçmez (ne ctx ne mset.ctx)');

    // (5) Elle ayar başka alanlarla birlikte yaşar (maxOut).
    store.update(pid, { modelSettings: { id: MID, ctx: 250000, mset: { ctx: 250000, maxOut: 8192 } } });
    store.setModels(pid, fetched(1000000));
    ok(model().ctx === 250000 && model().mset.maxOut === 8192,
      'elle bağlam + çıktı sınırı birlikte korunur');
  }
} finally {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* yoksay */ }
}

// ── 2) renderer: bağlam alanı düzenlenebilir + işaret kararı ────────────
console.log('— renderer/providers.js (sözleşme) —');
const prov = read(path.join(appDir, 'renderer', 'providers.js'));
const html = read(path.join(appDir, 'renderer', 'index.html'));
const storeSrc = read(path.join(appDir, 'providers', 'store.js'));

{
  const lock = prov.slice(prov.indexOf('function mmLock'), prov.indexOf('function mmValidateMapping'));
  ok(/mmId\('mmMaxOut'\)/.test(lock) && !/'mmCtx'/.test(lock) && !/el\.disabled = smart/.test(lock.split('\n')[0] || ''),
    'mmLock YALNIZ çıktı sınırını kilitler — bağlam alanı her durumda düzenlenebilir');
}
{
  const save = prov.slice(prov.indexOf('async function mmSave'), prov.indexOf('function mmResetForm'));
  ok(/const manualCtx = typed > 0 && \(!smart \|\| typed !== d\.ctx\)/.test(save),
    'mmSave: uçtan türetilenden FARKLI değer elle ayar sayılır (aynıysa uç izlenir)');
  ok(/if \(manualCtx\) mset\.ctx = ctx;/.test(save),
    'mmSave: elle ayar mset.ctx işaretiyle yazılır (çekimde korunmanın şartı)');
  ok(/const ctx = typed > 0 \? typed : \(smart \? d\.ctx : 0\)/.test(save),
    'mmSave: elle ayar yokken uçtan türetilen değer kayda geçer');
}
ok(/const mmCtxHint = \(\) => \{/.test(prov) && /id="mmCtxHint"/.test(html) &&
  /'mmCtx'\)\.addEventListener\('input', mmCtxHint\)/.test(prov),
  'bağlam alanının altında durum satırı var ve yazarken tazelenir');
ok(/m\.mset\.ctx \|\| m\.mset\.maxOut/.test(prov),
  'model satırındaki "ayarlı" rozeti bağlam ayarını da sayar');
ok(/if \(ms\.smart === false \|\| ms\.ctx !== undefined\) \{/.test(storeSrc),
  'store.update: işaret akıllı yapılandırmadan BAĞIMSIZ korunur');
ok(/if \(old\.mset\.ctx\) m\.ctx = old\.mset\.ctx;/.test(storeSrc),
  'setModels: elle verilen değer model çekiminde geri uygulanır');

// ── 3) işaretleme + yardım metinleri ────────────────────────────────────
console.log('— renderer/index.html —');
ok(/<input id="mmCtx"[^>]*\/>\s*\n\s*<\/label>\s*\n\s*<p class="mm-hint" id="mmCtxHint">/.test(html),
  '#mmCtx alanının altında <p id="mmCtxHint"> durum satırı');
ok(!/id="mmCtx"[^>]*disabled/.test(html), 'bağlam alanı işaretlemede kilitli değil');
ok(/Elle yazdığınız değer model listesi yeniden çekilse de korunur/.test(html),
  'yardım metni: elle verilen değerin kalıcılığını söyler');
ok(!/Açıkken bağlam penceresi, çıktı sınırı ve seviyeler/.test(html),
  'akıllı yapılandırma yardımı artık bağlam penceresini "kilitli" diye anlatmaz');

// ── 4) DESIGN.md: belge-kod sözleşmesi ─────────────────────────────────
console.log('— renderer/DESIGN.md —');
const design = read(path.join(appDir, 'renderer', 'DESIGN.md'));
ok(/her iki durumda da düzenlenebilir/.test(design) && /#mmCtxHint/.test(design) &&
  /sonrası sağlayıcı meta'sını EZER/.test(design),
  'belge: bağlam penceresi her durumda düzenlenebilir + elle ayar çekimde korunur');
ok(/mmLock\(\)` YALNIZ çıktı sınırını kilitler/.test(design),
  'belge: kilidin kapsamı (yalnız çıktı sınırı) yazılı');

console.log('\n' + (fail ? 'BAŞARISIZ' : 'TÜM TESTLER GEÇTİ') + ` — ${pass}/${pass + fail} geçti`);
process.exit(fail ? 1 : 0);
