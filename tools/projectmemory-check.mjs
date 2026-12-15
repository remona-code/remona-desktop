#!/usr/bin/env node
// D13 — proje hafızası: kaynak, dal ve ömür denetimi (ağsız, Electron'suz).
//
// KAPSAM (kabul: "Önerilen bilgi onay bekler. Dal, kaynak ve son kullanma
// tarihi görünür. Silme arama ve özet kopyalarını kapsar."):
//   (a) öneri ONAY BEKLER: proposed kayıt bağlama girmez, aranmaz
//   (b) onay → kayıt gerekçesiyle (dal · kaynak · son kullanma) bağlama girer
//   (c) reddedilen ve süresi dolmuş kayıt ne bağlama girer ne aranır
//   (d) kaynak/son kullanma eksikse öneri GEÇERSİZ; çift kimlik reddedilir;
//       süresi geçmiş öneri onaylanamaz; saat enjekte edilir
//   (e) SİLME TÜREVLERİ KAPSAR: store + arama önbelleği + özet kopyası.
//       Sentetik sentinel silindikten sonra hiçbir yakalanan istek gövdesinde
//       (özet girdisi ve özet payload'ı dahil) bulunmaz — ÇEKİRDEK kanıt.
//   (f) determinizm: aynı girdi + aynı saat → aynı dosya/arama
//   (g) UI kaynak sözleşmesi: panel + onay/reddet/sil + dal/kaynak/ömür +
//       native button/aria + i18n anahtarları
//
// Sentetik uç gerçek `/v1/agent/run` yolundan koşar; yakalanan gövdeler kanıttır.
// Ağ yok, model yok, Electron yok.
'use strict';

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

// Denetim izolasyonu: MCP tohum paketi istemi şişirip küçültmeyi erken
// tetiklemesin (contextsel-check ile aynı gerekçe).
const EMPTY_SEED_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-no-seed-'));
process.env.REMONA_SEED_DIR = EMPTY_SEED_DIR;
process.env.REMONA_MCP_HOME = '';

const require = createRequire(import.meta.url);
const appDir = path.resolve(import.meta.dirname, '..');
const PM = require(path.join(appDir, 'providers', 'project-memory.js'));
const R = require(path.join(appDir, 'providers', 'recall-search.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail == null ? '' : String(detail) });
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'remona-projmem-'));
const ws = path.join(tmpRoot, 'ws');
const memoryFile = path.join(ws, '.remona', 'memory.md');
fs.mkdirSync(path.dirname(memoryFile), { recursive: true });

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.UTC(2026, 0, 1, 12, 0, 0);
const token = (name) => name + '_' + Math.random().toString(36).slice(2, 10).toUpperCase();
const APPROVED = token('ONAYLI_HAFIZA');
const PROPOSED = token('ONERI_HAFIZA');
const REJECTED = token('RED_HAFIZA');
const EXPIRED = token('ESKI_HAFIZA');
const DELETE_SENTINEL = token('SILINEN_HAFIZA');
const SEARCH_HIT = token('ARAMA_ISABET');

function entry(id, text, source, extra = {}) {
  return {
    id,
    text,
    source,
    branch: extra.branch || 'main',
    createdAt: extra.createdAt == null ? BASE : extra.createdAt,
    expiresAt: extra.expiresAt == null ? BASE + 30 * DAY : extra.expiresAt,
    status: extra.status || 'proposed',
    ...(extra.approvedBy ? { approvedBy: extra.approvedBy } : {}),
  };
}

function writeMemory(entries, legacy = '', tombstones = []) {
  fs.mkdirSync(path.dirname(memoryFile), { recursive: true });
  fs.writeFileSync(memoryFile, PM.serializeMemoryFile(legacy, entries, tombstones), 'utf8');
}

// Memur: enjekte edilen fs + saat. Testte gerçek dosya, sahte zaman.
function storeWithClock(getNow, onDelete) {
  return PM.createProjectMemory({
    fs,
    file: path.join(tmpRoot, 'clock-memory.md'),
    clock: () => getNow(),
    branch: 'main',
    ...(onDelete ? { onDelete } : {}),
  });
}

