#!/usr/bin/env node
// reMona — sohbet deposu YEDEKLERİ: sıkıştırma, pencere (5 dk) ve budama.
//
// Electron GEREKMEZ: denetlenen modül (providers/store-backup.js) saf Node'dur
// (fs + zlib) ve geçici bir dizinde sürülür. Denetlenen sözler:
//
//   1) Yedek GZIP'li yazılır ve geri açıldığında kaynakla BİREBİR aynıdır —
//      kurtarma değeri ham kopyadan farklı değildir (yalnız disk 10 kat küçük).
//   2) Pencere korunur: 5 dakika içinde ikinci yedek ALINMAZ (her kayıt diske
//      bir anlık görüntü yazmasın), `force` bunu bilerek aşar.
//   3) Budama: en yeni KEEP yedek kalır, eskiler silinir; sıralama ada göre
//      DEĞİL damgaya göredir (`.gz` uzantısı ad sıralamasını kaydırır).
//   4) Göç (compactLegacy): sıkıştırmasız eski yedekler .gz'e çevrilir, kimlik
//      (damga) ve içerik korunur; ikinci koşu hiçbir şey yapmaz (idempotent).
//   5) Kısmi yazım artığı (.tmp) ne listeye geçerli yedek diye girer ne de
//      pencereyi kilitler — ve süpürülür.
//
// Kullanım: node tools/storebackup-check.mjs
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const bk = require(path.join(appDir, 'providers', 'store-backup.js'));

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra ? '  → ' + extra : '')); }
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-storebackup-'));
const dir = path.join(root, 'userData');
fs.mkdirSync(dir, { recursive: true });
// Yeterince büyük bir store: 200 baytlık eşiğin üstünde ve sıkıştırılabilir.
const store = path.join(dir, 'store.json');
const body = JSON.stringify({
  version: 1,
  config: { workspace: 'C:/ws', permMode: 'full', _pad: 'x'.repeat(4000) },
  chats: Array.from({ length: 20 }, (_, i) => ({ id: 'c' + i, title: 'sohbet ' + i, updatedAt: 1000 + i })),
}, null, 2);
fs.writeFileSync(store, body, 'utf8');

const listed = () => fs.readdirSync(dir).filter((f) => f.startsWith('store.json.bak-')).sort();
const gunzip = (p) => zlib.gunzipSync(fs.readFileSync(p)).toString('utf8');
const T0 = 1_700_000_000_000; // sabit damga: test saate bağlı olmasın

// ── 1) yazım + sıkıştırma ───────────────────────────────────────────────────
const first = await bk.writeBackup(store, { now: T0 });
ok(first.ok === true, 'A: yedek yazıldı', JSON.stringify(first));
ok(first.name === 'store.json.bak-' + T0 + '.gz', 'A: ad damgayı ve .gz uzantısını taşır', String(first.name));
const firstPath = path.join(dir, first.name);
ok(fs.existsSync(firstPath), 'A: dosya diskte');
ok(gunzip(firstPath) === body, 'A: geri açılan içerik kaynakla BİREBİR aynı (kurtarma değeri korunur)');
const rawSize = Buffer.byteLength(body);
const gzSize = fs.statSync(firstPath).size;
ok(gzSize < rawSize, `A: sıkıştırma gerçekten küçültür (${rawSize} → ${gzSize} bayt)`);

// ── 2) pencere (5 dk) ──────────────────────────────────────────────────────
const early = await bk.writeBackup(store, { now: T0 + 60_000 });
ok(early.ok === false && early.skipped === 'aralık', 'B: 5 dk dolmadan yedek ALINMAZ', JSON.stringify(early));
ok(listed().length === 1, 'B: ikinci yedek diske yazılmadı');
const forced = await bk.writeBackup(store, { now: T0 + 60_000, force: true });
ok(forced.ok === true, 'B: force pencereyi bilerek aşar');
// Pencere EN YENİ yedeğe göre ölçülür: ara bir yedek onu ileri iter (aralık
// "son yedekten bu yana" anlamına gelir, "ilk yedekten bu yana" değil).
const stillEarly = await bk.writeBackup(store, { now: T0 + 60_000 + bk.MIN_INTERVAL_MS - 1000 });
ok(stillEarly.ok === false && stillEarly.skipped === 'aralık', 'B: pencere EN YENİ yedeğe göre ölçülür');
const late = await bk.writeBackup(store, { now: T0 + 60_000 + bk.MIN_INTERVAL_MS + 1 });
ok(late.ok === true, 'B: pencere dolunca yeni yedek alınır');

