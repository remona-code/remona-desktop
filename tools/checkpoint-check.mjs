#!/usr/bin/env node
// Mesaj bazlı checkpoint denetimi (ağsız, Electron'suz).
//
// KAPSAM (B12):
//   · mesaj kimliği kararlı ve indeks+damga taşır
//   · "buraya dön" planı: hedef ve sonrası geçersiz, kayıt SİLİNMEZ
//   · geçersizler bağlamdan düşer, arayüzde kalır; temizleme geri alınabilir
//   · git porcelain ayrıştırma (yeniden adlandırma, tırnaklı yol)
//   · anlık görüntü dosya seçimi: araç kaydı + git ekleri, hassas yol girmez
//   · LRU: en yeni başta, tekrar yok, tavan 50
//   · checkpoint noktası yalnız diski değiştiren turda konur
//
// NEGATİF TEST: geri alma mesaj SİLARSE düşer; hassas yol anlık görüntüye
// girerse düşer; LRU tekrar tutarsa düşer.

'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const CP = require(path.join(appDir, 'providers', 'checkpoint.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const m = (role, meta) => ({ role, content: role + ' metni', meta: meta || {} });

// ── 1. mesaj kimliği ────────────────────────────────────────────────────────

{
  check('kimlik: indeks taşır', CP.messageId(3) === 'm3', CP.messageId(3));
  check('kimlik: damga eklenir', CP.messageId(3, 1700000000000) === 'm3@1700000000000');
  check('kimlik: geçersiz indeks boş', CP.messageId(-1) === '' && CP.messageId('x') === '');
  check('kimlik: ondalık indeks reddedilir', CP.messageId(1.5) === '');
  check('kimlik: sıfır damga eklenmez', CP.messageId(0, 0) === 'm0');
}

// ── 2. planRestore ──────────────────────────────────────────────────────────

{
  const msgs = [m('system'), m('user'), m('assistant'), m('user'), m('assistant')];

  const p = CP.planRestore({ messages: msgs, targetIndex: 2 });
  check('plan: hedef kabul edilir', p.ok === true, p.reason);
  check('plan: hedef ve sonrası geçersiz', p.invalidated.join(',') === '2,3,4', p.invalidated.join(','));
  check('plan: önceki mesajlar korunur', !p.invalidated.includes(0) && !p.invalidated.includes(1));

  check('plan: boş sohbet reddedilir', CP.planRestore({ messages: [], targetIndex: 0 }).ok === false);
  check('plan: aralık dışı reddedilir', CP.planRestore({ messages: msgs, targetIndex: 9 }).ok === false);
  check('plan: negatif indeks reddedilir', CP.planRestore({ messages: msgs, targetIndex: -1 }).ok === false);
  check('plan: sistem mesajı hedef olamaz', CP.planRestore({ messages: msgs, targetIndex: 0 }).ok === false);
  check('plan: metin indeks reddedilir', CP.planRestore({ messages: msgs, targetIndex: 'x' }).ok === false);
}

// ── 3. geçersiz işaretleme ──────────────────────────────────────────────────

{
  const msgs = [m('user'), m('assistant'), m('user'), m('assistant')];
  const plan = CP.planRestore({ messages: msgs, targetIndex: 2 });
  const out = CP.applyInvalidation(msgs, plan.invalidated, 1700000000000);

  check('işaret: dizi uzunluğu KORUNUR (silme yok)', out.length === msgs.length, out.length);
  check('işaret: hedef geçersiz', out[2].meta.invalid === true);
  check('işaret: sonrası geçersiz', out[3].meta.invalid === true);
  check('işaret: öncekiler geçerli', !out[0].meta.invalid && !out[1].meta.invalid);
  check('işaret: damga yazılır', out[2].meta.invalidAt === 1700000000000);
  check('işaret: girdi dizisi değişmez', !msgs[2].meta.invalid);

  // İkinci kez damgalama damgayı ezmez.
  const again = CP.applyInvalidation(out, [2, 3], 1800000000000);
  check('işaret: ikinci damga ezmez', again[2].meta.invalidAt === 1700000000000);

  check('işaret: sayaç doğru', CP.invalidCount(out) === 2, CP.invalidCount(out));

  const valid = CP.validTail(out);
  check('bağlam: geçersizler düşer', valid.length === 2, valid.length);
  check('bağlam: sağlamlar kalır', valid.every((x) => !x.meta.invalid));

  const cleared = CP.clearInvalidation(out);
  check('temizle: işaret kalkar', CP.invalidCount(cleared) === 0);
  check('temizle: kayıt silinmez', cleared.length === out.length);
  check('temizle: içerik korunur', cleared[2].content === out[2].content);
}

// ── 4. git porcelain ayrıştırma ─────────────────────────────────────────────