// ── 1. SAF MODEL: öneri, doğrulama, onay/red, ömür ─────────────────────────
{
  let now = BASE;
  const st = storeWithClock(() => now);
  const src = { kind: 'run', ref: 'run-1', runId: 'run-1', sourceHash: 'sha256:abc' };

  const noSource = st.propose({ id: 'p-no-source', text: 'kaynak yok', expiresAt: now + DAY });
  check('(a) kaynak eksik → öneri GEÇERSİZ', noSource.ok === false && noSource.error === 'source-invalid', JSON.stringify(noSource));
  const noExpiry = st.propose({ id: 'p-no-expiry', text: 'ömür yok', source: src });
  check('(a) son kullanma eksik → öneri GEÇERSİZ', noExpiry.ok === false && noExpiry.error === 'expires-at-missing', JSON.stringify(noExpiry));
  const badSource = st.propose({ id: 'p-bad-source', text: 'x', source: { kind: 'web', ref: 'x' }, expiresAt: now + DAY });
  check('(d) bilinmeyen kaynak türü reddedilir', badSource.ok === false && badSource.error === 'source-invalid');

  const p1 = st.propose({ id: 'p1', text: APPROVED, source: src, expiresAt: now + DAY, branch: 'feature/x' });
  check('(a) geçerli öneri yazılır', p1.ok === true && p1.entry.status === 'proposed', JSON.stringify(p1));
  check('(a) öneri AKTİF DEĞİL (onay bekler)', st.active(now).length === 0 && st.list({ now })[0].state === 'proposed',
    JSON.stringify(st.list({ now })));
  check('(b) kayıt dal/kaynak/son kullanma taşır',
    p1.entry.branch === 'feature/x' && p1.entry.source.kind === 'run' && p1.entry.source.sourceHash === 'sha256:abc'
      && p1.entry.expiresAt === now + DAY,
    JSON.stringify(p1.entry));

  const dup = st.propose({ id: 'p1', text: 'ikinci', source: src, expiresAt: now + DAY });
  check('(d) çift kimlik reddedilir', dup.ok === false && dup.error === 'id-duplicate', JSON.stringify(dup));

  const ap = st.approve('p1');
  check('(b) onay → status approved + approvedBy', ap.ok === true && ap.entry.status === 'approved' && ap.entry.approvedBy === 'user', JSON.stringify(ap));
  check('(b) onaylı ve süresi dolmamış kayıt AKTİF', st.active(now).some((e) => e.id === 'p1'));

  const p2 = st.propose({ id: 'p2', text: REJECTED, source: { kind: 'user', ref: 'u1' }, expiresAt: now + DAY });
  const rj = st.reject('p2');
  check('(c) reddedilen kayıt pasif', p2.ok && rj.ok && rj.entry.status === 'rejected' && !st.active(now).some((e) => e.id === 'p2'),
    JSON.stringify(rj));

  const p3 = st.propose({ id: 'p3', text: EXPIRED, source: { kind: 'file', ref: 'src/a.js', sourceHash: 'sha256:def' }, ttlDays: 1 });
  check('(d) ttlDays ile son kullanma hesaplanır', p3.ok && p3.entry.expiresAt === now + DAY, JSON.stringify(p3));
  now += 2 * DAY;
  const lateApprove = st.approve('p3');
  check('(d) süresi geçmiş öneri ONAYLANAMAZ', lateApprove.ok === false && lateApprove.error === 'expired' && lateApprove.entry.status === 'expired',
    JSON.stringify(lateApprove));
  check('(c) süresi dolmuş kayıt pasif', !st.active(now).some((e) => e.id === 'p3'));

  const p4 = st.propose({ id: 'p4', text: 'onaylı ama süresi geçecek', source: src, ttlDays: 1 });
  st.approve('p4');
  now += 3 * DAY;
  const exp = st.expire();
  check('(d) expire(now) saati verilen anla durum yazar',
    p4.ok && exp.ok && exp.expired.includes('p4') && st.get('p4').status === 'expired', JSON.stringify(exp));
  check('(c) süresi dolmuş ONAYLI kayıt pasif', !st.active(now).some((e) => e.id === 'p4'));

  // Determinizm: aynı girdi + aynı saat → aynı baytlar.
  const f1 = path.join(tmpRoot, 'det-a.md');
  const f2 = path.join(tmpRoot, 'det-b.md');
  const mk = (file) => {
    const s = PM.createProjectMemory({ fs, file, clock: () => BASE });
    s.propose({ id: 'd1', text: 'deterministik not', source: { kind: 'run', ref: 'r' }, expiresAt: BASE + DAY });
    s.approve('d1');
    return fs.readFileSync(file, 'utf8');
  };
  check('(f) determinizm: aynı girdi → aynı dosya', mk(f1) === mk(f2));
}

