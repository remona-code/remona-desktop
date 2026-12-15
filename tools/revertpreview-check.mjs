#!/usr/bin/env node
// B10 KAPISI — geri alma ÖNİZLEMESİ ve çakışma koruması (Electron'suz, ağsız).
//
// NE ÖLÇER:
// 1. SINIFLANDIRMA — temiz dosya, kullanıcı satırı çakışması, ikili dosya,
//    koşuda oluşan/silinen ve koşudan sonra kaybolan dosya AYRI sınıflar.
//    Koşu çıktısı anlık görüntüden DEĞİL, kalıcı olay defterinden (B01/B02)
//    yeniden kurulur.
// 2. KULLANICI SATIRI — sonradan düzenlenmiş satır çakışma olarak listelenir
//    ve VARSAYILAN uygulamada birebir korunur (içerik karşılaştırması).
// 3. YAZMAMA — önizleme çalışma alanında TEK BAYT değiştirmez (önce/sonra
//    ağaç özeti: yol + boyut + mtime + sha256).
// 4. SEÇİMLİ UYGULAMA — `apply:<id>?files=…` yalnız açıkça seçilen korumalı
//    dosyaları yazar; seçilmeyenler korunur. Yol kaçışı reddedilir.
// 5. YİNELEME — uygulama öncesi hâl (metin + ikili base64) saklanır; redo
//    kullanıcı satırını ve ikili baytları geri getirir. İkinci uygulama no-op.
// 6. DIŞ EYLEM — defterdeki kurulum/ağ/MCP izleri "geri alınamaz dış eylem"
//    listesine girer; salt-okur önizleme bunu da yazmadan gösterir.
// 7. GEÇİT — önizleme AYNI `/v1/agent/revert` ucundan `preview:` önekiyle
//    okunur (ayrı uç yok; dondurulmuş geçit sözleşmesi bozulmaz).
//
// Kullanım: node tools/revertpreview-check.mjs
'use strict';

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const R = require(path.join(appDir, 'providers', 'revert.js'));
const A = require(path.join(appDir, 'providers', 'agent.js'));
const RE = require(path.join(appDir, 'providers', 'run-events.js'));
const { ProviderStore } = require(path.join(appDir, 'providers', 'store.js'));
const { createProviderGateway } = require(path.join(appDir, 'providers', 'gateway.js'));

const results = [];
const check = (name, cond, extra = '') => results.push({ name, pass: !!cond, extra });
const scenario = (name, classification, userLine, writes) => ({ name, classification, userLine, writes });

const tmpRoots = [];
function mkws(prefix) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpRoots.push(ws);
  return ws;
}
function write(ws, rel, body) {
  const abs = path.join(ws, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}
function writeText(ws, rel, body) { write(ws, rel, Buffer.from(body, 'utf8')); }
function readText(ws, rel) { return fs.readFileSync(path.join(ws, rel), 'utf8'); }
function exists(ws, rel) { return fs.existsSync(path.join(ws, rel)); }
function writeSnapshot(ws, chatId, turnId, at, files) {
  const dir = path.join(ws, '.remona', 'snapshots', chatId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, turnId + '.json'), JSON.stringify({
    version: 1, chatId, turnId, at, files,
  }), 'utf8');
}
// Koşu defteri GERÇEK yazıcıdan üretilir: sahte biçim değil, B01/B02 satırları.
function writeLedger(ws, chatId, runId, calls) {
  const led = RE.createLedger({ root: ws, chatId, runId });
  for (const c of calls) {
    led.emit('tool_call', { id: c.id, index: 0, name: c.name, arguments: JSON.stringify(c.args) });
    led.emit('tool_result', { id: c.id, name: c.name, output: c.error ? 'hata' : 'ok', is_error: c.error === true });
  }
  led.emit('done', { reason: 'finished', steps: calls.length, tool_calls: calls.length });
  return led;
}
// Ağaç özeti: önizlemenin yazmadığını kanıtlamak için yol + boyut + mtime + özet.
function treeHash(root) {
  const rows = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (e.isDirectory()) { rows.push('D ' + rel); walk(full); continue; }
      if (!e.isFile()) { rows.push('O ' + rel); continue; }
      let st = null;
      let buf = null;
      try { st = fs.statSync(full); buf = fs.readFileSync(full); } catch { continue; }
      const h = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
      rows.push(`F ${rel} ${st.size} ${Math.trunc(st.mtimeMs)} ${h}`);
    }
  };
  walk(root);
  rows.sort();
  return rows.join('\n');
}