// ── 3) budama + damga sıralaması ───────────────────────────────────────────
// 12 yedek daha üret: toplam 13 > KEEP(10) → en eskiler gitmeli.
for (let i = 0; i < 12; i++) {
  await bk.writeBackup(store, { now: T0 + (i + 2) * (bk.MIN_INTERVAL_MS + 1), force: true });
}
const after = await bk.listBackups(dir);
ok(after.length === bk.KEEP, `C: en çok ${bk.KEEP} yedek tutulur`, String(after.length));
ok(after.every((b) => /\.gz$/.test(b.name)), 'C: kalan yedeklerin hepsi sıkıştırılmış');
ok(after[after.length - 1].ts > after[0].ts, 'C: liste eskiden yeniye (damgaya göre) sıralı');
ok(fs.existsSync(path.join(dir, first.name)) === false, 'C: pencerenin ilk yedeği (en eski) budandı');
// Ad sıralaması ile damga sıralaması AYNI olmalı (.gz uzantısı kaydırmasın).
const byName = after.map((b) => b.name).slice().sort();
ok(JSON.stringify(byName) === JSON.stringify(after.map((b) => b.name)),
  'C: damga sıralaması ad sıralamasıyla tutarlı (13 haneli damga + .gz)');

// ── 4) tanınmayan adlar listeye girmez ────────────────────────────────────
fs.writeFileSync(path.join(dir, 'store.json.bak-elle'), 'x');
fs.writeFileSync(path.join(dir, 'providers.json.bak-1792263686217'), 'y');
fs.writeFileSync(path.join(dir, 'store.json'), body, 'utf8');
const names = (await bk.listBackups(dir)).map((b) => b.name);
ok(!names.includes('store.json.bak-elle'), 'D: elle konmuş ad yedek sayılmaz');
ok(!names.includes('providers.json.bak-1792263686217'), 'D: providers yedeği sohbet yedeğiyle karışmaz');

// ── 5) kısmi yazım artığı ─────────────────────────────────────────────────
// Yarım kalmış .tmp ne geçerli yedek sayılmalı ne de pencereyi kilitlemeli.
const partial = path.join(dir, 'store.json.bak-' + (T0 + 10 * bk.MIN_INTERVAL_MS) + '.gz.tmp');
fs.writeFileSync(partial, 'yarim');
ok(!(await bk.listBackups(dir)).some((b) => b.name.endsWith('.tmp')), 'E: kısmi artık listeye girmez');
const afterPartial = await bk.writeBackup(store, { now: T0 + 9 * bk.MIN_INTERVAL_MS, force: true });
ok(afterPartial.ok === true, 'E: kısmi artık pencereyi kilitlemez');
ok(!fs.existsSync(partial), 'E: kısmi artık süpürülür');

// ── 6) eski (sıkıştırmasız) yedeklerin göçü ───────────────────────────────
const legacyDir = path.join(root, 'legacy');
fs.mkdirSync(legacyDir, { recursive: true });
const legacyBodies = new Map();
for (const t of [T0, T0 + 60000, T0 + 120000]) {
  const name = 'store.json.bak-' + t;
  fs.writeFileSync(path.join(legacyDir, name), body + '\n// ' + t);
  legacyBodies.set(name, body + '\n// ' + t);
}
fs.writeFileSync(path.join(legacyDir, 'store.json'), body, 'utf8');
const conv = await bk.compactLegacy(legacyDir);
ok(conv.converted === 3 && conv.failed === 0, 'F: 3 ham yedek sıkıştırıldı', JSON.stringify(conv));
ok(fs.readdirSync(legacyDir).every((f) => !/^store\.json\.bak-\d+$/.test(f)), 'F: ham kopya kalmadı');
let identityKept = true;
for (const [name, content] of legacyBodies) {
  const gz = path.join(legacyDir, name + '.gz');
  if (!fs.existsSync(gz) || gunzip(gz) !== content) identityKept = false;
}
ok(identityKept, 'F: damga korunur ve içerik kayıpsız (ad + .gz)');
const again = await bk.compactLegacy(legacyDir);
ok(again.converted === 0 && again.removed === 0, 'F: ikinci koşu hiçbir şey yapmaz (idempotent)', JSON.stringify(again));
ok((await bk.listBackups(legacyDir)).length === 3, 'F: göç sonrası liste aynı (3 yedek)');

// ── 7) dar boğaz: yedek dosyası yoksa/yazılamıyorsa sessiz kalır ──────────
const missing = await bk.writeBackup(path.join(dir, 'yok.json'), { now: T0, force: true });
ok(missing.ok === false && !missing.error, 'G: kaynak yoksa fırlatmaz, sadece atlar', JSON.stringify(missing));

fs.rmSync(root, { recursive: true, force: true });

console.log('\nsohbet yedeği denetimi: ' + pass + ' geçti, ' + fail + ' düştü');
process.exit(fail ? 1 : 0);