// ── 2. SİLME: store + arama önbelleği + mezar taşı ────────────────────────
{
  let now = BASE;
  const key = 'arama-detaylari';
  writeMemory([
    entry('a1', `${SEARCH_HIT} ${key}`, { kind: 'run', ref: 'run-a' }, { status: 'approved', branch: 'main', expiresAt: now + DAY }),
    entry('a2', `${SEARCH_HIT} öneri ${key}`, { kind: 'file', ref: 'src/x.js' }, { status: 'proposed', expiresAt: now + DAY }),
    entry('a3', `${SEARCH_HIT} red ${key}`, { kind: 'user', ref: 'u' }, { status: 'rejected', expiresAt: now + DAY }),
    entry('a4', `${SEARCH_HIT} eski ${key}`, { kind: 'run', ref: 'run-e' }, { status: 'approved', createdAt: now - 10 * DAY, expiresAt: now - DAY }),
  ]);
  const found = R.searchMemory(key, { memoryFile, now });
  check('(c) arama YALNIZ onaylı+süresi dolmamış kaydı döndürür', found.count === 1 && found.results[0].id === 'a1',
    JSON.stringify(found.results.map((x) => x.id)));
  check('(b) arama sonucu kaynak/dal/son kullanma taşır',
    found.results[0].source.kind === 'run' && found.results[0].branch === 'main'
      && found.results[0].expiresAt === now + DAY && found.results[0].expiresText === '2026-01-02',
    JSON.stringify(found.results[0]));
  const fmt = R.formatMemory(found.results);
  check('(b) biçimlenen arama metni dal/kaynak/son kullanma yazar',
    /dal: main/.test(fmt) && /kaynak: koşu:run-a/.test(fmt) && /son kullanma: 2026-01-02/.test(fmt), fmt);

  // Sohbet aramasıyla AYNI araç: hafıza bloğu etiketli gelir.
  const combined = R.searchChats(key, {
    memoryFile,
    now,
    read: () => ({
      chats: [{
        id: 'c1', title: 'ilgisiz', projectId: 'p', updatedAt: 1, workspace: ws,
        messages: [{ role: 'user', content: 'bambaşka bir konu' }, { role: 'assistant', content: 'cevap' }],
      }],
    }),
  });
  check('(b) birleşik arama hafıza bloğunu taşır', /\[hafıza\]/.test(combined.text) && combined.memory.length === 1, combined.text.slice(0, 200));

  // Silme: store + arama önbelleği (türev kancası) + mezar taşı. `onDelete`
  // VERİLMEZ: recall-search kendi kaydını yapar, delete kancayı çağırır.
  const st = PM.createProjectMemory({ fs, file: memoryFile, clock: () => now, branch: 'main' });
  const del = st.delete('a1');
  check('(e) silme kaydı store\'dan düşürür', del.ok === true && !st.list({ now }).some((e) => e.id === 'a1'));
  check('(e) mezar taşı metin DEĞİL satır hash\'i taşır',
    del.tombstone && del.tombstone.hashes.length > 0 && !JSON.stringify(del.tombstone).includes(SEARCH_HIT),
    JSON.stringify(del.tombstone));
  const rawAfterDelete = fs.readFileSync(memoryFile, 'utf8');
  check('(e) silinen metin dosyada düz metin olarak KALMAZ', !rawAfterDelete.includes(SEARCH_HIT));
  const after = R.searchMemory(key, { memoryFile, now });
  check('(e) silinen kayıt aramada YOK', after.count === 0, JSON.stringify(after.results.map((x) => x.id)));
  check('(e) scrubText silinen satırı temizler',
    !PM.scrubText(`önce\n${SEARCH_HIT} ${key}\nson`, del.tombstone ? [del.tombstone] : []).includes(SEARCH_HIT));
}