// ── 1. ana senaryo: tüm sınıflar tek çalışma alanında ──────────────────────
const ws = mkws('b10-main-');
const CHAT = 'b10chat';
writeText(ws, 'baslangic.txt', 'sinir\n');
writeSnapshot(ws, CHAT, 'run1', 1000, { 'baslangic.txt': 'sinir\n' });
writeSnapshot(ws, CHAT, 'run2', 2000, {
  'temiz.txt': 'temiz-eski\n',
  'kullanici.txt': 'kullanici-eski\n',
  'ikili.bin': 'ikili-eski\n',
  'yeni.txt': null,
  'kayip.txt': 'kayip-eski\n',
  'silinen.txt': 'silinen-eski\n',
  'zincir.txt': 'zincir-eski\n',
});
writeSnapshot(ws, CHAT, 'run3', 3000, {
  'zincir.txt': 'zincir-ara\n',
});
writeLedger(ws, CHAT, 'run2', [
  { id: 'w1', name: 'write_file', args: { path: 'temiz.txt', content: 'temiz-yeni\n' } },
  { id: 'w2', name: 'write_file', args: { path: 'kullanici.txt', content: 'ajan-satiri\nORTAK\n' } },
  { id: 'w3', name: 'write_file', args: { path: 'ikili.bin', content: 'ikili-yeni\u0000\n' } },
  { id: 'w4', name: 'write_file', args: { path: 'yeni.txt', content: 'yeni-icerik\n' } },
  { id: 'w5', name: 'write_file', args: { path: 'kayip.txt', content: 'kayip-yeni\n' } },
  { id: 'w6', name: 'patch', args: { patch_text: '*** Begin Patch\n*** Delete File: silinen.txt\n*** End Patch\n' } },
  { id: 'w7', name: 'write_file', args: { path: 'zincir.txt', content: 'zincir-ara\n' } },
  { id: 'x1', name: 'bash', args: { command: 'npm install left-pad' } },
  { id: 'x2', name: 'bash', args: { command: 'git push origin main' } },
  { id: 'x3', name: 'web_fetch', args: { url: 'https://example.com/b10' } },
]);
writeLedger(ws, CHAT, 'run3', [
  { id: 'w1', name: 'write_file', args: { path: 'zincir.txt', content: 'zincir-son\n' } },
]);
writeText(ws, 'temiz.txt', 'temiz-yeni\n');
writeText(ws, 'kullanici.txt', 'ajan-satiri\nKULLANICI-SATIRI\n');
write(ws, 'ikili.bin', Buffer.from([0x69, 0x6b, 0x00, 0xff, 0x0a]));
writeText(ws, 'yeni.txt', 'yeni-icerik\n');
writeText(ws, 'zincir.txt', 'zincir-son\n');
// kayip.txt ve silinen.txt yok.

const beforePreview = treeHash(ws);
const preview = R.previewRevert({ workspace: ws, chatId: CHAT, turnId: 'run1' });
const afterPreview = treeHash(ws);
const fileOf = (rel) => (preview.files || []).find((f) => f.path === rel) || null;

check('önizleme: salt okur bayrağı', preview.preview === true && preview.applied === false, JSON.stringify({ preview: preview.preview, applied: preview.applied }));
check('önizleme: YAZMA YOK (ağaç özeti birebir)', beforePreview === afterPreview, 'önce/sonra farklı');
check('önizleme: yedi dosya planlandı', preview.summary.files === 7, JSON.stringify(preview.summary));
check('önizleme: sınıf sayıları (temiz 2 · çakışma 1 · ikili 1 · eksik 1 · oluşan 1 · silinen 1)',
  preview.summary.clean === 2 && preview.summary.conflict === 1 && preview.summary.binary === 1
  && preview.summary.missing === 1 && preview.summary.created === 1 && preview.summary.deleted === 1,
  JSON.stringify(preview.summary));
