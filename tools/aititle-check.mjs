#!/usr/bin/env node
// aititle-check.mjs — sohbet başlığının YAPAY ZEKÂ ile üretilmesi: kaynak
// denetimi (Electron gerekmez).
//
// Sözleşme (renderer/app.js):
//   1) Başlık ilk mesajdan YER TUTUCU olarak doğar ve `titleAuto` ile işaretlenir
//      — sohbet listesi ilk saniyede boş kalmasın.
//   2) İlk tur bitince AYNI bağlantı/model üzerinden tek ve kısa bir istek
//      (`/v1/chat/completions`, stream:false) başlığı yeniden yazar.
//   3) İstek efor/arama/araç alanları TAŞIMAZ: ücretsiz hatlar (Zen) tanımadığı
//      alanı 400 ile reddediyor ve başlık için hiçbiri gerekmiyor. Uç akışı
//      zorunlu tutarsa SSE parçaları birleştirilir.
//   4) Elle yeniden adlandırma `titleAuto=false` yazar: yapay zekâ başlığı
//      kullanıcının verdiği adı EZMEZ.
//   5) Başarısızlık sessizdir ve akışı BLOKLAMAZ; yer tutucu başlık kalır.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const app = read('renderer/app.js');
const countAll = (needle) => app.split(needle).length - 1;

console.log('sohbet başlığı — yapay zekâ üretimi');

// ── 1) yer tutucu ve işareti ────────────────────────────────────────────────
const iPlaceholder = app.indexOf('if (!chat.title) {');
const placeholderBlock = iPlaceholder < 0 ? '' : app.slice(iPlaceholder, iPlaceholder + 500);
ok(placeholderBlock.includes('chat.titleAuto = true;'), 'yer tutucu başlık titleAuto=true ile işaretlenir');
ok(countAll('chat.titleAuto = true;') === 1, 'titleAuto yalnız yer tutucuda yazılır (adet=1)');

// ── 2) tetikleme: ilk tur bitince, akışı bloklamadan ───────────────────────
ok(countAll('void aiTitleFor(chat);') === 1, 'tur sonunda tek tetikleme (void)');
ok(app.indexOf('void aiTitleFor(chat);') > app.indexOf('await runTurnWithRetry(chat);'), 'tetikleme tur bitiminden SONRA');
ok(!/await aiTitleFor\(/.test(app), 'başlık isteği beklenmez (akış bloklanmaz)');
ok(countAll('aiTitleFor(chat)') === 2, 'aiTitleFor yalnız tanım + tek çağrı (adet=2)');

// ── 3) istek sözleşmesi ────────────────────────────────────────────────────
const iFn = app.indexOf('async function aiTitleFor');
const fn = iFn < 0 ? '' : app.slice(iFn, app.indexOf('// ── takip mesajı kuyruğu', iFn));
ok(fn.length > 800, 'aiTitleFor gövdesi bulundu (uzunluk=' + fn.length + ')');
ok(fn.includes("'/v1/chat/completions'"), 'istek sohbet ucuna gider');
ok(fn.includes('stream: false'), 'istek akışsız (stream:false)');
ok(fn.includes('pFetch(provider'), 'istek bağlantı istemcisi üzerinden');
ok(!/reasoning_effort|effortLevel/.test(fn), 'efor alanı GÖNDERİLMEZ (Zen 400 verir)');
ok(!/searchMode|localSearch/.test(fn), 'arama alanları GÖNDERİLMEZ');
ok(fn.includes('text/event-stream'), 'SSE yanıt yedeği var');
ok(fn.includes('[DONE]') && fn.includes('choices'), 'SSE ve JSON gövdesi ayrıştırılır');
ok(/chat\.sub \|\|/.test(fn), 'alt ajan sohbetleri dışarıda');
ok(/chat\.titleAuto !== true \|\| chat\.titleTried/.test(fn), 'kapı: otomatik başlık + tek deneme');
ok(fn.includes('chat.titleTried = Date.now();'), 'deneme işareti denemeden önce yazılır');
ok(/if \(!title \|\| chat\.titleAuto !== true\) return;/.test(fn), 'bu arada elle ad verildiyse yazılmaz');
ok(fn.includes('chat.title = title;'), 'başlık sohbete yazılır');
ok(fn.includes('saveDebounced([chat.id])'), 'başlık kayda iner (kısmi kayıt)');
ok(fn.includes('renderChatList()'), 'sohbet listesi tazelenir');
ok(/if \(state\.activeId === chat\.id\) renderChat\(\);/.test(fn), 'aktif sohbetin başlığı tazelenir');
ok(/catch \{ \/\* başlık yer tutucu kalır/.test(fn), 'başarısızlık sessiz — yer tutucu kalır');

// ── 4) başlık temizleyici ──────────────────────────────────────────────────
const iClean = app.indexOf('function cleanChatTitle');
const clean = iClean < 0 ? '' : app.slice(iClean, iFn > iClean ? iFn : iClean + 1500);
ok(clean.length > 200, 'cleanChatTitle gövdesi bulundu');
ok(clean.includes('```'), 'kod blokları başlığa girmez');
ok(clean.includes('find(Boolean)'), 'ilk dolu satır alınır');
ok(clean.includes('başlık|baslik|title|konu'), '"Başlık:" benzeri ön ek temizlenir');
ok(clean.includes('slice(0, 60)'), '60 karakter sınırı');
ok(clean.includes('\\s+\\S*$'), 'uzun başlık kelime sınırında kesilir');
ok(clean.includes('return t.length >= 2'), 'boş/anlamsız başlık reddedilir');

// ── 5) elle verilen ad korunur ─────────────────────────────────────────────
const NEEDLE = 'c.title = String(name).trim() || c.title;';
const sites = countAll(NEEDLE);
ok(sites >= 2, 'yeniden adlandırma noktaları bulundu (adet=' + sites + ')');
let guarded = 0;
for (let i = app.indexOf(NEEDLE); i >= 0; i = app.indexOf(NEEDLE, i + 1)) {
  if (app.slice(i, i + 400).includes('c.titleAuto = false;')) guarded++;
}
ok(guarded === sites, 'her yeniden adlandırma noktası titleAuto=false yazar (' + guarded + '/' + sites + ')');

console.log('\n  başlık üretimi: ' + pass + ' iddia geçti' + (fail ? ', ' + fail + ' DÜŞTÜ' : ''));
process.exit(fail ? 1 : 0);