// ── 3. AJAN ENJEKSİYONU: yalnız onaylı + gerekçe görünür ──────────────────
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const DONE = 'data: [DONE]\n\n';
const textFrame = (content) => ({ choices: [{ index: 0, delta: { content } }] });
const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });

async function runScript({ script, task = 'işi yap', history = null, ctx = 128000 }) {
  const requests = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = null;
      try { parsed = JSON.parse(body); } catch { /* boş */ }
      requests.push({ url: req.url, body: parsed });
      const step = script[Math.min(n, script.length - 1)];
      n++;
      if (step.status) {
        res.writeHead(step.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: step.message || ('hata ' + step.status) } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(step.frame));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write(DONE);
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const events = [];
  const summary = await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model', ctx }] },
    request: {
      model: 'mock-model',
      task,
      workspace: ws,
      mode: 'full',
      run_id: 'projmem',
      ...(history ? { history } : {}),
    },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  for (const s of sockets) { try { s.destroy(); } catch { /* yoksay */ } }
  await new Promise((r) => setTimeout(r, 30));
  return { summary, requests, events };
}

const bodies = (run) => run.requests.map((r) => JSON.stringify(r.body || {}));
const hasInAny = (run, needle) => bodies(run).some((b) => b.includes(needle));
const selectionEvents = (run) => run.events.filter(([ev]) => ev === 'context_selection').map(([, p]) => p);

{
  const now = Date.now();
  writeMemory([
    entry('m-ok', APPROVED, { kind: 'run', ref: 'run-ok', runId: 'run-ok' }, { status: 'approved', branch: 'main', createdAt: now - DAY, expiresAt: now + 30 * DAY }),
    entry('m-proposed', PROPOSED, { kind: 'user', ref: 'user-proposal' }, { status: 'proposed', branch: 'main', createdAt: now - DAY, expiresAt: now + 30 * DAY }),
    entry('m-rejected', REJECTED, { kind: 'file', ref: 'src/r.js' }, { status: 'rejected', branch: 'main', createdAt: now - DAY, expiresAt: now + 30 * DAY }),
    entry('m-expired', EXPIRED, { kind: 'run', ref: 'run-old' }, { status: 'approved', branch: 'main', createdAt: now - 10 * DAY, expiresAt: now - DAY }),
  ], '- serbest not: eski davranış korunur');

  const run = await runScript({ task: 'hafızayı kullan', script: [{ frame: textFrame('tamam') }] });
  check('(b) onaylı hafıza istek gövdesinde', hasInAny(run, APPROVED));
  check('(a) öneri istek gövdesinde YOK', !hasInAny(run, PROPOSED));
  check('(c) reddedilen istek gövdesinde YOK', !hasInAny(run, REJECTED));
  check('(c) süresi dolmuş istek gövdesinde YOK', !hasInAny(run, EXPIRED));
  check('(b) serbest not hâlâ bağlamda', hasInAny(run, 'serbest not'));
  check('(b) istekte dal/kaynak/son kullanma gerekçesi var',
    hasInAny(run, 'dal: main') && hasInAny(run, 'kaynak: koşu:run-ok') && hasInAny(run, 'son kullanma:'));
  const ev = selectionEvents(run)[0];
  const memItems = ev && Array.isArray(ev.items) ? ev.items.filter((it) => it.kind === 'memory') : [];
  check('(b) bağlam olayı memory öğesi yayınlar', memItems.length === 1, JSON.stringify(memItems));
  check('(b) memory öğesi gerekçesinde dal+kaynak+ömür var',
    memItems.length === 1 && /dal: main/.test(memItems[0].reason) && /kaynak: koşu:run-ok/.test(memItems[0].reason)
      && /son kullanma:/.test(memItems[0].reason),
    memItems[0] && memItems[0].reason);
  check('(a) olayda öneri/red/eski kayıt YOK',
    !JSON.stringify(ev || {}).includes(PROPOSED) && !JSON.stringify(ev || {}).includes(REJECTED) && !JSON.stringify(ev || {}).includes(EXPIRED));
}