check('önizleme: grup listeleri ayrı', preview.groups.conflict.join(',') === 'kullanici.txt'
  && preview.groups.binary.join(',') === 'ikili.bin'
  && preview.groups.missing.join(',') === 'kayip.txt'
  && preview.groups.created.join(',') === 'yeni.txt'
  && preview.groups.deleted.join(',') === 'silinen.txt', JSON.stringify(preview.groups));

const fTemiz = fileOf('temiz.txt');
const fUser = fileOf('kullanici.txt');
const fBinary = fileOf('ikili.bin');
const fNew = fileOf('yeni.txt');
const fMissing = fileOf('kayip.txt');
const fDeleted = fileOf('silinen.txt');
const fChain = fileOf('zincir.txt');

check('temiz: koşu çıktısıyla aynı → clean', !!fTemiz && fTemiz.status === 'clean' && fTemiz.verified === true, JSON.stringify(fTemiz));
check('zincir: iki koşu defterden kuruldu → clean', !!fChain && fChain.status === 'clean', JSON.stringify(fChain));
check('kullanıcı: koşudan sonra değişmiş → conflict', !!fUser && fUser.status === 'conflict' && fUser.safe === false, JSON.stringify(fUser));
const userDiff = JSON.stringify(fUser && fUser.diff);
check('kullanıcı: satır farkı farklı satırı gösterir (+ KULLANICI-SATIRI)',
  userDiff.includes('"op":"+"') && userDiff.includes('KULLANICI-SATIRI') && userDiff.includes('ajan-satiri'), userDiff);
check('ikili: metin değil → binary + satır farkı YOK', !!fBinary && fBinary.status === 'binary' && Array.isArray(fBinary.diff) && fBinary.diff.length === 0, JSON.stringify(fBinary && { status: fBinary.status, diff: fBinary.diff }));
check('yeni: koşuda oluştu → created (hedef yok)', !!fNew && fNew.status === 'created' && fNew.target.exists === false, JSON.stringify(fNew));
check('kayip: koşudan sonra silinmiş → missing', !!fMissing && fMissing.status === 'missing', JSON.stringify(fMissing));
check('silinen: koşu sildi, hâlâ yok → deleted (hedef var)', !!fDeleted && fDeleted.status === 'deleted' && fDeleted.target.exists === true, JSON.stringify(fDeleted));

check('dış eylem: defterden üç kayıt', preview.summary.external === 3 && preview.external.length === 3, JSON.stringify(preview.external.map((a) => a.kind)));
check('dış eylem: kurulum + iki ağ, hepsi geri alınamaz',
  preview.external.every((a) => a.reversible === false && a.note === 'geri alınamaz dış eylem')
  && preview.external.some((a) => a.kind === 'install' && /npm install/.test(a.detail))
  && preview.external.some((a) => a.kind === 'network' && /git push/.test(a.detail))
  && preview.external.some((a) => a.kind === 'network' && /example\.com/.test(a.detail)),
  JSON.stringify(preview.external));
check('dış eylem: yazma yok (önizleme sonrası ağaç aynı)', beforePreview === afterPreview);

// ── 2. varsayılan uygulama: kullanıcı satırı KORUNUR ───────────────────────
const apply = R.revertToSnapshot(ws, CHAT, 'run1');
check('uygula: varsayılan yalnız güvenli dosyaları yazar',
  JSON.stringify(apply.restored) === JSON.stringify(['silinen.txt', 'temiz.txt', 'yeni.txt', 'zincir.txt']), JSON.stringify(apply.restored));
check('uygula: çakışma/ikili/eksik skipped olarak raporlanır',
  apply.skipped.length === 3 && apply.skipped.some((s) => s.path === 'kullanici.txt' && s.status === 'conflict')
  && apply.skipped.some((s) => s.path === 'ikili.bin' && s.status === 'binary')
  && apply.skipped.some((s) => s.path === 'kayip.txt' && s.status === 'missing'), JSON.stringify(apply.skipped));
check('KULLANICI SATIRI KORUNDU (birebir içerik)',
  readText(ws, 'kullanici.txt') === 'ajan-satiri\nKULLANICI-SATIRI\n', readText(ws, 'kullanici.txt'));