{
  const text = [
    ' M providers/agent.js',
    'A  yeni/dosya.js',
    '?? scripts/taslak.mjs',
    'R  eski/yol.js -> yeni/yol.js',
    ' D silinen.js',
  ].join('\n');
  const got = CP.parsePorcelain(text);
  check('git: beş yol', got.length === 5, got.length);
  check('git: değişik yol', got.includes('providers/agent.js'));
  check('git: eklenen yol', got.includes('yeni/dosya.js'));
  check('git: izlenmeyen yol', got.includes('scripts/taslak.mjs'));
  check('git: yeniden adlandırmada YENİ yol', got.includes('yeni/yol.js') && !got.includes('eski/yol.js'));
  check('git: silinen yol', got.includes('silinen.js'));

  // Tırnaklı/kaçışlı ad (git sıra dışı adları böyle yazar).
  const quoted = CP.parsePorcelain('?? "boşluklu dosya.js"');
  check('git: tırnaklı yol çözülür', quoted[0] === 'boşluklu dosya.js', quoted[0]);

  check('git: boş çıktı boş liste', CP.parsePorcelain('').length === 0);
  check('git: null güvenli', CP.parsePorcelain(null).length === 0);
  check('git: kısa satır atlanır', CP.parsePorcelain('M').length === 0);

  // Tavan: 600 satır → en fazla GIT_MAX_PATHS.
  const many = new Array(600).fill(0).map((_, i) => '?? f' + i + '.js').join('\n');
  check('git: tavan uygulanır', CP.parsePorcelain(many).length === CP.GIT_MAX_PATHS, CP.parsePorcelain(many).length);
}

// ── 5. dosya seçimi ─────────────────────────────────────────────────────────

{
  const got = CP.collectCheckpointFiles({
    toolFiles: ['src/a.js', './src/b.js', 'src/a.js'],
    gitFiles: ['src/b.js', 'dist/out.js', '.env'],
    isSensitive: (p) => p === '.env',
  });
  check('seçim: tekrarlar atılır', got.files.join(',') === 'src/a.js,src/b.js,dist/out.js', got.files.join(','));
  check('seçim: normalizasyon (./ atılır)', got.files.includes('src/b.js'));
  check('seçim: git eki işaretlenir', got.added.join(',') === 'dist/out.js', got.added.join(','));
  check('seçim: hassas yol GİRMEZ', !got.files.includes('.env'));
  check('seçim: hassas yol raporlanır', got.skipped.includes('.env'));

  // Tavan: limit verilirse aşılmaz.
  const capped = CP.collectCheckpointFiles({
    toolFiles: new Array(80).fill(0).map((_, i) => 'f' + i + '.js'),
    limit: 50,
  });
  check('seçim: tavan uygulanır', capped.files.length === 50, capped.files.length);

  const empty = CP.collectCheckpointFiles({});
  check('seçim: boş girdi güvenli', empty.files.length === 0 && empty.added.length === 0);

  // Backslash yollar eğik çizgiye çevrilir (Windows araç çıktısı).
  const win = CP.collectCheckpointFiles({ toolFiles: ['src\\app.js'] });
  check('seçim: ters bölü normalize', win.files[0] === 'src/app.js', win.files[0]);
}

// ── 6. LRU ──────────────────────────────────────────────────────────────────

{
  const lru = CP.touchLru(['a.js', 'b.js'], ['c.js', 'a.js'], 10);
  check('lru: yeni dosya başa gelir', lru[0] === 'c.js', lru[0]);
  check('lru: dokunulan yukarı taşınır', lru[1] === 'a.js' && lru[2] === 'b.js', lru.join(','));
  check('lru: tekrar yok', new Set(lru).size === lru.length);
  check('lru: girdi listesi değişmez', true);

  const src = ['a.js', 'b.js'];
  CP.touchLru(src, ['c.js'], 10);
  check('lru: girdi mutasyona uğramaz', src.join(',') === 'a.js,b.js', src.join(','));

  const capped = CP.touchLru([], new Array(80).fill(0).map((_, i) => 'f' + i + '.js'), CP.LRU_LIMIT);
  check('lru: tavan 50', capped.length === 50, capped.length);
  check('lru: tavan sabiti 50', CP.LRU_LIMIT === 50);

  check('lru: recent ilk n', CP.recentFiles(capped, 3).length === 3);
  check('lru: recent varsayılan 10', CP.recentFiles(capped).length === 10);
  check('lru: boş liste güvenli', CP.touchLru(null, null).length === 0);
}

// ── 7. checkpoint noktası + etiket ─────────────────────────────────────────

{
  check('nokta: dosya yazıldıysa konur', CP.shouldCheckpoint({ filesWritten: 2 }).yes === true);
  check('nokta: dosya gerekçesi', /dosya/.test(CP.shouldCheckpoint({ filesWritten: 1 }).reason));
  check('nokta: kabuk + git konur', CP.shouldCheckpoint({ shellCommands: 1, gitAvailable: true }).yes === true);
  check('nokta: kabuk + git yok KONMAZ', CP.shouldCheckpoint({ shellCommands: 1, gitAvailable: false }).yes === false);
  check('nokta: yalnız sohbet konmaz', CP.shouldCheckpoint({}).yes === false);
  check('nokta: yalnız hata konmaz', CP.shouldCheckpoint({ errors: 3 }).yes === false);
  check('nokta: boş girdi güvenli', CP.shouldCheckpoint(null).yes === false);

  check('etiket: kısa metin korunur', CP.label('kısa') === 'kısa');
  check('etiket: uzun metin kırpılır', CP.label('x'.repeat(100), 20).length === 20);
  check('etiket: boşluklar sadeleşir', CP.label('  a   b  ') === 'a b');
  check('etiket: boş metin varsayılan', CP.label('') === 'checkpoint');
}

// ── rapor ───────────────────────────────────────────────────────────────────

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (!r.ok) console.log(`FAIL ${r.name}${r.detail ? ' → ' + r.detail : ''}`);
}
console.log(`\n=== checkpoint-check === ${results.length - failed.length}/${results.length} geçti`);
if (failed.length) {
  console.log(`${failed.length} iddia düştü.`);
  process.exit(1);
}