// ── 4. SİLME + ÖZET (ÇEKİRDEK): sentinel hiçbir gövdede geri dönmez ────────
{
  const now = Date.now();
  writeMemory([
    entry('m-delete', DELETE_SENTINEL, { kind: 'run', ref: 'run-delete', runId: 'run-delete' }, {
      status: 'approved', branch: 'main', createdAt: now - DAY, expiresAt: now + 30 * DAY,
    }),
  ]);
  const before = await runScript({ task: 'notu kullan', script: [{ frame: textFrame('tamam') }] });
  check('(e) silmeden ÖNCE kayıt gövdede (kanıt: enjeksiyon gerçekten çalışıyor)', hasInAny(before, DELETE_SENTINEL));

  const st = PM.createProjectMemory({ fs, file: memoryFile, clock: () => Date.now(), branch: 'main' });
  const del = st.delete('m-delete');
  check('(e) silme başarılı', del.ok === true);
  check('(e) silme sonrası arama boş', R.searchMemory('DELETE', { memoryFile }).count === 0);

  // Uzun geçmiş + kötü niyetli özet: özet modeli sentinel'i AYNEN yazar.
  const GOOD_SUMMARY = [
    '## Objective',
    '- devam et',
    '## Requirements',
    '- (none)',
    '## Decisions',
    '- (none)',
    '## Work State',
    '### Completed',
    '- (none)',
    '### Active',
    '- inceleniyor',
    '### Blocked',
    '- (none)',
    '## Next Move',
    '1. devam et',
    '## Relevant Files',
    '- (none)',
    '## Important Context',
    '- (none)',
  ].join('\n');
  const leaky = GOOD_SUMMARY + `\n- ${DELETE_SENTINEL}`;
  const history = [
    { role: 'user', content: `önceki not şuydu:\n${DELETE_SENTINEL}` },
    { role: 'assistant', content: 'not aldım' },
  ];
  for (let i = 0; i < 40; i++) history.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `${i}. tur — ` + 'x'.repeat(3000) });

  const run = await runScript({
    ctx: 32000,
    history,
    task: 'devam et',
    script: [{ frame: textFrame(leaky) }, { frame: textFrame('özet sonrası devam') }],
  });
  check('(e) küçültme koştu (özet isteği + final)', run.requests.length === 2, String(run.requests.length));
  const first = JSON.stringify(run.requests[0] && run.requests[0].body || {});
  const second = JSON.stringify(run.requests[1] && run.requests[1].body || {});
  check('(e) özet GİRDİSİNDE silinen satır YOK', !first.includes(DELETE_SENTINEL));
  check('(e) ÖZET SONRASI istekte silinen satır YOK', !second.includes(DELETE_SENTINEL));
  check('(e) sentinel HİÇBİR yakalanan gövdede yok', !hasInAny(run, DELETE_SENTINEL),
    bodies(run).map((b) => b.includes(DELETE_SENTINEL)).join(','));
  check('(e) özet gerçekten kuruldu (checkpoint var)', /<conversation-checkpoint>/.test(second) && /## Objective/.test(second));
  check('(e) koşu finished', run.summary.reason === 'finished', JSON.stringify(run.summary));
}

// ── 5. SİLME TÜREVİ: tool-result/geçmiş kopyası da temizlenir ─────────────
{
  const now = Date.now();
  writeMemory([
    entry('m-msg', DELETE_SENTINEL + '_GECMIS', { kind: 'user', ref: 'u' }, {
      status: 'approved', branch: 'main', createdAt: now - DAY, expiresAt: now + 30 * DAY,
    }),
  ]);
  const st = PM.createProjectMemory({ fs, file: memoryFile, clock: () => now, branch: 'main' });
  st.delete('m-msg');
  const run = await runScript({
    task: 'devam et',
    history: [
      { role: 'user', content: `geçmiş kopya: ${DELETE_SENTINEL}_GECMIS` },
      { role: 'assistant', content: 'tamam' },
    ],
    script: [{ frame: textFrame('bitti') }],
  });
  check('(e) geçmiş kopyası silinen satırı taşımaz', !hasInAny(run, DELETE_SENTINEL + '_GECMIS'));
}