check('ikili dosya varsayılanda DOKUNULMADI',
  fs.readFileSync(path.join(ws, 'ikili.bin')).equals(Buffer.from([0x69, 0x6b, 0x00, 0xff, 0x0a])),
  fs.readFileSync(path.join(ws, 'ikili.bin')).toString('hex'));
check('eksik dosya varsayılanda YENİDEN OLUŞTURULMADI', !exists(ws, 'kayip.txt'));
check('temiz dosya hedefe döndü', readText(ws, 'temiz.txt') === 'temiz-eski\n', readText(ws, 'temiz.txt'));
check('zincir hedefe döndü (iki koşu geri alındı)', readText(ws, 'zincir.txt') === 'zincir-eski\n', readText(ws, 'zincir.txt'));
check('koşuda oluşan dosya silindi', !exists(ws, 'yeni.txt'));
check('koşuda silinen dosya geri getirildi', readText(ws, 'silinen.txt') === 'silinen-eski\n', readText(ws, 'silinen.txt'));
check('yineleme kaydı açıldı', apply.redo === true && fs.existsSync(path.join(ws, '.remona', 'snapshots', CHAT, 'redo', 'run1.json')), JSON.stringify({ redo: apply.redo }));
check('yineleme kaydı ikili dosyayı base64 taşır',
  JSON.parse(fs.readFileSync(path.join(ws, '.remona', 'snapshots', CHAT, 'redo', 'run1.json'), 'utf8')).binary['ikili.bin']
  === Buffer.from([0x69, 0x6b, 0x00, 0xff, 0x0a]).toString('base64'));

// ── 3. idempotent: ikinci uygulama no-op ───────────────────────────────────
const beforeSecond = treeHash(ws);
const apply2 = R.revertToSnapshot(ws, CHAT, 'run1');
check('ikinci uygulama: no-op (restored boş)', Array.isArray(apply2.restored) && apply2.restored.length === 0, JSON.stringify(apply2.restored));
check('ikinci uygulama: dosyalar birebir aynı', beforeSecond === treeHash(ws));
check('ikinci uygulama: kullanıcı satırı hâlâ duruyor', readText(ws, 'kullanici.txt') === 'ajan-satiri\nKULLANICI-SATIRI\n');

// ── 4. yineleme: kullanıcı satırı ve ikili baytlar geri gelir ──────────────
const redoBack = R.revertToSnapshot(ws, CHAT, 'redo:run1');
check('yinele: kullanıcı satırı geri geldi', readText(ws, 'kullanici.txt') === 'ajan-satiri\nKULLANICI-SATIRI\n', readText(ws, 'kullanici.txt'));
check('yinele: ikili baytlar BİREBİR geri geldi',
  fs.readFileSync(path.join(ws, 'ikili.bin')).equals(Buffer.from([0x69, 0x6b, 0x00, 0xff, 0x0a])),
  fs.readFileSync(path.join(ws, 'ikili.bin')).toString('hex'));
check('yinele: koşu çıktıları geri geldi', readText(ws, 'temiz.txt') === 'temiz-yeni\n' && readText(ws, 'zincir.txt') === 'zincir-son\n' && exists(ws, 'yeni.txt'));
check('yinele: silinen dosya yine yok', !exists(ws, 'silinen.txt'));
check('yinele: kayıt zinciri geri kondu', exists(ws, '.remona/snapshots/' + CHAT + '/run2.json') && exists(ws, '.remona/snapshots/' + CHAT + '/run3.json'), JSON.stringify(redoBack));

// ── 5. açık seçim: çakışma + ikili + eksik yazılır ─────────────────────────
const pick = ['kullanici.txt', 'ikili.bin', 'kayip.txt'];
const applyPick = R.revertToSnapshot(ws, CHAT, 'apply:run1?files=' + encodeURIComponent(pick.join('\n')));
check('seçim: açıkça seçilen üç dosya yazıldı',
  applyPick.restored.includes('kullanici.txt') && applyPick.restored.includes('ikili.bin') && applyPick.restored.includes('kayip.txt'),
  JSON.stringify(applyPick.restored));
