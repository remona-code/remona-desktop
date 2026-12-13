// reMona — bellek örnekleme kapısı.
//
// Neyi ölçer:
//   · ZCode sabitleri birebir mi (0.05 / 0.10 / 300000 / 60000),
//   · kapı karar sırası: ilk → değişti → kalp atışı → sus,
//   · DURUM YALNIZ YAZINCA güncellenir (yoksa yavaş büyüme günlüğü doldurur),
//   · sayaç farkı tek başına yazma sebebidir,
//   · günlük satırı sıralı ve okunur,
//   · örnekleyici: hatalı `usage()` ölçümü DÜŞÜRMEZ (uygulama ölçüm yüzünden
//     çökmez), `tick()` aynı yolu kullanır.
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const M = require(path.join(appDir, 'providers', 'memsample.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

// ── 1. sabitler ────────────────────────────────────────────────────────────
check('sabit: heap oranı 0.05', M.HEAP_DELTA_RATIO === 0.05);
check('sabit: native oranı 0.10', M.NATIVE_DELTA_RATIO === 0.1);
check('sabit: kalp atışı 5 dk', M.HEARTBEAT_MS === 300000);
check('sabit: en kısa aralık 60 sn', M.MIN_SAMPLE_MS === 60000);
check('sabit: örnek alanları', M.SAMPLE_FIELDS.join(',') === 'rssKb,heapUsedKb,heapTotalKb,externalKb,arrayBuffersKb');

// ── 2. countersDiffer ─────────────────────────────────────────────────────
check('sayaç: aynı nesne fark değil', M.countersDiffer({ a: 1 }, { a: 1 }) === false);
check('sayaç: tek fark yeter', M.countersDiffer({ a: 1 }, { a: 2 }) === true);
check('sayaç: yeni anahtar fark', M.countersDiffer({ a: 1 }, { a: 1, b: 2 }) === true);
check('sayaç: kaybolan anahtar fark', M.countersDiffer({ a: 1, b: 2 }, { a: 1 }) === true);
check('sayaç: boş nesneler fark değil', M.countersDiffer({}, {}) === false);
check('sayaç: tanımsız girdi çökertmez', M.countersDiffer(null, undefined) === false);

// ── 3. exceedsRatio ───────────────────────────────────────────────────────
check('oran: %5 üstü fark', M.exceedsRatio(106, 100, 0.05) === true);
check('oran: tam %5 fark DEĞİL (katı >)', M.exceedsRatio(105, 100, 0.05) === false);
check('oran: azalma da farktır', M.exceedsRatio(90, 100, 0.05) === true);
check('oran: sayı değilse false', M.exceedsRatio(undefined, 100, 0.05) === false);
check('oran: sıfır tabanı korunur', M.exceedsRatio(1, 0, 0.05) === true);

// ── 4. sampleFromUsage / bytesToKb ────────────────────────────────────────
check('bayt→KiB yuvarlanır', M.bytesToKb(1536) === 2);
check('örnek: rss taşınır', M.sampleFromUsage({ rss: 1024 * 1024 }).rssKb === 1024);
check('örnek: arrayBuffers taşınır', M.sampleFromUsage({ arrayBuffers: 2048 }).arrayBuffersKb === 2);
check('örnek: eksik alan yazılmaz', M.sampleFromUsage({ rss: 1024 }).heapUsedKb === undefined);
check('örnek: sayı olmayan yok sayılır', M.sampleFromUsage({ rss: 'x' }).rssKb === undefined);
check('örnek: boş nesne çökertmez', Object.keys(M.sampleFromUsage(null)).length === 0);

// ── 5. kapı karar sırası ──────────────────────────────────────────────────
{
  const g = M.createMemorySampleWriteGate();
  const base = { heapUsedKb: 1000, rssKb: 2000, externalKb: 500, counters: { a: 1 } };
  check('kapı: ilk örnek yazılır', g.evaluate({ ...base }, 0) === 'first');
  check('kapı: aynı örnek hemen yazılmaz', g.evaluate({ ...base }, 1000) === null);
  check('kapı: 5 dk sonra kalp atışı', g.evaluate({ ...base }, 300000) === 'heartbeat');
  check('kapı: kalp atışı beklemeden olmaz', g.evaluate({ ...base }, 400000) === null);
  check('kapı: heap %6 artış yazar', g.evaluate({ ...base, heapUsedKb: 1060 }, 500000) === 'changed');
  check('kapı: rss %11 artış yazar', g.evaluate({ ...base, rssKb: 2220 }, 600000) === 'changed');
  check('kapı: external %11 artış yazar', g.evaluate({ ...base, externalKb: 555 }, 700000) === 'changed');
  check('kapı: sayaç değişimi yazar', g.evaluate({ ...base, counters: { a: 2 } }, 800000) === 'changed');
  // Sayaç tabanı da güncellendi: önceki adımda {a:2} yazıldı.
  check('kapı: küçük oynama yazmaz', g.evaluate({ ...base, heapUsedKb: 1010, counters: { a: 2 } }, 900000) === null);

  // DURUM YALNIZ YAZINCA güncellenir: eşiği aşan örnek yazılır, sonraki aynı
  // örnek (eşik hâlâ 1000'e göre aşılmış olsa da) esas alınan değer o olduğu
  // için artık susar.
  const g2 = M.createMemorySampleWriteGate();
  g2.evaluate({ heapUsedKb: 1000 }, 0);
  check('kapı: aşan örnek yazar', g2.evaluate({ heapUsedKb: 2000 }, 1000) === 'changed');
  check('kapı: yeni taban güncellendi', g2.evaluate({ heapUsedKb: 2000 }, 2000) === null);
  check('kapı: peek son yazılanı verir', g2.peek().heapUsedKb === 2000);
  g2.reset();
  check('kapı: sıfırlama ilk örneğe döner', g2.evaluate({ heapUsedKb: 2000 }, 3000) === 'first');
}

// ── 6. özel eşikler ───────────────────────────────────────────────────────
{
  const g = M.createMemorySampleWriteGate({ heapDeltaRatio: 0.5, heartbeatMs: 1000 });
  g.evaluate({ heapUsedKb: 1000 }, 0);
  check('eşik: %50 altı artış yazmaz', g.evaluate({ heapUsedKb: 1100 }, 500) === null);
  check('eşik: %50 üstü artış yazar', g.evaluate({ heapUsedKb: 1600 }, 800) === 'changed');
  check('eşik: özel kalp atışı 1 sn', g.evaluate({ heapUsedKb: 1600 }, 2000) === 'heartbeat');
}

// ── 7. günlük satırı ──────────────────────────────────────────────────────
{
  const line = M.formatMemorySampleLine({ rssKb: 2048, heapUsedKb: 1024, counters: { 'mcp.calls': 3, 'agent.turns': 1 } }, 'changed');
  check('satır: başlık', line.startsWith('[memory] role=main reason=changed'));
  check('satır: alan sırası', line.indexOf('rssKb=2048') < line.indexOf('heapUsedKb=1024'));
  check('satır: sayaçlar sıralı', line.indexOf('agent.turns=1') < line.indexOf('mcp.calls=3'));
  check('satır: NaN yazılmaz', !M.formatMemorySampleLine({ rssKb: NaN }, 'first').includes('rssKb'));
  check('satır: role değiştirilebilir', M.formatMemorySampleLine({ rssKb: 1 }, 'first', 'renderer').includes('role=renderer'));
}

// ── 8. örnekleyici ────────────────────────────────────────────────────────
{
  const lines = [];
  let clock = 0;
  const s = M.start({
    log: (l) => lines.push(l),
    usage: () => ({ rss: 2048 * 1024, heapUsed: 1024 * 1024, external: 0, heapTotal: 4096 * 1024 }),
    now: () => clock,
    counters: () => ({ turns: 0 }),
    intervalMs: 1000,
  });
  check('örnekleyici: tick ilk yazmada first', s.tick() === 'first');
  check('örnekleyici: günlük satırı yazıldı', lines.length === 1 && lines[0].includes('heapUsedKb=1024'));
  clock = 1000;
  check('örnekleyici: ikinci tick susar', s.tick() === null);
  check('örnekleyici: günlük hâlâ tek satır', lines.length === 1);
  s.stop();
  check('örnekleyici: stop sonrası tick hâlâ çalışır (elle)', typeof s.tick === 'function');

  const bad = M.start({ usage: () => { throw new Error('yok'); }, log: () => { throw new Error('yok'); } });
  check('örnekleyici: hatalı usage düşürmez', bad.tick() === null);
  bad.stop();
}

// ── rapor ─────────────────────────────────────────────────────────────────
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok);
console.log('=== memsample-check ===');
for (const f of failed) console.log(`FAIL ${f.name}${f.detail ? ` — ${f.detail}` : ''}`);
console.log(`${passed}/${results.length} geçti`);
process.exit(failed.length ? 1 : 0);