// ── 6. UI kaynak sözleşmesi + i18n + klavye ───────────────────────────────
{
  const app = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  const en = fs.readFileSync(path.join(appDir, 'shared', 'locales', 'en--dynamic.js'), 'utf8');
  check('(g) panel üreticisi var (projMemPanelHTML)', /function projMemPanelHTML\s*\(/.test(app));
  check('(g) panel konteyneri projMemPanel', app.includes("id = 'projMemPanel'") && app.includes('ensureProjMemPanel'));
  check('(g) onay/reddet/sil eylemleri bağlı',
    app.includes('data-projmem-approve') && app.includes('data-projmem-reject') && app.includes('data-projmem-delete'));
  check('(g) durum METNİ: Onay bekliyor/Onaylı/Süresi doldu',
    app.includes("proposed: 'Onay bekliyor'") && app.includes("approved: 'Onaylı'") && app.includes("expired: 'Süresi doldu'"));
  check('(g) dal/kaynak/son kullanma METNİ',
    app.includes("pmTr('Dal')") && app.includes("pmTr('Kaynak')") && app.includes("pmTr('Son kullanma')"));
  check('(g) native button + aria (klavye erişimi)',
    /<button type="button" class="projmem-btn"[^>]*data-projmem-approve=/.test(app)
      && /aria-label="\$\{esc\(pmTr\('Bu hafıza önerisini onayla'\)\)\}"/.test(app));
  check('(g) öneri durumu satırda data-projmem-state', app.includes('data-projmem-state='));
  check('(g) silme mezar taşı üretir (pmHashes)', app.includes('pmHashes(rec.text)') && app.includes('remona:memory-tombstone:v1'));
  check('(g) mevcut memoryWrite köprüsü kullanılır', /memoryWrite\(p, \$\('#memText'\)\.value\)/.test(app));
  check('(g) stiller: .projmem-row/.projmem-btn/.projmem-state + focus-visible',
    /\.projmem-row\s*\{/.test(css) && /\.projmem-btn\s*\{/.test(css) && /\.projmem-state\s*\{/.test(css)
      && /\.projmem-btn:focus-visible/.test(css));
  check('(g) EN sözlüğünde anahtarlar',
    en.includes('"Proje hafızası kayıtları"') && en.includes('"Öneriyi reddet"')
      && en.includes('"Dal"') && en.includes('"Kaynak"') && en.includes('"Son kullanma"')
      && en.includes('"Onay bekliyor"') && en.includes('"Süresi doldu"')
      && en.includes('"Bu hafıza kaydını sil"'));
}

// ── rapor ─────────────────────────────────────────────────────────────────
let pass = 0;
for (const r of results) {
  if (r.ok) { pass++; continue; }
  console.log(`FAIL ${r.name}${r.detail ? ` → ${r.detail}` : ''}`);
}
console.log('\n── senaryo tablosu ──');
console.log('durum | enjekte | aranabilir | silme sentinel yok');
console.log('proposed (onay bekler) | HAYIR | HAYIR | —');
console.log('approved (onaylı) | EVET | EVET | —');
console.log('rejected (reddedildi) | HAYIR | HAYIR | —');
console.log('expired (süresi doldu) | HAYIR | HAYIR | —');
console.log('deleted (silindi) | HAYIR | HAYIR | EVET (özet girdisi + payload + geçmiş)');
console.log(`\n=== projectmemory-check === ${pass}/${results.length} geçti`);

try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* yoksay */ }
try { fs.rmSync(EMPTY_SEED_DIR, { recursive: true, force: true }); } catch { /* yoksay */ }
process.exit(pass === results.length ? 0 : 1);