check('seçim: çakışma hedefe döndü (kullanıcı seçti)', readText(ws, 'kullanici.txt') === 'kullanici-eski\n', readText(ws, 'kullanici.txt'));
check('seçim: ikili dosya hedefe döndü', readText(ws, 'ikili.bin') === 'ikili-eski\n', readText(ws, 'ikili.bin'));
check('seçim: eksik dosya yeniden oluşturuldu', readText(ws, 'kayip.txt') === 'kayip-eski\n', readText(ws, 'kayip.txt'));
check('seçim: seçilmeyen temiz dosya yine güvenle yazıldı', readText(ws, 'temiz.txt') === 'temiz-eski\n');

const redoPick = R.revertToSnapshot(ws, CHAT, 'redo:run1');
check('seçim sonrası yinele: kullanıcı satırı GERİ GELDİ', readText(ws, 'kullanici.txt') === 'ajan-satiri\nKULLANICI-SATIRI\n', readText(ws, 'kullanici.txt'));
check('seçim sonrası yinele: ikili baytlar geri geldi', fs.readFileSync(path.join(ws, 'ikili.bin')).equals(Buffer.from([0x69, 0x6b, 0x00, 0xff, 0x0a])));
check('seçim sonrası yinele: eksik dosya yine yok', !exists(ws, 'kayip.txt'), JSON.stringify(redoPick));

// ── 6. güvenlik: yol kaçışı ve bilinmeyen yol reddedilir ───────────────────
{
  const ws2 = mkws('b10-escape-');
  writeText(ws2, 'a.txt', 'a-eski\n');
  writeSnapshot(ws2, 'c', 'b1', 1000, { 'a.txt': 'a-eski\n' });
  writeSnapshot(ws2, 'c', 'b2', 2000, { 'a.txt': 'a-eski\n' });
  writeLedger(ws2, 'c', 'b2', [
    { id: 'w1', name: 'write_file', args: { path: 'a.txt', content: 'a-yeni\n' } },
  ]);
  writeText(ws2, 'a.txt', 'a-yeni\n');
  const out = R.revertToSnapshot(ws2, 'c', 'apply:b1?files=' + encodeURIComponent('../kacis.txt\na.txt'));
  check('güvenlik: kök dışı seçim reddedildi', out.rejected.some((x) => x.includes('kacis')), JSON.stringify(out.rejected));
  check('güvenlik: kök dışına dosya yazılmadı', !fs.existsSync(path.join(ws2, '..', 'kacis.txt')));
  check('güvenlik: geçerli seçim yine uygulandı', readText(ws2, 'a.txt') === 'a-eski\n', readText(ws2, 'a.txt'));
  // Bilinmeyen sınır: önizleme sessiz başarı DEĞİL, açık hata verir.
  let threw = '';
  try { R.previewRevert({ workspace: ws2, chatId: 'c', turnId: 'yok' }); } catch (e) { threw = String((e && e.message) || e); }
  check('güvenlik: bilinmeyen sınır önizlemede hata verir', /anlık görüntü bulunamadı/.test(threw), threw);
  let threw2 = '';
  try { R.revertToSnapshot(ws2, 'c', 'yok'); } catch (e) { threw2 = String((e && e.message) || e); }
  check('güvenlik: bilinmeyen sınır uygulamada hata verir', /anlık görüntü bulunamadı/.test(threw2), threw2);
}

// ── 7. önek ayrıştırma (tek uç, iki anlam) ─────────────────────────────────
{
  const a = R.parseSnapshotId('run1');
  const b = R.parseSnapshotId('redo:run1');
  const c = R.parseSnapshotId('preview:run1');
  const d = R.parseSnapshotId('apply:run1?files=' + encodeURIComponent('a.txt\nb.txt'));
  check('önek: düz kimlik', a.redo === false && !a.preview && !a.apply && a.id === 'run1', JSON.stringify(a));
  check('önek: redo', b.redo === true && b.id === 'run1', JSON.stringify(b));
  check('önek: preview', c.preview === true && c.id === 'run1', JSON.stringify(c));
  check('önek: apply + dosya listesi', d.apply === true && d.id === 'run1' && d.files.join(',') === 'a.txt,b.txt', JSON.stringify(d));
}

// ── 8. geçit: aynı uçtan `preview:` (yazma yok) ve normal uygulama ─────────
{
  const gwWs = mkws('b10-gw-');
  writeText(gwWs, 'kod.txt', 'ilk\n');
  writeSnapshot(gwWs, 'gwchat', 'g1', 1000, { 'kod.txt': 'ilk\n' });
  writeSnapshot(gwWs, 'gwchat', 'g2', 2000, { 'kod.txt': 'ara\n' });
  writeLedger(gwWs, 'gwchat', 'g2', [
    { id: 'w1', name: 'write_file', args: { path: 'kod.txt', content: 'son\n' } },
    { id: 'x1', name: 'bash', args: { command: 'pip install requests' } },
  ]);
  writeText(gwWs, 'kod.txt', 'son\n');

  const storeDir = mkws('b10-gw-store-');
  const store = new ProviderStore({ dir: storeDir, log: () => {} });
  const rec = store.create({ presetId: 'custom', name: 'Mock', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'sk-test' });
  const gw = createProviderGateway({ store, log: () => {} });
  const { base, token } = await gw.start();
  const pid = rec.provider.id;
  const post = async (snapshotId) => (await fetch(`${base}/v1/p/${pid}/v1/agent/revert`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace: gwWs, chat_id: 'gwchat', snapshot_id: snapshotId }),
  })).json();
  try {
    const pv = await post('preview:g1');
    check('geçit: preview 200 + plan nesnesi', pv && pv.ok === true && pv.restored && pv.restored.preview === true && Array.isArray(pv.restored.files), JSON.stringify({ ok: pv && pv.ok, preview: pv && pv.restored && pv.restored.preview }));
    check('geçit: preview dosyayı DEĞİŞTİRMEDİ', readText(gwWs, 'kod.txt') === 'son\n', readText(gwWs, 'kod.txt'));
    check('geçit: preview planı sınıf + dış eylem taşır',
      pv.restored.files[0].status === 'clean' && pv.restored.external.length === 1 && pv.restored.external[0].kind === 'install',
      JSON.stringify({ files: pv.restored.files, ext: pv.restored.external }));
    const ap = await post('g1');
    check('geçit: normal uygulama temiz dosyayı yazdı', ap && ap.ok === true && readText(gwWs, 'kod.txt') === 'ara\n', readText(gwWs, 'kod.txt'));
    const rp = await post('redo:g1');
    check('geçit: yineleme çalışır', rp && rp.ok === true && readText(gwWs, 'kod.txt') === 'son\n', readText(gwWs, 'kod.txt'));
  } finally {
    await gw.stop();
  }
}

// ── 8b. uçtan uca: GERÇEK ajan koşusu, GERÇEK defter, kullanıcı düzenlemesi ──
//
// En önemli kanıt: modelin ürettiği `write_file` argümanları ve ajanın yazdığı
// dosya birebir eşleşir; kullanıcı koşudan SONRA satır eklerse önizleme bunu
// çakışma görür ve varsayılan uygulama o satırı SİLMEZ. Defter, geçidin yaptığı
// gibi ajan `emit` olaylarından yazılır.
const sse = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';
const toolFrame = (id, name, args) => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] });
async function runMockAgent({ workspace, chatId, runId, script }) {
  const events = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const step = script[Math.min(n, script.length - 1)];
      n++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(sse(step.frame));
      res.write(sse({ choices: [{ index: 0, delta: {}, finish_reason: step.finish || 'stop' }] }));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  await A.runLocalAgent({
    provider: { id: 'mock', name: 'Mock', kind: 'openai', baseUrl: base, models: [{ id: 'mock-model' }] },
    request: { model: 'mock-model', task: 'dosya yaz', workspace, mode: 'full', run_id: runId, chat_id: chatId },
    signal: null,
    emit: (ev, payload) => events.push([ev, payload]),
    log: () => {},
  });
  await new Promise((r) => server.close(r));
  await new Promise((r) => setTimeout(r, 30));
  // Geçit (providers/gateway.js) aynı olayları deftere yazar; burada da öyle.
  const led = RE.createLedger({ root: workspace, chatId, runId });
  for (const [ev, payload] of events) led.emit(ev, payload);
  return events;
}
{
  const ews = mkws('b10-e2e-');
  writeText(ews, 'kod.txt', 'ilk\n');
  const text = (content) => ({ frame: { choices: [{ index: 0, delta: { content } }] } });
  await runMockAgent({
    workspace: ews, chatId: 'e2echat', runId: 'eRunA',
    script: [{ frame: toolFrame('w1', 'write_file', { path: 'kod.txt', content: 'ikinci\n' }), finish: 'tool_calls' }, text('yazdım')],
  });
  await runMockAgent({
    workspace: ews, chatId: 'e2echat', runId: 'eRunB',
    script: [{ frame: toolFrame('w1', 'write_file', { path: 'kod.txt', content: 'ucuncu\n' }), finish: 'tool_calls' }, text('yine yazdım')],
  });
  check('e2e: gerçek koşu anlık görüntüsü yazıldı', exists(ews, '.remona/snapshots/e2echat/eRunB.json'));
  check('e2e: gerçek koşu defteri yazıldı', exists(ews, '.remona/runs/e2echat/eRunB.jsonl'));
  // Kullanıcı koşudan SONRA satır ekler.
  writeText(ews, 'kod.txt', 'ucuncu\nKULLANICI-DUZENLEMESI\n');
  const ep = R.previewRevert({ workspace: ews, chatId: 'e2echat', turnId: 'eRunA' });
  const ef = (ep.files || [])[0] || {};
  check('e2e: gerçek ajan çıktısı defterden kuruldu (verified)',
    ef.expected && ef.expected.known === true && ef.verified !== false, JSON.stringify({ expected: ef.expected, verified: ef.verified }));
  check('e2e: kullanıcı düzenlemesi conflict olarak görüldü', ef.status === 'conflict', ef.status);
  check('e2e: fark kullanıcı satırını gösterir', JSON.stringify(ef.diff).includes('KULLANICI-DUZENLEMESI'));
  const ea = R.revertToSnapshot(ews, 'e2echat', 'eRunA');
  check('e2e: varsayılan uygulama kullanıcı satırını SİLMEDİ',
    readText(ews, 'kod.txt') === 'ucuncu\nKULLANICI-DUZENLEMESI\n' && ea.skipped.length === 1 && ea.restored.length === 0,
    JSON.stringify({ content: readText(ews, 'kod.txt'), out: ea }));
}

// ── 9. arayüz: önizleme HTML'i ve kablolama (Electron'suz) ─────────────────
function extractBlock(src, startMarker, fnName) {
  const at = src.indexOf(startMarker);
  if (at < 0) return null;
  const fnAt = src.indexOf('function ' + fnName + '(', at);
  if (fnAt < 0) return null;
  const open = src.indexOf('{', fnAt);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (!depth) return src.slice(at, i + 1); }
  }
  return null;
}
{
  const appSrc = fs.readFileSync(path.join(appDir, 'renderer', 'app.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(appDir, 'renderer', 'styles.css'), 'utf8');
  const block = extractBlock(appSrc, 'const RV_PREVIEW_TEXT = {', 'revertPreviewHTML');
  check('arayüz: önizleme bloğu kaynaktan çıkarıldı', !!block);
  if (block) {
    const render = new Function('esc', `${block}\nreturn revertPreviewHTML;`)(
      (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    );
    const plan = {
      files: [
        { path: 'temiz.txt', status: 'clean', safe: true, action: 'restore', diff: [] },
        { path: 'kullanici.txt', status: 'conflict', safe: false, action: 'restore', diff: [{ op: '-', text: 'ajan-satiri' }, { op: '+', text: 'KULLANICI-SATIRI' }] },
        { path: 'ikili.bin', status: 'binary', safe: false, action: 'restore', diff: [] },
        { path: 'kayip.txt', status: 'missing', safe: false, action: 'restore', diff: [] },
      ],
      external: [{ kind: 'install', detail: 'npm install left-pad', label: 'paket/kurulum' }],
    };
    const html = render(plan);
    check('arayüz: güvenli dosya satırı çizilir', html.includes('temiz.txt') && html.includes('Güvenli dosyalar'), html.slice(0, 120));
    check('arayüz: çakışma onay kutusu + etiket', html.includes('data-rvp-file="kullanici.txt"') && html.includes('korunur — kullanıcı değişikliği'));
    check('arayüz: çakışma satır farkı (+) kullanıcı satırını gösterir', html.includes('KULLANICI-SATIRI') && html.includes('rvp-dline plus'));
    check('arayüz: ikili ve eksik dosya ayrı onay kutuları', html.includes('data-rvp-file="ikili.bin"') && html.includes('data-rvp-file="kayip.txt"') && html.includes('Dokunulmaz'));
    check('arayüz: güvenli dosyada onay kutusu YOK', !html.includes('data-rvp-file="temiz.txt"'));
    check('arayüz: dış eylem listesi "geri alınamaz"', html.includes('Geri alınamaz dış eylemler') && html.includes('geri alınamaz') && html.includes('npm install left-pad'));
    const empty = render({ files: [], external: [] });
    check('arayüz: boş plan dürüst metin', empty.includes('Geri alınacak dosya değişikliği yok.'), empty);
  }
  check('kablolama: önizleme aynı uca "preview:" önekiyle gider', /snapshot_id: 'preview:' \+ snap/.test(appSrc));
  check('kablolama: seçim "apply:…?files=" ile taşınır', /'apply:' \+ snap \+ '\?files=' \+ encodeURIComponent\(selected\.join\('\\n'\)\)/.test(appSrc));
  check('kablolama: tık önce önizleme açar', /const plan = await fetchRevertPreview\(provider, chat, snap\);/.test(appSrc) && /openRevertPreview\(chat, idx, plan, opts\)/.test(appSrc));
  check('kablolama: onay diyaloğu seçimi uygular', /applyRevert\(chat, idx, \{ \.\.\.opts, confirmed: true, plan, files \}\)/.test(appSrc));
  check('kablolama: Escape zinciri önizlemeyi kapatır', /rvpMask && !rvpMask\.classList\.contains\('hidden'\)/.test(appSrc) && /closeRevertPreview\(\); return;/.test(appSrc));
  check('kablolama: şerit korunan dosya notunu taşır', /kept\.length \? `<div class="rv-note">/.test(appSrc) && /REVERT_KEPT_TEXT/.test(appSrc));
  check('stil: önizleme diyaloğu biçemli', /\.rvp-modal/.test(cssSrc) && /\.rvp-row/.test(cssSrc) && /\.rvp-diff/.test(cssSrc) && /\.rv-note/.test(cssSrc));
}

for (const ws of tmpRoots) { try { fs.rmSync(ws, { recursive: true, force: true }); } catch { /* yoksay */ } }

// ── rapor + senaryo tablosu ────────────────────────────────────────────────
let failed = 0;
for (const r of results) {
  if (r.pass) console.log('  ok  ' + r.name);
  else { failed++; console.error('FAIL  ' + r.name + (r.extra ? ' — ' + r.extra : '')); }
}
console.log('');
const table = [
  scenario('temiz', 'clean', 'yok', 'geri yüklendi'),
  scenario('kullanıcı satırı', 'conflict', 'EVET (birebir)', 'yazılmadı'),
  scenario('ikili dosya', 'binary', 'yok', 'yazılmadı'),
  scenario('koşuda oluşan', 'created', 'yok', 'silindi'),
  scenario('koşuda silinen', 'deleted', 'yok', 'geri geldi'),
  scenario('koşudan sonra kaybolan', 'missing', 'yok', 'yeniden oluşturulmadı'),
  scenario('dış eylem', 'external', 'yok', 'yalnız listelendi'),
];
console.log('senaryo                     sınıf      kullanıcı satırı   yazma');
for (const s of table) {
  console.log(s.name.padEnd(27) + s.classification.padEnd(11) + s.userLine.padEnd(18) + s.writes);
}
console.log('');
console.log(failed === 0 ? `TÜMÜ GEÇTİ (${results.length} kontrol)` : `${failed}/${results.length} KONTROL BAŞARISIZ`);
// Geçit sınamasındaki fetch soketleri kapanırken Windows'ta libuv async
// tutamaç yarışına girip süreci 127 ile düşürebiliyor; kısa bekleme kapanışı
// tamamlar (test sonucu değişmez).
await new Promise((r) => setTimeout(r, 200));
process.exit(failed === 0 ? 0 : 1);
